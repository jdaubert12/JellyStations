using Jellyfin.Plugin.JellyStations.Models;
using Jellyfin.Plugin.JellyStations.Streaming;
using Xunit;

namespace Jellyfin.Plugin.JellyStations.Tests.Streaming;

public class AudioContinuityTests
{
    private static readonly EncodingProfile Profile = new() { Width = 1280, Height = 720, Fps = 30 };

    [Fact]
    public void FirstRun_PrimingFrameStartsAtTheOffset_AndTheSoundEndsOnAWholeFrameWithinTheLength()
    {
        var w = FfmpegArgsBuilder.AudioWindow.Plan(null, TimeSpan.FromSeconds(100), TimeSpan.FromSeconds(10));

        Assert.Equal(1024, w.StartSample);
        Assert.Equal(0, (w.EndSample - w.StartSample) % 1024);
        Assert.InRange(480_000 - w.EndSample, 0, 1023);
        Assert.Equal(100 * 48_000 + w.EndSample, w.EndAbsolute);
    }

    [Fact]
    public void ChainedRuns_EachStartsWhereTheLastEnded_AndNeverDriftsMoreThanAFrame()
    {
        long? cursor = null;
        var offset = TimeSpan.Zero;
        var rng = new Random(7);
        for (var i = 0; i < 500; i++)
        {
            // Odd lengths, as programs and bumpers have, to the 100 ns.
            var length = TimeSpan.FromTicks(rng.NextInt64(TimeSpan.FromSeconds(5).Ticks, TimeSpan.FromMinutes(30).Ticks));
            var w = FfmpegArgsBuilder.AudioWindow.Plan(cursor, offset, length);
            var offsetSamples = FfmpegArgsBuilder.AudioWindow.Samples(offset);
            if (cursor is { } c)
            {
                // The priming frame (the 1024 samples before StartSample) begins where the last run's sound ended:
                // exactly, or under a millisecond later when the rounded offsets leave the end that far behind.
                Assert.InRange(offsetSamples + w.StartSample - 1024 - c, 0, 48);
            }

            Assert.InRange(w.StartSample, 0, 2048);
            Assert.Equal(0, (w.EndSample - w.StartSample) % 1024);
            Assert.True(w.EndSample <= FfmpegArgsBuilder.AudioWindow.Samples(length), "the sound must not outlast -t");
            cursor = w.EndAbsolute;
            offset += length;
            Assert.InRange(FfmpegArgsBuilder.AudioWindow.Samples(offset) - cursor.Value, -48, 1024 + 48);
        }
    }

    [Fact]
    public void AColdStartAfterAGap_StartsAfresh()
    {
        var w = FfmpegArgsBuilder.AudioWindow.Plan(48_000 * 50, TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(10));
        Assert.Equal(1024, w.StartSample);
    }

    [Fact]
    public void ForSource_WithAWindow_TrimsTheSoundToIt_AndASilentFileKeepsItsWholePicture()
    {
        var w = FfmpegArgsBuilder.AudioWindow.Plan(null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(30));
        var args = FfmpegArgsBuilder.ForSource("/m/a.mkv", hasAudio: false, null, null, TimeSpan.Zero, TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(10), Profile, audio: w);

        Assert.Equal("aresample=async=1:first_pts=0,apad,atrim=start_sample=1024:end_sample=" + w.EndSample, args[args.IndexOf("-af") + 1]);
        Assert.DoesNotContain("-shortest", args);
    }

    [Fact]
    public void ForSlate_WithAWindow_TrimsTheSilenceToIt()
    {
        var w = FfmpegArgsBuilder.AudioWindow.Plan(null, TimeSpan.Zero, TimeSpan.FromSeconds(30));
        var args = FfmpegArgsBuilder.ForSlate(TimeSpan.FromSeconds(30), TimeSpan.Zero, Profile, "#000000", null, null, w);
        Assert.EndsWith(w.Filter(), args[args.IndexOf("-af") + 1], StringComparison.Ordinal);
    }

    [Fact]
    public void Window_AfterAnOutputSeek_LiesThatMuchLaterOnTheGraphsClock()
    {
        var w = new FfmpegArgsBuilder.AudioWindow(512, 512 + 1024 * 10, 0);
        Assert.Equal("atrim=start_sample=" + (512 + 96_000) + ":end_sample=" + (512 + 10_240 + 96_000), w.Filter(TimeSpan.FromSeconds(2)));
    }

    // ---- the monitor ----

