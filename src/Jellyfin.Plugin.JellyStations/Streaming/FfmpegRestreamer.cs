using System.Collections.Concurrent;
using System.Globalization;
using Jellyfin.Plugin.JellyStations.Models;
using Jellyfin.Plugin.JellyStations.Scheduling;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.JellyStations.Streaming;

/// <summary>
/// Keeps a station's live MPEG-TS flowing: for each program on the timeline it runs one ffmpeg
/// process from the correct offset, pacing in real time, and hands the bytes to the BroadcastBuffer.
/// </summary>
public sealed class FfmpegRestreamer : IDisposable
{
    private const int MaxLogLines = 50;
    private static readonly TimeSpan MinSegment = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan HardKillGrace = TimeSpan.FromSeconds(2);

    /// <summary>How long before a boundary the next program's ffmpeg is started (see <see cref="PrerollReader"/>).</summary>
    internal static readonly TimeSpan WarmLead = TimeSpan.FromSeconds(12);

    /// <summary>How much of the next program is read ahead before its turn.</summary>
    internal static readonly TimeSpan PrerollSpan = TimeSpan.FromSeconds(3);

    /// <summary>The most the read-ahead holds in memory, whatever the bitrate.</summary>
    internal const long PrerollMaxBytes = 32L * 1024 * 1024;

    /// <summary>A warm start is not used when the stream reaches its boundary this much behind the clock; the cold start then catches up.</summary>
    private static readonly TimeSpan MaxWarmLate = TimeSpan.FromSeconds(5);

    /// <summary>Nor when the run before it finished this much before the boundary (it ended early).</summary>
    private static readonly TimeSpan MaxWarmEarly = TimeSpan.FromSeconds(5);

    /// <summary>How long the handover waits for a warm start that is still being set up.</summary>
    private static readonly TimeSpan WarmSetupWait = TimeSpan.FromSeconds(5);

    /// <summary>The most a weather segment's music mix may take (it normally takes well under a second).</summary>
    private static readonly TimeSpan MusicMixTimeout = TimeSpan.FromSeconds(30);

    /// <summary>How far past a boundary the schedule is asked what follows it.</summary>
    private static readonly TimeSpan BoundaryProbe = TimeSpan.FromMilliseconds(50);

    private readonly Guid _stationId;
    private readonly string _stationName;
    private readonly string _ffmpegPath;
    private readonly EncodingProfile _profile;
    private readonly GlobalSettings _settings;
    private readonly IScheduleResolver _resolver;
    private readonly Func<string?> _logoPath;
    private readonly LogoOverlayConfig _overlay;
    private readonly UpNextCardConfig _upNext;
    private readonly string _cardsDir;
    private readonly TimeZoneInfo _zone;
    private readonly string _cardText;
    private readonly BroadcastBuffer _buffer;
    private readonly ILogger _logger;
    private readonly CancellationTokenSource _cts = new();
    private readonly TaskCompletionSource _firstBytes = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly ConcurrentQueue<string> _recentErrors = new();
    private readonly Action<string>? _onFault;
    private readonly HardwareDecodePolicy _policy;
    private readonly HashSet<string> _softwarePrograms = new(StringComparer.Ordinal);
    private readonly Func<ScheduleEntry, DateTime, EncodingProfile, WeatherSegment?>? _weather;
    private readonly SubtitleExtractor? _subtitles;
    private readonly Services.ProblemFileLog? _problems;
    private readonly Library.InterlaceCheckService? _interlace;
    private readonly List<string> _hardwareProblemPaths = new();
    private int _weatherFailures;
    private string? _lastStderr;
    private ProcessRunner? _current;
    private TsPacer? _pacer;
    private SegmentTelemetry? _telemetry;
    private long _lastOutputTicks;
    private int _cpuPid;
    private TimeSpan? _cpuTime;
    private DateTime _cpuSampledUtc;
    private double? _cpuCores;
    private Task? _loop;
    private bool _slateTextSupported = true;
    private bool _overlaySupported = true;
    private bool _upNextSupported = true;
    private bool _hardwareDecodeSupported = true;
    private bool _tonemapSupported = true;
    private double _tsOffsetFloorSeconds;
    /// <summary>Where the sound of the run on the air ends, in channel samples (48 kHz), or -1: the next run's sound starts there.</summary>
    private long _audioEnd = -1;
    private readonly AvSyncMonitor _avSync;
    private Task<WarmStart?>? _warmTask;
    private bool _musicMixSupported = true;
    private string? _onAirMixPath;
    private readonly string _musicMixDir = Path.Combine(Path.GetTempPath(), "JellyStations", "weather-music");
    private int _consecutiveFailures;
    private string? _lastFailedProgramId;
    private string? _unopenedProgramId;

    public FfmpegRestreamer(
        Guid stationId,
        string stationName,
        string ffmpegPath,
        EncodingProfile profile,
        GlobalSettings settings,
        IScheduleResolver resolver,
        Func<string?> logoPath,
        LogoOverlayConfig overlay,
        string cardText,
        BroadcastBuffer buffer,
        ILogger logger,
        Action<string>? onFault = null,
        HardwareDecodePolicy? policy = null,
        UpNextCardConfig? upNext = null,
        string? cardsDir = null,
        string? timeZoneId = null,
        Func<ScheduleEntry, DateTime, EncodingProfile, WeatherSegment?>? weather = null,
        SubtitleExtractor? subtitles = null,
        Services.ProblemFileLog? problems = null,
        Library.InterlaceCheckService? interlace = null)
    {
        _interlace = interlace;
        _avSync = new AvSyncMonitor(OnAvSyncIssue);
        _subtitles = subtitles;
        _problems = problems;
        _weather = weather;
        _upNext = upNext ?? new UpNextCardConfig();
        _cardsDir = cardsDir ?? Path.Combine(Path.GetTempPath(), "JellyStations", "cards");
        _zone = UpNextCard.Zone(timeZoneId);
        _onFault = onFault;
        _policy = policy ?? (string.IsNullOrEmpty(profile.HardwareDecode) ? HardwareDecodePolicy.Software : HardwareDecodePolicy.Permissive(profile.HardwareDecode));
        _stationId = stationId;
        _stationName = stationName;
        _ffmpegPath = ffmpegPath;
        _profile = profile;
        _settings = settings;
        _resolver = resolver;
        _logoPath = logoPath;
        _overlay = overlay;
        _cardText = string.IsNullOrWhiteSpace(cardText) ? Station.DefaultCardText : cardText;
        _buffer = buffer;
        _logger = logger;
    }

    public DateTime StartedUtc { get; private set; }

    public ScheduleEntry? CurrentEntry { get; private set; }

    public int? CurrentPid => _current?.HasExited == false ? _current.Pid : null;

    public Task FirstBytes => _firstBytes.Task;

    public IReadOnlyList<string> RecentErrors => _recentErrors.ToArray();

    /// <summary>What the encoder is doing right now, for the dashboard. Sampling CPU needs two calls a little apart.</summary>
    public EncoderSnapshot Snapshot()
    {
        var proc = _current;
        var running = proc is { HasExited: false };
        var telemetry = _telemetry;
        var pacer = _pacer;
        var lastOutput = Volatile.Read(ref _lastOutputTicks);
        var requested = _profile.HardwareDecode ?? string.Empty;
        return new EncoderSnapshot
        {
            ProcessRunning = running,
            Title = telemetry?.Title,
            IsSlate = telemetry?.IsSlate ?? false,
            SegmentStartedUtc = telemetry?.StartedUtc,
            RequestedDecoder = requested,
            ActiveDecoder = telemetry?.HardwareDecode ?? (_hardwareDecodeSupported ? requested : string.Empty),
            DecoderDisabled = !_hardwareDecodeSupported && requested.Length > 0,
            DecoderFallback = telemetry?.DecoderFallback,
            DecoderSkipReason = telemetry?.DecoderSkipReason,
            DecoderSkipAfterFailure = telemetry?.DecoderSkipAfterFailure ?? false,
            GpuDevice = running ? ProcessInspector.OpenGpuDevice(proc!.Pid) : null,
            CanInspectDevices = ProcessInspector.CanInspect,
            VideoEncoder = _profile.VideoEncoder,
            HdrOutput = _profile.IsHdrOutput,
            ToneMapping = telemetry?.ToneMapping ?? false,
            SourceIsHdr = telemetry?.SourceIsHdr ?? false,
            Overlay = telemetry?.Overlay ?? false,
            CpuCores = SampleCpu(running ? proc : null),
            AheadSeconds = pacer?.Margin?.TotalSeconds,
            MinAheadSeconds = pacer?.MinMargin?.TotalSeconds,
            SecondsSinceOutput = running && lastOutput > 0 ? (DateTime.UtcNow - new DateTime(lastOutput, DateTimeKind.Utc)).TotalSeconds : null,
            Warnings = telemetry?.Warnings ?? 0,
            LastWarning = telemetry?.LastWarning,
            AvSync = _avSync.Snapshot()
        };
    }

