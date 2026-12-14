using Jellyfin.Plugin.JellyStations.Streaming;
using Xunit;

namespace Jellyfin.Plugin.JellyStations.Tests.Streaming;

public class PrerollReaderTests
{
    private const long Hz = 90_000;

    private static byte[] Packet(long? pcrBase, byte marker = 0)
    {
        var p = new byte[188];
        p[0] = 0x47;
        p[1] = 0x01;
        p[2] = 0x00;
        if (pcrBase.HasValue)
        {
            p[3] = 0x30;
            p[4] = 7;
            p[5] = 0x10;
            var b = pcrBase.Value;
            p[6] = (byte)(b >> 25);
            p[7] = (byte)(b >> 17);
            p[8] = (byte)(b >> 9);
            p[9] = (byte)(b >> 1);
            p[10] = (byte)((b & 1) << 7);
        }
        else
        {
            p[3] = 0x10;
        }

        p[187] = marker;
        return p;
    }

    /// <summary>A stream of packets with a PCR every <paramref name="step"/> seconds, each followed by a payload packet.</summary>
    private static byte[] Stream(double seconds, double step, long firstPcr = 0)
    {
        var bytes = new List<byte>();
        var n = (int)Math.Round(seconds / step);
        for (var i = 0; i < n; i++)
        {
            bytes.AddRange(Packet((firstPcr + (long)(i * step * Hz)) % (1L << 33), (byte)(i % 251)));
            bytes.AddRange(Packet(null, (byte)(i % 251)));
        }

        return bytes.ToArray();
    }

    /// <summary>Hands out at most one TS packet per read, like a pipe filled a little at a time.</summary>
    private sealed class TrickleStream : MemoryStream
    {
        public TrickleStream(byte[] data)
            : base(data)
        {
        }

        public override int Read(byte[] buffer, int offset, int count) => base.Read(buffer, offset, Math.Min(count, 188));

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
            => base.ReadAsync(buffer[..Math.Min(buffer.Length, 188)], cancellationToken);
    }

    private static async Task WaitFilled(PrerollReader reader)
    {
        var until = DateTime.UtcNow.AddSeconds(5);
        while (!reader.IsFilled && DateTime.UtcNow < until)
        {
            await Task.Delay(10);
        }

        Assert.True(reader.IsFilled);
    }

    private static async Task<byte[]> ReadAll(PrerollReader reader)
    {
        var all = new List<byte>();
        await foreach (var chunk in reader.ReadAllAsync(CancellationToken.None))
        {
            Assert.Equal(0, chunk.Length % 188);
            all.AddRange(chunk.ToArray());
        }

        return all.ToArray();
    }

    [Fact]
    public async Task Start_HoldsTheSpanAndLeavesTheRestInThePipe()
    {
        var data = Stream(10, 0.1);
        var source = new TrickleStream(data);
        var reader = new PrerollReader(source);
        reader.Start(TimeSpan.FromSeconds(3), long.MaxValue, CancellationToken.None);
        await WaitFilled(reader);

        Assert.InRange(reader.Held.TotalSeconds, 3.0, 3.11);
        Assert.False(reader.EndedEarly);
        // Read ahead only as far as the span: most of the ten seconds is still waiting in the source.
        Assert.True(source.Position < data.Length / 2);

        Assert.Equal(data, await ReadAll(reader));
    }

    [Fact]
    public async Task Start_StopsAtTheByteCap()
    {
        var data = Stream(10, 0.1);
        var source = new TrickleStream(data);
        var reader = new PrerollReader(source);
        reader.Start(TimeSpan.FromSeconds(30), 188 * 10, CancellationToken.None);
        await WaitFilled(reader);

        Assert.Equal(188 * 10, reader.HeldBytes);
        Assert.Equal(data, await ReadAll(reader));
    }

    [Fact]
    public async Task Start_OutputShorterThanTheSpan_EndsEarlyWithEverythingHeld()
    {
        var data = Stream(1, 0.1);
        var reader = new PrerollReader(new TrickleStream(data));
        reader.Start(TimeSpan.FromSeconds(3), long.MaxValue, CancellationToken.None);
        await WaitFilled(reader);

        Assert.True(reader.EndedEarly);
        Assert.Equal(data, await ReadAll(reader));
    }

    [Fact]
    public async Task Start_CountsAcrossThePcrWrap()
    {
        var data = Stream(10, 0.1, firstPcr: (1L << 33) - Hz);
        var reader = new PrerollReader(new TrickleStream(data));
        reader.Start(TimeSpan.FromSeconds(3), long.MaxValue, CancellationToken.None);
        await WaitFilled(reader);

        Assert.InRange(reader.Held.TotalSeconds, 3.0, 3.11);
        Assert.Equal(data, await ReadAll(reader));
    }

    [Fact]
    public async Task WithoutStart_ReadsStraightThrough()
    {
        var data = Stream(2, 0.1);
        var reader = new PrerollReader(new TrickleStream(data));
        Assert.Equal(data, await ReadAll(reader));
    }

    [Fact]
    public async Task Pacer_CarriesOnAcrossAWarmHandover()
    {
        // One run ends at 5 s on its clock; the warm start's timestamps begin where it ended. The same pacer
        // takes both, so the position runs on instead of restarting (which would reset its clock).
        var pacer = new TsPacer { Lead = TimeSpan.FromSeconds(100) };
        foreach (var run in new[] { Stream(5, 0.5, firstPcr: 1000 * Hz), Stream(5, 0.5, firstPcr: 1005 * Hz) })
        {
            var reader = new PrerollReader(new TrickleStream(run));
            await foreach (var chunk in reader.ReadAllAsync(CancellationToken.None))
            {
                await pacer.PaceAsync(chunk, CancellationToken.None);
            }
        }

        Assert.InRange(pacer.Position.TotalSeconds, 9.49, 9.51);
        Assert.InRange(pacer.LastPcrSeconds!.Value, 1009.49, 1009.51);
    }
}
