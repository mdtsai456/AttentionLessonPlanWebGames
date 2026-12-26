"""登入失敗次數限制：同一個帳號短時間內密碼錯太多次，暫停登入一段時間。

帳號是循序編號（S001…、T001…），沒有限制時可以對每個帳號無限次猜密碼；
每次猜測還要跑一次 PBKDF2，大量請求會吃光 CPU。

- 以「身分＋帳號」計數，不看 IP：部署在 Railway 的反向代理後面，
  X-Forwarded-For 可由用戶端偽造，用 IP 計數擋不住，也可能把整間教室（同一個對外 IP）一起擋掉。
- 鎖定期間直接回 429，不跑 PBKDF2，也不查資料庫；密碼正確也一樣要等。
- 登入成功就清掉該帳號的紀錄。
- 計數放在記憶體：服務只有一個 process，重啟後歸零可以接受。
- 知道帳號的人可以故意輸錯把別人鎖住。帳號是連號的，不只一個帳號：每個帳號錯 10 次，
  每 15 分鐘幾百個請求就能把整份名單（所有學生和老師）一起鎖住。這是已知、接受的取捨（issue #148）：
  學生被鎖時由同場域的老師解除（unlock）；老師帳號沒有上一層可以解，等視窗過去，
  或由維護者在 Railway 重啟服務（計數只在記憶體，重啟就全部清空）。

同時大量登入時不能拖住其他 API（issue #148）。端點都是同步的，共用 AnyIO 預設的 40 條
工作執行緒（轉呼叫外部服務的 assets、attention 用自己的名額）；登入請求在等帳號鎖或 PBKDF2 名額時也占著一條。所以 attempt() 做三件事：
- 已鎖定的帳號一進來就回（LockedOut），不排隊、不占名額。
- 同時處理中的登入最多 MAX_CONCURRENT_LOGINS 個，超過的立刻回（Busy），不排隊。
  登入最多占這麼多條執行緒，其餘留給成績、heartbeat 等請求。
- 排隊等帳號鎖和 PBKDF2 名額合計最多 QUEUE_TIMEOUT_SECONDS 秒，逾時也回 Busy。
"""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager

MAX_FAILURES = 10
WINDOW_SECONDS = 15 * 60
# 超過這個數量就順手清掉過期紀錄，避免有人用大量不存在的帳號塞爆記憶體。
_PRUNE_THRESHOLD = 10_000

_lock = threading.Lock()
# key -> 視窗內各次失敗的時間（time.monotonic()）
_failures: dict[str, list[float]] = {}


# 同時在算 PBKDF2 的登入上限。每次登入（包含不存在的帳號）都要算一次，
# 不設上限的話，大量同時登入會把 CPU 吃光。
HASHING_SLOTS = 4
# 同時處理中的登入上限，包含排隊等帳號鎖、等 PBKDF2 名額的。每個都占一條 AnyIO 工作執行緒
# （共 40 條），這個上限保證至少留 24 條給其他 API。正常上課不會同時有這麼多人按登入：
# 一次 PBKDF2 約 67 ms，4 個名額每秒能處理約 60 個登入。
MAX_CONCURRENT_LOGINS = 16
# 等帳號鎖加上等 PBKDF2 名額，合計最多等這麼久。
QUEUE_TIMEOUT_SECONDS = 3.0

# 同一個帳號的登入一次只處理一個（attempt）。沒有這個的話，同時送出的幾十個錯誤密碼會全部先通過
# 鎖定檢查、再各自記失敗，一個視窗內能猜的次數就遠超過 MAX_FAILURES。
# 用固定數量的鎖分攤，不為每個帳號各建一把（帳號名稱由用戶端決定，會被塞爆）。
# threading.Lock 不可重入：同一條執行緒不能在 attempt() 裡面再進一次 attempt()，
# 兩個帳號分到同一把鎖時會卡死自己（雙人登入要兩位各自進出，見 routers/auth.py）。
_ATTEMPT_LOCKS = [threading.Lock() for _ in range(64)]
_HASHING_SLOTS = threading.BoundedSemaphore(HASHING_SLOTS)
_LOGIN_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_LOGINS)


class LockedOut(Exception):
    """帳號密碼錯太多次，正在暫停登入；retry_after 是還要等的秒數。"""

    def __init__(self, retry_after: int) -> None:
        super().__init__(retry_after)
        self.retry_after = retry_after


class Busy(Exception):
    """同時處理中的登入太多，或排隊逾時。這次沒有核對密碼，也不算一次失敗。"""


def _key(role: str, account: str) -> str:
    return f"{role}:{account.strip().lower()}"


def _raise_if_locked(role: str, account: str) -> None:
    retry_after = retry_after_seconds(role, account)
    if retry_after:
        raise LockedOut(retry_after)


@contextmanager
def attempt(role: str, account: str) -> Iterator[None]:
    """包住一次登入的「檢查鎖定 → 驗證密碼 → 記錄結果」，同一個帳號不會同時進來兩個。

    進入前就可能丟出 LockedOut（帳號被鎖）或 Busy（太多登入、排隊逾時），呼叫端轉成 429／503。
    """
    _raise_if_locked(role, account)
    if not _LOGIN_SLOTS.acquire(blocking=False):
        raise Busy
    try:
        deadline = time.monotonic() + QUEUE_TIMEOUT_SECONDS
        # 字串的 hash 每個 process 不同，但同一個 process 內固定，這裡只需要後者。
        account_lock = _ATTEMPT_LOCKS[hash(_key(role, account)) % len(_ATTEMPT_LOCKS)]
        if not account_lock.acquire(timeout=_remaining(deadline)):
            raise Busy
        try:
            # 排隊時，前面同帳號的請求可能剛好錯到第 10 次。
            _raise_if_locked(role, account)
            if not _HASHING_SLOTS.acquire(timeout=_remaining(deadline)):
                raise Busy
            try:
                yield
            finally:
                _HASHING_SLOTS.release()
        finally:
            account_lock.release()
    finally:
        _LOGIN_SLOTS.release()


def _remaining(deadline: float) -> float:
    return max(0.0, deadline - time.monotonic())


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
