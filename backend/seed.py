"""插入模擬資料，供本機開發與展示時檢查 API 與老師平台。

療程規則：做一個月、休一個月、做一個月。做的月份每週一、三、五各一次，共 24 次。
每次玩 5 款遊戲，每款 6 關；可以一口氣玩完，也可以前 3 關、後 3 關分兩段玩。

預設使用 TEST_DB_NAME，名稱須以 _test 結尾，此模式不讀取 DB_NAME。
使用 --prod 時，改用 DB_NAME 指定的正式資料庫。固定亂數種子使結果可重現。

    uv run python seed.py                       # _test 資料庫：清空學生與成績後重灌
    uv run python seed.py --scores-only         # 只清成績，替資料庫裡現有的學生重灌
    uv run python seed.py --prod --scores-only  # 正式庫：保留帳號密碼，只換成績
    uv run python seed.py --preview             # 不連資料庫，只印出每週平均
"""

from __future__ import annotations

import os
import pathlib
import random
import sys
import uuid
from datetime import date, datetime, timedelta

from dotenv import load_dotenv

load_dotenv()

# 資料產生參數。修改常數可調整資料量與趨勢。

SEED = 20261218
SCHEMA_PATH = pathlib.Path(__file__).parent / "tests" / "schema.sql"

# 使用 seed_directory.py 的前三個預留場域代碼，支援老師、學生與報告的驗收流程。
# 老師隸屬這些場域。場域字串變更時，須同步修改兩個腳本。
SCHOOLS = ["KMU", "NTHU-01", "NTHU-02"]
STUDENTS = [("G1", "S01"), ("G1", "S02"), ("G1", "S03"),
            ("G2", "S04"), ("G2", "S05"), ("G2", "S06")]

# 每日使用固定順序。game_type 須符合 queries.GAME_RESULT_TABLES 的鍵，TGAME 須使用大寫。
GAMES = ["DCCS", "DAT", "EFT", "IM", "TGAME"]

# 模擬學生使用此密碼登入，僅供測試與本機展示。
# 正式老師的密碼由 seed_directory.py 隨機產生。
TEST_STUDENT_PASSWORD = "test1234"
# hash_password() 每次呼叫皆產生新的隨機 salt。若在 generate() 中計算，
# 相同 SEED 的兩次 generate() 結果將不同，造成 test_seed.py 的
# test_generate_is_deterministic 失敗。此處使用預先計算的固定雜湊值，
# 等同 hash_password(TEST_STUDENT_PASSWORD)，避免每次重新計算。
TEST_STUDENT_PASSWORD_HASH = (
    "pbkdf2_sha256$260000$6d14c6d77b17caf8da908e6e35bf1787$"
    "0aa3fbae00fe840815feecee3ec4a5a7ba703e8a62feb369a6edc08042b780e9"
)

GAME_TABLE = {
    "DCCS": "dccs_result",
    "DAT": "dat_result",
    "EFT": "eft_result",
    "IM": "im_result",
    "TGAME": "tgame_result",
}

# 先刪除子表，再刪除父表，避免違反外鍵約束。
SCORE_TABLES_CHILD_FIRST = (
    "dat_result", "dccs_result", "eft_result", "im_result", "tgame_result",
    "assessment_result",
)
TABLES_CHILD_FIRST = SCORE_TABLES_CHILD_FIRST + ("student",)

# 施測日曆：兩個週期各四週，週一、三、五施測，中間休息四週。第二個週期在 2026-12-18 結束。
ROUND_STARTS = [("A", date(2026, 9, 28)), ("B", date(2026, 11, 23))]  # 皆為週一
WEEKDAY_OFFSETS = (0, 2, 4)  # 一、三、五
WEEKS = 4
DAYS_PER_ROUND = WEEKS * len(WEEKDAY_OFFSETS)
TOTAL_DAYS = DAYS_PER_ROUND * len(ROUND_STARTS)
DAILY_START = (12, 0)  # 每天 12:00 開始（台灣時間）
# 排程以台灣時間（UTC+8）安排；資料庫的時間欄一律存 UTC（與 POST /api/sessions 相同），
# 寫入前要減掉這個時差，老師平台換回本地時間才會顯示 12:00。
LOCAL_UTC_OFFSET = timedelta(hours=8)

