"""成績開局票的簽發與驗證（#147）。純函式，不碰資料庫。"""

from __future__ import annotations

import base64
import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import main
import score_ticket
from score_ticket import TicketConfigurationError, TicketError

KEY = "unit-test-score-ticket-key-0123456789abcdef"
NOW = datetime(2026, 12, 19, 8, 0, 0, tzinfo=timezone.utc)
SID = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
OWNER = {"grade": "G1", "case_id": "S03", "school": "測試場域"}


@pytest.fixture(autouse=True)
def ticket_key(monkeypatch):
    monkeypatch.setenv("SCORE_TICKET_KEY", KEY)


def issue(now=NOW, **overrides):
    fields = {**OWNER, "game": "EFT", "submission_id": SID, **overrides}
    return score_ticket.issue(now=now, **fields)


def verify(ticket, now=NOW, **overrides):
    fields = {**OWNER, "game": "EFT", "submission_id": SID, **overrides}
    return score_ticket.verify(ticket, now=now, **fields)


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def decode(part: str) -> dict:
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def test_issued_ticket_verifies():
    ticket = issue()
    verify(ticket)
    assert ticket.startswith("v1.")
    assert ticket.count(".") == 2
    assert "=" not in ticket


def test_payload_fields():
    _, payload, _ = issue().split(".")
    assert decode(payload) == {
        "g": "G1", "c": "S03", "s": "測試場域", "game": "EFT", "sid": SID,
        "iat": int(NOW.timestamp()),
    }


def test_verify_returns_issue_time_and_no_partner_for_a_single_ticket():
    assert verify(issue()) == (NOW.replace(tzinfo=None), None)


def test_double_ticket_carries_the_partner():
    """雙人局的票記下開局時的搭檔；驗票時拿得回來，pair_id 用他算。"""
    ticket = issue(partner=("G2", "S04"))
    assert decode(ticket.split(".")[1])["p"] == ["G2", "S04"]
    assert verify(ticket).partner == ("G2", "S04")


def test_partner_cannot_be_swapped_without_breaking_the_signature():
    version, payload, signature = issue(partner=("G2", "S04")).split(".")
    forged = b64(json.dumps({**decode(payload), "p": ["G3", "S06"]}, ensure_ascii=False).encode())
    with pytest.raises(TicketError, match="成績票無效"):
        verify(f"{version}.{forged}.{signature}")


def test_tampered_payload_rejected():
    version, _, signature = issue().split(".")
    forged = b64(json.dumps({
        "g": "G1", "c": "S99", "s": "測試場域", "game": "EFT", "sid": SID, "iat": int(NOW.timestamp()),
    }).encode())
    with pytest.raises(TicketError, match="成績票無效"):
        verify(f"{version}.{forged}.{signature}", case_id="S99")


def test_tampered_signature_rejected():
    version, payload, signature = issue().split(".")
    flipped = ("A" if signature[0] != "A" else "B") + signature[1:]
    with pytest.raises(TicketError, match="成績票無效"):
        verify(f"{version}.{payload}.{flipped}")


def test_other_key_rejected(monkeypatch):
    ticket = issue()
    monkeypatch.setenv("SCORE_TICKET_KEY", "another-score-ticket-key-0123456789abcdef")
    with pytest.raises(TicketError, match="成績票無效"):
        verify(ticket)


def test_wrong_version_rejected():
    _, payload, signature = issue().split(".")
    with pytest.raises(TicketError, match="成績票無效"):
        verify(f"v2.{payload}.{signature}")


@pytest.mark.parametrize("ticket", ["v1", "v1.a", "v1.!!.!!", f"v1.{b64(b'not json')}.abc", "v1.a.b.c"])
def test_malformed_rejected(ticket):
    with pytest.raises(TicketError, match="成績票無效"):
        verify(ticket)


def test_signed_non_object_payload_rejected():
    """簽章正確、但內容不是物件（攻擊者拿不到金鑰，這裡確認解析不會出錯）。"""
    import hashlib
    import hmac

    payload = b64(b"[1, 2, 3]")
    signature = b64(hmac.new(KEY.encode(), f"v1.{payload}".encode(), hashlib.sha256).digest())
    with pytest.raises(TicketError, match="成績票無效"):
        verify(f"v1.{payload}.{signature}")


@pytest.mark.parametrize("ticket", [None, ""])
def test_missing_ticket_rejected(ticket):
    with pytest.raises(TicketError, match="缺少成績票"):
        verify(ticket)


@pytest.mark.parametrize("field, value", [
    ("grade", "G2"),
    ("case_id", "S04"),
    ("school", "其他場域"),
    ("game", "DAT"),
    ("submission_id", "8c9e6679-7425-40de-944b-e07fc1f90ae7"),
])
def test_mismatch_rejected(field, value):
    ticket = issue()
    with pytest.raises(TicketError, match="成績票與這筆成績不符"):
        verify(ticket, **{field: value})


def test_expired():
    ticket = issue()
    verify(ticket, now=NOW + timedelta(days=30) - timedelta(seconds=1))
    with pytest.raises(TicketError, match="成績票已過期"):
        verify(ticket, now=NOW + timedelta(days=30) + timedelta(seconds=1))


def test_future_iat_rejected():
    verify(issue(now=NOW + timedelta(minutes=4)))
    with pytest.raises(TicketError, match="成績票無效"):
        verify(issue(now=NOW + timedelta(minutes=6)))


@pytest.mark.parametrize("value", [None, "x" * 31, " " * 40])
def test_validate_settings_rejects_missing_or_short_key(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("SCORE_TICKET_KEY", raising=False)
    else:
        monkeypatch.setenv("SCORE_TICKET_KEY", value)
    with pytest.raises(TicketConfigurationError):
        score_ticket.validate_settings()


def test_validate_settings_accepts_32_characters(monkeypatch):
    monkeypatch.setenv("SCORE_TICKET_KEY", "x" * 32)
    score_ticket.validate_settings()


def test_key_whitespace_stripped(monkeypatch):
    monkeypatch.setenv("SCORE_TICKET_KEY", f"  {KEY}\n")
    ticket = issue()
    monkeypatch.setenv("SCORE_TICKET_KEY", KEY)
    verify(ticket)


def test_app_refuses_to_start_without_key(monkeypatch):
    monkeypatch.delenv("SCORE_TICKET_KEY", raising=False)
    for name in ("DB_USER", "DB_PASSWORD", "DB_WRITE_USER", "DB_WRITE_PASSWORD"):
        monkeypatch.setenv(name, "unused")
    with pytest.raises(TicketConfigurationError):
        with TestClient(main.app):
            pass
