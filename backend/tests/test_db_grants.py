"""db_grants.sql：寫入帳號刪不了成績（#195）。

照 db_grants.sql 在測試庫建一組讀取與寫入帳號，用它們連線，看每張表哪些語句會被拒絕（1142）。
DELETE／UPDATE 都帶 WHERE 1 = 0、INSERT 用不會選出任何列的 SELECT *：有權限也不會動到資料，沒權限就被拒絕。
需要建帳號的權限，CI 用 root；本機用 seeder 跑時這幾個測試會跳過。
"""

from __future__ import annotations

import os
import pathlib
import re
import secrets
from contextlib import closing

import pymysql
import pytest

from queries import GAME_RESULT_TABLES

GRANTS_SQL = pathlib.Path(__file__).resolve().parent.parent / "db_grants.sql"
READ_USER = "grants_test_ro"
WRITE_USER = "grants_test_rw"
SCORE_TABLES = ("assessment_result", *GAME_RESULT_TABLES.values(), "rejected_score")
ACCESS_DENIED = 1142  # ER_TABLEACCESS_DENIED_ERROR
NO_CREATE_USER_PRIVILEGE = 1227  # ER_SPECIFIC_ACCESS_DENIED_ERROR


def _grant_statements(database: str) -> list[str]:
    text = GRANTS_SQL.read_text(encoding="utf-8")
    for placeholder, value in (
        ("@DATABASE@", database), ("@READ_USER@", READ_USER), ("@WRITE_USER@", WRITE_USER),
    ):
        text = text.replace(placeholder, value)
    lines = [re.sub(r"--.*$", "", line) for line in text.splitlines()]
    return [statement.strip() for statement in " ".join(lines).split(";") if statement.strip()]


def _run_as_test_admin(*statements: str) -> None:
    """用測試設定的帳號執行，不帶參數：帳號的 host '%' 不能被當成格式字元。"""
    from db import get_connection

    with get_connection() as connection:
        with connection.cursor() as cursor:
            for statement in statements:
                cursor.execute(statement)


@pytest.fixture
def password(db):
    password = secrets.token_hex(16)
    try:
        _run_as_test_admin(*(
            f"CREATE USER IF NOT EXISTS '{user}'@'%' IDENTIFIED BY '{password}'"
            for user in (READ_USER, WRITE_USER)
        ))
    except pymysql.err.MySQLError as exc:
        if exc.args[0] == NO_CREATE_USER_PRIVILEGE:
            pytest.skip("測試庫的帳號不能建帳號（CI 用 root）")
        raise
    try:
        _run_as_test_admin(*_grant_statements(os.environ["DB_NAME"]))
        yield password
    finally:
        _run_as_test_admin(*(f"DROP USER IF EXISTS '{user}'@'%'" for user in (READ_USER, WRITE_USER)))


def _connect(user: str, password: str):
    from db import get_db_config

    return closing(pymysql.connect(**{**get_db_config(), "user": user, "password": password}))


def _allowed(connection, sql: str) -> bool:
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql)
    except pymysql.err.MySQLError as exc:
        if exc.args[0] != ACCESS_DENIED:
            raise
        return False
    return True


def _tables(db) -> list[str]:
    rows = db.query(
        "SELECT TABLE_NAME FROM information_schema.TABLES "
        "WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
        [os.environ["DB_NAME"]],
    )
    return [row["TABLE_NAME"] for row in rows]


def test_writer_can_delete_only_from_login_session_and_game_lock(db, password):
    tables = _tables(db)
    assert set(SCORE_TABLES) <= set(tables)
    with _connect(WRITE_USER, password) as connection:
        deletable = {table for table in tables if _allowed(connection, f"DELETE FROM `{table}` WHERE 1 = 0")}

    assert deletable == {"login_session", "game_lock"}


def test_writer_can_still_insert_and_update_every_table(db, password):
    # 每張表都有 school 欄位。INSERT 要列出全部欄位：嚴格模式下少了沒有預設值的欄位，沒有列也會被拒絕。
    with _connect(WRITE_USER, password) as connection:
        for table in _tables(db):
            assert _allowed(connection, f"SELECT 1 FROM `{table}` LIMIT 0"), table
            assert _allowed(connection, f"UPDATE `{table}` SET school = school WHERE 1 = 0"), table
            assert _allowed(connection, f"INSERT INTO `{table}` SELECT * FROM `{table}` WHERE 1 = 0"), table


def test_reader_can_only_select(db, password):
    with _connect(READ_USER, password) as connection:
        for table in _tables(db):
            assert _allowed(connection, f"SELECT 1 FROM `{table}` LIMIT 0"), table
            assert not _allowed(connection, f"INSERT INTO `{table}` SELECT * FROM `{table}` WHERE 1 = 0"), table
            assert not _allowed(connection, f"UPDATE `{table}` SET school = school WHERE 1 = 0"), table
            assert not _allowed(connection, f"DELETE FROM `{table}` WHERE 1 = 0"), table
