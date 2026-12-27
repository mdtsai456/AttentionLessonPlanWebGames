"""import_roster.py：只新增的名錄匯入（#197）。

不碰資料庫的部分測 CSV 的檢查；其餘用測試庫測「一模一樣就略過、衝突就整批不寫、可以重跑、
--dry-run 不寫入」，以及帳密只印到標準輸出、資料庫只存雜湊。密碼都是執行時隨機產生的測試值。
"""

from __future__ import annotations

import csv
import io

import pytest

import import_roster
from auth import verify_password
from import_roster import RosterError


def read(kind: str, *lines: str) -> list[dict]:
    return import_roster.read_rows(kind, io.StringIO("\n".join(lines) + "\n"))


def problems_of(kind: str, *lines: str) -> list[str]:
    with pytest.raises(RosterError) as info:
        read(kind, *lines)
    return info.value.problems


# 不存取資料庫


def test_reads_rows_in_any_column_order_and_strips_spaces():
    rows = read("schools", "sort_order, school ,display_name", " 2 ,KMU , 高雄醫學大學 ", ",,")
    assert rows == [{"line": 2, "school": "KMU", "display_name": "高雄醫學大學", "sort_order": 2}]


@pytest.mark.parametrize("header", [
    "school",
    "school,name,password",  # 多一欄也不行：密碼不從檔案來
    "School,Name",
    "",
])
def test_rejects_wrong_header(header):
    [problem] = problems_of("teachers", header, "KMU,吳老師")
    assert "school, name" in problem


def test_reports_every_bad_value_at_once():
    problems = problems_of(
        "students",
        "school,grade,case_id",
        "KMU,,S01",
        "KMU,G_1,S02",
        "KMU,G1," + "x" * 51,
        "KMU,G1,S04,extra",
        "KMU,G1/2,S05",
    )
    assert problems == [
        "第 2 列：grade 是空的",
        "第 3 列：grade 不能有底線（studentKey 用第一個底線分開年級和個案編號）",
        "第 4 列：case_id 超過 50 個字",
        "第 5 列：值比欄名多",
        "第 6 列：grade 不能有斜線",
    ]


def test_sort_order_must_be_an_integer():
    [problem] = problems_of("schools", "school,display_name,sort_order", "KMU,高醫,first")
    assert "sort_order 要是整數" in problem


def test_sort_order_must_fit_the_int_column():
    """超出 INT 範圍要在檢查時就列出來，不能 --dry-run 過了、真正寫入時才失敗。"""
    [problem] = problems_of("schools", "school,display_name,sort_order", "KMU,高醫,2147483648")
    assert "sort_order 要是整數" in problem


def test_case_id_may_contain_underscores():
    [row] = read("students", "school,grade,case_id", "KMU,G1,S0_1")
    assert (row["grade"], row["case_id"]) == ("G1", "S0_1")


def test_duplicates_within_the_file_are_problems():
    assert problems_of("schools", "school,display_name,sort_order", "KMU,高醫,0", "kmu,高醫,0") == [
        "第 3 列：kmu 高醫（排序 0） 和第 2 列重複"
    ]
    assert problems_of("students", "school,grade,case_id", "KMU,G1,S01", "KMU,G1,S01") == [
        "第 3 列：KMU G1_S01 和第 2 列重複"
    ]


def test_same_teacher_name_at_two_schools_in_the_file_is_a_problem():
    [problem] = problems_of("teachers", "school,name", "KMU,吳老師", "NTHU-01,吳老師")
    assert "同一個名字不能出現在兩個場域" in problem


def test_main_rejects_unknown_kind_and_options(monkeypatch):
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan_test")
    for args in (["users"], ["schools", "--force"], [], ["schools", "a.csv", "b.csv"]):
        with pytest.raises(SystemExit, match="schools → teachers"):
            import_roster.main(args)


def test_main_refuses_non_test_database_without_prod(monkeypatch):
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan")
    with pytest.raises(SystemExit, match="拒絕在非測試資料庫上執行"):
        import_roster.main(["schools", "-"])


def test_main_rejects_file_that_is_not_utf8(monkeypatch, tmp_path):
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan_test")
    monkeypatch.setenv("DB_NAME", "AttentionLessonPlan_test")  # main 會改 DB_NAME，測完還原
    path = tmp_path / "teachers.csv"
    path.write_bytes("school,name\nKMU,吳老師\n".encode("cp950"))  # Excel 預設的「CSV」是 Big5
    with pytest.raises(SystemExit, match="不是 UTF-8"):
        import_roster.main(["teachers", str(path)])


# 需要測試庫


def run(kind: str, *lines: str, dry_run: bool = False):
    from db import get_admin_connection

    rows = read(kind, *lines)
    with get_admin_connection() as connection:
        return import_roster.import_rows(connection, kind, rows, dry_run=dry_run)


SCHOOLS = ("school,display_name,sort_order", "KMU,高雄醫學大學,0", "NTHU-01,清華大學（第一場）,1")


