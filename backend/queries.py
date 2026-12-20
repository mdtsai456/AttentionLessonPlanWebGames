"""SQL 查詢模組，負責查詢資料庫。"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from auth import token_digest
from db import get_read_connection

# assessment_result.game_type → 各遊戲細部表
GAME_RESULT_TABLES = {
    "DCCS": "dccs_result",
    "DAT": "dat_result",
    "EFT": "eft_result",
    "IM": "im_result",
    "TGAME": "tgame_result",
}

# /report 回傳的核心統計欄位（duration 單位為毫秒）
CORE_STAT_COLUMNS = (
    "correct_count",
    "wrong_count",
    "accuracy",
    "duration",
    "stage",
    "level_accuracy",
    "avg_reaction_ms",
    "question_count",
    "aim_ratio",
    "focus_ms",
)

# DCCS 另送的細項（#195）：三種規則各自的對錯數，以及玩過哪幾關（逗號分隔，例如 "1,2,3"）。
# 欄位名稱就是前端 stat 去掉 DCCS_ 前綴，見 routers/sessions.py 的 dccs_detail_stats。
DCCS_DETAIL_COLUMNS = (
    "frameCorrectCount",
    "frameWrongCount",
    "categoryCorrectCount",
    "categoryWrongCount",
    "modelCorrectCount",
    "modelWrongCount",
    "levelsPlayed",
)

# 只有部分遊戲的細部表才有的欄位，POST /api/sessions 寫入，/report 不讀。
# assets_used：這一局看到的素材圖（JSON 字串，見 assets_used.py，#154）。
RESULT_EXTRA_COLUMNS: dict[str, tuple[str, ...]] = {
    "dccs_result": DCCS_DETAIL_COLUMNS,
    "dat_result": ("assets_used",),
    "eft_result": ("assets_used",),
}


@contextmanager
def read_snapshot() -> Iterator[Any]:
    """一條唯讀連線、一個 REPEATABLE READ 交易：在裡面查的都是同一個時間點的資料（#192）。

    把拿到的連線傳給這個模組的查詢（connection=...）就在這個快照裡查。分析匯出用它，
    名冊、場次與各關統計才不會一部分是新寫進來的成績、一部分還是舊的。
    WITH CONSISTENT SNAPSHOT 讓快照在交易開始時就定下來。連線關閉時交易跟著結束。
    """
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            cursor.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
        yield connection


@contextmanager
def _read_cursor(connection: Any = None) -> Iterator[Any]:
    """在 connection（例如 read_snapshot 的連線）上開 cursor；沒給就自己開一條唯讀連線，用完關掉。"""
    if connection is not None:
        with connection.cursor() as cursor:
            yield cursor
        return
    with get_read_connection() as own_connection:
        with own_connection.cursor() as cursor:
            yield cursor


def fetch_assessment_rows(
    grade: str,
    case_id: str,
    school: str,
    game_type: str | None = None,
    mode: str | None = None,
) -> list[dict[str, Any]]:
    """查詢場次索引表 assessment_result。

    SELECT 也取得 mode／pair_id。目前組裝回應時，不提供 pair_id。
    保留此欄位供後續比對雙人搭檔。
    """
    sql = """
        SELECT uuid, game_type, mode, pair_id, current_day, start_time, end_time
        FROM assessment_result
        WHERE grade = %s AND case_id = %s AND school = %s
    """
    params: list[Any] = [grade, case_id, school]

    if game_type is not None:
        sql += " AND game_type = %s"
        params.append(game_type)

    if mode is not None:
        sql += " AND mode = %s"
        params.append(mode)

    sql += " ORDER BY start_time DESC"

    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(sql, params)
            return list(cursor.fetchall())


def fetch_school_session_rows(school: str, connection: Any = None) -> list[dict[str, Any]]:
    """某個場域全部學生的場次索引，供分析匯出一次取完（不逐位學生查詢）。

    先依學生、再依開始時間由新到舊；同一位學生內的順序和 fetch_assessment_rows 相同。
    另外取後端收件時填的三個時間欄位（#140），只有分析匯出提供。
    """
    sql = """
        SELECT grade, case_id, uuid, game_type, mode, pair_id,
               current_day, start_time, end_time,
               received_at, clock_correction_seconds, ticket_issued_at
        FROM assessment_result
        WHERE school = %s
        ORDER BY grade, case_id, start_time DESC
    """
    with _read_cursor(connection) as cursor:
        cursor.execute(sql, [school])
        return list(cursor.fetchall())


def fetch_game_stats_by_uuids(
    table_name: str,
    uuids: list[str],
    connection: Any = None,
) -> dict[str, dict[str, Any]]:
    """依 uuid 批次查詢遊戲明細表。

    table_name 以 f-string 加入 SQL，來源僅限 GAME_RESULT_TABLES 白名單，不接受外部輸入。
    uuids 使用參數化查詢。
    """
    if not uuids:
        return {}

    placeholders = ", ".join(["%s"] * len(uuids))
    sql = f"""
        SELECT uuid, {", ".join(CORE_STAT_COLUMNS)}
        FROM {table_name}
        WHERE uuid IN ({placeholders})
    """

    with _read_cursor(connection) as cursor:
        cursor.execute(sql, uuids)
        rows = cursor.fetchall()

    return {row["uuid"]: row for row in rows}


def fetch_stats_for_rows(
    rows: list[dict[str, Any]], connection: Any = None
) -> dict[str, dict[str, Any]]:
    """依 game_type 將場次分組，再逐表查詢統計，建立 uuid 與統計列的對應關係。

    此函式負責 build_play_records 所需的資料庫查詢。
    合併邏輯使用純函式，可直接以 dict 測試。
    """
    stats_by_uuid: dict[str, dict[str, Any]] = {}
    uuids_by_game_type: dict[str, list[str]] = {}

    for row in rows:
        uuids_by_game_type.setdefault(row["game_type"], []).append(row["uuid"])

    for db_game_type, uuids in uuids_by_game_type.items():
        table_name = GAME_RESULT_TABLES.get(db_game_type)
        if table_name is None:
            continue
        stats_by_uuid.update(fetch_game_stats_by_uuids(table_name, uuids, connection))

    return stats_by_uuid


def fetch_students(school: str | None = None, connection: Any = None) -> list[dict[str, Any]]:
    """查詢學生名冊與遊玩概況，包含沒有場次的學生。

    1. 使用 COUNT(a.uuid)。LEFT JOIN 會為零場次學生產生一列，右側欄位為 NULL。
       COUNT(*) 會將該列計為一場。
    2. WHERE 只篩選 s.school。零場次學生的 a.school 為 NULL。
       篩選 a.school 會排除這些學生，使 LEFT JOIN 產生 INNER JOIN 的結果。
    3. ON 包含全部三個鍵欄位。缺少 school 時，不同場域的同名學生會互相連接，增加場次數。

    目前有數十至數百位學生，查詢不分頁。
    若 student 增至數萬列，須加入 LIMIT/OFFSET 與 school 索引。
    school 不是主鍵的最左前綴，此查詢會掃描整張 student 表。
    """
    sql = """
        SELECT s.grade, s.case_id, s.school,
               COUNT(a.uuid)     AS session_count,
               MAX(a.start_time) AS last_played_at
        FROM student s
        LEFT JOIN assessment_result a
               ON a.grade   = s.grade
              AND a.case_id = s.case_id
              AND a.school  = s.school
    """
    params: list[Any] = []

    if school is not None:
        sql += " WHERE s.school = %s"
        params.append(school)

    sql += """
        GROUP BY s.grade, s.case_id, s.school
        ORDER BY s.school, s.grade, s.case_id
    """

    with _read_cursor(connection) as cursor:
        cursor.execute(sql, params)
        return list(cursor.fetchall())


# 參照資料：場域與老師名錄。


def fetch_schools() -> list[dict[str, Any]]:
    """場域清單，依 sort_order、再依 school 排序。"""
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT school, display_name, sort_order
                FROM school
                ORDER BY sort_order, school
                """
            )
            return list(cursor.fetchall())


