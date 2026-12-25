"""成績開局票：學生開一局時由後端簽發，送成績時驗證（#147，見 ../docs/adr/0008-score-ticket.md）。

票證明「這一局是這位學生在遊戲頁開的」：拿票要這位學生的登入 token，票綁學生、遊戲與
submissionId。別人在同一台電腦埋的待送成績拿不到這位學生的票，從他的真暫存抄來的票
換一局（別的 submissionId）也驗不過。票不保證成績內容沒被改。

雙人局的票另外記下開局時一起登入的搭檔：這一局的 pair_id 用票裡的搭檔算，成績留在電腦、
之後和別人登入才補送時，還是和原本搭檔那一筆配成一對。

格式：v1.<payload>.<sig>
- payload：JSON 的 base64url（不補 =），欄位 g、c、s（年級、個案編號、場域）、game、sid、iat（Unix 秒）；
  雙人局多一個 p（搭檔的 [年級, 個案編號]，和本人同場域）。2026-12-25 以前簽的雙人票沒有 p。
- sig：HMAC-SHA256(金鑰, "v1." + payload) 的 base64url
金鑰在環境變數 SCORE_TICKET_KEY；沒設或太短時後端不啟動（main.lifespan 呼叫 validate_settings）。
換金鑰會讓所有還沒送出的票失效。
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import os
from datetime import datetime, timedelta, timezone
from typing import NamedTuple

from service_key import KEY_MIN_LENGTH

KEY_ENV = "SCORE_TICKET_KEY"
VERSION = "v1"
# 補送常在學生下次來上課時才發生，缺課一兩週也要送得進去。
TTL = timedelta(days=30)
# iat 比伺服器現在晚這麼多以上就不合理（正常只會相等或更早）。
FUTURE_TOLERANCE = timedelta(minutes=5)

MISSING = "缺少成績票"
INVALID = "成績票無效"
MISMATCH = "成績票與這筆成績不符"
EXPIRED = "成績票已過期"


class Ticket(NamedTuple):
    """驗過的票裡後端要用的內容。"""

    # 簽發時間（UTC naive，到秒）。
    issued_at: datetime
    # 開局時一起登入的搭檔（年級、個案編號），和本人同場域。單人局與舊的雙人票是 None。
    partner: tuple[str, str] | None


class TicketError(ValueError):
    """票不能用；訊息是給前端看的原因。"""


class TicketConfigurationError(RuntimeError):
    """SCORE_TICKET_KEY 沒設或太短。"""


def _key() -> bytes:
    key = (os.getenv(KEY_ENV) or "").strip()
    if len(key) < KEY_MIN_LENGTH:
        raise TicketConfigurationError(
            f"{KEY_ENV} 沒設定或少於 {KEY_MIN_LENGTH} 個字元，不能簽發或驗證成績票"
        )
    return key.encode("utf-8")


def validate_settings() -> None:
    """啟動時檢查金鑰；不合格就丟 TicketConfigurationError，讓後端起不來而不是靜默放行。"""
    _key()


def _b64encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(message: str) -> str:
    return _b64encode(hmac.new(_key(), message.encode("ascii"), hashlib.sha256).digest())


def issue(
    *, grade: str, case_id: str, school: str, game: str, submission_id: str, now: datetime,
    partner: tuple[str, str] | None = None,
) -> str:
    """簽一張票。submission_id 要先正規化（games.normalize_submission_id）；now 是有時區的 UTC。

    partner 是雙人局一起登入的搭檔（年級、個案編號）；呼叫端要先確認他是同場域的另一位學生。
    """
    body = {"g": grade, "c": case_id, "s": school, "game": game, "sid": submission_id, "iat": int(now.timestamp())}
    if partner is not None:
        body["p"] = list(partner)
    payload = _b64encode(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    signed = f"{VERSION}.{payload}"
    return f"{signed}.{_sign(signed)}"


def _signed_payload(ticket: str) -> dict:
    parts = ticket.split(".")
    if len(parts) != 3 or parts[0] != VERSION:
        raise TicketError(INVALID)
    version, payload, signature = parts
    try:
        payload.encode("ascii")
        signature.encode("ascii")
    except UnicodeEncodeError as exc:
        raise TicketError(INVALID) from exc
    if not hmac.compare_digest(_sign(f"{version}.{payload}"), signature):
        raise TicketError(INVALID)
    try:
        body = json.loads(_b64decode(payload))
    except (binascii.Error, ValueError) as exc:
        raise TicketError(INVALID) from exc
    if not isinstance(body, dict) or not isinstance(body.get("iat"), int):
        raise TicketError(INVALID)
    return body


def verify(
    ticket: str | None, *, grade: str, case_id: str, school: str, game: str, submission_id: str, now: datetime
) -> Ticket:
    """票能用就回傳簽發時間與票裡的搭檔，不能用丟 TicketError。

    簽發時間是伺服器在開局時的時間，不受裝置時鐘影響（#140 存成 assessment_result.ticket_issued_at）。
    裝置說斷線時開的局用頁面載入時預拿的票（#175），這個時間會早於真正開局，只能當下限。
    submission_id 要先正規化；now 是有時區的 UTC。
    """
    if not ticket:
        raise TicketError(MISSING)
    body = _signed_payload(ticket)
    expected = {"g": grade, "c": case_id, "s": school, "game": game, "sid": submission_id}
    if any(body.get(field) != value for field, value in expected.items()):
        raise TicketError(MISMATCH)
    issued_at = body["iat"]
    current = now.timestamp()
    if issued_at > current + FUTURE_TOLERANCE.total_seconds():
        raise TicketError(INVALID)
    if current > issued_at + TTL.total_seconds():
        raise TicketError(EXPIRED)
    partner = body.get("p")
    if partner is not None and not (
        isinstance(partner, list) and len(partner) == 2 and all(isinstance(part, str) for part in partner)
    ):
        raise TicketError(INVALID)
    # 上面兩項已把 iat 限在 now 前後的合理範圍，轉換不會溢位。
    return Ticket(
        issued_at=datetime.fromtimestamp(issued_at, tz=timezone.utc).replace(tzinfo=None),
        partner=tuple(partner) if partner else None,
    )
