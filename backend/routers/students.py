"""學生報表的 API 路由。組裝函式在 games.py。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

import queries
from converters import normalize_mode_for_db
from games import (
    build_play_records,
    build_summary_by_game,
    build_trends,
    normalize_game_type_for_db,
    parse_student_key,
)
from models import StudentReportResponse
from deps import (
    Identity,
    get_current_identity,
    require_own_student_or_same_school_teacher,
)

router = APIRouter(tags=["students"])


# API 路由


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

    # 場次與五張結果表共用一條連線：開連線比查詢本身慢得多。
    with queries.read_snapshot() as snapshot:
        rows = queries.fetch_assessment_rows(
            grade,
            case_id,
            school,
            normalize_game_type_for_db(game_type),
            normalize_mode_for_db(mode),
            connection=snapshot,
        )
        stats_by_uuid = queries.fetch_stats_for_rows(
            rows, connection=snapshot, student=(grade, case_id, school)
        )
    records = build_play_records(rows, stats_by_uuid)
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
