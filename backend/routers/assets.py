"""學生素材清單的轉發端點（動物追擊令、漂浮泡泡）。

素材服務（mdtsai456/AttentionLessonPlan）提供 GET /api/students/{student_id}/assets，
回傳 {"studentId": ..., "DAT": {"assets": {"files": [...]}}, "EFT": {...}}，
檔案路徑是 /uploads/ 開頭的相對路徑。此後端代為呼叫，前端只存取此後端。

- 位址只來自環境變數 ASSET_API_BASE，程式裡不寫預設位址。沒設定時不對外呼叫，回空清單。
- 設了 ASSET_API_KEY 時，請求帶 X-API-Key 標頭。素材服務的清單要這把金鑰，不把清單給任何人（#236、#248）。
  沒設時不帶標頭，素材服務回 401，這裡回空清單。這把金鑰和 ASSET_SERVICE_KEY 方向相反：那把是素材服務呼叫這裡用的。
- 素材編號＝學生的登入帳號（S001、S002…）。帳號全系統唯一；場域內的個案編號
  （S01～S06）每個場域都有一組，拿它去查會讓不同場域的學生拿到同一份素材。
- 相對路徑用素材服務的網址補成完整網址。完整網址只收 http／https、主機和 ASSET_API_BASE 一樣的（#236），
  其他丟掉：清單被竄改時，不會讓學生的瀏覽器去別的網站載圖。ASSET_API_BASE 是 https 時，http 的網址換成 https，
  才符合 CSP 的 img-src（csp.py）。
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

import anyio.to_thread
from fastapi import APIRouter, Depends

import queries
from games import ASSET_GAMES
from models import StudentAssetsResponse
from deps import Identity, require_student

logger = logging.getLogger(__name__)

router = APIRouter(tags=["assets"])

# 比前端的 5 秒短：素材服務沒回應時，前端拿到的是後端的空清單，而不是自己逾時。
_TIMEOUT_SECONDS = 3
# 等素材服務時占著一條執行緒。用自己的名額，不占 FastAPI 共用的 40 條：素材服務卡住、全班同時進遊戲時，
# 登入、成績、heartbeat 照常處理。超過的在這裡排隊，前端等 5 秒就改用內建圖片。
_THREADS = anyio.CapacityLimiter(16)


class AssetServiceNotConfigured(Exception):
    """沒有設定 ASSET_API_BASE。"""


def _asset_api_base() -> str:
    return (os.getenv("ASSET_API_BASE") or "").strip().rstrip("/")


def _asset_request(account: str) -> urllib.request.Request:
    base = _asset_api_base()
    if not base:
        raise AssetServiceNotConfigured
    request = urllib.request.Request(f"{base}/api/students/{urllib.parse.quote(account, safe='')}/assets")
    key = (os.getenv("ASSET_API_KEY") or "").strip()
    if key:
        # unredirected：素材服務回 30x 時，urllib 會把一般標頭照抄到新網址，金鑰不能跟著送到別的主機。
        request.add_unredirected_header("X-API-Key", key)
    return request


def fetch_asset_list(account: str) -> dict:
    with urllib.request.urlopen(_asset_request(account), timeout=_TIMEOUT_SECONDS) as response:
        return json.load(response)


def _full_url(file: object, base: str) -> str | None:
    if not isinstance(file, str) or not file.strip():
        return None
    file = file.strip()
    try:
        # 有 scheme 的（https://、javascript: 等）本身要是完整網址，不和素材服務網址合併：
        # urljoin 會把只有 "https://" 的字串補成素材服務首頁。
        url = file if urllib.parse.urlsplit(file).scheme else urllib.parse.urljoin(f"{base}/", file)
        parts = urllib.parse.urlsplit(url)
    except ValueError:  # 例如 "http://[::1"：括號沒關的 IPv6 位址
        return None
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    # 比整段 netloc 而不只比主機名稱：帳密（assets.test@別的主機）、別的 port 都算不同主機。
    # "//別的主機/x.png" 補完也會在這裡被擋下。
    base_parts = urllib.parse.urlsplit(base)
    if parts.netloc.lower() != base_parts.netloc.lower():
        # 只記主機，不記路徑：路徑裡有學生帳號（ADR-0004）。
        logger.warning("素材網址的主機 %s 不是 ASSET_API_BASE 的主機，丟掉這張圖", parts.netloc)
        return None
    # 不比 http／https，但 ASSET_API_BASE 是 https 時把 http 換成 https：素材服務自己的 ASSET_BASE_URL
    # 可能寫 http。CSP 的 img-src 只放 ASSET_API_BASE 的來源（csp.py），https 的來源不涵蓋 http 網址。
    if parts.scheme == "http" and base_parts.scheme.lower() == "https":
        url = "https" + url[len("http"):]
    return url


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
        **{game: {"assets": {"files": _game_files(body, game, base)}} for game in ASSET_GAMES},
    )


def _unavailable() -> StudentAssetsResponse:
    return _response(available=False)


@router.get("/api/assets/me", response_model=StudentAssetsResponse)
async def my_assets(identity: Identity = Depends(require_student)) -> StudentAssetsResponse:
    """目前登入學生的素材清單。失敗時回傳空清單，不阻止遊戲開始。"""
    return await anyio.to_thread.run_sync(_student_assets, identity, limiter=_THREADS)


def _student_assets(identity: Identity) -> StudentAssetsResponse:
    account = queries.fetch_student_account(identity.grade, identity.case_id, identity.school)
    account = (account or "").strip()
    if not account:
        return _unavailable()

    try:
        body = fetch_asset_list(account)
    except AssetServiceNotConfigured:
        logger.warning("ASSET_API_BASE 未設定，學生素材一律回空清單")
        return _unavailable()
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            # 和其他錯誤分開記：這是 ASSET_API_KEY 沒設或不對，要改的是環境變數。
            logger.error("素材服務拒絕金鑰（HTTP %s），請檢查 ASSET_API_KEY，改用內建圖片", exc.code)
            return _unavailable()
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