def test_imports_schools_then_rerun_skips_them(db):
    plan, credentials = run("schools", *SCHOOLS)
    assert [row["school"] for row in plan.new] == ["KMU", "NTHU-01"]
    assert credentials == []

    plan, _ = run("schools", *SCHOOLS)
    assert plan.new == [] and len(plan.skipped) == 2
    assert db.query("SELECT school, display_name, sort_order FROM school ORDER BY sort_order") == [
        {"school": "KMU", "display_name": "高雄醫學大學", "sort_order": 0},
        {"school": "NTHU-01", "display_name": "清華大學（第一場）", "sort_order": 1},
    ]


def test_school_with_different_display_name_writes_nothing(db):
    db.insert_school("KMU", "高雄醫學大學", 0)

    with pytest.raises(RosterError) as info:
        run("schools", "school,display_name,sort_order", "NTHU-01,清華大學,1", "KMU,高醫,0")

    [problem] = info.value.problems
    assert problem.startswith("第 3 列：KMU 高醫（排序 0） 和資料庫的 KMU 高雄醫學大學（排序 0） 衝突")
    # 同一個檔案裡沒衝突的 NTHU-01 也沒寫進去。
    assert db.query("SELECT school FROM school") == [{"school": "KMU"}]


def test_school_code_differing_only_in_case_is_a_conflict(db):
    db.insert_school("KMU", "高雄醫學大學", 0)

    with pytest.raises(RosterError, match="衝突"):
        run("schools", "school,display_name,sort_order", "kmu,高雄醫學大學,0")


def test_teachers_get_accounts_and_passwords_once(db):
    run("schools", *SCHOOLS)

    plan, credentials = run("teachers", "school,name", "KMU,吳老師", "NTHU-01,王老師")

    stored = {row["account"]: row for row in db.query("SELECT teacher_id, account, school, name, password_hash FROM teacher")}
    assert [item["account"] for item in credentials] == [
        f"T{row['teacher_id']:03d}" for row in sorted(stored.values(), key=lambda r: r["teacher_id"])
    ]
    for item in credentials:
        row = stored[item["account"]]
        assert (row["school"], row["name"]) == (item["school"], item["name"])
        assert item["password"] not in row["password_hash"]
        assert verify_password(item["password"], row["password_hash"])

    # 重跑：略過，不產生新密碼，也不改既有的雜湊。
    plan, again = run("teachers", "school,name", "KMU,吳老師", "NTHU-01,王老師", "KMU,林老師")
    assert [row["name"] for row in plan.new] == ["林老師"] and len(plan.skipped) == 2
    assert [item["name"] for item in again] == ["林老師"]
    for item in credentials:
        [row] = db.query("SELECT password_hash FROM teacher WHERE account = %s", [item["account"]])
        assert row["password_hash"] == stored[item["account"]]["password_hash"]


def test_teacher_name_at_another_school_writes_nothing(db):
    run("schools", *SCHOOLS)
    run("teachers", "school,name", "KMU,吳老師")

    with pytest.raises(RosterError) as info:
        run("teachers", "school,name", "KMU,林老師", "NTHU-01,吳老師")

    assert info.value.problems == [
        "第 3 列：NTHU-01 吳老師 和資料庫的 KMU 吳老師 衝突。這個腳本不改既有資料"
    ]
    assert db.query("SELECT name FROM teacher") == [{"name": "吳老師"}]


def test_student_at_unknown_school_writes_nothing(db):
    run("schools", *SCHOOLS)

    with pytest.raises(RosterError) as info:
        run("students", "school,grade,case_id", "KMU,G1,S01", "NTHU-09,G1,S01", "nthu-01,G1,S02")

    assert info.value.problems == [
        "第 3 列：場域 NTHU-09 不在資料庫裡，要先匯入 schools",
        "第 4 列：場域 nthu-01 和資料庫的 NTHU-01 寫法不同",
    ]
    assert not db.query("SELECT * FROM student")


def test_students_get_accounts_and_rerun_skips_them(db):
    run("schools", *SCHOOLS)
    db.insert_student("G1", "S01", "KMU", password="old-test-pw", account="S900")

    plan, credentials = run("students", "school,grade,case_id", "KMU,G1,S01", "KMU,G1,S02", "NTHU-01,G1,S01")

    assert [import_roster.describe("students", row) for row in plan.skipped] == ["KMU G1_S01"]
    assert [(item["school"], item["grade"], item["case_id"]) for item in credentials] == [
        ("KMU", "G1", "S02"), ("NTHU-01", "G1", "S01"),
    ]
    for item in credentials:
        [row] = db.query("SELECT student_id, password_hash FROM student WHERE account = %s", [item["account"]])
        assert item["account"] == f"S{row['student_id']:03d}"
        assert verify_password(item["password"], row["password_hash"])
    # 已有的學生不動：帳號、密碼都還是原本的。
    [kept] = db.query("SELECT account, password_hash FROM student WHERE school = 'KMU' AND case_id = 'S01'")
    assert kept["account"] == "S900" and verify_password("old-test-pw", kept["password_hash"])

    plan, again = run("students", "school,grade,case_id", "KMU,G1,S01", "KMU,G1,S02", "NTHU-01,G1,S01")
    assert plan.new == [] and again == [] and len(plan.skipped) == 3


