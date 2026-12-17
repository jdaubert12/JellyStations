using System.Buffers.Binary;
using System.IO.Compression;

namespace Jellyfin.Plugin.JellyStations.Weather.Radar;

/// <summary>What is falling at a spot, as far as the radar picture needs to know.</summary>
public enum PrecipKind : byte
{
    /// <summary>No precipitation, or no coverage: an echo there is painted as rain.</summary>
    None = 0,
    Rain = 1,
    Snow = 2,

    /// <summary>Freezing rain, sleet, or rain and snow together: a wintry mix.</summary>
    Ice = 3
}

/// <summary>
/// A window of NOAA's MRMS precipitation flag (PrecipFlag_00.00), read from its GRIB2 file. MRMS sends it on a
/// regular latitude/longitude grid (GRIB2 grid template 3.0) packed as a PNG (data template 5.41), so the data
/// section is an ordinary 8-bit grey PNG, read here row by row (SkiaSharp cannot decode a PNG by rows, and the
/// whole grid would be 24.5 MB); only the rows down to the window's bottom are read.
/// The flag's codes: 3 is snow, 1, 6, 7, 10, 91 and 96 are kinds of rain (warm, convective, with hail, cool,
/// tropical), 0 is none and -3 is no coverage. MRMS has no freezing rain or sleet code.
/// </summary>
public sealed class PrecipTypeGrid
{
    private readonly byte[] _kinds;

    private PrecipTypeGrid(double north, double west, double stepLat, double stepLon, int width, int height, byte[] kinds)
    {
        North = north;
        West = west;
        StepLat = stepLat;
        StepLon = stepLon;
        Width = width;
        Height = height;
        _kinds = kinds;
    }

    /// <summary>Latitude of the centre of the window's top row.</summary>
    public double North { get; }

    /// <summary>Longitude (-180..180) of the centre of the window's left column.</summary>
    public double West { get; }

    public double StepLat { get; }

    public double StepLon { get; }

    public int Width { get; }

    public int Height { get; }

    /// <summary>The kind at the grid cell nearest a coordinate; <see cref="PrecipKind.None"/> outside the window.</summary>
    public PrecipKind At(double latitude, double longitude)
    {
        var row = (int)Math.Round((North - latitude) / StepLat);
        var col = (int)Math.Round((longitude - West) / StepLon);
        if (row < 0 || row >= Height || col < 0 || col >= Width)
        {
            return PrecipKind.None;
        }

        return (PrecipKind)_kinds[(row * Width) + col];
    }

    /// <summary>The kind an MRMS precipitation flag code stands for.</summary>
    public static PrecipKind KindOf(int code) => code switch
    {
        3 => PrecipKind.Snow,
        > 0 => PrecipKind.Rain,
        _ => PrecipKind.None
    };

