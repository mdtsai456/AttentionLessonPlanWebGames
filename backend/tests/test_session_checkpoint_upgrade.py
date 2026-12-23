"""同一場遊戲的中場檢查點與完整成績共用一列。

遊戲到第 3 關中場就先送一次成績（stage 3），打完六關再用同一個 submissionId
送第 6 關。後端撞到同一個場次 UUID 時，用關卡較高的成績更新那一列；
關卡沒有比較高（逾時重送同一筆、晚到的第 3 關）就不動。
更新要用同一局的票：之後才為同一個 submissionId 重新拿的票不能覆寫（#235）。
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pymysql
import pytest
from fastapi.testclient import TestClient

import main
import queries
from routers import sessions
from ticket_helpers import with_ticket

SUBMISSION_ID = "5d0c1e9a-3b7f-4c2d-8e6a-9f1b2c3d4e5f"
START_MS = 1782877200000
MIDWAY_END_MS = START_MS + 180_000
FINAL_END_MS = START_MS + 420_000
UPGRADE_REFUSED = "這一局已經存過，只能用開局時的同一張成績票更新"


def payload(
    stage: int, end_ms: int, correct: int, submission_id: str | None = SUBMISSION_ID, assets: dict | None = None
) -> dict:
    data = {
        "grade": "G1",
        "caseId": "S03",
        "school": "測試場域",
        "currentDay": 1,
        "startTime": START_MS,
        "endTime": end_ms,
        "mode": "single",
        "stats": [
            {"apiname": "EFT_correct", "value": correct},
            {"apiname": "EFT_wrong", "value": 2},
            {"apiname": "EFT_accuracy", "value": 0.8},
            {"apiname": "EFT_duration", "value": end_ms - START_MS},
            {"apiname": "EFT_stage", "value": stage},
            {"apiname": "EFT_levelAccuracy", "value": ",".join(["0.8"] * stage)},
        ],
    }
    if submission_id is not None:
        data["submissionId"] = submission_id
    if assets is not None:
        data["assets"] = assets
    return {"lessonId": "1140908_EFT", "data": data}


# ---------------------------------------------------------------------------
# 路由層：寫入層以替身記錄呼叫，不需要資料庫。
# ---------------------------------------------------------------------------


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr(queries, "fetch_login_session", lambda token: {
        "subject_type": "student", "grade": "G1", "case_id": "S03",
        "school": "測試場域", "expires_at": datetime.now(timezone.utc) + timedelta(hours=1),
    } if token == "owner" else None)
    with TestClient(main.app, headers={"Authorization": "Bearer owner"}) as client:
        yield client


def test_duplicate_submission_upgrades_with_new_stats(api, monkeypatch):
    def duplicate_insert(**kwargs):
        raise pymysql.IntegrityError(1062, "duplicate")

    upgrades = []

    def record_upgrade(**kwargs):
        upgrades.append(kwargs)
        return True

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", duplicate_insert)
    monkeypatch.setattr(sessions.writes, "upgrade_session_stats", record_upgrade)

    response = api.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert response.status_code == 201
    assert len(upgrades) == 1
    call = upgrades[0]
    assert call["session_id"] == response.json()["sessionId"]
    assert call["game_type"] == "EFT"
    assert call["stats"]["stage"] == 6
    assert call["stats"]["correct_count"] == 30
    assert call["end_time"] == sessions.ms_to_datetime(FINAL_END_MS)
    # 收件時間跟著第 6 關一起更新（#140）。
    receipt = call["receipt"]
    assert abs(receipt["received_at"] - datetime.now(timezone.utc).replace(tzinfo=None)) < timedelta(seconds=5)
    assert receipt["clock_correction_seconds"] == 0
    assert receipt["ticket_issued_at"] is not None


def test_other_integrity_errors_with_submission_id_are_not_upgrades(api, monkeypatch):
    def missing_student(**kwargs):
        raise pymysql.IntegrityError(1452, "foreign key")

    def unexpected_upgrade(**kwargs):
        raise AssertionError("不是重複主鍵時不能更新")

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", missing_student)
    monkeypatch.setattr(sessions.writes, "upgrade_session_stats", unexpected_upgrade)

    response = api.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))

    assert response.status_code == 400
    assert response.json() == {"detail": "找不到這位學生，成績沒有存進系統"}


def test_upgrade_with_a_later_ticket_is_rejected_as_conflict(api, monkeypatch, caplog):
    """覆寫用的票不是同一局開局那張（#235）：409，前端當成永久拒絕、移到被退回清單；記一筆警告。"""
    def duplicate_insert(**kwargs):
        raise pymysql.IntegrityError(1062, "duplicate")

    def refuse(**kwargs):
        raise sessions.writes.UpgradeTicketMismatch

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", duplicate_insert)
    monkeypatch.setattr(sessions.writes, "upgrade_session_stats", refuse)

    with caplog.at_level("WARNING", logger=sessions.logger.name):
        response = api.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert response.status_code == 409
    assert response.json() == {"detail": UPGRADE_REFUSED}
    warnings = [record.getMessage() for record in caplog.records if record.levelname == "WARNING"]
    assert len(warnings) == 1
    assert SUBMISSION_ID in warnings[0]


