"""MariaDB 連線設定，參數由 .env 讀取。"""

import os
from contextlib import contextmanager

import pymysql
from dotenv import load_dotenv

load_dotenv()


class DatabaseConfigurationError(RuntimeError):
    """必要的資料庫環境變數未設定。"""


DB_CREDENTIAL_VARIABLES = (
    "DB_USER",
    "DB_PASSWORD",
    "DB_WRITE_USER",
    "DB_WRITE_PASSWORD",
)


def _missing_variables(names: tuple[str, ...]) -> list[str]:
    return [name for name in names if not (os.getenv(name) or "").strip()]


def _raise_for_missing_variables(missing: list[str]) -> None:
    if missing:
        raise DatabaseConfigurationError(
            f"Missing database environment variables: {', '.join(missing)}"
        )


def validate_db_settings() -> None:
    _raise_for_missing_variables(_missing_variables(DB_CREDENTIAL_VARIABLES))


def get_db_config(*, write: bool = False) -> dict:
    """連線設定。write=True 用寫入帳號 DB_WRITE_USER，否則用讀取帳號 DB_USER（ADR 0001）。"""
    user_variable, password_variable = (
        ("DB_WRITE_USER", "DB_WRITE_PASSWORD") if write else ("DB_USER", "DB_PASSWORD")
    )
    _raise_for_missing_variables(_missing_variables((user_variable, password_variable)))
    return {
        "host": os.getenv("DB_HOST", "127.0.0.1"),
        "port": int(os.getenv("DB_PORT", "3306")),
        "user": os.environ[user_variable],
        "password": os.environ[password_variable],
        "database": os.getenv("DB_NAME", "AttentionLessonPlan"),
        "charset": "utf8mb4",
        "cursorclass": pymysql.cursors.DictCursor,
        # 資料庫沒回應時不要無限期佔住處理請求的執行緒。
        "connect_timeout": 10,
        "read_timeout": 30,
        "write_timeout": 30,
    }


@contextmanager
def get_connection(*, write: bool = False):
    """開一條連線，離開時關閉；沒有 commit 的交易在關閉時由資料庫撤銷。帳號同 get_db_config。"""
    connection = pymysql.connect(**get_db_config(write=write))
    try:
        yield connection
    finally:
        connection.close()
