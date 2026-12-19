/*
 * JellyStations admin page.
 *
 * Loaded by the Jellyfin dashboard via <script src="configurationpage?name=JellyStationsJs">.
 * The script may execute more than once while navigating; all handlers are attached once per
 * page element (guarded by a flag) and data is (re)loaded on every 'pageshow'.
 *
 * All API payloads use PascalCase property names, string enums, dash-less GUIDs and ISO 8601
 * UTC dates, matching Jellyfin's System.Text.Json configuration.
 */
(function () {
  'use strict';

  // The dashboard may keep an earlier instance of this view cached in the DOM; the one that was
  // just injected (and whose <script> is running now) is the last match.
  const pages = document.querySelectorAll('#JellyStationsPage');
  const page = pages.length ? pages[pages.length - 1] : null;
  if (!page) {
    return;
  }

  // ------------------------------------------------------------------------------------------
  // Constants
  // ------------------------------------------------------------------------------------------

  const ZERO_GUID = '00000000000000000000000000000000';
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const DAY_SHORT = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri', Saturday: 'Sat', Sunday: 'Sun' };
  const WEEK_LABELS = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: 'Last' };
  const RECURRENCES = ['Weekly', 'EveryNWeeks', 'WeeksOfMonth', 'Dates'];
  const KIND_LABEL = {
    Movie: 'Movie', Series: 'Series', Season: 'Season', Episode: 'Episode', BoxSet: 'Collection',
    Playlist: 'Playlist', Genre: 'Genre', Tag: 'Tag', Library: 'Library', Video: 'Video',
    Album: 'Album', Artist: 'Artist', MusicGenre: 'Music genre', Audio: 'Track', Folder: 'Folder'
  };
  const MODE_LABEL = { Pool: 'Shuffle', Slots: 'Weekly schedule', Lineup: 'Fixed list', Weather: 'Weather channel' };
  const MODE_HELP = {
    Pool: 'Everything you add plays around the clock, reshuffled each time the channel has been through it all. Example: a comedy channel that never repeats a film twice in a row. Time blocks are optional and take over at fixed times, say a film every evening from 18:00; the shuffle carries on where it left off afterwards.',
    Slots: 'Blocks play their own content at fixed times on chosen days, like cartoons on weekday mornings and a film on Friday night. Whenever no block is on, the filler plays.',
    Lineup: 'Exactly the items you pick, in your order, looping forever. Good for a fixed marathon or a hand-built evening.',
    Weather: 'Current conditions, the next twelve hours and the week ahead for a few places, drawn by the plugin as full-screen graphics with a live clock, cycling over music. Forecasts come from Open-Meteo, a free service; only each place\'s coordinates are sent.'
  };
  /** Material icon on a New station card when the template names none (saved templates). */
  const TEMPLATE_DEFAULT_ICON = 'bookmark';
  const BLOCKS_HELP = {
    Pool: 'Optional. A block takes over at a fixed time on the days you pick and plays its own content; the shuffle carries on whenever no block is on. Times are in the station\'s time zone; family hours do not apply inside a block.',
    Slots: 'Each block plays its own content at a fixed time on the days you pick (station time zone). The filler plays whenever no block is on.'
  };
  const EXCLUSION_TEXT = {
    NoRuntime: 'No runtime in metadata',
    NoPath: 'No file path',
    NotFound: 'Item no longer exists',
    NotVideo: 'Not a video item',
    UserExcluded: 'Excluded on this station',
    TagExcluded: 'Excluded by tag',
    TooShort: 'Shorter than the station minimum',
    HouseholdWatched: 'Watched by the household recently',
    Unreadable: 'Could not be read as a video',
    LibraryExcluded: 'In a library this station leaves out',
    AddedAfterCutoff: 'Added after the date in Settings'
  };
  // Content section: what dropped a row the Include button cannot bring back, by the row's Source.
  const RULE_TEXT = {
    'Excluded by tag': { text: 'by tag', title: 'Dropped by an excluded tag (station or Settings). Remove the tag rule to include it.' },
    'Excluded by library': { text: 'by library', title: 'Lives in a library left out here or in Settings.' },
    'Excluded by date added': { text: 'by date added', title: 'Added to the library after the date in Settings. Pick it by name to play it anyway.' },
    'Watched recently': { text: 'watched', title: 'Everyone in the household finished it recently.' }
  };
  const RESOLUTIONS = [['3840x2160', '3840 × 2160 (4K)'], ['1920x1080', '1920 × 1080 (1080p)'], ['1280x720', '1280 × 720 (720p)'], ['854x480', '854 × 480 (480p)'], ['custom', 'Custom']];
  const ENCODERS = [['libx264', 'libx264 (software)'], ['h264_nvenc', 'h264_nvenc (NVIDIA)'], ['h264_qsv', 'h264_qsv (Intel Quick Sync)'], ['h264_vaapi', 'h264_vaapi (VA-API)'], ['libx265', 'libx265 (software, HEVC)'], ['hevc_nvenc', 'hevc_nvenc (NVIDIA, HEVC)'], ['hevc_qsv', 'hevc_qsv (Intel Quick Sync, HEVC)'], ['hevc_vaapi', 'hevc_vaapi (VA-API, HEVC)'], ['custom', 'Custom…']];
  const OUTPUT_RANGES = [['sdr', 'SDR (BT.709, 8-bit)'], ['hdr10', 'HDR10 (BT.2020 PQ, 10-bit HEVC)']];
  const HW_DECODERS = [['auto', 'Follow Jellyfin'], ['', 'None (software)'], ['qsv', 'Intel Quick Sync (qsv)'], ['vaapi', 'VA-API'], ['cuda', 'NVIDIA (cuda)'], ['videotoolbox', 'Apple VideoToolbox'], ['d3d11va', 'Windows (d3d11va)']];
  const DEINTERLACE_MODES = [['auto', 'When the file is interlaced'], ['always', 'Always'], ['off', 'Off']];
  // EncodingProfile.Scalers: how a program is resized to the channel's frame.
  const SCALERS = [['bicubic', 'Bicubic (default)'], ['lanczos', 'Lanczos (sharper)'], ['spline', 'Spline (smooth)'], ['bilinear', 'Bilinear (softest)']];
  const STATUS_INTERVAL_MS = 5000;
  const LIST_INTERVAL_MS = 60000;

  // ------------------------------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------------------------------

  const state = {
    view: 'list',
    stations: [],
    timeZones: null,
    draft: null,          // Station being edited (mutated in place by components)
    detail: null,         // StationDetailDto for existing stations
    runtimes: {},         // itemId -> seconds (for lineup totals)
    expandedBlocks: {},   // block client key -> bool
    blockSeq: 0,
    stationEncoding: null,
    settingsEncoding: null,
    statusTimer: null,
    coverage: null,       // CoverageDto for the "Not on a channel" page
    content: null,        // PreviewItems result shown in the editor's content table
    householdUsers: null, // GET Household/Users, fetched once for the Settings page
    weatherStatusFor: undefined, // station whose forecast status the Weather section shows (undefined = not loaded yet)
    openLogs: {},         // session UniqueId -> bool
    deleteTimer: null,
    listTimer: null,
    guidedStart: false,   // true once an empty list has sent the person to the suggestions
    presetName: null,     // name of the preset a new draft started from
    editorStep: '1',      // '1' | '2' | '3' | 'all'
    pendingLogo: null,    // generated logo (Blob) for a new station, uploaded right after the first save
    logoLook: 0,          // how many times "Another look" was pressed for this draft; part of the logo seed
    sourceDefaults: null, // filters the preset applies to every source added to the pool
    settings: null,       // GlobalSettings as last loaded in the settings view
    suggestions: [],
    suggestReport: null,
    suggestShowCovered: false,
    blockTemplates: [],
    starterBlocks: [],   // built-in block templates no saved one has replaced, as GET BlockTemplates/BuiltIn lists them
    weekLayouts: [],     // saved week layouts first, then the built-in ones, as GET WeekLayouts lists them
    blockSave: null,     // what the inline form under the Time blocks toolbar saves: { block } for a template, {} for a layout
    stationTemplates: [] // saved + built-in, as GET StationTemplates lists them
  };

  // ------------------------------------------------------------------------------------------
  // DOM helpers
  // ------------------------------------------------------------------------------------------

  function $(selector, root) {
    return (root || page).querySelector(selector);
  }

  function $all(selector, root) {
    return Array.prototype.slice.call((root || page).querySelectorAll(selector));
  }

  function appendChildren(node, children) {
    if (children === null || children === undefined || children === false) {
      return;
    }
    if (Array.isArray(children)) {
      children.forEach(c => appendChildren(node, c));
      return;
    }
    if (children instanceof Node) {
      node.appendChild(children);
      return;
    }
    node.appendChild(document.createTextNode(String(children)));
  }

  /** Creates an element. Text goes through textContent; `html` is only ever used with static templates. */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(key => {
        const value = attrs[key];
        if (value === null || value === undefined || value === false) {
          return;
        }
        if (key === 'className') {
          node.className = value;
        } else if (key === 'text') {
          node.textContent = value;
        } else if (key === 'html') {
          node.innerHTML = value;
        } else if (key === 'style' && typeof value === 'object') {
          Object.assign(node.style, value);
        } else if (key.indexOf('on') === 0 && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
          node.setAttribute(key, value === true ? '' : value);
        }
      });
    }
    appendChildren(node, children);
    return node;
  }

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function clear(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
    return node;
  }

  function show(node, visible) {
    if (node) {
      node.classList.toggle('tvs-hidden', !visible);
    }
  }

  function val(selector, root) {
    const node = $(selector, root);
    return node ? node.value : '';
  }

  function setVal(selector, value, root) {
    const node = $(selector, root);
    if (node) {
      node.value = value === null || value === undefined ? '' : value;
    }
  }

  function checked(selector, root) {
    const node = $(selector, root);
    return !!(node && node.checked);
  }

  function setChecked(selector, value, root) {
    const node = $(selector, root);
    if (node) {
      node.checked = !!value;
    }
  }

  function iconButton(icon, title, onClick, extraClass) {
    const button = el('button', {
      type: 'button',
      is: 'paper-icon-button-light',
      className: 'paper-icon-button-light' + (extraClass ? ' ' + extraClass : ''),
      title: title,
      'aria-label': title,
      onClick: onClick
    });
    button.appendChild(el('span', { className: 'material-icons ' + icon, 'aria-hidden': 'true' }));
    return button;
  }

  function textButton(text, onClick, extraClass) {
    return el('button', {
      type: 'button',
      is: 'emby-button',
      className: 'raised emby-button' + (extraClass ? ' ' + extraClass : ''),
      onClick: onClick
    }, el('span', { text: text }));
  }

  function badge(text, cls, title) {
    return el('span', { className: 'tvs-badge ' + (cls || ''), text: text, title: title || null });
  }

  /** "48 min" / "2 h 05 min" for time left in a program. */
  function fmtLeft(totalSeconds) {
    if (totalSeconds === null || totalSeconds === undefined || !isFinite(totalSeconds)) {
      return '';
    }
    const m = Math.max(0, Math.round(totalSeconds / 60));
    if (m < 1) {
      return 'under a minute';
    }
    if (m < 60) {
      return m + ' min';
    }
    return Math.floor(m / 60) + ' h ' + pad2(m % 60) + ' min';
  }

  function fmtHours(hours) {
    const n = Number(hours) || 0;
    return (n % 1 === 0 ? String(n) : n.toFixed(1)) + ' h';
  }

  /** Tooltip for the excluded badge: one line per reason. */
  function excludedTitle(health) {
    const byReason = health && health.ExcludedByReason ? health.ExcludedByReason : {};
    const lines = Object.keys(byReason).map(k => byReason[k] + ' × ' + (EXCLUSION_TEXT[k] || k));
    return lines.length ? lines.join('\n') : null;
  }

  function renderErrorBox(box, messages) {
    clear(box);
    if (!messages || !messages.length) {
      show(box, false);
      return;
    }
    box.appendChild(el('strong', { text: messages.length === 1 ? 'There was a problem:' : 'There were problems:' }));
    box.appendChild(el('ul', null, messages.map(m => el('li', { text: m }))));
    show(box, true);
    if (typeof box.scrollIntoView === 'function') {
      box.scrollIntoView({ block: 'nearest' });
    }
  }

  /** Shows a rejection's messages in an error box: the catch handler for forms that report inline. */
  function showErrorsIn(box) {
    return err => {
      readErrors(err).then(messages => renderErrorBox(box, messages));
    };
  }

  /** A yellow warning box: an optional bold heading over a list of messages. */
  function renderWarnList(container, heading, messages) {
    container.appendChild(el('div', { className: 'tvs-warn' }, [
      heading ? el('strong', { text: heading }) : null,
      el('ul', null, messages.map(m => el('li', { text: m })))
    ]));
  }

  function tableHead(labels) {
    return el('thead', null, el('tr', null, labels.map(label => el('th', { text: label }))));
  }

  function appendKv(list, label, value) {
    list.appendChild(el('dt', { text: label }));
    list.appendChild(el('dd', null, value));
  }

  /** A value from the browser's local storage, or null when storage is blocked. */
  function readPref(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function writePref(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      /* private mode or blocked storage: fine */
    }
  }

  function debounce(fn, ms) {
    let timer = null;
    return function () {
      const args = arguments;
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(null, args), ms);
    };
  }

  // ------------------------------------------------------------------------------------------
  // Static form-control templates (no user data; used so emby custom elements upgrade)
  // ------------------------------------------------------------------------------------------

  function inputHtml(id, label, type, attrs, description) {
    let attrText = '';
    Object.keys(attrs || {}).forEach(k => {
      attrText += ' ' + k + '="' + esc(attrs[k]) + '"';
    });
    return '<div class="inputContainer">' +
      '<input is="emby-input" id="' + id + '" label="' + esc(label) + '" type="' + type + '" autocomplete="off"' + attrText + '>' +
      (description ? '<div class="fieldDescription">' + esc(description) + '</div>' : '') +
      '</div>';
  }

  function selectHtml(id, label, options, description) {
    return '<div class="selectContainer">' +
      '<label class="selectLabel" for="' + id + '">' + esc(label) + '</label>' +
      '<select is="emby-select" class="emby-select-withcolor emby-select" id="' + id + '">' +
      options.map(o => '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>').join('') +
      '</select>' +
      (description ? '<div class="fieldDescription">' + esc(description) + '</div>' : '') +
      '</div>';
  }

  function checkboxHtml(id, label, description) {
    return '<div class="checkboxContainer' + (description ? ' checkboxContainer-withDescription' : '') + '">' +
      '<label class="emby-checkbox-label"><input is="emby-checkbox" type="checkbox" id="' + id + '"><span>' + esc(label) + '</span></label>' +
      (description ? '<div class="fieldDescription checkboxFieldDescription">' + esc(description) + '</div>' : '') +
      '</div>';
  }

  const CORNERS = [['TopLeft', 'Top left'], ['TopRight', 'Top right'], ['BottomLeft', 'Bottom left'], ['BottomRight', 'Bottom right']];
  const CORNER_LABEL = { TopLeft: 'top left', TopRight: 'top right', BottomLeft: 'bottom left', BottomRight: 'bottom right' };
  const UP_NEXT_ANIMATIONS = [['None', 'None'], ['Fade', 'Fade'], ['Slide', 'Slide in from the side'], ['FadeAndSlide', 'Fade and slide']];

  /**
   * The logo bug controls (on/off, corner, opacity, height), rendered into a container under the given id
   * prefix so the same form serves the plugin-wide default in Settings and a station's own in its editor.
   */
  function createLogoBugForm(container, prefix) {
    const p = prefix + '_';
    container.innerHTML =
      checkboxHtml(p + 'on', 'Show the logo over the video', 'Draws the logo in a corner of every program, like a broadcast channel bug.') +
      '<div id="' + p + 'opts" class="tvs-grid2 tvs-hidden">' +
        selectHtml(p + 'corner', 'Corner', CORNERS) +
        inputHtml(p + 'opacity', 'Opacity (%)', 'number', { min: LIMITS.logoOpacity.min, max: LIMITS.logoOpacity.max, step: 5 }) +
        inputHtml(p + 'size', 'Logo height (% of picture)', 'number', { min: LIMITS.logoHeightPercent.min, max: LIMITS.logoHeightPercent.max, step: 1 }) +
      '</div>';
    const q = name => container.querySelector('#' + p + name);
    const sync = () => show(q('opts'), q('on').checked);
    q('on').addEventListener('change', sync);
    return {
      set(cfg) {
        const o = normalizeLogoOverlay(Object.assign({}, cfg || {}));
        q('on').checked = o.Enabled;
        q('corner').value = o.Corner;
        q('opacity').value = o.Opacity;
        q('size').value = o.HeightPercent;
        sync();
      },
      get() {
        return normalizeLogoOverlay({
          Enabled: q('on').checked,
          Corner: q('corner').value,
          Opacity: q('opacity').value,
          HeightPercent: q('size').value
        });
      }
    };
  }

  /** The "Up next" card controls, same idea as the logo bug form. */
  function createUpNextForm(container, prefix) {
    const p = prefix + '_';
    container.innerHTML =
      checkboxHtml(p + 'on', 'Show an "Up next" card before each program ends', 'A small panel in a corner of the picture with the next program\'s title, artwork and start and end time, drawn into the stream for every viewer.') +
      '<div id="' + p + 'opts" class="tvs-hidden">' +
        '<div class="tvs-grid2">' +
          selectHtml(p + 'corner', 'Corner', CORNERS) +
          selectHtml(p + 'anim', 'Animation', UP_NEXT_ANIMATIONS, 'How the card arrives and leaves, over about half a second.') +
          inputHtml(p + 'before', 'Appears before the end at', 'text', { placeholder: '30s' }, 'One or more times, e.g. "1h, 30m, 5m, 30s". The card shows once at each, for the seconds below. Up to eight.') +
          inputHtml(p + 'show', 'Stays for (seconds)', 'number', { min: LIMITS.upNextShowSeconds.min, max: LIMITS.upNextShowSeconds.max, step: 1 }) +
          inputHtml(p + 'size', 'Card height (% of picture)', 'number', { min: LIMITS.upNextHeightPercent.min, max: LIMITS.upNextHeightPercent.max, step: 1 }) +
          inputHtml(p + 'opacity', 'Background opacity (%)', 'number', { min: LIMITS.upNextOpacity.min, max: LIMITS.upNextOpacity.max, step: 5 }) +
        '</div>' +
        checkboxHtml(p + 'thumb', 'Show the poster or episode thumbnail') +
        checkboxHtml(p + 'times', 'Show the start and end time') +
        checkboxHtml(p + 'clock24', '24-hour clock (20:00 instead of 8:00 PM)') +
        checkboxHtml(p + 'start', 'Also show a "Now playing" card when each program starts', 'The same card with the program that has just begun, for the seconds above. Skipped when you tune in after it, and on programs too short to keep it clear of the "Up next" card.') +
        '<div id="' + p + 'startopts" class="tvs-grid2 tvs-hidden">' +
          inputHtml(p + 'startdelay', 'Appears after the start (seconds)', 'number', { min: LIMITS.upNextStartDelaySeconds.min, max: LIMITS.upNextStartDelaySeconds.max, step: 1 }) +
        '</div>' +
      '</div>';
    const q = name => container.querySelector('#' + p + name);
    const sync = () => {
      show(q('opts'), q('on').checked);
      show(q('startopts'), q('start').checked);
    };
    q('on').addEventListener('change', sync);
    q('start').addEventListener('change', sync);
    return {
      set(cfg) {
        const c = normalizeUpNextCard(Object.assign({}, cfg || {}));
        q('on').checked = c.Enabled;
        q('corner').value = c.Corner;
        q('anim').value = c.Animation;
        q('before').value = formatLeadTimes(c.LeadTimesSeconds);
        q('show').value = c.ShowSeconds;
        q('size').value = c.HeightPercent;
        q('opacity').value = c.Opacity;
        q('thumb').checked = c.ShowThumbnail;
        q('times').checked = c.ShowTimes;
        q('clock24').checked = c.TwentyFourHourClock;
        q('start').checked = c.ShowAtStart;
        q('startdelay').value = c.StartDelaySeconds;
        sync();
      },
      get() {
        return normalizeUpNextCard({
          Enabled: q('on').checked,
          Corner: q('corner').value,
          Animation: q('anim').value,
          LeadTimesSeconds: parseLeadTimes(q('before').value),
          ShowSeconds: q('show').value,
          HeightPercent: q('size').value,
          Opacity: q('opacity').value,
          ShowThumbnail: q('thumb').checked,
          ShowTimes: q('times').checked,
          TwentyFourHourClock: q('clock24').checked,
          ShowAtStart: q('start').checked,
          StartDelaySeconds: q('startdelay').value
        });
      }
    };
  }

  /** The plugin-wide logo bug from Settings, as the editor shows it and the stream draws it for stations without their own. */
  function pluginLogoOverlay() {
    return normalizeLogoOverlay(Object.assign({}, (state.settings && state.settings.LogoOverlay) || {}));
  }

  function pluginUpNextCard() {
    return normalizeUpNextCard(Object.assign({}, (state.settings && state.settings.UpNextCard) || {}));
  }

  /** "off" or "on, top right, 8% high at 70% opacity". */
  function describeLogoBug(o) {
    return o.Enabled ? 'on, ' + CORNER_LABEL[o.Corner] + ', ' + o.HeightPercent + '% high at ' + o.Opacity + '% opacity' : 'off';
  }

  /** "off" or "on, bottom right, 1h, 30m, 30s before the end for 10 s", plus ", now playing 5 s after the start" when that is on. */
  function describeUpNext(c) {
    return c.Enabled
      ? 'on, ' + CORNER_LABEL[c.Corner] + ', ' + formatLeadTimes(c.LeadTimesSeconds) + ' before the end for ' + c.ShowSeconds + ' s' +
        (c.ShowAtStart ? ', now playing ' + c.StartDelaySeconds + ' s after the start' : '')
      : 'off';
  }

  // ------------------------------------------------------------------------------------------
  // Formatting helpers
  // ------------------------------------------------------------------------------------------

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /** "1 station" / "3 stations". */
  function plural(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  /** "12 News" for a station or station summary: its number (when it has one), the separator, its name. */
  function channelLabel(s, separator) {
    return (s.ChannelNumber ? s.ChannelNumber + (separator || ' ') : '') + s.Name;
  }

  /** A local Date for a plain "2026-11-14" calendar date, or null. */
  function parseIsoDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
    return m ? new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)) : null;
  }

  /** An integer from a form or payload value, clamped to [min, max]; empty, invalid or 0 becomes the fallback. */
  function clampInt(value, min, max, fallback) {
    return Math.min(max, Math.max(min, parseInt(value, 10) || fallback));
  }

  /**
   * Bounds and defaults of the station's numeric settings, shared by the normalizers (loaded stations) and readDraft
   * (the form).
   */
  /** Station.FormatVersion the server expects from this page (see StationUpgrades on the server). */
  const STATION_FORMAT = 2;

  const LIMITS = {
    cooldownHours: { min: 0, max: 168, def: 0 },
    householdDays: { min: 0, max: 365, def: 0 },
    marathon: { min: 1, max: Infinity, def: 1 },
    minRuntimeMinutes: { min: 0, max: Infinity, def: 0 },
    bumperBreakMinutes: { min: 0, max: Infinity, def: 0 },
    bumperMaxClipMinutes: { min: 1, max: Infinity, def: 5 },
    weatherBreakMinutes: { min: 1, max: 10, def: 2 },
    logoOpacity: { min: 10, max: 100, def: 70 },
    logoHeightPercent: { min: 3, max: 25, def: 8 },
    upNextShowSeconds: { min: 3, max: 60, def: 10 },
    upNextHeightPercent: { min: 8, max: 30, def: 14 },
    upNextOpacity: { min: 30, max: 100, def: 85 },
    upNextStartDelaySeconds: { min: 0, max: 120, def: 5 },
    weatherScreenSeconds: { min: 4, max: 60, def: 10 },
    weatherTitleCardSeconds: { min: 1, max: 10, def: 3 },
    weatherGuideEntryMinutes: { min: 15, max: 240, def: 60 },
    weatherVolumePercent: { min: 20, max: 150, def: 100 },
    blockStartDelayMinutes: { min: 0, max: 240, def: 0 },
    blockRepeatEveryMinutes: { min: 0, max: 1440, def: 0 },
    blockIntervalWeeks: { min: 1, max: 52, def: 2 },
    sourceWeight: { min: 1, max: 10, def: 1 }
  };

  /** clampInt with one of the LIMITS; `max` lowers the upper bound when another setting caps it. */
  function clampTo(value, limit, max) {
    return clampInt(value, limit.min, max === undefined ? limit.max : max, limit.def);
  }

  /** h:mm, with a day prefix once it passes 24 hours. */
  function fmtDur(totalSeconds) {
    if (totalSeconds === null || totalSeconds === undefined || !isFinite(totalSeconds) || totalSeconds < 0) {
      return '–';
    }
    let s = Math.round(totalSeconds);
    const days = Math.floor(s / 86400);
    s -= days * 86400;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const core = h + ':' + pad2(m);
    return days > 0 ? days + 'd ' + core : core;
  }

  /** h:mm:ss for offsets. */
  function fmtClock(totalSeconds) {
    if (totalSeconds === null || totalSeconds === undefined || !isFinite(totalSeconds)) {
      return '';
    }
    const s = Math.max(0, Math.round(totalSeconds));
    return Math.floor(s / 3600) + ':' + pad2(Math.floor((s % 3600) / 60)) + ':' + pad2(s % 60);
  }

  /** Parses a .NET TimeSpan string ("d.hh:mm:ss.fffffff" or "hh:mm:ss") to seconds. */
  function parseTimeSpan(text) {
    if (!text || typeof text !== 'string') {
      return null;
    }
    let str = text;
    const negative = str.charAt(0) === '-';
    if (negative) {
      str = str.slice(1);
    }
    let days = 0;
    const dot = str.indexOf('.');
    const colon = str.indexOf(':');
    if (dot > -1 && dot < colon) {
      days = parseInt(str.slice(0, dot), 10) || 0;
      str = str.slice(dot + 1);
    }
    const parts = str.split(':');
    if (parts.length < 2) {
      return null;
    }
    const seconds = days * 86400 + (parseInt(parts[0], 10) || 0) * 3600 + (parseInt(parts[1], 10) || 0) * 60 + (parts[2] ? parseFloat(parts[2]) || 0 : 0);
    return negative ? -seconds : seconds;
  }

  function fmtTime(iso) {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function fmtDateTime(iso) {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  /** "3 d ago", "2 h ago", "just now"; '' for a missing or unreadable time. */
  function fmtAgo(iso) {
    if (!iso) {
      return '';
    }
    const d = new Date(iso);
    if (isNaN(d.getTime())) {
      return '';
    }
    const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (s < 90) {
      return 'just now';
    }
    if (s < 3600) {
      return Math.round(s / 60) + ' min ago';
    }
    if (s < 48 * 3600) {
      return Math.round(s / 3600) + ' h ago';
    }
    return Math.round(s / 86400) + ' d ago';
  }

  /** "last aired 3 d ago · aired 12 times" from an entry or content row carrying the air log fields; '' when it never aired. */
  function airedText(e) {
    if (!e || !e.AirCount) {
      return '';
    }
    const parts = [];
    if (e.LastAiredUtc) {
      parts.push('last aired ' + fmtAgo(e.LastAiredUtc));
    }
    parts.push(e.AirCount === 1 ? 'aired once' : 'aired ' + e.AirCount + ' times');
    return parts.join(' · ');
  }

  function fmtDayHeading(date) {
    return date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  }

  function fmtBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024 * 1024) {
      return (b / 1024).toFixed(0) + ' KB';
    }
    if (b < 1024 * 1024 * 1024) {
      return (b / 1048576).toFixed(1) + ' MB';
    }
    return (b / 1073741824).toFixed(2) + ' GB';
  }

  function isZeroDate(iso) {
    return !iso || String(iso).indexOf('0001-01-01') === 0;
  }

  function toLocalInputValue(iso) {
    if (isZeroDate(iso)) {
      return '';
    }
    const d = new Date(iso);
    if (isNaN(d.getTime())) {
      return '';
    }
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fromLocalInputValue(value) {
    if (!value) {
      return null;
    }
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  function parseHm(text) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(text || ''));
    if (!m) {
      return null;
    }
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h > 23 || min > 59) {
      return null;
    }
    return h * 60 + min;
  }

  function entryTitle(entry) {
    if (!entry) {
      return '';
    }
    if (entry.Kind === 'Slate') {
      return entry.Title || 'Station Break';
    }
    if (entry.Kind === 'Bumper') {
      const role = entry.SourceLabel === 'Pre-roll' || entry.SourceLabel === 'Post-roll' ? entry.SourceLabel : 'Bumper';
      return role + ' · ' + (entry.Title || '');
    }
    if (entry.Kind === 'Weather') {
      return entry.Title || 'Local weather';
    }
    const parts = [entry.Title || ''];
    if (entry.IsSeries) {
      if (entry.SeasonNumber !== null && entry.SeasonNumber !== undefined && entry.EpisodeNumber !== null && entry.EpisodeNumber !== undefined) {
        parts.push('S' + pad2(entry.SeasonNumber) + 'E' + pad2(entry.EpisodeNumber));
      }
      if (entry.EpisodeTitle) {
        parts.push(entry.EpisodeTitle);
      }
    }
    return parts.filter(Boolean).join(' · ');
  }

  function itemDisplayName(item) {
    if (item.Kind === 'Episode' && item.SeriesName) {
      let se = '';
      if (item.SeasonNumber !== null && item.SeasonNumber !== undefined && item.EpisodeNumber !== null && item.EpisodeNumber !== undefined) {
        se = ' S' + pad2(item.SeasonNumber) + 'E' + pad2(item.EpisodeNumber);
      }
      return item.SeriesName + se + ' – ' + item.Name;
    }
    if (item.Kind === 'Season' && item.SeriesName) {
      return item.SeriesName + ' – ' + item.Name;
    }
    return item.Name || '(untitled)';
  }

  function itemMeta(item) {
    const bits = [];
    if (item.Kind === 'Episode' || item.Kind === 'Season') {
      if (item.SeriesName) {
        bits.push(item.SeriesName);
      }
      if (item.Kind === 'Episode' && item.SeasonNumber !== null && item.SeasonNumber !== undefined) {
        bits.push('Season ' + item.SeasonNumber + (item.EpisodeNumber !== null && item.EpisodeNumber !== undefined ? ', episode ' + item.EpisodeNumber : ''));
      }
    }
    if (item.Year) {
      bits.push(String(item.Year));
    }
    if (item.RuntimeTicks) {
      bits.push(fmtDur(item.RuntimeTicks / 1e7));
    }
    if (item.LibraryName) {
      bits.push(item.LibraryName);
    }
    return bits.join(' · ');
  }

  function imageUrl(item) {
    if (!item || !item.HasImage) {
      return null;
    }
    try {
      if (typeof ApiClient.getImageUrl === 'function') {
        return ApiClient.getImageUrl(item.Id, { type: 'Primary', maxHeight: 120 });
      }
    } catch (e) {
      /* fall through */
    }
    return ApiClient.getUrl('Items/' + item.Id + '/Images/Primary', { maxHeight: 120 });
  }

  function logoUrl(stationId) {
    return ApiClient.getUrl('JellyStations/Stations/' + stationId + '/Logo', { v: Date.now() });
  }

  function guessTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (e) {
      return 'UTC';
    }
  }

  // ------------------------------------------------------------------------------------------
  // API helpers
  // ------------------------------------------------------------------------------------------

  function api(method, path, body, query, expectEmpty) {
    const options = {
      type: method,
      url: ApiClient.getUrl('JellyStations/' + path, query || undefined)
    };
    if (body !== undefined && body !== null) {
      options.data = JSON.stringify(body);
      options.contentType = 'application/json';
    }
    if (!expectEmpty) {
      options.dataType = 'json';
    }
    return ApiClient.ajax(options);
  }

  /** A request whose response has no body (204). */
  function apiNoBody(method, path) {
    return api(method, path, undefined, undefined, true);
  }

  /** Restart / Stop / ClearError on a station's stream. */
  function streamAction(stationId, action) {
    return apiNoBody('POST', 'Stations/' + stationId + '/Stream/' + action);
  }

  function httpMessage(status) {
    if (status === 401 || status === 403) {
      return 'Not authorized. You must be signed in as an administrator.';
    }
    if (status === 404) {
      return 'Not found. It may have been deleted in the meantime.';
    }
    if (status === 503) {
      return 'The service is unavailable.';
    }
    return status ? 'The request failed (HTTP ' + status + ').' : 'The request failed.';
  }

  /** Normalizes any rejection into a list of human-readable messages (400s carry { Errors: [...] }). */
  function readErrors(err) {
    if (!err) {
      return Promise.resolve(['Unknown error.']);
    }
    if (typeof err === 'string') {
      return Promise.resolve([err]);
    }
    if (err instanceof Error) {
      return Promise.resolve([err.message || 'Unknown error.']);
    }
    if (typeof err.json === 'function') {
      const status = err.status;
      return err.json().then(json => {
        const list = json && (json.Errors || json.errors);
        if (Array.isArray(list) && list.length) {
          return list.map(String);
        }
        if (json && json.errors && typeof json.errors === 'object') {
          // ASP.NET model-binding ValidationProblemDetails
          const flat = [];
          Object.keys(json.errors).forEach(k => (json.errors[k] || []).forEach(m => flat.push((k ? k + ': ' : '') + m)));
          if (flat.length) {
            return flat;
          }
        }
        const single = json && (json.title || json.Message || json.message);
        return [single ? String(single) : httpMessage(status)];
      }).catch(() => [httpMessage(status)]);
    }
    return Promise.resolve([String(err)]);
  }

  function toast(text) {
    try {
      Dashboard.alert(text);
    } catch (e) {
      /* ignore */
    }
  }

  function alertErrors(err, title) {
    readErrors(err).then(messages => {
      try {
        // The dashboard's alert dialog treats the message as (sanitised) HTML, unlike the plain toast, so names that
        // came back inside a server message (an imported station called "<b>x</b>") are escaped before they get there.
        Dashboard.alert({ title: title || 'Error', message: messages.map(esc).join('<br>') });
      } catch (e) {
        /* ignore */
      }
    });
  }

  function loading(on) {
    try {
      if (on) {
        Dashboard.showLoadingMsg();
      } else {
        Dashboard.hideLoadingMsg();
      }
    } catch (e) {
      /* ignore */
    }
  }

  /** Runs `work` (which returns a promise) under the loading spinner; a failure is shown in an alert titled `errorTitle`. */
  function withBusy(errorTitle, work) {
    loading(true);
    return work().catch(err => alertErrors(err, errorTitle)).then(() => loading(false));
  }

  // ------------------------------------------------------------------------------------------
  // Views
  // ------------------------------------------------------------------------------------------

  const VIEW_IDS = { list: '#tvsViewList', editor: '#tvsViewEditor', settings: '#tvsViewSettings', status: '#tvsViewStatus', suggest: '#tvsViewSuggest', presets: '#tvsViewPresets', coverage: '#tvsViewCoverage' };

  function showView(name) {
    if (state.view === 'status' && name !== 'status') {
      stopStatusTimer();
    }
    state.view = name;
    Object.keys(VIEW_IDS).forEach(v => show($(VIEW_IDS[v]), v === name));
    try {
      window.scrollTo(0, 0);
    } catch (e) {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------------------------------
  // Station list
  // ------------------------------------------------------------------------------------------


  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  /** "a, b ,c" -> ['a', 'b', 'c'] without blanks or case-insensitive duplicates. */
  function parseTagList(text) {
    const out = [];
    const seen = {};
    String(text || '').split(',').forEach(t => {
      const tag = t.trim();
      const key = tag.toLowerCase();
      if (tag && !seen[key]) {
        seen[key] = true;
        out.push(tag);
      }
    });
    return out;
  }

  const SEASON_PRESETS = {
    halloween: { Label: 'Halloween', StartMonth: 10, StartDay: 1, EndMonth: 10, EndDay: 31 },
    thanksgiving: { Label: 'Thanksgiving', StartMonth: 11, StartDay: 15, EndMonth: 11, EndDay: 30 },
    christmas: { Label: 'Christmas', StartMonth: 12, StartDay: 1, EndMonth: 1, EndDay: 6 },
    holidays: { Label: 'Holiday season', StartMonth: 11, StartDay: 20, EndMonth: 1, EndDay: 6 },
    newyear: { Label: 'New Year', StartMonth: 12, StartDay: 26, EndMonth: 1, EndDay: 7 },
    valentines: { Label: "Valentine's", StartMonth: 2, StartDay: 1, EndMonth: 2, EndDay: 14 },
    stpatricks: { Label: "St. Patrick's", StartMonth: 3, StartDay: 10, EndMonth: 3, EndDay: 17 },
    easter: { Label: 'Spring', StartMonth: 3, StartDay: 20, EndMonth: 4, EndDay: 30 },
    july4: { Label: 'Independence Day', StartMonth: 6, StartDay: 28, EndMonth: 7, EndDay: 7 },
    summer: { Label: 'Summer', StartMonth: 6, StartDay: 1, EndMonth: 8, EndDay: 31 },
    winter: { Label: 'Winter', StartMonth: 12, StartDay: 1, EndMonth: 2, EndDay: 28 }
  };

  /**
   * "Shape the day like a channel": each shape writes the family hours in one go and, on a shuffled station, adds a
   * prime-time block filled with the pool's sources. Data, like SEASON_PRESETS.
   */
  const DAY_SHAPES = {
    kids: {
      Label: 'Kids by day',
      Rules: [{ StartLocal: '06:00', EndLocal: '19:00', MaxRating: 'G', AllowUnrated: false }, { StartLocal: '19:00', EndLocal: '21:00', MaxRating: 'PG', AllowUnrated: false }],
      Block: null
    },
    family: {
      Label: 'Family evenings',
      Rules: [{ StartLocal: '06:00', EndLocal: '21:00', MaxRating: 'PG', AllowUnrated: false }],
      Block: { Name: 'Family movie night', GuideTitle: 'Family Movie Night', Days: ['Friday', 'Saturday'], StartLocal: '19:00', DurationMinutes: 180, Order: 'Shuffle' }
    },
    grownup: {
      Label: 'Grown-up nights',
      Rules: [{ StartLocal: '06:00', EndLocal: '20:00', MaxRating: 'PG-13', AllowUnrated: false }],
      Block: { Name: 'Prime-time feature', GuideTitle: 'Prime-Time Feature', Days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], StartLocal: '20:00', DurationMinutes: 180, Order: 'Shuffle' }
    },
    weekend: {
      Label: 'Weekend movie marathons',
      Rules: [],
      Block: { Name: 'Weekend movie marathon', GuideTitle: 'Weekend Movie Marathon', Days: ['Saturday', 'Sunday'], StartLocal: '13:00', DurationMinutes: 360, Order: 'Shuffle' }
    }
  };

  function applyDayShape(key) {
    const shape = DAY_SHAPES[key];
    if (!shape || !state.draft) {
      return;
    }
    const d = state.draft;
    const replaced = d.Pool.DaypartRules.length;
    d.Pool.DaypartRules = shape.Rules.map(r => Object.assign({}, r));
    renderDaypartRows();
    let added = '';
    if (shape.Block && d.Mode === 'Pool' && !d.Slots.Blocks.some(b => b.Name === shape.Block.Name)) {
      const block = Object.assign(newBlock(), shape.Block, {
        Kind: 'Content',
        Days: shape.Block.Days.slice(),
        Sources: JSON.parse(JSON.stringify(d.Pool.Sources || []))
      });
      addExpandedBlock(block);
      added = ' and a “' + shape.Block.Name + '” block at ' + shape.Block.StartLocal + ' with the pool\'s sources to trim';
    }
    setVal('#tvsDayShape', '');
    toast(shape.Label + ': ' + (shape.Rules.length ? plural(shape.Rules.length, 'family-hours rule') : 'no family hours') + (replaced ? ' (replacing ' + replaced + ')' : '') + added + '.');
  }

  /** Grid minutes from the padding dropdown; "by length" aligns the anchor to the half hour. */
  function paddingGridMinutes() {
    const v = val('#tvsPadding');
    return v === 'length' ? 30 : (parseInt(v, 10) || 0);
  }

  /** Now, rounded down to the padding grid so programs line up with the clock. */
  function nowOnGrid(gridMinutes) {
    const d = new Date();
    d.setSeconds(0, 0);
    const g = parseInt(gridMinutes, 10) || 0;
    if (g > 0) {
      d.setMinutes(Math.floor(d.getMinutes() / g) * g);
    }
    return d;
  }

  /** Re-anchors a saved station so its schedule restarts from now. */
  function reanchorStation(s) {
    api('GET', 'Stations/' + s.Id).then(detail => {
      const station = detail.Station;
      station.AnchorUtc = nowOnGrid(station.PaddingGridMinutes).toISOString();
      return api('PUT', 'Stations/' + s.Id, station);
    }).then(() => {
      toast('“' + s.Name + '” now starts from this moment.');
      return loadStations();
    }).catch(err => alertErrors(err, 'Could not re-anchor'));
  }

  function renderDaypartRows() {
    const host = clear($('#tvsDaypartRows'));
    const rules = state.draft.Pool.DaypartRules;
    if (!rules.length) {
      host.appendChild(el('div', { className: 'tvs-secondary', text: 'No family hours: anything may play at any time.' }));
      return;
    }
    rules.forEach((r, index) => {
      function timeInput(key) {
        const input = el('input', { type: 'time', className: 'emby-input' });
        input.value = r[key] || '00:00';
        input.addEventListener('change', () => { r[key] = input.value || '00:00'; });
        return input;
      }
      const rating = el('select', { className: 'emby-select' }, RATING_CHOICES.slice(1).map(c => el('option', { value: c[0], text: c[1] })));
      rating.value = RATING_ALIAS[r.MaxRating] || r.MaxRating || 'PG';
      rating.addEventListener('change', () => { r.MaxRating = rating.value; });
      const unrated = el('input', { type: 'checkbox', className: 'emby-checkbox' });
      unrated.checked = !!r.AllowUnrated;
      unrated.addEventListener('change', () => { r.AllowUnrated = unrated.checked; });
      host.appendChild(el('div', { className: 'tvs-season-row' }, [
        el('span', { text: 'from' }), timeInput('StartLocal'),
        el('span', { text: 'to' }), timeInput('EndLocal'),
        el('span', { text: 'at most' }), rating,
        el('label', { className: 'f row' }, [unrated, el('span', { text: 'allow unrated' })]),
        el('button', { type: 'button', title: 'Remove', text: '×', onClick: () => { rules.splice(index, 1); renderDaypartRows(); } })
      ]));
    });
  }

  function renderSeasonRows() {
    const host = clear($('#tvsSeasonRows'));
    const windows = state.draft.ActiveWindows;
    if (!windows.length) {
      host.appendChild(el('div', { className: 'tvs-secondary', text: 'Listed all year.' }));
      return;
    }
    windows.forEach((w, index) => {
      function monthSelect(key) {
        const sel = el('select', { className: 'emby-select' }, MONTHS.map((m, i) => el('option', { value: String(i + 1), text: m })));
        sel.value = String(w[key] || 1);
        sel.addEventListener('change', () => { w[key] = parseInt(sel.value, 10); });
        return sel;
      }
      function daySelect(key) {
        const sel = el('select', { className: 'emby-select' });
        for (let d = 1; d <= 31; d++) {
          sel.appendChild(el('option', { value: String(d), text: String(d) }));
        }
        sel.value = String(w[key] || 1);
        sel.addEventListener('change', () => { w[key] = parseInt(sel.value, 10); });
        return sel;
      }
      const label = el('input', { type: 'text', className: 'emby-input', placeholder: 'Label (optional)' });
      label.value = w.Label || '';
      label.addEventListener('change', () => { w.Label = label.value.trim(); });
      host.appendChild(el('div', { className: 'tvs-season-row' }, [
        label,
        el('span', { text: 'from' }), monthSelect('StartMonth'), daySelect('StartDay'),
        el('span', { text: 'to' }), monthSelect('EndMonth'), daySelect('EndDay'),
        el('button', { type: 'button', title: 'Remove', text: '×', onClick: () => { windows.splice(index, 1); renderSeasonRows(); } })
      ]));
    });
  }

  function exportStations() {
    api('GET', 'Stations/Export').then(doc => {
      const stamp = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'jellystations-stations-' + stamp + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      const stations = (doc.Stations || []).length;
      const templates = (doc.StationTemplates || []).length + (doc.BlockTemplates || []).length + (doc.WeekLayouts || []).length;
      toast('Exported ' + plural(stations, 'station') + (templates ? ' and ' + plural(templates, 'template') : '') + '.');
    }).catch(err => alertErrors(err, 'Export failed'));
  }

  function importStationsFromFile(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      let parsed;
      try {
        parsed = JSON.parse(reader.result);
      } catch (e) {
        toast('That file is not valid JSON.');
        return;
      }
      // An export document ({ Stations, StationTemplates, BlockTemplates, WeekLayouts }), a bare array of stations, or one station.
      const body = Array.isArray(parsed) || (parsed && (Array.isArray(parsed.Stations) || Array.isArray(parsed.WeekLayouts) || Array.isArray(parsed.StationTemplates) || Array.isArray(parsed.BlockTemplates))) ? parsed : [parsed];
      withBusy('Import failed', () => api('POST', 'Stations/Import', body).then(res => {
        const parts = [];
        if (res.Created.length) { parts.push('created ' + res.Created.length); }
        if (res.Updated.length) { parts.push('updated ' + res.Updated.length); }
        const templates = (res.StationTemplates || []).length + (res.BlockTemplates || []).length + (res.WeekLayouts || []).length;
        if (templates) { parts.push(plural(templates, 'template')); }
        if (res.Errors.length) { parts.push(res.Errors.length + ' failed'); }
        const resolved = res.Resolved || [];
        const unmatched = res.Unmatched || [];
        const stripped = res.Stripped || [];
        if (resolved.length) { parts.push(plural(resolved.length, 'source') + ' matched by name'); }
        if (unmatched.length) { parts.push(unmatched.length + ' not found'); }
        if (stripped.length) { parts.push(plural(stripped.length, 'encoder setting') + ' cleared'); }
        toast('Import: ' + (parts.join(', ') || 'nothing to do') + '.');
        if (res.Errors.length || unmatched.length || stripped.length) {
          renderErrorBox($('#tvsListError'), res.Errors
            .concat(unmatched.map(u => 'Not found, dropped: ' + u))
            .concat(stripped.map(s => 'Cleared on import (re-enter in the editor if wanted): ' + s)));
        }
        return loadStations();
      }));
    };
    reader.readAsText(file);
  }

  function loadStations() {
    loading(true);
    return api('GET', 'Stations').then(list => {
      state.stations = Array.isArray(list) ? list : [];
      renderErrorBox($('#tvsListError'), null);
      renderStationList();
      startListTimer();
      if (!state.stations.length && !state.guidedStart) {
        // First visit with nothing set up: lead with what the library could support.
        state.guidedStart = true;
        openSuggestions(false);
      }
    }).catch(showErrorsIn($('#tvsListError'))).then(() => loading(false));
  }

  /** Keeps "Now", "Next" and the time left on the station rows current while the list is on screen. */
  function startListTimer() {
    if (state.listTimer) {
      return;
    }
    state.listTimer = setInterval(() => {
      if (!page.isConnected) {
        clearInterval(state.listTimer);
        state.listTimer = null;
        return;
      }
      if (state.view !== 'list' || document.hidden) {
        return;
      }
      api('GET', 'Stations').then(list => {
        if (state.view !== 'list') {
          return;
        }
        state.stations = Array.isArray(list) ? list : [];
        renderStationList();
      }).catch(() => { /* the next manual load reports errors */ });
    }, LIST_INTERVAL_MS);
  }

  function channelSort(a, b) {
    const na = parseFloat(a.ChannelNumber);
    const nb = parseFloat(b.ChannelNumber);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) {
      return na - nb;
    }
    return String(a.ChannelNumber).localeCompare(String(b.ChannelNumber)) || String(a.Name).localeCompare(String(b.Name));
  }

  function renderStationList() {
    const list = clear($('#tvsStationList'));
    show($('#tvsStationEmpty'), state.stations.length === 0);
    state.stations.slice().sort(channelSort).forEach(s => list.appendChild(stationRow(s)));
  }

  function stationRow(s) {
    const row = el('div', { className: 'listItem tvs-station' });

    if (s.HasLogo) {
      row.appendChild(el('img', { className: 'tvs-logo', src: logoUrl(s.Id), alt: '' }));
    } else {
      row.appendChild(el('div', { className: 'tvs-chnum', text: s.ChannelNumber || '–' }));
    }

    const body = el('div', { className: 'listItemBody three-line' });
    const title = el('div', { className: 'listItemBodyText' }, [
      el('span', { className: 'tvs-secondary', text: 'Ch ' + (s.ChannelNumber || '?') + '  ' }),
      el('span', { text: s.Name || '(unnamed)' }),
      badge(s.Enabled ? 'Enabled' : 'Disabled', s.Enabled ? 'on' : 'off'),
      s.Seasonal ? badge(s.InSeason ? 'In season' + (s.NextSeasonChange ? ' until ' + s.NextSeasonChange : '') : 'Off season' + (s.NextSeasonChange ? ' until ' + s.NextSeasonChange : ''), s.InSeason ? 'on' : 'warn') : null,
      s.Streaming ? badge('Streaming', 'live') : null
    ]);
    body.appendChild(title);

    const meta = s.Mode === 'Weather'
      ? [MODE_LABEL.Weather, plural(s.LocationCount, 'place'), plural(s.MusicCount, 'track')]
      : [MODE_LABEL[s.Mode] || s.Mode, plural(s.ItemCount, 'item')];
    const metaLine = el('div', { className: 'listItemBodyText secondary' }, meta.join(' · '));
    const health = s.Health || null;
    const warn = (text, title) => {
      const b = badge(text, 'warn tvs-clickable', (title ? title + '\n' : '') + 'Click to open the station.');
      b.addEventListener('click', () => openEditor(s.Id));
      return b;
    };
    if (s.ExcludedCount > 0) {
      metaLine.appendChild(warn(s.ExcludedCount + ' excluded', excludedTitle(health)));
    }
    if (health) {
      if (s.Mode !== 'Weather' && s.ItemCount > 0 && health.UniqueHours < 24) {
        metaLine.appendChild(warn(fmtHours(health.UniqueHours) + ' unique', 'Under a day of unique content: programs repeat within 24 hours. Add more shows or films.'));
      }
      const empty = Array.isArray(health.EmptySources) ? health.EmptySources : [];
      if (empty.length) {
        metaLine.appendChild(warn(plural(empty.length, 'empty source'), empty.join('\n')));
      }
      // The station's own encoding will not serve viewers well (a bitrate that starves or overfeeds the picture,
      // H.264 at 4K, thin audio); the sentences are the server's. A weak default shows on the Status page instead.
      const encoding = Array.isArray(health.EncodingWarnings) ? health.EncodingWarnings : [];
      if (encoding.length) {
        metaLine.appendChild(warn('Encoding', encoding.join('\n')));
      }
    }
    body.appendChild(metaLine);

    let nowText;
    if (s.NowPlaying) {
      const np = s.NowPlaying;
      nowText = 'Now: ' + entryTitle(np);
      if (np.OffsetSeconds !== null && np.OffsetSeconds !== undefined) {
        const total = (new Date(np.EndUtc) - new Date(np.StartUtc)) / 1000;
        const left = isFinite(total) ? fmtLeft(total - np.OffsetSeconds) : '';
        nowText += ' (' + fmtClock(np.OffsetSeconds) + ' in' + (left ? ', ' + left + ' left' : '') + ')';
      }
      const aired = airedText(np);
      if (aired) {
        nowText += ' · ' + aired;
      }
      if (np.Why) {
        nowText += ' · ' + np.Why;
      }
    } else {
      nowText = s.Enabled ? 'Now: nothing scheduled – add content or recompile' : 'Now: off air (disabled)';
    }
    body.appendChild(el('div', { className: 'listItemBodyText secondary tvs-ellipsis', text: nowText, title: nowText }));

    const next = s.Enabled && Array.isArray(s.Next) ? s.Next : [];
    if (next.length) {
      const nextText = 'Next: ' + next.map((e, i) => (i ? 'then ' : '') + entryTitle(e) + ' at ' + fmtTime(e.StartUtc)).join(' · ');
      body.appendChild(el('div', { className: 'listItemBodyText secondary tvs-ellipsis', text: nextText, title: nextText }));
    }

    if (s.LastError) {
      const when = s.LastErrorUtc ? fmtDateTime(s.LastErrorUtc) + ' · ' : '';
      body.appendChild(el('div', { className: 'listItemBodyText tvs-fault' }, [
        el('span', { className: 'material-icons warning', 'aria-hidden': 'true' }),
        el('span', { className: 'tvs-ellipsis', text: when + s.LastError, title: s.LastError }),
        iconButton('close', 'Dismiss this error', () => {
          streamAction(s.Id, 'ClearError')
            .then(() => loadStations())
            .catch(err => alertErrors(err, 'Could not dismiss the error'));
        }, 'tvs-fault-dismiss')
      ]));
    }
    const history = el('div', { className: 'tvs-history', hidden: true });
    body.appendChild(history);
    row.appendChild(body);

    const actions = el('div', { className: 'tvs-station-actions' });
    renderStationActions(actions, s, false, history);
    row.appendChild(actions);
    return row;
  }

  function renderStationActions(container, s, armed, history) {
    clear(container);
    if (armed) {
      const isDelete = armed === true || armed === 'delete';
      container.appendChild(textButton(isDelete ? 'Confirm delete?' : 'Reshuffle now?', () => (isDelete ? deleteStation(s) : reshuffleStation(s)), 'button-cancel'));
      container.appendChild(iconButton('close', isDelete ? 'Keep station' : 'Keep the schedule', () => renderStationActions(container, s, false, history)));
      clearTimeout(state.deleteTimer);
      state.deleteTimer = setTimeout(() => {
        if (container.isConnected) {
          renderStationActions(container, s, false, history);
        }
      }, 6000);
      return;
    }
    container.appendChild(iconButton('refresh', 'Restart stream', () => restartStream(s)));
    container.appendChild(iconButton('restart_alt', 'Start schedule from now', () => reanchorStation(s)));
    if (s.Mode !== 'Weather') {
      container.appendChild(iconButton('shuffle', 'Reshuffle now (a new order from this moment; every series continues from its next episode and what just aired rests)', () => renderStationActions(container, s, 'reshuffle', history)));
      container.appendChild(iconButton('history', 'History (what this station has aired)', () => toggleHistory(s, history)));
    }
    container.appendChild(iconButton('edit', 'Edit', () => openEditor(s.Id)));
    container.appendChild(iconButton('content_copy', 'Duplicate (a new station with the same settings and content)', () => duplicateStation(s)));
    container.appendChild(iconButton('delete', 'Delete', () => renderStationActions(container, s, 'delete', history)));
  }

  function reshuffleStation(s) {
    withBusy('Could not reshuffle', () => api('POST', 'Stations/' + s.Id + '/Reshuffle').then(() => {
      toast('“' + s.Name + '” has a fresh schedule from this moment.');
      return loadStations();
    }));
  }

  function toggleHistory(s, panel) {
    if (!panel.hidden) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    clear(panel).appendChild(el('div', { className: 'tvs-secondary', text: 'Loading history…' }));
    api('GET', 'Stations/' + s.Id + '/History').then(h => renderHistory(s, panel, h)).catch(err => {
      readErrors(err).then(messages => renderWarnList(clear(panel), 'Could not load the history: ', messages));
    });
  }

  function renderHistory(s, panel, h) {
    clear(panel);
    const entries = Array.isArray(h.Entries) ? h.Entries : [];
    const head = el('div', { className: 'tvs-history-head' });
    const summaryText = entries.length
      ? plural(h.Total, 'airing') + ' logged, ' + plural(entries.length, 'title')
        + (h.SnapshotTakenUtc ? ' · schedule continues from ' + fmtAgo(h.SnapshotTakenUtc) : ' · schedule not yet continued from the log (it will be at the next edit or reshuffle)')
      : 'Nothing logged yet. The log fills in as programs air (about once a minute).';
    head.appendChild(el('span', { className: 'tvs-secondary', text: summaryText }));
    if (entries.length) {
      head.appendChild(textButton('Clear history', () => {
        withBusy('Could not clear the history', () => apiNoBody('DELETE', 'Stations/' + s.Id + '/History').then(() => {
          toast('History of “' + s.Name + '” cleared.');
          return api('GET', 'Stations/' + s.Id + '/History').then(fresh => renderHistory(s, panel, fresh));
        }));
      }));
    }
    head.appendChild(iconButton('close', 'Hide history', () => { panel.hidden = true; }));
    panel.appendChild(head);
    if (!entries.length) {
      return;
    }
    const table = el('table', { className: 'tvs-table' });
    table.appendChild(tableHead(['Title', 'Last aired', 'Times']));
    const tbody = el('tbody');
    entries.slice(0, 100).forEach(e => {
      const ep = e.Key && e.Key.indexOf('s:') === 0 && (e.Season || e.Episode) ? ' (last S' + (e.Season || 0) + 'E' + (e.Episode || 0) + ')' : '';
      tbody.appendChild(el('tr', null, [
        el('td', { text: (e.Title || '') + ep }),
        el('td', { className: 'nowrap', text: fmtDateTime(e.LastStartUtc) + ' · ' + fmtAgo(e.LastStartUtc) }),
        el('td', { className: 'nowrap', text: String(e.Count) })
      ]));
    });
    table.appendChild(tbody);
    panel.appendChild(table);
    if (entries.length > 100) {
      panel.appendChild(el('div', { className: 'tvs-secondary', text: 'Showing the 100 most recent of ' + entries.length + '.' }));
    }
  }

  function deleteStation(s) {
    withBusy('Could not delete station', () => apiNoBody('DELETE', 'Stations/' + s.Id).then(() => {
      toast('Deleted “' + s.Name + '”.');
      return loadStations();
    }));
  }

  function restartStream(s) {
    streamAction(s.Id, 'Restart')
      .then(() => toast('Stream restart requested for “' + s.Name + '”.'))
      .catch(err => alertErrors(err, 'Could not restart stream'));
  }

  function refreshGuide() {
    withBusy('Could not refresh guide', () => apiNoBody('POST', 'Guide/Refresh')
      .then(() => toast('Live TV guide refresh requested.')));
  }

  /**
   * "3 added, 1 removed" for what a re-scan added to and took from a station (a compile result's Changes): programs
   * first, then bumper clips and music tracks by name. Empty when it added and removed nothing.
   */
  function describeChanges(c) {
    const parts = [];
    const count = (added, removed, noun) => {
      if (added) {
        parts.push((noun ? plural(added, noun) : added) + ' added');
      }
      if (removed) {
        parts.push((noun ? plural(removed, noun) : removed) + ' removed');
      }
    };
    if (c) {
      count(c.Added, c.Removed, '');
      count(c.ClipsAdded, c.ClipsRemoved, 'clip');
      count(c.TracksAdded, c.TracksRemoved, 'music track');
    }
    return parts.join(', ');
  }

  /** What a re-scan did to one station: its additions and removals, or that its content changed some other way, or not at all. */
  function describeScan(result) {
    return describeChanges(result && result.Changes) ||
      (result && result.ContentChanged ? 'updated, nothing added or removed' : 'no change');
  }

  function recompileAll() {
    withBusy('Refresh content failed', () => api('POST', 'Stations/RecompileAll').then(result => {
      const rows = result && Array.isArray(result.Stations) ? result.Stations : [];
      const changed = rows.filter(r => r.ContentChanged && !r.Error).length;
      const failed = rows.filter(r => r.Error).length;
      const head = 'Refreshed ' + plural(rows.length, 'station') + '. ' +
        (changed ? changed + ' changed, and the guide is refreshing.' : 'Nothing changed.') +
        (failed ? ' ' + failed + ' failed.' : '');
      // One row per channel that changed or failed (the rest are only counted above): its name on the left, what the
      // scan did on the right. The dialog takes HTML, collapses line breaks and is narrow, so each row is its own
      // block and a result that does not fit drops under the name.
      const lines = rows.filter(r => r.Error || r.ContentChanged).map(r => '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;column-gap:1em;margin-bottom:.4em">' +
        '<strong>' + esc(channelLabel(r)) + '</strong>' +
        (r.Error
          ? '<span>' + esc('failed: ' + r.Error) + '</span>'
          : '<span style="opacity:.8">' + esc(describeScan(r) + (r.ItemCount ? ' · ' + plural(r.ItemCount, 'item') : '')) + '</span>') +
        '</div>');
      toast({ title: 'Refresh content', message: esc(head) + (lines.length ? '<div style="text-align:left;margin-top:1em">' + lines.join('') + '</div>' : '') });
      return loadStations();
    }));
  }

  // ------------------------------------------------------------------------------------------
  // Station editor
  // ------------------------------------------------------------------------------------------

  function loadTimeZones() {
    if (state.timeZones) {
      return Promise.resolve(state.timeZones);
    }
    return api('GET', 'TimeZones').then(list => {
      state.timeZones = Array.isArray(list) ? list : [];
      return state.timeZones;
    }).catch(() => {
      state.timeZones = ['UTC'];
      return state.timeZones;
    });
  }

  function nextChannelNumber() {
    let max = 0;
    state.stations.forEach(s => {
      const n = parseInt(s.ChannelNumber, 10);
      if (!isNaN(n) && n > max) {
        max = n;
      }
    });
    return String(max + 1);
  }

  /** The plugin-wide padding for new stations from Settings, or null when each preset keeps its own. */
  function newStationPadding() {
    return (state.settings && state.settings.NewStationPadding) || null;
  }

  /** Gives a new draft the padding from Settings, if one is set. A weather channel has nothing to pad. */
  function applyNewStationPadding(d) {
    const p = newStationPadding();
    if (p && d.Mode !== 'Weather') {
      d.PaddingByLength = !!p.ByLength;
      d.PaddingGridMinutes = p.ByLength ? 0 : (parseInt(p.GridMinutes, 10) || 0);
    }
    return d;
  }

  function newDraft() {
    return applyNewStationPadding({
      Id: ZERO_GUID,
      Name: '',
      ChannelNumber: nextChannelNumber(),
      CallSign: null,
      Enabled: true,
      LogoFileName: null,
      // null = the plugin-wide default from Settings; an object is this station's own.
      LogoOverlay: null,
      UpNextCard: null,
      FormatVersion: STATION_FORMAT,
      TimeZoneId: guessTimeZone(),
      AnchorUtc: null,
      Revision: 1,
      PaddingGridMinutes: 0,
      PaddingByLength: false,
      Mode: 'Pool',
      Pool: { Sources: [], Order: 'Shuffle', AvoidSameSeriesBackToBack: true, CooldownHours: 0, MarathonMin: 1, MarathonMax: 1, DaypartRules: [] },
      Slots: { Blocks: [], Filler: { Sources: [], Order: 'Shuffle' } },
      Lineup: { Items: [] },
      Weather: defaultWeather(),
      WeatherSourceStationId: null,
      Encoding: null,
      AutoRecompileNightly: true,
      ActiveWindows: [],
      ExcludedItemIds: [],
      ExcludedTags: [],
      UseGlobalExcludedTags: true,
      ExcludedLibraryIds: [],
      UseGlobalExcludedLibraries: true,
      MinRuntimeMinutes: 0,
      Household: { SkipFinishedDays: 0, FollowProgress: false },
      Bumpers: { Enabled: false, Sources: [], BreakMinutes: 0, MaxClipMinutes: 5, PreRoll: { Enabled: false, Sources: [] }, PostRoll: { Enabled: false, Sources: [] } },
      CardText: null
    });
  }

  function normalizeStation(station) {
    const s = station || {};
    s.Pool = s.Pool || {};
    s.Pool.Sources = s.Pool.Sources || [];
    s.Pool.Order = s.Pool.Order || 'Shuffle';
    if (s.Pool.AvoidSameSeriesBackToBack === undefined) {
      s.Pool.AvoidSameSeriesBackToBack = true;
    }
    s.Pool.CooldownHours = clampTo(s.Pool.CooldownHours, LIMITS.cooldownHours);
    s.Pool.MarathonMin = clampTo(s.Pool.MarathonMin, LIMITS.marathon);
    s.Pool.MarathonMax = clampInt(s.Pool.MarathonMax, s.Pool.MarathonMin, Infinity, LIMITS.marathon.def);
    s.Pool.DaypartRules = Array.isArray(s.Pool.DaypartRules) ? s.Pool.DaypartRules : [];
    s.Pool.Sources.forEach(normalizeSource);
    s.Household = s.Household || {};
    s.Household.SkipFinishedDays = clampTo(s.Household.SkipFinishedDays, LIMITS.householdDays);
    s.Household.FollowProgress = !!s.Household.FollowProgress;
    s.Slots = s.Slots || {};
    s.Slots.Blocks = s.Slots.Blocks || [];
    s.Slots.Blocks.forEach(normalizeBlock);
    s.Slots.Filler = s.Slots.Filler || {};
    s.Slots.Filler.Sources = s.Slots.Filler.Sources || [];
    s.Slots.Filler.Sources.forEach(normalizeSource);
    s.Slots.Filler.Order = s.Slots.Filler.Order || 'Shuffle';
    s.Lineup = s.Lineup || {};
    s.Lineup.Items = s.Lineup.Items || [];
    s.Weather = normalizeWeather(s.Weather);
    s.WeatherSourceStationId = s.WeatherSourceStationId && s.WeatherSourceStationId !== ZERO_GUID ? s.WeatherSourceStationId : null;
    s.Mode = s.Mode || 'Pool';
    s.ActiveWindows = Array.isArray(s.ActiveWindows) ? s.ActiveWindows : [];
    s.ExcludedItemIds = Array.isArray(s.ExcludedItemIds) ? s.ExcludedItemIds : [];
    s.ExcludedTags = Array.isArray(s.ExcludedTags) ? s.ExcludedTags : [];
    s.PaddingByLength = !!s.PaddingByLength;
    s.UseGlobalExcludedTags = s.UseGlobalExcludedTags !== false;
    s.ExcludedLibraryIds = Array.isArray(s.ExcludedLibraryIds) ? s.ExcludedLibraryIds : [];
    s.UseGlobalExcludedLibraries = s.UseGlobalExcludedLibraries !== false;
    s.MinRuntimeMinutes = clampTo(s.MinRuntimeMinutes, LIMITS.minRuntimeMinutes);
    s.Bumpers = s.Bumpers || {};
    s.Bumpers.Enabled = !!s.Bumpers.Enabled;
    s.Bumpers.Sources = Array.isArray(s.Bumpers.Sources) ? s.Bumpers.Sources : [];
    s.Bumpers.Sources.forEach(normalizeSource);
    s.Bumpers.BreakMinutes = clampTo(s.Bumpers.BreakMinutes, LIMITS.bumperBreakMinutes);
    s.Bumpers.MaxClipMinutes = clampTo(s.Bumpers.MaxClipMinutes, LIMITS.bumperMaxClipMinutes);
    ['PreRoll', 'PostRoll'].forEach(key => {
      const roll = s.Bumpers[key] = s.Bumpers[key] || {};
      roll.Enabled = !!roll.Enabled;
      roll.Sources = Array.isArray(roll.Sources) ? roll.Sources : [];
      roll.Sources.forEach(normalizeSource);
    });
    const wb = s.Bumpers.Weather = s.Bumpers.Weather || {};
    wb.Enabled = !!wb.Enabled;
    wb.Minutes = clampTo(wb.Minutes, LIMITS.weatherBreakMinutes);
    wb.Position = wb.Position === 'AfterProgram' ? 'AfterProgram' : 'BeforeProgram';
    s.CardText = s.CardText || null;
    // The server has already brought the station up to the current format: null means "the plugin-wide default".
    s.LogoOverlay = s.LogoOverlay ? normalizeLogoOverlay(s.LogoOverlay) : null;
    s.UpNextCard = s.UpNextCard ? normalizeUpNextCard(s.UpNextCard) : null;
    s.FormatVersion = STATION_FORMAT;
    return s;
  }

  function normalizeLogoOverlay(o) {
    o.Enabled = !!o.Enabled;
    o.Corner = CORNER_LABEL[o.Corner] ? o.Corner : 'TopRight';
    o.Opacity = clampTo(o.Opacity, LIMITS.logoOpacity);
    o.HeightPercent = clampTo(o.HeightPercent, LIMITS.logoHeightPercent);
    return o;
  }

  function normalizeUpNextCard(card) {
    card.Enabled = !!card.Enabled;
    card.Corner = CORNER_LABEL[card.Corner] ? card.Corner : 'BottomRight';
    card.Animation = ['None', 'Fade', 'Slide', 'FadeAndSlide'].indexOf(card.Animation) >= 0 ? card.Animation : 'Fade';
    card.LeadTimesSeconds = normalizeLeadTimes(card.LeadTimesSeconds);
    card.ShowSeconds = clampUpNextShowSeconds(card.ShowSeconds, card.LeadTimesSeconds);
    card.HeightPercent = clampTo(card.HeightPercent, LIMITS.upNextHeightPercent);
    card.Opacity = clampTo(card.Opacity, LIMITS.upNextOpacity);
    card.ShowThumbnail = card.ShowThumbnail !== false;
    card.ShowTimes = card.ShowTimes !== false;
    card.TwentyFourHourClock = !!card.TwentyFourHourClock;
    card.ShowAtStart = !!card.ShowAtStart;
    // clampTo would read 0 (straight away) as missing and put the default back.
    const delay = parseInt(card.StartDelaySeconds, 10);
    const delayLimit = LIMITS.upNextStartDelaySeconds;
    card.StartDelaySeconds = isNaN(delay) ? delayLimit.def : Math.min(delayLimit.max, Math.max(delayLimit.min, delay));
    return card;
  }

  /** How long the up next card shows: within its limits and never longer than the shortest lead time. */
  function clampUpNextShowSeconds(value, leadTimes) {
    const limit = LIMITS.upNextShowSeconds;
    return clampTo(value, limit, Math.min(limit.max, Math.min.apply(null, leadTimes)));
  }

  /** Fills in and clamps a block loaded from the server or built from a template, and gives it a client key. */
  function normalizeBlock(b) {
    b.Days = b.Days || [];
    b.GuideTitle = (b.GuideTitle || '').trim();
    b.Sources = b.Sources || [];
    b.Sources.forEach(normalizeSource);
    b.Order = b.Order || 'Sequential';
    b.Overflow = b.Overflow || 'FillerRemainder';
    b.RemainderMayOverrun = !!b.RemainderMayOverrun;
    b.MaxStartDelayMinutes = clampTo(b.MaxStartDelayMinutes, LIMITS.blockStartDelayMinutes);
    b.AlwaysLetPreviousFinish = !!b.AlwaysLetPreviousFinish;
    b.Kind = b.Kind === 'Weather' ? 'Weather' : 'Content';
    b.RepeatEveryMinutes = clampTo(b.RepeatEveryMinutes, LIMITS.blockRepeatEveryMinutes);
    b.RepeatUntilLocal = parseHm(b.RepeatUntilLocal) === null ? '' : b.RepeatUntilLocal;
    normalizeRecurrence(b);
    b.StartLocal = b.StartLocal || '20:00';
    if (b.DurationMinutes === undefined || b.DurationMinutes === null) {
      b.DurationMinutes = 60;
    }
    b._key = 'b' + (++state.blockSeq);
    return b;
  }

  // Up next lead times: 5 s to 6 h each, distinct, largest first, at most eight; never empty.
  function normalizeLeadTimes(list) {
    const seen = {};
    const out = (Array.isArray(list) ? list : [])
      .map(v => parseInt(v, 10))
      .filter(v => !isNaN(v))
      .map(v => Math.min(21600, Math.max(5, v)))
      .filter(v => (seen[v] ? false : (seen[v] = true)))
      .sort((a, b) => b - a)
      .slice(0, 8);
    return out.length ? out : [30];
  }

  // "1h, 30m, 5m, 30s" or "1h30m" or plain seconds -> seconds.
  function parseLeadTimes(text) {
    const out = [];
    String(text || '').split(/[,;\n]+/).forEach(part => {
      const p = part.trim().toLowerCase();
      if (!p) { return; }
      if (/^\d+$/.test(p)) { out.push(parseInt(p, 10)); return; }
      let total = 0, matched = false;
      p.replace(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/g, (m, n, u) => {
        matched = true;
        const v = parseFloat(n);
        total += u[0] === 'h' ? v * 3600 : u[0] === 'm' ? v * 60 : v;
        return '';
      });
      if (matched) { out.push(Math.round(total)); }
    });
    return normalizeLeadTimes(out);
  }

  function formatLeadTime(seconds) {
    const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
    const parts = [];
    if (h) { parts.push(h + 'h'); }
    if (m) { parts.push(m + 'm'); }
    if (s || !parts.length) { parts.push(s + 's'); }
    return parts.join(' ');
  }

  function formatLeadTimes(list) {
    return normalizeLeadTimes(list).map(formatLeadTime).join(', ');
  }

  function normalizeSource(src) {
    src.Weight = clampTo(src.Weight, LIMITS.sourceWeight);
    src.ItemKinds = Array.isArray(src.ItemKinds) ? src.ItemKinds : [];
    if (src.SeasonFrom !== undefined && src.SeasonFrom !== null && !(src.SeasonFrom > 0)) { src.SeasonFrom = null; }
    if (src.SeasonTo !== undefined && src.SeasonTo !== null && !(src.SeasonTo > 0)) { src.SeasonTo = null; }
    src.ExcludeSpecials = !!src.ExcludeSpecials;
    src.MaxRating = src.MaxRating || null;
    src.Ratings = Array.isArray(src.Ratings) ? src.Ratings : [];
    src.AllowUnrated = !!src.AllowUnrated;
    src.AudioLanguage = (src.AudioLanguage || '').trim().toLowerCase() || null;
    src.SubtitleLanguage = (src.SubtitleLanguage || '').trim().toLowerCase() || null;
    src.SubtitlesOnlyIfAudioMissing = !!src.SubtitlesOnlyIfAudioMissing;
    if (src.YearFrom !== undefined && src.YearFrom !== null && !(src.YearFrom > 0)) { src.YearFrom = null; }
    if (src.YearTo !== undefined && src.YearTo !== null && !(src.YearTo > 0)) { src.YearTo = null; }
    const size = String(src.MinResolution || '').trim().toLowerCase();
    src.MinResolution = PICTURE_SIZES.some(c => c[0] === size) ? size || null : null;
    return src;
  }

  // Smallest picture a source takes (ContentSource.MinResolution): value, choice in the editor, text on the chip.
  const PICTURE_SIZES = [['', 'Any size', ''], ['4k', '4K only', '4K only'], ['1080p', '1080p or better', '1080p+'], ['720p', '720p or better', '720p+']];

  const RATING_CHOICES = [
    ['', 'Any rating'], ['TV-Y', 'TV-Y'], ['TV-Y7', 'TV-Y7'], ['G', 'G / TV-G'], ['PG', 'PG / TV-PG'],
    ['PG-13', 'PG-13 / TV-14'], ['R', 'R / TV-MA'], ['NC-17', 'NC-17']
  ];
  const RATING_ALIAS = { 'TV-G': 'G', 'TV-PG': 'PG', 'TV-14': 'PG-13', 'TV-MA': 'R', 'TV-Y7-FV': 'TV-Y7' };

  /** True for source kinds that expand to a list the rating / year filters apply to. */
  function hasTuningFilters(src) {
    return src.Kind !== 'Movie' && src.Kind !== 'Episode' && src.Kind !== 'Folder';
  }

  /** True when a container source should offer the movies / shows filter. */
  function hasKindFilter(src) {
    return src.Kind === 'Genre' || src.Kind === 'Tag' || src.Kind === 'Playlist' || src.Kind === 'BoxSet' || src.Kind === 'Library';
  }

  /** 'Both' | 'Movie' | 'Episode' from a source's ItemKinds list. */
  function kindFilterValue(src) {
    const kinds = src.ItemKinds || [];
    const movies = kinds.length === 0 || kinds.indexOf('Movie') >= 0;
    const episodes = kinds.length === 0 || kinds.indexOf('Episode') >= 0;
    return movies && episodes ? 'Both' : (movies ? 'Movie' : 'Episode');
  }

  /** Short summary of a source's tuning for its chip, or '' when it is untouched. */
  function sourceBadge(src) {
    const parts = [];
    if (src.Kind === 'Series') {
      if (src.SeasonFrom || src.SeasonTo) {
        parts.push('S' + (src.SeasonFrom || 1) + (src.SeasonTo ? '–S' + src.SeasonTo : '+'));
      }
      if (src.ExcludeSpecials) {
        parts.push('no specials');
      }
    } else if (hasKindFilter(src)) {
      const k = kindFilterValue(src);
      if (k === 'Movie') { parts.push('movies only'); }
      if (k === 'Episode') { parts.push('shows only'); }
    }
    if (src.MaxRating) {
      parts.push('≤ ' + src.MaxRating + (src.AllowUnrated ? ' +NR' : ''));
    }
    if (src.YearFrom || src.YearTo) {
      parts.push((src.YearFrom || '…') + '–' + (src.YearTo || '…'));
    }
    if (src.MinResolution && hasTuningFilters(src)) {
      parts.push((PICTURE_SIZES.find(c => c[0] === src.MinResolution) || [])[2] || src.MinResolution);
    }
    if (src.AudioLanguage) {
      parts.push('audio ' + src.AudioLanguage);
    }
    if (src.SubtitleLanguage) {
      parts.push('subs ' + src.SubtitleLanguage + (src.SubtitlesOnlyIfAudioMissing ? ' if needed' : ''));
    }
    if (src.Weight > 1) {
      parts.push('×' + src.Weight);
    }
    return parts.join(' · ');
  }

  /** Common three-letter language codes offered when the source has no files to read them from. */
  const COMMON_LANGUAGES = [['eng', 'English'], ['jpn', 'Japanese'], ['spa', 'Spanish'], ['fra', 'French'], ['deu', 'German'], ['ita', 'Italian'], ['por', 'Portuguese'], ['kor', 'Korean'], ['zho', 'Chinese'], ['rus', 'Russian'], ['hin', 'Hindi'], ['ara', 'Arabic']];

  /**
   * A select of languages for a source's audio or subtitle track: the first option is the "none / default" choice,
   * the rest come from the item's files (Library/Items/{id}/Languages) or, when there are none, a common list;
   * a value already saved but not in the list is kept as its own option.
   */
  function languageSelect(current, noneText, onChange) {
    const select = el('select', { className: 'emby-select' }, [el('option', { value: '', text: noneText })]);
    function fill(list) {
      while (select.options.length > 1) { select.remove(1); }
      list.forEach(l => select.appendChild(el('option', { value: l.Code, text: l.Name + ' (' + l.Code + ')' + (l.Files ? ' · ' + plural(l.Files, 'file') : '') })));
      if (current && !list.some(l => l.Code === current)) {
        select.appendChild(el('option', { value: current, text: current }));
      }
      select.value = current || '';
    }
    fill(COMMON_LANGUAGES.map(c => ({ Code: c[0], Name: c[1], Files: 0 })));
    select.addEventListener('change', () => { current = select.value || null; onChange(current); });
    return { select: select, fill: fill };
  }

  /** The "New station" page: one card per template, the saved ones first, then the built-in presets. */
  function openPresets() {
    loading(true);
    loadStationTemplates().then(() => {
      const box = clear($('#tvsPresetList'));
      state.stationTemplates.forEach(t => {
        const desc = t.Description || (t.BuiltIn ? '' : templateSummary(t));
        const children = [
          el('div', { className: 'tvs-preset-head' }, [el('span', { className: 'material-icons ' + (t.Icon || TEMPLATE_DEFAULT_ICON), 'aria-hidden': 'true' }), el('span', { text: t.Name })]),
          el('div', { className: 'tvs-preset-desc', text: desc })
        ];
        if (t.NextStep) {
          children.push(el('div', { className: 'tvs-preset-next', text: t.NextStep }));
        } else if (!t.BuiltIn) {
          children.push(el('div', { className: 'tvs-preset-next', text: 'Saved template. Next: add the content.' }));
        }
        box.appendChild(el('button', { type: 'button', className: 'tvs-preset', onClick: () => openEditor(null, t) }, children));
      });
      showView('presets');
    }).then(() => loading(false));
  }

  function loadStationTemplates() {
    return api('GET', 'StationTemplates').then(list => {
      state.stationTemplates = Array.isArray(list) ? list : [];
    }).catch(err => {
      state.stationTemplates = [];
      alertErrors(err, 'Could not load the station templates');
    });
  }

  /** One line on what a saved template sets, for its card and the Settings list. */
  function templateSummary(t) {
    const s = t.Settings || {};
    const parts = [MODE_LABEL[s.Mode] || s.Mode || 'Shuffle'];
    const blocks = (s.Slots && s.Slots.Blocks) || [];
    if (blocks.length) {
      parts.push(plural(blocks.length, 'time block'));
    }
    if (s.Pool && s.Pool.DaypartRules && s.Pool.DaypartRules.length) {
      parts.push('family hours');
    }
    if (s.PaddingByLength) {
      parts.push('padded by length');
    } else if (s.PaddingGridMinutes > 0) {
      parts.push(s.PaddingGridMinutes + '-minute grid');
    }
    if (s.Bumpers && s.Bumpers.Enabled) {
      parts.push('bumpers');
    }
    if (s.ActiveWindows && s.ActiveWindows.length) {
      parts.push('seasonal');
    }
    if (s.Encoding) {
      parts.push('own encoding');
    }
    if (s.LogoOverlay) {
      parts.push(s.LogoOverlay.Enabled ? 'logo bug' : 'no logo bug');
    }
    if (s.UpNextCard) {
      parts.push(s.UpNextCard.Enabled ? 'up next card' : 'no up next card');
    }
    return parts.join(' · ');
  }

  /**
   * A new draft from a template: a deep copy of its settings (already content-free on the server) under a fresh
   * identity: next channel number, the browser's time zone unless the template names one, no logo yet.
   */
  function draftFromTemplate(t) {
    const d = resetIdentity(normalizeStation(JSON.parse(JSON.stringify(t.Settings || {}))));
    const base = newDraft();
    d.Name = t.DefaultName || '';
    d.CallSign = null;
    d.Enabled = true;
    d.TimeZoneId = d.TimeZoneId || base.TimeZoneId;
    // A built-in preset's padding gives way to the one set in Settings; a saved template keeps its own.
    return t.BuiltIn ? applyNewStationPadding(d) : d;
  }

  /** Turns a normalized station into a new, unsaved one: no id, the next channel number, no logo file, a fresh schedule. */
  function resetIdentity(d) {
    d.Id = ZERO_GUID;
    d.ChannelNumber = nextChannelNumber();
    d.LogoFileName = null;
    d.AnchorUtc = null;
    d.Revision = 1;
    delete d.CreatedUtc;
    delete d.UpdatedUtc;
    (d.Slots.Blocks || []).forEach(b => { delete b.Id; });
    return d;
  }

  /** A draft that copies an existing station, content included: everything but its identity and logo file. */
  function duplicateStation(summary) {
    withBusy('Could not copy the station', () => api('GET', 'Stations/' + summary.Id).then(detail => {
      const d = resetIdentity(normalizeStation(detail.Station));
      d.Name = (d.Name || 'Station') + ' (copy)';
      ((d.Weather && d.Weather.Locations) || []).forEach(l => { delete l.Id; });
      const logo = summary.HasLogo
        ? fetch(logoUrl(summary.Id)).then(r => (r.ok ? r.blob() : null)).catch(() => null)
        : Promise.resolve(null);
      return logo.then(blob => openEditorWith(d, null, null, blob));
    }));
  }

  /** Filters a preset wants on every source added to the pool (rating cap, movies or episodes only). */
  function applySourceDefaults(source) {
    const d = state.sourceDefaults;
    if (!d || !hasTuningFilters(source)) {
      return;
    }
    if (d.MaxRating !== undefined) {
      source.MaxRating = d.MaxRating;
      source.AllowUnrated = !!d.AllowUnrated;
    }
    if (d.ItemKinds && hasKindFilter(source)) {
      source.ItemKinds = d.ItemKinds.slice();
    }
  }

  function openEditor(id, template) {
    withBusy('Could not open station', () => Promise.all([loadTimeZones(), id ? api('GET', 'Stations/' + id) : null]).then(results => {
      const detail = results[1];
      state.detail = detail;
      if (detail) {
        openEditorWith(normalizeStation(detail.Station), null, null, null);
      } else if (template) {
        const defaults = template.SourceDefaults;
        openEditorWith(draftFromTemplate(template), template.Name, defaults && (defaults.MaxRating || (defaults.ItemKinds || []).length) ? defaults : null, null, template.LogoColor);
      } else {
        openEditorWith(newDraft(), null, null, null);
      }
    }));
  }

  /** Shows the editor for a draft (an existing station, a template's draft, or a copy). */
  function openEditorWith(draft, presetName, sourceDefaults, pendingLogo, logoColor) {
    return loadTimeZones().then(() => {
      state.draft = draft;
      state.presetName = presetName || null;
      state.sourceDefaults = sourceDefaults || null;
      state.runtimes = {};
      state.expandedBlocks = {};
      closeBlockSaveForm();
      state.pendingLogo = pendingLogo || null;
      state.logoLook = 0;
      renderEditor();
      if (logoColor && /^#[0-9a-f]{6}$/i.test(logoColor)) {
        const picker = $('#tvsLogoColor');
        picker.value = logoColor;
        picker.dataset.picked = '1';
        setChecked('#tvsLogoAutoColor', false);
        picker.disabled = false;
      }
      renderSaveAsTemplate(false);
      showStep(readPref('tvsEditorView') === 'all' ? 'all' : '1');
      showView('editor');
    });
  }

  // ---- Save as template ---------------------------------------------------------------------

  /** The inline form under the General section: a name box that appears on "Save as template". */
  function renderSaveAsTemplate(open) {
    const form = $('#tvsTemplateForm');
    const button = $('#tvsBtnSaveTemplate');
    if (!form || !button) {
      return;
    }
    show(form, open);
    show(button, !open);
    if (open) {
      const name = $('#tvsTemplateName');
      name.value = (val('#tvsName') || '').trim();
      name.focus();
    }
  }

  function saveStationTemplate() {
    const name = val('#tvsTemplateName').trim();
    if (!name) {
      toast('Give the template a name.');
      return;
    }
    const settings = readDraft();
    const picker = $('#tvsLogoColor');
    const payload = {
      Name: name,
      Settings: settings,
      LogoColor: picker && picker.dataset.picked && !checked('#tvsLogoAutoColor') ? picker.value : null
    };
    const shadowed = state.stationTemplates.some(t => t.BuiltIn && t.Name.toLowerCase() === name.toLowerCase());
    withBusy('Could not save the template', () => api('POST', 'StationTemplates', payload).then(list => {
      state.stationTemplates = Array.isArray(list) ? list : [];
      renderSaveAsTemplate(false);
      toast('Template “' + name + '” saved' + (shadowed ? ' in place of the built-in preset' : '') + '. Find it under New station.');
    }));
  }

  function isNewDraft() {
    return !state.draft || !state.draft.Id || state.draft.Id === ZERO_GUID;
  }

  /** Editor checkboxes that reveal a panel of further options while ticked: checkbox -> panel. */
  const REVEALS = {
    '#tvsBumpersEnabled': '#tvsBumperOptions',
    '#tvsBumperWeatherEnabled': '#tvsBumperWeatherOptions',
    '#tvsPreRollEnabled': '#tvsPreRollPicker',
    '#tvsPostRollEnabled': '#tvsPostRollPicker',
    '#tvsOverlayCustom': '#tvsOverlayCustomBox',
    '#tvsUpNextCustom': '#tvsUpNextCustomBox',
    '#tvsEncodingEnabled': '#tvsStationEncoding',
    '#tvsWeatherTitleCards': '#tvsWeatherTitleCardBox',
    '#tvsWeatherRadar': '#tvsWeatherRadarZoomBox',
    '#tvsWeatherForecastRadar': '#tvsWeatherForecastRadarBox',
    '#tvsWeatherMusic': '#tvsWeatherMusicOptions'
  };

  function syncReveal(checkbox) {
    show($(REVEALS[checkbox]), checked(checkbox));
  }

  function syncReveals() {
    Object.keys(REVEALS).forEach(syncReveal);
  }

  /**
   * Fills the editor from state.draft. While it runs the form is half this station and half whatever it showed
   * before, so readDraft must not read it back: a source list that holds single movies or episodes beside a wider
   * source asks the server what is already covered as soon as it is drawn, and that request reads the draft. It used
   * to read the form, which overwrote every field filled later (the station's own encoding, and after a bumper
   * list the mode, time zone and more) with stale values that the editor then showed and a save kept.
   */
  function renderEditor() {
    state.fillingEditor = true;
    try {
      fillEditor();
    } finally {
      state.fillingEditor = false;
    }
  }

  function fillEditor() {
    const d = state.draft;
    const isNew = isNewDraft();

    $('#tvsEditorTitle').textContent = isNew ? 'New station' + (state.presetName ? ': ' + state.presetName : '') : 'Edit station – ' + (d.Name || '');
    renderErrorBox($('#tvsEditorErrors'), null);

    setVal('#tvsName', d.Name);
    setVal('#tvsChannel', d.ChannelNumber);
    setVal('#tvsCallSign', d.CallSign || '');
    setChecked('#tvsEnabled', d.Enabled !== false);
    setChecked('#tvsNightly', d.AutoRecompileNightly !== false);
    setVal('#tvsCardText', d.CardText || '');
    setVal('#tvsExcludedTags', d.ExcludedTags.join(', '));
    setChecked('#tvsUseGlobalTags', d.UseGlobalExcludedTags !== false);
    renderLibraryChecks('#tvsStationLibraries', '#tvsStationLibrariesEmpty', d.ExcludedLibraryIds);
    setChecked('#tvsUseGlobalLibraries', d.UseGlobalExcludedLibraries !== false);
    setVal('#tvsMinRuntime', d.MinRuntimeMinutes || 0);
    setVal('#tvsHouseholdDays', d.Household.SkipFinishedDays || 0);
    setChecked('#tvsHouseholdFollow', !!d.Household.FollowProgress);
    loadBlockTemplates();
    setChecked('#tvsBumpersEnabled', !!d.Bumpers.Enabled);
    setVal('#tvsBumperBreak', d.Bumpers.BreakMinutes || 0);
    setVal('#tvsBumperMax', d.Bumpers.MaxClipMinutes || 5);
    sourcesPicker($('#tvsBumperPicker'), () => state.draft.Bumpers.Sources, { folders: true });
    setChecked('#tvsPreRollEnabled', !!d.Bumpers.PreRoll.Enabled);
    setChecked('#tvsPostRollEnabled', !!d.Bumpers.PostRoll.Enabled);
    setChecked('#tvsBumperWeatherEnabled', !!d.Bumpers.Weather.Enabled);
    setVal('#tvsBumperWeatherMinutes', d.Bumpers.Weather.Minutes || 2);
    setVal('#tvsBumperWeatherPosition', d.Bumpers.Weather.Position || 'BeforeProgram');
    sourcesPicker($('#tvsPreRollPicker'), () => state.draft.Bumpers.PreRoll.Sources, { folders: true });
    sourcesPicker($('#tvsPostRollPicker'), () => state.draft.Bumpers.PostRoll.Sources, { folders: true });
    renderSeasonRows();
    renderWeatherPanel();
    state.content = null;
    clear($('#tvsContent'));
    $('#tvsContentSummary').textContent = '';
    setVal('#tvsPadding', d.PaddingByLength ? 'length' : String(d.PaddingGridMinutes || 0));
    setVal('#tvsMode', d.Mode);
    $('#tvsModeHelp').textContent = MODE_HELP[d.Mode] || '';

    // Time zone
    const tzSelect = clear($('#tvsTimeZone'));
    const zones = state.timeZones.slice();
    if (d.TimeZoneId && zones.indexOf(d.TimeZoneId) < 0) {
      zones.unshift(d.TimeZoneId);
    }
    zones.forEach(z => tzSelect.appendChild(el('option', { value: z, text: z })));
    if (zones.indexOf(d.TimeZoneId) < 0) {
      d.TimeZoneId = zones.indexOf('UTC') >= 0 ? 'UTC' : (zones[0] || 'UTC');
    }
    tzSelect.value = d.TimeZoneId;

    // Anchor
    setVal('#tvsAnchor', toLocalInputValue(d.AnchorUtc));
    updateAnchorHint();

    // Logo
    delete $('#tvsLogoColor').dataset.picked;
    setChecked('#tvsLogoAutoColor', readPref('tvsLogoAutoColor') === '1');
    suggestLogoColor();
    renderLogo();
    // Logo bug and up next card: the station's own, or the plugin-wide default (the form starts from it when customized).
    if (!state.stationOverlay) {
      state.stationOverlay = createLogoBugForm($('#tvsOverlayCustomBox'), 'tvsStOverlay');
      state.stationUpNext = createUpNextForm($('#tvsUpNextCustomBox'), 'tvsStUpNext');
    }
    setChecked('#tvsOverlayCustom', !!d.LogoOverlay);
    state.stationOverlay.set(d.LogoOverlay || pluginLogoOverlay());
    $('#tvsOverlayDefaultHint').textContent = describeLogoBug(pluginLogoOverlay());
    setChecked('#tvsUpNextCustom', !!d.UpNextCard);
    state.stationUpNext.set(d.UpNextCard || pluginUpNextCard());
    $('#tvsUpNextDefaultHint').textContent = describeUpNext(pluginUpNextCard());

    // Mode panels
    setVal('#tvsPoolOrder', d.Pool.Order);
    setChecked('#tvsPoolAvoid', d.Pool.AvoidSameSeriesBackToBack !== false);
    setVal('#tvsPoolCooldown', d.Pool.CooldownHours || 0);
    setVal('#tvsMarathonMin', d.Pool.MarathonMin || 1);
    setVal('#tvsMarathonMax', d.Pool.MarathonMax || 1);
    renderDaypartRows();
    setVal('#tvsFillerOrder', d.Slots.Filler.Order);
    updateModePanels();

    sourcesPicker($('#tvsPoolPicker'), () => state.draft.Pool.Sources, {
      onAdd: source => { applySourceDefaults(source); state.draft.Pool.Sources.push(source); }
    });
    sourcesPicker($('#tvsFillerPicker'), () => state.draft.Slots.Filler.Sources);
    createPicker({
      container: $('#tvsLineupPicker'),
      mode: 'items',
      onAddItems: addLineupItems
    });

    renderBlocks();
    renderLineup();
    hydrateLineupRuntimes();

    // Cycle info (Pool)
    const cycleSeconds = state.detail && state.detail.CycleDuration ? parseTimeSpan(state.detail.CycleDuration) : null;
    $('#tvsPoolCycle').textContent = cycleSeconds !== null && cycleSeconds !== undefined && d.Mode === 'Pool'
      ? 'One full round of this channel: ' + fmtDur(cycleSeconds) + ' across ' + (state.detail.Compiled ? state.detail.Compiled.ItemCount : 0) + ' items, including padding.'
      : '';

    // Encoding
    if (!state.stationEncoding) {
      state.stationEncoding = createEncodingForm($('#tvsStationEncoding'), 'tvsStEnc');
    }
    setChecked('#tvsEncodingEnabled', !!d.Encoding);
    state.stationEncoding.set(d.Encoding || defaultEncoding());
    syncReveals();

    renderExcluded();
    clear($('#tvsPreview'));

    show($('#tvsBtnRecompile'), !isNew);
  }

  function updateAnchorHint() {
    const value = val('#tvsAnchor');
    const hint = $('#tvsAnchorHint');
    if (!value) {
      hint.textContent = isNewDraft()
        ? 'Not set – the anchor will be the moment the station is saved.'
        : 'Cleared – the anchor will be reset to now when you save.';
    } else {
      const iso = fromLocalInputValue(value);
      hint.textContent = iso ? 'UTC: ' + iso.replace('.000Z', 'Z') : '';
    }
  }

  function formMode() {
    return val('#tvsMode') || 'Pool';
  }

  function updateModePanels() {
    const mode = formMode();
    const changed = state.draft.Mode !== mode;
    state.draft.Mode = mode;
    $('#tvsModeHelp').textContent = MODE_HELP[mode] || '';
    $('#tvsBlocksHelp').textContent = BLOCKS_HELP[mode] || '';
    show($('#tvsPanelPool'), mode === 'Pool');
    show($('#tvsPanelFamily'), mode === 'Pool');
    show($('#tvsPanelBlocks'), mode === 'Pool' || mode === 'Slots');
    show($('#tvsPanelSlots'), mode === 'Slots');
    show($('#tvsPanelLineup'), mode === 'Lineup');
    $('#tvsViewEditor').classList.toggle('tvs-weather-mode', mode === 'Weather');
    updateWeatherPanel();
    if (changed) {
      renderBlocks(); // block wording depends on the mode
    }
  }

  /** True when the draft as it stands in the form puts the weather on the air: a weather channel, a weather block or weather in the breaks. */
  function usesWeatherLive() {
    return usesWeatherPayload({
      Mode: formMode(),
      Bumpers: { Enabled: checked('#tvsBumpersEnabled'), Weather: { Enabled: checked('#tvsBumperWeatherEnabled') } },
      Slots: state.draft.Slots
    });
  }

  /** The same question for a station payload or draft. */
  function usesWeatherPayload(p) {
    if (p.Mode === 'Weather') {
      return true;
    }
    if (p.Bumpers && p.Bumpers.Enabled && p.Bumpers.Weather && p.Bumpers.Weather.Enabled) {
      return true;
    }
    return (p.Mode === 'Pool' || p.Mode === 'Slots') && (p.Slots.Blocks || []).some(b => b.Kind === 'Weather');
  }

  /**
   * Shows the Weather section when the station needs it. A weather channel edits its places, look and music
   * there; an ordinary station only picks the weather channel whose weather its block and breaks show.
   */
  function updateWeatherPanel() {
    const mode = formMode();
    show($('#tvsPanelWeather'), usesWeatherLive());
    $('#tvsViewEditor').classList.toggle('tvs-weather-aux', mode !== 'Weather');
    $all('#tvsPanelWeather [data-weather-aux]').forEach(e => show(e, mode !== 'Weather'));
    if (mode !== 'Weather') {
      renderWeatherSourceSelect();
    }
    const statusFor = usesWeatherLive() ? weatherStatusStationId() : null;
    if (statusFor !== state.weatherStatusFor) {
      state.weatherStatusFor = statusFor;
      renderWeatherStatus(null);
      loadWeatherStatus();
    }
  }

  /** The saved weather channels other than the draft itself, in channel order. */
  function weatherChannels() {
    return (state.stations || []).filter(s => s.Mode === 'Weather' && (!state.draft || s.Id !== state.draft.Id)).sort(channelSort);
  }

  /** Fills the weather-channel dropdown of an ordinary station, keeping the draft's choice (or the first channel). */
  function renderWeatherSourceSelect() {
    const select = $('#tvsWeatherSource');
    const channels = weatherChannels();
    const wanted = state.draft.WeatherSourceStationId || select.value || null;
    const chosen = channels.some(s => s.Id === wanted) ? wanted : (channels.length ? channels[0].Id : null);
    clear(select);
    channels.forEach(s => select.appendChild(el('option', { value: s.Id, text: channelLabel(s, ' · ') + (s.LocationCount ? ' (' + plural(s.LocationCount, 'place') + ')' : ' (no places yet)') })));
    if (chosen) {
      select.value = chosen;
    }
    show($('#tvsWeatherSourceBox'), channels.length > 0);
    show($('#tvsWeatherSourceNone'), channels.length === 0);
  }

  /** Whose forecast status the Weather section shows: the saved weather channel itself, or the channel an ordinary station picked; null when there is nothing to show yet. */
  function weatherStatusStationId() {
    if (formMode() === 'Weather') {
      return isNewDraft() ? null : state.draft.Id;
    }
    return val('#tvsWeatherSource') || null;
  }

  /** What plays when a block has no content or hands time back: the pool in Pool mode, the filler otherwise. */
  function betweenBlocksName() {
    return state.draft.Mode === 'Pool' ? 'the pool' : 'filler';
  }

  function renderLogo() {
    const isNew = isNewDraft();
    const img = $('#tvsLogoImg');
    const none = $('#tvsLogoNone');
    const file = $('#tvsLogoFile');
    const hint = $('#tvsLogoHint');
    file.value = '';
    file.disabled = isNew;
    const hasLogo = !isNew && !!state.draft.LogoFileName;
    if (hasLogo) {
      img.src = logoUrl(state.draft.Id);
    } else if (state.pendingLogo) {
      img.src = URL.createObjectURL(state.pendingLogo);
    } else {
      img.removeAttribute('src');
    }
    show(img, hasLogo || !!state.pendingLogo);
    show(none, !hasLogo && !state.pendingLogo);
    none.textContent = isNew ? 'No logo yet: make one from the name below, or save the station first to upload your own.' : 'No logo uploaded.';
    hint.textContent = state.pendingLogo && isNew
      ? 'The generated logo is uploaded when you save.'
      : 'PNG, JPEG, WebP or GIF up to 5 MB. Shown in the guide and on station-break slates.';
  }

  // ---- Three steps -------------------------------------------------------------------------

  const STEP_TITLES = { 1: 'Name and look', 2: 'What plays', 3: 'When' };

  /** Shows one step of the editor ('1', '2', '3') or everything ('all'); sections carry data-steps. */
  function showStep(step) {
    state.editorStep = step;
    writePref('tvsEditorView', step === 'all' ? 'all' : 'steps');
    $all('#tvsViewEditor [data-steps]').forEach(node => {
      const steps = (node.getAttribute('data-steps') || '').split(' ');
      node.classList.toggle('tvs-step-hidden', step !== 'all' && steps.indexOf(step) < 0);
    });
    $all('#tvsSteps .tvs-step').forEach(b => b.classList.toggle('active', b.getAttribute('data-step') === step));
    renderStepNav();
  }

  function renderStepNav() {
    const nav = clear($('#tvsStepNav'));
    const step = state.editorStep;
    if (step === 'all') {
      nav.appendChild(el('span', { className: 'tvs-secondary', text: 'Every setting on one page.' }));
      nav.appendChild(textButton('Back to the three steps', () => showStep('1')));
      return;
    }
    const n = parseInt(step, 10);
    const hints = {
      1: 'Give the channel a name and number. A logo is optional and can be made from the name.',
      2: 'Add the shows and films, and say how they play.',
      3: 'Family hours, time blocks and the dates the channel is listed. Then save.'
    };
    nav.appendChild(el('span', { className: 'tvs-secondary', text: 'Step ' + n + ' of 3: ' + hints[n] }));
    if (n > 1) {
      nav.appendChild(textButton('Back: ' + STEP_TITLES[n - 1], () => showStep(String(n - 1))));
    }
    if (n < 3) {
      nav.appendChild(textButton('Next: ' + STEP_TITLES[n + 1], () => showStep(String(n + 1)), 'button-submit'));
    } else {
      nav.appendChild(textButton('Save', () => saveStation(false), 'button-submit'));
    }
  }

  /** The first step that holds a field a validation message refers to, so the person lands where the fix is. */
  function stepForErrors(errors) {
    const text = errors.join(' ');
    if (/Name is required|Channel number/.test(text)) {
      return '1';
    }
    if (/block/i.test(text)) {
      return '3';
    }
    return '2';
  }

  // ---- Generated logo ----------------------------------------------------------------------

  function colorForName(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) {
      h = (h * 31 + name.charCodeAt(i)) >>> 0;
    }
    return hslToHex(h % 360, 55, 38);
  }

  /** A color drawn from the station seed: any hue, kept mid-saturated and dark enough for white text. */
  function colorForSeed(seedText) {
    const rnd = seededRandom(hashText(seedText));
    return hslToHex(Math.floor(rnd() * 360), 45 + Math.floor(rnd() * 35), 28 + Math.floor(rnd() * 20));
  }

  /** Puts the suggested color in the picker: from the whole seed when "Pick the color too" is on, else from the name until the person picks one. */
  function suggestLogoColor() {
    const auto = checked('#tvsLogoAutoColor');
    const picker = $('#tvsLogoColor');
    picker.disabled = auto;
    const name = val('#tvsName').trim() || 'TV';
    if (auto) {
      picker.value = colorForSeed(logoSeedText(name, val('#tvsChannel').trim()));
    } else if (!picker.dataset.picked) {
      picker.value = colorForName(name);
    }
  }

  function hslToHex(h, s, l) {
    s /= 100;
    l /= 100;
    const k = n => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const hex = x => Math.round(255 * x).toString(16).padStart(2, '0');
    return '#' + hex(f(0)) + hex(f(8)) + hex(f(4));
  }

  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  }

  function hexToHsl(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) {
      return { h: 0, s: 0, l: l * 100 };
    }
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) {
      h = (g - b) / d + (g < b ? 6 : 0);
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    return { h: h * 60, s: s * 100, l: l * 100 };
  }

  /** FNV-1a over a string: a stable 32-bit seed. */
  function hashText(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /** mulberry32: a small seeded random source, so the same seed draws the same card. */
  function seededRandom(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** What gives a station its look: the name, number and everything it plays, plus the "Another look" counter. */
  function logoSeedText(name, number) {
    const parts = [name, number];
    const d = state.draft;
    if (d) {
      const add = sources => (sources || []).forEach(s => parts.push(s.DisplayName || s.Genre || s.Tag || s.Path || s.ItemId || s.Kind || ''));
      add(d.Pool && d.Pool.Sources);
      ((d.Slots && d.Slots.Blocks) || []).forEach(b => add(b.Sources));
      add(d.Slots && d.Slots.Filler && d.Slots.Filler.Sources);
      ((d.Lineup && d.Lineup.Items) || []).forEach(i => parts.push(i.DisplayName || i.ItemId || ''));
    }
    parts.push('look' + (state.logoLook || 0));
    return parts.join('|').toLowerCase();
  }

  /**
   * Paints the card's background from a seeded random source: one of several patterns in the base color and a
   * neighbouring hue. Overlays stay faint so the text reads on any of them.
   */
  function drawLogoBackground(ctx, color, fg, rnd) {
    const base = hexToHsl(color);
    const shift = (rnd() < 0.5 ? -1 : 1) * (25 + rnd() * 45);
    const partner = hslToHex((base.h + shift + 360) % 360, Math.min(100, base.s + 10), Math.max(12, Math.min(88, base.l + (rnd() < 0.5 ? -9 : 9))));
    const deep = hslToHex(base.h, base.s, Math.max(6, base.l - 14));
    const angle = rnd() * Math.PI * 2;
    const gradient = (from, to) => {
      const g = ctx.createLinearGradient(400 - Math.cos(angle) * 450, 225 - Math.sin(angle) * 450, 400 + Math.cos(angle) * 450, 225 + Math.sin(angle) * 450);
      g.addColorStop(0, from);
      g.addColorStop(1, to);
      return g;
    };
    const style = Math.floor(rnd() * 10);
    const wash = rnd();
    ctx.fillStyle = style === 0 ? gradient(color, partner) : (style === 5 || wash < 0.4 ? gradient(color, deep) : color);
    ctx.fillRect(0, 0, 800, 450);
    const ink = (c, alpha) => { ctx.fillStyle = c; ctx.strokeStyle = c; ctx.globalAlpha = alpha; };
    // A filled circle, or an outlined one when given a line width.
    const circle = (x, y, r, lineWidth) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (lineWidth > 0) {
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      } else {
        ctx.fill();
      }
    };
    ctx.save();
    if (style === 1) {
      // Diagonal stripes.
      const width = 30 + rnd() * 60;
      ctx.translate(400, 225);
      ctx.rotate(angle);
      ink(partner, 0.22);
      for (let x = -700; x < 700; x += width * 2) {
        ctx.fillRect(x, -700, width, 1400);
      }
    } else if (style === 2) {
      // A grid of dots: square or staggered, upright or tilted.
      const gap = 36 + rnd() * 44;
      const radius = gap * (0.12 + rnd() * 0.16);
      const offsetX = rnd() * gap;
      const offsetY = rnd() * gap;
      const stagger = rnd() < 0.5;
      const tilt = rnd() < 0.5 ? 0 : angle;
      ctx.translate(400, 225);
      ctx.rotate(tilt);
      ink(fg, 0.12);
      let row = 0;
      for (let y = offsetY - 520; y < 520; y += gap) {
        for (let x = offsetX - 520 - (stagger && row % 2 ? gap / 2 : 0); x < 520; x += gap) {
          circle(x, y, radius, 0);
        }
        row++;
      }
    } else if (style === 3) {
      // Rings spreading from a point anywhere on or just off the card, thin or heavy.
      const cx = -80 + rnd() * 960;
      const cy = -80 + rnd() * 610;
      const gap = 40 + rnd() * 50;
      const weight = gap * (0.15 + rnd() * 0.4);
      ink(partner, 0.2);
      for (let r = gap; r < 1400; r += gap) {
        circle(cx, cy, r, weight);
      }
    } else if (style === 4) {
      // Two or three big tilted slabs.
      const count = 2 + Math.floor(rnd() * 2);
      ink(partner, 0.28);
      for (let i = 0; i < count; i++) {
        ctx.save();
        ctx.translate(rnd() * 800, rnd() * 450);
        ctx.rotate(angle + i * (0.5 + rnd()));
        ctx.fillRect(-900, -(40 + rnd() * 120) / 2, 1800, 40 + rnd() * 120);
        ctx.restore();
      }
    } else if (style === 5) {
      // Color bars along the bottom, like a test card.
      const bars = 6 + Math.floor(rnd() * 3);
      const height = 22 + rnd() * 10; // stays under the channel number
      const width = 800 / bars;
      for (let i = 0; i < bars; i++) {
        ink(hslToHex((base.h + i * (360 / bars)) % 360, 60, 48), 0.55);
        ctx.fillRect(i * width, 450 - height, width + 1, height);
      }
    } else if (style === 6) {
      // Bubbles: scattered circles from small to large, some filled and some outlined.
      const count = 8 + Math.floor(rnd() * 11);
      for (let i = 0; i < count; i++) {
        const x = rnd() * 800;
        const y = rnd() * 450;
        const size = rnd();
        const r = 14 + size * size * 150;
        const usePartner = rnd() < 0.6;
        const outline = rnd() < 0.4;
        const strength = rnd();
        ink(usePartner ? partner : fg, usePartner ? 0.16 + strength * 0.14 : 0.05 + strength * 0.08);
        circle(x, y, r, outline ? 3 + r * 0.12 : 0);
      }
    } else if (style === 7) {
      // Scattered strokes, parallel or loosely fanned, from hairline to heavy.
      const count = 6 + Math.floor(rnd() * 9);
      const spread = rnd() < 0.5 ? 0 : 0.5;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const x = rnd() * 800;
        const y = rnd() * 450;
        const tilt = angle + (rnd() - 0.5) * spread;
        const half = (120 + rnd() * 520) / 2;
        const thick = rnd();
        const usePartner = rnd() < 0.6;
        ink(usePartner ? partner : fg, usePartner ? 0.24 : 0.1);
        ctx.lineWidth = 3 + thick * thick * 40;
        ctx.beginPath();
        ctx.moveTo(x - Math.cos(tilt) * half, y - Math.sin(tilt) * half);
        ctx.lineTo(x + Math.cos(tilt) * half, y + Math.sin(tilt) * half);
        ctx.stroke();
      }
    } else if (style === 8) {
      // Confetti: many small dots of mixed sizes.
      const count = 40 + Math.floor(rnd() * 60);
      for (let i = 0; i < count; i++) {
        const x = rnd() * 800;
        const y = rnd() * 450;
        const size = rnd();
        const usePartner = rnd() < 0.5;
        ink(usePartner ? partner : fg, usePartner ? 0.3 : 0.14);
        circle(x, y, 3 + size * size * 18, 0);
      }
    } else if (style === 9) {
      // A sunburst: rays fanning from a point anywhere on or just off the card.
      const cx = -80 + rnd() * 960;
      const cy = -80 + rnd() * 610;
      const rays = 10 + Math.floor(rnd() * 15);
      const start = rnd() * Math.PI * 2;
      const step = Math.PI * 2 / rays;
      const sweep = step * (0.3 + rnd() * 0.3);
      ink(partner, 0.18);
      for (let i = 0; i < rays; i++) {
        const a = start + i * step;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a) * 1500, cy + Math.sin(a) * 1500);
        ctx.lineTo(cx + Math.cos(a + sweep) * 1500, cy + Math.sin(a + sweep) * 1500);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
    // Every card also gets two to four soft discs and rings, each its own size, anywhere on the card.
    const accents = 2 + Math.floor(rnd() * 3);
    for (let i = 0; i < accents; i++) {
      const x = rnd() * 800;
      const y = rnd() * 450;
      const size = rnd();
      const ring = rnd() < 0.4;
      const strength = rnd();
      ink(fg, ring ? 0.08 + strength * 0.08 : 0.04 + strength * 0.06);
      circle(x, y, 40 + size * size * 280, ring ? 4 + strength * 18 : 0);
    }
    ctx.globalAlpha = 1;
  }

  /** Draws an 800 x 450 card: the channel name (up to two lines) and number on a patterned background seeded from the station. Null when the browser cannot draw. */
  function drawLogo(name, number, color, seedText) {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 450;
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    const fg = luminance(color) > 0.6 ? '#111111' : '#ffffff';
    drawLogoBackground(ctx, color, fg, seededRandom(hashText(seedText || name || 'TV')));
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const words = (name || 'TV').trim().split(/\s+/);
    let lines = [words.join(' ')];
    let size = 120;
    const fits = (text, px) => { ctx.font = 'bold ' + px + 'px sans-serif'; return ctx.measureText(text).width <= 700; };
    while (size > 40 && !lines.every(l => fits(l, size))) {
      if (lines.length === 1 && words.length > 1 && size < 96) {
        const mid = Math.ceil(words.length / 2);
        lines = [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
        size = 110;
      } else {
        size -= 6;
      }
    }
    ctx.font = 'bold ' + size + 'px sans-serif';
    ctx.shadowColor = 'rgba(0,0,0,.35)';
    ctx.shadowBlur = 12;
    const lineHeight = size * 1.15;
    const top = 225 - ((lines.length - 1) * lineHeight) / 2 - (number ? 16 : 0);
    lines.forEach((l, i) => ctx.fillText(l, 400, top + i * lineHeight));
    if (number) {
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 0.85;
      ctx.font = '600 34px sans-serif';
      ctx.fillText('CH ' + number, 400, 400);
      ctx.globalAlpha = 1;
    }
    return canvas;
  }

  function generateLogo() {
    const name = val('#tvsName').trim() || 'TV';
    const number = val('#tvsChannel').trim();
    suggestLogoColor();
    const canvas = drawLogo(name, number, val('#tvsLogoColor') || colorForName(name), logoSeedText(name, number));
    if (!canvas) {
      toast('This browser cannot draw the logo; upload an image instead.');
      return;
    }
    canvas.toBlob(blob => {
      if (!blob) {
        return;
      }
      if (isNewDraft()) {
        state.pendingLogo = blob;
        renderLogo();
        return;
      }
      uploadLogoTo(state.draft.Id, blob, 'logo.png').then(() => {
        state.draft.LogoFileName = 'logo.png';
        renderLogo();
        toast('Logo saved.');
      }).catch(err => alertErrors(err, 'Could not save the logo'));
    }, 'image/png');
  }

  /** POSTs an image to a station's logo endpoint. */
  function uploadLogoTo(id, blob, name) {
    const headers = { 'Content-Type': blob.type || 'application/octet-stream' };
    try {
      headers.Authorization = 'MediaBrowser Token="' + ApiClient.accessToken() + '"';
    } catch (e) {
      /* ignore */
    }
    return fetch(ApiClient.getUrl('JellyStations/Stations/' + id + '/Logo'), { method: 'POST', body: blob, headers: headers })
      .then(response => (response.ok ? name : Promise.reject(response)));
  }

  function uploadLogo(file) {
    if (!file || isNewDraft()) {
      return;
    }
    const hint = $('#tvsLogoHint');
    hint.textContent = 'Uploading…';
    uploadLogoTo(state.draft.Id, file, file.name || 'logo')
      .then(name => {
        state.draft.LogoFileName = name;
        renderLogo();
        toast('Logo uploaded.');
      })
      .catch(err => {
        renderLogo();
        alertErrors(err, 'Logo upload failed');
      });
  }

  // ---- Reading the form back into the draft -----------------------------------------------

  function readDraft() {
    const d = state.draft;
    if (state.fillingEditor) {
      // The form is still being filled from the draft (see renderEditor): the draft is the truth, the form is not yet.
      return toPayload(d);
    }
    d.Name = val('#tvsName').trim();
    d.ChannelNumber = val('#tvsChannel').trim();
    d.CallSign = val('#tvsCallSign').trim() || null;
    d.Enabled = checked('#tvsEnabled');
    d.TimeZoneId = val('#tvsTimeZone');
    d.AnchorUtc = fromLocalInputValue(val('#tvsAnchor'));
    d.PaddingByLength = val('#tvsPadding') === 'length';
    d.PaddingGridMinutes = paddingGridMinutes();
    d.AutoRecompileNightly = checked('#tvsNightly');
    d.CardText = val('#tvsCardText').trim() || null;
    d.LogoOverlay = checked('#tvsOverlayCustom') ? state.stationOverlay.get() : null;
    d.UpNextCard = checked('#tvsUpNextCustom') ? state.stationUpNext.get() : null;
    d.ExcludedTags = parseTagList(val('#tvsExcludedTags'));
    d.UseGlobalExcludedTags = checked('#tvsUseGlobalTags');
    d.ExcludedLibraryIds = checkedLibraries('#tvsStationLibraries', d.ExcludedLibraryIds);
    d.UseGlobalExcludedLibraries = checked('#tvsUseGlobalLibraries');
    d.MinRuntimeMinutes = clampTo(val('#tvsMinRuntime'), LIMITS.minRuntimeMinutes);
    d.Household.SkipFinishedDays = clampTo(val('#tvsHouseholdDays'), LIMITS.householdDays);
    d.Household.FollowProgress = checked('#tvsHouseholdFollow');
    d.Bumpers.Enabled = checked('#tvsBumpersEnabled');
    d.Bumpers.BreakMinutes = clampTo(val('#tvsBumperBreak'), LIMITS.bumperBreakMinutes);
    d.Bumpers.MaxClipMinutes = clampTo(val('#tvsBumperMax'), LIMITS.bumperMaxClipMinutes);
    d.Bumpers.PreRoll.Enabled = checked('#tvsPreRollEnabled');
    d.Bumpers.PostRoll.Enabled = checked('#tvsPostRollEnabled');
    d.Bumpers.Weather.Enabled = checked('#tvsBumperWeatherEnabled');
    d.Bumpers.Weather.Minutes = clampTo(val('#tvsBumperWeatherMinutes'), LIMITS.weatherBreakMinutes);
    d.Bumpers.Weather.Position = val('#tvsBumperWeatherPosition') || 'BeforeProgram';
    d.Mode = formMode();
    d.Pool.Order = val('#tvsPoolOrder') || 'Shuffle';
    d.Pool.AvoidSameSeriesBackToBack = checked('#tvsPoolAvoid');
    d.Pool.CooldownHours = clampTo(val('#tvsPoolCooldown'), LIMITS.cooldownHours);
    d.Pool.MarathonMin = clampTo(val('#tvsMarathonMin'), LIMITS.marathon);
    d.Pool.MarathonMax = clampInt(val('#tvsMarathonMax'), d.Pool.MarathonMin, Infinity, LIMITS.marathon.def);
    d.Slots.Filler.Order = val('#tvsFillerOrder') || 'Shuffle';
    const w = d.Weather;
    w.Units = val('#tvsWeatherUnits') || 'Imperial';
    w.Theme = val('#tvsWeatherTheme') || 'Classic';
    w.ScreenSeconds = clampTo(val('#tvsWeatherScreenSeconds'), LIMITS.weatherScreenSeconds);
    w.GuideEntryMinutes = clampTo(val('#tvsWeatherEntryMinutes'), LIMITS.weatherGuideEntryMinutes);
    w.OnTheEights = checked('#tvsWeatherEights');
    w.TwentyFourHourClock = checked('#tvsWeatherClock24');
    w.ShowTitleCards = checked('#tvsWeatherTitleCards');
    w.TitleCardSeconds = clampTo(val('#tvsWeatherTitleCardSeconds'), LIMITS.weatherTitleCardSeconds);
    w.ShowAlerts = checked('#tvsWeatherAlerts');
    w.ShowHourly = checked('#tvsWeatherHourly');
    w.ShowDaily = checked('#tvsWeatherDaily');
    w.ShowRadar = checked('#tvsWeatherRadar');
    w.RadarZoom = val('#tvsWeatherRadarZoom') || 'State';
    w.ShowForecastRadar = checked('#tvsWeatherForecastRadar');
    w.ForecastRadarHours = parseInt(val('#tvsWeatherForecastHours'), 10) || 3;
    w.ForecastRadarStepMinutes = parseInt(val('#tvsWeatherForecastStep'), 10) || 15;
    w.ShowTravelCities = checked('#tvsWeatherTravel');
    w.ShowLogo = checked('#tvsWeatherLogo');
    w.GuideTitle = val('#tvsWeatherGuideTitle').trim() || null;
    w.MusicEnabled = checked('#tvsWeatherMusic');
    w.MusicFolder = val('#tvsWeatherMusicFolder').trim() || null;
    w.MusicVolumePercent = clampTo(val('#tvsWeatherVolume'), LIMITS.weatherVolumePercent);
    w.ShowMusicCredit = checked('#tvsWeatherCredit');
    w.NormalizeMusic = checked('#tvsWeatherNormalize');
    d.WeatherSourceStationId = d.Mode === 'Weather' ? null : (val('#tvsWeatherSource') || null);
    d.Encoding = checked('#tvsEncodingEnabled') && state.stationEncoding ? state.stationEncoding.get() : null;
    return toPayload(d);
  }

  /** Deep copies the draft and strips client-only fields / nulls the server cannot bind. */
  function toPayload(d) {
    const p = JSON.parse(JSON.stringify(d, (key, value) => (key.charAt(0) === '_' ? undefined : value)));
    if (!p.Id) {
      p.Id = ZERO_GUID;
    }
    if (!p.AnchorUtc) {
      delete p.AnchorUtc; // server picks "now"
    }
    ['CreatedUtc', 'UpdatedUtc'].forEach(k => {
      if (!p[k]) {
        delete p[k];
      }
    });
    (p.Slots.Blocks || []).forEach(b => {
      if (!b.Id || b.Id === ZERO_GUID) {
        delete b.Id; // server assigns
      }
      b.DurationMinutes = parseInt(b.DurationMinutes, 10) || 0;
    });
    ((p.Weather && p.Weather.Locations) || []).forEach(l => {
      if (!l.Id || l.Id === ZERO_GUID) {
        delete l.Id; // server assigns
      }
    });
    return p;
  }

  function clientValidate(p) {
    const errors = [];
    if (!p.Name) {
      errors.push('Name is required.');
    }
    if (!p.ChannelNumber) {
      errors.push('Channel number is required.');
    }
    if (p.Mode === 'Pool' && !p.Pool.Sources.length) {
      errors.push('Add at least one content source to the pool.');
    }
    if (p.Mode === 'Lineup' && !p.Lineup.Items.length) {
      errors.push('Add at least one item to the lineup.');
    }
    if (p.Mode === 'Slots' && !p.Slots.Blocks.length && !p.Slots.Filler.Sources.length) {
      errors.push('Add at least one time block or some filler content.');
    }
    if (p.Mode === 'Weather' && !(p.Weather.Locations || []).some(weatherPlaceValid)) {
      errors.push('Add at least one place to the weather channel.');
    }
    if (p.Mode !== 'Weather' && usesWeatherPayload(p) && !weatherChannels().length) {
      errors.push('The weather block or the weather in the breaks needs a weather channel: create one first (New station, Weather channel), then pick it in the Weather section.');
    }
    if (p.Mode === 'Pool' || p.Mode === 'Slots') {
      p.Slots.Blocks.forEach((b, i) => {
        const label = blockLabel(b, i);
        if (!b.Days || !b.Days.length) {
          errors.push(label + ' has no days selected.');
        }
        if (parseHm(b.StartLocal) === null) {
          errors.push(label + ' has an invalid start time.');
        }
        if (!(b.DurationMinutes > 0)) {
          errors.push(label + ' needs a duration greater than 0 minutes.');
        }
        if (b.Kind !== 'Weather' && (!b.Sources || !b.Sources.length)) {
          errors.push(label + ' has no content.');
        }
        if (b.RepeatEveryMinutes && b.RepeatEveryMinutes < 5) {
          errors.push(label + ': repeat every 5 minutes or more, or 0 for once.');
        }
      });
    }
    return errors;
  }

  // ---- Save / recompile / preview ---------------------------------------------------------

  function saveStation(refreshGuideAfter) {
    const payload = readDraft();
    const errors = clientValidate(payload);
    const box = $('#tvsEditorErrors');
    if (errors.length) {
      if (state.editorStep !== 'all') {
        showStep(stepForErrors(errors));
      }
      renderErrorBox(box, errors);
      return;
    }
    renderErrorBox(box, null);
    loading(true);
    const request = payload.Id === ZERO_GUID
      ? api('POST', 'Stations', payload)
      : api('PUT', 'Stations/' + payload.Id, payload);

    request.then(saved => {
      const name = (saved && saved.Name) || payload.Name;
      let after = Promise.resolve();
      if (state.pendingLogo && saved && saved.Id) {
        const logo = state.pendingLogo;
        state.pendingLogo = null;
        after = uploadLogoTo(saved.Id, logo, 'logo.png').catch(err => alertErrors(err, 'Station saved, but the logo could not be uploaded'));
      }
      if (refreshGuideAfter) {
        after = apiNoBody('POST', 'Guide/Refresh')
          .then(() => toast('Saved “' + name + '” and requested a guide refresh.'))
          .catch(err => alertErrors(err, 'Station saved, but the guide refresh failed'));
      } else {
        toast('Saved “' + name + '”.');
      }
      return after.then(() => {
        showView('list');
        return loadStations();
      });
    }).catch(showErrorsIn(box)).then(() => loading(false));
  }

  function recompileStation() {
    if (isNewDraft()) {
      return;
    }
    const id = state.draft.Id;
    withBusy('Refresh content failed', () => api('POST', 'Stations/' + id + '/Recompile').then(result => {
      if (state.detail) {
        state.detail.Compiled = result;
      }
      if (result && result.Revision) {
        state.draft.Revision = result.Revision;
      }
      renderExcluded();
      const excluded = result && result.Excluded ? result.Excluded.length : 0;
      const changes = describeChanges(result && result.Changes);
      toast('Refreshed: ' + (result ? result.ItemCount : 0) + ' items' + (changes ? ' (' + changes + ')' : '') + ', ' + excluded + ' excluded.' +
        (result && result.ContentChanged ? ' Content changed – revision ' + result.Revision + '.' : ' Content unchanged.'));
    }));
  }

  function renderExcluded() {
    const list = clear($('#tvsExcludedList'));
    const info = $('#tvsExcludedInfo');
    const compiled = state.detail && state.detail.Compiled;
    if (isNewDraft()) {
      info.textContent = 'The station has not been scanned yet. Save it to see which items (if any) are skipped.';
      return;
    }
    if (!compiled) {
      info.textContent = 'No content scanned yet. Save the station, or press Refresh content.';
      return;
    }
    const excluded = compiled.Excluded || [];
    if (!excluded.length) {
      info.textContent = 'All ' + compiled.ItemCount + ' items compiled successfully (revision ' + compiled.Revision + ', ' + fmtDateTime(compiled.CompiledUtc) + ').';
      return;
    }
    info.textContent = excluded.length + ' item' + (excluded.length === 1 ? ' is' : 's are') +
      ' skipped. Refresh metadata for these items in Jellyfin (or fix their files) and recompile; until then they never air. Compiled ' + fmtDateTime(compiled.CompiledUtc) + '.';
    excluded.forEach(x => {
      list.appendChild(el('div', { className: 'listItem' }, [
        el('span', { className: 'material-icons listItemIcon warning', 'aria-hidden': 'true' }),
        el('div', { className: 'listItemBody two-line' }, [
          el('div', { className: 'listItemBodyText', text: x.Name || x.ItemId }),
          el('div', { className: 'listItemBodyText secondary', text: EXCLUSION_TEXT[x.Reason] || x.Reason })
        ])
      ]));
    });
  }

  function loadContent() {
    const payload = readDraft();
    const container = $('#tvsContent');
    clear(container).appendChild(el('div', { className: 'tvs-info', text: 'Expanding sources…' }));
    api('POST', 'Schedule/PreviewItems', payload, { limit: 5000 }).then(res => {
      state.content = res;
      renderContent();
    }).catch(err => {
      readErrors(err).then(messages => renderWarnList(clear(container), 'Could not load content: ', messages));
    });
  }

  function isExcluded(id) {
    return state.draft.ExcludedItemIds.indexOf(id) >= 0;
  }

  function setExcluded(id, excluded) {
    const list = state.draft.ExcludedItemIds;
    const idx = list.indexOf(id);
    if (excluded && idx < 0) {
      list.push(id);
    } else if (!excluded && idx >= 0) {
      list.splice(idx, 1);
    }
  }

  function renderContent() {
    const container = $('#tvsContent');
    const summary = $('#tvsContentSummary');
    const res = state.content;
    if (!res) {
      return;
    }
    clear(container);
    const q = (val('#tvsContentFilter') || '').trim().toLowerCase();
    const rows = res.Items.filter(r => {
      if (!q) {
        return true;
      }
      const hay = [r.Title, r.EpisodeTitle, r.Rating, r.Source, String(r.Year || ''), (r.Genres || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    const excludedNow = res.Items.filter(r => isExcluded(r.ItemId)).length;
    const sources = Object.keys(res.BySource || {}).map(k => k + ' ' + res.BySource[k]).join(' · ');
    summary.textContent = plural(res.Total, 'item') + ' · ' + res.UniqueHours + ' h of unique content'
      + (res.CycleHours !== null && res.CycleHours !== undefined ? ' · ' + res.CycleHours + ' h per cycle' : '')
      + (excludedNow ? ' · ' + excludedNow + ' excluded' : '') + (sources ? ' · ' + sources : '')
      + (res.Total > res.Items.length ? ' · showing first ' + res.Items.length : '');
    if (!rows.length) {
      container.appendChild(el('div', { className: 'tvs-info', text: res.Items.length ? 'No items match the filter.' : 'This station expands to no items. Check its sources and filters.' }));
      return;
    }
    const table = el('table', { className: 'tvs-table' });
    table.appendChild(tableHead(['Title', 'Year', 'Rating', 'Length', 'Genres', 'Source', '']));
    const tbody = el('tbody');
    rows.forEach(r => {
      const excluded = isExcluded(r.ItemId) || !!r.ExcludedByRule;
      const title = r.IsSeries
        ? r.Title + (r.SeasonNumber || r.EpisodeNumber ? ' S' + (r.SeasonNumber || 0) + 'E' + (r.EpisodeNumber || 0) : '') + (r.EpisodeTitle ? ' – ' + r.EpisodeTitle : '')
        : r.IsMusic ? r.Title + (r.EpisodeTitle ? ' – ' + r.EpisodeTitle : '') : r.Title;
      const btn = r.IsMusic
        ? el('span', { className: 'tvs-secondary', text: 'music' })
        : r.ExcludedByRule
        ? el('span', Object.assign({ className: 'tvs-secondary' }, RULE_TEXT[r.Source] || { text: 'by rule' }))
        : el('button', { type: 'button', text: excluded ? 'Include' : 'Exclude', onClick: () => {
          setExcluded(r.ItemId, !excluded);
          renderContent();
        } });
      const titleCell = el('td', { text: title });
      const aired = airedText(r);
      if (aired) {
        titleCell.appendChild(el('div', { className: 'tvs-secondary', text: aired }));
      }
      tbody.appendChild(el('tr', { className: excluded ? 'excluded' : '' }, [
        titleCell,
        el('td', { className: 'nowrap', text: r.Year || '' }),
        el('td', { className: 'nowrap', text: r.Rating || '' }),
        el('td', { className: 'nowrap', text: r.Minutes + ' min' }),
        el('td', { text: (r.Genres || []).slice(0, 3).join(', ') }),
        el('td', { className: 'nowrap', text: r.Source }),
        el('td', { className: 'actions nowrap' }, btn)
      ]));
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function previewSchedule(hours) {
    const payload = readDraft();
    const container = $('#tvsPreview');
    clear(container).appendChild(el('div', { className: 'tvs-info', text: 'Building preview…' }));
    api('POST', 'Schedule/Preview', payload, { hours: hours }).then(entries => {
      renderSchedule(container, Array.isArray(entries) ? entries : [], hours);
    }).catch(err => {
      readErrors(err).then(messages => renderWarnList(clear(container), 'Preview failed: ', messages));
    });
  }

  /** opts.markNow = false leaves out the "On air" row highlight, for a station that does not exist yet. */
  function renderSchedule(container, entries, hours, opts) {
    const markNow = !opts || opts.markNow !== false;
    clear(container);
    if (!entries.length) {
      container.appendChild(el('div', { className: 'tvs-info', text: 'Nothing is scheduled in the next ' + hours + ' hours. Check that the station has content.' }));
      return;
    }
    const now = Date.now();
    const table = el('table', { className: 'tvs-table' });
    table.appendChild(tableHead(['Start', 'End', 'Length', 'Program', 'Source']));
    const tbody = el('tbody');
    let lastDay = null;
    let programs = 0;
    let slates = 0;
    entries.forEach(e => {
      const start = new Date(e.StartUtc);
      const end = new Date(e.EndUtc);
      const dayKey = start.toDateString();
      if (dayKey !== lastDay) {
        lastDay = dayKey;
        tbody.appendChild(el('tr', { className: 'dayhead' }, el('td', { colspan: 5, text: fmtDayHeading(start) })));
      }
      const isSlate = e.Kind === 'Slate';
      const isBumper = e.Kind === 'Bumper';
      if (isSlate) {
        slates++;
      } else if (!isBumper) {
        programs++;
      }
      const classes = [];
      if (isSlate) {
        classes.push('slate');
      }
      if (isBumper) {
        classes.push('bumper');
      }
      if (markNow && start.getTime() <= now && now < end.getTime()) {
        classes.push('now');
      }
      const programCell = el('td', null, el('span', { text: e.GuideTitle || entryTitle(e) }));
      if (e.IsTruncated) {
        programCell.appendChild(badge('cut off', 'warn'));
      }
      if (e.Kind === 'Program' && !e.AirCount) {
        programCell.appendChild(badge('New', 'on', 'Has not aired on this station yet: the guide marks it new rather than a repeat'));
      }
      if (e.GuideTitle) {
        programCell.appendChild(el('div', { className: 'tvs-secondary', text: entryTitle(e) }));
      }
      const aired = airedText(e);
      const why = [e.Why || '', aired ? aired + (e.ItemLastAiredUtc && e.IsSeries ? ' · this episode ' + fmtAgo(e.ItemLastAiredUtc) : '') : ''].filter(Boolean).join(' · ');
      if (why) {
        programCell.appendChild(el('div', { className: 'tvs-secondary', text: why }));
      }
      if (classes.indexOf('now') >= 0) {
        programCell.appendChild(badge('On air', 'live'));
      }
      tbody.appendChild(el('tr', { className: classes.join(' ') }, [
        el('td', { className: 'nowrap', text: fmtTime(start) }),
        el('td', { className: 'nowrap', text: fmtTime(end) }),
        el('td', { className: 'nowrap', text: fmtDur((end - start) / 1000) }),
        programCell,
        el('td', { className: 'tvs-secondary', text: e.SourceLabel || '' })
      ]));
    });
    table.appendChild(tbody);
    container.appendChild(el('div', { className: 'tvs-info', text: plural(programs, 'program') + (slates ? ', ' + plural(slates, 'station break') : '') + ' in the next ' + hours + ' hours.' }));
    container.appendChild(table);
  }

  // ------------------------------------------------------------------------------------------
  // Slots: blocks
  // ------------------------------------------------------------------------------------------

  function newBlock() {
    return {
      _key: 'b' + (++state.blockSeq),
      Name: '',
      Days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      StartLocal: '20:00',
      DurationMinutes: 60,
      Sources: [],
      Order: 'Sequential',
      Overflow: 'FillerRemainder',
      RemainderMayOverrun: true,
      MaxStartDelayMinutes: 30,
      Kind: 'Content',
      RepeatEveryMinutes: 0,
      RepeatUntilLocal: '',
      Recurrence: 'Weekly',
      IntervalWeeks: 2,
      RecurrenceStart: '',
      WeeksOfMonth: [],
      Dates: []
    };
  }

  /** Clamps the recurrence fields of a block or template in place. */
  function normalizeRecurrence(b) {
    b.Recurrence = RECURRENCES.indexOf(b.Recurrence) >= 0 ? b.Recurrence : 'Weekly';
    b.IntervalWeeks = clampTo(b.IntervalWeeks, LIMITS.blockIntervalWeeks);
    b.RecurrenceStart = isIsoDate(b.RecurrenceStart) ? b.RecurrenceStart : '';
    b.WeeksOfMonth = (Array.isArray(b.WeeksOfMonth) ? b.WeeksOfMonth : []).map(w => parseInt(w, 10)).filter(w => w >= 1 && w <= 5).filter((w, i, a) => a.indexOf(w) === i).sort();
    b.Dates = (Array.isArray(b.Dates) ? b.Dates : []).filter(isIsoDate).filter((d, i, a) => a.indexOf(d) === i).sort();
    return b;
  }

  function isIsoDate(text) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(text || '')) && !isNaN(new Date(text + 'T00:00:00').getTime());
  }

  /** "Nov 14, 2026" from "2026-11-14", read as a plain calendar date. */
  function fmtIsoDate(iso) {
    const date = parseIsoDate(iso);
    return date ? date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : iso || '';
  }

  /** “Name” in quotes, or "Block 3" for an unnamed block, for messages about it. */
  function blockLabel(b, index) {
    return b.Name ? '“' + b.Name + '”' : 'Block ' + (index + 1);
  }

  function todayIso() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** The repeat rule of a block in a few words, or '' for plain weekly. */
  function recurrenceText(b) {
    switch (b.Recurrence) {
      case 'EveryNWeeks':
        return b.IntervalWeeks === 1 ? '' : 'every ' + b.IntervalWeeks + ' weeks';
      case 'WeeksOfMonth':
        return (b.WeeksOfMonth || []).length ? (b.WeeksOfMonth || []).map(w => WEEK_LABELS[w] || w).join(', ') + ' week of the month' : 'no weeks chosen';
      case 'Dates': {
        const dates = b.Dates || [];
        if (!dates.length) {
          return 'no dates';
        }
        return dates.length <= 3 ? dates.map(fmtIsoDate).join(', ') : dates.length + ' dates, ' + fmtIsoDate(dates[0]) + ' to ' + fmtIsoDate(dates[dates.length - 1]);
      }
      default:
        return '';
    }
  }

  function blockSummary(b) {
    const days = DAYS.filter(d => (b.Days || []).indexOf(d) >= 0);
    let dayText;
    if (b.Recurrence === 'Dates') {
      dayText = recurrenceText(b);
    } else if (days.length === 7) {
      dayText = 'Every day';
    } else if (days.length === 5 && days.indexOf('Saturday') < 0 && days.indexOf('Sunday') < 0) {
      dayText = 'Weekdays';
    } else if (days.length === 2 && days.indexOf('Saturday') >= 0 && days.indexOf('Sunday') >= 0) {
      dayText = 'Weekends';
    } else if (!days.length) {
      dayText = 'No days';
    } else {
      dayText = days.map(d => DAY_SHORT[d]).join(', ');
    }
    if (b.Recurrence !== 'Dates' && recurrenceText(b)) {
      dayText += ', ' + recurrenceText(b);
    }
    const startMin = parseHm(b.StartLocal);
    const dur = parseInt(b.DurationMinutes, 10) || 0;
    let timeText = b.StartLocal || '??:??';
    if (startMin !== null && dur > 0) {
      const endMin = (startMin + dur) % 1440;
      timeText += '–' + pad2(Math.floor(endMin / 60)) + ':' + pad2(endMin % 60) + (startMin + dur >= 1440 ? ' (+1d)' : '');
    }
    if (b.RepeatEveryMinutes > 0) {
      timeText += ', every ' + fmtDur(b.RepeatEveryMinutes * 60) + ' until ' + (b.RepeatUntilLocal || 'midnight');
    }
    const sources = (b.Sources || []).length;
    const what = b.Kind === 'Weather' ? 'local weather' : plural(sources, 'source');
    return dayText + ' · ' + timeText + ' · ' + fmtDur(dur * 60) + ' · ' + what;
  }

  /** Start minutes of a block on a day it occurs: its start, then every repeat until its limit or midnight. */
  function blockStarts(b) {
    const start = parseHm(b.StartLocal);
    if (start === null) {
      return [];
    }
    const starts = [start];
    const every = parseInt(b.RepeatEveryMinutes, 10) || 0;
    if (every >= 5) {
      const until = parseHm(b.RepeatUntilLocal);
      const limit = until !== null && until > start ? until : 1440;
      for (let t = start + every; t <= limit && t < 1440; t += every) {
        starts.push(t);
      }
    }
    return starts;
  }

  function renderBlocks() {
    const wrap = clear($('#tvsBlocks'));
    const blocks = state.draft.Slots.Blocks;
    show($('#tvsBlocksEmpty'), blocks.length === 0);
    show($('#tvsBtnSaveLayout'), blocks.length > 0);
    blocks.forEach((b, i) => wrap.appendChild(blockCard(b, i)));
    renderBlockWarnings();
    renderWeekGrid();
  }

  // ---- Week grid: paint blocks onto seven days ----------------------------------------------

  const GRID_ROW_PX = 12; // one 30-minute row
  const GRID_ROWS = 48;
  const BLOCK_COLORS = ['#2f80ed', '#eb5757', '#27ae60', '#f2994a', '#9b51e0', '#1abc9c', '#e84393', '#c0a000'];

  /** Days a Dates-recurrence block falls on, for drawing. */
  function blockDays(b) {
    if (b.Recurrence !== 'Dates') {
      return b.Days || [];
    }
    return (b.Dates || []).map(d => {
      const date = parseIsoDate(d);
      return date ? DAYS[(date.getDay() + 6) % 7] : null;
    }).filter((d, i, a) => d && a.indexOf(d) === i);
  }

  function renderWeekGrid() {
    const host = $('#tvsWeekGrid');
    if (!host || !state.draft) {
      return;
    }
    clear(host);
    const blocks = state.draft.Slots.Blocks;
    const grid = el('div', { className: 'tvs-week-grid' });
    grid.appendChild(el('div', { className: 'tvs-week-corner' }));
    DAYS.forEach(d => grid.appendChild(el('div', { className: 'tvs-week-day', text: DAY_SHORT[d] })));
    const times = el('div', { className: 'tvs-week-times' });
    for (let h = 0; h < 24; h += 2) {
      times.appendChild(el('div', { className: 'tvs-week-time', style: { top: (h * 2 * GRID_ROW_PX) + 'px' }, text: pad2(h) + ':00' }));
    }
    grid.appendChild(times);
    const cols = DAYS.map((d, di) => {
      const col = el('div', { className: 'tvs-week-col', 'data-day': String(di), style: { height: (GRID_ROWS * GRID_ROW_PX) + 'px' }, title: DAYS[di] });
      for (let r = 2; r < GRID_ROWS; r += 2) {
        col.appendChild(el('div', { className: 'tvs-week-hour' + (r % 12 === 0 ? ' major' : ''), style: { top: (r * GRID_ROW_PX) + 'px' } }));
      }
      grid.appendChild(col);
      return col;
    });

    blocks.forEach((b, bi) => {
      const start = parseHm(b.StartLocal);
      const dur = parseInt(b.DurationMinutes, 10) || 0;
      if (start === null || dur <= 0) {
        return;
      }
      blockDays(b).forEach(day => {
        const di = DAYS.indexOf(day);
        if (di < 0) {
          return;
        }
        blockStarts(b).forEach(s => {
          placeBlockRect(cols[di], s, Math.min(dur, 1440 - s), b, bi, false);
          if (s + dur > 1440) {
            placeBlockRect(cols[(di + 1) % 7], 0, Math.min(s + dur - 1440, 1440), b, bi, true);
          }
        });
      });
    });

    host.appendChild(grid);
    wireWeekPainting(grid, cols);
  }

  function placeBlockRect(col, startMin, durMin, b, bi, continuation) {
    const color = BLOCK_COLORS[bi % BLOCK_COLORS.length];
    const top = startMin / 30 * GRID_ROW_PX;
    const height = Math.max(GRID_ROW_PX, durMin / 30 * GRID_ROW_PX) - 1;
    const rect = el('div', {
      className: 'tvs-week-block' + (b.Recurrence !== 'Weekly' ? ' sometimes' : '') + (continuation ? ' cont' : ''),
      style: { top: top + 'px', height: height + 'px', background: color + '66', borderLeftColor: color },
      title: (b.Name || 'Untitled block') + '\n' + blockSummary(b),
      text: height >= 20 ? (b.Name || 'Untitled block') : ''
    });
    rect.addEventListener('click', ev => {
      ev.stopPropagation();
      openBlockCard(bi);
    });
    col.appendChild(rect);
  }

  /** Expands a block's card and scrolls it into view. */
  function openBlockCard(index) {
    const b = state.draft.Slots.Blocks[index];
    if (!b) {
      return;
    }
    state.expandedBlocks[b._key] = true;
    renderBlocks();
    const card = $('#tvsBlocks').children[index];
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function wireWeekPainting(grid, cols) {
    let paint = null;
    const rowAt = (col, clientY) => {
      const top = col.getBoundingClientRect().top;
      return Math.min(GRID_ROWS - 1, Math.max(0, Math.floor((clientY - top) / GRID_ROW_PX)));
    };
    const colAt = clientX => {
      let best = 0;
      cols.forEach((c, i) => {
        const r = c.getBoundingClientRect();
        if (clientX >= r.left) {
          best = i;
        }
      });
      return best;
    };
    const updateSelection = () => {
      const c0 = Math.min(paint.c0, paint.c1);
      const c1 = Math.max(paint.c0, paint.c1);
      const r0 = Math.min(paint.r0, paint.r1);
      const r1 = Math.max(paint.r0, paint.r1);
      const g = grid.getBoundingClientRect();
      const a = cols[c0].getBoundingClientRect();
      const z = cols[c1].getBoundingClientRect();
      Object.assign(paint.sel.style, {
        left: (a.left - g.left) + 'px',
        width: (z.right - a.left) + 'px',
        top: (a.top - g.top + r0 * GRID_ROW_PX) + 'px',
        height: ((r1 - r0 + 1) * GRID_ROW_PX) + 'px'
      });
    };
    grid.addEventListener('pointerdown', ev => {
      const col = ev.target.closest ? ev.target.closest('.tvs-week-col') : null;
      if (!col || (ev.target.closest && ev.target.closest('.tvs-week-block')) || ev.button) {
        return;
      }
      const c = parseInt(col.getAttribute('data-day'), 10);
      const r = rowAt(col, ev.clientY);
      paint = { c0: c, r0: r, c1: c, r1: r, moved: false, sel: el('div', { className: 'tvs-week-select' }) };
      grid.appendChild(paint.sel);
      if (grid.setPointerCapture && ev.pointerId !== undefined) {
        try { grid.setPointerCapture(ev.pointerId); } catch (e) { /* not a pointer event */ }
      }
      updateSelection();
      ev.preventDefault();
    });
    grid.addEventListener('pointermove', ev => {
      if (!paint) {
        return;
      }
      const c = colAt(ev.clientX);
      const r = rowAt(cols[c], ev.clientY);
      if (c !== paint.c1 || r !== paint.r1) {
        paint.moved = true;
      }
      paint.c1 = c;
      paint.r1 = r;
      updateSelection();
    });
    const finish = () => {
      if (!paint) {
        return;
      }
      const p = paint;
      paint = null;
      p.sel.remove();
      addBlockFromPaint(p);
    };
    grid.addEventListener('pointerup', finish);
    grid.addEventListener('pointercancel', () => {
      if (paint) {
        paint.sel.remove();
        paint = null;
      }
    });
  }

  /** A painted range becomes a block: a plain click gives one hour, a drag gives the rows and days covered. */
  function addBlockFromPaint(p) {
    const c0 = Math.min(p.c0, p.c1);
    const c1 = Math.max(p.c0, p.c1);
    const r0 = Math.min(p.r0, p.r1);
    let rows = Math.abs(p.r1 - p.r0) + 1;
    if (!p.moved) {
      rows = Math.min(2, GRID_ROWS - r0);
    }
    newBlockFromSelectedTemplate().then(block => {
      block.Days = DAYS.slice(c0, c1 + 1);
      block.StartLocal = pad2(Math.floor(r0 / 2)) + ':' + (r0 % 2 ? '30' : '00');
      block.DurationMinutes = rows * 30;
      if (block.Recurrence === 'Dates') {
        block.Recurrence = 'Weekly';
      }
      addExpandedBlock(block);
      openBlockCard(state.draft.Slots.Blocks.length - 1);
    });
  }

  /** What the Add block dropdown points at: a saved template or starter block, a week layout, or nothing (a blank block). */
  function selectedBlockSource() {
    const value = val('#tvsBlockTemplateSelect') || '';
    if (value.indexOf('layout:') === 0) {
      const layout = state.weekLayouts.find(l => l.Id === value.slice(7));
      return layout ? { layout: layout } : {};
    }
    const template = state.blockTemplates.concat(availableStarterBlocks()).find(t => t.Id === value);
    return template ? { template: template } : {};
  }

  /**
   * A new block from the template picked in the Add block dropdown, or a blank one (a week layout is not one block,
   * so painting with one picked gives a blank block). A template with sources goes through the server, which
   * matches by name any source whose id is unknown here (a template imported from another server, or a library that
   * was removed and added again) and drops the rest; what happened is said in a toast.
   */
  function newBlockFromSelectedTemplate() {
    const picked = selectedBlockSource();
    const t = picked.template;
    if (!t) {
      return Promise.resolve(newBlock());
    }
    if (!(t.Sources || []).length) {
      return Promise.resolve(blockFromTemplate(t));
    }
    return api('POST', 'BlockTemplates/' + t.Id + '/Apply').then(res => {
      const notes = matchNotes(res);
      if (notes) {
        toast('Template “' + t.Name + '”: ' + notes + '.');
      }
      return blockFromTemplate(res && res.Block ? res.Block : t);
    }).catch(err => {
      alertErrors(err, 'Could not read the template');
      return blockFromTemplate(t);
    });
  }

  /** "2 sources matched by name, 1 not found here and dropped", or an empty string when every id was known. */
  function matchNotes(res) {
    const resolved = (res && res.Resolved) || [];
    const unmatched = (res && res.Unmatched) || [];
    const parts = [];
    if (resolved.length) { parts.push(plural(resolved.length, 'source') + ' matched by name'); }
    if (unmatched.length) { parts.push(unmatched.length + ' not found here and dropped'); }
    return parts.join(', ');
  }

  /** Adds every block of a week layout to the draft, the sources matched by name on the server like a template's. */
  function addWeekLayout(layout) {
    withBusy('Could not add the week layout', () => api('POST', 'WeekLayouts/' + layout.Id + '/Apply').then(res => {
      const blocks = ((res && res.Blocks) || []).map(blockFromTemplate);
      blocks.forEach(b => state.draft.Slots.Blocks.push(b));
      setVal('#tvsBlockTemplateSelect', '');
      renderBlocks();
      const empty = blocks.some(b => b.Kind !== 'Weather' && !(b.Sources || []).length);
      const notes = matchNotes(res);
      toast(plural(blocks.length, 'block') + ' added from “' + layout.Name + '”' + (notes ? ' (' + notes + ')' : '') + (empty ? '. Add the shows and movies to each.' : '.'));
    }));
  }

  /** Appends a block to the draft with its card open, and resets the template dropdown. */
  function addExpandedBlock(block) {
    state.draft.Slots.Blocks.push(block);
    state.expandedBlocks[block._key] = true;
    setVal('#tvsBlockTemplateSelect', '');
    renderBlocks();
  }

  function blockCard(b, index) {
    const open = !!state.expandedBlocks[b._key];
    const card = el('div', { className: 'tvs-card' + (open ? ' open' : '') });
    const head = blockCardHead(b, index);
    card.appendChild(head.node);
    if (!open) {
      return card;
    }

    const refreshHead = () => {
      head.titleBox.firstChild.textContent = b.Name || 'Untitled block';
      head.titleBox.lastChild.textContent = blockSummary(b);
      renderBlockWarnings();
      renderWeekGrid();
    };
    const p = 'tvsBlk' + index + '_';
    const body = el('div', { className: 'tvs-card-body' });
    body.innerHTML = blockCardBodyHtml(p);
    const q = id => body.querySelector('#' + p + id);
    wireBlockFields(body, b, q, refreshHead);
    wireBlockRecurrence(body, b, q, refreshHead);
    sourcesPicker(body.querySelector('.tvs-block-picker'), () => b.Sources, {
      onAdd: source => { b.Sources.push(source); refreshHead(); },
      onRemove: i => { b.Sources.splice(i, 1); refreshHead(); }
    });

    card.appendChild(body);
    return card;
  }

  /** The always-visible head of a block card: name and summary (click to expand), move, save as template, remove. */
  function blockCardHead(b, index) {
    const titleBox = el('div', { className: 'title' }, [
      el('div', { className: 'name tvs-ellipsis', text: b.Name || 'Untitled block' }),
      el('div', { className: 'tvs-secondary tvs-ellipsis', text: blockSummary(b) })
    ]);
    const node = el('div', { className: 'tvs-card-head' }, [
      el('span', { className: 'material-icons expand_more', 'aria-hidden': 'true' }),
      titleBox
    ]);
    node.addEventListener('click', () => {
      state.expandedBlocks[b._key] = !state.expandedBlocks[b._key];
      renderBlocks();
    });
    // The buttons sit inside the clickable head, so their clicks must not also toggle the card.
    const stop = fn => ev => {
      ev.stopPropagation();
      fn();
    };
    const buttons = reorderButtons(state.draft.Slots.Blocks, index, renderBlocks, {
      wrap: stop,
      removeTitle: 'Remove block',
      onRemove: () => { delete state.expandedBlocks[b._key]; }
    });
    appendChildren(node, [
      buttons.up,
      buttons.down,
      iconButton('bookmark', 'Save as template, with or without its sources', stop(() => openBlockSaveForm(b))),
      buttons.remove
    ]);
    return { node: node, titleBox: titleBox };
  }

  /** The form inside an open block card; every id starts with the card's prefix `p`. */
  function blockCardBodyHtml(p) {
    return '<div class="tvs-grid2">' +
        inputHtml(p + 'name', 'Block name', 'text', {}, 'Shown as the source label in the guide preview; for a weather block, its guide title (empty = the Weather section\'s guide title).') +
        selectHtml(p + 'kind', 'What plays', [['Content', 'Programs from the sources below'], ['Weather', 'Local weather – the station\'s weather screens']], 'A weather block shows a weather channel\'s places, look and music; pick the channel in the Weather section, which appears while such a block exists.') +
        inputHtml(p + 'start', 'Start time (station local)', 'time', { step: 60 }) +
        inputHtml(p + 'dur', 'Duration (minutes)', 'number', { min: 1, max: 1440, step: 1 }) +
        inputHtml(p + 'every', 'Repeat every (minutes; 0 = once)', 'number', { min: 0, max: 1440, step: 5 }, 'Each repeat has the full duration. "Local weather at the top of the hour" is a 5-minute weather block at 06:00 repeating every 60 minutes until 23:00.') +
        inputHtml(p + 'until', 'Repeat until (station local; empty = midnight)', 'time', { step: 60 }) +
        inputHtml(p + 'delay', 'Start up to this many minutes late so the previous program can finish', 'number', { min: 0, max: 240, step: 5 }, '0 = start on time and cut the program. When the block starts late it keeps its full duration, unless another block follows.') +
      '</div>' +
      '<label class="emby-checkbox-label tvs-block-overrun"><input type="checkbox" id="' + p + 'waitall"><span>Always let the previous program finish, however long it has left (the minutes above are ignored; the block still never pushes into the next block)</span></label>' +
      '<div class="tvs-grid2" data-kind="Content">' +
        selectHtml(p + 'order', 'Play order', [['Sequential', 'Sequential – continue where the last occurrence left off'], ['Shuffle', 'Shuffle – re-rolled every occurrence'], ['ShuffleEpisodesInOrder', 'Shuffle shows, episodes in order – re-rolled every occurrence']]) +
        selectHtml(p + 'overflow', 'When the next item does not fit', [['FillerRemainder', 'Hand the remainder to ' + betweenBlocksName()], ['TruncateLast', 'Play it anyway and cut it off at the block end']]) +
      '</div>' +
      '<div class="tvs-grid2" data-kind="Content">' +
        inputHtml(p + 'guide', 'Guide title (optional)', 'text', { maxlength: 120 }, 'Shown in the Jellyfin guide as the title of every program in the block, e.g. "Saturday Morning Cartoons"; the program\'s own title moves to the episode line. Empty = each program under its own title. Changing it redraws the guide without reshuffling the station.') +
      '</div>' +
      '<label class="emby-checkbox-label tvs-block-overrun" data-kind="Content"><input type="checkbox" id="' + p + 'overrun"><span>When ' + betweenBlocksName() + ' takes the remainder, let its last program finish past the block end instead of cutting it (unless another block starts right then)</span></label>' +
      '<div class="tvs-grid2">' +
        selectHtml(p + 'rec', 'Repeats', [['Weekly', 'Every week'], ['EveryNWeeks', 'Every N weeks'], ['WeeksOfMonth', 'Certain weeks of the month'], ['Dates', 'Only on specific dates']], 'Weeks run Monday to Sunday, so a Saturday-Sunday weekend stays together. An earlier block in the list wins when two blocks coincide.') +
      '</div>' +
      '<div class="tvs-grid2" data-rec="EveryNWeeks">' +
        inputHtml(p + 'interval', 'Every N weeks', 'number', { min: 1, max: 52, step: 1 }) +
        inputHtml(p + 'recstart', 'In the week of', 'date', {}, 'Any date in a week the block occurs; the pattern repeats both ways from it.') +
      '</div>' +
      '<div data-rec="WeeksOfMonth">' +
        '<div class="tvs-days-label">Weeks of the month (a week belongs to the month of its Monday)</div>' +
        '<div class="tvs-days">' +
          [1, 2, 3, 4, 5].map(w => '<label class="tvs-day"><input type="checkbox" data-week="' + w + '"><span>' + WEEK_LABELS[w] + '</span></label>').join('') +
        '</div>' +
      '</div>' +
      '<div data-rec="Dates">' +
        '<div class="tvs-grid2">' +
          inputHtml(p + 'date', 'Add a date', 'date', {}, 'The block runs at the start time on each listed date. The day picker is ignored.') +
          '<div class="inputContainer"><button is="emby-button" type="button" id="' + p + 'addDate" class="raised emby-button"><span>Add date</span></button></div>' +
        '</div>' +
        '<div class="tvs-chips" id="' + p + 'dates"></div>' +
      '</div>' +
      '<div data-rec-days>' +
        '<div class="tvs-days-label">Days</div>' +
        '<div class="tvs-days">' +
          DAYS.map(d => '<label class="tvs-day"><input type="checkbox" data-day="' + d + '"><span>' + DAY_SHORT[d] + '</span></label>').join('') +
        '</div>' +
      '</div>' +
      '<div data-kind="Content">' +
        '<div class="tvs-days-label">Content</div>' +
        '<div class="tvs-block-picker"></div>' +
      '</div>';
  }

  /** Name, kind, times, play order and the other plain fields of a block card. */
  function wireBlockFields(body, b, q, refreshHead) {
    q('name').value = b.Name || '';
    q('start').value = b.StartLocal || '';
    q('dur').value = b.DurationMinutes;
    q('kind').value = b.Kind === 'Weather' ? 'Weather' : 'Content';
    q('every').value = b.RepeatEveryMinutes || 0;
    q('until').value = b.RepeatUntilLocal || '';
    q('order').value = b.Order || 'Sequential';
    q('overflow').value = b.Overflow || 'FillerRemainder';
    q('overrun').checked = !!b.RemainderMayOverrun;
    q('delay').value = b.MaxStartDelayMinutes || 0;
    q('waitall').checked = !!b.AlwaysLetPreviousFinish;
    q('delay').disabled = !!b.AlwaysLetPreviousFinish;
    const showKindPanels = () => $all('[data-kind]', body).forEach(panel => show(panel, panel.getAttribute('data-kind') === (b.Kind || 'Content')));
    showKindPanels();
    q('kind').addEventListener('change', () => {
      b.Kind = q('kind').value === 'Weather' ? 'Weather' : 'Content';
      showKindPanels();
      refreshHead();
      updateWeatherPanel();
    });
    q('every').addEventListener('input', () => { b.RepeatEveryMinutes = clampTo(q('every').value, LIMITS.blockRepeatEveryMinutes); refreshHead(); });
    q('until').addEventListener('change', () => { b.RepeatUntilLocal = parseHm(q('until').value) === null ? '' : q('until').value; refreshHead(); });
    q('name').addEventListener('input', () => { b.Name = q('name').value; refreshHead(); });
    q('guide').value = b.GuideTitle || '';
    q('guide').addEventListener('input', () => { b.GuideTitle = q('guide').value; });
    q('start').addEventListener('change', () => { b.StartLocal = q('start').value; refreshHead(); });
    q('dur').addEventListener('input', () => { b.DurationMinutes = parseInt(q('dur').value, 10) || 0; refreshHead(); });
    q('order').addEventListener('change', () => { b.Order = q('order').value; });
    q('overflow').addEventListener('change', () => { b.Overflow = q('overflow').value; });
    q('overrun').addEventListener('change', () => { b.RemainderMayOverrun = q('overrun').checked; });
    q('delay').addEventListener('input', () => { b.MaxStartDelayMinutes = clampTo(q('delay').value, LIMITS.blockStartDelayMinutes); });
    q('waitall').addEventListener('change', () => { b.AlwaysLetPreviousFinish = q('waitall').checked; q('delay').disabled = b.AlwaysLetPreviousFinish; });
  }

  /** When a block occurs: the repeat rule, its interval, weeks of the month, dates and days. */
  function wireBlockRecurrence(body, b, q, refreshHead) {
    normalizeRecurrence(b);
    q('rec').value = b.Recurrence;
    q('interval').value = b.IntervalWeeks;
    q('recstart').value = b.RecurrenceStart;

    const showRecurrencePanels = () => {
      $all('[data-rec]', body).forEach(panel => show(panel, panel.getAttribute('data-rec') === b.Recurrence));
      show(body.querySelector('[data-rec-days]'), b.Recurrence !== 'Dates');
    };
    const renderDates = () => {
      const box = clear(q('dates'));
      if (!b.Dates.length) {
        box.appendChild(el('span', { className: 'tvs-secondary', text: 'No dates yet.' }));
        return;
      }
      b.Dates.forEach(d => {
        const chip = el('span', { className: 'tvs-chip' }, [el('span', { className: 'label', text: fmtIsoDate(d) })]);
        const remove = el('button', { type: 'button', title: 'Remove date', 'aria-label': 'Remove ' + fmtIsoDate(d), text: '×' });
        remove.addEventListener('click', () => {
          b.Dates = b.Dates.filter(x => x !== d);
          renderDates();
          refreshHead();
        });
        chip.appendChild(remove);
        box.appendChild(chip);
      });
    };
    showRecurrencePanels();
    renderDates();
    q('rec').addEventListener('change', () => {
      b.Recurrence = q('rec').value;
      if (b.Recurrence === 'EveryNWeeks' && !b.RecurrenceStart) {
        b.RecurrenceStart = todayIso();
        q('recstart').value = b.RecurrenceStart;
      }
      showRecurrencePanels();
      refreshHead();
    });
    // While typing, an emptied box counts as every week (1); a loaded block without a value gets the default (2).
    q('interval').addEventListener('input', () => {
      b.IntervalWeeks = clampInt(q('interval').value, LIMITS.blockIntervalWeeks.min, LIMITS.blockIntervalWeeks.max, 1);
      refreshHead();
    });
    q('recstart').addEventListener('change', () => { b.RecurrenceStart = isIsoDate(q('recstart').value) ? q('recstart').value : ''; refreshHead(); });
    const addDate = () => {
      const d = q('date').value;
      if (!isIsoDate(d)) {
        toast('Pick a date first.');
        return;
      }
      if (b.Dates.indexOf(d) < 0) {
        b.Dates = b.Dates.concat([d]).sort();
      }
      q('date').value = '';
      renderDates();
      refreshHead();
    };
    q('addDate').addEventListener('click', addDate);
    q('date').addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        addDate();
      }
    });
    wireCheckSet(body, 'data-week', [1, 2, 3, 4, 5], () => b.WeeksOfMonth, weeks => { b.WeeksOfMonth = weeks; }, refreshHead);
    wireCheckSet(body, 'data-day', DAYS, () => b.Days || [], days => { b.Days = days; }, refreshHead);
  }

  /**
   * Ticks a set of toggle checkboxes (input[attr] inside chip labels) from a list, and writes the list back in
   * `values` order whenever one changes.
   */
  function wireCheckSet(root, attr, values, getList, setList, onChange) {
    $all('input[' + attr + ']', root).forEach(cb => {
      const raw = cb.getAttribute(attr);
      const value = values.find(v => String(v) === raw);
      cb.checked = getList().indexOf(value) >= 0;
      cb.parentNode.classList.toggle('active', cb.checked);
      cb.addEventListener('change', () => {
        const selected = new Set(getList());
        if (cb.checked) {
          selected.add(value);
        } else {
          selected.delete(value);
        }
        setList(values.filter(v => selected.has(v)));
        cb.parentNode.classList.toggle('active', cb.checked);
        onChange();
      });
    });
  }

  /**
   * Up / down / remove buttons for a row of an ordered list; each change re-renders the list. `opts` may set the
   * button titles, wrap the click handlers (e.g. to stop propagation) and add an onRemove step.
   */
  function reorderButtons(list, index, rerender, opts) {
    const o = opts || {};
    const wrap = o.wrap || (fn => fn);
    const moveTo = target => wrap(() => {
      if (target >= 0 && target < list.length) {
        list.splice(target, 0, list.splice(index, 1)[0]);
        rerender();
      }
    });
    return {
      up: iconButton('arrow_upward', o.upTitle || 'Move up', moveTo(index - 1)),
      down: iconButton('arrow_downward', o.downTitle || 'Move down', moveTo(index + 1)),
      remove: iconButton('delete', o.removeTitle || 'Remove', wrap(() => {
        list.splice(index, 1);
        if (o.onRemove) {
          o.onRemove();
        }
        rerender();
      }))
    };
  }

  /** Finds blocks whose weekly occurrences overlap (wrapping across midnight and the week end). */
  function computeBlockOverlaps(blocks) {
    const WEEK = 7 * 1440;
    const occurrences = [];
    blocks.forEach((b, bi) => {
      const start = parseHm(b.StartLocal);
      const dur = parseInt(b.DurationMinutes, 10) || 0;
      if (start === null || dur <= 0) {
        return;
      }
      blockDays(b).forEach(day => {
        const di = DAYS.indexOf(day);
        if (di >= 0) {
          occurrences.push({ bi: bi, day: day, start: di * 1440 + start, end: di * 1440 + start + dur });
        }
      });
    });
    const seen = {};
    const warnings = [];
    for (let i = 0; i < occurrences.length; i++) {
      for (let j = i + 1; j < occurrences.length; j++) {
        const a = occurrences[i];
        const c = occurrences[j];
        if (a.bi === c.bi) {
          continue;
        }
        let overlap = false;
        for (let shift = -WEEK; shift <= WEEK && !overlap; shift += WEEK) {
          overlap = a.start < c.end + shift && c.start + shift < a.end;
        }
        if (!overlap) {
          continue;
        }
        const key = Math.min(a.bi, c.bi) + ':' + Math.max(a.bi, c.bi) + ':' + a.day;
        if (seen[key]) {
          continue;
        }
        seen[key] = true;
        const nameA = blocks[a.bi].Name || 'Block ' + (a.bi + 1);
        const nameC = blocks[c.bi].Name || 'Block ' + (c.bi + 1);
        const sparse = (blocks[a.bi].Recurrence || 'Weekly') !== 'Weekly' || (blocks[c.bi].Recurrence || 'Weekly') !== 'Weekly';
        warnings.push('“' + nameA + '” and “' + nameC + '” overlap on ' + a.day + (sparse ? ' when both occur' : '') + '. The earlier block in the list wins; the other is cut.');
      }
    }
    return warnings;
  }

  function renderBlockWarnings() {
    const box = clear($('#tvsBlockWarnings'));
    const blocks = state.draft.Slots.Blocks;
    const warnings = computeBlockOverlaps(blocks);
    blocks.forEach((b, i) => {
      const label = blockLabel(b, i);
      if (b.Recurrence === 'Dates') {
        if (!(b.Dates || []).length) {
          warnings.push(label + ' has no dates and will never air.');
        }
      } else if (!(b.Days || []).length) {
        warnings.push(label + ' has no days selected and will never air.');
      }
      if (b.Recurrence === 'WeeksOfMonth' && !(b.WeeksOfMonth || []).length) {
        warnings.push(label + ' has no week of the month chosen and will never air.');
      }
      if (b.Kind !== 'Weather' && !(b.Sources || []).length) {
        warnings.push(label + ' has no content and will play ' + betweenBlocksName() + ' instead.');
      }
    });
    if (warnings.length) {
      renderWarnList(box, null, warnings);
    }
  }

  // ------------------------------------------------------------------------------------------
  // Block templates
  // ------------------------------------------------------------------------------------------

  function loadBlockTemplates() {
    const list = path => api('GET', path).then(found => (Array.isArray(found) ? found : [])).catch(() => []);
    return Promise.all([list('BlockTemplates'), list('BlockTemplates/BuiltIn'), list('WeekLayouts')]).then(lists => {
      state.blockTemplates = lists[0];
      state.starterBlocks = lists[1];
      state.weekLayouts = lists[2];
      renderBlockTemplateSelect();
    });
  }

  /** The starter blocks whose names no saved template has taken (a template saved since the last load included). */
  function availableStarterBlocks() {
    const taken = state.blockTemplates.map(t => (t.Name || '').trim().toLowerCase());
    return state.starterBlocks.filter(t => taken.indexOf((t.Name || '').trim().toLowerCase()) < 0);
  }

  function renderBlockTemplateSelect() {
    const select = $('#tvsBlockTemplateSelect');
    if (!select) {
      return;
    }
    clear(select).appendChild(el('option', { value: '', text: 'Blank block' }));
    const group = (label, templates) => {
      if (templates.length) {
        select.appendChild(el('optgroup', { label: label }, templates.map(t => el('option', { value: t.Id, text: t.Name + ' – ' + blockSummary(t) }))));
      }
    };
    group('Saved templates', state.blockTemplates);
    group('Starter blocks', availableStarterBlocks());
    if (state.weekLayouts.length) {
      select.appendChild(el('optgroup', { label: 'Week layouts (several blocks at once)' }, state.weekLayouts.map(l => el('option', { value: 'layout:' + l.Id, text: l.Name + ' – ' + layoutSummary(l) }))));
    }
  }

  /** "6 blocks: Morning cartoons, Saturday morning cartoons, … · with sources · family hours". */
  function layoutSummary(l) {
    const blocks = l.Blocks || [];
    const names = blocks.map(b => (b.Block && b.Block.Name) || 'Block');
    const parts = [plural(blocks.length, 'block') + (names.length ? ': ' + names.slice(0, 4).join(', ') + (names.length > 4 ? ' and ' + (names.length - 4) + ' more' : '') : '')];
    if (!l.BuiltIn) {
      parts.push(blocks.some(b => b.Block && (b.Block.Sources || []).length) ? 'with sources' : 'shape only');
      if (blocks.some(b => b.Fill && b.Fill !== 'None')) {
        parts.push('filled from the library');
      }
    }
    if ((l.DaypartRules || []).length) {
      parts.push('family hours');
    }
    return parts.join(' · ');
  }

  function blockFromTemplate(t) {
    return normalizeBlock({
      Name: t.Name || '',
      GuideTitle: t.GuideTitle || '',
      Days: (t.Days || []).slice(),
      StartLocal: t.StartLocal,
      DurationMinutes: parseInt(t.DurationMinutes, 10) || 60,
      Sources: JSON.parse(JSON.stringify(t.Sources || [])),
      Order: t.Order,
      Overflow: t.Overflow,
      RemainderMayOverrun: t.RemainderMayOverrun,
      MaxStartDelayMinutes: t.MaxStartDelayMinutes,
      AlwaysLetPreviousFinish: t.AlwaysLetPreviousFinish,
      Kind: t.Kind,
      RepeatEveryMinutes: t.RepeatEveryMinutes,
      RepeatUntilLocal: t.RepeatUntilLocal,
      Recurrence: t.Recurrence,
      IntervalWeeks: t.IntervalWeeks,
      RecurrenceStart: t.RecurrenceStart,
      WeeksOfMonth: (t.WeeksOfMonth || []).slice(),
      Dates: (t.Dates || []).slice()
    });
  }

  /**
   * The inline form under the Time blocks toolbar. With a block it saves that block as a template; without one it
   * saves every block of the draft as a week layout. Either way the sources can be kept (their ids are matched by
   * name when the template reaches another server) or left out so only the shape travels.
   */
  function openBlockSaveForm(block) {
    state.blockSave = { block: block || null };
    show($('#tvsLayoutForm'), true);
    $('#tvsLayoutFormLabel').textContent = block
      ? 'Save this block as a template:'
      : 'Save all ' + plural(state.draft.Slots.Blocks.length, 'block') + ' as a week layout:';
    const name = $('#tvsLayoutName');
    name.placeholder = block ? 'Template name' : 'Layout name';
    name.value = block ? (block.Name || '').trim() : ((val('#tvsName') || '').trim() ? (val('#tvsName') || '').trim() + ' week' : '');
    $('#tvsBtnLayoutSave').querySelector('span').textContent = block ? 'Save template' : 'Save layout';
    renderLayoutFills(block ? null : state.draft.Slots.Blocks);
    name.focus();
  }

  /** What Suggest stations fills a saved layout's blocks with; None = the block's own sources. */
  const LAYOUT_FILLS = [
    ['None', 'Its own sources (as saved)'],
    ['Everything', 'Everything in the library'],
    ['Kids', 'Kids: everything rated G or below'],
    ['Family', 'Family: everything rated PG or below'],
    ['FamilyMovies', 'Family movies (rated PG or below)'],
    ['Movies', 'Movies'],
    ['Reruns', 'Reruns: half-hour comedies, or every show'],
    ['Grownup', 'Grown-up: PG-13 and up']
  ];

  /**
   * The per-block fill pickers on the save-layout form: what Suggest stations puts in each block from the library
   * when the layout is offered there, and what plays between the blocks. A block with sources defaults to its own
   * sources, one without to everything; weather blocks need nothing. Hidden when a single block is saved as a template.
   */
  function renderLayoutFills(blocks) {
    const box = clear($('#tvsLayoutFills'));
    show(box, !!blocks);
    if (!blocks) {
      return;
    }
    const fillSelect = (value, skipNone) => el('select', { className: 'emby-select tvs-fill-select' },
      LAYOUT_FILLS.filter(f => !skipNone || f[0] !== 'None').map(f => el('option', { value: f[0], text: f[1] })));
    box.appendChild(el('div', { className: 'fieldDescription', text: 'Under Suggest stations, fill each block from the library with:' }));
    blocks.forEach((b, i) => {
      const row = el('div', { className: 'tvs-fill-row' }, el('span', { className: 'tvs-fill-name', text: b.Name || 'Block ' + (i + 1) }));
      if (b.Kind === 'Weather') {
        row.appendChild(el('span', { className: 'tvs-secondary', text: 'Local weather' }));
      } else {
        const sel = fillSelect(null, false);
        sel.setAttribute('data-fill-index', String(i));
        sel.value = (b.Sources || []).length ? 'None' : 'Everything';
        row.appendChild(sel);
      }
      box.appendChild(row);
    });
    const filler = fillSelect(null, true);
    filler.id = 'tvsLayoutFiller';
    filler.value = 'Everything';
    box.appendChild(el('div', { className: 'tvs-fill-row' }, [el('span', { className: 'tvs-fill-name', text: 'Between the blocks' }), filler]));
  }

  /** The fills chosen on the save-layout form, one per block (null for a weather block), and the filler. */
  function readLayoutFills(blocks) {
    const fills = blocks.map(() => null);
    $all('#tvsLayoutFills [data-fill-index]').forEach(sel => {
      fills[parseInt(sel.getAttribute('data-fill-index'), 10)] = sel.value;
    });
    const filler = $('#tvsLayoutFiller');
    return { fills: fills, filler: filler ? filler.value : 'Everything' };
  }

  function closeBlockSaveForm() {
    state.blockSave = null;
    show($('#tvsLayoutForm'), false);
  }

  function saveFromBlockForm() {
    const pending = state.blockSave || {};
    const name = val('#tvsLayoutName').trim();
    if (!name) {
      toast(pending.block ? 'Give the template a name.' : 'Give the layout a name.');
      return;
    }
    if (pending.block) {
      saveBlockTemplate(pending.block, name, checked('#tvsLayoutKeepSources'));
    } else {
      saveWeekLayout(name, checked('#tvsLayoutKeepSources'));
    }
  }

  function saveBlockTemplate(b, name, keepSources) {
    const payload = toPayload({ Slots: { Blocks: [b] } }).Slots.Blocks[0];
    delete payload.Id;
    payload.Name = name;
    if (!keepSources) {
      payload.Sources = [];
    }
    api('POST', 'BlockTemplates', payload).then(list => {
      state.blockTemplates = Array.isArray(list) ? list : [];
      renderBlockTemplateSelect();
      closeBlockSaveForm();
      toast('Template “' + name + '” saved' + (keepSources ? '' : ' without its sources') + '.');
    }).catch(err => alertErrors(err, 'Could not save template'));
  }

  function saveWeekLayout(name, keepSources) {
    if (!state.draft.Slots.Blocks.length) {
      toast('Add a block first.');
      return;
    }
    const chosen = readLayoutFills(state.draft.Slots.Blocks);
    const payload = { Name: name, Station: readDraft(), KeepSources: keepSources, Fills: chosen.fills, Filler: chosen.filler };
    const shadowed = state.weekLayouts.some(l => l.BuiltIn && l.Name.toLowerCase() === name.toLowerCase());
    withBusy('Could not save the layout', () => api('POST', 'WeekLayouts', payload).then(list => {
      state.weekLayouts = Array.isArray(list) ? list : [];
      renderBlockTemplateSelect();
      closeBlockSaveForm();
      const suggested = state.draft.Slots.Blocks.filter((b, i) => b.Kind === 'Weather' || (chosen.fills[i] && chosen.fills[i] !== 'None') || (keepSources && (b.Sources || []).length)).length >= 2;
      toast('Layout “' + name + '” saved' + (shadowed ? ' in place of the built-in one' : '') + '. Find it next to Add block on any station' + (suggested ? ', and under Suggest stations' : '') + '.');
    }));
  }

  /** The two template lists in Settings, keyed by their GlobalSettings property (which is also their API path). */
  const TEMPLATE_LISTS = {
    StationTemplates: {
      list: '#tvsStationTemplateList',
      empty: '#tvsStationTemplateEmpty',
      icon: t => t.Icon || TEMPLATE_DEFAULT_ICON,
      summary: t => t.Description || templateSummary(t),
      emptyResponse: false
    },
    BlockTemplates: {
      list: '#tvsTemplateList',
      empty: '#tvsTemplateEmpty',
      icon: () => 'bookmark',
      summary: t => blockSummary(t) + ' · ' + (t.Order || 'Sequential'),
      emptyResponse: true
    },
    WeekLayouts: {
      list: '#tvsLayoutList',
      empty: '#tvsLayoutEmpty',
      icon: () => 'view_week',
      summary: layoutSummary,
      emptyResponse: false
    }
  };

  function renderTemplateRows(key, templates) {
    const config = TEMPLATE_LISTS[key];
    const list = clear($(config.list));
    show($(config.empty), !templates.length);
    templates.forEach(t => {
      const row = el('div', { className: 'listItem' }, [
        el('span', { className: 'material-icons listItemIcon ' + config.icon(t), 'aria-hidden': 'true' }),
        el('div', { className: 'listItemBody two-line' }, [
          el('div', { className: 'listItemBodyText', text: t.Name }),
          el('div', { className: 'listItemBodyText secondary', text: config.summary(t) })
        ])
      ]);
      row.appendChild(iconButton('delete', 'Delete template', () => {
        api('DELETE', key + '/' + t.Id, null, null, config.emptyResponse).then(() => {
          state.settings[key] = (state.settings[key] || []).filter(x => x.Id !== t.Id);
          renderTemplateRows(key, state.settings[key]);
          toast('Template deleted.');
        }).catch(err => alertErrors(err, 'Could not delete template'));
      }));
      list.appendChild(row);
    });
  }

  // ------------------------------------------------------------------------------------------
  // Suggestions
  // ------------------------------------------------------------------------------------------

  function openSuggestions(refresh) {
    withBusy('Could not build suggestions', () => Promise.all([fetchSuggestions(refresh), loadTimeZones(), loadStationTemplates()]).then(() => {
      show($('#tvsSuggestWelcome'), state.stations.length === 0);
      renderSuggestOptions();
      renderSuggestions();
      showView('suggest');
    }));
  }

  /** The options every created station shares. The number and zone follow the list until the person changes them. */
  function renderSuggestOptions() {
    const first = $('#tvsSuggestFirst');
    if (!first.dataset.touched) {
      first.value = nextChannelNumber();
    }
    const tz = $('#tvsSuggestTimeZone');
    const current = tz.value || guessTimeZone();
    clear(tz);
    const zones = state.timeZones.slice();
    if (zones.indexOf(current) < 0) {
      zones.unshift(current);
    }
    zones.forEach(z => tz.appendChild(el('option', { value: z, text: z })));
    tz.value = current;
    const look = $('#tvsSuggestTemplate');
    const chosen = look.value || '';
    clear(look);
    look.appendChild(el('option', { value: '', text: 'Plain (no bumpers or overlays)' }));
    state.stationTemplates.filter(t => !t.Settings || t.Settings.Mode !== 'Weather').forEach(t => {
      look.appendChild(el('option', { value: t.Id, text: t.Name + (t.BuiltIn ? '' : ' (saved)') }));
    });
    look.value = state.stationTemplates.some(t => t.Id === chosen) ? chosen : '';
    renderSuggestBumpers();
  }

  /** Libraries of short clips become a choice of bumpers for the created stations, with a line saying they were found. */
  function renderSuggestBumpers() {
    const clips = (state.suggestReport && state.suggestReport.ClipLibraries) || [];
    const select = $('#tvsSuggestBumpers');
    const chosen = select.value || '';
    clear(select);
    select.appendChild(el('option', { value: '', text: 'The template\u2019s own (none when plain)' }));
    clips.forEach(l => select.appendChild(el('option', { value: l.Id, text: l.Name + ' (' + plural(l.Clips, 'clip') + ')' })));
    select.value = clips.some(l => l.Id === chosen) ? chosen : '';
    show($('#tvsSuggestBumperWrap'), clips.length > 0);
    const info = $('#tvsSuggestClips');
    show(info, clips.length > 0);
    if (clips.length) {
      const names = clips.map(l => '\u201c' + l.Name + '\u201d (' + plural(l.Clips, 'clip') + ')').join(', ');
      info.textContent = (clips.length === 1 ? 'The library ' + names + ' looks like idents and bumps' : 'These libraries look like idents and bumps: ' + names)
        + ', so no channel is suggested from ' + (clips.length === 1 ? 'it' : 'them') + '. Pick ' + (clips.length === 1 ? 'it' : 'one') + ' under \u201cBumper clips from\u201d to play its clips in the breaks of the stations you create.';
    }
  }

  /** The shared options for Create, Draft and Preview: numbering, zone, template, bumper clips and logo. */
  function suggestOptions() {
    const first = parseInt(val('#tvsSuggestFirst'), 10);
    return {
      TimeZoneId: val('#tvsSuggestTimeZone') || guessTimeZone(),
      FirstChannelNumber: !isNaN(first) && first > 0 ? first : null,
      TemplateId: val('#tvsSuggestTemplate') || null,
      BumperLibraryId: val('#tvsSuggestBumpers') || null,
      Logo: checked('#tvsSuggestLogo')
    };
  }

  /** The suggestions with what the channels already play counted in, the near misses and the clip libraries. */
  function fetchSuggestions(refresh) {
    return api('GET', 'Suggestions/Report', null, refresh ? { refresh: true } : null).then(report => {
      state.suggestReport = report || {};
      state.suggestions = Array.isArray(state.suggestReport.Suggestions) ? state.suggestReport.Suggestions : [];
    });
  }

  function renderSuggestions() {
    const box = clear($('#tvsSuggestList'));
    renderErrorBox($('#tvsSuggestError'), null);
    const report = state.suggestReport || {};
    const covered = state.suggestions.filter(s => s.Covered);
    const list = state.suggestShowCovered ? state.suggestions : state.suggestions.filter(s => !s.Covered);
    show($('#tvsSuggestEmpty'), state.suggestions.length === 0);
    renderSuggestCovered(covered.length);
    renderNearMisses(report.NearMisses || []);
    const categories = [];
    list.forEach(s => {
      if (categories.indexOf(s.Category) < 0) {
        categories.push(s.Category);
      }
    });
    categories.forEach(cat => {
      box.appendChild(el('h3', { className: 'sectionTitle', text: cat }));
      list.filter(s => s.Category === cat).forEach(s => {
        const cb = el('input', { type: 'checkbox', 'data-key': s.Key });
        cb.disabled = !!s.Exists;
        const preview = el('div', { className: 'tvs-history tvs-suggest-preview', hidden: true });
        preview._suggestion = s;
        const row = el('div', { className: 'listItem' }, [
          el('label', { className: 'tvs-suggest-pick' }, cb),
          el('div', { className: 'listItemBody two-line' }, [
            el('div', { className: 'listItemBodyText' }, [
              el('span', { text: s.Name }),
              badge(suggestionModeLabel(s.Station), 'on'),
              newHoursBadge(s, report.Channels),
              s.Exists ? badge('Already exists', 'off') : null
            ]),
            el('div', { className: 'listItemBodyText secondary', text: s.Hours + ' h · ' + s.Description }),
            preview
          ]),
          iconButton('schedule', 'Preview a day (what this channel would play in the next 24 hours)', () => toggleSuggestionPreview(s, preview)),
          iconButton('edit', 'Change this station in the editor before creating it', () => editSuggestion(s))
        ]);
        box.appendChild(row);
      });
    });
    updateSuggestCount();
  }

  /** "Shuffle", or "Shuffle + time blocks" for a broadcast week: a pool with blocks on top. */
  function suggestionModeLabel(station) {
    const label = MODE_LABEL[station.Mode] || station.Mode;
    const blocks = (station.Slots && station.Slots.Blocks) || [];
    return station.Mode === 'Pool' && blocks.length ? label + ' + ' + plural(blocks.length, 'time block') : label;
  }

  /**
   * The episodes of a partly played show that no channel plays: "Not on a channel: S21E08 Patagonia Special
   * (file.mkv); S22E00 ... and 3 more". The file name is added when the title does not already say it.
   */
  function leftOutText(r) {
    const pad = n => (n < 10 ? '0' : '') + n;
    const items = (r.LeftOut || []).map(e => {
      const number = e.Season != null && e.Episode != null ? 'S' + pad(e.Season) + 'E' + pad(e.Episode) : (e.Season != null ? 'Season ' + e.Season : '');
      const title = e.Title || '';
      const stem = (e.FileName || '').replace(/\.[^.]+$/, '');
      const file = e.FileName && title.toLowerCase().indexOf(stem.toLowerCase()) < 0 && stem.toLowerCase().indexOf(title.toLowerCase()) !== 0 ? ' (' + e.FileName + ')' : '';
      return [number, title].filter(Boolean).join(' ') + file;
    });
    const more = (r.Episodes - (r.EpisodesOnChannels || 0)) - items.length;
    return 'Not on a channel: ' + items.join('; ') + (more > 0 ? ' and ' + more + ' more' : '');
  }

  /** How much of a suggestion no channel plays yet, said only when some of it already is on one. */
  function newHoursBadge(s, channels) {
    if (!channels || s.Exists) {
      return null;
    }
    if (s.Covered) {
      return badge('Already on your channels', 'off', 'Your enabled stations play everything this one would.');
    }
    return s.NewHours < s.Hours
      ? badge(fmtHours(s.NewHours) + ' new', 'live', fmtHours(s.NewHours) + ' of its ' + fmtHours(s.Hours) + ' is on no channel yet; your enabled stations already play the rest.')
      : null;
  }

  /** The line under the list that says how many suggestions are hidden because the channels play all of them. */
  function renderSuggestCovered(count) {
    const box = clear($('#tvsSuggestCovered'));
    show(box, count > 0);
    if (!count) {
      return;
    }
    box.appendChild(el('span', { text: state.suggestShowCovered
      ? plural(count, 'suggestion') + ' above ' + (count === 1 ? 'is' : 'are') + ' already played in full by your channels. '
      : plural(count, 'suggestion') + ' ' + (count === 1 ? 'is' : 'are') + ' hidden because your channels already play everything in ' + (count === 1 ? 'it' : 'them') + '. ' }));
    box.appendChild(el('button', { type: 'button', className: 'tvs-linkbtn', text: state.suggestShowCovered ? 'Hide them' : 'Show them', onClick: () => {
      state.suggestShowCovered = !state.suggestShowCovered;
      renderSuggestions();
    } }));
  }

  /** "Horror: 6.5 h, needs 8": the rules that fell short, with the way to Settings where the minimums live. */
  function renderNearMisses(near) {
    const box = clear($('#tvsSuggestNear'));
    show(box, near.length > 0);
    if (!near.length) {
      return;
    }
    box.appendChild(el('h3', { className: 'sectionTitle', text: 'Almost there' }));
    box.appendChild(el('div', { className: 'tvs-secondary', text: 'These came close to a channel of their own. Add a little more, or lower what a suggestion needs.' }));
    box.appendChild(el('ul', null, near.map(n => el('li', { text: n.Name + ': ' + nearAmount(n.Have, n.Unit) + ', needs ' + n.Need }))));
    box.appendChild(textButton('Change what a suggestion needs', openSettings));
  }

  function nearAmount(value, unit) {
    return unit === 'h' ? fmtHours(value) : value + ' ' + unit;
  }

  function selectedSuggestionKeys() {
    return $all('#tvsSuggestList input[type=checkbox]:checked').map(c => c.getAttribute('data-key'));
  }

  function updateSuggestCount() {
    const n = selectedSuggestionKeys().length;
    $('#tvsBtnSuggestCreate').disabled = n === 0;
    $('#tvsSuggestCount').textContent = n ? n + ' selected' : '';
  }

  function createSelectedSuggestions() {
    const keys = selectedSuggestionKeys();
    if (!keys.length) {
      return;
    }
    const body = suggestOptions();
    body.Keys = keys;
    withBusy('Could not create stations', () => api('POST', 'Suggestions/Create', body).then(res => {
      const parts = [];
      if (res.Created.length) { parts.push('created ' + res.Created.length); }
      if (res.Errors.length) { parts.push(res.Errors.length + ' failed'); }
      toast('Suggestions: ' + (parts.join(', ') || 'nothing to do') + '.');
      const notes = (res.Errors || []).concat(res.Warnings || []);
      return loadStations().then(() => fetchSuggestions(false)).then(() => {
        delete $('#tvsSuggestFirst').dataset.touched;
        renderSuggestOptions();
        renderSuggestions();
        renderErrorBox($('#tvsSuggestError'), notes.length ? notes : null);
      });
    }));
  }

  /** Expands a suggestion row to the next 24 hours it would play with the options above; nothing is created. */
  function toggleSuggestionPreview(s, panel) {
    if (!panel.hidden) {
      panel.hidden = true;
      panel._request = null; // a reply still on its way is dropped
      return;
    }
    panel.hidden = false;
    loadSuggestionPreview(s, panel);
  }

  function loadSuggestionPreview(s, panel) {
    const body = suggestOptions();
    body.Key = s.Key;
    const request = panel._request = {};
    clear(panel).appendChild(el('div', { className: 'tvs-secondary', text: 'Building preview…' }));
    api('POST', 'Suggestions/Preview', body, { hours: 24 }).then(entries => {
      if (panel._request !== request) {
        return;
      }
      clear(panel).appendChild(el('div', { className: 'tvs-history-head' }, [
        el('span', { className: 'tvs-secondary', text: 'A sample day with the time zone, look and bumper clips chosen above. Nothing is created yet, and a shuffled channel draws its order again when it is.' }),
        iconButton('close', 'Hide preview', () => toggleSuggestionPreview(s, panel))
      ]));
      const wrap = el('div', { className: 'tvs-tablewrap' });
      panel.appendChild(wrap);
      renderSchedule(wrap, Array.isArray(entries) ? entries : [], 24, { markNow: false });
    }).catch(err => {
      if (panel._request !== request) {
        return;
      }
      readErrors(err).then(messages => renderWarnList(clear(panel), 'Preview failed: ', messages));
    });
  }

  /** The time zone and the look change what a suggestion would play, so open previews are built again. */
  function refreshSuggestionPreviews() {
    $all('#tvsSuggestList .tvs-suggest-preview').filter(p => !p.hidden).forEach(p => loadSuggestionPreview(p._suggestion, p));
  }

  /** Opens a suggestion in the editor as a new, unsaved station with the options applied and a drawn logo ready to upload on save. */
  function editSuggestion(s) {
    const body = suggestOptions();
    body.Key = s.Key;
    state.detail = null;
    withBusy('Could not open the suggestion', () => api('POST', 'Suggestions/Draft', body).then(station => {
      const draft = resetIdentity(normalizeStation(station));
      draft.ChannelNumber = station.ChannelNumber || draft.ChannelNumber;
      draft.TimeZoneId = station.TimeZoneId || draft.TimeZoneId;
      state.draft = draft; // logoSeedText reads the draft's sources
      const template = state.stationTemplates.find(t => t.Id === body.TemplateId);
      const color = template && template.LogoColor && /^#[0-9a-f]{6}$/i.test(template.LogoColor) ? template.LogoColor : colorForName(draft.Name || 'TV');
      const canvas = body.Logo ? drawLogo(draft.Name, draft.ChannelNumber, color, logoSeedText(draft.Name, draft.ChannelNumber)) : null;
      const blob = new Promise(resolve => (canvas ? canvas.toBlob(resolve, 'image/png') : resolve(null)));
      return blob.then(logo => openEditorWith(draft, null, null, logo, template ? template.LogoColor : null))
        .then(() => toast('Change what you like, then save to create \u201c' + draft.Name + '\u201d.'));
    }));
  }

  // ------------------------------------------------------------------------------------------
  // Not on a channel: library titles no station plays
  // ------------------------------------------------------------------------------------------

  function openCoverage(refresh) {
    const q = { includeDisabled: checked('#tvsCoverageDisabled') };
    if (refresh) {
      q.refresh = true;
    }
    withBusy('Could not compare the library with the channels', () => api('GET', 'Library/Coverage', null, q).then(c => {
      state.coverage = c;
      renderCoverage();
      showView('coverage');
    }));
  }

  function renderCoverage() {
    const c = state.coverage;
    const box = clear($('#tvsCoverageList'));
    renderErrorBox($('#tvsCoverageError'), null);
    if (!c) {
      return;
    }
    const t = c.Totals || {};
    const summary = clear($('#tvsCoverageSummary'));
    const moviesOff = (t.Movies || 0) - (t.MoviesOnChannels || 0);
    const seriesOff = (c.Series || []).length;
    summary.appendChild(el('span', { text: plural(c.Channels || 0, 'channel') + ' counted. ' }));
    summary.appendChild(el('strong', { text: moviesOff + ' of ' + plural(t.Movies || 0, 'movie') }));
    summary.appendChild(el('span', { text: ' and ' }));
    summary.appendChild(el('strong', { text: seriesOff + ' of ' + plural(t.Series || 0, 'show') }));
    summary.appendChild(el('span', { text: ' are not on a channel' + (t.SeriesPartly ? ' (' + plural(t.SeriesPartly, 'show') + ' only partly)' : '') + ': ' + fmtHours(t.HoursNotOnChannels) + ' of ' + fmtHours(t.HoursTotal) + '.' }));

    const filter = val('#tvsCoverageFilter').trim().toLowerCase();
    const matches = parts => !filter || parts.join(' ').toLowerCase().indexOf(filter) >= 0;
    const series = (c.Series || []).filter(s => matches([s.Name, s.Year, s.Rating, (s.Genres || []).join(' '), s.LibraryName]));
    const movies = (c.Movies || []).filter(m => matches([m.Title, m.Year, m.Rating, (m.Genres || []).join(' '), m.LibraryName]));
    show($('#tvsCoverageEmpty'), (c.Movies || []).length === 0 && (c.Series || []).length === 0);
    if (series.length) {
      box.appendChild(coverageSection('Shows', series.length, series, true));
    }
    if (movies.length) {
      box.appendChild(coverageSection('Movies', movies.length, movies, false));
    }
    if (filter && !series.length && !movies.length && ((c.Movies || []).length || (c.Series || []).length)) {
      box.appendChild(el('div', { className: 'tvs-secondary', text: 'Nothing matches the filter.' }));
    }
    renderCoverageTargets();
    updateCoverageCount();
  }

  /** One table of movies or shows with a tick box per row and one in the header for the whole table. */
  function coverageSection(title, count, rows, isSeries) {
    const wrap = el('div', { className: 'tvs-tablewrap' });
    const all = el('input', { type: 'checkbox', title: 'Tick every ' + (isSeries ? 'show' : 'movie') + ' shown', 'aria-label': 'Select all' });
    const boxes = [];
    all.addEventListener('change', () => {
      boxes.forEach(b => { b.checked = all.checked; });
      updateCoverageCount();
    });
    wrap.appendChild(el('div', { className: 'tvs-coverage-head' }, [
      el('h3', { className: 'sectionTitle', text: title }),
      el('span', { className: 'tvs-secondary', text: plural(count, isSeries ? 'show' : 'movie') })
    ]));
    const table = el('table', { className: 'tvs-table' });
    table.appendChild(el('thead', null, el('tr', null, [
      el('th', { className: 'pick' }, all),
      el('th', { text: 'Title' }),
      el('th', { text: 'Year' }),
      el('th', { text: 'Rating' }),
      el('th', { text: isSeries ? 'Episodes' : 'Length' }),
      el('th', { text: 'Genres' }),
      el('th', { text: 'Library' })
    ])));
    const tbody = el('tbody');
    rows.forEach(r => {
      const name = isSeries ? r.Name : r.Title;
      const cb = el('input', { type: 'checkbox', 'data-kind': isSeries ? 'Series' : 'Movie', 'data-id': r.Id, 'data-name': name, 'aria-label': name });
      cb.addEventListener('change', () => {
        if (!cb.checked) {
          all.checked = false;
        }
        updateCoverageCount();
      });
      boxes.push(cb);
      const amount = isSeries
        ? [el('span', { text: plural(r.Episodes, 'episode') + ' · ' + fmtHours(r.Hours) }),
          r.EpisodesOnChannels ? badge(r.EpisodesOnChannels + ' already on a channel', 'warn', 'Some episodes of this show are on a channel; the rest are not. Adding the show again gives the channel every episode.') : null]
        : [el('span', { text: r.Minutes + ' min' })];
      tbody.appendChild(el('tr', null, [
        el('td', { className: 'pick' }, el('label', null, cb)),
        isSeries && (r.Why || (r.LeftOut || []).length)
          ? el('td', null, [
            el('div', { text: name }),
            r.Why ? el('div', { className: 'fieldDescription', text: r.Why }) : null,
            (r.LeftOut || []).length ? el('div', { className: 'fieldDescription', text: leftOutText(r) }) : null
          ])
          : el('td', { text: name }),
        el('td', { className: 'nowrap', text: r.Year || '' }),
        el('td', { className: 'nowrap', text: r.Rating || '' }),
        el('td', { className: 'nowrap' }, amount),
        el('td', { text: (r.Genres || []).slice(0, 3).join(', ') }),
        el('td', { className: 'nowrap', text: r.LibraryName || '' })
      ]));
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderCoverageTargets() {
    const select = $('#tvsCoverageTarget');
    const current = select.value;
    clear(select);
    select.appendChild(el('option', { value: '', text: state.stations.length ? 'Choose a channel…' : 'No channels yet' }));
    state.stations.forEach(s => select.appendChild(el('option', { value: s.Id, text: channelLabel(s) })));
    select.value = current;
    updateCoverageCount();
  }

  /** The ticked rows as content sources, in the shape the source picker produces. */
  function selectedCoverage() {
    return $all('#tvsCoverageList input[type=checkbox][data-id]:checked').map(cb => ({
      Kind: cb.getAttribute('data-kind'),
      ItemId: cb.getAttribute('data-id'),
      ItemKinds: [],
      Weight: 1,
      DisplayName: cb.getAttribute('data-name')
    }));
  }

  function updateCoverageCount() {
    const n = selectedCoverage().length;
    $('#tvsCoverageCount').textContent = n ? n + ' selected' : '';
    $('#tvsBtnCoverageNew').disabled = n === 0;
    $('#tvsBtnCoverageAdd').disabled = n === 0 || !val('#tvsCoverageTarget');
  }

  function newChannelFromCoverage() {
    const sources = selectedCoverage();
    if (!sources.length) {
      return;
    }
    const draft = newDraft();
    draft.Pool.Sources = sources;
    if (!newStationPadding()) {
      draft.PaddingByLength = true;
      draft.PaddingGridMinutes = 0;
    }
    state.detail = null;
    withBusy('Could not open station', () => openEditorWith(draft, null, null, null)
      .then(() => toast(plural(sources.length, 'title') + ' added; name the channel and save.')));
  }

  /** Appends the ticked titles to an existing station: its pool, its filler (Slots) or its lineup (Lineup). */
  function addCoverageToStation() {
    const sources = selectedCoverage();
    const id = val('#tvsCoverageTarget');
    if (!sources.length || !id) {
      return;
    }
    withBusy('Could not add to the channel', () => api('GET', 'Stations/' + id).then(detail => {
      const s = detail.Station;
      let added = 0;
      if (s.Mode === 'Lineup') {
        s.Lineup = s.Lineup || { Items: [] };
        s.Lineup.Items = s.Lineup.Items || [];
        sources.forEach(src => {
          if (!s.Lineup.Items.some(i => i.ItemId === src.ItemId)) {
            s.Lineup.Items.push({ ItemId: src.ItemId, DisplayName: src.DisplayName });
            added++;
          }
        });
      } else {
        const list = s.Mode === 'Slots' ? (s.Slots.Filler.Sources = s.Slots.Filler.Sources || []) : (s.Pool.Sources = s.Pool.Sources || []);
        const keys = list.map(sourceKey);
        sources.forEach(src => {
          if (keys.indexOf(sourceKey(src)) < 0) {
            list.push(src);
            added++;
          }
        });
      }
      if (!added) {
        toast('That channel already has every ticked title.');
        return null;
      }
      return api('PUT', 'Stations/' + id, s).then(() => {
        toast(plural(added, 'title') + ' added to ' + s.Name + '.');
        return loadStations().then(() => openCoverage(false));
      });
    }));
  }

  // ------------------------------------------------------------------------------------------
  // Lineup
  // ------------------------------------------------------------------------------------------

  function addLineupItems(items) {
    items.forEach(item => {
      if (item.RuntimeTicks) {
        state.runtimes[item.Id] = item.RuntimeTicks / 1e7;
      } else if (state.runtimes[item.Id] === undefined) {
        state.runtimes[item.Id] = null;
      }
      state.draft.Lineup.Items.push({ ItemId: item.Id, DisplayName: itemDisplayName(item) });
    });
    renderLineup();
  }

  function renderLineup() {
    const list = clear($('#tvsLineupList'));
    const items = state.draft.Lineup.Items;
    show($('#tvsLineupEmpty'), items.length === 0);
    let total = 0;
    let unknown = 0;
    items.forEach((item, index) => {
      const seconds = state.runtimes[item.ItemId];
      if (typeof seconds === 'number') {
        total += seconds;
      } else {
        unknown++;
      }
      const buttons = reorderButtons(items, index, renderLineup);
      const row = el('div', { className: 'listItem' }, [
        el('div', { className: 'tvs-index', text: String(index + 1) }),
        el('div', { className: 'listItemBody two-line' }, [
          el('div', { className: 'listItemBodyText tvs-ellipsis', text: item.DisplayName || item.ItemId }),
          el('div', { className: 'listItemBodyText secondary', text: typeof seconds === 'number' ? fmtDur(seconds) : (seconds === undefined ? 'Loading runtime…' : 'Runtime unknown') })
        ]),
        buttons.up,
        buttons.down,
        buttons.remove
      ]);
      list.appendChild(row);
    });

    const totalBox = $('#tvsLineupTotal');
    if (!items.length) {
      totalBox.textContent = '';
      return;
    }
    let text = plural(items.length, 'item') + ' · loop length ' + fmtDur(total);
    if (paddingGridMinutes() > 0) {
      text += ' before padding';
    }
    if (unknown > 0) {
      text += ' (' + unknown + ' with unknown runtime not included)';
    }
    const cycleSeconds = state.detail && state.detail.CycleDuration && state.draft.Mode === 'Lineup' ? parseTimeSpan(state.detail.CycleDuration) : null;
    if (cycleSeconds !== null && cycleSeconds !== undefined) {
      text += '. Compiled loop length (saved version, with padding): ' + fmtDur(cycleSeconds) + '.';
    }
    totalBox.textContent = text;
  }

  /** Fills runtimes for lineup items loaded from the server, using Jellyfin's item endpoint. */
  function hydrateLineupRuntimes() {
    const items = state.draft.Lineup.Items;
    const missing = Array.from(new Set(items.map(i => i.ItemId).filter(id => id && state.runtimes[id] === undefined)));
    if (!missing.length) {
      return;
    }
    if (typeof ApiClient.getItem !== 'function') {
      missing.forEach(id => { state.runtimes[id] = null; });
      renderLineup();
      return;
    }
    const draft = state.draft;
    const userId = ApiClient.getCurrentUserId();
    let cursor = 0;
    const next = () => {
      if (cursor >= missing.length) {
        if (state.draft === draft) {
          renderLineup();
        }
        return Promise.resolve();
      }
      const batch = missing.slice(cursor, cursor + 8);
      cursor += 8;
      return Promise.all(batch.map(id =>
        ApiClient.getItem(userId, id)
          .then(item => { state.runtimes[id] = item && item.RunTimeTicks ? item.RunTimeTicks / 1e7 : null; })
          .catch(() => { state.runtimes[id] = null; })
      )).then(next);
    };
    next();
  }

  // ------------------------------------------------------------------------------------------
  // Content picker (reusable)
  // ------------------------------------------------------------------------------------------

  const pickerCache = { genres: null, tags: null, libraries: null };

  /** A library list the picker needs, fetched once per page load. */
  function cachedList(key, path) {
    if (pickerCache[key]) {
      return Promise.resolve(pickerCache[key]);
    }
    return api('GET', path).then(list => {
      pickerCache[key] = Array.isArray(list) ? list : [];
      return pickerCache[key];
    });
  }

  /** Library names (genres, tags, libraries) whose name contains the lower-cased query. */
  function filterByName(list, qLower) {
    return list.filter(x => !qLower || String(x.Name).toLowerCase().indexOf(qLower) >= 0);
  }

  /** A sources picker over a list of the draft; `getList` is called each time so it follows the current draft. */
  function sourcesPicker(container, getList, extra) {
    createPicker(Object.assign({
      container: container,
      mode: 'sources',
      getSources: getList,
      onAdd: source => getList().push(source),
      onRemove: index => getList().splice(index, 1)
    }, extra));
  }

  const SPECIAL_PLACEHOLDER = { Genre: 'Filter genres…', Tag: 'Filter tags…', Library: 'Filter libraries…' };

  function thumbIcon(kind) {
    switch (kind) {
      case 'Movie': case 'Video': return 'movie';
      case 'Series': case 'Season': case 'Episode': return 'tv';
      case 'BoxSet': return 'collections';
      case 'Playlist': return 'playlist_play';
      case 'Genre': return 'theater_comedy';
      case 'Tag': return 'label';
      case 'Library': return 'folder';
      case 'Album': return 'album';
      case 'Artist': return 'person';
      case 'MusicGenre': return 'music_note';
      case 'Audio': return 'audiotrack';
      default: return 'videocam';
    }
  }

  function toSource(item) {
    if (item.special === 'Genre') {
      return { Kind: 'Genre', Genre: item.Name, ItemKinds: [], Weight: 1, DisplayName: item.Name };
    }
    if (item.special === 'Tag') {
      return { Kind: 'Tag', Tag: item.Name, ItemKinds: [], Weight: 1, DisplayName: item.Name };
    }
    if (item.special === 'Library') {
      return { Kind: 'Library', ItemId: item.Id, ItemKinds: [], Weight: 1, DisplayName: item.Name };
    }
    return { Kind: mapSourceKind(item.Kind), ItemId: item.Id, ItemKinds: [], Weight: 1, DisplayName: itemDisplayName(item) };
  }

  /** A toggle chip (kind filter) that works with the mouse and the keyboard. */
  function kindChip(label, active, onClick) {
    const chip = el('span', { className: 'tvs-chip toggle' + (active ? ' active' : ''), text: label, role: 'button', tabindex: '0' });
    chip.addEventListener('click', onClick);
    chip.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        onClick();
      }
    });
    return chip;
  }

  function mapSourceKind(itemKind) {
    return itemKind === 'Video' ? 'Movie' : itemKind;
  }

  function sourceKey(source) {
    if (source.Kind === 'Folder') {
      return 'Folder:' + String(source.Path || '').trim().replace(/[\\/]+$/, '').toLowerCase();
    }
    return source.Kind + ':' + (source.Kind === 'Genre' ? String(source.Genre || '').toLowerCase() : source.Kind === 'Tag' ? String(source.Tag || '').toLowerCase() : (source.ItemId || ''));
  }

  /** Expands a picked library item to its leaf playables (movies / episodes), depth-limited. */
  function expandToLeaves(item, depth) {
    const kind = item.Kind;
    if (kind === 'Movie' || kind === 'Episode' || kind === 'Video') {
      return Promise.resolve([item]);
    }
    if (depth > 3) {
      return Promise.resolve([]);
    }
    return api('GET', 'Library/Items/' + item.Id + '/Children').then(children => {
      const list = Array.isArray(children) ? children : [];
      return Promise.all(list.map(c => expandToLeaves(c, depth + 1))).then(groups => [].concat.apply([], groups));
    });
  }

  /** Inline editor for one source: season range / specials, movies-shows filter, weight; `changed` runs after each edit, `done` closes it. */
  function renderSourceEditor(source, changed, done) {
    const box = el('div', { className: 'tvs-source-editor' });
    const name = source.DisplayName || source.Genre || source.Tag || source.Path || '';
    box.appendChild(el('div', { className: 'title', text: 'Tune “' + name + '”' }));

    function numberField(label, value, onChange) {
      const input = el('input', { type: 'number', min: '1', max: '9999', step: '1', className: 'emby-input', placeholder: 'any' });
      input.value = value || '';
      input.addEventListener('change', () => {
        const n = parseInt(input.value, 10);
        onChange(n > 0 ? n : null);
        changed();
      });
      return el('label', { className: 'f' }, [el('span', { text: label }), input]);
    }

    if (source.Kind === 'Series') {
      box.appendChild(numberField('From season', source.SeasonFrom, n => { source.SeasonFrom = n; }));
      box.appendChild(numberField('To season', source.SeasonTo, n => { source.SeasonTo = n; }));
      const specials = el('input', { type: 'checkbox', className: 'emby-checkbox' });
      specials.checked = !!source.ExcludeSpecials;
      specials.addEventListener('change', () => { source.ExcludeSpecials = specials.checked; changed(); });
      box.appendChild(el('label', { className: 'f row' }, [specials, el('span', { text: 'Skip specials (season 0)' })]));
    }

    if (hasKindFilter(source)) {
      const select = el('select', { className: 'emby-select' }, [
        el('option', { value: 'Both', text: 'Movies and shows' }),
        el('option', { value: 'Movie', text: 'Movies only' }),
        el('option', { value: 'Episode', text: 'Shows only' })
      ]);
      select.value = kindFilterValue(source);
      select.addEventListener('change', () => {
        source.ItemKinds = select.value === 'Both' ? [] : [select.value];
        changed();
      });
      box.appendChild(el('label', { className: 'f' }, [el('span', { text: 'Content' }), select]));
    }

    if (hasTuningFilters(source)) {
      const rating = el('select', { className: 'emby-select' }, RATING_CHOICES.map(c => el('option', { value: c[0], text: c[1] })));
      rating.value = RATING_ALIAS[source.MaxRating] || source.MaxRating || '';
      const unrated = el('input', { type: 'checkbox', className: 'emby-checkbox' });
      unrated.checked = !!source.AllowUnrated;
      const unratedLabel = el('label', { className: 'f row' }, [unrated, el('span', { text: 'Allow unrated' })]);
      unratedLabel.hidden = !source.MaxRating;
      rating.addEventListener('change', () => {
        source.MaxRating = rating.value || null;
        unratedLabel.hidden = !source.MaxRating;
        changed();
      });
      unrated.addEventListener('change', () => { source.AllowUnrated = unrated.checked; changed(); });
      box.appendChild(el('label', { className: 'f' }, [el('span', { text: 'Max rating' }), rating]));
      box.appendChild(unratedLabel);
      box.appendChild(numberField('From year', source.YearFrom, n => { source.YearFrom = n; }));
      box.appendChild(numberField('To year', source.YearTo, n => { source.YearTo = n; }));
      const size = el('select', { className: 'emby-select' }, PICTURE_SIZES.map(c => el('option', { value: c[0], text: c[1] })));
      size.value = source.MinResolution || '';
      size.addEventListener('change', () => { source.MinResolution = size.value || null; changed(); });
      box.appendChild(el('label', { className: 'f', title: 'Take only files at least this large, by the size Jellyfin read from each file. "4K only" keeps a 4K channel from scaling smaller files up.' }, [el('span', { text: 'Picture' }), size]));
    }

    if (source.Kind === 'Folder') {
      box.appendChild(el('div', { className: 'tvs-secondary', text: 'Every video file in ' + (source.Path || 'the folder') + ' and its subfolders. The files are read straight from the disk, so there is nothing to filter on.' }));
    }

    // Audio and subtitle tracks for this source's items: an anime series can play in Japanese with English
    // subtitles burned in while the rest of the station keeps the station's language.
    const audio = languageSelect(source.AudioLanguage, 'Station default', v => { source.AudioLanguage = v; changed(); });
    const subs = languageSelect(source.SubtitleLanguage, 'Off', v => { source.SubtitleLanguage = v; onlyIfLabel.hidden = !v; changed(); });
    const onlyIf = el('input', { type: 'checkbox', className: 'emby-checkbox' });
    onlyIf.checked = !!source.SubtitlesOnlyIfAudioMissing;
    onlyIf.addEventListener('change', () => { source.SubtitlesOnlyIfAudioMissing = onlyIf.checked; changed(); });
    const onlyIfLabel = el('label', { className: 'f row' }, [onlyIf, el('span', { text: 'Only when the audio language is missing' })]);
    onlyIfLabel.hidden = !source.SubtitleLanguage;
    if (source.Kind !== 'Folder') {
      box.appendChild(el('label', { className: 'f', title: 'Which audio track to play when a file has more than one' }, [el('span', { text: 'Audio' }), audio.select]));
      box.appendChild(el('label', { className: 'f', title: 'Subtitles drawn into the picture for every viewer' }, [el('span', { text: 'Subtitles' }), subs.select]));
      box.appendChild(onlyIfLabel);
    }
    if (source.ItemId) {
      api('GET', 'Library/Items/' + source.ItemId + '/Languages').then(found => {
        if (found && Array.isArray(found.Audio) && found.Audio.length) { audio.fill(found.Audio); }
        if (found && Array.isArray(found.Subtitles)) { subs.fill(found.Subtitles); }
      }).catch(() => {});
    }

    const weight = el('select', { className: 'emby-select', title: 'How often this source appears compared with the others' });
    for (let w = 1; w <= 10; w++) {
      weight.appendChild(el('option', { value: String(w), text: w === 1 ? '×1 (normal)' : '×' + w }));
    }
    weight.value = String(source.Weight || 1);
    weight.addEventListener('change', () => { source.Weight = parseInt(weight.value, 10) || 1; changed(); });
    box.appendChild(el('label', { className: 'f' }, [el('span', { text: 'Weight' }), weight]));

    box.appendChild(el('button', { type: 'button', className: 'raised button-submit emby-button', text: 'Done', onClick: done }));
    return box;
  }

  /**
   * opts.container  – element to render into (cleared)
   * opts.mode       – 'sources' (produces ContentSource via onAdd/getSources/onRemove)
   *                   or 'items' (produces leaf LibraryItemDto[] via onAddItems)
   */
  function createPicker(opts) {
    const container = clear(opts.container);
    const mode = opts.mode || 'sources';
    const itemKinds = opts.kinds ? opts.kinds.slice() : mode === 'items'
      ? ['Movie', 'Series', 'Season', 'Episode', 'BoxSet', 'Playlist']
      : ['Movie', 'Series', 'BoxSet', 'Playlist'];
    const specials = opts.specials !== false && mode === 'sources';
    const tune = opts.tune !== false;
    const filter = { kinds: itemKinds.slice(), special: null };
    let lastResults = [];
    let searched = false;
    let requestSeq = 0;

    container.classList.add('tvs-picker');
    const chips = el('div', { className: 'tvs-chips tvs-selected' });
    const kindRow = el('div', { className: 'tvs-chips tvs-kinds' });
    const input = el('input', {
      type: 'text', className: 'emby-input', autocomplete: 'off',
      placeholder: opts.placeholder || (mode === 'items' ? 'Search movies, series, seasons, episodes, collections, playlists…' : 'Search the library…')
    });
    const inputWrap = el('div', { className: 'inputContainer' }, input);
    const status = el('div', { className: 'tvs-info' });
    const results = el('div', { className: 'tvs-results tvs-hidden' });

    if (mode === 'sources') {
      container.appendChild(chips);
    }
    container.appendChild(kindRow);
    container.appendChild(inputWrap);
    container.appendChild(status);
    container.appendChild(results);

    // A folder of clips on the server, for the pickers that take one: no Jellyfin library needed for the files.
    const folderInput = el('input', { type: 'text', className: 'emby-input', autocomplete: 'off', placeholder: 'Or a folder of clips on the server, e.g. /media/bumps' });
    const folderStatus = el('div', { className: 'tvs-info' });
    function addFolder() {
      const path = folderInput.value.trim();
      if (!path) {
        folderStatus.textContent = 'Type the path of the folder first.';
        return;
      }
      const source = { Kind: 'Folder', Path: path, ItemKinds: [], Weight: 1, DisplayName: path };
      if (isSelected(source)) {
        folderStatus.textContent = 'That folder is already added.';
        return;
      }
      folderStatus.textContent = 'Checking…';
      api('GET', 'Library/ClipFolder', undefined, { path: path }).then(info => {
        if (!info || !info.Exists) {
          folderStatus.textContent = 'The server has no folder at ' + ((info && info.ResolvedPath) || path) + '. Use the path as the Jellyfin server sees it (in a container, the path the folder is mounted at).';
          return;
        }
        opts.onAdd(source);
        folderInput.value = '';
        renderChips();
        folderStatus.textContent = info.Videos
          ? 'Added ' + info.ResolvedPath + ': ' + plural(info.Videos, 'video file') + '.'
          : 'Added ' + info.ResolvedPath + ', which holds no video files yet.';
      }).catch(err => readErrors(err).then(messages => {
        folderStatus.textContent = 'Could not check the folder: ' + messages.join(' ');
      }));
    }
    if (opts.folders && mode === 'sources') {
      folderInput.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          addFolder();
        }
      });
      container.appendChild(el('div', { className: 'tvs-folder-row' }, [el('div', { className: 'inputContainer' }, folderInput), textButton('Add folder', addFolder)]));
      container.appendChild(el('div', { className: 'fieldDescription', text: 'Every video file in the folder and its subfolders becomes a clip; Jellyfin needs no library for it. A name without a path means a folder under data/JellyStations/bumpers/ in the Jellyfin data folder. New files are picked up when the station’s content is refreshed (nightly, or Refresh content).' }));
      container.appendChild(folderStatus);
    }

    function renderKinds() {
      clear(kindRow);
      itemKinds.forEach(kind => {
        const active = filter.special === null && filter.kinds.indexOf(kind) >= 0;
        kindRow.appendChild(kindChip(KIND_LABEL[kind], active, () => {
          if (filter.special) {
            filter.special = null;
            filter.kinds = [kind];
          } else if (filter.kinds.indexOf(kind) >= 0) {
            filter.kinds = filter.kinds.filter(k => k !== kind);
            if (!filter.kinds.length) {
              filter.kinds = itemKinds.slice();
            }
          } else {
            filter.kinds.push(kind);
          }
          renderKinds();
          search();
        }));
      });
      if (specials) {
        ['Genre', 'Tag', 'Library'].forEach(special => {
          kindRow.appendChild(kindChip(KIND_LABEL[special], filter.special === special, () => {
            filter.special = filter.special === special ? null : special;
            if (filter.special === null) {
              filter.kinds = itemKinds.slice();
            }
            input.placeholder = SPECIAL_PLACEHOLDER[filter.special] || 'Search the library…';
            renderKinds();
            search();
          }));
        });
      }
    }

    let editing = -1;
    let coverageSeq = 0;
    const coverageCache = {};

    /**
     * Asks the server which of this section's wider sources (genre, tag, series, collection, playlist, library) already
     * play the given movies/episodes, then calls back with { itemId: 'Genre “Comedy”' } for the covered ones.
     * Answers are cached per (sources, ids); a stale answer is dropped when the sources change meanwhile.
     */
    function checkCoverage(ids, cb) {
      if (mode !== 'sources' || !ids.length) {
        return;
      }
      const wide = (opts.getSources() || []).filter(s => s.Kind !== 'Movie' && s.Kind !== 'Episode');
      if (!wide.length) {
        cb({});
        return;
      }
      const key = JSON.stringify([wide, ids.slice().sort()]);
      if (coverageCache[key]) {
        cb(coverageCache[key]);
        return;
      }
      const seq = ++coverageSeq;
      api('POST', 'Schedule/CoveredBy', { Draft: readDraft(), Sources: wide, ItemIds: ids }).then(list => {
        const map = {};
        (list || []).forEach(c => {
          map[c.ItemId] = (KIND_LABEL[c.Kind] || c.Kind) + ' “' + (c.Name || c.Label) + '”';
        });
        coverageCache[key] = map;
        if (seq === coverageSeq) {
          cb(map);
        }
      }).catch(() => { /* a note only; the picker works without it */ });
    }

    function renderChips() {
      if (mode !== 'sources') {
        return;
      }
      clear(chips);
      const sources = opts.getSources() || [];
      if (!sources.length) {
        editing = -1;
        chips.appendChild(el('span', { className: 'tvs-secondary', text: opts.emptyText || 'No content selected yet. Search below and press Add.' }));
        return;
      }
      if (editing >= sources.length) {
        editing = -1;
      }
      sources.forEach((source, index) => {
        normalizeSource(source);
        const badge = sourceBadge(source);
        const children = [
          el('span', { className: 'kind', text: KIND_LABEL[source.Kind] || source.Kind }),
          el('span', { className: 'label', text: source.DisplayName || source.Genre || source.Tag || source.Path || source.ItemId || '?' })
        ];
        if (badge) {
          children.push(el('span', { className: 'badge', text: badge }));
        }
        if (tune) {
          children.push(el('button', { type: 'button', title: 'Tune this source', 'aria-label': 'Tune', text: '✎', onClick: () => {
            editing = editing === index ? -1 : index;
            renderChips();
          } }));
        }
        children.push(el('button', { type: 'button', title: 'Remove', 'aria-label': 'Remove', text: '×', onClick: () => {
          opts.onRemove(index);
          editing = -1;
          renderChips();
          renderResults(lastResults);
        } }));
        const chip = el('span', { className: 'tvs-chip' + (editing === index ? ' editing' : '') }, children);
        chip.dataset.itemId = source.ItemId || '';
        chips.appendChild(chip);
        if (editing === index) {
          chips.appendChild(renderSourceEditor(source, renderChips, () => {
            editing = -1;
            renderChips();
          }));
        }
      });
      const picks = sources.filter(s => (s.Kind === 'Movie' || s.Kind === 'Episode') && s.ItemId).map(s => s.ItemId);
      checkCoverage(picks, map => {
        Array.prototype.forEach.call(chips.querySelectorAll('.tvs-chip'), chip => {
          const via = map[chip.dataset.itemId];
          if (!via) {
            return;
          }
          const note = el('span', { className: 'badge covered', text: 'also via ' + via,
            title: 'Already on this channel through ' + via + '. Keeping it here as well pins it: an excluded tag can never drop it.' });
          chip.insertBefore(note, chip.querySelector('button'));
        });
      });
    }

    function isSelected(candidate) {
      if (mode !== 'sources') {
        return false;
      }
      const key = sourceKey(candidate);
      return (opts.getSources() || []).some(s => sourceKey(s) === key);
    }

    function search() {
      const seq = ++requestSeq;
      const q = input.value.trim();
      const qLower = q.toLowerCase();
      searched = true;
      status.textContent = 'Searching…';
      let promise;
      if (filter.special === 'Genre') {
        promise = cachedList('genres', 'Library/Genres').then(genres => filterByName(genres, qLower)
          .map(g => ({ special: 'Genre', Id: 'genre:' + g.Name, Name: g.Name, Kind: 'Genre', meta: plural(g.MovieCount, 'movie') + ' · ' + plural(g.EpisodeCount, 'episode') })));
      } else if (filter.special === 'Tag') {
        promise = cachedList('tags', 'Library/Tags').then(tags => filterByName(tags, qLower)
          .map(t => ({ special: 'Tag', Id: 'tag:' + t.Name, Name: t.Name, Kind: 'Tag', meta: plural(t.MovieCount, 'movie') + ' · ' + t.SeriesCount + ' series' })));
      } else if (filter.special === 'Library') {
        promise = cachedList('libraries', 'Library/Libraries').then(libs => filterByName(libs, qLower)
          .map(l => ({ special: 'Library', Id: l.Id, Name: l.Name, Kind: 'Library', meta: l.CollectionType ? 'Type: ' + l.CollectionType : 'Mixed content' })));
      } else {
        promise = api('GET', 'Library/Search', undefined, { q: q, kinds: filter.kinds.join(','), limit: 50 })
          .then(list => Array.isArray(list) ? list : []);
      }
      promise.then(list => {
        if (seq !== requestSeq) {
          return;
        }
        lastResults = list;
        renderResults(list);
      }).catch(err => {
        if (seq !== requestSeq) {
          return;
        }
        readErrors(err).then(messages => {
          status.textContent = 'Search failed: ' + messages.join(' ');
          show(results, false);
        });
      });
    }

    const debouncedSearch = debounce(search, 300);

    function renderResults(list) {
      clear(results);
      show(results, true);
      if (!list.length) {
        status.textContent = '';
        results.appendChild(el('div', { className: 'tvs-msg', text: searched ? 'No matches.' : '' }));
        return;
      }
      status.textContent = plural(list.length, 'result') + (list.length >= 50 && !filter.special ? ' (showing the first 50 – refine your search)' : '');
      list.forEach(item => {
        const row = el('div', { className: 'tvs-result' });
        const url = item.special ? null : imageUrl(item);
        if (url) {
          row.appendChild(el('img', { className: 'tvs-thumb', src: url, alt: '', loading: 'lazy' }));
        } else {
          row.appendChild(el('div', { className: 'tvs-thumb placeholder' }, el('span', { className: 'material-icons ' + thumbIcon(item.Kind), 'aria-hidden': 'true' })));
        }
        const body = el('div', { className: 'body' }, [
          el('div', { className: 'tvs-ellipsis' }, [
            el('span', { text: item.special ? item.Name : itemDisplayName(item) }),
            badge(KIND_LABEL[item.Kind] || item.Kind, 'kind')
          ]),
          el('div', { className: 'tvs-secondary tvs-ellipsis', text: item.special ? item.meta : itemMeta(item) })
        ]);
        row.appendChild(body);
        const selected = isSelected(toSource(item));
        const addButton = textButton(selected ? 'Added' : 'Add', () => add(item, addButton));
        addButton.disabled = selected;
        row.appendChild(addButton);
        row.dataset.itemId = item.special ? '' : item.Id;
        results.appendChild(row);
      });
      const movies = list.filter(i => !i.special && (i.Kind === 'Movie' || i.Kind === 'Episode')).map(i => i.Id);
      checkCoverage(movies, map => {
        Array.prototype.forEach.call(results.querySelectorAll('.tvs-result'), row => {
          const via = map[row.dataset.itemId];
          if (!via || row.querySelector('.tvs-covered')) {
            return;
          }
          row.querySelector('.body').appendChild(el('div', { className: 'tvs-secondary tvs-ellipsis tvs-covered',
            text: 'Already included via ' + via,
            title: 'This already plays here through ' + via + '. Adding it by itself as well pins it so an excluded tag can never drop it.' }));
        });
      });
    }

    function add(item, button) {
      if (mode === 'sources') {
        const source = toSource(item);
        if (isSelected(source)) {
          return;
        }
        opts.onAdd(source);
        renderChips();
        renderResults(lastResults);
        return;
      }
      button.disabled = true;
      button.firstChild.textContent = 'Adding…';
      expandToLeaves(item, 0).then(leaves => {
        if (!leaves.length) {
          toast('“' + item.Name + '” contains no playable items.');
        } else {
          opts.onAddItems(leaves);
          toast('Added ' + plural(leaves.length, 'item') + ' to the lineup.');
        }
      }).catch(err => alertErrors(err, 'Could not add items')).then(() => {
        button.disabled = false;
        button.firstChild.textContent = 'Add';
      });
    }

    input.addEventListener('input', debouncedSearch);
    input.addEventListener('focus', () => {
      if (!searched) {
        search();
      }
    });
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        search();
      }
    });

    renderKinds();
    renderChips();
  }

  // ------------------------------------------------------------------------------------------
  // Encoding profile form (shared by Settings and the per-station override)
  // ------------------------------------------------------------------------------------------

  function defaultEncoding() {
    return {
      Width: 1280, Height: 720, Fps: 30, VideoBitrateKbps: 3500, AudioBitrateKbps: 160,
      VideoEncoder: 'libx264', OutputRange: 'sdr', Preset: 'veryfast', H264Profile: 'high', H264Level: '4.1', GopSeconds: 2,
      HardwareDecode: 'auto', HardwareDevice: '', Deinterlace: 'auto', Scaler: 'bicubic',
      ExtraInputArgs: '', ExtraOutputArgs: '', AudioLanguagePreference: 'eng'
    };
  }

  // The bitrate guide by picture size, as EncodingProfile.BitrateGuide on the server: [more than this many pixels,
  // low and suits for H.264, low and suits for HEVC], kbps at up to 30 fps.
  const BITRATE_GUIDE = [
    [2560 * 1440, 10000, 30000, 10000, 20000],
    [1920 * 1080, 6000, 12000, 4000, 8000],
    [1280 * 720, 3000, 8000, 2000, 5000],
    [854 * 480, 1500, 3500, 1000, 2500],
    [0, 600, 1500, 400, 1000]
  ];

  function isHevcEncoder(name) {
    const encoder = String(name || '').trim();
    return encoder.toLowerCase().indexOf('hevc') === 0 || encoder.indexOf('265') >= 0;
  }

  /**
   * The video bitrates (kbps) the guide gives a size, frame rate and codec, as EncodingProfile.BitrateGuideFor on the
   * server: under low the picture is starved, from excess up the bitrate only costs bandwidth, and target is the
   * figure to aim for (HEVC's on a 4K profile, whose H.264 encoder the form says to replace).
   */
  function bitrateGuide(width, height, fps, hevc) {
    const row = BITRATE_GUIDE.find(r => width * height > r[0]) || BITRATE_GUIDE[BITRATE_GUIDE.length - 1];
    const factor = fps >= 50 ? 1.5 : 1;
    const suits = Math.round((hevc ? row[4] : row[2]) * factor);
    const uhd = width * height > 2560 * 1440;
    return {
      low: Math.round((hevc ? row[3] : row[1]) * factor),
      excess: Math.round(suits * 2.5),
      target: uhd && !hevc ? Math.round(suits * 2 / 3) : suits
    };
  }

  /** What is likely to disappoint on an encoding profile; the same sentences as EncodingProfile.Concerns on the server. */
  function encodingConcerns(e) {
    const concerns = [];
    const width = parseInt(e.Width, 10) || 0;
    const height = parseInt(e.Height, 10) || 0;
    const fps = parseInt(e.Fps, 10) || 0;
    const video = parseInt(e.VideoBitrateKbps, 10);
    const audio = parseInt(e.AudioBitrateKbps, 10);
    if (!(width > 0 && height > 0)) {
      return concerns;
    }
    const encoder = String(e.VideoEncoder || '').trim();
    const hevc = isHevcEncoder(encoder);
    const uhd = width * height > 2560 * 1440;
    const label = (uhd ? '4K' : height + 'p') + (fps >= 50 ? fps : '');
    if (uhd && encoder && !hevc) {
      concerns.push('4K with ' + encoder + ' is H.264, which few players take at this size, so most viewers get a Jellyfin transcode. Pick an HEVC encoder.');
    }
    const guide = bitrateGuide(width, height, fps, hevc);
    const target = 'Around ' + guide.target + ' kbps suits ' + label + (uhd || hevc ? ' HEVC' : '') + '.';
    if (isFinite(video)) {
      if (video < guide.low) {
        concerns.push(label + ' at ' + video + ' kbps will look soft and blocky. ' + target);
      } else if (video >= guide.excess) {
        concerns.push(label + ' at ' + video + " kbps is more than the picture can use; it only makes every client's download and Jellyfin's transcodes larger. " + target);
      }
    }
    if (isFinite(audio) && audio < 96) {
      concerns.push('Audio at ' + audio + ' kbps will sound thin. 128 kbps or more suits AAC stereo.');
    }
    return concerns;
  }

  function createEncodingForm(container, prefix) {
    const p = prefix + '_';
    container.innerHTML =
      '<div id="' + p + 'concerns"></div>' +
      '<div class="tvs-grid2">' +
        selectHtml(p + 'res', 'Resolution', RESOLUTIONS, 'Every program is scaled (letterboxed) to this size; smaller sources are scaled up. 4K wants an HEVC encoder and a much higher bitrate, and clients that cannot play it get a Jellyfin transcode. Picking a size also moves the video bitrate to the figure that suits it, unless you have set your own.') +
        '<div class="tvs-grid2">' +
          inputHtml(p + 'width', 'Width', 'number', { min: 16, max: 7680, step: 2 }) +
          inputHtml(p + 'height', 'Height', 'number', { min: 16, max: 4320, step: 2 }) +
        '</div>' +
        inputHtml(p + 'fps', 'Frame rate (fps)', 'number', { min: 1, max: 120, step: 1 }, 'Constant output frame rate. 24 suits a film station (most movies are 23.976 fps and judder when converted to 30); 30 suits series; 60 only for 60 fps sources.') +
        selectHtml(p + 'deint', 'Deinterlacing', DEINTERLACE_MODES, 'Interlaced files (DVD rips, broadcast captures) are deinterlaced before scaling, so the combing never reaches the stream. "When the file is interlaced" goes by the flags Jellyfin probed and, for files flagged progressive, by a look at the picture itself (Picture check on the Status page lists what it found); "Always" deinterlaces every file; "Off" plays them as they are. Standard-definition files cost almost nothing; 1080i costs some CPU per station. On a 50 or 60 fps profile every field becomes a frame, so video-shot material keeps its motion.') +
        selectHtml(p + 'scaler', 'Scaling', SCALERS, 'How a program is resized to the channel\'s picture size, whether it is scaled up or down. Bicubic is the usual choice. Lanczos keeps more edge detail, most visible when a smaller source is scaled up, at close to twice the scaling work and with faint halos on very hard edges such as subtitles and cartoons. Spline is smooth and the costliest; bilinear is the softest. None adds detail the file does not have, and the cost is small next to the encode.') +
        inputHtml(p + 'gop', 'Keyframe interval (seconds)', 'number', { min: 1, max: 30, step: 1 }, 'GOP length. Shorter makes channel changes faster at a small bitrate cost.') +
        inputHtml(p + 'vbr', 'Video bitrate (kbps)', 'number', { min: 100, max: 100000, step: 50 }, 'Target bitrate for the video stream. 3500 is plenty for 720p and 8000 for 1080p, and 4K HEVC wants around 20000; more only inflates every client\'s download and Jellyfin\'s transcodes.') +
        inputHtml(p + 'abr', 'Audio bitrate (kbps)', 'number', { min: 32, max: 1024, step: 8 }, 'AAC audio bitrate.') +
        selectHtml(p + 'enc', 'Video encoder', ENCODERS, 'Hardware encoders need the matching drivers and may need extra input arguments (e.g. -hwaccel).') +
        inputHtml(p + 'encCustom', 'Custom encoder name', 'text', {}, 'Exact ffmpeg encoder name, e.g. h264_amf or hevc_amf.') +
        selectHtml(p + 'range', 'Output', OUTPUT_RANGES, 'SDR: 8-bit BT.709, plays everywhere. HDR10: the whole channel is 10-bit BT.2020 PQ HEVC Main 10. HDR sources keep their range, SDR programs, slates, cards and weather screens are converted into it at SDR brightness; needs an HEVC encoder, HDR-capable clients direct play it and Jellyfin tone maps it for the rest (turn on tone mapping under Dashboard > Playback > Transcoding).') +
        inputHtml(p + 'preset', 'Preset', 'text', {}, 'Speed/quality preset. libx264, libx265 and Quick Sync take ultrafast … veryslow (Quick Sync has veryfast … veryslow; ultrafast and superfast become veryfast). NVENC takes p1 … p7, x264 words are translated (veryfast is p2). VA-API, AMF and VideoToolbox have no preset. Leave blank for the encoder default.') +
        inputHtml(p + 'profile', 'H.264 profile', 'text', {}, 'baseline, main or high (libx264 only; HEVC encoders take main, or main10 on an HDR10 profile).') +
        inputHtml(p + 'level', 'H.264 level', 'text', {}, 'For example 4.1 (libx264 only). Raised by itself when the resolution and frame rate need more: 4.2 for 1080p at 60 fps, 5.1 for 4K.') +
        inputHtml(p + 'lang', 'Preferred audio language', 'text', { maxlength: 3 }, 'ISO 639-2 code (eng, spa, jpn…) used to pick the audio track when compiling.') +
        selectHtml(p + 'hwdec', 'Hardware decoding', HW_DECODERS, 'Decodes the source on the GPU (the heavy part for 4K HEVC); scaling, HDR tone mapping and the logo still run in software. "Follow Jellyfin" uses Dashboard > Playback > Transcoding. ffmpeg falls back to software when the device cannot be used.') +
        inputHtml(p + 'hwdev', 'Hardware device', 'text', {}, 'Render node or adapter for decoding and VA-API encoding, e.g. /dev/dri/renderD128. Empty uses the device Jellyfin is configured with.') +
      '</div>' +
      inputHtml(p + 'inArgs', 'Extra input arguments', 'text', {}, 'Inserted before the input, e.g. -hwaccel cuda -hwaccel_output_format cuda.') +
      inputHtml(p + 'outArgs', 'Extra output arguments', 'text', {}, 'Appended after the output options.');

    const q = id => container.querySelector('#' + p + id);
    const encoderNames = ENCODERS.map(e => e[0]).filter(e => e !== 'custom');

    function syncResolutionSelect() {
      const key = q('width').value + 'x' + q('height').value;
      q('res').value = RESOLUTIONS.some(r => r[0] === key) ? key : 'custom';
    }

    function syncEncoderVisibility() {
      show(q('encCustom').parentNode, q('enc').value === 'custom');
    }

    q('res').addEventListener('change', () => {
      const value = q('res').value;
      if (value !== 'custom') {
        const parts = value.split('x');
        followBitrate(parseInt(parts[0], 10), parseInt(parts[1], 10));
        q('width').value = parts[0];
        q('height').value = parts[1];
      }
    });

    // Picking a size moves the video bitrate to the figure that suits it, as long as the bitrate is still a
    // suggested one: the figure the guide gives the profile as loaded or as last typed, the shipped default, or one
    // this form put there. A bitrate the user chose themselves is left alone, whatever size is picked later; the
    // note above the form speaks up if it is off.
    let bitrateFollows = false;

    function currentEncoder() {
      return q('enc').value === 'custom' ? q('encCustom').value : q('enc').value;
    }

    function holdsSuggestedBitrate() {
      const width = parseInt(q('width').value, 10) || 0;
      const height = parseInt(q('height').value, 10) || 0;
      const current = parseInt(q('vbr').value, 10);
      if (!(width > 0 && height > 0)) {
        return false;
      }
      const shipped = defaultEncoding();
      return current === bitrateGuide(width, height, parseInt(q('fps').value, 10) || 0, isHevcEncoder(currentEncoder())).target
        || (width === shipped.Width && height === shipped.Height && current === shipped.VideoBitrateKbps);
    }

    function followBitrate(width, height) {
      if (bitrateFollows && width > 0 && height > 0) {
        q('vbr').value = bitrateGuide(width, height, parseInt(q('fps').value, 10) || 0, isHevcEncoder(currentEncoder())).target;
      }
    }

    q('vbr').addEventListener('input', () => { bitrateFollows = holdsSuggestedBitrate(); });
    q('width').addEventListener('input', syncResolutionSelect);
    q('height').addEventListener('input', syncResolutionSelect);
    q('enc').addEventListener('change', syncEncoderVisibility);

    // The 4K warnings follow every edit; these listeners run after the ones above, so the size is already in place.
    function syncConcerns() {
      const box = clear(q('concerns'));
      encodingConcerns(form.get()).forEach(text => box.appendChild(el('div', { className: 'tvs-problem warn', text: text })));
    }
    container.addEventListener('input', syncConcerns);
    container.addEventListener('change', syncConcerns);

    const form = {
      set(profile) {
        const e = Object.assign(defaultEncoding(), profile || {});
        q('width').value = e.Width;
        q('height').value = e.Height;
        syncResolutionSelect();
        q('fps').value = e.Fps;
        q('gop').value = e.GopSeconds;
        q('vbr').value = e.VideoBitrateKbps;
        q('abr').value = e.AudioBitrateKbps;
        if (encoderNames.indexOf(e.VideoEncoder) >= 0) {
          q('enc').value = e.VideoEncoder;
          q('encCustom').value = '';
        } else {
          q('enc').value = 'custom';
          q('encCustom').value = e.VideoEncoder || '';
        }
        syncEncoderVisibility();
        const range = String(e.OutputRange || 'sdr').toLowerCase();
        q('range').value = OUTPUT_RANGES.some(o => o[0] === range) ? range : 'sdr';
        q('preset').value = e.Preset || '';
        q('profile').value = e.H264Profile || '';
        q('level').value = e.H264Level || '';
        q('lang').value = e.AudioLanguagePreference || '';
        const hw = e.HardwareDecode == null ? 'auto' : String(e.HardwareDecode).trim().toLowerCase();
        q('hwdec').value = HW_DECODERS.some(o => o[0] === hw) ? hw : 'auto';
        q('hwdev').value = e.HardwareDevice || '';
        const deint = e.Deinterlace == null ? 'auto' : String(e.Deinterlace).trim().toLowerCase();
        q('deint').value = DEINTERLACE_MODES.some(o => o[0] === deint) ? deint : 'auto';
        const scaler = String(e.Scaler || '').trim().toLowerCase();
        q('scaler').value = SCALERS.some(o => o[0] === scaler) ? scaler : 'bicubic';
        q('inArgs').value = e.ExtraInputArgs || '';
        q('outArgs').value = e.ExtraOutputArgs || '';
        bitrateFollows = holdsSuggestedBitrate();
        syncConcerns();
      },
      get() {
        const encoder = q('enc').value === 'custom' ? q('encCustom').value.trim() : q('enc').value;
        return {
          Width: parseInt(q('width').value, 10) || 0,
          Height: parseInt(q('height').value, 10) || 0,
          Fps: parseInt(q('fps').value, 10) || 0,
          VideoBitrateKbps: parseInt(q('vbr').value, 10) || 0,
          AudioBitrateKbps: parseInt(q('abr').value, 10) || 0,
          VideoEncoder: encoder,
          OutputRange: q('range').value,
          Preset: q('preset').value.trim(),
          H264Profile: q('profile').value.trim(),
          H264Level: q('level').value.trim(),
          GopSeconds: parseInt(q('gop').value, 10) || 0,
          HardwareDecode: q('hwdec').value,
          HardwareDevice: q('hwdev').value.trim(),
          Deinterlace: q('deint').value,
          Scaler: q('scaler').value,
          ExtraInputArgs: q('inArgs').value.trim(),
          ExtraOutputArgs: q('outArgs').value.trim(),
          AudioLanguagePreference: q('lang').value.trim()
        };
      }
    };
    return form;
  }

  // ------------------------------------------------------------------------------------------
  // Settings
  // ------------------------------------------------------------------------------------------

  function openSettings() {
    withBusy('Could not load settings', () => api('GET', 'Settings').then(settings => {
      state.settings = settings || {};
      renderSettings(state.settings);
      showView('settings');
    }));
  }

  function renderSettings(s) {
    renderErrorBox($('#tvsSettingsErrors'), null);
    if (!state.settingsEncoding) {
      state.settingsEncoding = createEncodingForm($('#tvsSettingsEncoding'), 'tvsGlEnc');
    }
    state.settingsEncoding.set(s.DefaultEncoding || defaultEncoding());
    if (!state.settingsOverlay) {
      state.settingsOverlay = createLogoBugForm($('#tvsSettingsOverlay'), 'tvsGlOverlay');
      state.settingsUpNext = createUpNextForm($('#tvsSettingsUpNext'), 'tvsGlUpNext');
    }
    state.settingsOverlay.set(s.LogoOverlay);
    state.settingsUpNext.set(s.UpNextCard);
    renderOverrideCounts();
    const pad = s.NewStationPadding;
    setVal('#tvsNewPadding', !pad ? '' : pad.ByLength ? 'length' : String(pad.GridMinutes || 0));
    setVal('#tvsLinger', s.LingerSeconds !== undefined ? s.LingerSeconds : 30);
    setVal('#tvsIdleStop', s.IdleStopSeconds !== undefined ? s.IdleStopSeconds : 120);
    setVal('#tvsMaxSessions', s.MaxConcurrentSessions !== undefined ? s.MaxConcurrentSessions : 4);
    setVal('#tvsFfmpegPath', s.FfmpegPathOverride || '');
    setVal('#tvsMaxGuideDays', s.MaxGuideDays !== undefined ? s.MaxGuideDays : 21);
    const color = /^#[0-9a-f]{6}$/i.test(s.SlateBackgroundColor || '') ? s.SlateBackgroundColor : '#101010';
    setVal('#tvsSlateColor', color);
    $('#tvsSlateColorText').textContent = color;
    setChecked('#tvsShowText', s.ShowTextOnSlate !== false);
    setChecked('#tvsShowLogo', s.ShowLogoOnSlate !== false);
    setVal('#tvsGlobalExcludedTags', Array.isArray(s.ExcludedTags) ? s.ExcludedTags.join(', ') : '');
    renderHouseholdUsers(Array.isArray(s.HouseholdUserIds) ? s.HouseholdUserIds : []);
    renderExcludedLibraries(Array.isArray(s.ExcludedLibraryIds) ? s.ExcludedLibraryIds : []);
    setVal('#tvsHideAddedAfter', s.HideAddedAfter || '');
    const sug = s.Suggestions || {};
    SUGGESTION_FIELDS.forEach(f => setVal(f.id, sug[f.key] !== undefined && sug[f.key] !== null ? sug[f.key] : f.fallback));
    renderTemplateRows('BlockTemplates', Array.isArray(s.BlockTemplates) ? s.BlockTemplates : []);
    renderTemplateRows('StationTemplates', Array.isArray(s.StationTemplates) ? s.StationTemplates : []);
    renderTemplateRows('WeekLayouts', Array.isArray(s.WeekLayouts) ? s.WeekLayouts : []);
  }

  /** How many stations set their own bug or card, next to the "Use on every station" buttons. */
  function renderOverrideCounts() {
    [['OwnLogoOverlay', '#tvsOverlayOwnCount', '#tvsBtnOverlayAll', 'logo bug'], ['OwnUpNextCard', '#tvsUpNextOwnCount', '#tvsBtnUpNextAll', 'card']].forEach(([key, countSel, buttonSel, what]) => {
      const own = state.stations.filter(st => st[key]).length;
      $(countSel).textContent = own === 0
        ? 'Every station follows this default.'
        : own + (own === 1 ? ' station sets its own ' : ' stations set their own ') + what + '.';
      show($(buttonSel), own > 0);
    });
  }

  /** Drops every station's own logo bug or card so all of them follow the default just saved or shown. */
  function clearOverrides(kind) {
    withBusy('Could not update the stations', () => api('POST', 'Settings/ClearOverrides/' + kind).then(result => {
      const n = result && result.Changed ? result.Changed : 0;
      toast(n === 0 ? 'Every station already follows the default.' : n + (n === 1 ? ' station now follows' : ' stations now follow') + ' the default.');
      return api('GET', 'Stations').then(list => {
        state.stations = Array.isArray(list) ? list : [];
        renderOverrideCounts();
      });
    }));
  }

  /** The suggestion minimums on the Settings page: input, GlobalSettings.Suggestions property, default. */
  const SUGGESTION_FIELDS = [
    { id: '#tvsSugGenre', key: 'GenreMinHours', fallback: 8, label: 'A genre' },
    { id: '#tvsSugSeries', key: 'SeriesMinEpisodes', fallback: 20, whole: true, label: 'A series of its own' },
    { id: '#tvsSugKids', key: 'KidsMinHours', fallback: 4, label: 'Kids TV' },
    { id: '#tvsSugFamily', key: 'FamilyMoviesMinHours', fallback: 6, label: 'Family Movies' },
    { id: '#tvsSugDecade', key: 'DecadeMinHours', fallback: 8, label: 'A decade' },
    { id: '#tvsSugClassics', key: 'ClassicsMinHours', fallback: 8, label: 'Classic Movies' },
    { id: '#tvsSugClassicsYear', key: 'ClassicsBeforeYear', fallback: 1970, whole: true, label: 'Classics are older than' },
    { id: '#tvsSugComfort', key: 'ComfortMinHours', fallback: 6, label: 'Comfort Reruns (hours)' },
    { id: '#tvsSugComfortSeries', key: 'ComfortMinSeries', fallback: 3, whole: true, label: 'Comfort Reruns (shows)' },
    { id: '#tvsSugFranchise', key: 'FranchiseMinTitles', fallback: 3, whole: true, label: 'A franchise marathon' },
    { id: '#tvsSugCollection', key: 'CollectionMinItems', fallback: 2, whole: true, label: 'A collection' },
    { id: '#tvsSugSeasonal', key: 'SeasonalMinHours', fallback: 1, label: 'A seasonal channel' },
    { id: '#tvsSugLeftovers', key: 'LeftoversMinHours', fallback: 4, label: 'Everything Else' }
  ];

  /**
   * The "Our household" tick list on the Settings page: every Jellyfin user, those in the saved list ticked. The user
   * list is fetched once; ids are compared without dashes or case so a saved id always finds its box.
   */
  function renderHouseholdUsers(ids) {
    const host = clear($('#tvsHouseholdUsers'));
    const key = id => String(id || '').replace(/-/g, '').toLowerCase();
    const selected = {};
    ids.forEach(id => { selected[key(id)] = true; });
    const draw = users => {
      show($('#tvsHouseholdEmpty'), !users.length);
      users.forEach(u => {
        const box = el('input', { type: 'checkbox', value: u.Id });
        box.checked = !!selected[key(u.Id)];
        host.appendChild(el('label', { className: 'tvs-day', title: 'Read this user\'s play history' }, [box, el('span', { text: u.Name })]));
      });
    };
    if (state.householdUsers) {
      draw(state.householdUsers);
      return;
    }
    api('GET', 'Household/Users').then(list => {
      state.householdUsers = Array.isArray(list) ? list : [];
      draw(state.householdUsers);
    }).catch(() => draw([]));
  }

  /** Settings, Content rules: one checkbox per video library; ticked = left out of whole-server searches. */
  function renderExcludedLibraries(ids) {
    renderLibraryChecks('#tvsExcludedLibraries', '#tvsExcludedLibrariesEmpty', ids);
  }

  /** The library ids ticked in a list drawn by renderLibraryChecks; `fallback` while the list has not drawn yet. */
  function checkedLibraries(hostSel, fallback) {
    const boxes = $all(hostSel + ' input[type="checkbox"]');
    return boxes.length ? boxes.filter(b => b.checked).map(b => b.value) : (fallback || []);
  }

  /** One checkbox per video library under hostSel, ticked for `ids`. */
  function renderLibraryChecks(hostSel, emptySel, ids) {
    const host = clear($(hostSel));
    // A newer draw (another station opened meanwhile) wins; an older one that resolves late draws nothing.
    const gen = String((parseInt(host.getAttribute('data-gen'), 10) || 0) + 1);
    host.setAttribute('data-gen', gen);
    const key = id => String(id || '').replace(/-/g, '').toLowerCase();
    const selected = {};
    ids.forEach(id => { selected[key(id)] = true; });
    // Libraries that hold no programs (music, books, photos) are never searched by a station, so they are not offered.
    const notVideo = { music: 1, books: 1, photos: 1, playlists: 1, boxsets: 1, livetv: 1 };
    cachedList('libraries', 'Library/Libraries').then(libs => {
      if (host.getAttribute('data-gen') !== gen) {
        return;
      }
      const list = libs.filter(l => !notVideo[String(l.CollectionType || '').toLowerCase()] || selected[key(l.Id)]);
      show($(emptySel), !list.length);
      list.forEach(l => {
        const box = el('input', { type: 'checkbox', value: l.Id });
        box.checked = !!selected[key(l.Id)];
        host.appendChild(el('label', { className: 'tvs-day', title: 'Leave this library out' }, [box, el('span', { text: l.Name })]));
      });
    }).catch(() => show($(emptySel), true));
  }

  function saveSettings() {
    const suggestions = {};
    const suggestionErrors = [];
    SUGGESTION_FIELDS.forEach(f => {
      const n = f.whole ? parseInt(val(f.id), 10) : parseFloat(val(f.id));
      if (isNaN(n) || n <= 0) {
        suggestionErrors.push('Station suggestions: \u201c' + f.label + '\u201d must be a number above 0.');
      }
      suggestions[f.key] = n;
    });
    const newPadding = val('#tvsNewPadding');
    const payload = {
      NewStationPadding: newPadding === '' ? null : { ByLength: newPadding === 'length', GridMinutes: newPadding === 'length' ? 0 : (parseInt(newPadding, 10) || 0) },
      DefaultEncoding: state.settingsEncoding.get(),
      LogoOverlay: state.settingsOverlay.get(),
      UpNextCard: state.settingsUpNext.get(),
      LingerSeconds: parseInt(val('#tvsLinger'), 10),
      IdleStopSeconds: parseInt(val('#tvsIdleStop'), 10),
      MaxGuideDays: parseInt(val('#tvsMaxGuideDays'), 10),
      FfmpegPathOverride: val('#tvsFfmpegPath').trim() || null,
      MaxConcurrentSessions: parseInt(val('#tvsMaxSessions'), 10),
      SlateBackgroundColor: val('#tvsSlateColor') || '#101010',
      ShowTextOnSlate: checked('#tvsShowText'),
      ShowLogoOnSlate: checked('#tvsShowLogo'),
      ExcludedTags: parseTagList(val('#tvsGlobalExcludedTags')),
      HouseholdUserIds: Array.from($all('#tvsHouseholdUsers input[type="checkbox"]')).filter(b => b.checked).map(b => b.value),
      // Before the library list has drawn (or if it failed), keep what was saved rather than clearing it.
      ExcludedLibraryIds: checkedLibraries('#tvsExcludedLibraries', state.settings && state.settings.ExcludedLibraryIds),
      HideAddedAfter: val('#tvsHideAddedAfter') || null,
      Suggestions: suggestions
      // Block and station templates are kept server side; PUT Settings leaves them as they are.
    };
    const errors = suggestionErrors;
    // A half-typed date reads as empty, which would switch the cutoff off without saying so.
    if ($('#tvsHideAddedAfter').validity.badInput) {
      errors.push('Hide shows and movies added after must be a whole date, or empty.');
    }
    if (isNaN(payload.LingerSeconds)) {
      errors.push('Linger seconds must be a number.');
    }
    if (isNaN(payload.IdleStopSeconds)) {
      errors.push('Stop an unwatched stream after must be a number.');
    }
    if (isNaN(payload.MaxGuideDays)) {
      errors.push('Max guide days must be a number.');
    }
    if (isNaN(payload.MaxConcurrentSessions)) {
      errors.push('Max concurrent sessions must be a number.');
    }
    const box = $('#tvsSettingsErrors');
    if (errors.length) {
      renderErrorBox(box, errors);
      return;
    }
    renderErrorBox(box, null);
    loading(true);
    api('PUT', 'Settings', payload).then(saved => {
      state.settings = saved || Object.assign({}, state.settings, payload);
      toast('Settings saved.');
      showView('list');
      return loadStations();
    }).catch(showErrorsIn(box)).then(() => loading(false));
  }

  // ------------------------------------------------------------------------------------------
  // Status
  // ------------------------------------------------------------------------------------------

  function openStatus() {
    showView('status');
    loadStatus(true);
    loadHardware(false);
    startStatusTimer();
  }

  // ------------------------------------------------------------------------------------------
  // Hardware: capabilities and the decode/encode test
  // ------------------------------------------------------------------------------------------

  const HW_TEST_DECODERS = [['profile', "The station's own setting"]].concat(HW_DECODERS);

  function loadHardware(refresh) {
    const info = $('#tvsHardwareInfo');
    if (!info) {
      return Promise.resolve();
    }
    const stationsReady = state.stations.length ? Promise.resolve(state.stations) : api('GET', 'Stations').then(list => {
      state.stations = Array.isArray(list) ? list : [];
      return state.stations;
    });
    return Promise.all([api('GET', 'Hardware', undefined, refresh ? { refresh: true } : undefined), stationsReady]).then(results => {
      renderHardware(results[0] || {});
      fillHardwareTestSelects();
    }).catch(err => {
      clear(info);
      readErrors(err).then(messages => {
        const notes = clear($('#tvsHardwareNotes'));
        notes.appendChild(el('div', { className: 'tvs-problem bad', text: 'Could not read the hardware picture: ' + messages.join(' ') }));
      });
    });
  }

  function renderHardware(h) {
    const info = clear($('#tvsHardwareInfo'));
    const kv = (label, value) => appendKv(info, label, value);
    const decoderLabel = kind => {
      const found = HW_DECODERS.find(o => o[0] === kind);
      return found ? found[1] : kind;
    };
    const jfDevice = h.JellyfinQsvDevice || h.JellyfinVaapiDevice;
    kv('Jellyfin transcoding', (h.JellyfinAcceleration || 'none') + (jfDevice ? ' on ' + jfDevice : ''));
    kv('Default profile decodes with', h.DefaultDecoder
      ? el('span', null, [el('span', { className: 'tvs-ok', text: decoderLabel(h.DefaultDecoder) }), el('span', { className: 'tvs-secondary', text: h.DefaultDevice ? ' on ' + h.DefaultDevice : ' (driver default device)' })])
      : el('span', { className: 'tvs-secondary', text: 'software' }));
    kv('Default profile encodes with', h.DefaultEncoder || '');
    kv('Server', (h.Os || '') + ', ' + (h.CpuCores || '?') + ' CPU cores' + (h.CanInspectProcesses ? '' : ' (cannot inspect which device a process holds open on this OS)'));
    if (h.Os === 'linux') {
      kv('GPU nodes', (h.DrmNodes || []).length ? (h.DrmNodes || []).join(', ') : el('span', { className: 'tvs-bad', text: 'none visible (/dev/dri is empty or absent)' }));
    }
    kv('ffmpeg', h.FfmpegError ? el('span', { className: 'tvs-bad', text: h.FfmpegError }) : (h.FfmpegVersion || h.FfmpegPath || ''));
    if (!h.FfmpegError) {
      kv('Hardware decoders in ffmpeg', (h.Hwaccels || []).length ? (h.Hwaccels || []).join(', ') : el('span', { className: 'tvs-bad', text: 'none' }));
      kv('H.264 encoders in ffmpeg', (h.H264Encoders || []).join(', '));
      kv('HEVC encoders in ffmpeg (for HDR10 channels)', (h.HevcEncoders || []).length ? (h.HevcEncoders || []).join(', ') : el('span', { className: 'tvs-bad', text: 'none' }));
      kv('HDR tone mapping filters', h.HasTonemap ? el('span', { className: 'tvs-ok', text: 'zscale + tonemap present' }) : el('span', { className: 'tvs-bad', text: 'missing' }));
    }
    const notes = clear($('#tvsHardwareNotes'));
    (h.Notes || []).forEach(note => notes.appendChild(el('div', { className: 'tvs-problem warn', text: note })));
  }

  function fillHardwareTestSelects() {
    const stationSelect = $('#tvsHwTestStation');
    const decoderSelect = $('#tvsHwTestDecoder');
    if (!stationSelect || !decoderSelect) {
      return;
    }
    const keepStation = stationSelect.value;
    clear(stationSelect);
    stationSelect.appendChild(el('option', { value: '', text: 'Any station with a playable file' }));
    state.stations.slice().sort(channelSort).forEach(s => {
      stationSelect.appendChild(el('option', { value: s.Id, text: channelLabel(s) }));
    });
    if (keepStation && state.stations.some(s => s.Id === keepStation)) {
      stationSelect.value = keepStation;
    }
    if (!decoderSelect.options.length) {
      HW_TEST_DECODERS.forEach(o => decoderSelect.appendChild(el('option', { value: o[0], text: o[1] })));
    }
  }

  function runHardwareTest() {
    const button = $('#tvsBtnHwTest');
    const box = clear($('#tvsHwTestResult'));
    const body = { Seconds: 5 };
    const stationId = val('#tvsHwTestStation');
    if (stationId) {
      body.StationId = stationId;
    }
    const decoder = val('#tvsHwTestDecoder');
    if (decoder !== 'profile') {
      body.HardwareDecode = decoder;
    }
    box.appendChild(el('div', { className: 'tvs-info', text: 'Running ffmpeg for a few seconds…' }));
    button.disabled = true;
    api('POST', 'Hardware/Test', body).then(result => {
      renderHardwareTest(result || {});
    }).catch(err => {
      readErrors(err).then(messages => {
        clear(box).appendChild(el('div', { className: 'tvs-problem bad', text: messages.join(' ') }));
      });
    }).then(() => { button.disabled = false; });
  }

  function renderHardwareTest(r) {
    const box = clear($('#tvsHwTestResult'));
    const decoderText = {
      'hardware': 'Hardware decoding confirmed: ffmpeg used ' + (r.DecoderInUse || r.RequestedDecoder) + '.',
      'software': 'Software decoding: ' + r.RequestedDecoder + ' was requested but ffmpeg did not use it.',
      'unverified': r.RequestedDecoder + ' decoding was set up and ffmpeg reported no fallback, but this host cannot confirm the decoder itself used the GPU' + (r.VideoEncoder && r.VideoEncoder.indexOf('lib') !== 0 ? ' (the ' + r.VideoEncoder + ' encoder holds the device too)' : '') + '.',
      'fallback': 'Software decoding: ffmpeg set ' + r.RequestedDecoder + ' up but could not use it for this file.',
      'failed': (r.RequestedDecoder || 'Hardware') + ' decoding could not be set up at all.',
      'not-requested': 'Software decoding (no hardware decoder requested).',
      'skipped': 'Software decoding by choice: ' + (r.DecoderSkipReason || 'this file is not given to ' + r.RequestedDecoder) + '. The plugin does the same when the station plays it.'
    }[r.Decoder] || r.Decoder;
    const ok = r.Problems && r.Problems.length === 0;
    box.appendChild(el('div', { className: 'tvs-problem ' + (ok ? 'ok' : (r.Decoder === 'failed' || r.Encoder === 'failed' || r.Decoder === 'fallback' ? 'bad' : 'warn')), text: decoderText + ' ' +
      (r.Encoder === 'ok' ? 'Encoding with ' + r.VideoEncoder + ' worked.' : r.Decoder === 'failed' ? '' : 'Encoding with ' + r.VideoEncoder + ' failed (exit ' + r.ExitCode + ').') +
      (r.Speed !== null && r.Speed !== undefined ? ' Ran at ' + Number(r.Speed).toFixed(2) + 'x real time.' : '') }));
    (r.Problems || []).forEach(problem => box.appendChild(el('div', { className: 'tvs-problem warn', text: problem })));
    const kv = el('dl', { className: 'tvs-kv' });
    const add = (label, value) => appendKv(kv, label, value);
    add('File', r.File || '');
    if (r.SourceVideo) {
      add('Source video', r.SourceVideo);
    }
    add('Decoder', (r.RequestedDecoder || 'software') + (r.Device ? ' on ' + r.Device : ''));
    add('Encoder', r.VideoEncoder || '');
    add('Took', Number(r.Seconds || 0).toFixed(1) + ' s');
    box.appendChild(kv);
    const details = el('details');
    details.appendChild(el('summary', { text: 'ffmpeg log (' + (r.Log || []).length + ' lines)' }));
    details.appendChild(el('pre', { className: 'tvs-log', text: (r.Command || '') + '\n\n' + (r.Log || []).join('\n') }));
    box.appendChild(details);
  }

  function startStatusTimer() {
    stopStatusTimer();
    state.statusTimer = setInterval(() => {
      if (state.view !== 'status' || !page.isConnected) {
        stopStatusTimer();
        return;
      }
      if (document.hidden) {
        return;
      }
      loadStatus(false);
    }, STATUS_INTERVAL_MS);
  }

  function stopStatusTimer() {
    if (state.statusTimer) {
      clearInterval(state.statusTimer);
      state.statusTimer = null;
    }
  }

  function loadStatus(showSpinner) {
    if (showSpinner) {
      loading(true);
    }
    // Opening the page or pressing Refresh now also has the server look at the listed files; the 5 s timer does not.
    return Promise.all([api('GET', 'Status'), api('GET', 'Health'), api('GET', 'ProblemFiles', undefined, showSpinner ? { recheck: true } : undefined), api('GET', 'PictureCheck')]).then(results => {
      renderErrorBox($('#tvsStatusError'), null);
      renderStatus(results[0] || {});
      renderHealth(results[1] || {});
      renderProblemFiles(results[2] || {});
      renderPictureCheck(results[3] || {});
      $('#tvsStatusUpdated').textContent = 'Updated ' + new Date().toLocaleTimeString();
    }).catch(showErrorsIn($('#tvsStatusError'))).then(() => {
      if (showSpinner) {
        loading(false);
      }
    });
  }

  /** The health section of the status view: one block per station with warnings, or a single all-clear line. */
  function renderHealth(report) {
    const box = clear($('#tvsHealth'));
    const stations = Array.isArray(report.Stations) ? report.Stations : [];
    if (!stations.length) {
      box.appendChild(el('div', { className: 'tvs-empty', text: 'No stations yet.' }));
      return;
    }
    const troubled = stations.filter(h => Array.isArray(h.Warnings) && h.Warnings.length);
    // The default encoding is one thing to fix in Settings, however many stations follow it.
    const defaults = Array.isArray(report.DefaultEncodingWarnings) ? report.DefaultEncodingWarnings : [];
    const defaultCard = defaults.length ? el('div', { className: 'tvs-health' }, [
      el('div', { className: 'tvs-health-head' }, [
        el('span', { className: 'tvs-health-name', text: 'Default encoding' }),
        el('span', { className: 'tvs-secondary', text: '  used by ' + plural(report.StationsOnDefaultEncoding || 0, 'station') })
      ]),
      el('ul', { className: 'tvs-health-list' }, defaults.map(w => el('li', { text: w }))),
      el('div', { className: 'tvs-health-actions' }, [textButton('Open Settings', openSettings)])
    ]) : null;
    if (!troubled.length) {
      if (defaultCard) {
        box.appendChild(defaultCard);
      }
      box.appendChild(el('div', { className: 'tvs-ok', text: '✓ All ' + plural(stations.length, 'station') + ' look healthy: every source has items, each has a day or more of unique content, and nothing was skipped.' }));
      return;
    }
    box.appendChild(el('div', { className: 'tvs-secondary', text: troubled.length + ' of ' + plural(stations.length, 'station') + ' need' + (troubled.length === 1 ? 's' : '') + ' attention.' }));
    if (defaultCard) {
      box.appendChild(defaultCard);
    }
    troubled.forEach(h => {
      const head = el('div', { className: 'tvs-health-head' }, [
        el('span', { className: 'tvs-secondary', text: 'Ch ' + (h.ChannelNumber || '?') + '  ' }),
        el('span', { className: 'tvs-health-name', text: h.Name || '(unnamed)' }),
        h.Enabled ? null : badge('Disabled', 'off'),
        el('span', { className: 'tvs-secondary', text: '  ' + fmtHours(h.UniqueHours) + ' unique' + (h.CompiledUtc ? ' · scanned ' + fmtDateTime(h.CompiledUtc) : '') })
      ]);
      // A fix for each kind of warning: re-scan when items were skipped or nothing was scanned yet, otherwise open the station.
      const needsRefresh = h.Warnings.some(w => /^Not compiled|skipped:/.test(w));
      // A warning about the station's own encoding is settled in its editor's encoding form, not by adding content.
      const ownEncoding = Array.isArray(h.EncodingWarnings) ? h.EncodingWarnings : [];
      const onlyEncoding = h.Warnings.every(w => ownEncoding.indexOf(w) >= 0);
      const actions = el('div', { className: 'tvs-health-actions' }, [
        needsRefresh ? textButton('Refresh content', () => refreshStationContent(h.StationId, h.Name)) : null,
        textButton(needsRefresh || onlyEncoding ? 'Edit station' : 'Add content', () => openEditor(h.StationId))
      ]);
      box.appendChild(el('div', { className: 'tvs-health' }, [
        head,
        el('ul', { className: 'tvs-health-list' }, h.Warnings.map(w => el('li', { text: w }))),
        actions
      ]));
    });
  }

  /** The Status view's list of files to fix: what aired badly or could not be read, and where each file is. */
  function renderProblemFiles(report) {
    const box = clear($('#tvsProblemFiles'));
    const files = Array.isArray(report.Files) ? report.Files : [];
    if (!files.length) {
      box.appendChild(el('div', { className: 'tvs-ok', text: '✓ No problem files: nothing that aired or was scanned has given trouble' + (report.Settled ? ' (' + plural(report.Settled, 'file') + ' just came off the list: replaced, removed or readable again)' : '') + '.' }));
      return;
    }
    box.appendChild(el('div', { className: 'tvs-problem-head' }, [
      el('span', { className: 'tvs-secondary', text: plural(files.length, 'file') + ' to look at' + (report.Settled ? '; ' + plural(report.Settled, 'file') + ' just came off the list' : '') + '.' }),
      textButton('Clear the list', () => withBusy('Could not clear the list', () => apiNoBody('DELETE', 'ProblemFiles').then(() => loadStatus(false))))
    ]));
    const table = el('table', { className: 'tvs-table tvs-problem-table' });
    table.appendChild(tableHead(['File', 'Problem', 'Station', 'Last seen', '']));
    const tbody = el('tbody');
    files.forEach(f => {
      tbody.appendChild(el('tr', null, [
        el('td', null, [
          el('div', { text: f.Title || '(untitled)' }),
          el('div', { className: 'tvs-secondary tvs-path', text: f.Path || '' })
        ]),
        el('td', null, [
          el('div', { text: f.Problem || f.Kind || '' }),
          f.Detail ? el('div', { className: 'tvs-secondary tvs-path', text: f.Detail }) : null
        ]),
        el('td', { text: f.StationName || (f.Kind === 'Unreadable' ? 'folder scan' : '–') }),
        el('td', { className: 'nowrap' }, [
          el('div', { text: fmtDateTime(f.LastUtc) }),
          f.Count > 1 ? el('div', { className: 'tvs-secondary', text: f.Count + ' times since ' + fmtDateTime(f.FirstUtc) }) : null
        ]),
        el('td', null, iconButton('close', 'Dismiss (it comes back if it gives trouble again)', () =>
          withBusy('Could not dismiss the file', () => apiNoBody('DELETE', 'ProblemFiles/' + f.Id).then(() => loadStatus(false)))))
      ]));
    });
    table.appendChild(tbody);
    box.appendChild(table);
  }

  /** The Status view's picture check: how many files have been looked at for interlacing their flags do not show, and which carry it. */
  function renderPictureCheck(report) {
    const box = clear($('#tvsPictureCheck'));
    const total = report.Files || 0;
    if (!total) {
      box.appendChild(el('div', { className: 'tvs-secondary', text: 'Nothing to look at: no station that deinterlaces "When the file is interlaced" plays a file that could hide interlacing (flagged progressive, up to 1080 lines, at 25 or 30 frames a second).' }));
      return;
    }
    const pending = report.Pending || 0;
    const failed = report.Failed || 0;
    const found = report.FoundCount || 0;
    const progress = (report.Checked || 0) + ' of ' + plural(total, 'file') + ' looked at'
      + (pending ? '; ' + pending + ' to go, in the background' : '')
      + (failed ? '; ' + plural(failed, 'file') + ' could not be read (tried again in a day)' : '') + '.';
    if (!found) {
      box.appendChild(el('div', { className: pending ? 'tvs-secondary' : 'tvs-ok', text: (pending ? '' : '✓ ') + progress + ' None so far carries interlacing its flags do not show.' }));
      return;
    }
    const files = Array.isArray(report.Found) ? report.Found : [];
    box.appendChild(el('div', { className: 'tvs-problem-head' }, [
      el('span', { className: 'tvs-secondary', text: progress + ' ' + plural(found, 'file') + (found === 1 ? ' carries' : ' carry') + ' interlacing the flags do not show and ' + (found === 1 ? 'is' : 'are') + ' deinterlaced on air.' }),
      textButton(state.showPictureCheck ? 'Hide the files' : 'Show the files', () => {
        state.showPictureCheck = !state.showPictureCheck;
        renderPictureCheck(report);
      })
    ]));
    if (!state.showPictureCheck) {
      return;
    }
    const table = el('table', { className: 'tvs-table tvs-problem-table' });
    table.appendChild(tableHead(['File', 'Field order', 'Frames showing it']));
    const tbody = el('tbody');
    files.forEach(f => {
      tbody.appendChild(el('tr', null, [
        el('td', null, [
          el('div', { text: f.Title || '(untitled)' }),
          el('div', { className: 'tvs-secondary tvs-path', text: f.Path || '' })
        ]),
        el('td', { text: f.FieldOrder === 'bff' ? 'Bottom first' : 'Top first' }),
        el('td', { text: Math.round((f.Share || 0) * 100) + '% of the sample' })
      ]));
    });
    table.appendChild(tbody);
    box.appendChild(table);
    if (found > files.length) {
      box.appendChild(el('div', { className: 'tvs-secondary', text: 'The first ' + files.length + ' of ' + found + ' by title.' }));
    }
  }

  /** Re-scans one station from the Health section and reloads the view. */
  function refreshStationContent(stationId, name) {
    withBusy('Refresh content failed', () => api('POST', 'Stations/' + stationId + '/Recompile').then(result => {
      const changes = describeChanges(result && result.Changes);
      toast((name || 'Station') + ': ' + (result ? result.ItemCount : 0) + ' items after the scan' + (changes ? ' (' + changes + ')' : '') + '.');
      return loadStatus(false);
    }));
  }

  function renderStatus(s) {
    const info = clear($('#tvsStatusInfo'));
    const kv = (label, value) => appendKv(info, label, value);
    kv('ffmpeg', [
      el('span', { text: s.FfmpegPath || '(not set)' }),
      ' ',
      s.FfmpegExists
        ? el('span', { className: 'tvs-ok', text: '✓ found' })
        : el('span', { className: 'tvs-bad', text: '✗ not found – streaming will fail until this is fixed in Settings or Jellyfin\'s playback settings' })
    ]);
    kv('Data path', s.DataPath || '');
    kv('Plugin version', s.Version || '');
    kv('Server time (UTC)', s.ServerTimeUtc ? s.ServerTimeUtc + ' (' + fmtDateTime(s.ServerTimeUtc) + ' local)' : '');

    const wrap = clear($('#tvsSessions'));
    const sessions = Array.isArray(s.Sessions) ? s.Sessions : [];
    if (!sessions.length) {
      wrap.appendChild(el('div', { className: 'tvs-empty', text: 'No stations are streaming right now. Sessions appear here while a client is tuned in (plus the linger period).' }));
      return;
    }
    const table = el('table', { className: 'tvs-table' });
    table.appendChild(tableHead(['Station', 'Viewers', 'Readers', 'Started', 'Streamed', 'PID', 'Now playing', 'Encoder', '']));
    const tbody = el('tbody');
    sessions.forEach(session => {
      const current = session.Current;
      const nowCell = el('td');
      if (current) {
        nowCell.appendChild(el('div', { text: entryTitle(current) }));
        if (current.OffsetSeconds !== null && current.OffsetSeconds !== undefined) {
          const total = (new Date(current.EndUtc) - new Date(current.StartUtc)) / 1000;
          nowCell.appendChild(el('div', { className: 'tvs-secondary', text: fmtClock(current.OffsetSeconds) + ' / ' + fmtClock(total) }));
        }
      } else {
        nowCell.appendChild(el('span', { className: 'tvs-secondary', text: '–' }));
      }

      const logOpen = !!state.openLogs[session.UniqueId];
      const logCount = (session.RecentLog || []).length;
      const actions = el('td', { className: 'nowrap' }, [
        iconButton('refresh', 'Restart encoder', () => {
          streamAction(session.StationId, 'Restart')
            .then(() => { toast('Restart requested.'); return loadStatus(false); })
            .catch(err => alertErrors(err, 'Could not restart'));
        }),
        iconButton('stop', 'Stop encoder', () => {
          streamAction(session.StationId, 'Stop')
            .then(() => { toast('Stop requested.'); return loadStatus(false); })
            .catch(err => alertErrors(err, 'Could not stop'));
        }),
        iconButton('expand_more', (logOpen ? 'Hide' : 'Show') + ' log (' + logCount + ')', () => {
          state.openLogs[session.UniqueId] = !logOpen;
          renderStatus(s);
        })
      ]);

      tbody.appendChild(el('tr', null, [
        el('td', null, [el('div', { text: session.StationName || session.StationId }), el('div', { className: 'tvs-secondary', text: String(session.UniqueId || '').slice(0, 8) })]),
        el('td', { text: String(session.Consumers) }),
        el('td', { text: String(session.Readers) }),
        el('td', { className: 'nowrap', text: fmtDateTime(session.StartedUtc) }),
        el('td', { className: 'nowrap', text: fmtBytes(session.BytesStreamed) }),
        el('td', { text: session.EncoderPid !== null && session.EncoderPid !== undefined ? String(session.EncoderPid) : '–' }),
        nowCell,
        encoderCell(session.Encoder),
        actions
      ]));

      const problems = session.Encoder && Array.isArray(session.Encoder.Problems) ? session.Encoder.Problems : [];
      if (problems.length) {
        tbody.appendChild(el('tr', { className: 'logrow' }, el('td', { colspan: 9 }, problems.map(problem =>
          el('div', { className: 'tvs-problem ' + (session.Encoder.State === 'bad' ? 'bad' : 'warn'), text: problem })))));
      }

      if (logOpen) {
        const logText = logCount ? (session.RecentLog || []).join('\n') : '(no recent log lines)';
        tbody.appendChild(el('tr', { className: 'logrow' }, el('td', { colspan: 9 }, el('pre', { className: 'tvs-log', text: logText }))));
      }
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  /** Badges for what the encoder is doing: the decoder it really uses, the encoder, tone mapping, CPU and real-time margin. */
  function encoderCell(e) {
    const cell = el('td');
    if (!e) {
      cell.appendChild(el('span', { className: 'tvs-secondary', text: 'starting…' }));
      return cell;
    }
    const badges = el('div', { className: 'tvs-enc' });
    const badge = (text, cls, title) => badges.appendChild(el('span', { className: 'tvs-badge kind ' + (cls || ''), text: text, title: title || '' }));
    if (e.IsSlate) {
      badge('slate', 'off', 'A generated card, not a program file');
    } else if (!e.RequestedDecoder) {
      badge('software decode', 'off', 'No hardware decoder on this station\'s profile');
    } else {
      const decoderBadge = {
        'hardware': [e.RequestedDecoder + ' decode ✓', 'on', 'Confirmed: ffmpeg holds ' + (e.GpuDevice || 'the GPU device') + ' open'],
        'unverified': [e.RequestedDecoder + ' decode', '', 'Requested; this host cannot confirm the device is in use'],
        'fallback': [e.RequestedDecoder + ' fell back', 'bad', e.DecoderDetail || 'ffmpeg is decoding this file in software'],
        'disabled': [e.RequestedDecoder + ' failed', 'bad', 'The device failed when the stream started; software decoding until restart'],
        'skipped': ['software (' + (e.DecoderDetail || 'this file') + ')', e.DecoderDetail && e.DecoderDetail.indexOf('failed on this program') >= 0 ? 'warn' : 'off', 'The plugin decodes this program in software: ' + (e.DecoderDetail || '')],
        'software': ['software decode', 'off', '']
      }[e.Decoder] || [e.Decoder, '', ''];
      badge(decoderBadge[0], decoderBadge[1], decoderBadge[2]);
    }
    badge(e.VideoEncoder || '', e.EncoderIsHardware ? 'on' : '', e.EncoderIsHardware ? 'Hardware encoder' : 'Software encoder');
    if (e.HdrOutput) {
      badge('HDR10 out', 'live', e.SourceIsHdr ? 'HDR source kept in 10-bit PQ on this HDR10 channel' : 'SDR picture converted into this HDR10 channel at SDR brightness');
    } else if (e.ToneMapping) {
      badge('HDR → SDR', 'live', 'Tone mapping this HDR program to BT.709 in software');
    } else if (e.SourceIsHdr) {
      badge('HDR untouched', 'warn', 'HDR source playing without tone mapping');
    }
    if (e.CpuCores !== null && e.CpuCores !== undefined) {
      badge(Number(e.CpuCores).toFixed(1) + ' cores', Number(e.CpuCores) > 3 ? 'warn' : '', 'CPU cores the ffmpeg process is using');
    }
    if (e.ProcessRunning && e.AheadSeconds !== null && e.AheadSeconds !== undefined) {
      const ahead = Number(e.AheadSeconds);
      badge((ahead >= 0 ? '+' : '') + ahead.toFixed(1) + ' s', ahead < 0 ? 'bad' : ahead < 0.4 ? 'warn' : 'on', 'How far the encoder is ahead of real time (about +1.5 s when it keeps up)');
    } else if (!e.ProcessRunning) {
      badge('between programs', 'off', '');
    }
    if (e.AvDriftMs !== null && e.AvDriftMs !== undefined && e.AvJoins > 0) {
      const drift = Number(e.AvDriftMs);
      const off = Math.abs(drift) >= 60;
      badge(e.AvSlips ? 'A/V ' + (drift >= 0 ? '+' : '') + drift.toFixed(0) + ' ms' : 'A/V ✓', off ? 'warn' : e.AvSlips ? '' : 'on',
        'Audio continuity across ' + e.AvJoins + ' program change(s) this session: ' + (e.AvSlips ? e.AvSlips + ' gap(s) or overlap(s); a player that plays the sound continuously is now ' + Math.abs(drift).toFixed(0) + ' ms ' + (drift >= 0 ? 'late' : 'early') + (e.AvLastIssue ? '. Last: ' + e.AvLastIssue : '') : 'no gaps or overlaps'));
    }
    cell.appendChild(badges);
    return cell;
  }

  // ------------------------------------------------------------------------------------------
  // Wiring
  // ------------------------------------------------------------------------------------------

  function on(selector, event, handler) {
    const node = $(selector);
    if (node) {
      node.addEventListener(event, handler);
    }
  }

  // ---- Weather channel ---------------------------------------------------------------------

  const MUSIC_KINDS = ['Playlist', 'Album', 'Artist', 'MusicGenre', 'Audio'];
  const WEATHER_SCREEN_LABEL = { TitleCard: 'Title card', Alerts: 'Alerts', Current: 'Current conditions', Hourly: 'Next 12 hours', Daily: '7-day forecast', Radar: 'Local radar', ForecastRadar: 'Forecast radar', Travel: 'Travel cities' };

  function defaultWeather() {
    return {
      Locations: [], Units: 'Imperial', TwentyFourHourClock: false, ScreenSeconds: 10, OnTheEights: false, Theme: 'Classic',
      ShowLogo: true, ShowTravelCities: true, ShowTitleCards: true, TitleCardSeconds: 3, ShowAlerts: true, ShowHourly: true, ShowDaily: true, ShowRadar: true, RadarZoom: 'State', ShowForecastRadar: true, ForecastRadarHours: 3, ForecastRadarStepMinutes: 15, GuideTitle: null, GuideEntryMinutes: 60, StaleHours: 3,
      Provider: 'open-meteo', MusicEnabled: true, MusicSources: [], MusicFolder: null, ShowMusicCredit: true, MusicVolumePercent: 100, NormalizeMusic: true
    };
  }

  function normalizeWeather(w) {
    const d = defaultWeather();
    w = w || {};
    Object.keys(d).forEach(k => {
      if (w[k] === undefined || w[k] === null) {
        w[k] = d[k];
      }
    });
    w.Locations = (Array.isArray(w.Locations) ? w.Locations : []).slice(0, 8).map(l => ({
      Id: l.Id || ZERO_GUID,
      Name: String(l.Name || '').trim(),
      Region: l.Region || null,
      Latitude: Number(l.Latitude) || 0,
      Longitude: Number(l.Longitude) || 0,
      TimeZoneId: l.TimeZoneId || null
    }));
    w.MusicSources = Array.isArray(w.MusicSources) ? w.MusicSources : [];
    w.MusicSources.forEach(normalizeSource);
    w.ScreenSeconds = clampTo(w.ScreenSeconds, LIMITS.weatherScreenSeconds);
    w.TitleCardSeconds = clampTo(w.TitleCardSeconds, LIMITS.weatherTitleCardSeconds);
    w.GuideEntryMinutes = clampTo(w.GuideEntryMinutes, LIMITS.weatherGuideEntryMinutes);
    w.MusicVolumePercent = clampTo(w.MusicVolumePercent, LIMITS.weatherVolumePercent);
    w.MusicEnabled = w.MusicEnabled !== false;
    w.ShowMusicCredit = w.ShowMusicCredit !== false;
    w.NormalizeMusic = w.NormalizeMusic !== false;
    return w;
  }

  function weatherPlaceValid(l) {
    return !!l.Name && !(l.Latitude === 0 && l.Longitude === 0) && Math.abs(l.Latitude) <= 90 && Math.abs(l.Longitude) <= 180;
  }

  /** Fills the weather panel from the draft; called by renderEditor. */
  function renderWeatherPanel() {
    const w = state.draft.Weather;
    setVal('#tvsWeatherUnits', w.Units || 'Imperial');
    setVal('#tvsWeatherTheme', w.Theme || 'Classic');
    setVal('#tvsWeatherScreenSeconds', w.ScreenSeconds);
    setVal('#tvsWeatherEntryMinutes', w.GuideEntryMinutes);
    setChecked('#tvsWeatherEights', !!w.OnTheEights);
    setChecked('#tvsWeatherClock24', !!w.TwentyFourHourClock);
    setChecked('#tvsWeatherTitleCards', w.ShowTitleCards !== false);
    setVal('#tvsWeatherTitleCardSeconds', w.TitleCardSeconds || 3);
    setChecked('#tvsWeatherAlerts', w.ShowAlerts !== false);
    setChecked('#tvsWeatherHourly', w.ShowHourly !== false);
    setChecked('#tvsWeatherDaily', w.ShowDaily !== false);
    setChecked('#tvsWeatherRadar', w.ShowRadar !== false);
    setVal('#tvsWeatherRadarZoom', w.RadarZoom || 'State');
    setChecked('#tvsWeatherForecastRadar', w.ShowForecastRadar !== false);
    setVal('#tvsWeatherForecastHours', String(w.ForecastRadarHours || 3));
    setVal('#tvsWeatherForecastStep', String(w.ForecastRadarStepMinutes || 15));
    setChecked('#tvsWeatherTravel', w.ShowTravelCities !== false);
    setChecked('#tvsWeatherLogo', w.ShowLogo !== false);
    setVal('#tvsWeatherGuideTitle', w.GuideTitle || '');
    setChecked('#tvsWeatherMusic', w.MusicEnabled !== false);
    setVal('#tvsWeatherMusicFolder', w.MusicFolder || '');
    setVal('#tvsWeatherVolume', w.MusicVolumePercent);
    setChecked('#tvsWeatherCredit', w.ShowMusicCredit !== false);
    setChecked('#tvsWeatherNormalize', w.NormalizeMusic !== false);
    loadMusicPacks();
    sourcesPicker($('#tvsMusicPicker'), () => state.draft.Weather.MusicSources, {
      kinds: MUSIC_KINDS,
      specials: false,
      tune: false,
      placeholder: 'Search playlists, albums, artists, music genres, tracks…',
      emptyText: 'No music from the library yet. Search below and press Add, or name a folder underneath.'
    });
    $('#tvsWeatherSearch').value = '';
    $('#tvsWeatherSearchStatus').textContent = '';
    show($('#tvsWeatherSearchResults'), false);
    show($('#tvsWeatherPreviewImg'), false);
    renderWeatherPlaces();
    renderWeatherBorrowers();
    state.weatherStatusFor = undefined; // updateWeatherPanel (after the mode is set) picks the channel and loads its status
  }

  /** On a weather channel: which other stations air its weather in a block or in their breaks. */
  function renderWeatherBorrowers() {
    const box = clear($('#tvsWeatherBorrowers'));
    const borrowers = isNewDraft() ? [] : (state.stations || []).filter(s => s.WeatherChannelId === state.draft.Id).sort(channelSort);
    show(box, borrowers.length > 0);
    if (borrowers.length) {
      box.textContent = 'These places also air on ' + borrowers.map(s => s.Name).join(', ') + ' (weather block or breaks), with this look and music.';
    }
  }

  function renderWeatherPlaces() {
    const w = state.draft.Weather;
    const list = clear($('#tvsWeatherPlaces'));
    show($('#tvsWeatherPlacesEmpty'), !w.Locations.length);
    w.Locations.forEach((l, index) => {
      const row = el('div', { className: 'listItem' });
      row.appendChild(el('div', { className: 'tvs-chnum', text: String(index + 1) }));
      const body = el('div', { className: 'listItemBody two-line' });
      body.appendChild(el('div', { className: 'listItemBodyText' }, [
        el('span', { text: l.Name || '(unnamed)' }),
        weatherPlaceValid(l) ? null : badge('Pick from the search', 'warn')
      ]));
      const meta = [l.Region, (l.Latitude || l.Longitude) ? l.Latitude.toFixed(2) + ', ' + l.Longitude.toFixed(2) : null, l.TimeZoneId].filter(Boolean).join(' · ');
      body.appendChild(el('div', { className: 'listItemBodyText secondary tvs-ellipsis', text: meta }));
      row.appendChild(body);
      const buttons = reorderButtons(w.Locations, index, renderWeatherPlaces, { upTitle: 'Earlier in the cycle', downTitle: 'Later in the cycle' });
      row.appendChild(el('div', { className: 'tvs-station-actions' }, [buttons.up, buttons.down, buttons.remove]));
      list.appendChild(row);
    });
    fillPreviewPlaces(w.Locations);
  }

  /** The place dropdown of the weather preview: one option per place, by position. */
  function fillPreviewPlaces(places) {
    const placeSelect = clear($('#tvsWeatherPreviewPlace'));
    places.forEach((l, index) => placeSelect.appendChild(el('option', { value: String(index), text: l.Name || ('Place ' + (index + 1)) })));
  }

  let weatherSearchSeq = 0;

  function weatherSearch() {
    const q = ($('#tvsWeatherSearch').value || '').trim();
    const status = $('#tvsWeatherSearchStatus');
    const results = $('#tvsWeatherSearchResults');
    const seq = ++weatherSearchSeq;
    if (q.length < 2) {
      status.textContent = '';
      show(results, false);
      return;
    }
    status.textContent = 'Searching…';
    api('GET', 'Weather/Search', undefined, { q: q, count: 8 }).then(list => {
      if (seq !== weatherSearchSeq) {
        return;
      }
      clear(results);
      show(results, true);
      list = Array.isArray(list) ? list : [];
      status.textContent = list.length ? plural(list.length, 'place') : '';
      if (!list.length) {
        results.appendChild(el('div', { className: 'tvs-msg', text: 'No places match.' }));
        return;
      }
      list.forEach(p => {
        const row = el('div', { className: 'tvs-result' });
        row.appendChild(el('div', { className: 'tvs-thumb placeholder' }, el('span', { className: 'material-icons place', 'aria-hidden': 'true' })));
        const meta = [p.Region, p.TimeZoneId, p.Population ? 'pop. ' + Number(p.Population).toLocaleString() : null].filter(Boolean).join(' · ');
        row.appendChild(el('div', { className: 'body' }, [
          el('div', { className: 'tvs-ellipsis', text: p.Name }),
          el('div', { className: 'tvs-secondary tvs-ellipsis', text: meta })
        ]));
        const full = state.draft.Weather.Locations.length >= 8;
        const addButton = textButton(full ? 'Full' : 'Add', () => {
          if (state.draft.Weather.Locations.length >= 8) {
            toast('A weather channel shows at most eight places.');
            return;
          }
          state.draft.Weather.Locations.push({ Id: ZERO_GUID, Name: p.Name, Region: p.Region || null, Latitude: p.Latitude, Longitude: p.Longitude, TimeZoneId: p.TimeZoneId || null });
          renderWeatherPlaces();
          addButton.disabled = true;
          addButton.firstChild.textContent = 'Added';
        });
        addButton.disabled = full;
        row.appendChild(addButton);
        results.appendChild(row);
      });
    }).catch(err => {
      if (seq !== weatherSearchSeq) {
        return;
      }
      readErrors(err).then(messages => {
        status.textContent = 'Search failed: ' + messages.join(' ');
        show(results, false);
      });
    });
  }

  // ---- Music packs ----

  let musicPackTimer = null;

  function loadMusicPacks() {
    clearTimeout(musicPackTimer);
    api('GET', 'MusicPacks').then(renderMusicPacks).catch(() => {
      clear($('#tvsMusicPacks')).appendChild(el('div', { className: 'tvs-secondary', text: 'Music packs could not be loaded.' }));
    });
  }

  function folderInUse(folder) {
    const parts = (val('#tvsWeatherMusicFolder') || '').split(/[;\n\r]/).map(s => s.trim()).filter(Boolean);
    return parts.some(p => p.toLowerCase() === folder.toLowerCase());
  }

  function addPackFolder(folder) {
    if (folderInUse(folder)) {
      return;
    }
    const current = (val('#tvsWeatherMusicFolder') || '').trim();
    setVal('#tvsWeatherMusicFolder', current ? current.replace(/;\s*$/, '') + '; ' + folder : folder);
    toast('Folder "' + folder + '" added. Save the station to use it.');
  }

  function renderMusicPacks(packs) {
    const list = clear($('#tvsMusicPacks'));
    packs = Array.isArray(packs) ? packs : [];
    let anyRunning = false;
    packs.forEach(p => {
      const row = el('div', { className: 'listItem', style: 'flex-wrap:wrap' });
      const body = el('div', { className: 'listItemBody three-line' });
      const minutes = Math.round((p.TotalSeconds || 0) / 60);
      const meta = [
        p.Artist,
        plural(p.TrackCount, 'track'),
        minutes >= 60 ? Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min' : minutes + ' min',
        p.TotalBytes ? fmtBytes(p.TotalBytes) : null,
        p.Licence
      ].filter(Boolean).join(' · ');
      body.appendChild(el('div', { className: 'listItemBodyText' }, [
        el('span', { text: p.Name }),
        p.Installed ? badge(p.Manual ? plural(p.Present, 'file') + ' in place' : 'Installed', 'on') : null,
        p.Running ? badge('Downloading ' + p.Downloaded + ' / ' + p.TrackCount, 'on') : null,
        !p.Running && p.Error ? badge(p.Error === 'Cancelled.' ? 'Cancelled' : 'Failed', 'warn', p.Error) : null,
        !p.Installed && !p.Running && !p.Error && !p.Manual && p.Present > 0 ? badge(p.Present + ' of ' + p.TrackCount + ' present', 'warn') : null
      ]));
      body.appendChild(el('div', { className: 'listItemBodyText secondary', text: meta }));
      body.appendChild(el('div', { className: 'listItemBodyText secondary', text: p.Description }));
      row.appendChild(body);

      const actions = el('div', { className: 'tvs-station-actions' });
      if (p.Running) {
        anyRunning = true;
        actions.appendChild(textButton('Cancel', () => api('POST', 'MusicPacks/' + p.Id + '/Cancel').then(loadMusicPacks).catch(err => alertErrors(err, 'Could not cancel'))));
      } else if (!p.Manual && !p.Installed) {
        actions.appendChild(textButton(p.Present > 0 ? 'Finish download' : 'Get it', () => {
          api('POST', 'MusicPacks/' + p.Id + '/Install').then(() => {
            toast('Downloading "' + p.Name + '" into the music folder.');
            loadMusicPacks();
          }).catch(err => alertErrors(err, 'Could not start the download'));
        }));
      }
      if (p.Manual) {
        actions.appendChild(textButton('Where to get it', () => {
          const details = row.querySelector('.tvs-pack-details');
          show(details, details.classList.contains('tvs-hidden'));
        }));
      }
      if (!folderInUse(p.Folder)) {
        actions.appendChild(textButton('Use this folder', () => {
          addPackFolder(p.Folder);
          renderMusicPacks(packs);
        }));
      } else {
        actions.appendChild(el('span', { className: 'tvs-secondary', text: 'in use' }));
      }
      row.appendChild(actions);

      const details = el('div', { className: 'tvs-pack-details tvs-secondary tvs-hidden', style: 'flex-basis:100%;padding:.4em 0 .2em 3.8em' });
      if (p.Manual) {
        details.appendChild(el('div', { text: 'Download the albums (a free account is needed there), then put the audio files into this folder on the server:' }));
        details.appendChild(el('div', null, el('code', { text: p.FolderPath })));
        const ul = el('ul', { style: 'margin:.3em 0' });
        (p.Links || []).forEach(l => ul.appendChild(el('li', null, el('a', { href: l.Url, target: '_blank', rel: 'noopener', text: l.Label }))));
        details.appendChild(ul);
        details.appendChild(el('div', { text: 'Then save the station, or press Refresh content, and the files join the rotation. Credit: ' + p.Attribution }));
      }
      row.appendChild(details);
      list.appendChild(row);
    });
    if (anyRunning) {
      musicPackTimer = setTimeout(() => {
        if (!$('#tvsPanelWeather').classList.contains('tvs-hidden') && !$('#tvsViewEditor').classList.contains('tvs-hidden')) {
          loadMusicPacks();
        }
      }, 2000);
    }
  }

  function loadWeatherStatus() {
    const id = weatherStatusStationId();
    if (!id) {
      return;
    }
    api('GET', 'Weather/Status/' + id).then(status => {
      if (weatherStatusStationId() === id) { // still the channel on show
        renderWeatherStatus(status);
      }
    }).catch(() => renderWeatherStatus(null));
  }

  function renderWeatherStatus(status) {
    const box = clear($('#tvsWeatherStatus'));
    const id = weatherStatusStationId();
    const borrowed = formMode() !== 'Weather';
    show($('#tvsWeatherStatusTools'), !!id);
    if (!id) {
      box.textContent = borrowed ? (weatherChannels().length ? 'Pick a weather channel to see its forecasts.' : 'No weather channel yet.') : 'Save the station to start fetching forecasts.';
      return;
    }
    if (!status || !Array.isArray(status.Locations) || !status.Locations.length) {
      box.textContent = 'No forecasts fetched yet.';
      return;
    }
    if (borrowed) {
      if (status.StationName) {
        box.appendChild(el('div', { className: 'tvs-secondary', text: 'The places of ' + status.StationName + ', fetched once for every station that shows them.' }));
      }
      // The preview picks among the channel's places (the server counts the placed ones only).
      fillPreviewPlaces(status.Locations.filter(l => l.Valid));
    }
    const table = el('table', { className: 'tvs-table' });
    table.appendChild(tableHead(['Place', 'Now', 'Last fetched', 'Alerts', 'Radar', 'Forecast radar', '']));
    const tbody = el('tbody');
    const look = borrowed ? status : state.draft.Weather; // a weather channel's own form may be unsaved; a borrowed one is what the server has
    const metric = look.Units === 'Metric';
    status.Locations.forEach(l => {
      const temp = l.TemperatureC === null || l.TemperatureC === undefined ? '' : (metric ? Math.round(l.TemperatureC) + '°C' : Math.round(l.TemperatureC * 9 / 5 + 32) + '°F');
      const now = temp ? temp + (l.Conditions ? ', ' + l.Conditions.toLowerCase() : '') : '—';
      let note = null;
      if (l.LastError) {
        note = badge('Error', 'warn', l.LastError);
      } else if (l.Stale) {
        note = badge('Not current', 'warn', 'Older than the station allows; the screens say so.');
      } else if (l.LastSuccessUtc) {
        note = badge('OK', 'on');
      }
      let radar = '—';
      if (l.RadarFrames > 0) {
        radar = (l.RadarSource ? l.RadarSource.replace(/ via .*$/, '') : 'Radar') + ', ' + l.RadarFrames + ' frames' + (l.RadarLatestUtc ? ', newest ' + fmtDateTime(l.RadarLatestUtc) : '');
      } else if (l.RadarError) {
        radar = l.RadarError;
      } else if (look.ShowRadar === false) {
        radar = 'off';
      }
      let forecast = '—';
      if (l.ForecastRadarFrames > 0) {
        forecast = (l.ForecastRadarRunUtc ? fmtDateTime(l.ForecastRadarRunUtc) + ' run, ' : '') + l.ForecastRadarFrames + ' frames' + (l.ForecastRadarLatestUtc ? ', out to ' + fmtDateTime(l.ForecastRadarLatestUtc) : '');
      } else if (l.ForecastRadarError) {
        forecast = l.ForecastRadarError;
      } else if (look.ShowForecastRadar === false) {
        forecast = 'off';
      }
      let alerts = '—';
      let alertTitle = l.AlertSource || '';
      if (l.AlertCount > 0) {
        alerts = l.AlertSummary || (l.AlertCount + ' active');
        alertTitle = (l.AlertSource || '') + (l.AlertsCheckedUtc ? ', checked ' + fmtDateTime(l.AlertsCheckedUtc) : '');
      } else if (look.ShowAlerts === false) {
        alerts = 'off';
      } else if (l.AlertsNotCovered) {
        alerts = 'not covered';
        alertTitle = l.AlertError || 'No alert source covers this place; the screen is skipped for it.';
      } else if (l.AlertError) {
        alerts = l.AlertError;
      } else if (l.AlertsCheckedUtc) {
        alerts = 'none';
        alertTitle = (l.AlertSource || '') + ', checked ' + fmtDateTime(l.AlertsCheckedUtc);
      }
      tbody.appendChild(el('tr', null, [
        el('td', { text: l.Name }),
        el('td', { text: now }),
        el('td', { className: 'nowrap', text: l.LastSuccessUtc ? fmtDateTime(l.LastSuccessUtc) : 'never' }),
        el('td', { text: alerts, title: alertTitle }),
        el('td', { text: radar, title: l.RadarSource || '' }),
        el('td', { text: forecast, title: l.ForecastRadarSource || '' }),
        el('td', { className: 'nowrap' }, [note, l.LastError ? el('span', { className: 'tvs-secondary', text: ' ' + l.LastError }) : null])
      ]));
    });
    table.appendChild(tbody);
    box.appendChild(table);
    if (status.MusicLevelling && status.MusicTracks > 0) {
      const pending = status.MusicTracks - status.MusicLevelled - (status.MusicUnmeasurable || 0);
      box.appendChild(el('div', { className: 'tvs-secondary', text: 'Music levelling: ' + status.MusicLevelled + ' of ' + plural(status.MusicTracks, 'track') + ' measured' +
        (status.MusicUnmeasurable ? ', ' + status.MusicUnmeasurable + ' could not be read (played as recorded)' : '') +
        (pending > 0 ? '; the rest are measured in the background, a few seconds each, and play as recorded meanwhile.' : '.') }));
    }
    box.appendChild(el('div', { className: 'tvs-secondary', text: 'Forecasts are refreshed every 15 minutes, alerts and radar every 5 and the forecast radar as each hourly model run arrives, while the station is enabled. ' + (status.Attribution || '') }));
  }

  function refreshWeatherNow() {
    const id = weatherStatusStationId();
    if (!id) {
      return;
    }
    withBusy('Could not fetch forecasts', () => api('POST', 'Weather/Refresh/' + id).then(status => {
      renderWeatherStatus(status);
      toast('Forecasts fetched.');
    }));
  }

  function previewWeatherScreen() {
    // An ordinary station previews the weather channel it picked (so an unsaved choice shows; the channel's logo stands in for its own).
    const id = weatherStatusStationId();
    if (!id) {
      toast(formMode() === 'Weather' ? 'Save the station first.' : 'Pick a weather channel first.');
      return;
    }
    const img = $('#tvsWeatherPreviewImg');
    const screen = val('#tvsWeatherPreviewScreen') || 'Current';
    const place = parseInt(val('#tvsWeatherPreviewPlace'), 10) || 0;
    img.src = ApiClient.getUrl('JellyStations/Weather/Preview/' + id, { screen: screen, location: place, width: 1280, v: Date.now() });
    img.alt = WEATHER_SCREEN_LABEL[screen] || screen;
    show(img, true);
  }

  function backToList() {
    showView('list');
    loadStations();
  }

  function wireHandlers() {
    wireListHandlers();
    wireSuggestAndCoverageHandlers();
    wireEditorHandlers();
    wireSettingsHandlers();
    wireStatusHandlers();
  }

  function wireListHandlers() {
    on('#tvsBtnNew', 'click', openPresets);
    on('#tvsBtnEmptyNew', 'click', openPresets);
    on('#tvsBtnEmptySuggest', 'click', () => openSuggestions(false));
    on('#tvsBtnPresetsBack', 'click', () => showView('list'));
    on('#tvsBtnExport', 'click', exportStations);
    on('#tvsBtnImport', 'click', () => { $('#tvsImportFile').value = ''; $('#tvsImportFile').click(); });
    on('#tvsImportFile', 'change', importStationsFromFile);
    on('#tvsBtnRecompileAll', 'click', recompileAll);
    on('#tvsBtnRefreshGuide', 'click', refreshGuide);
    on('#tvsBtnSettings', 'click', openSettings);
    on('#tvsBtnStatus', 'click', openStatus);
    on('#tvsBtnSuggest', 'click', () => openSuggestions(false));
    on('#tvsBtnCoverage', 'click', () => openCoverage(false));
  }

  function wireSuggestAndCoverageHandlers() {
    on('#tvsBtnSuggestPreset', 'click', openPresets);
    on('#tvsBtnSuggestRefresh', 'click', () => openSuggestions(true));
    on('#tvsBtnSuggestBack', 'click', () => showView('list'));
    on('#tvsBtnSuggestCreate', 'click', createSelectedSuggestions);
    on('#tvsSuggestList', 'change', updateSuggestCount);
    on('#tvsSuggestFirst', 'input', () => { $('#tvsSuggestFirst').dataset.touched = '1'; });
    on('#tvsSuggestTimeZone', 'change', refreshSuggestionPreviews);
    on('#tvsSuggestTemplate', 'change', refreshSuggestionPreviews);
    on('#tvsSuggestBumpers', 'change', refreshSuggestionPreviews);
    on('#tvsBtnCoverageRefresh', 'click', () => openCoverage(true));
    on('#tvsCoverageDisabled', 'change', () => openCoverage(false));
    on('#tvsBtnCoverageBack', 'click', () => showView('list'));
    on('#tvsBtnCoverageNew', 'click', newChannelFromCoverage);
    on('#tvsBtnCoverageAdd', 'click', addCoverageToStation);
    on('#tvsCoverageTarget', 'change', updateCoverageCount);
    on('#tvsCoverageFilter', 'input', renderCoverage);
  }

  function wireEditorHandlers() {
    on('#tvsBtnEditorBack', 'click', backToList);
    on('#tvsBtnCancel', 'click', backToList);
    on('#tvsBtnSave', 'click', () => saveStation(false));
    on('#tvsBtnSaveTop', 'click', () => saveStation(false));
    on('#tvsBtnSaveRefresh', 'click', () => saveStation(true));
    on('#tvsBtnRecompile', 'click', recompileStation);
    on('#tvsSteps', 'click', ev => {
      const button = ev.target.closest ? ev.target.closest('.tvs-step') : null;
      if (button) {
        showStep(button.getAttribute('data-step'));
      }
    });
    Object.keys(REVEALS).forEach(checkbox => on(checkbox, 'change', () => syncReveal(checkbox)));
    on('#tvsBumpersEnabled', 'change', updateWeatherPanel);
    on('#tvsBumperWeatherEnabled', 'change', updateWeatherPanel);
    on('#tvsMode', 'change', updateModePanels);

    // Name and logo
    on('#tvsName', 'input', () => {
      if (!state.draft) {
        return;
      }
      // A fresh color suggestion follows the name (and number, when seeded) until the person picks one.
      suggestLogoColor();
      if (!isNewDraft()) {
        $('#tvsEditorTitle').textContent = 'Edit station – ' + val('#tvsName');
      }
    });
    on('#tvsChannel', 'input', () => { if (state.draft) { suggestLogoColor(); } });
    on('#tvsBtnGenerateLogo', 'click', generateLogo);
    on('#tvsBtnLogoAnotherLook', 'click', () => {
      state.logoLook = (state.logoLook || 0) + 1;
      generateLogo();
    });
    on('#tvsLogoColor', 'input', () => { $('#tvsLogoColor').dataset.picked = '1'; });
    on('#tvsLogoAutoColor', 'change', () => {
      writePref('tvsLogoAutoColor', checked('#tvsLogoAutoColor') ? '1' : '0');
      suggestLogoColor();
    });
    on('#tvsLogoFile', 'change', ev => {
      const file = ev.target.files && ev.target.files[0];
      if (file) {
        uploadLogo(file);
      }
    });
    on('#tvsBtnSaveTemplate', 'click', () => renderSaveAsTemplate(true));
    on('#tvsBtnTemplateCancel', 'click', () => renderSaveAsTemplate(false));
    on('#tvsBtnTemplateSave', 'click', saveStationTemplate);
    on('#tvsTemplateName', 'keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); saveStationTemplate(); }
      if (ev.key === 'Escape') { renderSaveAsTemplate(false); }
    });

    // Schedule anchor, padding, family hours, seasons, blocks
    on('#tvsAnchor', 'change', updateAnchorHint);
    on('#tvsAnchor', 'input', updateAnchorHint);
    on('#tvsBtnAnchorNow', 'click', () => {
      setVal('#tvsAnchor', toLocalInputValue(nowOnGrid(paddingGridMinutes()).toISOString()));
      updateAnchorHint();
    });
    on('#tvsBtnResetAnchor', 'click', () => {
      setVal('#tvsAnchor', '');
      state.draft.AnchorUtc = null;
      updateAnchorHint();
    });
    on('#tvsPadding', 'change', () => {
      if (state.draft) {
        renderLineup();
      }
    });
    on('#tvsBtnAddDaypart', 'click', () => {
      state.draft.Pool.DaypartRules.push({ StartLocal: '06:00', EndLocal: '20:00', MaxRating: 'PG', AllowUnrated: false });
      renderDaypartRows();
    });
    on('#tvsDayShape', 'change', () => applyDayShape(val('#tvsDayShape')));
    on('#tvsSeasonPreset', 'change', () => {
      const key = val('#tvsSeasonPreset');
      if (key && SEASON_PRESETS[key]) {
        state.draft.ActiveWindows.push(Object.assign({}, SEASON_PRESETS[key]));
        renderSeasonRows();
      }
      setVal('#tvsSeasonPreset', '');
    });
    on('#tvsBtnAddSeason', 'click', () => {
      state.draft.ActiveWindows.push({ Label: '', StartMonth: 12, StartDay: 1, EndMonth: 12, EndDay: 31 });
      renderSeasonRows();
    });
    on('#tvsBtnAddBlock', 'click', () => {
      const picked = selectedBlockSource();
      if (picked.layout) {
        addWeekLayout(picked.layout);
        return;
      }
      newBlockFromSelectedTemplate().then(addExpandedBlock);
    });
    on('#tvsBtnSaveLayout', 'click', () => openBlockSaveForm(null));
    on('#tvsBtnLayoutCancel', 'click', closeBlockSaveForm);
    on('#tvsBtnLayoutSave', 'click', saveFromBlockForm);
    on('#tvsLayoutName', 'keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); saveFromBlockForm(); }
      if (ev.key === 'Escape') { closeBlockSaveForm(); }
    });

    // Content and previews
    on('#tvsBtnContent', 'click', loadContent);
    on('#tvsContentFilter', 'input', () => renderContent());
    $all('.tvs-preview-btn').forEach(button => {
      button.addEventListener('click', () => previewSchedule(parseInt(button.getAttribute('data-hours'), 10) || 24));
    });

    // Weather
    on('#tvsWeatherSource', 'change', () => { state.draft.WeatherSourceStationId = val('#tvsWeatherSource') || null; updateWeatherPanel(); });
    on('#tvsWeatherSearch', 'input', debounce(weatherSearch, 350));
    on('#tvsBtnWeatherRefresh', 'click', refreshWeatherNow);
    on('#tvsBtnWeatherPreview', 'click', previewWeatherScreen);
  }

  function wireSettingsHandlers() {
    on('#tvsBtnSettingsBack', 'click', backToList);
    on('#tvsBtnSettingsCancel', 'click', backToList);
    on('#tvsBtnSettingsSave', 'click', saveSettings);
    on('#tvsBtnOverlayAll', 'click', () => clearOverrides('LogoOverlay'));
    on('#tvsBtnUpNextAll', 'click', () => clearOverrides('UpNextCard'));
    on('#tvsSlateColor', 'input', () => {
      $('#tvsSlateColorText').textContent = val('#tvsSlateColor');
    });
  }

  function wireStatusHandlers() {
    on('#tvsBtnStatusBack', 'click', backToList);
    on('#tvsBtnStatusRefresh', 'click', () => loadStatus(true));
    on('#tvsBtnHwTest', 'click', runHardwareTest);
    on('#tvsBtnHwRefresh', 'click', () => loadHardware(true));
  }

  if (!page.tvsInitialized) {
    page.tvsInitialized = true;
    wireHandlers();

    page.addEventListener('pageshow', () => {
      // Always start on the list when the dashboard navigates here.
      showView('list');
      loadStations();
      // The editor shows what the plugin-wide logo bug and card are; fetched once, kept current by the Settings page.
      api('GET', 'Settings').then(settings => { state.settings = settings || state.settings || {}; }).catch(() => {});
    });

    const onHide = () => {
      stopStatusTimer();
      clearTimeout(state.deleteTimer);
    };
    page.addEventListener('pagehide', onHide);
    page.addEventListener('viewhide', onHide);
    page.addEventListener('viewdestroy', onHide);
  }
})();
