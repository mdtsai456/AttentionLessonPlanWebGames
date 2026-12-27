"""學生遊戲場次與總覽報告 API。

啟動方式：
    cp .env.example .env   # 填入 DB_PASSWORD / DB_WRITE_PASSWORD
    uv sync --group dev
    uv run uvicorn main:app --reload --host 127.0.0.1 --port 5001

端點清單見 docs/backend-reference.md 第 1 節「API 端點總覽」。

前端位於專案根目錄，由本服務掛載在 /app 底下，和 /api/* 同一個網域；網站只用這一種方式跑，
不設 CORS（#198）。/ 轉到登入頁。
資料夾裡只送遊戲用的檔案類型；README、規格、tests/ 與本機腳本回 404（見 is_site_file）。
/app 只掛載本機存在的目錄。API 服務只有 backend/ 時，略過缺少的目錄，仍可啟動。
"""

from __future__ import annotations

import hashlib
import logging
import mimetypes
import os
import posixpath
import re
import stat
from contextlib import asynccontextmanager
from pathlib import Path, PurePath

import pymysql
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, QueryParams
from starlette.staticfiles import NotModifiedResponse

import csp
import score_ticket
from db import get_connection, validate_db_settings
from routers import (
    analysis,
    asset_service,
    assets,
    attention,
    auth,
    directory,
    game_lock,
    rejected_scores,
    sessions,
    students,
)

load_dotenv()

# 日誌只在這裡設定一次：根 logger 收 INFO 以上，各模組的 logger 都傳到這裡，印到 stderr。
# uvicorn 自己的 logger 有自己的 handler，不受影響。根 logger 已經有 handler 時（例如 pytest）不動。
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(name)s %(levelname)s %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    validate_db_settings()
    # 成績開局票的金鑰沒設就不啟動：不能靜默放行成績（#147）。
    score_ticket.validate_settings()
    yield


def _docs_urls() -> dict[str, str | None]:
    """互動式文件（/docs、/redoc、/openapi.json）的路徑；預設全部關閉。

    它把每一支端點與欄位都列給沒登入的人看，正式站不需要。
    本機開發要用時在 .env 設 API_DOCS=1。
    """
    enabled = (os.getenv("API_DOCS") or "").strip() == "1"
    return {
        "docs_url": "/docs" if enabled else None,
        "redoc_url": "/redoc" if enabled else None,
        "openapi_url": "/openapi.json" if enabled else None,
    }


# version 是開發時手動訂的版本號
app = FastAPI(
    title="ADHD Game Data API", version="0.3.0", lifespan=lifespan, **_docs_urls()
)


@app.exception_handler(pymysql.MySQLError)
async def database_error(_: Request, exc: pymysql.MySQLError) -> JSONResponse:
    """資料庫例外一律回通用的 500，完整例外只記在伺服器日誌。

    PyMySQL 例外可能包含表名、欄位名、主機位址與使用者名稱，HTTP 回應不可包含這些資訊。
    個別端點要把某些例外轉成別的狀態碼時（例如外鍵 1452 → 400），在端點裡自己接。
    """
    logger.error("資料庫查詢失敗", exc_info=exc)
    return JSONResponse({"detail": "資料庫查詢失敗"}, status_code=500)


@app.exception_handler(RequestValidationError)
async def invalid_request(_: Request, exc: RequestValidationError) -> JSONResponse:
    """欄位驗證不過回 422，結構和 FastAPI 預設的一樣，但不附送來的值（input）。

    預設會把那個值照樣放進回應。值是 NaN、Infinity 或落單的 surrogate（JSON 裡的 "\\ud800"）時寫不成 JSON，
    回應自己就變成 500；成績端點回 500 的話，score-outbox 會一直重送這筆永遠不會過的成績。
    """
    detail = [{key: error[key] for key in ("type", "loc", "msg")} for error in exc.errors()]
    return JSONResponse({"detail": detail}, status_code=422)


# 請求本文的上限。uvicorn 和 Starlette 都不限制，很大的 POST 會整個收進記憶體後才被 Pydantic 擋下；
# Railway 的轉送主機也沒有本文大小上限（只限標頭合計 32 KB、本文 5 分鐘內傳完）。
# 實測成績本文約 1 KB（每款遊戲的 stats 只有 7–15 項），登入更小，64 KiB 留了很大的餘裕。
# 上限一定要遠大於任何正常的成績本文：shared/score-outbox.js 把 413 當成永久拒絕，
# 成績會被移到 rejected、不再重送。
MAX_REQUEST_BODY_BYTES = 64 * 1024


