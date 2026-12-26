"""帳號與密碼登入、登出端點。

登入表單只包含帳號與密碼，不選擇場域，見 ../docs/adr/0004-teacher-student-password-login.md。
teacher.name 僅在 school 內唯一，studentKey（grade_caseId）也可能在不同場域重複。
teacher／student 表各有全域唯一的 account，登入使用此欄位查詢，見 schema.sql。

帳號密碼的核對在 login.py；deps.py 提供 Identity／get_current_identity 等依賴，驗證每次 API 請求的身分。
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse

import writes
from auth import SESSION_IDLE_TIMEOUT, SESSION_MAX_LIFETIME, TOKEN_TTL, generate_token
from converters import format_datetime
from deps import Identity, extract_bearer_token, get_current_identity
from login import authenticate_student, authenticate_teacher, login_failed
from models import (
    LoginRequest,
    StudentLoginResponse,
    StudentPairLoginRequest,
    StudentPairLoginResponse,
    TeacherLoginResponse,
)

router = APIRouter(tags=["auth"])


def _token_lifetime_seconds() -> int:
    return int(TOKEN_TTL.total_seconds())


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
def teacher_login(payload: LoginRequest) -> TeacherLoginResponse:
    teacher = authenticate_teacher(payload.account.strip(), payload.password)

    token = generate_token()
    expires_at = datetime.now(timezone.utc) + TOKEN_TTL
    # 新登入接手：同帳號原本的登入失效（見 ../docs/adr/0005-block-duplicate-login.md）。
    try:
        writes.replace_login_session(
            token, "teacher", expires_at,
            teacher_id=teacher["teacher_id"], password_hash=teacher["password_hash"],
        )
    except writes.PasswordChanged:
        raise login_failed() from None

    return TeacherLoginResponse(
        token=token,
        teacherId=teacher["teacher_id"],
        teacherName=teacher["name"],
        school=teacher["school"],
        expiresAt=format_datetime(expires_at),
        expiresIn=_token_lifetime_seconds(),
    )


@router.post("/api/auth/student/login", response_model=StudentLoginResponse)
def student_login(payload: LoginRequest) -> StudentLoginResponse:
    student = authenticate_student(payload.account.strip(), payload.password)

    token = generate_token()
    expires_at = datetime.now(timezone.utc) + TOKEN_TTL
    # 新登入接手：同帳號原本的登入失效（見 ../docs/adr/0005-block-duplicate-login.md）。
    try:
        writes.replace_login_session(
            token, "student", expires_at,
            grade=student["grade"], case_id=student["case_id"], school=student["school"],
            password_hash=student["password_hash"],
        )
    except writes.PasswordChanged:
        raise login_failed() from None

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
    # 新登入接手兩位，在同一個交易內完成（見 ../docs/adr/0005-block-duplicate-login.md）。
    try:
        writes.replace_student_login_sessions(
            [(token, *key, student["password_hash"]) for token, key, student in zip(tokens, keys, students)],
            expires_at,
        )
    except writes.PasswordChanged as exc:
        return _pair_login_error(exc.player, login_failed())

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
    writes.delete_login_session(token)


@router.get("/api/auth/me")
def auth_me(identity: Identity = Depends(get_current_identity)) -> dict:
    """由有效登入紀錄取得身分，不接受前端宣告角色或學生欄位。

    Cache-Control: no-store 由 main.py 的 add_response_headers 加（所有 /api/ 回應都有），401 的回應也帶得到。
    """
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
    # 訊息同 deps.py 的 401，前端不必分辨是哪一支 API 回的。
    return HTTPException(status_code=401, detail="請重新登入")


@router.post("/api/auth/heartbeat", dependencies=[Depends(get_current_identity)])
def heartbeat(authorization: str | None = Header(default=None)) -> dict:
    """使用者還在操作時由前端定期呼叫，延長登入；閒置 30 分鐘、或登入滿 8 小時就失效。

    get_current_identity 先擋掉無效、過期或帳號已刪除的 token；
    UPDATE 本身也只更新未過期的 token，檢查到更新之間剛好過期（或被登出）也會回 401。
    延長時一併拿回新的到期時間，不再另外查一次登入（#192）。
    回傳格式同 /api/auth/me 的 expiresAt／expiresIn，前端用 expiresIn 重排自動登出。
    """
    token = extract_bearer_token(authorization)
    now = datetime.now(timezone.utc)
    expires_at = writes.extend_login_session(
        token, now, SESSION_IDLE_TIMEOUT, SESSION_MAX_LIFETIME
    )
    if expires_at is None:
        raise _session_expired()
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    remaining = int((expires_at - now).total_seconds())
    # 防呆：資料異常（例如 created_at 被改過）時，8 小時上限可能早於現在，算出來已經過期。
    if remaining <= 0:
        raise _session_expired()
    return {"expiresAt": format_datetime(expires_at), "expiresIn": remaining}
