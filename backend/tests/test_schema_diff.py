"""schema_diff.py：讀 schema.sql、讀資料庫的 information_schema、比出不同。"""

from __future__ import annotations

import os

import pytest

import schema_diff
from schema_diff import Column, ForeignKey, Index, Table

# 不存取資料庫


def test_schema_sql_is_read_into_tables_columns_indexes_and_foreign_keys():
    tables = schema_diff.expected_schema()
    student = tables["student"]

    assert len(tables) == 12
    assert student.columns["student_id"] == Column("int", False, None, True)
    assert student.columns["account"] == Column("varchar(20)", True, None, False)
    assert student.columns["password_hash"] == Column("varchar(255)", False, "''", False)
    assert tables["school"].columns["sort_order"].default == "0"
    assert tables["assessment_result"].columns["mode"] == Column(
        "enum('single','double')", False, "'single'", False
    )
    assert tables["assessment_result"].columns["current_day"].type == "int"  # int(11) 和 int 相同
    assert student.indexes["PRIMARY"] == Index(True, ("grade", "case_id", "school"))
    assert tables["rejected_score"].indexes["idx_rejected_open"] == Index(False, ("school", "resolved_at"))
    # 沒寫的規則是 RESTRICT：fk_student_school 只寫了 ON UPDATE CASCADE。
    assert student.foreign_keys["fk_student_school"] == ForeignKey(
        ("school",), "school", ("school",), "CASCADE", "RESTRICT"
    )
    assert tables["login_session"].foreign_keys["fk_login_session_teacher"] == ForeignKey(
        ("teacher_id",), "teacher", ("teacher_id",), "CASCADE", "CASCADE"
    )


def test_foreign_key_without_a_usable_index_gets_one_named_after_it():
    tables = schema_diff.expected_schema()

    # student 的主鍵以 grade 開頭，用不上，MariaDB 另建索引。
    assert tables["student"].indexes["fk_student_school"] == Index(False, ("school",))
    # teacher 的 uq_teacher_school_name 以 school 開頭，可以直接用。
    assert "fk_teacher_school" not in tables["teacher"].indexes


def test_unknown_syntax_fails_loudly():
    with pytest.raises(ValueError, match="看不懂"):
        schema_diff.parse("CREATE TABLE IF NOT EXISTS `t` (\n  `a` int,\n  CHECK (`a` > 0)\n) ENGINE=InnoDB;")
    with pytest.raises(ValueError, match="只該有"):
        schema_diff.parse("DROP TABLE `t`;")


def test_diff_lists_every_kind_of_difference():
    expected = {
        "kept": Table(
            {"a": Column("int", False, None, False), "b": Column("text", True, None, False)},
            {"PRIMARY": Index(True, ("a",))},
            {"fk_kept": ForeignKey(("a",), "other", ("id",), "CASCADE", "RESTRICT")},
        ),
        "gone": Table({}, {}, {}),
    }
    actual = {
        "kept": Table(
            {"a": Column("bigint", False, None, False), "c": Column("int", True, None, False)},
            {"PRIMARY": Index(True, ("a",)), "idx_c": Index(False, ("c",))},
            {"fk_kept": ForeignKey(("a",), "other", ("id",), "RESTRICT", "RESTRICT")},
        ),
        "extra": Table({}, {}, {}),
    }

    problems = schema_diff.diff(expected, actual)

    assert problems == [
        "多了資料表 extra（schema.sql 沒有）",
        "少了資料表 gone",
        "kept：欄位 a 不同\n    schema.sql：int NOT NULL\n    資料庫：    bigint NOT NULL",
        "kept：少了欄位 b：text NULL",
        "kept：多了欄位 c：int NULL",
        "kept：多了索引 idx_c：(c)",
        (
            "kept：外鍵 fk_kept 不同\n"
            "    schema.sql：(a) → other (id) ON UPDATE CASCADE ON DELETE RESTRICT\n"
            "    資料庫：    (a) → other (id) ON UPDATE RESTRICT ON DELETE RESTRICT"
        ),
    ]
    assert schema_diff.diff(expected, expected) == []


# 存取測試資料庫：conftest 的 _schema 已經用 check() 確認測試庫一致，這裡確認它真的讀得到差異。


def _check(db) -> list[str]:
    from db import get_connection

    with get_connection() as connection:
        with connection.cursor() as cursor:
            return schema_diff.check(cursor, os.environ["DB_NAME"])


def test_database_built_from_schema_sql_has_no_differences(db):
    assert _check(db) == []


def test_changes_to_the_database_are_reported(db):
    db.execute(
        "ALTER TABLE tgame_result ADD COLUMN extra_col int DEFAULT 7, "
        "ADD KEY idx_extra (extra_col, stage), "
        "MODIFY stage bigint DEFAULT NULL"
    )
    try:
        assert _check(db) == [
            "tgame_result：多了欄位 extra_col：int NULL DEFAULT 7",
            (
                "tgame_result：欄位 stage 不同\n"
                "    schema.sql：int NULL\n"
                "    資料庫：    bigint NULL"
            ),
            "tgame_result：多了索引 idx_extra：(extra_col, stage)",
        ]
    finally:
        db.execute(
            "ALTER TABLE tgame_result DROP KEY idx_extra, DROP COLUMN extra_col, "
            "MODIFY stage int(11) DEFAULT NULL"
        )
    assert _check(db) == []


def test_foreign_keys_are_read_from_show_create_table(db):
    # 正式站的 app_ro 只有 SELECT，information_schema.REFERENTIAL_CONSTRAINTS 看不到外鍵，
    # 所以外鍵改讀 SHOW CREATE TABLE。拿掉一個外鍵要被報出來。
    db.execute("ALTER TABLE tgame_result DROP FOREIGN KEY fk_tgame_assessment")
    try:
        assert _check(db) == [
            (
                "tgame_result：少了外鍵 fk_tgame_assessment："
                "(grade, case_id, school, uuid) → assessment_result (grade, case_id, school, uuid) "
                "ON UPDATE CASCADE ON DELETE CASCADE"
            )
        ]
    finally:
        db.execute(
            "ALTER TABLE tgame_result ADD CONSTRAINT fk_tgame_assessment "
            "FOREIGN KEY (grade, case_id, school, uuid) "
            "REFERENCES assessment_result (grade, case_id, school, uuid) "
            "ON DELETE CASCADE ON UPDATE CASCADE"
        )
    assert _check(db) == []


def test_main_prints_that_the_database_matches(db, capsys):
    assert schema_diff.main([os.environ["DB_NAME"]]) == 0
    assert capsys.readouterr().out == f"{os.environ['DB_NAME']} 和 schema.sql 一致。\n"
