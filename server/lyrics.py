from __future__ import annotations

import asyncio
import json
import re
import sqlite3
from typing import Any, Optional

import aiohttp
from broadcast import broadcast_lyrics_update
from config import LYRICS_CACHE_DB, config
from log import logger
from state import state

_connection: sqlite3.Connection | None = None
_connection_path: str | None = None
_session: aiohttp.ClientSession | None = None


def _get_session() -> aiohttp.ClientSession:
    global _session
    if _session is None:
        _session = aiohttp.ClientSession(headers={"User-Agent": LYRICS_USER_AGENT})
    return _session


def _get_conn() -> sqlite3.Connection:
    global _connection, _connection_path
    if _connection is None or _connection_path != LYRICS_CACHE_DB:
        if _connection is not None:
            _connection.close()
        _connection = sqlite3.connect(LYRICS_CACHE_DB, check_same_thread=False)
        _connection_path = LYRICS_CACHE_DB
    return _connection


def _close_connection() -> None:
    global _connection, _connection_path
    if _connection is not None:
        _connection.close()
        _connection = None
        _connection_path = None


async def _close_session() -> None:
    global _session
    if _session is not None:
        await _session.close()
        _session = None


# --- lrc.red provider ---

LRCRED_BASE_URL: str = "https://lrc.red"
# lrc.red's terms ask clients to identify themselves with a contactable
# User-Agent. Keep the link and contact address in sync with the repo.
LYRICS_USER_AGENT: str = (
    "ScSpRemote/3.1.0 (+https://github.com/dekub100/sc-sp-remote; github@dekub.eu)"
)
# Search hits are ranked client-side; a hit must line up on artist or duration
# within this window before its LRC is trusted.
LRCRED_MAX_DURATION_DELTA_SECONDS: float = 5.0

_LRC_LINE_TAG: re.Pattern[str] = re.compile(r"\[(\d+):(\d+)(?:[.,](\d+))?\]")
_LRC_WORD_TAG: re.Pattern[str] = re.compile(r"<(\d+):(\d+)(?:[.,](\d+))?>")
# lrc.red's search index has no standalone "with" token for normal titles, but
# its query parser still requires every token, so queries containing it return
# zero results. Whole-word matching keeps "without" and "within" intact.
_WITH_WORD: re.Pattern[str] = re.compile(r"\bwith\b", re.IGNORECASE)


def _get_lyrics_timeout() -> aiohttp.ClientTimeout:
    return aiohttp.ClientTimeout(total=config.get("lyricsFetchTimeoutSeconds", 15))


def _lrc_tag_ms(match: re.Match[str]) -> int:
    """Convert an LRC timestamp match to milliseconds."""
    minutes: int = int(match.group(1))
    seconds: int = int(match.group(2))
    fraction: str = match.group(3) or "0"
    if len(fraction) == 1:
        millis: int = int(fraction) * 100
    elif len(fraction) == 2:
        millis = int(fraction) * 10
    else:
        millis = int(fraction[:3])
    return (minutes * 60 + seconds) * 1000 + millis


def _format_lrc_timestamp(time_ms: int) -> str:
    minutes, remainder = divmod(max(0, time_ms), 60_000)
    seconds, millis = divmod(remainder, 1000)
    return f"[{minutes:02d}:{seconds:02d}.{millis // 10:02d}]"


def _parse_lrc_words(body: str, line_start_ms: int) -> list[dict[str, Any]]:
    """Parse enhanced-LRC word tags (<mm:ss.xx>) into karaoke words."""
    matches = list(_LRC_WORD_TAG.finditer(body))
    if not matches:
        return []
    words: list[dict[str, Any]] = []
    leading: str = body[: matches[0].start()]
    if leading.strip():
        words.append({"text": leading, "time": line_start_ms})
    for i, match in enumerate(matches):
        end: int = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        text: str = body[match.end():end]
        if not text:
            continue
        if not text.strip() and words:
            # A separator-only tag belongs to the word before it.
            words[-1]["text"] += text
            continue
        words.append({"text": text, "time": _lrc_tag_ms(match)})
    return words


