"""老師看自己場域學生（/api/me/students）與名錄資料表約束的測試。

不存取資料庫的測試驗證回應模型的欄位與型別。
資料庫測試驗證場域隔離、零場次學生、外鍵及 UNIQUE 約束。
"""

from __future__ import annotations

from datetime import datetime

import pymysql
import pytest

from models import TeacherStudentsResponse


# 不存取資料庫


def test_teacher_students_response_counts_match():
    resp = TeacherStudentsResponse.model_validate(
        {
            "teacherId": 1,
            "teacherName": "吳老師",
            "school": "KMU",
            "studentCount": 1,
            "students": [
                {
                    "studentKey": "G1_S01",
                    "grade": "G1",
                    "caseId": "S01",
                    "school": "KMU",
                    "sessionCount": 0,
                    "lastPlayedAt": None,
                }
            ],
        }
    )
    assert resp.studentCount == len(resp.students) == 1


# 存取測試資料庫


def test_teacher_students_lists_whole_school_including_zero_session(
    client, db, login_as_teacher
):
    db.insert_school("A", "場域A")
    teacher_id, headers = login_as_teacher(name="吳老師", school="A")
    db.insert_student("G1", "S01", "A")
    db.insert_student("G1", "S02", "A")
    db.insert_session(
        "G1", "S01", "A", uuid="u1", start_time=datetime(2026, 9, 1, 12, 0, 0)
    )

    body = client.get("/api/me/students", headers=headers).json()

    assert body["teacherId"] == teacher_id
    assert body["teacherName"] == "吳老師"
    assert body["school"] == "A"
    assert body["studentCount"] == 2
    by_key = {s["studentKey"]: s for s in body["students"]}
    assert by_key["G1_S01"]["sessionCount"] == 1
    assert by_key["G1_S02"]["sessionCount"] == 0
    assert by_key["G1_S02"]["lastPlayedAt"] is None


def test_teacher_students_excludes_other_school_same_case_id(
    client, db, login_as_teacher
):
    db.insert_school("A")
    db.insert_school("B")
    _, headers = login_as_teacher(name="吳老師", school="A")
    db.insert_student("G1", "S03", "A")
    db.insert_student("G1", "S03", "B")

    body = client.get("/api/me/students", headers=headers).json()

    assert [(s["studentKey"], s["school"]) for s in body["students"]] == [
        ("G1_S03", "A")
    ]


def test_teacher_with_nonexistent_school_is_rejected_by_foreign_key(db):
    with pytest.raises(pymysql.IntegrityError):
        db.execute(
            "INSERT INTO teacher (name, school) VALUES (%s, %s)", ["吳老師", "沒登記"]
        )


def test_student_with_nonexistent_school_is_rejected_by_foreign_key(db):
    with pytest.raises(pymysql.IntegrityError):
        db.execute(
            "INSERT INTO student (grade, case_id, school) VALUES (%s, %s, %s)",
            ["G1", "S01", "沒登記"],
        )


def test_duplicate_teacher_in_same_school_is_rejected(db):
    db.insert_school("A")
    db.insert_teacher("吳老師", "A")
    with pytest.raises(pymysql.IntegrityError):
        db.insert_teacher("吳老師", "A")


def test_directory_db_error_returns_500_without_leaking(
    client, db, break_query, login_as_teacher
):
    _, headers = login_as_teacher()
    break_query("fetch_students")

    response = client.get("/api/me/students", headers=headers)

    assert response.status_code == 500
    assert response.json() == {"detail": "資料庫查詢失敗"}
    assert "203.0.113.10" not in response.text