# 每款 6 關。前半是第 1～3 關，後半是第 4～6 關。
LEVELS = 6
HALF = 3
LEVEL_SECONDS = 60  # 每關約一分鐘，一款約 6 分鐘，五款約 30 分鐘。

# 各款遊戲的題數、難度與反應時間。questions 是每關題數的範圍；指令出擊一關一個任務，
# 而且實際遊戲不送總題數，所以 question_count 留空。
GAME_PROFILE = {
    "DCCS": {"questions": (11, 11), "offset": -0.03, "reaction_ms": 1650},
    "DAT": {"questions": (6, 6), "offset": 0.00, "reaction_ms": 2450},
    "EFT": {"questions": (12, 18), "offset": 0.03, "reaction_ms": 1800},
    "IM": {"questions": (1, 1), "offset": 0.00, "reaction_ms": 34000},
    "TGAME": {"questions": (14, 21), "offset": 0.01, "reaction_ms": 2000},
}
# 後面的關卡比較難。
LEVEL_DRIFT = (0.04, 0.02, 0.0, 0.0, -0.02, -0.04)

# 這四款遊戲支援雙人模式。雙人場取代當次該款的單人場，一次仍是五款、約 30 分鐘。
DOUBLE_GAMES = {"DCCS", "DAT", "EFT", "TGAME"}
DOUBLE_RATE = 0.25
DOUBLE_BONUS = 0.04  # 兩人合作的正確率略高。

# 趨勢：整體緩步變好，但不是每個人都進步。每 6 位學生裡 4 位進步、1 位持平、1 位略退。
TRAJECTORY_MIX = ("up", "up", "up", "up", "flat", "down")
GAIN_RANGE = {"up": (0.13, 0.22), "flat": (-0.015, 0.02), "down": (-0.10, -0.06)}
BASE_RANGE = (0.54, 0.70)        # 第一次的正確率
BREAK_DIP = 0.04                 # 休息一個月回來的退步幅度
BREAK_RECOVERY_DAYS = 5          # 幾次之後回到原本的軌道
DAY_NOISE = 0.02                 # 同一天五款一起好或一起差
REACTION_GAIN_RANGE = (0.04, 0.16)  # 療程結束時反應時間縮短的比例

# 真實感：有人缺席、有人分兩段玩、偶爾只玩了前半。
ABSENCE_RANGE = (0.04, 0.16)     # 每位學生的缺席率，平均約一成
SPLIT_RATE = 0.20                # 分兩段玩
FIRST_HALF_ONLY_RATE = 0.03      # 只玩前 3 關


def build_play_days() -> list[dict]:
    """產生 24 個施測日。current_day 為 1..24，A 為 1–12，B 為 13–24。"""
    days: list[dict] = []
    current_day = 0
    for label, start in ROUND_STARTS:
        for week in range(WEEKS):
            for offset in WEEKDAY_OFFSETS:
                current_day += 1
                days.append({
                    "round": label,
                    "current_day": current_day,
                    "day_in_round": (current_day - 1) % DAYS_PER_ROUND,
                    "date": start + timedelta(days=week * 7 + offset),
                })
    return days


def _rng(*parts: object) -> random.Random:
    """每位學生各自一組亂數。名冊多一人或少一人，其他人的成績不變。"""
    return random.Random("|".join(str(part) for part in (SEED, *parts)))


def _clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def school_trajectories(school: str, count: int) -> list[str]:
    """一個場域裡每位學生的走向。依 TRAJECTORY_MIX 的比例分配，順序由場域決定。"""
    kinds = [TRAJECTORY_MIX[index % len(TRAJECTORY_MIX)] for index in range(count)]
    _rng("trajectory", school).shuffle(kinds)
    return kinds


def make_profile(school: str, grade: str, case_id: str, kind: str) -> dict:
    """一位學生整個療程的設定：起點、進步幅度、各款遊戲的強弱、反應速度與缺席率。"""
    rng = _rng("profile", school, grade, case_id)
    return {
        "kind": kind,
        "base": rng.uniform(*BASE_RANGE),
        "gain": rng.uniform(*GAIN_RANGE[kind]),
        "game_offset": {game: rng.uniform(-0.06, 0.06) for game in GAMES},
        "reaction_factor": rng.uniform(0.85, 1.15),
        "reaction_gain": rng.uniform(*REACTION_GAIN_RANGE),
        "absence": rng.uniform(*ABSENCE_RANGE),
    }