    /// <summary>CPU cores the current ffmpeg has used since the previous sample of the same process; the first sample has no answer.</summary>
    private double? SampleCpu(ProcessRunner? proc)
    {
        if (proc is null)
        {
            _cpuPid = 0;
            _cpuTime = null;
            _cpuCores = null;
            return null;
        }

        var now = DateTime.UtcNow;
        var time = proc.ProcessorTime;
        var pid = proc.Pid;
        if (time.HasValue && _cpuTime.HasValue && _cpuPid == pid)
        {
            var wall = (now - _cpuSampledUtc).TotalSeconds;
            if (wall < 0.5)
            {
                return _cpuCores;
            }

            _cpuCores = Math.Max(0, (time.Value - _cpuTime.Value).TotalSeconds / wall);
        }
        else
        {
            _cpuCores = null;
        }

        _cpuPid = pid;
        _cpuTime = time;
        _cpuSampledUtc = now;
        return _cpuCores;
    }

    public void Start()
    {
        if (_loop is not null)
        {
            return;
        }

        StartedUtc = DateTime.UtcNow;
        _loop = Task.Run(() => RunAsync(_cts.Token));
    }

    private async Task RunAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                // The next program, started before the boundary while the last one played, takes over without a gap.
                var warm = await TakeWarmAsync().ConfigureAwait(false);
                if (warm is not null)
                {
                    CurrentEntry = warm.Entry;
                    if (warm.Program is not null)
                    {
                        await PlayProgramAsync(warm.Program, warm, ct).ConfigureAwait(false);
                    }
                    else
                    {
                        await PlayWeatherAsync(warm.Entry, DateTime.UtcNow, warm.Entry.EndUtc - DateTime.UtcNow, ct, warm).ConfigureAwait(false);
                    }

                    continue;
                }

                var now = DateTime.UtcNow;
                var resolved = _resolver.Resolve(_stationId, now);
                if (resolved is null)
                {
                    await RunSlateAsync(TimeSpan.FromSeconds(30), "Station unavailable", ct).ConfigureAwait(false);
                    continue;
                }

                var entry = resolved.Entry;
                var remaining = entry.EndUtc - now;
                if (remaining < MinSegment)
                {
                    await Task.Delay(remaining > TimeSpan.Zero ? remaining : TimeSpan.FromMilliseconds(200), ct).ConfigureAwait(false);
                    continue;
                }

                CurrentEntry = entry;

                if (entry.Kind == EntryKind.Weather)
                {
                    await PlayWeatherAsync(entry, now, remaining, ct).ConfigureAwait(false);
                    continue;
                }

                // A multi-part item (Blu-ray split into part1/part2) plays as consecutive segments on one clock:
                // the part the offset falls in now, then the loop comes back here for the next part.
                var segment = entry.Item?.SegmentAt(resolved.Offset);
                string? openProblem = null;
                var playable = entry.Kind != EntryKind.Slate
                    && entry.Item is not null
                    && segment is not null
                    && entry.ProgramId != _lastFailedProgramId
                    && (openProblem = FileProbe.Describe(segment.Part.Path)) is null;

                if (!playable)
                {
                    if (openProblem is not null && entry.Item is not null)
                    {
                        _logger.LogWarning("JellyStations [{Station}]: cannot open {Title}: {Reason}", _stationName, entry.Item.DisplayTitle, openProblem);
                        Fault(entry.Item.DisplayTitle + ": " + openProblem);
                        // The card for a long program is drawn in pieces and the file is tried again between them: one airing, one report.
                        if (entry.ProgramId != _unopenedProgramId)
                        {
                            _unopenedProgramId = entry.ProgramId;
                            Problem(segment?.Part.Path, entry.Item, ProblemKind.CannotOpen, openProblem);
                        }
                    }

                    var text = entry.Kind == EntryKind.Slate ? _cardText : Station.DefaultCardText;
                    await RunSlateAsync(remaining, text, ct, entry.EndUtc).ConfigureAwait(false);
                    continue;
                }

