using System.Globalization;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.JellyStations.Weather.Radar;

/// <summary>Rain, snow or ice at each point of one HRRR forecast minute, two bits a point (about half a megabyte).</summary>
public sealed class HrrrPrecipGrid
{
    private readonly byte[] _packed;

    public HrrrPrecipGrid(LambertGrid grid, byte[] kinds)
    {
        Grid = grid;
        _packed = new byte[(kinds.Length + 3) / 4];
        for (var i = 0; i < kinds.Length; i++)
        {
            _packed[i >> 2] |= (byte)((kinds[i] & 3) << ((i & 3) * 2));
        }
    }

    public LambertGrid Grid { get; }

    /// <summary>The kind at a grid point, by its index in the file's order.</summary>
    public PrecipKind KindAtIndex(int index) => (PrecipKind)((_packed[index >> 2] >> ((index & 3) * 2)) & 3);

    public PrecipKind At(double latitude, double longitude)
    {
        var i = Grid.IndexOf(latitude, longitude);
        return i < 0 ? PrecipKind.None : KindAtIndex(i);
    }

    /// <summary>
    /// The kind from HRRR's four yes/no fields. Freezing rain or sleet is ice, and so is snow and rain at once
    /// (the mix a forecaster paints pink); otherwise snow, then rain.
    /// </summary>
    public static PrecipKind KindOf(bool snow, bool sleet, bool freezingRain, bool rain)
        => freezingRain || sleet || (snow && rain) ? PrecipKind.Ice
            : snow ? PrecipKind.Snow
            : rain ? PrecipKind.Rain
            : PrecipKind.None;

    /// <summary>Reads the four categorical fields (CSNOW, CICEP, CFRZR, CRAIN, in any order) from GRIB2 messages.</summary>
    public static HrrrPrecipGrid Parse(byte[] grib, IReadOnlyList<string> fieldOrder)
    {
        var messages = Grib2.Messages(grib);
        Grib2.Require(messages.Count == fieldOrder.Count, "the download does not hold one message per field");
        LambertGrid? grid = null;
        var fields = new Dictionary<string, float[]>(StringComparer.Ordinal);
        for (var m = 0; m < messages.Count; m++)
        {
            var g = LambertGrid.From(messages[m]);
            if (grid is null)
            {
                grid = g;
            }
            else
            {
                Grib2.Require(g.Nx == grid.Nx && g.Ny == grid.Ny, "the fields are on different grids");
            }

            fields[fieldOrder[m]] = Grib2.DecodeComplex(messages[m], g.Nx * g.Ny);
        }

        Grib2.Require(grid is not null && HrrrPrecipSource.Fields.All(fields.ContainsKey), "a field is missing");
        var snow = fields["CSNOW"];
        var sleet = fields["CICEP"];
        var freezing = fields["CFRZR"];
        var rain = fields["CRAIN"];
        var kinds = new byte[snow.Length];
        for (var i = 0; i < kinds.Length; i++)
        {
            kinds[i] = (byte)KindOf(snow[i] > 0.5f, sleet[i] > 0.5f, freezing[i] > 0.5f, rain[i] > 0.5f);
        }

        return new HrrrPrecipGrid(grid!, kinds);
    }
}

/// <summary>
/// HRRR's categorical precipitation (snow, sleet, freezing rain, rain) for a forecast minute, from NOAA's HRRR on
/// AWS Open Data: the sub-hourly files hold every 15 minutes, and the file's .idx says where each field is, so
/// only those four fields (about 60 KB) are downloaded. The decoded grids are kept (half a megabyte each, a run's
/// worth of frames) so every place on every station shares one download and one decode.
/// </summary>
public sealed class HrrrPrecipSource
{
    public const string Base = "https://noaa-hrrr-bdp-pds.s3.amazonaws.com/";

    /// <summary>The fields read, as the .idx names them.</summary>
    public static readonly IReadOnlyList<string> Fields = new[] { "CSNOW", "CICEP", "CFRZR", "CRAIN" };

