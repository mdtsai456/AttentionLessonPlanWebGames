"""給外部分析平台的整批匯出：一位老師所屬場域全部學生的全部遊玩紀錄。

分析平台用「老師帳號+統編」指定要哪位老師的資料，例如 T001+02750963。老師帳號是流水號、
統編查得到，所以這串識別只用來「指定對象」，不能證明來者是誰。真正的憑證是
X-Analysis-Key 標頭裡的通關碼，只存在伺服器環境變數 ANALYSIS_API_KEY。

- 環境變數沒設或太短：端點不存在（404），不會因為漏設定而變成公開。
- 通關碼不符：401，不查資料庫。
- 識別認不得（格式、統編、查無老師）：一律 404，不說是哪一項。
- 端點啟用後，每次放行或拒絕都寫一行存取紀錄；紀錄裡不出現通關碼。端點未啟用（404）時不記錄。
- 回應不含老師姓名；學生只以「年級_個案編號」識別。
"""

from __future__ import annotations

import logging
import sys
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response

import queries
from errors import db_error
from converters import format_optional_datetime
from models import AnalysisExport, AnalysisRecord, AnalysisStudent
from routers.students import build_game_stats, session_fields_from_row
from service_key import caller as _caller
from service_key import configured_key, key_matches

router = APIRouter(tags=["analysis"])

TAX_ID = "02750963"  # 分析平台規定的識別後半段，公開資訊。
KEY_ENV = "ANALYSIS_API_KEY"

# 存取紀錄要留得下來：main.py 沒有設定 logging，root logger 預設只輸出 WARNING 以上，
# 所以這個 logger 自己帶 handler 與 INFO 等級。
access_log = logging.getLogger("analysis.access")
access_log.setLevel(logging.INFO)
if not access_log.handlers:
    _handler = logging.StreamHandler(sys.stderr)
    _handler.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
    access_log.addHandler(_handler)


def _hidden() -> HTTPException:
    return HTTPException(status_code=404, detail="Not Found")


def check_key(request: Request, x_analysis_key: str | None = Header(default=None)) -> None:
    expected = configured_key(KEY_ENV)
    if expected is None:
        raise _hidden()
    if not key_matches(x_analysis_key, expected):
        access_log.warning("拒絕：通關碼錯誤 ip=%s path=%s", _caller(request), request.url.path)
        raise HTTPException(status_code=401, detail="通關碼錯誤")


def account_from_probe(probe_id: str) -> str:
    """「T001+02750963」→「T001」。其他形式一律 404。"""
    account, plus, tax_id = probe_id.partition("+")
    if not plus or not account or tax_id != TAX_ID:
        raise _hidden()
    return account


def group_by_student(rows: list[dict], stats_by_uuid: dict) -> dict[tuple[str, str], list[AnalysisRecord]]:
    """把場域的場次列依 (grade, case_id) 分組；組內維持查詢的順序（新到舊）。"""
    grouped: dict[tuple[str, str], list[AnalysisRecord]] = {}
    for row in rows:
        record = AnalysisRecord(
            **session_fields_from_row(row),
            pairId=row["pair_id"],
            receivedAt=format_optional_datetime(row.get("received_at")),
            clockCorrectionSeconds=row.get("clock_correction_seconds"),
            ticketIssuedAt=format_optional_datetime(row.get("ticket_issued_at")),
            stats=build_game_stats(stats_by_uuid.get(row["uuid"])),
        )
        grouped.setdefault((row["grade"], row["case_id"]), []).append(record)
    return grouped


@router.get(
    "/api/analysis/{probe_id}/records",
    response_model=AnalysisExport,
    dependencies=[Depends(check_key)],
)
def export_records(probe_id: str, request: Request, response: Response) -> AnalysisExport:
    response.headers["Cache-Control"] = "no-store"
    try:
        account = account_from_probe(probe_id)
    except HTTPException:
        # 只記長度，不記內容：識別字串是呼叫端給的，可能很長或夾帶換行，不原樣寫進紀錄。
        access_log.warning(
            "拒絕：識別格式或統編不符 ip=%s probe_len=%d", _caller(request), len(probe_id)
        )
        raise

    try:
        # 整份匯出在同一個快照裡讀：名冊、場次與各關統計是同一個時間點的資料（#192）。
        with queries.read_snapshot() as snapshot:
            teacher = queries.fetch_teacher_by_account(account, connection=snapshot)
            if teacher is None:
                access_log.warning("拒絕：查無老師 ip=%s account=%s", _caller(request), account)
                raise _hidden()
            school = teacher["school"]
            roster = queries.fetch_students(school, connection=snapshot)
            rows = queries.fetch_school_session_rows(school, connection=snapshot)
            stats_by_uuid = queries.fetch_stats_for_rows(rows, connection=snapshot)
        grouped = group_by_student(rows, stats_by_uuid)
    except HTTPException:
        raise
    except Exception as exc:
        raise db_error(exc) from exc

    # 名冊在前（含沒玩過的）；有場次但不在名冊的學生接在後面，不讓資料無聲消失。
    keys = [(s["grade"], s["case_id"]) for s in roster]
    keys += sorted(set(grouped) - set(keys))
    students = [
        AnalysisStudent(
            studentKey=f"{grade}_{case_id}",
            grade=grade,
            caseId=case_id,
            sessionCount=len(grouped.get((grade, case_id), [])),
            records=grouped.get((grade, case_id), []),
        )
        for grade, case_id in keys
    ]

    access_log.info(
        "匯出 ip=%s account=%s school=%s students=%d sessions=%d",
        _caller(request), account, school, len(students), len(rows),
    )
    return AnalysisExport(
        probeId=f"{account}+{TAX_ID}",
        school=school,
        generatedAt=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        studentCount=len(students),
        totalSessions=len(rows),
        students=students,
    )
