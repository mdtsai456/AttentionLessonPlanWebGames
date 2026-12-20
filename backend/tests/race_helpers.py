"""測試用：讓兩筆同時進行的請求在同一個 SQL 之前會合，穩定重現交錯寫入。"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from typing import Any
from unittest.mock import patch

import pymysql

# 另一邊被資料庫的鎖擋住、走不到會合點時，最多等這麼久就自己往下走。
RENDEZVOUS_TIMEOUT_SECONDS = 2.0


@contextmanager
def meet_before(matches: Callable[[str], bool]) -> Iterator[None]:
    """要執行 matches(sql) 為真的 SQL 之前，先等另一個執行緒也走到同一處，兩邊才一起執行。

    這樣兩筆交易一定都做完前面的步驟才各自寫入，不靠運氣撞時機。
    另一邊被鎖擋住到不了時，等滿 RENDEZVOUS_TIMEOUT_SECONDS 就自己往下走。
    """
    barrier = threading.Barrier(2, timeout=RENDEZVOUS_TIMEOUT_SECONDS)
    original = pymysql.cursors.Cursor.execute

    def execute(self: Any, query: str, args: Any = None) -> int:
        if matches(query):
            try:
                barrier.wait()
            except threading.BrokenBarrierError:
                pass
        return original(self, query, args)

    with patch.object(pymysql.cursors.Cursor, "execute", execute):
        yield


def run_together(*calls: Callable[[], Any]) -> list[Any]:
    """在各自的執行緒同時跑 calls，依序回傳每個的結果；丟出的例外當成結果回傳，不往外拋。"""

    def outcome(call: Callable[[], Any]) -> Any:
        try:
            return call()
        except Exception as exc:  # noqa: BLE001 - 例外本身就是要檢查的結果
            return exc

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        return list(pool.map(outcome, calls))
