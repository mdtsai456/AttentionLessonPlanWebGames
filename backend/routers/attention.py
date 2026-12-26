"""手錶專心判定的轉發端點。

手錶平台（ADHD-XsensDOT2Server）提供 GET /remote/predict/{subject_id}，
回傳 {"result": 1 | 0, ...}。該平台不提供 CORS 標頭，而且要帶 X-API-Key，
瀏覽器不能直接呼叫。此後端代為呼叫，前端只存取此後端。

- 位址與金鑰只來自環境變數 WATCH_API_BASE、WATCH_API_KEY，程式裡不寫預設位址。
  沒設定位址時不對外呼叫，直接回 result=0。
- 手錶受試者代號＝學生的登入帳號（S001、S002…）。帳號全系統唯一；場域內的個案編號
  （S01～S06）每個場域都有一組，拿它去查會讓不同場域的學生拿到同一支手錶的結果。
  戴手錶時在手錶上選的號碼，就是登入帳號的數字。
- 手錶資料超過 24 小時時，手錶平台固定回傳 0。
- 測試設為 WATCH_PREDICT_MOCK=1 時，不呼叫手錶平台，直接回傳 result=1。
"""

from __future__ import annotations

import http.client
import json
import logging
import os
import re
import urllib.error
import urllib.parse
import urllib.request

import anyio.to_thread
from fastapi import APIRouter, Depends

import queries
from models import AttentionResponse
from deps import Identity, require_student

logger = logging.getLogger(__name__)

router = APIRouter(tags=["attention"])

_TIMEOUT_SECONDS = 5
# 等手錶平台時用自己的執行緒名額，不占 FastAPI 共用的 40 條（理由同 assets.py）。
_THREADS = anyio.CapacityLimiter(16)
_ACCOUNT_PATTERN = re.compile(r"^([A-Za-z]+)(\d+)$")


class WatchPlatformNotConfigured(Exception):
    """沒有設定 WATCH_API_BASE。"""


def watch_subject_id(account: str | None) -> str | None:
    """登入帳號轉成手錶受試者代號：字母大寫、數字補到三位（s1 → S001）。

    手錶端選三位數的學生號碼，上傳時前面加 S。格式不符時回傳 None，視為查無資料。
    """
    match = _ACCOUNT_PATTERN.match((account or "").strip())
    if not match:
        return None
    prefix, number = match.groups()
    return f"{prefix.upper()}{int(number):03d}"


def _mock_enabled() -> bool:
    return (os.getenv("WATCH_PREDICT_MOCK") or "").strip().lower() in ("1", "true", "yes")


def _watch_api_base() -> str:
    return (os.getenv("WATCH_API_BASE") or "").strip().rstrip("/")


def _watch_request(subject: str) -> urllib.request.Request:
    base = _watch_api_base()
    if not base:
        raise WatchPlatformNotConfigured
    request = urllib.request.Request(f"{base}/remote/predict/{urllib.parse.quote(subject, safe='')}")
    key = (os.getenv("WATCH_API_KEY") or "").strip()
    if key:
        # unredirected：和 assets.py 一樣，手錶平台回 30x 時金鑰不跟著送到別的主機。
        request.add_unredirected_header("X-API-Key", key)
    return request


def fetch_watch_prediction(subject: str) -> dict:
    with urllib.request.urlopen(_watch_request(subject), timeout=_TIMEOUT_SECONDS) as response:
        return json.load(response)


@router.get("/api/attention/me", response_model=AttentionResponse)
async def my_attention(identity: Identity = Depends(require_student)) -> AttentionResponse:
    """查詢目前登入學生的專心狀態。失敗時回傳 result=0，不阻止前端顯示。"""
    return await anyio.to_thread.run_sync(_attention, identity, limiter=_THREADS)


def _attention(identity: Identity) -> AttentionResponse:
    if _mock_enabled():
        return AttentionResponse(result=1, source="mock")
    account = queries.fetch_student_account(identity.grade, identity.case_id, identity.school)
    subject = watch_subject_id(account)
    if subject is None:
        return AttentionResponse(result=0, reason="登入帳號無法對應手錶受試者")

    try:
        body = fetch_watch_prediction(subject)
    except WatchPlatformNotConfigured:
        logger.warning("WATCH_API_BASE 未設定，專心判定一律回 0")
        return AttentionResponse(result=0, subject=subject, reason="尚未設定手錶平台")
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            # 和連不上分開記：這是 WATCH_API_KEY 沒設或不對，要改的是環境變數。
            logger.error("手錶平台拒絕金鑰（HTTP %s），請檢查 WATCH_API_KEY", exc.code)
            return AttentionResponse(result=0, subject=subject, reason="手錶平台拒絕存取")
        logger.warning("watch predict failed for %s: HTTP %s", subject, exc.code)
        return AttentionResponse(result=0, subject=subject, reason="手錶平台連線失敗")
    # HTTPException：手錶平台回應到一半斷線或狀態列壞掉，urlopen 不會包成 URLError。
    except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ValueError, OSError) as exc:
        logger.warning("watch predict failed for %s: %s", subject, exc)
        return AttentionResponse(result=0, subject=subject, reason="手錶平台連線失敗")

    result = 1 if isinstance(body, dict) and body.get("result") == 1 else 0
    reason = body.get("reason") if isinstance(body, dict) else None
    source = body.get("source") if isinstance(body, dict) else None
    return AttentionResponse(
        result=result,
        subject=subject,
        reason=reason if isinstance(reason, str) else None,
        source=source if isinstance(source, str) else None,
    )
