"""雙人登入 POST /api/auth/student/pair-login（issue #138、ADR 0005 的 2026-12-19 修訂）。

兩位都核對通過才一起接手登入；任一位失敗時，兩位原本在別處的登入都不受影響。
前半不存取資料庫：查詢與寫入以 monkeypatch 換掉，密碼雜湊是真的。後半是資料庫測試。
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pymysql
import pytest
from fastapi.testclient import TestClient

import login
import login_throttle
import main
import queries
import writes
from auth import hash_password

PATH = "/api/auth/student/pair-login"
PASSWORD = "right-password"
HASH = hash_password(PASSWORD)


def _row(account: str) -> dict:
    number = int(account[1:])
    return {
        "account": account, "grade": "G1", "case_id": f"C{number:03d}", "school": "A",
        "password_hash": HASH,
    }


def body(first=("S001", PASSWORD), second=("S002", PASSWORD)) -> dict:
    return {"students": [
        {"account": first[0], "password": first[1]},
        {"account": second[0], "password": second[1]},
    ]}


@pytest.fixture
def fake_db(monkeypatch):
    """假資料庫：S 開頭加數字的帳號都存在；記錄查了哪些帳號、接手了哪些登入。"""
    seen = {"fetched": [], "replaced": []}

    def fetch(account):
        seen["fetched"].append(account)
        return _row(account.upper())

    def replace_pair(grants, expires_at):
        seen["replaced"].append(list(grants))

    def no_single_takeover(*args, **kwargs):
        raise AssertionError("雙人登入不可以一位一位接手")

    monkeypatch.setattr(queries, "fetch_student_by_account", fetch)
    monkeypatch.setattr(writes, "replace_student_login_sessions", replace_pair, raising=False)
    monkeypatch.setattr(writes, "replace_login_session", no_single_takeover)
    return seen


@pytest.fixture
def api(fake_db):
    with TestClient(main.app) as client:
        yield client


def test_both_correct_takes_over_both_in_one_call(api, fake_db):
    response = api.post(PATH, json=body())

    assert response.status_code == 200
    first, second = response.json()["students"]
    assert (first["studentKey"], second["studentKey"]) == ("G1_C001", "G1_C002")
    assert first["token"] and second["token"] and first["token"] != second["token"]
    assert first["expiresIn"] == second["expiresIn"] > 0
    # 一次呼叫、兩位一起：(token, grade, case_id, school, password_hash)。
    [grants] = fake_db["replaced"]
    assert grants == [
        (first["token"], "G1", "C001", "A", HASH),
        (second["token"], "G1", "C002", "A", HASH),
    ]


def test_second_wrong_password_takes_over_nobody(api, fake_db):
    response = api.post(PATH, json=body(second=("S002", "wrong")))

    assert response.status_code == 401
    assert response.json() == {"detail": "帳號或密碼錯誤", "player": 2}
    assert fake_db["replaced"] == []


def test_first_wrong_password_stops_before_checking_the_second(api, fake_db):
    response = api.post(PATH, json=body(first=("S001", "wrong")))

    assert response.status_code == 401
    assert response.json()["player"] == 1
    assert fake_db["fetched"] == ["S001"]
    assert fake_db["replaced"] == []
    # 第二位沒有核對，不算一次失敗。
    assert login_throttle._failures.get(login_throttle._key("student", "S002")) is None


def test_wrong_password_counts_toward_that_students_lock(api):
    for _ in range(login_throttle.MAX_FAILURES):
        assert api.post(PATH, json=body(second=("S002", "wrong"))).status_code == 401

    # 學生 2 被鎖：雙人和單人登入都回 429。
    locked = api.post(PATH, json=body())
    assert locked.status_code == 429
    assert locked.json()["player"] == 2
    assert int(locked.headers["Retry-After"]) > 0
    assert "請找老師解除鎖定" in locked.json()["detail"]
    single = api.post("/api/auth/student/login", json={"account": "S002", "password": PASSWORD})
    assert single.status_code == 429


def test_busy_server_is_503_with_the_player(api, fake_db):
    for _ in range(login_throttle.MAX_CONCURRENT_LOGINS):
        assert login_throttle._LOGIN_SLOTS.acquire(blocking=False)
    try:
        response = api.post(PATH, json=body())
    finally:
        for _ in range(login_throttle.MAX_CONCURRENT_LOGINS):
            login_throttle._LOGIN_SLOTS.release()

    assert response.status_code == 503
    assert response.json()["player"] == 1
    assert "Retry-After" in response.headers
    assert fake_db["replaced"] == []


def test_database_failure_on_takeover_is_a_generic_500(api, monkeypatch):
    def boom(grants, expires_at):
        raise pymysql.OperationalError(1045, "Access denied for user 'game_writer'@'10.0.0.1'")

    monkeypatch.setattr(writes, "replace_student_login_sessions", boom, raising=False)

    response = api.post(PATH, json=body())

    assert response.status_code == 500
    assert "game_writer" not in response.text


@pytest.mark.parametrize("second", ["S001", "s001", " S001 "])
def test_same_account_twice_is_400_without_checking_passwords(api, fake_db, second):
    response = api.post(PATH, json=body(second=(second, PASSWORD)))

    assert response.status_code == 400
    assert response.json() == {"detail": "兩位學生要使用不同的帳號"}
    assert fake_db["fetched"] == []


def test_students_from_two_schools_cannot_log_in_as_a_pair(api, fake_db, monkeypatch):
    """雙人局兩位要同一個場域（#196）：密碼都對也不接手，訊息不指名是哪一位。"""
    monkeypatch.setattr(queries, "fetch_student_by_account", lambda account: {
        **_row(account.upper()), "school": "B" if account.upper() == "S002" else "A",
    })

    response = api.post(PATH, json=body())

    assert response.status_code == 400
    assert response.json() == {"detail": "兩位學生要是同一個場域"}
    assert fake_db["replaced"] == []


