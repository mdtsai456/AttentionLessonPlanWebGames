"""互動式文件（/docs、/redoc、/openapi.json）預設關閉，API_DOCS=1 才開。不存取資料庫。"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import main

DOC_PATHS = ["/docs", "/redoc", "/openapi.json"]


@pytest.mark.parametrize("value", [None, "", "0", "true", " "])
def test_docs_are_off_unless_api_docs_is_1(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("API_DOCS", raising=False)
    else:
        monkeypatch.setenv("API_DOCS", value)

    client = TestClient(FastAPI(**main._docs_urls()))

    assert [client.get(path).status_code for path in DOC_PATHS] == [404, 404, 404]


def test_docs_are_on_when_api_docs_is_1(monkeypatch):
    monkeypatch.setenv("API_DOCS", " 1 ")

    client = TestClient(FastAPI(**main._docs_urls()))

    assert [client.get(path).status_code for path in DOC_PATHS] == [200, 200, 200]


def test_root_does_not_point_to_docs():
    assert "docs" not in TestClient(main.app).get("/").json()
