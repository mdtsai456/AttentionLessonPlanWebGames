"""被退回的成績回報（#139）：學生那台電腦回報，老師平台列出、標記已處理。"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pymysql
import pytest
from fastapi.testclient import TestClient

import main
import queries
import writes
from routers import rejected_scores

SUBMISSION_ID = "5D0C1E9A-3B7F-4C2D-8E6A-9F1B2C3D4E5F"
END_MS = 1782877560456


def report_body(**overrides):
    body = {
        "lessonId": "1140908_EFT",
        "submissionId": SUBMISSION_ID,
        "mode": "single",
        "currentDay": 3,
        "stage": 6,
        "endTime": END_MS,
        "status": 400,
        "reason": "缺少成績票",
    }
    body.update(overrides)
    return body


# ---------------------------------------------------------------------------
# 路由層：查詢與寫入以替身記錄，不需要資料庫。
# ---------------------------------------------------------------------------

SESSIONS = {
    "student": {"subject_type": "student", "grade": "G1", "case_id": "S03", "school": "測試場域"},
    "teacher": {"subject_type": "teacher", "teacher_id": 7, "teacher_name": "吳老師", "teacher_school": "測試場域"},
}


@pytest.fixture
def api(monkeypatch):
    def fetch_login_session(token):
        row = SESSIONS.get(token)
        return {**row, "expires_at": datetime.now(timezone.utc) + timedelta(hours=1)} if row else None

    monkeypatch.setattr(queries, "fetch_login_session", fetch_login_session)
    monkeypatch.setattr(queries, "fetch_rejection_report_state", lambda *args: (0, False))
    with TestClient(main.app) as client:
        yield client


def auth(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def recorded(monkeypatch):
    calls = []
    monkeypatch.setattr(writes, "record_rejected_score", lambda **kwargs: calls.append(kwargs))
    return calls


def test_student_report_is_recorded_under_the_token_identity(api, recorded):
    body = report_body(grade="G9", caseId="S99", school="別的場域")
    body["data"] = {"grade": "G9", "caseId": "S99", "school": "別的場域"}

    response = api.post("/api/sessions/rejections", json=body, headers=auth("student"))

    assert response.status_code == 201
    assert response.json() == {"recorded": True}
    call = recorded[0]
    assert (call["grade"], call["case_id"], call["school"]) == ("G1", "S03", "測試場域")
    assert call["game_type"] == "EFT"
    assert call["mode"] == "single"
    assert call["submission_id"] == SUBMISSION_ID.lower()
    assert (call["current_day"], call["stage"], call["status"]) == (3, 6, 400)
    assert call["reason"] == "缺少成績票"
    assert call["played_at"] == datetime(2026, 7, 1, 3, 46, 0, 456000)
    assert abs(call["reported_at"] - datetime.now(timezone.utc).replace(tzinfo=None)) < timedelta(seconds=5)


@pytest.mark.parametrize(
    ("lesson_id", "game_type"),
    [("1140908_TGame", "TGAME"), ("DCCS", "DCCS"), ("1140908_IM", "IM"), ("x_Unknown", "Unknown"),
     ("x_迷\n宮", "迷 宮"), ("x_", "未知"),
     ("", "未知"), (None, "未知"), (123, "未知")],
)
def test_game_type_is_stored_like_assessment_result(api, recorded, lesson_id, game_type):
    response = api.post("/api/sessions/rejections", json=report_body(lessonId=lesson_id), headers=auth("student"))

    assert response.status_code == 201
    assert recorded[0]["game_type"] == game_type


def test_malformed_fields_are_stored_as_null_instead_of_422(api, recorded):
    # 被退回的那筆格式可能正是被拒的原因，回報照收。
    body = report_body(
        submissionId="not-a-uuid", mode="triple", currentDay="第三天", stage=True,
        endTime=10**30, status=500, reason=["不是字串"],
    )

    response = api.post("/api/sessions/rejections", json=body, headers=auth("student"))

    assert response.status_code == 201
    call = recorded[0]
    assert call["submission_id"] is None
    assert call["mode"] == "single"
    assert (call["current_day"], call["stage"], call["played_at"], call["status"], call["reason"]) == (
        None, None, None, None, None,
    )


@pytest.mark.parametrize("text", ["--5", "²", "٣", "1e3", "3.0", "", pytest.param("9" * 5000, id="5000-digits")])
def test_numeric_looking_strings_that_are_not_integers_are_stored_as_null(api, recorded, text):
    # str.isdigit() 認「²」、lstrip("-") 吃掉多個負號、超過 4300 位的數字字串，int() 都會丟例外而回 500，
    # 那台電腦的回報就一直卡在這一筆。
    body = report_body(currentDay=text, stage=text, status=text, endTime=text)

    response = api.post("/api/sessions/rejections", json=body, headers=auth("student"))

    assert response.status_code == 201
    call = recorded[0]
    assert (call["current_day"], call["stage"], call["status"], call["played_at"]) == (None, None, None, None)


def test_empty_report_is_still_recorded(api, recorded):
    response = api.post("/api/sessions/rejections", json={}, headers=auth("student"))

    assert response.status_code == 201
    assert recorded[0]["game_type"] == "未知"


def test_reason_is_cleaned_and_truncated(api, recorded):
    reason = "第一行\n第二行\t" + "長" * 400

    api.post("/api/sessions/rejections", json=report_body(reason=reason), headers=auth("student"))

    stored = recorded[0]["reason"]
    assert stored.startswith("第一行 第二行")
    assert "\n" not in stored and "\t" not in stored
    assert len(stored) == rejected_scores.REASON_MAX_LENGTH


def test_numeric_strings_are_accepted(api, recorded):
    api.post(
        "/api/sessions/rejections",
        json=report_body(currentDay="3", stage="6", status="422", endTime=str(END_MS)),
        headers=auth("student"),
    )

    call = recorded[0]
    assert (call["current_day"], call["stage"], call["status"]) == (3, 6, 422)
    assert call["played_at"] is not None


def test_report_over_the_open_limit_is_not_stored(api, recorded, monkeypatch):
    seen = []

    def state(*args):
        seen.append(args)
        return rejected_scores.MAX_OPEN_PER_STUDENT, False

    monkeypatch.setattr(queries, "fetch_rejection_report_state", state)

    response = api.post("/api/sessions/rejections", json=report_body(), headers=auth("student"))

    assert response.status_code == 201
    assert response.json() == {"recorded": False}
    assert recorded == []
    assert seen == [("G1", "S03", "測試場域", "EFT", SUBMISSION_ID.lower())]


def test_report_over_the_open_limit_still_updates_its_existing_row(api, recorded, monkeypatch):
    """上限只擋新的一列：已有的那一局再回報（例如處理過的第 3 關，第 6 關又被退回）照常更新。"""
    monkeypatch.setattr(
        queries, "fetch_rejection_report_state", lambda *args: (rejected_scores.MAX_OPEN_PER_STUDENT, True),
    )

    response = api.post("/api/sessions/rejections", json=report_body(), headers=auth("student"))

    assert response.json() == {"recorded": True}
    assert len(recorded) == 1


def test_only_students_can_report(api, recorded):
    assert api.post("/api/sessions/rejections", json=report_body()).status_code == 401
    assert api.post("/api/sessions/rejections", json=report_body(), headers=auth("teacher")).status_code == 403
    assert recorded == []


def test_report_database_failure_is_a_generic_500(api, monkeypatch):
    def boom(**kwargs):
        raise pymysql.OperationalError(1045, "Access denied for user 'game_writer'@'10.0.0.1'")

    monkeypatch.setattr(writes, "record_rejected_score", boom)

    response = api.post("/api/sessions/rejections", json=report_body(), headers=auth("student"))

    assert response.status_code == 500
    assert "game_writer" not in response.text


def test_teacher_lists_open_rejections_of_own_school(api, monkeypatch):
    seen = {}

    def fetch(school, limit):
        seen["args"] = (school, limit)
        return [{
            "id": 5, "grade": "G1", "case_id": "S03", "game_type": "TGAME",
            "mode": "double", "current_day": 3, "stage": 3, "played_at": datetime(2026, 12, 18, 4, 0, 0),
            "status": 400, "reason": "缺少成績票", "reported_at": datetime(2026, 12, 19, 1, 2, 3),
        }], 7

    monkeypatch.setattr(queries, "fetch_open_rejected_scores", fetch)

    response = api.get("/api/me/rejected-scores", headers=auth("teacher"))

    assert response.status_code == 200
    assert seen["args"] == ("測試場域", rejected_scores.MAX_LISTED)
    assert response.json() == {
        "school": "測試場域",
        "total": 7,
        "rejected": [{
            "id": 5, "studentKey": "G1_S03", "gameType": "TGame", "mode": "double",
            "currentDay": 3, "stage": 3, "playedAt": "2026-12-18T04:00:00Z", "status": 400,
            "reason": "缺少成績票", "reportedAt": "2026-12-19T01:02:03Z",
        }],
    }


def test_students_cannot_list_or_resolve(api):
    assert api.get("/api/me/rejected-scores", headers=auth("student")).status_code == 403
    assert api.post("/api/me/rejected-scores/1/resolve", headers=auth("student")).status_code == 403


@pytest.mark.parametrize(("result", "status", "body"), [
    (True, 200, {"resolved": True}),
    (False, 200, {"resolved": False}),
    (None, 404, {"detail": "查無這筆紀錄"}),
])
def test_resolve_results(api, monkeypatch, result, status, body):
    calls = []

    def resolve(rejection_id, school, teacher_id, resolved_at):
        calls.append((rejection_id, school, teacher_id))
        return result

    monkeypatch.setattr(writes, "resolve_rejected_score", resolve)

    response = api.post("/api/me/rejected-scores/12/resolve", headers=auth("teacher"))

    assert response.status_code == status
    assert response.json() == body
    assert calls == [(12, "測試場域", 7)]


# ---------------------------------------------------------------------------
# 實際寫入測試資料庫（需設定 TEST_DB_NAME）。
# ---------------------------------------------------------------------------


def test_text_the_database_cannot_encode_is_still_recorded(client, db, login_as_student):
    """半個代理字元存不進 utf8mb4：換成空白照收，不能回 500（那台電腦會一直重報）。"""
    _, student = login_as_student(grade="G1", case_id="S03", school="A")

    response = client.post(
        "/api/sessions/rejections",
        content='{"lessonId": "x_\\ud800迷宮", "reason": "原因\\ud800"}',
        headers={**student, "Content-Type": "application/json"},
    )

    assert response.status_code == 201
    assert db.query("SELECT game_type, reason FROM rejected_score") == [{"game_type": "迷宮", "reason": "原因"}]


def test_report_list_and_resolve_round_trip(client, db, login_as_student, login_as_teacher):
    _, student = login_as_student(grade="G1", case_id="S03", school="A")
    teacher_id, teacher = login_as_teacher(school="A")
    _, other_teacher = login_as_teacher(name="林老師", school="B")

    first = client.post("/api/sessions/rejections", json=report_body(stage=3), headers=student)
    again = client.post(
        "/api/sessions/rejections", json=report_body(stage=6, status=409, reason="場次已達上限"), headers=student,
    )
    other_play = client.post(
        "/api/sessions/rejections",
        json=report_body(submissionId="7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d", lessonId="1_TGame"),
        headers=student,
    )
    assert first.status_code == again.status_code == other_play.status_code == 201

    listed = client.get("/api/me/rejected-scores", headers=teacher).json()
    assert listed["total"] == 2
    by_game = {item["gameType"]: item for item in listed["rejected"]}
    assert set(by_game) == {"EFT", "TGame"}
    eft = by_game["EFT"]
    assert eft["studentKey"] == "G1_S03"
    assert "account" not in eft  # ADR-0004：帳號不出現在 GET 回應裡
    assert (eft["stage"], eft["status"], eft["reason"]) == (6, 409, "場次已達上限")

    # 別的場域的老師看不到、也動不了。
    assert client.get("/api/me/rejected-scores", headers=other_teacher).json()["total"] == 0
    assert client.post(f"/api/me/rejected-scores/{eft['id']}/resolve", headers=other_teacher).status_code == 404

    assert client.post(f"/api/me/rejected-scores/{eft['id']}/resolve", headers=teacher).json() == {"resolved": True}
    assert client.post(f"/api/me/rejected-scores/{eft['id']}/resolve", headers=teacher).json() == {"resolved": False}
    assert client.get("/api/me/rejected-scores", headers=teacher).json()["total"] == 1
    row = db.query("SELECT resolved_at, resolved_by FROM rejected_score WHERE id = %s", [eft["id"]])[0]
    assert row["resolved_by"] == teacher_id
    assert row["resolved_at"] is not None

    # 已處理的那一筆再被回報同一關或較低的關卡，不會重新出現。
    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)
    client.post("/api/sessions/rejections", json=report_body(stage=3), headers=student)
    assert client.get("/api/me/rejected-scores", headers=teacher).json()["total"] == 1


def test_resolved_report_reopens_when_a_later_stage_is_rejected(client, db, login_as_student, login_as_teacher):
    _, student = login_as_student(school="A")
    _, teacher = login_as_teacher(school="A")

    client.post("/api/sessions/rejections", json=report_body(stage=3, status=422, reason="第 3 關"), headers=student)
    rejection_id = client.get("/api/me/rejected-scores", headers=teacher).json()["rejected"][0]["id"]
    assert client.post(f"/api/me/rejected-scores/{rejection_id}/resolve", headers=teacher).json() == {"resolved": True}
    assert client.get("/api/me/rejected-scores", headers=teacher).json()["total"] == 0

    # 同一局打完第 6 關又被退回：老師還沒看過這筆成績，要重新列出。
    later = report_body(stage=6, status=409, reason="第 6 關", endTime=END_MS + 180_000)
    client.post("/api/sessions/rejections", json=later, headers=student)

    listed = client.get("/api/me/rejected-scores", headers=teacher).json()
    assert listed["total"] == 1
    item = listed["rejected"][0]
    assert (item["id"], item["stage"], item["status"], item["reason"]) == (rejection_id, 6, 409, "第 6 關")
    # 結束時間也是第 6 關的，不是留著第 3 關的。
    assert item["playedAt"] == "2026-07-01T03:49:00Z"
    row = db.query("SELECT resolved_at, resolved_by FROM rejected_score WHERE id = %s", [rejection_id])[0]
    assert row == {"resolved_at": None, "resolved_by": None}


def test_resolving_a_stale_row_does_not_close_the_later_stage(client, db, login_as_student, login_as_teacher):
    """老師的清單還寫第 3 關時，第 6 關剛好也被退回（同一列）：按「已處理」不能把沒看過的第 6 關關掉。"""
    _, student = login_as_student(school="A")
    _, teacher = login_as_teacher(school="A")
    client.post("/api/sessions/rejections", json=report_body(stage=3), headers=student)
    [seen] = client.get("/api/me/rejected-scores", headers=teacher).json()["rejected"]
    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)
    url = f"/api/me/rejected-scores/{seen['id']}/resolve"

    assert client.post(url, json={"stage": seen["stage"]}, headers=teacher).status_code == 409
    assert client.get("/api/me/rejected-scores", headers=teacher).json()["total"] == 1

    assert client.post(url, json={"stage": 6}, headers=teacher).json() == {"resolved": True}


def test_reopened_report_moves_to_the_top_of_the_list(client, db, login_as_student, login_as_teacher, monkeypatch):
    """重新列出時回報時間換成這一次的：清單依回報時間新到舊、只列前 MAX_LISTED 筆，留著舊時間可能排不進去。"""
    monkeypatch.setattr(rejected_scores, "MAX_LISTED", 1)
    _, student = login_as_student(school="A")
    _, teacher = login_as_teacher(school="A")
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    client.post("/api/sessions/rejections", json=report_body(stage=3), headers=student)
    reopened_id = client.get("/api/me/rejected-scores", headers=teacher).json()["rejected"][0]["id"]
    client.post(f"/api/me/rejected-scores/{reopened_id}/resolve", headers=teacher)
    other = report_body(submissionId="7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d")
    client.post("/api/sessions/rejections", json=other, headers=student)
    # 第 3 關兩小時前回報，另一局一小時前。
    db.execute("UPDATE rejected_score SET reported_at = %s WHERE id = %s", [now - timedelta(hours=2), reopened_id])
    db.execute("UPDATE rejected_score SET reported_at = %s WHERE id <> %s", [now - timedelta(hours=1), reopened_id])

    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)

    listed = client.get("/api/me/rejected-scores", headers=teacher).json()
    assert listed["total"] == 2
    assert [item["id"] for item in listed["rejected"]] == [reopened_id]
    reported_at = db.query("SELECT reported_at FROM rejected_score WHERE id = %s", [reopened_id])[0]["reported_at"]
    assert reported_at >= now.replace(microsecond=0)


def test_reported_at_changes_only_when_the_report_reopens(client, db, login_as_student, login_as_teacher):
    """還沒處理的那一列收到較高的關卡、處理過的那一列又收到同一關：都不是重新列出，不動回報時間。"""
    _, student = login_as_student(school="A")
    _, teacher = login_as_teacher(school="A")
    first_reported = datetime(2026, 12, 1, 8, 0, 0)

    client.post("/api/sessions/rejections", json=report_body(stage=3), headers=student)
    db.execute("UPDATE rejected_score SET reported_at = %s", [first_reported])
    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)
    assert db.query("SELECT stage, reported_at FROM rejected_score") == [
        {"stage": 6, "reported_at": first_reported}
    ]

    rejection_id = client.get("/api/me/rejected-scores", headers=teacher).json()["rejected"][0]["id"]
    client.post(f"/api/me/rejected-scores/{rejection_id}/resolve", headers=teacher)
    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)
    assert db.query("SELECT reported_at FROM rejected_score") == [{"reported_at": first_reported}]


def test_resolved_report_without_a_stage_reopens_when_a_stage_is_rejected(client, db, login_as_student, login_as_teacher):
    _, student = login_as_student(school="A")
    _, teacher = login_as_teacher(school="A")

    client.post("/api/sessions/rejections", json=report_body(stage=None), headers=student)
    rejection_id = client.get("/api/me/rejected-scores", headers=teacher).json()["rejected"][0]["id"]
    client.post(f"/api/me/rejected-scores/{rejection_id}/resolve", headers=teacher)

    # 不知道關卡的那一列處理完，同一局又回報第 6 關：比「不知道」多了新的成績，要重新列出。
    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)
    assert client.get("/api/me/rejected-scores", headers=teacher).json()["total"] == 1

    # 同一關、或又不知道關卡的回報，不會再把處理過的打開。
    client.post(f"/api/me/rejected-scores/{rejection_id}/resolve", headers=teacher)
    client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student)
    client.post("/api/sessions/rejections", json=report_body(stage=None), headers=student)
    assert client.get("/api/me/rejected-scores", headers=teacher).json()["total"] == 0


def test_reports_without_submission_id_are_separate_rows(client, db, login_as_student):
    _, student = login_as_student(school="A")

    for _ in range(2):
        response = client.post("/api/sessions/rejections", json=report_body(submissionId=None), headers=student)
        assert response.status_code == 201

    assert db.query("SELECT COUNT(*) AS n FROM rejected_score") == [{"n": 2}]


def test_open_limit_counts_only_unresolved_rows(client, db, login_as_student, monkeypatch):
    monkeypatch.setattr(rejected_scores, "MAX_OPEN_PER_STUDENT", 1)
    _, student = login_as_student(school="A")

    assert client.post("/api/sessions/rejections", json=report_body(), headers=student).json() == {"recorded": True}
    second = report_body(submissionId="7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d")
    assert client.post("/api/sessions/rejections", json=second, headers=student).json() == {"recorded": False}

    db.execute("UPDATE rejected_score SET resolved_at = %s", [datetime(2026, 12, 19)])
    assert client.post("/api/sessions/rejections", json=second, headers=student).json() == {"recorded": True}


def test_open_limit_blocks_only_new_rows(client, db, login_as_student, login_as_teacher, monkeypatch):
    """已達上限時，已有的那一局再回報照常更新，處理過的也照常重新列出；只有新的一局不存。"""
    monkeypatch.setattr(rejected_scores, "MAX_OPEN_PER_STUDENT", 1)
    _, student = login_as_student(school="A")
    _, teacher = login_as_teacher(school="A")
    second = report_body(submissionId="7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d")
    third = report_body(submissionId="0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0")

    assert client.post("/api/sessions/rejections", json=report_body(stage=3), headers=student).json() == {"recorded": True}
    first_id = client.get("/api/me/rejected-scores", headers=teacher).json()["rejected"][0]["id"]
    client.post(f"/api/me/rejected-scores/{first_id}/resolve", headers=teacher)
    assert client.post("/api/sessions/rejections", json=second, headers=student).json() == {"recorded": True}

    # 已達上限（還沒處理的 1 筆）：同一局再回報、處理過的第 3 關第 6 關又被退回，都照常更新。
    again = {**second, "status": 409, "reason": "場次已達上限"}
    assert client.post("/api/sessions/rejections", json=again, headers=student).json() == {"recorded": True}
    assert client.post("/api/sessions/rejections", json=report_body(stage=6), headers=student).json() == {"recorded": True}
    listed = client.get("/api/me/rejected-scores", headers=teacher).json()
    assert listed["total"] == 2
    by_id = {item["id"]: item for item in listed["rejected"]}
    assert by_id[first_id]["stage"] == 6
    assert {item["reason"] for item in listed["rejected"]} == {"場次已達上限", "缺少成績票"}

    # 新的一局還是不存。
    assert client.post("/api/sessions/rejections", json=third, headers=student).json() == {"recorded": False}
    assert db.query("SELECT COUNT(*) AS n FROM rejected_score") == [{"n": 2}]


def test_deleting_a_student_removes_their_reports(client, db, login_as_student):
    _, student = login_as_student(grade="G1", case_id="S03", school="A")
    client.post("/api/sessions/rejections", json=report_body(), headers=student)

    db.execute("DELETE FROM login_session")
    db.execute("DELETE FROM student WHERE grade = 'G1' AND case_id = 'S03' AND school = 'A'")

    assert db.query("SELECT COUNT(*) AS n FROM rejected_score") == [{"n": 0}]
