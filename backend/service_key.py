"""伺服器對伺服器的共用金鑰：讀環境變數裡的金鑰、比對呼叫端送來的值、記下呼叫者。

分析匯出（routers/analysis.py，X-Analysis-Key）和素材平台核對老師帳號
（routers/asset_service.py，X-Asset-Service-Key）都用它。金鑰沒設或太短時，
呼叫端應該把端點當成不存在（404），不會因為漏設定而變成公開。
"""

from __future__ import annotations

import hmac
import os

from fastapi import Request

KEY_MIN_LENGTH = 32
FORWARDED_LOG_LIMIT = 200


def configured_key(env_name: str) -> str | None:
    """環境變數裡的金鑰；沒設或少於 KEY_MIN_LENGTH 個字元時回 None（端點視為不存在）。"""
    key = (os.getenv(env_name) or "").strip()
    return key if len(key) >= KEY_MIN_LENGTH else None


def key_matches(given: str | None, expected: str) -> bool:
    """以固定時間比對，回應時間不洩漏猜對了幾個字元。"""
    return hmac.compare_digest((given or "").encode("utf-8"), expected.encode("utf-8"))


def caller(request: Request) -> str:
    """稽核紀錄裡的呼叫者：連線位址，加上轉送主機附上的來源位址。

    部署在 Railway 的轉送主機後面，連線位址永遠是那台主機，看不出是誰；
    X-Forwarded-For 才有原始來源。但這個標頭呼叫者自己也能填，所以只供事後追查，
    不可拿來判斷要不要放行。
    """
    host = request.client.host if request.client else "unknown"
    forwarded = request.headers.get("x-forwarded-for")
    if not forwarded:
        return host
    # repr 會把換行等控制字元轉義，避免偽造出另一行紀錄。
    return f"{host} forwarded={forwarded[:FORWARDED_LOG_LIMIT]!r}"
