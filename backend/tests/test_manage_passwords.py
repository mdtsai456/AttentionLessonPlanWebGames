"""重設密碼要在同一個交易內登出該帳號所有現有登入，不讓舊 token 繼續用。

指令列預設產生隨機密碼；自己給的密碼用 getpass 讀、至少 8 個字，不放在指令參數（#149 第 3 項）。
"""

from __future__ import annotations

from contextlib import contextmanager

import pytest

import manage_passwords
from auth import verify_password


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


def install_cli(monkeypatch, *args, row=None):
    """假的管理帳號連線＋指令參數。回傳連線；連線被打開過才會有 opened = True。"""
    import db

    connection = _Connection(row or {"teacher_id": 7, "account": "T007"})
    connection.opened = False

    @contextmanager
    def admin_connection():
        connection.opened = True
        yield connection

    def other_connection(**_):
        raise AssertionError("重設密碼只能用管理帳號：讀取帳號只能讀，寫入帳號改不了密碼（#234）")

    monkeypatch.setattr(db, "get_admin_connection", admin_connection)
    monkeypatch.setattr(db, "get_connection", other_connection)
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan_test")
    # main() 會把 DB_NAME 指向 TEST_DB_NAME（cli_db.py）：先用 monkeypatch 設一次，測試結束才會還原，
    # 不然後面用真資料庫的測試會連到這個不存在的庫。
    monkeypatch.setenv("DB_NAME", "AttentionLessonPlan_test")
    monkeypatch.setattr(manage_passwords.sys, "argv", ["manage_passwords.py", *args])
    return connection


def stored_hash(connection) -> str:
    [params] = [p for s, p in connection.log if s.startswith("UPDATE teacher SET password_hash")]
    return params[0]


def fake_getpass(monkeypatch, *answers):
    replies = iter(answers)
    monkeypatch.setattr(manage_passwords.getpass, "getpass", lambda prompt="": next(replies))


def test_main_uses_admin_connection(monkeypatch):
    # 正式站的 DB_USER 只能讀（ADR 0001），寫入帳號改不了密碼（#234），重設密碼要走 DB_ADMIN_USER。
    connection = install_cli(monkeypatch, "teacher", "A", "王老師")

    manage_passwords.main()

    assert connection.commits == 1


def test_main_generates_random_password_by_default(monkeypatch, capsys):
    connection = install_cli(monkeypatch, "teacher", "A", "王老師")

    manage_passwords.main()

    printed = capsys.readouterr().out
    line = next(text for text in printed.splitlines() if text.startswith("新密碼："))
    password = line.removeprefix("新密碼：").split("（")[0]
    assert len(password) >= 12
    assert verify_password(password, stored_hash(connection))


def test_generated_passwords_differ(monkeypatch, capsys):
    for _ in range(2):
        install_cli(monkeypatch, "teacher", "A", "王老師")
        manage_passwords.main()
    passwords = [text for text in capsys.readouterr().out.splitlines() if text.startswith("新密碼：")]
    assert len(set(passwords)) == 2


def test_main_ask_reads_password_with_getpass(monkeypatch, capsys):
    connection = install_cli(monkeypatch, "teacher", "A", "王老師", "--ask")
    fake_getpass(monkeypatch, "long-enough-pw", "long-enough-pw")

    manage_passwords.main()

    assert verify_password("long-enough-pw", stored_hash(connection))
    assert "long-enough-pw" not in capsys.readouterr().out
    assert connection.commits == 1


@pytest.mark.parametrize("password", ["", "1234", "a" * (manage_passwords.MIN_PASSWORD_LENGTH - 1)])
def test_main_ask_rejects_short_password(monkeypatch, password):
    connection = install_cli(monkeypatch, "teacher", "A", "王老師", "--ask")
    fake_getpass(monkeypatch, password, password)

    with pytest.raises(SystemExit, match="至少"):
        manage_passwords.main()

    assert not connection.opened


def test_main_ask_rejects_mismatched_confirmation(monkeypatch):
    connection = install_cli(monkeypatch, "teacher", "A", "王老師", "--ask")
    fake_getpass(monkeypatch, "long-enough-pw", "long-enough-pX")

    with pytest.raises(SystemExit, match="不一樣"):
        manage_passwords.main()

    assert not connection.opened


def test_main_refuses_password_in_arguments(monkeypatch):
    """密碼放在指令參數會留在 shell 歷史與程序清單裡。"""
    connection = install_cli(monkeypatch, "teacher", "A", "王老師", "new-pass-3")

    with pytest.raises(SystemExit, match="--ask"):
        manage_passwords.main()

    assert not connection.opened


def test_main_prod_flag_still_works_with_ask(monkeypatch):
    connection = install_cli(monkeypatch, "student", "A", "G1_S03", "--ask", "--prod",
                             row={"student_id": 3, "account": "S003"})
    monkeypatch.setenv("DB_NAME", "AttentionLessonPlan")
    fake_getpass(monkeypatch, "long-enough-pw", "long-enough-pw")

    manage_passwords.main()

    assert connection.commits == 1
