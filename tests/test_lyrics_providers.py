"""Provider fetch path for server/lyrics.py: lrc.red, LRCLIB,
fallback order, negative cache, cache hits."""

from __future__ import annotations

import sqlite3
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import broadcast
import lyrics
import pytest
import state as st
from helpers import FakeResponse


class TestLrcRedParsing:
    def test_word_synced_lrc(self) -> None:
        lrc = (
            "[ti:Song]\n[ar:Artist]\n\n"
            "[00:00.00]<00:00.00>Is <00:00.46>this <00:00.81>the <00:01.22>real <00:02.06>life? \n"
            "[00:03.73]<00:03.73>Is <00:04.14>this <00:04.53>just <00:04.89>fantasy? \n"
        )
        synced, plain, karaoke = lyrics._parse_lrcred_lrc(lrc)
        assert plain == ""
        assert synced == "[00:00.00]Is this the real life?\n[00:03.73]Is this just fantasy?"
        assert len(karaoke) == 2
        assert karaoke[0]["startTime"] == 0
        assert karaoke[0]["endTime"] == 3730
        assert karaoke[0]["words"][0] == {"text": "Is ", "time": 0}
        assert karaoke[0]["words"][1] == {"text": "this ", "time": 460}
        assert karaoke[1]["words"][-1] == {"text": "fantasy?", "time": 4890}

    def test_plain_lrc(self) -> None:
        synced, plain, karaoke = lyrics._parse_lrcred_lrc("[ti:Song]\nFirst line\nSecond line\n")
        assert synced == ""
        assert plain == "First line\nSecond line"
        assert karaoke == []

    def test_line_synced_without_words(self) -> None:
        synced, plain, karaoke = lyrics._parse_lrcred_lrc("[00:01.00]Hello\n[00:05.00]World")
        assert synced == "[00:01.00]Hello\n[00:05.00]World"
        assert plain == ""
        assert karaoke == []

    def test_empty(self) -> None:
        assert lyrics._parse_lrcred_lrc("") == ("", "", [])


class TestLrcRedMatching:
    def _params(self, duration: int = 356) -> dict[str, Any]:
        return {
            "artist_name": "Queen",
            "track_name": "Bohemian Rhapsody",
            "album_name": "A Night at the Opera",
            "duration": duration,
        }

    def test_prefers_duration_and_album_match(self) -> None:
        hits = [
            {"isrc": "LIVE", "title": "Bohemian Rhapsody (Live Aid)", "artist": "Queen",
             "album": "Bohemian Rhapsody", "duration": 147.84},
            {"isrc": "STUDIO", "title": "Bohemian Rhapsody (Remastered 2011)", "artist": "Queen",
             "album": "A Night at the Opera", "duration": 356.52},
        ]
        hit = lyrics._pick_lrcred_hit(hits, self._params(), 356000)
        assert hit is not None
        assert hit["isrc"] == "STUDIO"

    def test_rejects_cover_without_artist_or_duration(self) -> None:
        hits = [
            {"isrc": "COVER", "title": "Bohemian Rhapsody", "artist": "The Bohemian Champions",
             "album": "Queen Greatest Hits", "duration": 343.6},
        ]
        assert lyrics._pick_lrcred_hit(hits, self._params(), 356000) is None

    def test_matches_featured_artist(self) -> None:
        params = {"artist_name": "The Weeknd", "track_name": "Die for You",
                  "album_name": "Starboy", "duration": 220}
        hits = [
            {"isrc": "FEAT", "title": "Die for You (Remix)", "artist": "The Weeknd, Ariana Grande",
             "album": "Starboy", "duration": 220.2},
        ]
        hit = lyrics._pick_lrcred_hit(hits, params, 220000)
        assert hit is not None
        assert hit["isrc"] == "FEAT"

    def test_skips_hits_without_isrc(self) -> None:
        hits = [{"title": "Bohemian Rhapsody", "artist": "Queen", "duration": 356.0}]
        assert lyrics._pick_lrcred_hit(hits, self._params(), 356000) is None


