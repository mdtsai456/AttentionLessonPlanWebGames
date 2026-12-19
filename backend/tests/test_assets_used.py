"""成績帶的素材紀錄（data.assets）驗證後轉成 assets_used 欄位的 JSON 字串（#154）。

格式不對一律存 NULL，成績照收：這個欄位只是分析用的附註，不能害學生的成績被退回。
"""

from __future__ import annotations

import json
import logging

import pytest

from assets_used import normalize_assets_used


def test_valid_dat_assets_become_compact_json():
    raw = {"shown": ["貓.png", "builtin:dog.png"], "fallback": None}

    assert normalize_assets_used("DAT", raw) == '{"shown":["貓.png","builtin:dog.png"],"fallback":null}'


def test_failed_list_is_kept_when_not_empty():
    raw = {"shown": ["builtin:箭頭00.png"], "fallback": "image-failed", "failed": ["a.png"]}

    assert json.loads(normalize_assets_used("EFT", raw)) == raw


def test_empty_failed_list_is_left_out():
    stored = normalize_assets_used("EFT", {"shown": [], "fallback": None, "failed": []})

    assert json.loads(stored) == {"shown": [], "fallback": None}


@pytest.mark.parametrize("fallback", [None, "asset-timeout", "asset-unavailable", "image-failed"])
def test_every_allowed_fallback_is_kept(fallback):
    stored = normalize_assets_used("DAT", {"shown": ["builtin:rabbit.png"], "fallback": fallback})

    assert json.loads(stored)["fallback"] == fallback


def test_names_are_trimmed():
    stored = normalize_assets_used("DAT", {"shown": ["  貓.png "], "fallback": None})

    assert json.loads(stored)["shown"] == ["貓.png"]


def test_fifty_names_of_255_chars_are_accepted():
    names = [f"{i:02d}" + "x" * 253 for i in range(50)]

    assert json.loads(normalize_assets_used("DAT", {"shown": names, "fallback": None}))["shown"] == names


def test_name_with_half_an_emoji_is_stored_as_null(caplog):
    # 前端截斷檔名時切到 emoji 中間會送出半個字（lone surrogate）。資料庫連線編不出 UTF-8，
    # 寫入時丟 UnicodeEncodeError，整筆成績被退回 400。這種紀錄要存 NULL，成績照收。
    raw = json.loads('{"shown": ["a\\ud83d"], "fallback": null}')

    with caplog.at_level(logging.WARNING, logger="assets_used"):
        assert normalize_assets_used("DAT", raw) is None
    assert "assets" in caplog.text


def test_record_larger_than_the_text_column_is_stored_as_null(caplog):
    # text 欄位最多 65,535 bytes。中文檔名 50 + 50 個、每個 255 字會超過，MariaDB 拒絕寫入（500），
    # 成績會一直重送。這種紀錄要存 NULL，成績照收。
    names = [f"{i:05d}" + "貓" * 250 for i in range(50)]
    raw = {"shown": names, "fallback": "image-failed", "failed": names}

    with caplog.at_level(logging.WARNING, logger="assets_used"):
        assert normalize_assets_used("EFT", raw) is None
    assert "assets" in caplog.text


@pytest.mark.parametrize(
    "raw",
    [
        "not-a-dict",
        ["a.png"],
        {"fallback": None},
        {"shown": "a.png", "fallback": None},
        {"shown": ["a.png"] * 51, "fallback": None},
        {"shown": ["x" * 256], "fallback": None},
        {"shown": ["  "], "fallback": None},
        {"shown": [42], "fallback": None},
        {"shown": [None], "fallback": None},
        {"shown": [], "fallback": "boom"},
        {"shown": [], "fallback": 1},
        {"shown": [], "fallback": None, "failed": "a.png"},
        {"shown": [], "fallback": None, "failed": ["a.png"] * 51},
        {"shown": [], "fallback": None, "failed": [""]},
    ],
)
def test_invalid_assets_are_stored_as_null_and_logged(raw, caplog):
    with caplog.at_level(logging.WARNING, logger="assets_used"):
        assert normalize_assets_used("DAT", raw) is None

    assert "assets" in caplog.text


def test_missing_fallback_key_counts_as_null():
    """fallback 少了跟寫 null 一樣：前端的快照一定會帶，少了也不值得把整筆丟掉。"""
    assert json.loads(normalize_assets_used("DAT", {"shown": ["a.png"]})) == {"shown": ["a.png"], "fallback": None}


def test_missing_assets_gives_null_without_a_warning(caplog):
    """舊前端、暫存中的舊成績都沒有 assets，這是正常情況，不記 warning。"""
    with caplog.at_level(logging.WARNING, logger="assets_used"):
        assert normalize_assets_used("DAT", None) is None

    assert caplog.text == ""


def test_other_games_never_store_assets():
    assert normalize_assets_used("DCCS", {"shown": ["a.png"], "fallback": None}) is None
