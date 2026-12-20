"""backend/migrations/*.sql：正式庫的 schema 變更要和 schema.sql 一致，而且可以重複執行。

正式庫不是照 schema.sql 重建，而是由維護者用 root 執行 migrations/ 裡的 SQL。兩邊寫的不一樣時，
CI（照 schema.sql 建表）會過、正式庫卻是另一個樣子。schema.sql 改了卻沒有新的遷移時，
由 .github/workflows/backend-tests.yml 的「改了 schema.sql 就要附遷移」擋下；
套用後正式庫是否真的一致，用 schema_diff.py 對正式庫查。
"""

from __future__ import annotations

import os
import pathlib
import re

import pytest

BACKEND = pathlib.Path(__file__).resolve().parent.parent
MIGRATIONS = sorted((BACKEND / "migrations").glob("*.sql"))
SCHEMA = BACKEND / "schema.sql"

CREATE_TABLE = re.compile(r"^CREATE TABLE IF NOT EXISTS `(\w+)` \(", re.IGNORECASE)
ALTER_TABLE = re.compile(r"^ALTER TABLE `?(\w+)`?\s", re.IGNORECASE)
ADD_COLUMN = re.compile(r"ADD COLUMN IF NOT EXISTS (`\w+` [^,]+)", re.IGNORECASE)
DROP_COLUMN = re.compile(r"DROP COLUMN IF EXISTS `(\w+)`", re.IGNORECASE)


def _statements(path: pathlib.Path) -> list[str]:
    """拿掉 -- 註解、合併空白後，依分號切開。這些檔案的字串常值裡沒有 -- 與分號。"""
    lines = [re.sub(r"--.*$", "", line) for line in path.read_text(encoding="utf-8").splitlines()]
    text = re.sub(r"\s+", " ", " ".join(lines))
    return [statement.strip() for statement in text.split(";") if statement.strip()]


def _schema_tables() -> dict[str, str]:
    tables = {}
    for statement in _statements(SCHEMA):
        match = CREATE_TABLE.match(statement)
        if match:
            tables[match.group(1)] = statement
    return tables


def test_there_is_at_least_one_migration():
    assert MIGRATIONS, "backend/migrations/ 裡沒有任何 .sql"


@pytest.mark.parametrize("path", MIGRATIONS, ids=lambda path: path.name)
def test_migration_matches_schema_sql(path):
    schema_tables = _schema_tables()
    checked = 0
    for statement in _statements(path):
        create = CREATE_TABLE.match(statement)
        if create:
            table = create.group(1)
            assert table in schema_tables, f"{path.name} 建了 schema.sql 沒有的表 {table}"
            assert statement == schema_tables[table], f"{path.name} 的 {table} 和 schema.sql 不同"
            checked += 1
            continue
        alter = ALTER_TABLE.match(statement)
        assert alter, f"{path.name} 只該有 CREATE TABLE IF NOT EXISTS 與 ALTER TABLE：{statement[:60]}"
        added = ADD_COLUMN.findall(statement)
        dropped = DROP_COLUMN.findall(statement)
        assert added or dropped, (
            f"{path.name} 的 ALTER TABLE 只該加欄位（ADD COLUMN IF NOT EXISTS）"
            f"或刪欄位（DROP COLUMN IF EXISTS）：{statement[:60]}"
        )
        table_sql = schema_tables[alter.group(1)]
        for column in added:
            assert column.strip() in table_sql, f"{path.name} 加的欄位和 schema.sql 不同：{column}"
            checked += 1
        for column in dropped:
            assert f"`{column}`" not in table_sql, f"{path.name} 刪的欄位 {column} 還在 schema.sql"
            checked += 1
    assert checked


# ---------------------------------------------------------------------------
# 在測試資料庫上執行（需設定 TEST_DB_NAME，且要有 ALTER／DROP 權限；CI 用 root）。
# ---------------------------------------------------------------------------

MIGRATION_20261219 = BACKEND / "migrations" / "20261219_received_at_rejected_score.sql"
RECEIPT_COLUMNS = ("received_at", "clock_correction_seconds", "ticket_issued_at")


def _column_definitions(db, table: str, columns: tuple[str, ...]) -> dict:
    rows = db.query(
        "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS "
        "WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s",
        [os.environ["DB_NAME"], table],
    )
    return {row["COLUMN_NAME"]: row for row in rows if row["COLUMN_NAME"] in columns}


def _create_table(db, table: str) -> str:
    """SHOW CREATE TABLE，去掉自動編號的下一個值（測試清空資料用 DELETE，不會歸零）。"""
    sql = db.query(f"SHOW CREATE TABLE `{table}`")[0]["Create Table"]
    return re.sub(r" AUTO_INCREMENT=\d+", "", sql)


def test_20261219_migration_brings_an_old_database_to_schema_sql_and_can_run_twice(db):
    expected_columns = _column_definitions(db, "assessment_result", RECEIPT_COLUMNS)
    expected_table = _create_table(db, "rejected_score")
    assert set(expected_columns) == set(RECEIPT_COLUMNS)

    # 退回上線前的樣子：沒有三欄、沒有 rejected_score。
    db.execute("DROP TABLE rejected_score")
    db.execute(
        "ALTER TABLE assessment_result "
        + ", ".join(f"DROP COLUMN {column}" for column in RECEIPT_COLUMNS)
    )
    try:
        for _ in range(2):
            for statement in _statements(MIGRATION_20261219):
                db.execute(statement)

        assert _column_definitions(db, "assessment_result", RECEIPT_COLUMNS) == expected_columns
        assert _create_table(db, "rejected_score") == expected_table
    finally:
        # 失敗時也要把測試庫補回來，後面的測試才不會因為少欄位而一起失敗。
        db.execute(expected_table.replace("CREATE TABLE", "CREATE TABLE IF NOT EXISTS", 1))
        for column in RECEIPT_COLUMNS:
            if column not in _column_definitions(db, "assessment_result", RECEIPT_COLUMNS):
                kind = "int" if column == "clock_correction_seconds" else "datetime"
                db.execute(f"ALTER TABLE assessment_result ADD COLUMN {column} {kind} DEFAULT NULL")


MIGRATION_20261220 = BACKEND / "migrations" / "20261220_drop_unused_result_columns.sql"


def _dropped_columns() -> dict[str, list[str]]:
    return {
        ALTER_TABLE.match(statement).group(1): DROP_COLUMN.findall(statement)
        for statement in _statements(MIGRATION_20261220)
    }


def _column_names(db, table: str) -> list[str]:
    rows = db.query(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS "
        "WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s ORDER BY ORDINAL_POSITION",
        [os.environ["DB_NAME"], table],
    )
    return [row["COLUMN_NAME"] for row in rows]


def test_20261220_migration_drops_the_unused_columns_and_can_run_twice(db):
    dropped = _dropped_columns()
    assert sum(len(columns) for columns in dropped.values()) == 35
    expected = {
        table: [column for column in _column_names(db, table) if column not in columns]
        for table, columns in dropped.items()
    }

    # 退回刪欄位前的樣子（型別不影響刪除）。
    for table, columns in dropped.items():
        db.execute(
            f"ALTER TABLE `{table}` "
            + ", ".join(f"ADD COLUMN IF NOT EXISTS `{column}` int DEFAULT NULL" for column in columns)
        )
    for _ in range(2):
        for statement in _statements(MIGRATION_20261220):
            db.execute(statement)

    assert {table: _column_names(db, table) for table in dropped} == expected