    private const int KeepGrids = 48;
    private const int KeepIndexes = 32;

    /// <summary>Runs older than this are not used for a time: a newer one is always up by then.</summary>
    public const int ValidAtRuns = 4;

    private static readonly TimeSpan MissingTtl = TimeSpan.FromMinutes(5);

    private readonly RadarHttp _http;
    private readonly ILogger<HrrrPrecipSource> _logger;
    private readonly object _lock = new();
    private readonly Dictionary<(DateTime Run, int Minute), HrrrPrecipGrid> _grids = new();
    private readonly Dictionary<string, (DateTime Fetched, string Text)> _indexes = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTime> _missing = new(StringComparer.Ordinal);

    public HrrrPrecipSource(RadarHttp http, ILogger<HrrrPrecipSource> logger)
    {
        _http = http;
        _logger = logger;
    }

    /// <summary>The sub-hourly file that holds a forecast minute: minute 0 is the analysis in f00, then each file holds the four quarter hours ending on its hour.</summary>
    public static string FileUrl(DateTime runUtc, int forecastMinute)
    {
        var hour = forecastMinute <= 0 ? 0 : (forecastMinute + 59) / 60;
        return Base + "hrrr." + runUtc.ToString("yyyyMMdd", CultureInfo.InvariantCulture) + "/conus/hrrr.t" + runUtc.ToString("HH", CultureInfo.InvariantCulture)
            + "z.wrfsubhf" + hour.ToString("00", CultureInfo.InvariantCulture) + ".grib2";
    }

    /// <summary>The .idx label of a forecast minute.</summary>
    public static string Label(int forecastMinute) => forecastMinute <= 0 ? "anl" : forecastMinute.ToString(CultureInfo.InvariantCulture) + " min fcst";