def progress(current_day: int) -> float:
    """療程走了多少，0–1。前面進步快、後面慢。"""
    return ((current_day - 1) / (TOTAL_DAYS - 1)) ** 0.8


def break_dip(current_day: int) -> float:
    """休息一個月回來的退步。第 13 次最明顯，之後幾次內補回來。"""
    since_break = current_day - 1 - DAYS_PER_ROUND
    if since_break < 0:
        return 0.0
    return BREAK_DIP * max(0.0, 1 - since_break / BREAK_RECOVERY_DAYS)


def expected_accuracy(profile: dict, game: str, current_day: int, mode: str = "single") -> float:
    """這位學生這一次這款遊戲的期望正確率，不含當天的起伏。"""
    value = (
        profile["base"]
        + GAME_PROFILE[game]["offset"]
        + profile["game_offset"][game]
        + profile["gain"] * progress(current_day)
        - break_dip(current_day)
    )
    if mode == "double":
        value += DOUBLE_BONUS
    return _clamp(value, 0.15, 0.95)


def make_uuid(school: str, grade: str, case_id: str, game: str, current_day: int,
              mode: str = "single", part: str = "") -> str:
    """使用 uuid5 產生確定性的 uuid。相同輸入產生相同結果，共 36 字元，符合 varchar(36)。

    part 區分分兩段玩的前半（"first"）與後半（"second"）。
    """
    key = f"{school}|{grade}|{case_id}|{game}|{current_day}"
    if mode == "double":
        key += "|double"
    if part:
        key += f"|{part}"
    return str(uuid.uuid5(uuid.NAMESPACE_DNS, key))


def make_pair_id(school: str, grade: str, case_id: str, game: str, current_day: int) -> str:
    """雙人場次的識別碼。模擬資料中，每場雙人遊戲只包含一位學生的成績，pair_id 仍使用確定性值。"""
    key = f"{school}|{grade}|{case_id}|{game}|{current_day}|pair"
    return str(uuid.uuid5(uuid.NAMESPACE_DNS, key))


def play_levels(rng: random.Random, profile: dict, game: str, current_day: int,
                mode: str, day_shift: float, levels: range) -> dict:
    """玩指定的幾關，回傳這一段的成績欄位（還沒有 uuid 與學生識別）。"""
    spec = GAME_PROFILE[game]
    mean = expected_accuracy(profile, game, current_day, mode) + day_shift
    total = correct = missed = 0
    level_accuracy: list[str] = []
    valves = {f"{rule}{result}Count": 0 for rule in ("frame", "category", "model") for result in ("Correct", "Wrong")}
    for level in levels:
        chance = _clamp(mean + LEVEL_DRIFT[level], 0.05, 0.98)
        questions = rng.randint(*spec["questions"])
        right = sum(rng.random() < chance for _ in range(questions))
        if game == "DAT":
            # 動物追擊令有沒瞄準到的題目：不算答對，也不算答錯。
            missed += sum(rng.random() < 0.25 for _ in range(questions - right))
        if game == "DCCS":
            # 每題兩道閥：外框閥（frame）與物件閥（第 3、6 關看類別，其他關看型號，見 DCCS_single/levels.json）。
            # 答錯的題依序算成只錯外框、只錯物件、兩道都錯。不抽亂數，其他遊戲的成績才不會跟著變。
            object_rule = "category" if level in (2, 5) else "model"
            wrong_questions = range(questions - right)
            frame_wrong = sum(index % 3 != 1 for index in wrong_questions)
            object_wrong = sum(index % 3 != 0 for index in wrong_questions)
            valves["frameWrongCount"] += frame_wrong
            valves["frameCorrectCount"] += questions - frame_wrong
            valves[f"{object_rule}WrongCount"] += object_wrong
            valves[f"{object_rule}CorrectCount"] += questions - object_wrong
        total += questions
        correct += right
        level_accuracy.append(f"{right / questions:.4f}")
    wrong = total - correct - missed

    speedup = 1 - profile["reaction_gain"] * progress(current_day)
    reaction_ms = round(
        spec["reaction_ms"] * profile["reaction_factor"] * speedup * (1 + rng.gauss(0, 0.05)), 2
    )
    if game == "IM":
        # 指令出擊的「反應時間」是完成一個任務的時間，整段時長由它決定。
        duration_ms = round(len(levels) * (reaction_ms + 8000), -3)
    else:
        duration_ms = round(len(levels) * LEVEL_SECONDS * 1000 * (1 + rng.uniform(-0.06, 0.06)), -3)

    row = {
        "correct_count": correct,
        "wrong_count": wrong,
        # 與遊戲送出的算法相同：有總題數時以總題數為分母。
        "accuracy": correct / total,
        "duration": float(duration_ms),
        "stage": levels[-1] + 1,
        "level_accuracy": ",".join(level_accuracy),
        "avg_reaction_ms": reaction_ms,
        "question_count": None if game == "IM" else total,
        "aim_ratio": None,
        "focus_ms": None,
    }
    if game == "DAT":
        aim = _clamp(0.25 + 0.55 * mean + rng.gauss(0, 0.04), 0.2, 0.95)
        row["aim_ratio"] = aim
        row["focus_ms"] = float(round(aim * duration_ms * 0.93))
    if game == "DCCS":
        # 真實遊玩也會存的 DCCS 細項（#195）。其他遊戲只有上面的共同欄位，和 POST /api/sessions 寫的一樣。
        row.update(valves)
        row["levelsPlayed"] = ",".join(str(level + 1) for level in levels)
    return row


