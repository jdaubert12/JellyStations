using System.Globalization;

namespace Jellyfin.Plugin.JellyStations.Streaming;

/// <summary>
/// Watches the channel's MPEG-TS on its way out for anything that pulls sound and picture apart. Every audio PES
/// carries a timestamp and a number of AAC frames, so the sound must carry on exactly where the previous PES ended.
/// Where it does not, the stream has a hole (players that play sound sample after sample close it by playing the
/// rest early) or an overlap (they play the rest late). Such slips add up over a session, and a client that keeps
/// its decoder running across a reconnect keeps them, so they are summed here as the drift a continuously playing
/// player would show. Also notes how each run's first audio timestamp sits against its first video one.
/// Only timestamps are seen: a file whose sound is out of step with its picture inside the file is not detected.
/// </summary>
public sealed class AvSyncMonitor
{
    /// <summary>The PIDs the restreamer's ffmpeg runs write (-streamid 0:256, 1:257).</summary>
    public const int VideoPid = 256;

    public const int AudioPid = 257;

    private const int TsPacket = 188;
    private const long Hz = 90_000;
    private const long Wrap = 1L << 33;

    /// <summary>A slip this small is timestamp rounding.</summary>
    private const long ToleranceTicks = Hz / 1000;

    /// <summary>A jump this large is a restart (a cold start after a gap), which players treat as a discontinuity, not a slip.</summary>
    private const long JumpTicks = Hz;

    /// <summary>Drift beyond this, either way, is worth a warning: about where lip sync starts to show.</summary>
    public const double NoticeableDriftMs = 60;

    private readonly object _gate = new();
    private readonly Action<string>? _onIssue;
    private readonly List<byte> _pes = new(4096);
    private long _pesPts = -1;
    private bool _pesOpen;

    private long _expected = -1;
    private string _runTitle = string.Empty;
    private bool _runFresh;
    private long _runFirstVideo = -1;
    private int _runVideoSeen;
    private long _runFirstAudio = -1;

    private double _driftMs;
    private int _joins;
    private int _overlaps;
    private int _gaps;
    private int _jumps;
    private int _inProgram;
    private string? _lastIssue;
    private DateTime? _lastIssueUtc;

    /// <param name="onIssue">Called (on the pump's thread) with a line describing each slip, for the log.</param>
    public AvSyncMonitor(Action<string>? onIssue = null)
    {
        _onIssue = onIssue;
    }

    /// <summary>A new ffmpeg run's output follows from here: its first audio PES is a join.</summary>
    public void BeginRun(string title)
    {
        lock (_gate)
        {
            FlushPes();
            _runTitle = title;
            _runFresh = true;
            _runFirstVideo = -1;
            _runVideoSeen = 0;
            _runFirstAudio = -1;
        }
    }

    /// <summary>Feeds TS packets (aligned to packet boundaries) in the order they go out.</summary>
    public void Observe(ReadOnlySpan<byte> data)
    {
        lock (_gate)
        {
            for (var i = 0; i + TsPacket <= data.Length; i += TsPacket)
            {
                Packet(data.Slice(i, TsPacket));
            }
        }
    }

    public AvSyncSnapshot Snapshot()
    {
        lock (_gate)
        {
            return new AvSyncSnapshot(Math.Round(_driftMs, 1), _joins, _overlaps, _gaps, _jumps, _inProgram, _lastIssue, _lastIssueUtc);
        }
    }

    private void Packet(ReadOnlySpan<byte> p)
    {
        if (p[0] != 0x47)
        {
            return;
        }

        var pid = ((p[1] & 0x1F) << 8) | p[2];
        if (pid != AudioPid && pid != VideoPid)
        {
            return;
        }

        var pusi = (p[1] & 0x40) != 0;
        var afc = (p[3] >> 4) & 0x3;
        if ((afc & 0x1) == 0)
        {
            return;
        }

        var start = 4;
        if ((afc & 0x2) != 0)
        {
            start += 1 + p[4];
        }

        if (start >= TsPacket)
        {
            return;
        }

        var payload = p[start..];
        if (pid == VideoPid)
        {
            if (pusi && PesPts(payload, out var vpts, out _) && _runVideoSeen < 8)
            {
                // The first few PES of a run: with B-frames the earliest timestamp is not always the first one sent.
                _runVideoSeen++;
                _runFirstVideo = _runFirstVideo < 0 || Delta(vpts, _runFirstVideo) < 0 ? vpts : _runFirstVideo;
            }

            return;
        }

        if (pusi)
        {
            FlushPes();
            if (PesPts(payload, out var apts, out var headerEnd))
            {
                _pesOpen = true;
                _pesPts = apts;
                _pes.Clear();
                Append(payload[headerEnd..]);
            }

            return;
        }

        if (_pesOpen)
        {
            Append(payload);
        }
    }

    private void Append(ReadOnlySpan<byte> bytes)
    {
        foreach (var b in bytes)
        {
            _pes.Add(b);
        }
    }