def test_upgrade_failure_is_reported_as_write_error(api, monkeypatch):
    def duplicate_insert(**kwargs):
        raise pymysql.IntegrityError(1062, "duplicate")

    def broken_upgrade(**kwargs):
        raise RuntimeError("host=secret-db")

    monkeypatch.setattr(sessions.writes, "insert_session_with_stats", duplicate_insert)
    monkeypatch.setattr(sessions.writes, "upgrade_session_stats", broken_upgrade)

    response = api.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert response.status_code == 500
    assert response.json() == {"detail": "資料庫寫入失敗"}
    assert "secret-db" not in response.text


# ---------------------------------------------------------------------------
# 實際寫入測試資料庫（需設定 TEST_DB_NAME）。
# ---------------------------------------------------------------------------


@pytest.fixture
def owner_client(client, db, login_as_student):
    db.insert_school("測試場域")
    _, headers = login_as_student(grade="G1", case_id="S03", school="測試場域")
    client.headers.update(headers)
    return client


def stored(db, session_id):
    rows = db.query(
        "SELECT a.start_time, a.end_time, r.stage, r.correct_count, r.level_accuracy, r.assets_used "
        "FROM assessment_result a JOIN eft_result r "
        "ON a.grade = r.grade AND a.case_id = r.case_id AND a.school = r.school AND a.uuid = r.uuid "
        "WHERE a.uuid = %s",
        [session_id],
    )
    assert len(rows) == 1, "同一場只能有一列"
    return rows[0]


def test_midway_then_final_keeps_one_row_with_final_stats(owner_client, db):
    midway = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))
    final = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert midway.status_code == final.status_code == 201
    session_id = midway.json()["sessionId"]
    assert final.json()["sessionId"] == session_id
    row = stored(db, session_id)
    assert row["stage"] == 6
    assert row["correct_count"] == 30
    assert row["level_accuracy"].count(",") == 5  # 六關都有正確率
    assert row["start_time"] == sessions.ms_to_datetime(START_MS)
    assert row["end_time"] == sessions.ms_to_datetime(FINAL_END_MS)
    assert db.query("SELECT COUNT(*) AS n FROM assessment_result") == [{"n": 1}]


def test_late_midway_does_not_overwrite_final(owner_client, db):
    final = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))
    late_midway = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))

    assert final.status_code == late_midway.status_code == 201
    row = stored(db, final.json()["sessionId"])
    assert row["stage"] == 6
    assert row["correct_count"] == 30
    assert row["end_time"] == sessions.ms_to_datetime(FINAL_END_MS)


def test_resending_midway_keeps_midway_stats(owner_client, db):
    first = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))
    again = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))

    assert first.status_code == again.status_code == 201
    row = stored(db, first.json()["sessionId"])
    assert row["stage"] == 3
    assert row["correct_count"] == 12
    assert db.query("SELECT COUNT(*) AS n FROM eft_result") == [{"n": 1}]


def test_different_plays_stay_separate_rows(owner_client, db):
    first = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))
    other_play = payload(3, MIDWAY_END_MS, correct=12, submission_id="7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d")
    second = owner_client.post("/api/sessions", json=with_ticket(other_play))

    assert first.status_code == second.status_code == 201
    assert first.json()["sessionId"] != second.json()["sessionId"]
    assert db.query("SELECT COUNT(*) AS n FROM assessment_result") == [{"n": 2}]


