"""給素材平台核對老師帳號（issue #152，見 docs/adr/0007-asset-platform-teacher-login.md）。

素材平台（mdtsai456/AttentionLessonPlan）自己有登入頁，老師輸入 WebGames 的帳號密碼後，
由素材平台的伺服器呼叫這裡核對。只給帶金鑰的伺服器用，瀏覽器不會直接呼叫。

- 金鑰在請求標頭 X-Asset-Service-Key，伺服器端只存在環境變數 ASSET_SERVICE_KEY。
- 環境變數沒設、太短，或金鑰不對：一律 404，看起來像沒有這個端點。金鑰錯不回 401，
  素材平台才分得出「金鑰設定錯」和「帳號密碼錯」。
- 帳號密碼和 WebGames 老師登入一樣核對（routers/auth.py 的 authenticate_teacher）：
  錯了回 401，失敗次數算進同一把鎖，被鎖回 429。
- 核對成功不建立 WebGames 的登入，所以不會把老師從老師平台踢出去（ADR 0005）。
- 成功時回傳老師的場域和該場域學生的登入帳號：素材平台只讓老師替自己場域的學生上傳。
  一般 API 不回傳學生帳號（routers/assets.py），這裡是只給帶金鑰的伺服器的例外。
- 每次放行或拒絕都寫一行存取紀錄；紀錄裡不出現密碼和金鑰。端點未啟用（環境變數沒設）時不記錄。
"""

from __future__ import annotations

import logging
import sys

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response

import queries
from errors import db_error
from models import AssetServiceLoginResponse, AssetServiceStudent, TeacherLoginRequest
from routers.auth import authenticate_teacher
from service_key import caller, configured_key, key_matches

router = APIRouter(tags=["asset-service"])

KEY_ENV = "ASSET_SERVICE_KEY"

# main.py 沒有設定 logging，root logger 預設只輸出 WARNING 以上，所以自己帶 handler 與 INFO 等級。
access_log = logging.getLogger("asset_service.access")
access_log.setLevel(logging.INFO)
if not access_log.handlers:
    _handler = logging.StreamHandler(sys.stderr)
    _handler.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
    access_log.addHandler(_handler)


def _hidden() -> HTTPException:
    return HTTPException(status_code=404, detail="Not Found")


def check_key(request: Request, x_asset_service_key: str | None = Header(default=None)) -> None:
    expected = configured_key(KEY_ENV)
    if expected is None:
        raise _hidden()
    if not key_matches(x_asset_service_key, expected):
        access_log.warning("拒絕：金鑰錯誤 ip=%s", caller(request))
        raise _hidden()


@router.post(
    "/api/service/asset-login",
    response_model=AssetServiceLoginResponse,
    dependencies=[Depends(check_key)],
)
def asset_login(
    payload: TeacherLoginRequest, request: Request, response: Response
) -> AssetServiceLoginResponse:
    response.headers["Cache-Control"] = "no-store"
    account_name = payload.account.strip()
    try:
        teacher = authenticate_teacher(account_name, payload.password)
    except HTTPException as exc:
        # 帳號是呼叫端給的：用 repr 寫進紀錄，換行等控制字元不會變成另一行。
        access_log.warning(
            "核對失敗 status=%d ip=%s account=%r", exc.status_code, caller(request), account_name
        )
        raise

    try:
        students = queries.fetch_student_accounts(teacher["school"])
    except Exception as exc:
        raise db_error(exc) from exc

    access_log.info(
        "核對成功 ip=%s account=%s school=%s students=%d",
        caller(request), teacher["account"], teacher["school"], len(students),
    )
    return AssetServiceLoginResponse(
        teacherAccount=teacher["account"],
        teacherName=teacher["name"],
        school=teacher["school"],
        students=[
            AssetServiceStudent(account=s["account"], grade=s["grade"], caseId=s["case_id"])
            for s in students
        ],
    )
