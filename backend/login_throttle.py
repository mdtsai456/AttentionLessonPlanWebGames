"""登入失敗次數限制：同一個帳號短時間內密碼錯太多次，暫停登入一段時間。

帳號是循序編號（S001…、T001…），沒有限制時可以對每個帳號無限次猜密碼；
每次猜測還要跑一次 PBKDF2，大量請求會吃光 CPU。

- 以「身分＋帳號」計數，不看 IP：部署在 Railway／Zeabur 的反向代理後面，
  X-Forwarded-For 可由用戶端偽造，用 IP 計數擋不住，也可能把整間教室（同一個對外 IP）一起擋掉。
- 鎖定期間直接回 429，不跑 PBKDF2，也不查資料庫；密碼正確也一樣要等。
- 登入成功就清掉該帳號的紀錄。
- 計數放在記憶體：服務只有一個 process，重啟後歸零可以接受。
- 知道帳號的人可以故意輸錯把別人鎖住。學生被鎖時由同場域的老師解除（unlock）；
  老師帳號沒有上一層可以解，被鎖就等視窗過去。
"""

from __future__ import annotations

import math
import threading
import time

MAX_FAILURES = 10
WINDOW_SECONDS = 15 * 60
# 超過這個數量就順手清掉過期紀錄，避免有人用大量不存在的帳號塞爆記憶體。
_PRUNE_THRESHOLD = 10_000

_lock = threading.Lock()
# key -> 視窗內各次失敗的時間（time.monotonic()）
_failures: dict[str, list[float]] = {}


def _key(role: str, account: str) -> str:
    return f"{role}:{account.strip().lower()}"


def _recent(stamps: list[float], now: float) -> list[float]:
    return [t for t in stamps if now - t < WINDOW_SECONDS]


def retry_after_seconds(role: str, account: str, now: float | None = None) -> int:
    """帳號目前被鎖定時回傳還要等幾秒，沒被鎖定回傳 0。"""
    now = time.monotonic() if now is None else now
    key = _key(role, account)
    with _lock:
        stamps = _recent(_failures.get(key, []), now)
        if stamps:
            _failures[key] = stamps
        else:
            _failures.pop(key, None)
        if len(stamps) < MAX_FAILURES:
            return 0
        # 最早的那次失敗滑出視窗後，就降回上限以下。
        oldest_relevant = stamps[-MAX_FAILURES]
        return max(1, math.ceil(WINDOW_SECONDS - (now - oldest_relevant)))


def record_failure(role: str, account: str, now: float | None = None) -> None:
    now = time.monotonic() if now is None else now
    key = _key(role, account)
    with _lock:
        if len(_failures) > _PRUNE_THRESHOLD:
            for k in list(_failures):
                kept = _recent(_failures[k], now)
                if kept:
                    _failures[k] = kept
                else:
                    del _failures[k]
        stamps = _recent(_failures.get(key, []), now)
        stamps.append(now)
        _failures[key] = stamps[-MAX_FAILURES:]


def record_success(role: str, account: str) -> None:
    with _lock:
        _failures.pop(_key(role, account), None)


def unlock(role: str, account: str, now: float | None = None) -> bool:
    """清掉帳號的失敗紀錄，回傳清除前是否正被鎖定。"""
    now = time.monotonic() if now is None else now
    with _lock:
        stamps = _recent(_failures.pop(_key(role, account), []), now)
    return len(stamps) >= MAX_FAILURES


def reset() -> None:
    """測試用：清空所有紀錄。"""
    with _lock:
        _failures.clear()
