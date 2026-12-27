"""同時寫入的競態（#192），用真的資料庫跑。

兩筆請求在寫入之前會合（race_helpers.meet_before），或把另一筆寫入插在交易的兩句之間
（race_helpers.interleave_after_first），交錯的時機固定，每次都重現得出來：
- 登入接手：同一帳號同時登入兩次、兩位學生同時登入、雙人登入和單人登入撞到同一位學生；
  接手查完舊登入之後，舊分頁的心跳剛好寫入（#239）。
- 登入核對完密碼、還沒建立登入時，管理者剛好重設密碼；以及反過來，重設到一半時有人登入。
- 每天每款遊戲的場次上限：差一場就滿時，兩場新的同時送來。
- 第 6 關逾時重送：兩筆同樣的成績同時要更新已存的第 3 關。
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi import HTTPException

import manage_passwords
import writes
from auth import SESSION_IDLE_TIMEOUT, SESSION_MAX_LIFETIME, token_digest
from db import get_admin_connection
from deps import Identity
from models import LoginRequest, SessionAcceptResponse, StudentPairLoginRequest, UnityGameDataRequest
from race_helpers import interleave_after_first, meet_before, run_together
from routers import auth as auth_router
from routers import sessions
from ticket_helpers import with_ticket

PASSWORD = "right-password"


def inserting_login(sql: str) -> bool:
    """登入接手處理完同一帳號原本的登入、要新增這次的登入。"""
    return sql.lstrip().startswith("INSERT INTO login_session")


def student_login(account: str):
    return lambda: auth_router.student_login(LoginRequest(account=account, password=PASSWORD))


def login_tokens(db, grade: str, case_id: str, school: str) -> list[str]:
    rows = db.query(
        "SELECT token FROM login_session WHERE grade = %s AND case_id = %s AND school = %s",
        [grade, case_id, school],
    )
    return [row["token"] for row in rows]


def assert_no_errors(results: list) -> None:
    errors = [result for result in results if isinstance(result, Exception)]
    assert errors == [], errors


def test_same_student_logging_in_twice_at_once_keeps_exactly_one_login(db):
    """兩邊都核對通過後同時接手：不能死鎖成 500，最後只留一個有效的登入。"""
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")

    with meet_before(inserting_login):
        results = run_together(student_login("S001"), student_login("S001"))

    assert_no_errors(results)
    tokens = login_tokens(db, "G1", "S01", "A")
    assert len(tokens) == 1
    assert tokens[0] in {token_digest(result.token) for result in results}


def test_same_teacher_logging_in_twice_at_once_keeps_exactly_one_login(db):
    db.insert_school("A")
    teacher_id = db.insert_teacher("吳老師", "A", password=PASSWORD, account="T001")
    login = lambda: auth_router.teacher_login(LoginRequest(account="T001", password=PASSWORD))  # noqa: E731

    with meet_before(inserting_login):
        results = run_together(login, login)

    assert_no_errors(results)
    rows = db.query("SELECT token FROM login_session WHERE teacher_id = %s", [teacher_id])
    assert len(rows) == 1
    assert rows[0]["token"] in {token_digest(result.token) for result in results}


def test_two_students_logging_in_at_once_both_get_in(db):
    """不同帳號也會撞：login_session 的索引上，兩邊刪舊登入時鎖住的間隙會互相擋住新增。"""
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    db.insert_student("G1", "S02", "A", password=PASSWORD, account="S002")

    with meet_before(inserting_login):
        results = run_together(student_login("S001"), student_login("S002"))

    assert_no_errors(results)
    assert len(login_tokens(db, "G1", "S01", "A")) == 1
    assert len(login_tokens(db, "G1", "S02", "A")) == 1


@pytest.mark.parametrize("single_account", ["S001", "S002"])
@pytest.mark.parametrize("pair_accounts", [("S001", "S002"), ("S002", "S001")])
def test_pair_login_and_single_login_of_the_same_student_at_once(db, pair_accounts, single_account):
    """雙人登入和單人登入撞到同一位學生：不死鎖，每位學生最後都只留一個登入。

    單人登入的是雙人裡後鎖的那一位（S002）時，雙人登入要等它 commit 才查得到它的登入並刪掉。
    雙人登入鎖兩位學生的順序固定，跟哪位是學生 1 無關。
    """
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    db.insert_student("G1", "S02", "A", password=PASSWORD, account="S002")
    pair = StudentPairLoginRequest(students=[
        LoginRequest(account=account, password=PASSWORD) for account in pair_accounts
    ])

    with meet_before(inserting_login):
        results = run_together(student_login(single_account), lambda: auth_router.student_pair_login(pair))

    assert_no_errors(results)
    assert len(login_tokens(db, "G1", "S01", "A")) == 1
    assert len(login_tokens(db, "G1", "S02", "A")) == 1


# 登入核對密碼要跑一次 PBKDF2，和建立登入不在同一個交易。管理者剛好在這之間重設密碼的話，
# 用舊密碼的這次登入不能成立，否則會留到 8 小時上限。


def reading_password(sql: str) -> bool:
    """登入用帳號查出要核對的密碼雜湊。"""
    return "password_hash" in sql and "WHERE account = %s" in sql


def reset_student_password(grade: str, case_id: str, school: str) -> str | None:
    with get_admin_connection() as connection:
        return manage_passwords.set_student_password(connection, school, f"{grade}_{case_id}", "new-password")


def test_student_login_with_the_old_password_fails_if_it_was_reset_in_between(db):
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")

    with interleave_after_first(reading_password, lambda: reset_student_password("G1", "S01", "A")) as interleaved:
        with pytest.raises(HTTPException) as raised:
            student_login("S001")()

    assert interleaved == ["S001"]
    assert (raised.value.status_code, raised.value.detail) == (401, "帳號或密碼錯誤")
    assert login_tokens(db, "G1", "S01", "A") == []


def test_teacher_login_with_the_old_password_fails_if_it_was_reset_in_between(db):
    db.insert_school("A")
    teacher_id = db.insert_teacher("吳老師", "A", password=PASSWORD, account="T001")

    def reset():
        with get_admin_connection() as connection:
            return manage_passwords.set_teacher_password(connection, "A", "吳老師", "new-password")

    with interleave_after_first(reading_password, reset) as interleaved:
        with pytest.raises(HTTPException) as raised:
            auth_router.teacher_login(LoginRequest(account="T001", password=PASSWORD))

    assert interleaved == ["T001"]
    assert raised.value.status_code == 401
    assert not db.query("SELECT token FROM login_session WHERE teacher_id = %s", [teacher_id])


def test_pair_login_fails_for_both_if_one_password_was_reset_in_between(db):
    """第二位的密碼被重設：兩位都不接手，第一位原本的登入還在，回應指出是第 2 位。"""
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    db.insert_student("G1", "S02", "A", password=PASSWORD, account="S002")
    first_old = student_login("S001")()
    pair = StudentPairLoginRequest(students=[
        LoginRequest(account=account, password=PASSWORD) for account in ("S001", "S002")
    ])

    def reading_second_password(sql: str) -> bool:
        if not reading_password(sql):
            return False
        reads.append(sql)
        return len(reads) == 2

    reads: list[str] = []
    with interleave_after_first(reading_second_password, lambda: reset_student_password("G1", "S02", "A")) as interleaved:
        response = auth_router.student_pair_login(pair)

    assert interleaved == ["S002"]
    assert response.status_code == 401
    assert json.loads(response.body) == {"detail": "帳號或密碼錯誤", "player": 2}
    assert login_tokens(db, "G1", "S01", "A") == [token_digest(first_old.token)]
    assert login_tokens(db, "G1", "S02", "A") == []


def test_password_reset_survives_a_login_in_between(db):
    """重設查完帳號之後剛好有人用舊密碼登入：重設不能失敗，舊密碼的登入也不能留著。"""
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    results: list = []

    def log_in_meanwhile() -> threading.Thread:
        thread = threading.Thread(target=lambda: results.extend(run_together(student_login("S001"))))
        thread.start()
        # 重設鎖住帳號時，這次登入要等重設做完：最多等 2 秒就讓重設往下走。
        thread.join(timeout=2)
        return thread

    def reset_reads_account(sql: str) -> bool:
        return sql.lstrip().startswith("SELECT student_id, account FROM student")

    with interleave_after_first(reset_reads_account, log_in_meanwhile) as interleaved:
        assert reset_student_password("G1", "S01", "A") == "S001"
    interleaved[0].join()

    assert len(results) == 1
    assert login_tokens(db, "G1", "S01", "A") == []


# 登入接手查完舊登入之後，舊分頁的心跳剛好寫入（#239）。
# 接手先鎖帳號列，再用一般 SELECT 查舊登入（建立讀取快照），之後才依主鍵刪舊登入、清遊戲鎖。
# 心跳在這之間 commit 的話，MariaDB 的 innodb_snapshot_isolation 讓刪除拿到 1020，新登入以前會回 500。


def reading_old_logins(sql: str) -> bool:
    """登入接手鎖住帳號之後，查同一帳號原本的登入。"""
    return sql.lstrip().startswith("SELECT token FROM login_session")


def login_heartbeat(token: str):
    """舊分頁的 /api/auth/heartbeat。晚幾分鐘送，到期時間才真的會變（值沒變的 UPDATE 不算改過那一列）。"""
    later = datetime.now(timezone.utc) + timedelta(minutes=5)
    return lambda: writes.extend_login_session(token, later, SESSION_IDLE_TIMEOUT, SESSION_MAX_LIFETIME)


def test_student_takeover_survives_the_old_tab_heartbeat_in_between(db):
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    old = student_login("S001")()

    with interleave_after_first(reading_old_logins, login_heartbeat(old.token)) as interleaved:
        new = student_login("S001")()

    assert interleaved[0] is not None  # 心跳真的在兩句之間延長了舊登入
    assert login_tokens(db, "G1", "S01", "A") == [token_digest(new.token)]


def test_teacher_takeover_survives_the_old_tab_heartbeat_in_between(db):
    db.insert_school("A")
    teacher_id = db.insert_teacher("吳老師", "A", password=PASSWORD, account="T001")
    login = lambda: auth_router.teacher_login(LoginRequest(account="T001", password=PASSWORD))  # noqa: E731
    old = login()

    with interleave_after_first(reading_old_logins, login_heartbeat(old.token)) as interleaved:
        new = login()

    assert interleaved[0] is not None
    rows = db.query("SELECT token FROM login_session WHERE teacher_id = %s", [teacher_id])
    assert [row["token"] for row in rows] == [token_digest(new.token)]


def test_pair_takeover_survives_the_second_students_old_heartbeat_in_between(db):
    """心跳插在查第一位的舊登入之後：快照從那裡開始，第二位的刪除一樣會撞到。"""
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    db.insert_student("G1", "S02", "A", password=PASSWORD, account="S002")
    student_login("S001")()
    second_old = student_login("S002")()
    pair = StudentPairLoginRequest(students=[
        LoginRequest(account=account, password=PASSWORD) for account in ("S001", "S002")
    ])

    with interleave_after_first(reading_old_logins, login_heartbeat(second_old.token)) as interleaved:
        new = auth_router.student_pair_login(pair)

    assert interleaved[0] is not None
    assert login_tokens(db, "G1", "S01", "A") == [token_digest(new.students[0].token)]
    assert login_tokens(db, "G1", "S02", "A") == [token_digest(new.students[1].token)]


def test_takeover_survives_the_old_tab_game_lock_heartbeat_in_between(db):
    """清遊戲鎖的 DELETE 也一樣：舊分頁還在玩，遊戲鎖的心跳剛好寫入。"""
    db.insert_student("G1", "S01", "A", password=PASSWORD, account="S001")
    student_login("S001")()
    now = datetime.now(timezone.utc)
    assert writes.acquire_game_lock("G1", "S01", "A", "DAT", "old-tab", now, now - timedelta(minutes=1))
    game_heartbeat = lambda: writes.heartbeat_game_lock(  # noqa: E731
        "G1", "S01", "A", "DAT", "old-tab", now + timedelta(seconds=30)
    )

    with interleave_after_first(reading_old_logins, game_heartbeat) as interleaved:
        new = student_login("S001")()

    assert interleaved == [True]
    assert login_tokens(db, "G1", "S01", "A") == [token_digest(new.token)]
    assert db.query("SELECT COUNT(*) AS n FROM game_lock") == [{"n": 0}]


# 每天每款遊戲的場次上限


def inserting_play(sql: str) -> bool:
    """算過這一天這款遊戲已有幾場、要新增這一場。"""
    return sql.lstrip().startswith("INSERT INTO assessment_result")


def new_play() -> UnityGameDataRequest:
    payload = {
        "lessonId": "lesson25_DCCS",
        "data": {
            "grade": "G1",
            "caseId": "S03",
            "school": "測試場域",
            "currentDay": 1,
            "submissionId": str(uuid4()),
            "startTime": 1782877200000,
            "endTime": 1782877560000,
            "stats": [
                {"apiname": "DCCS_correct", "value": 10},
                {"apiname": "DCCS_wrong", "value": 2},
                {"apiname": "DCCS_accuracy", "value": 0.83},
                {"apiname": "DCCS_duration", "value": 360000},
                {"apiname": "DCCS_stage", "value": 6},
            ],
        },
    }
    return UnityGameDataRequest.model_validate(with_ticket(payload))


def submit(play: UnityGameDataRequest):
    student = Identity(subject_type="student", grade="G1", case_id="S03", school="測試場域")
    return lambda: sessions.create_session(play, student, x_partner_authorization=None)


def day_one_sessions(db) -> int:
    rows = db.query(
        "SELECT COUNT(*) AS n FROM assessment_result "
        "WHERE grade = 'G1' AND case_id = 'S03' AND current_day = 1 AND game_type = 'DCCS'"
    )
    return rows[0]["n"]


@pytest.fixture
def one_play_left(db):
    """這位學生第 1 天的賽道攔截只差一場就到上限。"""
    db.insert_student("G1", "S03", "測試場域")
    for _ in range(sessions.MAX_SESSIONS_PER_DAY_GAME - 1):
        db.insert_session("G1", "S03", "測試場域", str(uuid4()), game_type="DCCS", current_day=1)
    return db


def test_two_new_plays_at_once_cannot_pass_the_daily_limit(one_play_left):
    with meet_before(inserting_play):
        results = run_together(submit(new_play()), submit(new_play()))

    accepted = [result for result in results if isinstance(result, SessionAcceptResponse)]
    rejected = [result for result in results if isinstance(result, HTTPException)]
    assert len(accepted) == 1, results
    assert [exc.status_code for exc in rejected] == [409]
    assert day_one_sessions(one_play_left) == sessions.MAX_SESSIONS_PER_DAY_GAME


# 第 6 關逾時重送


def test_same_final_result_sent_twice_at_once_updates_the_stored_half(db, monkeypatch):
    """第一筆撞過主鍵、正要更新已存的第 3 關時，重送的那筆剛算過場次、還沒 INSERT。

    更新要等重送的那筆放開學生列；插得進去的話，重送的 INSERT 會拿到 1020 而回 500。
    """
    db.insert_student("G1", "S03", "測試場域")
    final = new_play()
    half = final.model_copy(deep=True)
    half.data.endTime -= 180_000  # 結束時間要不同：值都沒變的 UPDATE 不算改過那一列，撞不到 1020
    for stat in half.data.stats:
        if stat.apiname == "DCCS_stage":
            stat.value = 3
    submit(half)()

    counted, upgraded = threading.Event(), threading.Event()
    retried: list = []
    retry = threading.Thread(target=lambda: retried.extend(run_together(submit(final))))
    upgrade = writes.upgrade_session_stats

    def upgrade_while_the_retry_is_counting(**fields):
        monkeypatch.setattr(writes, "upgrade_session_stats", upgrade)  # 只攔第一筆
        with interleave_after_first(counting_plays, pause_the_retry):
            retry.start()
            assert counted.wait(timeout=5)
            result = upgrade(**fields)
            upgraded.set()
            retry.join()
        return result

    def counting_plays(sql: str) -> bool:
        return "AS already_stored" in sql

    def pause_the_retry() -> None:
        counted.set()
        upgraded.wait(timeout=1)  # 更新被學生列擋住時等不到，自己往下走

    monkeypatch.setattr(writes, "upgrade_session_stats", upgrade_while_the_retry_is_counting)
    first = submit(final)()

    assert [type(result) for result in [first, *retried]] == [SessionAcceptResponse] * 2, retried
    assert db.query("SELECT stage FROM dccs_result") == [{"stage": 6}]
    assert day_one_sessions(db) == 1
