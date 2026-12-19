"""重設密碼要在同一個交易內登出該帳號所有現有登入，不讓舊 token 繼續用。"""

from __future__ import annotations

import manage_passwords


class _Cursor:
    def __init__(self, log, row):
        self.log, self.row = log, row

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.log.append((" ".join(sql.split()), params))

    def fetchone(self):
        return self.row


class _Connection:
    def __init__(self, row):
        self.log, self.row, self.commits = [], row, 0

    def cursor(self):
        return _Cursor(self.log, self.row)

    def commit(self):
        self.commits += 1


def test_teacher_reset_deletes_existing_logins_before_commit():
    connection = _Connection({"teacher_id": 7, "account": "T007"})
    assert manage_passwords.set_teacher_password(connection, "A", "王老師", "new-pass-1") == "T007"
    sql = [statement for statement, _ in connection.log]
    assert any(s.startswith("UPDATE teacher SET password_hash") for s in sql)
    assert (
        "DELETE FROM login_session WHERE subject_type = 'teacher' AND teacher_id = %s",
        [7],
    ) in connection.log
    assert connection.commits == 1


def test_student_reset_deletes_existing_logins_before_commit():
    connection = _Connection({"student_id": 3, "account": "S003"})
    assert manage_passwords.set_student_password(connection, "A", "G1_S03", "new-pass-2") == "S003"
    assert (
        "DELETE FROM login_session WHERE subject_type = 'student' "
        "AND grade = %s AND case_id = %s AND school = %s",
        ["G1", "S03", "A"],
    ) in connection.log
    assert connection.commits == 1


def test_unknown_account_changes_nothing():
    connection = _Connection(None)
    assert manage_passwords.set_teacher_password(connection, "A", "沒有這人", "x") is None
    assert not any("DELETE" in s for s, _ in connection.log)


def test_main_uses_write_connection(monkeypatch):
    # 正式站的 DB_USER 只能讀（ADR 0001），重設密碼要走 DB_WRITE_USER。
    from contextlib import contextmanager

    import db

    connection = _Connection({"teacher_id": 7, "account": "T007"})

    @contextmanager
    def write_connection():
        yield connection

    def read_only_connection():
        raise AssertionError("重設密碼不可使用 DB_USER 的連線")

    monkeypatch.setattr(db, "get_write_connection", write_connection)
    monkeypatch.setattr(db, "get_connection", read_only_connection)
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan_test")
    monkeypatch.setattr(
        manage_passwords.sys,
        "argv",
        ["manage_passwords.py", "teacher", "A", "王老師", "new-pass-3"],
    )

    manage_passwords.main()

    assert connection.commits == 1
