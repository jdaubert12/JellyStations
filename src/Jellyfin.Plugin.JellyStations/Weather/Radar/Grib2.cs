using System.Buffers.Binary;

namespace Jellyfin.Plugin.JellyStations.Weather.Radar;

/// <summary>
/// Just enough GRIB2 to read NOAA's HRRR categorical precipitation fields: splitting a download into messages,
/// a Lambert conformal grid (grid template 3.30) and complex packing with spatial differencing (data template
/// 5.3). Anything else throws <see cref="InvalidDataException"/> rather than painting the wrong colours.
/// </summary>
public static class Grib2
{
    /// <summary>One GRIB2 message: its sections by number (the last of each, which is all a one-field message has).</summary>
    public sealed class Message
    {
        private readonly byte[] _data;
        private readonly Dictionary<int, (int Offset, int Length)> _sections;

        internal Message(byte[] data, Dictionary<int, (int Offset, int Length)> sections)
        {
            _data = data;
            _sections = sections;
        }

        public bool Has(int section) => _sections.ContainsKey(section);

        public ReadOnlySpan<byte> Section(int section)
            => _sections.TryGetValue(section, out var s) ? _data.AsSpan(s.Offset, s.Length) : throw new InvalidDataException("The GRIB2 message has no section " + section);
    }

    /// <summary>The GRIB2 messages one after another in <paramref name="data"/> (a byte range of a file may hold several).</summary>
    public static IReadOnlyList<Message> Messages(byte[] data)
    {
        var list = new List<Message>();
        var pos = 0;
        while (pos + 16 <= data.Length)
        {
            if (!data.AsSpan(pos, 4).SequenceEqual("GRIB"u8) || data[pos + 7] != 2)
            {
                throw new InvalidDataException("Not a GRIB2 message");
            }

            var total = BinaryPrimitives.ReadUInt64BigEndian(data.AsSpan(pos + 8));
            if (total < 16 || (ulong)pos + total > (ulong)data.Length)
            {
                throw new InvalidDataException("A GRIB2 message runs past the end of the data");
            }

            var end = pos + (int)total;
            var sections = new Dictionary<int, (int, int)>();
            var s = pos + 16;
            while (s + 4 <= end && !data.AsSpan(s, 4).SequenceEqual("7777"u8))
            {
                var length = (int)BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(s));
                if (length < 5 || s + length > end)
                {
                    throw new InvalidDataException("A GRIB2 section runs past the end of its message");
                }

                sections[data[s + 4]] = (s, length);
                s += length;
            }

            list.Add(new Message(data, sections));
            pos = end;
        }

