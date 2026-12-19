using System.Globalization;
using System.Text;
using Jellyfin.Plugin.JellyStations.Models;
using Jellyfin.Plugin.JellyStations.Weather.Screens;

namespace Jellyfin.Plugin.JellyStations.Streaming;

/// <summary>The weather channel's ffmpeg run: screens cross-faded on the clock, music, live clock and credit.</summary>
public static partial class FfmpegArgsBuilder
{
    /// <summary>
    /// Arguments that play one <see cref="WeatherSegment"/> as real-time MPEG-TS on stdout. Each screen PNG is
    /// turned into a timed stream inside the graph (loop + setpts + trim, the way the up next card is; a radar
    /// loop comes in as a concat-demuxer list of frames with durations and is filled to the frame rate instead),
    /// the screens are joined with xfade cross-fades at the screen boundaries, and drawtext adds the clock (ffmpeg's
    /// own time expansion with a per-place offset, so it ticks live) and the music credit. The music is the
    /// segment's premixed file (<see cref="ForWeatherMusic"/>) when there is one, otherwise the pieces seeked and cut
    /// at the demuxer and concatenated in the graph; silence when there is none. A channel taller than 1080 lines
    /// gets the same graph at 1080 lines, scaled up as its last step.
    /// </summary>
    /// <param name="skip">How much of the segment's start to leave out (an output seek: the graph runs through it
    /// as fast as it can, so the clock and every timing in it stay as built).</param>
    /// <param name="audio">Where the sound starts and ends, counted from the skip (see <see cref="AudioWindow"/>), or null.</param>
    public static List<string> ForWeather(WeatherSegment seg, TimeSpan tsOffset, EncodingProfile p, TimeSpan skip = default, AudioWindow? audio = null)
    {
        if (seg.Slides.Count == 0)
        {
            throw new ArgumentException("A weather segment needs at least one screen.", nameof(seg));
        }

        var args = new List<string>();
        Common(args);
        HardwareInputArgs(args, p, decode: false);

        var fps = p.Fps.ToString(CultureInfo.InvariantCulture);
        foreach (var slide in seg.Slides)
        {
            if (slide.IsSequence)
            {
                args.Add("-f");
                args.Add("concat");
                args.Add("-safe");
                args.Add("0");
            }
            else
            {
                args.Add("-framerate");
                args.Add(fps);
            }

            args.Add("-i");
            args.Add(slide.Path);
        }

        var audioStart = seg.Slides.Count;
        // Music mixed beforehand comes in as one plain input; otherwise the pieces are joined in this graph.
        var premixed = seg.Audio.Count > 0 && !string.IsNullOrEmpty(seg.MixedAudioPath);
        var joinMusic = seg.Audio.Count > 0 && !premixed;
        if (premixed)
        {
            args.Add("-i");
            args.Add(seg.MixedAudioPath!);
        }
        else if (joinMusic)
        {
            AddMusicInputs(args, seg);
        }
        else
        {
            AddSilenceInput(args, TimeSpan.FromSeconds(seg.TotalSeconds));
        }

        var filter = new StringBuilder();
        filter.Append(WeatherVideoGraph(seg, p));
        if (joinMusic)
        {
            filter.Append(';').Append(WeatherAudioGraph(seg, audioStart, audio?.Filter(skip > TimeSpan.FromMilliseconds(40) ? skip : TimeSpan.Zero)));
        }

        AddGraphStreams(args, p, filter.ToString(), "v", joinMusic ? "[a]" : audioStart.ToString(CultureInfo.InvariantCulture) + ":a");
        var skipped = skip > TimeSpan.FromMilliseconds(40);
        if (skipped)
        {
            args.Add("-ss");
            args.Add(Sec(skip));
        }

        Output(args, p, tsOffset, audioFromGraph: joinMusic, padAudio: audio is not null, window: audio, windowShift: skipped ? skip : TimeSpan.Zero);
        return args;
    }

