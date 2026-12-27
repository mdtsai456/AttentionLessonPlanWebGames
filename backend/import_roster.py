"""匯入真實名錄：場域、老師、學生。只新增，不更新、不刪除，可以重跑。

一次匯入一種名錄，讀一個 UTF-8 CSV（Excel 另存的「CSV UTF-8」也可以），沒給檔案時讀標準輸入。
照順序匯入：schools → teachers → students。老師和學生的場域要先在資料庫裡。

    uv run python import_roster.py schools tests/roster/schools.csv
    uv run python import_roster.py teachers teachers.csv --dry-run
    python3 import_roster.py students --prod < students.csv   # 正式庫，見 README「收案前」

CSV 的第一列是欄名，順序不拘，不能多也不能少：

    schools   school, display_name, sort_order
    teachers  school, name
    students  school, grade, case_id

- 資料庫裡已經有一模一樣的列：略過。
- 和資料庫或同一個檔案裡的其他列衝突（例如同一個場域代碼、不同的顯示名稱；同一個老師名字
  出現在兩個場域）：全部列出來，這一次什麼都不寫。
- 一次執行是一個交易：檔案裡的新列要嘛全部寫進去，要嘛都沒寫。
- --dry-run：只列出會新增哪些列，不寫入。

新老師、新學生的登入帳號由資料庫編號產生（T001、S001……），不用填。密碼隨機產生，資料庫只存雜湊。
寫入成功後，帳號和密碼以 CSV 印到標準輸出，只印這一次；其他訊息都印到標準錯誤。
這個腳本不把密碼寫進任何檔案或日誌，要存檔由執行的人把標準輸出導到自己電腦上的檔案。
既有帳號要重設密碼，用 manage_passwords.py。

連線用管理帳號 DB_ADMIN_USER／DB_ADMIN_PASSWORD（#234，正式站是 roster_admin）：網站的寫入帳號
新增不了名錄、改不了帳號與密碼。在正式站怎麼帶進這組帳密，見 README「資料庫帳號與權限」。
預設寫入 TEST_DB_NAME（名稱須以 _test 結尾）；加 --prod 才寫入 DB_NAME。
"""

from __future__ import annotations

import csv
import io
import sys
import unicodedata
from dataclasses import dataclass, field

import pymysql

import db
from auth import generate_password, hash_password, student_account, teacher_account
from cli_db import select_database
from converters import INT_MAX, INT_MIN, split_student_key

COLUMNS = {
    "schools": ("school", "display_name", "sort_order"),
    "teachers": ("school", "name"),
    "students": ("school", "grade", "case_id"),
}
# 和 schema.sql 的欄位長度一致。
MAX_LENGTH = {"school": 100, "display_name": 100, "name": 50, "grade": 20, "case_id": 50}
# MariaDB 的 ER_CHECKREAD：交易讀過的資料被別的交易改了（snapshot isolation）。
_RECORD_CHANGED = 1020
# 標準輸出的欄位：前兩欄是帳號和密碼，後面是對應哪一位，方便發給本人。
CREDENTIAL_COLUMNS = {
    "teachers": ("account", "password", "school", "name"),
    "students": ("account", "password", "school", "grade", "case_id"),
}


class RosterError(Exception):
    """名錄有問題，這一次什麼都不寫。problems 每一條都是給人看的一句話。"""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("\n".join(problems))
        self.problems = problems


@dataclass
class Plan:
    new: list[dict] = field(default_factory=list)
    skipped: list[dict] = field(default_factory=list)


def _same_text(value: str) -> str:
    """比對同一個檔案裡的列是否重複。資料庫的定序不分大小寫與全半形，這裡盡量比照。"""
    return unicodedata.normalize("NFKC", value).casefold()


def describe(kind: str, row: dict) -> str:
    if kind == "schools":
        return f"{row['school']} {row['display_name']}（排序 {row['sort_order']}）"
    if kind == "teachers":
        return f"{row['school']} {row['name']}"
    return f"{row['school']} {row['grade']}_{row['case_id']}"


