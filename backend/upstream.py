"""呼叫素材服務、手錶平台時共用的請求寫法。位址與金鑰只來自環境變數，見 routers/assets.py、routers/attention.py。"""

from __future__ import annotations

import http.client
import os
import urllib.error
import urllib.request

# 連不上、逾時或回應壞掉。HTTPException：回應到一半斷線或狀態列壞掉，urlopen 不會包成 URLError。
# HTTPError 也是 URLError，要分開處理的先接住它。
UPSTREAM_ERRORS = (urllib.error.URLError, http.client.HTTPException, TimeoutError, ValueError, OSError)


def base_url(name: str) -> str:
    """環境變數 name 的網址，去掉結尾的 /；沒設定時是空字串。"""
    return (os.getenv(name) or "").strip().rstrip("/")


def keyed_request(url: str, key_name: str) -> urllib.request.Request:
    """GET 請求；環境變數 key_name 有值時帶 X-API-Key。"""
    request = urllib.request.Request(url)
    key = (os.getenv(key_name) or "").strip()
    if key:
        # unredirected：對方回 30x 時，urllib 會把一般標頭照抄到新網址，金鑰不能跟著送到別的主機。
        request.add_unredirected_header("X-API-Key", key)
    return request
