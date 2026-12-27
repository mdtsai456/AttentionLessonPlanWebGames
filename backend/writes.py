"""建立學生遊戲場次所需的交易式 SQL。"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

import pymysql

from auth import token_digest
from db import get_connection
from games import GAME_RESULT_TABLES
from queries import CORE_STAT_COLUMNS, RESULT_EXTRA_COLUMNS

# assessment_result 裡由後端在收件時填的欄位（#140）。receipt 參數是這幾個 key 的 dict。
RECEIPT_COLUMNS = ("received_at", "clock_correction_seconds", "ticket_issued_at")

# 第 6 關覆寫第 3 關時，新成績的票最多比已存那一列的票（ticket_issued_at）晚這麼久簽發（#235）。
# 同一局的各關卡共用開局那張票（shared/api.js 只放記憶體，拿到就不再拿）；只有兩個拿票請求同時在路上時，
# 同一局才會拿到兩張，簽發時間差幾秒到幾分鐘。之後才為同一個 submissionId 重新拿的票不能覆寫。
UPGRADE_TICKET_GRACE = timedelta(hours=1)


class DayLimitReached(Exception):
    """這位學生這一天這款遊戲的場次已達上限，這一場沒有寫入。"""


class SubmissionGameMismatch(Exception):
    """同一個 submissionId 已經存成另一款遊戲的成績，這一筆沒有寫入。"""


class UpgradeTicketMismatch(Exception):
    """要覆寫已存的那一場，票卻不是那一局開局時的（#235），這一筆沒有寫入。"""


class PasswordChanged(Exception):
    """核對完密碼、建立登入之前，密碼被重設（或帳號被刪除）。player 是第幾位（1 或 2，單人登入是 1）。"""

    def __init__(self, player: int = 1) -> None:
        super().__init__(player)
        self.player = player


def _lock_student(cursor, grade: str, case_id: str, school: str) -> dict | None:
    """鎖住這位學生的 student 列到交易結束，回傳現在的 password_hash（登入接手用）。

    寫成績和登入接手都先鎖它，同一位學生的這些寫入一次只做一個（#192）。
    要在交易的第一個查詢之前鎖：REPEATABLE READ 的快照從第一個一般 SELECT 開始，
    鎖到之後才查，查到的是前一筆交易 commit 之後的資料。
    """
    cursor.execute(
        "SELECT password_hash FROM student WHERE grade = %s AND case_id = %s AND school = %s FOR UPDATE",
        [grade, case_id, school],
    )
    return cursor.fetchone()


def insert_session_with_stats(
    *,
    session_id: str,
    grade: str,
    case_id: str,
    school: str,
    start_time: datetime,
    game_type: str,
    mode: str,
    pair_id: str | None,
    current_day: int,
    end_time: datetime,
    stats: dict[str, Any],
    receipt: dict[str, Any],
    day_limit: int,
) -> None:
    """建立 Session 與它的遊戲統計（共同欄位加上該款的 RESULT_EXTRA_COLUMNS）。

    session_id 由學生身分與 submissionId 推導（routers/sessions.py 的 submission_session_id），
    重送同一筆會撞主鍵而不是多一列。
    receipt 是後端收件時填的 received_at／clock_correction_seconds／ticket_issued_at（#140）。

    day_limit：這位學生這一天這款遊戲最多幾場，已滿就丟 DayLimitReached、不寫入。
    場次數和寫入在同一個交易裡、先鎖住學生列，同時送來的兩場不會都算成「還差一場」（#192）。
    session_id 這一場已存過時不算新的一場：照常 INSERT，撞主鍵丟 errno 1062，由呼叫端更新那一列。

    學生必須已在 student 表：呼叫端（routers/sessions.py）已確認成績身分就是登入的學生。
    不在表裡時（例如請求途中被刪除）由外鍵擋下，拋出 errno 1452 的 IntegrityError。
    以前這裡先 INSERT IGNORE INTO student，撞到重複被忽略時 AUTO_INCREMENT 仍會用掉一號，
    之後新增的學生帳號（S 加 student_id）就會跳號（#157）。
    """
    table_name = GAME_RESULT_TABLES[game_type]

    assessment_sql = f"""
        INSERT INTO assessment_result
            (grade, case_id, school, uuid, start_time, game_type,
             mode, pair_id, current_day, end_time, {", ".join(RECEIPT_COLUMNS)})
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
    """
    # 共同統計欄位之外，DCCS 另寫細項、DAT／EFT 另寫 assets_used（RESULT_EXTRA_COLUMNS）。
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
        *[receipt[column] for column in RECEIPT_COLUMNS],
    ]
    result_params = [
        grade,
        case_id,
        school,
        session_id,
        *[stats.get(column) for column in result_columns],
    ]

    # 場次上限的計數與兩句寫入在同一個交易：任一句失敗就不 commit，連線關閉時整筆撤銷，
    # 不會只留下 assessment_result。
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            _check_day_limit(cursor, grade, case_id, school, current_day, game_type,
                             session_id, day_limit)
            cursor.execute(assessment_sql, assessment_params)
            cursor.execute(result_sql, result_params)
        connection.commit()


