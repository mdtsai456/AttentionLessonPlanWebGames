"""測試用：讓兩筆同時進行的請求在同一個 SQL 之前會合，或把一筆寫入插在交易的兩句之間，穩定重現交錯寫入。"""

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


@contextmanager
def interleave_after_first(matches: Callable[[str], bool], interleaved: Callable[[], Any]) -> Iterator[list[Any]]:
    """第一次執行完 matches(sql) 為真的 SQL 之後，馬上跑 interleaved()，再讓原本的交易往下走。

    interleaved 用自己的連線寫入並 commit，就是另一筆請求剛好插在原本交易的兩句之間。
    yield 的 list 收集 interleaved 的回傳值，用來確認它真的跑了。只插一次：重試的那一輪照常執行。
    """
    results: list[Any] = []
    original = pymysql.cursors.Cursor.execute

    def execute(self: Any, query: str, args: Any = None) -> int:
        outcome = original(self, query, args)
        if not results and matches(query):
            results.append(interleaved())
        return outcome

    with patch.object(pymysql.cursors.Cursor, "execute", execute):
        yield results


def run_together(*calls: Callable[[], Any]) -> list[Any]:
    """在各自的執行緒同時跑 calls，依序回傳每個的結果；丟出的例外當成結果回傳，不往外拋。"""

    def outcome(call: Callable[[], Any]) -> Any:
        try:
            return call()
        except Exception as exc:  # noqa: BLE001 - 例外本身就是要檢查的結果
            return exc

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        return list(pool.map(outcome, calls))
