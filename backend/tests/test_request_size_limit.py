"""請求大小上限（issue #148）：uvicorn 和 Starlette 都不限制，很大的 POST 會整個收進記憶體。"""

from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

import main
import queries

LIMIT = main.MAX_REQUEST_BODY_BYTES


def test_limit_is_64_kib():
    # 成績本文約 1 KB。score-outbox.js 把 413 當成永久拒絕，所以上限要遠大於正常的成績。
    assert LIMIT == 64 * 1024


def test_oversized_login_is_413_before_any_lookup(monkeypatch):
    fetched = []
    monkeypatch.setattr(queries, "fetch_student_by_account", lambda a: fetched.append(a))
    body = '{"account": "S001", "password": "' + "x" * LIMIT + '"}'

    with TestClient(main.app) as client:
        response = client.post(
            "/api/auth/student/login", content=body,
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 413
    assert response.json() == {"detail": "請求內容太大"}
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert fetched == []


def test_body_at_the_limit_still_reaches_the_endpoint(monkeypatch):
    fetched = []
    monkeypatch.setattr(queries, "fetch_student_by_account", lambda a: fetched.append(a))
    prefix, suffix = '{"account": "S001", "password": "pw", "pad": "', '"}'
    body = prefix + "x" * (LIMIT - len(prefix) - len(suffix)) + suffix
    assert len(body.encode()) == LIMIT

    with TestClient(main.app) as client:
        response = client.post(
            "/api/auth/student/login", content=body,
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 401
    assert fetched == ["S001"]


async def _run(middleware, headers, chunks):
    """直接用 ASGI 呼叫，模擬沒有 Content-Length、分段送來的本文（TestClient 一律一次送完）。"""
    messages = [
        {"type": "http.request", "body": chunk, "more_body": i < len(chunks) - 1}
        for i, chunk in enumerate(chunks)
    ]
    received = []
    sent = []

    async def receive():
        received.append(True)
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/x", "headers": headers}
    await middleware(scope, receive, send)
    return sent, received


def _echo_app():
    seen = {}

    async def app(scope, receive, send):
        body = b""
        while True:
            message = await receive()
            body += message.get("body", b"")
            if not message.get("more_body"):
                break
        seen["body"] = body
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    return app, seen


def test_chunked_body_over_the_limit_is_413_without_calling_the_app():
    app, seen = _echo_app()
    middleware = main.RequestSizeLimitMiddleware(app, max_bytes=10)

    sent, _ = asyncio.run(_run(middleware, [], [b"123456", b"789012"]))

    assert sent[0]["status"] == 413
    assert seen == {}


def test_chunked_body_within_the_limit_reaches_the_app_unchanged():
    app, seen = _echo_app()
    middleware = main.RequestSizeLimitMiddleware(app, max_bytes=10)

    sent, _ = asyncio.run(_run(middleware, [], [b"12345", b"67890"]))

    assert sent[0]["status"] == 200
    assert seen["body"] == b"1234567890"


@pytest.mark.parametrize("declared", [b"11", b"not-a-number"])
def test_declared_length_over_the_limit_is_413_without_reading_the_body(declared):
    app, seen = _echo_app()
    middleware = main.RequestSizeLimitMiddleware(app, max_bytes=10)

    sent, received = asyncio.run(
        _run(middleware, [(b"content-length", declared)], [b"x" * 11])
    )

    assert sent[0]["status"] == 413
    assert received == []
    assert seen == {}


def test_get_requests_pass_through():
    with TestClient(main.app) as client:
        assert client.get("/", follow_redirects=False).status_code == 307