def _check_day_limit(
    cursor, grade: str, case_id: str, school: str, current_day: int, game_type: str,
    session_id: str, day_limit: int,
) -> None:
    """鎖住學生列，算這一天這款遊戲已有幾場；已滿而且 session_id 不是已存的那一場就丟 DayLimitReached。

    一位學生頂多幾百場，掃他的全部場次（主鍵前綴）一起算「這一場存過沒」，不論哪款遊戲。
    """
    _lock_student(cursor, grade, case_id, school)
    cursor.execute(
        "SELECT COALESCE(SUM(current_day = %s AND game_type = %s), 0) AS session_count, "
        "       COALESCE(SUM(uuid = %s), 0) AS already_stored "
        "FROM assessment_result WHERE grade = %s AND case_id = %s AND school = %s",
        [current_day, game_type, session_id, grade, case_id, school],
    )
    row = cursor.fetchone()
    if not row["already_stored"] and row["session_count"] >= day_limit:
        raise DayLimitReached


def upgrade_session_stats(
    *,
    session_id: str,
    grade: str,
    case_id: str,
    school: str,
    game_type: str,
    end_time: datetime,
    stats: dict[str, Any],
    receipt: dict[str, Any],
) -> bool:
    """同一場（同一個 submissionId）已寫入時，用關卡較高的成績更新那一列。

    遊戲到中場先送第 3 關成績，打完再用同一個 submissionId 送第 6 關，
    同一場在報表裡只會有一列。新成績的 stage 沒有比已存的高時不動
    （逾時重送同一筆、晚到的第 3 關），回傳是否有更新。

    有更新時，received_at 與 clock_correction_seconds 換成這一次的（和結束時間、成績一起，#140）；
    沒更新時保留第一次收到的。ticket_issued_at 寫入後不改。

    要覆寫（stage 比已存的高）時，這一次的票要是同一局的（#235）：receipt 的 ticket_issued_at（這一次的票的簽發時間）
    不晚於已存那一列的 ticket_issued_at 加 UPGRADE_TICKET_GRACE，否則丟 UpgradeTicketMismatch、不動那一列。
    留底的第 6 關幾週後才補送，帶的仍是開局那張票，照收；有人之後才為同一個 submissionId 重新拿票，
    拿來蓋掉真實的半局，會被擋下。已存那一列的 ticket_issued_at 是 NULL（#140 之前寫入的）時認不出來，也不覆寫。
    ticket_issued_at 是開局時的伺服器時間；裝置說斷線時開的局用頁面載入時預拿的票（#175），這個時間會早於真正開局，只能當下限，
    但同一局的各關卡仍是同一張票。

    已存的那一場是另一款遊戲時丟 SubmissionGameMismatch、不動那一列（#192）：場次 UUID 不含遊戲，
    客戶端拿同一個 submissionId 送別款遊戲就會撞到它，以前這時更新 0 列，成績無聲遺失。
    """
    table_name = GAME_RESULT_TABLES[game_type]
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
            a.received_at = %s, a.clock_correction_seconds = %s
        WHERE r.grade = %s AND r.case_id = %s AND r.school = %s AND r.uuid = %s
    """
    params = [
        *[stats.get(column) for column in CORE_STAT_COLUMNS + extra_columns],
        end_time,
        receipt["received_at"],
        receipt["clock_correction_seconds"],
        grade,
        case_id,
        school,
        session_id,
    ]

    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            # 和 insert_session_with_stats 一樣先鎖學生列。少了這一步，逾時重送的同一筆還在 INSERT 時，
            # 這裡可以插進去改那一列，INSERT 會拿到 1020（不是 1062）而回 500。
            _lock_student(cursor, grade, case_id, school)
            # 在 SQL 裡比：和場次上限的計數一樣照欄位的定序比，大小寫不同不算另一款。
            cursor.execute(
                # FOR UPDATE：鎖定讀取不建立讀取快照。同一筆同時重送兩次時，後到的等先到的提交後
                # 再讀，不會因 innodb_snapshot_isolation 在下面的 UPDATE 拿到 1020 而回 500。
                # 讀到的關卡與開局票時間就是 UPDATE 時的值：兩列都鎖到交易結束。
                "SELECT a.game_type = %s AS same_game, a.ticket_issued_at, r.stage "
                f"FROM assessment_result AS a LEFT JOIN {table_name} AS r "
                "  ON r.grade = a.grade AND r.case_id = a.case_id AND r.school = a.school AND r.uuid = a.uuid "
                "WHERE a.grade = %s AND a.case_id = %s AND a.school = %s AND a.uuid = %s FOR UPDATE",
                [game_type, grade, case_id, school, session_id],
            )
            stored = cursor.fetchone()
            if not stored["same_game"]:
                raise SubmissionGameMismatch
            if stored["stage"] is not None and stored["stage"] >= stats["stage"]:
                return False
            if not _same_play_ticket(stored["ticket_issued_at"], receipt["ticket_issued_at"]):
                raise UpgradeTicketMismatch
            cursor.execute(sql, params)
        connection.commit()

    return True


def _same_play_ticket(stored_issued_at: datetime | None, new_issued_at: datetime | None) -> bool:
    """新成績的票是不是已存那一局的（見 UPGRADE_TICKET_GRACE）。任一邊沒有簽發時間就認不出來，當成不是。"""
    if stored_issued_at is None or new_issued_at is None:
        return False
    return new_issued_at <= stored_issued_at + UPGRADE_TICKET_GRACE


# 帳號與密碼登入，見 ../docs/adr/0004-teacher-student-password-login.md。
# token 欄位存 token_digest(token)，不存原本的 token；這一節的函式都一樣。

# MariaDB 的 ER_CHECKREAD：交易建立讀取快照之後，要鎖的列被別的交易改過並 commit 了（innodb_snapshot_isolation）。
_RECORD_CHANGED = 1020


def replace_login_session(
    token: str,
    subject_type: str,
    expires_at: datetime,
    *,
    password_hash: str,
    teacher_id: int | None = None,
    grade: str | None = None,
    case_id: str | None = None,
    school: str | None = None,
) -> None:
    """新登入接手：刪掉同一帳號原本的登入憑證，再建立這次的，在同一個交易內完成。

    見 ../docs/adr/0005-block-duplicate-login.md。原本的分頁下次呼叫 API 會拿到 401、回登入頁；
    沒按登出就關掉分頁的學生，也不會被自己留下的舊登入擋在外面。
    學生另外清掉遊戲鎖（game_lock），新裝置不用等舊分頁的鎖逾時才能進同一款遊戲；
    舊分頁的 token 已刪除，下一次呼叫 API 會先拿到 401、回登入頁。

    password_hash 是剛才核對通過的那一個。鎖住帳號後和現在的不同就丟 PasswordChanged、什麼都不改：
    核對密碼和這個交易之間，管理者可能剛好重設了密碼，舊密碼的登入不能成立。

    created_at 跟 expires_at 一樣存 Python 算的 UTC 時間，不用 SQL 的 NOW()：
    NOW() 依資料庫時區而定，extend_login_session 拿兩欄一起算 8 小時上限時才不會差好幾小時。
    """
    created_at = datetime.now(timezone.utc)

    def take_over(cursor) -> None:
        if subject_type == "teacher":
            cursor.execute("SELECT password_hash FROM teacher WHERE teacher_id = %s FOR UPDATE", [teacher_id])
            row = cursor.fetchone()
        else:
            row = _lock_student(cursor, grade, case_id, school)
        if not _same_password(row, password_hash):
            raise PasswordChanged
        _take_over(
            cursor, token, subject_type, created_at, expires_at,
            teacher_id=teacher_id, grade=grade, case_id=case_id, school=school,
        )

    _commit_takeover(take_over)


def replace_student_login_sessions(
    grants: list[tuple[str, str, str, str, str]], expires_at: datetime
) -> None:
    """雙人登入：替每位學生做 replace_login_session 的接手，全部在同一個交易內完成（issue #138）。

    grants 是 (token, grade, case_id, school, password_hash)。任何一位寫入失敗、或密碼剛好被重設時都不 commit，
    連線關閉時整個交易撤銷，每位原本的登入都還在，不會只接手到一位。
    兩位學生都鎖住之後才接手（#192）：先接手第一位再鎖第二位的話，等鎖期間第二位剛好在別處登入，
    查舊登入用的是等鎖之前的快照，查不到那一個，會留下兩個登入。
    依學生排序後才鎖：每筆交易都照同一個順序鎖，兩筆雙人登入有同一位學生時不會各鎖一位、互等對方。
    """
    created_at = datetime.now(timezone.utc)
    ordered = sorted(enumerate(grants, start=1), key=lambda item: item[1][1:4])

    def take_over(cursor) -> None:
        for player, (_, grade, case_id, school, password_hash) in ordered:
            if not _same_password(_lock_student(cursor, grade, case_id, school), password_hash):
                raise PasswordChanged(player)
        for _, (token, grade, case_id, school, _hash) in ordered:
            _take_over(
                cursor, token, "student", created_at, expires_at,
                grade=grade, case_id=case_id, school=school,
            )

    _commit_takeover(take_over)


def _same_password(row: dict | None, verified_hash: str) -> bool:
    return row is not None and row["password_hash"] == verified_hash


def _commit_takeover(take_over: Callable[[Any], None]) -> None:
    """開一條寫入連線跑 take_over(cursor) 再 commit；拿到 1020 就換一條連線從頭重跑一次（#239）。

    _take_over 用一般 SELECT 查舊登入，這一句建立交易的讀取快照；之後才依主鍵刪舊登入、清遊戲鎖。
    舊分頁的心跳（extend_login_session、heartbeat_game_lock）剛好在這之間 commit 的話，
    innodb_snapshot_isolation 讓刪到那一列的 DELETE 拿到 1020。查舊登入不能改成 FOR UPDATE（見 _take_over）。
    MariaDB 遇到 1020 會撤銷整個交易（和死鎖一樣），所以從鎖帳號列開始整筆重跑；重跑時快照建在心跳之後。
    登入心跳最多一分鐘一次、遊戲鎖心跳每 10 秒一次（shared/require-student.js、shared/game-lock.js），
    連兩次都剛好落在這幾毫秒裡的機會可以不管，第二次 1020 照樣往外丟。
    """
    for attempt in (1, 2):
        try:
            with get_connection(write=True) as connection:
                with connection.cursor() as cursor:
                    take_over(cursor)
                connection.commit()
            return
        except pymysql.err.OperationalError as exc:
            if exc.args[0] != _RECORD_CHANGED or attempt == 2:
                raise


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
    """刪掉同一帳號原本的登入（學生另外清遊戲鎖），再新增這次的。不 commit，由呼叫端決定。

    同一帳號同時登入兩次時不能死鎖、也不能兩個都留下（#192），所以：
    - 呼叫端要在交易的第一個查詢之前鎖住帳號那一列（teacher 或 student 的 SELECT ... FOR UPDATE），
      同一帳號的接手一次只做一個；後到的等前一個 commit 之後才查舊登入，會查到並刪掉前一個剛建的，最後只留一個。
    - 舊登入先查出 token、再依主鍵刪。用帳號條件直接刪會鎖住 login_session 索引上的間隙，
      別的帳號同時登入時新增被擋住，兩邊互等就死鎖；依主鍵刪只鎖那幾列。
      查和刪之間舊分頁的心跳剛好寫入時，刪除會拿到 1020，由呼叫端的 _commit_takeover 整筆重跑（#239）。
    """
    if subject_type == "teacher":
        where, params = "subject_type = 'teacher' AND teacher_id = %s", [teacher_id]
    else:
        where, params = (
            "subject_type = 'student' AND grade = %s AND case_id = %s AND school = %s",
            [grade, case_id, school],
        )
    cursor.execute(f"SELECT token FROM login_session WHERE {where}", params)
    old_tokens = [row["token"] for row in cursor.fetchall()]
    if old_tokens:
        placeholders = ", ".join(["%s"] * len(old_tokens))
        cursor.execute(f"DELETE FROM login_session WHERE token IN ({placeholders})", old_tokens)
    if subject_type == "student":
        cursor.execute(
            "DELETE FROM game_lock WHERE grade = %s AND case_id = %s AND school = %s",
            [grade, case_id, school],
        )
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
) -> datetime | None:
    """把尚未過期的登入憑證延到 now + idle_timeout，但不超過 created_at + max_lifetime。

    回傳延長後的到期時間（資料庫的 DATETIME，沒有時區，是 UTC）；已過期或不存在的 token
    不更新，回傳 None。呼叫端直接用回傳的時間，不必再查一次登入（#192）。

    GREATEST 保留原本較晚的到期時間，所以不會把登入縮短。
    CAST 讓參數以 DATETIME 比較，不依賴字串與 DATETIME 混用時的隱性轉型。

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
                "SELECT expires_at FROM login_session WHERE token = %s AND expires_at > %s",
                [digest, now],
            )
            row = cursor.fetchone()
        connection.commit()
    return row["expires_at"] if row else None


