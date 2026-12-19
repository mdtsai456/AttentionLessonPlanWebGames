"""/app 底下只送遊戲用的檔案；資料夾裡的說明、規格、測試與本機開發腳本回 404（#158）。"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path, PurePosixPath

import pytest
from fastapi.testclient import TestClient

import main

_REPO_ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize(
    "path",
    [
        "DCCS_single/SPEC.md",
        "DCCS_single/README.md",
        "DCCS_single/levels.json",
        "DCCS_double/levels.json",
        "DCCS_single/tests/package.json",
        "DCCS_single/tests/package-lock.json",
        "DCCS_single/tests/helpers.mjs",
        "DCCS_single/tests/.gitignore",
        "shared/README.md",
        "Teacher_platform/README.md",
        "DAT_double/local_sqlite_server.py",
    ],
)
def test_non_game_files_are_not_served(path):
    with TestClient(main.app) as client:
        assert client.get("/app/" + path).status_code == 404
        assert client.head("/app/" + path).status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "Home/",
        "Home/index.html",
        "DCCS_single/manifest.json",
        "DCCS_double/manifest.json",
        "shared/fonts/MaokenAssortedSans-TC.woff2",
        "TGame_single/asset/主題資料.csv",
    ],
)
def test_game_files_are_still_served(path):
    with TestClient(main.app) as client:
        assert client.get("/app/" + path).status_code == 200


def test_tests_directory_is_not_listed_or_redirected():
    with TestClient(main.app) as client:
        assert client.get("/app/DCCS_single/tests/").status_code == 404
        assert client.get("/app/DCCS_single/tests", follow_redirects=False).status_code == 404


@pytest.mark.parametrize(
    "relative, served",
    [
        ("index.html", True),
        ("js/game.js", True),
        ("css/style.css", True),
        ("assets/cat.png", True),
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
        or name in {"readme.md", "spec.md", "levels.json", "local_sqlite_server.py"}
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
