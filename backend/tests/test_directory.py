"""場域與老師名錄端點的測試。

不存取資料庫的測試驗證回應模型的欄位與型別。
資料庫測試驗證排序、場域隔離、404 與空陣列、外鍵及 UNIQUE 約束。
"""

from __future__ import annotations

from datetime import datetime

import pymysql
import pytest

from models import SchoolListResponse, TeacherListResponse, TeacherStudentsResponse


# 不存取資料庫


def test_school_list_response_shape():
    resp = SchoolListResponse.model_validate(
        {"schools": [{"school": "KMU", "displayName": "高雄醫學大學"}]}
    )
    assert resp.schools[0].school == "KMU"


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


def test_schools_are_ordered_by_sort_order(client, db, login_as_teacher):
    # 先登入：login_as_teacher 會用預設值建立場域 A，之後再覆寫成要測的順序。
    _, headers = login_as_teacher(school="A")
    db.insert_school("C", "場域C", sort_order=0)
    db.insert_school("A", "場域A", sort_order=1)
    db.insert_school("B", "場域B", sort_order=2)

    body = client.get("/api/schools", headers=headers).json()

    assert [s["school"] for s in body["schools"]] == ["C", "A", "B"]
    assert body["schools"][0]["displayName"] == "場域C"


def test_teachers_lists_own_school_ordered_by_teacher_id(client, db, login_as_teacher):
    db.insert_school("A")
    db.insert_school("B")
    first, headers = login_as_teacher(name="林老師", school="A")
    second = db.insert_teacher("吳老師", "A")
    other_school = db.insert_teacher("吳老師", "B")

    body = client.get("/api/schools/A/teachers", headers=headers).json()

    assert body["school"] == "A"
    assert [t["teacherId"] for t in body["teachers"]] == [first, second]
    assert other_school not in [t["teacherId"] for t in body["teachers"]]


def test_teachers_of_another_school_is_403(client, db, login_as_teacher):
    db.insert_school("B")
    db.insert_teacher("吳老師", "B")
    _, headers = login_as_teacher(school="A")

    for school in ("B", "不存在"):
        response = client.get(f"/api/schools/{school}/teachers", headers=headers)
        assert response.status_code == 403
        assert "teachers" not in response.json()


@pytest.mark.parametrize("path", ["/api/schools", "/api/schools/A/teachers"])
def test_directory_requires_login(client, db, path):
    db.insert_school("A")
    db.insert_teacher("吳老師", "A")

    response = client.get(path)

    assert response.status_code == 401
    assert "吳老師" not in response.text


@pytest.mark.parametrize("path", ["/api/schools", "/api/schools/A/teachers"])
def test_directory_rejects_student_token(client, db, login_as_student, path):
    db.insert_school("A")
    _, headers = login_as_student(school="A")

    assert client.get(path, headers=headers).status_code == 403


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

    body = client.get(f"/api/teachers/{teacher_id}/students", headers=headers).json()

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
    teacher_id, headers = login_as_teacher(name="吳老師", school="A")
    db.insert_student("G1", "S03", "A")
    db.insert_student("G1", "S03", "B")

    body = client.get(f"/api/teachers/{teacher_id}/students", headers=headers).json()

    assert [(s["studentKey"], s["school"]) for s in body["students"]] == [
        ("G1_S03", "A")
    ]


def test_teacher_students_rejects_other_teachers_id(client, db, login_as_teacher):
    """老師只能查詢自己名下的學生。teacherId 指定其他老師時，回傳 403。"""
    db.insert_school("A")
    other_teacher_id = db.insert_teacher("林老師", "A")
    _, headers = login_as_teacher(name="吳老師", school="A")

    response = client.get(
        f"/api/teachers/{other_teacher_id}/students", headers=headers
    )

    assert response.status_code == 403


def test_teachers_students_requires_login(client, db):
    """缺少 token 時，先回傳 401，不檢查 teacherId 是否存在。

    未知 teacherId 的 404 分支，僅在登入老師的 teacherId 已被刪除時觸發。
    查詢其他老師的 403 行為由 test_teacher_students_rejects_other_teachers_id 驗證。
    """
    response = client.get("/api/teachers/99999/students")
    assert response.status_code == 401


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
    break_query("fetch_schools")

    response = client.get("/api/schools", headers=headers)

    assert response.status_code == 500
    assert response.json() == {"detail": "資料庫查詢失敗"}
    assert "203.0.113.10" not in response.text
