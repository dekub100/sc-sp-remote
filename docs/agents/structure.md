# Directory Structure

```
├── README.md
├── requirements.txt          # Python runtime (aiohttp, pywin32)
├── requirements-dev.txt     # Python dev (pytest, ruff, pytest-asyncio)
├── pyproject.toml            # ruff + pytest config
├── conftest.py               # pytest: adds server/ to sys.path, isolates runtime data
├── .github/
│   └── workflows/
│       └── ci.yml             # GitHub Actions (Linux + Windows + Stream Deck + web tests, CD on tag)
├── tests/                    # Server test suite (one file per server/ module)
│   ├── conftest.py           # Shared fixtures (reset_state, mock_ws, temp_db, lyrics_cache_db)
│   ├── helpers.py            # register_client + fake HTTP responses
│   ├── test_lyrics.py        # lyrics.py: LRC parsing, cache, karaoke
│   ├── test_lyrics_providers.py  # lyrics.py: lrc.red/LRCLIB fetch, matching, fallback order
│   ├── test_handlers.py      # handlers.py: dispatch + per-type handlers
│   ├── test_inbound_validation.py  # handlers.py: junk client state, crashes, cover URLs
│   ├── test_state.py         # state.py: save data, debounce, progress interpolation
│   ├── test_broadcast.py     # broadcast.py: fan-out, state messages, backpressure
│   ├── test_wire_contract.py # pinned v2 payload shapes clients depend on
│   ├── test_routes.py        # routes.py: HTTP + WS endpoints, admin API
│   ├── test_security.py      # routes.py: host/origin gating, WS frame limits
│   ├── test_config.py        # config.py: layering, atomic writes
│   ├── test_protocol.py      # protocol.py: role permissions, error envelope
│   ├── test_logs.py          # log.py + log tail endpoint
│   └── test_manage.py        # manage.py helpers
├── setup.bat                 # One-click Windows installer
├── AGENTS.md                 # Agent instructions (this index)
├── CONTRIBUTING.md           # Running things, release workflow
├── cliff.toml                 # git-cliff config for conventional-commit release notes
├── data/
│   ├── config.default.json   # Shipped defaults (tracked)
│   ├── config.json           # User config, created on first run (gitignored)
│   ├── dev/                  # dev-server config/state/logs/cache (gitignored)
│   ├── state_spotify.json    # Spotify state (runtime, gitignored)
│   ├── state_soundcloud.json # SoundCloud state (runtime, gitignored)
│   └── (logs/, lyrics_cache.db; runtime, gitignored)
├── server/
│   ├── server.py             # Entry point, app wiring, startup/shutdown (routes live in routes.py)
│   ├── config.py             # Paths, defaults, layered config loading, atomic JSON writes
│   ├── log.py                # Logger setup, per-session files + retention cleanup (no rotation)
│   ├── state.py              # SOURCES descriptor, flat state, JSON persistence, debounced saves
│   ├── broadcast.py          # CLIENTS dict, broadcast functions, progress interpolation
│   ├── lyrics.py             # Lyrics providers (lrc.red + LRCLIB), match scoring, SQLite cache
│   ├── protocol.py           # Wire v2: version, per-role allowlist, command vocabulary
│   ├── handlers.py           # Message handlers + dispatch table (10 types)
│   └── routes.py             # WS handler, HTTP endpoints, admin config
├── manage.py                 # CLI: run / dev / install / service subcommands
├── web/
│   ├── index.html / style.css / script.js / lib.js / filter.js
│   ├── admin/                 # Admin panel (config editor + log viewer)
│   ├── obs-widget/           # OBS browser source widget
│   └── tests/                # node --test suite for lib.js/filter.js
├── spicetify-extension/
│   └── remoteVolume.js       # Runs inside Spotify (port 8888)
├── soundcloud-plugin/
│   └── soundcloud-remote-bridge.js  # Runs inside SoundCloud (soundcloud-rpc)
├── streamdeck-plugin/        # TypeScript + Rollup + Elgato SDK; src/actions/ (12 actions) build to bin/, ui/ Property Inspectors share pi-common.js
└── streamerbot-commands/     # Streamer.bot !song/!np commands (import blob + templates)
```

**Ignored:** `data/config.json`, `data/dev/`, `logs/`, `state_spotify.json`, `state_soundcloud.json`, `lyrics_cache.db`, `__pycache__/`, `.pytest_cache/`, `.ruff_cache/`, `streamdeck-plugin/node_modules/`
