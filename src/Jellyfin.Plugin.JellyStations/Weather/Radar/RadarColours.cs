using SkiaSharp;

namespace Jellyfin.Plugin.JellyStations.Weather.Radar;

/// <summary>
/// The colours every US radar picture is painted in, so the live loop, the forecast and the legend read alike.
/// It is the NWS NEXRAD ramp except at the light end: there the NWS colours are steel blue and pale cyan, which on
/// television reads as snow, so light rain is a soft green that deepens into the ramp's green at 21 dBZ.
/// Snow, where MRMS flags it, has its own ramp in blues: snow echoes are weaker than rain for the same amount
/// falling, so the snow ramp runs from pale blue to deep blue over 11 to 35 dBZ and only then into violet.
/// Ice (freezing rain, sleet or a rain and snow mix) is pink, as forecasters paint it.
/// </summary>
public static class RadarColours
{
    // 11 to 21 dBZ.
    private static readonly uint[] LightRain =
    {
        0x86CF8A, 0x82CF88, 0x7ED085, 0x7AD083, 0x76D081, 0x72D17E, 0x6ED17C, 0x6AD17A, 0x66D277, 0x62D275,
        0x5ED272, 0x59D370, 0x55D36E, 0x51D46B, 0x4DD469, 0x49D467, 0x45D564, 0x41D562, 0x3DD560, 0x39D65D,
        0x35D65B
    };


    // The Mesonet's published composite_n0q table (GIS/rasters.php), 11 dBZ to 80 dBZ in half-dBZ steps.
    private static readonly uint[] NexradRamp =
    {
        0x4A76AE, 0x4D7DB2, 0x4F84B6, 0x518BBB, 0x5699C3, 0x599FC7, 0x5BA6CB, 0x5EADCF, 0x60B4D4, 0x62BBD8,
        0x65C2DC, 0x67C9E0, 0x6AD0E4, 0x6FD6E8, 0x68D6D7, 0x59D6B3, 0x52D6A2, 0x4BD690, 0x43D67E, 0x3CD66D,
        0x35D65B, 0x11D518, 0x11D117, 0x10CD17, 0x10C816, 0x10C416, 0x0FBC15, 0x0FB714, 0x0EB314, 0x0EAF13,
        0x0EAB13, 0x0DA612, 0x0DA212, 0x0D9E11, 0x0C9911, 0x0C9510, 0x0C9110, 0x0B880F, 0x0B840E, 0x0A800E,
        0x0A7C0D, 0x0A770D, 0x09730C, 0x096F0C, 0x096B0B, 0x08660B, 0x08620A, 0x095E09, 0x327308, 0x467D08,
        0x5B8807, 0x6F9207, 0x849D06, 0x98A806, 0xADB205, 0xC1BD05, 0xD6C704, 0xEAD204, 0xFFE200, 0xFFD800,
        0xFFD300, 0xFFCE00, 0xFFC900, 0xFFC400, 0xFFC000, 0xFFBB00, 0xFFB600, 0xFFB100, 0xFFAC00, 0xFFA700,
        0xFFA200, 0xFF9900, 0xFF9400, 0xFF8F00, 0xFF8A00, 0xFF8500, 0xFF8000, 0xFF0000, 0xF80000, 0xF10000,
        0xEA0000, 0xE30000, 0xD50000, 0xCD0000, 0xC60000, 0xBF0000, 0xB80000, 0xB10000, 0xAA0000, 0xA30000,
        0x9B0000, 0x940000, 0x8D0000, 0x7F0000, 0x780000, 0x710000, 0xFFFFFF, 0xFFF5FF, 0xFFEAFF, 0xFFDFFF,
        0xFFD4FF, 0xFFC9FF, 0xFFBEFF, 0xFFB3FF, 0xFF9DFF, 0xFF92FF, 0xFF75FF, 0xFC6BFD, 0xF960FA, 0xF656F7,
        0xF34BF4, 0xF040F1, 0xED36EF, 0xEA2BEC, 0xE720E9, 0xE10BE3, 0xB200FF, 0xAC00FC, 0xA400F7, 0x9B00F4,
        0x9300EF, 0x8800EA, 0x8300E8, 0x7900E2, 0x7200DD, 0x6900DB, 0x05ECF0, 0x05EBF0, 0x05EAF0, 0x05DDE0,
        0x05DCE0, 0x05DBE0, 0x05CDD0, 0x05CCD0, 0x04BDC0, 0x04BCC0, 0x04BBC0, 0x04AEB0, 0x04ADB0
    };

