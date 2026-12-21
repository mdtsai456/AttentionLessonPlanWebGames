"""db_grants.sql：讀取、寫入、管理三個帳號各自能做什麼（#195、#234）。

tests/conftest.py 的 grants_accounts 照 db_grants.sql 在測試庫建這三個帳號，整套測試的 app 寫入與名錄、
密碼腳本都用它們連線；這裡再逐表、逐欄確認每個帳號能做的事剛好是 app 與腳本用到的。
語句都帶 WHERE 1 = 0、INSERT 用不會選出任何列的 SELECT *：有權限也不會動到資料，沒權限就被拒絕
（1142 整張表、1143 某一欄）。需要建帳號的權限，CI 用 root；本機用 seeder 跑時這些測試會跳過。
"""

from __future__ import annotations

import os
from contextlib import closing

import pymysql
import pytest

from games import GAME_RESULT_TABLES
from queries import CORE_STAT_COLUMNS, RESULT_EXTRA_COLUMNS

SCORE_TABLES = ("assessment_result", *GAME_RESULT_TABLES.values(), "rejected_score")
TABLE_ACCESS_DENIED = 1142  # ER_TABLEACCESS_DENIED_ERROR
COLUMN_ACCESS_DENIED = 1143  # ER_COLUMNACCESS_DENIED_ERROR
LOCK_WAIT_TIMEOUT = 1205  # ER_LOCK_WAIT_TIMEOUT，FOR UPDATE NOWAIT 拿不到鎖時

# 寫入帳號能 UPDATE 的欄位：writes.py 的 UPDATE 會改的欄位。成績表的學生身分、場次的開始時間與遊戲、
# 名錄的帳號與密碼都改不了（#234）。這裡和 db_grants.sql 要一起改。
# INSERT ... ON DUPLICATE KEY UPDATE 要對 INSERT 列出的每一欄都有 UPDATE 權限（MariaDB 的規則），
# 所以 game_lock、rejected_score 給的比真正會改的多。
GAME_LOCK_COLUMNS = {"grade", "case_id", "school", "game_id", "lock_id", "acquired_at", "heartbeat_at"}
REJECTED_SCORE_COLUMNS = {
    "grade", "case_id", "school", "game_type", "mode", "submission_id", "current_day", "stage",
    "played_at", "status", "reason", "reported_at", "resolved_at", "resolved_by",
}
WRITER_UPDATES = {
    # upgrade_session_stats：第 6 關覆寫第 3 關的中途存檔，連帶更新結束時間與收件時間、時鐘校正。
    # ticket_issued_at 寫入後不改（#235）。
    "assessment_result": {"end_time", "received_at", "clock_correction_seconds"},
    **{
        table: {*CORE_STAT_COLUMNS, *RESULT_EXTRA_COLUMNS.get(table, ())}
        for table in GAME_RESULT_TABLES.values()
    },
    "login_session": {"expires_at"},  # extend_login_session
    # acquire_game_lock 換持有者（INSERT 列出全部 7 欄）、heartbeat_game_lock
    "game_lock": GAME_LOCK_COLUMNS,
    # record_rejected_score 再回報（INSERT 列出 id 以外的欄位）、resolve_rejected_score 標記已處理
    "rejected_score": REJECTED_SCORE_COLUMNS,
}
WRITER_INSERTS = {*SCORE_TABLES, "login_session", "game_lock"}
WRITER_DELETES = {"login_session", "game_lock"}  # 登入接手、登出、遊戲鎖釋放（#195）

# 管理帳號（import_roster.py、manage_passwords.py）：新增名錄、產生帳號、重設密碼並登出該帳號。
ADMIN_UPDATES = {"teacher": {"account", "password_hash"}, "student": {"account", "password_hash"}}
ADMIN_INSERTS = {"school", "teacher", "student"}
ADMIN_DELETES = {"login_session"}


@pytest.fixture
def accounts(db, grants_accounts):
    if grants_accounts is None:
        pytest.skip("測試庫的帳號不能建帳號（CI 用 root）")
    return grants_accounts


def _connect(account: tuple[str, str]):
    from db import get_db_config

    user, password = account
    return closing(pymysql.connect(**{**get_db_config(), "user": user, "password": password}))


def _allowed(connection, sql: str) -> bool:
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql)
    except pymysql.err.MySQLError as exc:
        if exc.args[0] not in (TABLE_ACCESS_DENIED, COLUMN_ACCESS_DENIED):
            raise
        return False
    return True


def _columns(db) -> dict[str, list[str]]:
    rows = db.query(
        "SELECT c.TABLE_NAME, c.COLUMN_NAME FROM information_schema.COLUMNS AS c "
        "JOIN information_schema.TABLES AS t USING (TABLE_SCHEMA, TABLE_NAME) "
        "WHERE c.TABLE_SCHEMA = %s AND t.TABLE_TYPE = 'BASE TABLE' "
        "ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION",
        [os.environ["DB_NAME"]],
    )
    columns: dict[str, list[str]] = {}
    for row in rows:
        columns.setdefault(row["TABLE_NAME"], []).append(row["COLUMN_NAME"])
    return columns