def _parse_lrcred_lrc(lrc_text: str) -> tuple[str, str, list[dict[str, Any]]]:
    """Split lrc.red LRC into (synced_raw, plain, karaoke).

    lrc.red serves line-timed LRC and, for word-synced tracks, enhanced LRC
    with inline <mm:ss.xx> tags. Untimed tracks come back as plain text.
    """
    timed: list[dict[str, Any]] = []
    plain_lines: list[str] = []
    for raw_line in lrc_text.lstrip("\ufeff").splitlines():
        line: str = raw_line.strip()
        if not line:
            continue
        match: Optional[re.Match[str]] = _LRC_LINE_TAG.match(line)
        if not match:
            # Metadata ([ti:...], [ar:...]) is not lyrics; anything else is plain.
            if line.startswith("[") and line.endswith("]"):
                continue
            plain_lines.append(line)
            continue
        start_ms: int = _lrc_tag_ms(match)
        body: str = line[match.end():]
        text: str = _LRC_WORD_TAG.sub("", body).strip()
        if not text:
            continue
        timed.append({
            "start_ms": start_ms,
            "text": text,
            "words": _parse_lrc_words(body, start_ms),
        })

    if not timed:
        return "", "\n".join(plain_lines), []

    synced_raw: str = "\n".join(_format_lrc_timestamp(item["start_ms"]) + item["text"] for item in timed)
    karaoke: list[dict[str, Any]] = []
    if any(item["words"] for item in timed):
        for i, item in enumerate(timed):
            end_ms: int = timed[i + 1]["start_ms"] if i + 1 < len(timed) else item["start_ms"] + 5000
            words: list[dict[str, Any]] = item["words"] or [{"text": item["text"], "time": item["start_ms"]}]
            karaoke.append({"startTime": item["start_ms"], "endTime": end_ms, "words": words})
    return synced_raw, "", karaoke


def _normalize_match_text(value: str) -> str:
    """Fold a title/artist for fuzzy comparison, keeping non-Latin scripts."""
    text: str = (value or "").casefold().replace("&", " and ")
    text = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", text)
    text = re.sub(r"\b(feat\.?|ft\.?|featuring)\b.*$", " ", text)
    return " ".join("".join(ch if ch.isalnum() else " " for ch in text).split())


def _token_overlap(left: str, right: str) -> float:
    a, b = set(left.split()), set(right.split())
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def _title_match_score(want: str, got: str) -> int:
    if not want or not got:
        return 0
    if want == got:
        return 6
    if want in got or got in want:
        return 4
    return 3 if _token_overlap(want, got) >= 0.75 else 0


def _artist_match_score(want: str, got: str) -> int:
    if not want or not got:
        return 0
    if want == got:
        return 4
    if want in got or got in want:
        return 3
    return 2 if _token_overlap(want, got) >= 0.75 else 0


def _pick_lrcred_hit(
    hits: list[Any],
    params: dict[str, Any],
    duration_ms: int,
) -> Optional[dict[str, Any]]:
    """Pick the search hit that best matches the playing track.

    lrc.red has no structured artist+track+duration lookup, so title, artist
    and duration are scored locally. A title match alone is not enough: the
    artist or the duration has to line up too, otherwise a cover or live
    version wins on title alone.
    """
    want_title: str = _normalize_match_text(params["track_name"])
    want_artist: str = _normalize_match_text(params["artist_name"])
    want_album: str = _normalize_match_text(params["album_name"])
    want_duration: float = duration_ms / 1000
    best: Optional[dict[str, Any]] = None
    best_score: int = 0
    for hit in hits:
        if not isinstance(hit, dict) or not hit.get("isrc"):
            continue
        title_score: int = _title_match_score(want_title, _normalize_match_text(hit.get("title", "")))
        if title_score == 0:
            continue
        artist_score: int = _artist_match_score(want_artist, _normalize_match_text(hit.get("artist", "")))
        hit_duration: Any = hit.get("duration")
        duration_delta: Optional[float] = None
        if isinstance(hit_duration, (int, float)) and hit_duration > 0:
            duration_delta = abs(float(hit_duration) - want_duration)
        if artist_score == 0 and (duration_delta is None or duration_delta > LRCRED_MAX_DURATION_DELTA_SECONDS):
            continue
        score: int = title_score + artist_score
        if duration_delta is not None:
            if duration_delta <= 2:
                score += 3
            elif duration_delta <= LRCRED_MAX_DURATION_DELTA_SECONDS:
                score += 1
            elif duration_delta > 15:
                score -= 2
        if want_album and _normalize_match_text(hit.get("album", "")) == want_album:
            score += 1
        if score > best_score:
            best, best_score = hit, score
    return best if best_score >= 5 else None