                var launch = await PrepareProgramAsync(entry, segment!, now, NextTsOffset(), ct).ConfigureAwait(false);
                await PlayProgramAsync(launch, null, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                DiscardWarm();
                _logger.LogError(ex, "JellyStations [{Station}]: restreamer loop error", _stationName);
                Fault("Restreamer error: " + ex.Message);
                try
                {
                    await Task.Delay(TimeSpan.FromSeconds(3), ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }

        DiscardWarm();
    }

    /// <summary>One ffmpeg run's own record: its telemetry and its last stderr line, kept apart while it is warming up.</summary>
    private class RunTrace
    {
        public required SegmentTelemetry Telemetry { get; init; }

        /// <summary>The last line this process wrote to stderr.</summary>
        public string? LastStderr { get; set; }
    }

    /// <summary>One part of a program, ready to start: its ffmpeg arguments and what is needed to judge how it went.</summary>
    private sealed class ProgramLaunch : RunTrace
    {
        public required ScheduleEntry Entry { get; init; }

        public required PlayableSegment Part { get; init; }

        /// <summary>When it goes on the air, on the schedule's clock.</summary>
        public required DateTime StartUtc { get; init; }

        /// <summary>How long it plays: to the end of the part, or to the end of the entry when that comes first.</summary>
        public required TimeSpan Length { get; init; }

        /// <summary>True when the schedule ends the program before the part's file does.</summary>
        public required bool Cut { get; init; }

        public required TimeSpan TsOffset { get; init; }

        public required List<string> Args { get; init; }

        public required FfmpegArgsBuilder.AudioWindow Audio { get; init; }

        public required EncodingProfile Profile { get; init; }

        public FfmpegArgsBuilder.LogoOverlayInput? Overlay { get; init; }

        public FfmpegArgsBuilder.UpNextCardInput? UpNext { get; init; }

        public FfmpegArgsBuilder.UpNextCardInput? NowPlaying { get; init; }

        public FfmpegArgsBuilder.SubtitleInput? Subtitles { get; init; }

        public string? SoftwareReason { get; init; }

        public bool SoftwareAfterFailure { get; init; }

        public bool Tonemap { get; init; }

        public string? FoundFields { get; init; }

        public PlayableItem Item => Entry.Item!;

        public DateTime SegmentEnd => StartUtc + Length;
    }

    /// <summary>
    /// The next run's ffmpeg started before its turn, its first seconds read ahead (see <see cref="PrerollReader"/>):
    /// a program part (<see cref="Program"/>) or a weather segment (<see cref="Weather"/>).
    /// </summary>
    private sealed class WarmStart : IDisposable
    {
        public ProgramLaunch? Program { get; init; }

        public WeatherSegment? Weather { get; init; }

        /// <summary>The weather segment's audio window, planned with it.</summary>
        public FfmpegArgsBuilder.AudioWindow? WeatherAudio { get; init; }

        public required ScheduleEntry Entry { get; init; }

        /// <summary>The boundary it starts at, on the schedule's clock.</summary>
        public required DateTime StartUtc { get; init; }

        public required TimeSpan TsOffset { get; init; }

        public required RunTrace Trace { get; init; }

        public string Title => Program?.Item.DisplayTitle ?? Weather?.Title ?? Entry.Title;

        public required ProcessRunner Process { get; init; }

        public required PrerollReader Feed { get; init; }

        public void Dispose() => Process.Dispose();
    }

    /// <summary>When to start the next program and where its timestamps must carry on from.</summary>
    private sealed record WarmPlan(DateTime AtUtc, DateTime BoundaryUtc, TimeSpan TsOffset);

    /// <summary>
    /// Builds the ffmpeg run of one program part starting at <paramref name="startUtc"/> (now, or the coming boundary
    /// for a warm start). Touches no state of the loop but the session-wide fallbacks the helpers already manage.
    /// </summary>
    private async Task<ProgramLaunch> PrepareProgramAsync(ScheduleEntry entry, PlayableSegment part, DateTime startUtc, TimeSpan tsOffset, CancellationToken ct)
    {
        var item = entry.Item!;
        var remaining = entry.EndUtc - startUtc;
        // Cut the file when the schedule ends before it does; otherwise play the file (this part) to its end. Either
        // way the run is limited to its planned length, so the next one's timestamps can follow on exactly.
        var cut = remaining < part.Remaining;
        var length = cut ? remaining : part.Remaining;
        var overlay = OverlayInput();
        var profile = EffectiveProfile();
        var upNext = await UpNextInputAsync(entry, length, part.IsLast || cut, profile, ct).ConfigureAwait(false);
        var nowPlaying = await NowPlayingInputAsync(entry, startUtc - entry.StartUtc, length, upNext?.Windows, profile, ct).ConfigureAwait(false);
        string? softwareReason = null;
        var softwareAfterFailure = false;
        if (profile.HardwareDecode.Length > 0)
        {
            bool failedBefore;
            lock (_softwarePrograms)
            {
                failedBefore = _softwarePrograms.Contains(entry.ProgramId);
            }

            if (failedBefore)
            {
                softwareReason = profile.HardwareDecode + " failed on this program";
                softwareAfterFailure = true;
            }
            else
            {
                softwareReason = _policy.WhyNot(part.Part);
            }

            if (softwareReason is not null)
            {
                profile = WithoutHardwareDecode(profile);
            }
        }

        var hdrOutput = profile.IsHdrOutput;
        var tonemap = !hdrOutput && part.Part.IsHdr && _tonemapSupported;
        // An HDR10 channel needs the source's transfer to keep or convert it; an SDR channel only to tone map it.
        var transfer = hdrOutput || tonemap ? part.Part.HdrTransfer : null;
        var subtitles = await SubtitleInputAsync(part.Part, ct).ConfigureAwait(false);
        // A file flagged progressive whose picture carries fields all the same (found by the background check)
        // is deinterlaced like a flagged one, with the field order the check saw.
        var foundFields = profile.DeinterlacesByFile ? _interlace?.FoundFieldOrder(part.Part) : null;
        var audio = PlanAudio(tsOffset, length);
        var args = FfmpegArgsBuilder.ForSource(part.Part.Path, part.Part.HasAudio, part.Part.AudioStreamIndex, transfer, part.Seek, length, tsOffset, profile, overlay, part.Part.VideoCodec, upNext, subtitles, part.Part.IsInterlaced || foundFields is not null, foundFields, audio, nowPlaying);
        PrepareNextSubtitles(entry, ct);
        if (profile.DeinterlacesByFile && _interlace is not null && NextProgramAfter(entry)?.Item is { } upcoming)
        {
            // Whatever airs next is looked at first, so a file the check has not reached yet is settled before its turn.
            _interlace.Prioritize(upcoming);
        }

        return new ProgramLaunch
        {
            Entry = entry,
            Part = part,
            StartUtc = startUtc,
            Length = length,
            Cut = cut,
            TsOffset = tsOffset,
            Args = args,
            Audio = audio,
            Profile = profile,
            Telemetry = new SegmentTelemetry(item.DisplayTitle, isSlate: false, profile.HardwareDecode, profile.VideoEncoder, tonemap, part.Part.IsHdr, overlay is not null)
            {
                DecoderSkipReason = softwareReason,
                DecoderSkipAfterFailure = softwareAfterFailure
            },
            Overlay = overlay,
            UpNext = upNext,
            NowPlaying = nowPlaying,
            Subtitles = subtitles,
            SoftwareReason = softwareReason,
            SoftwareAfterFailure = softwareAfterFailure,
            Tonemap = tonemap,
            FoundFields = foundFields
        };
    }

    /// <summary>Puts one program part on the air (started now, or the warm start already running) and deals with how it ended.</summary>
    private async Task PlayProgramAsync(ProgramLaunch launch, WarmStart? warm, CancellationToken ct)
    {
        var entry = launch.Entry;
        var item = launch.Item;
        var part = launch.Part;
        var profile = launch.Profile;
        var hardwareDecode = profile.HardwareDecode.Length > 0;
        var upNext = launch.UpNext;
        var nowPlaying = launch.NowPlaying;
        var subtitles = launch.Subtitles;
        var foundFields = launch.FoundFields;
        _logger.LogInformation(
            "JellyStations [{Station}]: playing {Title}{Part} from {Seek} ({Remaining} remaining){Warm}{Hdr}{Hw}{NowCard}{Card}{Subs}{Deint}",
            _stationName,
            item.DisplayTitle,
            item.IsMultiPart ? " part " + (part.Index + 1) + "/" + item.Parts.Count : string.Empty,
            part.Seek.ToString(@"hh\:mm\:ss"),
            (entry.EndUtc - launch.StartUtc).ToString(@"hh\:mm\:ss"),
            warm is null ? string.Empty : string.Create(CultureInfo.InvariantCulture, $", warm start ({warm.Feed.Held.TotalSeconds:0.0} s ready)"),
            profile.IsHdrOutput ? (part.Part.IsHdr ? ", HDR10 out" : ", SDR source into HDR10") : launch.Tonemap ? ", tone mapping HDR to SDR" : string.Empty,
            hardwareDecode ? ", " + profile.HardwareDecode + " decoding" : launch.SoftwareReason is null ? string.Empty : ", software decoding (" + launch.SoftwareReason + ")",
            nowPlaying is null ? string.Empty : ", now playing card at " + nowPlaying.Windows[0].From.ToString("0", CultureInfo.InvariantCulture) + "s",
            upNext is null ? string.Empty : ", up next card at " + string.Join(", ", upNext.Windows.Select(w => w.From.ToString("0", CultureInfo.InvariantCulture) + "s")),
            subtitles is null ? (part.Part.HasSubtitles ? ", subtitles unavailable" : string.Empty) : subtitles.IsBitmap ? ", bitmap subtitles" : ", subtitles burned in",
            foundFields is not null ? ", deinterlacing (interlacing found in the picture, " + foundFields + ")" : profile.Deinterlaces(part.Part.IsInterlaced) ? ", deinterlacing" : string.Empty);
        _logger.LogDebug("JellyStations ffmpeg {Args}", FfmpegArgsBuilder.ToLogString(launch.Args));
        launch.Telemetry.MarkOnAir();
        _telemetry = launch.Telemetry;
        OnAirAudio(launch.Audio);
        _lastStderr = launch.LastStderr;

        var next = new WarmPlan(launch.SegmentEnd - WarmLead, launch.SegmentEnd, launch.TsOffset + launch.Length);
        // The run is limited to its length by ffmpeg itself; the hard stop is only for a hung encoder, and leaves room
        // for a chain of warm starts running up to MaxWarmLate behind the clock.
        var hardKill = entry.EndUtc + HardKillGrace + MaxWarmLate;
        var started = DateTime.UtcNow;
        var exitCode = warm is null
            ? await RunProcessAsync(launch.Args, hardKill, ct, line => OnRunStderr(line, launch), next).ConfigureAwait(false)
            : await RunStartedAsync(warm.Process, warm.Feed, _pacer ?? new TsPacer(), hardKill, ct, next).ConfigureAwait(false);
        var ran = DateTime.UtcNow - started;

        if (ct.IsCancellationRequested)
        {
            return;
        }

        // Early means before this segment's planned end: a part finishing on time is not a failure.
        var endedEarly = DateTime.UtcNow < launch.SegmentEnd - MinSegment;
        var quickFailure = IsQuickFailure(exitCode, ran);
        if (quickFailure || endedEarly)
        {
            // Whatever was started for the boundary was planned on this run reaching it.
            DiscardWarm();
        }

        if (quickFailure && hardwareDecode)
        {
            // The GPU decoders do not fall back to software by themselves. A device that cannot be opened
            // (missing driver, wrong node) fails every file, so that disables hardware decoding for the
            // session; anything else is taken as this file being beyond the decoder and only this program
            // is replayed in software.
            var detail = _telemetry?.FirstError ?? _lastStderr;
            bool deviceProblem;
            lock (_softwarePrograms)
            {
                deviceProblem = _telemetry?.DecoderFallback is not null || _softwarePrograms.Count > 0;
            }

            if (deviceProblem)
            {
                _hardwareDecodeSupported = false;
                // The device, not the files: take back what was put down to the first file it failed on.
                foreach (var blamed in _hardwareProblemPaths)
                {
                    _problems?.Retract(blamed, ProblemKind.HardwareDecode);
                }

                _hardwareProblemPaths.Clear();
                _logger.LogWarning("JellyStations [{Station}]: ffmpeg exited with {Code} with {Kind} decoding; continuing with software decoding", _stationName, exitCode, profile.HardwareDecode);
                Fault(profile.HardwareDecode + " hardware decoding failed on " + item.DisplayTitle + " (ffmpeg exit " + exitCode + "); software decoding until the stream restarts" + Detail(detail));
            }
            else
            {
                lock (_softwarePrograms)
                {
                    _softwarePrograms.Add(entry.ProgramId);
                }

                _hardwareProblemPaths.Add(part.Part.Path);
                Problem(part.Part.Path, item, ProblemKind.HardwareDecode, profile.HardwareDecode + " decoding stopped with ffmpeg exit " + exitCode + Detail(detail));
                _logger.LogWarning("JellyStations [{Station}]: ffmpeg exited with {Code} with {Kind} decoding on {Title}; replaying it with software decoding", _stationName, exitCode, profile.HardwareDecode, item.DisplayTitle);
                Fault(profile.HardwareDecode + " could not decode " + item.DisplayTitle + " (ffmpeg exit " + exitCode + "); this program plays with software decoding" + Detail(detail));
            }

            return;
        }

        if (quickFailure && launch.Tonemap)
        {
            // zscale/tonemap missing from this ffmpeg build: play the HDR file untouched (tagged SDR) rather than show a card.
            _tonemapSupported = false;
            _logger.LogWarning("JellyStations [{Station}]: ffmpeg exited with {Code} while tone mapping; continuing without tone mapping", _stationName, exitCode);
            Fault("HDR tone mapping failed (ffmpeg exit " + exitCode + "); HDR programs play without it until the stream restarts" + Detail(_lastStderr));
            return;
        }

        if (quickFailure && (upNext is not null || nowPlaying is not null))
        {
            // The card overlays are the newest things in the graph: drop them for this session and replay.
            _upNextSupported = false;
            var cards = upNext is null ? "Now playing card" : nowPlaying is null ? "Up next card" : "Up next and Now playing cards";
            _logger.LogWarning("JellyStations [{Station}]: ffmpeg exited with {Code} with the {Cards}; continuing without cards", _stationName, exitCode, cards);
            Fault(cards + " failed (ffmpeg exit " + exitCode + "); cards disabled until the stream restarts" + Detail(_lastStderr));
            return;
        }

        if (quickFailure && launch.Overlay is not null)
        {
            // The overlay filter (or the logo file) is the likely culprit: drop the overlay for this session and replay.
            _overlaySupported = false;
            _logger.LogWarning("JellyStations [{Station}]: ffmpeg exited with {Code} with the logo overlay; continuing without it", _stationName, exitCode);
            Fault("Logo overlay failed (ffmpeg exit " + exitCode + "); disabled until the stream restarts");
            return;
        }

        if (quickFailure)
        {
            _consecutiveFailures++;
            _lastFailedProgramId = entry.ProgramId;
            _logger.LogWarning("JellyStations [{Station}]: ffmpeg exited with {Code} after {Seconds:0.0}s for {Path}", _stationName, exitCode, ran.TotalSeconds, item.Path);
            Fault(item.DisplayTitle + ": ffmpeg exited with code " + exitCode + " after " + ran.TotalSeconds.ToString("0.0", CultureInfo.InvariantCulture)
                + "s (" + part.Part.Path + ")" + Detail(_lastStderr));
            Problem(part.Part.Path, item, ProblemKind.WouldNotPlay, "ffmpeg exit " + exitCode + Detail(_telemetry?.FirstError ?? _lastStderr));
            if (_consecutiveFailures >= 5)
            {
                _logger.LogError("JellyStations [{Station}]: 5 consecutive encoder failures; showing a slate for 60s", _stationName);
                Fault("5 consecutive encoder failures; showing a slate for 60s");
                await RunSlateAsync(TimeSpan.FromSeconds(60), "Technical difficulties", ct).ConfigureAwait(false);
                _consecutiveFailures = 0;
            }
            else
            {
                await Task.Delay(TimeSpan.FromSeconds(Math.Min(5, _consecutiveFailures * 2)), ct).ConfigureAwait(false);
            }
        }
        else if (endedEarly)
        {
            _consecutiveFailures = 0;
            _lastFailedProgramId = entry.ProgramId;
            _logger.LogInformation("JellyStations [{Station}]: {Title} ended early (exit {Code}); filling until scheduled end", _stationName, item.DisplayTitle, exitCode);
            Problem(part.Part.Path, item, ProblemKind.EndedEarly, EndedEarlyDetail(launch.SegmentEnd - DateTime.UtcNow, part.Seek + ran, exitCode, _telemetry?.FirstDamage ?? _telemetry?.FirstError));
        }
        else
        {
            _consecutiveFailures = 0;
            var damage = _telemetry?.Damage ?? 0;
            if (damage >= FfmpegStderr.DamageLinesToReport)
            {
                Problem(part.Part.Path, item, ProblemKind.DecodeErrors, damage.ToString(CultureInfo.InvariantCulture) + " lines of decode errors, the first: " + _telemetry?.FirstDamage);
            }
            else if (!launch.SoftwareAfterFailure)
            {
                // Played to its end from the start and uncut: whatever was wrong with it before is not any more.
                _problems?.PlayedClean(part.Part.Path, whole: !launch.Cut && part.Seek < MinSegment && damage == 0);
            }

            // With the next program warmed up it takes over straight away. Otherwise, when the file ran out a hair
            // before the clock (metadata runtime vs. real length), wait it out rather than re-spawning ffmpeg for a
            // fraction of a second until the offset moves on.
            if (!await WarmReadyAsync().ConfigureAwait(false))
            {
                var gap = launch.SegmentEnd - DateTime.UtcNow;
                if (gap > TimeSpan.FromMilliseconds(200))
                {
                    await Task.Delay(gap, ct).ConfigureAwait(false);
                }
            }
        }
    }

    /// <summary>
    /// Starts the program that follows <paramref name="plan"/>'s boundary, if one does: resolved at the boundary,
    /// with its timestamps carrying on where this run's end, its first seconds read ahead. Null when what follows is
    /// not a playable program (weather, a slate, a file that will not open) or the start failed; the loop then
    /// starts it the ordinary way.
    /// </summary>
    private async Task<WarmStart?> WarmUpAsync(WarmPlan plan, CancellationToken ct)
    {
        try
        {
            var following = _resolver.Resolve(_stationId, plan.BoundaryUtc + BoundaryProbe)?.Entry;
            if (following is { Kind: EntryKind.Weather })
            {
                return await WarmWeatherAsync(following, plan, ct).ConfigureAwait(false);
            }

            var target = WarmTarget(plan.BoundaryUtc);
            if (target is null)
            {
                return null;
            }

            var (entry, part) = target.Value;
            if (entry.ProgramId == _lastFailedProgramId || FileProbe.Describe(part.Part.Path) is not null)
            {
                return null;
            }

            var launch = await PrepareProgramAsync(entry, part, plan.BoundaryUtc, plan.TsOffset, ct).ConfigureAwait(false);
            if (ct.IsCancellationRequested)
            {
                return null;
            }

            var proc = ProcessRunner.Start(_ffmpegPath, launch.Args, line => OnRunStderr(line, launch));
            var feed = new PrerollReader(proc.Stdout);
            feed.Start(PrerollSpan, PrerollMaxBytes, ct);
            _logger.LogInformation("JellyStations [{Station}]: warming up {Title} to follow at {Boundary:HH:mm:ss} UTC", _stationName, entry.Item!.DisplayTitle, plan.BoundaryUtc);
            return new WarmStart { Program = launch, Entry = entry, StartUtc = plan.BoundaryUtc, TsOffset = plan.TsOffset, Trace = launch, Process = proc, Feed = feed };
        }
        catch (OperationCanceledException)
        {
            return null;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "JellyStations [{Station}]: could not warm up the next program; it starts at the boundary instead", _stationName);
            return null;
        }
    }

