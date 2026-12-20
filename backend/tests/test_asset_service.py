"""素材平台核對老師帳號 POST /api/service/asset-login 的測試（issue #152、ADR 0007）。

不存取資料庫：queries 的查詢函式以 monkeypatch 換成固定資料；密碼雜湊是真的，走真的 PBKDF2。
"""

from __future__ import annotations

import logging

import pymysql
import pytest
from fastapi.testclient import TestClient

import login_throttle
import main
import queries
import writes
from auth import hash_password
from routers import asset_service

SECRET = "asset-" + "k" * 34
PATH = "/api/service/asset-login"
PASSWORD = "correct horse"

TEACHERS = {
    "T001": {
        "teacher_id": 1,
        "account": "T001",
        "name": "吳老師",
        "school": "KMU",
        "password_hash": hash_password(PASSWORD),
    },
}
STUDENTS = [
    {"account": "S017", "grade": "G1", "case_id": "S01"},
    {"account": "S018", "grade": "G1", "case_id": "S02"},
    {"account": "S120", "grade": "G2", "case_id": "S01"},
]


@pytest.fixture
def db(monkeypatch):
    """假資料庫；回傳的 dict 記錄各查詢收到的參數。"""
    seen: dict[str, object] = {}

    def teacher(account):
        seen["teacher"] = account
        # MariaDB 比對帳號不分大小寫：t001 也查得到 T001。
        return TEACHERS.get(account.upper())

    def students(school):
        seen["students"] = school
        return STUDENTS

    def no_login_session(*args, **kwargs):
        raise AssertionError("核對帳號不可以建立 WebGames 的登入")

    monkeypatch.setattr(queries, "fetch_teacher_by_account", teacher)
    monkeypatch.setattr(queries, "fetch_student_accounts", students)
    monkeypatch.setattr(writes, "replace_login_session", no_login_session)
    return seen


@pytest.fixture
def api(monkeypatch, db):
    monkeypatch.setenv("ASSET_SERVICE_KEY", SECRET)
    with TestClient(main.app) as client:
        yield client


def call(client, account="T001", password=PASSWORD, key=SECRET):
    headers = {} if key is None else {"X-Asset-Service-Key": key}
    return client.post(PATH, json={"account": account, "password": password}, headers=headers)


# 金鑰


@pytest.mark.parametrize("configured", [None, "", "x" * 31])
def test_disabled_without_a_long_enough_key(monkeypatch, db, configured):
    if configured is None:
        monkeypatch.delenv("ASSET_SERVICE_KEY", raising=False)
    else:
        monkeypatch.setenv("ASSET_SERVICE_KEY", configured)
    with TestClient(main.app) as client:
        assert call(client, key=configured or "anything").status_code == 404
    assert db == {}


@pytest.mark.parametrize("key", [None, "", "wrong-" + "b" * 34, SECRET[:-1]])
def test_wrong_or_missing_key_looks_like_no_endpoint(api, db, key):
    """金鑰錯也回 404：素材平台才分得出「金鑰設定錯」和「帳號密碼錯（401）」。"""
    response = call(api, key=key)

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    assert db == {}


def test_wrong_key_does_not_count_as_a_password_failure(api):
    for _ in range(12):
        call(api, password="wrong", key="wrong-" + "b" * 34)

    assert call(api).status_code == 200


def test_key_in_query_string_is_not_accepted(api):
    response = api.post(f"{PATH}?key={SECRET}", json={"account": "T001", "password": PASSWORD})

    assert response.status_code == 404


# 帳號密碼


def test_correct_password_returns_teacher_school_and_its_student_accounts(api, db):
    response = call(api)

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert db["students"] == "KMU"
    assert response.json() == {
        "teacherAccount": "T001",
        "teacherName": "吳老師",
        "school": "KMU",
        "students": [
            {"account": "S017", "grade": "G1", "caseId": "S01"},
            {"account": "S018", "grade": "G1", "caseId": "S02"},
            {"account": "S120", "grade": "G2", "caseId": "S01"},
        ],
    }


def test_teacher_account_comes_back_as_stored(api):
    assert call(api, account=" t001 ").json()["teacherAccount"] == "T001"


