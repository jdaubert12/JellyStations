using System.Globalization;
using Microsoft.Extensions.Logging;
using SkiaSharp;

namespace Jellyfin.Plugin.JellyStations.Weather.Radar;

/// <summary>
/// NOAA's MRMS seamless low-level reflectivity for the contiguous United States, as the Iowa Environmental Mesonet
/// serves it: slippy-map tiles named by absolute time, every two minutes. Every NEXRAD site feeds it, but unlike the
/// raw NEXRAD composite (which 1.18 to 1.38 showed) it is quality controlled: ground clutter, birds and insects, wind
/// farms and sun spikes, which speckle the raw composite around every radar on a dry day, are gone. The tile service
/// draws it in its own colours, so they are swapped for <see cref="RadarColours"/>, which the legend and the HRRR forecast use too.
/// Each echo is painted as rain or snow by MRMS's own precipitation flag for the same time (<see cref="PrecipTypeSource"/>);
/// when that cannot be had the frame is painted as rain and marked provisional, so it is fetched again.
/// </summary>
public sealed class MrmsSource : IRadarSource
{
    public const string SourceId = "mrms";
    private const string TileBase = "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/";

    /// <summary>The mosaic for a time is published about five minutes after it; frames newer than this are not asked for.</summary>
    public static readonly TimeSpan Lag = TimeSpan.FromMinutes(6);

    /// <summary>A multiple of the mosaic's two minutes that divides the hour, so every frame time exists and stays on the same grid.</summary>
    public static readonly TimeSpan Step = TimeSpan.FromMinutes(6);

    private readonly RadarHttp _http;
    private readonly PrecipTypeSource _types;
    private readonly ILogger<MrmsSource> _logger;

    public MrmsSource(RadarHttp http, PrecipTypeSource types, ILogger<MrmsSource> logger)
    {
        _http = http;
        _types = types;
        _logger = logger;
    }

    public string Id => SourceId;

    public string Name => "NOAA MRMS via Iowa Environmental Mesonet";

    public string Attribution => "Radar: NOAA MRMS, Iowa Environmental Mesonet";

    public TimeSpan FrameStep => Step;

    /// <summary>The contiguous United States and a little sea around it; Alaska and Hawaii fall through to the next source.</summary>
    public bool Covers(double latitude, double longitude) => latitude is >= 23 and <= 50.5 && longitude is >= -126 and <= -64;

    /// <summary>The newest frame time that should exist now: on the <see cref="Step"/> grid, <see cref="Lag"/> behind the clock.</summary>
    public static DateTime NewestFrame(DateTime nowUtc)
    {
        var t = nowUtc - Lag;
        return new DateTime(t.Ticks - (t.Ticks % Step.Ticks), DateTimeKind.Utc);
    }

    public Task<IReadOnlyList<DateTime>> FrameTimesAsync(DateTime nowUtc, int count, CancellationToken ct)
    {
        var newest = NewestFrame(nowUtc);
        var list = new List<DateTime>(count);
        for (var i = count - 1; i >= 0; i--)
        {
            list.Add(newest - TimeSpan.FromTicks(Step.Ticks * i));
        }

        return Task.FromResult<IReadOnlyList<DateTime>>(list);
    }

    public static string TileUrl(DateTime timeUtc, int zoom, int x, int y)
        => TileBase + "mrms::lcref-" + timeUtc.ToString("yyyyMMddHHmm", CultureInfo.InvariantCulture)
           + "/" + zoom.ToString(CultureInfo.InvariantCulture) + "/" + x.ToString(CultureInfo.InvariantCulture) + "/" + y.ToString(CultureInfo.InvariantCulture) + ".png";

    public async Task<RadarOverlay> FetchOverlayAsync(RadarViewport viewport, DateTime timeUtc, CancellationToken ct)
    {
        PrecipTypeGrid? types = null;
        try
        {
            types = await _types.GridAsync(timeUtc, viewport.Bounds(0.05), ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "JellyStations radar: no rain or snow for MRMS {Time}; painting it all as rain for now", timeUtc);
        }

        var (png, lastError) = await _http.StitchTilesAsync(
            viewport,
            (x, y) => TileUrl(timeUtc, viewport.DataZoom, x, y),
            (ex, x, y) => _logger.LogDebug(ex, "JellyStations radar: MRMS tile {Time} {Z}/{X}/{Y} failed", timeUtc, viewport.DataZoom, x, y),
            ct,
            bitmap => Recolour(bitmap, types is null ? null : KindsFor(viewport, types))).ConfigureAwait(false);

        // A frame is cached for the whole loop, so one with a hole in it is refused and asked for again next time.
        if (png is null || lastError is not null)
        {
            throw new InvalidOperationException("An MRMS tile could not be fetched for " + timeUtc.ToString("HH:mm", CultureInfo.InvariantCulture) + " UTC" + (lastError is null ? string.Empty : ": " + lastError.Message), lastError);
        }

        return new RadarOverlay(png, Provisional: types is null);
    }