def delete_login_session(token: str) -> None:
    """登出時，刪除登入憑證。token 不存在時，也視為成功，符合冪等行為。"""
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM login_session WHERE token = %s", [token_digest(token)])
        connection.commit()


# 同帳號雙分頁玩同一款遊戲的鎖定，見 ../docs/adr/0006-game-lock.md。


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
    原因與較高的關卡，不動回報時間。已處理的那一列只有在回報的關卡比原本高時（例如第 3 關
    處理完，第 6 關又被退回）才重新列出，這是老師還沒看過的成績；同一關重複回報不改「已處理」。
    重新列出時回報時間換成這一次的（#239）：老師的清單依回報時間新到舊、只列前 200 筆，
    留著第一次的時間可能排不進去。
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
                # MariaDB 依序套用，後面的式子看到的是前面改過的值：reported_at 要在 resolved_at 清掉之前比，
                # resolved_at／resolved_by 要在 stage 更新之前比。
                "  reported_at = IF(resolved_at IS NOT NULL AND VALUES(stage) > COALESCE(stage, 0), "
                "                   VALUES(reported_at), reported_at), "
                "  resolved_at = IF(VALUES(stage) > COALESCE(stage, 0), NULL, resolved_at), "
                "  resolved_by = IF(VALUES(stage) > COALESCE(stage, 0), NULL, resolved_by), "
                # 結束時間跟著關卡走：換成較高的關卡時，才換成那一關的結束時間。
                "  played_at = IF(VALUES(stage) > COALESCE(stage, 0), VALUES(played_at), played_at), "
                "  status = VALUES(status), reason = VALUES(reason), "
                "  stage = GREATEST(COALESCE(stage, VALUES(stage)), COALESCE(VALUES(stage), stage))",
                [grade, case_id, school, game_type, mode, submission_id, current_day, stage,
                 played_at, status, reason, reported_at],
            )
        connection.commit()


