"""核對帳號密碼，含登入失敗次數限制（login_throttle）。不建立登入。

老師登入、學生登入（routers/auth.py）與素材平台核對老師帳號（routers/asset_service.py）共用，
所以不放在任何 router 裡。錯誤一律是 HTTPException：帳號或密碼錯 401、被鎖定 429、
同時處理中的登入太多 503。
"""

from __future__ import annotations

from fastapi import HTTPException

import login_throttle
import queries
from auth import DUMMY_PASSWORD_HASH, is_usable_password_hash, verify_password


def _login_failed() -> HTTPException:
    # 每次建新的例外物件：重複 raise 同一個模組層級實例會讓 __traceback__ 一路累加，
    # frame 還會留住登入失敗時的明碼密碼。
    return HTTPException(status_code=401, detail="帳號或密碼錯誤")


def _too_many_attempts(role: str, retry_after: int) -> HTTPException:
    minutes = max(1, -(-retry_after // 60))
    # 學生可以請老師解除鎖定（POST /api/me/students/{studentKey}/unlock-login）；老師只能等。
    wait = f"{minutes} 分鐘後再試"
    advice = f"請找老師解除鎖定，或 {wait}" if role == "student" else f"請 {wait}"
    return HTTPException(
        status_code=429,
        detail=f"密碼錯誤次數太多，{advice}",
        headers={"Retry-After": str(retry_after)},
    )


# 登入太多時的 503 建議等幾秒。排隊最多等 login_throttle.QUEUE_TIMEOUT_SECONDS，過一下通常就有空。
BUSY_RETRY_AFTER_SECONDS = 3


def _server_busy() -> HTTPException:
    return HTTPException(
        status_code=503,
        detail="目前登入的人太多，請稍後再試",
        headers={"Retry-After": str(BUSY_RETRY_AFTER_SECONDS)},
    )


def _lookup(fetch, account_name: str) -> dict | None:
    """帳號一律是英數字。含其他字元的直接當成不存在，不查資料庫。

    MariaDB 比對帳號時不分大小寫也不分重音（Ś001 會對到 S001），但登入失敗次數是照
    字面分開計的；放行的話，換個長得像的寫法就能多猜一輪密碼。控制字元（S001\x01）
    在比對時同樣會被忽略，所以只收 ASCII 英數字，不是只擋非 ASCII。
    """
    if not (account_name.isascii() and account_name.isalnum()):
        return None
    return fetch(account_name)


def _check_password(role: str, account_name: str, account: dict | None, password: str) -> None:
    """密碼錯誤記一次失敗並回 401；正確就清掉失敗紀錄。鎖定檢查在查資料庫之前就做完。"""
    if not _password_matches(account, password):
        login_throttle.record_failure(role, account_name)
        raise _login_failed()
    login_throttle.record_success(role, account_name)


def _password_matches(account: dict | None, password: str) -> bool:
    """每次登入都恰好跑一次 PBKDF2，失敗原因不同、回應時間一致。

    帳號不存在，或帳號存在但 password_hash 是空的／NULL／格式錯誤／演算法不符／
    迭代次數不合法（verify_password 會立刻回 False、不跑 PBKDF2），都改比對假雜湊
    並一律登入失敗；否則回應時間差會洩漏哪些帳號存在。
    """
    stored = None if account is None else account.get("password_hash")
    if not is_usable_password_hash(stored):
        verify_password(password, DUMMY_PASSWORD_HASH)
        return False
    return verify_password(password, stored)


def _authenticate(role: str, fetch, account_name: str, password: str) -> dict:
    """核對帳號密碼，回傳資料列；不建立登入。

    帳號或密碼錯回 401；被鎖定回 429（不排隊）；同時處理中的登入太多或排隊逾時回 503，
    這種情況沒有核對密碼，也不算一次失敗（見 login_throttle.attempt、issue #148）。
    """
    try:
        # 同一個帳號的檢查、驗證、記錄要一氣呵成，否則同時送來的請求會繞過次數限制。
        with login_throttle.attempt(role, account_name):
            account = _lookup(fetch, account_name)
            _check_password(role, account_name, account, password)
    except login_throttle.LockedOut as exc:
        raise _too_many_attempts(role, exc.retry_after) from None
    except login_throttle.Busy:
        raise _server_busy() from None
    return account


def authenticate_teacher(account_name: str, password: str) -> dict:
    """核對老師帳號密碼，回傳老師的資料列；不建立登入。

    錯誤回應同 _authenticate，失敗次數和 WebGames 登入共用同一把鎖。
    老師登入和素材平台的帳號核對（routers/asset_service.py）都用它。
    """
    return _authenticate("teacher", queries.fetch_teacher_by_account, account_name, password)


def authenticate_student(account_name: str, password: str) -> dict:
    """核對學生帳號密碼，回傳學生的資料列；不建立登入。錯誤回應同 _authenticate。"""
    return _authenticate("student", queries.fetch_student_by_account, account_name, password)
