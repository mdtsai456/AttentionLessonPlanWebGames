"""學生素材轉發端點 GET /api/assets/me 的測試。

不存取資料庫。使用 dependency_overrides 替換學生身分，使用 monkeypatch 替換素材服務。
"""

from __future__ import annotations

import io
import json
import logging
import urllib.error

import pytest
from fastapi.testclient import TestClient

import main
import queries
from routers import assets
from routers.identity import Identity, require_student


# 兩個場域都有個案 S01，登入帳號不同。
ACCOUNTS = {("G1", "S01", "A"): "S001", ("G1", "S01", "B"): "S007", ("G1", "S02", "A"): None}

EMPTY = {"DAT": {"assets": {"files": []}}, "EFT": {"assets": {"files": []}}}
# available：這次有沒有向素材服務查成功。前端靠它分辨「老師沒上傳」和「素材服務出錯」（#154）。
ANSWERED_EMPTY = {"available": True, **EMPTY}
UNAVAILABLE = {"available": False, **EMPTY}


def service_body(dat=(), eft=(), student_id="S001"):
    """素材服務的回應格式：檔案路徑是 /uploads/ 開頭的相對路徑。"""
    return {
        "studentId": student_id,
        "DAT": {"assets": {"files": list(dat)}, "updatedAt": 1},
        "EFT": {"assets": {"files": list(eft)}, "updatedAt": 1},
    }


@pytest.fixture
def login():
    """指定目前登入的學生；預設是場域 A 的 S01（帳號 S001）。"""
    current = {"case_id": "S01", "school": "A"}

    def set_student(case_id: str, school: str) -> None:
        current.update(case_id=case_id, school=school)

    set_student.current = current
    return set_student


@pytest.fixture
def student_client(login, monkeypatch):
    def fake_student() -> Identity:
        return Identity(subject_type="student", grade="G1", **login.current)

    monkeypatch.setattr(
        queries, "fetch_student_account", lambda grade, case_id, school: ACCOUNTS.get((grade, case_id, school))
    )
    main.app.dependency_overrides[require_student] = fake_student
    try:
        with TestClient(main.app) as test_client:
            yield test_client
    finally:
        main.app.dependency_overrides.pop(require_student, None)


@pytest.fixture(autouse=True)
def asset_env(monkeypatch):
    monkeypatch.setenv("ASSET_API_BASE", "https://assets.test/")


def test_requires_login():
    with TestClient(main.app) as client:
        response = client.get("/api/assets/me")

    assert response.status_code == 401


def test_returns_full_urls_on_the_asset_service(student_client, monkeypatch):
    calls = []

    def fake_fetch(account):
        calls.append(account)
        return service_body(dat=["/uploads/S001/DAT/1_cat.png"], eft=["/uploads/S001/EFT/2_arrow.png"])

    monkeypatch.setattr(assets, "fetch_asset_list", fake_fetch)

    response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert calls == ["S001"]
    assert response.json() == {
        "available": True,
        "DAT": {"assets": {"files": ["https://assets.test/uploads/S001/DAT/1_cat.png"]}},
        "EFT": {"assets": {"files": ["https://assets.test/uploads/S001/EFT/2_arrow.png"]}},
    }


def test_response_drops_the_student_id(student_client, monkeypatch):
    """ADR-0004：回應沒有帳號欄位（不轉 studentId）。網址路徑裡學生自己的帳號是素材服務給的，照原樣回。"""
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: service_body(dat=["/uploads/S001/DAT/a.png"]))

    body = student_client.get("/api/assets/me").json()

    assert "studentId" not in body
    assert set(body) == {"available", "DAT", "EFT"}


def test_same_case_id_in_another_school_asks_for_its_own_assets(student_client, login, monkeypatch):
    """每個場域都有 S01。用個案編號去查，兩位學生會拿到同一份素材。"""
    calls = []
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: calls.append(account) or service_body())

    student_client.get("/api/assets/me")
    login("S01", "B")
    student_client.get("/api/assets/me")

    assert calls == ["S001", "S007"]