@pytest.mark.parametrize("count", [0, 1, 3])
def test_needs_exactly_two_students(api, fake_db, count):
    students = [{"account": f"S00{i + 1}", "password": PASSWORD} for i in range(count)]

    response = api.post(PATH, json={"students": students})

    assert response.status_code == 422
    assert fake_db["fetched"] == []


# 不能鎖死：兩位各自進出 login_throttle.attempt()（帳號鎖不可重入、PBKDF2 名額有限）。


def _accounts_sharing_one_lock() -> tuple[str, str]:
    """找兩個帳號，它們在這個 process 裡分到同一把帳號鎖。"""
    by_lock: dict[int, str] = {}
    for number in range(1, 10_000):
        account = f"S{number:03d}"
        lock = hash(login_throttle._key("student", account)) % len(login_throttle._ATTEMPT_LOCKS)
        if lock in by_lock:
            return by_lock[lock], account
        by_lock[lock] = account
    raise AssertionError("找不到分到同一把鎖的兩個帳號")


def test_two_accounts_sharing_one_attempt_lock_still_log_in(api, fake_db):
    """兩個帳號分到同一把帳號鎖：若把兩次 attempt() 包在一起，第二次會等不到鎖（逾時 503）。"""
    first, second = _accounts_sharing_one_lock()
    started = time.monotonic()

    response = api.post(PATH, json=body(first=(first, PASSWORD), second=(second, PASSWORD)))

    assert response.status_code == 200
    assert time.monotonic() - started < login_throttle.QUEUE_TIMEOUT_SECONDS
    assert len(fake_db["replaced"]) == 1


def test_many_pairs_at_once_all_log_in(api, fake_db, monkeypatch):
    """比 PBKDF2 名額多的幾對同時登入：若每對拿著一個名額再等第二個，會全部卡住（逾時 503）。"""
    hashing_now = 0
    peak = 0
    counter_lock = threading.Lock()
    real_verify = login.verify_password

    def slow_verify(password, stored):
        nonlocal hashing_now, peak
        with counter_lock:
            hashing_now += 1
            peak = max(peak, hashing_now)
        time.sleep(0.1)
        with counter_lock:
            hashing_now -= 1
        return real_verify(password, stored)

    monkeypatch.setattr(login, "verify_password", slow_verify)
    pairs = login_throttle.HASHING_SLOTS * 2

    def log_in(i):
        return api.post(PATH, json=body(
            first=(f"S{100 + 2 * i}", PASSWORD), second=(f"S{101 + 2 * i}", PASSWORD),
        )).status_code

    with ThreadPoolExecutor(max_workers=pairs) as pool:
        statuses = list(pool.map(log_in, range(pairs)))

    assert statuses == [200] * pairs
    assert len(fake_db["replaced"]) == pairs
    assert peak <= login_throttle.HASHING_SLOTS


