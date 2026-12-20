"""學生名單、場次與報表的 API 路由。組裝函式在 games.py。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

import queries
from converters import normalize_mode_for_db, normalize_school
from games import (
    build_play_records,
    build_student_list_items,
    build_summary_by_game,
    build_trends,
    normalize_game_type_for_db,
    parse_student_key,
    session_fields_from_row,
)
from models import (
    SessionItem,
    SessionsResponse,
    StudentListResponse,
    StudentReportResponse,
)
from routers.identity import (
    Identity,
    get_current_identity,
    require_own_student_or_same_school_teacher,
    require_teacher,
)

router = APIRouter(tags=["students"])


# API 路由


@router.get("/api/students", response_model=StudentListResponse)
def list_students(
    school: str | None = Query(
        default=None, description="可選，場域／學校。不給則預設為登入老師自己的場域"
    ),
    identity: Identity = Depends(require_teacher),
) -> StudentListResponse:
    """老師專用端點，只回傳登入老師所屬場域的學生。

    未提供 school 時，使用老師的場域。提供其他場域時，回傳 403。
    不自動改查自己的場域，避免呼叫端誤判結果的來源。
    """
    normalized_school = normalize_school(school) or identity.school
    if normalized_school != identity.school:
        raise HTTPException(status_code=403, detail="無權查看其他場域資料")

    rows = queries.fetch_students(normalized_school)
    items = build_student_list_items(rows)

    return StudentListResponse(
        school=normalized_school,
        studentCount=len(items),
        students=items,
    )


@router.get("/api/students/{student_key}/sessions", response_model=SessionsResponse)
def list_student_sessions(
    student_key: str,
    school: str = Query(..., description="場域／學校，例如：測試場域"),
    game_type: str | None = Query(
        default=None, description="可選，例如 DAT、EFT、TGame"
    ),
    mode: str | None = Query(
        default=None, description="可選，single 或 double；不給則回全部"
    ),
    identity: Identity = Depends(get_current_identity),
) -> SessionsResponse:
    grade, case_id = parse_student_key(student_key)
    require_own_student_or_same_school_teacher(identity, grade, case_id, school)

    rows = queries.fetch_assessment_rows(
        grade,
        case_id,
        school,
        normalize_game_type_for_db(game_type),
        normalize_mode_for_db(mode),
    )
    return SessionsResponse(
        studentKey=student_key,
        grade=grade,
        caseId=case_id,
        school=school,
        sessions=[SessionItem(**session_fields_from_row(row)) for row in rows],
    )


@router.get("/api/students/{student_key}/report", response_model=StudentReportResponse)
def get_student_report(
    student_key: str,
    school: str = Query(..., description="場域／學校，例如：測試場域"),
    game_type: str | None = Query(default=None, description="可選，例如 DCCS"),
    mode: str | None = Query(
        default=None, description="可選，single 或 double；不給則回全部"
    ),
    identity: Identity = Depends(get_current_identity),
) -> StudentReportResponse:
    grade, case_id = parse_student_key(student_key)
    require_own_student_or_same_school_teacher(identity, grade, case_id, school)

    rows = queries.fetch_assessment_rows(
        grade,
        case_id,
        school,
        normalize_game_type_for_db(game_type),
        normalize_mode_for_db(mode),
    )
    records = build_play_records(rows, queries.fetch_stats_for_rows(rows))
    return StudentReportResponse(
        studentKey=student_key,
        grade=grade,
        caseId=case_id,
        school=school,
        totalSessions=len(records),
        records=records,
        summaryByGame=build_summary_by_game(records),
        trends=build_trends(records),
    )
