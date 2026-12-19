"""seed_directory.py 測試包含純函式的常數不變式，以及需要測試資料庫的冪等插入。"""

from __future__ import annotations

import collections

import pytest

import seed_directory


# 不存取資料庫


def test_eight_schools_all_distinct():
    codes = [row[0] for row in seed_directory.SCHOOLS]
    assert len(codes) == 8
    assert len(set(codes)) == 8


def test_sixteen_teachers_two_per_school():
    by_school = collections.Counter(school for school, _name in seed_directory.TEACHERS)
    school_codes = {row[0] for row in seed_directory.SCHOOLS}

    assert len(seed_directory.TEACHERS) == 16
    assert set(by_school) == school_codes
    assert all(count == 2 for count in by_school.values())


def test_teacher_names_unique_within_each_school():
    seen: set[tuple[str, str]] = set()
    for pair in seed_directory.TEACHERS:
        assert pair not in seen
        seen.add(pair)


def test_resolve_target_rejects_non_test_db(monkeypatch):
    monkeypatch.setattr(seed_directory.sys, "argv", ["seed_directory.py"])
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan")  # 不以 _test 結尾

    with pytest.raises(SystemExit):
        seed_directory._resolve_target()


def test_resolve_target_requires_test_db_name(monkeypatch):
    monkeypatch.setattr(seed_directory.sys, "argv", ["seed_directory.py"])
    monkeypatch.delenv("TEST_DB_NAME", raising=False)

    with pytest.raises(SystemExit):
        seed_directory._resolve_target()


class _Cursor:
    """記錄執行過的 SQL；information_schema 的查詢依 existing_tables 回答。"""

    def __init__(self, log, existing_tables):
        self.log, self.existing_tables = log, existing_tables
        self.last = ("", None)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.last = (" ".join(sql.split()), params)
        self.log.append(self.last[0])

    def executemany(self, sql, rows):
        self.log.append(" ".join(sql.split()))

    def fetchone(self):
        sql, params = self.last
        if "information_schema.TABLES" in sql:
            return {"n": 1 if params[0] in self.existing_tables else 0}
        return {"n": 0}

    def fetchall(self):
        return []


class _Connection:
    def __init__(self, existing_tables):
        self.log, self.existing_tables, self.commits = [], existing_tables, 0

    def cursor(self):
        return _Cursor(self.log, self.existing_tables)

    def commit(self):
        self.commits += 1


def test_seed_skips_create_table_when_tables_exist():
    # 正式站的寫入帳號沒有 CREATE 權限；表已存在時，連 CREATE TABLE IF NOT EXISTS 都不能送。
    connection = _Connection({"school", "teacher"})

    seed_directory.seed(connection)

    assert not any(sql.startswith("CREATE TABLE") for sql in connection.log)
    assert connection.commits == 1


def test_seed_creates_missing_tables():
    connection = _Connection(set())

    seed_directory.seed(connection)

    created = [sql for sql in connection.log if sql.startswith("CREATE TABLE")]
    assert [sql.split("`")[1] for sql in created] == ["school", "teacher"]


def test_main_uses_write_connection(monkeypatch):
    # 正式站的 DB_USER 只能讀（ADR 0001），補名錄要走 DB_WRITE_USER。
    from contextlib import contextmanager

    import db

    connection = _Connection({"school", "teacher"})

    @contextmanager
    def write_connection():
        yield connection

    def read_only_connection():
        raise AssertionError("補名錄不可使用 DB_USER 的連線")

    monkeypatch.setattr(db, "get_write_connection", write_connection)
    monkeypatch.setattr(db, "get_connection", read_only_connection)
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan_test")
    monkeypatch.setattr(seed_directory.sys, "argv", ["seed_directory.py"])

    seed_directory.main()

    assert connection.commits == 1


# 存取測試資料庫


def _counts(db):
    return (
        db.query("SELECT COUNT(*) AS n FROM school")[0]["n"],
        db.query("SELECT COUNT(*) AS n FROM teacher")[0]["n"],
    )


def test_seed_fills_eight_schools_and_sixteen_teachers(db):
    from db import get_connection

    with get_connection() as connection:
        seed_directory.seed(connection)

    assert _counts(db) == (8, 16)


def test_seed_is_idempotent(db):
    from db import get_connection

    with get_connection() as connection:
        seed_directory.seed(connection)
    with get_connection() as connection:
        seed_directory.seed(connection)  # 第二次執行不可產生重複鍵錯誤，也不可增加筆數。

    assert _counts(db) == (8, 16)


def test_seed_preserves_manually_added_teacher(db):
    from db import get_connection

    with get_connection() as connection:
        seed_directory.seed(connection)
    db.execute(
        "INSERT INTO teacher (name, school) VALUES (%s, %s)", ["手動老師", "KMU"]
    )

    with get_connection() as connection:
        seed_directory.seed(connection)

    names = {
        row["name"]
        for row in db.query("SELECT name FROM teacher WHERE school = 'KMU'")
    }
    assert "手動老師" in names


def test_seed_assigns_account_and_password_to_every_teacher_without_one(db):
    from db import get_connection

    with get_connection() as connection:
        _, _, new_credentials = seed_directory.seed(connection)

    assert len(new_credentials) == 16  # 所有老師的 account 原為 NULL，此次皆建立新帳號。
    rows = db.query("SELECT account, password_hash FROM teacher")
    assert all(row["account"] for row in rows)  # 每位老師都有非空的 account
    assert len({row["account"] for row in rows}) == 16  # 全域唯一，沒有重複
    assert all(row["password_hash"] for row in rows)


def test_seed_does_not_reassign_or_leak_existing_credentials(db):
    from db import get_connection

    with get_connection() as connection:
        seed_directory.seed(connection)

    before = {
        row["teacher_id"]: (row["account"], row["password_hash"])
        for row in db.query("SELECT teacher_id, account, password_hash FROM teacher")
    }

    with get_connection() as connection:
        _, _, new_credentials = seed_directory.seed(connection)

    assert new_credentials == []  # 第二次執行時，不需建立新帳號或密碼。
    after = {
        row["teacher_id"]: (row["account"], row["password_hash"])
        for row in db.query("SELECT teacher_id, account, password_hash FROM teacher")
    }
    assert before == after  # 保留既有帳號與密碼。


def test_seed_generated_credentials_actually_verify(db):
    from auth import verify_password
    from db import get_connection

    with get_connection() as connection:
        _, _, new_credentials = seed_directory.seed(connection)

    school, name, account, plaintext = new_credentials[0]
    stored = db.query(
        "SELECT password_hash FROM teacher WHERE school = %s AND name = %s",
        [school, name],
    )[0]["password_hash"]
    assert verify_password(plaintext, stored)

    stored_by_account = db.query(
        "SELECT password_hash FROM teacher WHERE account = %s", [account]
    )[0]["password_hash"]
    assert stored_by_account == stored