    /// <summary>
    /// Reads the part of a (decompressed) PrecipFlag GRIB2 message that covers <paramref name="bounds"/>, in degrees
    /// with longitudes -180..180. Anything this reader does not expect (another grid, packing or bit depth) throws
    /// <see cref="InvalidDataException"/> rather than painting the wrong colours.
    /// </summary>
    public static PrecipTypeGrid Parse(byte[] grib, (double LonMin, double LatMin, double LonMax, double LatMax) bounds)
    {
        var data = grib.AsSpan();
        if (data.Length < 16 || !data[..4].SequenceEqual("GRIB"u8) || data[7] != 2)
        {
            throw new InvalidDataException("Not a GRIB2 message");
        }

        int? ni = null, nj = null;
        double la1 = 0, lo1 = 0, di = 0, dj = 0;
        float r = 0;
        int e = 0, d = 0;
        int? pngOffset = null, pngLength = null;
        var pos = 16;
        while (pos + 5 <= data.Length)
        {
            if (data.Slice(pos, 4).SequenceEqual("7777"u8))
            {
                break;
            }

            var length = (int)BinaryPrimitives.ReadUInt32BigEndian(data.Slice(pos, 4));
            if (length < 5 || pos + length > data.Length)
            {
                throw new InvalidDataException("A GRIB2 section runs past the end of the message");
            }

            var s = data.Slice(pos, length);
            switch (s[4])
            {
                case 3:
                    Require(length >= 72 && BinaryPrimitives.ReadUInt16BigEndian(s[12..]) == 0, "the grid is not a latitude/longitude grid");
                    // Angles are in millionths of a degree unless the grid names another unit (basic angle / subdivisions).
                    var basicAngle = BinaryPrimitives.ReadUInt32BigEndian(s[38..]);
                    var subdivisions = BinaryPrimitives.ReadUInt32BigEndian(s[42..]);
                    var unit = basicAngle is 0 or 0xFFFFFFFF || subdivisions is 0 or 0xFFFFFFFF ? 1e-6 : (double)basicAngle / subdivisions;
                    Require(s[71] == 0, "the grid is not scanned west to east, north to south");
                    ni = (int)BinaryPrimitives.ReadUInt32BigEndian(s[30..]);
                    nj = (int)BinaryPrimitives.ReadUInt32BigEndian(s[34..]);
                    la1 = SignMagnitude(BinaryPrimitives.ReadUInt32BigEndian(s[46..])) * unit;
                    lo1 = Longitude(SignMagnitude(BinaryPrimitives.ReadUInt32BigEndian(s[50..])) * unit);
                    di = BinaryPrimitives.ReadUInt32BigEndian(s[63..]) * unit;
                    dj = BinaryPrimitives.ReadUInt32BigEndian(s[67..]) * unit;
                    break;
                case 5:
                    Require(length >= 21 && BinaryPrimitives.ReadUInt16BigEndian(s[9..]) == 41, "the data is not PNG packed");
                    Require(s[19] == 8, "the data is not 8-bit");
                    r = BinaryPrimitives.ReadSingleBigEndian(s[11..]);
                    e = SignMagnitude(BinaryPrimitives.ReadUInt16BigEndian(s[15..]));
                    d = SignMagnitude(BinaryPrimitives.ReadUInt16BigEndian(s[17..]));
                    break;
                case 6:
                    Require(s[5] == 255, "the data has a bitmap");
                    break;
                case 7:
                    pngOffset = pos + 5;
                    pngLength = length - 5;
                    break;
            }

            pos += length;
        }

        if (ni is not int width || nj is not int height || pngOffset is not int offset || pngLength is not int count || di <= 0 || dj <= 0)
        {
            throw new InvalidDataException("The GRIB2 message has no grid or no data");
        }

        // The window in grid cells, a cell of slack on every side, clamped to the grid.
        var col0 = Math.Clamp((int)Math.Floor((bounds.LonMin - lo1) / di) - 1, 0, width);
        var col1 = Math.Clamp((int)Math.Ceiling((bounds.LonMax - lo1) / di) + 1, 0, width - 1);
        var row0 = Math.Clamp((int)Math.Floor((la1 - bounds.LatMax) / dj) - 1, 0, height);
        var row1 = Math.Clamp((int)Math.Ceiling((la1 - bounds.LatMin) / dj) + 1, 0, height - 1);
        if (col0 > col1 || row0 > row1)
        {
            return new PrecipTypeGrid(la1, lo1, dj, di, 0, 0, Array.Empty<byte>());
        }

        var w = col1 - col0 + 1;
        var h = row1 - row0 + 1;
        var kinds = new byte[w * h];

        // The flag is a handful of codes, so each raw value is turned into a kind once.
        var lookup = new byte[256];
        for (var v = 0; v < 256; v++)
        {
            var code = (int)Math.Round((r + (v * Math.Pow(2, e))) / Math.Pow(10, d));
            lookup[v] = (byte)KindOf(code);
        }

        using var rows = GreyPngRows(grib.AsSpan(offset, count).ToArray(), width, height);
        for (var y = 0; y < row0; y++)
        {
            rows.MoveNext();
        }

        for (var y = 0; y < h; y++)
        {
            if (!rows.MoveNext())
            {
                throw new InvalidDataException("The GRIB2 PNG ended early");
            }

            var row = rows.Current;
            for (var x = 0; x < w; x++)
            {
                kinds[(y * w) + x] = lookup[row[col0 + x]];
            }
        }

        return new PrecipTypeGrid(la1 - (row0 * dj), Longitude(lo1 + (col0 * di)), dj, di, w, h, kinds);
    }