def _check_values(kind: str, line: int, values: dict[str, str]) -> list[str]:
    problems = []
    for column in COLUMNS[kind]:
        value = values[column]
        if not value:
            problems.append(f"第 {line} 列：{column} 是空的")
        elif column in MAX_LENGTH and len(value) > MAX_LENGTH[column]:
            problems.append(f"第 {line} 列：{column} 超過 {MAX_LENGTH[column]} 個字")
    if problems:
        return problems
    if kind == "schools":
        try:
            in_range = INT_MIN <= int(values["sort_order"]) <= INT_MAX
        except ValueError:
            in_range = False
        if not in_range:
            problems.append(
                f"第 {line} 列：sort_order 要是整數（{INT_MIN} 到 {INT_MAX}），收到：{values['sort_order']}"
            )
    if kind == "students":
        key = f"{values['grade']}_{values['case_id']}"
        if split_student_key(key) != (values["grade"], values["case_id"]):
            problems.append(f"第 {line} 列：grade 不能有底線（studentKey 用第一個底線分開年級和個案編號）")
        # studentKey 會放進網址（/api/students/{studentKey}/report），斜線會被當成下一段路徑而查不到。
        problems += [
            f"第 {line} 列：{column} 不能有斜線" for column in ("grade", "case_id") if "/" in values[column]
        ]
    return problems


def _check_duplicates(kind: str, rows: list[dict]) -> list[str]:
    """同一個檔案裡的重複與衝突。"""
    problems = []
    first_line: dict[tuple, int] = {}
    teacher_school: dict[str, tuple[int, str]] = {}
    for row in rows:
        line = row["line"]
        if kind == "teachers":
            name = _same_text(row["name"])
            if name in teacher_school:
                first, school = teacher_school[name]
                if _same_text(school) == _same_text(row["school"]):
                    problems.append(f"第 {line} 列：{describe(kind, row)} 和第 {first} 列重複")
                else:
                    problems.append(
                        f"第 {line} 列：老師「{row['name']}」也在第 {first} 列的場域 {school}；"
                        "同一個名字不能出現在兩個場域"
                    )
                continue
            teacher_school[name] = (line, row["school"])
            continue
        key_columns = ("school",) if kind == "schools" else ("school", "grade", "case_id")
        key = tuple(_same_text(row[column]) for column in key_columns)
        if key in first_line:
            problems.append(f"第 {line} 列：{describe(kind, row)} 和第 {first_line[key]} 列重複")
        else:
            first_line[key] = line
    return problems


def read_rows(kind: str, stream) -> list[dict]:
    """讀 CSV、檢查欄名與每個值。有問題就把全部問題一起拋出 RosterError。

    回傳的每一列是「欄名 → 值」，值去掉前後空白，sort_order 轉成整數，另加 line（檔案裡第幾列）。
    """
    reader = csv.DictReader(stream)
    header = [(name or "").strip() for name in reader.fieldnames or []]
    expected = COLUMNS[kind]
    if sorted(header) != sorted(expected):
        raise RosterError([
            f"{kind} 的欄名要是 {', '.join(expected)}（順序不拘），收到：{', '.join(header) or '（空檔案）'}"
        ])
    reader.fieldnames = header

    rows, problems = [], []
    for raw in reader:
        line = reader.line_num
        if None in raw:
            problems.append(f"第 {line} 列：值比欄名多")
            continue
        values = {column: (raw[column] or "").strip() for column in expected}
        if not any(values.values()):
            continue  # Excel 常在檔尾留下只有逗號的空列
        row_problems = _check_values(kind, line, values)
        if row_problems:
            problems.extend(row_problems)
            continue
        if kind == "schools":
            values["sort_order"] = int(values["sort_order"])
        rows.append({"line": line, **values})
    problems.extend(_check_duplicates(kind, rows))
    if problems:
        raise RosterError(problems)
    return rows


