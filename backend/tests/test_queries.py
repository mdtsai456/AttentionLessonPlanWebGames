"""queries 的 SQL 行為測試。需要測試資料庫。"""

from __future__ import annotations

from datetime import datetime

import queries


def test_fetch_assessment_rows_returns_only_matching_student(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_student("G1", "S04", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="u1")
    db.insert_session("G1", "S04", "測試場域", uuid="u2")

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")

    assert [row["uuid"] for row in rows] == ["u1"]


def test_fetch_assessment_rows_filters_by_game_type(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="u1", game_type="DCCS")
    db.insert_session("G1", "S03", "測試場域", uuid="u2", game_type="TGAME")

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域", game_type="TGAME")

    assert [row["uuid"] for row in rows] == ["u2"]


def test_fetch_assessment_rows_orders_by_start_time_descending(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="old", start_time=datetime(2026, 7, 1, 9, 0, 0)
    )
    db.insert_session(
        "G1", "S03", "測試場域", uuid="new", start_time=datetime(2026, 7, 8, 9, 0, 0)
    )

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")

    assert [row["uuid"] for row in rows] == ["new", "old"]


def test_fetch_assessment_rows_filters_by_mode(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="s1", game_type="DAT", mode="single")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="d1", game_type="DAT",
        mode="double", pair_id="p1",
    )

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域", mode="double")

    assert [row["uuid"] for row in rows] == ["d1"]


def test_fetch_assessment_rows_combines_game_type_and_mode_filters(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="dat_s", game_type="DAT", mode="single")
    db.insert_session("G1", "S03", "測試場域", uuid="dat_d", game_type="DAT", mode="double")
    db.insert_session("G1", "S03", "測試場域", uuid="dccs_s", game_type="DCCS", mode="single")

    rows = queries.fetch_assessment_rows(
        "G1", "S03", "測試場域", game_type="DAT", mode="single"
    )

    assert [row["uuid"] for row in rows] == ["dat_s"]


def test_fetch_stats_for_rows_groups_by_game_type_across_tables(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="u1", game_type="DCCS")
    db.insert_session("G1", "S03", "測試場域", uuid="u2", game_type="TGAME")
    db.insert_result(
        "dccs_result", "G1", "S03", "測試場域", "u1",
        correct_count=8, wrong_count=2, accuracy=0.8, duration=1000.0, stage=10,
    )
    db.insert_result(
        "tgame_result", "G1", "S03", "測試場域", "u2",
        correct_count=5, wrong_count=1, accuracy=0.83, duration=2000.0, stage=6,
    )

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    stats = queries.fetch_stats_for_rows(rows, "測試場域")

    assert set(stats) == {"u1", "u2"}
    assert stats["u1"]["correct_count"] == 8
    assert stats["u2"]["correct_count"] == 5


def test_fetch_stats_for_one_student_reads_only_that_student_by_primary_key(db):
    """只給場域查的話，每查一位學生就掃一次整張表。"""
    db.insert_student("G1", "S03", "測試場域")
    db.insert_student("G1", "S04", "測試場域")
    for case_id in ("S03", "S04"):
        for number in range(30):
            uuid = f"{case_id}-{number}"
            db.insert_session("G1", case_id, "測試場域", uuid=uuid, game_type="DCCS")
            db.insert_result("dccs_result", "G1", case_id, "測試場域", uuid, correct_count=number)

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    stats = queries.fetch_stats_for_rows(rows, "測試場域", student=("G1", "S03"))

    assert {uuid: row["correct_count"] for uuid, row in stats.items()} == {f"S03-{n}": n for n in range(30)}
    plan = db.query(
        "EXPLAIN SELECT uuid FROM dccs_result WHERE grade = %s AND case_id = %s AND school = %s",
        ["G1", "S03", "測試場域"],
    )
    assert plan[0]["key"] == "PRIMARY" and plan[0]["type"] in ("range", "ref")


def test_fetch_stats_for_rows_leaves_out_other_schools(db):
    for school in ("測試場域", "別的場域"):
        db.insert_student("G1", "S03", school)
        db.insert_session("G1", "S03", school, uuid=f"u-{school}", game_type="DCCS")
        db.insert_result("dccs_result", "G1", "S03", school, f"u-{school}", correct_count=1)

    rows = queries.fetch_school_session_rows("測試場域")

    assert set(queries.fetch_stats_for_rows(rows, "測試場域")) == {"u-測試場域"}


def test_fetch_stats_for_rows_skips_sessions_without_stats_row(db):
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="u1", game_type="DCCS")

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    stats = queries.fetch_stats_for_rows(rows, "測試場域")

    assert stats == {}


def test_fetch_stats_for_rows_ignores_unknown_game_type(db):
    """game_type 不在白名單中時，不拋出錯誤，且查無 stats。"""
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="u1", game_type="UNKNOWN")

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")

    assert queries.fetch_stats_for_rows(rows, "測試場域") == {}


