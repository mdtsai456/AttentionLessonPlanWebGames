"""所有 API 請求與回應模型。"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class SessionItem(BaseModel):
    sessionId: str
    gameType: str
    mode: str  # "single" | "double"；取自 assessment_result.mode
    currentDay: int
    startTime: str
    endTime: str


class SessionsResponse(BaseModel):
    studentKey: str
    grade: str
    caseId: str
    school: str
    sessions: list[SessionItem] = Field(default_factory=list)


class GameStats(BaseModel):
    correctCount: int
    wrongCount: int
    accuracy: float
    duration: float  # 毫秒
    stage: int  # 本場實際作答題數／關卡數
    levelAccuracy: list[float] | None = None  # 第 1 關起，每一關的正確率（0–1）
    avgReactionMs: float | None = None
    questionCount: int | None = None  # 指令出擊不送出此欄位。
    aimRatio: float | None = None  # 動物追擊令：準心瞄準時間 ÷ 有效遊戲時間。
    focusMs: float | None = None  # 動物追擊令：準心與目標重疊的累計時間。


class PlayRecord(SessionItem):
    stats: GameStats | None = None


class GameSummary(BaseModel):
    gameType: str
    mode: str  # 該彙總列的模式；(gameType, mode) 為分組鍵
    sessionCount: int
    totalCorrect: int
    totalWrong: int
    avgAccuracy: float
    totalDuration: float


class TrendPoint(BaseModel):
    time: str
    value: int | float  # 計數保持 int，accuracy 保持 float


class TrendItem(BaseModel):
    type: str  # 指標識別名稱：correctCount／wrongCount／accuracy。
    stats: list[TrendPoint] = Field(default_factory=list)


class GameTrend(BaseModel):
    gameType: str
    mode: str  # 該趨勢群的模式
    items: list[TrendItem] = Field(default_factory=list)


class StudentReportResponse(BaseModel):
    studentKey: str
    grade: str
    caseId: str
    school: str
    totalSessions: int
    records: list[PlayRecord] = Field(default_factory=list)
    summaryByGame: list[GameSummary] = Field(default_factory=list)
    trends: list[GameTrend] = Field(default_factory=list)


class StudentListItem(BaseModel):
    studentKey: str
    grade: str
    caseId: str
    school: str  # 此欄位是主鍵的一部分。不同場域的 G1_S03 代表不同學生。
    sessionCount: int  # 含未完成的場次
    lastPlayedAt: str | None = None  # MAX(start_time)；零場次為 None


class StudentListResponse(BaseModel):
    school: str | None = None  # 一律是登入老師的場域；查詢沒帶 school 時也會填上
    studentCount: int
    students: list[StudentListItem] = Field(default_factory=list)


# 參照資料：場域與老師名錄，用於選單式登入。


class SchoolItem(BaseModel):
    school: str  # 場域識別字串，等同 student.school。前端後續請求須傳回相同值。
    displayName: str  # 下拉選單的顯示文字，可與 school 相同。


class SchoolListResponse(BaseModel):
    schools: list[SchoolItem] = Field(default_factory=list)


class TeacherItem(BaseModel):
    teacherId: int
    name: str


class TeacherListResponse(BaseModel):
    school: str  # 回顯路徑參數
    teachers: list[TeacherItem] = Field(default_factory=list)


class TeacherStudentsResponse(BaseModel):
    teacherId: int
    teacherName: str
    school: str
    studentCount: int  # 由 Python 計算，等於 students 的長度。
    students: list[StudentListItem] = Field(default_factory=list)


class UnlockLoginResponse(BaseModel):
    # 解除前這個帳號是否正被鎖定。沒被鎖也回 200，畫面據此顯示不同訊息。
    wasLocked: bool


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


class RejectedScoreReportResponse(BaseModel):
    """POST /api/sessions/rejections：recorded 為 False 表示這位學生沒處理的回報已達上限，這次沒存。"""

    recorded: bool


class RejectedScoreItem(BaseModel):
    """老師平台列出的一筆被退回的成績（#139）。只有「誰、哪一款、為什麼」，沒有成績內容。"""

    id: int
    studentKey: str  # grade_caseId，和學生下拉選單的 value 相同；不帶登入帳號（ADR-0004）
    gameType: str
    mode: str  # "single" | "double"
    currentDay: int | None = None  # 成績上寫的第幾天；格式不對時為 None
    stage: int | None = None  # 打到第幾關；格式不對時為 None
    playedAt: str | None = None  # 成績上寫的結束時間（裝置時鐘，未校正，只供參考）
    status: int | None = None  # 後端退回時的 HTTP 狀態碼
    reason: str | None = None  # 後端退回時的原因（錯誤訊息）
    reportedAt: str  # 伺服器第一次收到回報的時間（UTC）


