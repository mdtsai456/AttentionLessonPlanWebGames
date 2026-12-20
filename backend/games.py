"""遊戲清單，以及多個 router 共用的轉換函式。

遊戲清單只寫在這裡（GAMES）：收成績、開局票、遊戲鎖、報表、素材、被退回的成績與 seed.py
都從這裡取。前端的遊戲清單要和 GAME_IDS 一致。

共用函式放這裡，router 之間就不必互相 import：
- 成績與回報的欄位：parse_game_name、ms_to_datetime、normalize_submission_id
- 學生與報表：parse_student_key、session_fields_from_row、build_*
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, NamedTuple
from uuid import UUID

from fastapi import HTTPException

from converters import format_datetime, format_optional_datetime, to_float, to_int
from models import (
    GameStats,
    GameSummary,
    GameTrend,
    PlayRecord,
    StudentListItem,
    TrendItem,
    TrendPoint,
)


class Game(NamedTuple):
    id: str  # Unity、前端與 API 用的代號，也是 lessonId 的最後一段
    db_type: str  # assessment_result.game_type
    result_table: str  # 這款遊戲的細部成績表
    double_capable: bool  # 有雙人模式
    uses_assets: bool  # 用老師上傳的素材圖：成績記 assets_used、GET /api/assets/me 回這款的清單


# 順序固定：seed.py 依這個順序每天各玩一次，改了順序假資料就不同。
GAMES = (
    Game("DCCS", "DCCS", "dccs_result", double_capable=True, uses_assets=False),
    Game("DAT", "DAT", "dat_result", double_capable=True, uses_assets=True),
    Game("EFT", "EFT", "eft_result", double_capable=True, uses_assets=True),
    # 指令出擊沒有雙人模式。
    Game("IM", "IM", "im_result", double_capable=False, uses_assets=False),
    # 資料庫存成 TGAME。勇闖迷宮雙人模式可在第 3 關後返回選單，須寫入成績以顯示 50% 進度。
    Game("TGame", "TGAME", "tgame_result", double_capable=True, uses_assets=False),
)

GAME_IDS = tuple(game.id for game in GAMES)
KNOWN_GAME_NAMES = frozenset(GAME_IDS)
DOUBLE_CAPABLE_GAMES = frozenset(game.id for game in GAMES if game.double_capable)
ASSET_GAMES = tuple(game.id for game in GAMES if game.uses_assets)
# assessment_result.game_type → 細部成績表
GAME_RESULT_TABLES = {game.db_type: game.result_table for game in GAMES}

_DB_TYPE_BY_ID = {game.id: game.db_type for game in GAMES}
_ID_BY_DB_TYPE = {game.db_type: game.id for game in GAMES}


def normalize_game_type_for_db(game_type: str | None) -> str | None:
    """遊戲代號轉成 assessment_result.game_type。None 或空白回傳 None，不加入篩選條件。

    認不得的代號轉大寫照用：查詢參數 ?game_type= 給錯只會查不到，不拋出錯誤。
    """
    if not game_type or not game_type.strip():
        return None

    normalized = game_type.strip()
    return _DB_TYPE_BY_ID.get(normalized, normalized.upper())


def normalize_game_type_from_db(game_type: str) -> str:
    return _ID_BY_DB_TYPE.get(game_type, game_type)


# 成績與被退回成績的回報共用的欄位檢查。

# MariaDB DATETIME 能存的最早年份。更早的時間寫入會失敗（回 500、前端當成可重送），先當成時間戳記無效。
MIN_DATETIME_YEAR = 1000


class InvalidTimestampError(ValueError):
    """Unity timestamp 無法轉為可寫入的 datetime。"""


def parse_game_name(lesson_id: str) -> str:
    stripped = lesson_id.strip()
    if not stripped:
        raise ValueError("lessonId 不可為空")
    if "_" not in stripped:
        return stripped
    return stripped.rsplit("_", 1)[-1]


def ms_to_datetime(ms: int) -> datetime:
    """將 Unix 毫秒轉成 MariaDB 使用的 UTC naive datetime。DATETIME 存不下的年份也算無效。"""
    try:
        value = datetime.fromtimestamp(ms / 1000, tz=timezone.utc).replace(tzinfo=None)
    except (ValueError, OverflowError, OSError) as exc:
        raise InvalidTimestampError("時間戳記無效") from exc
    if value.year < MIN_DATETIME_YEAR:
        raise InvalidTimestampError("時間戳記無效")
    return value


def normalize_submission_id(value: str) -> str:
    """submissionId 必須是 UUID；統一成小寫標準格式，重送時大小寫不同也認得出來。"""
    try:
        return str(UUID(value.strip()))
    except (AttributeError, ValueError) as exc:
        raise ValueError("submissionId 格式錯誤") from exc


# 學生與報表：rows → models 的組裝，使用純函式。


def parse_student_key(student_key: str) -> tuple[str, str]:
    """G1_S03 → (G1, S03)"""
    parts = student_key.strip().split("_", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise HTTPException(
            status_code=400,
            detail="studentKey 格式應為 G1_S03（grade_caseId）",
        )
    return parts[0], parts[1]


def session_fields_from_row(row: dict[str, Any]) -> dict[str, Any]:
    """從 assessment_result 列取出場次共用欄位。"""
    return {
        "sessionId": row["uuid"],
        "gameType": normalize_game_type_from_db(row["game_type"]),
        "mode": row["mode"],
        "currentDay": to_int(row["current_day"]),
        "startTime": format_datetime(row["start_time"]),
        "endTime": format_datetime(row["end_time"]),
    }


def stored_level_accuracy(value: Any) -> list[float] | None:
    """將資料庫中以逗號分隔的字串轉為每關正確率。舊場次可能沒有此欄位。"""
    if value is None or value == "":
        return None
    levels = [float(part) for part in str(value).split(",") if part.strip() != ""]
    return levels or None


def optional_stored_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    return float(value)


def optional_stored_int(value: Any) -> int | None:
    if value is None or value == "":
        return None
    return int(value)


def build_game_stats(row: dict[str, Any] | None) -> GameStats | None:
    """從遊戲明細表的資料列取得統計欄位。"""
    if row is None:
        return None
    return GameStats(
        correctCount=to_int(row["correct_count"]),
        wrongCount=to_int(row["wrong_count"]),
        accuracy=to_float(row["accuracy"]),
        duration=to_float(row["duration"]),
        stage=to_int(row["stage"]),
        levelAccuracy=stored_level_accuracy(row.get("level_accuracy")),
        avgReactionMs=optional_stored_float(row.get("avg_reaction_ms")),
        questionCount=optional_stored_int(row.get("question_count")),
        aimRatio=optional_stored_float(row.get("aim_ratio")),
        focusMs=optional_stored_float(row.get("focus_ms")),
    )


def build_play_records(
    rows: list[dict[str, Any]],
    stats_by_uuid: dict[str, dict[str, Any]],
) -> list[PlayRecord]:
    """合併場次索引與各遊戲的明細統計。"""
    return [
        PlayRecord(
            **session_fields_from_row(row),
            stats=build_game_stats(stats_by_uuid.get(row["uuid"])),
        )
        for row in rows
    ]


def build_summary_by_game(records: list[PlayRecord]) -> list[GameSummary]:
    """依遊戲種類與模式，彙總多場次統計。

    單人與雙人模式的難度不同，因此使用 (gameType, mode) 分組。
    同一遊戲最多有 single 與 double 兩列。先依 gameType 排序，再依 mode 排序，single 在前。
    """
    grouped: dict[tuple[str, str], list[PlayRecord]] = {}
    for record in records:
        grouped.setdefault((record.gameType, record.mode), []).append(record)

    summaries: list[GameSummary] = []
    for (game_type, mode), game_records in grouped.items():
        stats_list = [r.stats for r in game_records if r.stats is not None]
        if not stats_list:
            summaries.append(
                GameSummary(
                    gameType=game_type,
                    mode=mode,
                    sessionCount=len(game_records),
                    totalCorrect=0,
                    totalWrong=0,
                    avgAccuracy=0.0,
                    totalDuration=0.0,
                )
            )
            continue

        summaries.append(
            GameSummary(
                gameType=game_type,
                mode=mode,
                sessionCount=len(game_records),
                totalCorrect=sum(s.correctCount for s in stats_list),
                totalWrong=sum(s.wrongCount for s in stats_list),
                avgAccuracy=round(
                    sum(s.accuracy for s in stats_list) / len(stats_list), 2
                ),
                totalDuration=sum(s.duration for s in stats_list),
            )
        )

    summaries.sort(key=lambda item: (item.gameType, _mode_sort_key(item.mode)))
    return summaries


TREND_METRICS = ("correctCount", "wrongCount", "accuracy")  # 固定順序

# 顯示時，single 固定排在 double 前，不使用字母排序。
_MODE_ORDER = {"single": 0, "double": 1}


def _mode_sort_key(mode: str) -> int:
    return _MODE_ORDER.get(mode, len(_MODE_ORDER))


def build_trends(records: list[PlayRecord]) -> list[GameTrend]:
    """依 gameType 與指標，將 records 轉為時間序列。使用純函式。

    stats 為 None 時，略過該場次。使用 (gameType, mode) 分組。
    gameType 依字母排序，同遊戲的 single 排在 double 前。
    每個序列由舊至新排列。startTime 為 YYYY-MM-DD HH:MM:SS，字典序與時間序相同。
    """
    grouped: dict[tuple[str, str], list[PlayRecord]] = {}
    for record in records:
        if record.stats is None:
            continue
        grouped.setdefault((record.gameType, record.mode), []).append(record)

    trends: list[GameTrend] = []
    for game_type, mode in sorted(
        grouped, key=lambda k: (k[0], _mode_sort_key(k[1]))
    ):
        ordered = sorted(grouped[(game_type, mode)], key=lambda r: r.startTime)
        items = [
            TrendItem(
                type=metric,
                stats=[
                    TrendPoint(time=r.startTime, value=getattr(r.stats, metric))
                    for r in ordered
                ],
            )
            for metric in TREND_METRICS
        ]
        trends.append(GameTrend(gameType=game_type, mode=mode, items=items))
    return trends


def build_student_list_items(rows: list[dict[str, Any]]) -> list[StudentListItem]:
    """將 fetch_students 的資料列組成回應項目。使用純函式。"""
    return [
        StudentListItem(
            studentKey=f"{row['grade']}_{row['case_id']}",
            grade=row["grade"],
            caseId=row["case_id"],
            school=row["school"],
            sessionCount=to_int(row["session_count"]),
            lastPlayedAt=format_optional_datetime(row["last_played_at"]),
        )
        for row in rows
    ]
