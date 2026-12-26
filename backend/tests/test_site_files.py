"""/app 底下只送遊戲用的檔案；資料夾裡的說明、規格、測試與本機開發腳本回 404（#158）。"""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import shutil
import subprocess
from pathlib import Path, PurePosixPath
from urllib.parse import urljoin

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import main

_REPO_ROOT = Path(__file__).resolve().parents[2]
# 每一頁都會下載的常用字切片。檔名帶內容雜湊（tools/build_fonts.py），重切字型後會變，所以用找的。
_CORE_FONT = next(
    path.relative_to(_REPO_ROOT).as_posix()
    for path in (_REPO_ROOT / "shared" / "fonts").glob("MaokenAssortedSans-TC.core.*.woff2")
)


@pytest.mark.parametrize(
    "path",
    [
        "DCCS/SPEC.md",
        "DCCS/README.md",
        "DCCS/levels.json",
        "shared/README.md",
        "Teacher_platform/README.md",
    ],
)
def test_non_game_files_are_not_served(path):
    with TestClient(main.app) as client:
        assert client.get("/app/" + path).status_code == 404
        assert client.head("/app/" + path).status_code == 404


def test_missing_site_directories_still_start(tmp_path):
    """只部署 backend/ 時沒有頁面資料夾，照樣啟動。"""
    application = FastAPI()
    main.mount_site_directories(application, tmp_path)
    with TestClient(application) as client:
        assert client.get("/app/Home/index.html").status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "Home/",
        "Home/index.html",
        "Select/index.html",
        "Teacher_platform/index.html",
        "DCCS/single.html",
        "DCCS/double.html",
        "DCCS/tutorial.html",
        "DAT/single.html",
        "DAT/double.html",
        "DAT/tutorial.html",
        "EFT/single.html",
        "EFT/double.html",
        "EFT/tutorial.html",
        "TGame/single.html",
        "TGame/double.html",
        "TGame/tutorial.html",
        "IM/single.html",
        "IM/tutorial.html",
        "shared/require-student.js",
        "DCCS/manifest.json",
        _CORE_FONT,
        "TGame/asset/主題資料.csv",
    ],
)
def test_game_files_are_still_served(path):
    with TestClient(main.app) as client:
        assert client.get("/app/" + path).status_code == 200


@pytest.mark.parametrize(
    "relative, served",
    [
        ("index.html", True),
        ("js/game.js", True),
        ("css/style.css", True),
        ("assets/cat.png", True),
        ("assets/cat.webp", True),
        ("asset/題目.csv", True),
        ("fonts/a.woff2", True),
        ("manifest.json", True),
        ("README.md", False),
        ("readme.MD", False),
        ("levels.json", False),
        ("tests/helpers.mjs", False),
        ("Tests/index.html", False),
        ("js/tests/game.js", False),
        (".env", False),
        ("js/.secret.js", False),
        (".hidden/index.html", False),
        ("server.py", False),
        ("notes.txt", False),
        ("Makefile", False),
    ],
)
def test_is_site_file(relative, served):
    assert main.is_site_file(PurePosixPath(relative)) is served


# 這些是資料夾裡刻意不送的檔案。新增的遊戲檔若副檔名不在白名單，會出現在這裡以外，
# 這則測試就會失敗：請把副檔名加進 main._SITE_FILE_SUFFIXES，而不是讓遊戲在正式站 404。
def _is_known_non_game_file(path: PurePosixPath) -> bool:
    name = path.name.lower()
    return (
        "tests" in (part.lower() for part in path.parts)
        or name in {"readme.md", "spec.md", "levels.json"}
    )