class TestLrcRedQueryFallback:
    def test_strips_standalone_with(self) -> None:
        assert lyrics._without_with("Stay With Me Sam Smith") == "Stay Me Sam Smith"
        assert lyrics._without_with("With Or Without You U2") == "Or Without You U2"
        assert lyrics._without_with("Rock WITH You Michael Jackson") == "Rock You Michael Jackson"

    def test_keeps_within_and_without(self) -> None:
        assert lyrics._without_with("Without You") == "Without You"
        assert lyrics._without_with("Within You") == "Within You"

    def test_query_of_only_with_is_empty(self) -> None:
        assert lyrics._without_with("With") == ""


class TestFetchLrcRed:
    def _params(self) -> dict[str, Any]:
        return {"artist_name": "Artist", "track_name": "Song", "album_name": "Album", "duration": 200}

    def _search_payload(self) -> dict[str, Any]:
        return {"hits": [
            {"isrc": "GBUM71029604", "title": "Song", "artist": "Artist",
             "album": "Album", "duration": 200.0},
        ]}

    async def test_fetch_success(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(side_effect=[
            FakeResponse(200, self._search_payload()),
            FakeResponse(200, text="[00:01.00]Hello\n[00:05.00]World"),
        ])
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(self._params(), 200000)
        assert result is not None
        assert result["provider"] == "lrcred"
        assert result["synced_raw"] == "[00:01.00]Hello\n[00:05.00]World"
        assert result["plain"] == ""
        assert result["karaoke"] == []
        assert result["instrumental"] is False

    async def test_word_synced_fetch_builds_karaoke(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(side_effect=[
            FakeResponse(200, self._search_payload()),
            FakeResponse(200, text="[00:01.00]<00:01.00>Hello <00:02.00>world"),
        ])
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(self._params(), 200000)
        assert result is not None
        assert result["karaoke"][0]["words"] == [
            {"text": "Hello ", "time": 1000},
            {"text": "world", "time": 2000},
        ]

    async def test_no_confident_match_skips_lrc_fetch(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(200, {"hits": [
            {"isrc": "X", "title": "Different Song", "artist": "Someone Else",
             "album": "", "duration": 100},
        ]}))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(self._params(), 200000)
        assert result is None
        assert mock_session.get.call_count == 1

    async def test_missing_lrc_returns_none(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(side_effect=[
            FakeResponse(200, self._search_payload()),
            FakeResponse(404),
        ])
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(self._params(), 200000)
        assert result is None

    async def test_search_error_returns_none(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(503))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(self._params(), 200000)
        assert result is None

    async def test_with_query_retries_without_with(self) -> None:
        params = {"artist_name": "Sam Smith", "track_name": "Stay With Me",
                  "album_name": "In the Lonely Hour", "duration": 172}
        match = {"isrc": "GBUM71400001", "title": "Stay With Me", "artist": "Sam Smith",
                 "album": "In the Lonely Hour", "duration": 172.7}
        mock_session = MagicMock()
        mock_session.get = MagicMock(side_effect=[
            FakeResponse(200, {"hits": []}),
            FakeResponse(200, {"hits": [match]}),
            FakeResponse(200, text="[00:01.00]Hello"),
        ])
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(params, 172000)
        assert result is not None
        assert result["provider"] == "lrcred"
        assert mock_session.get.call_count == 3
        queries = [call.kwargs["params"]["q"] for call in mock_session.get.call_args_list[:2]]
        assert queries == ["Stay With Me Sam Smith", "Stay Me Sam Smith"]

    async def test_with_query_search_error_does_not_retry(self) -> None:
        params = {"artist_name": "Sam Smith", "track_name": "Stay With Me",
                  "album_name": "", "duration": 172}
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(503))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrcred(params, 172000)
        assert result is None
        assert mock_session.get.call_count == 1


class TestProviderFallback:
    @pytest.fixture(autouse=True)
    def setup_db(self, lyrics_cache_db: str) -> None:
        self.db_path = lyrics_cache_db

    def _current_track(self, uri: str) -> None:
        st.state["currentTrack"]["trackUri"] = uri

    async def test_lrcred_result_used_lrclib_not_called(self, lyrics_config: dict[str, Any]) -> None:
        self._current_track("spotify:track:abc")
        result = {"synced_raw": "[00:01.00]Hi", "plain": "", "instrumental": False,
                  "karaoke": [{"startTime": 1000}], "provider": "lrcred"}
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, return_value=result), \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock) as mock_lrc, \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:abc", "Song", "Artist", "Album", 200000)
        mock_lrc.assert_not_called()
        assert st.state["lyrics"]["karaoke"] == [{"startTime": 1000}]
        assert st.state["lyrics"]["available"] is True

    async def test_falls_through_to_lrclib_on_lrcred_miss(self, lyrics_config: dict[str, Any]) -> None:
        self._current_track("spotify:track:def")
        lrc_result = {"synced_raw": "", "plain": "Plain words", "instrumental": False, "karaoke": [], "provider": "lrclib"}
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, return_value=None), \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock, return_value=lrc_result) as mock_lrc, \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:def", "Song", "Artist", "Album", 200000)
        mock_lrc.assert_awaited_once()
        assert st.state["lyrics"]["plain"] == "Plain words"

    async def test_all_providers_missing_marks_unavailable(self, lyrics_config: dict[str, Any]) -> None:
        self._current_track("spotify:track:xyz")
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, return_value=None), \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock, return_value=None), \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:xyz", "Song", "Artist", "Album", 200000)
        assert st.state["lyrics"]["available"] is False
        assert st.state["lyrics"]["loading"] is False

    async def test_missing_lyrics_negative_cache_skips_providers(self, lyrics_config: dict[str, Any]) -> None:
        self._current_track("spotify:track:nolrc")
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, return_value=None) as mock_lrcred, \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock, return_value=None) as mock_lrc, \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:nolrc", "Song", "Artist", "Album", 200000)
            assert st.state["lyrics"]["available"] is False
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:nolrc", "Song", "Artist", "Album", 200000)
        assert mock_lrcred.await_count == 1
        assert mock_lrc.await_count == 1
        assert st.state["lyrics"]["available"] is False

    async def test_expired_negative_cache_retries_providers(self, lyrics_config: dict[str, Any]) -> None:
        self._current_track("spotify:track:nolrc")
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, return_value=None), \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock, return_value=None), \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:nolrc", "Song", "Artist", "Album", 200000)
        conn = sqlite3.connect(self.db_path)
        conn.execute("UPDATE lyrics_cache SET fetched_at=datetime('now', '-7 hours')")
        conn.commit()
        conn.close()
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, return_value=None) as mock_lrcred, \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock, return_value=None), \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:nolrc", "Song", "Artist", "Album", 200000)
        assert mock_lrcred.await_count == 1

    async def test_provider_exception_falls_through(self, lyrics_config: dict[str, Any]) -> None:
        self._current_track("spotify:track:err")
        lrc_result = {"synced_raw": "[00:02.00]Ok", "plain": "", "instrumental": False, "karaoke": [], "provider": "lrclib"}
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock, side_effect=RuntimeError("boom")), \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock, return_value=lrc_result), \
             patch.object(broadcast, "broadcast_lyrics_update", new_callable=AsyncMock), \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:err", "Song", "Artist", "Album", 200000)
        assert st.state["lyrics"]["synced"][0]["text"] == "Ok"