    /// <summary>
    /// Builds the weather segment that starts at the boundary (screens drawn, music mixed) and starts its ffmpeg, so
    /// the drawing, which can take seconds, is done while the previous segment is still on the air.
    /// </summary>
    private async Task<WarmStart?> WarmWeatherAsync(ScheduleEntry entry, WarmPlan plan, CancellationToken ct)
    {
        if (_weather is null || entry.EndUtc - plan.BoundaryUtc < MinSegment)
        {
            return null;
        }

        var profile = EffectiveProfile();
        var segment = _weather(entry, plan.BoundaryUtc, profile);
        if (segment is null || segment.Slides.Count == 0 || (segment.StartUtc - plan.BoundaryUtc).Duration() > TimeSpan.FromSeconds(0.5) || segment.TotalSeconds < MinSegment.TotalSeconds)
        {
            return null;
        }

        if (segment.Audio.Count > 0)
        {
            segment.MixedAudioPath = await MixWeatherMusicAsync(segment, ct).ConfigureAwait(false);
        }

        if (ct.IsCancellationRequested)
        {
            return null;
        }

        var audio = PlanAudio(plan.TsOffset, TimeSpan.FromSeconds(segment.TotalSeconds));
        var args = FfmpegArgsBuilder.ForWeather(segment, plan.TsOffset, profile, audio: audio);
        _logger.LogDebug("JellyStations ffmpeg {Args}", FfmpegArgsBuilder.ToLogString(args));
        var trace = new RunTrace { Telemetry = new SegmentTelemetry(segment.Title, isSlate: false, string.Empty, profile.VideoEncoder, toneMapping: false, sourceIsHdr: false, overlay: false) };
        var proc = ProcessRunner.Start(_ffmpegPath, args, line => OnRunStderr(line, trace));
        var feed = new PrerollReader(proc.Stdout);
        feed.Start(PrerollSpan, PrerollMaxBytes, ct);
        _logger.LogInformation("JellyStations [{Station}]: warming up the next weather segment to follow at {Boundary:HH:mm:ss} UTC", _stationName, plan.BoundaryUtc);
        return new WarmStart { Weather = segment, WeatherAudio = audio, Entry = entry, StartUtc = plan.BoundaryUtc, TsOffset = plan.TsOffset, Trace = trace, Process = proc, Feed = feed };
    }

