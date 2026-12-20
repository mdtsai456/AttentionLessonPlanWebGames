"""建立學生遊戲場次所需的交易式 SQL。"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import pymysql

from auth import token_digest
from db import get_connection
from games import GAME_RESULT_TABLES
from queries import CORE_STAT_COLUMNS, RESULT_EXTRA_COLUMNS

# assessment_result 裡由後端在收件時填的欄位（#140）。receipt 參數是這幾個 key 的 dict；
# 沒給（或少了某個 key）就存 NULL。
RECEIPT_COLUMNS = ("received_at", "clock_correction_seconds", "ticket_issued_at")


def insert_session_with_stats(
    grade: str,
    case_id: str,
    school: str,
    start_time: datetime,
    game_type: str,
    current_day: int,
    end_time: datetime | None,
    stats: dict[str, Any],
    mode: str = "single",
    pair_id: str | None = None,
    session_id: str | None = None,
    receipt: dict[str, Any] | None = None,
) -> str:
    """建立 Session 與五個共用遊戲統計欄位，並回傳 UUID。

    receipt 是後端收件時填的 received_at／clock_correction_seconds／ticket_issued_at（#140）。

    學生必須已在 student 表：呼叫端（routers/sessions.py）已確認成績身分就是登入的學生。
    不在表裡時（例如請求途中被刪除）由外鍵擋下，拋出 errno 1452 的 IntegrityError。
    以前這裡先 INSERT IGNORE INTO student，撞到重複被忽略時 AUTO_INCREMENT 仍會用掉一號，
    之後新增的學生帳號（S 加 student_id）就會跳號（#157）。

    mode 預設為 "single"，pair_id 預設為 None。既有單人呼叫端可沿用此預設值。
    後端依傳入值儲存這兩個欄位。
    """
    table_name = GAME_RESULT_TABLES.get(game_type)
    if table_name is None:
        raise ValueError(f"不支援的遊戲類型：{game_type}")

    # 前端帶了 submissionId 時，呼叫端會傳入由它推導的 UUID（routers/sessions.py
    # submission_session_id），重送同一筆會撞主鍵而不是多一列。
    session_id = session_id or str(uuid4())
    receipt = receipt or {}
    assessment_sql = f"""
        INSERT INTO assessment_result
            (grade, case_id, school, uuid, start_time, game_type,
             mode, pair_id, current_day, end_time, {", ".join(RECEIPT_COLUMNS)})
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
    """
    # 共同統計欄位之外，DAT／EFT 另寫 assets_used（RESULT_EXTRA_COLUMNS）。
    result_columns = CORE_STAT_COLUMNS + RESULT_EXTRA_COLUMNS.get(table_name, ())
    stat_placeholders = ", ".join(["%s"] * len(result_columns))
    result_sql = f"""
        INSERT INTO {table_name}
            (grade, case_id, school, uuid, {", ".join(result_columns)})
        VALUES (%s, %s, %s, %s, {stat_placeholders})
    """

    assessment_params = [
        grade,
        case_id,
        school,
        session_id,
        start_time,
        game_type,
        mode,
        pair_id,
        current_day,
        end_time,
        *[receipt.get(column) for column in RECEIPT_COLUMNS],
    ]
    result_params = [
        grade,
        case_id,
        school,
        session_id,
        *[stats.get(column) for column in result_columns],
    ]

    with get_connection(write=True) as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(assessment_sql, assessment_params)
                cursor.execute(result_sql, result_params)
            connection.commit()
        except Exception:
            try:
                connection.rollback()
            except Exception:
                # 連線中斷時 rollback 也可能失敗；仍須保留原始寫入例外。
                pass
            raise

    return session_id


def upgrade_session_stats(
    session_id: str,
    grade: str,
    case_id: str,
    school: str,
    game_type: str,
    end_time: datetime | None,
    stats: dict[str, Any],
    receipt: dict[str, Any] | None = None,
) -> bool:
    """同一場（同一個 submissionId）已寫入時，用關卡較高的成績更新那一列。

    遊戲到中場先送第 3 關成績，打完再用同一個 submissionId 送第 6 關，
    同一場在報表裡只會有一列。新成績的 stage 沒有比已存的高時不動
    （逾時重送同一筆、晚到的第 3 關），回傳是否有更新。

    有更新時，received_at 與 clock_correction_seconds 換成這一次的（和結束時間、成績一起，#140；
    receipt 沒給就保留原值）；沒更新時保留第一次收到的。ticket_issued_at 同一局本來就相同，
    只在原本是 NULL（這個欄位上線前寫入的第 3 關）時補上。
    ticket_issued_at 是開局時的伺服器時間；裝置說斷線時開的局用頁面載入時預拿的票（#175），這個時間會早於真正開局，只能當下限。
    """
    table_name = GAME_RESULT_TABLES.get(game_type)
    if table_name is None:
        raise ValueError(f"不支援的遊戲類型：{game_type}")
    new_stage = stats.get("stage")
    if new_stage is None:
        return False

    receipt = receipt or {}
    extra_columns = RESULT_EXTRA_COLUMNS.get(table_name, ())
    # 額外欄位沒帶值（例如第 6 關是舊版前端送的）就保留第 3 關已存的值，不蓋成 NULL。
    stat_assignments = ", ".join(
        [f"r.{column} = %s" for column in CORE_STAT_COLUMNS]
        + [f"r.{column} = COALESCE(%s, r.{column})" for column in extra_columns]
    )
    sql = f"""
        UPDATE {table_name} AS r
        JOIN assessment_result AS a
          ON a.grade = r.grade AND a.case_id = r.case_id
         AND a.school = r.school AND a.uuid = r.uuid
        SET {stat_assignments}, a.end_time = %s,
            a.received_at = COALESCE(%s, a.received_at),
            a.clock_correction_seconds = COALESCE(%s, a.clock_correction_seconds),
            a.ticket_issued_at = COALESCE(a.ticket_issued_at, %s)
        WHERE r.grade = %s AND r.case_id = %s AND r.school = %s AND r.uuid = %s
          AND (r.stage IS NULL OR r.stage < %s)
    """
    params = [
        *[stats.get(column) for column in CORE_STAT_COLUMNS + extra_columns],
        end_time,
        *[receipt.get(column) for column in RECEIPT_COLUMNS],
        grade,
        case_id,
        school,
        session_id,
        new_stage,
    ]

    with get_connection(write=True) as connection:
        try:
            with connection.cursor() as cursor:
                updated = cursor.execute(sql, params)
            connection.commit()
        except Exception:
            try:
                connection.rollback()
            except Exception:
                pass
            raise

    return bool(updated)


# 帳號與密碼登入，見 docs/adr/0004-teacher-student-password-login.md。


def insert_login_session(
    token: str,
    subject_type: str,
    expires_at: datetime,
    *,
    teacher_id: int | None = None,
    grade: str | None = None,
    case_id: str | None = None,
    school: str | None = None,
) -> None:
    """建立一筆登入憑證。老師只填 teacher_id；學生只填 grade/case_id/school。

    created_at 跟 expires_at 一樣存 Python 算的 UTC 時間，不用 SQL 的 NOW()：
    NOW() 依資料庫時區而定，extend_login_session 拿兩欄一起算 8 小時上限時才不會差好幾小時。
    token 欄位存 token_digest(token)，不存原本的 token；這一節的函式都一樣。
    """
    created_at = datetime.now(timezone.utc)
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO login_session "
                "(token, subject_type, teacher_id, grade, case_id, school, "
                " created_at, expires_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                [token_digest(token), subject_type, teacher_id, grade, case_id, school,
                 created_at, expires_at],
            )
        connection.commit()


def replace_login_session(
    token: str,
    subject_type: str,
    expires_at: datetime,
    *,
    teacher_id: int | None = None,
    grade: str | None = None,
    case_id: str | None = None,
    school: str | None = None,
) -> None:
    """新登入接手：刪掉同一帳號原本的登入憑證，再建立這次的，在同一個交易內完成。

    見 docs/adr/0005-block-duplicate-login.md。原本的分頁下次呼叫 API 會拿到 401、回登入頁；
    沒按登出就關掉分頁的學生，也不會被自己留下的舊登入擋在外面。
    學生另外清掉遊戲鎖（game_lock），新裝置不用等舊分頁的鎖逾時才能進同一款遊戲；
    舊分頁的 token 已刪除，下一次呼叫 API 會先拿到 401、回登入頁。
    created_at 和 insert_login_session 一樣存 Python 算的 UTC 時間（8 小時上限要用）。
    """
    created_at = datetime.now(timezone.utc)
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            _take_over(
                cursor, token, subject_type, created_at, expires_at,
                teacher_id=teacher_id, grade=grade, case_id=case_id, school=school,
            )
        connection.commit()


def replace_student_login_sessions(
    grants: list[tuple[str, str, str, str]], expires_at: datetime
) -> None:
    """雙人登入：替每位學生做 replace_login_session 的接手，全部在同一個交易內完成（issue #138）。

    grants 是 (token, grade, case_id, school)。任何一位寫入失敗時都不 commit，
    連線關閉時整個交易撤銷，每位原本的登入都還在，不會只接手到一位。
    """
    created_at = datetime.now(timezone.utc)
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            for token, grade, case_id, school in grants:
                _take_over(
                    cursor, token, "student", created_at, expires_at,
                    grade=grade, case_id=case_id, school=school,
                )
        connection.commit()


def _take_over(
    cursor,
    token: str,
    subject_type: str,
    created_at: datetime,
    expires_at: datetime,
    *,
    teacher_id: int | None = None,
    grade: str | None = None,
    case_id: str | None = None,
    school: str | None = None,
) -> None:
    """刪掉同一帳號原本的登入（學生另外清遊戲鎖），再新增這次的。不 commit，由呼叫端決定。"""
    if subject_type == "teacher":
        where, params = "subject_type = 'teacher' AND teacher_id = %s", [teacher_id]
    else:
        where, params = (
            "subject_type = 'student' AND grade = %s AND case_id = %s AND school = %s",
            [grade, case_id, school],
        )
    cursor.execute(f"DELETE FROM login_session WHERE {where}", params)
    if subject_type == "student":
        try:
            cursor.execute(
                "DELETE FROM game_lock WHERE grade = %s AND case_id = %s AND school = %s",
                [grade, case_id, school],
            )
        except pymysql.err.ProgrammingError as exc:
            # 1146：正式庫還沒建 game_lock（見 docs/database-schema.md）。沒有鎖可清，登入照常。
            if exc.args[0] != 1146:
                raise
    cursor.execute(
        "INSERT INTO login_session "
        "(token, subject_type, teacher_id, grade, case_id, school, "
        " created_at, expires_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
        [token_digest(token), subject_type, teacher_id, grade, case_id, school,
         created_at, expires_at],
    )


def extend_login_session(
    token: str, now: datetime, idle_timeout: timedelta, max_lifetime: timedelta
) -> bool:
    """把尚未過期的登入憑證延到 now + idle_timeout，但不超過 created_at + max_lifetime。

    GREATEST 保留原本較晚的到期時間，所以不會把登入縮短。
    CAST 讓參數以 DATETIME 比較，不依賴字串與 DATETIME 混用時的隱性轉型。
    已過期或不存在的 token 不更新，回傳 False。

    是否有效要在 UPDATE 之後另外查，不能看 UPDATE 的影響列數：pymysql 預設回傳
    「值有改變」的列數，算出的到期時間和原本相同時（同一秒送兩次、已到 8 小時上限、
    原本的到期時間比 now + idle_timeout 晚）會回 0，有效的登入會被誤判成失效。
    """
    digest = token_digest(token)
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "UPDATE login_session "
                "SET expires_at = LEAST(GREATEST(expires_at, CAST(%s AS DATETIME)), "
                "                       created_at + INTERVAL %s SECOND) "
                "WHERE token = %s AND expires_at > %s",
                [now + idle_timeout, int(max_lifetime.total_seconds()), digest, now],
            )
            cursor.execute(
                "SELECT 1 FROM login_session WHERE token = %s AND expires_at > %s",
                [digest, now],
            )
            alive = cursor.fetchone() is not None
        connection.commit()
    return alive


def delete_login_session(token: str) -> None:
    """登出時，刪除登入憑證。token 不存在時，也視為成功，符合冪等行為。"""
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM login_session WHERE token = %s", [token_digest(token)])
        connection.commit()


# 同帳號雙分頁玩同一款遊戲的鎖定，見 docs/adr/0006-game-lock.md。


def acquire_game_lock(
    grade: str,
    case_id: str,
    school: str,
    game_id: str,
    lock_id: str,
    now: datetime,
    stale_before: datetime,
) -> bool:
    """嘗試取得鎖，回傳是否成功取得。

    沒有人持有鎖（第一次 INSERT），或現有持有者的心跳已經逾時（heartbeat_at
    早於 stale_before）時才會換成這次的 lock_id；否則保留原本的持有者。
    用 INSERT ... ON DUPLICATE KEY UPDATE 讓「檢查＋換人」在同一筆 SQL 內完成，
    不會跟另一個分頁的 acquire 交錯出兩邊都以為自己拿到鎖。
    """
    sql = """
        INSERT INTO game_lock
            (grade, case_id, school, game_id, lock_id, acquired_at, heartbeat_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
            lock_id = IF(heartbeat_at < %s, VALUES(lock_id), lock_id),
            acquired_at = IF(heartbeat_at < %s, VALUES(acquired_at), acquired_at),
            heartbeat_at = IF(heartbeat_at < %s, VALUES(heartbeat_at), heartbeat_at)
    """
    params = [
        grade, case_id, school, game_id, lock_id, now, now,
        stale_before, stale_before, stale_before,
    ]
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(sql, params)
            cursor.execute(
                "SELECT lock_id FROM game_lock "
                "WHERE grade = %s AND case_id = %s AND school = %s AND game_id = %s",
                [grade, case_id, school, game_id],
            )
            row = cursor.fetchone()
        connection.commit()
    return bool(row) and row["lock_id"] == lock_id


def heartbeat_game_lock(
    grade: str, case_id: str, school: str, game_id: str, lock_id: str, now: datetime
) -> bool:
    """持有者定期刷新心跳，回傳是否仍是目前的持有者（lock_id 相符才會真的更新）。"""
    sql = """
        UPDATE game_lock SET heartbeat_at = %s
        WHERE grade = %s AND case_id = %s AND school = %s AND game_id = %s AND lock_id = %s
    """
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(sql, [now, grade, case_id, school, game_id, lock_id])
            # 不看 UPDATE 的影響列數：pymysql 預設回傳「值有改變」的列數，
            # 同一秒內的兩次心跳 heartbeat_at 不變會回 0，持有者會被誤判成已被換掉。
            cursor.execute(
                "SELECT 1 FROM game_lock "
                "WHERE grade = %s AND case_id = %s AND school = %s AND game_id = %s AND lock_id = %s",
                [grade, case_id, school, game_id, lock_id],
            )
            still_holder = cursor.fetchone() is not None
        connection.commit()
    return still_holder


def release_game_lock(
    grade: str, case_id: str, school: str, game_id: str, lock_id: str
) -> None:
    """離開或結算成功時釋放鎖。lock_id 不符（鎖已被別人取走）時不動，也視為成功。"""
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "DELETE FROM game_lock "
                "WHERE grade = %s AND case_id = %s AND school = %s "
                "AND game_id = %s AND lock_id = %s",
                [grade, case_id, school, game_id, lock_id],
            )
        connection.commit()


# 被退回的成績（#139，routers/rejected_scores.py）。


def record_rejected_score(
    *,
    grade: str,
    case_id: str,
    school: str,
    game_type: str,
    mode: str,
    submission_id: str | None,
    current_day: int | None,
    stage: int | None,
    played_at: datetime | None,
    status: int | None,
    reason: str | None,
    reported_at: datetime,
) -> None:
    """記下一筆被退回的成績。

    同一位學生、同一款遊戲、同一個 submissionId 只留一列（uq_rejected_play）：再回報時更新狀態碼、
    原因與較高的關卡，不動第一次回報的時間。已處理的那一列只有在回報的關卡比原本高時（例如第 3 關
    處理完，第 6 關又被退回）才重新列出，這是老師還沒看過的成績；同一關重複回報不改「已處理」。
    沒有 submissionId 的各算一列。
    學生不在 student 表時由外鍵擋下（errno 1452）。
    """
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO rejected_score "
                "(grade, case_id, school, game_type, mode, submission_id, current_day, stage, "
                " played_at, status, reason, reported_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                "ON DUPLICATE KEY UPDATE "
                # 先算已處理與否：MariaDB 依序套用，stage 要等這兩欄比完才更新。
                "  resolved_at = IF(VALUES(stage) > COALESCE(stage, 0), NULL, resolved_at), "
                "  resolved_by = IF(VALUES(stage) > COALESCE(stage, 0), NULL, resolved_by), "
                "  status = VALUES(status), reason = VALUES(reason), "
                "  stage = GREATEST(COALESCE(stage, VALUES(stage)), COALESCE(VALUES(stage), stage))",
                [grade, case_id, school, game_type, mode, submission_id, current_day, stage,
                 played_at, status, reason, reported_at],
            )
        connection.commit()


def resolve_rejected_score(
    rejection_id: int, school: str, teacher_id: int | None, resolved_at: datetime
) -> bool | None:
    """老師標記已處理。回傳 True（這次才標記）、False（之前已處理），查無（或別的場域）回傳 None。"""
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT resolved_at FROM rejected_score WHERE id = %s AND school = %s FOR UPDATE",
                [rejection_id, school],
            )
            row = cursor.fetchone()
            if row is None:
                connection.commit()
                return None
            if row["resolved_at"] is not None:
                connection.commit()
                return False
            cursor.execute(
                "UPDATE rejected_score SET resolved_at = %s, resolved_by = %s WHERE id = %s",
                [resolved_at, teacher_id, rejection_id],
            )
        connection.commit()
    return True
