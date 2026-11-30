"""manage.py CLI helpers."""

from __future__ import annotations

import json
from typing import Any


class TestManageProcessWait:
    def test_wait_returns_when_child_exits(self) -> None:
        import subprocess
        import sys

        import manage

        proc = subprocess.Popen([sys.executable, "-c", "pass"])
        manage._wait_for_process(proc)
        assert proc.returncode == 0


class TestWriteDevConfig:
    def test_writes_merged_config(
        self, tmp_path: Any, monkeypatch: Any
    ) -> None:
        import manage

        prod = tmp_path / "config.json"
        prod.write_text(
            json.dumps({"lyricsProviderOrder": ["lrcred", "lrclib"]}),
            encoding="utf-8",
        )
        default = tmp_path / "config.default.json"
        default.write_text("{}", encoding="utf-8")
        dev_dir = tmp_path / "dev"
        dev_config = dev_dir / "config.dev.json"
        monkeypatch.setattr(manage, "PROD_CONFIG_PATH", str(prod))
        monkeypatch.setattr(manage, "DEFAULT_CONFIG_PATH", str(default))
        monkeypatch.setattr(manage, "DEV_DATA_DIR", str(dev_dir))
        monkeypatch.setattr(manage, "DEV_CONFIG_PATH", str(dev_config))

        manage._write_dev_config(9999, "127.0.0.1")

        written = json.loads(dev_config.read_text(encoding="utf-8"))
        assert written["lyricsProviderOrder"] == ["lrcred", "lrclib"]
        assert written["port"] == 9999
        assert written["host"] == "127.0.0.1"
        assert written["logLevel"] == "DEBUG"
        # Code defaults are filled in, not just whatever the user config had.
        assert written["enableLyrics"] is True