def _without_with(query: str) -> str:
    """Drop the standalone word "with" from an lrc.red search query.

    lrc.red's index does not contain "with" for normal titles, yet its query
    parser still requires every token, so a query containing it matches
    nothing. Removing it aligns the query with the index. Whole-word matching
    keeps "without" and "within" intact.
    """
    return " ".join(_WITH_WORD.sub(" ", query).split())


async def _search_lrcred(session: aiohttp.ClientSession, query: str) -> Optional[list[Any]]:
    """Run one lrc.red search. None means the request failed, [] means no hits."""
    async with session.get(
        f"{LRCRED_BASE_URL}/search.json",
        params={"q": query},
        timeout=_get_lyrics_timeout(),
    ) as resp:
        if resp.status != 200:
            logger.warning(f"Lyrics: lrc.red search returned status {resp.status}")
            return None
        data: Any = await resp.json(content_type=None)
    if isinstance(data, dict) and isinstance(data.get("hits"), list):
        return data["hits"]
    return []


async def _fetch_lrcred(params: dict[str, Any], duration_ms: int) -> Optional[dict[str, Any]]:
    """Fetch lyrics from lrc.red. Returns normalized result dict or None to fall through."""
    session = _get_session()
    query: str = " ".join(part for part in (params["track_name"], params["artist_name"]) if part)
    hits = await _search_lrcred(session, query)
    if hits is None:
        return None
    hit: Optional[dict[str, Any]] = _pick_lrcred_hit(hits, params, duration_ms)
    if hit is None:
        fallback_query: str = _without_with(query)
        if fallback_query and fallback_query != query:
            logger.info(f"Lyrics: lrc.red retrying without 'with' ({fallback_query!r})")
            fallback_hits = await _search_lrcred(session, fallback_query)
            if fallback_hits:
                hit = _pick_lrcred_hit(fallback_hits, params, duration_ms)
    if hit is None:
        logger.info("Lyrics: lrc.red had no confident match")
        return None

    isrc: str = str(hit["isrc"])
    async with session.get(
        f"{LRCRED_BASE_URL}/s/{isrc}.lrc",
        timeout=_get_lyrics_timeout(),
    ) as resp:
        if resp.status != 200:
            logger.info(f"Lyrics: lrc.red has no LRC for {isrc} ({resp.status})")
            return None
        lrc_text: str = await resp.text()

    synced_raw, plain, karaoke = _parse_lrcred_lrc(lrc_text)
    if not synced_raw and not plain:
        return None
    return {"synced_raw": synced_raw, "plain": plain, "instrumental": False, "karaoke": karaoke, "provider": "lrcred"}


async def _fetch_lrclib(params: dict[str, Any], duration_ms: int) -> Optional[dict[str, Any]]:
    session = _get_session()
    async with session.get(
        "https://lrclib.net/api/get",
        params=params,
        timeout=_get_lyrics_timeout(),
    ) as resp:
        if resp.status != 200:
            if resp.status != 404:
                logger.warning(f"Lyrics: LRCLIB returned status {resp.status}")
            return None
        data: dict[str, Any] = await resp.json()
    synced_raw = data.get("syncedLyrics") or ""
    plain = data.get("plainLyrics") or ""
    if not synced_raw and not plain:
        return None
    return {"synced_raw": synced_raw, "plain": plain, "instrumental": bool(data.get("instrumental", False)), "karaoke": [], "provider": "lrclib"}


