"""既有端點的行為測試。

鎖住既有行為：重構改到行為時，這裡的測試會失敗。時間是 ISO 8601 UTC、結尾帶 Z，缺結束時間是 null（#196）。

/report 需要 Authorization header。
各請求使用 login_as_teacher fixture 登入「測試場域」的老師並取得 headers。
測試驗證回應結構、篩選與排序。帳號與密碼登入設計見 ../docs/adr/0004-teacher-student-password-login.md。
"""

from __future__ import annotations

from datetime import datetime

import pytest


def test_root_redirects_to_login_page(client):
    response = client.get("/", follow_redirects=False)

    assert response.status_code == 307
    assert response.headers["location"] == "/app/Home/index.html"


@pytest.mark.parametrize(
    "path",
    [
        "/api/schools",
        "/api/schools/A/teachers",
        "/api/teachers/1/students",
        "/api/students",
        "/api/students/G1_S03/sessions",
        "/api/games",
    ],
)
def test_removed_endpoints_are_gone(client, path):
    """這幾支沒有人用，#198 刪掉了；不要悄悄長回來。"""
    assert client.get(path).status_code == 404


def test_health_returns_ok(client):
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.parametrize("password_variable", ["DB_PASSWORD", "DB_WRITE_PASSWORD"])
def test_health_fails_when_a_database_account_cannot_connect(
    client, monkeypatch, password_variable
):
    """Railway 等 /health 回 200 才把新版換上去（#198）：讀取或寫入帳號連不上的版本不能上線。"""
    monkeypatch.setenv(password_variable, "wrong-password")

    response = client.get("/health")

    assert response.status_code == 500
    # 回應不帶資料庫的錯誤內容（主機、帳號）。
    assert response.json() == {"detail": "資料庫查詢失敗"}


def test_report_record_carries_session_fields(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1",
        "S03",
        "測試場域",
        uuid="u1",
        game_type="DCCS",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
        end_time=datetime(2026, 7, 1, 9, 30, 0),
        current_day=1,
    )

    response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )

    assert response.status_code == 200
    body = response.json()
    assert (body["studentKey"], body["grade"], body["caseId"], body["school"]) == (
        "G1_S03", "G1", "S03", "測試場域"
    )
    assert body["records"] == [
        {
            "sessionId": "u1",
            "gameType": "DCCS",
            "mode": "single",
            "currentDay": 1,
            "startTime": "2026-07-01T09:00:00Z",
            "endTime": "2026-07-01T09:30:00Z",
            "stats": None,
        }
    ]


def test_report_rejects_malformed_student_key(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    response = client.get(
        "/api/students/G1/report", params={"school": "測試場域"}, headers=headers
    )

    assert response.status_code == 400
    assert "studentKey" in response.json()["detail"]


def test_report_of_unknown_student_is_empty_not_404(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    response = client.get(
        "/api/students/G9_S99/report", params={"school": "測試場域"}, headers=headers
    )

    assert response.status_code == 200
    assert response.json()["totalSessions"] == 0
    assert response.json()["records"] == []


def test_unfinished_session_end_time_is_null(client, db, login_as_teacher):
    """end_time 為 NULL 時，報表的 endTime 是 null（#196）。"""
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1",
        "S03",
        "測試場域",
        uuid="u1",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
        end_time=None,
    )

    response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )

    assert response.json()["records"][0]["endTime"] is None


def test_report_filters_by_game_type_and_normalizes_tgame(client, db, login_as_teacher):
    """Unity 傳入 TGame，資料庫儲存為 TGAME，回應使用 TGame。"""
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u1", game_type="TGAME",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
    )
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u2", game_type="DCCS",
        start_time=datetime(2026, 7, 2, 9, 0, 0),
    )

    response = client.get(
        "/api/students/G1_S03/report",
        params={"school": "測試場域", "game_type": "TGame"},
        headers=headers,
    )

    sessions = response.json()["records"]
    assert len(sessions) == 1
    assert sessions[0]["sessionId"] == "u1"
    assert sessions[0]["gameType"] == "TGame"
    assert sessions[0]["mode"] == "single"


def test_report_includes_stats_and_summary(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u1", game_type="DCCS",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
        end_time=datetime(2026, 7, 1, 9, 30, 0),
    )
    db.insert_result(
        "dccs_result", "G1", "S03", "測試場域", "u1",
        correct_count=8, wrong_count=2, accuracy=0.8, duration=12000.0, stage=10,
    )

    response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )

    assert response.status_code == 200
    body = response.json()
    assert body["totalSessions"] == 1
    assert body["records"][0]["stats"] == {
        "correctCount": 8,
        "wrongCount": 2,
        "accuracy": 0.8,
        "duration": 12000.0,
        "stage": 10,
        "levelAccuracy": None,
        "avgReactionMs": None,
        "questionCount": None,
        "aimRatio": None,
        "focusMs": None,
    }
    assert body["summaryByGame"] == [
        {
            "gameType": "DCCS",
            "mode": "single",
            "sessionCount": 1,
            "totalCorrect": 8,
            "totalWrong": 2,
            "avgAccuracy": 0.8,
            "totalDuration": 12000.0,
        }
    ]


def test_report_session_without_stats_row_has_null_stats(client, db, login_as_teacher):
    """assessment_result 包含場次資料，但明細表沒有對應列。"""
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u1", game_type="DCCS",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
    )

    response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )

    body = response.json()
    assert body["records"][0]["stats"] is None
    assert body["summaryByGame"] == [
        {
            "gameType": "DCCS",
            "mode": "single",
            "sessionCount": 1,
            "totalCorrect": 0,
            "totalWrong": 0,
            "avgAccuracy": 0.0,
            "totalDuration": 0.0,
        }
    ]