    /// <summary>The program part that starts at <paramref name="boundaryUtc"/>, or null when no playable program part does.</summary>
    private (ScheduleEntry Entry, PlayableSegment Part)? WarmTarget(DateTime boundaryUtc)
    {
        // Looked up a hair past the boundary, so an entry ending there is not mistaken for the one that follows.
        var probe = boundaryUtc + BoundaryProbe;
        var resolved = _resolver.Resolve(_stationId, probe);
        if (resolved is null || resolved.Entry.Kind != EntryKind.Program || resolved.Entry.Item is null)
        {
            return null;
        }

        var offset = resolved.Offset - BoundaryProbe;
        var part = resolved.Entry.Item.SegmentAt(offset < TimeSpan.Zero ? TimeSpan.Zero : offset);
        var length = resolved.Entry.EndUtc - boundaryUtc;
        if (part.Remaining < MinSegment || length < MinSegment)
        {
            return null;
        }

        return (resolved.Entry, part);
    }

    /// <summary>True when a warm start for the coming boundary is up (waiting briefly for one still being set up).</summary>
    private async Task<bool> WarmReadyAsync()
    {
        var task = _warmTask;
        if (task is null)
        {
            return false;
        }

        try
        {
            return await task.WaitAsync(WarmSetupWait).ConfigureAwait(false) is not null;
        }
        catch (Exception)
        {
            return false;
        }
    }

    /// <summary>
    /// The warm start for this boundary when it still fits: the schedule still has that program part there, and the
    /// stream has not drifted from the clock (a run that lagged starts the next one the ordinary way, on the clock).
    /// Anything that does not fit is stopped.
    /// </summary>
    private async Task<WarmStart?> TakeWarmAsync()
    {
        if (!await WarmReadyAsync().ConfigureAwait(false))
        {
            DiscardWarm();
            return null;
        }

        var warm = _warmTask!.Result!;
        _warmTask = null;
        var now = DateTime.UtcNow;
        string? reason = null;
        if (now > warm.StartUtc + MaxWarmLate)
        {
            reason = "the stream is " + (now - warm.StartUtc).TotalSeconds.ToString("0.0", CultureInfo.InvariantCulture) + " s behind the clock";
        }
        else if (now < warm.StartUtc - MaxWarmEarly)
        {
            reason = "the run before it ended early";
        }
        else if (warm.Program is { } launch)
        {
            var target = WarmTarget(launch.StartUtc);
            if (target is null || target.Value.Entry.ProgramId != launch.Entry.ProgramId || target.Value.Part.Index != launch.Part.Index
                || (target.Value.Part.Seek - launch.Part.Seek).Duration() > TimeSpan.FromSeconds(1))
            {
                reason = "the schedule changed";
            }
        }
        else if (_resolver.Resolve(_stationId, warm.StartUtc + BoundaryProbe)?.Entry is not { Kind: EntryKind.Weather } same || same.ProgramId != warm.Entry.ProgramId)
        {
            reason = "the schedule changed";
        }

        if (reason is null)
        {
            return warm;
        }

        _logger.LogInformation("JellyStations [{Station}]: not using the warm start of {Title}: {Reason}", _stationName, warm.Title, reason);
        warm.Dispose();
        return null;
    }

    /// <summary>Stops a warm start that will not be used (now, or once it has finished setting up).</summary>
    private void DiscardWarm()
    {
        var task = Interlocked.Exchange(ref _warmTask, null);
        if (task is null)
        {
            return;
        }

        _ = task.ContinueWith(t => { if (t.IsCompletedSuccessfully) { t.Result?.Dispose(); } }, TaskScheduler.Default);
    }

    /// <summary>A run's stderr: into its own telemetry, and the station's last line while it is the one on the air.</summary>
    private void OnRunStderr(string line, RunTrace trace)
    {
        if (string.IsNullOrWhiteSpace(line))
        {
            return;
        }

        trace.LastStderr = line.Trim();
        trace.Telemetry.Observe(line);
        if (ReferenceEquals(_telemetry, trace.Telemetry))
        {
            _lastStderr = trace.LastStderr;
        }

        Note(line);
        _logger.LogDebug("JellyStations ffmpeg [{Station}]: {Line}", _stationName, line);
    }

    /// <summary>The station's profile, minus hardware decoding once it has failed in this session.</summary>
    private EncodingProfile EffectiveProfile()
    {
        if (_hardwareDecodeSupported || _profile.HardwareDecode.Length == 0)
        {
            return _profile;
        }

        return WithoutHardwareDecode(_profile);
    }

    private static EncodingProfile WithoutHardwareDecode(EncodingProfile profile)
    {
        var software = profile.Clone();
        software.HardwareDecode = string.Empty;
        return software;
    }

    /// <summary>Puts a file on the Status page's list of files to fix.</summary>
    private void Problem(string? path, PlayableItem item, ProblemKind kind, string? detail)
        => _problems?.Report(path, item.DisplayTitle, kind, detail, _stationId, _stationName);

    /// <summary>Where a file stopped and how much of it was still owed, with ffmpeg's reason when it gave one.</summary>
    internal static string EndedEarlyDetail(TimeSpan early, TimeSpan position, int exitCode, string? reason)
        => "Stopped about " + position.ToString(@"h\:mm\:ss", CultureInfo.InvariantCulture) + " in, " + early.ToString(@"h\:mm\:ss", CultureInfo.InvariantCulture)
           + " short of its listed length" + (exitCode == 0 ? string.Empty : " (ffmpeg exit " + exitCode.ToString(CultureInfo.InvariantCulture) + ")")
           + (reason is null ? ": the file is shorter than Jellyfin has it, or cut off" : ": " + reason);

    /// <summary>": detail" for a fault message, or nothing when there is no detail.</summary>
    private static string Detail(string? detail) => detail is null ? string.Empty : ": " + detail;

    /// <summary>An ffmpeg run that failed straight away: a broken graph or input rather than a problem mid-program.</summary>
    private static bool IsQuickFailure(int exitCode, TimeSpan ran) => exitCode != 0 && ran < TimeSpan.FromSeconds(5);

    /// <summary>The next program after an entry, within the up next look-ahead; null when nothing playable follows.</summary>
    private ScheduleEntry? NextProgramAfter(ScheduleEntry entry)
        => UpNextCard.NextProgram(_resolver.Enumerate(_stationId, entry.EndUtc, entry.EndUtc + UpNextCard.Lookahead), entry.EndUtc);

    /// <summary>The logo bug to draw over programs, or null when off, unsupported, or the logo file is missing.</summary>
    private FfmpegArgsBuilder.LogoOverlayInput? OverlayInput()
    {
        if (!_overlay.Enabled || !_overlaySupported)
        {
            return null;
        }

        var path = _logoPath();
        if (string.IsNullOrEmpty(path) || !File.Exists(path))
        {
            return null;
        }

        return new FfmpegArgsBuilder.LogoOverlayInput(path, _overlay.Corner, _overlay.Opacity, _overlay.HeightPercent);
    }

    /// <summary>
    /// The "Up next" card for the segment about to play, rendered to a PNG, or null when the card is off, the
    /// segment does not end the program, the program is too short, nothing playable follows, or rendering failed.
    /// </summary>
    private async Task<FfmpegArgsBuilder.UpNextCardInput?> UpNextInputAsync(ScheduleEntry entry, TimeSpan segmentLength, bool endsProgram, EncodingProfile profile, CancellationToken ct)
    {
        if (!_upNext.Enabled || !_upNextSupported || !endsProgram || entry.Kind != EntryKind.Program)
        {
            return null;
        }

        var windows = UpNextCard.Windows(segmentLength, _upNext);
        if (windows.Count == 0)
        {
            return null;
        }

        var next = NextProgramAfter(entry);
        if (next is null)
        {
            return null;
        }

        var spec = UpNextCard.Spec(next, _upNext, _zone, profile);
        return await CardInputAsync(entry, spec, string.Empty, windows, "up next", ct).ConfigureAwait(false);
    }

