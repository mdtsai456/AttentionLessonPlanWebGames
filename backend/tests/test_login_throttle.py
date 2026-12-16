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