class RejectedScoreListResponse(BaseModel):
    school: str
    rejected: list[RejectedScoreItem] = Field(default_factory=list)  # 新到舊，最多 MAX_LISTED 筆
    total: int  # 沒處理的總筆數（可能比 rejected 多）


class ResolveRejectedScoreResponse(BaseModel):
    # 這次才標記為已處理（False 表示之前已經有人處理過）。
    resolved: bool


class GameItem(BaseModel):
    gameType: str
    doubleCapable: bool


class GameListResponse(BaseModel):
    games: list[GameItem] = Field(default_factory=list)


# 成績（POST /api/sessions、POST /api/sessions/ticket）。


class UnityStat(BaseModel):
    model_config = ConfigDict(extra="ignore")

    apiname: str
    value: Any


class UnityGamePayload(BaseModel):
    model_config = ConfigDict(extra="ignore")

    grade: str
    caseId: str
    school: str
    currentDay: int

    @field_validator("currentDay")
    @classmethod
    def current_day_in_range(cls, value: int) -> int:
        if value < 1 or value > 24:
            raise ValueError("第幾天必須是 1 到 24")
        return value

    startTime: int
    endTime: int
    stats: list[UnityStat]
    mode: str = "single"
    pairId: str | None = None
    # 前端為每筆成績產生一次的 UUID；逾時後重送同一筆時沿用。後端用「學生身分 +
    # submissionId」推導場次 UUID（見 submission_session_id），重複寫入撞主鍵就當作
    # 已收過（見 create_session）。必填：沒帶的話每次送出都會多一列。
    submissionId: str
    # 這一局看到的素材圖（DAT／EFT，shared/assets-used.js 的快照，#154）。不在這裡驗證：
    # 格式不對只存 NULL，不能讓整筆成績被 422 退回。舊前端與暫存中的舊成績沒有這個欄位。
    assets: Any = None

    @field_validator("grade", "caseId", "school")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("不可為空白")
        return stripped

    @field_validator("mode")
    @classmethod
    def normalize_mode(cls, value: str) -> str:
        normalized = (value or "single").strip().lower()
        if normalized not in {"single", "double"}:
            raise ValueError("mode 必須是 single 或 double")
        return normalized


class UnityGameDataRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    lessonId: str
    data: UnityGamePayload
    # 送出當下的裝置時間（Unix 毫秒）。前端每次送出（含補送）都重新填，不跟著成績暫存。
    # 後端用它和伺服器時間的差算出裝置時鐘偏差（見 device_clock_offset）。舊前端不帶，照舊處理。
    sentAt: int | None = None
    # 開局時向 POST /api/sessions/ticket 拿的成績票（#147，見 score_ticket.py）。
    # 跟著成績暫存、補送時原樣送；沒有或不符時拒收（400）。
    ticket: str | None = None


class TicketRequest(BaseModel):
    gameId: str
    submissionId: str


class TicketResponse(BaseModel):
    ticket: str


class SessionAcceptResponse(BaseModel):
    sessionId: str
    message: str = "已接收"


# 同帳號雙分頁玩同一款遊戲的鎖定，見 docs/adr/0006-game-lock.md。


class GameLockRequest(BaseModel):
    gameId: str


class GameLockActionRequest(GameLockRequest):
    lockId: str


class GameLockResponse(BaseModel):
    lockId: str


# 帳號與密碼登入，見 docs/adr/0004-teacher-student-password-login.md。


# 長度上限：登入失敗會以帳號為鍵記在記憶體裡，也會對密碼跑一次 PBKDF2，
# 不設上限的話，任何人都能用超長字串耗盡記憶體與 CPU。
ACCOUNT_MAX_LENGTH = 64
PASSWORD_MAX_LENGTH = 256


