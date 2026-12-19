"""被後端退回的成績（#139）：學生那台電腦回報「誰、哪一款、為什麼」，老師平台列出來。

被退回的成績（POST /api/sessions 回 400、409、422 等重試也不會成功的 4xx）只留在那台電腦的
localStorage（shared/score-outbox.js、賽道攔截的 client.js）。學生沒說、老師沒走過去看，就沒有人知道。
所以那台電腦在這位學生登入時回報一次，老師在自己的平台就看得到，處理完標記已處理。

這裡只存回報，不存成績內容：要補登成績仍要在那台電腦的選遊戲頁下載 JSON。

- POST /api/sessions/rejections（學生）：回報自己的被退回成績。身分只取 token，不看回報內容裡的身分。
  回報的就是被拒的那筆資料，格式可能正是被拒的原因，所以各欄位寬鬆處理：認不得的存 NULL，不回 422。
  同一位學生、同一款遊戲、同一個 submissionId 只留一列。
- GET /api/me/rejected-scores（老師）：自己場域還沒處理的回報，新到舊。
- POST /api/me/rejected-scores/{id}/resolve（老師）：標記已處理。別的場域的一律 404。
"""

from __future__ import annotations

import logging
import re
import sys
from datetime import datetime, timezone
from typing import Any

import pymysql
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

import queries
import writes
from converters import (
    INT_MAX,
    INT_MIN,
    format_datetime,
    format_optional_datetime,
    normalize_game_type_for_db,
    normalize_game_type_from_db,
)
from errors import db_error
from models import (
    RejectedScoreItem,
    RejectedScoreListResponse,
    RejectedScoreReportResponse,
    ResolveRejectedScoreResponse,
)
from routers.identity import Identity, require_student, require_teacher
from routers.sessions import (
    KNOWN_GAME_NAMES,
    InvalidTimestampError,
    ms_to_datetime,
    normalize_submission_id,
    parse_game_name,
)

router = APIRouter(tags=["rejected-scores"])

# 一位學生最多留這麼多筆沒處理的回報，超過的不存（回 recorded=false）。正常一位學生只會有幾筆；
# 這個上限擋的是用自己的 token 換 submissionId 灌資料。
MAX_OPEN_PER_STUDENT = 50
# 老師平台一次列出的上限，總數另外回。
MAX_LISTED = 200
REASON_MAX_LENGTH = 255
GAME_TYPE_MAX_LENGTH = 20

# 誰處理了哪一筆要留得下來：root logger 預設只輸出 WARNING 以上，所以自己帶 handler 與 INFO 等級。
rejection_log = logging.getLogger("rejected_scores")
rejection_log.setLevel(logging.INFO)
if not rejection_log.handlers:
    _handler = logging.StreamHandler(sys.stderr)
    _handler.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
    rejection_log.addHandler(_handler)


class RejectedScoreReport(BaseModel):
    """被退回的那筆成績的摘要。欄位都可省略、型別不拘：格式不對的就存 NULL。"""

    model_config = ConfigDict(extra="ignore")

    lessonId: Any = None
    submissionId: Any = None
    mode: Any = None
    currentDay: Any = None
    stage: Any = None
    endTime: Any = None
    status: Any = None
    reason: Any = None


_INT_TEXT = re.compile(r"-?[0-9]+")


def _int_in(value: Any, low: int, high: int) -> int | None:
    """整數（或整數字串）且在 [low, high] 內就回傳，否則 None。布林不算。"""
    if isinstance(value, bool):
        return None
    # 只認 ASCII 數字：str.isdigit() 也認「²」等字元，int() 會丟例外變成 500。
    if isinstance(value, str) and _INT_TEXT.fullmatch(value.strip()):
        value = int(value.strip())
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, int) and low <= value <= high:
        return value
    return None


def _game_type(lesson_id: Any) -> str:
    """lessonId 的遊戲，存法同 assessment_result.game_type。認不得的照原字串截短，老師看得到原樣。"""
    if not isinstance(lesson_id, str) or not lesson_id.strip():
        return "未知"
    game = parse_game_name(lesson_id)
    if game in KNOWN_GAME_NAMES:
        return normalize_game_type_for_db(game) or game
    return game[:GAME_TYPE_MAX_LENGTH]