def as_dccs(body: dict) -> dict:
    """同一筆成績改成賽道攔截送：lessonId 與統計名稱換成 DCCS，submissionId 不變。"""
    body = json.loads(json.dumps(body))
    body["lessonId"] = "1140908_DCCS"
    for stat in body["data"]["stats"]:
        stat["apiname"] = stat["apiname"].replace("EFT_", "DCCS_")
    return body


def test_same_submission_id_for_another_game_is_rejected_not_dropped(owner_client, db):
    """場次 UUID 不含遊戲，另一款遊戲送同一個 submissionId 會撞到這一列（#192）。

    以前這時更新 0 列卻回 201，那筆成績無聲遺失；現在回 409，前端移到被退回清單，原本那一場不動。
    """
    eft = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))
    dccs = owner_client.post("/api/sessions", json=with_ticket(as_dccs(payload(6, FINAL_END_MS, correct=7))))

    assert eft.status_code == 201
    assert dccs.status_code == 409
    assert dccs.json() == {"detail": "這個 submissionId 已經用在另一款遊戲的成績"}
    assert stored(db, eft.json()["sessionId"])["correct_count"] == 30
    assert db.query("SELECT COUNT(*) AS n FROM dccs_result") == [{"n": 0}]


# 素材紀錄（#154）：中場先記到第 3 關看過的圖，打完用第 6 關的紀錄更新同一列。
MIDWAY_ASSETS = {"shown": ["a.png"], "fallback": None}
FINAL_ASSETS = {"shown": ["a.png", "b.png"], "fallback": None}


def test_assets_used_is_stored_and_upgraded_with_final(owner_client, db):
    midway = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12, assets=MIDWAY_ASSETS)))
    final = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30, assets=FINAL_ASSETS)))

    assert midway.status_code == final.status_code == 201
    row = stored(db, midway.json()["sessionId"])
    assert row["stage"] == 6
    assert row["assets_used"] == '{"shown":["a.png","b.png"],"fallback":null}'


def test_final_without_assets_keeps_midway_assets(owner_client, db):
    """中場是新版前端送的、打完時換成舊版（或第 6 關的 assets 格式壞掉）：保留中場的紀錄。"""
    midway = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12, assets=MIDWAY_ASSETS)))
    final = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert midway.status_code == final.status_code == 201
    row = stored(db, midway.json()["sessionId"])
    assert row["stage"] == 6
    assert row["assets_used"] == '{"shown":["a.png"],"fallback":null}'


def test_old_client_without_assets_stores_null(owner_client, db):
    response = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert response.status_code == 201
    assert stored(db, response.json()["sessionId"])["assets_used"] is None


def test_assets_with_chinese_names_round_trip(owner_client, db):
    assets = {"shown": ["貓-20261218.png", "builtin:箭頭00.png"], "fallback": "image-failed", "failed": ["狗.png"]}
    response = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30, assets=assets)))

    assert response.status_code == 201
    assert json.loads(stored(db, response.json()["sessionId"])["assets_used"]) == assets


# 收件時間（#140）：後端寫入時填，第 6 關覆寫第 3 關時跟著更新，重送同一筆不動。


def receipt(db, session_id):
    rows = db.query(
        "SELECT received_at, clock_correction_seconds, ticket_issued_at FROM assessment_result WHERE uuid = %s",
        [session_id],
    )
    assert len(rows) == 1
    return rows[0]


def _recent(value) -> bool:
    return value is not None and abs(value - datetime.now(timezone.utc).replace(tzinfo=None)) < timedelta(minutes=1)


def test_receipt_is_stored_on_insert(owner_client, db):
    response = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))

    assert response.status_code == 201
    row = receipt(db, response.json()["sessionId"])
    assert _recent(row["received_at"])
    assert row["clock_correction_seconds"] == 0
    assert _recent(row["ticket_issued_at"])


