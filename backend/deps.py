"""每次 API 請求驗證身分用的 FastAPI 依賴（Depends）。

get_current_identity 用 Authorization 標頭的登入 token 查出 Identity（老師或學生）；
require_teacher／require_student 限定角色；require_same_school 與
require_own_student_or_same_school_teacher 檢查能不能查這個場域、這位學生。
需要登入的 router 都從這裡取，不放在任何 router 裡。

見 ../docs/adr/0004-teacher-student-password-login.md。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, Header, HTTPException

import queries


# 每次 raise 都要建新的例外物件：重複 raise 同一個模組層級實例，Python 會把每次的
# traceback 接在它的 __traceback__ 上，記憶體只增不減，frame 還會留住請求的區域變數。
def not_authenticated() -> HTTPException:
    return HTTPException(status_code=401, detail="請重新登入")


def as_utc(value: datetime) -> datetime:
    """資料庫的 DATETIME 沒有時區，補上 UTC。"""
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _forbidden() -> HTTPException:
    return HTTPException(status_code=403, detail="無權查看其他場域資料")


@dataclass(frozen=True)
class Identity:
    subject_type: str  # "teacher" | "student"
    teacher_id: int | None = None
    teacher_name: str | None = None
    grade: str | None = None
    case_id: str | None = None
    school: str | None = None
    expires_at: datetime | None = None


def extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization[len("Bearer ") :].strip()
    return token or None


def get_current_identity(authorization: str | None = Header(default=None)) -> Identity:
    token = extract_bearer_token(authorization)
    if token is None:
        raise not_authenticated()

    row = queries.fetch_login_session(token)
    if row is None:
        raise not_authenticated()

    expires_at = as_utc(row["expires_at"])
    if expires_at <= datetime.now(timezone.utc):
        raise not_authenticated()

    if row["subject_type"] == "teacher":
        # 姓名與場域跟登入一起查出來（queries.fetch_login_session 的 LEFT JOIN）；老師列已不在就是 None。
        if row.get("teacher_name") is None:
            raise not_authenticated()
        return Identity(
            subject_type="teacher",
            teacher_id=row["teacher_id"],
            teacher_name=row["teacher_name"],
            school=row["teacher_school"],
            expires_at=expires_at,
        )

    if row["subject_type"] != "student" or not all(row.get(key) for key in ("grade", "case_id", "school")):
        raise not_authenticated()
    return Identity(
        subject_type="student", grade=row["grade"], case_id=row["case_id"],
        school=row["school"], expires_at=expires_at,
    )


def require_teacher(identity: Identity = Depends(get_current_identity)) -> Identity:
    if identity.subject_type != "teacher":
        raise _forbidden()
    return identity


def require_student(identity: Identity = Depends(get_current_identity)) -> Identity:
    if identity.subject_type != "student":
        raise _forbidden()
    return identity


def require_same_school(identity: Identity, school: str) -> None:
    """老師只能查詢自己的場域。學生使用 require_own_student_or_same_school_teacher 驗證。"""
    if identity.school != school:
        raise _forbidden()


def require_own_student_or_same_school_teacher(
    identity: Identity, grade: str, case_id: str, school: str
) -> None:
    """/report 的授權規則：

    老師查詢時，學生的 school 須與老師的 school 相同。
    學生查詢時，grade／case_id／school 須與登入學生相同。
    """
    if identity.subject_type == "teacher":
        require_same_school(identity, school)
        return
    if (identity.grade, identity.case_id, identity.school) != (grade, case_id, school):
        raise _forbidden()
