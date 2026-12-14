using System.Runtime.CompilerServices;

namespace Jellyfin.Plugin.JellyStations.Streaming;

/// <summary>
/// An encoder's MPEG-TS output as packet-aligned chunks. <see cref="Start"/> reads ahead before the output is wanted:
/// the encoder gets through its start-up (open, seek, decoder and encoder set-up) and its first seconds are held in
/// memory, after which it waits on the pipe. <see cref="ReadAllAsync"/> hands out the held chunks first and then reads on.
/// Without <see cref="Start"/> it is a plain reader.
/// </summary>
public sealed class PrerollReader
{
    private const long PcrHz = 90_000;
    private const long PcrWrap = 1L << 33;

    private readonly Stream _source;
    private readonly TsAligner _aligner = new();
    private readonly byte[] _buffer = new byte[32 * 1024];
    private readonly List<ReadOnlyMemory<byte>> _held = new();
    private Task _fill = Task.CompletedTask;
    private bool _ended;
    private long _firstPcr = -1;
    private long _heldTicks;
    private long _heldBytes;

    public PrerollReader(Stream source)
    {
        _source = source;
    }

    /// <summary>Stream time held so far (from the first to the newest PCR read ahead).</summary>
    public TimeSpan Held => TimeSpan.FromTicks(Interlocked.Read(ref _heldTicks));

    /// <summary>Bytes held so far.</summary>
    public long HeldBytes => Interlocked.Read(ref _heldBytes);

    /// <summary>True once the read-ahead is over: enough held, the cap reached, or the encoder's output ended.</summary>
    public bool IsFilled => _fill.IsCompleted;

    /// <summary>True when the output ended during the read-ahead (the encoder exited or failed before its turn).</summary>
    public bool EndedEarly => _fill.IsCompleted && _ended;

    /// <summary>Starts reading ahead until <paramref name="span"/> of stream time or <paramref name="maxBytes"/> is held.</summary>
    public void Start(TimeSpan span, long maxBytes, CancellationToken ct)
    {
        _fill = FillAsync(span, maxBytes, ct);
    }

    private async Task FillAsync(TimeSpan span, long maxBytes, CancellationToken ct)
    {
        try
        {
            while (Held < span && HeldBytes < maxBytes)
            {
                var n = await _source.ReadAsync(_buffer.AsMemory(), ct).ConfigureAwait(false);
                if (n == 0)
                {
                    _ended = true;
                    return;
                }

                var chunk = _aligner.Push(_buffer.AsSpan(0, n));
                if (chunk.IsEmpty)
                {
                    continue;
                }

                _held.Add(chunk);
                Interlocked.Add(ref _heldBytes, chunk.Length);
                var pcr = TsPacer.LastPcr(chunk.Span);
                if (pcr < 0)
                {
                    continue;
                }

                if (_firstPcr < 0)
                {
                    _firstPcr = pcr;
                    continue;
                }

                var delta = (pcr - _firstPcr + PcrWrap) % PcrWrap;
                Interlocked.Exchange(ref _heldTicks, TimeSpan.FromSeconds(delta / (double)PcrHz).Ticks);
            }
        }
        catch (Exception)
        {
            // Pipe closed or cancelled: whatever was held is all there is.
            _ended = true;
        }
    }

    /// <summary>The held chunks, then the rest of the output as it comes; ends when the encoder's output does.</summary>
    public async IAsyncEnumerable<ReadOnlyMemory<byte>> ReadAllAsync([EnumeratorCancellation] CancellationToken ct)
    {
        await _fill.ConfigureAwait(false);
        foreach (var chunk in _held)
        {
            yield return chunk;
        }

        _held.Clear();
        if (_ended)
        {
            yield break;
        }

        while (true)
        {
            int n;
            try
            {
                n = await _source.ReadAsync(_buffer.AsMemory(), ct).ConfigureAwait(false);
            }
            catch (Exception) when (!ct.IsCancellationRequested)
            {
                yield break;
            }

            if (n == 0)
            {
                yield break;
            }

            var chunk = _aligner.Push(_buffer.AsSpan(0, n));
            if (!chunk.IsEmpty)
            {
                yield return chunk;
            }
        }
    }
}
