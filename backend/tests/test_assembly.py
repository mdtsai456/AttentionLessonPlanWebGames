"""rows 轉為 models 的組裝邏輯。使用純函式，不存取資料庫。"""

from __future__ import annotations

from datetime import datetime

import pytest
from fastapi import HTTPException

from games import (
    build_game_stats,
    build_play_records,
    parse_student_key,
    session_fields_from_row,
)


def _assessment_row(
    uuid: str = "u1", game_type: str = "DCCS", mode: str = "single"
) -> dict:
    return {
        "uuid": uuid,
        "game_type": game_type,
        "mode": mode,
        "pair_id": None,
        "current_day": 1,
        "start_time": datetime(2026, 7, 1, 9, 0, 0),
        "end_time": datetime(2026, 7, 1, 9, 30, 0),
    }


def _stats_row(uuid: str = "u1", correct: int = 8, accuracy: float = 0.8) -> dict:
    return {
        "uuid": uuid,
        "correct_count": correct,
        "wrong_count": 2,
        "accuracy": accuracy,
        "duration": 1000.0,
        "stage": 10,
    }


def test_parse_student_key_splits_on_first_underscore():
    assert parse_student_key("G1_S03") == ("G1", "S03")


def test_parse_student_key_keeps_later_underscores_in_case_id():
    assert parse_student_key("G1_S0_3") == ("G1", "S0_3")


@pytest.mark.parametrize("given", ["G1", "_S03", "G1_", "", "_"])
def test_parse_student_key_rejects_malformed_input(given):
    with pytest.raises(HTTPException) as exc_info:
        parse_student_key(given)
    assert exc_info.value.status_code == 400


def test_session_fields_from_row_normalizes_tgame():
    fields = session_fields_from_row(_assessment_row(game_type="TGAME"))

    assert fields["gameType"] == "TGame"
    assert fields["startTime"] == "2026-07-01T09:00:00Z"
    assert fields["endTime"] == "2026-07-01T09:30:00Z"


def test_session_fields_from_row_carries_mode():
    assert session_fields_from_row(_assessment_row(mode="double"))["mode"] == "double"


def test_session_fields_from_row_of_unfinished_session_has_null_end_time():
    row = _assessment_row()
    row["end_time"] = None

    assert session_fields_from_row(row)["endTime"] is None


def test_build_game_stats_of_none_is_none():
    assert build_game_stats(None) is None


def test_build_game_stats_converts_null_columns_to_zero():
    stats = build_game_stats(
        {
            "correct_count": None,
            "wrong_count": None,
            "accuracy": None,
            "duration": None,
            "stage": None,
        }
    )

    assert stats.correctCount == 0
    assert stats.accuracy == 0.0
    assert stats.duration == 0.0


def test_build_play_records_attaches_matching_stats():
    records = build_play_records([_assessment_row()], {"u1": _stats_row()})

    assert records[0].stats.correctCount == 8


def test_build_play_records_leaves_stats_none_when_uuid_missing():
    records = build_play_records([_assessment_row()], {})

    assert records[0].stats is None


def test_build_student_list_items_composes_student_key():
    from games import build_student_list_items

    items = build_student_list_items(
        [
            {
                "grade": "G1",
                "case_id": "S03",
                "school": "測試場域",
                "session_count": 12,
                "last_played_at": datetime(2026, 7, 8, 14, 30, 0),
            }
        ]
    )

    assert items[0].studentKey == "G1_S03"
    assert items[0].grade == "G1"
    assert items[0].caseId == "S03"
    assert items[0].school == "測試場域"
    assert items[0].sessionCount == 12
    assert items[0].lastPlayedAt == "2026-07-08T14:30:00Z"


def test_build_student_list_items_of_zero_session_student_has_null_last_played():
    from games import build_student_list_items

    items = build_student_list_items(
        [
            {
                "grade": "G1",
                "case_id": "S04",
                "school": "測試場域",
                "session_count": 0,
                "last_played_at": None,
            }
        ]
    )

    assert items[0].sessionCount == 0
    assert items[0].lastPlayedAt is None


def test_build_student_list_items_of_empty_rows_is_empty():
    from games import build_student_list_items

    assert build_student_list_items([]) == []
