"""login_session 只存 token 的 SHA-256：讀得到資料表的人拿不到能用的 token（#149 第 1 項）。

用假連線檢查每一支讀寫 login_session.token 的函式送進 SQL 的都是雜湊，不是原本的 token。
真的 MariaDB 上的行為見 test_auth.py 的 test_login_session_stores_only_token_digest。
"""

from __future__ import annotations

import hashlib
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import pytest

import queries
import writes
from auth import generate_token, token_digest

TOKEN = "raw-token-from-the-browser"
DIGEST = hashlib.sha256(TOKEN.encode("utf-8")).hexdigest()


class RecordingCursor:
    def __init__(self):
        self.calls = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.calls.append((sql, list(params or [])))
        return 1

    def fetchone(self):
        return None

    def fetchall(self):
        return []


class RecordingConnection:
    def __init__(self, cursor):
        self._cursor = cursor

    def cursor(self):
        return self._cursor

    def commit(self):
        pass


@pytest.fixture
def cursor(monkeypatch):
    recording = RecordingCursor()

    @contextmanager
    def fake_connection():
        yield RecordingConnection(recording)

    monkeypatch.setattr(writes, "get_write_connection", fake_connection)
    monkeypatch.setattr(queries, "get_read_connection", fake_connection)
    return recording


def token_calls(cursor):
    """只留下 SQL 裡用到 token 欄位的呼叫。"""
    return [(sql, params) for sql, params in cursor.calls if "token" in sql]


def assert_raw_token_never_sent(cursor):
    for _, params in cursor.calls:
        assert TOKEN not in params


def test_token_digest_is_sha256_hex_that_fits_the_column():
    token = generate_token()
    digest = token_digest(token)
    assert digest == hashlib.sha256(token.encode("utf-8")).hexdigest()
    assert len(digest) == 64  # login_session.token 是 varchar(64)，不用改 schema
    assert digest != token
    assert token_digest(token) == digest  # 同一個 token 每次算出一樣的值，才查得到


def test_insert_stores_digest(cursor):
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=30)
    writes.insert_login_session(TOKEN, "teacher", expires_at, teacher_id=1)

    [(sql, params)] = token_calls(cursor)
    assert sql.startswith("INSERT INTO login_session")
    assert params[0] == DIGEST
    assert_raw_token_never_sent(cursor)


@pytest.mark.parametrize(
    "subject, identity",
    [
        ("teacher", {"teacher_id": 1}),
        ("student", {"grade": "G1", "case_id": "S01", "school": "A"}),
    ],
)
def test_replace_stores_digest(cursor, subject, identity):
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=30)
    writes.replace_login_session(TOKEN, subject, expires_at, **identity)

    insert_sql, insert_params = cursor.calls[-1]
    assert insert_sql.startswith("INSERT INTO login_session")
    assert insert_params[0] == DIGEST
    assert_raw_token_never_sent(cursor)


def test_extend_looks_up_digest(cursor):
    now = datetime(2026, 12, 19, 8, 0, tzinfo=timezone.utc)
    writes.extend_login_session(TOKEN, now, timedelta(minutes=30), timedelta(hours=8))

    (update_sql, update_params), (select_sql, select_params) = token_calls(cursor)
    assert update_sql.startswith("UPDATE login_session")
    assert update_params[2] == DIGEST
    assert select_sql.startswith("SELECT expires_at FROM login_session")
    assert select_params[0] == DIGEST
    assert_raw_token_never_sent(cursor)


def test_delete_looks_up_digest(cursor):
    writes.delete_login_session(TOKEN)

    assert token_calls(cursor) == [("DELETE FROM login_session WHERE token = %s", [DIGEST])]


def test_fetch_looks_up_digest_and_does_not_return_it(cursor):
    assert queries.fetch_login_session(TOKEN) is None

    [(sql, params)] = token_calls(cursor)
    assert params == [DIGEST]
    # 回傳欄位不含 token：存的是雜湊，叫 token 會被誤當成能用的憑證。
    assert sql.startswith("SELECT s.subject_type,")
