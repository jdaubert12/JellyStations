using System.Globalization;
using System.IO.Compression;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.JellyStations.Weather.Radar;

/// <summary>
/// Fetches NOAA's MRMS precipitation flag (rain or snow) for a radar frame time: a gzipped GRIB2 file of the whole
/// contiguous United States every two minutes, about 180 KB, from NOAA's MRMS server or, failing that, its copy on
/// AWS Open Data. The last few files are kept in memory so every place on the same frame time shares one download.
/// </summary>
public sealed class PrecipTypeSource
{
    public const string NoaaBase = "https://mrms.ncep.noaa.gov/2D/PrecipFlag/";
    public const string AwsBase = "https://noaa-mrms-pds.s3.amazonaws.com/CONUS/PrecipFlag_00.00/";

    private const int Keep = 16;

    private readonly RadarHttp _http;
    private readonly ILogger<PrecipTypeSource> _logger;
    private readonly object _lock = new();
    private readonly Dictionary<DateTime, byte[]> _cache = new();

    public PrecipTypeSource(RadarHttp http, ILogger<PrecipTypeSource> logger)
    {
        _http = http;
        _logger = logger;
    }

    public static string FileName(DateTime timeUtc) => "MRMS_PrecipFlag_00.00_" + timeUtc.ToString("yyyyMMdd-HHmm", CultureInfo.InvariantCulture) + "00.grib2.gz";

    public static IReadOnlyList<string> Urls(DateTime timeUtc) => new[]
    {
        NoaaBase + FileName(timeUtc),
        AwsBase + timeUtc.ToString("yyyyMMdd", CultureInfo.InvariantCulture) + "/" + FileName(timeUtc)
    };

    /// <summary>The window of the flag for a frame time; throws when neither server has the file or it cannot be read.</summary>
    public async Task<PrecipTypeGrid> GridAsync(DateTime timeUtc, (double LonMin, double LatMin, double LonMax, double LatMax) bounds, CancellationToken ct)
    {
        var grib = await GribAsync(timeUtc, ct).ConfigureAwait(false);
        return PrecipTypeGrid.Parse(grib, bounds);
    }

    private async Task<byte[]> GribAsync(DateTime timeUtc, CancellationToken ct)
    {
        lock (_lock)
        {
            if (_cache.TryGetValue(timeUtc, out var cached))
            {
                return cached;
            }
        }

        Exception? last = null;
        foreach (var url in Urls(timeUtc))
        {
            try
            {
                var gz = await _http.GetFileAsync(url, ct).ConfigureAwait(false);
                var grib = Gunzip(gz);
                lock (_lock)
                {
                    _cache[timeUtc] = grib;
                    foreach (var old in _cache.Keys.OrderByDescending(t => t).Skip(Keep).ToList())
                    {
                        _cache.Remove(old);
                    }
                }

                return grib;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                last = ex;
                _logger.LogDebug(ex, "JellyStations radar: precipitation type {Url} failed", url);
            }
        }

        throw new InvalidOperationException("No precipitation type file for " + timeUtc.ToString("HH:mm", CultureInfo.InvariantCulture) + " UTC" + (last is null ? string.Empty : ": " + last.Message), last);
    }

    /// <summary>The file is served gzipped as it is stored (no Content-Encoding), so it is unpacked here; a plain GRIB2 body is passed through.</summary>
    public static byte[] Gunzip(byte[] body)
    {
        if (body.Length < 2 || body[0] != 0x1F || body[1] != 0x8B)
        {
            return body;
        }

        using var input = new MemoryStream(body);
        using var gzip = new GZipStream(input, CompressionMode.Decompress);
        using var output = new MemoryStream();
        gzip.CopyTo(output);
        return output.ToArray();
    }
}
