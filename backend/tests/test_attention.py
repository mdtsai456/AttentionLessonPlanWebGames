"""手錶專心判定轉發端點 GET /api/attention/me 的測試。

不存取資料庫。使用 dependency_overrides 替換學生身分，使用 monkeypatch 替換手錶平台。
"""

from __future__ import annotations

import io
import logging
import urllib.error
import urllib.request

import pytest
from fastapi.testclient import TestClient

import main
import queries
from routers import attention
from deps import Identity, require_student


# 兩個場域都有個案 S01，登入帳號不同。
ACCOUNTS = {("G1", "S01", "A"): "S001", ("G1", "S01", "B"): "S007", ("G1", "S02", "A"): None}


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
def watch_env(monkeypatch):
    monkeypatch.delenv("WATCH_PREDICT_MOCK", raising=False)
    monkeypatch.delenv("WATCH_API_KEY", raising=False)
    monkeypatch.setenv("WATCH_API_BASE", "https://watch.test/")


# 登入帳號對應手錶受試者


@pytest.mark.parametrize(
    ("account", "expected"),
    [("S001", "S001"), ("S048", "S048"), ("s12", "S012"), ("S6", "S006"), ("S100", "S100"), (" S003 ", "S003")],
)
def test_watch_subject_id_is_the_login_account_in_watch_format(account, expected):
    assert attention.watch_subject_id(account) == expected


@pytest.mark.parametrize("account", [None, "", "S", "01", "S01A", "G1_S01", "s-1a2b3c4d"])
def test_watch_subject_id_rejects_unexpected_format(account):
    assert attention.watch_subject_id(account) is None


# 端點


def test_requires_login():
    with TestClient(main.app) as client:
        response = client.get("/api/attention/me")

    assert response.status_code == 401


def test_forwards_focused_result(student_client, monkeypatch):
    calls = []

    def fake_fetch(subject):
        calls.append(subject)
        return {"result": 1, "subject": subject, "file": "demo.csv", "source": "upload"}

    monkeypatch.setattr(attention, "fetch_watch_prediction", fake_fetch)

    response = student_client.get("/api/attention/me")

    assert response.status_code == 200
    assert calls == ["S001"]
    assert response.json() == {
        "result": 1,
        "subject": "S001",
        "reason": None,
        "source": "upload",
    }


def test_passes_through_zero_with_reason(student_client, monkeypatch):
    monkeypatch.setattr(
        attention,
        "fetch_watch_prediction",
        lambda subject: {"result": 0, "reason": "錄製檔已超過 24 小時，請重新錄製"},
    )

    body = student_client.get("/api/attention/me").json()

    assert body["result"] == 0
    assert body["reason"] == "錄製檔已超過 24 小時，請重新錄製"


def test_treats_unexpected_result_as_zero(student_client, monkeypatch):
    monkeypatch.setattr(attention, "fetch_watch_prediction", lambda subject: {"result": "1"})

    assert student_client.get("/api/attention/me").json()["result"] == 0


def test_watch_platform_failure_returns_zero(student_client, monkeypatch):
    def boom(subject):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(attention, "fetch_watch_prediction", boom)

    response = student_client.get("/api/attention/me")

    assert response.status_code == 200
    assert response.json()["result"] == 0


def test_same_case_id_in_another_school_asks_for_its_own_watch(student_client, login, monkeypatch):
    """每個場域都有 S01。用個案編號去查，兩位學生會拿到同一支手錶的結果。"""
    calls = []
    monkeypatch.setattr(
        attention, "fetch_watch_prediction", lambda subject: calls.append(subject) or {"result": 1}
    )

    student_client.get("/api/attention/me")
    login("S01", "B")
    body = student_client.get("/api/attention/me").json()

    assert calls == ["S001", "S007"]
    assert body["subject"] == "S007"


