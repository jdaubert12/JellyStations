using System.Globalization;
using System.Text;
using Jellyfin.Plugin.JellyStations.Models;

namespace Jellyfin.Plugin.JellyStations.Streaming;

/// <summary>
/// Builds ffmpeg argument lists for program and slate segments. Output is not paced by ffmpeg (-re);
/// the restreamer paces it from the TS PCR clock and back-pressures ffmpeg through the pipe.
/// On an SDR profile every segment is tagged BT.709 SDR and HDR sources are tone mapped, so no PQ/HLG pixels
/// or HDR side data reach the stream (an HDR tag is what makes clients re-encode an H.264 channel). On an HDR10
/// profile every segment leaves as 10-bit BT.2020 PQ instead: HDR sources keep their range (HLG is converted to
/// PQ), SDR sources, slates, logos, cards and weather screens are converted into the PQ container at SDR
/// brightness, and the channel is HEVC Main 10 that HDR clients direct play and Jellyfin tone maps for the rest.
/// </summary>
public static partial class FfmpegArgsBuilder
{
    /// <summary>The default DRM render node when a VA-API or QSV device is not configured anywhere.</summary>
    public const string DefaultDrmDevice = "/dev/dri/renderD128";

    /// <summary>A logo to draw over the video: image path plus placement.</summary>
    public sealed record LogoOverlayInput(string Path, LogoCorner Corner, int Opacity, int HeightPercent);

    /// <summary>
    /// Subtitles to burn into a segment: a text file (external, or a track extracted by SubtitleExtractor), rendered
    /// by libass after scaling and tone mapping, or an embedded bitmap track (PGS, DVD), overlaid on the source frame.
    /// </summary>
    public sealed record SubtitleInput(string? TextPath, int? BitmapStreamIndex)
    {
        public static SubtitleInput Text(string path) => new(path, null);

        public static SubtitleInput Bitmap(int streamIndex) => new(null, streamIndex);

        public bool IsBitmap => BitmapStreamIndex.HasValue;
    }

    /// <summary>A rendered "Up next" card (PNG with alpha) to draw in a corner during one or more windows of the segment, in seconds from its start.</summary>
    public sealed record UpNextCardInput(string Path, LogoCorner Corner, IReadOnlyList<(double From, double To)> Windows)
    {
        /// <summary>How long the fade or slide takes, at each end of every window.</summary>
        public const double AnimationSeconds = 0.4;

        public UpNextCardInput(string path, LogoCorner corner, double showFrom, double showTo)
            : this(path, corner, new[] { (showFrom, showTo) })
        {
        }

        public UpNextCardAnimation Animation { get; init; } = UpNextCardAnimation.None;

        /// <summary>
        /// The name of the card's fade filter, which its sendcmd commands address. sendcmd reaches every filter of
        /// that name in the graph, so the "Now playing" card gets its own and the two cards never steer each other.
        /// </summary>
        public string FadeName { get; init; } = "fade";

        public bool Fades => Animation is UpNextCardAnimation.Fade or UpNextCardAnimation.FadeAndSlide;

        public bool Slides => Animation is UpNextCardAnimation.Slide or UpNextCardAnimation.FadeAndSlide;

        /// <summary>Where the looped card stream ends when fading: the end of the last window, never past the program.</summary>
        public string CardStreamEnd => N(Windows.Max(w => w.To));

        /// <summary>The overlay filter's enable expression: on while t is inside any window.</summary>
        public string EnableExpression => string.Join("+", Windows.Select(w => Between(w.From, w.To)));

        /// <summary>
        /// 0 while the card is fully in place, rising to 1 at the very start and end of each window: the fraction of
        /// the card still off screen. Evaluated per frame by the overlay filter (its x expression).
        /// </summary>
        public string SlideExpression => string.Join("+", Windows.Select(w =>
            Between(w.From, w.To) + "*max(max(0,1-(t-" + N(w.From) + ")/" + N(AnimationSeconds) + "),max(0,1-(" + N(w.To) + "-t)/" + N(AnimationSeconds) + "))"));

        /// <summary>
        /// sendcmd commands that drive the card's alpha (a colorchannelmixer instance named "fade"): up over the first
        /// AnimationSeconds of each window, down over the last. TI is sendcmd's 0..1 position inside the interval.
        /// </summary>
        public string FadeCommands => string.Join(";", Windows.Select(w =>
            N(w.From) + "-" + N(w.From + AnimationSeconds) + " [expr] colorchannelmixer@" + FadeName + " aa TI, [leave] colorchannelmixer@" + FadeName + " aa 1;"
            + N(w.To - AnimationSeconds) + "-" + N(w.To) + " [expr] colorchannelmixer@" + FadeName + " aa 1-TI, [leave] colorchannelmixer@" + FadeName + " aa 0"));
    }

    /// <summary>
    /// Where one run's sound starts and ends, in 48 kHz samples from the run's first frame (before
    /// -output_ts_offset), so that consecutive runs' AAC frames follow on with neither gap nor overlap. The AAC
    /// encoder puts a 1024-sample priming frame ahead of the first sample it is given, timestamped before it, and
    /// pads the last frame out to 1024 samples: left alone, every run's sound began 21 ms before its offset and ended
    /// a few ms after its length, so each warm program change overlapped the previous program's last audio frame by
    /// about 27 ms, and players that play sound sample after sample fell that much further behind the picture at
    /// every change. The window trims the start of the source sound (keeping its timestamps, so lip sync is
    /// untouched) to where the previous run's frames ended, and ends on a whole frame at or before the run's length.
    /// </summary>
    /// <param name="StartSample">The first sample kept: the priming frame covers the 1024 samples before it.</param>
    /// <param name="EndSample">Where the last frame ends: a whole number of frames after <paramref name="StartSample"/>.</param>
    /// <param name="EndAbsolute">The same end on the channel's own clock (offset included), where the next run's sound must start.</param>
    public sealed record AudioWindow(long StartSample, long EndSample, long EndAbsolute)
    {
        public const int Rate = 48000;

        /// <summary>Samples in one AAC frame, and in the encoder's priming frame.</summary>
        public const int FrameSamples = 1024;