def parse_synced_lyrics(lrc_text: str) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    pattern: re.Pattern[str] = re.compile(r'\[(\d+):(\d+)[.,](\d+)\](.*)')
    for line in lrc_text.split('\n'):
        m: Optional[re.Match[str]] = pattern.match(line.strip())
        if m:
            minutes: int = int(m.group(1))
            seconds: int = int(m.group(2))
            frac: str = m.group(3)
            text: str = m.group(4).strip()
            if len(frac) == 2:
                frac_ms: int = int(frac) * 10
            elif len(frac) == 3:
                frac_ms = int(frac)
            else:
                frac_ms = int(frac[:2]) * 10
            time_ms: int = (minutes * 60 + seconds) * 1000 + frac_ms
            lines.append({"time": time_ms, "text": text})
    return sorted(lines, key=lambda x: x["time"])


def init_lyrics_cache() -> None:
    conn: sqlite3.Connection = _get_conn()
    conn.execute("""
        CREATE TABLE IF NOT EXISTS lyrics_cache (
            artist_name TEXT NOT NULL,
            track_name TEXT NOT NULL,
            album_name TEXT NOT NULL,
            duration INTEGER NOT NULL,
            synced_lyrics TEXT,
            plain_lyrics TEXT,
            instrumental INTEGER NOT NULL DEFAULT 0,
            karaoke TEXT,
            provider TEXT,
            fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (artist_name, track_name, album_name, duration)
        )
    """)
    # Migrations for pre-existing DBs.
    for column in ("karaoke TEXT", "provider TEXT"):
        try:
            conn.execute(f"ALTER TABLE lyrics_cache ADD COLUMN {column}")
        except sqlite3.OperationalError:
            pass
    conn.commit()
    logger.info(f"Lyrics cache: Initialized at {LYRICS_CACHE_DB}")


# A "no lyrics anywhere" answer is cached too, so replaying a track without
# lyrics does not hammer both providers every time. Sentinel provider + TTL.
NEGATIVE_CACHE_PROVIDER: str = "__none__"
NEGATIVE_CACHE_TTL_SECONDS: float = 6 * 60 * 60


def get_cached_lyrics(params: dict[str, Any]) -> Optional[tuple[Any, ...]]:
    """Return (synced, plain, instrumental, karaoke, provider, age_seconds)."""
    conn: sqlite3.Connection = _get_conn()
    row: Optional[tuple[Any, ...]] = conn.execute(
        "SELECT synced_lyrics, plain_lyrics, instrumental, karaoke, provider, "
        "(julianday('now') - julianday(fetched_at)) * 86400.0 "
        "FROM lyrics_cache WHERE artist_name=? AND track_name=? AND album_name=? AND duration=?",
        (params["artist_name"], params["track_name"], params["album_name"], params["duration"])
    ).fetchone()
    return row


def set_cached_lyrics(params: dict[str, Any], synced_lyrics: Optional[str], plain_lyrics: Optional[str], instrumental: bool, karaoke_json: str = "", provider: str = "") -> None:
    conn: sqlite3.Connection = _get_conn()
    conn.execute(
        "INSERT OR REPLACE INTO lyrics_cache (artist_name, track_name, album_name, duration, synced_lyrics, plain_lyrics, instrumental, karaoke, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (params["artist_name"], params["track_name"], params["album_name"], params["duration"], synced_lyrics, plain_lyrics, 1 if instrumental else 0, karaoke_json, provider)
    )
    conn.commit()


def _track_still_current(track_uri: str) -> bool:
    return state["currentTrack"]["trackUri"] == track_uri