# 資料庫：真的接手、真的交易。


def _seed_two_students(db) -> None:
    db.insert_student("G1", "S01", "A", password="pw-1", account="S001")
    db.insert_student("G1", "S02", "A", password="pw-2", account="S002")


def _log_in_elsewhere(client, account: str, password: str) -> dict:
    """另一台電腦的單人登入，並拿一個遊戲鎖。回傳 {headers, lockId}。"""
    response = client.post("/api/auth/student/login", json={"account": account, "password": password})
    assert response.status_code == 200
    headers = {"Authorization": f"Bearer {response.json()['token']}"}
    lock = client.post("/api/game-lock/acquire", json={"gameId": "DAT"}, headers=headers)
    assert lock.status_code == 200
    return {"headers": headers, "lockId": lock.json()["lockId"]}


def _still_logged_in(client, elsewhere: dict) -> bool:
    me = client.get("/api/auth/me", headers=elsewhere["headers"])
    beat = client.post(
        "/api/game-lock/heartbeat",
        json={"gameId": "DAT", "lockId": elsewhere["lockId"]},
        headers=elsewhere["headers"],
    )
    return me.status_code == 200 and beat.status_code == 204


@pytest.mark.parametrize("wrong_player", [1, 2])
def test_failed_pair_login_leaves_both_existing_logins_alone(client, db, wrong_player):
    """issue #138：任一位密碼錯，兩位在別處的登入和遊戲鎖都還在。"""
    _seed_two_students(db)
    first = _log_in_elsewhere(client, "S001", "pw-1")
    second = _log_in_elsewhere(client, "S002", "pw-2")

    response = client.post(PATH, json=body(
        first=("S001", "wrong" if wrong_player == 1 else "pw-1"),
        second=("S002", "wrong" if wrong_player == 2 else "pw-2"),
    ))

    assert response.status_code == 401
    assert response.json()["player"] == wrong_player
    assert _still_logged_in(client, first)
    assert _still_logged_in(client, second)
    assert len(db.query("SELECT token FROM login_session")) == 2


def test_pair_login_takes_over_both_students(client, db):
    _seed_two_students(db)
    first = _log_in_elsewhere(client, "S001", "pw-1")
    second = _log_in_elsewhere(client, "S002", "pw-2")

    response = client.post(PATH, json=body(first=("S001", "pw-1"), second=("S002", "pw-2")))

    assert response.status_code == 200
    new_first, new_second = response.json()["students"]
    assert (new_first["studentKey"], new_second["studentKey"]) == ("G1_S01", "G1_S02")
    assert not _still_logged_in(client, first)
    assert not _still_logged_in(client, second)
    for student in (new_first, new_second):
        headers = {"Authorization": f"Bearer {student['token']}"}
        me = client.get("/api/auth/me", headers=headers)
        assert me.status_code == 200
        assert me.json()["studentKey"] == student["studentKey"]
        # 舊電腦的遊戲鎖已清掉，新登入可以直接進遊戲。
        assert client.post(
            "/api/game-lock/acquire", json={"gameId": "DAT"}, headers=headers
        ).status_code == 200
    rows = db.query("SELECT case_id FROM login_session ORDER BY case_id")
    assert [row["case_id"] for row in rows] == ["S01", "S02"]


def test_takeover_failing_on_the_second_student_rolls_back_the_first(client, db, monkeypatch):
    """兩位的接手在同一個交易：第二位寫入失敗時，第一位原本的登入也不能被刪掉。"""
    _seed_two_students(db)
    first = _log_in_elsewhere(client, "S001", "pw-1")
    second = _log_in_elsewhere(client, "S002", "pw-2")
    real_take_over = writes._take_over
    calls = []

    def fail_on_second(cursor, *args, **kwargs):
        calls.append(kwargs.get("case_id"))
        if len(calls) == 2:
            raise pymysql.OperationalError(2013, "Lost connection to MySQL server during query")
        return real_take_over(cursor, *args, **kwargs)

    monkeypatch.setattr(writes, "_take_over", fail_on_second)

    response = client.post(PATH, json=body(first=("S001", "pw-1"), second=("S002", "pw-2")))

    assert response.status_code == 500
    assert response.json() == {"detail": "資料庫查詢失敗"}
    assert calls == ["S01", "S02"]
    assert _still_logged_in(client, first)
    assert _still_logged_in(client, second)
