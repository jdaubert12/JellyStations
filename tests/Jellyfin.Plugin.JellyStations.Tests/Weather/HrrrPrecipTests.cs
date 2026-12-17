using Jellyfin.Plugin.JellyStations.Scheduling;
using Jellyfin.Plugin.JellyStations.Weather.Radar;
using Jellyfin.Plugin.JellyStations.Weather.Screens;
using SkiaSharp;
using Xunit;

namespace Jellyfin.Plugin.JellyStations.Tests.Weather;

/// <summary>
/// The fixture is the four categorical fields of a real HRRR sub-hourly file (the 13 UTC run of 2026-12-17,
/// minute 75), cut out by the byte range its .idx gives. The expected counts and coordinates were read from the
/// same bytes with ECMWF's eccodes 2.50.1, so these tests check the decoder against a reference implementation.
/// </summary>
public class HrrrPrecipTests
{
    private static byte[] Fixture(string name) => File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", "Weather", name));

    private static readonly string[] FileOrder = { "CSNOW", "CICEP", "CFRZR", "CRAIN" };

    [Fact]
    public void Decoder_MatchesEccodes_FieldByField()
    {
        var messages = Grib2.Messages(Fixture("hrrr-subh-precip-type.grib2"));
        Assert.Equal(4, messages.Count);

        // Points flagged 1 in each field, as eccodes reads them.
        var expected = new[] { 67319, 587, 1417, 79376 };
        for (var m = 0; m < 4; m++)
        {
            var grid = LambertGrid.From(messages[m]);
            Assert.Equal((1799, 1059), (grid.Nx, grid.Ny));
            var values = Grib2.DecodeComplex(messages[m], grid.Nx * grid.Ny);
            Assert.Equal(expected[m], values.Count(v => v > 0.5f));
            Assert.All(values, v => Assert.True(v is 0f or 1f, FileOrder[m] + " has " + v));
        }
    }

    [Theory]
    [InlineData(0, 21.138123000000004, 237.28047200000003)]
    [InlineData(1, 21.145110036041064, 237.30713867972588)]
    [InlineData(1798, 21.140546625419137, 287.7102815089707)]
    [InlineData(1799, 21.162994585730825, 237.272975010993)]
    [InlineData(1905140, 47.84219502248866, 299.08280722816215)]
    [InlineData(952570, 38.49724665100051, 262.494023308958)]
    [InlineData(123456, 25.94029254311592, 269.09767879622603)]
    [InlineData(987654, 35.06135583036163, 232.4856798893907)]
    [InlineData(1500000, 45.0793682215674, 282.9241735762321)]
    [InlineData(900400, 37.71488621710812, 262.52818860313766)]
    public void Lambert_PutsEccodesCoordinatesOnTheirGridPoints(int index, double latitude, double longitude)
    {
        var grid = LambertGrid.From(Grib2.Messages(Fixture("hrrr-subh-precip-type.grib2"))[0]);
        Assert.Equal(index, grid.IndexOf(latitude, longitude - 360));
        Assert.Equal(index, grid.IndexOf(latitude, longitude));
    }

    [Fact]
    public void Lambert_IsOffTheGridOutsideIt()
    {
        var grid = LambertGrid.From(Grib2.Messages(Fixture("hrrr-subh-precip-type.grib2"))[0]);
        Assert.Equal(-1, grid.IndexOf(64.8, -147.7)); // Fairbanks
        Assert.Equal(-1, grid.IndexOf(21.3, -157.9)); // Honolulu
        Assert.True(grid.IndexOf(42.36, -71.06) >= 0);
    }

    [Fact]
    public void Kinds_CombineTheFourFields()
    {
        var grid = HrrrPrecipGrid.Parse(Fixture("hrrr-subh-precip-type.grib2"), FileOrder);
        var counts = new int[4];
        var lambert = grid.Grid;

        Assert.Equal(PrecipKind.Ice, HrrrPrecipGrid.KindOf(snow: false, sleet: false, freezingRain: true, rain: false));
        Assert.Equal(PrecipKind.Ice, HrrrPrecipGrid.KindOf(snow: false, sleet: true, freezingRain: false, rain: false));
        Assert.Equal(PrecipKind.Ice, HrrrPrecipGrid.KindOf(snow: true, sleet: false, freezingRain: false, rain: true));
        Assert.Equal(PrecipKind.Snow, HrrrPrecipGrid.KindOf(snow: true, sleet: false, freezingRain: false, rain: false));
        Assert.Equal(PrecipKind.Rain, HrrrPrecipGrid.KindOf(snow: false, sleet: false, freezingRain: false, rain: true));
        Assert.Equal(PrecipKind.None, HrrrPrecipGrid.KindOf(snow: false, sleet: false, freezingRain: false, rain: false));

        for (var j = 0; j < lambert.Ny; j++)
        {
            for (var i = 0; i < lambert.Nx; i++)
            {
                counts[(int)grid.KindAtIndex((j * lambert.Nx) + i)]++;
            }
        }

        // eccodes: ice = CFRZR or CICEP or (CSNOW and CRAIN); snow and rain are the rest of each.
        Assert.Equal(5498, counts[(int)PrecipKind.Ice]);
        Assert.Equal(62941, counts[(int)PrecipKind.Snow]);
        Assert.Equal(75570, counts[(int)PrecipKind.Rain]);
    }