    /// <summary>The rain or snow under each pixel of the window's data image.</summary>
    public static Func<int, int, PrecipKind> KindsFor(RadarViewport viewport, PrecipTypeGrid types)
    {
        var (cx, cy) = WebMercator.ToWorld(viewport.Latitude, viewport.Longitude, viewport.DataZoom);
        var left = cx - (viewport.DataWidth / 2.0);
        var top = cy - (viewport.DataHeight / 2.0);
        var lons = new double[viewport.DataWidth];
        var lats = new double[viewport.DataHeight];
        for (var x = 0; x < lons.Length; x++)
        {
            lons[x] = WebMercator.FromWorld(left + x + 0.5, top, viewport.DataZoom).Longitude;
        }

        for (var y = 0; y < lats.Length; y++)
        {
            lats[y] = WebMercator.FromWorld(left, top + y + 0.5, viewport.DataZoom).Latitude;
        }

        return (x, y) => x < lons.Length && y < lats.Length ? types.At(lats[y], lons[x]) : PrecipKind.None;
    }

    /// <summary>
    /// Repaints the tile service's MRMS colours in <see cref="RadarColours"/> of the same reflectivity, in the snow
    /// ramp where <paramref name="kindAt"/> says snow and the rain ramp everywhere else; anything else is left as it is.
    /// </summary>
    public static void Recolour(SKBitmap bitmap, Func<int, int, PrecipKind>? kindAt = null)
    {
        var pixels = bitmap.Pixels;
        var width = bitmap.Width;
        for (var i = 0; i < pixels.Length; i++)
        {
            var p = pixels[i];
            if (p.Alpha == 0xFF && Index.TryGetValue((uint)p & 0xFFFFFF, out var step))
            {
                var snow = kindAt is not null && kindAt(i % width, i / width) == PrecipKind.Snow;
                pixels[i] = new SKColor(0xFF000000 | (snow ? RadarColours.SnowRamp : RadarColours.Ramp)[step]);
            }
        }

        bitmap.Pixels = pixels;
    }

    // The Mesonet's published mrms_lcref lookup table (GIS/rasters.php),
    // 11 dBZ to 80 dBZ in half-dBZ steps. MRMS is transparent below that.
    private static readonly uint[] MrmsRamp =
    {
        0xA4A4FF, 0xA1A1FC, 0x9E9EF9, 0x9A9AF6, 0x9797F2, 0x9494EF, 0x9191EC, 0x8E8EE9, 0x8A8AE6, 0x8787E3,
        0x8484E0, 0x8181DC, 0x7E7ED9, 0x7A7AD6, 0x7777D3, 0x7474D0, 0x7171CD, 0x6E6EC9, 0x6A6AC6, 0x6767C3,
        0x4080FF, 0x3E7DF9, 0x3D7AF2, 0x3B76EC, 0x3A73E6, 0x3870DF, 0x366DD9, 0x356AD3, 0x3366CC, 0x3263C6,
        0x3060C0, 0x2E5DB9, 0x2D5AB3, 0x2B56AC, 0x2A53A6, 0x2850A0, 0x264D99, 0x254A93, 0x23468D, 0x224386,
        0x204080, 0x00F900, 0x00F200, 0x00EC00, 0x00E600, 0x00DF00, 0x00D900, 0x00D300, 0x00CC00, 0x00C600,
        0x00C000, 0x00B900, 0x00B300, 0x00AC00, 0x00A600, 0x00A000, 0x009900, 0x009300, 0x008D00, 0x008600,
        0x008000, 0xFFF900, 0xFFF200, 0xFFEC00, 0xFFE600, 0xFFDF00, 0xFFD900, 0xFFD300, 0xFFCC00, 0xFFC600,
        0xFFC000, 0xFFB900, 0xFFB300, 0xFFAC00, 0xFFA600, 0xFFA000, 0xFF9900, 0xFF9300, 0xFF8D00, 0xFF8600,
        0xFF0000, 0xFA0000, 0xF50000, 0xF10000, 0xEC0000, 0xE70000, 0xE30000, 0xDE0000, 0xD90000, 0xD40000,
        0xCF0000, 0xCB0000, 0xC60000, 0xC10000, 0xBD0000, 0xB80000, 0xB30000, 0xAE0000, 0xAA0000, 0xA50000,
        0xFF00FF, 0xF900F9, 0xF200F2, 0xEC00EC, 0xE600E6, 0xDF00DF, 0xD900D9, 0xD300D3, 0xCC00CC, 0xC600C6,
        0xC000C0, 0xB900B9, 0xB300B3, 0xAC00AC, 0xA600A6, 0xA000A0, 0x990099, 0x930093, 0x8D008D, 0x860086,
        0xFFFFFF, 0xF9F9F9, 0xF2F2F2, 0xECECEC, 0xE6E6E6, 0xDFDFDF, 0xD9D9D9, 0xD3D3D3, 0xCCCCCC, 0xC6C6C6,
        0xC0C0C0, 0xB9B9B9, 0xB3B3B3, 0xACACAC, 0xA6A6A6, 0xA0A0A0, 0x999999, 0x939393, 0x8D8D8D
    };

    // Each MRMS colour's step on the ramp (half dBZ from 11 dBZ).
    private static readonly Dictionary<uint, int> Index = MrmsRamp.Select((c, i) => (c, i)).ToDictionary(p => p.c, p => p.i);
}