def _check_school(cursor, row: dict, schools: dict[str, str | None]) -> str | None:
    """老師、學生的場域要已經在資料庫裡，寫法也要一字不差。回傳問題，沒問題回 None。"""
    code = row["school"]
    if code not in schools:
        cursor.execute("SELECT school FROM school WHERE school = %s", [code])
        found = cursor.fetchone()
        schools[code] = found["school"] if found else None
    stored = schools[code]
    if stored is None:
        return f"第 {row['line']} 列：場域 {code} 不在資料庫裡，要先匯入 schools"
    if stored != code:
        return f"第 {row['line']} 列：場域 {code} 和資料庫的 {stored} 寫法不同"
    return None


def plan_rows(cursor, kind: str, rows: list[dict]) -> Plan:
    """和資料庫比對，分成要新增、要略過的列。有衝突就把全部衝突一起拋出 RosterError。

    比對交給資料庫的 WHERE，用欄位的定序（不分大小寫、全半形）找出「算同一筆」的列；
    找到的列要每個欄位一字不差才算一模一樣，否則就是衝突。
    """
    plan, problems = Plan(), []
    schools: dict[str, str | None] = {}
    for row in rows:
        line = row["line"]
        if kind == "schools":
            cursor.execute(
                "SELECT school, display_name, sort_order FROM school WHERE school = %s",
                [row["school"]],
            )
        else:
            problem = _check_school(cursor, row, schools)
            if problem:
                problems.append(problem)
                continue
            if kind == "teachers":
                # 同一個名字在任何場域出現過都算：不能在兩個場域各有一位同名老師。
                cursor.execute("SELECT school, name FROM teacher WHERE name = %s", [row["name"]])
            else:
                cursor.execute(
                    "SELECT school, grade, case_id FROM student "
                    "WHERE school = %s AND grade = %s AND case_id = %s",
                    [row["school"], row["grade"], row["case_id"]],
                )
        found = cursor.fetchall()
        wanted = {column: row[column] for column in COLUMNS[kind]}

        if not found:
            plan.new.append(row)
        elif any(existing == wanted for existing in found):
            plan.skipped.append(row)
        else:
            existing = "；".join(describe(kind, existing) for existing in found)
            problems.append(
                f"第 {line} 列：{describe(kind, row)} 和資料庫的 {existing} 衝突。"
                "這個腳本不改既有資料"
            )
    if problems:
        raise RosterError(problems)
    return plan


def _insert(cursor, kind: str, rows: list[dict]) -> list[dict]:
    """寫入新列，回傳新帳號的帳密。帳號用插入後才知道的編號產生，所以先 INSERT 再 UPDATE。"""
    credentials = []
    for row in rows:
        try:
            if kind == "schools":
                cursor.execute(
                    "INSERT INTO school (school, display_name, sort_order) VALUES (%s, %s, %s)",
                    [row["school"], row["display_name"], row["sort_order"]],
                )
                continue
            password = generate_password()
            if kind == "teachers":
                cursor.execute(
                    "INSERT INTO teacher (school, name, password_hash) VALUES (%s, %s, %s)",
                    [row["school"], row["name"], hash_password(password)],
                )
                teacher_id = cursor.lastrowid
                account = teacher_account(teacher_id)
                cursor.execute(
                    "UPDATE teacher SET account = %s WHERE teacher_id = %s", [account, teacher_id]
                )
            else:
                cursor.execute(
                    "INSERT INTO student (school, grade, case_id, password_hash) "
                    "VALUES (%s, %s, %s, %s)",
                    [row["school"], row["grade"], row["case_id"], hash_password(password)],
                )
                student_id = cursor.lastrowid
                account = student_account(student_id)
                cursor.execute(
                    "UPDATE student SET account = %s WHERE student_id = %s", [account, student_id]
                )
        except pymysql.err.IntegrityError as exc:
            # 比對沒抓到的重複：整批退回。
            raise RosterError([f"第 {row['line']} 列：資料庫拒絕寫入（{exc.args[-1]}）"]) from exc
        except pymysql.err.OperationalError as exc:
            # 比對之後才有人改了資料：MariaDB 的 snapshot isolation 回 1020。整批退回，重跑會重新比對。
            if exc.args[0] != _RECORD_CHANGED:
                raise
            raise RosterError([
                f"第 {row['line']} 列：資料庫在比對之後被改過，這一次什麼都沒寫，重跑一次"
            ]) from exc
        credentials.append({
            "account": account,
            "password": password,
            **{column: row[column] for column in COLUMNS[kind]},
        })
    return credentials


