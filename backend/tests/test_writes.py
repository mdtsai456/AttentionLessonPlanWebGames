"""writes 的公開行為測試。需要測試資料庫。"""

from __future__ import annotations

import uuid
from contextlib import contextmanager
from datetime import datetime
from typing import Any

import pymysql
import pytest

import queries
import writes


SCHOOL = "測試場域"


@pytest.fixture(autouse=True)
def _register_student(request):
    """測試直接呼叫 writes.insert_session_with_stats。存取資料庫的測試皆使用 db fixture。

寫成績不會建學生（#157），所以先建好測試用的學生 G1/S03；insert_student 會一併登記場域。
"""
    if "db" not in request.fixturenames:
        return
    request.getfixturevalue("db").insert_student("G1", "S03", SCHOOL)


START = datetime(2026, 7, 1, 9, 0, 0)
END = datetime(2026, 7, 1, 9, 6, 0)
STATS = {
    "correct_count": 10,
    "wrong_count": 2,
    "accuracy": 0.83,
    "duration": 360000.0,
    "stage": 5,
}


def test_insert_session_with_stats_returns_retrievable_session(db):
    session_id = writes.insert_session_with_stats(
        grade="G1",
        case_id="S03",
        school="測試場域",
        start_time=START,
        game_type="DCCS",
        current_day=1,
        end_time=END,
        stats=STATS,
    )

    parsed_session_id = uuid.UUID(session_id)
    assert parsed_session_id.version == 4
    assert str(parsed_session_id) == session_id
    assert queries.fetch_students("測試場域")[0]["session_count"] == 1

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    assert rows == [
        {
            "uuid": session_id,
            "game_type": "DCCS",
            "mode": "single",
            "pair_id": None,
            "current_day": 1,
            "start_time": START,
            "end_time": END,
        }
    ]
    assert queries.fetch_stats_for_rows(rows)[session_id]["correct_count"] == 10


def test_insert_session_does_not_create_missing_student(db):
    """學生不在 student 表時由外鍵擋下（1452），不會建出沒有帳號、沒有密碼的學生（#157）。"""
    with pytest.raises(pymysql.IntegrityError) as excinfo:
        writes.insert_session_with_stats("G9", "S99", SCHOOL, START, "DCCS", 1, END, STATS)

    assert excinfo.value.args[0] == 1452
    assert not db.query("SELECT 1 FROM student WHERE grade = 'G9' AND case_id = 'S99'")
    assert db.query("SELECT COUNT(*) AS n FROM assessment_result") == [{"n": 0}]


def test_saving_scores_does_not_use_up_student_ids(db):
    """送成績不能消耗 student_id：新學生的帳號（S 加 student_id）要接著現有的編號（#157）。

    以前每次寫成績都先 INSERT IGNORE INTO student，撞到重複被忽略，
    AUTO_INCREMENT 還是會用掉一個號碼。
    """
    def max_student_id():
        return db.query("SELECT MAX(student_id) AS n FROM student")[0]["n"]

    before = max_student_id()
    for day in (1, 2, 3):
        writes.insert_session_with_stats("G1", "S03", SCHOOL, START, "DCCS", day, END, STATS)
    db.insert_student("G1", "S04", SCHOOL)

    assert max_student_id() == before + 1


@pytest.mark.parametrize("game_type", ["DCCS", "DAT", "EFT", "IM", "TGAME"])
def test_insert_session_with_stats_routes_each_game_to_its_result_table(
    db, game_type
):
    session_id = writes.insert_session_with_stats(
        "G1",
        "S03",
        "測試場域",
        START,
        game_type,
        1,
        END,
        STATS,
    )

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    assert rows[0]["game_type"] == game_type
    assert queries.fetch_stats_for_rows(rows)[session_id]["stage"] == 5


def test_insert_session_with_stats_stores_mode_and_pair_id(db):
    session_id = writes.insert_session_with_stats(
        "G1",
        "S03",
        "測試場域",
        START,
        "DAT",
        1,
        END,
        STATS,
        mode="double",
        pair_id="6f1c8e2a-3b7d-4e11-9a52-0c9d7f2b1e44",
    )

    row = db.query(
        "SELECT mode, pair_id FROM assessment_result WHERE uuid = %s", [session_id]
    )
    assert row == [
        {"mode": "double", "pair_id": "6f1c8e2a-3b7d-4e11-9a52-0c9d7f2b1e44"}
    ]


