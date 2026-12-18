"""登入失敗次數限制：同一帳號 15 分鐘內錯 10 次就暫停登入，不再跑 PBKDF2。"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import login_throttle
import main
import queries
from auth import hash_password
from routers import auth as auth_router


def test_locks_after_max_failures_and_unlocks_after_window():
    for i in range(login_throttle.MAX_FAILURES - 1):
        login_throttle.record_failure("student", "S001", now=100.0 + i)
    assert login_throttle.retry_after_seconds("student", "S001", now=120.0) == 0

    login_throttle.record_failure("student", "S001", now=120.0)
    wait = login_throttle.retry_after_seconds("student", "S001", now=120.0)
    assert 0 < wait <= login_throttle.WINDOW_SECONDS

    # 最早一次失敗滑出視窗後就解鎖。
    later = 100.0 + login_throttle.WINDOW_SECONDS + 0.5
    assert login_throttle.retry_after_seconds("student", "S001", now=later) == 0


def test_accounts_and_roles_are_counted_separately_case_insensitive():
    for i in range(login_throttle.MAX_FAILURES):
        login_throttle.record_failure("teacher", " t001 ", now=float(i))
    assert login_throttle.retry_after_seconds("teacher", "T001", now=10.0) > 0
    assert login_throttle.retry_after_seconds("student", "T001", now=10.0) == 0
    assert login_throttle.retry_after_seconds("teacher", "T002", now=10.0) == 0


def test_success_clears_failures():
    for i in range(login_throttle.MAX_FAILURES - 1):
        login_throttle.record_failure("student", "S001", now=float(i))
    login_throttle.record_success("student", "S001")
    login_throttle.record_failure("student", "S001", now=20.0)
    assert login_throttle.retry_after_seconds("student", "S001", now=20.0) == 0


@pytest.mark.parametrize(
    ("path", "fetch_name"),
    [
        ("/api/auth/teacher/login", "fetch_teacher_by_account"),
        ("/api/auth/student/login", "fetch_student_by_account"),
    ],
)
def test_login_endpoint_returns_429_without_hashing_once_locked(monkeypatch, path, fetch_name):
    stored = hash_password("right-password")
    row = {
        "teacher_id": 1, "name": "王老師", "school": "A",
        "grade": "G1", "case_id": "S01", "password_hash": stored,
    }
    fetched = []

    def fake_fetch(account):
        fetched.append(account)
        return row

    monkeypatch.setattr(queries, fetch_name, fake_fetch)

    with TestClient(main.app) as client:
        for _ in range(login_throttle.MAX_FAILURES):
            response = client.post(path, json={"account": "X001", "password": "wrong"})
            assert response.status_code == 401

        hashed = []
        monkeypatch.setattr(
            auth_router, "verify_password", lambda *a: hashed.append(a) or True
        )
        fetched.clear()
        # 鎖定期間連正確密碼也要等，且不查資料庫、不跑 PBKDF2。
        response = client.post(path, json={"account": "x001", "password": "right-password"})

    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0
    assert "分鐘後再試" in response.json()["detail"]
    assert fetched == []
    assert hashed == []


LOGIN_ROUTES = [
    ("/api/auth/teacher/login", "fetch_teacher_by_account"),
    ("/api/auth/student/login", "fetch_student_by_account"),
]


@pytest.mark.parametrize(("path", "fetch_name"), LOGIN_ROUTES)
@pytest.mark.parametrize("account", ["Ś001", "S001\x01", "S\x7f001", "S 001", "S001_"])
def test_lookalike_account_never_reaches_database(monkeypatch, path, fetch_name, account):
    # 資料庫比對不分重音，也會忽略控制字元：Ś001、S001\x01 都會對到 S001；
    # 不擋的話每種寫法各有一輪猜密碼的額度。
    fetched = []
    monkeypatch.setattr(queries, fetch_name, lambda account: fetched.append(account))

    with TestClient(main.app) as client:
        response = client.post(path, json={"account": account, "password": "whatever"})

    assert response.status_code == 401
    assert fetched == []


@pytest.mark.parametrize(("path", "fetch_name"), LOGIN_ROUTES)
@pytest.mark.parametrize("field", ["account", "password"])
def test_oversized_login_field_is_rejected_before_lookup(monkeypatch, path, fetch_name, field):
    fetched = []
    monkeypatch.setattr(queries, fetch_name, lambda account: fetched.append(account))
    body = {"account": "S001", "password": "pw", field: "x" * 5000}

    with TestClient(main.app) as client:
        response = client.post(path, json=body)

    assert response.status_code == 422
    assert fetched == []


@pytest.mark.parametrize(
    ("path", "fetch_name"),
    [
        ("/api/auth/teacher/login", "fetch_teacher_by_account"),
        ("/api/auth/student/login", "fetch_student_by_account"),
    ],
)
def test_concurrent_wrong_passwords_cannot_exceed_the_failure_limit(monkeypatch, path, fetch_name):
    """同時送出的錯誤密碼不能全部先通過鎖定檢查：真正驗證密碼的次數不超過 MAX_FAILURES。"""
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor

    login_throttle.reset()
    row = {
        "teacher_id": 1, "name": "王老師", "school": "A",
        "grade": "G1", "case_id": "S01", "password_hash": hash_password("right-password"),
    }
    monkeypatch.setattr(queries, fetch_name, lambda account: row)
    verified = []
    counter_lock = threading.Lock()

    def slow_verify(password, stored):
        # 放慢驗證，讓沒有被序列化的請求有時間全部擠過鎖定檢查。
        time.sleep(0.02)
        with counter_lock:
            verified.append(password)
        return False

    monkeypatch.setattr(auth_router, "verify_password", slow_verify)
    attempts = login_throttle.MAX_FAILURES * 3

    with TestClient(main.app) as client:
        with ThreadPoolExecutor(max_workers=attempts) as pool:
            statuses = list(pool.map(
                lambda _: client.post(path, json={"account": "X777", "password": "wrong"}).status_code,
                range(attempts),
            ))

    assert len(verified) == login_throttle.MAX_FAILURES
    assert statuses.count(401) == login_throttle.MAX_FAILURES
    assert statuses.count(429) == attempts - login_throttle.MAX_FAILURES
    login_throttle.reset()
