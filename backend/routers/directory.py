"""老師看自己場域學生的 API。

三支端點都需要老師的登入 token，場域只取自 token：GET /api/me/students 回傳場域的全部學生，
GET /api/me/students/records 一次回傳他們的成績（場域總覽用），
POST /api/me/students/{studentKey}/unlock-login 讓老師解除自己場域學生的登入鎖定。
見 ../docs/adr/0004-teacher-student-password-login.md。
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException

import login_throttle
import queries
from models import (
    SchoolRecordsResponse,
    StudentRecords,
    TeacherStudentsResponse,
    UnlockLoginResponse,
)
from games import build_play_records, build_student_list_items, parse_student_key
from deps import Identity, require_teacher

router = APIRouter(tags=["directory"])

# 誰替誰解除了鎖定要留得下來（INFO），輸出由 main.py 統一設定。
unlock_log = logging.getLogger("auth.unlock")


@router.get("/api/me/students", response_model=TeacherStudentsResponse)
def list_my_students(
    identity: Identity = Depends(require_teacher),
) -> TeacherStudentsResponse:
    """回傳登入老師所屬場域的全部學生。

    身分僅由 token 決定，不接受路徑或查詢參數指定其他身分。
    """
    rows = queries.fetch_students(identity.school)
    students = build_student_list_items(rows)
    return TeacherStudentsResponse(
        teacherId=identity.teacher_id,
        teacherName=identity.teacher_name,
        school=identity.school,
        studentCount=len(students),
        students=students,
    )


@router.get("/api/me/students/records", response_model=SchoolRecordsResponse)
def list_my_students_records(
    identity: Identity = Depends(require_teacher),
) -> SchoolRecordsResponse:
    """老師所屬場域每位學生的場次，含沒有場次的學生；同一位學生內新到舊。

    場域總覽一次讀完全場域，不必每位學生各送一個 /report。
    名冊、場次與統計在同一個快照裡讀，是同一個時間點的資料。
    """
    with queries.read_snapshot() as snapshot:
        roster = queries.fetch_students(identity.school, connection=snapshot)
        rows = queries.fetch_school_session_rows(identity.school, connection=snapshot)
        stats_by_uuid = queries.fetch_stats_for_rows(rows, identity.school, connection=snapshot)

    rows_by_student: dict[tuple[str, str], list[dict]] = {}
    for row in rows:
        rows_by_student.setdefault((row["grade"], row["case_id"]), []).append(row)
    return SchoolRecordsResponse(
        school=identity.school,
        students=[
            StudentRecords(
                studentKey=item.studentKey,
                records=build_play_records(
                    rows_by_student.get((item.grade, item.caseId), []), stats_by_uuid
                ),
            )
            for item in build_student_list_items(roster)
        ],
    )


@router.post(
    "/api/me/students/{student_key}/unlock-login", response_model=UnlockLoginResponse
)
def unlock_student_login(
    student_key: str, identity: Identity = Depends(require_teacher)
) -> UnlockLoginResponse:
    """解除自己場域某位學生的登入鎖定。

    學生帳號是連號，任何人故意輸錯 10 次就能把別人鎖住 15 分鐘。裝置是隨機發的、
    教室共用一個對外 IP，分不出本人，所以交給在場的老師解除。
    場域只取自老師的 token：別的場域的學生一律查無此人。
    """
    grade, case_id = parse_student_key(student_key)
    account = queries.fetch_student_account(grade, case_id, identity.school)
    if not account:
        raise HTTPException(status_code=404, detail="查無此學生")

    was_locked = login_throttle.unlock("student", account)
    unlock_log.info(
        "解除登入鎖定 teacher_id=%s school=%s student=%s_%s account=%s was_locked=%s",
        identity.teacher_id, identity.school, grade, case_id, account, was_locked,
    )
    return UnlockLoginResponse(wasLocked=was_locked)
