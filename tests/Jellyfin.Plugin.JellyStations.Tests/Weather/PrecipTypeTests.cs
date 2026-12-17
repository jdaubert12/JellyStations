using System.Buffers.Binary;
using System.IO.Compression;
using Jellyfin.Plugin.JellyStations.Weather.Radar;
using SkiaSharp;
using Xunit;

namespace Jellyfin.Plugin.JellyStations.Tests.Weather;

public class PrecipTypeTests
{
    // Raw PNG values as MRMS stores them: code = raw - 3.
    private const byte NoCoverage = 0;
    private const byte NoPrecip = 3;
    private const byte WarmRain = 4;
    private const byte Snow = 6;
    private const byte CoolRain = 13;

    /// <summary>A PrecipFlag-shaped GRIB2 message: lat/lon grid from (north, west), 0.01 degree cells, PNG packed with R = -3.</summary>
    public static byte[] Grib(byte[,] raw, double north = 45.0, double west = -100.0, double step = 0.01, ushort packing = 41, byte bits = 8)
    {
        var height = raw.GetLength(0);
        var width = raw.GetLength(1);
        byte[] png;
        using (var bitmap = new SKBitmap(new SKImageInfo(width, height, SKColorType.Gray8, SKAlphaType.Opaque)))
        {
            for (var y = 0; y < height; y++)
            {
                for (var x = 0; x < width; x++)
                {
                    bitmap.SetPixel(x, y, new SKColor(raw[y, x], raw[y, x], raw[y, x]));
                }
            }

            using var image = SKImage.FromBitmap(bitmap);
            using var data = image.Encode(SKEncodedImageFormat.Png, 100);
            png = data.ToArray();
        }

        var s3 = new byte[72];
        BinaryPrimitives.WriteUInt32BigEndian(s3, 72);
        s3[4] = 3;
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(6), (uint)(width * height));
        BinaryPrimitives.WriteUInt16BigEndian(s3.AsSpan(12), 0);
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(30), (uint)width);
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(34), (uint)height);
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(46), (uint)Math.Round(north * 1e6));
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(50), (uint)Math.Round((west + 360) * 1e6));
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(55), (uint)Math.Round((north - ((height - 1) * step)) * 1e6));
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(59), (uint)Math.Round((west + 360 + ((width - 1) * step)) * 1e6));
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(63), (uint)Math.Round(step * 1e6));
        BinaryPrimitives.WriteUInt32BigEndian(s3.AsSpan(67), (uint)Math.Round(step * 1e6));
        s3[71] = 0;

        var s5 = new byte[21];
        BinaryPrimitives.WriteUInt32BigEndian(s5, 21);
        s5[4] = 5;
        BinaryPrimitives.WriteUInt32BigEndian(s5.AsSpan(5), (uint)(width * height));
        BinaryPrimitives.WriteUInt16BigEndian(s5.AsSpan(9), packing);
        BinaryPrimitives.WriteSingleBigEndian(s5.AsSpan(11), -3f);
        s5[19] = bits;

        var s6 = new byte[] { 0, 0, 0, 6, 6, 255 };
        var s7 = new byte[5 + png.Length];
        BinaryPrimitives.WriteUInt32BigEndian(s7, (uint)s7.Length);
        s7[4] = 7;
        png.CopyTo(s7, 5);

        var s1 = new byte[21];
        BinaryPrimitives.WriteUInt32BigEndian(s1, 21);
        s1[4] = 1;

        using var ms = new MemoryStream();
        ms.Write("GRIB"u8);
        ms.Write(new byte[] { 0, 0, 209, 2 });
        ms.Write(new byte[8]);
        foreach (var s in new[] { s1, s3, s5, s6, s7 })
        {
            ms.Write(s);
        }

        ms.Write("7777"u8);
        var bytes = ms.ToArray();
        BinaryPrimitives.WriteUInt64BigEndian(bytes.AsSpan(8), (ulong)bytes.Length);
        return bytes;
    }

    private static byte[,] Field(int width, int height, Func<int, int, byte> value)
    {
        var raw = new byte[height, width];
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width; x++)
            {
                raw[y, x] = value(x, y);
            }
        }

        return raw;
    }

    [Theory]
    [InlineData(3, PrecipKind.Snow)]
    [InlineData(1, PrecipKind.Rain)]
    [InlineData(6, PrecipKind.Rain)]
    [InlineData(7, PrecipKind.Rain)]
    [InlineData(10, PrecipKind.Rain)]
    [InlineData(91, PrecipKind.Rain)]
    [InlineData(96, PrecipKind.Rain)]
    [InlineData(0, PrecipKind.None)]
    [InlineData(-3, PrecipKind.None)]
    public void Codes_MeanRainSnowOrNothing(int code, PrecipKind kind) => Assert.Equal(kind, PrecipTypeGrid.KindOf(code));

    [Fact]
    public void Grid_ReadsTheCellsUnderEachCoordinate()
    {
        // West half snow, east half rain, a dry top row and an uncovered bottom row.
        var raw = Field(40, 20, (x, y) => y == 0 ? NoPrecip : y == 19 ? NoCoverage : x < 20 ? Snow : (x % 2 == 0 ? WarmRain : CoolRain));
        var grid = PrecipTypeGrid.Parse(Grib(raw), (-101, 44, -99, 46));

        Assert.Equal(PrecipKind.Snow, grid.At(44.95, -99.95));
        Assert.Equal(PrecipKind.Rain, grid.At(44.95, -99.70));
        Assert.Equal(PrecipKind.Rain, grid.At(44.95, -99.71));
        Assert.Equal(PrecipKind.None, grid.At(45.0, -99.9));
        Assert.Equal(PrecipKind.None, grid.At(44.81, -99.9));
        Assert.Equal(PrecipKind.None, grid.At(30, -99.9));
        Assert.Equal(PrecipKind.None, grid.At(44.95, -80));
    }

    [Fact]
    public void Grid_DecodesOnlyTheWindowButKeepsItsPlace()
    {
        var raw = Field(200, 100, (x, y) => x >= 150 && y >= 60 ? Snow : WarmRain);
        var grid = PrecipTypeGrid.Parse(Grib(raw), (-98.6, 44.3, -98.4, 44.5));

        Assert.True(grid.Width < 40 && grid.Height < 40, grid.Width + "x" + grid.Height);
        Assert.Equal(PrecipKind.Snow, grid.At(44.35, -98.45));
        Assert.Equal(PrecipKind.Rain, grid.At(44.45, -98.45));
        Assert.Equal(PrecipKind.Rain, grid.At(44.35, -98.55));
    }

    [Fact]
    public void Grid_OutsideTheWindowIsEmpty()
    {
        var grid = PrecipTypeGrid.Parse(Grib(Field(10, 10, (_, _) => Snow)), (10, 10, 11, 11));
        Assert.Equal(PrecipKind.None, grid.At(10.5, 10.5));
    }

    [Fact]
    public void Grid_RefusesWhatItDoesNotUnderstand()
    {
        var raw = Field(10, 10, (_, _) => Snow);
        Assert.Throws<InvalidDataException>(() => PrecipTypeGrid.Parse(Grib(raw, packing: 3), (-101, 44, -99, 46)));
        Assert.Throws<InvalidDataException>(() => PrecipTypeGrid.Parse(Grib(raw, bits: 16), (-101, 44, -99, 46)));
        Assert.Throws<InvalidDataException>(() => PrecipTypeGrid.Parse("<html>Not found</html>"u8.ToArray(), (-101, 44, -99, 46)));
    }

    [Fact]
    public void Source_NamesTheFilesByTime_AndUnpacksThem()
    {
        var time = new DateTime(2026, 12, 17, 14, 36, 0, DateTimeKind.Utc);
        Assert.Equal(
            new[]
            {
                "https://mrms.ncep.noaa.gov/2D/PrecipFlag/MRMS_PrecipFlag_00.00_20261217-143600.grib2.gz",
                "https://noaa-mrms-pds.s3.amazonaws.com/CONUS/PrecipFlag_00.00/20261217/MRMS_PrecipFlag_00.00_20261217-143600.grib2.gz"
            },
            PrecipTypeSource.Urls(time));

        var grib = Grib(Field(4, 4, (_, _) => Snow));
        using var ms = new MemoryStream();
        using (var gz = new GZipStream(ms, CompressionLevel.Fastest, leaveOpen: true))
        {
            gz.Write(grib);
        }

        Assert.Equal(grib, PrecipTypeSource.Gunzip(ms.ToArray()));
        Assert.Equal(grib, PrecipTypeSource.Gunzip(grib));
    }

    [Fact]
    public void Mrms_PaintsSnowInTheSnowRamp()
    {
        using var bitmap = new SKBitmap(3, 1, SKColorType.Rgba8888, SKAlphaType.Premul);
        bitmap.SetPixel(0, 0, new SKColor(158, 158, 249)); // 12 dBZ
        bitmap.SetPixel(1, 0, new SKColor(158, 158, 249));
        bitmap.SetPixel(2, 0, new SKColor(0, 242, 0)); // 32 dBZ

        MrmsSource.Recolour(bitmap, (x, _) => x == 1 ? PrecipKind.Rain : PrecipKind.Snow);

        Assert.Equal(RadarColours.SnowAt(12), bitmap.GetPixel(0, 0));
        Assert.Equal(RadarColours.At(12), bitmap.GetPixel(1, 0));
        Assert.Equal(RadarColours.SnowAt(32), bitmap.GetPixel(2, 0));
    }

    [Fact]
    public void Mrms_LooksUpTheKindUnderEachPixel()
    {
        // Snow west of -71.0, rain east of it, around Boston.
        var raw = Field(400, 300, (x, _) => x < 200 ? Snow : WarmRain);
        var grid = PrecipTypeGrid.Parse(Grib(raw, north: 43.86, west: -73.0), (-74, 40, -69, 44));
        var viewport = new RadarViewport(42.36, -71.06, 8, RadarViewport.MapWidth, RadarViewport.MapHeight);
        var kindAt = RadarColours.KindsFor(viewport, grid.At);

        // A data pixel at zoom 7 is about 0.011 degrees of longitude.
        var midX = viewport.DataWidth / 2;
        var midY = viewport.DataHeight / 2;
        Assert.Equal(PrecipKind.Snow, kindAt(midX, midY));
        Assert.Equal(PrecipKind.Snow, kindAt(midX + 3, midY));
        Assert.Equal(PrecipKind.Rain, kindAt(midX + 8, midY));
        Assert.Equal(PrecipKind.Rain, kindAt(midX + 30, midY));
        Assert.Equal(PrecipKind.None, kindAt(10, midY));
    }

    [Fact]
    public void SnowRamp_IsBlue_FromLightToDeep()
    {
        Assert.Equal(RadarColours.Ramp.Length, RadarColours.SnowRamp.Length);
        for (var dbz = 11.0; dbz <= 35; dbz += 0.5)
        {
            var c = RadarColours.SnowAt(dbz);
            Assert.True(c.Blue > c.Green && c.Blue > c.Red, dbz + " dBZ is " + c);
        }

        Assert.True(RadarColours.SnowAt(12).Red > RadarColours.SnowAt(30).Red, "light snow is paler than heavy snow");
    }
}