def generate(
    students: list[tuple[str, str, str]] | None = None,
) -> tuple[list, list, dict[str, list]]:
    """產生 (student_rows, session_rows, detail_rows_by_table)。

    students 是 (grade, case_id, school) 清單；不給時用 SCHOOLS × STUDENTS。
    session_rows 是 assessment_result 的 tuple；detail_rows 的每一列是「欄位名 → 值」的 dict，
    同一張表的每一列欄位相同。
    """
    if students is None:
        students = [(grade, case_id, school) for school in SCHOOLS for grade, case_id in STUDENTS]
    play_days = build_play_days()

    by_school: dict[str, list[tuple[str, str]]] = {}
    for grade, case_id, school in students:
        by_school.setdefault(school, []).append((grade, case_id))

    student_rows: list[tuple] = []
    session_rows: list[tuple] = []
    detail_rows: dict[str, list] = {table: [] for table in GAME_TABLE.values()}

    for school, members in by_school.items():
        kinds = school_trajectories(school, len(members))
        for (grade, case_id), kind in zip(members, kinds):
            student_rows.append((grade, case_id, school, TEST_STUDENT_PASSWORD_HASH))
            profile = make_profile(school, grade, case_id, kind)
            rng = _rng("sessions", school, grade, case_id)

            for day in play_days:
                current_day = day["current_day"]
                if rng.random() < profile["absence"]:
                    continue  # 這一次沒來
                day_shift = rng.gauss(0, DAY_NOISE)
                clock = datetime(day["date"].year, day["date"].month, day["date"].day,
                                 DAILY_START[0], DAILY_START[1]) + timedelta(minutes=rng.randint(0, 10))

                def emit(game: str, mode: str, levels: range, part: str, start: datetime) -> datetime:
                    stats = play_levels(rng, profile, game, current_day, mode, day_shift, levels)
                    end = start + timedelta(milliseconds=stats["duration"])
                    game_uuid = make_uuid(school, grade, case_id, game, current_day, mode, part)
                    pair_id = (
                        make_pair_id(school, grade, case_id, game, current_day)
                        if mode == "double" else None
                    )
                    session_rows.append((
                        grade, case_id, school, game_uuid,
                        start - LOCAL_UTC_OFFSET, game, mode, pair_id,
                        current_day, end - LOCAL_UTC_OFFSET,
                    ))
                    detail_rows[GAME_TABLE[game]].append({
                        "grade": grade, "case_id": case_id, "school": school, "uuid": game_uuid,
                        **stats,
                    })
                    return end + timedelta(seconds=rng.randint(20, 90))  # 換下一款的空檔

                # 先依序玩五款；分兩段玩的，後半留到五款都玩過一輪之後。
                second_halves: list[tuple[str, str]] = []
                for game in GAMES:
                    mode = "double" if game in DOUBLE_GAMES and rng.random() < DOUBLE_RATE else "single"
                    roll = rng.random()
                    if roll < FIRST_HALF_ONLY_RATE:
                        clock = emit(game, mode, range(0, HALF), "first", clock)
                    elif roll < FIRST_HALF_ONLY_RATE + SPLIT_RATE:
                        clock = emit(game, mode, range(0, HALF), "first", clock)
                        second_halves.append((game, mode))
                    else:
                        clock = emit(game, mode, range(0, LEVELS), "", clock)
                for game, mode in second_halves:
                    clock = emit(game, mode, range(HALF, LEVELS), "second", clock)

    return student_rows, session_rows, detail_rows