class TestFetchLrclib:
    async def test_404_returns_none_silent(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(404))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None), \
             patch.object(lyrics.logger, "warning") as mock_warn:
            result = await lyrics._fetch_lrclib({"artist_name": "A", "track_name": "S"}, 180000)
        assert result is None
        mock_warn.assert_not_called()

    async def test_500_returns_none_warns(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(500))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None), \
             patch.object(lyrics.logger, "warning") as mock_warn:
            result = await lyrics._fetch_lrclib({"artist_name": "A", "track_name": "S"}, 180000)
        assert result is None
        mock_warn.assert_called_once()

    async def test_empty_lyrics_returns_none(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(200, {"syncedLyrics": "", "plainLyrics": ""}))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrclib({"artist_name": "A", "track_name": "S"}, 180000)
        assert result is None

    async def test_success_synced(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(200, {
            "syncedLyrics": "[00:01.00]Hello\n[00:05.00]World",
            "plainLyrics": "Hello\nWorld",
            "instrumental": False,
        }))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrclib({"artist_name": "A", "track_name": "S"}, 180000)
        assert result["provider"] == "lrclib"
        assert result["instrumental"] is False
        assert "Hello" in result["synced_raw"]
        assert result["karaoke"] == []

    async def test_instrumental_flag(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(200, {
            "syncedLyrics": "", "plainLyrics": "", "instrumental": True,
        }))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrclib({"artist_name": "A", "track_name": "S"}, 180000)
        assert result is None

    async def test_instrumental_with_plain(self) -> None:
        mock_session = MagicMock()
        mock_session.get = MagicMock(return_value=FakeResponse(200, {
            "syncedLyrics": "", "plainLyrics": "instrumental text", "instrumental": True,
        }))
        with patch.object(lyrics, "_get_session", return_value=mock_session), \
             patch.object(lyrics, "_get_lyrics_timeout", return_value=None):
            result = await lyrics._fetch_lrclib({"artist_name": "A", "track_name": "S"}, 180000)
        assert result["instrumental"] is True
        assert result["plain"] == "instrumental text"