class RejectedScoreChanged(Exception):
    """老師看到清單之後，同一局又有較高的關卡被退回：這筆新的成績老師還沒看過，不標記。"""


_ANY_STAGE = object()


def resolve_rejected_score(
    rejection_id: int, school: str, teacher_id: int | None, resolved_at: datetime,
    *, seen_stage: Any = _ANY_STAGE,
) -> bool | None:
    """老師標記已處理。回傳 True（這次才標記）、False（之前已處理），查無（或別的場域）回傳 None。

    seen_stage 是老師在清單上看到的關卡。同一局再回報會更新同一列（record_rejected_score），
    關卡和看到的不同就丟 RejectedScoreChanged；沒給就不檢查。
    """
    with get_connection(write=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT resolved_at, stage FROM rejected_score WHERE id = %s AND school = %s FOR UPDATE",
                [rejection_id, school],
            )
            row = cursor.fetchone()
            if row is None:
                return None
            if row["resolved_at"] is not None:
                return False
            if seen_stage is not _ANY_STAGE and row["stage"] != seen_stage:
                raise RejectedScoreChanged
            cursor.execute(
                "UPDATE rejected_score SET resolved_at = %s, resolved_by = %s WHERE id = %s",
                [resolved_at, teacher_id, rejection_id],
            )
        connection.commit()
    return True