        return list;
    }

    /// <summary>GRIB2 signed integers keep the sign in the top bit.</summary>
    public static int SignMagnitude(uint v) => (v & 0x80000000) != 0 ? -(int)(v & 0x7FFFFFFF) : (int)v;

    public static int SignMagnitude(ushort v) => (v & 0x8000) != 0 ? -(v & 0x7FFF) : v;

    /// <summary>
    /// The values of a field packed with data template 5.3 (complex packing and spatial differencing), in grid
    /// order. Missing values (primary or secondary) come back as NaN. A bitmap (section 6 other than 255) is refused.
    /// </summary>
    public static float[] DecodeComplex(Message message, int count)
    {
        var s5 = message.Section(5);
        Require(s5.Length >= 49 && BinaryPrimitives.ReadUInt16BigEndian(s5[9..]) == 3, "the data is not complex packed with spatial differencing");
        Require(!message.Has(6) || message.Section(6)[5] == 255, "the data has a bitmap");
        Require((int)BinaryPrimitives.ReadUInt32BigEndian(s5[5..]) == count, "the data does not have one value per grid point");

        var r = BinaryPrimitives.ReadSingleBigEndian(s5[11..]);
        var e = SignMagnitude(BinaryPrimitives.ReadUInt16BigEndian(s5[15..]));
        var d = SignMagnitude(BinaryPrimitives.ReadUInt16BigEndian(s5[17..]));
        int nbits = s5[19];
        int missingMode = s5[22];
        var groups = (int)BinaryPrimitives.ReadUInt32BigEndian(s5[31..]);
        int widthRef = s5[35];
        int widthBits = s5[36];
        var lengthRef = (int)BinaryPrimitives.ReadUInt32BigEndian(s5[37..]);
        int lengthIncrement = s5[41];
        var lastLength = (int)BinaryPrimitives.ReadUInt32BigEndian(s5[42..]);
        int lengthBits = s5[46];
        int order = s5[47];
        int extraOctets = s5[48];
        Require(order is 1 or 2, "the spatial differencing is not of order 1 or 2");
        Require(missingMode is 0 or 1 or 2, "unknown missing value management");
        Require(groups > 0 && groups <= count, "the group count is out of range");

        var bits = new BitReader(message.Section(7)[5..]);
        var first = new long[order];
        for (var i = 0; i < order; i++)
        {
            first[i] = bits.ReadSignedOctets(extraOctets);
        }

        var minimum = bits.ReadSignedOctets(extraOctets);

        var refs = new long[groups];
        for (var g = 0; g < groups; g++)
        {
            refs[g] = bits.Read(nbits);
        }

        bits.AlignToByte();
        var widths = new int[groups];
        for (var g = 0; g < groups; g++)
        {
            widths[g] = widthRef + (int)bits.Read(widthBits);
        }

        bits.AlignToByte();
        var lengths = new int[groups];
        var total = 0L;
        for (var g = 0; g < groups; g++)
        {
            // The last group's scaled length is stored too, but its true length is in section 5.
            var scaled = (int)bits.Read(lengthBits);
            lengths[g] = g == groups - 1 ? lastLength : lengthRef + (scaled * lengthIncrement);
            total += lengths[g];
        }

        Require(total == count, "the groups do not add up to the grid");
        bits.AlignToByte();

        // The packed values, group by group; missing ones are flagged and skipped by the differencing.
        var x = new long[count];
        var missing = missingMode == 0 ? null : new bool[count];
        var n = 0;
        var nbitsMissing1 = nbits == 0 ? 0 : (1L << nbits) - 1;
        var nbitsMissing2 = nbits == 0 ? 0 : (1L << nbits) - 2;
        for (var g = 0; g < groups; g++)
        {
            var w = widths[g];
            if (w == 0)
            {
                var groupMissing = missing is not null && nbits > 0 && (refs[g] == nbitsMissing1 || (missingMode == 2 && refs[g] == nbitsMissing2));
                for (var k = 0; k < lengths[g]; k++, n++)
                {
                    x[n] = refs[g];
                    if (groupMissing)
                    {
                        missing![n] = true;
                    }
                }

                continue;
            }

            var m1 = (1L << w) - 1;
            var m2 = (1L << w) - 2;
            for (var k = 0; k < lengths[g]; k++, n++)
            {
                var v = bits.Read(w);
                if (missing is not null && (v == m1 || (missingMode == 2 && v == m2)))
                {
                    missing[n] = true;
                }
                else
                {
                    x[n] = refs[g] + v;
                }
            }
        }

        // Undo the spatial differencing over the values that are not missing.
        var seen = 0;
        long prev1 = 0, prev2 = 0;
        for (var i = 0; i < count; i++)
        {
            if (missing is not null && missing[i])
            {
                continue;
            }

            long v;
            if (seen < order)
            {
                v = first[seen];
            }
            else if (order == 1)
            {
                v = x[i] + minimum + prev1;
            }
            else
            {
                v = x[i] + minimum + (2 * prev1) - prev2;
            }

            x[i] = v;
            prev2 = prev1;
            prev1 = v;
            seen++;
        }

        var scale = Math.Pow(2, e);
        var divide = Math.Pow(10, d);
        var values = new float[count];
        for (var i = 0; i < count; i++)
        {
            values[i] = missing is not null && missing[i] ? float.NaN : (float)((r + (x[i] * scale)) / divide);
        }

        return values;
    }

    internal static void Require(bool condition, string what)
    {
        if (!condition)
        {
            throw new InvalidDataException("Unexpected GRIB2 data: " + what);
        }
    }

    /// <summary>Reads big-endian bit fields, most significant bit first, as GRIB2 packs them.</summary>
    private ref struct BitReader
    {
        private readonly ReadOnlySpan<byte> _data;
        private long _bit;

        public BitReader(ReadOnlySpan<byte> data)
        {
            _data = data;
            _bit = 0;
        }

        public long Read(int count)
        {
            if (count == 0)
            {
                return 0;
            }

            Require(count <= 62 && _bit + count <= (long)_data.Length * 8, "the packed data ends early");
            long v = 0;
            for (var i = 0; i < count; i++)
            {
                var b = _data[(int)(_bit >> 3)];
                v = (v << 1) | (uint)((b >> (7 - (int)(_bit & 7))) & 1);
                _bit++;
            }

            return v;
        }

        public long ReadSignedOctets(int octets)
        {
            var raw = Read(octets * 8);
            var sign = 1L << ((octets * 8) - 1);
            return (raw & sign) != 0 ? -(raw & (sign - 1)) : raw;
        }

        public void AlignToByte() => _bit = (_bit + 7) & ~7L;
    }
}