def _tracked_site_files() -> list[PurePosixPath]:
    git = shutil.which("git")
    if git is None:
        pytest.skip("找不到 git，無法列出版本控制中的檔案")
    result = subprocess.run(
        [git, "-c", "core.quotepath=off", "ls-files", "-z", "--", *main._SITE_DIRECTORIES],
        cwd=_REPO_ROOT,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        pytest.skip("不在 git 工作目錄裡，無法列出版本控制中的檔案")
    return [PurePosixPath(p) for p in result.stdout.decode("utf-8").split("\0") if p]


def test_every_tracked_game_file_is_served():
    tracked = _tracked_site_files()
    assert tracked, "應該列得到遊戲資料夾裡的檔案"
    blocked = [
        str(path)
        for path in tracked
        if not main.is_site_file(PurePosixPath(*path.parts[1:]))
        and not _is_known_non_game_file(path)
    ]
    assert blocked == []


# 沒有 Cache-Control 時，瀏覽器會自己推算能直接用快取多久，部署後平板可能好幾個小時都跑舊的 JS（#174）。
@pytest.mark.parametrize(
    "path",
    [
        "Home/",
        "Home/index.html",
        "shared/api.js",
        "Home/style.css",
        "DCCS/manifest.json",
    ],
)
def test_site_files_are_revalidated_on_every_load(path):
    with TestClient(main.app) as client:
        response = client.get("/app/" + path)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize("etag_matches, status", [(True, 304), (False, 200)])
def test_revalidation_returns_304_only_when_file_unchanged(etag_matches, status):
    with TestClient(main.app) as client:
        first = client.get("/app/shared/api.js")
        sent = first.headers["etag"] if etag_matches else '"stale-version"'
        again = client.get("/app/shared/api.js", headers={"If-None-Match": sent})
    assert again.status_code == status
    assert again.content == (b"" if etag_matches else first.content)
    assert again.headers["cache-control"] == "no-cache"


# 每次部署都重新建置映像，所有檔案的修改時間一起變。ETag 要是跟著修改時間變，
# 每台裝置在每次部署後都得把沒改過的圖片和程式整份重抓。
def test_etag_follows_content_not_modification_time(tmp_path):
    page = tmp_path / "Home" / "index.html"
    page.parent.mkdir()
    page.write_text("<p>第一版</p>", encoding="utf-8")
    application = FastAPI()
    main.mount_site_directories(application, tmp_path)

    with TestClient(application) as client:
        first = client.get("/app/Home/index.html")
        os.utime(page, (1_000_000_000, 1_000_000_000))  # 重新部署：內容一樣，修改時間不同
        redeployed = client.get(
            "/app/Home/index.html", headers={"If-None-Match": first.headers["etag"]}
        )
        page.write_text("<p>第二版</p>", encoding="utf-8")
        changed = client.get(
            "/app/Home/index.html", headers={"If-None-Match": first.headers["etag"]}
        )

    assert redeployed.status_code == 304
    assert redeployed.headers["etag"] == first.headers["etag"]
    assert changed.status_code == 200
    assert changed.headers["etag"] != first.headers["etag"]
    assert "第二版" in changed.text


# 讀整個檔案算雜湊要花時間：在 Starlette 查檔案狀態的執行緒裡做，不佔住事件迴圈（其他請求會跟著等）。
def test_etag_is_hashed_off_the_event_loop_and_only_once(tmp_path, monkeypatch):
    script = tmp_path / "Home" / "app.js"
    script.parent.mkdir()
    script.write_text("// 首頁", encoding="utf-8")
    (tmp_path / "Home" / "index.html").write_text('<script src="app.js"></script>', encoding="utf-8")
    application = FastAPI()
    main.mount_site_directories(application, tmp_path)
    hashed_in = []
    real_sha256 = hashlib.sha256

    def sha256(data):
        try:
            asyncio.get_running_loop()
            hashed_in.append("event loop")
        except RuntimeError:
            hashed_in.append("worker thread")
        return real_sha256(data)

    monkeypatch.setattr(main.hashlib, "sha256", sha256)
    with TestClient(application) as client:
        first = client.get("/app/Home/app.js")
        second = client.get("/app/Home/app.js")

    assert first.headers["etag"] == second.headers["etag"]
    assert hashed_in == ["worker thread"]

    # 頁面每次都要核對引用的檔案有沒有變，也在執行緒裡做。
    with TestClient(application) as client:
        client.get("/app/Home/index.html")
    assert "event loop" not in hashed_in


# 頁面送出時，樣式表與一般腳本的網址自動加上內容雜湊，帶對版號的可以一直用快取；換頁少等一趟來回。
@pytest.fixture
def versioned_site(tmp_path):
    home = tmp_path / "Home"
    home.mkdir()
    (home / "style.css").write_text("p { color: red }", encoding="utf-8")
    (home / "app.js").write_text("run()", encoding="utf-8")
    (home / "game.js").write_text("import './player.js'", encoding="utf-8")
    (home / "index.html").write_text(
        '<link rel="icon" href="icon.png">'
        '<link rel="stylesheet"\n href="style.css">'
        '<script type="application/x-webgame-script" data-src="../Home/app.js"></script>'
        '<script data-src="game.js" data-type="module" data-imports="player.js"></script>'
        '<script src="missing.js"></script><a href="style.css">連結</a>',
        encoding="utf-8",
    )
    application = FastAPI()
    main.mount_site_directories(application, tmp_path)
    with TestClient(application) as client:
        yield home, client


def _version(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:8]


def test_pages_reference_styles_and_scripts_by_content_version(versioned_site):
    home, client = versioned_site
    response = client.get("/app/Home/")
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert f'href="style.css?v={_version(home / "style.css")}"' in response.text
    assert f'data-src="../Home/app.js?v={_version(home / "app.js")}"' in response.text
    # 圖示、找不到的檔案、一般連結不動。
    for untouched in ('href="icon.png"', 'src="missing.js"', '<a href="style.css">'):
        assert untouched in response.text


def _module_urls(html: str) -> list[str]:
    tag = re.search(r'<script[^>]*data-type="module"[^>]*>', html)[0]
    return [url for value in re.findall(r'data-(?:src|imports)="([^"]+)"', tag) for url in value.split()]


# 模組之間用相對路徑 import：版號放在路徑，瀏覽器算出來的網址才和頁面先抓的（data-imports）是同一個。
def test_modules_carry_the_version_in_their_path(versioned_site):
    home, client = versioned_site
    page = client.get("/app/Home/index.html")
    entry, imported = _module_urls(page.text)
    version = re.fullmatch(r"\.\./~([0-9a-f]{8})/Home/game\.js", entry)[1]
    address = urljoin("/app/Home/index.html", entry)
    assert urljoin(address, "./player.js") == urljoin("/app/Home/index.html", imported) == f"/app/~{version}/Home/player.js"
    response = client.get(address)
    assert response.text == "import './player.js'"
    assert "immutable" in response.headers["cache-control"]
    again = client.get(address, headers={"If-None-Match": response.headers["etag"]})
    assert again.status_code == 304 and "immutable" in again.headers["cache-control"]

    # 只改被 import 的那一支：整組網址都要換，舊網址不再當成可以放一年。
    (home / "player.js").write_text("export const speed = 2", encoding="utf-8")
    changed = client.get("/app/Home/index.html", headers={"If-None-Match": page.headers["etag"]})
    assert changed.status_code == 200
    assert _module_urls(changed.text)[0] != entry
    assert client.get(address).headers["cache-control"] == "no-cache"


def test_module_path_serves_only_site_files(versioned_site):
    home, client = versioned_site
    (home / "notes.md").write_text("筆記", encoding="utf-8")
    version = _module_urls(client.get("/app/Home/").text)[0].split("/")[1]
    assert client.get(f"/app/{version}/Home/notes.md").status_code == 404
    # 版號只算 .js：其他檔案換了內容網址也不會變，不能放一年。
    assert client.get(f"/app/{version}/Home/style.css").headers["cache-control"] == "no-cache"


def test_images_are_kept_for_a_day():
    with TestClient(main.app) as client:
        for path in ("Home/img/HomeBack.webp", "shared/itri-mark.png"):
            response = client.get("/app/" + path)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "public, max-age=86400"


def test_only_the_current_version_is_cached_without_revalidation(versioned_site):
    home, client = versioned_site
    current = _version(home / "app.js")
    for query, cached in ((f"?v={current}", True), ("?v=00000000", False), ("?v=", False), ("", False)):
        response = client.get("/app/Home/app.js" + query)
        assert response.text == "run()"
        assert ("immutable" in response.headers["cache-control"]) is cached, query


def test_page_changes_when_a_referenced_file_changes(versioned_site):
    home, client = versioned_site
    first = client.get("/app/Home/index.html")
    unchanged = client.get("/app/Home/index.html", headers={"If-None-Match": first.headers["etag"]})
    assert (unchanged.status_code, unchanged.content) == (304, b"")

    (home / "style.css").write_text("p { color: blue; margin: 0 }", encoding="utf-8")
    changed = client.get("/app/Home/index.html", headers={"If-None-Match": first.headers["etag"]})
    assert changed.status_code == 200
    assert _version(home / "style.css") in changed.text


def test_every_page_references_versions_that_exist():
    pages = [path for path in _tracked_site_files() if path.suffix == ".html"]
    assert len(pages) >= 17
    with TestClient(main.app) as client:
        for page in pages:
            html = client.get(f"/app/{page.as_posix()}").text
            urls = re.findall(r'(?:href|src)="([^"]+\.(?:css|js)\?v=[^"]+)"', html)
            assert urls, page
            for url in urls:
                response = client.get(urljoin(f"/app/{page.as_posix()}", url))
                assert "immutable" in response.headers["cache-control"], (page, url)
            if 'data-type="module"' in html:
                for url in _module_urls(html):
                    response = client.get(urljoin(f"/app/{page.as_posix()}", url))
                    assert (response.status_code, "immutable" in response.headers["cache-control"]) == (200, True), (page, url)


# 檔名帶內容雜湊的檔案（字型與海報）內容永遠不變，瀏覽器可以一直用快取，換頁時不必每次重新問（main.SiteFiles）。
def test_hashed_files_are_cached_without_revalidation():
    with TestClient(main.app) as client:
        response = client.get("/app/" + _CORE_FONT)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert response.headers["content-type"] == "font/woff2"


# 「永久可快取」只有在檔名真的跟著內容變時才安全：改了內容卻沿用舊檔名，瀏覽器會一直用舊的。
def test_hashed_file_names_match_their_content():
    hashed = [path for path in _tracked_site_files() if main._HASHED_FILE_NAME.search(path.name)]
    assert hashed, "字型檔名應該帶內容雜湊"
    wrong = [
        str(path)
        for path in hashed
        if hashlib.sha256((_REPO_ROOT / path).read_bytes()).hexdigest()[:8] != path.suffixes[-2][1:]
    ]
    assert wrong == []


def test_api_responses_are_never_cached():
    # 身分、成績、名單不留在瀏覽器快取（共用的電腦）；沒登入的 401、查無路徑的 404 也一樣。
    with TestClient(main.app) as client:
        assert "cache-control" not in client.get("/health").headers
        for path in ("/api/auth/me", "/api/me/students", "/api/no-such-endpoint"):
            assert client.get(path).headers["cache-control"] == "no-store", path
