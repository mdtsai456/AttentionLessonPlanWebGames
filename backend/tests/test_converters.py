"""converters 的純函式測試，不存取資料庫。"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest

from converters import (
    format_datetime,
    normalize_mode_for_db,
    normalize_school,
    to_float,
    to_int,
)
from games import normalize_game_type_for_db, normalize_game_type_from_db


def test_format_datetime_of_none_is_none():
    """沒有值時給 null，不給空字串（#196）。"""
    assert format_datetime(None) is None


def test_format_datetime_is_iso_utc_with_z_and_second_precision():
    """資料庫存不帶時區的 UTC，回傳時補上 Z（#196）。"""
    assert format_datetime(datetime(2026, 7, 1, 9, 0, 0)) == "2026-07-01T09:00:00Z"


def test_format_datetime_drops_microseconds():
    assert format_datetime(datetime(2026, 7, 1, 9, 0, 0, 123456)) == "2026-07-01T09:00:00Z"


def test_format_datetime_converts_aware_values_to_utc():
    """登入到期時間是帶時區的值：一律換成 UTC，格式和成績時間相同。"""
    taipei = timezone(timedelta(hours=8))
    assert format_datetime(datetime(2026, 7, 1, 17, 0, 0, tzinfo=taipei)) == "2026-07-01T09:00:00Z"
    assert format_datetime(datetime(2026, 7, 1, 9, 0, 0, tzinfo=timezone.utc)) == "2026-07-01T09:00:00Z"


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("TGame", "TGAME"),
        ("TGAME", "TGAME"),
        ("dccs", "DCCS"),
        ("  DAT  ", "DAT"),
        (None, None),
        ("", None),
        ("   ", None),
    ],
)
def test_normalize_game_type_for_db(given, expected):
    assert normalize_game_type_for_db(given) == expected


def test_normalize_game_type_from_db_maps_tgame_back():
    assert normalize_game_type_from_db("TGAME") == "TGame"


def test_normalize_game_type_from_db_passes_others_through():
    assert normalize_game_type_from_db("DCCS") == "DCCS"


def test_to_int_of_none_is_zero():
    assert to_int(None) == 0


def test_to_int_converts():
    assert to_int("7") == 7


def test_to_float_of_none_is_zero():
    assert to_float(None) == 0.0


def test_to_float_converts():
    assert to_float(3) == 3.0


@pytest.mark.parametrize(
    "value", ["nan", "Infinity", "-inf", float("nan"), float("inf"), pytest.param(10**400, id="10**400"), [1], {"a": 1}, object()]
)
def test_to_int_and_to_float_reject_non_finite_or_non_numeric(value):
    """非有限數字與非數字型別一律 ValueError（API 層對應 400），不可拋 TypeError／OverflowError。"""
    with pytest.raises(ValueError):
        to_float(value)
    if not isinstance(value, int):
        with pytest.raises(ValueError):
            to_int(value)


@pytest.mark.parametrize("value", [True, False])
def test_to_int_and_to_float_reject_bool(value):
    """布林不是成績數字。True 是 int 的子類別，不能被轉成 1。"""
    with pytest.raises(ValueError):
        to_int(value)
    with pytest.raises(ValueError):
        to_float(value)


def test_to_int_and_to_float_still_accept_db_numeric_types():
    """students.py 讀 DB 欄位也用這兩個函式：Decimal、負數照常轉換。"""
    assert to_int(Decimal("5")) == 5
    assert to_float(Decimal("0.83")) == 0.83
    assert to_float(-1) == -1.0
    assert to_int(7.9) == 7


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("測試場域", "測試場域"),
        ("  測試場域  ", "測試場域"),
        ("", None),
        ("   ", None),
        (None, None),
    ],
)
def test_normalize_school(given, expected):
    assert normalize_school(given) == expected


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("Single", "single"),
        ("DOUBLE", "double"),
        ("  double  ", "double"),
        ("foo", "foo"),  # 無效值原樣回傳，使 SQL 查詢回傳空結果，不拋出錯誤。
    ],
)
def test_normalize_mode_for_db(given, expected):
    assert normalize_mode_for_db(given) == expected


@pytest.mark.parametrize("value", [1e30, 2**31, -(2**31) - 1, "99999999999"])
def test_to_int_rejects_values_outside_db_int_range(value):
    """超出 MariaDB INT 範圍時在這裡擋成 ValueError（400），不要等資料庫回錯變 500。"""
    with pytest.raises(ValueError):
        to_int(value)


def test_to_int_accepts_db_int_bounds():
    assert to_int(2**31 - 1) == 2**31 - 1
    assert to_int(-(2**31)) == -(2**31)