def import_rows(connection, kind: str, rows: list[dict], *, dry_run: bool = False) -> tuple[Plan, list[dict]]:
    """比對、寫入、提交，全部在同一個交易裡。回傳 (plan, 新帳號的帳密)；試跑時不寫入，帳密是空的。"""
    try:
        with connection.cursor() as cursor:
            plan = plan_rows(cursor, kind, rows)
            credentials = [] if dry_run else _insert(cursor, kind, plan.new)
        if dry_run:
            connection.rollback()
        else:
            connection.commit()
    except BaseException:
        connection.rollback()
        raise
    return plan, credentials


def _problem_report(problems: list[str]) -> str:
    return "\n".join([f"名錄有 {len(problems)} 個問題，這一次什麼都沒寫：", *(f"  {p}" for p in problems)])


def _read_input(kind: str, path: str) -> list[dict]:
    try:
        if path == "-":
            return read_rows(kind, io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8-sig", newline=""))
        with open(path, encoding="utf-8-sig", newline="") as stream:
            return read_rows(kind, stream)
    except UnicodeDecodeError:
        raise SystemExit("檔案不是 UTF-8。Excel 請另存成「CSV UTF-8（逗號分隔）」。") from None
    except OSError as exc:
        raise SystemExit(f"讀不到檔案 {path}：{exc.strerror}") from None
    except RosterError as exc:
        raise SystemExit(_problem_report(exc.problems)) from None


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    options = [arg for arg in args if arg.startswith("--")]
    positional = [arg for arg in args if not arg.startswith("--")]
    if (
        set(options) - {"--dry-run", "--prod"}
        or not 1 <= len(positional) <= 2
        or positional[0] not in COLUMNS
    ):
        raise SystemExit(__doc__)
    kind = positional[0]
    dry_run = "--dry-run" in options

    target_db = select_database(args, allow_prod=True)
    rows = _read_input(kind, positional[1] if len(positional) == 2 else "-")

    with db.get_admin_connection() as connection:
        try:
            plan, credentials = import_rows(connection, kind, rows, dry_run=dry_run)
        except RosterError as exc:
            raise SystemExit(_problem_report(exc.problems)) from None

    counts = f"{len(plan.new)} 筆，略過 {len(plan.skipped)} 筆（資料庫裡已有一模一樣的）"
    if dry_run:
        print(f"[試跑，沒有寫入] {target_db} 的 {kind}：會新增 {counts}。", file=sys.stderr)
        for row in plan.new:
            print(f"  第 {row['line']} 列  {describe(kind, row)}", file=sys.stderr)
        return
    print(f"已寫入 {target_db} 的 {kind}：新增 {counts}。", file=sys.stderr)
    if credentials:
        print("新帳號的帳號與密碼印在標準輸出，只印這一次。", file=sys.stderr)
        writer = csv.writer(sys.stdout, lineterminator="\n")
        writer.writerow(CREDENTIAL_COLUMNS[kind])
        writer.writerows([[item[column] for column in CREDENTIAL_COLUMNS[kind]] for item in credentials])


if __name__ == "__main__":
    main()