    /// <summary>
    /// The rows of an 8-bit, non-interlaced grey PNG, top first, each undone from its PNG filter. Two rows are
    /// held at a time, so the whole grid (24.5 million cells) is never in memory; the same array is handed out
    /// for every row.
    /// </summary>
    private static IEnumerator<byte[]> GreyPngRows(byte[] png, int width, int height)
    {
        Require(png.Length > 8 && png.AsSpan(0, 8).SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }), "the data is not a PNG");
        var idat = new MemoryStream();
        var pos = 8;
        while (pos + 12 <= png.Length)
        {
            var length = (int)BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(pos));
            var type = png.AsSpan(pos + 4, 4);
            Require(length >= 0 && pos + 12 + length <= png.Length, "a PNG chunk runs past the end");
            var body = png.AsSpan(pos + 8, length);
            if (type.SequenceEqual("IHDR"u8))
            {
                Require(
                    BinaryPrimitives.ReadUInt32BigEndian(body) == width && BinaryPrimitives.ReadUInt32BigEndian(body[4..]) == height,
                    "the PNG is not the grid's size");
                Require(body[8] == 8 && body[9] == 0 && body[12] == 0, "the PNG is not 8-bit grey without interlacing");
            }
            else if (type.SequenceEqual("IDAT"u8))
            {
                idat.Write(body);
            }
            else if (type.SequenceEqual("IEND"u8))
            {
                break;
            }

            pos += 12 + length;
        }

        idat.Position = 0;
        using var zlib = new ZLibStream(idat, CompressionMode.Decompress);
        var line = new byte[width + 1];
        var prev = new byte[width];
        var cur = new byte[width];
        for (var y = 0; y < height; y++)
        {
            zlib.ReadExactly(line);
            var filter = line[0];
            for (var x = 0; x < width; x++)
            {
                var raw = line[x + 1];
                var left = x > 0 ? cur[x - 1] : (byte)0;
                var up = prev[x];
                var upLeft = x > 0 ? prev[x - 1] : (byte)0;
                cur[x] = filter switch
                {
                    0 => raw,
                    1 => (byte)(raw + left),
                    2 => (byte)(raw + up),
                    3 => (byte)(raw + ((left + up) >> 1)),
                    4 => (byte)(raw + Paeth(left, up, upLeft)),
                    _ => throw new InvalidDataException("Unexpected precipitation type file: unknown PNG filter " + filter)
                };
            }

            yield return cur;
            (prev, cur) = (cur, prev);
        }
    }

    private static byte Paeth(byte a, byte b, byte c)
    {
        var p = a + b - c;
        var pa = Math.Abs(p - a);
        var pb = Math.Abs(p - b);
        var pc = Math.Abs(p - c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }

    private static void Require(bool condition, string what)
    {
        if (!condition)
        {
            throw new InvalidDataException("Unexpected precipitation type file: " + what);
        }
    }

    // GRIB2 signed integers keep the sign in the top bit.
    private static int SignMagnitude(uint v) => (v & 0x80000000) != 0 ? -(int)(v & 0x7FFFFFFF) : (int)v;

    private static int SignMagnitude(ushort v) => (v & 0x8000) != 0 ? -(v & 0x7FFF) : v;

    private static double Longitude(double lon) => lon > 180 ? lon - 360 : lon;
}