def weekly_summary(session_rows: list, detail_rows: dict[str, list]) -> list[dict]:
    """每個訓練週（每 3 次一週）的單人平均正確率與反應時間，--preview 用。

    每位學生先算自己那一週的平均，再把學生平均起來，每位學生份量相同。
    """
    stats_by_uuid = {row["uuid"]: row for rows in detail_rows.values() for row in rows}
    per_student: dict[tuple, dict[str, list]] = {}
    for grade, case_id, school, game_uuid, _start, game, mode, _pair, current_day, _end in session_rows:
        if mode != "single":
            continue
        week = (current_day - 1) // len(WEEKDAY_OFFSETS) + 1
        bucket = per_student.setdefault((week, school, grade, case_id), {"accuracy": [], "reaction": []})
        bucket["accuracy"].append(stats_by_uuid[game_uuid]["accuracy"])
        if game != "IM":
            bucket["reaction"].append(stats_by_uuid[game_uuid]["avg_reaction_ms"])

    def mean(values: list[float]) -> float:
        return sum(values) / len(values)

    summary = []
    for week in range(1, TOTAL_DAYS // len(WEEKDAY_OFFSETS) + 1):
        rows = [bucket for key, bucket in per_student.items() if key[0] == week]
        summary.append({
            "week": week,
            "students": len(rows),
            "accuracy": mean([mean(row["accuracy"]) for row in rows]),
            "reaction_ms": mean([mean(row["reaction"]) for row in rows if row["reaction"]]),
        })
    return summary


def print_preview() -> None:
    student_rows, session_rows, detail_rows = generate()
    print(f"學生 {len(student_rows)} 位，場次 {len(session_rows)} 筆（未連資料庫）")
    for row in weekly_summary(session_rows, detail_rows):
        note = "  ← 休息一個月後" if row["week"] == WEEKS + 1 else ""
        print(f"  第 {row['week']} 週  {row['students']:>2} 人  "
              f"正確率 {row['accuracy'] * 100:5.1f}%  反應時間 {row['reaction_ms'] / 1000:.2f} 秒{note}")


def _assert_test_database(name: str) -> None:
    # 不用 assert：python -O 會把 assert 拿掉，這道防線就沒了。
    if not name.endswith("_test"):
        raise SystemExit(f"拒絕在非測試資料庫上執行:{name}")


def _schema_statements() -> list[str]:
    raw = SCHEMA_PATH.read_text(encoding="utf-8")
    lines = [line for line in raw.splitlines() if not line.strip().startswith("--")]
    return [stmt.strip() for stmt in "\n".join(lines).split(";") if stmt.strip()]


def _resolve_target() -> str:
    """回傳資料插入的目標資料庫名稱。

    預設使用 TEST_DB_NAME，且名稱須以 _test 結尾。
    只有使用 --prod 時，才改用 DB_NAME 指定的正式資料庫。
    """
    scores_only = "--scores-only" in sys.argv
    if "--prod" in sys.argv:
        name = os.getenv("DB_NAME")
        if not name:
            raise SystemExit("未設定 DB_NAME,無法定位正式庫。")
        if scores_only:
            print(f"⚠️  --prod --scores-only:即將刪除正式庫 {name} 的全部成績後重灌(學生與老師帳號保留)。")
        else:
            print(f"⚠️  --prod:即將『先清空再灌』正式庫 {name}(所有現有資料會被刪除)。")
        return name

    name = os.getenv("TEST_DB_NAME")
    if not name:
        raise SystemExit("未設定 TEST_DB_NAME,拒絕執行(不會去猜正式庫)。")
    _assert_test_database(name)
    return name


def _insert_details(cursor, detail_rows: dict[str, list]) -> None:
    for table, rows in detail_rows.items():
        if not rows:
            continue
        columns = list(rows[0])
        cursor.executemany(
            f"INSERT INTO {table} ({', '.join(f'`{column}`' for column in columns)}) "
            f"VALUES ({', '.join(['%s'] * len(columns))})",
            [[row[column] for column in columns] for row in rows],
        )


def main() -> None:
    if "--preview" in sys.argv:
        print_preview()
        return

    scores_only = "--scores-only" in sys.argv
    target_db = _resolve_target()

    # 讓 db.get_db_config() 連線至已解析的目標資料庫。
    os.environ["DB_NAME"] = target_db
    from auth import student_account
    from db import get_connection

    sample_account = None
    with get_connection() as connection:
        with connection.cursor() as cursor:
            # 未使用 --prod 時，再次確認目標名稱以 _test 結尾。
            if "--prod" not in sys.argv:
                _assert_test_database(os.environ["DB_NAME"])

            if scores_only:
                # 帳號、密碼與 student_id 都不動，只替現有的學生換一批成績。
                cursor.execute("SELECT grade, case_id, school FROM student ORDER BY school, student_id")
                students = [(row["grade"], row["case_id"], row["school"]) for row in cursor.fetchall()]
                if not students:
                    raise SystemExit("資料庫裡沒有學生,--scores-only 無事可做。")
                student_rows, session_rows, detail_rows = generate(students)
                for table in SCORE_TABLES_CHILD_FIRST:
                    cursor.execute(f"DELETE FROM {table}")
            else:
                student_rows, session_rows, detail_rows = generate()
                # 資料表不存在時，建立資料表，讓腳本可在新的 _test 資料庫執行。
                for statement in _schema_statements():
                    cursor.execute(statement)
                for table in TABLES_CHILD_FIRST:
                    cursor.execute(f"DELETE FROM {table}")

                # student.school 的外鍵指向 school。插入模擬學生前，先以冪等操作補齊場域。
                # 保留 school 既有資料。seed_directory.py 負責顯示名稱與排序。
                cursor.executemany(
                    "INSERT INTO school (school, display_name, sort_order) "
                    "VALUES (%s, %s, %s) ON DUPLICATE KEY UPDATE school = school",
                    [(name, name, order) for order, name in enumerate(SCHOOLS)],
                )
                cursor.executemany(
                    "INSERT INTO student (grade, case_id, school, password_hash) "
                    "VALUES (%s, %s, %s, %s)",
                    student_rows,
                )

                # 模擬學生的 account 在 INSERT 後產生。
                # 帳號格式為 S001，使用插入時才產生的 student_id（AUTO_INCREMENT）。
                # 插入後以 UPDATE 補上帳號。seed_directory.py 也使用此流程建立老師的 account。
                cursor.execute("SELECT grade, case_id, school, student_id FROM student")
                for row in cursor.fetchall():
                    account = student_account(row["student_id"])
                    cursor.execute(
                        "UPDATE student SET account = %s "
                        "WHERE grade = %s AND case_id = %s AND school = %s",
                        [account, row["grade"], row["case_id"], row["school"]],
                    )
                    if sample_account is None:
                        sample_account = account

            cursor.executemany(
                """
                INSERT INTO assessment_result
                    (grade, case_id, school, uuid, start_time, game_type,
                     mode, pair_id, current_day, end_time)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                session_rows,
            )
            _insert_details(cursor, detail_rows)
        # 刪除與插入在同一個交易裡；中途失敗就整批退回，不會留下清到一半的資料庫。
        connection.commit()

    detail_total = sum(len(rows) for rows in detail_rows.values())
    print(f"已灌入 {target_db}:")
    print(f"  student           {len(student_rows):>5}{'(沿用現有學生,未更動)' if scores_only else ''}")
    print(f"  assessment_result {len(session_rows):>5}")
    print(f"  各遊戲明細合計      {detail_total:>5}")
    if not scores_only:
        print(f"所有假學生密碼統一是：{TEST_STUDENT_PASSWORD}（測試/本機 demo 用）")
        print("帳號依 student_id 依序指派為 S001、S002……，完整清單請直接查 DB 的 student.account 欄位；")
        print(f"隨便挑一個試登入，例如：{sample_account}")


if __name__ == "__main__":
    main()
