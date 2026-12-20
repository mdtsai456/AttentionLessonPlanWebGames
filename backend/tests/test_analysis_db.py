"""分析匯出用真的資料庫：整份匯出讀的是同一個時間點的資料（#192）。

假資料的測試在 test_analysis.py。
"""

from __future__ import annotations

from datetime import datetime

import queries
from converters import format_datetime

SECRET = "s3cret-" + "a" * 33
PATH = "/api/analysis/T001+02750963/records"
MIDWAY_END = datetime(2026, 12, 1, 9, 3, 0)
FINAL_END = datetime(2026, 12, 1, 9, 6, 0)


def test_export_does_not_mix_rows_and_stats_from_different_moments(client, db, monkeypatch):
    """讀完場次列、還沒讀各關統計時，第 6 關的成績剛好寫進來。

    以前每段查詢各開一條連線，會拿到第 3 關的結束時間配上第 6 關的統計；
    現在整份匯出在同一個交易的快照裡讀，兩者都是第 3 關的。
    """
    monkeypatch.setenv("ANALYSIS_API_KEY", SECRET)
    db.insert_school("KMU")
    db.insert_teacher("吳老師", "KMU", account="T001")
    db.insert_student("G1", "S01", "KMU")
    db.insert_session("G1", "S01", "KMU", "play-1", game_type="EFT", end_time=MIDWAY_END)
    db.insert_result(
        "eft_result", "G1", "S01", "KMU", "play-1",
        correct_count=12, wrong_count=2, accuracy=0.8, duration=180000, stage=3,
    )
    read_rows = queries.fetch_school_session_rows

    def final_arrives_after_rows(*args, **kwargs):
        rows = read_rows(*args, **kwargs)
        db.execute(
            "UPDATE eft_result AS r JOIN assessment_result AS a "
            "ON a.grade = r.grade AND a.case_id = r.case_id AND a.school = r.school AND a.uuid = r.uuid "
            "SET r.stage = 6, r.correct_count = 30, a.end_time = %s WHERE a.uuid = 'play-1'",
            [FINAL_END],
        )
        return rows

    monkeypatch.setattr(queries, "fetch_school_session_rows", final_arrives_after_rows)

    response = client.get(PATH, headers={"X-Analysis-Key": SECRET})

    assert response.status_code == 200
    [record] = response.json()["students"][0]["records"]
    assert record["endTime"] == format_datetime(MIDWAY_END)
    assert (record["stats"]["stage"], record["stats"]["correctCount"]) == (3, 12)