def fetch_teachers(school: str) -> list[dict[str, Any]]:
    """某場域的老師清單，依 teacher_id（建立順序）排序。"""
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT teacher_id, name
                FROM teacher
                WHERE school = %s
                ORDER BY teacher_id
                """,
                [school],
            )
            return list(cursor.fetchall())


def fetch_teacher(teacher_id: int) -> dict[str, Any] | None:
    """查詢單一老師。查無資料時，回傳 None，由 router 轉為 404。"""
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT teacher_id, name, school FROM teacher WHERE teacher_id = %s",
                [teacher_id],
            )
            return cursor.fetchone()


# 帳號與密碼登入，見 docs/adr/0004-teacher-student-password-login.md。


def fetch_teacher_by_account(account: str, connection: Any = None) -> dict[str, Any] | None:
    """依全域唯一的 account 查詢老師，包含 password_hash。查無資料時，回傳 None。

    teacher.name 僅在 school 內唯一，受 uq_teacher_school_name 約束，不用於登入。
    登入使用全域唯一的 account，見 ADR 0004。
    """
    with _read_cursor(connection) as cursor:
        cursor.execute(
            "SELECT teacher_id, account, name, school, password_hash FROM teacher "
            "WHERE account = %s",
            [account],
        )
        return cursor.fetchone()


def fetch_student_by_account(account: str) -> dict[str, Any] | None:
    """依全域唯一的 account 查詢學生，包含 password_hash。查無資料時，回傳 None。

    grade_caseId，也就是 studentKey，可能在不同場域重複，不用於登入。
    登入使用全域唯一的 account，見 ADR 0004。
    """
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT grade, case_id, school, password_hash FROM student "
                "WHERE account = %s",
                [account],
            )
            return cursor.fetchone()


def fetch_student_account(grade: str, case_id: str, school: str) -> str | None:
    """某場域某位學生的登入帳號。查無此學生或尚未設定帳號時，回傳 None。"""
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT account FROM student WHERE grade = %s AND case_id = %s AND school = %s",
                [grade, case_id, school],
            )
            row = cursor.fetchone()
    return row["account"] if row else None


def fetch_student_accounts(school: str) -> list[dict[str, Any]]:
    """某場域所有學生的登入帳號，依 grade、case_id 排序；還沒有帳號的學生不列。

    只給素材平台核對老師帳號時用（routers/asset_service.py）：老師只能替自己場域的學生上傳素材。
    """
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT account, grade, case_id FROM student "
                "WHERE school = %s AND account IS NOT NULL "
                "ORDER BY grade, case_id",
                [school],
            )
            return list(cursor.fetchall())


def fetch_login_session(token: str) -> dict[str, Any] | None:
    """查詢登入 token。不存在時，回傳 None，由 router 轉為 401，不區分過期狀態。

    用 token_digest(token) 查（表裡只存雜湊）；回傳的欄位不含 token。
    老師的登入一起帶出 teacher_name、teacher_school，每次請求不必再查一次 teacher 表（#192）；
    老師列已不在（或是學生的登入）時這兩欄是 None。
    """
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT s.subject_type, s.teacher_id, s.grade, s.case_id, s.school, s.expires_at, "
                "       t.name AS teacher_name, t.school AS teacher_school "
                "FROM login_session AS s LEFT JOIN teacher AS t ON t.teacher_id = s.teacher_id "
                "WHERE s.token = %s",
                [token_digest(token)],
            )
            return cursor.fetchone()




# 被退回的成績（#139，routers/rejected_scores.py）。


def count_open_rejected_scores(grade: str, case_id: str, school: str) -> int:
    """這位學生還沒處理的被退回回報筆數。"""
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) AS n FROM rejected_score "
                "WHERE grade = %s AND case_id = %s AND school = %s AND resolved_at IS NULL",
                [grade, case_id, school],
            )
            return int(cursor.fetchone()["n"])


def fetch_open_rejected_scores(school: str, limit: int) -> tuple[list[dict[str, Any]], int]:
    """某場域還沒處理的被退回回報（新到舊，最多 limit 筆）與總筆數。不帶學生的登入帳號（ADR-0004）。"""
    with get_read_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT r.id, r.grade, r.case_id, r.game_type, r.mode, r.current_day, "
                "       r.stage, r.played_at, r.status, r.reason, r.reported_at "
                "FROM rejected_score AS r "
                "WHERE r.school = %s AND r.resolved_at IS NULL "
                "ORDER BY r.reported_at DESC, r.id DESC "
                "LIMIT %s",
                [school, limit],
            )
            rows = list(cursor.fetchall())
            cursor.execute(
                "SELECT COUNT(*) AS n FROM rejected_score WHERE school = %s AND resolved_at IS NULL",
                [school],
            )
            total = int(cursor.fetchone()["n"])
    return rows, total
