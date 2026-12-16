"""GET /api/analysis/{probeId}/records：分析用的整批匯出。

不存取資料庫：查詢函式都換成假資料，驗證通關碼、識別格式與回應組裝。
"""

from __future__ import annotations

from datetime import datetime

import pytest
from fastapi.testclient import TestClient

import main
import queries
from routers import analysis

KEY = "k" * 40
URL = "/api/analysis/T001+02750963/records"

TEACHER = {"teacher_id": 1, "name": "吳老師", "school": "KMU", "password_hash": "x"}
STUDENTS = [
    {"grade": "G1", "case_id": "S001", "school": "KMU", "session_count": 2, "last_played_at": None},
    {"grade": "G1", "case_id": "S002", "school": "KMU", "session_count": 0, "last_played_at": None},
    {"grade": "G2", "case_id": "S004", "school": "KMU", "session_count": 1, "last_played_at": None},
]


def row(grade, case_id, uuid, game_type="DAT", day=1, hour=1):
    return {
        "grade": grade, "case_id": case_id, "school": "KMU", "uuid": uuid,
        "game_type": game_type, "mode": "single", "pair_id": None, "current_day": day,
        "start_time": datetime(2026, 12, 1, hour), "end_time": datetime(2026, 12, 1, hour, 5),
    }


ROWS = [
    row("G1", "S001", "u2", hour=3),
    row("G1", "S001", "u1", game_type="EFT", hour=2),
    row("G2", "S004", "u3", game_type="TGAME", day=2),
]
STATS = {
    "u1": {"correct_count": 8, "wrong_count": 2, "accuracy": 0.8, "duration": 60000, "stage": 3,
           "level_accuracy": "0.9,0.8,0.7", "avg_reaction_ms": 500, "question_count": 10,
           "aim_ratio": None, "focus_ms": None},
}


@pytest.fixture
def fake_db(monkeypatch):
    calls = {}
    monkeypatch.setattr(queries, "fetch_teacher_by_account",
                        lambda account: TEACHER if account == "T001" else None)

    def students(school):
        calls["students"] = school
        return STUDENTS

    def school_rows(school):
        calls["rows"] = school
        return ROWS

    monkeypatch.setattr(queries, "fetch_students", students)
    monkeypatch.setattr(queries, "fetch_school_assessment_rows", school_rows)
    monkeypatch.setattr(queries, "fetch_stats_for_rows", lambda rows: STATS)
    return calls


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv(analysis.ANALYSIS_KEY_ENV, KEY)
    with TestClient(main.app) as test_client:
        yield test_client


def get(client, url=URL, key=KEY):
    headers = {"X-Analysis-Key": key} if key is not None else {}
    return client.get(url, headers=headers)


# 通關碼


def test_endpoint_is_off_when_key_is_not_set(monkeypatch, fake_db):
    monkeypatch.delenv(analysis.ANALYSIS_KEY_ENV, raising=False)
    with TestClient(main.app) as client:
        assert get(client).status_code == 404


def test_endpoint_is_off_when_key_is_too_short(monkeypatch, fake_db):
    """誤把統編或短數字設成通關碼時不啟用。"""
    monkeypatch.setenv(analysis.ANALYSIS_KEY_ENV, "02750963")
    with TestClient(main.app) as client:
        assert get(client, key="02750963").status_code == 404


def test_missing_key_is_rejected(client, fake_db):
    assert get(client, key=None).status_code == 401


def test_wrong_key_is_rejected(client, fake_db):
    assert get(client, key="x" * 40).status_code == 401
    assert "rows" not in fake_db  # 通關碼錯就不查資料


# 老師帳號+統編


@pytest.mark.parametrize(
    "url",
    [
        "/api/analysis/T001/records",  # 沒有統編
        "/api/analysis/T001+12345678/records",  # 統編不符
        "/api/analysis/+02750963/records",  # 沒有老師帳號
        "/api/analysis/T999+02750963/records",  # 查無老師
    ],
)
def test_bad_probe_id_is_not_found(client, fake_db, url):
    assert get(client, url=url).status_code == 404


def test_encoded_plus_is_accepted(client, fake_db):
    assert get(client, url="/api/analysis/T001%2B02750963/records").status_code == 200


# 回應內容


def test_returns_every_student_of_the_teachers_school_with_their_records(client, fake_db):
    response = get(client)

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert fake_db == {"students": "KMU", "rows": "KMU"}
    body = response.json()
    assert body["probeId"] == "T001+02750963"
    assert body["teacherAccount"] == "T001"
    assert body["teacherName"] == "吳老師"
    assert body["school"] == "KMU"
    assert body["studentCount"] == 3
    assert body["totalSessions"] == 3

    by_key = {s["studentKey"]: s for s in body["students"]}
    assert list(by_key) == ["G1_S001", "G1_S002", "G2_S004"]
    assert [r["sessionId"] for r in by_key["G1_S001"]["records"]] == ["u2", "u1"]
    assert by_key["G1_S001"]["sessionCount"] == 2
    assert by_key["G1_S002"] == {
        "studentKey": "G1_S002", "grade": "G1", "caseId": "S002", "school": "KMU",
        "sessionCount": 0, "records": [],
    }
    assert by_key["G2_S004"]["records"][0]["gameType"] == "TGame"
    assert by_key["G2_S004"]["records"][0]["currentDay"] == 2

    eft = by_key["G1_S001"]["records"][1]
    assert eft["stats"]["correctCount"] == 8
    assert eft["stats"]["levelAccuracy"] == [0.9, 0.8, 0.7]
    assert by_key["G1_S001"]["records"][0]["stats"] is None  # 沒有明細列的場次


def test_database_error_returns_generic_500(client, fake_db, monkeypatch):
    def broken(school):
        raise RuntimeError("connection to 10.0.0.1 failed")

    monkeypatch.setattr(queries, "fetch_school_assessment_rows", broken)
    response = get(client)

    assert response.status_code == 500
    assert "10.0.0.1" not in response.text