    /// <summary>
    /// Mixes a segment's music into one FLAC file the length of the segment, as fast as the machine can: the same
    /// pieces, levelling, fades and padding as <see cref="WeatherAudioGraph"/>, done before the segment goes on the
    /// air. The segment's own ffmpeg then reads a single audio input rather than switching between music files while
    /// it is held to real time, where a stalled switch left the rest of the segment silent.
    /// </summary>
    public static List<string> ForWeatherMusic(WeatherSegment seg, string outputPath)
    {
        if (seg.Audio.Count == 0)
        {
            throw new ArgumentException("A weather segment without music has nothing to mix.", nameof(seg));
        }

        var args = new List<string>();
        Common(args, "error");
        args.Add("-y");
        AddMusicInputs(args, seg);
        args.Add("-filter_complex");
        args.Add(WeatherAudioGraph(seg, 0));
        args.Add("-map");
        args.Add("[a]");
        args.Add("-vn");
        args.Add("-sn");
        args.Add("-dn");
        args.Add("-map_metadata");
        args.Add("-1");
        args.Add("-c:a");
        args.Add("flac");
        args.Add("-f");
        args.Add("flac");
        args.Add(outputPath);
        return args;
    }

    /// <summary>Each music piece as an input, seeked and cut at the demuxer.</summary>
    private static void AddMusicInputs(List<string> args, WeatherSegment seg)
    {
        foreach (var piece in seg.Audio)
        {
            if (piece.InPoint > 0.01)
            {
                args.Add("-ss");
                args.Add(Sec(TimeSpan.FromSeconds(piece.InPoint)));
            }

            args.Add("-t");
            args.Add(Sec(TimeSpan.FromSeconds(piece.Seconds)));
            args.Add("-i");
            args.Add(piece.Path);
        }
    }

    /// <summary>The video half of the graph, ending in [v].</summary>
    public static string WeatherVideoGraph(WeatherSegment seg, EncodingProfile p)
    {
        var sb = new StringBuilder();
        var n = seg.Slides.Count;
        var fade = n > 1 ? WeatherSegment.FadeSeconds : 0;

        // The whole graph runs at the size the screens are drawn at and is scaled up once at the end: on a 4K
        // channel, cross-fading 30 screens at 3840x2160 put the encoder seconds behind before the first frame.
        var (w, h) = Weather.WeatherChannelService.ScreenSize(p);

        // Each screen as a stream of exactly its on-air length (plus the fade it hands the next screen).
        for (var i = 0; i < n; i++)
        {
            var length = seg.Slides[i].Seconds + (i < n - 1 ? fade : 0);
            var timing = seg.Slides[i].IsSequence ? "fps=" + p.Fps.ToString(CultureInfo.InvariantCulture) : "loop=loop=-1:size=1:start=0";
            sb.Append(CultureInfo.InvariantCulture, $"[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,format=yuv420p,{timing},settb=1/{p.Fps},setpts=N/({p.Fps}*TB),trim=end={N(length)}[s{i}];");
        }

        // Cross-fade each screen into the next at the boundary; the offsets are the cumulative screen lengths.
        var current = "s0";
        double offset = 0;
        for (var i = 1; i < n; i++)
        {
            offset += seg.Slides[i - 1].Seconds;
            sb.Append(CultureInfo.InvariantCulture, $"[{current}][s{i}]xfade=transition=fade:duration={N(fade)}:offset={N(offset)}[x{i}];");
            current = "x" + i;
        }

        // The live clock: one drawtext per distinct offset, switched on for the screens that use it.
        var scale = h / 1080.0;
        var font = EscapeFilterPath(seg.FontPath);
        var clockFormat = Weather.Units.DrawtextClockFormat(seg.TwentyFourHourClock);
        double t = 0;
        var windows = new Dictionary<long, List<(double From, double To)>>();
        foreach (var slide in seg.Slides)
        {
            if (!windows.TryGetValue(slide.ClockOffsetSeconds, out var list))
            {
                windows[slide.ClockOffsetSeconds] = list = new List<(double, double)>();
            }

            list.Add((t, t + slide.Seconds));
            t += slide.Seconds;
        }

        var step = 0;
        foreach (var (clockOffset, list) in windows)
        {
            var enable = string.Join("+", Merge(list).Select(w => Between(w.From, w.To)));
            sb.Append(CultureInfo.InvariantCulture, $"[{current}]drawtext=fontfile={font}:fontsize={Px(WeatherPainter.ClockSize, scale)}:fontcolor=white:x={Px(WeatherPainter.ClockX, scale)}:y={Px(WeatherPainter.ClockY, scale)}:text='%{{pts\\:gmtime\\:{clockOffset}\\:{clockFormat}}}':enable='{enable}'[c{step}];");
            current = "c" + step;
            step++;
        }

        // The music credit, centred in the band, one drawtext per track.
        foreach (var credit in seg.Credits)
        {
            if (credit.To - credit.From < 0.5 || string.IsNullOrWhiteSpace(credit.Text))
            {
                continue;
            }

            sb.Append(CultureInfo.InvariantCulture, $"[{current}]drawtext=fontfile={font}:fontsize={Px(WeatherPainter.CreditSize, scale)}:fontcolor=white@0.85:x=(w-text_w)/2:y={Px(WeatherPainter.CreditY, scale)}:text='{EscapeDrawText(credit.Text)}':enable='{Between(credit.From, credit.To)}'[m{step}];");
            current = "m" + step;
            step++;
        }

        var upscale = w == p.Width && h == p.Height ? string.Empty : string.Create(CultureInfo.InvariantCulture, $"scale={p.Width}:{p.Height}:flags={p.ScalerFlags()},");
        sb.Append(CultureInfo.InvariantCulture, $"[{current}]{upscale}{SdrGraphToOutput(p)}{EncoderUploadSuffix(p)}[v]");
        return sb.ToString();
    }

