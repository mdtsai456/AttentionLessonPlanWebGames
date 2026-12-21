"""每個回應（API、靜態頁、轉址）都要帶基本安全標頭，包含 csp.json 的 Content-Security-Policy（#236）。"""

from __future__ import annotations

import json
import logging
import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import csp
import main


def directives(header: str) -> dict[str, list[str]]:
    """把 CSP 標頭拆成 {指令: [來源…]}。"""
    parsed = {}
    for rule in header.split(";"):
        name, *sources = rule.split()
        assert name not in parsed, f"{name} 出現兩次"
        parsed[name] = sources
    return parsed


@pytest.mark.parametrize(
    "path", ["/health", "/api/auth/me", "/app/Home/index.html", "/app/DAT/single.html", "/"]
)
def test_security_headers_on_every_response(path):
    with TestClient(main.app) as client:
        response = client.get(path, follow_redirects=False)
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Content-Security-Policy"] == csp.build(os.getenv("ASSET_API_BASE"))
    assert response.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert response.headers["Strict-Transport-Security"] == "max-age=31536000"


def test_csp_is_the_policy_file_with_the_asset_platform_filled_in():
    """標頭就是 csp.json：瀏覽器測試的假後端讀同一份，兩邊不會各寫一份。"""
    policy = json.loads(csp.POLICY_FILE.read_text(encoding="utf-8"))
    expected = {
        name: [("https://assets.test" if source == csp.ASSET_PLACEHOLDER else source) for source in sources]
        for name, sources in policy.items()
    }
    assert directives(csp.build("https://assets.test/")) == expected
    assert expected["img-src"] == ["'self'", "data:", "https://assets.test"]


def test_csp_never_runs_inline_or_eval_scripts():
    """防的是偷 token 的 XSS：只執行本站的 .js 檔，fetch 只打本站。"""
    parsed = directives(csp.build("https://assets.test"))
    assert parsed["script-src"] == ["'self'"]
    assert parsed["default-src"] == ["'self'"]
    assert parsed["connect-src"] == ["'self'"]
    assert parsed["object-src"] == ["'none'"]
    assert parsed["frame-ancestors"] == ["'none'"]


@pytest.mark.parametrize(
    ("base", "origin"),
    [
        ("https://assets.test", "https://assets.test"),
        ("https://Assets.Test/", "https://assets.test"),
        ("  https://assets.test/api/  ", "https://assets.test"),
        ("https://assets.test:8443", "https://assets.test:8443"),
        ("https://user:secret@assets.test", "https://assets.test"),
        ("http://127.0.0.1:5002", "http://127.0.0.1:5002"),
    ],
)
def test_csp_img_src_has_only_the_asset_platform_origin(base, origin):
    assert directives(csp.build(base))["img-src"] == ["'self'", "data:", origin]


@pytest.mark.parametrize(
    "base",
    [None, "", "   ", "assets.test", "ftp://assets.test", "https://", "https://assets.test;script-src *",
     "https://bad host", "https://assets.test,evil.test", "http://[::1", "https://assets.test:99999"],
)
def test_csp_without_a_usable_asset_base_allows_only_own_and_data_images(base, caplog):
    """沒設時後端也不回素材網址；格式不對時不能讓它變成別的規則（分號、逗號、空白）。"""
    with caplog.at_level(logging.WARNING, logger=csp.logger.name):
        header = csp.build(base)
    parsed = directives(header)
    assert parsed["img-src"] == ["'self'", "data:"]
    assert csp.ASSET_PLACEHOLDER not in header
    assert parsed["script-src"] == ["'self'"]
    if (base or "").strip():
        assert "ASSET_API_BASE" in caplog.text


def test_docs_pages_get_only_frame_ancestors_when_docs_are_on(monkeypatch):
    """API_DOCS=1 的文件頁從 CDN 載入、有行內 script；只在本機打開，不套本站的 CSP。"""
    monkeypatch.setenv("API_DOCS", "1")
    assert main._docs_pages(FastAPI(**main._docs_urls())) == {"/docs", "/redoc", "/docs/oauth2-redirect"}
    monkeypatch.delenv("API_DOCS")
    assert main._docs_pages(FastAPI(**main._docs_urls())) == frozenset()


def test_docs_page_header_is_relaxed_and_others_are_not(monkeypatch):
    monkeypatch.setattr(main, "_DOCS_PAGES", frozenset({"/health"}))
    with TestClient(main.app) as client:
        docs = client.get("/health")
        page = client.get("/app/Home/index.html")
    assert docs.headers["Content-Security-Policy"] == "frame-ancestors 'none'"
    assert page.headers["Content-Security-Policy"] == main._SECURITY_HEADERS["Content-Security-Policy"]


def test_production_has_no_docs_pages():
    """預設（正式站）文件關著：每一頁都帶完整的 CSP。"""
    if (os.getenv("API_DOCS") or "").strip() != "1":
        assert main._DOCS_PAGES == frozenset()


def test_directory_redirect_stays_on_https_behind_proxy():
    """Railway 用 HTTPS 收件、HTTP 轉進來：補斜線的轉址要留在 https，不能多一趟 http。"""
    with TestClient(main.app) as client:
        response = client.get(
            "/app/Home", headers={"X-Forwarded-Proto": "https"}, follow_redirects=False
        )
    assert response.status_code in (307, 308)
    assert response.headers["location"].startswith("https://")
    assert response.headers["location"].endswith("/app/Home/")


def test_forwarded_proto_last_value_wins_and_junk_is_ignored():
    with TestClient(main.app) as client:
        appended = client.get(
            "/app/Home", headers={"X-Forwarded-Proto": "http, https"}, follow_redirects=False
        )
        junk = client.get(
            "/app/Home", headers={"X-Forwarded-Proto": "gopher"}, follow_redirects=False
        )
        plain = client.get("/app/Home", follow_redirects=False)
    assert appended.headers["location"].startswith("https://")
    assert junk.headers["location"].startswith("http://")
    assert plain.headers["location"].startswith("http://")


def test_forwarded_proto_does_not_change_client_address():
    """只採用協定；來源位址照舊是連線位址（routers/analysis.py 的稽核紀錄靠這個）。"""
    seen = {}

    async def record(scope, receive, send):
        seen["scheme"], seen["client"] = scope["scheme"], scope["client"][0]
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    # 不用 with：這個測試用的 app 不處理 lifespan。
    TestClient(main.ForwardedProtoMiddleware(record)).get(
        "/", headers={"X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.7"}
    )
    assert seen == {"scheme": "https", "client": "testclient"}