    /// <summary>
    /// The "Now playing" card for the segment about to play, rendered to a PNG, or null when the card or its start
    /// option is off, its window is not in this segment (see <see cref="UpNextCard.StartWindow"/>), or rendering failed.
    /// </summary>
    private async Task<FfmpegArgsBuilder.UpNextCardInput?> NowPlayingInputAsync(ScheduleEntry entry, TimeSpan intoProgram, TimeSpan segmentLength, IReadOnlyList<(double From, double To)>? endWindows, EncodingProfile profile, CancellationToken ct)
    {
        if (!_upNext.Enabled || !_upNext.ShowAtStart || !_upNextSupported || entry.Kind != EntryKind.Program || entry.Item is null)
        {
            return null;
        }

        if (UpNextCard.StartWindow(intoProgram, segmentLength, _upNext, endWindows) is not { } window)
        {
            return null;
        }

        var spec = UpNextCard.Spec(entry, _upNext, _zone, profile, nowPlaying: true);
        var card = await CardInputAsync(entry, spec, NowPlayingCardSuffix, new[] { window }, "now playing", ct).ConfigureAwait(false);
        return card is null ? null : card with { FadeName = "fadenow" };
    }

    /// <summary>Added to the file name of a program's "Now playing" card, next to its "Up next" card.</summary>
    private const string NowPlayingCardSuffix = "-now";