    [Fact]
    public void Kinds_NeedAllFourFields()
    {
        var bytes = Fixture("hrrr-subh-precip-type.grib2");
        Assert.Throws<InvalidDataException>(() => HrrrPrecipGrid.Parse(bytes, new[] { "CSNOW", "CICEP", "CFRZR" }));
        Assert.Throws<InvalidDataException>(() => HrrrPrecipGrid.Parse(bytes, new[] { "CSNOW", "CICEP", "CFRZR", "CSNOW" }));
    }

    [Fact]
    public void Decoder_RefusesOtherPacking()
    {
        // The MRMS flag is PNG packed on a lat/lon grid: neither the grid nor the packing is HRRR's.
        var mrms = PrecipTypeTests.Grib(new byte[,] { { 3, 6 }, { 4, 3 } });
        var message = Grib2.Messages(mrms)[0];
        Assert.Throws<InvalidDataException>(() => LambertGrid.From(message));
        Assert.Throws<InvalidDataException>(() => Grib2.DecodeComplex(message, 4));
        Assert.Throws<InvalidDataException>(() => Grib2.Messages("<Error>NoSuchKey</Error>"u8.ToArray()));
    }

    [Fact]
    public void Index_GivesOneRangeForTheFourNeighbouringFields()
    {
        var idx = System.Text.Encoding.ASCII.GetString(Fixture("hrrr-subh-excerpt.idx"));
        var (ranges, order) = HrrrPrecipSource.Ranges(idx, 75);

        Assert.Equal(new[] { "CSNOW", "CICEP", "CFRZR", "CRAIN" }, order);
        Assert.Equal(new (long, long?)[] { (26822365, 26883541) }, ranges);
        Assert.Equal(26883542 - 26822365, Fixture("hrrr-subh-precip-type.grib2").Length);
        Assert.Throws<InvalidDataException>(() => HrrrPrecipSource.Ranges(idx, 90));
    }

    [Fact]
    public void Index_SplitsRangesAroundOtherRecords_AndRunsTheLastToTheEnd()
    {
        const string idx = "1:0:d=2026121713:CRAIN:surface:anl:\n2:100:d=2026121713:TMP:surface:anl:\n3:250:d=2026121713:CSNOW:surface:anl:\n4:300:d=2026121713:CICEP:surface:anl:\n5:420:d=2026121713:CFRZR:surface:anl:\n";
        var (ranges, order) = HrrrPrecipSource.Ranges(idx, 0);

        Assert.Equal(new[] { "CRAIN", "CSNOW", "CICEP", "CFRZR" }, order);
        Assert.Equal(new (long, long?)[] { (0, 99), (250, null) }, ranges);
    }

    [Fact]
    public void Files_AreTheSubHourlyFileHoldingTheMinute()
    {
        var run = new DateTime(2026, 12, 17, 13, 0, 0, DateTimeKind.Utc);
        Assert.Equal("https://noaa-hrrr-bdp-pds.s3.amazonaws.com/hrrr.20261217/conus/hrrr.t13z.wrfsubhf00.grib2", HrrrPrecipSource.FileUrl(run, 0));
        Assert.EndsWith("wrfsubhf01.grib2", HrrrPrecipSource.FileUrl(run, 15));
        Assert.EndsWith("wrfsubhf01.grib2", HrrrPrecipSource.FileUrl(run, 60));
        Assert.EndsWith("wrfsubhf02.grib2", HrrrPrecipSource.FileUrl(run, 75));
        Assert.EndsWith("wrfsubhf18.grib2", HrrrPrecipSource.FileUrl(run, 1080));
        Assert.Equal("anl", HrrrPrecipSource.Label(0));
        Assert.Equal("75 min fcst", HrrrPrecipSource.Label(75));
    }

