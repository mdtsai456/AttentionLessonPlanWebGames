"""老師解除自己場域學生的登入鎖定。

學生帳號是連號，任何人故意輸錯 10 次就能把別人鎖住。裝置是隨機發的、教室共用一個
對外 IP，分不出本人，所以交給在場的老師解除。
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import login_throttle
import main
import queries
from auth import hash_password
from routers import directory

SCHOOL = "測試場域"
ACCOUNTS = {("G1", "S01", SCHOOL): "S001", ("G1", "S01", "其他場域"): "S007"}
PASSWORD = "right-password"


@pytest.fixture
def api(monkeypatch):
    future = datetime.now(timezone.utc) + timedelta(hours=1)
    logins = {
        "teacher": dict(subject_type="teacher", teacher_id=1, expires_at=future),
        "student": dict(
            subject_type="student", grade="G1", case_id="S01", school=SCHOOL, expires_at=future
        ),
    }
    monkeypatch.setattr(queries, "fetch_login_session", logins.get)
    monkeypatch.setattr(
        queries, "fetch_teacher", lambda _: dict(teacher_id=1, name="老師", school=SCHOOL)
    )
    monkeypatch.setattr(
        queries, "fetch_student_account", lambda grade, case_id, school: ACCOUNTS.get((grade, case_id, school))
    )
    students = {
        account: dict(grade=key[0], case_id=key[1], school=key[2], password_hash=hash_password(PASSWORD))
        for key, account in ACCOUNTS.items()
    }
    monkeypatch.setattr(queries, "fetch_student_by_account", students.get)
    with TestClient(main.app) as client:
        yield client


def lock(account: str) -> None:
    for _ in range(login_throttle.MAX_FAILURES):
        login_throttle.record_failure("student", account)


def unlock(client, student_key="G1_S01", token="teacher"):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return client.post(f"/api/me/students/{student_key}/unlock-login", headers=headers)


def test_unlock_reports_whether_account_was_locked():
    lock("S001")

    assert login_throttle.unlock("student", "s001 ") is True
    assert login_throttle.retry_after_seconds("student", "S001") == 0
    assert login_throttle.unlock("student", "S001") is False


def test_unlock_below_the_limit_clears_failures_but_reports_not_locked():
    for _ in range(login_throttle.MAX_FAILURES - 1):
        login_throttle.record_failure("student", "S001")

    assert login_throttle.unlock("student", "S001") is False
    login_throttle.record_failure("student", "S001")
    assert login_throttle.retry_after_seconds("student", "S001") == 0


def test_teacher_unlocks_locked_student_who_can_then_log_in(api, monkeypatch):
    monkeypatch.setattr("writes.replace_login_session", lambda *args, **kwargs: None)
    lock("S001")
    login = {"account": "S001", "password": PASSWORD}
    assert api.post("/api/auth/student/login", json=login).status_code == 429

    response = unlock(api)

    assert response.status_code == 200
    assert response.json() == {"wasLocked": True}
    assert api.post("/api/auth/student/login", json=login).status_code == 200


def test_unlocking_a_student_who_is_not_locked_is_ok(api):
    response = unlock(api)

    assert response.status_code == 200
    assert response.json() == {"wasLocked": False}


def test_teacher_cannot_unlock_student_of_another_school(api):
    """場域只取自老師的 token。別的場域同編號的學生（S007）不受影響。"""
    lock("S007")

    assert unlock(api).json() == {"wasLocked": False}
    assert login_throttle.retry_after_seconds("student", "S007") > 0


def test_unknown_student_is_404(api):
    assert unlock(api, "G9_S99").status_code == 404


def test_malformed_student_key_is_400(api):
    assert unlock(api, "S01").status_code == 400


@pytest.mark.parametrize("token,status", [(None, 401), ("fake", 401), ("student", 403)])
def test_only_a_logged_in_teacher_may_unlock(api, token, status):
    lock("S001")

    assert unlock(api, token=token).status_code == status
    assert login_throttle.retry_after_seconds("student", "S001") > 0


def test_unlock_does_not_touch_the_teacher_account_counter(api):
    for _ in range(login_throttle.MAX_FAILURES):
        login_throttle.record_failure("teacher", "S001")

    unlock(api)

    assert login_throttle.retry_after_seconds("teacher", "S001") > 0


def test_unlock_is_logged_with_teacher_and_student(api, caplog):
    lock("S001")
    with caplog.at_level(logging.INFO, logger=directory.unlock_log.name):
        unlock(api)

    lines = [r.getMessage() for r in caplog.records if r.name == directory.unlock_log.name]
    assert len(lines) == 1
    assert "teacher_id=1" in lines[0] and "account=S001" in lines[0]
    assert "student=G1_S01" in lines[0] and "was_locked=True" in lines[0]


def test_locked_student_is_told_to_ask_the_teacher(api):
    lock("S001")

    response = api.post("/api/auth/student/login", json={"account": "S001", "password": "x"})

    assert response.status_code == 429
    assert response.json()["detail"] == "密碼錯誤次數太多，請找老師解除鎖定，或 15 分鐘後再試"


def test_locked_teacher_is_only_told_to_wait(api):
    for _ in range(login_throttle.MAX_FAILURES):
        login_throttle.record_failure("teacher", "T001")

    response = api.post("/api/auth/teacher/login", json={"account": "T001", "password": "x"})

    assert response.status_code == 429
    assert response.json()["detail"] == "密碼錯誤次數太多，請 15 分鐘後再試"
