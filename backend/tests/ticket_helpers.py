"""測試用：替成績 payload 附上成績開局票（#147）。用 conftest 設的假金鑰簽。"""

from __future__ import annotations

import copy
from datetime import datetime, timezone

import games
import score_ticket


def with_ticket(
    payload: dict, issued_at: datetime | None = None, partner: tuple[str, str] | None = None
) -> dict:
    """回傳附上 ticket 的複本：用 payload 的學生身分、lessonId 的遊戲與 submissionId 簽，簽發時間是 issued_at（沒給就是現在）。

    partner 是簽進票裡的搭檔（年級、個案編號）；沒給就是沒有搭檔的票（單人局，或 2026-12-25 以前簽的雙人票）。

    欄位缺少或格式錯（測的是那些錯誤）時回傳不加票的複本，讓原本的檢查照樣回它的錯誤。
    """
    body = copy.deepcopy(payload)
    try:
        data = body["data"]
        body["ticket"] = score_ticket.issue(
            grade=data["grade"].strip(),
            case_id=data["caseId"].strip(),
            school=data["school"].strip(),
            game=games.parse_game_name(body["lessonId"]),
            submission_id=games.normalize_submission_id(data["submissionId"]),
            now=issued_at or datetime.now(timezone.utc),
            partner=partner,
        )
    except (KeyError, TypeError, AttributeError, ValueError):
        pass
    return body
