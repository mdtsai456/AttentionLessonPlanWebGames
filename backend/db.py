"""MariaDB 連線設定，參數由 .env 讀取。"""

import os
import ssl
from contextlib import contextmanager

import pymysql
from dotenv import load_dotenv

load_dotenv()


# 所有連線共用一份 TLS 設定：不給的話，PyMySQL 每次連線都重建一份、重讀系統的憑證，本機量測驗證登入（/api/auth/me）有四成的時間花在這裡。
# 只加密、不驗證憑證，和 PyMySQL 的預設相同：MariaDB 用自己產生的憑證。
# 給了這個之後加密是必要的，資料庫沒開 TLS 會連不上（MariaDB 11.4 起預設開著）。
_TLS = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
_TLS.check_hostname = False
_TLS.verify_mode = ssl.CERT_NONE


class DatabaseConfigurationError(RuntimeError):
    """必要的資料庫環境變數未設定。"""


DB_CREDENTIAL_VARIABLES = (
    "DB_USER",
    "DB_PASSWORD",
    "DB_WRITE_USER",
    "DB_WRITE_PASSWORD",
)


def _require_variables(*names: str) -> None:
    missing = [name for name in names if not (os.getenv(name) or "").strip()]
    if missing:
        raise DatabaseConfigurationError(
            f"Missing database environment variables: {', '.join(missing)}"
        )


def validate_db_settings() -> None:
    _require_variables(*DB_CREDENTIAL_VARIABLES)


def get_db_config(*, write: bool = False) -> dict:
    """連線設定。write=True 用寫入帳號 DB_WRITE_USER，否則用讀取帳號 DB_USER（ADR 0001）。"""
    if write:
        return _config("DB_WRITE_USER", "DB_WRITE_PASSWORD")
    return _config("DB_USER", "DB_PASSWORD")


def get_admin_db_config() -> dict:
    """管理帳號 DB_ADMIN_USER 的連線設定，只給 import_roster.py、manage_passwords.py（#234）。

    網站不用它，也不檢查這兩個變數：部署的 webgames 服務不設，寫入帳號外洩時改不了帳號與密碼。
    """
    return _config("DB_ADMIN_USER", "DB_ADMIN_PASSWORD")


def _config(user_variable: str, password_variable: str) -> dict:
    _require_variables(user_variable, password_variable)
    return {
        "host": os.getenv("DB_HOST", "127.0.0.1"),
        "port": int(os.getenv("DB_PORT", "3306")),
        "user": os.environ[user_variable],
        "password": os.environ[password_variable],
        "database": os.getenv("DB_NAME", "AttentionLessonPlan"),
        "charset": "utf8mb4",
        "ssl": _TLS,
        "cursorclass": pymysql.cursors.DictCursor,
        # 資料庫沒回應時不要無限期佔住處理請求的執行緒。
        "connect_timeout": 10,
        "read_timeout": 30,
        "write_timeout": 30,
    }


@contextmanager
def get_connection(*, write: bool = False):
    """開一條連線，離開時關閉；沒有 commit 的交易在關閉時由資料庫撤銷。帳號同 get_db_config。"""
    with _connect(get_db_config(write=write)) as connection:
        yield connection


@contextmanager
def get_admin_connection():
    """同 get_connection，用管理帳號（get_admin_db_config）。"""
    with _connect(get_admin_db_config()) as connection:
        yield connection


@contextmanager
def _connect(config: dict):
    connection = pymysql.connect(**config)
    try:
        yield connection
    finally:
        connection.close()
