"""分析匯出 GET /api/analysis/{老師帳號}+統編/records 的測試。

不存取資料庫：queries 的查詢函式以 monkeypatch 換成固定資料。
"""

from __future__ import annotations

import logging
from contextlib import contextmanager
from datetime import datetime

import pymysql
import pytest
from fastapi.testclient import TestClient

import main
import queries
from routers import analysis

SECRET = "s3cret-" + "a" * 33
PATH = "/api/analysis/T001+02750963/records"

TEACHERS = {
    "T001": {"teacher_id": 1, "name": "吳老師", "school": "KMU", "password_hash": "hash"},
}
ROSTER = [
    {"grade": "G1", "case_id": "S01", "school": "KMU", "session_count": 2, "last_played_at": None},
    {"grade": "G1", "case_id": "S02", "school": "KMU", "session_count": 0, "last_played_at": None},
    {"grade": "G2", "case_id": "S04", "school": "KMU", "session_count": 1, "last_played_at": None},
]


def session_row(grade, case_id, uuid, *, game="DAT", mode="single", pair_id=None, day=1, hour=1):
    return {
        "grade": grade,
        "case_id": case_id,
        "uuid": uuid,
        "game_type": game,
        "mode": mode,
        "pair_id": pair_id,
        "current_day": day,
        "start_time": datetime(2026, 12, 1, hour, 0, 0),
        "end_time": datetime(2026, 12, 1, hour, 6, 0),
    }


SESSIONS = [
    {
        **session_row("G1", "S01", "a-new", game="EFT", mode="double", pair_id="pair-1", hour=5),
        "received_at": datetime(2026, 12, 1, 5, 6, 3),
        "clock_correction_seconds": -1800,
        "ticket_issued_at": datetime(2026, 12, 1, 4, 59, 58),
    },
    session_row("G1", "S01", "a-old", hour=2),
    session_row("G2", "S04", "b-1", game="EFT", mode="double", pair_id="pair-1", day=3, hour=5),
]
DETAILS = {
    "a-old": {
        "correct_count": 9, "wrong_count": 1, "accuracy": 0.9, "duration": 90000, "stage": 6,
        "level_accuracy": "1,0.8,0.9", "avg_reaction_ms": 640, "question_count": 10,
        "aim_ratio": 0.5, "focus_ms": 30000,
    },
}


SNAPSHOT = object()  # 假的快照連線


@pytest.fixture
def db(monkeypatch):
    """假資料庫；回傳的 dict 記錄各查詢收到的場域，以及在哪條連線上查的。"""
    seen: dict[str, object] = {}

    @contextmanager
    def snapshot():
        yield SNAPSHOT

    def teacher(account, connection=None):
        seen.setdefault("connections", []).append(connection)
        return TEACHERS.get(account)

    def roster(school, connection=None):
        seen["roster"] = school
        seen.setdefault("connections", []).append(connection)
        return ROSTER

    def sessions(school, connection=None):
        seen["sessions"] = school
        seen.setdefault("connections", []).append(connection)
        return SESSIONS

    def stats(rows, school, connection=None):
        seen["stats"] = school
        seen.setdefault("connections", []).append(connection)
        return DETAILS

    monkeypatch.setattr(queries, "read_snapshot", snapshot)
    monkeypatch.setattr(queries, "fetch_teacher_by_account", teacher)
    monkeypatch.setattr(queries, "fetch_students", roster)
    monkeypatch.setattr(queries, "fetch_school_session_rows", sessions)
    monkeypatch.setattr(queries, "fetch_stats_for_rows", stats)
    return seen


@pytest.fixture
def api(monkeypatch, db):
    monkeypatch.setenv("ANALYSIS_API_KEY", SECRET)
    with TestClient(main.app) as client:
        yield client


def call(client, path=PATH, key=SECRET):
    return client.get(path, headers={} if key is None else {"X-Analysis-Key": key})


# 通關碼


@pytest.mark.parametrize("configured", [None, "", "02750963", "x" * 31])
def test_disabled_without_a_long_enough_key(monkeypatch, db, configured):
    if configured is None:
        monkeypatch.delenv("ANALYSIS_API_KEY", raising=False)
    else:
        monkeypatch.setenv("ANALYSIS_API_KEY", configured)
    with TestClient(main.app) as client:
        assert call(client, key=configured or "anything").status_code == 404
    assert db == {}


@pytest.mark.parametrize("key", [None, "", "wrong-" + "b" * 34, SECRET[:-1]])
def test_wrong_or_missing_key_gets_401_and_no_data(api, db, key):
    response = call(api, key=key)

    assert response.status_code == 401
    assert "students" not in response.text
    assert db == {}


def test_key_in_query_string_is_not_accepted(api):
    assert api.get(f"{PATH}?key={SECRET}").status_code == 401


# 識別：老師帳號+統編


@pytest.mark.parametrize(
    "probe",
    [
        "T001",  # 沒有統編
        "T001+",  # 統編空白
        "T001+12345678",  # 統編不符
        "T001+027509630",  # 統編多一碼
        "+02750963",  # 沒有老師帳號
        "T999+02750963",  # 查無老師
        "T001+02750963+x",  # 多餘的段落
        "T001 02750963",  # 空白不是加號
    ],
)
def test_unrecognised_probe_is_404_without_detail(api, probe):
    response = call(api, path=f"/api/analysis/{probe}/records")

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


def test_percent_encoded_plus_works(api):
    assert call(api, path="/api/analysis/T001%2B02750963/records").status_code == 200


# 回應內容


