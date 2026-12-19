# JellyStations for Jellyfin

Turn your Jellyfin library into always-on TV stations. Build any number of stations from movies,
series, collections, playlists or genres, choose how each one is scheduled, and every Jellyfin
client (web, mobile, Android TV, Roku, ...) tunes in through the built-in **Live TV** guide,
joining whatever is airing right now, exactly like broadcast television.

**Contents**

- [How it works](#how-it-works)
- [Scheduling modes](#scheduling-modes)
- [Station features](#station-features): bumpers and cards, logo, "Up next" card, content filters,
  tags, family hours, seasonal stations, padding, block repeats, station templates, week layouts, export and import
- [Weather channel](#weather-channel): screens, forecasts, music, music packs
- [HDR channels](#hdr-channels): an HDR10 station, what it needs, what clients get
- [Requirements](#requirements)
- [Install](#install)
- [Using it](#using-it): the dashboard and editor, keeping stations fresh, station health, the Status page
- [Settings](#settings)
- [Troubleshooting](#troubleshooting)
- [HTTP API](#http-api)
- [Development](#development)
- [License](#license)

## How it works

- Stations are exposed as native Live TV channels, so the standard Jellyfin guide, channel list,
  and player are used everywhere. No extra apps or custom players.
- Every station has one deterministic schedule. All viewers see the same program at the same
  moment, and the guide shows up to 14 days ahead. A program that has not aired on the station
  before is marked **New** in the guide (from the station's air history), everything else
  **Repeat**; anything rated G, TV-Y, TV-Y7 or TV-G is marked **Kids**.
- When someone tunes in, the plugin starts a single ffmpeg process for that station that plays the
  current program from the correct offset in real time and hands it to Jellyfin as a continuous
  MPEG-TS stream. Additional viewers share the same encoder. The encoder stops shortly after the
  last viewer leaves.

## Scheduling modes

Every station has one mode, chosen when it is created and changeable later.

| Mode | What it does |
|---|---|
| **Pool** ("Shuffle a collection" in the dashboard) | Pick shows, movies, genres, collections or playlists. The station plays through the pool in shuffled or sequential cycles, or shuffled with each series' episodes kept in order (a random show comes up, but it is always that show's next episode). Shuffle avoids the same series or the same movie back to back, also across the seam between two cycles. A pool can also **rest** a show or film for N hours before it plays again, which keeps a film from coming straight back when one round ends and the next begins (a gentle rule: when nothing rested is available the station plays on; stations with time blocks are not covered yet). When the schedule is dealt afresh (an edit, new content, or **Reshuffle now**), each series continues from its next episode and what just aired rests; see [Air history](#air-history). Optional **time blocks** take over at fixed local times, say a movie every evening from 18:00 to 21:00 on a cartoon station, and the pool carries on where it left off afterwards. When the block's content ends early, the pool fills the rest and its last program may finish past the block end rather than being cut, and a block can start up to N minutes late so the program already playing finishes first, keeping its full duration (both per-block options, on for new blocks). |
| **Slots** ("Weekly schedule" in the dashboard) | Recurring blocks in the station's time zone, e.g. weekdays 20:00-21:00 = Seinfeld, Saturday 08:00-12:00 = cartoons. A filler pool plays between blocks. Sequential blocks pick up where they left off each day, and after an edit they resume after the item they aired last. |
| **Lineup** ("Play a fixed list" in the dashboard) | A hand-ordered list that loops forever from the station's anchor time. |
| **Weather** ("Weather channel" in the dashboard) | No library items: the plugin draws the screens itself. Current conditions, the next twelve hours and the week ahead for up to eight places, cycling over music, with a live clock. See [Weather channel](#weather-channel). |

## Station features

These apply to the library-based modes (Pool, Slots and Lineup). Everything here is optional and
set per station in the editor.

### Bumpers and station cards

**Bumpers** are optional short clips (idents, trailers) that fill the gaps between programs. Pick any
sources, cap the clip length, and optionally reserve a break of a few minutes after every program so
there is always room for one. When bumpers are off, or no clip fits a gap, the **station card** is shown
instead; its text is configurable per station and defaults to "We'll be right back". Clips never appear
in the guide. Two fixed positions can be switched on as well: a **pre-roll** ident that ends every break
right before the next program, and a **post-roll** clip that opens the break after one. Each picks from
its own sources, or from the bumper sources when it has none; both come out of the existing break, so
programs still start on the grid, and a position is skipped quietly when no clip fits.

A source for any of the three can be a **folder on the server** instead of something in the library:
type its path under the search box and press **Add folder**. Every video file in the folder and its
subfolders becomes a clip, named after the file, so idents and bumps need no Jellyfin library at all
(a Movies or Shows library drops files it cannot match to a title, and a Home Videos library puts
them on the home screen). Use the path as the server sees it; with Docker that is the path the folder
is mounted at inside the container. A name without a path means a folder under
`data/JellyStations/bumpers/` in the Jellyfin data folder. The plugin reads each file once with
ffprobe (its length, sound, codec, interlacing, HDR) and remembers the answer until the file changes,
so only the first refresh after adding clips takes longer. A file that cannot be read as a video is
listed with the station's excluded items, and a folder that is missing or empty shows as an empty
source in the station's health. New files are picked up when the station's content is refreshed
(nightly, or **Refresh content**), the same as library sources. Folder clips have no tags, ratings or
track choices to tune, only a weight; a single clip can still be left out from the station's content
list. A folder can be a bumper, pre-roll or post-roll source only, not a program source.

**Local weather in the breaks** puts a short run of the [weather channel](#weather-channel)'s screens
(title card, current conditions, radar, forecasts…) into every break that has at least 45 seconds of
room, up to a length you set (1 to 10 minutes), either at the end of the break right before the next
program (or its pre-roll ident) or at the start right after the program (or its post-roll clip). It
stretches into whatever time the clips leave, so a break shorter than the length still gets weather,
and clips and the card take the rest. The places, look and music are those of a **weather channel**
station, picked in the Weather section the editor shows while this is on (the first weather channel
when none is picked), so the forecasts, alerts and radar are fetched once however many stations air
them; only the logo is this station's own. Like a clip, weather in a break is not a guide entry.

### Logo

A station **logo** appears in the guide and on station cards. It can also be drawn over the video as a
corner bug, with a choice of corner, size and opacity. That is off by default because the overlay
filter costs encoder CPU. The bug is set once for every station under Settings; a station that
wants something else (or nothing) ticks **Set the logo bug for this station** on its Logo step, and
the editor says what the plugin-wide default currently is.

### "Up next" card

An **"Up next" card** can be drawn over the last seconds of every program: a translucent panel in a
corner with the next program's title, its poster or episode thumbnail, the season and episode or the
year, and the time it starts and ends in the station's time zone (12 or 24-hour clock). Pick the
corner, the times before the end it appears (one or more, e.g. 1h, 30m, 5m, 30s), how long it stays,
its height and opacity, whether to show the artwork and the times, and how it arrives and leaves: a
fade (the default), a slide in from the nearest side, both, or neither. The card is burned into the
stream by the plugin's own ffmpeg, so every viewer sees it, it stays in step with the picture whatever
the client's HLS delay, and no client support is needed; it cannot be dismissed. Bumper clips and
station breaks are skipped when choosing what to announce, programs too short to carry the card do
without it, and a card that ffmpeg cannot draw is dropped for the session with a note on the station
row. Off by default: like the logo it costs encoder CPU for the whole program, and the two should sit
in different corners. Tick **Also show a "Now playing" card when each program starts** for the same
card naming the program that has just begun, a set number of seconds (0-120, default 5) after its
start: it keeps to the program's own clock, so a viewer who tunes in a little late still sees it at the
right moment, one who tunes in after it does not, and on a program too short to keep it clear of the
"Up next" card only the "Up next" card shows. It adds a second overlay, so a little more encoder CPU.
Like the logo bug, the card is set once for every station under Settings and a
station overrides it with **Set the "Up next" card for this station**; **Use on every station** in
Settings drops every station's own card (or bug) so all of them follow the default again.

### Content sources and filters

Every content source can be tuned from its chip (the ✎ button): series sources take a **season range**
and a **skip specials** switch; genre, playlist, collection and library sources can be limited to
**movies only** or **shows only**; every expanding source can take a **max rating** ("PG / TV-PG" and
below, with an "allow unrated" switch), a **year range** and a smallest **picture** size (4K only,
1080p or better, 720p or better); and any source gets a **weight** (×1 to
×10) that controls how often it appears compared with the other sources. Episodes without their own
rating use the series rating, and the year filter uses the show's year for episodes. The picture
filter goes by the size Jellyfin read from each file, by width or height (a 3840×1600 scope film is
4K), and leaves out files whose size it does not know; "4K only" on a station set to 4K means nothing
is scaled up. Pools can also
run **marathons**: play 2 to N episodes of a show back to back before switching.

Every source also has an **Audio** and a **Subtitles** choice, so an anime series can play in
Japanese with English subtitles burned into the picture while the rest of the station keeps the
station's language (the encoding profile's audio language preference). The lists show the languages
actually found on the source's files with file counts. Subtitles can be limited to **only when the
audio language is missing** from a file: ask for English audio with English subtitles "if needed" and
dubbed episodes play dubbed while the others play in the original language with subtitles. Text
tracks (SRT, ASS, MP4 text, WebVTT, and external subtitle files Jellyfin has found) are rendered by
libass after scaling and tone mapping; PGS and DVD bitmap tracks are overlaid as pictures. Embedded
text tracks are extracted once into `data/JellyStations/subtitles` (the next program's track is
extracted while the current one plays, so program starts do not wait on it). Full subtitles win
over forced-only and hearing-impaired tracks in the same language. Press **Refresh content** after
changing a source's tracks; the server needs at least one font installed for libass to draw with.

The editor's **Content** section lists everything a station expands to, with a text filter, totals,
and an **Exclude** switch per item for the one episode or film that does not belong. Exclusions are
saved with the station and survive recompiles. A station can also **skip items shorter than** a
number of minutes, which keeps shorts and stubs out of pools and blocks.

Films split across files (Blu-ray `part1` / `part2`, which Jellyfin stacks into one movie) are
scheduled at their full combined length and play straight through, one guide entry. Items without a
known runtime are skipped and listed in the editor; refresh their metadata in Jellyfin and press
**Refresh content**.

### Air history

Every station keeps a log of what it aired: once a minute the plugin notes the programs on each
enabled station's timeline (a slot that aired counts, whether or not anyone watched; an hour or more
with the server off is not back-filled). The log is never read while a schedule plays. It matters at
the moment a station gets a new schedule, which happens when an edit changes the timeline, when a
refresh finds new or removed content, or when you press **Reshuffle now** on the station row. The
program on the air finishes first, bumpers and all, and the new schedule begins where the old one's
next program would have started, so nothing jumps mid-program and the slots stay where they were (a
station showing its card for long switches within the grid). The guide and the preview show that
program marked as the previous schedule. The log is frozen into the new schedule,
which then continues from it:

- With *episodes in order*, every series carries on from the episode after the one that aired last,
  in the pool and in time blocks, instead of going back to its first episode. If that episode has
  since vanished from the library, the next one by number is used.
- A Sequential or episodes-in-order block resumes after the item it aired last; the stream between
  blocks skips what it had already played in the current pass (the next pass is full again).
- The series or film that was airing when the schedule changed never leads the new one, and the
  rest rule counts what the old schedule just aired.

Shuffled blocks and plain shuffles are dealt afresh, as before. A refresh that finds the content
unchanged keeps the timeline byte for byte, and a station with no log schedules exactly as it did in
earlier versions. **History** on the station row lists what aired, when and how often, and how long
ago the current schedule was dealt; **Clear** empties the log (the current schedule holds until the
next one). Schedule rows, the content table and the Now line say when a title last aired and how
often. The log is kept in the data folder under `history/` and is not part of an export.

### Our household

Settings has **Our household**: the Jellyfin users whose play history a station may read. Tick nobody
and no station reads any history, whatever its own switches say. Something counts as watched when
everyone ticked has played it. Each station then has two switches on its content step, both off by
default:

- **Skip what we finished in the last N days** leaves out any film or episode the household finished
  within that many days, by Jellyfin's played flag and last-played date, and lists them under the
  station's excluded items as "Watched recently". It comes back by itself once the days have passed.
- **Follow our progress** starts a series at the first episode nobody has watched and skips ahead as
  the household watches, in the "episodes in order" play orders (the pool, the filler, a block). The
  channel never goes back behind where it already is: when it has aired past the household, it carries
  on. Watching on the channel itself does not count as played in Jellyfin, so a series the household
  only ever watches on air plays through in order like any other.

Both are read when the station is compiled, so every viewer still sees the same schedule. Every half
hour the plugin looks at the household's history and recompiles the stations where it has moved (a
film finished, a series watched further, a skipped film old enough to return), and the guide follows;
Refresh content does the same at once. A fixed list is never touched.

### Why this is playing

Schedule rows, the Now line on a station row and the content preview carry a reason line for every
program: the block or pool it comes from and its play order, the source that brought it in ("from
Genre “Comedy”"), its place in a marathon ("marathon 2 of 3"), the family-hours rule in force ("family
hours: up to PG until 20:00", or "R: outside family hours") and whether the household's progress placed
it, beside when the title last aired.

### Tags

Library **tags** work both ways. A **Tag** source plays everything carrying a tag (for example
"christmas", as TMDB tags holiday films), including every episode of a tagged series. **Excluded
tags**, per station or plugin-wide in Settings, keep tagged items off a station when a genre, library,
playlist, collection or series source expands to them. Hand-picked movies and episodes, lineups, and a
Tag source for that same tag are never affected, whatever order the sources are in, so a seasonal
holiday station keeps its films while "christmas" stays off every regular channel all year. Items
dropped by a tag rule appear in the Content section marked "by tag".

### Excluded libraries

A **Genre** or **Tag** source with no library picked searches every library on the server, and so do
station suggestions and "Not on a channel". **Excluded libraries**, per station or plugin-wide in
Settings, leave libraries out of that: a Genre or Tag source with no library picked skips them, and a
collection or playlist drops the items that live in them (listed in the Content section as "by
library"). Picking a library on purpose still plays it: a Library source, a Genre or Tag source set to
that library, or a series, season, movie or episode from it. A station follows the plugin-wide list
unless it turns off **Also apply the excluded libraries from Settings**, so a Kids channel can leave out
a horror library of its own while a holiday channel still reads a library left out everywhere else.
Libraries excluded in Settings are also left out of station suggestions and "Not on a channel".
Changing either list recompiles the stations it touches. Importing a station from another server drops
the libraries this one does not have.

### Hiding new additions

**Hide shows and movies added after** (Settings, Content rules) keeps anything added to the Jellyfin
library after a date off every station: genre, tag, library, collection and playlist sources drop it
(listed in the Content section as "by date added"), and station suggestions and "Not on a channel"
ignore it. The date itself still plays, in the server's time zone. An episode goes by the date its
show was added, so new episodes of a show that was already there keep airing. A show, season, movie or
episode picked by name, and a fixed lineup, always play. Bumper clips and other plain videos are not
affected. It is off while the date is empty; changing it recompiles all stations.

### Family hours

Pools can carry **family hours** (daytime rating rules) such as "nothing above PG between 06:00 and
20:00" (station time zone). The schedule moves items that would overlap a window to a later slot; if
nothing fits, that slot shows a station card. Items can only be moved within their cycle, so a pool
whose full cycle is shorter than the restricted window will show cards rather than defer; with a few
hours of content this is never an issue. When the pool has time blocks, an item a rule keeps off the
air is skipped and comes up later in the pass instead. Blocks are already time-bound and are not gated.

**Shape the day like a channel**, above the rules, writes them in one go: **Kids by day** (G until
19:00, PG until 21:00), **Family evenings** (PG until 21:00, plus a Family movie night block Friday and
Saturday at 19:00), **Grown-up nights** (PG-13 until 20:00, plus a Prime-time feature block every night
at 20:00) or **Weekend movie marathons** (a six-hour block Saturday and Sunday from 13:00). On a shuffled
station the block is added filled with the pool's sources, with a guide title, for you to trim.

### Seasonal stations

A station can be **seasonal**: give it one or more yearly date ranges (for example December 1 to
January 6, or pick a preset such as Halloween or Holiday season) and it is only listed in the guide
during those dates, in the station's time zone. Off season it stays in the dashboard with an "Off
season until …" badge and comes back by itself.

### Padding and the schedule anchor

Optional **padding grid** (5/15/30/60 minutes) rounds every program up to the grid like real TV,
filling the gap with a station card. **By length** padding instead gives each program a slot sized to
it: anything up to an hour fills half hours (a 22-minute episode gets 30, a 44-minute one 60) and
anything longer fills whole hours (a 95-minute film gets 2 hours). The bumper break counts toward
the length. The schedule anchor can be set to "now" from the editor, and a saved station has a
**Start schedule from now** button on its row.

### Time block repeats and templates

A block repeats every week unless its **Repeats** setting says otherwise: every N weeks counted from a
chosen date, certain weeks of the month (1st to 4th, or last; weeks run Monday to Sunday and belong to
the month of their Monday, so a weekend stays together), or only on listed dates. A "Harry Potter
weekend" is a Saturday and Sunday block with the collection as its source, set to the first week of the
month or to the dates you want; list it above any regular block it should take over from, since the
earlier block in the list wins when two coincide. Sequential blocks continue where the previous
occurrence stopped, however far apart the occurrences are.

Any block can also **repeat every N minutes** (5 or more) from its start time until a time of day or
midnight, each repeat with the full duration; an earlier block in the list still wins where a repeat
lands on another block.

A block can carry a **guide title** ("Saturday Morning Cartoons", "The Late Movie"): the Jellyfin
guide then shows it as the title of every program the block plays, with the program's own title
(series and episode, or the film) on the episode line. Filler that takes the block's remainder keeps
its own titles. Changing the guide title redraws the guide and does not reshuffle the station.

A block's **What plays** can be **Local weather** instead of programs: the occurrence is one run of the
[weather channel](#weather-channel)'s screens, a real guide entry titled from the block name (or the
weather channel's guide title), with the places, look and music of the weather channel picked in the
station's **Weather** section, which the editor shows while such a block exists. "The weather at the
top of every hour" is a 5-minute weather block at 06:00 repeating every 60 minutes until 23:00.

A time block can be saved as a **template** (bookmark button on the block; it asks for a name and
whether to **keep the sources**, so a template can carry its shows or only its days, time and order)
and added to any station from the dropdown next to "Add block". When a template with sources is
added, any source whose id this server does not know (a template imported from another server, or a
library that was removed and added again) is matched by title the way Import does, and what cannot
be matched is dropped and said. Templates are managed in Settings. The same dropdown offers four
**starter blocks** that ship with the plugin: Saturday morning cartoons (Saturday 07:00, four hours,
each show's episodes in order), Prime-time movie (every day 20:00, three hours, shuffled), Late night
(every day 23:00, three hours) and Weather on the hour (five minutes of the weather screens every
hour from 06:00 to 23:00). They carry the days, time and play order but no sources; add those on the
block. A template saved under a starter's name takes its place.

### Week layouts

A **week layout** is a whole broadcast week of time blocks in one piece. Three ship with the plugin:
**Classic broadcast week** (cartoons on weekday mornings and all Saturday morning, reruns through the
day, a Sunday matinee, a movie every night at eight and grown-up shows late, with nothing above PG-13
before eight in the evening), **Movies all day** (a family matinee every afternoon, the main feature
at eight, a late movie, shuffled films in between) and **Kids by day, grown-ups by night** (cartoons
after school and on Saturday morning, a family movie on Friday and Saturday nights, grown-up shows
from ten, everything rated PG or below in between). The dropdown next to "Add block" lists them
under "Week layouts": picking one and pressing Add block adds every block at once, without sources,
for you to fill; the week grid shows the shape. **Save blocks as layout** (next to Add block) keeps a
station's blocks, and in Shuffle mode its family hours, as a layout of your own, with or without the
sources. The form also asks what [Suggest stations](#filling-out-the-lineup) should fill each block
with from the library when it offers the layout (its own sources as saved, everything, kids, family,
family movies, movies, reruns or grown-up) and what plays between the blocks; a block with sources
defaults to them, one without to everything. One saved under a built-in's name takes its place, and
Settings lists and deletes them. The built-in layouts are also what Suggest stations offers first,
each block filled from the library the same way.

### Station templates

**Save as template** (on the editor's first step) keeps everything about a station except its content:
mode, order, padding, family hours, cooldown, time blocks with their days and times but without their
shows, filler order, bumpers and their clips, the weather look (units, theme, screens, timings; not
the places or the music), the logo color, the logo bug, the "Up next" card, the encoding profile, the
seasonal windows, excluded tags, minimum runtime and the break card text. Saved templates appear first
on the **New station** page, before the built-in presets (Shuffle a collection, Kids channel, Movie
night, Comfort reruns, Holiday channel, One show start to finish, Weekly schedule, Play a fixed list,
Weather channel), which are templates too, just not stored. Saving under a preset's name replaces that
preset; deleting the saved one (Settings) brings the preset back. **Duplicate** on a station row opens
a copy with the content and logo included, under the next channel number.

### Export and import

**Export** downloads every station plus the saved station templates, block templates and week
layouts as one JSON file; **Import** creates or updates stations from such a file (matched by id,
then by name) and replaces templates and layouts with the same name, which makes station sets easy
to back up, share, or hand-edit. A bare
JSON array of stations, the pre-1.21 export format, still imports. Hand-picked items (movies, series,
seasons, episodes, collections, playlists, libraries) are matched by title when their ids are unknown
on the importing server, so a station file from another server, or one of the examples under
`examples/stations/`, imports cleanly; anything that cannot be matched is dropped and listed. Logos
are not part of the file, and an imported encoding profile's extra ffmpeg arguments and hardware device
are cleared and listed in the result (they reach ffmpeg's command line verbatim, so a file from elsewhere
must not be able to set them; re-enter them in the editor if they were wanted).

## Weather channel

A **Weather channel** station is in the spirit of the cable weather channel's "Local on the 8s": no
voice, no library items, just forecasts drawn as full-screen graphics over music. Pick up to eight
places (a search box finds towns and cities and fills in the coordinates and time zone) and the
channel cycles through them. Other stations can air the same places in a weather time block or in
their breaks (see above); they point at the weather channel rather than keeping places of their own,
so every forecast, alert and radar frame is fetched once, and the channel's editor lists them.

### Screens and cycle

For each place the channel shows **current conditions** (big temperature, condition, feels like,
high and low, humidity, wind, gusts, pressure, cloud cover, sunrise and sunset), the **next 12
hours** (hourly icons, temperatures, the chance of rain, snow, a mix or ice, and a temperature
curve) and the **7-day forecast**, then a **travel cities** screen with every place at a glance.
Each place opens with a short **title card** (its name and region over a faint icon of its
conditions; 3 seconds by default, 1 to 10, or off) so the eye knows the channel has moved on, and
while a place has a weather alert in force an **alerts** screen comes before its current conditions
(see below). Screens cross-fade; each stays a configurable number of seconds (default 10). With **On the 8s** a
full pass starts at :08, :18, :28... and the rest of each ten minutes repeats current conditions,
like the real format. Three colour themes (classic blue, dark, light), °F or °C with matching wind
and pressure units, a 12 or 24-hour clock, and the station logo on every screen. The lower band
carries the **local time in that place's own zone** as a live clock, the music credit, and "Weather
data by Open-Meteo.com".

The guide shows one entry per hour (configurable, 15 minutes to 4 hours) titled from a template,
default "Local weather: Boston, Denver, Tokyo", so the channel reads like a channel and not like a
hundred three-minute programs. The cycle runs from the station clock, so every viewer sees the same
screen at the same moment and tuning in lands mid-cycle like real TV.

### Forecasts

**Forecasts** come from [Open-Meteo](https://open-meteo.com) (free for non-commercial use, no account
or key, data under CC BY 4.0, hence the attribution on every screen). This is the only part of the
plugin that talks to the internet; it is per station, and the only thing ever sent is a latitude and
longitude. Each place is polled every 15 minutes while the station is enabled and in season (failures
back off up to 15 minutes), reports are cached under `data/JellyStations/weather/` so a restart has
something to show, and when a report is older than the station allows (default 3 hours) the screens
say so plainly instead of showing old numbers as current. The editor's **Forecast status** table shows
the last fetch and any error per place, **Fetch now** polls at once, and **Preview screen** renders
any screen for any place as it will air. Rendered screens are PNGs under `data/JellyStations/weather/screens/`,
regenerated only when the report, the clock hour or the look changes.

Screens are drawn with SkiaSharp, which the Jellyfin server already ships; the Inter font (SIL Open
Font License) is embedded in the plugin.

### Radar

With **Show the local radar screen** (on by default) each place's current conditions are followed by
a **local radar** screen: a loop of about the last hour of precipitation radar over a
map of the area, with nearby towns, the place marked, a light-to-heavy legend and the clock of the
frame on air. Four map areas: metro (about 250 miles across), state (500, the default), regional
(1,000) and wide (2,000). Short screens play the loop once; longer ones repeat it about every eight
seconds, holding the newest frame a moment each time.

Two sources, picked per place: **NOAA MRMS** (the national NEXRAD mosaic with ground clutter,
birds and interference removed) as map tiles from the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/ogc/)
for places in the contiguous United States (six-minute steps, about six minutes behind the clock), and [RainViewer](https://www.rainviewer.com/api.html) everywhere else (ten-minute steps, tiles
stitched by the plugin; free for non-commercial use with the credit the screen shows). Frames are
fetched every five minutes while the station is enabled and in season, only the frames not already on
disk, and kept under `data/JellyStations/weather/radar/` so a restart has a loop to show. A place no
source covers simply skips the screen. The map underneath (coasts, lakes, country and state borders,
towns) is [Natural Earth](https://www.naturalearthdata.com/) 1:10m data (public domain), simplified
and packed into the plugin (`dev/basemap/` has the build script), so nothing but the radar itself is
fetched. The editor's forecast status shows the radar source, frame count and newest frame per place.

### Forecast radar

With **Show the forecast radar screen** (on by default) the local radar is followed by a **forecast
radar** screen on the same map: where the model expects the rain and snow to go, from now out to a
configurable **look-ahead** (1 to 18 hours, default 3) at a configurable **step** (15 or 30 minutes or
an hour, default 15). The loop is kept to 25 frames, so a long look-ahead at a short step plays at
the next step up (12 hours at 15 minutes plays at 30). The header says which time each frame is a
forecast for and the map credits the model run it comes from.

The frames are NOAA's **HRRR** model (High-Resolution Rapid Refresh: a new run every hour, forecast
reflectivity every 15 minutes out to 18 hours), served as map tiles by the
[Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/ogc/), so the screen is for places in
the contiguous United States only; places elsewhere skip it. The plugin finds the newest published run
by probing the last few hours, fetches the frames from now to the look-ahead plus two hours (so the loop
stays whole until the next run is up), tops the window up as the clock moves, and keeps them under
`data/JellyStations/weather/radar/<place>/forecast/`. The editor's forecast status shows the run, the
frame count and how far out the frames reach; **Preview screen** shows the furthest frame.

### Alerts

With **Show an alerts screen** (on by default) a place that has a watch, warning, advisory or
statement in force gets an **alerts** screen right after its title card: each alert in a panel with
a colour bar for its severity (the NWS's extreme/severe/moderate/minor ramp), when it runs in the
place's own time ("Until 4:00 PM", "From Thu 7:00 AM until Fri 1:00 AM"), the area it covers and as
much of its text as fits, with the "WHAT... WHERE... WHEN..." bullets turned into headings. Up to
three alerts fit a screen; any more are counted. The current, hourly and 7-day screens carry a
one-line strip meanwhile ("Winter Storm Warning until Thu 4:00 PM · 1 more"). A place with nothing
in force simply skips the screen, so most of the time the channel looks as it did.

Alerts come from the [US National Weather Service API](https://www.weather.gov/documentation/services-web-api)
(free, no key, public domain), which covers the United States and its territories; places elsewhere
skip the screen, and the editor's forecast status says "not covered". Each place is checked every
five minutes while the station is enabled and in season (failures back off up to 15 minutes), test
and exercise messages and cancellations are dropped, and the last answer is kept under
`data/JellyStations/weather/alerts/` so a restart has it. The status table shows the strongest alert
and how many more; **Preview screen** can show the alerts screen and the title card.

### Music

**Music** plays underneath from two kinds of source, which can be combined: items from your Jellyfin
music library (playlists, albums, artists, music genres or single tracks, through the same picker as
the other modes) and every audio file in a **folder** on the server (a name means a folder under
`data/JellyStations/music/`; an absolute path works too; mp3, flac, ogg, opus, m4a, wav and more, tagged
with ffprobe at compile time). Tracks play back to back in a seeded shuffle that only repeats once
every track has played, the same for every viewer and continuous across the plugin's internal segment
boundaries, at a configurable level, with "Now playing: title – artist" drawn on the screens (switchable).
Several folders can be listed, separated by `;`. New files in a folder are picked up when the
station is recompiled (nightly, or **Refresh content**); with music off the channel is silent.

**Level the music** (on by default) plays every track at the same loudness: each file is measured once
in the background with ffmpeg's `loudnorm` analysis (a few seconds per track, one at a time, at low
priority) and the answer is kept in `data/JellyStations/music-loudness.json` keyed by path, size and
modification time; the track is then played with the gain that brings it to −18 LUFS, never pushing
its true peak past −1 dB (a quiet, dynamic recording is raised only as far as its peak allows). Until a
track has been measured it plays as recorded, so music starts at once and evens out as the
measurements come in; the forecast status in the editor says how far they have got. The music level
setting applies on top. Where one track ends and the next begins they fade out and in over half a
second; the plugin's internal segment cuts stay seamless.

### Music packs

The plugin bundles **no audio**, but the editor offers **music packs**: curated instrumental sets
under licences that allow playing and passing them on. **Get it** fetches each track from the
artist's own site into `data/JellyStations/music/<pack>/`, checks it against its published SHA-256,
writes a `CREDITS.txt` beside the files and recompiles the stations that use the folder; a run that
stops picks up where it left off. The starter pack, **Lounge and light jazz**, is thirty pieces by
Kevin MacLeod (CC BY 4.0, about 1 h 54 min, 240 MB) in the register the cable weather channel is
known for, "Local Forecast" included; the on-screen title and artist line is the credit the licence
asks for, so leave it on. A second, optional pack, **Lo-fi jazz guitar** by HoliznaCC0 (CC0, two
short albums), lives on the Free Music Archive, which needs a free account to download, so the
editor gives the links and the folder to drop the files into. **Use this folder** adds the pack's
folder to the station. "Royalty free" and "free to redistribute" are different things; the packs
only carry licences that allow both, and anything else you have the right to play goes in a folder of
your own.

## Requirements

- Jellyfin **12.x** (the plugin targets ABI 12.0.0.0 and .NET 10). Jellyfin 10.11 is not supported.
- ffmpeg reachable by the server. The official Docker image and standard installers bundle
  `jellyfin-ffmpeg`; the plugin uses the server's configured encoder path by default.
- CPU budget: roughly one core per *actively watched* station at the default 720p profile.
  Hardware encoders (`h264_nvenc`, `h264_qsv`, `h264_vaapi`) can be configured in Settings, and
  hardware decoding follows Jellyfin's own transcoding setting by default (4K HEVC sources are
  the heavy part; decoding them on the GPU is what keeps a 4K movie station real time).
- Internet access from the server to `api.open-meteo.com` and `geocoding-api.open-meteo.com`, only
  for Weather channel stations, and to `incompetech.com` only while a music pack downloads.
  Everything else works offline.
- HDR sources (HDR10, HDR10+, Dolby Vision on an HDR10 base, HLG) are tone mapped to SDR
  BT.709 by the plugin, so by default every channel is a plain 8-bit SDR H.264 stream that
  clients play without re-encoding. This needs `zscale` in ffmpeg (`jellyfin-ffmpeg` has it).
  A station can instead be an [HDR channel](#hdr-channels), which needs an HEVC encoder.

## HDR channels

By default a station is SDR: HDR programs are tone mapped and the whole channel is 8-bit BT.709
H.264, which every client direct plays. Set a profile's **Output** to **HDR10** (Settings >
Default encoding, or the station's own encoding override) and that channel becomes 10-bit
BT.2020 PQ **HEVC Main 10** instead:

- **HDR10 and HDR10+ programs** are scaled in 10 bits and keep their range and mastering
  metadata; nothing is tone mapped. **HLG** is converted to PQ. Dolby Vision plays from its HDR10
  base layer, so profile 5 (no base layer) stays unsupported.
- **SDR programs, slates, "Up next" cards, the logo and weather screens** are converted into the
  PQ container at SDR brightness (100 nits reference white), so the picture looks as it did on an
  SDR channel and the stream never changes format at a program boundary. A live MPEG-TS cannot
  switch codec or colour space mid-stream without players stalling, which is why the whole
  station is HDR or none of it.
- **An HEVC encoder is required**: `libx265` (software, several times the CPU of libx264),
  `hevc_qsv`, `hevc_nvenc`, `hevc_vaapi`, `hevc_amf` or `hevc_videotoolbox`. The Hardware
  section lists the HEVC encoders in your ffmpeg build, and **Test** with the station runs the
  real 10-bit chain so you can check the speed before switching. Intel UHD 630 and later encode
  Main 10 fine (an i5-8500T does 1080p30 at about 5x real time, and the full 4K HDR decode, scale
  and encode chain at about 3x). The profile's preset applies to `hevc_qsv` and `hevc_nvenc` too:
  on that i5 the SDR-to-PQ chain runs at 2x with Quick Sync's default `medium` and 3.5x with
  `veryfast`.
- **In a virtual machine** pass the host CPU through (QEMU/KVM, Proxmox: CPU type `host`). The
  PQ conversion runs in `zscale`, which is 40x slower without AVX2; a VM with a generic CPU model
  hides it and the Hardware Test reports well under real time with the CPU pegged.
- **Clients**: Android TV, Apple TV, Roku, Kodi and most TV apps direct play HEVC HDR10 and the
  display switches to HDR mode. Browsers mostly do not, so Jellyfin transcodes the channel for
  them. Turn on **tone mapping** under Dashboard > Playback > Transcoding, or those transcodes
  come out washed out. Jellyfin remuxes the channel for direct-play clients exactly as it does an
  SDR one.
- The guide and Live TV channel report `hevc`, and the stream is declared to Jellyfin as HEVC
  Main 10 BT.2020 PQ. Jellyfin still probes the stream once per output format (it caches a live
  channel's probe for good under the media source id, which is therefore derived from the codec, resolution
  and range), so a station switched to or from HDR10 takes the new format at its next tune-in after
  a probe of a few seconds; viewers already on it should change channel and back. `ffprobe` on the
  stream URL should show `hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084)`.

## Install

### From the plugin repository

1. **Dashboard > Plugins > Repositories**, press **+**, give it any name (say "JellyStations") and the URL
   `https://raw.githubusercontent.com/jdaubert12/JellyStations/main/manifest.json`, and save.
2. **Dashboard > Plugins > Catalog**: JellyStations is listed under Live TV. Install it and restart Jellyfin
   when asked.
3. New versions then show up in the catalog and install like any other plugin update.

The manifest lists every release with its download URL and MD5, and is updated by the packaging
script with each release.

### By hand

1. Download `JellyStations_1.16.1.0.zip` from the [releases page](https://github.com/jdaubert12/JellyStations/releases)
   and unzip it, or build `Jellyfin.Plugin.JellyStations.dll` yourself.
2. Copy the DLL (and `meta.json` from the zip) into a folder named `JellyStations_1.16.1.0` inside Jellyfin's plugins directory:
   - Docker: `/config/plugins/JellyStations_1.16.1.0/` (inside the config volume)
   - Linux: `/var/lib/jellyfin/plugins/JellyStations_1.16.1.0/`
   - Windows: `%LOCALAPPDATA%\jellyfin\plugins\JellyStations_1.16.1.0\` or `%ProgramData%\Jellyfin\Server\plugins\JellyStations_1.16.1.0\`
3. Restart Jellyfin. **Dashboard > Plugins** should list *JellyStations* as Active and the dashboard
   menu gains a **JellyStations** entry.

Either way, station data lives in `<data>/JellyStations/` (`/config/data/JellyStations/` in Docker) and
survives plugin upgrades.

**Upgrading from TvStation** (the plugin's name up to 1.14.2.0): the id is unchanged, so the catalog
offers JellyStations as an update and your stations carry over; the data folder is moved from
`<data>/TvStation/` to `<data>/JellyStations/` on first start and Live TV channels keep their ids.
Jellyfin retires older plugin versions by name, though, so an old `TvStation_<version>` folder is not
replaced automatically: JellyStations marks it for removal when it starts and logs a warning, and one
more restart clears it. Installing by hand, delete the old folder yourself and skip the second restart.
API routes moved from `/TvStation/...` to `/JellyStations/...`.

The folder must be readable and writable by the user Jellyfin runs as (on Linux packages
`chown -R jellyfin:jellyfin /var/lib/jellyfin/plugins/JellyStations_1.16.1.0`); with wrong ownership the
server sits on "Starting" and never finishes. For Docker, `docker cp Jellyfin.Plugin.JellyStations.dll <container>:/config/plugins/JellyStations_1.16.1.0/`
followed by `docker restart <container>` is enough.

## Using it

### Your first station

With no stations yet, the dashboard opens on **what your library could support**: tick the suggested
channels and press **Create selected**. **New station** starts from a template: a built-in preset (Kids
channel, Movie night, Comfort reruns, Holiday channel, One show start to finish, Weekly schedule, Play a
fixed list, Weather channel, or a plain shuffle) or one you saved from another station (see
[Station templates](#station-templates)); it fills in the schedule settings and the look, you add the
shows and movies, and everything can be changed later.

1. Open **Dashboard > JellyStations > New station**.
2. Give it a name and channel number, pick a mode, add content with the picker, and use
   **Preview** to see the next day of programming.
3. **Save & refresh guide**. Within a few seconds the station appears under **Live TV**.
4. Tune in from any client. The stream starts at the live position of the current program.

### The editor

The editor walks through three steps: **Name and look** (name, number, a logo made from the name in a
color of your choice, with a background pattern, and optionally the color, seeded from the name,
number and what the channel plays), **What plays** (shows, films and how they play) and **When**
(family hours, time blocks, the dates the channel is listed, and a preview). Time blocks are painted
onto a seven-day grid: click or drag to add one, drag sideways to cover several days, click a block to
edit it. The rarely needed settings (call sign, padding grid, schedule anchor, card text, encoding) sit
under **Advanced** at the bottom of every step. **All settings** shows the whole form on one page.
Step 2 also has a **Leave out** section: tags and libraries to exclude, the minimum length, and
whether the plugin-wide excluded tags and libraries from Settings apply to this station.

### Keeping stations fresh

Edits that change the schedule (content, mode, anchor, padding, time zone) bump the station's
*revision*, which re-rolls the future schedule deterministically and refreshes the guide. Cosmetic
edits (name, number, logo) do not. A nightly task re-scans the library for stations with
*nightly refresh* enabled so new episodes join the rotation. Added a batch of films and don't want to
wait for the night? **Refresh content** on the dashboard re-scans every station at once and refreshes
the guide if anything changed; **Refresh content** in a station's editor does the same for one. The
dashboard's result lists every channel that changed on its own line with what the scan added to and
removed from it (bumper clips and a weather channel's music tracks are counted apart from programs);
channels with no change are left out.

### Station rows and health

Each station row shows what is on now with the time left, the next two programs, and badges for
anything the last compile flagged: a source that matched nothing, under a day of unique content,
or items that had to be skipped (hover the excluded count for the reasons). If streaming hit a
problem, the row keeps the last error in red until you dismiss it: a file that could not be opened,
with permission denied told apart from a missing file or an unmounted folder, or an encoder that
quit early, with ffmpeg's last log line. **Status** has a Health section listing every station
that needs attention, and the default encoding when it is likely to disappoint (see *Encoding
check* under the encoding settings).

### Status page and hardware

**Status** also shows what each active encoder is really doing, refreshed every five seconds:
whether the hardware decoder is in use (on Linux the plugin checks that ffmpeg holds a GPU device
such as `/dev/dri/renderD128` open; a fallback to software, or a device that failed when the
stream started, is flagged in red with ffmpeg's own line), the encoder, HDR tone mapping, the CPU
cores the ffmpeg process is using, and how far ahead of real time it runs (about +1.5 s when it
keeps up; a negative number is what viewers see as stutter). Problems are spelled out under the
row. The Hardware section lists Jellyfin's transcoding setting, what the default profile resolves
to, the `/dev/dri` nodes the server can see, and the hwaccels, H.264 encoders and tone mapping
filters in this ffmpeg build, with notes on anything that does not line up. **Test** runs a few
seconds of a station's current program through the real decode, filter and encode chain at full
speed and reports which decoder ffmpeg attached and the speed relative to real time, so you can
try a decoder before putting it on a profile.

**Problem files** on the same page is the list of files to fix. An encoder's own log goes when its
stream stops; this list stays, across restarts too. A file is put on it, with its path, ffmpeg's own
line and the station, when:

- it was **missing or could not be opened** when its program came up (the channel showed a card);
- **ffmpeg could not play it** and gave up within seconds, after the encoder's fallbacks (software
  decoding, no tone mapping, no card, no logo) had been tried;
- it **stopped before its listed end**: the file is cut off, or shorter than the length Jellyfin has
  for it (refresh its metadata). The entry says how far in it stopped and how much was owed;
- it **played with decode errors**: three or more lines from the decoder about damaged data, not
  counting the first seconds after a seek into the middle of a file, which draw a few from sound files;
- the **GPU decoder failed on it** although its format is one the decoder takes, so it played in
  software (taken back if the next program fails the same way, which means the device, not the file);
- a **clip folder scan could not read it** as a video.

A file leaves the list when it next plays through cleanly from its start (a viewer tuning in past the
damage proves nothing), when it has been replaced or removed, which the page looks for when it opens
and on **Refresh now**, or when you dismiss it; a dismissed file comes back if it gives trouble again.
If one ffmpeg error shows on every file, the cause is the encoder or the device rather than the files.

**Picture check** on the same page covers the files whose flags are wrong. A DVD or broadcast source
that was encoded without deinterlacing has its fields woven into frames: the file says progressive,
Jellyfin's Media Info says "Interlaced: No", and the lines of interlacing are in the picture all the
same. Every file a station plays that could be one (flagged progressive, SDR, up to 1080 lines, at 25
or 30 frames a second) is looked at once, in the background: up to three six-second samples through
ffmpeg's `idet` filter, at low priority on two threads, well under a second a file on the test
machine. A file counts when at least a quarter of the sampled frames that gave a verdict show fields
and 85% of those agree on one field order; grain and starved encodes make single frames look
interlaced too, but in both orders, and are left alone. The answers are kept in
`interlace-check.json` until a file changes.

- The files found are deinterlaced on stations whose Deinterlacing is "When the file is interlaced",
  with the field order found, from the next time they come up; the program up next on a running
  channel is looked at first. Stations set to "Always" or "Off" are not looked at.
- The section shows how far the check has got and lists the files found, with the share of the
  sample that showed fields. A file wrongly found (none in testing) can only be overruled per
  station, with "Off".
- What it cannot do: undo interlacing that was scaled or blended after weaving (the fields are gone;
  such a file reads as progressive), or restore film cadence. A film-sourced file with 3:2 pulldown
  baked in plays without lines but keeps the pulldown judder; a re-encode from the original with
  inverse telecine is the better picture. Fixing the library copy itself is a re-encode either way.

### Filling out the lineup

**Suggest stations** on the dashboard turns the library analysis into ready-made channels. First come
the **broadcast weeks**: each [week layout](#week-layouts) as a station, its pool everything the
library has (or movies, or everything rated PG or below, as the layout says) and each block filled
by what it is for: everything rated G or below for the cartoons, the half-hour comedies for the
daytime reruns (every show when there are fewer than three), movies rated PG or below for the
matinee, movies for the prime-time slot, PG-13 and TV-14 and up for late night. A block needs as
much content as the plain rule for it would (the same minimums from Settings); one the library has
nothing for is left out and named in the description, and a layout keeps its place only with two
blocks or more. A layout you saved with its sources is offered the same way. Then the rules: genres
and series with enough hours, a kids channel and family movies by rating, franchise marathons and a
"Franchise Nights" slots station, collections, decades, a "Classic Movies" channel for everything made
before 1970, and seasonal channels from holiday tags. A franchise is any group of movies the metadata
provider puts in one collection (TMDB's "James Bond Collection", whether or not you let Jellyfin build
the box set), or failing that any set of titles that share a prefix; a word any title may open with
("Captain", "Princess") does not make one, and the same movie filed twice counts once. **Kitchen
Sink**, offered first after the broadcast weeks, is the whole library on one channel. Tick the ones you want and press
**Create selected**: each arrives with a drawn logo (the same generated card the editor makes), in the
time zone and from the first channel number set above the list (numbers already in use are skipped),
and with the breaks and look of the station template picked under **Look and breaks from**, if any:
its bumpers, pre-roll and post-roll, weather in the breaks, logo overlay, up next card, encoding,
padding, card text and family hours, over the suggestion's own content. The clock on a suggestion
opens **a sample day**: the next 24 hours it would play with those options, before anything is
created (a shuffled channel draws its order again when it is created, so the mix, lengths and breaks
are what you will get, not the exact running order). The pencil opens it in the editor as an unsaved
station with those options applied, to change before it is created. Everything is editable afterwards
like any other station.

More rules look past the plain genre and series channels. A genre with enough hours in movies and
again in episodes becomes two channels ("Comedy Movies" and "Comedy TV") instead of one. The names
different metadata providers give one genre ("Science Fiction", "Sci-Fi", "Sci-Fi & Fantasy"; "War"
and "War & Politics"; "Action" and "Action & Adventure") count as one genre when a library has more
than one of them. A genre that turns out to be a single show's episodes is left to that show's own
channel, and "TV Movie" and "Short" are not genres worth a channel. **Anime** and
**Documentaries** each gather every genre and tag that spell the same thing, and the **Theme**
channels do the same from the keywords the metadata provider attaches, with no tagging by hand:
Musicals, Superheroes, Spies & Secret Agents, Martial Arts, World War II, Westerns, Outer Space, Time
Travel, Creature Features, True Stories, Romantic Comedies, Fairy Tales, Spoofs & Parodies and Black &
White. **Comfort Reruns** puts
the half-hour comedies together (three or more shows, six hours), whether or not any of them could
carry a channel alone. Shows get decade channels too ("1990s TV"), from the year each began. A show
with sister shows, or with two or more movies named after it, is offered whole as **Everything Star
Trek**: the series and the films on one channel. The Holiday channel goes by the Christmas tags; the
looser "holiday" tag, which providers also put on Thanksgiving and Halloween specials, is used only
when a library has no Christmas tag. Two suggestions never share a name.

Suggestions know what is already on the air. Each one shows how many of its hours no enabled channel
plays ("12 h new"), the list leads with the most new hours in each group, and a suggestion whose
content is all on a channel already is hidden behind a **Show them** link rather than offered again.
When channels exist and enough is left over, **Everything Else** offers one station of every movie
and show no channel plays. A channel that plays whole libraries unfiltered, such as Kitchen Sink, is
not counted here or on **Not on a channel**: it plays everything, so it says nothing about what has a
channel of its own.

Under the list, **Almost there** names what came close: "Horror: 6.5 h, needs 8". The amounts a
suggestion needs are in **Settings**, under **Station suggestions** (hours for a genre, a kids
channel, family movies, a decade, the classics and the year they end, comfort reruns, a seasonal
channel and the leftovers station; episodes for a series of its own; titles for a franchise; items
for a collection). Lower them for a small library.

A library that holds nothing but short clips (no episodes, and at least four in five of its videos
three minutes or under) is treated as bumper material, not programs: it stays out of the genre,
decade and rating figures, gets no channel, and the page offers it under **Bumper clips from**.
Pick it and every station created, previewed or opened from the page plays those clips in its
breaks (a station with no break and no padding gets a two-minute break to play them in). As a
library, a folder of bumps needs the **Home Videos and Photos** type to show up in Jellyfin at all (a
Movies or Shows library drops files it cannot match to a title). Clips kept in a plain folder instead
(see [Bumpers and station cards](#bumpers-and-station-cards)) reach suggested stations through a
station template whose bumpers name that folder, picked under **Look and breaks from**.

**Not on a channel** on the dashboard lists the movies and shows no channel plays, from the compiled
content of every enabled station (clips used as bumpers or idents count as on it). Tick titles and
either start a new channel with them or add them to a channel you already have: its pool, its filler
for a weekly schedule, or its list for a fixed list. A show with only some episodes on a channel is
listed with a badge and, when something sets the episodes left out apart (no genres of their own,
not under the genre the rest share, no rating, specials), a line saying so, then the episodes left
out by number, title and file name (the first twelve); adding it again gives
the channel every episode. A filter box narrows the list
by title, genre, rating or library.

## Settings

- **Default encoding**: resolution, frame rate, bitrates, encoder, output range, preset, GOP,
  hardware decoding. All programs on a station are normalized to one profile so clients never
  need to re-initialize at a program boundary. H.264 High 4.1 + AAC, tagged SDR BT.709,
  direct-streams on nearly every client, so Jellyfin only remuxes. A station can override the
  profile, which is the place for per-channel choices:
  - *Output*: SDR (default) or HDR10, see [HDR channels](#hdr-channels). HDR10 needs an HEVC
    encoder; the H.264 profile and level fields apply to libx264 only.
  - *Preset*: the encoder's speed/quality trade-off, `veryfast` by default. libx264, libx265 and
    Quick Sync take the x264 words (Quick Sync knows `veryfast` to `veryslow`; `ultrafast` and
    `superfast` become `veryfast`), NVENC takes `p1` to `p7` and x264 words are translated
    (`veryfast` is `p2`). VA-API, AMF and VideoToolbox have no preset. Blank leaves the encoder's
    own default, which for Quick Sync is `medium` and noticeably slower.
  - *Frame rate*: 24 for a film station (most movies are 23.976 fps and judder when converted
    to 30), 30 for series, 60 only for 60 fps sources. Keep one rate per station; the profile
    must not change between programs.
  - *Deinterlacing*: interlaced files (DVD rips, broadcast captures) are deinterlaced before
    scaling, so the combing never reaches the stream. "When the file is interlaced" (default)
    goes by the flags Jellyfin probed and recorded at compile time and, for files flagged
    progressive, by a look at the picture itself (the **Picture check** on the Status page);
    "Always" deinterlaces every file; "Off" plays them as they are. It runs in software (`bwdif`) on every
    decode path; standard definition costs almost nothing, 1080i some CPU per station. On a 50 or
    60 fps profile every field becomes a frame, so video-shot material keeps its motion. Film on
    NTSC DVD (telecined) plays fine but a one-time re-encode with inverse telecine looks better.
  - *Scaling*: the algorithm that resizes every program to the channel's size, up or down.
    Bicubic (default) is the usual choice. Lanczos keeps more edge detail, most visible when a
    smaller source is scaled up, at close to twice the scaling work and with faint halos on very
    hard edges (subtitles, cartoons). Spline is smooth and the costliest, bilinear the softest.
    It is ffmpeg's software scaler in every case; none adds detail the file does not have, and
    the cost is small next to the encode (about 7 ms of CPU per 4K frame with Lanczos against 4
    with bicubic on the test machine).
  - *Bitrate*: 3500 kbps is plenty for 720p and 8000 for 1080p. Higher only inflates every
    client's download and any transcode Jellyfin still has to do.
  - *Resolution*: 4K (3840 × 2160), 1080p, 720p, 480p or a custom size. A channel has one size:
    a 4K movie on a 1080p station is scaled down, and on a 4K station everything smaller is
    scaled up (limit the sources to "4K only" to avoid that). 4K wants an HEVC encoder and around
    20000 kbps. With libx264 the H.264 level is raised by itself when the size and frame rate
    need more than the one set (4.2 for 1080p at 60 fps, 5.1 for 4K).
  - *Encoding check*: the form says so, as you type, when a profile is likely to disappoint, and
    names the bitrate that suits: 4K from an H.264 encoder (few players take it, so most viewers
    get a transcode); a video bitrate too low for the picture (under 10000 kbps at 4K, 6000 at
    1440p, 3000 at 1080p, 1500 at 720p, 600 below that; HEVC about two thirds as much; half as
    much again at 50 or 60 fps); one so high it only costs bandwidth (two and a half times the
    figure that suits, e.g. 20000 kbps left behind on a station that went back to 1080p); audio
    under 96 kbps. A station with its own profile shows an **Encoding** badge on its row; the
    Status page lists it under Health, and lists a weak default once, with a button to Settings.
    Picking a size in the Resolution list also moves the video bitrate to the figure that suits
    it (3500 at 720p, 8000 at 1080p, 20000 at 4K; less with an HEVC encoder below 4K) while the
    field still holds the suggested figure for the size you are leaving; a bitrate you set
    yourself is left alone.
  - *Hardware decoding*: "Follow Jellyfin" (default) mirrors Dashboard > Playback > Transcoding
    (QSV, VA-API, NVDEC/CUDA, VideoToolbox or D3D11VA) and its device; or pick one and give the
    render node or adapter. Decoding is where 4K HEVC costs its CPU; scaling, tone mapping and
    the logo stay in software. ffmpeg falls back to software decoding when the device cannot
    handle a file, and the plugin drops to software for the session if the device will not open.
    The GPU decoders themselves never fall back, so the plugin decides per file from the codec,
    profile and bit depth recorded at compile time: with "Follow Jellyfin" the files that go to the
    GPU are exactly those Jellyfin's "Enable hardware decoding for" checkboxes (and its 10-bit
    HEVC, VP9 and RExt toggles) allow; a hand-picked decoder takes everything GPUs can decode.
    10-bit H.264, DivX/Xvid and the like always play in software, and the Status page says so.
    QSV is set up as the `*_qsv` decoder for the file's codec (`hevc_qsv`, `h264_qsv`, ...)
    decoding to system memory, not as `-hwaccel qsv`, which in ffmpeg 7 leaves frames on GPU
    surfaces the software filters cannot read; a file whose codec was never recorded stays in
    software until the station's content is refreshed.
  - *VA-API encoding* (`h264_vaapi`) uses the same device and uploads frames itself.
  - *Key frames*: every GOP (2 s by default) starts with an IDR frame and its headers, which is
    where a client tuning in mid-program starts. libx264 and VA-API get forced key frames; QSV,
    NVENC and AMF set them by GOP alone, since their forced key frames are plain I frames that no
    demuxer treats as a key frame (a client would get audio and no video until the next program).
- **Logo bug and "Up next" card**: what every station draws over its programs, with the same
  controls as a station's editor (see [Logo](#logo) and ["Up next" card](#up-next-card)). A station
  follows these unless it sets its own on its Logo step; the editor says what the default currently
  is and starts its own from it. Saving a changed default restarts the streams of the stations that
  follow it. **Use on every station** next to each default drops the stations' own settings so all of
  them follow it again. Stations from before 1.26.0.0 that had the bug or card off now follow the
  default (which starts off, so nothing changes on the air); those that had it on keep their own.
- **Linger**: seconds the encoder keeps running after the last viewer leaves (quick re-tunes
  reuse it).
- **Stop an unwatched stream after**: seconds a station may run with nobody reading it before
  the plugin stops it regardless of the viewer count (default 120; 0 turns it off). Jellyfin only
  reports a viewer gone when the client says so or its connection closes, so a killed app, a TV
  switched off on a channel or a dropped network can leave the count stuck at 1 and ffmpeg
  encoding for nobody; the reader count tells the truth within seconds.
- **New stations**: the padding grid (none, 5/10/15/30/60 minutes, or by length) a new station starts
  with, whether blank, from a built-in preset, from "Not on a channel" or from a suggestion; "Each
  preset's own" leaves each its own choice. A saved station template keeps the padding it was saved
  with, and a station's own padding can be changed freely afterwards.
- **Max concurrent sessions**: cap on simultaneously encoded stations.
- **Slate**: color and whether to draw text / the station logo on break cards.
- **Station suggestions**: how much the library must hold before **Suggest stations** proposes each
  kind of channel (see [Filling out the lineup](#filling-out-the-lineup)). Values out of range are
  pulled back into it on save. This replaces the "Include small channels" box the suggestions page
  used to have.
- **Excluded tags**, **excluded libraries** and **hide shows and movies added after** (plugin-wide), **station templates**, **block templates** and **week layouts** are
  managed here too; see [Tags](#tags), [Excluded libraries](#excluded-libraries),
  [Hiding new additions](#hiding-new-additions), [Station templates](#station-templates),
  [Time block repeats and templates](#time-block-repeats-and-templates) and [Week layouts](#week-layouts).

## Troubleshooting

- *ffmpeg keeps running with nobody watching*: Status shows the session with Viewers 1 or more
  and Readers 0. Normal for the Linger seconds after a viewer leaves; beyond that the viewer
  never told Jellyfin it stopped, and the **Stop an unwatched stream after** setting ends it
  (a warning is logged). The Stop button on the Status row ends it at once.
- *Weather channel shows "Forecast unavailable"*: the server could not reach `api.open-meteo.com`
  for longer than the station's staleness limit, or no report has been fetched yet. The editor's
  Forecast status table has the error per place (DNS, time-out, HTTP status); **Fetch now** retries.
  A place with coordinates 0, 0 was typed rather than picked from the search; pick it again.
- *Weather channel is silent*: music is off, or the folder and sources expanded to nothing (the
  station row says "no music"; the Content section lists the tracks found). Folder names are
  relative to `data/JellyStations/music/` unless absolute, and the Jellyfin user must be able to read
  the files.
- *Channel has no programs*: check the station is enabled and has content; press
  **Refresh guide**. Jellyfin's own guide refresh runs every 24 h.
- *Playback fails to start*: open **Dashboard > JellyStations > Status**. It shows the ffmpeg path,
  active sessions and the last encoder log lines. Common causes are a wrong ffmpeg path, or media
  paths that are not visible from the server (e.g. missing Docker volume).
- *Picture is a station card*: the file for the current program is missing or ffmpeg could not
  decode it; the plugin shows a card until the next program. The station row on the dashboard
  says which: permission denied, file not found, folder not found (share or volume not mounted),
  or the ffmpeg exit code with its last log line.
- *Playback Info says "Transcoding" with reason "video range type"*: on an SDR station the
  stream carried HDR tags. Since 1.11.0 every segment is tone mapped and tagged BT.709; if a
  station was compiled by an older version, **Recompile all** (or a restart) records which items
  are HDR. `ffprobe` on the stream URL should show `yuv420p(tv, bt709)` with no mastering-display
  side data. On an HDR10 station that reason is expected from a client that cannot play HDR (a
  browser, most often): Jellyfin tone maps the channel for it, if tone mapping is on under
  Dashboard > Playback > Transcoding.
- *HDR10 station plays washed out or grey on a phone or browser*: Jellyfin is transcoding the
  channel without tone mapping. Turn on tone mapping under Dashboard > Playback > Transcoding.
- *HDR10 station will not start, "Encoding with hevc_qsv failed"*: the encoder cannot take 10-bit
  input on this GPU or driver (Intel needs Kaby Lake or later for Main 10). Try `libx265` on a
  720p profile, or go back to SDR output.
- *Stutter on a 4K HEVC source*: the plugin's own ffmpeg is probably decoding in software and
  cannot keep real time. Turn on hardware decoding (Settings > Default encoding) or on the station.
- *Is the GPU really being used?* **Status** answers it: the session's Encoder column says
  "qsv decode ✓" only when ffmpeg holds the GPU device open, and turns red when ffmpeg fell back
  to software or the device failed. Press **Test** in the Hardware section to run a station's
  current file through the chain and read which decoder ffmpeg used and how many times real
  time it managed; under 1.0x means that file cannot play smoothly with that profile. The test
  confirms a QSV or CUVID decoder from ffmpeg's own stream mapping, and any other decoder from
  the GPU device node ffmpeg holds open while it runs (Linux, with a software encoder); when
  neither can tell, for example VA-API decode with `h264_vaapi` encode, it says "unverified"
  rather than flagging a problem, since ffmpeg logs a fallback whenever a hwaccel fails. Outside the
  plugin, `intel_gpu_top` (Intel) or `nvidia-smi` (NVIDIA) on the server shows the decoder busy
  while a station plays.
- Live HLS adds 10-30 s of latency behind the encoder; the position shown in the guide is the
  server's.

## HTTP API

Everything the dashboard does goes through the plugin's own endpoints under `/JellyStations`, with the
usual Jellyfin API key or session token. The ones worth calling by hand:

| Endpoint | What it returns or does |
|---|---|
| `GET /JellyStations/Library/Analysis` | One-pass summary of the library: hours per genre, every series with episode count and rating, collections, franchises (the provider's collection name, or shared title prefixes), decades, ratings, tags and libraries (each with its `Videos`, `Clips` of three minutes or under, and `ClipLibrary` when it is bumper material, which keeps it out of every other figure). The basis for station suggestions and the health report. |
| `GET /JellyStations/Library/ClipFolder?path=` | A folder as a bumper source would see it: `ResolvedPath` (an absolute path, or a name under the plugin's bumpers folder), whether it `Exists` and how many `Videos` it holds. Nothing is probed. A folder source on a station is `{ "Kind": "Folder", "Path": "/media/bumps" }` in `Bumpers.Sources`, `Bumpers.PreRoll.Sources` or `Bumpers.PostRoll.Sources`. |
| `GET /JellyStations/PictureCheck` | The look at each file's picture for interlacing its flags do not show: `Files` it applies to, `Checked`, `Failed`, `Pending`, `FoundCount` and `Found` (up to 200: `Title`, `Path`, `FieldOrder` `tff` or `bff`, `Share` of the sampled frames that showed fields). Read from memory; nothing is probed by the request. |
| `GET /JellyStations/Health` | Every station that needs attention, as the Status page lists them. Each station's `EncodingWarnings` are the entries of its `Warnings` about its own encoding profile; `DefaultEncodingWarnings` are those of the default encoding, once, with `StationsOnDefaultEncoding`. |
| `GET /JellyStations/ProblemFiles`, `DELETE .../ProblemFiles/{id}`, `DELETE .../ProblemFiles` | The files that gave trouble on air or in a folder scan, latest first: `Path`, `Title`, `Kind` (`CannotOpen`, `WouldNotPlay`, `EndedEarly`, `DecodeErrors`, `HardwareDecode`, `Unreadable`), `Problem` (the kind in words), `Detail`, `StationName`, `FirstUtc`, `LastUtc`, `Count`. `recheck=true` first drops the files that were removed, replaced or can be opened again and reports how many as `Settled`. Delete dismisses one file by its `Id`, or empties the list. |
| `GET /JellyStations/Stations/{id}/History`, `DELETE .../History` | What the station has aired (per series or film: last start and end, the last episode, the count), latest first, and when the snapshot its current schedule continues from was taken; delete empties the log. |
| `POST /JellyStations/Stations/{id}/Reshuffle` | Deals the schedule afresh from now as a new revision that continues every series from its next episode and rests what just aired. |
| `GET /JellyStations/Stations/Export`, `POST /JellyStations/Stations/Import` | The stations plus the saved station and block templates as one document; import takes that document or a bare array of stations. |
| `GET /JellyStations/Suggestions`, `GET .../Report`, `POST .../Create`, `POST .../Draft`, `POST .../Preview` | Stations the library could support, each with `Hours`, `NewHours` (on no enabled channel yet) and `Covered` (`refresh`; the minimums come from Settings, `minHours` replaces every hours minimum and `minEpisodes` the series one for that call); the same list with `NearMisses` (`Name`, `Have`, `Need`, `Unit`), `ClipLibraries`, the `Thresholds` in force and the number of `Channels`; create the ones with the given `Keys` (`FirstChannelNumber`, `TimeZoneId`, `TemplateId` for the look and breaks, `BumperLibraryId` for a clip library to play in the breaks, `Logo`), returning `Created`, `Errors` and `Warnings`; one suggestion (`Key`) as an unsaved station with the same options applied; the next `hours` (default 24) that suggestion would play with those options, as schedule entries, nothing saved. |
| `GET /JellyStations/BlockTemplates`, `GET .../BuiltIn`, `POST`, `DELETE .../{id}`, `POST .../{id}/Apply` | Saved block templates; the starter blocks no saved template has replaced; save (replaces by name or id); delete a saved one; a template or starter as a block ready for a station (fresh id, sources whose ids are unknown here matched by name, the rest dropped and listed as `Resolved` / `Unmatched`). |
| `GET /JellyStations/Household/Users` | Every Jellyfin user (id and name) for the Settings page's "Our household" list; `HouseholdUserIds` on `PUT /JellyStations/Settings` picks them, `Household` on a station carries its two switches. |
| `GET /JellyStations/WeekLayouts`, `GET .../{id}`, `POST`, `DELETE .../{id}`, `POST .../{id}/Apply` | Saved week layouts first, then the built-in ones; one layout; save a station's blocks as a layout (`Name`, `Station`, `KeepSources`, `Fills` per block and `Filler`; replaces by name or id); delete a saved one; the layout's blocks ready for a station, matched like a block template's. |
| `GET /JellyStations/StationTemplates`, `GET .../{id}/Draft`, `POST`, `DELETE .../{id}` | Saved station templates first, then the built-in presets; a fresh station draft from one; save (replaces by name or id); delete a saved one. |
| `GET /JellyStations/Hardware` | Jellyfin's transcoding setting, what the default profile resolves to, the `/dev/dri` nodes and this ffmpeg build's hwaccels, encoders and filters. |
| `POST /JellyStations/Hardware/Test` | Runs a station's current program through the real chain at full speed and reports the decoder and the speed relative to real time. |
| `GET /JellyStations/Weather/Search?q=` | Place search (Open-Meteo geocoding). |
| `GET /JellyStations/Weather/Status/{stationId}` | Last fetch and any error per place. |
| `POST /JellyStations/Weather/Refresh/{stationId}` | Polls every place now. |
| `GET /JellyStations/Weather/Preview/{stationId}?screen=Current\|Hourly\|Daily\|Travel&location=0&width=1280` | A screen as it will air, as PNG. |
| `GET /JellyStations/MusicPacks` | The pack catalogue with install state. |
| `POST /JellyStations/MusicPacks/{id}/Install`, `POST /JellyStations/MusicPacks/{id}/Cancel` | Start or stop a pack download. |

## Development

```powershell
.\scripts\build.ps1            # build + unit tests
.\scripts\deploy-local.ps1     # build, install into dev/ test container, restart it
.\scripts\package.ps1          # zip + meta.json in dist/
```

See `dev/README.md` for the local Jellyfin 12.2 test container. The scheduling engine
(`src/.../Scheduling`) and stream engine (`src/.../Streaming`) have no Jellyfin dependencies and
are covered by xunit tests under `tests/`.

**Releasing**: bump the version in the csproj, `build.yaml`, both scripts and the READMEs, add the
changelog line to `build.yaml` and `package.ps1`, build Release, run `package.ps1` (it writes the zip
and records the version, checksum and download URL in `manifest.json`), commit, tag `v<version>`,
push, then `gh release create v<version> dist\JellyStations_<version>.zip`. The manifest entry points at
that release asset, so the zip uploaded must be the one the script hashed.

## License

GPL-3.0-only, matching the Jellyfin.Controller and Jellyfin.Model packages the plugin links against.
The Inter font is under the SIL Open Font License 1.1 (`src/.../Assets/Inter-LICENSE.txt`); SkiaSharp (MIT)
is used from the server's own copy and not redistributed. No music ships with the plugin.
