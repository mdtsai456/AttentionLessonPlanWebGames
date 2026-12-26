"""學生素材轉發端點 GET /api/assets/me 的測試。

不存取資料庫。使用 dependency_overrides 替換學生身分，使用 monkeypatch 替換素材服務。
"""

from __future__ import annotations

import io
import json
import logging
import threading
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

import main
from routers import assets, attention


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


@pytest.fixture(autouse=True)
def asset_env(monkeypatch):
    monkeypatch.delenv("ASSET_API_KEY", raising=False)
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


def test_keeps_only_urls_on_the_asset_service_host(student_client, monkeypatch):
    """完整網址只收素材服務自己的主機（#236）：清單被竄改時，不會把學生的瀏覽器導去別的網站載圖。

    ASSET_API_BASE 是 https，所以 http 的網址換成 https：CSP 的 img-src 只放 https 的素材平台。
    """
    files = [
        " /uploads/S001/DAT/a.png ",
        "https://assets.test/uploads/S001/DAT/b.png",
        "HTTPS://ASSETS.TEST/uploads/S001/DAT/c.png",
        "http://assets.test/uploads/S001/DAT/d.png",
        "https://cdn.example/e.png",
        "//cdn.example/f.png",
        "https://assets.test@cdn.example/g.png",
        "https://cdn.example\\@assets.test/h.png",
        "https://assets.test.cdn.example/i.png",
        "https://assets.test:8443/j.png",
        "http://[::1",
        None,
        {},
        42,
        "",
        "   ",
        "javascript:alert(1)",
        "data:image/png;base64,abc",
        "ftp://assets.test/image.png",
        "https://",
    ]
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: service_body(dat=files))

    response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json()["DAT"]["assets"]["files"] == [
        "https://assets.test/uploads/S001/DAT/a.png",
        "https://assets.test/uploads/S001/DAT/b.png",
        "HTTPS://ASSETS.TEST/uploads/S001/DAT/c.png",
        "https://assets.test/uploads/S001/DAT/d.png",
    ]


def test_http_urls_stay_http_when_the_asset_base_is_http(student_client, monkeypatch):
    """ASSET_API_BASE 是 http 時不改：CSP 的 http:// 來源同時涵蓋 http 與 https 的網址。"""
    monkeypatch.setenv("ASSET_API_BASE", "http://assets.test")
    files = ["/uploads/a.png", "http://assets.test/b.png", "https://assets.test/c.png"]
    monkeypatch.setattr(assets, "fetch_asset_list", lambda account: service_body(dat=files))

    response = student_client.get("/api/assets/me")

    assert response.json()["DAT"]["assets"]["files"] == [
        "http://assets.test/uploads/a.png",
        "http://assets.test/b.png",
        "https://assets.test/c.png",
    ]


def test_dropped_foreign_host_is_logged_without_the_path(student_client, monkeypatch, caplog):
    """素材平台的 ASSET_BASE_URL 和這裡的 ASSET_API_BASE 主機不同時，圖會全被丟掉：log 要看得出原因。"""
    monkeypatch.setattr(
        assets, "fetch_asset_list", lambda account: service_body(dat=["https://old-assets.example/uploads/S001/DAT/a.png"])
    )

    with caplog.at_level(logging.WARNING, logger=assets.logger.name):
        body = student_client.get("/api/assets/me").json()

    assert body == ANSWERED_EMPTY
    assert "old-assets.example" in caplog.text
    assert "S001" not in caplog.text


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


def test_request_without_key_sends_no_key_header():
    """沒設 ASSET_API_KEY 時不帶金鑰標頭；素材服務會回 401，見 test_rejected_key_is_logged_as_a_key_problem。"""
    assert assets._asset_request("S001").header_items() == []


@pytest.mark.parametrize("key", ["", "   "])
def test_blank_key_sends_no_key_header(monkeypatch, key):
    monkeypatch.setenv("ASSET_API_KEY", key)

    assert assets._asset_request("S001").get_header("X-api-key") is None


def test_request_sends_the_trimmed_key(monkeypatch):
    monkeypatch.setenv("ASSET_API_KEY", " secret-key ")

    request = assets._asset_request("S001")

    assert request.full_url == "https://assets.test/api/students/S001/assets"
    assert request.get_header("X-api-key") == "secret-key"


def test_key_does_not_follow_a_redirect(monkeypatch):
    """素材服務回 30x 時，urllib 會把一般標頭照抄到新網址；金鑰不能跟著送到別的主機。"""
    monkeypatch.setenv("ASSET_API_KEY", "secret-key")
    request = assets._asset_request("S001")

    redirected = urllib.request.HTTPRedirectHandler().redirect_request(
        request, io.BytesIO(b""), 302, "Found", {}, "https://elsewhere.example/assets"
    )

    assert redirected.full_url == "https://elsewhere.example/assets"
    assert redirected.get_header("X-api-key") is None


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


@pytest.mark.parametrize("status", [401, 403])
def test_rejected_key_is_logged_as_a_key_problem(student_client, monkeypatch, caplog, status):
    """素材服務開始檢查金鑰後，沒設或設錯 ASSET_API_KEY 會被拒絕：log 直接指出要改哪個環境變數。"""

    def rejected(request, timeout):
        raise urllib.error.HTTPError(request.full_url, status, "Unauthorized", {}, io.BytesIO(b""))

    monkeypatch.setattr(assets.urllib.request, "urlopen", rejected)
    monkeypatch.setenv("ASSET_API_KEY", "wrong-key")

    with caplog.at_level(logging.WARNING, logger=assets.logger.name):
        response = student_client.get("/api/assets/me")

    assert response.status_code == 200
    assert response.json() == UNAVAILABLE
    assert [record.levelno for record in caplog.records] == [logging.ERROR]
    assert f"HTTP {status}" in caplog.text and "ASSET_API_KEY" in caplog.text
    assert "wrong-key" not in caplog.text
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


# 等外部服務的請求有自己的執行緒名額：素材服務或手錶平台卡住時，登入、成績、heartbeat 照常處理。
@pytest.mark.parametrize(
    ("path", "module", "fetch"),
    [("/api/assets/me", assets, "fetch_asset_list"), ("/api/attention/me", attention, "fetch_watch_prediction")],
)
def test_a_stuck_service_does_not_block_other_requests(student_client, monkeypatch, path, module, fetch):
    release = threading.Event()
    waiting = threading.Semaphore(0)

    def stuck(_):
        waiting.release()
        release.wait(20)
        raise TimeoutError

    monkeypatch.setattr(module, fetch, stuck)
    monkeypatch.delenv("WATCH_PREDICT_MOCK", raising=False)
    with ThreadPoolExecutor(61) as pool:
        try:
            requests = [pool.submit(student_client.get, path) for _ in range(60)]
            assert waiting.acquire(timeout=10)
            # /api/me/students 沒帶 token：檢查登入的 require_teacher 是同步的，走共用的執行緒，不碰資料庫就回 401。
            other = pool.submit(student_client.get, "/api/me/students")
            assert other.result(timeout=5).status_code == 401
        finally:
            release.set()
        assert {request.result().status_code for request in requests} == {200}