def test_exports_whole_school_roster_with_sessions(api, db):
    response = call(api)

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert (db["roster"], db["sessions"], db["stats"]) == ("KMU", "KMU", "KMU")
    # 老師、名冊、場次、各關統計都在同一個快照連線上查（#192）。
    assert db["connections"] == [SNAPSHOT] * 4

    body = response.json()
    assert body["probeId"] == "T001+02750963"
    assert body["school"] == "KMU"
    assert body["studentCount"] == 3
    assert body["totalSessions"] == 3
    assert [s["studentKey"] for s in body["students"]] == ["G1_S01", "G1_S02", "G2_S04"]

    first, idle, last = body["students"]
    assert [r["sessionId"] for r in first["records"]] == ["a-new", "a-old"]
    assert first["sessionCount"] == 2
    assert idle == {
        "studentKey": "G1_S02", "grade": "G1", "caseId": "S02", "sessionCount": 0, "records": [],
    }
    assert last["records"][0]["currentDay"] == 3

    old = first["records"][1]
    assert old["gameType"] == "DAT"
    assert old["startTime"] == "2026-12-01T02:00:00Z"
    assert old["stats"]["levelAccuracy"] == [1.0, 0.8, 0.9]
    assert old["stats"]["focusMs"] == 30000
    assert first["records"][0]["stats"] is None  # 沒有明細列的舊場次


def test_teacher_name_is_not_exported(api):
    text = call(api).text

    assert "吳老師" not in text
    assert "teacherName" not in text
    assert "hash" not in text


def test_double_sessions_carry_pair_id_so_partners_can_be_matched(api):
    students = call(api).json()["students"]
    by_session = {r["sessionId"]: r for s in students for r in s["records"]}

    assert by_session["a-new"]["pairId"] == by_session["b-1"]["pairId"] == "pair-1"
    assert by_session["a-old"]["pairId"] is None


def test_server_receipt_times_are_exported_and_null_for_older_sessions(api):
    """#140：收件時間、校正秒數、開局票簽發時間照存的值匯出；欄位上線前的場次是 null。"""
    students = call(api).json()["students"]
    by_session = {r["sessionId"]: r for s in students for r in s["records"]}

    new = by_session["a-new"]
    assert new["receivedAt"] == "2026-12-01T05:06:03Z"
    assert new["clockCorrectionSeconds"] == -1800
    assert new["ticketIssuedAt"] == "2026-12-01T04:59:58Z"
    old = by_session["a-old"]
    assert (old["receivedAt"], old["clockCorrectionSeconds"], old["ticketIssuedAt"]) == (None, None, None)


def test_sessions_of_students_missing_from_roster_are_still_exported(api, monkeypatch):
    monkeypatch.setattr(queries, "fetch_students", lambda school, connection=None: ROSTER[:1])

    body = call(api).json()

    assert [s["studentKey"] for s in body["students"]] == ["G1_S01", "G2_S04"]
    assert body["totalSessions"] == 3


def test_database_failure_is_a_generic_500(api, monkeypatch):
    def boom(school, connection=None):
        raise pymysql.OperationalError(1045, "Access denied for user 'app_ro'@'10.0.0.1'")

    monkeypatch.setattr(queries, "fetch_school_session_rows", boom)
    response = call(api)

    assert response.status_code == 500
    assert "app_ro" not in response.text


# 存取紀錄


def test_successful_export_is_logged_without_the_key(api, caplog):
    with caplog.at_level(logging.INFO, logger=analysis.access_log.name):
        call(api)

    lines = [r.getMessage() for r in caplog.records if r.name == analysis.access_log.name]
    assert len(lines) == 1
    assert "account=T001" in lines[0] and "school=KMU" in lines[0]
    assert "students=3" in lines[0] and "sessions=3" in lines[0]
    assert SECRET not in caplog.text


def test_rejected_key_is_logged_without_either_key(api, caplog):
    attempt = "guess-" + "z" * 34
    with caplog.at_level(logging.INFO, logger=analysis.access_log.name):
        call(api, key=attempt)

    lines = [r.getMessage() for r in caplog.records if r.name == analysis.access_log.name]
    assert len(lines) == 1 and "通關碼錯誤" in lines[0]
    assert attempt not in caplog.text and SECRET not in caplog.text


@pytest.mark.parametrize("probe", ["T001+99999999", "T001", "+02750963"])
def test_malformed_probe_is_logged_without_echoing_it(api, caplog, probe):
    with caplog.at_level(logging.INFO, logger=analysis.access_log.name):
        response = call(api, path=f"/api/analysis/{probe}/records")

    assert response.status_code == 404
    lines = [r.getMessage() for r in caplog.records if r.name == analysis.access_log.name]
    assert len(lines) == 1 and "識別格式或統編不符" in lines[0]
    assert f"probe_len={len(probe)}" in lines[0]


def test_export_log_records_forwarded_address_behind_proxy(api, caplog):
    """轉送主機後面，連線位址看不出是誰，所以把 X-Forwarded-For 一起記下來。"""
    with caplog.at_level(logging.INFO, logger=analysis.access_log.name):
        response = api.get(
            PATH, headers={"X-Analysis-Key": SECRET, "X-Forwarded-For": "203.0.113.7, 10.0.0.1"}
        )

    assert response.status_code == 200
    lines = [r.getMessage() for r in caplog.records if r.name == analysis.access_log.name]
    assert "forwarded='203.0.113.7, 10.0.0.1'" in lines[-1]


def test_forwarded_address_cannot_forge_another_log_line(api, caplog):
    forged = "1.2.3.4\tanalysis.access INFO ip=9.9.9.9 " + "x" * 500
    with caplog.at_level(logging.INFO, logger=analysis.access_log.name):
        api.get(PATH, headers={"X-Analysis-Key": SECRET, "X-Forwarded-For": forged})

    line = [r.getMessage() for r in caplog.records if r.name == analysis.access_log.name][-1]
    assert "\t" not in line and "\n" not in line
    assert len(line) < 500