    // The same table from -32 dBZ to 10.5 dBZ.
    private static readonly uint[] N0qBelowFirst =
    {
        0x85718F, 0x85728F, 0x86738D, 0x87758B, 0x87768B, 0x887789, 0x897987, 0x897A87, 0x8A7B85, 0x8B7D84,
        0x8B7E84, 0x8C7F82, 0x8D8180, 0x8D8280, 0x8E837E, 0x8F847C, 0x8F857C, 0x90877B, 0x918879, 0x918979,
        0x928B77, 0x938D75, 0x969153, 0x989457, 0x9B975B, 0x9D9A60, 0xA09D64, 0xA3A068, 0xA5A36D, 0xA8A671,
        0xAAA976, 0xADAC7A, 0xB0AF7E, 0xB2B283, 0xB7B88C, 0xBABB90, 0xBDBE94, 0xBFC199, 0xC2C49D, 0xC4C7A2,
        0xC7CAA6, 0xCACDAA, 0xCCD0AF, 0xD2D4B4, 0xCFD2B4, 0xC9CCB4, 0xC6C9B4, 0xC3C7B4, 0xC0C4B4, 0xBDC1B4,
        0xB9BEB4, 0xB6BBB4, 0xB3B9B4, 0xB0B6B4, 0xADB3B4, 0xAAB0B4, 0xA4ABB4, 0xA0A8B4, 0x9DA5B4, 0x9AA2B4,
        0x97A0B4, 0x949DB4, 0x919AB4, 0x949BB5, 0x9098B4, 0x8C95B3, 0x8892B2, 0x808CB0, 0x7C89AF, 0x7886AE,
        0x7483AC, 0x7080AB, 0x6C7DAA, 0x6779A9, 0x6376A8, 0x5F73A7, 0x5B70A6, 0x576DA4, 0x4F67A2, 0x4B64A1,
        0x4761A0, 0x435E9F, 0x415B9E, 0x4361A2, 0x4568A6, 0x486FAA
    };

    // dBZ and colour stops the snow ramp is drawn between.
    private static readonly (double Dbz, uint Rgb)[] SnowStops =
    {
        (11, 0xA6D8FF), (16, 0x7DBEFF), (21, 0x4F97F5), (26, 0x2A6CE0), (31, 0x1C44B8), (36, 0x3A2CA6), (42, 0x7B3FD0), (50, 0xC27BF5), (80, 0xE9C8FF)
    };

    private static readonly (double Dbz, uint Rgb)[] IceStops =
    {
        (11, 0xF9C4E4), (18, 0xF29AD2), (25, 0xE868BC), (32, 0xD63AA2), (40, 0xB51F86), (50, 0x86106A), (80, 0x5E0A4C)
    };

    /// <summary>Lightest echo painted at all; the live mosaic is transparent below it.</summary>
    public const double FirstDbz = 11;

    /// <summary>The ramp from <see cref="FirstDbz"/> to 80 dBZ in half-dBZ steps.</summary>
    public static readonly uint[] Ramp = BuildRamp();

    /// <summary>The snow ramp, on the same steps as <see cref="Ramp"/>.</summary>
    public static readonly uint[] SnowRamp = BuildStopsRamp(SnowStops);

    /// <summary>The ice ramp, on the same steps as <see cref="Ramp"/>.</summary>
    public static readonly uint[] IceRamp = BuildStopsRamp(IceStops);

    /// <summary>The colour of a reflectivity, clamped to the ramp.</summary>
    public static SKColor At(double dbz)
    {
        var i = (int)Math.Round((dbz - FirstDbz) * 2);
        return new SKColor(0xFF000000 | Ramp[Math.Clamp(i, 0, Ramp.Length - 1)]);
    }

    /// <summary>The snow colour of a reflectivity, clamped to the ramp.</summary>
    public static SKColor SnowAt(double dbz) => At(dbz, PrecipKind.Snow);