/// <summary>A GRIB2 Lambert conformal conic grid (template 3.30) on a sphere, as HRRR uses: where a coordinate falls on it.</summary>
public sealed class LambertGrid
{
    private readonly double _n;
    private readonly double _f;
    private readonly double _lov;
    private readonly double _x0;
    private readonly double _y0;

    public LambertGrid(int nx, int ny, double la1, double lo1, double lov, double latin1, double latin2, double dx, double dy, double radius, bool southToNorth)
    {
        Nx = nx;
        Ny = ny;
        Dx = dx;
        Dy = dy;
        Radius = radius;
        SouthToNorth = southToNorth;
        var p1 = Rad(latin1);
        var p2 = Rad(latin2);
        _n = Math.Abs(latin1 - latin2) < 1e-9
            ? Math.Sin(p1)
            : Math.Log(Math.Cos(p1) / Math.Cos(p2)) / Math.Log(Math.Tan((Math.PI / 4) + (p2 / 2)) / Math.Tan((Math.PI / 4) + (p1 / 2)));
        _f = Math.Cos(p1) * Math.Pow(Math.Tan((Math.PI / 4) + (p1 / 2)), _n) / _n;
        _lov = lov;
        (_x0, _y0) = Project(la1, lo1);
    }

    public int Nx { get; }

    public int Ny { get; }

    public double Dx { get; }

    public double Dy { get; }

    public double Radius { get; }

    /// <summary>True when the first row is the southernmost (scanning mode bit 2, as HRRR sends it).</summary>
    public bool SouthToNorth { get; }

    /// <summary>Reads grid template 3.30 from section 3.</summary>
    public static LambertGrid From(Grib2.Message message)
    {
        var s = message.Section(3);
        Grib2.Require(s.Length >= 81 && BinaryPrimitives.ReadUInt16BigEndian(s[12..]) == 30, "the grid is not Lambert conformal");
        var radius = s[14] switch
        {
            0 => 6367470.0,
            6 => 6371229.0,
            1 => BinaryPrimitives.ReadUInt32BigEndian(s[16..]) / Math.Pow(10, s[15]),
            _ => throw new InvalidDataException("Unexpected GRIB2 data: the earth is not a sphere of known size")
        };
        int scan = s[64];
        Grib2.Require((scan & 0b1110_0000) is 0b0100_0000 or 0, "the grid is not scanned west to east by rows");
        Grib2.Require(s[63] == 0, "the grid is not on a north polar projection");
        static double Deg(ReadOnlySpan<byte> b) => Grib2.SignMagnitude(BinaryPrimitives.ReadUInt32BigEndian(b)) / 1e6;
        return new LambertGrid(
            (int)BinaryPrimitives.ReadUInt32BigEndian(s[30..]),
            (int)BinaryPrimitives.ReadUInt32BigEndian(s[34..]),
            Deg(s[38..]),
            Lon(Deg(s[42..])),
            Lon(Deg(s[51..])),
            Deg(s[65..]),
            Deg(s[69..]),
            BinaryPrimitives.ReadUInt32BigEndian(s[55..]) / 1000.0,
            BinaryPrimitives.ReadUInt32BigEndian(s[59..]) / 1000.0,
            radius,
            (scan & 0b0100_0000) != 0);
    }

    /// <summary>The index (row-major in the file's order) of the grid point nearest a coordinate, or -1 off the grid.</summary>
    public int IndexOf(double latitude, double longitude)
    {
        var (x, y) = Project(latitude, longitude);
        var i = (int)Math.Round((x - _x0) / Dx);
        var j = (int)Math.Round((y - _y0) / Dy);
        if (!SouthToNorth)
        {
            j = -j;
        }

        return i < 0 || i >= Nx || j < 0 || j >= Ny ? -1 : (j * Nx) + i;
    }

    private (double X, double Y) Project(double latitude, double longitude)
    {
        var rho = Radius * _f / Math.Pow(Math.Tan((Math.PI / 4) + (Rad(latitude) / 2)), _n);
        var dl = Lon(longitude - _lov);
        var theta = _n * Rad(dl);
        return (rho * Math.Sin(theta), -rho * Math.Cos(theta));
    }

    private static double Rad(double deg) => deg * Math.PI / 180;

    private static double Lon(double lon)
    {
        while (lon > 180)
        {
            lon -= 360;
        }

        while (lon < -180)
        {
            lon += 360;
        }

        return lon;
    }
}
