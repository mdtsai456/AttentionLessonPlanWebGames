"""測試用：替成績 payload 附上成績開局票（#147）。用 conftest 設的假金鑰簽。"""

from __future__ import annotations

import copy
from datetime import datetime, timezone

import score_ticket
from routers import sessions


def with_ticket(payload: dict) -> dict:
    """回傳附上 ticket 的複本：用 payload 的學生身分、lessonId 的遊戲與 submissionId、現在時間簽。

    欄位缺少或格式錯（測的是那些錯誤）時回傳不加票的複本，讓原本的檢查照樣回它的錯誤。
    """
    body = copy.deepcopy(payload)
    try:
        data = body["data"]
        body["ticket"] = score_ticket.issue(
            grade=data["grade"].strip(),
            case_id=data["caseId"].strip(),
            school=data["school"].strip(),
            game=sessions.parse_game_name(body["lessonId"]),
            submission_id=sessions.normalize_submission_id(data["submissionId"]),
            now=datetime.now(timezone.utc),
        )
    except (KeyError, TypeError, AttributeError, ValueError):
        pass
    return body
