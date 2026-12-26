# anime-tui

`anime-tui` is a terminal interface for searching anime, browsing episodes, and playing streams with [mpv](https://mpv.io/). It uses `fzf` for navigation and stores search/history data under your user cache and data directories.

## Install on Arch Linux

The recommended installation is from the AUR:

```bash
 yay -S anime_tui
```

or:

```bash
 paru -S anime_tui
```

The package installs `anime-tui`, the bundled Abyss downloader, Node.js, fzf, mpv
and a Java runtime. Chromium is optional for sites that need a browser to load
episodes or resolve a stream. Poster previews use `chafa` and `curl`.
For DU playback, `python3` also needs PySide6 and Qt WebEngine 6.8 or newer
(Arch packages `pyside6` and `qt6-webengine`).

## Run

```bash
anime-tui
```

In the search screen:

- Type to search.
- Press Enter to select an anime or episode.
- Press `Ctrl-H` to open history.
- Press `Ctrl-E` to view completed anime or switch between completed and history.
- In either list, press `Alt-M` to toggle the selected series' completion status,
  or `Ctrl-S` to return to search.
- Press `Ctrl-J` / `Ctrl-K` to move down/up.
- Press Escape to go back or exit.

In the episode list, press **Enter** for HDX in mpv or **Ctrl-D** to start
directly on DU. Both use the same history and resume positions.

DU requires the site's embedded player. The TUI shows just the video in a
private Qt WebEngine window, without opening a tab or using your browser profile.
Use **Space** to pause or resume, **← / →** to seek five seconds, **M** to mute,
**F** for fullscreen, **Esc** to leave fullscreen and **Q** to quit.
Selecting DU with Ctrl-D keeps it selected for auto-next until you return to the
episode list. The mpv configuration and custom key bindings apply to HDX.

## Resume and auto-next

Unfinished episodes save their playback position every five seconds and once
more when playback stops. Selecting one again resumes automatically. The episode
picker shows `Resume 12:34 / 23:40` (without a total when duration is unknown),
marks completed episodes `Watched`, and initially focuses the most recently
updated unfinished episode. Otherwise it prefers the episode after the most
recently completed one, or that completed episode if it is the last available.
All episodes remain visible and searchable.

Confirmed natural completion replaces the saved resume data with watched status:
the old position and duration are removed. Quitting, failed playback, and early
EOF do not count as completion. Completing an episode **never automatically marks
the entire series completed**; the history toggle remains manual.

After completion, the next episode in the displayed ordering starts after a
five-second countdown. Enter starts it immediately; Escape cancels and returns
to the picker focused on that next episode. Ctrl-C exits the TUI. The next stream
is resolved only after the countdown, and the final episode returns directly to
selection.

Playback shows elapsed time, duration and how much video is buffered ahead
when available. Resuming progressive Abyss playback first buffers to the saved
timestamp while paused, using a temporary disk-backed packet cache. Preparation
shows the seekable buffered range; playback begins after the resume seek is
confirmed, without requiring the whole download. Cancelling preparation preserves
the previous resume data. If the target cannot be reached, an error is shown
instead of silently restarting at zero; download-first mode can help.

HDX playback requires **mpv JSON IPC**. A custom `PLAYER` must be an
mpv-compatible executable supporting its IPC options and protocol; an arbitrary
video player is not sufficient. Temporary player sockets, disk caches, and
downloader data are cleaned up on normal exit. Download failures can leave the
working directory and log at the reported path.

## Progressive playback

For Abyss streams, mpv targets five seconds of playable video before starting
or restarting after a stall. It normally reads up to three minutes ahead, or
farther to reach a saved position. Startup can take longer on a slow connection.
The terminal shows `buffering` while mpv waits for more data.

The downloader runs in the background. If the next playable segment is missing
for 30 seconds, anime-tui stops that attempt and applies the retry rules below.
Pausing playback or filling mpv's cache does not count as a download stall.
Before playback starts, four consecutive HTTP 5xx failures on distinct segments
including the first one trigger an early switch to the next quality.

If every available HDX quality returns zero bytes in progressive mode, the TUI
automatically tries the same episode on DU. It never switches after sending
video to mpv or in download-first mode. If DU cannot start, the episode stays
selected and the previous resume position is preserved. After an automatic
fallback, the next episode starts with HDX again.

The packet cache can grow throughout the episode. Allow temporary space for it
and the downloader's segments and merged file. If `/tmp` is small, set `TMPDIR`
to an existing, writable directory on a larger disk.

To disable progressive playback and restore full-download-first behavior:

```bash
ABYSS_PROGRESSIVE=0 anime-tui
```

The default quality is high (`h`). When a quality fails before any bytes reach the player, progressive playback moves to the next quality immediately (`h` → `m` → `l`). If an attempt produced bytes but ended incomplete, it retries the same quality up to three times; once bytes have reached the player it never switches quality, to avoid mixing video data. Each quality starts with fresh segments. Downloader launch failures and nonzero exits remain errors. Full-download mode (`ABYSS_PROGRESSIVE=0`) uses only the selected quality.

Override the starting quality with `h`, `m`, or `l`:

```bash
ABYSS_QUALITY=m anime-tui
```

## Configuration

Configuration can be supplied through environment variables or a `.env` file beside the script.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PLAYER` | `mpv` | Player executable supporting mpv JSON IPC |
| `PLAYER_OPTS` | `--really-quiet` | Additional player arguments |
| `PROGRESSIVE_PLAYER_OPTS` | `--cache=yes` | Extra progressive mpv options, e.g. `--cache-pause-wait=3 --cache-secs=120` |
| `ABYSS_DL_JAR` | packaged JAR | Override the downloader path |
| `ABYSS_QUALITY` | `h` | Abyss quality: `h`, `m`, or `l` |
| `ABYSS_PROGRESSIVE` | `1` | Set to `0` to wait for a complete file |
| `PLAYWRIGHT_EXECUTABLE_PATH` | system Chromium when available | Browser executable used for episode and stream discovery |
| `ANIME_TUI_PROXY` | unset | Browser proxy for episode and stream discovery and DU playback (HTTP or SOCKS5). Forces browser lookup; does not proxy search, gateway discovery or HDX downloads. |
| `ANIME_TUI_REQUEST_TIMEOUT_MS` | `15000` | Timeout per HTTP request, including response-body reads |
| `ANIME_TUI_SEARCH_PAGES` | `10` | Search result pages (30 titles each) fetched per query in addition to the quick suggestions |

Example:

```bash
export PLAYER_OPTS='--really-quiet --no-resume-playback'
export ABYSS_QUALITY=h
anime-tui
```

## Install from source

```bash
git clone https://github.com/tuanlyphong/anime_tui.git
cd anime_tui
npm ci --omit=dev --ignore-scripts
./tui_anime.sh
```

You need Node.js 20.19 or newer, npm, fzf, mpv and Java 21 or newer.
Episode and stream lookups try the site's HTTP responses first. If the site
requires JavaScript, Playwright uses `/usr/bin/chromium` when available or its
own installed Chromium. An explicit browser proxy skips the direct lookup.

## Data locations

- Search and episode response cache: `~/.cache/anime-tui/json`
- Poster cache: `~/.cache/anime_tui/posters`
- Live-domain cache: `~/.cache/anime-tui/live-domain.json`
- Watch history: `~/.local/share/anime-tui/history.json`
- Episode resume positions and watched status: `~/.local/share/anime-tui/playback-state.json`

History follows a series when the site changes domains. If `history.json`
cannot be read or parsed, anime-tui reports the error and leaves the file
untouched. Repair or restore it before saving more history.

Search queries combine the site's quick suggestions with up to ten pages of full
search results (30 titles per page), so broad searches are not limited to the
six-item suggestion dropdown. Search results expire after one hour. Episode lists are cached for five minutes,
so returning to episode selection does not launch another browser each time.
Old cache entries without timestamps are refreshed automatically. Empty search
results and failed responses are not cached; cache write failures do not block
searching or episode discovery. The live domain is cached for one hour; when a
cached domain stops resolving, searches and episode/stream loads re-resolve the
gateway and retry once automatically. To force a refresh, remove the response cache:

```bash
rm -rf ~/.cache/anime-tui/json
```

## Troubleshooting

Search errors appear in a non-selectable header above the results; episode and
stream lookup errors are shown in the terminal. HTTP errors
include their status code; stalled gateway/search and stream API requests time out
after 15 seconds by default. Browser navigation and episode-list discovery retain
their separate timeouts. For a slow connection, increase the API timeout:

```bash
ANIME_TUI_REQUEST_TIMEOUT_MS=30000 anime-tui
```

If episode loading fails, verify that Chromium is installed and executable:

```bash
command -v chromium
```

For a non-standard browser path:

```bash
PLAYWRIGHT_EXECUTABLE_PATH=/path/to/chromium anime-tui
```

If progressive playback is incompatible with a particular stream, use:

```bash
ABYSS_PROGRESSIVE=0 anime-tui
```

## License

The bundled `abyss-dl.jar` comes from [AbyssVideoDownloader](https://github.com/abdlhay/AbyssVideoDownloader), which is licensed under Apache-2.0. See [LICENSE](LICENSE) for attribution. The anime-tui project currently has no separately declared upstream license.
