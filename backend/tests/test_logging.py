"""日誌在 main.py 設定一次：任何模組的 INFO 都印得出來（#193）。不存取資料庫。

在子行程裡匯入 main，因為 pytest 先在根 logger 掛了自己的 handler，main.py 的設定在這裡不會生效。
"""

from __future__ import annotations

import os
import pathlib
import subprocess
import sys

BACKEND = pathlib.Path(__file__).resolve().parent.parent


def run_after_importing_main(code: str) -> str:
    result = subprocess.run(
        [sys.executable, "-c", f"import logging, main\n{code}"],
        cwd=BACKEND,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    return result.stderr


def test_info_from_modules_without_their_own_handler_is_printed():
    stderr = run_after_importing_main("logging.getLogger('routers.sessions').info('probe-info')")

    assert "routers.sessions INFO probe-info" in stderr


def test_access_logs_are_printed_once():
    stderr = run_after_importing_main("logging.getLogger('analysis.access').info('probe-access')")

    assert stderr.count("probe-access") == 1