    /// <summary>One whole audio PES: its timestamp against where the sound so far ended.</summary>
    private void FlushPes()
    {
        if (!_pesOpen)
        {
            return;
        }

        _pesOpen = false;
        var (samples, rate) = AdtsSamples(System.Runtime.InteropServices.CollectionsMarshal.AsSpan(_pes));
        if (samples == 0 || rate == 0)
        {
            return;
        }

        var pts = _pesPts;
        var join = _runFresh;
        _runFresh = false;
        if (join)
        {
            _runFirstAudio = pts;
        }

        if (_expected >= 0)
        {
            var delta = Delta(pts, _expected);
            if (Math.Abs(delta) > ToleranceTicks)
            {
                Slip(delta, join);
            }
            else if (join)
            {
                _joins++;
            }
        }

        if (join && _runFirstVideo >= 0)
        {
            var skew = Delta(pts, _runFirstVideo);
            // The priming frame starts up to a frame (21 ms) before the picture; much more is worth a note.
            if (Math.Abs(skew) > Hz / 10)
            {
                Issue(string.Create(CultureInfo.InvariantCulture, $"{_runTitle}: sound starts {Ms(skew):0} ms {(skew > 0 ? "after" : "before")} the picture"), count: false);
            }
        }

        _expected = (pts + samples * Hz / rate) % Wrap;
    }

    private void Slip(long delta, bool join)
    {
        var ms = Ms(delta);
        if (Math.Abs(delta) >= JumpTicks)
        {
            _jumps++;
            if (join)
            {
                _joins++;
            }

            return;
        }

        // An overlap makes a continuously playing player late by its length; a hole makes it early.
        _driftMs -= ms;
        string where;
        if (join)
        {
            _joins++;
            where = "at the start of " + _runTitle;
        }
        else
        {
            _inProgram++;
            where = "inside " + _runTitle;
        }

        if (delta < 0)
        {
            _overlaps++;
        }
        else
        {
            _gaps++;
        }

        Issue(string.Create(CultureInfo.InvariantCulture, $"audio {(delta < 0 ? "overlaps" : "has a hole of")} {Math.Abs(ms):0.0} ms {where} (sound now {Math.Abs(_driftMs):0} ms {(_driftMs >= 0 ? "late" : "early")} for players that play it continuously)"), count: true);
    }

    private void Issue(string text, bool count)
    {
        if (count)
        {
            _lastIssue = text;
            _lastIssueUtc = DateTime.UtcNow;
        }

        _onIssue?.Invoke(text);
    }

    private static double Ms(long ticks) => ticks * 1000.0 / Hz;

    /// <summary>a - b on the 33-bit timestamp circle.</summary>
    private static long Delta(long a, long b)
    {
        var d = (a - b) % Wrap;
        if (d > Wrap / 2)
        {
            d -= Wrap;
        }
        else if (d < -Wrap / 2)
        {
            d += Wrap;
        }

        return d;
    }

    /// <summary>Reads a PES header's PTS; false when the payload does not start a PES or carries no PTS.</summary>
    internal static bool PesPts(ReadOnlySpan<byte> pes, out long pts, out int headerEnd)
    {
        pts = -1;
        headerEnd = 0;
        if (pes.Length < 14 || pes[0] != 0 || pes[1] != 0 || pes[2] != 1)
        {
            return false;
        }

        if ((pes[7] & 0x80) == 0)
        {
            return false;
        }

        headerEnd = 9 + pes[8];
        if (headerEnd > pes.Length)
        {
            return false;
        }

        pts = ((long)(pes[9] & 0x0E) << 29) | ((long)pes[10] << 22) | ((long)(pes[11] & 0xFE) << 14) | ((long)pes[12] << 7) | ((long)pes[13] >> 1);
        return true;
    }

    private static readonly int[] AdtsRates = { 96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350 };

    /// <summary>The samples in a run of ADTS frames, and their rate; (0, 0) when the data is not ADTS.</summary>
    internal static (long Samples, int Rate) AdtsSamples(ReadOnlySpan<byte> data)
    {
        long samples = 0;
        var rate = 0;
        var i = 0;
        while (i + 7 <= data.Length)
        {
            if (data[i] != 0xFF || (data[i + 1] & 0xF6) != 0xF0)
            {
                break;
            }

            var rateIndex = (data[i + 2] >> 2) & 0xF;
            if (rateIndex >= AdtsRates.Length)
            {
                break;
            }

            rate = AdtsRates[rateIndex];
            var length = ((data[i + 3] & 0x3) << 11) | (data[i + 4] << 3) | (data[i + 5] >> 5);
            if (length < 7)
            {
                break;
            }

            samples += 1024L * ((data[i + 6] & 0x3) + 1);
            i += length;
        }

        return (samples, rate);
    }
}

/// <summary>What <see cref="AvSyncMonitor"/> has seen this session.</summary>
/// <param name="DriftMs">How far a player that plays the sound continuously is now behind (positive) or ahead of the picture.</param>
/// <param name="Joins">Program changes checked.</param>
/// <param name="Overlaps">Places the sound overlapped what came before.</param>
/// <param name="Gaps">Holes in the sound shorter than a second.</param>
/// <param name="Jumps">Restarts (a second or more): discontinuities rather than slips.</param>
/// <param name="InProgram">Slips inside a run rather than at a join.</param>
public sealed record AvSyncSnapshot(double DriftMs, int Joins, int Overlaps, int Gaps, int Jumps, int InProgram, string? LastIssue, DateTime? LastIssueUtc);
