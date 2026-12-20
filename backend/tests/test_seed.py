"""seed.py 的純邏輯測試，不存取資料庫。

驗證產生資料的不變式，讓 seed 常數變更後，仍可偵測資料規則錯誤。
  session: (grade, case_id, school, uuid, start_time, game_type,
            mode, pair_id, current_day, end_time)
  detail : 欄位名 → 值的 dict，鍵與各遊戲明細表的欄位相同
"""

from datetime import date, timedelta

import seed
from queries import CORE_STAT_COLUMNS, DCCS_DETAIL_COLUMNS, RESULT_EXTRA_COLUMNS

# session tuple 的欄位索引
S_GRADE = 0
S_CASE_ID = 1
S_SCHOOL = 2
S_UUID = 3
S_START = 4
S_GAME_TYPE = 5
S_MODE = 6
S_PAIR_ID = 7
S_CURRENT_DAY = 8
S_END = 9

EIGHT_SCHOOLS = ["KMU"] + [f"NTHU-0{index}" for index in range(1, 8)]


def _students(schools):
    return [(grade, case_id, school) for school in schools for grade, case_id in seed.STUDENTS]


def _details_by_uuid(details):
    return {row["uuid"]: row for rows in details.values() for row in rows}


def _mean(values):
    return sum(values) / len(values)


def test_generate_is_deterministic():
    # 固定 seed，使兩次產生的資料相同，並可重現資料匯入結果。
    assert seed.generate() == seed.generate()


def test_student_password_hash_constant_matches_plaintext():
    # TEST_STUDENT_PASSWORD_HASH 使用預先計算的固定值，見 seed.py。
    # hash_password() 每次使用新的隨機 salt，若即時計算，generate() 將失去決定性。
    # TEST_STUDENT_PASSWORD 變更後，若未重新計算雜湊，此測試會失敗。
    from auth import verify_password

    assert verify_password(seed.TEST_STUDENT_PASSWORD, seed.TEST_STUDENT_PASSWORD_HASH)


def test_row_counts():
    students, sessions, details = seed.generate()
    n_students = len(seed.SCHOOLS) * len(seed.STUDENTS)

    assert n_students == 18
    assert len(students) == n_students
    assert sum(len(rows) for rows in details.values()) == len(sessions)


def test_one_students_scores_do_not_depend_on_the_roster():
    # --scores-only 替資料庫裡現有的學生產生成績。名冊多幾個場域，原本學生的成績不能跟著變。
    _, small, _ = seed.generate(_students(["KMU"]))
    _, large, _ = seed.generate(_students(EIGHT_SCHOOLS))
    assert small == [row for row in large if row[S_SCHOOL] == "KMU"]


def test_play_days_follow_one_month_on_one_month_off():
    days = seed.build_play_days()
    assert len(days) == 24
    assert [d["current_day"] for d in days] == list(range(1, 25))
    assert all(d["date"].weekday() in (0, 2, 4) for d in days)  # 週一、三、五。
    first = [d["date"] for d in days if d["round"] == "A"]
    second = [d["date"] for d in days if d["round"] == "B"]
    assert (first[0], first[-1]) == (date(2026, 9, 28), date(2026, 10, 23))
    assert (second[0], second[-1]) == (date(2026, 11, 23), date(2026, 12, 18))
    # 兩個週期之間整整空四週。
    assert second[0] - first[-1] == timedelta(days=31)


def test_each_visit_plays_every_game_once():
    # 一次玩五款。有來的那一次，每款恰好一個模式；分兩段玩時是同一個模式的兩列。
    _, sessions, _ = seed.generate()
    visits: dict[tuple, dict[str, set]] = {}
    for row in sessions:
        key = (row[S_SCHOOL], row[S_CASE_ID], row[S_CURRENT_DAY])
        visits.setdefault(key, {}).setdefault(row[S_GAME_TYPE], set()).add(row[S_MODE])
    for games in visits.values():
        assert set(games) == set(seed.GAMES)
        assert all(len(modes) == 1 for modes in games.values())


def test_some_visits_are_missed_but_most_are_attended():
    _, sessions, _ = seed.generate(_students(EIGHT_SCHOOLS))
    attended = {(row[S_SCHOOL], row[S_CASE_ID], row[S_CURRENT_DAY]) for row in sessions}
    possible = len(EIGHT_SCHOOLS) * len(seed.STUDENTS) * seed.TOTAL_DAYS
    assert 0.84 <= len(attended) / possible <= 0.96
    assert {day for _school, _case, day in attended} == set(range(1, 25))


