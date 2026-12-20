"""帳號與密碼登入、登出端點。

登入表單只包含帳號與密碼，不選擇場域，見 docs/adr/0004-teacher-student-password-login.md。
teacher.name 僅在 school 內唯一，studentKey（grade_caseId）也可能在不同場域重複。
teacher／student 表各有全域唯一的 account，登入使用此欄位查詢，見 schema.sql。

routers/identity.py 提供 Identity／get_current_identity 等依賴，驗證每次 API 請求的身分。
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from fastapi.responses import JSONResponse

import login_throttle
import queries
import writes
from auth import (
    DUMMY_PASSWORD_HASH,
    SESSION_IDLE_TIMEOUT,
    SESSION_MAX_LIFETIME,
    TOKEN_TTL,
    generate_token,
    is_usable_password_hash,
    verify_password,
)
from converters import format_datetime
from errors import db_error
from models import (
    StudentLoginRequest,
    StudentLoginResponse,
    StudentPairLoginRequest,
    StudentPairLoginResponse,
    TeacherLoginRequest,
    TeacherLoginResponse,
)
from routers.identity import Identity, extract_bearer_token, get_current_identity

router = APIRouter(tags=["auth"])


def _login_failed() -> HTTPException:
    # 每次建新的例外物件：重複 raise 同一個模組層級實例會讓 __traceback__ 一路累加，
    # frame 還會留住登入失敗時的明碼密碼。
    return HTTPException(status_code=401, detail="帳號或密碼錯誤")


def _too_many_attempts(role: str, retry_after: int) -> HTTPException:
    minutes = max(1, -(-retry_after // 60))
    # 學生可以請老師解除鎖定（POST /api/me/students/{studentKey}/unlock-login）；老師只能等。
    wait = f"{minutes} 分鐘後再試"
    advice = f"請找老師解除鎖定，或 {wait}" if role == "student" else f"請 {wait}"
    return HTTPException(
        status_code=429,
        detail=f"密碼錯誤次數太多，{advice}",
        headers={"Retry-After": str(retry_after)},
    )


# 登入太多時的 503 建議等幾秒。排隊最多等 login_throttle.QUEUE_TIMEOUT_SECONDS，過一下通常就有空。
BUSY_RETRY_AFTER_SECONDS = 3


def _server_busy() -> HTTPException:
    return HTTPException(
        status_code=503,
        detail="目前登入的人太多，請稍後再試",
        headers={"Retry-After": str(BUSY_RETRY_AFTER_SECONDS)},
    )


def _lookup(fetch, account_name: str) -> dict | None:
    """帳號一律是英數字。含其他字元的直接當成不存在，不查資料庫。

    MariaDB 比對帳號時不分大小寫也不分重音（Ś001 會對到 S001），但登入失敗次數是照
    字面分開計的；放行的話，換個長得像的寫法就能多猜一輪密碼。控制字元（S001\x01）
    在比對時同樣會被忽略，所以只收 ASCII 英數字，不是只擋非 ASCII。
    """
    if not (account_name.isascii() and account_name.isalnum()):
        return None
    return fetch(account_name)


def _check_password(role: str, account_name: str, account: dict | None, password: str) -> None:
    """密碼錯誤記一次失敗並回 401；正確就清掉失敗紀錄。鎖定檢查在查資料庫之前就做完。"""
    if not _password_matches(account, password):
        login_throttle.record_failure(role, account_name)
        raise _login_failed()
    login_throttle.record_success(role, account_name)


def _password_matches(account: dict | None, password: str) -> bool:
    """每次登入都恰好跑一次 PBKDF2，失敗原因不同、回應時間一致。

    帳號不存在，或帳號存在但 password_hash 是空的／NULL／格式錯誤／演算法不符／
    迭代次數不合法（verify_password 會立刻回 False、不跑 PBKDF2），都改比對假雜湊
    並一律登入失敗；否則回應時間差會洩漏哪些帳號存在。
    """
    stored = None if account is None else account.get("password_hash")
    if not is_usable_password_hash(stored):
        verify_password(password, DUMMY_PASSWORD_HASH)
        return False
    return verify_password(password, stored)


def _token_lifetime_seconds() -> int:
    return int(TOKEN_TTL.total_seconds())


def _authenticate(role: str, fetch, account_name: str, password: str) -> dict:
    """核對帳號密碼，回傳資料列；不建立登入。

    帳號或密碼錯回 401；被鎖定回 429（不排隊）；同時處理中的登入太多或排隊逾時回 503，
    這種情況沒有核對密碼，也不算一次失敗（見 login_throttle.attempt、issue #148）。
    """
    try:
        # 同一個帳號的檢查、驗證、記錄要一氣呵成，否則同時送來的請求會繞過次數限制。
        with login_throttle.attempt(role, account_name):
            try:
                account = _lookup(fetch, account_name)
            except Exception as exc:
                raise db_error(exc) from exc

            _check_password(role, account_name, account, password)
    except login_throttle.LockedOut as exc:
        raise _too_many_attempts(role, exc.retry_after) from None
    except login_throttle.Busy:
        raise _server_busy() from None
    return account


def authenticate_teacher(account_name: str, password: str) -> dict:
    """核對老師帳號密碼，回傳老師的資料列；不建立登入。

    錯誤回應同 _authenticate，失敗次數和 WebGames 登入共用同一把鎖。
    老師登入和素材平台的帳號核對（routers/asset_service.py）都用它。
    """
    return _authenticate("teacher", queries.fetch_teacher_by_account, account_name, password)


def authenticate_student(account_name: str, password: str) -> dict:
    """核對學生帳號密碼，回傳學生的資料列；不建立登入。錯誤回應同 _authenticate。"""
    return _authenticate("student", queries.fetch_student_by_account, account_name, password)


def _student_login_response(student: dict, token: str, expires_at: datetime) -> StudentLoginResponse:
    grade, case_id = student["grade"], student["case_id"]
    return StudentLoginResponse(
        token=token,
        studentKey=f"{grade}_{case_id}",
        grade=grade,
        caseId=case_id,
        school=student["school"],
        expiresAt=format_datetime(expires_at),
        expiresIn=_token_lifetime_seconds(),
    )


@router.post("/api/auth/teacher/login", response_model=TeacherLoginResponse)
def teacher_login(payload: TeacherLoginRequest) -> TeacherLoginResponse:
    teacher = authenticate_teacher(payload.account.strip(), payload.password)

    token = generate_token()
    expires_at = datetime.now(timezone.utc) + TOKEN_TTL
    try:
        # 新登入接手：同帳號原本的登入失效（見 docs/adr/0005-block-duplicate-login.md）。
        writes.replace_login_session(
            token, "teacher", expires_at, teacher_id=teacher["teacher_id"]
        )
    except Exception as exc:
        raise db_error(exc) from exc

    return TeacherLoginResponse(
        token=token,
        teacherId=teacher["teacher_id"],
        teacherName=teacher["name"],
        school=teacher["school"],
        expiresAt=format_datetime(expires_at),
        expiresIn=_token_lifetime_seconds(),
    )


@router.post("/api/auth/student/login", response_model=StudentLoginResponse)
def student_login(payload: StudentLoginRequest) -> StudentLoginResponse:
    student = authenticate_student(payload.account.strip(), payload.password)

    token = generate_token()
    expires_at = datetime.now(timezone.utc) + TOKEN_TTL
    try:
        # 新登入接手：同帳號原本的登入失效（見 docs/adr/0005-block-duplicate-login.md）。
        writes.replace_login_session(
            token, "student", expires_at,
            grade=student["grade"], case_id=student["case_id"], school=student["school"],
        )
    except Exception as exc:
        raise db_error(exc) from exc

    return _student_login_response(student, token, expires_at)


def _pair_login_error(player: int, exc: HTTPException) -> JSONResponse:
    """單人登入的錯誤回應加上 player（1 或 2），前端據此顯示是哪一位。"""
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "player": player},
        headers=exc.headers,
    )


def _same_student() -> HTTPException:
    return HTTPException(status_code=400, detail="兩位學生要使用不同的帳號")


@router.post("/api/auth/student/pair-login", response_model=StudentPairLoginResponse)
def student_pair_login(payload: StudentPairLoginRequest) -> StudentPairLoginResponse | JSONResponse:
    """雙人登入：兩位都核對通過，才在同一個交易裡替兩位接手登入（issue #138）。

    任一位失敗時兩位都不接手，原本在別處的登入都不受影響（ADR 0005 的 2026-12-19 修訂）。
    依序核對，第一位失敗就不核對第二位；錯誤回應同單人登入，多一個 player 欄位。

    兩位一定要各自進出 login_throttle.attempt()，不可以把兩次包在一起：帳號鎖是不可重入的
    threading.Lock，兩個帳號分到同一把鎖時會卡住自己；兩次都要等 PBKDF2 名額時，
    幾對同時登入、各拿一個名額再等第二個，就會一起卡住。
    """
    account_names = [credentials.account.strip() for credentials in payload.students]
    if account_names[0].lower() == account_names[1].lower():
        raise _same_student()

    students = []
    for player, (account_name, credentials) in enumerate(
        zip(account_names, payload.students), start=1
    ):
        try:
            students.append(authenticate_student(account_name, credentials.password))
        except HTTPException as exc:
            return _pair_login_error(player, exc)

    keys = [(s["grade"], s["case_id"], s["school"]) for s in students]
    if keys[0] == keys[1]:
        raise _same_student()
    # 雙人局的兩位要同一個場域：成績端也會擋（routers/sessions.py），在這裡先擋，
    # 免得兩位玩完整局才發現成績送不進去（#196）。不帶 player：不是哪一位打錯。
    if keys[0][2] != keys[1][2]:
        raise HTTPException(status_code=400, detail="兩位學生要是同一個場域")

    expires_at = datetime.now(timezone.utc) + TOKEN_TTL
    tokens = [generate_token() for _ in students]
    try:
        # 新登入接手兩位，在同一個交易內完成（見 docs/adr/0005-block-duplicate-login.md）。
        writes.replace_student_login_sessions(
            [(token, *key) for token, key in zip(tokens, keys)], expires_at
        )
    except Exception as exc:
        raise db_error(exc) from exc

    return StudentPairLoginResponse(
        students=[
            _student_login_response(student, token, expires_at)
            for student, token in zip(students, tokens)
        ]
    )


@router.post("/api/auth/logout", status_code=204)
def logout(authorization: str | None = Header(default=None)) -> None:
    token = extract_bearer_token(authorization)
    if token is None:
        return
    try:
        writes.delete_login_session(token)
    except Exception as exc:
        raise db_error(exc) from exc


@router.get("/api/auth/me")
def auth_me(response: Response, identity: Identity = Depends(get_current_identity)) -> dict:
    """由有效登入紀錄取得身分，不接受前端宣告角色或學生欄位。"""
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    # expiresIn：伺服器時鐘算出的剩餘秒數，前端以「收到回應的本機時間 + expiresIn」
    # 當到期時間，不受裝置時鐘快慢影響。
    remaining = (identity.expires_at - datetime.now(timezone.utc)).total_seconds()
    body = {"role": identity.subject_type, "school": identity.school,
            "expiresAt": format_datetime(identity.expires_at), "expiresIn": max(0, int(remaining))}
    if identity.subject_type == "student":
        body.update(grade=identity.grade, caseId=identity.case_id,
                    studentKey=f"{identity.grade}_{identity.case_id}")
    else:
        body.update(teacherId=identity.teacher_id, teacherName=identity.teacher_name)
    return body


def _session_expired() -> HTTPException:
    # 訊息同 routers/identity.py 的 401，前端不必分辨是哪一支 API 回的。
    return HTTPException(status_code=401, detail="請重新登入")


@router.post("/api/auth/heartbeat", dependencies=[Depends(get_current_identity)])
def heartbeat(response: Response, authorization: str | None = Header(default=None)) -> dict:
    """使用者還在操作時由前端定期呼叫，延長登入；閒置 30 分鐘、或登入滿 8 小時就失效。

    get_current_identity 先擋掉無效、過期或帳號已刪除的 token；
    UPDATE 本身也只更新未過期的 token，檢查到更新之間剛好過期也會回 401。
    回傳格式同 /api/auth/me 的 expiresAt／expiresIn，前端用 expiresIn 重排自動登出。
    """
    response.headers["Cache-Control"] = "no-store"
    token = extract_bearer_token(authorization)
    now = datetime.now(timezone.utc)
    try:
        extended = writes.extend_login_session(
            token, now, SESSION_IDLE_TIMEOUT, SESSION_MAX_LIFETIME
        )
        row = queries.fetch_login_session(token) if extended else None
    except Exception as exc:
        raise db_error(exc) from exc

    if row is None:
        raise _session_expired()
    expires_at = row["expires_at"]
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    remaining = int((expires_at - now).total_seconds())
    # 防呆：資料異常（例如 created_at 被改過）時，8 小時上限可能早於現在，算出來已經過期。
    if remaining <= 0:
        raise _session_expired()
    return {"expiresAt": format_datetime(expires_at), "expiresIn": remaining}
