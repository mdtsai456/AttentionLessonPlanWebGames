"""命令列腳本選資料庫的規則，不存取資料庫。

seed.py 會刪資料，只能用在名稱以 _test 結尾的資料庫，也不接受 --prod（#197）。
"""

from __future__ import annotations

import pytest

import cli_db
import seed


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("TEST_DB_NAME", "AttentionLessonPlan_test")
    monkeypatch.setenv("DB_NAME", "AttentionLessonPlan")
    return monkeypatch


def test_defaults_to_test_database_and_points_db_name_at_it(env):
    assert cli_db.select_database([], allow_prod=True) == "AttentionLessonPlan_test"
    assert cli_db.os.environ["DB_NAME"] == "AttentionLessonPlan_test"


@pytest.mark.parametrize("name", ["AttentionLessonPlan", "test_AttentionLessonPlan"])
def test_refuses_test_db_name_not_ending_in_test(env, name):
    env.setenv("TEST_DB_NAME", name)
    with pytest.raises(SystemExit, match="拒絕在非測試資料庫上執行"):
        cli_db.select_database([], allow_prod=True)


def test_refuses_when_test_db_name_missing(env):
    env.delenv("TEST_DB_NAME")
    with pytest.raises(SystemExit, match="TEST_DB_NAME"):
        cli_db.select_database([], allow_prod=True)


def test_prod_uses_db_name_only_where_allowed(env):
    assert cli_db.select_database(["--prod"], allow_prod=True) == "AttentionLessonPlan"
    with pytest.raises(SystemExit, match="--prod"):
        cli_db.select_database(["--prod"], allow_prod=False)


def _forbid_connecting(monkeypatch):
    import db

    def connect():
        raise AssertionError("不該連資料庫")

    monkeypatch.setattr(db, "get_connection", connect)


@pytest.mark.parametrize("flags", [[], ["--scores-only"]])
def test_seed_refuses_database_not_ending_in_test(env, flags):
    _forbid_connecting(env)
    env.setenv("TEST_DB_NAME", "AttentionLessonPlan")
    env.setattr(seed.sys, "argv", ["seed.py", *flags])

    with pytest.raises(SystemExit, match="拒絕在非測試資料庫上執行"):
        seed.main()


@pytest.mark.parametrize("flags", [["--prod"], ["--prod", "--scores-only"]])
def test_seed_refuses_prod_flag(env, flags):
    _forbid_connecting(env)
    env.setattr(seed.sys, "argv", ["seed.py", *flags])

    with pytest.raises(SystemExit, match="--prod"):
        seed.main()
