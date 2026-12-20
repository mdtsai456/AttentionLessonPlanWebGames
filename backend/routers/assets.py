"""學生素材清單的轉發端點（動物追擊令、漂浮泡泡）。

素材服務（mdtsai456/AttentionLessonPlan）提供 GET /api/students/{student_id}/assets，
回傳 {"studentId": ..., "DAT": {"assets": {"files": [...]}}, "EFT": {...}}，
檔案路徑是 /uploads/ 開頭的相對路徑。此後端代為呼叫，前端只存取此後端。

- 位址只來自環境變數 ASSET_API_BASE，程式裡不寫預設位址。沒設定時不對外呼叫，回空清單。
- 素材編號＝學生的登入帳號（S001、S002…）。帳號全系統唯一；場域內的個案編號
  （S01～S06）每個場域都有一組，拿它去查會讓不同場域的學生拿到同一份素材。
- 相對路徑用素材服務的網址補成完整網址，完整的 http／https 網址照用，其他丟掉。
  圖片由瀏覽器直接向素材服務載入（素材服務有回 Access-Control-Allow-Origin: *）。
- 回應沒有帳號欄位（素材服務回的 studentId 不轉給前端），log 也不記帳號（ADR-0004）。
  但網址路徑是素材服務給的：素材服務用學生帳號當資料夾名稱，所以路徑裡有學生自己的帳號
  （例如 /uploads/S001/DAT/…）。這份清單只回給這位學生本人。
- 任何失敗都回 200 和空清單，原因只記在 log，並把 available 設成 false。前端拿到空清單就用內建圖片；
  available 讓前端分得出「老師沒上傳」和「素材服務出錯」，記進成績（#154）。
"""

from __future__ import annotations

import http.client
import json
import logging
import os
import urllib.error
import urllib.parse
import urllib.request

from fastapi import APIRouter, Depends

import queries
from errors import db_error
from models import StudentAssetsResponse
from routers.identity import Identity, require_student

logger = logging.getLogger(__name__)

router = APIRouter(tags=["assets"])

# 比前端的 5 秒短：素材服務沒回應時，前端拿到的是後端的空清單，而不是自己逾時。
_TIMEOUT_SECONDS = 3
GAMES = ("DAT", "EFT")


class AssetServiceNotConfigured(Exception):
    """沒有設定 ASSET_API_BASE。"""


def _asset_api_base() -> str:
    return (os.getenv("ASSET_API_BASE") or "").strip().rstrip("/")


def _asset_request(account: str) -> urllib.request.Request:
    base = _asset_api_base()
    if not base:
        raise AssetServiceNotConfigured
    return urllib.request.Request(f"{base}/api/students/{urllib.parse.quote(account, safe='')}/assets")


def fetch_asset_list(account: str) -> dict:
    with urllib.request.urlopen(_asset_request(account), timeout=_TIMEOUT_SECONDS) as response:
        return json.load(response)


def _full_url(file: object, base: str) -> str | None:
    if not isinstance(file, str) or not file.strip():
        return None
    file = file.strip()
    # 有 scheme 的（https://、javascript: 等）本身要是完整網址，不和素材服務網址合併：
    # urljoin 會把只有 "https://" 的字串補成素材服務首頁。
    url = file if urllib.parse.urlsplit(file).scheme else urllib.parse.urljoin(f"{base}/", file)
    parts = urllib.parse.urlsplit(url)
    return url if parts.scheme in ("http", "https") and parts.netloc else None


def _game_files(body: object, game: str, base: str) -> list[str]:
    section = body.get(game) if isinstance(body, dict) else None
    holder = section.get("assets") if isinstance(section, dict) else None
    files = holder.get("files") if isinstance(holder, dict) else None
    if not isinstance(files, list):
        return []
    return [url for url in (_full_url(file, base) for file in files) if url]


def _response(body: object = None, available: bool = True) -> StudentAssetsResponse:
    base = _asset_api_base()
    return StudentAssetsResponse(
        available=available,
        **{game: {"assets": {"files": _game_files(body, game, base)}} for game in GAMES},
    )


def _unavailable() -> StudentAssetsResponse:
    return _response(available=False)


@router.get("/api/assets/me", response_model=StudentAssetsResponse)
def my_assets(identity: Identity = Depends(require_student)) -> StudentAssetsResponse:
    """目前登入學生的素材清單。失敗時回傳空清單，不阻止遊戲開始。"""
    try:
        account = queries.fetch_student_account(identity.grade, identity.case_id, identity.school)
    except Exception as exc:
        raise db_error(exc) from exc
    account = (account or "").strip()
    if not account:
        return _unavailable()

    try:
        body = fetch_asset_list(account)
    except AssetServiceNotConfigured:
        logger.warning("ASSET_API_BASE 未設定，學生素材一律回空清單")
        return _unavailable()
    except urllib.error.HTTPError as exc:
        # 400：素材服務不接受這個帳號的格式。WebGames 產生的帳號（S001、S1000…）它都收（#119）。
        logger.warning("素材服務回 HTTP %s，改用內建圖片", exc.code)
        return _unavailable()
    # HTTPException：回應到一半斷線或狀態列壞掉，urlopen 不會包成 URLError。
    except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ValueError, OSError) as exc:
        logger.warning("素材服務連線失敗，改用內建圖片：%s", type(exc).__name__)
        return _unavailable()
    if not isinstance(body, dict):
        # 回應不是 JSON 物件：素材服務壞了，不是「沒上傳」。物件裡少了 DAT／EFT 則當成沒上傳。
        logger.warning("素材服務回應格式不對，改用內建圖片：%s", type(body).__name__)
        return _unavailable()
    return _response(body)