    /// <summary>TS packets for one audio PES: a PTS and <paramref name="frames"/> ADTS frames of 1024 samples at 48 kHz.</summary>
    private static byte[] AudioPes(long pts, int frames, int pid = AvSyncMonitor.AudioPid)
    {
        var payload = new List<byte> { 0, 0, 1, 0xC0, 0, 0, 0x80, 0x80, 5 };
        payload.Add((byte)(0x21 | ((pts >> 29) & 0x0E)));
        payload.Add((byte)(pts >> 22));
        payload.Add((byte)(0x01 | ((pts >> 14) & 0xFE)));
        payload.Add((byte)(pts >> 7));
        payload.Add((byte)(0x01 | ((pts << 1) & 0xFE)));
        for (var f = 0; f < frames; f++)
        {
            const int len = 20;
            payload.AddRange(new byte[] { 0xFF, 0xF1, (byte)(1 << 6 | 3 << 2 | 0), (byte)(2 << 6 | (len >> 11)), (byte)((len >> 3) & 0xFF), (byte)(((len & 7) << 5) | 0x1F), 0xFC });
            payload.AddRange(new byte[len - 7]);
        }

        var packets = new List<byte>();
        var first = true;
        var i = 0;
        while (i < payload.Count)
        {
            var take = Math.Min(184, payload.Count - i);
            var p = new byte[188];
            p[0] = 0x47;
            p[1] = (byte)((first ? 0x40 : 0) | (pid >> 8));
            p[2] = (byte)pid;
            if (take == 184)
            {
                p[3] = 0x10;
                payload.CopyTo(i, p, 4, 184);
            }
            else
            {
                // Adaptation field stuffing to fill the packet.
                p[3] = 0x30;
                var af = 184 - take - 1;
                p[4] = (byte)af;
                if (af > 0)
                {
                    p[5] = 0;
                    for (var k = 6; k < 5 + af; k++)
                    {
                        p[k] = 0xFF;
                    }
                }

                payload.CopyTo(i, p, 5 + af, take);
            }

            packets.AddRange(p);
            i += take;
            first = false;
        }

        return packets.ToArray();
    }

    [Fact]
    public void Monitor_ContinuousSound_ShowsNoDrift()
    {
        var m = new AvSyncMonitor();
        m.BeginRun("A");
        m.Observe(AudioPes(90_000, 3));
        m.Observe(AudioPes(90_000 + 3 * 1920, 3));
        m.BeginRun("B");
        m.Observe(AudioPes(90_000 + 6 * 1920, 2));
        m.BeginRun("C");

        var s = m.Snapshot();
        Assert.Equal(0, s.DriftMs);
        Assert.Equal(0, s.Overlaps + s.Gaps);
        Assert.Equal(1, s.Joins);
    }

    [Fact]
    public void Monitor_AnOverlapAtAProgramChange_AddsUpAsLateSound()
    {
        var issues = new List<string>();
        var m = new AvSyncMonitor(issues.Add);
        long pts = 900_000;
        for (var run = 0; run < 4; run++)
        {
            m.BeginRun("Run " + run);
            // Each run starts 1920 + 480 ticks (26.7 ms) before the previous one's sound ended: the old priming overlap.
            m.Observe(AudioPes(pts, 10));
            pts += 10 * 1920 - 2400;
        }

        m.BeginRun("end");
        var s = m.Snapshot();
        Assert.Equal(3, s.Overlaps);
        Assert.Equal(80.0, s.DriftMs);
        Assert.Contains(issues, i => i.Contains("overlaps 26.7 ms at the start of Run 1", StringComparison.Ordinal));
    }

    [Fact]
    public void Monitor_AHoleMakesSoundEarly_AndARestartIsNotCountedAsDrift()
    {
        var m = new AvSyncMonitor();
        m.BeginRun("A");
        m.Observe(AudioPes(0, 5));
        m.BeginRun("B");
        m.Observe(AudioPes(5 * 1920 + 900, 5));   // 10 ms hole
        m.BeginRun("C");
        m.Observe(AudioPes(5 * 1920 + 900 + 5 * 1920 + 5 * 90_000, 5)); // 5 s restart
        m.BeginRun("D");

        var s = m.Snapshot();
        Assert.Equal(-10.0, s.DriftMs);
        Assert.Equal(1, s.Gaps);
        Assert.Equal(1, s.Jumps);
    }

    [Fact]
    public void Health_WarnsOnceTheDriftIsNoticeable()
    {
        var snapshot = new EncoderSnapshot
        {
            RequestedDecoder = string.Empty,
            VideoEncoder = "libx264",
            AvSync = new AvSyncSnapshot(80, 4, 3, 0, 0, 0, "audio overlaps 26.7 ms", DateTime.UtcNow)
        };
        var verdict = StreamHealth.Assess(snapshot, DateTime.UtcNow);
        Assert.Equal("warn", verdict.State);
        Assert.Contains(verdict.Problems, p => p.Contains("80 ms behind", StringComparison.Ordinal));

        var quiet = StreamHealth.Assess(new EncoderSnapshot { VideoEncoder = "libx264", AvSync = new AvSyncSnapshot(10, 4, 1, 0, 0, 0, null, null) }, DateTime.UtcNow);
        Assert.Equal("ok", quiet.State);
    }
}
