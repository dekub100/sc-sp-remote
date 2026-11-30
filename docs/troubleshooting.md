# Troubleshooting

## Default file paths
1. Spicetify extension: `C:\Users\YOUR_USER\AppData\Roaming\spicetify\Extensions\remoteVolume.js`
2. Soundcloud plugin: `C:\Users\YOUR_USER\AppData\Roaming\soundcloud-rpc\plugins\soundcloud-remote-bridge.js`

## Server won't start

If the data directory is read-only, the server logs a warning and starts with the built-in defaults (state/config won't persist). Point `SC_SP_REMOTE_DATA_DIR` at a writable directory to fix it.

Check that the port in `data/config.json` isn't already in use. Change the port if needed:

```json
{ "port": 8888 }
```

By default the server binds to `127.0.0.1` (localhost only). Set `"host": "0.0.0.0"` in `data/config.json` for LAN access.

In LAN mode the web UI, OBS widget and playback commands work from other devices, but **the admin panel stays loopback-only**. Open it on the machine running the server. If you reach the server through a hostname instead of an IP (e.g. `myrig.local`), add it to `allowedHosts`; the Host-header gate blocks unknown names (that's what stops DNS-rebinding attacks).

## Web UI not loading

The website at `http://localhost:8888/` shows a dual-source remote with Spotify and SoundCloud panels.

- Both panels show album art, track info, progress bar (draggable), shuffle, repeat, and volume slider.
- Spotify panel also has a lyrics toggle and album name.
- The web UI is always served at `/` (there is no enable/disable toggle).
- Switch sources via the **Spotify / SoundCloud** tabs at the top.

## Admin panel

Open `http://localhost:8888/admin` for a web-based config editor and log viewer. The admin API is loopback-only, so it must be opened on the machine running the server.

- **Server Config** tab: most settings apply immediately (polling intervals, log level, lyrics options). `port`, `host` and `backupCount` need a server restart; the save confirmation names them.
- **Log Viewer** tab: browse server log files. Large logs show the last 256 KB instead of the whole file.

## Fixing / reinstalling the Spicetify extension & SoundCloud plugin

Both client scripts can go stale or break after a Spicetify/soundcloud-rpc update. The fix is to reinstall them from this repo:

### Spicetify extension

1. Pull the latest version of this repo.
2. Reinstall: `python manage.py install spicetify` (answers `y` to overwrite).
3. If it didn't auto-apply, run `spicetify apply` manually.
4. Restart Spotify.
5. Still not connecting? Check [Extension not connecting](#extension-not-connecting) below.

### SoundCloud plugin

1. Pull the latest version of this repo.
2. Reinstall: `python manage.py install soundcloud` (answers `y` to overwrite).
3. Restart the `soundcloud-rpc` app (plugins only load on startup).
4. Still broken? Check the plugin is at the default path ([see file paths](#default-file-paths)) and check the server log (`Log Viewer` in the admin panel).

## Extension not connecting

1. Verify the server is running: `http://localhost:8888/` should load the web UI.
2. Open Spotify, click your profile → **Remote Config**, and verify the host/port match your server.
3. Check Spicetify is installed and the extension is applied: `spicetify config extensions remoteVolume.js` then `spicetify apply`.

## SoundCloud integration is fragile

SoundCloud support works by **scraping the SoundCloud website's DOM** via the [soundcloud-rpc](https://github.com/richardhbtz/soundcloud-rpc) Electron app. This is inherently fragile:

- SoundCloud UI changes can break track/state detection at any time.
- Metadata (album art, progress, like status) is read from DOM elements; delays and missed updates are expected.
- `soundcloud-rpc` must be running for any SoundCloud actions to work.
- Track progress is polled on an interval, so it can drift slightly behind the player.
- Since SoundCloud switched to HLS/MSE streaming, its `<audio>` element is detached and uses a `blob:` source. The bridge tracks it through the `play()`/`createElement` hooks and falls back to the timeline's `aria-valuenow`/`aria-valuemax` when the element is unavailable.

If SoundCloud actions stop working, first try [reinstalling the plugin](#fixing--reinstalling-the-spicetify-extension--soundcloud-plugin). If that doesn't help:
1. Check that `soundcloud-rpc` is running.
2. Check the server log for polling or WebSocket errors (`Log Viewer` in the admin panel).

## OBS widget not displaying

- Add a Browser Source in OBS pointing to `http://localhost:8888/obs/`.
- Choose a layout with `?style=classic|minimal|compact|hero` (classic is the default). Recommended Browser Source sizes for each layout are in the [README](../README.md#usage).
- The widget shows album art (hideable via the album art toggle), track info, a progress bar, and a synced/karaoke lyrics line. The minimal, compact, and hero layouts hide lyrics.
- A **source badge** (Spotify/SoundCloud) appears in the top-right corner; the minimal layout shows it as a small inline icon.

## Lyrics not loading

- Lyrics come from [Musixmatch](https://musixmatch.com) first (with word-level karaoke when available), falling back to [LRCLIB](https://lrclib.net). If a track isn't in either database, lyrics will show as unavailable.
- Ensure `enableLyrics` is `true` in `data/config.json` (or toggled on in the admin panel).
- Clear the local cache: delete `data/lyrics_cache.db` and restart the server. Tracks known to have no lyrics are cached as "not found" for 6 hours before being retried.
- Adjust `lyricsFetchTimeoutSeconds` in the admin panel if requests time out.
- Check `lyricsProviderOrder` in the admin panel; remove `"musixmatch"` if Musixmatch is having issues; the server will use LRCLIB only.
- If Musixmatch lyrics suddenly stop but LRCLIB still works, force a token refresh: **Refresh Token** button in the admin panel, or `python manage.py musixmatch-token`.

## Port conflicts

If port 8888 is in use, change it in `data/config.json`. Then open Spotify, click your profile → **Remote Config** and update the port there too. For SoundCloud, update the `SERVER_PORT` value at the top of [the plugin file](../soundcloud-plugin/soundcloud-remote-bridge.js) manually. Update your OBS Browser Source URL and Stream Deck Property Inspector port as needed.

## Config reference

All settings live in `data/config.json` (created on first run from the tracked `data/config.default.json`) or can be edited live via the admin panel at `http://localhost:8888/admin`.

| Field | Type | Default | Description |
|---|---|---|---|
| `port` | int | `8888` | HTTP/WebSocket server port |
| `host` | string | `"127.0.0.1"` | Bind address (`"0.0.0.0"` for LAN) |
| `allowedOrigins` | list | `["http://localhost:8888", "http://127.0.0.1:8888"]` | CORS allowed origins (`"*"` = allow all for CORS, not recommended; never opens the WebSocket gate) |
| `allowedHosts` | list | `[]` | Extra `Host` names accepted by the anti-rebinding gate (needed for hostname access like `myrig.local`) |
| `defaultVolume` | float | `0.5` | Initial volume (0.0–1.0) |
| `enableAlbumArt` | bool | `true` | Show album covers (off = hidden on all clients; stream safety) |
| `enableLyrics` | bool | `true` | Enable lyrics fetching |
| `logLevel` | string | `"INFO"` | One of `DEBUG`, `INFO`, `WARNING`, `ERROR` |
| `backupCount` | int | `3` | Number of old log files to keep |
| `progressBroadcastInterval` | float | `1.0` | Seconds between progress broadcasts to clients |
| `stateSaveDebounceSeconds` | float | `2.0` | Seconds of inactivity before saving state to disk |
| `lyricsFetchTimeoutSeconds` | float | `30` | Lyrics request timeout (per provider) |
| `lyricsProviderOrder` | list | `["musixmatch", "lrclib"]` | Provider priority order (`musixmatch`, `lrclib`) |
| `musixmatchToken` | string | `""` | Musixmatch usertoken; auto-fetched, don't edit manually (use admin panel / `manage.py musixmatch-token`) |
| `spicetifyPollingIntervalMs` | int | `500` | Spotify polling interval (ms) |
| `spicetifyReconnectBaseDelayMs` | int | `1000` | Initial reconnect backoff (ms) |
| `spicetifyReconnectMaxDelayMs` | int | `10000` | Max reconnect backoff (ms) |
| `spicetifyProgressDeltaThresholdMs` | int | `2000` | Progress drift before re-broadcasting (ms) |
| `spicetifyCommandFeedbackDelayMs` | int | `150` | Wait after command before checking state (ms) |
| `soundcloudPollingIntervalMs` | int | `500` | SoundCloud DOM polling interval (ms) |
