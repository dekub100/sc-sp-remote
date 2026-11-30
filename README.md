# sc-sp-remote

![Version](https://img.shields.io/badge/version-3.1.0-blue.svg)

A dual-source remote control for Spotify (via Spicetify) and SoundCloud (via soundcloud-rpc) using WebSockets.

## 🤖 AI-Generated

This project was written entirely by AI ([OpenCode](https://github.com/anomalyco/opencode) & [PI Coding Agent](https://github.com/earendil-works/pi)). I test it to make sure it works, but the approach isn't always idiomatic. Issues and PRs are very welcome.

## Requirements

- Python 3.9+
- [spicetify-cli](https://spicetify.app/docs/getting-started)
- [soundcloud-rpc](https://github.com/richardhbtz/soundcloud-rpc) (for SoundCloud support)

## Quick Start

1. **Install the extensions**: `python manage.py install`
2. **Start the server**: `python manage.py run`
3. Open the **web UI** at `http://localhost:8888/`

Or run `setup.bat` for a one-click install on Windows.

## Usage

| Page        | URL                           |
| ----------- | ----------------------------- |
| Web UI      | `http://localhost:8888/`      |
| Admin panel | `http://localhost:8888/admin` |
| OBS widget  | `http://localhost:8888/obs`   |

The OBS widget ships four layouts: `classic` (default), `minimal`, `compact`, and `hero`. Append `?style=minimal` (or `compact` / `hero`) to the widget URL, for example `http://localhost:8888/obs/?style=hero`.

Set the OBS Browser Source size to match the layout:

| Layout              | Browser Source size          |
| ------------------- | ---------------------------- |
| `classic` (default) | 1000 × 290                   |
| `minimal`           | 640 × 92                     |
| `compact`           | 440 × 100                    |
| `hero`              | 1280 × 240 (max, responsive) |

`classic`, `minimal`, and `compact` are fixed pixel sizes, so the source should match exactly. `hero` scales down to fit a smaller source (never clipping the progress bar) but never grows past 1280 × 240.

Configure the Spotify extension from the profile menu → **Remote Config** (set host/port at runtime, no file editing needed).

> **Note:** Album art is shown exactly as Spotify/SoundCloud provide it. If you're streaming this on OBS and want to be careful, there's a **Show Album Art** toggle in the admin panel.

## Configuration

Edit `data/config.json` or use the admin panel at `http://localhost:8888/admin`. The user config is created on first run from the tracked defaults in `data/config.default.json`.

Full reference: [`docs/troubleshooting.md`](docs/troubleshooting.md#config-reference)

## SoundCloud

SoundCloud support works by scraping the SoundCloud DOM via [soundcloud-rpc](https://github.com/richardhbtz/soundcloud-rpc). This is inherently fragile: SoundCloud UI changes can break detection at any time. See [`docs/troubleshooting.md`](docs/troubleshooting.md#soundcloud-integration-is-fragile).

## Lyrics

Lyrics are fetched server-side and cached in a local SQLite database (`data/lyrics_cache.db`; delete it to clear the cache).

- **Providers:** [lrc.red](https://lrc.red) (primary, synced + plain + word-level karaoke) with [LRCLIB](https://lrclib.net) as fallback. Order is configurable via `lyricsProviderOrder` in `data/config.json` or the admin panel.
- **lrc.red:** free, no token or signup. The server identifies itself with a contactable User-Agent and credits lrc.red in the lyrics UI, as their terms require.
- **Karaoke:** When lrc.red has word-level timing for a track, both the web UI and OBS widget sweep word-by-word in a fixed highlight color.
- **Covers:** Album artwork on all clients can be hidden with the **Show Album Art** toggle (see note above).
- The admin panel also has "Lyrics Fetch Timeout" and "Enable Lyrics Fetching" settings.

> The lyrics UI (especially the word-by-word karaoke styling and sync feel) is heavily inspired by Spicetify's [lyrics-plus](https://github.com/spicetify/cli/tree/main/CustomApps/lyrics-plus). Go star it.

## Service Management

Run the server as a background service (Windows or Linux): [`docs/service.md`](docs/service.md)

## Stream Deck & Streamer.bot

- **Stream Deck**: [`docs/stream-deck.md`](docs/stream-deck.md)
- **Streamer.bot**: [`streamerbot-commands/README.md`](streamerbot-commands/README.md)

## Security

No authentication. Designed for localhost-only use. Do not expose to the internet without a reverse proxy or firewall.

## Development

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup, tests, linting, and release workflow.

## Credits

This project builds on these projects and services:

- **[Spicetify](https://spicetify.app/)** / **[spicetify-cli](https://github.com/spicetify/cli)**: runs the Spotify extension inside the client.
- **[lyrics-plus](https://github.com/spicetify/cli/tree/main/CustomApps/lyrics-plus)**: inspiration for the karaoke lyrics UI.
- **[soundcloud-rpc](https://github.com/richardhbtz/soundcloud-rpc)**: SoundCloud DOM bridge.
- **[lrc.red](https://lrc.red)**: primary lyrics provider (synced, plain, and word-level karaoke).
- **[LRCLIB](https://lrclib.net)**: fallback lyrics provider.

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
