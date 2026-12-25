"""MariaDB 讀取與寫入連線設定的分流測試。"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import db
import main


def test_read_and_write_configs_use_distinct_credentials(monkeypatch):
    monkeypatch.setenv("DB_HOST", "db.example.test")
    monkeypatch.setenv("DB_PORT", "3307")
    monkeypatch.setenv("DB_NAME", "AttentionLessonPlan")
    monkeypatch.setenv("DB_USER", "app_ro")
    monkeypatch.setenv("DB_PASSWORD", "read-secret")
    monkeypatch.setenv("DB_WRITE_USER", "game_writer")
    monkeypatch.setenv("DB_WRITE_PASSWORD", "write-secret")

    read_config = db.get_db_config()
    write_config = db.get_db_config(write=True)

    assert read_config["user"] == "app_ro"
    assert read_config["password"] == "read-secret"
    assert write_config["user"] == "game_writer"
    assert write_config["password"] == "write-secret"
    assert read_config["host"] == write_config["host"] == "db.example.test"
    assert read_config["port"] == write_config["port"] == 3307
    assert read_config["database"] == write_config["database"]
    for config in (read_config, write_config):
        assert config["connect_timeout"] > 0
        assert config["read_timeout"] > 0
        assert config["write_timeout"] > 0


def test_connections_are_encrypted(db):
    """每條連線都加密，並共用同一份 TLS 設定（db.py 的 _TLS）。"""
    from db import get_connection

    ciphers = []
    for write in (False, True):
        with get_connection(write=write) as connection, connection.cursor() as cursor:
            cursor.execute("SHOW SESSION STATUS LIKE 'Ssl_cipher'")
            ciphers.append(cursor.fetchone()["Value"])
    assert all(ciphers)


def test_validate_db_settings_lists_all_missing_credentials_without_values(monkeypatch):
    monkeypatch.delenv("DB_USER", raising=False)
    monkeypatch.setenv("DB_PASSWORD", "   ")
    monkeypatch.setenv("DB_WRITE_USER", "game_writer")
    monkeypatch.delenv("DB_WRITE_PASSWORD", raising=False)

    with pytest.raises(db.DatabaseConfigurationError) as error:
        db.validate_db_settings()

    message = str(error.value)
    assert message == (
        "Missing database environment variables: "
        "DB_USER, DB_PASSWORD, DB_WRITE_PASSWORD"
    )
    assert "game_writer" not in message


def test_admin_config_uses_its_own_credentials(monkeypatch):
    # 名錄與密碼腳本用管理帳號（#234），和網站的讀取、寫入帳號分開。
    monkeypatch.setenv("DB_USER", "app_ro")
    monkeypatch.setenv("DB_PASSWORD", "read-secret")
    monkeypatch.setenv("DB_ADMIN_USER", "roster_admin")
    monkeypatch.setenv("DB_ADMIN_PASSWORD", "admin-secret")

    admin_config = db.get_admin_db_config()

    assert admin_config["user"] == "roster_admin"
    assert admin_config["password"] == "admin-secret"
    assert {key: value for key, value in admin_config.items() if key not in ("user", "password")} == {
        key: value for key, value in db.get_db_config().items() if key not in ("user", "password")
    }


def test_admin_config_requires_its_credentials(monkeypatch):
    monkeypatch.delenv("DB_ADMIN_USER", raising=False)
    monkeypatch.setenv("DB_ADMIN_PASSWORD", " ")

    with pytest.raises(db.DatabaseConfigurationError) as error:
        db.get_admin_db_config()

    assert str(error.value) == (
        "Missing database environment variables: DB_ADMIN_USER, DB_ADMIN_PASSWORD"
    )


def test_website_does_not_need_admin_credentials(monkeypatch):
    # webgames 服務的變數不放管理帳號（#234），網站沒有它也要能啟動。
    for name, value in (("DB_USER", "app_ro"), ("DB_PASSWORD", "read-secret"),
                        ("DB_WRITE_USER", "game_writer"), ("DB_WRITE_PASSWORD", "write-secret")):
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("DB_ADMIN_USER", raising=False)
    monkeypatch.delenv("DB_ADMIN_PASSWORD", raising=False)

    db.validate_db_settings()


def test_connection_contexts_route_and_close_each_account(monkeypatch):
    monkeypatch.setenv("DB_USER", "app_ro")
    monkeypatch.setenv("DB_PASSWORD", "read-secret")
    monkeypatch.setenv("DB_WRITE_USER", "game_writer")
    monkeypatch.setenv("DB_WRITE_PASSWORD", "write-secret")
    monkeypatch.setenv("DB_ADMIN_USER", "roster_admin")
    monkeypatch.setenv("DB_ADMIN_PASSWORD", "admin-secret")
    connections = []
    configs = []

    class FakeConnection:
        def __init__(self):
            self.closed = False

        def close(self):
            self.closed = True

    def connect(**config):
        connection = FakeConnection()
        configs.append(config)
        connections.append(connection)
        return connection

    monkeypatch.setattr(db.pymysql, "connect", connect)

    with db.get_connection():
        pass
    with db.get_connection(write=True):
        pass
    with db.get_admin_connection():
        pass

    assert [config["user"] for config in configs] == ["app_ro", "game_writer", "roster_admin"]
    assert all(connection.closed for connection in connections)


def test_app_startup_fails_before_serving_when_credentials_are_missing(monkeypatch):
    monkeypatch.setenv("DB_USER", "app_ro")
    monkeypatch.setenv("DB_PASSWORD", "read-secret")
    monkeypatch.delenv("DB_WRITE_USER", raising=False)
    monkeypatch.delenv("DB_WRITE_PASSWORD", raising=False)

    with pytest.raises(db.DatabaseConfigurationError) as error:
        with TestClient(main.app):
            pass

    assert str(error.value) == (
        "Missing database environment variables: DB_WRITE_USER, DB_WRITE_PASSWORD"
    )