@pytest.mark.parametrize("account, password", [("T001", "wrong"), ("T999", PASSWORD), ("", PASSWORD)])
def test_wrong_account_or_password_is_401_without_students(api, db, account, password):
    response = call(api, account=account, password=password)

    assert response.status_code == 401
    assert response.json() == {"detail": "帳號或密碼錯誤"}
    assert "students" not in db


def test_non_alphanumeric_account_is_not_looked_up(api, db):
    assert call(api, account="T001'--").status_code == 401
    assert "teacher" not in db


def test_failures_count_toward_the_same_lock_as_webgames_login(api):
    for _ in range(10):
        assert call(api, password="wrong").status_code == 401

    locked = call(api)
    assert locked.status_code == 429
    assert "Retry-After" in locked.headers
    # 老師在 WebGames 登入也被同一把鎖擋住。
    login = api.post("/api/auth/teacher/login", json={"account": "T001", "password": PASSWORD})
    assert login.status_code == 429


def _hold(semaphore, count):
    for _ in range(count):
        assert semaphore.acquire(blocking=False)


def _release(semaphore, count):
    for _ in range(count):
        semaphore.release()


def test_locked_teacher_gets_429_even_when_every_login_slot_is_taken(api, db, monkeypatch):
    # issue #148：已鎖定的帳號不排隊等 PBKDF2 名額。
    for _ in range(login_throttle.MAX_FAILURES):
        login_throttle.record_failure("teacher", "T001")
    _hold(login_throttle._HASHING_SLOTS, login_throttle.HASHING_SLOTS)
    _hold(login_throttle._LOGIN_SLOTS, login_throttle.MAX_CONCURRENT_LOGINS)
    try:
        response = call(api)
    finally:
        _release(login_throttle._HASHING_SLOTS, login_throttle.HASHING_SLOTS)
        _release(login_throttle._LOGIN_SLOTS, login_throttle.MAX_CONCURRENT_LOGINS)

    assert response.status_code == 429
    assert "teacher" not in db


def test_too_many_logins_in_progress_is_503_and_not_a_password_failure(api, db, caplog):
    # issue #148：同時處理中的登入已達上限時立刻回 503，不核對密碼。
    _hold(login_throttle._LOGIN_SLOTS, login_throttle.MAX_CONCURRENT_LOGINS)
    try:
        with caplog.at_level(logging.INFO, logger="asset_service.access"):
            response = call(api)
    finally:
        _release(login_throttle._LOGIN_SLOTS, login_throttle.MAX_CONCURRENT_LOGINS)

    assert response.status_code == 503
    assert "Retry-After" in response.headers
    assert "teacher" not in db
    assert login_throttle.retry_after_seconds("teacher", "T001") == 0
    assert "status=503" in caplog.text


def test_database_failure_is_a_generic_500(api, monkeypatch):
    def boom(school):
        raise pymysql.OperationalError(1045, "Access denied for user 'app_ro'@'10.0.0.1'")

    monkeypatch.setattr(queries, "fetch_student_accounts", boom)
    response = call(api)

    assert response.status_code == 500
    assert "app_ro" not in response.text


# 存取紀錄


def access_lines(caplog):
    return [r.getMessage() for r in caplog.records if r.name == asset_service.access_log.name]


def test_success_is_logged_without_password_or_key(api, caplog):
    with caplog.at_level(logging.INFO, logger=asset_service.access_log.name):
        call(api)

    [line] = access_lines(caplog)
    assert "account=T001" in line and "school=KMU" in line and "students=3" in line
    assert PASSWORD not in caplog.text and SECRET not in caplog.text


def test_failed_password_is_logged_without_the_password(api, caplog):
    with caplog.at_level(logging.INFO, logger=asset_service.access_log.name):
        call(api, password="guess-123")

    [line] = access_lines(caplog)
    assert "401" in line and "T001" in line
    assert "guess-123" not in caplog.text


def test_rejected_key_is_logged_without_either_key(api, caplog):
    attempt = "guess-" + "z" * 34
    with caplog.at_level(logging.INFO, logger=asset_service.access_log.name):
        call(api, key=attempt)

    [line] = access_lines(caplog)
    assert "金鑰錯誤" in line
    assert attempt not in caplog.text and SECRET not in caplog.text


def test_account_in_log_cannot_forge_another_line(api, caplog):
    with caplog.at_level(logging.INFO, logger=asset_service.access_log.name):
        call(api, account="T001\nfake line")

    assert all("\n" not in line for line in access_lines(caplog))
