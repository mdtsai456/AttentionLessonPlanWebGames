"""同時寫入的競態（#192），用真的資料庫跑。

兩筆請求在寫入之前會合（race_helpers.meet_before），交錯的時機固定，每次都重現得出來：
- 登入接手：同一帳號同時登入兩次、兩位學生同時登入、雙人登入和單人登入撞到同一位學生。
- 每天每款遊戲的場次上限：差一場就滿時，兩場新的同時送來。
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from fastapi import HTTPException

from auth import token_digest
from models import StudentLoginRequest, StudentPairLoginRequest, TeacherLoginRequest
from race_helpers import meet_before, run_together
from routers import auth as auth_router
from routers import sessions
from routers.identity import Identity
from ticket_helpers import with_ticket

PASSWORD = "right-password"


def inserting_login(sql: str) -> bool:
    """登入接手處理完同一帳號原本的登入、要新增這次的登入。"""
    return sql.lstrip().startswith("INSERT INTO login_session")


def student_login(account: str):
    return lambda: auth_router.student_login(StudentLoginRequest(account=account, password=PASSWORD))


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
    login = lambda: auth_router.teacher_login(TeacherLoginRequest(account="T001", password=PASSWORD))  # noqa: E731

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
        StudentLoginRequest(account=account, password=PASSWORD) for account in pair_accounts
    ])

    with meet_before(inserting_login):
        results = run_together(student_login(single_account), lambda: auth_router.student_pair_login(pair))

    assert_no_errors(results)
    assert len(login_tokens(db, "G1", "S01", "A")) == 1
    assert len(login_tokens(db, "G1", "S02", "A")) == 1


# 每天每款遊戲的場次上限


def inserting_play(sql: str) -> bool:
    """算過這一天這款遊戲已有幾場、要新增這一場。"""
    return sql.lstrip().startswith("INSERT INTO assessment_result")


def new_play() -> sessions.UnityGameDataRequest:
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
    return sessions.UnityGameDataRequest.model_validate(with_ticket(payload))


def submit(play: sessions.UnityGameDataRequest):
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
    """這位學生第 1 天的指令出擊只差一場就到上限。"""
    db.insert_student("G1", "S03", "測試場域")
    for _ in range(sessions.MAX_SESSIONS_PER_DAY_GAME - 1):
        db.insert_session("G1", "S03", "測試場域", str(uuid4()), game_type="DCCS", current_day=1)
    return db


def test_two_new_plays_at_once_cannot_pass_the_daily_limit(one_play_left):
    with meet_before(inserting_play):
        results = run_together(submit(new_play()), submit(new_play()))

    accepted = [result for result in results if isinstance(result, sessions.SessionAcceptResponse)]
    rejected = [result for result in results if isinstance(result, HTTPException)]
    assert len(accepted) == 1, results
    assert [exc.status_code for exc in rejected] == [409]
    assert day_one_sessions(one_play_left) == sessions.MAX_SESSIONS_PER_DAY_GAME