def test_report_records_are_ordered_by_start_time_descending(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="old",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
    )
    db.insert_session(
        "G1", "S03", "測試場域", uuid="new",
        start_time=datetime(2026, 7, 8, 9, 0, 0),
    )

    response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )

    ids = [s["sessionId"] for s in response.json()["records"]]
    assert ids == ["new", "old"]


def test_report_db_error_returns_500_without_leaking_exception(
    client, db, login_as_teacher, break_query
):
    _, headers = login_as_teacher(school="測試場域")
    break_query("fetch_assessment_rows")

    response = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    )

    assert response.status_code == 500
    assert response.json() == {"detail": "資料庫查詢失敗"}
    assert "203.0.113.10" not in response.text


def test_report_includes_trends_ascending_by_time(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u_old", game_type="DCCS",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
    )
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u_new", game_type="DCCS",
        start_time=datetime(2026, 7, 8, 9, 0, 0),
    )
    db.insert_result(
        "dccs_result", "G1", "S03", "測試場域", "u_old",
        correct_count=8, wrong_count=2, accuracy=0.8, duration=12000.0, stage=10,
    )
    db.insert_result(
        "dccs_result", "G1", "S03", "測試場域", "u_new",
        correct_count=15, wrong_count=1, accuracy=0.95, duration=9000.0, stage=12,
    )

    body = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    ).json()

    assert body["trends"] == [
        {
            "gameType": "DCCS",
            "mode": "single",
            "items": [
                {
                    "type": "correctCount",
                    "stats": [
                        {"time": "2026-07-01T09:00:00Z", "value": 8},
                        {"time": "2026-07-08T09:00:00Z", "value": 15},
                    ],
                },
                {
                    "type": "wrongCount",
                    "stats": [
                        {"time": "2026-07-01T09:00:00Z", "value": 2},
                        {"time": "2026-07-08T09:00:00Z", "value": 1},
                    ],
                },
                {
                    "type": "accuracy",
                    "stats": [
                        {"time": "2026-07-01T09:00:00Z", "value": 0.8},
                        {"time": "2026-07-08T09:00:00Z", "value": 0.95},
                    ],
                },
            ],
        }
    ]


def _seed_single_and_double_dat(db):
    """DAT 單人模式有三場，雙人模式有兩場，各場皆包含 stats。"""
    db.insert_student("G1", "S03", "測試場域")
    for i in range(3):
        uuid = f"s{i}"
        db.insert_session(
            "G1", "S03", "測試場域", uuid=uuid, game_type="DAT", mode="single",
            start_time=datetime(2026, 7, 1 + i, 9, 0, 0),
        )
        db.insert_result(
            "dat_result", "G1", "S03", "測試場域", uuid,
            correct_count=5 + i, wrong_count=2, accuracy=0.7, duration=1000.0, stage=10,
        )
    for i in range(2):
        uuid = f"d{i}"
        db.insert_session(
            "G1", "S03", "測試場域", uuid=uuid, game_type="DAT", mode="double",
            pair_id="pair-x", start_time=datetime(2026, 7, 10 + i, 9, 0, 0),
        )
        db.insert_result(
            "dat_result", "G1", "S03", "測試場域", uuid,
            correct_count=9, wrong_count=1, accuracy=0.9, duration=1000.0, stage=10,
        )


def test_report_summary_splits_single_and_double(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    _seed_single_and_double_dat(db)

    body = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    ).json()

    summary = {(s["gameType"], s["mode"]): s for s in body["summaryByGame"]}
    assert summary[("DAT", "single")]["sessionCount"] == 3
    assert summary[("DAT", "double")]["sessionCount"] == 2
    assert [r["mode"] for r in body["records"]].count("double") == 2


def test_report_trends_split_by_mode_contain_only_that_mode(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    _seed_single_and_double_dat(db)

    body = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    ).json()

    trends = {(t["gameType"], t["mode"]): t for t in body["trends"]}
    single_correct = next(
        i for i in trends[("DAT", "single")]["items"] if i["type"] == "correctCount"
    )
    assert [p["value"] for p in single_correct["stats"]] == [5, 6, 7]
    double_correct = next(
        i for i in trends[("DAT", "double")]["items"] if i["type"] == "correctCount"
    )
    assert [p["value"] for p in double_correct["stats"]] == [9, 9]


def test_report_mode_filter_returns_only_that_mode(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    _seed_single_and_double_dat(db)

    body = client.get(
        "/api/students/G1_S03/report",
        params={"school": "測試場域", "mode": "double"},
        headers=headers,
    ).json()

    assert {r["mode"] for r in body["records"]} == {"double"}
    assert [(s["gameType"], s["mode"]) for s in body["summaryByGame"]] == [
        ("DAT", "double")
    ]


def test_report_game_type_and_mode_filters_combine(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    _seed_single_and_double_dat(db)
    db.insert_session(
        "G1", "S03", "測試場域", uuid="dccs1", game_type="DCCS", mode="single",
        start_time=datetime(2026, 8, 1, 9, 0, 0),
    )

    body = client.get(
        "/api/students/G1_S03/report",
        params={"school": "測試場域", "game_type": "DAT", "mode": "single"},
        headers=headers,
    ).json()

    assert body["totalSessions"] == 3
    assert {(s["gameType"], s["mode"]) for s in body["summaryByGame"]} == {
        ("DAT", "single")
    }


def test_report_session_without_stats_has_empty_trends(client, db, login_as_teacher):
    _, headers = login_as_teacher(school="測試場域")
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="u1", game_type="DCCS",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
    )  # 無對應 dccs_result 列

    body = client.get(
        "/api/students/G1_S03/report", params={"school": "測試場域"}, headers=headers
    ).json()

    assert body["trends"] == []