def test_student_without_login_account_gets_zero_without_calling_platform(student_client, login, monkeypatch):
    def should_not_be_called(subject):
        raise AssertionError("沒有帳號就沒有手錶代號，不應呼叫手錶平台")

    monkeypatch.setattr(attention, "fetch_watch_prediction", should_not_be_called)
    login("S02", "A")

    body = student_client.get("/api/attention/me").json()

    assert body == {"result": 0, "subject": None, "reason": "登入帳號無法對應手錶受試者", "source": None}


# 手錶平台的位址與金鑰


def test_request_goes_to_configured_base_with_api_key(monkeypatch):
    monkeypatch.setenv("WATCH_API_KEY", " secret-key ")

    request = attention._watch_request("S001")

    assert request.full_url == "https://watch.test/remote/predict/S001"
    assert request.get_header("X-api-key") == "secret-key"


def test_key_does_not_follow_a_redirect(monkeypatch):
    """手錶平台回 30x 時，urllib 會把一般標頭照抄到新網址；金鑰不能跟著送到別的主機。"""
    monkeypatch.setenv("WATCH_API_KEY", "secret-key")
    request = attention._watch_request("S001")

    redirected = urllib.request.HTTPRedirectHandler().redirect_request(
        request, io.BytesIO(b""), 302, "Found", {}, "https://elsewhere.example/predict"
    )

    assert redirected.full_url == "https://elsewhere.example/predict"
    assert redirected.get_header("X-api-key") is None


def test_request_without_key_sends_no_key_header():
    assert attention._watch_request("S001").get_header("X-api-key") is None


@pytest.mark.parametrize("base", [None, "", "   "])
def test_unconfigured_platform_returns_zero_without_any_request(student_client, monkeypatch, caplog, base):
    if base is None:
        monkeypatch.delenv("WATCH_API_BASE")
    else:
        monkeypatch.setenv("WATCH_API_BASE", base)

    def no_network(*args, **kwargs):
        raise AssertionError("沒設定位址時不應對外連線")

    monkeypatch.setattr(attention.urllib.request, "urlopen", no_network)

    with caplog.at_level(logging.WARNING, logger=attention.logger.name):
        body = student_client.get("/api/attention/me").json()

    assert body["result"] == 0
    assert body["reason"] == "尚未設定手錶平台"
    assert "WATCH_API_BASE" in caplog.text


@pytest.mark.parametrize("status", [401, 403])
def test_rejected_api_key_is_logged_as_a_key_problem(student_client, monkeypatch, caplog, status):
    def rejected(request, timeout):
        raise urllib.error.HTTPError(request.full_url, status, "Unauthorized", {}, io.BytesIO(b""))

    monkeypatch.setattr(attention.urllib.request, "urlopen", rejected)
    monkeypatch.setenv("WATCH_API_KEY", "wrong-key")

    with caplog.at_level(logging.WARNING, logger=attention.logger.name):
        response = student_client.get("/api/attention/me")

    assert response.status_code == 200
    assert response.json()["result"] == 0
    assert response.json()["reason"] == "手錶平台拒絕存取"
    assert f"HTTP {status}" in caplog.text and "WATCH_API_KEY" in caplog.text
    assert "wrong-key" not in caplog.text


def test_other_http_error_is_a_connection_failure(student_client, monkeypatch):
    def not_found(request, timeout):
        raise urllib.error.HTTPError(request.full_url, 404, "Not Found", {}, io.BytesIO(b""))

    monkeypatch.setattr(attention.urllib.request, "urlopen", not_found)

    body = student_client.get("/api/attention/me").json()

    assert body["result"] == 0
    assert body["reason"] == "手錶平台連線失敗"


def test_mock_env_returns_one_without_calling_platform(student_client, monkeypatch):
    monkeypatch.setenv("WATCH_PREDICT_MOCK", "1")

    def should_not_be_called(subject):
        raise AssertionError("mock 模式不應呼叫手錶平台")

    monkeypatch.setattr(attention, "fetch_watch_prediction", should_not_be_called)

    body = student_client.get("/api/attention/me").json()

    assert body == {"result": 1, "subject": None, "reason": None, "source": "mock"}