class TestLyricsCacheHit:
    @pytest.fixture(autouse=True)
    def setup_db(self, lyrics_cache_db: str) -> None:
        self.db_path = lyrics_cache_db
        with patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            lyrics.init_lyrics_cache()

    def _seed(self, uri: str) -> None:
        st.state["currentTrack"]["trackUri"] = uri
        params = {"artist_name": "Artist", "track_name": "Song", "album_name": "Album", "duration": 200}
        with patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            lyrics.set_cached_lyrics(params, "[00:01.00]Hi", "", False, "", "lrclib")

    async def test_cache_hit_skips_fetchers(self) -> None:
        self._seed("spotify:track:cached")
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock) as mock_lrcred, \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock) as mock_lrc, \
             patch.object(lyrics, "broadcast_lyrics_update", new_callable=AsyncMock) as mock_bcast, \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:cached", "Song", "Artist", "Album", 200000)
        mock_lrcred.assert_not_called()
        mock_lrc.assert_not_called()
        mock_bcast.assert_awaited_once()
        assert st.state["lyrics"]["available"] is True
        assert st.state["lyrics"]["synced"][0]["text"] == "Hi"
        assert st.state["lyrics"]["provider"] == "lrclib"

    async def test_cache_hit_discarded_if_track_changed(self) -> None:
        self._seed("spotify:track:cached")
        st.state["currentTrack"]["trackUri"] = "spotify:track:different"
        with patch.object(lyrics, "_fetch_lrcred", new_callable=AsyncMock), \
             patch.object(lyrics, "_fetch_lrclib", new_callable=AsyncMock), \
             patch.object(lyrics, "broadcast_lyrics_update", new_callable=AsyncMock) as mock_bcast, \
             patch("lyrics.LYRICS_CACHE_DB", self.db_path):
            await lyrics.fetch_and_broadcast_lyrics("spotify:track:cached", "Song", "Artist", "Album", 200000)
        mock_bcast.assert_not_awaited()
        assert st.state["lyrics"]["available"] is False
