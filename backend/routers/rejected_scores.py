"""被後端退回的成績（#139）：學生那台電腦回報「誰、哪一款、為什麼」，老師平台列出來。

被退回的成績（POST /api/sessions 回 400、409、422 等重試也不會成功的 4xx）只留在那台電腦的
localStorage（shared/score-outbox.js）。學生沒說、老師沒走過去看，就沒有人知道。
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
from datetime import datetime, timezone
from typing import Any

import pymysql
from fastapi import APIRouter, Depends, HTTPException

import queries
import writes
from converters import INT_MAX, INT_MIN, format_datetime
from games import (
    DB_TYPE_BY_ID,
    InvalidTimestampError,
    ms_to_datetime,
    normalize_game_type_from_db,
    normalize_submission_id,
    parse_game_name,
)
from models import (
    RejectedScoreItem,
    RejectedScoreListResponse,
    RejectedScoreReport,
    RejectedScoreReportResponse,
    ResolveRejectedScoreRequest,
    ResolveRejectedScoreResponse,
)
from deps import Identity, require_student, require_teacher

router = APIRouter(tags=["rejected-scores"])

# 一位學生最多留這麼多筆沒處理的回報，超過的新回報不存（回 recorded=false）。正常一位學生只會有幾筆；
# 這個上限擋的是用自己的 token 換 submissionId 灌資料，所以只擋新的一列：已有的那一局再回報只是更新，
# 照常寫入（例如處理過的第 3 關，第 6 關又被退回要重新列出，#239）。
MAX_OPEN_PER_STUDENT = 50
# 老師平台一次列出的上限，總數另外回。
MAX_LISTED = 200
REASON_MAX_LENGTH = 255
GAME_TYPE_MAX_LENGTH = 20

# 誰處理了哪一筆要留得下來（INFO），輸出由 main.py 統一設定。
rejection_log = logging.getLogger("rejected_scores")


# 最多 18 位：再長一定超出任何欄位的範圍，而且超過 4300 位時 int() 會丟 ValueError 變成 500。
_INT_TEXT = re.compile(r"-?[0-9]{1,18}")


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


def _printable(value: Any, max_length: int) -> str | None:
    """會顯示在老師平台的文字。換行、控制字元與資料庫存不下的半個代理字元換成空白，再截短；空的回傳 None。"""
    if not isinstance(value, str):
        return None
    cleaned = "".join(ch if ch.isprintable() else " " for ch in value).strip()
    return cleaned[:max_length] or None


def _game_type(lesson_id: Any) -> str:
    """lessonId 的遊戲，存法同 assessment_result.game_type。認不得的照原字串截短，老師看得到原樣。"""
    if not isinstance(lesson_id, str) or not lesson_id.strip():
        return "未知"
    game = parse_game_name(lesson_id)
    return DB_TYPE_BY_ID.get(game) or _printable(game, GAME_TYPE_MAX_LENGTH) or "未知"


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


@router.post(
    "/api/sessions/rejections", response_model=RejectedScoreReportResponse, status_code=201
)
def report_rejected_score(
    payload: RejectedScoreReport, identity: Identity = Depends(require_student)
) -> RejectedScoreReportResponse:
    """學生那台電腦回報一筆被後端退回的成績。只記這位登入學生自己的。"""
    grade, case_id, school = identity.grade, identity.case_id, identity.school
    submission_id = _submission_id(payload.submissionId)
    game_type = _game_type(payload.lessonId)
    try:
        open_count, same_play = queries.fetch_rejection_report_state(
            grade, case_id, school, game_type, submission_id
        )
        if open_count >= MAX_OPEN_PER_STUDENT and not same_play:
            rejection_log.warning(
                "被退回的成績回報已達上限，這筆不存：school=%s grade=%s caseId=%s", school, grade, case_id
            )
            return RejectedScoreReportResponse(recorded=False)
        writes.record_rejected_score(
            grade=grade,
            case_id=case_id,
            school=school,
            game_type=game_type,
            mode="double" if payload.mode == "double" else "single",
            submission_id=submission_id,
            current_day=_int_in(payload.currentDay, INT_MIN, INT_MAX),
            stage=_int_in(payload.stage, INT_MIN, INT_MAX),
            played_at=_played_at(payload.endTime),
            status=_int_in(payload.status, 400, 499),
            reason=_printable(payload.reason, REASON_MAX_LENGTH),
            reported_at=datetime.now(timezone.utc).replace(tzinfo=None),
        )
    except pymysql.IntegrityError as exc:
        if exc.args and exc.args[0] == 1452:
            # 學生在請求途中被刪除：token 驗過了，正常走不到。
            raise HTTPException(status_code=400, detail="找不到這位學生") from exc
        raise
    rejection_log.info(
        "收到被退回的成績回報：school=%s grade=%s caseId=%s submissionId=%s",
        school, grade, case_id, submission_id,
    )
    return RejectedScoreReportResponse(recorded=True)


@router.get("/api/me/rejected-scores", response_model=RejectedScoreListResponse)
def list_rejected_scores(identity: Identity = Depends(require_teacher)) -> RejectedScoreListResponse:
    """登入老師所屬場域還沒處理的被退回成績。場域只取自 token。"""
    rows, total = queries.fetch_open_rejected_scores(identity.school, MAX_LISTED)
    return RejectedScoreListResponse(
        school=identity.school,
        total=total,
        rejected=[
            RejectedScoreItem(
                id=row["id"],
                studentKey=f'{row["grade"]}_{row["case_id"]}',
                gameType=normalize_game_type_from_db(row["game_type"]),
                mode=row["mode"],
                currentDay=row["current_day"],
                stage=row["stage"],
                playedAt=format_datetime(row["played_at"]),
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
    rejection_id: int,
    seen: ResolveRejectedScoreRequest | None = None,
    identity: Identity = Depends(require_teacher),
) -> ResolveRejectedScoreResponse:
    """老師處理完（例如已在那台電腦下載 JSON、補登或確認不必補）後標記，從清單拿掉。

    本文帶老師看到的關卡時，那一列已換成較高的關卡就回 409、不標記：那是老師還沒看過的成績。
    """
    try:
        resolved = writes.resolve_rejected_score(
            rejection_id, identity.school, identity.teacher_id,
            datetime.now(timezone.utc).replace(tzinfo=None),
            **({} if seen is None else {"seen_stage": seen.stage}),
        )
    except writes.RejectedScoreChanged:
        raise HTTPException(status_code=409, detail="這一局剛才又有新的成績被退回，請重新確認") from None
    if resolved is None:
        raise HTTPException(status_code=404, detail="查無這筆紀錄")
    if resolved:
        rejection_log.info(
            "被退回的成績已處理：id=%s teacher_id=%s school=%s", rejection_id, identity.teacher_id, identity.school
        )
    return ResolveRejectedScoreResponse(resolved=resolved)
