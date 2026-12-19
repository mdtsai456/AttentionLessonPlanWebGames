"""拿成績票的端點，以及 POST /api/sessions 驗票（#147）。用真的測試資料庫。"""

from __future__ import annotations

import copy
from datetime import datetime, timedelta, timezone

import pytest

import score_ticket
from test_sessions import DEFAULT_SUBMISSION_ID, dccs_payload

SCHOOL = "測試場域"
OTHER_SID = "8c9e6679-7425-40de-944b-e07fc1f90ae7"


def ticket_for(grade="G1", case_id="S03", school=SCHOOL, game="DCCS", sid=DEFAULT_SUBMISSION_ID, now=None):
    return score_ticket.issue(
        grade=grade, case_id=case_id, school=school, game=game, submission_id=sid,
        now=now or datetime.now(timezone.utc),
    )


def payload(ticket=None, **data):
    body = dccs_payload()
    body["data"].update(data)
    if ticket is not None:
        body["ticket"] = ticket
    return body


def stored_rows(db):
    return list(db.query("SELECT uuid, grade, case_id FROM assessment_result"))


@pytest.fixture
def owner(login_as_student):
    _, headers = login_as_student(grade="G1", case_id="S03", school=SCHOOL)
    return headers


def test_student_gets_ticket(client, owner):
    response = client.post(
        "/api/sessions/ticket", json={"gameId": "EFT", "submissionId": DEFAULT_SUBMISSION_ID.upper()}, headers=owner
    )
    assert response.status_code == 200, response.text
    score_ticket.verify(
        response.json()["ticket"], grade="G1", case_id="S03", school=SCHOOL, game="EFT",
        submission_id=DEFAULT_SUBMISSION_ID, now=datetime.now(timezone.utc),
    )


def test_ticket_requires_login(client, db):
    response = client.post("/api/sessions/ticket", json={"gameId": "EFT", "submissionId": DEFAULT_SUBMISSION_ID})
    assert response.status_code == 401


def test_teacher_cannot_get_ticket(client, login_as_teacher):
    _, teacher = login_as_teacher(school=SCHOOL)
    response = client.post(
        "/api/sessions/ticket", json={"gameId": "EFT", "submissionId": DEFAULT_SUBMISSION_ID}, headers=teacher
    )
    assert response.status_code == 403


def test_unknown_game(client, owner):
    response = client.post(
        "/api/sessions/ticket", json={"gameId": "Chess", "submissionId": DEFAULT_SUBMISSION_ID}, headers=owner
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "不支援的遊戲類型"


def test_bad_submission_id(client, owner):
    response = client.post("/api/sessions/ticket", json={"gameId": "EFT", "submissionId": "play-1"}, headers=owner)
    assert response.status_code == 400
    assert response.json()["detail"] == "submissionId 格式錯誤"


def test_session_without_ticket_rejected(client, db, owner):
    response = client.post("/api/sessions", json=payload(), headers=owner)
    assert response.status_code == 400
    assert response.json()["detail"] == "缺少成績票"
    assert stored_rows(db) == []


@pytest.mark.parametrize("label, ticket, detail", [
    ("forged", lambda: ticket_for()[:-2] + "AA", "成績票無效"),
    ("other student", lambda: ticket_for(case_id="S04"), "成績票與這筆成績不符"),
    ("other game", lambda: ticket_for(game="EFT"), "成績票與這筆成績不符"),
    ("other play", lambda: ticket_for(sid=OTHER_SID), "成績票與這筆成績不符"),
    ("expired", lambda: ticket_for(now=datetime.now(timezone.utc) - timedelta(days=31)), "成績票已過期"),
])
def test_session_rejects_wrong_tickets(client, db, owner, label, ticket, detail):
    response = client.post("/api/sessions", json=payload(ticket()), headers=owner)
    assert response.status_code == 400, label
    assert response.json()["detail"] == detail
    assert stored_rows(db) == []


def test_session_with_ticket_accepted(client, db, owner):
    body = payload(ticket_for())
    first = client.post("/api/sessions", json=body, headers=owner)
    second = client.post("/api/sessions", json=body, headers=owner)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["sessionId"] == second.json()["sessionId"]
    assert len(stored_rows(db)) == 1


def test_ticket_case_insensitive_submission_id(client, db, owner):
    body = payload(ticket_for(), submissionId=DEFAULT_SUBMISSION_ID.upper())
    response = client.post("/api/sessions", json=body, headers=owner)
    assert response.status_code == 201, response.text


def test_checkpoint_upgrade_with_same_ticket(client, db, owner):
    ticket = ticket_for()
    midway = payload(ticket)
    for stat in midway["data"]["stats"]:
        if stat["apiname"] == "DCCS_stage":
            stat["value"] = 3
    final = copy.deepcopy(midway)
    for stat in final["data"]["stats"]:
        if stat["apiname"] == "DCCS_stage":
            stat["value"] = 6
    assert client.post("/api/sessions", json=midway, headers=owner).status_code == 201
    assert client.post("/api/sessions", json=final, headers=owner).status_code == 201
    rows = db.query("SELECT stage FROM dccs_result")
    assert [row["stage"] for row in rows] == [6]


def test_double_each_own_ticket(client, db, login_as_student):
    _, first = login_as_student(grade="G1", case_id="S03", school=SCHOOL)
    _, second = login_as_student(grade="G2", case_id="S04", school=SCHOOL)
    first_headers = {**first, "X-Partner-Authorization": second["Authorization"]}
    second_headers = {**second, "X-Partner-Authorization": first["Authorization"]}
    double = {"mode": "double", "pairId": "pair-1"}
    own_first = payload(ticket_for(), **double)
    own_second = payload(ticket_for(grade="G2", case_id="S04"), grade="G2", caseId="S04", **double)
    assert client.post("/api/sessions", json=own_first, headers=first_headers).status_code == 201
    assert client.post("/api/sessions", json=own_second, headers=second_headers).status_code == 201

    partners = payload(ticket_for(), grade="G2", caseId="S04", submissionId=DEFAULT_SUBMISSION_ID, **double)
    partners["data"]["submissionId"] = OTHER_SID
    partners["ticket"] = ticket_for(sid=OTHER_SID)
    response = client.post("/api/sessions", json=partners, headers=second_headers)
    assert response.status_code == 400
    assert response.json()["detail"] == "成績票與這筆成績不符"


def test_validation_errors_unchanged_without_ticket(client, owner):
    body = payload()
    body["data"]["stats"] = [stat for stat in body["data"]["stats"] if stat["apiname"] != "DCCS_wrong"]
    response = client.post("/api/sessions", json=body, headers=owner)
    assert response.status_code == 400
    assert response.json()["detail"] == "缺少必要統計：DCCS_wrong"