def test_fetch_stats_for_rows_of_empty_input_is_empty(db):
    assert queries.fetch_stats_for_rows([], "測試場域") == {}


# --- fetch_students ---


def test_zero_session_student_has_count_zero_not_one(db):
    """LEFT JOIN 為零場次學生產生一列，COUNT(*) 會將此列計為一場。"""
    db.insert_student("G1", "S04", "測試場域")

    rows = queries.fetch_students("測試場域")

    assert len(rows) == 1
    assert rows[0]["session_count"] == 0
    assert rows[0]["last_played_at"] is None


def test_school_filter_keeps_zero_session_students(db):
    """WHERE a.school = %s 會排除零場次學生，因為 a.school 為 NULL。"""
    db.insert_student("G1", "S03", "測試場域")
    db.insert_student("G1", "S04", "測試場域")
    db.insert_session("G1", "S03", "測試場域", uuid="u1")

    rows = queries.fetch_students("測試場域")

    counts = {row["case_id"]: row["session_count"] for row in rows}
    assert counts == {"S03": 1, "S04": 0}


def test_same_case_id_in_two_schools_is_not_merged(db):
    """ON 條件缺少 school 時，不同場域的同名學生會互相連接。"""
    db.insert_student("G1", "S03", "SchoolA")
    db.insert_student("G1", "S03", "SchoolB")
    for index in range(3):
        db.insert_session(
            "G1", "S03", "SchoolA", uuid=f"u{index}",
            start_time=datetime(2026, 7, 1 + index, 9, 0, 0),
        )

    rows = queries.fetch_students("SchoolA") + queries.fetch_students("SchoolB")

    assert len(rows) == 2  # 每個場域各回傳一列，不可重複。
    counts = {row["school"]: row["session_count"] for row in rows}
    assert counts == {"SchoolA": 3, "SchoolB": 0}


def test_last_played_at_uses_start_time_and_ignores_null_end_time(db):
    """最近場次尚未結束時，end_time 為 NULL，但仍須計入最後遊玩時間。"""
    db.insert_student("G1", "S03", "測試場域")
    db.insert_session(
        "G1", "S03", "測試場域", uuid="finished",
        start_time=datetime(2026, 7, 1, 9, 0, 0),
        end_time=datetime(2026, 7, 1, 9, 30, 0),
    )
    db.insert_session(
        "G1", "S03", "測試場域", uuid="unfinished",
        start_time=datetime(2026, 7, 8, 14, 30, 0),
        end_time=None,
    )

    rows = queries.fetch_students("測試場域")

    assert rows[0]["session_count"] == 2
    assert rows[0]["last_played_at"] == datetime(2026, 7, 8, 14, 30, 0)


def test_fetch_students_orders_by_grade_then_case_id(db):
    """放入兩位 case_id 相同、grade 不同的學生。

    若缺少這些資料，ORDER BY case_id, grade 仍會產生相同結果，
    無法驗證 grade 與 case_id 的排序優先順序。
    """
    db.insert_student("G2", "S01", "SchoolB")
    db.insert_student("G1", "S02", "SchoolA")
    db.insert_student("G2", "S01", "SchoolA")
    db.insert_student("G1", "S01", "SchoolA")

    rows = queries.fetch_students("SchoolA")

    assert [(r["grade"], r["case_id"]) for r in rows] == [("G1", "S01"), ("G1", "S02"), ("G2", "S01")]


def test_fetch_students_of_unknown_school_is_empty(db):
    db.insert_student("G1", "S03", "測試場域")

    assert queries.fetch_students("不存在的場域") == []


def test_fetch_student_accounts_lists_one_school_by_grade_then_case_id(db):
    db.insert_student("G2", "S01", "SchoolA", account="S003")
    db.insert_student("G1", "S02", "SchoolA", account="S002")
    db.insert_student("G1", "S01", "SchoolA", account="S001")
    db.insert_student("G1", "S01", "SchoolB", account="S004")

    rows = queries.fetch_student_accounts("SchoolA")

    assert rows == [
        {"account": "S001", "grade": "G1", "case_id": "S01"},
        {"account": "S002", "grade": "G1", "case_id": "S02"},
        {"account": "S003", "grade": "G2", "case_id": "S01"},
    ]


def test_fetch_student_accounts_skips_students_without_an_account(db):
    db.insert_student("G1", "S01", "SchoolA", account="S001")
    db.insert_student("G1", "S02", "SchoolA")

    assert [r["account"] for r in queries.fetch_student_accounts("SchoolA")] == ["S001"]


def test_fetch_teacher_by_account_returns_the_stored_account(db):
    db.insert_school("SchoolA")
    db.insert_teacher("吳老師", "SchoolA", account="T001")

    # MariaDB 比對帳號不分大小寫，回傳的是存在資料庫裡的寫法。
    assert queries.fetch_teacher_by_account("t001")["account"] == "T001"