    /// <summary>The fade at a real track boundary (out of one track, into the next).</summary>
    public const double TrackFadeSeconds = 0.6;

    /// <summary>The audio half of the graph: every piece resampled to 48 kHz stereo, levelled, concatenated and cut to the segment, ending in [a].</summary>
    /// <param name="tail">Filters to add at the very end (an audio window's atrim), or null.</param>
    public static string WeatherAudioGraph(WeatherSegment seg, int firstInput, string? tail = null)
    {
        var sb = new StringBuilder();
        var volume = (Math.Clamp(seg.VolumePercent, 20, 150) / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
        for (var i = 0; i < seg.Audio.Count; i++)
        {
            var a = seg.Audio[i];
            sb.Append(CultureInfo.InvariantCulture, $"[{firstInput + i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume={volume},asetpts=PTS-STARTPTS");
            if (Math.Abs(a.GainDb) >= 0.05)
            {
                sb.Append(CultureInfo.InvariantCulture, $",volume={a.GainDb.ToString("0.0", CultureInfo.InvariantCulture)}dB");
            }

            if (a.FadeIn && a.Seconds > TrackFadeSeconds)
            {
                sb.Append(CultureInfo.InvariantCulture, $",afade=t=in:st=0:d={N(TrackFadeSeconds)}");
            }

            if (a.FadeOut && a.Seconds > TrackFadeSeconds)
            {
                sb.Append(CultureInfo.InvariantCulture, $",afade=t=out:st={N(a.Seconds - TrackFadeSeconds)}:d={N(TrackFadeSeconds)}");
            }

            sb.Append(CultureInfo.InvariantCulture, $"[a{i}];");
        }

        var inputs = string.Concat(Enumerable.Range(0, seg.Audio.Count).Select(i => "[a" + i + "]"));
        sb.Append(CultureInfo.InvariantCulture, $"{inputs}concat=n={seg.Audio.Count}:v=0:a=1[ac];[ac]apad,atrim=0:{N(seg.TotalSeconds)},asetpts=N/SR/TB{(tail is null ? string.Empty : "," + tail)}[a]");
        return sb.ToString();
    }

    /// <summary>Joins touching windows so one drawtext covers consecutive screens of the same place.</summary>
    private static IEnumerable<(double From, double To)> Merge(List<(double From, double To)> windows)
    {
        var result = new List<(double From, double To)>();
        foreach (var w in windows.OrderBy(w => w.From))
        {
            if (result.Count > 0 && Math.Abs(result[^1].To - w.From) < 0.001)
            {
                result[^1] = (result[^1].From, w.To);
            }
            else
            {
                result.Add(w);
            }
        }

        return result;
    }

    private static string Px(float grid, double scale) => Math.Max(1, (int)Math.Round(grid * scale)).ToString(CultureInfo.InvariantCulture);

    /// <summary>A file path as a filter option value: colons and backslashes escaped, no quoting needed.</summary>
    internal static string EscapeFilterPath(string path)
        => path.Replace("\\", "/", StringComparison.Ordinal).Replace(":", "\\:", StringComparison.Ordinal).Replace("'", "\\'", StringComparison.Ordinal);
}
