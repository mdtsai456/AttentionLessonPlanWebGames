"""供管理者設定或重設單一老師或學生的密碼。

seed_directory.py 用於批次指派帳號。本腳本用於忘記密碼、人員變更或新增學生等單筆操作。

預設使用 TEST_DB_NAME 指定的資料庫，名稱須以 _test 結尾。
操作正式資料庫時，須加入 --prod，改讀 DB_NAME。
連線用寫入帳號 DB_WRITE_USER／DB_WRITE_PASSWORD：依 ADR-0001，正式站的 DB_USER 只能讀。

預設產生一組隨機密碼並印出一次。要自己指定密碼時加 --ask，程式會用不顯示的輸入
問兩次，至少 8 個字。密碼不接受放在指令參數裡：會留在 shell 歷史和程序清單（#149）。

    uv run python manage_passwords.py teacher <school> <name>
    uv run python manage_passwords.py student <school> <studentKey>
    uv run python manage_passwords.py teacher <school> <name> --ask
    uv run python manage_passwords.py teacher <school> <name> --prod
"""

from __future__ import annotations

import getpass
import os
import sys

from dotenv import load_dotenv

load_dotenv()

# 自己指定的密碼至少幾個字。登入每個帳號一天大約能猜 960 次，帳號又是連號，
# 4 位數字密碼一班幾小時內就可能被猜中；預設的隨機密碼是 12 個字。
MIN_PASSWORD_LENGTH = 8
_FLAGS = ("--prod", "--ask")


def _assert_test_database(name: str) -> None:
    if not name.endswith("_test"):
        raise SystemExit(f"拒絕在非測試資料庫上執行：{name}")


def _resolve_target(argv: list[str]) -> str:
    if "--prod" in argv:
        name = os.getenv("DB_NAME")
        if not name:
            raise SystemExit("未設定 DB_NAME，無法定位正式庫。")
        return name

    name = os.getenv("TEST_DB_NAME")
    if not name:
        raise SystemExit("未設定 TEST_DB_NAME，拒絕執行（不會去猜正式庫）。")
    _assert_test_database(name)
    return name


def _parse_student_key(student_key: str) -> tuple[str, str]:
    parts = student_key.strip().split("_", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise SystemExit(f"studentKey 格式應為 G1_S03（grade_caseId），收到：{student_key}")
    return parts[0], parts[1]


def set_teacher_password(connection, school: str, name: str, new_password: str) -> str | None:
    """更新老師密碼。尚未有 account 時，建立帳號。
    回傳 account。查無老師時，回傳 None。
    """
    from auth import hash_password, teacher_account

    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT teacher_id, account FROM teacher WHERE school = %s AND name = %s",
            [school, name],
        )
        row = cursor.fetchone()
        if row is None:
            return None

        account = row["account"] or teacher_account(row["teacher_id"])
        cursor.execute(
            "UPDATE teacher SET password_hash = %s, account = %s WHERE teacher_id = %s",
            [hash_password(new_password), account, row["teacher_id"]],
        )
        # 換密碼就是要讓舊密碼（和用它拿到的 token）失效：同一個交易內登出所有現有登入。
        cursor.execute(
            "DELETE FROM login_session WHERE subject_type = 'teacher' AND teacher_id = %s",
            [row["teacher_id"]],
        )
    connection.commit()
    return account


def set_student_password(
    connection, school: str, student_key: str, new_password: str
) -> str | None:
    """使用與 set_teacher_password 相同的流程更新學生密碼。查無學生時，回傳 None。"""
    from auth import hash_password, student_account

    grade, case_id = _parse_student_key(student_key)
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT student_id, account FROM student "
            "WHERE grade = %s AND case_id = %s AND school = %s",
            [grade, case_id, school],
        )
        row = cursor.fetchone()
        if row is None:
            return None

        account = row["account"] or student_account(row["student_id"])
        cursor.execute(
            "UPDATE student SET password_hash = %s, account = %s "
            "WHERE grade = %s AND case_id = %s AND school = %s",
            [hash_password(new_password), account, grade, case_id, school],
        )
        cursor.execute(
            "DELETE FROM login_session WHERE subject_type = 'student' "
            "AND grade = %s AND case_id = %s AND school = %s",
            [grade, case_id, school],
        )
    connection.commit()
    return account


def _ask_password() -> str:
    """用不顯示的輸入問兩次。太短或兩次不同就結束，不碰資料庫。"""
    first = getpass.getpass(f"新密碼（至少 {MIN_PASSWORD_LENGTH} 個字）：")
    if len(first) < MIN_PASSWORD_LENGTH:
        raise SystemExit(f"密碼至少要 {MIN_PASSWORD_LENGTH} 個字，沒有更新。")
    if getpass.getpass("再輸入一次：") != first:
        raise SystemExit("兩次輸入的密碼不一樣，沒有更新。")
    return first


def main() -> None:
    argv = [arg for arg in sys.argv[1:] if arg not in _FLAGS]
    if len(argv) == 4:
        raise SystemExit(
            "不再接受把密碼寫在指令參數裡（會留在 shell 歷史和程序清單）。"
            "拿掉密碼讓程式產生隨機密碼，或加 --ask 自己輸入。"
        )
    if len(argv) != 3:
        raise SystemExit(__doc__)

    role, school, identifier = argv
    if role not in ("teacher", "student"):
        raise SystemExit(f"第一個參數要是 teacher 或 student，收到：{role}")

    from auth import generate_password

    asked = "--ask" in sys.argv[1:]
    new_password = _ask_password() if asked else generate_password()

    target_db = _resolve_target(sys.argv[1:])
    os.environ["DB_NAME"] = target_db
    from db import get_write_connection

    with get_write_connection() as connection:
        if role == "teacher":
            account = set_teacher_password(connection, school, identifier, new_password)
        else:
            account = set_student_password(connection, school, identifier, new_password)

    if account is None:
        raise SystemExit(f"查無此{'老師' if role == 'teacher' else '學生'}：{school} / {identifier}")

    print(f"已在 {target_db} 更新 {role} {school}/{identifier} 的密碼。登入帳號：{account}")
    if not asked:
        print(f"新密碼：{new_password}（只顯示這一次，請交給本人）")


if __name__ == "__main__":
    main()