class RequestSizeLimitMiddleware:
    """本文超過 max_bytes 就回 413，不交給後面的程式（issue #148）。

    有 Content-Length 時先看它，超過就不讀本文。沒有（分段傳送）時邊讀邊算，超過就停。
    沒超過的本文整段收好再交出去：上限很小，先收完不占什麼記憶體。
    """

    def __init__(self, app, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = dict(scope["headers"]).get(b"content-length")
        if declared is not None and not (declared.isdigit() and int(declared) <= self.max_bytes):
            await self._too_large(scope, receive, send)
            return

        body = bytearray()
        while True:
            message = await receive()
            if message["type"] != "http.request":
                # 用戶端在送完之前就斷線：照原樣交給後面，讓它看到斷線。
                await self.app(scope, _replay([message], receive), send)
                return
            body += message.get("body", b"")
            if len(body) > self.max_bytes:
                await self._too_large(scope, receive, send)
                return
            if not message.get("more_body", False):
                break

        whole = {"type": "http.request", "body": bytes(body), "more_body": False}
        await self.app(scope, _replay([whole], receive), send)

    @staticmethod
    async def _too_large(scope, receive, send) -> None:
        response = JSONResponse({"detail": "請求內容太大"}, status_code=413)
        await response(scope, receive, send)


def _replay(messages: list, receive):
    """先交出已經讀到的訊息，之後照常讀（例如等用戶端斷線）。"""
    pending = list(messages)

    async def replayed():
        if pending:
            return pending.pop(0)
        return await receive()

    return replayed


# 最先加入的在最內層：413 也會帶安全標頭。
app.add_middleware(RequestSizeLimitMiddleware, max_bytes=MAX_REQUEST_BODY_BYTES)

# 所有回應都帶的安全標頭。
# CSP 的規則與理由見 csp.py（規則本身在 csp.json）；素材平台的來源取自 ASSET_API_BASE，啟動時決定。
# 不准別的網站用 iframe 嵌入（老師頁被嵌入可做點擊劫持；本站沒有任何頁面用 iframe）、
# 不准瀏覽器猜檔案類型、跨站連結只送出網域不送完整網址。
# HSTS：瀏覽器之後一年內都直接用 HTTPS 連這個網域，不先走一趟 HTTP（Railway 雖然會把 HTTP
# 轉到 HTTPS，但那一趟沒加密，同一個網路上的人可以攔下來換成假的登入頁）。
# 瀏覽器只認 HTTPS 回應裡的這個標頭，本機用 http://127.0.0.1 開發不受影響。
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": csp.build(os.getenv("ASSET_API_BASE")),
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000",
}

_DOCS_CSP = "frame-ancestors 'none'"


def _docs_pages(application: FastAPI) -> frozenset[str]:
    """API_DOCS=1 時的互動式文件頁。它們從 CDN 載入 Swagger UI、ReDoc，還有行內 script，本站的 CSP 會擋掉；
    文件只在本機開發時打開（_docs_urls），這幾頁的 CSP 只有 frame-ancestors。文件關著時是空的。"""
    oauth_redirect = application.docs_url and application.swagger_ui_oauth2_redirect_url
    return frozenset(
        path for path in (application.docs_url, application.redoc_url, oauth_redirect) if path
    )


_DOCS_PAGES = _docs_pages(app)


