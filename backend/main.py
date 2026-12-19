"""學生遊戲場次與總覽報告 API。

啟動方式：
    cp .env.example .env   # 填入 DB_PASSWORD / DB_WRITE_PASSWORD
    uv sync --group dev
    uv run uvicorn main:app --reload --host 127.0.0.1 --port 5001

端點：
    POST /api/sessions                              學生 token，雙人另需搭檔 token，帶成績開局票
    POST /api/sessions/ticket                        學生 token，開局拿這一局的成績開局票
    POST /api/sessions/rejections                    學生 token，回報這台電腦上被退回的成績
    POST /api/auth/teacher/login
    POST /api/auth/student/login
    POST /api/auth/student/pair-login                雙人登入，兩位都通過才一起接手
    POST /api/auth/logout
    GET /api/auth/me                                 老師或學生 token
    POST /api/auth/heartbeat                         老師或學生 token，延長登入
    GET /api/schools                                需要老師 token
    GET /api/schools/{school}/teachers               需要老師 token，只能查自己的場域
    GET /api/me/students                             老師 token
    POST /api/me/students/{studentKey}/unlock-login  老師 token，解除自己場域學生的登入鎖定
    GET /api/me/rejected-scores                      老師 token，自己場域還沒處理的被退回成績
    POST /api/me/rejected-scores/{id}/resolve        老師 token，標記已處理
    GET /api/students?school=測試場域                  老師 token
    GET /api/students/{studentKey}/sessions?school=…  需要 token
    GET /api/students/{studentKey}/report?school=…    需要 token
    GET /api/teachers/{teacherId}/students            老師本人 token
    GET /api/games                                   公開的靜態遊戲清單
    GET /api/attention/me                            學生 token，轉發手錶專心判定
    GET /api/assets/me                               學生 token，向素材服務查本人素材
    POST /api/game-lock/acquire|heartbeat|release    學生 token，同帳號同遊戲只能一個分頁
    GET /api/analysis/{老師帳號}+{統編}/records       X-Analysis-Key 通關碼，整批匯出
    POST /api/service/asset-login                    X-Asset-Service-Key 金鑰，素材平台核對老師帳號
    GET /demo                                       轉至 /app/Teacher_platform/index.html

前端位於專案根目錄，由本服務掛載在 /app 底下，和 /api/* 同一個網域。
資料夾裡只送遊戲用的檔案類型；README、規格、tests/ 與本機腳本回 404（見 is_site_file）。
/app 只掛載本機存在的目錄。API 服務只有 backend/ 時，略過缺少的目錄，仍可啟動。
不掛載已移除的 frontend/。

前端位於其他網域時，須在 CORS_ALLOW_ORIGINS 允許其 origin。
多個 origin 以逗號分隔。單一 * 允許全部來源。
未設定時，允許 localhost 的 3000／5173／5500／8080 開發伺服器。
"""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path, PurePath

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

import score_ticket
from db import validate_db_settings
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

# 未設定 CORS_ALLOW_ORIGINS 時，允許此清單中的本機前端開發伺服器。
_DEFAULT_DEV_ORIGINS = [
    f"http://{host}:{port}"
    for host in ("localhost", "127.0.0.1")
    for port in ("3000", "5173", "5500", "8080")
]


def _cors_origins() -> list[str]:
    """解析 CORS_ALLOW_ORIGINS。

    未設定或為空白時，使用預設的本機開發伺服器清單。
    值為 * 時，允許所有 origin。正式環境須使用明確清單。
    其他值以逗號分隔，並移除各項目前後的空白。
    """
    raw = (os.getenv("CORS_ALLOW_ORIGINS") or "").strip()
    if not raw:
        return list(_DEFAULT_DEV_ORIGINS)
    if raw == "*":
        return ["*"]
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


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


# 最先加入的在最內層：413 也會帶 CORS 與安全標頭。
app.add_middleware(RequestSizeLimitMiddleware, max_bytes=MAX_REQUEST_BODY_BYTES)

# 使用 Bearer token，不使用 cookie，故 allow_credentials=False。
# allow_origins 清單限制可存取的來源，不以 method／header 限制來源。
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 所有回應都帶的安全標頭。不設完整 CSP：遊戲頁有行內 script，素材來自另一個網域，
# 要逐頁盤點才能訂出不會擋掉遊戲的規則。這裡只擋最確定沒有副作用的幾項：
# 不准別的網站用 iframe 嵌入（老師頁被嵌入可做點擊劫持；本站沒有任何頁面用 iframe）、
# 不准瀏覽器猜檔案類型、跨站連結只送出網域不送完整網址。
# HSTS：瀏覽器之後一年內都直接用 HTTPS 連這個網域，不先走一趟 HTTP（Railway 雖然會把 HTTP
# 轉到 HTTPS，但那一趟沒加密，同一個網路上的人可以攔下來換成假的登入頁）。
# 瀏覽器只認 HTTPS 回應裡的這個標頭，本機用 http://127.0.0.1 開發不受影響。
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000",
}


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
    for name, value in _SECURITY_HEADERS.items():
        response.headers.setdefault(name, value)
    if request.url.path == "/api/auth/me":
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