    /// <summary>
    /// Renders a card for the program <paramref name="entry"/> into the cards folder (named after the program's start,
    /// plus <paramref name="suffix"/>), falling back to one without artwork, and disables the cards for the session
    /// when even that fails. Cards of earlier programs are deleted; both of this program's are kept.
    /// </summary>
    private async Task<FfmpegArgsBuilder.UpNextCardInput?> CardInputAsync(ScheduleEntry entry, UpNextCardSpec spec, string suffix, IReadOnlyList<(double From, double To)> windows, string what, CancellationToken ct)
    {
        var prefix = _stationId.ToString("N") + "-";
        var stem = prefix + new DateTimeOffset(entry.StartUtc, TimeSpan.Zero).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        var path = Path.Combine(_cardsDir, stem + suffix + ".png");
        try
        {
            Directory.CreateDirectory(_cardsDir);
            // Earlier programs' cards can go: ffmpeg reads a card's PNG once, as it starts, so even the program still
            // playing during a warm start of this one no longer needs its file.
            foreach (var old in Directory.EnumerateFiles(_cardsDir, prefix + "*.png"))
            {
                var name = Path.GetFileName(old);
                if (!string.Equals(name, stem + ".png", StringComparison.Ordinal) && !string.Equals(name, stem + NowPlayingCardSuffix + ".png", StringComparison.Ordinal))
                {
                    File.Delete(old);
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "JellyStations [{Station}]: could not tidy the cards folder", _stationName);
        }

        var rendered = await RenderCardAsync(spec, path, ct).ConfigureAwait(false);
        if (!rendered && spec.ThumbnailPath is not null && await RenderCardAsync(spec with { ThumbnailPath = null }, path, ct).ConfigureAwait(false))
        {
            _logger.LogWarning("JellyStations [{Station}]: the artwork for {Title} could not be drawn on the {What} card; card drawn without it", _stationName, spec.Title, what);
            rendered = true;
        }

        if (rendered)
        {
            return new FfmpegArgsBuilder.UpNextCardInput(path, _upNext.Corner, windows) { Animation = _upNext.Animation };
        }

        _upNextSupported = false;
        _logger.LogWarning("JellyStations [{Station}]: ffmpeg could not render the {What} card; cards disabled until the stream restarts: {Error}", _stationName, what, _lastCardError);
        Fault((what == "now playing" ? "Now playing" : "Up next") + " card could not be rendered; cards disabled until the stream restarts" + Detail(_lastCardError));
        return null;
    }

    /// <summary>
    /// The subtitles to burn into this part, if the station asked for any: an embedded bitmap track as is, an external
    /// text file as is, an embedded text track through the extraction cache (extracted now when the look-ahead did not
    /// get to it). Null when there are none or they could not be extracted.
    /// </summary>
    private async Task<FfmpegArgsBuilder.SubtitleInput?> SubtitleInputAsync(PlayablePart part, CancellationToken ct)
    {
        if (part.SubtitleIsBitmap && part.SubtitleStreamIndex is int bitmap)
        {
            return FfmpegArgsBuilder.SubtitleInput.Bitmap(bitmap);
        }

        if (!string.IsNullOrEmpty(part.SubtitlePath))
        {
            return FfmpegArgsBuilder.SubtitleInput.Text(part.SubtitlePath);
        }

        if (part.SubtitleStreamIndex is int embedded && _subtitles is not null)
        {
            var path = await _subtitles.EnsureExtractedAsync(part.Path, embedded, ct).ConfigureAwait(false);
            return path is null ? null : FfmpegArgsBuilder.SubtitleInput.Text(path);
        }

        return null;
    }

    /// <summary>Extracts the next program's embedded text subtitles in the background while this one plays, so it starts without a pause.</summary>
    private void PrepareNextSubtitles(ScheduleEntry entry, CancellationToken ct)
    {
        if (_subtitles is null)
        {
            return;
        }

        var item = NextProgramAfter(entry)?.Item;
        if (item is null)
        {
            return;
        }

        var parts = item.Parts.Count > 0 ? item.Parts : new List<PlayablePart> { item.SegmentAt(TimeSpan.Zero).Part };
        var pending = parts.Where(p => p.SubtitleStreamIndex is not null && !p.SubtitleIsBitmap && string.IsNullOrEmpty(p.SubtitlePath)).ToList();
        if (pending.Count == 0)
        {
            return;
        }

        _ = Task.Run(async () =>
        {
            foreach (var p in pending)
            {
                try
                {
                    await _subtitles.EnsureExtractedAsync(p.Path, p.SubtitleStreamIndex!.Value, ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "JellyStations [{Station}]: subtitle look-ahead for {Title} failed", _stationName, item.DisplayTitle);
                }
            }
        }, ct);
    }

    private string? _lastCardError;

    /// <summary>Runs ffmpeg to write the card image; true when it exits cleanly and the file is there.</summary>
    private async Task<bool> RenderCardAsync(UpNextCardSpec spec, string path, CancellationToken ct)
    {
        var args = FfmpegArgsBuilder.ForUpNextCard(spec, path);
        _logger.LogDebug("JellyStations ffmpeg {Args}", FfmpegArgsBuilder.ToLogString(args));
        try
        {
            File.Delete(path);
            using var proc = ProcessRunner.Start(_ffmpegPath, args, line => _lastCardError = line.Trim());
            if (!await proc.WaitForExitAsync(TimeSpan.FromSeconds(20), ct).ConfigureAwait(false))
            {
                _lastCardError = "ffmpeg did not finish within 20 s";
                return false;
            }

            return proc.ExitCode == 0 && File.Exists(path);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            _lastCardError = ex.Message;
            return false;
        }
    }

    private async Task RunSlateAsync(TimeSpan duration, string text, CancellationToken ct, DateTime? hardEnd = null)
    {
        if (duration < MinSegment)
        {
            await Task.Delay(duration > TimeSpan.Zero ? duration : TimeSpan.FromMilliseconds(200), ct).ConfigureAwait(false);
            return;
        }

        var now = DateTime.UtcNow;
        var showText = _settings.ShowTextOnSlate && _slateTextSupported;
        var logo = _settings.ShowLogoOnSlate ? _logoPath() : null;
        var offset = NextTsOffset();
        var audio = PlanAudio(offset, duration);
        var args = FfmpegArgsBuilder.ForSlate(duration, offset, _profile, _settings.SlateBackgroundColor, showText ? text : null, logo, audio);
        _logger.LogInformation("JellyStations [{Station}]: slate for {Duration}", _stationName, duration.ToString(@"hh\:mm\:ss"));
        _telemetry = new SegmentTelemetry(text, isSlate: true, string.Empty, _profile.VideoEncoder, toneMapping: false, sourceIsHdr: false, overlay: logo is not null);
        OnAirAudio(audio);

        var started = DateTime.UtcNow;
        var code = await RunProcessAsync(args, (hardEnd ?? now + duration) + HardKillGrace, ct).ConfigureAwait(false);
        if (code != 0 && DateTime.UtcNow - started < TimeSpan.FromSeconds(3) && !ct.IsCancellationRequested)
        {
            if (showText || logo is not null)
            {
                // drawtext/overlay may be unavailable in this ffmpeg build; fall back to a plain card.
                _slateTextSupported = false;
                _logger.LogWarning("JellyStations [{Station}]: slate with text/logo failed (exit {Code}); falling back to plain slate", _stationName, code);
                var plainOffset = NextTsOffset();
                var plainLength = duration - (DateTime.UtcNow - started);
                var plainAudio = PlanAudio(plainOffset, plainLength);
                var plain = FfmpegArgsBuilder.ForSlate(plainLength, plainOffset, _profile, _settings.SlateBackgroundColor, null, null, plainAudio);
                OnAirAudio(plainAudio);
                code = await RunProcessAsync(plain, (hardEnd ?? now + duration) + HardKillGrace, ct).ConfigureAwait(false);
            }

            if (code != 0 && !ct.IsCancellationRequested)
            {
                _logger.LogError("JellyStations [{Station}]: slate encoder failed (exit {Code}); pausing 5s", _stationName, code);
                Fault("Slate encoder failed (ffmpeg exit " + code + ")" + Detail(_lastStderr));
                await Task.Delay(TimeSpan.FromSeconds(5), ct).ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// One segment of a weather channel: a few minutes of screens and music built by the weather service for this
    /// moment, or the one warmed up while the previous segment played. Without places or when the screens cannot be
    /// drawn, a slate fills the entry instead.
    /// </summary>
    private async Task PlayWeatherAsync(ScheduleEntry entry, DateTime now, TimeSpan remaining, CancellationToken ct, WarmStart? warm = null)
    {
        WeatherSegment segment;
        RunTrace trace;
        TimeSpan weatherOffset;
        FfmpegArgsBuilder.AudioWindow? weatherAudio;
        var skip = TimeSpan.Zero;
        List<string>? args = null;
        if (warm is not null)
        {
            segment = warm.Weather!;
            trace = warm.Trace;
            weatherOffset = warm.TsOffset;
            weatherAudio = warm.WeatherAudio;
        }
        else
        {
            var profile = EffectiveProfile();
            WeatherSegment? built = null;
            try
            {
                built = _weather?.Invoke(entry, now, profile);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "JellyStations [{Station}]: weather screens could not be built", _stationName);
                Fault("Weather screens could not be built: " + ex.Message);
            }

            if (built is null || built.Slides.Count == 0)
            {
                var hold = remaining < TimeSpan.FromSeconds(60) ? remaining : TimeSpan.FromSeconds(60);
                await RunSlateAsync(hold, _weather is null ? _cardText : "Weather channel: add a place in the station editor", ct, entry.EndUtc).ConfigureAwait(false);
                return;
            }

            segment = built;
            if (segment.Audio.Count > 0)
            {
                segment.MixedAudioPath = await MixWeatherMusicAsync(segment, ct).ConfigureAwait(false);
            }

            // The segment starts at the moment it was asked for; drawing and mixing took time since. Skip that much
            // of its start, so it ends on its time rather than running over into the next one.
            skip = DateTime.UtcNow - segment.StartUtc;
            var most = TimeSpan.FromSeconds(segment.TotalSeconds) - MinSegment;
            skip = skip < TimeSpan.Zero ? TimeSpan.Zero : skip > most ? (most > TimeSpan.Zero ? most : TimeSpan.Zero) : skip;
            weatherOffset = NextTsOffset();
            weatherAudio = PlanAudio(weatherOffset, TimeSpan.FromSeconds(segment.TotalSeconds) - (skip > TimeSpan.FromMilliseconds(40) ? skip : TimeSpan.Zero));
            args = FfmpegArgsBuilder.ForWeather(segment, weatherOffset, profile, skip, weatherAudio);
            trace = new RunTrace { Telemetry = new SegmentTelemetry(segment.Title, isSlate: false, string.Empty, profile.VideoEncoder, toneMapping: false, sourceIsHdr: false, overlay: false) };
        }

        _logger.LogInformation(
            "JellyStations [{Station}]: weather segment of {Length} ({Screens} screens, {Tracks} music piece(s){Mixed}){Start}",
            _stationName,
            (segment.EndUtc - segment.StartUtc).ToString(@"mm\:ss"),
            segment.Slides.Count,
            segment.Audio.Count,
            segment.MixedAudioPath is null ? string.Empty : ", mixed ahead",
            warm is not null
                ? string.Create(CultureInfo.InvariantCulture, $", warm start ({warm.Feed.Held.TotalSeconds:0.0} s ready)")
                : skip > TimeSpan.FromMilliseconds(100) ? string.Create(CultureInfo.InvariantCulture, $", starting {skip.TotalSeconds:0.0} s in") : string.Empty);
        if (args is not null)
        {
            _logger.LogDebug("JellyStations ffmpeg {Args}", FfmpegArgsBuilder.ToLogString(args));
        }

        trace.Telemetry.MarkOnAir();
        _telemetry = trace.Telemetry;
        _lastStderr = trace.LastStderr;
        _onAirMixPath = segment.MixedAudioPath;
        OnAirAudio(weatherAudio);

        var started = DateTime.UtcNow;
        var next = new WarmPlan(segment.EndUtc - WarmLead, segment.EndUtc, weatherOffset + TimeSpan.FromSeconds(segment.TotalSeconds) - skip);
        var hardKill = segment.EndUtc + HardKillGrace + MaxWarmLate;
        var exitCode = warm is null
            ? await RunProcessAsync(args!, hardKill, ct, line => OnRunStderr(line, trace), next).ConfigureAwait(false)
            : await RunStartedAsync(warm.Process, warm.Feed, _pacer ?? new TsPacer(), hardKill, ct, next).ConfigureAwait(false);
        if (ct.IsCancellationRequested)
        {
            return;
        }

        var ran = DateTime.UtcNow - started;
        if (IsQuickFailure(exitCode, ran))
        {
            DiscardWarm();
            _weatherFailures++;
            _logger.LogError("JellyStations [{Station}]: weather encoder failed (exit {Code}): {Error}", _stationName, exitCode, _lastStderr);
            Fault("Weather encoder failed (ffmpeg exit " + exitCode + ")" + Detail(_lastStderr));
            if (_weatherFailures >= 3)
            {
                await RunSlateAsync(TimeSpan.FromSeconds(60), "Technical difficulties", ct, entry.EndUtc).ConfigureAwait(false);
            }
            else
            {
                await Task.Delay(TimeSpan.FromSeconds(2), ct).ConfigureAwait(false);
            }

            return;
        }

        _weatherFailures = 0;
        if (await WarmReadyAsync().ConfigureAwait(false))
        {
            // What follows is warmed up: it takes over straight away.
            return;
        }

        var gap = segment.EndUtc - DateTime.UtcNow;
        if (gap > TimeSpan.FromMilliseconds(200) && gap < TimeSpan.FromSeconds(10))
        {
            await Task.Delay(gap, ct).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Mixes a weather segment's music into one file (see <see cref="FfmpegArgsBuilder.ForWeatherMusic"/>) and returns
    /// its path, or null to join the pieces in the segment's own graph as before: when mixing failed, or has failed
    /// before in this session. The station's previous mixes are deleted first; their segments have finished.
    /// </summary>
    private async Task<string?> MixWeatherMusicAsync(WeatherSegment segment, CancellationToken ct)
    {
        if (!_musicMixSupported)
        {
            return null;
        }

        var prefix = _stationId.ToString("N") + "-";
        var path = Path.Combine(_musicMixDir, prefix + new DateTimeOffset(segment.StartUtc, TimeSpan.Zero).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture) + ".flac");
        string? error = null;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            Directory.CreateDirectory(_musicMixDir);
            foreach (var old in Directory.EnumerateFiles(_musicMixDir, prefix + "*.flac"))
            {
                // The segment on the air may still be reading its mix while the next one is mixed ahead.
                if (!string.Equals(old, _onAirMixPath, StringComparison.Ordinal))
                {
                    TryDelete(old);
                }
            }

            var args = FfmpegArgsBuilder.ForWeatherMusic(segment, path);
            _logger.LogDebug("JellyStations ffmpeg {Args}", FfmpegArgsBuilder.ToLogString(args));
            using var proc = ProcessRunner.Start(_ffmpegPath, args, line => error = string.IsNullOrWhiteSpace(line) ? error : line.Trim());
            if (!await proc.WaitForExitAsync(MusicMixTimeout, ct).ConfigureAwait(false))
            {
                error = "ffmpeg did not finish within " + MusicMixTimeout.TotalSeconds.ToString("0", CultureInfo.InvariantCulture) + " s";
            }
            else if (proc.ExitCode != 0)
            {
                error = "ffmpeg exit " + proc.ExitCode + Detail(error);
            }
            else if (!File.Exists(path) || new FileInfo(path).Length == 0)
            {
                error = "ffmpeg wrote no file";
            }
            else
            {
                _logger.LogInformation("JellyStations [{Station}]: weather music ({Pieces} piece(s)) mixed ahead in {Seconds:0.00} s", _stationName, segment.Audio.Count, clock.Elapsed.TotalSeconds);
                return path;
            }
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            error = ex.Message;
        }

        _musicMixSupported = false;
        _logger.LogWarning("JellyStations [{Station}]: weather music could not be mixed ahead ({Error}); joining the pieces while playing until the stream restarts", _stationName, error);
        Fault("Weather music could not be mixed ahead; joining the pieces while playing until the stream restarts" + Detail(error));
        return null;
    }

    private static void TryDelete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception)
        {
            // In use or gone; the next mix tries again.
        }
    }

    /// <summary>Starts one ffmpeg process and runs it to completion (or hard kill), pumping stdout into the buffer.</summary>
    private async Task<int> RunProcessAsync(List<string> args, DateTime hardKillAtUtc, CancellationToken ct, Action<string>? onStderr = null, WarmPlan? next = null)
    {
        ProcessRunner proc;
        try
        {
            proc = ProcessRunner.Start(_ffmpegPath, args, onStderr ?? OnStderr);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "JellyStations [{Station}]: cannot start ffmpeg at {Path}", _stationName, _ffmpegPath);
            Fault("Cannot start ffmpeg at " + _ffmpegPath + ": " + ex.Message);
            await Task.Delay(TimeSpan.FromSeconds(5), ct).ConfigureAwait(false);
            return -1;
        }

        return await RunStartedAsync(proc, new PrerollReader(proc.Stdout), new TsPacer(), hardKillAtUtc, ct, next).ConfigureAwait(false);
    }