        /// <summary>
        /// The window for a run at <paramref name="tsOffset"/> lasting <paramref name="length"/>, carrying on from
        /// <paramref name="cursor"/>, where the previous run's sound ended (channel samples), when it ended no more
        /// than two frames before this offset or up to a second after it. Otherwise (the first run, a cold start after
        /// a gap) the priming frame starts at the offset. Offset and length are taken as ffmpeg is handed them, to the millisecond.
        /// </summary>
        public static AudioWindow Plan(long? cursor, TimeSpan tsOffset, TimeSpan length)
        {
            var offset = Samples(tsOffset);
            var total = Samples(length);
            long start = FrameSamples;
            if (cursor is { } c && c - offset >= -2 * FrameSamples && c - offset <= Rate)
            {
                // Offsets go to ffmpeg rounded to the millisecond, so the last run may end a hair more than a frame
                // before this one's offset: the priming frame then starts at the offset, a hole under 1 ms that the
                // next run's plan does not inherit.
                start = Math.Max(0, c - offset + FrameSamples);
            }

            var frames = Math.Max(0, (total - start) / FrameSamples);
            var end = start + frames * FrameSamples;
            return new AudioWindow(start, end, offset + end);
        }

        /// <summary>A time as ffmpeg reads it from <see cref="Sec"/>, in samples.</summary>
        public static long Samples(TimeSpan t) => (long)Math.Round(double.Parse(Sec(t), CultureInfo.InvariantCulture) * Rate);

        /// <summary>The atrim that applies the window, <paramref name="shift"/> later on the graph's clock (an output seek's skip).</summary>
        public string Filter(TimeSpan shift = default)
        {
            var s = shift > TimeSpan.Zero ? Samples(shift) : 0;
            return string.Create(CultureInfo.InvariantCulture, $"atrim=start_sample={StartSample + s}:end_sample={EndSample + s}");
        }
    }

    /// <summary>Arguments to play an item's (first) file from an offset, normalized to the profile, as real-time MPEG-TS on stdout.</summary>
    public static List<string> ForFile(PlayableItem item, TimeSpan seek, TimeSpan? duration, TimeSpan tsOffset, EncodingProfile p, LogoOverlayInput? overlay = null, UpNextCardInput? upNext = null, SubtitleInput? subtitles = null, UpNextCardInput? nowPlaying = null)
        => ForSource(item.Path, item.HasAudio, item.AudioStreamIndex, item.HdrTransfer, seek, duration, tsOffset, p, overlay, item.VideoCodec, upNext, subtitles, item.IsInterlaced, nowPlaying: nowPlaying);

    /// <summary>Arguments to play one file (an item, or one part of a multi-part item) from an offset.</summary>
    /// <param name="hdrTransfer">The source's HDR transfer ("smpte2084" or "arib-std-b67") to tone map from; null or empty for SDR.</param>
    /// <param name="videoCodec">The file's video codec as Jellyfin names it (h264, hevc, ...): QSV decoders are chosen per codec.</param>
    /// <param name="upNext">An "Up next" card to draw near the end of the segment, or null.</param>
    /// <param name="subtitles">Subtitles to burn into the picture, or null.</param>
    /// <param name="interlaced">True when the file's video is interlaced; the profile's deinterlace mode decides what is done about it.</param>
    /// <param name="fieldOrder">"tff" or "bff" when the field order is known from a look at the picture (the frames of such a file carry no flags to read it from); null to go by the frames.</param>
    /// <param name="audio">Where the sound starts and ends (see <see cref="AudioWindow"/>); needs <paramref name="duration"/>.</param>
    /// <param name="nowPlaying">A "Now playing" card to draw near the start of the program, or null.</param>
    public static List<string> ForSource(string path, bool hasAudio, int? audioStreamIndex, string? hdrTransfer, TimeSpan seek, TimeSpan? duration, TimeSpan tsOffset, EncodingProfile p, LogoOverlayInput? overlay = null, string? videoCodec = null, UpNextCardInput? upNext = null, SubtitleInput? subtitles = null, bool interlaced = false, string? fieldOrder = null, AudioWindow? audio = null, UpNextCardInput? nowPlaying = null)
    {
        var args = new List<string>();
        Common(args);
        AddSourceInput(args, p, path, seek, videoCodec);

        var needSilence = !hasAudio;
        if (needSilence)
        {
            AddSilenceInput(args);
        }

        var nextIndex = needSilence ? 2 : 1;
        var logoIndex = -1;
        if (overlay is not null)
        {
            // A single-frame image; the overlay filter repeats its last frame for the whole program.
            logoIndex = nextIndex++;
            args.Add("-i");
            args.Add(overlay.Path);
        }

        var cardIndex = -1;
        if (upNext is not null)
        {
            cardIndex = nextIndex++;
            args.Add("-i");
            args.Add(upNext.Path);
        }

        var nowIndex = -1;
        if (nowPlaying is not null)
        {
            nowIndex = nextIndex++;
            args.Add("-i");
            args.Add(nowPlaying.Path);
        }

        if (duration.HasValue && duration.Value > TimeSpan.Zero)
        {
            args.Add("-t");
            args.Add(Sec(duration.Value));
        }

        var limited = duration is { } d && d > TimeSpan.Zero;
        if (needSilence && !limited)
        {
            // Without a set length the endless silence ends with the picture. With one, -t ends both, and -shortest
            // would end the picture where an audio window (which stops on a whole frame) does.
            args.Add("-shortest");
        }

        var audioMap = needSilence ? "1:a:0" : "0:a:" + (audioStreamIndex ?? 0).ToString(CultureInfo.InvariantCulture) + "?";
        // Input seeking (-ss before -i) is only applied past half a second; the subtitle file keeps the file's own clock.
        var subtitleSeek = seek > InputSeekThreshold ? seek : TimeSpan.Zero;
        if (overlay is null && upNext is null && nowPlaying is null && subtitles?.IsBitmap != true)
        {
            AddFilteredStreams(args, "0:v:0", audioMap, VideoFilter(p, hdrTransfer, subtitles, subtitleSeek, interlaced, fieldOrder) + EncoderUploadSuffix(p));
        }
        else
        {
            AddGraphStreams(args, p, ComposeFilter(p, hdrTransfer, overlay, logoIndex, upNext, cardIndex, subtitles, subtitleSeek, interlaced, fieldOrder, nowPlaying, nowIndex), "v", audioMap);
        }

        // A run with a set length gets its sound padded with silence to that length: the next run's timestamps follow
        // on exactly (warm start), so a file whose audio ends before its picture would otherwise leave a hole in the
        // audio alone, which players close by playing the rest of the channel's sound early.
        Output(args, p, tsOffset, padAudio: limited, window: limited ? audio : null);
        return args;
    }