def test_insert_session_with_stats_defaults_to_single_mode(db):
    session_id = writes.insert_session_with_stats(
        "G1", "S03", "測試場域", START, "DCCS", 1, END, STATS
    )

    assert db.query(
        "SELECT mode, pair_id FROM assessment_result WHERE uuid = %s", [session_id]
    ) == [{"mode": "single", "pair_id": None}]


def test_insert_session_with_stats_writes_missing_core_value_as_null(db):
    session_id = writes.insert_session_with_stats(
        "G1",
        "S03",
        "測試場域",
        START,
        "DCCS",
        1,
        END,
        {"correct_count": 10},
    )

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    stats = queries.fetch_stats_for_rows(rows)[session_id]
    assert stats["correct_count"] == 10
    assert stats["wrong_count"] is None
    assert stats["accuracy"] is None
    assert stats["duration"] is None
    assert stats["stage"] is None


DCCS_DETAILS = {
    "frameCorrectCount": 8,
    "frameWrongCount": 1,
    "categoryCorrectCount": 7,
    "categoryWrongCount": 2,
    "modelCorrectCount": 5,
    "modelWrongCount": 0,
    "levelsPlayed": "1,2,3",
}


def test_insert_session_with_stats_stores_dccs_details(db):
    session_id = writes.insert_session_with_stats(
        "G1", "S03", SCHOOL, START, "DCCS", 1, END, {**STATS, **DCCS_DETAILS}
    )

    assert db.query(
        f"SELECT {', '.join(queries.DCCS_DETAIL_COLUMNS)} FROM dccs_result WHERE uuid = %s",
        [session_id],
    ) == [DCCS_DETAILS]


def test_insert_session_with_stats_ignores_stats_the_game_table_does_not_have(db):
    session_id = writes.insert_session_with_stats(
        "G1", "S03", SCHOOL, START, "DAT", 1, END, {**STATS, **DCCS_DETAILS}
    )

    rows = queries.fetch_assessment_rows("G1", "S03", SCHOOL)
    assert queries.fetch_stats_for_rows(rows)[session_id]["correct_count"] == 10


def test_insert_session_with_stats_accepts_unfinished_session(db):
    session_id = writes.insert_session_with_stats(
        "G1",
        "S03",
        "測試場域",
        START,
        "DCCS",
        1,
        None,
        STATS,
    )

    rows = queries.fetch_assessment_rows("G1", "S03", "測試場域")
    assert rows[0]["uuid"] == session_id
    assert rows[0]["end_time"] is None


def test_insert_session_with_stats_rejects_unknown_game_before_connecting(monkeypatch):
    def unexpected_connection(**_):
        raise AssertionError("未知 game_type 不應連線資料庫")

    monkeypatch.setattr(writes, "get_connection", unexpected_connection)

    with pytest.raises(ValueError, match="不支援的遊戲類型：UNKNOWN"):
        writes.insert_session_with_stats(
            "G1",
            "S03",
            "測試場域",
            START,
            "UNKNOWN",
            1,
            END,
            STATS,
        )


class FailingConnection:
    def __init__(self) -> None:
        self.committed = False
        self.execute_count = 0

    @contextmanager
    def cursor(self):
        yield self

    def execute(self, sql: str, params: list[Any]) -> None:
        self.execute_count += 1
        if self.execute_count == 2:  # 第 1 句寫 assessment_result，第 2 句寫遊戲成績表
            raise RuntimeError("result insert failed")

    def commit(self) -> None:
        self.committed = True


def test_insert_session_with_stats_does_not_commit_and_preserves_write_error(monkeypatch):
    """第二句失敗就不 commit；連線關閉時整筆撤銷（真的資料庫見下一個測試）。"""
    connection = FailingConnection()

    @contextmanager
    def failing_connection(**_):
        yield connection

    monkeypatch.setattr(writes, "get_connection", failing_connection)

    with pytest.raises(RuntimeError, match="result insert failed"):
        writes.insert_session_with_stats(
            "G1",
            "S03",
            "測試場域",
            START,
            "DCCS",
            1,
            END,
            STATS,
        )

    assert connection.committed is False