class ForwardedProtoMiddleware:
    """採用轉送主機附上的原始協定（X-Forwarded-Proto），讓 request.url 是 https://。

    Railway 的轉送主機用 HTTPS 收件、再用 HTTP 轉給這裡。uvicorn 預設只信任 127.0.0.1 送來的
    這個標頭，所以 request.url 一直是 http://，StaticFiles 補斜線的轉址（/app/Home → /app/Home/）
    就轉到 http://，多一趟沒加密的連線。

    只採用協定，不採用 X-Forwarded-For 的來源位址：那個用戶端自己也能填，
    routers/analysis.py 的稽核紀錄刻意分開記。用 uvicorn 的 --forwarded-allow-ips 會兩個一起換掉。
    取最後一個值：轉送主機若是附加而不是覆寫，最後一個才是它填的。
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            raw = dict(scope["headers"]).get(b"x-forwarded-proto", b"")
            proto = raw.decode("latin-1").split(",")[-1].strip().lower()
            if proto in ("http", "https") and proto != scope.get("scheme"):
                scope = {**scope, "scheme": proto}
        await self.app(scope, receive, send)


app.add_middleware(ForwardedProtoMiddleware)


@app.middleware("http")
async def add_response_headers(request, call_next):
    response = await call_next(request)
    if request.url.path in _DOCS_PAGES:
        response.headers.setdefault("Content-Security-Policy", _DOCS_CSP)
    for name, value in _SECURITY_HEADERS.items():
        response.headers.setdefault(name, value)
    # API 的回應（身分、成績、名單）一律不進瀏覽器快取，共用的電腦上不留在磁碟裡；錯誤回應也一樣。
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Pragma"] = "no-cache"
    return response


app.include_router(sessions.router)
app.include_router(students.router)
app.include_router(directory.router)
app.include_router(auth.router)
app.include_router(attention.router)
app.include_router(assets.router)
app.include_router(game_lock.router)
app.include_router(analysis.router)
app.include_router(asset_service.router)
app.include_router(rejected_scores.router)


@app.get("/", include_in_schema=False)
def root() -> RedirectResponse:
    return RedirectResponse("/app/Home/index.html")


@app.get("/health")
def health() -> dict[str, str]:
    """存活檢查，讀取、寫入兩個資料庫帳號都連得上才回 ok。

    Railway 等它回 200 才把新版換上去（#198）。只回固定的 ok 時，資料庫位址或帳密設錯的版本照樣上線，
    之後每一支 API 都失敗；只壞寫入帳號時頁面看起來正常，成績卻存不進去。
    連不上時交給 database_error 回通用的 500。
    """
    for write in (False, True):
        with get_connection(write=write) as connection, connection.cursor() as cursor:
            cursor.execute("SELECT 1")
    return {"status": "ok"}


# 依白名單掛載目前的功能頁面。不提供專案根目錄、backend、.env 或已移除的 frontend/。
_SITE_ROOT = Path(__file__).parent.parent
_SITE_DIRECTORIES = (
    "Home", "Select", "Teacher_platform", "shared", "DCCS",
    "DAT", "EFT", "IM", "TGame",
)


# 遊戲資料夾裡也放了說明、規格、測試與本機開發腳本。只送下面這些副檔名，
# 其餘（README.md、SPEC.md、levels.json、tests/、*.py、點開頭的檔案）回 404（#158）。
# 遊戲要用新的檔案類型時加在這裡；tests/test_site_files.py 會抓到漏加的。
_SITE_FILE_SUFFIXES = frozenset({".html", ".js", ".css", ".png", ".webp", ".csv", ".woff2"})
# JSON 只送 DCCS 的 manifest.json；同資料夾的 levels.json 只給 tools/build_manifest.py 用。
_SITE_JSON_FILES = frozenset({"manifest.json"})


def is_site_file(relative_path: PurePath) -> bool:
    """relative_path 是相對遊戲資料夾的路徑。大小寫不分，Windows 本機開發時也擋得住。"""
    parts = [part.lower() for part in relative_path.parts]
    if not parts or any(part.startswith(".") or part == "tests" for part in parts):
        return False
    name = parts[-1]
    return name in _SITE_JSON_FILES or PurePath(name).suffix in _SITE_FILE_SUFFIXES


# 檔名帶內容雜湊的檔案（name.1a2b3c4d.woff2，雜湊是內容 SHA-256 的前 8 個十六進位字）：內容一變檔名就變，
# 同一個網址的內容永遠相同。目前是字型（tools/build_fonts.py 產生檔名）與 shared/posters/ 的海報；tests/test_site_files.py 核對每個
# 這種檔名的雜湊都和內容相符，所以不會有人改了內容卻沿用舊檔名。
_HASHED_FILE_NAME = re.compile(r"\.[0-9a-f]{8}\.[a-z0-9]+$")

# python:3.13-slim 沒有系統的 mime.types，內建的對照表也不認得 .woff2，字型會以 application/octet-stream 送出。
mimetypes.add_type("font/woff2", ".woff2")


# 路徑 → (修改時間, 大小, ETag)。檔案在容器裡不會變，每個檔案只在第一次被要求時讀一次
# （在 SiteFiles.lookup_path 的執行緒裡，不佔事件迴圈）。
_etags: dict[str, tuple[int, int, str]] = {}


def content_etag(full_path: str, stat_result: os.stat_result) -> str:
    """依檔案內容算的 ETag。

    Starlette 預設用修改時間和大小算。每次部署都重新建置映像，所有檔案的修改時間一起變，
    沒改過的檔案 ETag 也跟著變：每台裝置在每次部署後都要把圖片和程式整份重抓一次。
    用內容算，沒改過的檔案跨部署照樣回 304。
    """
    key = (stat_result.st_mtime_ns, stat_result.st_size)
    cached = _etags.get(full_path)
    if cached is None or cached[:2] != key:
        digest = hashlib.sha256(Path(full_path).read_bytes()).hexdigest()[:32]
        cached = _etags[full_path] = (*key, f'"{digest}"')
    return cached[2]


_IMMUTABLE = "public, max-age=31536000, immutable"
# 圖片（內建素材）的網址寫在 HTML、CSS 與程式裡，沒有版號。放一天：同一天重複進遊戲不必每張再問一次。
# 換圖的內容時一起換檔名，不然瀏覽器最多一天後才看得到新圖。
_IMAGE_CACHE = "public, max-age=86400"
_IMAGE_SUFFIXES = frozenset({".png", ".webp"})

# HTML 裡引用樣式表與一般腳本的標籤：網址後面加 ?v=。
_ASSET_TAG = re.compile(r"<(?:link|script)\b[^>]*>")
# 模組（type="module"、data-type="module"）的版號放在路徑：/app/~1a2b3c4d/DCCS/js/main.js。模組之間用相對路徑
# 互相 import，瀏覽器算出來的網址自然帶著同一段；加 ?v= 的話 import 的網址加不到，同一個檔案會變成兩個網址、各執行一次。
_MODULE_TAG = re.compile(r"""type=["']module["']""")
_MODULE_URLS = re.compile(r"""(?P<before>\b(?:src|imports)=["'])(?P<urls>[^"']+)""")
_ASSET_URL = re.compile(r"""(?P<before>\b(?:href|src)=["'])(?P<url>[^"'?#:]+\.(?:css|js))(?=["'])""")
_VERSION_LENGTH = 8


def modules_version(site_root: Path) -> str:
    """整個網站所有 .js 的內容雜湊。任何一支改了，所有模組的網址一起換：不必追蹤誰 import 了誰。"""
    lines = [
        f"{path.relative_to(site_root)} {content_etag(os.fspath(path), path.stat())}"
        for name in _SITE_DIRECTORIES
        for path in sorted((site_root / name).rglob("*.js"))
    ]
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()[:_VERSION_LENGTH]


def versioned_html(html_path: str) -> bytes:
    """送出 HTML 前，替裡面的程式網址加上內容雜湊：theme.css → theme.css?v=1a2b3c4d，模組 js/main.js →
    ../~1a2b3c4d/DCCS/js/main.js（_MODULE_TAG）。

    帶對版號的網址可以放一年不必再問（SiteFiles），換頁時直接用快取，少等一趟來回。版號在這裡依檔案內容產生，
    原始檔不寫也不必維護（以前手寫版號要每頁對齊，#174 拿掉了）；引用的檔案一改，HTML 的內容與 ETag 就跟著變。
    """
    def add_version(match: re.Match) -> str:
        target = os.path.normpath(os.path.join(os.path.dirname(html_path), match["url"]))
        try:
            etag = content_etag(target, os.stat(target))
        except OSError:
            return match[0]
        return f'{match["before"]}{match["url"]}?v={etag.strip(chr(34))[:_VERSION_LENGTH]}'

    # 頁面都在 /app/<資料夾>/ 底下。
    page_directory = Path(html_path).parent
    modules_prefix = f"../~{modules_version(page_directory.parent)}"

    def add_modules_version(match: re.Match) -> str:
        urls = (posixpath.normpath(posixpath.join(page_directory.name, url)) for url in match["urls"].split())
        return match["before"] + " ".join(f"{modules_prefix}/{url}" for url in urls)

    def rewrite_tag(match: re.Match) -> str:
        tag = match[0]
        if _MODULE_TAG.search(tag):
            return _MODULE_URLS.sub(add_modules_version, tag)
        return _ASSET_URL.sub(add_version, tag)

    return _ASSET_TAG.sub(rewrite_tag, Path(html_path).read_text(encoding="utf-8")).encode()


class SiteFiles(StaticFiles):
    """只送 is_site_file 認可的檔案。資料夾網址補 index.html 時也經過這裡。

    預設帶 Cache-Control: no-cache：瀏覽器每次載入都先帶 If-None-Match 問伺服器，
    沒變回 304、改過就拿新版。ETag 依內容算（content_etag）。
    內容一變網址就變的可以放一年、期間不必再問（immutable），引用它的 HTML 仍是 no-cache：
    檔名帶內容雜湊的，以及 HTML 裡加上的版號和現在的內容相符的（versioned_html）。其他圖片放一天（_IMAGE_CACHE）。
    """

    def lookup_path(self, path):
        # Starlette 在執行緒裡呼叫這裡（查檔案狀態）。讀檔算 ETag 也在這裡做，file_response 在事件迴圈裡只查表。
        full_path, stat_result = super().lookup_path(path)
        if stat_result and stat.S_ISREG(stat_result.st_mode) and is_site_file(self.relative(full_path)):
            content_etag(full_path, stat_result)
        return full_path, stat_result

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        # HTML 換成加了版號的內容再送。
        if isinstance(response, FileResponse) and str(response.path).lower().endswith(".html"):
            return await run_in_threadpool(self.html_response, os.fspath(response.path), scope)
        # /app/~<版號>/ 底下的模組。版號要核對所有 .js 有沒有變，也在執行緒裡做。
        version = scope["path_params"].get("version")
        if version and path.endswith(".js"):
            if version == await run_in_threadpool(modules_version, Path(self.directory).parent):
                response.headers["Cache-Control"] = _IMMUTABLE
        return response

    def html_response(self, full_path: str, scope) -> Response:
        body = versioned_html(full_path)
        headers = {
            "ETag": f'"{hashlib.sha256(body).hexdigest()[:32]}"',
            "Cache-Control": "no-cache",
        }
        response = Response(body, headers=headers, media_type="text/html")
        if self.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)
        return response

    def relative(self, full_path) -> Path:
        return Path(os.path.relpath(full_path, os.path.realpath(self.directory)))

    def file_response(self, full_path, stat_result, scope, status_code=200):
        relative = self.relative(full_path)
        if not is_site_file(relative):
            raise HTTPException(status_code=404)
        etag = content_etag(os.fspath(full_path), stat_result)
        version = QueryParams(scope.get("query_string", b"")).get("v")
        if _HASHED_FILE_NAME.search(relative.name) or version == etag.strip('"')[:_VERSION_LENGTH]:
            cache = _IMMUTABLE
        elif relative.suffix.lower() in _IMAGE_SUFFIXES:
            cache = _IMAGE_CACHE
        else:
            cache = "no-cache"
        headers = {"ETag": etag, "Cache-Control": cache}
        response = FileResponse(
            full_path, status_code=status_code, headers=headers, stat_result=stat_result
        )
        # HTML 送出的內容和檔案不同，有沒有變由 html_response 判斷。
        if relative.suffix.lower() == ".html":
            return response
        if self.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)
        return response


def mount_site_directories(application: FastAPI, site_root: Path) -> None:
    """只掛載存在的目錄。目錄不存在時，StaticFiles 會在啟動時拋出錯誤。"""
    # 掛在 /app/ 底下，不掛 /：掛在 / 會蓋掉 /api/*、/health 與之後新增的路由。
    for directory_name in _SITE_DIRECTORIES:
        directory = site_root / directory_name
        if not directory.is_dir():
            continue
        files = SiteFiles(directory=directory, html=True)
        application.mount(f"/app/{directory_name}", files, name=f"site-{directory_name}")
        application.mount(f"/app/~{{version}}/{directory_name}", files, name=f"site-modules-{directory_name}")


mount_site_directories(app, _SITE_ROOT)