def test_games_are_played_whole_or_in_two_halves():
    # 老師平台用「stage 6 且只有 3 個各關正確率」認後半，配同模式、較早的 stage 3。
    _, sessions, details = seed.generate(_students(EIGHT_SCHOOLS))
    stats = _details_by_uuid(details)
    groups: dict[tuple, list] = {}
    for row in sessions:
        key = (row[S_SCHOOL], row[S_CASE_ID], row[S_CURRENT_DAY], row[S_GAME_TYPE])
        groups.setdefault(key, []).append(row)

    shapes = {"whole": 0, "split": 0, "first_only": 0}
    for rows in groups.values():
        rows.sort(key=lambda row: row[S_START])
        parts = [(stats[row[S_UUID]]["stage"], stats[row[S_UUID]]["level_accuracy"].count(",") + 1)
                 for row in rows]
        if parts == [(6, 6)]:
            shapes["whole"] += 1
        elif parts == [(3, 3), (6, 3)]:
            shapes["split"] += 1
            assert rows[0][S_END] < rows[1][S_START]
        elif parts == [(3, 3)]:
            shapes["first_only"] += 1
        else:
            raise AssertionError(f"沒有這種玩法：{parts}")

    total = sum(shapes.values())
    assert 0.15 <= shapes["split"] / total <= 0.25
    assert 0.01 <= shapes["first_only"] / total <= 0.05


def test_double_sessions_only_for_capable_games_and_carry_pair_id():
    _, sessions, _ = seed.generate()
    modes = {row[S_MODE] for row in sessions}
    assert modes == {"single", "double"}
    for row in sessions:
        if row[S_MODE] == "double":
            assert row[S_GAME_TYPE] in seed.DOUBLE_GAMES
            assert row[S_PAIR_ID] is not None
            assert len(row[S_PAIR_ID]) == 36
        else:
            assert row[S_PAIR_ID] is None
    assert "IM" not in seed.DOUBLE_GAMES


def test_game_type_keys_match_result_tables():
    # game_type 須符合 queries 的白名單鍵，包含大寫的 TGAME，否則 report 無法取得 stats。
    from queries import GAME_RESULT_TABLES

    _, sessions, _ = seed.generate()
    game_types = {row[S_GAME_TYPE] for row in sessions}
    assert game_types == set(seed.GAMES)
    assert game_types <= set(GAME_RESULT_TABLES)
    assert "TGAME" in game_types


def test_stats_are_internally_consistent():
    _, _, details = seed.generate()
    for table, rows in details.items():
        columns = set(rows[0])
        for row in rows:
            assert set(row) == columns  # 同一張表每一列欄位相同，才能一次 executemany。
            assert row["stage"] in (3, 6)
            assert 0 <= row["accuracy"] <= 1
            assert row["avg_reaction_ms"] > 0
            answered = row["correct_count"] + row["wrong_count"]
            if table == "im_result":
                # 指令出擊不送總題數，老師平台改用答對加答錯。
                assert row["question_count"] is None
                assert row["accuracy"] == row["correct_count"] / answered
            else:
                assert row["accuracy"] == row["correct_count"] / row["question_count"]
            if table == "dat_result":
                # 沒瞄準到的題目不算答對，也不算答錯。
                assert answered <= row["question_count"]
                assert 0 < row["aim_ratio"] < 1
                assert 0 < row["focus_ms"] < row["duration"]
            else:
                assert row["aim_ratio"] is None and row["focus_ms"] is None
                if table != "im_result":
                    assert answered == row["question_count"]


def test_seed_writes_only_columns_real_play_writes():
    """示範資料只填 POST /api/sessions 會寫的欄位（#195），看起來才和真實資料一樣。"""
    _, _, details = seed.generate()
    for table, rows in details.items():
        written = set(rows[0]) - {"grade", "case_id", "school", "uuid"}
        assert written <= set(CORE_STAT_COLUMNS) | set(RESULT_EXTRA_COLUMNS.get(table, ())), table
    assert set(DCCS_DETAIL_COLUMNS) <= set(details["dccs_result"][0])


def test_dccs_valve_counts_match_the_questions():
    """每題兩道閥：外框一道、物件（型號或類別）一道；兩道都對才算答對。"""
    _, _, details = seed.generate()
    for row in details["dccs_result"]:
        frame = row["frameCorrectCount"] + row["frameWrongCount"]
        objects = sum(row[f"{rule}{result}Count"] for rule in ("category", "model") for result in ("Correct", "Wrong"))
        assert frame == objects == row["question_count"]
        assert row["correct_count"] <= min(
            row["frameCorrectCount"], row["categoryCorrectCount"] + row["modelCorrectCount"]
        )
        assert row["levelsPlayed"] in {"1,2,3", "4,5,6", "1,2,3,4,5,6"}
        assert row["levelsPlayed"].endswith(str(row["stage"]))