def test_insert_session_with_stats_leaves_no_partial_rows_after_result_failure(db):
    invalid_stats = {**STATS, "accuracy": float("nan")}

    with pytest.raises(pymysql.ProgrammingError):
        writes.insert_session_with_stats(
            "G1",
            "S03",
            "測試場域",
            START,
            "DCCS",
            1,
            END,
            invalid_stats,
        )

    # 學生是 fixture 先建好的；失敗的寫入不能替他留下任何場次。
    assert [row["session_count"] for row in queries.fetch_students("測試場域")] == [0]
    assert queries.fetch_assessment_rows("G1", "S03", "測試場域") == []
    assert not db.query("SELECT uuid FROM dccs_result")


# 素材紀錄（#154）：只有 dat_result／eft_result 有 assets_used。以記錄 SQL 的假連線檢查，不需要資料庫。
class RecordingConnection:
    def __init__(self) -> None:
        self.statements: list[tuple[str, list[Any]]] = []

    @contextmanager
    def cursor(self):
        yield self

    def execute(self, sql: str, params: list[Any]) -> int:
        self.statements.append((" ".join(sql.split()), list(params)))
        return 1

    def fetchone(self) -> None:
        # upgrade_session_stats 先查已存那一場的遊戲；查無資料就照常更新。
        return None

    def commit(self) -> None:
        pass


@pytest.fixture
def recording_connection(monkeypatch):
    connection = RecordingConnection()

    @contextmanager
    def connect(**_):
        yield connection

    monkeypatch.setattr(writes, "get_connection", connect)
    return connection


ASSETS_JSON = '{"shown":["a.png"],"fallback":null}'


@pytest.mark.parametrize(("game_type", "table"), [("DAT", "dat_result"), ("EFT", "eft_result")])
def test_insert_writes_assets_used_for_dat_and_eft(recording_connection, game_type, table):
    writes.insert_session_with_stats(
        "G1", "S03", SCHOOL, START, game_type, 1, END, {**STATS, "assets_used": ASSETS_JSON}
    )

    sql, params = recording_connection.statements[1]
    assert sql.startswith(f"INSERT INTO {table} ")
    assert "assets_used" in sql
    assert params[-1] == ASSETS_JSON


def test_insert_leaves_assets_used_out_for_other_games(recording_connection):
    writes.insert_session_with_stats("G1", "S03", SCHOOL, START, "DCCS", 1, END, STATS)

    sql, _ = recording_connection.statements[1]
    assert "assets_used" not in sql


def test_upgrade_keeps_stored_assets_when_new_value_is_missing(recording_connection):
    writes.upgrade_session_stats(
        "11111111-1111-4111-8111-111111111111", "G1", "S03", SCHOOL, "EFT", END, {**STATS, "stage": 6}
    )

    sql, params = recording_connection.statements[1]
    assert "r.assets_used = COALESCE(%s, r.assets_used)" in sql
    assert None in params


def test_upgrade_overwrites_dccs_details_but_keeps_stored_ones_when_missing(recording_connection):
    """第 6 關送的細項是整場累計，蓋掉第 3 關的；沒帶細項（舊前端）就保留第 3 關存的。"""
    writes.upgrade_session_stats(
        "11111111-1111-4111-8111-111111111111", "G1", "S03", SCHOOL, "DCCS", END,
        {**STATS, "stage": 6, "frameWrongCount": 3},
    )

    sql, params = recording_connection.statements[1]
    for column in queries.DCCS_DETAIL_COLUMNS:
        assert f"r.{column} = COALESCE(%s, r.{column})" in sql
    assert 3 in params


def test_upgrade_leaves_assets_used_out_for_other_games(recording_connection):
    writes.upgrade_session_stats(
        "11111111-1111-4111-8111-111111111111", "G1", "S03", SCHOOL, "DCCS", END, {**STATS, "stage": 6}
    )

    sql, _ = recording_connection.statements[1]
    assert "assets_used" not in sql