def _deletable(connection, tables) -> set[str]:
    return {table for table in tables if _allowed(connection, f"DELETE FROM `{table}` WHERE 1 = 0")}


def _insertable(connection, tables) -> set[str]:
    return {
        table for table in tables
        if _allowed(connection, f"INSERT INTO `{table}` SELECT * FROM `{table}` WHERE 1 = 0")
    }


def _updatable(connection, columns: dict[str, list[str]]) -> dict[str, set[str]]:
    """每張表能 UPDATE 的欄位，一欄一欄試。沒有任何一欄能改的表不列出。"""
    updatable = {
        table: {
            column for column in table_columns
            if _allowed(connection, f"UPDATE `{table}` SET `{column}` = `{column}` WHERE 1 = 0")
        }
        for table, table_columns in columns.items()
    }
    return {table: names for table, names in updatable.items() if names}


def test_expected_columns_exist(db, accounts):
    columns = _columns(db)
    assert set(SCORE_TABLES) <= set(columns)
    for table, names in (WRITER_UPDATES | ADMIN_UPDATES).items():
        assert names <= set(columns[table]), table


def test_writer_updates_only_columns_the_app_changes(db, accounts):
    with _connect(accounts["write"]) as connection:
        assert _updatable(connection, _columns(db)) == WRITER_UPDATES


def test_writer_inserts_and_deletes_only_where_the_app_does(db, accounts):
    tables = list(_columns(db))
    with _connect(accounts["write"]) as connection:
        assert _insertable(connection, tables) == WRITER_INSERTS
        assert _deletable(connection, tables) == WRITER_DELETES


def test_writer_can_lock_rows_it_cannot_update(db, accounts):
    """送成績、登入接手、第 6 關覆寫、標記已處理都先 SELECT ... FOR UPDATE（#192、#240）。

    寫入帳號改不了 student、teacher 的任何一欄，assessment_result、rejected_score 只能改幾欄；
    MariaDB 的 FOR UPDATE 只要 SELECT 權限。這裡確認鎖真的拿得到：另一條連線用 NOWAIT 就搶不到同一列。
    """
    db.insert_student("G1", "S01", "KMU")
    teacher_id = db.insert_teacher("王老師", "KMU")
    db.insert_session("G1", "S01", "KMU", "lock-test-uuid")
    db.execute(
        "INSERT INTO rejected_score (grade, case_id, school, game_type, mode, reported_at) "
        "VALUES ('G1', 'S01', 'KMU', 'DCCS', 'single', NOW())"
    )
    [rejection] = db.query("SELECT id FROM rejected_score")
    locks = [
        "SELECT 1 FROM student WHERE grade = 'G1' AND case_id = 'S01' AND school = 'KMU' FOR UPDATE",
        f"SELECT 1 FROM teacher WHERE teacher_id = {teacher_id} FOR UPDATE",
        "SELECT 1 FROM assessment_result WHERE uuid = 'lock-test-uuid' FOR UPDATE",
        f"SELECT 1 FROM rejected_score WHERE id = {rejection['id']} FOR UPDATE",
    ]
    with _connect(accounts["write"]) as holder, _connect(accounts["write"]) as other:
        with holder.cursor() as cursor:
            for sql in locks:
                assert cursor.execute(sql) == 1, sql
        with other.cursor() as cursor:
            for sql in locks:
                with pytest.raises(pymysql.err.OperationalError) as caught:
                    cursor.execute(f"{sql} NOWAIT")
                assert caught.value.args[0] == LOCK_WAIT_TIMEOUT, sql
        holder.rollback()


def test_admin_changes_only_roster_accounts_and_passwords(db, accounts):
    columns = _columns(db)
    with _connect(accounts["admin"]) as connection:
        assert _updatable(connection, columns) == ADMIN_UPDATES
        assert _insertable(connection, list(columns)) == ADMIN_INSERTS
        assert _deletable(connection, list(columns)) == ADMIN_DELETES


def test_reader_can_only_select(db, accounts):
    columns = _columns(db)
    with _connect(accounts["read"]) as connection:
        assert _updatable(connection, columns) == {}
        assert _insertable(connection, list(columns)) == set()
        assert _deletable(connection, list(columns)) == set()


def test_every_account_can_select_every_table(db, accounts):
    tables = list(_columns(db))
    for role, account in accounts.items():
        with _connect(account) as connection:
            for table in tables:
                assert _allowed(connection, f"SELECT * FROM `{table}` LIMIT 0"), (role, table)


def test_suite_writes_through_the_granted_accounts(accounts):
    """其他測試的 app 寫入與名錄、密碼腳本都用照 db_grants.sql 授權的帳號，不是測試帳號。"""
    from db import get_admin_db_config, get_db_config

    assert get_db_config(write=True)["user"] == accounts["write"][0]
    assert get_admin_db_config()["user"] == accounts["admin"][0]
    assert get_db_config()["user"] not in {user for user, _ in accounts.values()}
