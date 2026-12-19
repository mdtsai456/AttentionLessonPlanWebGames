"""每個回應（API、靜態頁、轉址）都要帶基本安全標頭。"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main


@pytest.mark.parametrize(
    "path", ["/health", "/api/auth/me", "/app/Home/index.html", "/app/"]
)
def test_security_headers_on_every_response(path):
    with TestClient(main.app) as client:
        response = client.get(path, follow_redirects=False)
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Content-Security-Policy"] == "frame-ancestors 'none'"
    assert response.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert response.headers["Strict-Transport-Security"] == "max-age=31536000"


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