    /// <summary>
    /// Runs a started ffmpeg to completion (or hard kill), pumping its output into the buffer through
    /// <paramref name="pacer"/>: a new one for a cold start, the previous run's for a warm start, whose timestamps
    /// carry straight on. With <paramref name="next"/>, the program after this one is warmed up at its time.
    /// </summary>
    private async Task<int> RunStartedAsync(ProcessRunner proc, PrerollReader feed, TsPacer pacer, DateTime hardKillAtUtc, CancellationToken ct, WarmPlan? next = null)
    {
        _current = proc;
        using (proc)
        {
            _pacer = pacer;
            Volatile.Write(ref _lastOutputTicks, DateTime.UtcNow.Ticks);
            var pump = PumpAsync(feed, pacer, ct);
            var warming = false;
            void WarmWhenDue()
            {
                if (next is not null && !warming && DateTime.UtcNow >= next.AtUtc)
                {
                    warming = true;
                    DiscardWarm();
                    // Off this loop: drawing a weather segment's screens is synchronous and can take seconds.
                    var plan = next;
                    _warmTask = Task.Run(() => WarmUpAsync(plan, ct), CancellationToken.None);
                }
            }

            // The deadline is evaluated against the wall clock in short steps rather than one long timer,
            // so a host whose timers drift cannot cut a program short.
            var exited = false;
            while (!exited && !ct.IsCancellationRequested)
            {
                WarmWhenDue();
                var remainingToKill = hardKillAtUtc - DateTime.UtcNow;
                if (remainingToKill <= TimeSpan.Zero)
                {
                    _logger.LogInformation("JellyStations [{Station}]: segment overran its slot; stopping encoder", _stationName);
                    proc.Kill();
                    break;
                }

                var step = remainingToKill > TimeSpan.FromSeconds(1) ? TimeSpan.FromSeconds(1) : remainingToKill;
                using var stepCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                stepCts.CancelAfter(step);
                try
                {
                    await proc.WaitForExitAsync(stepCts.Token).ConfigureAwait(false);
                    exited = true;
                }
                catch (OperationCanceledException)
                {
                    // Step elapsed (or shutdown); re-evaluate against the wall clock.
                }
            }

            if (ct.IsCancellationRequested)
            {
                proc.Kill();
            }

            // ffmpeg finishes encoding ahead of real time; the pump keeps releasing the buffered tail at the
            // paced rate until the pipe is drained. Allow it to run up to the segment's hard deadline. A run that
            // finished cleanly but too soon for the warm-up time still gets its successor warmed while it drains.
            var drain = hardKillAtUtc + TimeSpan.FromSeconds(3) - DateTime.UtcNow;
            if (drain < TimeSpan.FromSeconds(1))
            {
                drain = TimeSpan.FromSeconds(1);
            }

            if (exited && proc.ExitCode == 0 && next is not null && !warming && !ct.IsCancellationRequested)
            {
                next = next with { AtUtc = DateTime.MinValue };
                WarmWhenDue();
            }

            try
            {
                await pump.WaitAsync(drain, CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // Deadline passed; disposing the process closes the pipe and ends the pump.
            }

            if (pacer.LastPcrSeconds is { } last)
            {
                _tsOffsetFloorSeconds = last + 0.1;
            }

            _current = null;
            return ct.IsCancellationRequested ? 0 : proc.ExitCode;
        }
    }

    /// <summary>The audio window of a run at <paramref name="tsOffset"/>, carrying on from where the sound on the air ends.</summary>
    private FfmpegArgsBuilder.AudioWindow PlanAudio(TimeSpan tsOffset, TimeSpan length)
    {
        var end = Interlocked.Read(ref _audioEnd);
        return FfmpegArgsBuilder.AudioWindow.Plan(end < 0 ? null : end, tsOffset, length);
    }

    /// <summary>A run goes on the air: the next run's sound is planned from where this one's ends.</summary>
    private void OnAirAudio(FfmpegArgsBuilder.AudioWindow? audio)
    {
        Interlocked.Exchange(ref _audioEnd, audio?.EndAbsolute ?? -1);
        _avSync.BeginRun(_telemetry?.Title ?? "?");
    }

    /// <summary>
    /// Where the channel's timestamps start. Not zero: an encoder with B-frames gives the first frames decode
    /// timestamps a few frames before their offset, and a run whose timestamps would go below zero is shifted later
    /// as a whole by the muxer, so the first program after tune-in ran ~50 ms behind its plan and the next one,
    /// warm-started on the plan, overlapped it in sound and picture.
    /// </summary>
    internal static readonly TimeSpan ClockStart = TimeSpan.FromSeconds(10);

    /// <summary>Timestamp offset for the next segment: wall-clock based, but never behind what was already sent.</summary>
    private TimeSpan NextTsOffset()
    {
        var wall = (DateTime.UtcNow - StartedUtc + ClockStart).TotalSeconds;
        return TimeSpan.FromSeconds(Math.Max(wall, _tsOffsetFloorSeconds));
    }

    private async Task PumpAsync(PrerollReader feed, TsPacer pacer, CancellationToken ct)
    {
        try
        {
            await foreach (var chunk in feed.ReadAllAsync(ct).ConfigureAwait(false))
            {
                await pacer.PaceAsync(chunk, ct).ConfigureAwait(false);
                _avSync.Observe(chunk.Span);
                _buffer.Write(chunk.Span);
                Volatile.Write(ref _lastOutputTicks, DateTime.UtcNow.Ticks);
                _firstBytes.TrySetResult();
            }
        }
        catch (Exception)
        {
            // Pipe closed or cancelled.
        }
    }

    private void OnAvSyncIssue(string line)
    {
        Note("A/V: " + line);
        _logger.LogWarning("JellyStations [{Station}]: A/V check: {Issue}", _stationName, line);
    }

    private void OnStderr(string line)
    {
        if (string.IsNullOrWhiteSpace(line))
        {
            return;
        }

        _lastStderr = line.Trim();
        _telemetry?.Observe(line);
        Note(line);
        _logger.LogDebug("JellyStations ffmpeg [{Station}]: {Line}", _stationName, line);
    }

    /// <summary>Records a fault in the recent log and reports it to the session manager, which keeps the last one per station.</summary>
    private void Fault(string message)
    {
        Note(message);
        _onFault?.Invoke(message);
    }

    private void Note(string line)
    {
        _recentErrors.Enqueue(DateTime.UtcNow.ToString("HH:mm:ss", CultureInfo.InvariantCulture) + " " + line);
        while (_recentErrors.Count > MaxLogLines && _recentErrors.TryDequeue(out _))
        {
        }
    }

    public void Dispose()
    {
        _cts.Cancel();
        _current?.Kill();
        DiscardWarm();
        try
        {
            _loop?.Wait(TimeSpan.FromSeconds(5));
        }
        catch (Exception)
        {
            // Ignore.
        }

        _firstBytes.TrySetCanceled();
        _cts.Dispose();
    }
}