    /// <summary>The colour of a reflectivity for a kind of precipitation (rain colours for <see cref="PrecipKind.None"/>).</summary>
    public static SKColor At(double dbz, PrecipKind kind)
    {
        var ramp = RampFor(kind);
        var i = (int)Math.Round((dbz - FirstDbz) * 2);
        return new SKColor(0xFF000000 | ramp[Math.Clamp(i, 0, ramp.Length - 1)]);
    }

    public static uint[] RampFor(PrecipKind kind) => kind switch
    {
        PrecipKind.Snow => SnowRamp,
        PrecipKind.Ice => IceRamp,
        _ => Ramp
    };

    /// <summary>
    /// Repaints the ramp colours a tile service drew (<paramref name="steps"/>: its colour to the step on the ramp,
    /// or -1 for an echo fainter than the ramp) in the ramp of the kind <paramref name="kindAt"/> gives for each
    /// pixel; rain where it is null. A faint echo is dropped unless <paramref name="kindAt"/> says something is
    /// falling there (a model's light snow is often under 11 dBZ), when it takes the lightest colour of its kind.
    /// Colours not in <paramref name="steps"/> are left as they are.
    /// </summary>
    public static void Repaint(SKBitmap bitmap, IReadOnlyDictionary<uint, int> steps, Func<int, int, PrecipKind>? kindAt)
    {
        var pixels = bitmap.Pixels;
        var width = bitmap.Width;
        for (var i = 0; i < pixels.Length; i++)
        {
            var p = pixels[i];
            if (p.Alpha == 0xFF && steps.TryGetValue((uint)p & 0xFFFFFF, out var step))
            {
                var kind = kindAt is null ? PrecipKind.Rain : kindAt(i % width, i / width);
                if (step < 0)
                {
                    if (kindAt is null || kind == PrecipKind.None)
                    {
                        pixels[i] = SKColors.Transparent;
                        continue;
                    }

                    step = 0;
                }

                pixels[i] = new SKColor(0xFF000000 | RampFor(kind)[step]);
            }
        }

        bitmap.Pixels = pixels;
    }

    /// <summary>The kind under each pixel of a viewport's data image, from a lookup by latitude and longitude; each row's latitude and each column's longitude are worked out once.</summary>
    public static Func<int, int, PrecipKind> KindsFor(RadarViewport viewport, Func<double, double, PrecipKind> at)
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

        return (x, y) => x < lons.Length && y < lats.Length ? at(lats[y], lons[x]) : PrecipKind.None;
    }

    /// <summary>The Mesonet's composite_n0q colours (its NEXRAD and HRRR tiles) as steps on the ramp; echoes below <see cref="FirstDbz"/> are -1, dropped.</summary>
    public static readonly IReadOnlyDictionary<uint, int> N0qSteps = BuildN0qSteps();

    private static uint[] BuildRamp()
    {
        var ramp = (uint[])NexradRamp.Clone();
        Array.Copy(LightRain, ramp, LightRain.Length);
        return ramp;
    }

    private static Dictionary<uint, int> BuildN0qSteps()
    {
        var map = new Dictionary<uint, int>();
        foreach (var c in N0qBelowFirst)
        {
            map[c] = -1;
        }

        for (var i = 0; i < NexradRamp.Length; i++)
        {
            map[NexradRamp[i]] = i;
        }

        return map;
    }

    private static uint[] BuildStopsRamp((double Dbz, uint Rgb)[] stops)
    {
        var ramp = new uint[NexradRamp.Length];
        for (var i = 0; i < ramp.Length; i++)
        {
            var dbz = FirstDbz + (i * 0.5);
            var k = 1;
            while (k < stops.Length - 1 && stops[k].Dbz < dbz)
            {
                k++;
            }

            var (d0, c0) = stops[k - 1];
            var (d1, c1) = stops[k];
            var t = Math.Clamp((dbz - d0) / (d1 - d0), 0, 1);
            uint Mix(int shift) => (uint)Math.Round((((c0 >> shift) & 0xFF) * (1 - t)) + (((c1 >> shift) & 0xFF) * t)) << shift;
            ramp[i] = Mix(16) | Mix(8) | Mix(0);
        }

        return ramp;
    }
}