async def fetch_and_broadcast_lyrics(track_uri: str, track_name: str, artist_name: str, album_name: str, duration_ms: int) -> None:
    duration_s: int = max(1, round(duration_ms / 1000))
    params: dict[str, Any] = {
        "artist_name": artist_name,
        "track_name": track_name,
        "album_name": album_name,
        "duration": duration_s
    }
    logger.info(f"Lyrics: Fetching for '{track_name}' by '{artist_name}'")

    cached = get_cached_lyrics(params)
    if cached:
        synced_raw, plain, instrumental, karaoke_json, provider, age_seconds = cached
        if provider == NEGATIVE_CACHE_PROVIDER:
            if age_seconds is not None and age_seconds < NEGATIVE_CACHE_TTL_SECONDS:
                if not _track_still_current(track_uri):
                    return
                logger.info(f"Lyrics: Negative cache hit for '{track_name}'")
                state["lyrics"] = {
                    "trackUri": track_uri, "synced": [], "plain": "",
                    "available": False, "instrumental": False, "karaoke": [],
                    "provider": "", "loading": False,
                }
                await broadcast_lyrics_update()
                return
            cached = None  # expired: try the providers again
    if cached:
        synced_raw, plain, instrumental, karaoke_json, provider, _age_seconds = cached
        synced: list[dict[str, Any]] = parse_synced_lyrics(synced_raw) if synced_raw else []
        karaoke: list[dict[str, Any]] = []
        if karaoke_json:
            try:
                karaoke = json.loads(karaoke_json)
            except (TypeError, ValueError):
                karaoke = []
        if not _track_still_current(track_uri):
            return
        state["lyrics"] = {
            "trackUri": track_uri,
            "synced": synced,
            "plain": plain or "",
            "available": True,
            "instrumental": bool(instrumental),
            "karaoke": karaoke,
            "provider": provider or "",
            "loading": False
        }
        karaoke_note = " (karaoke)" if karaoke else ""
        logger.info(f"Lyrics: Cache hit for '{track_name}' ({len(synced)} synced lines, provider: {provider or 'unknown'}{karaoke_note})")
        await broadcast_lyrics_update()
        return

    result: Optional[dict[str, Any]] = None
    try:
        provider_order: list[str] = config.get("lyricsProviderOrder") or ["lrcred", "lrclib"]
        for provider in provider_order:
            try:
                if provider == "lrcred":
                    result = await _fetch_lrcred(params, duration_ms)
                elif provider == "lrclib":
                    result = await _fetch_lrclib(params, duration_ms)
                else:
                    logger.warning(f"Lyrics: Unknown provider in lyricsProviderOrder: {provider}")
            except asyncio.TimeoutError:
                logger.error(f"Lyrics: {provider} timed out for '{track_name}' by '{artist_name}'")
            except Exception as e:
                logger.error(f"Lyrics: {provider} failed for '{track_name}': {type(e).__name__}: {e}")
            if result:
                break
            logger.info(f"Lyrics: {provider} returned no results")

        if result:
            if not _track_still_current(track_uri):
                logger.info("Lyrics: Track changed during fetch, discarding.")
                return
            synced_raw = result["synced_raw"]
            plain = result["plain"]
            instrumental = result["instrumental"]
            karaoke = result["karaoke"]
            synced = parse_synced_lyrics(synced_raw) if synced_raw else []
            state["lyrics"] = {
                "trackUri": track_uri,
                "synced": synced,
                "plain": plain,
                "available": True,
                "instrumental": instrumental,
                "karaoke": karaoke,
                "provider": result["provider"],
                "loading": False
            }
            karaoke_note = " (karaoke)" if result["karaoke"] else ""
            logger.info(f"Lyrics: Found {len(synced)} synced lines for '{track_name}' (provider: {result['provider']}{karaoke_note})")
            set_cached_lyrics(
                params,
                synced_raw,
                "" if synced_raw else plain,
                instrumental,
                json.dumps(karaoke) if karaoke else "",
                result["provider"]
            )
            await broadcast_lyrics_update()
        else:
            logger.info(f"Lyrics: Not found for '{track_name}'")
            # Cache the negative answer (with a TTL) so a lyric-less track does
            # not re-query both providers every time it reappears.
            set_cached_lyrics(params, None, None, False, "", NEGATIVE_CACHE_PROVIDER)
            if _track_still_current(track_uri):
                state["lyrics"] = {"trackUri": track_uri, "synced": [], "plain": "", "available": False, "instrumental": False, "karaoke": [], "provider": "", "loading": False}
                await broadcast_lyrics_update()
    except Exception as e:
        logger.error(f"Lyrics: Fetch failed for '{track_name}': {type(e).__name__}: {e}")
        if _track_still_current(track_uri):
            state["lyrics"]["loading"] = False
            await broadcast_lyrics_update()