def _submission_id(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return normalize_submission_id(value)
    except ValueError:
        return None


def _played_at(value: Any) -> datetime | None:
    millis = _int_in(value, INT_MIN * 10**6, INT_MAX * 10**6)
    if millis is None:
        return None
    try:
        return ms_to_datetime(millis)
    except InvalidTimestampError:
        return None


def _reason(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    # 換行、tab 等控制字元換成空白：原因會顯示在老師平台，也會進日誌。
    cleaned = "".join(ch if ch.isprintable() else " " for ch in value).strip()
    return cleaned[:REASON_MAX_LENGTH] or None


@router.post(
    "/api/sessions/rejections", response_model=RejectedScoreReportResponse, status_code=201
)
def report_rejected_score(
    payload: RejectedScoreReport, identity: Identity = Depends(require_student)
) -> RejectedScoreReportResponse:
    """學生那台電腦回報一筆被後端退回的成績。只記這位登入學生自己的。"""
    grade, case_id, school = identity.grade, identity.case_id, identity.school
    submission_id = _submission_id(payload.submissionId)
    try:
        if queries.count_open_rejected_scores(grade, case_id, school) >= MAX_OPEN_PER_STUDENT:
            rejection_log.warning(
                "被退回的成績回報已達上限，這筆不存：school=%s grade=%s caseId=%s", school, grade, case_id
            )
            return RejectedScoreReportResponse(recorded=False)
        writes.record_rejected_score(
            grade=grade,
            case_id=case_id,
            school=school,
            game_type=_game_type(payload.lessonId),
            mode="double" if payload.mode == "double" else "single",
            submission_id=submission_id,
            current_day=_int_in(payload.currentDay, INT_MIN, INT_MAX),
            stage=_int_in(payload.stage, INT_MIN, INT_MAX),
            played_at=_played_at(payload.endTime),
            status=_int_in(payload.status, 400, 499),
            reason=_reason(payload.reason),
            reported_at=datetime.now(timezone.utc).replace(tzinfo=None),
        )
    except pymysql.IntegrityError as exc:
        if exc.args and exc.args[0] == 1452:
            # 學生在請求途中被刪除：token 驗過了，正常走不到。
            raise HTTPException(status_code=400, detail="找不到這位學生") from exc
        raise db_error(exc) from exc
    except Exception as exc:
        raise db_error(exc) from exc
    rejection_log.info(
        "收到被退回的成績回報：school=%s grade=%s caseId=%s submissionId=%s",
        school, grade, case_id, submission_id,
    )
    return RejectedScoreReportResponse(recorded=True)


@router.get("/api/me/rejected-scores", response_model=RejectedScoreListResponse)
def list_rejected_scores(identity: Identity = Depends(require_teacher)) -> RejectedScoreListResponse:
    """登入老師所屬場域還沒處理的被退回成績。場域只取自 token。"""
    try:
        rows, total = queries.fetch_open_rejected_scores(identity.school, MAX_LISTED)
    except Exception as exc:
        raise db_error(exc) from exc
    return RejectedScoreListResponse(
        school=identity.school,
        total=total,
        rejected=[
            RejectedScoreItem(
                id=row["id"],
                studentKey=f'{row["grade"]}_{row["case_id"]}',
                account=row["account"],
                gameType=normalize_game_type_from_db(row["game_type"]),
                mode=row["mode"],
                currentDay=row["current_day"],
                stage=row["stage"],
                playedAt=format_optional_datetime(row["played_at"]),
                status=row["status"],
                reason=row["reason"],
                reportedAt=format_datetime(row["reported_at"]),
            )
            for row in rows
        ],
    )


@router.post(
    "/api/me/rejected-scores/{rejection_id}/resolve", response_model=ResolveRejectedScoreResponse
)
def resolve_rejected_score(
    rejection_id: int, identity: Identity = Depends(require_teacher)
) -> ResolveRejectedScoreResponse:
    """老師處理完（例如已在那台電腦下載 JSON、補登或確認不必補）後標記，從清單拿掉。"""
    try:
        resolved = writes.resolve_rejected_score(
            rejection_id, identity.school, identity.teacher_id,
            datetime.now(timezone.utc).replace(tzinfo=None),
        )
    except Exception as exc:
        raise db_error(exc) from exc
    if resolved is None:
        raise HTTPException(status_code=404, detail="查無這筆紀錄")
    if resolved:
        rejection_log.info(
            "被退回的成績已處理：id=%s teacher_id=%s school=%s", rejection_id, identity.teacher_id, identity.school
        )
    return ResolveRejectedScoreResponse(resolved=resolved)