# 收件時間（#140）：assessment_result 的三個欄位由 receipt 帶入。
RECEIPT = {
    "received_at": datetime(2026, 12, 20, 1, 2, 3),
    "clock_correction_seconds": -1800,
    "ticket_issued_at": datetime(2026, 12, 20, 0, 55, 0),
}


def test_insert_writes_receipt_into_assessment_result(recording_connection):
    writes.insert_session_with_stats("G1", "S03", SCHOOL, START, "DCCS", 1, END, STATS, receipt=RECEIPT)

    sql, params = recording_connection.statements[0]
    assert sql.startswith("INSERT INTO assessment_result ")
    assert "received_at, clock_correction_seconds, ticket_issued_at" in sql
    assert sql.count("%s") == len(params)
    assert params[-3:] == [RECEIPT["received_at"], -1800, RECEIPT["ticket_issued_at"]]


def test_insert_without_receipt_stores_null(recording_connection):
    writes.insert_session_with_stats("G1", "S03", SCHOOL, START, "DCCS", 1, END, STATS)

    _, params = recording_connection.statements[0]
    assert params[-3:] == [None, None, None]


def test_upgrade_updates_receipt_and_fills_missing_ticket_time(recording_connection):
    writes.upgrade_session_stats(
        "11111111-1111-4111-8111-111111111111", "G1", "S03", SCHOOL, "DCCS", END,
        {**STATS, "stage": 6}, receipt=RECEIPT,
    )

    sql, params = recording_connection.statements[1]
    assert "a.received_at = COALESCE(%s, a.received_at)" in sql
    assert "a.clock_correction_seconds = COALESCE(%s, a.clock_correction_seconds)" in sql
    assert "a.ticket_issued_at = COALESCE(a.ticket_issued_at, %s)" in sql
    assert sql.count("%s") == len(params)
    assert params[-8:-5] == [RECEIPT["received_at"], -1800, RECEIPT["ticket_issued_at"]]


# 登入接手遇到 1020 整筆重跑一次（#239）。真的資料庫重現見 test_concurrent_writes_db.py。


class TakeoverConnection:
    """每開一條連線記一次；errors 裡還有的就在接手時丟出，模擬那一輪拿到的錯誤。"""

    def __init__(self, errors: list[Exception]) -> None:
        self.errors = errors
        self.opened = 0
        self.commits = 0

    @contextmanager
    def connect(self, **_):
        self.opened += 1
        yield self

    @contextmanager
    def cursor(self):
        yield self

    def execute(self, sql: str, params: list[Any]) -> None:
        if sql.startswith("DELETE FROM login_session") and self.errors:
            raise self.errors.pop(0)

    def fetchall(self) -> list[dict]:
        return [{"token": "old-digest"}]

    def commit(self) -> None:
        self.commits += 1


def take_over_with(monkeypatch, errors: list[Exception]) -> TakeoverConnection:
    connection = TakeoverConnection(errors)
    monkeypatch.setattr(writes, "get_connection", connection.connect)
    return connection


def log_in_as_student() -> None:
    writes.replace_login_session("new-token", "student", END, grade="G1", case_id="S03", school=SCHOOL)


def test_takeover_reruns_once_on_record_changed(monkeypatch):
    connection = take_over_with(monkeypatch, [pymysql.err.OperationalError(1020, "Record has changed")])

    log_in_as_student()

    assert (connection.opened, connection.commits) == (2, 1)


def test_takeover_gives_up_after_a_second_record_changed(monkeypatch):
    connection = take_over_with(monkeypatch, [pymysql.err.OperationalError(1020, "Record has changed")] * 2)

    with pytest.raises(pymysql.err.OperationalError) as raised:
        log_in_as_student()

    assert raised.value.args[0] == 1020
    assert (connection.opened, connection.commits) == (2, 0)


def test_takeover_does_not_rerun_other_errors(monkeypatch):
    connection = take_over_with(monkeypatch, [pymysql.err.OperationalError(1213, "Deadlock found")])

    with pytest.raises(pymysql.err.OperationalError):
        log_in_as_student()

    assert (connection.opened, connection.commits) == (1, 0)