def test_a_visit_takes_about_thirty_minutes_at_noon():
    # 資料庫的時間一律是 UTC；施測排程是台灣時間（UTC+8）12 點多開始，存進去要減 8 小時。
    _, sessions, _ = seed.generate()
    visits: dict[tuple, list] = {}
    for row in sessions:
        assert row[S_END] > row[S_START]
        visits.setdefault((row[S_SCHOOL], row[S_CASE_ID], row[S_CURRENT_DAY]), []).append(row)
    for rows in visits.values():
        start = min(row[S_START] for row in rows) + timedelta(hours=8)
        end = max(row[S_END] for row in rows) + timedelta(hours=8)
        assert start.hour == 12
        assert end.date() == start.date()
        assert timedelta(minutes=14) <= end - start <= timedelta(minutes=45)


def test_uuids_unique_and_deterministic():
    _, sessions, _ = seed.generate()
    uuids = [row[S_UUID] for row in sessions]
    assert len(set(uuids)) == len(uuids)  # 全域唯一

    once = seed.make_uuid("陽光國小", "G1", "S01", "DCCS", 1)
    assert once == seed.make_uuid("陽光國小", "G1", "S01", "DCCS", 1)
    assert len(once) == 36  # 符合 varchar(36)
    # 同一 (學生,遊戲,施測日) 的單人與雙人、前半與後半 uuid 都不同
    assert seed.make_uuid("陽光國小", "G1", "S01", "DCCS", 1, "double") != once
    assert seed.make_uuid("陽光國小", "G1", "S01", "DCCS", 1, part="first") != once


def test_school_trend_rises_gently_with_a_dip_after_the_break():
    # 主管要看到整體逐漸變好，但不能畫大餅：整個療程進步約十個百分點，休息回來有小退步。
    _, sessions, details = seed.generate(_students(EIGHT_SCHOOLS))
    weeks = seed.weekly_summary(sessions, details)
    accuracy = [week["accuracy"] for week in weeks]

    assert len(weeks) == 8
    assert 0.58 <= accuracy[0] <= 0.66
    assert 0.68 <= accuracy[-1] <= 0.76
    assert 0.06 <= accuracy[-1] - accuracy[0] <= 0.13
    assert accuracy[4] < accuracy[3]  # 第 5 週是休息一個月後的第一週
    assert accuracy[5] > accuracy[4]
    # 反應時間變快約一成。
    reaction = [week["reaction_ms"] for week in weeks]
    assert 0.05 <= 1 - reaction[-1] / reaction[0] <= 0.15


def test_not_every_student_improves():
    # 每個場域 6 位學生：4 位進步、1 位持平、1 位略退。
    for school in EIGHT_SCHOOLS:
        kinds = seed.school_trajectories(school, len(seed.STUDENTS))
        assert sorted(kinds) == ["down", "flat", "up", "up", "up", "up"]

    _, sessions, details = seed.generate(_students(EIGHT_SCHOOLS))
    stats = _details_by_uuid(details)
    months: dict[tuple, tuple[list, list]] = {}
    for row in sessions:
        if row[S_MODE] != "single":
            continue
        halves = months.setdefault((row[S_SCHOOL], row[S_CASE_ID]), ([], []))
        halves[row[S_CURRENT_DAY] > 12].append(stats[row[S_UUID]]["accuracy"])
    change = [_mean(second) - _mean(first) for first, second in months.values()]
    assert sum(value > 0.02 for value in change) >= len(change) * 0.55
    assert sum(value < -0.01 for value in change) >= len(EIGHT_SCHOOLS) * 0.5


def test_detail_columns_exist_in_schema():
    # 明細的鍵直接當欄位名寫進 INSERT。打錯欄位名要在這裡擋下，不要等到灌資料庫才發現。
    import re

    schema = seed.SCHEMA_PATH.read_text(encoding="utf-8")
    _, _, details = seed.generate()
    for table, rows in details.items():
        body = re.search(rf"CREATE TABLE IF NOT EXISTS `{table}` \((.*?)\) ENGINE", schema, re.S).group(1)
        columns = set(re.findall(r"^\s*`(\w+)`", body, re.M))
        assert set(rows[0]) <= columns
