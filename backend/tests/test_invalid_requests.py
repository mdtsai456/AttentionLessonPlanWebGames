"""送來的值寫不成 JSON 時，欄位驗證照樣回 422，不是 500。

score-outbox.js 把 5xx 當成暫時失敗而一直重送，把 4xx 當成永久拒絕。
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-Infinity", '"\\ud800"'])
def test_validation_error_does_not_echo_the_value(value):
    with TestClient(main.app) as client:
        response = client.post(
            "/api/auth/student/login", content='{"account": %s, "password": "x"}' % value,
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 422
    [error] = response.json()["detail"]
    assert set(error) == {"type", "loc", "msg"}
    assert error["loc"] == ["body", "account"]