    /// <summary>
    /// Normalized video with, in order, the logo bug, the "Now playing" card and the "Up next" card drawn over it.
    /// A card is a finished image: it only needs placing and switching on for its window (the overlay filter's
    /// enable expression, in seconds since the segment started; -output_ts_offset is applied later, at the muxer).
    /// The two cards never show at once, so each is its own overlay, switched on only for its own windows.
    /// </summary>
    public static string ComposeFilter(EncodingProfile p, string? hdrTransfer, LogoOverlayInput? overlay, int logoIndex, UpNextCardInput? upNext, int cardIndex, SubtitleInput? subtitles = null, TimeSpan subtitleSeek = default, bool interlaced = false, string? fieldOrder = null, UpNextCardInput? nowPlaying = null, int nowIndex = -1)
    {
        var sb = new StringBuilder();
        if (subtitles?.IsBitmap == true)
        {
            // Bitmap subtitles are pictures sized for the source frame, so they go on before scaling. They ride the
            // same input as the video, so seeking keeps them in step; when the track runs out the picture goes on alone.
            // An interlaced picture is deinterlaced first, so the subtitles are not run through the deinterlacer.
            var source = "0:v";
            if (DeinterlaceFilter(p, interlaced, fieldOrder) is { } deinterlace)
            {
                sb.Append(CultureInfo.InvariantCulture, $"[0:v]{deinterlace}[deint];");
                source = "deint";
            }

            sb.Append(CultureInfo.InvariantCulture, $"[{source}][0:s:{subtitles.BitmapStreamIndex}]overlay=eof_action=pass:repeatlast=0[subbed];[subbed]{VideoFilter(p, hdrTransfer)}[base]");
        }
        else
        {
            sb.Append(CultureInfo.InvariantCulture, $"[0:v]{VideoFilter(p, hdrTransfer, subtitles, subtitleSeek, interlaced, fieldOrder)}[base]");
        }

        var current = "base";
        if (overlay is not null)
        {
            var height = Math.Max(8, p.Height * Math.Clamp(overlay.HeightPercent, 3, 25) / 100);
            var alpha = (Math.Clamp(overlay.Opacity, 10, 100) / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
            sb.Append(CultureInfo.InvariantCulture, $";[{logoIndex}:v]scale=-1:{height},format=rgba,colorchannelmixer=aa={alpha}{StillToOutput(p)}[logo];[{current}][logo]overlay={CornerPosition(p, overlay.Corner)}:format={OverlayFormat(p)}[ov1]");
            current = "ov1";
        }

        if (nowPlaying is not null)
        {
            AppendCard(sb, p, nowPlaying, nowIndex, current, "nowcard", "ovnow");
            current = "ovnow";
        }

        if (upNext is not null)
        {
            AppendCard(sb, p, upNext, cardIndex, current, "card", "ov2");
            current = "ov2";
        }

        // A VA-API encoder needs the composed frame on the GPU; everyone else takes it as is.
        var graph = sb.ToString();
        var last = graph.LastIndexOf("[" + current + "]", StringComparison.Ordinal);
        graph = graph[..last];
        return p.IsVaapiEncoder ? graph + "[ov];[ov]" + EncoderUploadSuffix(p).TrimStart(',') + "[v]" : graph + "[v]";
    }

    /// <summary>
    /// One card's chain and its timed overlay. Fade: the still is turned into a frame-per-tick stream inside the
    /// graph (loop + setpts, ended by trim just after the last window so the stream does not outlive the program)
    /// and sendcmd steers its alpha frame by frame. Looping the PNG as a second demuxed input (-loop 1) instead drew
    /// the card seconds late on the live stream, though never in a standalone run, so the card never leaves the
    /// graph. Slide: the overlay's x expression parks the card off the nearest side edge and brings it in. The
    /// enable window still gates both.
    /// </summary>
    private static void AppendCard(StringBuilder sb, EncodingProfile p, UpNextCardInput card, int index, string under, string label, string output)
    {
        var cardChain = (card.Fades
            ? $"format=rgba,loop=loop=-1:size=1:start=0,settb=1/{p.Fps},setpts=N/({p.Fps}*TB),trim=end={card.CardStreamEnd},sendcmd=c='{card.FadeCommands}',colorchannelmixer@{card.FadeName}=aa=0"
            : "format=rgba") + StillToOutput(p);
        var position = card.Slides ? SlidingPosition(p, card) : CornerPosition(p, card.Corner);
        sb.Append(CultureInfo.InvariantCulture, $";[{index}:v]{cardChain}[{label}];[{under}][{label}]overlay={position}:format={OverlayFormat(p)}:enable='{card.EnableExpression}'[{output}]");
    }

    /// <summary>overlay x:y for a corner, with a small margin that scales with the picture.</summary>
    private static string CornerPosition(EncodingProfile p, LogoCorner corner)
    {
        var margin = Margin(p);
        return corner switch
        {
            LogoCorner.TopLeft => $"{margin}:{margin}",
            LogoCorner.BottomLeft => $"{margin}:H-h-{margin}",
            LogoCorner.BottomRight => $"W-w-{margin}:H-h-{margin}",
            _ => $"W-w-{margin}:{margin}"
        };
    }

    /// <summary>The corner position with x pushed off the nearest side edge by the card's slide fraction.</summary>
    private static string SlidingPosition(EncodingProfile p, UpNextCardInput card)
    {
        var margin = Margin(p);
        var left = card.Corner is LogoCorner.TopLeft or LogoCorner.BottomLeft;
        var x = left
            ? $"'{margin}-(w+{margin})*({card.SlideExpression})'"
            : $"'W-w-{margin}+(w+{margin})*({card.SlideExpression})'";
        var y = card.Corner is LogoCorner.TopLeft or LogoCorner.TopRight ? margin.ToString(CultureInfo.InvariantCulture) : $"H-h-{margin}";
        return x + ":" + y;
    }

    private static int Margin(EncodingProfile p) => Math.Max(4, p.Height / 36);

    /// <summary>
    /// Arguments that render one "Up next" card to a PNG with alpha: a translucent dark panel, the next program's
    /// artwork on the left and three or four lines of text, drawn by ffmpeg itself (drawtext, as the slate uses) so
    /// no image library is needed. Runs for a fraction of a second, once per program.
    /// </summary>
    public static List<string> ForUpNextCard(UpNextCardSpec card, string outputPath)
    {
        var args = new List<string>();
        Common(args, "error");
        args.Add("-y");
        var alpha = (card.Opacity / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
        args.Add("-f");
        args.Add("lavfi");
        args.Add("-i");
        args.Add(string.Create(CultureInfo.InvariantCulture, $"color=c=black@{alpha}:s={card.Width}x{card.Height}:r=1:d=1"));
        var withThumb = card.ThumbnailPath is not null;
        if (withThumb)
        {
            args.Add("-i");
            args.Add(card.ThumbnailPath!);
        }

        var h = card.Height;
        var pad = UpNextCard.Pad(h);
        var textX = UpNextCard.TextX(h, withThumb);
        var sb = new StringBuilder();
        sb.Append("[0:v]format=rgba[bg]");
        var current = "bg";
        if (withThumb)
        {
            var boxW = UpNextCard.ThumbBoxWidth(h);
            var boxH = h - 2 * pad;
            sb.Append(CultureInfo.InvariantCulture, $";[1:v]scale={boxW}:{boxH}:force_original_aspect_ratio=decrease,format=rgba[thumb];[bg][thumb]overlay={pad}+({boxW}-w)/2:{pad}+({boxH}-h)/2[c0]");
            current = "c0";
        }

        var y = pad;
        var n = 1;
        void Line(string text, int size, string color)
        {
            sb.Append(CultureInfo.InvariantCulture, $";[{current}]drawtext=text='{EscapeDrawText(text)}':x={textX}:y={y}:fontsize={size}:fontcolor={color}[c{n}]");
            current = "c" + n;
            n++;
            y += size * 5 / 4;
        }

        Line(card.Label, UpNextCard.LabelSize(h), "white@0.75");
        Line(card.Title, UpNextCard.TitleSize(h), "white");
        if (!string.IsNullOrEmpty(card.Subtitle))
        {
            Line(card.Subtitle, UpNextCard.SmallSize(h), "white@0.85");
        }

        if (!string.IsNullOrEmpty(card.Times))
        {
            Line(card.Times, UpNextCard.SmallSize(h), "white@0.85");
        }

        args.Add("-filter_complex");
        args.Add(sb.ToString());
        args.Add("-map");
        args.Add("[" + current + "]");
        args.Add("-frames:v");
        args.Add("1");
        args.Add("-update");
        args.Add("1");
        args.Add("-pix_fmt");
        args.Add("rgba");
        args.Add("-f");
        args.Add("image2");
        args.Add(outputPath);
        return args;
    }

    /// <summary>Arguments for a generated slate (color card with optional text and logo).</summary>
    public static List<string> ForSlate(TimeSpan duration, TimeSpan tsOffset, EncodingProfile p, string background, string? text, string? logoPath, AudioWindow? audio = null)
    {
        var args = new List<string>();
        Common(args);
        HardwareInputArgs(args, p, decode: false);

        args.Add("-f");
        args.Add("lavfi");
        args.Add("-i");
        args.Add($"color=c={NormalizeColor(background)}:s={p.Width}x{p.Height}:r={p.Fps}");
        AddSilenceInput(args);

        var hasLogo = !string.IsNullOrEmpty(logoPath) && File.Exists(logoPath);
        if (hasLogo)
        {
            args.Add("-loop");
            args.Add("1");
            args.Add("-i");
            args.Add(logoPath!);
        }

        args.Add("-t");
        args.Add(Sec(duration));

        var filter = new StringBuilder();
        var videoLabel = "0:v";
        if (hasLogo)
        {
            filter.Append(CultureInfo.InvariantCulture, $"[2:v]scale=-1:{p.Height / 4}[logo];[0:v][logo]overlay=(W-w)/2:(H-h)/2-{p.Height / 10}[v0]");
            videoLabel = "v0";
        }

        if (!string.IsNullOrWhiteSpace(text))
        {
            if (filter.Length > 0)
            {
                filter.Append(';');
            }

            var y = hasLogo ? "(h*0.62)" : "(h-text_h)/2";
            filter.Append(CultureInfo.InvariantCulture, $"[{videoLabel}]drawtext=text='{EscapeDrawText(text)}':fontcolor=white:fontsize={Math.Max(16, p.Height / 18)}:x=(w-text_w)/2:y={y}[v1]");
            videoLabel = "v1";
        }

        if (filter.Length > 0)
        {
            filter.Append(CultureInfo.InvariantCulture, $";[{videoLabel}]{SdrGraphToOutput(p)}{EncoderUploadSuffix(p)}[v2]");
            AddGraphStreams(args, p, filter.ToString(), "v2", "1:a");
        }
        else
        {
            AddFilteredStreams(args, "0:v", "1:a", SdrGraphToOutput(p) + EncoderUploadSuffix(p));
        }

        Output(args, p, tsOffset, padAudio: audio is not null, window: audio);
        return args;
    }

    /// <summary>
    /// Hardware setup before the input: the decoder (<see cref="EncodingProfile.HardwareDecode"/>, already resolved
    /// from "auto") and, for a VA-API encoder, the device its frames are uploaded to. Decoded frames stay in system
    /// memory so the software filter chain applies unchanged. VA-API, CUDA, D3D11VA and VideoToolbox are hwaccels on
    /// the native decoders (no -hwaccel_output_format: ffmpeg downloads the frames, and falls back to software when
    /// the accelerator cannot take a file). QSV is different: "-hwaccel qsv" picks the <c>*_qsv</c> decoders and, in
    /// ffmpeg 7, leaves their output on GPU surfaces the software filters cannot read ("Impossible to convert between
    /// the formats"). So the <c>*_qsv</c> decoder is named outright for the file's codec, on a QSV device created up
    /// front, which makes it decode to system memory. That decoder never falls back to software, which is why
    /// <see cref="HardwareDecodePolicy"/> screens each file first.
    /// </summary>
    /// <param name="videoCodec">The file's video codec as Jellyfin names it; only QSV needs it.</param>
    public static void HardwareInputArgs(List<string> args, EncodingProfile p, bool decode, string? videoCodec = null)
    {
        var kind = decode ? (p.HardwareDecode ?? string.Empty).Trim().ToLowerInvariant() : string.Empty;
        var device = (p.HardwareDevice ?? string.Empty).Trim();
        var drm = device.Length > 0 ? device : DefaultDrmDevice;

        switch (kind)
        {
            case "qsv":
                if (device.Length > 0)
                {
                    // Creates the QSV device "__qsv_device" on that DRM node (Linux) or adapter index (Windows).
                    args.Add("-qsv_device");
                    args.Add(device);
                }
                else
                {
                    args.Add("-init_hw_device");
                    args.Add("qsv=qs");
                }

                // The decoder finds the one QSV device by type; the h264_qsv encoder shares it.
                var decoder = HardwareDecodePolicy.QsvDecoder(videoCodec);
                if (decoder is not null)
                {
                    args.Add("-c:v");
                    args.Add(decoder);
                }

                break;
            case "vaapi":
                args.Add("-vaapi_device");
                args.Add(drm);
                args.Add("-hwaccel");
                args.Add("vaapi");
                break;
            case "cuda":
            case "d3d11va":
                args.Add("-hwaccel");
                args.Add(kind);
                if (device.Length > 0)
                {
                    args.Add("-hwaccel_device");
                    args.Add(device);
                }

                break;
            case "videotoolbox":
                args.Add("-hwaccel");
                args.Add("videotoolbox");
                break;
            default:
                break;
        }

        if (p.IsVaapiEncoder && kind != "vaapi")
        {
            args.Add("-vaapi_device");
            args.Add(drm);
        }
    }

    private static void Common(List<string> args, string loglevel = "warning")
    {
        args.AddRange(new[] { "-hide_banner", "-loglevel", loglevel, "-nostdin", "-nostats" });
    }

    /// <summary>Input seeking (-ss before -i) is only applied past this; nearer the start the file plays from its beginning.</summary>
    private static readonly TimeSpan InputSeekThreshold = TimeSpan.FromMilliseconds(500);

    /// <summary>
    /// A media file as input 0: the hardware decoder setup, the profile's extra input options and the input seek.
    /// Shared by program segments and the hardware check so the check decodes exactly as a segment would.
    /// </summary>
    private static void AddSourceInput(List<string> args, EncodingProfile p, string path, TimeSpan seek, string? videoCodec)
    {
        HardwareInputArgs(args, p, decode: true, videoCodec);
        AddSplit(args, p.ExtraInputArgs);
        if (seek > InputSeekThreshold)
        {
            args.Add("-ss");
            args.Add(Sec(seek));
        }

        args.Add("-i");
        args.Add(path);
    }

    /// <summary>A silent 48 kHz stereo input, for a segment with no sound of its own; <paramref name="duration"/> limits it at the input.</summary>
    private static void AddSilenceInput(List<string> args, TimeSpan? duration = null)
    {
        args.Add("-f");
        args.Add("lavfi");
        if (duration.HasValue)
        {
            args.Add("-t");
            args.Add(Sec(duration.Value));
        }

        args.Add("-i");
        args.Add("anullsrc=r=48000:cl=stereo");
    }

    /// <summary>The video and audio streams mapped straight from the inputs, the video through a simple filter chain.</summary>
    private static void AddFilteredStreams(List<string> args, string videoMap, string audioMap, string videoFilter)
    {
        args.Add("-map");
        args.Add(videoMap);
        args.Add("-map");
        args.Add(audioMap);
        args.Add("-vf");
        args.Add(videoFilter);
    }

    /// <summary>
    /// The video taken from a filter graph's <paramref name="videoLabel"/> output and the audio mapped, then the
    /// encoder's pixel format (a VA-API encoder gets its frames already uploaded by the graph).
    /// </summary>
    private static void AddGraphStreams(List<string> args, EncodingProfile p, string graph, string videoLabel, string audioMap)
    {
        args.Add("-filter_complex");
        args.Add(graph);
        args.Add("-map");
        args.Add("[" + videoLabel + "]");
        args.Add("-map");
        args.Add(audioMap);
        if (!p.IsVaapiEncoder)
        {
            args.Add("-pix_fmt");
            args.Add(OutputPixelFormat(p));
        }
    }

    /// <summary>
    /// A hardware check: decode, filter and encode <paramref name="seconds"/> of a file exactly as a program segment
    /// would be, as fast as the machine can, with ffmpeg at verbose level so it names the decoder it attached, and no
    /// output but ffmpeg's own final statistics (speed=... tells how far from real time the machine is).
    /// </summary>
    public static List<string> ForProbe(string path, string? hdrTransfer, EncodingProfile p, int seconds, TimeSpan seek, string? videoCodec = null, bool interlaced = false, string? fieldOrder = null)
    {
        var args = new List<string>();
        Common(args, "verbose");
        AddSourceInput(args, p, path, seek, videoCodec);
        args.Add("-t");
        args.Add(Math.Max(1, seconds).ToString(CultureInfo.InvariantCulture));
        args.Add("-an");
        args.Add("-sn");
        args.Add("-dn");
        args.Add("-map");
        args.Add("0:v:0");
        args.Add("-vf");
        args.Add(VideoFilter(p, hdrTransfer, interlaced: interlaced, fieldOrder: fieldOrder) + EncoderUploadSuffix(p));
        VideoCodec(args, p);
        args.Add("-f");
        args.Add("null");
        args.Add("-");
        return args;
    }

    /// <summary>The colour description every segment leaves with: BT.709 on an SDR profile, BT.2020 PQ on an HDR10 one.</summary>
    public static OutputColorSpace OutputColor(bool hdr) => hdr ? OutputColorSpace.Hdr10 : OutputColorSpace.Sdr;

    /// <summary>Frame tags an SDR segment leaves the graph with. ffmpeg 7+ encoders take color metadata from the frames, not from -color_* options.</summary>
    public static readonly string SdrTags = OutputColorSpace.Sdr.FrameTags;

    /// <summary>Frame tags an HDR10 segment leaves the graph with: BT.2020 primaries, the PQ transfer, the non-constant-luminance matrix.</summary>
    public static readonly string HdrTags = OutputColorSpace.Hdr10.FrameTags;

    /// <summary>
    /// SDR video into the PQ container: stamped BT.709 first (zscale refuses untagged frames), widened to 10 bits so
    /// the PQ curve is not quantized at 8, and converted with SDR white at 100 nits, the brightness HDR displays
    /// give SDR material.
    /// </summary>
    public const string SdrToPq = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709,format=yuv420p10le,zscale=t=smpte2084:p=bt2020:m=bt2020nc:r=tv:npl=100";

    /// <summary>
    /// An sRGB still with alpha (logo, card) into PQ for compositing over an HDR picture: converted in 10-bit planar
    /// RGB and handed to the overlay filter as 4:4:4 10-bit YUV with alpha in the stream's own matrix, so the overlay
    /// does no colour conversion of its own. 4:4:4 because a still of odd size cannot be subsampled.
    /// </summary>
    public const string StillToPq = "format=gbrap10le,zscale=tin=iec61966-2-1:pin=bt709:t=smpte2084:p=bt2020:m=bt2020nc:r=tv:npl=100,format=yuva444p10le";

    /// <summary>The frame tags for the profile's output range.</summary>
    public static string OutputTags(EncodingProfile p) => p.IsHdrOutput ? HdrTags : SdrTags;

    /// <summary>
    /// The pixel format the encoder is handed: 8-bit 4:2:0 for SDR. For HDR10 the 10-bit 4:2:0 layout the encoder
    /// takes: planar yuv420p10le for libx265 and ahead of the VA-API upload, semi-planar p010le for the QSV, NVENC,
    /// AMF and VideoToolbox encoders.
    /// </summary>
    public static string OutputPixelFormat(EncodingProfile p)
        => !p.IsHdrOutput ? "yuv420p" : p.IsSoftwareEncoder || p.IsVaapiEncoder ? "yuv420p10le" : "p010le";

    /// <summary>The overlay filter's output format for the profile: the base picture's own layout.</summary>
    public static string OverlayFormat(EncodingProfile p) => p.IsHdrOutput ? "yuv420p10" : "yuv420";

    /// <summary>The end of every video graph: the encoder's pixel format and the output range's frame tags.</summary>
    public static string OutputTail(EncodingProfile p) => "format=" + OutputPixelFormat(p) + "," + OutputTags(p);

    /// <summary>The end of a graph whose picture is SDR (slate, weather screens): converted into PQ on an HDR10 profile.</summary>
    public static string SdrGraphToOutput(EncodingProfile p) => p.IsHdrOutput ? "format=yuv420p," + SdrToPq + "," + OutputTail(p) : OutputTail(p);

    /// <summary>Appended to a logo or card still before it is laid over the picture: nothing on SDR, the PQ conversion on HDR10.</summary>
    public static string StillToOutput(EncodingProfile p) => p.IsHdrOutput ? "," + StillToPq : string.Empty;

    /// <summary>
    /// Scale (letterboxed, to even dimensions: zscale refuses a 4:2:0 picture of odd size, which a 2.40:1 film at
    /// 1280 wide would otherwise be; square pixels, see <see cref="ScaleToFit"/>) to the profile, constant frame rate, then the output range's pixel format and tags. On an
    /// SDR profile an HDR source is first tone mapped to BT.709 (the zscale/tonemap chain Jellyfin uses for software
    /// tone mapping) and stripped of its HDR side data. On an HDR10 profile an SDR source is converted into PQ, a PQ
    /// source is kept in 10 bits with its mastering metadata, and an HLG source is converted to PQ. The HDR input
    /// properties are stated outright so zscale does not depend on the file's tags. An interlaced source is
    /// deinterlaced first, at full vertical resolution, when the profile asks for it.
    /// </summary>
    public static string VideoFilter(EncodingProfile p, string? hdrTransfer = null, SubtitleInput? subtitles = null, TimeSpan subtitleSeek = default, bool interlaced = false, string? fieldOrder = null)
    {
        var sb = new StringBuilder();
        if (DeinterlaceFilter(p, interlaced, fieldOrder) is { } deinterlace)
        {
            sb.Append(deinterlace).Append(',');
        }

        sb.Append(ScaleToFit(p));
        var hdrSource = !string.IsNullOrEmpty(hdrTransfer);
        if (p.IsHdrOutput)
        {
            if (hdrSource)
            {
                sb.Append(CultureInfo.InvariantCulture, $",setparams=color_primaries=bt2020:color_trc={hdrTransfer}:colorspace=bt2020nc,format=yuv420p10le");
                if (!string.Equals(hdrTransfer, "smpte2084", StringComparison.OrdinalIgnoreCase))
                {
                    sb.Append(",zscale=t=smpte2084:p=bt2020:m=bt2020nc:r=tv");
                }
            }
            else
            {
                sb.Append(',').Append(SdrToPq);
            }
        }
        else if (hdrSource)
        {
            sb.Append(CultureInfo.InvariantCulture, $",setparams=color_primaries=bt2020:color_trc={hdrTransfer}:colorspace=bt2020nc");
            sb.Append(",format=yuv420p10le,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0:peak=100,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,sidedata=mode=delete");
        }

        if (subtitles?.TextPath is not null)
        {
            sb.Append(',').Append(TextSubtitleFilter(subtitles.TextPath, subtitleSeek));
        }

        sb.Append(CultureInfo.InvariantCulture, $",pad={p.Width}:{p.Height}:(ow-iw)/2:(oh-ih)/2,fps={p.Fps},{OutputTail(p)}");
        return sb.ToString();
    }

    /// <summary>
    /// The picture fitted inside the profile's frame in square pixels, to even dimensions. The fit goes by the
    /// display aspect ratio (dar), not the stored one: a DVD's 720x480 is 4:3 or 16:9 depending on its pixel shape,
    /// and fitting the stored size left the picture the wrong width with the pixel shape carried into the output,
    /// where it changed from program to program and players that take the shape from the first one (or from
    /// Jellyfin's cached probe) showed it squeezed. Every program now leaves as the same square-pixel frame.
    /// Written as expressions because the scaler's reset_sar option is not in ffmpeg 7.
    /// The algorithm is the profile's <see cref="EncodingProfile.Scaler"/>.
    /// </summary>
    public static string ScaleToFit(EncodingProfile p)
        => string.Create(CultureInfo.InvariantCulture, $"scale=w='min({p.Width},2*round({p.Height}*dar/2))':h='min({p.Height},2*round({p.Width}/dar/2))':flags={p.ScalerFlags()},setsar=1");

    /// <summary>
    /// The deinterlacer for a file under the profile, or null when it is to play as is: bwdif (field motion aware,
    /// better than yadif at a modest cost), running before the scaler so it sees whole fields. One frame per field
    /// pair, or one per field on a 50/60 fps profile so video-shot material keeps its motion; the fps filter after
    /// the scaler conforms either to the profile's rate. Decoded frames are in system memory on every decode path
    /// (the hardware decoders hand them back), so no upload or download is involved. The field order is read from
    /// each frame's flags, except for a file whose fields were found by looking at the picture: its frames are
    /// flagged progressive (bwdif would assume top field first), so the order found is stated ("tff" or "bff").
    /// </summary>
    public static string? DeinterlaceFilter(EncodingProfile p, bool interlaced, string? fieldOrder = null)
        => p.Deinterlaces(interlaced) ? "bwdif=mode=" + (p.Fps >= 50 ? "send_field" : "send_frame") + ":parity=" + (fieldOrder is "tff" or "bff" ? fieldOrder : "auto") + ":deint=all" : null;

    /// <summary>
    /// libass rendering of a subtitle file onto the scaled (and tone mapped) picture. After an input seek the frames'
    /// clock starts at zero while the subtitle file keeps the file's own, so the timestamps are moved up to file time
    /// around the filter and back again after it.
    /// </summary>
    public static string TextSubtitleFilter(string path, TimeSpan seek)
    {
        var filter = "subtitles=filename='" + QuoteFilterPath(path) + "'";
        if (seek <= TimeSpan.Zero)
        {
            return filter;
        }

        var s = Sec(seek);
        return $"setpts=PTS+{s}/TB,{filter},setpts=PTS-{s}/TB";
    }

    /// <summary>
    /// A file path as a quoted filter option value. Inside the quotes the filter still splits on ':' and ends on a
    /// quote, so both are escaped (the quote by closing, escaping and reopening); a backslash is escaped as well.
    /// Windows drive letters become "C\:/...".
    /// </summary>
    public static string QuoteFilterPath(string path)
        => path.Replace('\\', '/')
            .Replace("'", "'\\\\\\''", StringComparison.Ordinal)
            .Replace(":", "\\:", StringComparison.Ordinal);

    /// <summary>Filters that hand the finished frame to the encoder: VA-API encoders only take frames already on the GPU.</summary>
    private static string EncoderUploadSuffix(EncodingProfile p)
        => p.IsVaapiEncoder ? (p.IsHdrOutput ? ",format=p010le,hwupload" : ",format=nv12,hwupload") : string.Empty;

    /// <summary>The video encoder and its rate control, shared by program segments and the hardware check.</summary>
    private static void VideoCodec(List<string> args, EncodingProfile p)
    {
        var gop = Math.Max(1, p.Fps * Math.Max(1, p.GopSeconds));
        args.Add("-c:v");
        args.Add(p.VideoEncoder);
        var preset = EncoderPreset(p);
        if (preset is not null)
        {
            args.Add("-preset");
            args.Add(preset);
        }

        var x264 = string.Equals(p.VideoEncoder, "libx264", StringComparison.OrdinalIgnoreCase);
        if (x264)
        {
            args.Add("-profile:v");
            args.Add(p.H264Profile);
            args.Add("-level");
            args.Add(p.H264LevelForFrame());
            args.Add("-x264-params");
            args.Add("scenecut=0:open-gop=0");
        }
        else if (string.Equals(p.VideoEncoder, "libx265", StringComparison.OrdinalIgnoreCase))
        {
            // The same closed, fixed GOP as libx264, headers repeated on every key frame so a client joining
            // mid-program decodes at once, and x265's own chatter kept off stderr (it ignores ffmpeg's log level).
            args.Add("-x265-params");
            args.Add("scenecut=0:open-gop=0:repeat-headers=1:log-level=error");
        }

        if (p.IsHdrOutput)
        {
            // 10-bit HEVC: libx265 and every hevc_* encoder call the profile "main10".
            args.Add("-profile:v");
            args.Add("main10");
        }

        // Declare the range the filter chain delivers (older builds read these options; newer ones take the frame
        // tags). A leaked BT.2020/PQ tag on an SDR channel is what makes clients transcode it.
        var color = OutputColor(p.IsHdrOutput);
        args.Add("-color_primaries");
        args.Add(color.Primaries);
        args.Add("-color_trc");
        args.Add(color.Transfer);
        args.Add("-colorspace");
        args.Add(color.Matrix);
        args.Add("-color_range");
        args.Add("tv");

        args.Add("-b:v");
        args.Add(p.VideoBitrateKbps + "k");
        args.Add("-maxrate");
        args.Add((int)(p.VideoBitrateKbps * 1.1) + "k");
        args.Add("-bufsize");
        args.Add(p.VideoBitrateKbps * 2 + "k");
        // One IDR frame, with SPS/PPS, every GopSeconds: that is where a client joining mid-program, or Jellyfin's
        // own remux of the channel, can start. libx264 and the VA-API encoders honour -force_key_frames with IDR
        // frames; QSV, NVENC and AMF turn a forced key frame into a plain I frame without headers that no demuxer
        // treats as a key frame (Jellyfin: "Unable to force key frames using these encoders, set key frames by
        // GOP"), so they get the GOP only, whose I frames are IDR.
        args.Add("-g");
        args.Add(gop.ToString(CultureInfo.InvariantCulture));
        args.Add("-keyint_min");
        args.Add(gop.ToString(CultureInfo.InvariantCulture));
        if (ForcedKeyFramesAreIdr(p.VideoEncoder))
        {
            args.Add("-force_key_frames");
            args.Add("expr:gte(t,n_forced*" + Math.Max(1, p.GopSeconds).ToString(CultureInfo.InvariantCulture) + ")");
        }

        if (x264)
        {
            args.Add("-sc_threshold");
            args.Add("0");
        }
    }

    private static readonly string[] X264Presets = { "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo" };
    private static readonly string[] QsvPresets = { "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow" };
    private static readonly string[] NvencPresets = { "default", "slow", "medium", "fast", "hp", "hq", "bd", "ll", "llhq", "llhp", "lossless", "losslesshp" };

    /// <summary>
    /// The -preset value for the profile's encoder, or null when the profile leaves it blank or the encoder has no
    /// preset option (VA-API, AMF and VideoToolbox take other knobs). libx264 and libx265 get the word as typed. The
    /// hardware encoders used to run at their own default (QSV's "medium"), which on an i5-8500T made an HDR10 chain
    /// 1.7x slower than "veryfast"; now they get the profile's preset in their own vocabulary: QSV knows
    /// veryfast..veryslow (ultrafast and superfast become veryfast, placebo veryslow), NVENC knows p1..p7 and its
    /// legacy names, so an x264 word is translated (veryfast is p2). Anything else is passed as typed.
    /// </summary>
    public static string? EncoderPreset(EncodingProfile p)
    {
        var preset = p.Preset?.Trim();
        if (string.IsNullOrEmpty(preset))
        {
            return null;
        }

        var encoder = p.VideoEncoder ?? string.Empty;
        if (encoder.StartsWith("lib", StringComparison.OrdinalIgnoreCase))
        {
            return preset;
        }

        var word = preset.ToLowerInvariant();
        if (encoder.EndsWith("_qsv", StringComparison.OrdinalIgnoreCase))
        {
            if (Array.IndexOf(QsvPresets, word) >= 0 || (word.Length == 1 && word[0] >= '1' && word[0] <= '7'))
            {
                return word;
            }

            return word switch
            {
                "ultrafast" or "superfast" => "veryfast",
                "placebo" => "veryslow",
                _ => preset
            };
        }

        if (encoder.EndsWith("_nvenc", StringComparison.OrdinalIgnoreCase))
        {
            if (Array.IndexOf(NvencPresets, word) >= 0 || (word.Length == 2 && word[0] == 'p' && word[1] >= '1' && word[1] <= '7'))
            {
                return word;
            }

            return word switch
            {
                "ultrafast" or "superfast" => "p1",
                "veryfast" => "p2",
                "faster" => "p3",
                "slower" => "p6",
                "veryslow" or "placebo" => "p7",
                _ => preset
            };
        }

        return null;
    }

    /// <summary>True for the encoders whose forced key frames are IDR frames with headers (libx264 and VA-API); false for QSV, NVENC and AMF.</summary>
    public static bool ForcedKeyFramesAreIdr(string encoder) =>
        encoder.StartsWith("lib", StringComparison.OrdinalIgnoreCase) || encoder.EndsWith("_vaapi", StringComparison.OrdinalIgnoreCase);

    /// <param name="audioFromGraph">True when the audio stream comes out of -filter_complex, which rules out -af.</param>
    /// <param name="padAudio">True to pad the sound with silence without end (only for a run cut by -t or by <paramref name="window"/>).</param>
    /// <param name="window">Where the sound starts and ends, or null to leave that to the encoder.</param>
    /// <param name="windowShift">How much later the window lies on the graph's clock: an output seek's skip.</param>
    private static void Output(List<string> args, EncodingProfile p, TimeSpan tsOffset, bool audioFromGraph = false, bool padAudio = false, AudioWindow? window = null, TimeSpan windowShift = default)
    {
        VideoCodec(args, p);

        args.Add("-c:a");
        args.Add("aac");
        args.Add("-b:a");
        args.Add(p.AudioBitrateKbps + "k");
        args.Add("-ar");
        args.Add("48000");
        args.Add("-ac");
        args.Add("2");
        if (!audioFromGraph)
        {
            args.Add("-af");
            args.Add("aresample=async=1:first_pts=0" + (padAudio ? ",apad" : string.Empty) + (window is null ? string.Empty : "," + window.Filter(windowShift)));
        }

        args.Add("-sn");
        args.Add("-dn");
        args.Add("-map_metadata");
        args.Add("-1");
        args.Add("-map_chapters");
        args.Add("-1");

        args.Add("-output_ts_offset");
        args.Add(Sec(tsOffset));
        args.Add("-muxdelay");
        args.Add("0");
        args.Add("-muxpreload");
        args.Add("0");
        args.Add("-mpegts_flags");
        args.Add("+initial_discontinuity");
        args.Add("-streamid");
        args.Add("0:256");
        args.Add("-streamid");
        args.Add("1:257");
        args.Add("-f");
        args.Add("mpegts");

        AddSplit(args, p.ExtraOutputArgs);
        args.Add("pipe:1");
    }

    private static void AddSplit(List<string> args, string? extra)
    {
        if (string.IsNullOrWhiteSpace(extra))
        {
            return;
        }

        args.AddRange(SplitArgs(extra));
    }

    /// <summary>Splits a command-line fragment honoring single and double quotes.</summary>
    public static IEnumerable<string> SplitArgs(string input)
    {
        var current = new StringBuilder();
        char? quote = null;
        foreach (var ch in input)
        {
            if (quote.HasValue)
            {
                if (ch == quote.Value)
                {
                    quote = null;
                }
                else
                {
                    current.Append(ch);
                }
            }
            else if (ch == '"' || ch == '\'')
            {
                quote = ch;
            }
            else if (char.IsWhiteSpace(ch))
            {
                if (current.Length > 0)
                {
                    yield return current.ToString();
                    current.Clear();
                }
            }
            else
            {
                current.Append(ch);
            }
        }

        if (current.Length > 0)
        {
            yield return current.ToString();
        }
    }

    private static string Sec(TimeSpan t) => t.TotalSeconds.ToString("0.000", CultureInfo.InvariantCulture);

    private static string N(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);

    /// <summary>A filter expression that is 1 while t is inside [from, to].</summary>
    private static string Between(double from, double to) => "between(t," + N(from) + "," + N(to) + ")";

    private static string NormalizeColor(string c)
    {
        if (string.IsNullOrWhiteSpace(c))
        {
            return "0x101010";
        }

        return c.StartsWith('#') ? "0x" + c[1..] : c;
    }

    internal static string EscapeDrawText(string text)
    {
        return text
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("'", "’", StringComparison.Ordinal)
            .Replace(":", "\\:", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("[", "\\[", StringComparison.Ordinal)
            .Replace("]", "\\]", StringComparison.Ordinal)
            .Replace(",", "\\,", StringComparison.Ordinal)
            .Replace(";", "\\;", StringComparison.Ordinal);
    }

    /// <summary>Quotes args for logging only.</summary>
    public static string ToLogString(IEnumerable<string> args)
    {
        return string.Join(' ', args.Select(a => a.Any(char.IsWhiteSpace) || a.Contains('\'') ? "\"" + a.Replace("\"", "\\\"", StringComparison.Ordinal) + "\"" : a));
    }
}

/// <summary>A colour description as ffmpeg names it: primaries, transfer and matrix, always limited (tv) range.</summary>
public sealed record OutputColorSpace(string Primaries, string Transfer, string Matrix)
{
    public static readonly OutputColorSpace Sdr = new("bt709", "bt709", "bt709");

    public static readonly OutputColorSpace Hdr10 = new("bt2020", "smpte2084", "bt2020nc");

    /// <summary>The setparams filter that stamps frames with this description.</summary>
    public string FrameTags => "setparams=color_primaries=" + Primaries + ":color_trc=" + Transfer + ":colorspace=" + Matrix + ":range=tv";
}