class LoginRequest(BaseModel):
    """老師登入、學生登入與素材平台核對老師帳號共用。"""

    account: str = Field(max_length=ACCOUNT_MAX_LENGTH)
    password: str = Field(max_length=PASSWORD_MAX_LENGTH)


class StudentPairLoginRequest(BaseModel):
    """雙人登入：依序是學生 1、學生 2 的帳號密碼（issue #138）。"""

    students: list[LoginRequest] = Field(min_length=2, max_length=2)


class TeacherLoginResponse(BaseModel):
    token: str
    teacherId: int
    teacherName: str
    school: str
    expiresAt: datetime
    expiresIn: int  # 登入剩餘秒數；前端以本機收到回應的時間加上它計算到期，避開裝置時鐘誤差


class StudentLoginResponse(BaseModel):
    token: str
    studentKey: str
    grade: str
    caseId: str
    school: str
    expiresAt: datetime
    expiresIn: int  # 登入剩餘秒數；前端以本機收到回應的時間加上它計算到期，避開裝置時鐘誤差


class StudentPairLoginResponse(BaseModel):
    students: list[StudentLoginResponse]  # 順序同請求：學生 1、學生 2


class AttentionResponse(BaseModel):
    result: int  # 1 = 專心；0 = 不專心／資料過期／找不到
    subject: str | None = None  # 傳給手錶平台的受試者編號，例如 S001。
    reason: str | None = None
    source: str | None = None  # "mock" 表示 WATCH_PREDICT_MOCK 提供的模擬資料。


class AssetFiles(BaseModel):
    files: list[str] = Field(default_factory=list)  # 完整網址，圖片由瀏覽器直接向素材服務載入。


class GameAssets(BaseModel):
    assets: AssetFiles = Field(default_factory=AssetFiles)


class StudentAssetsResponse(BaseModel):
    """結構同素材服務的回應，但沒有帳號欄位（不轉 studentId）。網址路徑是素材服務給的，裡面有學生自己的帳號。"""

    # 這次有沒有向素材服務查成功。False：沒設定、連不上、回錯誤或學生沒有登入帳號。
    # 前端靠它分辨「老師沒上傳」和「素材服務出錯而改用內建圖片」，記進成績（#154）。
    available: bool = True
    DAT: GameAssets = Field(default_factory=GameAssets)
    EFT: GameAssets = Field(default_factory=GameAssets)


class AnalysisRecord(PlayRecord):
    pairId: str | None = None  # 雙人局的識別碼，同一局的兩位學生相同；單人為 None。
    # 以下由後端收件時記下，不受裝置時鐘影響（#140）。這些欄位上線前寫入的場次是 None。
    receivedAt: str | None = None  # 伺服器收到這筆成績（或第 6 關覆寫第 3 關）的時間
    clockCorrectionSeconds: int | None = None  # 起訖時間校正了幾秒；正值往後移（裝置時鐘慢），0 是沒校正
    # 裝置說斷線時開的局用頁面載入時預拿的票（#175）：ticketIssuedAt 早於真正開局，只能當下限。
    ticketIssuedAt: str | None = None  # 開局票的簽發時間，也就是開局時的伺服器時間


class AnalysisStudent(BaseModel):
    studentKey: str  # grade_caseId，例 G1_S01
    grade: str
    caseId: str
    sessionCount: int
    records: list[AnalysisRecord] = Field(default_factory=list)  # 開始時間由新到舊


class AnalysisExport(BaseModel):
    """GET /api/analysis/{老師帳號}+統編/records 的回應。不含老師姓名。"""

    probeId: str  # 老師帳號+統編，例 T001+02750963
    school: str
    generatedAt: str  # UTC，ISO 8601
    studentCount: int
    totalSessions: int
    students: list[AnalysisStudent] = Field(default_factory=list)


class AssetServiceStudent(BaseModel):
    account: str  # 登入帳號，例 S017；素材平台以它當資料夾名稱
    grade: str
    caseId: str


class AssetServiceLoginResponse(BaseModel):
    """POST /api/service/asset-login 的回應，只給帶金鑰的素材平台伺服器。"""

    teacherAccount: str  # 資料庫裡的寫法，例 T001；素材平台記進異動紀錄
    teacherName: str
    school: str
    students: list[AssetServiceStudent] = Field(default_factory=list)  # 依 grade、caseId 排序