def test_receipt_is_updated_with_final_and_kept_on_resend(owner_client, db):
    opened = datetime.now(timezone.utc) - timedelta(days=1)
    midway = owner_client.post(
        "/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12), issued_at=opened)
    )
    session_id = midway.json()["sessionId"]
    ticket_time = receipt(db, session_id)["ticket_issued_at"]
    # 假裝第 3 關是一天前收到的。
    old = datetime(2026, 12, 18, 1, 2, 3)
    db.execute(
        "UPDATE assessment_result SET received_at = %s, clock_correction_seconds = 77 WHERE uuid = %s",
        [old, session_id],
    )

    resent = owner_client.post(
        "/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12), issued_at=opened)
    )
    assert resent.status_code == 201
    assert receipt(db, session_id) == {
        "received_at": old, "clock_correction_seconds": 77, "ticket_issued_at": ticket_time,
    }

    final = owner_client.post(
        "/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30), issued_at=opened)
    )
    assert final.status_code == 201
    row = receipt(db, session_id)
    assert _recent(row["received_at"])
    assert row["clock_correction_seconds"] == 0
    assert row["ticket_issued_at"] == ticket_time  # 開局票時間寫入後不改（#235）


# 覆寫要用同一局的票（#235）。同一局的各關卡共用開局那張票：留底的第 6 關可能等學生下次在同一台電腦登入
# （幾天、幾週後）才補送，照收。之後才為同一個 submissionId 重新拿的票，簽發比已存那一列的晚一小時以上，
# 不能覆寫：回 409，那一列不動。


def test_final_resent_weeks_later_with_the_same_ticket_is_accepted(owner_client, db):
    opened = datetime.now(timezone.utc) - timedelta(days=20)
    midway = owner_client.post(
        "/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12), issued_at=opened)
    )
    final = owner_client.post(
        "/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30), issued_at=opened)
    )

    assert midway.status_code == final.status_code == 201
    row = stored(db, midway.json()["sessionId"])
    assert row["stage"] == 6
    assert row["correct_count"] == 30


def test_final_with_a_ticket_issued_within_the_hour_is_accepted(owner_client, db):
    """同一局拿到兩張票（兩個拿票請求同時在路上），簽發時間差幾分鐘：照收。"""
    opened = datetime.now(timezone.utc) - timedelta(hours=2)
    midway = owner_client.post(
        "/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12), issued_at=opened)
    )
    final = owner_client.post(
        "/api/sessions",
        json=with_ticket(payload(6, FINAL_END_MS, correct=30), issued_at=opened + timedelta(minutes=59)),
    )

    assert midway.status_code == final.status_code == 201
    assert stored(db, midway.json()["sessionId"])["stage"] == 6


def test_final_with_a_ticket_fetched_later_is_refused(owner_client, db):
    opened = datetime.now(timezone.utc) - timedelta(days=20)
    midway = owner_client.post(
        "/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12), issued_at=opened)
    )
    session_id = midway.json()["sessionId"]
    before = receipt(db, session_id)

    forged = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert forged.status_code == 409
    assert forged.json() == {"detail": UPGRADE_REFUSED}
    row = stored(db, session_id)
    assert row["stage"] == 3
    assert row["correct_count"] == 12
    assert row["end_time"] == sessions.ms_to_datetime(MIDWAY_END_MS)
    assert receipt(db, session_id) == before


def test_final_is_refused_when_the_stored_row_has_no_ticket_time(owner_client, db):
    """#140 之前寫入的列沒有開局票時間，認不出是不是同一局：不覆寫。"""
    midway = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))
    session_id = midway.json()["sessionId"]
    db.execute("UPDATE assessment_result SET ticket_issued_at = NULL WHERE uuid = %s", [session_id])

    final = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30)))

    assert final.status_code == 409
    assert final.json() == {"detail": UPGRADE_REFUSED}
    row = stored(db, session_id)
    assert row["stage"] == 3
    assert row["correct_count"] == 12
    assert receipt(db, session_id)["ticket_issued_at"] is None


def test_resending_a_saved_stage_with_a_later_ticket_changes_nothing(owner_client, db):
    """沒有比已存的高就不是覆寫，不看票：照舊回 201、不動那一列。"""
    opened = datetime.now(timezone.utc) - timedelta(days=20)
    final = owner_client.post(
        "/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=30), issued_at=opened)
    )
    resent = owner_client.post("/api/sessions", json=with_ticket(payload(6, FINAL_END_MS, correct=1)))
    late_midway = owner_client.post("/api/sessions", json=with_ticket(payload(3, MIDWAY_END_MS, correct=12)))

    assert final.status_code == resent.status_code == late_midway.status_code == 201
    row = stored(db, final.json()["sessionId"])
    assert row["stage"] == 6
    assert row["correct_count"] == 30