def test_keeps_full_http_urls_and_drops_everything_else(student_client, monkeypatch):
    files = [
        " /uploads/S001/DAT/a.png ",
        "https://cdn.example/b.png",
        "http://cdn.example/c.png",
        None,
        {},
        42,
        "",
        "   ",
        "javascript:alert(1)",
        "data:image/png;base64,abc",
        "ftp://example/image.png",
        "https://",
    ]
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: service_body(dat=files))

    body = student_client.get("/api/assets/me").json()

    assert body["DAT"]["assets"]["files"] == [
        "https://assets.test/uploads/S001/DAT/a.png",
        "https://cdn.example/b.png",
        "http://cdn.example/c.png",
    ]


def test_service_answering_with_no_files_is_available(student_client, monkeypatch):
    """老師沒上傳：素材服務有回應，只是清單是空的。前端用內建圖片，但不算改用內建。"""
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: service_body())

    response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == ANSWERED_EMPTY


@pytest.mark.parametrize(
    "body",
    [{}, {"DAT": None}, {"DAT": {"assets": None}}, {"DAT": {"assets": {"files": "a.png"}}}],
)
def test_missing_sections_give_empty_lists_but_count_as_answered(student_client, monkeypatch, body):
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: body)

    response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == ANSWERED_EMPTY


@pytest.mark.parametrize("body", [None, [], "oops"])
def test_non_object_service_response_is_unavailable(student_client, monkeypatch, body):
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: body)

    response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == UNAVAILABLE


def test_student_without_login_account_gets_empty_lists_without_calling_service(student_client, login, monkeypatch):
    def should_not_be_called(account):
        raise AssertionError("沒有登入帳號就查不到素材，不應呼叫素材服務")

    monkeypatch.setattr(assets, "fetch_asset_list", should_not_be_called)
    login("S02", "A")

    response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == UNAVAILABLE


# 素材服務的位址與失敗處理


def test_request_goes_to_configured_base():
    request = assets._asset_request("S001")

    assert request.full_url == "https://assets.test/api/students/S001/assets"


def test_request_escapes_the_account():
    assert assets._asset_request("S0/../x").full_url == "https://assets.test/api/students/S0%2F..%2Fx/assets"


def test_fetch_reads_json_with_a_short_timeout(monkeypatch):
    seen = {}

    def fake_urlopen(request, timeout):
        seen.update(url=request.full_url, timeout=timeout)
        return io.BytesIO(json.dumps(service_body()).encode())

    monkeypatch.setattr(assets.urllib.request, "urlopen", fake_urlopen)

    assert assets.fetch_asset_list("S001") == service_body()
    assert seen == {"url": "https://assets.test/api/students/S001/assets", "timeout": 3}


@pytest.mark.parametrize("base", [None, "", "   "])
def test_unconfigured_service_returns_empty_lists_without_any_request(student_client, monkeypatch, caplog, base):
    if base is None:
        monkeypatch.delenv("ASSET_API_BASE")
    else:
        monkeypatch.setenv("ASSET_API_BASE", base)

    def no_network(*args, **kwargs):
        raise AssertionError("沒設定位址時不應對外連線")

    monkeypatch.setattr(assets.urllib.request, "urlopen", no_network)

    with caplog.at_level(logging.WARNING, logger=assets.logger.name):
        response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == UNAVAILABLE
    assert "ASSET_API_BASE" in caplog.text


def test_account_rejected_by_service_gives_empty_lists_and_logs_no_account(student_client, monkeypatch, caplog):
    """素材服務不接受帳號格式時回 400。後端改用內建圖片；log 只記狀態碼，不記帳號。"""

    def rejected(request, timeout):
        raise urllib.error.HTTPError(request.full_url, 400, "Bad Request", {}, io.BytesIO(b""))

    monkeypatch.setattr(assets.urllib.request, "urlopen", rejected)

    with caplog.at_level(logging.WARNING, logger=assets.logger.name):
        response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == UNAVAILABLE
    assert "HTTP 400" in caplog.text
    assert "S001" not in caplog.text


@pytest.mark.parametrize(
    "error",
    [
        urllib.error.URLError("connection refused"),
        TimeoutError("timed out"),
        ConnectionResetError("reset"),
        json.JSONDecodeError("bad json", "x", 0),
    ],
)
def test_unreachable_or_broken_service_gives_empty_lists(student_client, monkeypatch, caplog, error):
    def boom(request, timeout):
        raise error

    monkeypatch.setattr(assets.urllib.request, "urlopen", boom)

    with caplog.at_level(logging.WARNING, logger=assets.logger.name):
        response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == UNAVAILABLE
    assert "S001" not in caplog.text