def test_student_differing_only_in_case_is_a_conflict(db):
    run("schools", *SCHOOLS)
    run("students", "school,grade,case_id", "KMU,G1,S01")

    with pytest.raises(RosterError, match="KMU g1_s01 和資料庫的 KMU G1_S01 衝突"):
        run("students", "school,grade,case_id", "KMU,G1,S02", "KMU,g1,s01")
    assert len(db.query("SELECT * FROM student")) == 1


def test_dry_run_reports_plan_and_writes_nothing(db):
    run("schools", *SCHOOLS)
    run("teachers", "school,name", "KMU,吳老師")

    plan, credentials = run("teachers", "school,name", "KMU,吳老師", "KMU,林老師", dry_run=True)

    assert [row["name"] for row in plan.new] == ["林老師"] and len(plan.skipped) == 1
    assert credentials == []
    assert db.query("SELECT name FROM teacher") == [{"name": "吳老師"}]


def test_dry_run_still_reports_conflicts(db):
    db.insert_school("KMU", "高雄醫學大學", 0)
    with pytest.raises(RosterError):
        run("schools", "school,display_name,sort_order", "KMU,高醫,0", dry_run=True)


def test_change_after_planning_rolls_back_the_whole_file(db, monkeypatch):
    """比對之後才有人寫入：資料庫擋下（MariaDB 11.6 起的 snapshot isolation 回 1020），
    前面已插入的列也一起退回，訊息說重跑一次。"""
    plan_rows = import_roster.plan_rows

    def someone_writes_after_planning(cursor, kind, rows):
        plan = plan_rows(cursor, kind, rows)
        db.insert_school("KMU", "高雄醫學大學", 0)
        return plan

    monkeypatch.setattr(import_roster, "plan_rows", someone_writes_after_planning)

    with pytest.raises(RosterError, match="第 3 列：.*重跑"):
        run("schools", "school,display_name,sort_order", "NTHU-01,清華,1", "KMU,高醫,0")

    assert db.query("SELECT school FROM school") == [{"school": "KMU"}]


def test_main_prints_only_credentials_to_stdout(db, monkeypatch, capsys, tmp_path):
    monkeypatch.setenv("DB_NAME", db.query("SELECT DATABASE() AS name")[0]["name"])
    db.insert_school("KMU", "高雄醫學大學", 0)
    path = tmp_path / "students.csv"
    # Excel 另存的 CSV UTF-8：開頭有 BOM、換行是 CRLF。
    path.write_bytes("\ufeffschool,grade,case_id\r\nKMU,G1,S01\r\nKMU,G1,S02\r\n".encode())

    import_roster.main(["students", str(path), "--dry-run"])
    dry = capsys.readouterr()
    assert dry.out == ""
    assert "[試跑，沒有寫入]" in dry.err and "KMU G1_S02" in dry.err
    assert not db.query("SELECT * FROM student")

    import_roster.main(["students", str(path)])
    real = capsys.readouterr()
    printed = list(csv.DictReader(io.StringIO(real.out)))
    assert [row["case_id"] for row in printed] == ["S01", "S02"]
    assert list(printed[0]) == ["account", "password", "school", "grade", "case_id"]
    for row in printed:
        [stored] = db.query("SELECT password_hash FROM student WHERE account = %s", [row["account"]])
        assert verify_password(row["password"], stored["password_hash"])
        assert row["password"] not in real.err
    assert "新增 2 筆" in real.err


def test_main_reads_stdin(db, monkeypatch, capsys):
    monkeypatch.setenv("DB_NAME", db.query("SELECT DATABASE() AS name")[0]["name"])
    stdin = io.TextIOWrapper(io.BytesIO("school,display_name,sort_order\nKMU,高雄醫學大學,0\n".encode()))
    monkeypatch.setattr(import_roster.sys, "stdin", stdin)

    import_roster.main(["schools"])

    assert capsys.readouterr().out == ""
    assert db.query("SELECT school FROM school") == [{"school": "KMU"}]


def test_main_reports_conflicts_and_exits(db, monkeypatch, tmp_path):
    monkeypatch.setenv("DB_NAME", db.query("SELECT DATABASE() AS name")[0]["name"])
    db.insert_school("KMU", "高雄醫學大學", 0)
    path = tmp_path / "schools.csv"
    path.write_bytes("school,display_name,sort_order\nKMU,高醫,0\n".encode())

    with pytest.raises(SystemExit, match="名錄有 1 個問題，這一次什麼都沒寫"):
        import_roster.main(["schools", str(path)])