@app.get("/")
def root() -> dict[str, str]:
    return {
        "status": "ok",
        "message": "API is running",
        "health": "/health",
    }


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


# 舊前端入口一律轉至現行頁，HTTP 轉址優先於靜態掛載。
_LEGACY_REDIRECTS = {
    "/demo": "/app/Teacher_platform/index.html",
    "/demo/": "/app/Teacher_platform/index.html",
    "/demo/index.html": "/app/Teacher_platform/index.html",
    "/app": "/app/Home/index.html",
    "/app/": "/app/Home/index.html",
    "/app/index.html": "/app/Home/index.html",
    "/app/dms.html": "/app/Teacher_platform/index.html",
    "/app/games.html": "/app/Select/index.html",
    "/app/dccs/": "/app/DCCS_single/index.html",
    "/app/dccs/index.html": "/app/DCCS_single/index.html",
    "/app/dccs/double.html": "/app/DCCS_double/index.html",
    "/app/DAT_single/DAT_tutorial.html": "/app/Tutorial/DAT_tutorial.html",
    "/app/bubblegame/": "/app/Select/index.html",
    "/app/bubblegame/index.html": "/app/Select/index.html",
}


def legacy_redirect(target: str):
    def redirect() -> RedirectResponse:
        return RedirectResponse(target, status_code=307, headers={"Cache-Control": "no-store"})
    return redirect


for source, target in _LEGACY_REDIRECTS.items():
    app.add_api_route(source, legacy_redirect(target), include_in_schema=False)

# 依白名單掛載目前的功能頁面。不提供專案根目錄、backend、.env 或已移除的 frontend/。
_SITE_ROOT = Path(__file__).parent.parent
_SITE_DIRECTORIES = (
    "Home", "Select", "Teacher_platform", "shared", "Tutorial", "DCCS_single",
    "DCCS_double", "DAT_single", "DAT_double", "EFT_single", "EFT_double",
    "IM_single", "TGame_single", "TGame_double",
)


# 遊戲資料夾裡也放了說明、規格、測試與本機開發腳本。只送下面這些副檔名，
# 其餘（README.md、SPEC.md、levels.json、tests/、*.py、點開頭的檔案）回 404（#158）。
# 遊戲要用新的檔案類型時加在這裡；tests/test_site_files.py 會抓到漏加的。
_SITE_FILE_SUFFIXES = frozenset({".html", ".js", ".css", ".png", ".csv", ".woff2"})
# JSON 只送 DCCS 的 manifest.json；同資料夾的 levels.json 只給 tools/build_manifest.py 用。
_SITE_JSON_FILES = frozenset({"manifest.json"})


def is_site_file(relative_path: PurePath) -> bool:
    """relative_path 是相對遊戲資料夾的路徑。大小寫不分，Windows 本機開發時也擋得住。"""
    parts = [part.lower() for part in relative_path.parts]
    if not parts or any(part.startswith(".") or part == "tests" for part in parts):
        return False
    name = parts[-1]
    return name in _SITE_JSON_FILES or PurePath(name).suffix in _SITE_FILE_SUFFIXES


class SiteFiles(StaticFiles):
    """只送 is_site_file 認可的檔案。資料夾網址補 index.html 時也經過這裡。

    一律帶 Cache-Control: no-cache：瀏覽器每次載入都先帶 If-None-Match 問伺服器，
    沒變回 304、改過就拿新版，部署後不必再對齊各頁的 ?v= 版號（#174）。
    """

    def file_response(self, full_path, stat_result, scope, status_code=200):
        relative = Path(os.path.relpath(full_path, os.path.realpath(self.directory)))
        if not is_site_file(relative):
            raise HTTPException(status_code=404)
        response = super().file_response(full_path, stat_result, scope, status_code)
        response.headers["Cache-Control"] = "no-cache"
        return response


def mount_site_directories(application: FastAPI, site_root: Path) -> None:
    """只掛載存在的目錄。目錄不存在時，StaticFiles 會在啟動時拋出錯誤。"""
    for directory_name in _SITE_DIRECTORIES:
        directory = site_root / directory_name
        if not directory.is_dir():
            continue
        application.mount(
            f"/app/{directory_name}",
            SiteFiles(directory=directory, html=True),
            name=f"site-{directory_name}",
        )


mount_site_directories(app, _SITE_ROOT)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=os.getenv("API_HOST", "127.0.0.1"),
        port=int(os.getenv("API_PORT", "5001")),
        reload=True,
    )