    /// <summary>
    /// The byte ranges of the four fields for a forecast minute, from a .idx ("n:offset:d=run:VAR:level:label:"),
    /// merged where they follow one another, with the field names in file order. A field's range ends where the
    /// next record starts; the last record of the file runs to the end (null).
    /// </summary>
    public static (List<(long From, long? To)> Ranges, string[] Order) Ranges(string idx, int forecastMinute)
    {
        var lines = idx.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var offsets = new List<long>(lines.Length);
        var parts = new List<string[]>(lines.Length);
        foreach (var line in lines)
        {
            var p = line.Split(':');
            if (p.Length < 6 || !long.TryParse(p[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out var offset))
            {
                throw new InvalidDataException("Unexpected HRRR index line: " + line);
            }

            offsets.Add(offset);
            parts.Add(p);
        }

        var label = Label(forecastMinute);
        var picks = new List<int>();
        foreach (var field in Fields)
        {
            var k = parts.FindIndex(p => p[3] == field && p[4] == "surface" && p[5] == label);
            if (k < 0)
            {
                throw new InvalidDataException("The HRRR index has no " + field + " for " + label);
            }

            picks.Add(k);
        }

        picks.Sort();
        var ranges = new List<(long, long?)>();
        var start = picks[0];
        for (var i = 0; i < picks.Count; i++)
        {
            var k = picks[i];
            var last = i == picks.Count - 1 || picks[i + 1] != k + 1;
            if (last)
            {
                ranges.Add((offsets[start], k + 1 < offsets.Count ? offsets[k + 1] - 1 : null));
                if (i + 1 < picks.Count)
                {
                    start = picks[i + 1];
                }
            }
        }

        return (ranges, picks.Select(k => parts[k][3]).ToArray());
    }

    /// <summary>
    /// The runs and forecast minutes that describe a moment, best first: the run of that hour and the few before
    /// it, each at the quarter hour nearest the moment. The newest is usually not published yet.
    /// </summary>
    public static IEnumerable<(DateTime Run, int Minute)> Candidates(DateTime validUtc)
    {
        var hour = new DateTime(validUtc.Year, validUtc.Month, validUtc.Day, validUtc.Hour, 0, 0, DateTimeKind.Utc);
        for (var k = 0; k <= ValidAtRuns; k++)
        {
            var run = hour.AddHours(-k);
            yield return (run, (int)Math.Round((validUtc - run).TotalMinutes / 15, MidpointRounding.AwayFromZero) * 15);
        }
    }

    /// <summary>Rain, snow or ice at a moment, from the newest HRRR run that is published (<see cref="Candidates"/>); throws when none is.</summary>
    public async Task<HrrrPrecipGrid> ValidAtAsync(DateTime validUtc, CancellationToken ct)
    {
        Exception? last = null;
        foreach (var (run, minute) in Candidates(validUtc))
        {
            try
            {
                return await GridAsync(run, minute, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                last = ex;
            }
        }

        throw new InvalidOperationException("No HRRR run is published for " + validUtc.ToString("HH:mm", CultureInfo.InvariantCulture) + " UTC" + (last is null ? string.Empty : ": " + last.Message), last);
    }

    /// <summary>Rain, snow or ice for a forecast minute of a run; throws when the files are not up or cannot be read.</summary>
    public async Task<HrrrPrecipGrid> GridAsync(DateTime runUtc, int forecastMinute, CancellationToken ct)
    {
        lock (_lock)
        {
            if (_grids.TryGetValue((runUtc, forecastMinute), out var cached))
            {
                return cached;
            }
        }

        var url = FileUrl(runUtc, forecastMinute);
        var idx = await IndexAsync(url + ".idx", ct).ConfigureAwait(false);
        var (ranges, order) = Ranges(idx, forecastMinute);
        using var all = new MemoryStream();
        foreach (var (from, to) in ranges)
        {
            var part = await _http.GetRangeAsync(url, from, to, ct).ConfigureAwait(false);
            all.Write(part);
        }

        var grid = HrrrPrecipGrid.Parse(all.ToArray(), order);
        lock (_lock)
        {
            _grids[(runUtc, forecastMinute)] = grid;
            foreach (var old in _grids.Keys.OrderByDescending(k => k.Run).ThenBy(k => k.Minute).Skip(KeepGrids).ToList())
            {
                _grids.Remove(old);
            }
        }

        _logger.LogDebug("JellyStations forecast radar: HRRR precipitation type for minute {Minute} of the {Run:HH:mm} run, {Bytes} bytes", forecastMinute, runUtc, all.Length);
        return grid;
    }

    // A file's .idx never changes once it is published, so it is kept; a missing one is not asked for again for a
    // few minutes, since the live radar tries the newest run for every frame and that run is usually not up yet.
    private async Task<string> IndexAsync(string url, CancellationToken ct)
    {
        lock (_lock)
        {
            if (_indexes.TryGetValue(url, out var cached))
            {
                return cached.Text;
            }

            if (_missing.TryGetValue(url, out var since) && DateTime.UtcNow - since < MissingTtl)
            {
                throw new InvalidOperationException("HRRR index " + url + " was not there a moment ago");
            }
        }

        string text;
        try
        {
            text = System.Text.Encoding.ASCII.GetString(await _http.GetFileAsync(url, ct).ConfigureAwait(false));
        }
        catch (HttpRequestException ex) when (ex.StatusCode is System.Net.HttpStatusCode.NotFound or System.Net.HttpStatusCode.Forbidden)
        {
            lock (_lock)
            {
                _missing[url] = DateTime.UtcNow;
                foreach (var old in _missing.Where(p => DateTime.UtcNow - p.Value >= MissingTtl).Select(p => p.Key).ToList())
                {
                    _missing.Remove(old);
                }
            }

            throw;
        }

        lock (_lock)
        {
            _indexes[url] = (DateTime.UtcNow, text);
            foreach (var old in _indexes.OrderByDescending(p => p.Value.Fetched).Skip(KeepIndexes).Select(p => p.Key).ToList())
            {
                _indexes.Remove(old);
            }
        }

        return text;
    }
}