    [Fact]
    public void Hrrr_PaintsEachKindInItsRamp_AndDropsTheHaze()
    {
        using var bitmap = new SKBitmap(5, 1, SKColorType.Rgba8888, SKAlphaType.Premul);
        bitmap.SetPixel(0, 0, new SKColor(0x4F, 0x84, 0xB6)); // 12 dBZ
        bitmap.SetPixel(1, 0, new SKColor(0x4F, 0x84, 0xB6));
        bitmap.SetPixel(2, 0, new SKColor(0x4F, 0x84, 0xB6));
        bitmap.SetPixel(3, 0, new SKColor(0x09, 0x73, 0x0C)); // 32 dBZ
        bitmap.SetPixel(4, 0, new SKColor(124, 137, 175)); // 2 dBZ, nothing falling

        HrrrSource.Recolour(bitmap, (x, _) => x switch { 0 => PrecipKind.Rain, 1 => PrecipKind.Snow, 2 => PrecipKind.Ice, 3 => PrecipKind.Ice, _ => PrecipKind.None });

        Assert.Equal(RadarColours.At(12), bitmap.GetPixel(0, 0));
        Assert.Equal(RadarColours.SnowAt(12), bitmap.GetPixel(1, 0));
        Assert.Equal(RadarColours.At(12, PrecipKind.Ice), bitmap.GetPixel(2, 0));
        Assert.Equal(RadarColours.At(32, PrecipKind.Ice), bitmap.GetPixel(3, 0));
        Assert.Equal(0, bitmap.GetPixel(4, 0).Alpha);
    }

    [Fact]
    public void Hrrr_KeepsFaintEchoesWhereSomethingIsFalling()
    {
        using var bitmap = new SKBitmap(3, 1, SKColorType.Rgba8888, SKAlphaType.Premul);
        for (var x = 0; x < 3; x++)
        {
            bitmap.SetPixel(x, 0, new SKColor(124, 137, 175)); // 2 dBZ
        }

        HrrrSource.Recolour(bitmap, (x, _) => x switch { 0 => PrecipKind.Snow, 1 => PrecipKind.Ice, _ => PrecipKind.None });

        Assert.Equal(RadarColours.SnowAt(11), bitmap.GetPixel(0, 0));
        Assert.Equal(RadarColours.At(11, PrecipKind.Ice), bitmap.GetPixel(1, 0));
        Assert.Equal(0, bitmap.GetPixel(2, 0).Alpha);
    }

    [Fact]
    public void LiveRadar_TakesIceFromTheModel_ButKeepsObservedSnow()
    {
        Assert.Equal(PrecipKind.Ice, MrmsSource.Combine(PrecipKind.Rain, PrecipKind.Ice));
        Assert.Equal(PrecipKind.Ice, MrmsSource.Combine(PrecipKind.None, PrecipKind.Ice));
        Assert.Equal(PrecipKind.Snow, MrmsSource.Combine(PrecipKind.Snow, PrecipKind.Ice));
        Assert.Equal(PrecipKind.Rain, MrmsSource.Combine(PrecipKind.Rain, PrecipKind.Snow));
        Assert.Equal(PrecipKind.Snow, MrmsSource.Combine(PrecipKind.Snow, PrecipKind.Rain));
        Assert.Equal(PrecipKind.None, MrmsSource.Combine(PrecipKind.None, PrecipKind.Rain));
    }

    [Fact]
    public void LiveRadar_AsksTheNewestRunsForTheNearestQuarterHour()
    {
        var c = HrrrPrecipSource.Candidates(new DateTime(2026, 12, 17, 15, 36, 0, DateTimeKind.Utc)).ToList();

        Assert.Equal(HrrrPrecipSource.ValidAtRuns + 1, c.Count);
        Assert.Equal((new DateTime(2026, 12, 17, 15, 0, 0, DateTimeKind.Utc), 30), c[0]);
        Assert.Equal((new DateTime(2026, 12, 17, 14, 0, 0, DateTimeKind.Utc), 90), c[1]);
        Assert.Equal((new DateTime(2026, 12, 17, 11, 0, 0, DateTimeKind.Utc), 270), c[^1]);
        Assert.Equal(45, HrrrPrecipSource.Candidates(new DateTime(2026, 12, 17, 15, 42, 0, DateTimeKind.Utc)).First().Minute);
        Assert.Equal(0, HrrrPrecipSource.Candidates(new DateTime(2026, 12, 17, 15, 6, 0, DateTimeKind.Utc)).First().Minute);
    }

    [Fact]
    public void IceRamp_IsPink()
    {
        for (var dbz = 11.0; dbz <= 60; dbz += 0.5)
        {
            var c = RadarColours.At(dbz, PrecipKind.Ice);
            Assert.True(c.Red > c.Green && c.Blue > c.Green, dbz + " dBZ is " + c);
        }
    }

    [Fact]
    public void Legend_HasABarPerKindTheSourceTellsApart()
    {
        Assert.Equal(new[] { PrecipKind.Rain, PrecipKind.Snow, PrecipKind.Ice }, WeatherPainter.LegendRows(MrmsSource.SourceId, WeatherScreenKind.Radar));
        Assert.Equal(new[] { PrecipKind.Rain, PrecipKind.Snow, PrecipKind.Ice }, WeatherPainter.LegendRows(HrrrSource.SourceId, WeatherScreenKind.ForecastRadar));
        Assert.Empty(WeatherPainter.LegendRows(RainViewerSource.SourceId, WeatherScreenKind.Radar));
    }
}
