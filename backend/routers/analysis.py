"""分析用的資料匯出：一次取得某位老師所屬場域全部學生的遊玩紀錄。

外部分析平台規定用「老師帳號+統編」識別要取哪位老師的資料，例如 T001+02750963。
統編是公開資訊、老師帳號是連號，這個識別任何人都猜得到，所以不能當密碼用：
每個請求另外要在 X-Analysis-Key 標頭帶通關碼，通關碼只存在伺服器的環境變數
ANALYSIS_API_KEY，不寫進程式碼（repo 是公開的）。

- 沒設定 ANALYSIS_API_KEY，或設定的值太短，整個端點回 404，等於沒有這個功能。
- 通關碼不對回 401；識別格式不對、統編不符或查無老師都回 404，不透露是哪一項錯。
- 「老師底下的學生」= 老師所屬場域（teacher.school）的全部學生，和老師後台相同。
"""

from __future__ import annotations

import hmac
import logging
import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Response

import queries
from errors import db_error
from models import AnalysisRecordsResponse, AnalysisStudent
from routers.students import build_play_records

logger = logging.getLogger(__name__)

router = APIRouter(tags=["analysis"])

# 外部分析平台規定的識別格式「老師帳號+統編」中的統編。公開資訊，不是密碼。
ORG_TAX_ID = "02750963"
ANALYSIS_KEY_ENV = "ANALYSIS_API_KEY"
# 通關碼至少要這麼長才啟用，避免誤設成統編或短數字這類猜得到的值。
MIN_KEY_LENGTH = 32


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Not Found")


def require_analysis_key(x_analysis_key: str | None = Header(default=None)) -> None:
    """檢查 X-Analysis-Key 是否等於環境變數 ANALYSIS_API_KEY（固定時間比較）。"""
    expected = (os.getenv(ANALYSIS_KEY_ENV) or "").strip()
    if len(expected) < MIN_KEY_LENGTH:
        if expected:
            logger.warning("%s 少於 %d 個字元，分析端點不啟用", ANALYSIS_KEY_ENV, MIN_KEY_LENGTH)
        raise _not_found()
    if not x_analysis_key or not hmac.compare_digest(
        x_analysis_key.strip().encode("utf-8"), expected.encode("utf-8")
    ):
        raise HTTPException(status_code=401, detail="通關碼錯誤")


def parse_probe_id(probe_id: str) -> str:
    """「老師帳號+統編」→ 老師帳號。格式不對或統編不符時回 404。

    網址路徑裡的 + 就是 +；若對方把它編成 %2B 也一樣。查詢字串的 + 會變成空白，
    為了相容也接受空白分隔。
    """
    account, sep, tax_id = probe_id.strip().replace(" ", "+").partition("+")
    if not sep or not account or tax_id != ORG_TAX_ID:
        raise _not_found()
    return account


@router.get(
    "/api/analysis/{probe_id}/records",
    response_model=AnalysisRecordsResponse,
    dependencies=[Depends(require_analysis_key)],
)
def get_teacher_records(probe_id: str, response: Response) -> AnalysisRecordsResponse:
    """回傳老師所屬場域全部學生（含沒玩過的）與每一場的成績。"""
    response.headers["Cache-Control"] = "no-store"
    account = parse_probe_id(probe_id)

    try:
        teacher = queries.fetch_teacher_by_account(account)
        if teacher is None:
            raise _not_found()
        school = teacher["school"]
        students = queries.fetch_students(school)
        rows = queries.fetch_school_assessment_rows(school)
        records = build_play_records(rows, queries.fetch_stats_for_rows(rows))
    except HTTPException:
        raise
    except Exception as exc:
        raise db_error(exc) from exc

    records_by_student: dict[tuple[str, str], list] = {}
    for row, record in zip(rows, records):
        records_by_student.setdefault((row["grade"], row["case_id"]), []).append(record)

    items = []
    for student in students:
        own = records_by_student.get((student["grade"], student["case_id"]), [])
        items.append(
            AnalysisStudent(
                studentKey=f"{student['grade']}_{student['case_id']}",
                grade=student["grade"],
                caseId=student["case_id"],
                school=student["school"],
                sessionCount=len(own),
                records=own,
            )
        )

    return AnalysisRecordsResponse(
        probeId=f"{account}+{ORG_TAX_ID}",
        teacherAccount=account,
        teacherName=teacher["name"],
        school=school,
        generatedAt=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        studentCount=len(items),
        totalSessions=len(records),
        students=items,
    )
