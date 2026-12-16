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
