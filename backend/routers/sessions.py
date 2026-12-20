"""接收 Unity GameData 並建立遊戲場次。"""

from __future__ import annotations

import json
import logging
import math
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid5

import pymysql
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, ConfigDict, field_validator

import queries
import score_ticket
import writes
from assets_used import ASSETS_USED_GAMES, normalize_assets_used
from converters import normalize_game_type_for_db, to_float, to_int
from models import GameItem, GameListResponse
from routers.identity import Identity, get_current_identity, require_student

logger = logging.getLogger(__name__)

router = APIRouter(tags=["sessions"])

KNOWN_GAME_NAMES = frozenset({"DCCS", "DAT", "EFT", "IM", "TGame"})
# 指令出擊沒有雙人模式。勇闖迷宮雙人模式可在第 3 關後返回選單，須寫入成績以顯示 50% 進度。
DOUBLE_CAPABLE_GAMES = frozenset({"DCCS", "DAT", "EFT", "TGame"})
# 由 submissionId 推導場次 UUID 用的固定命名空間（uuid5）。改了它，已寫入的場次
# 重送時就推導不出同一個 UUID，會多寫一列 —— 不要改。
SUBMISSION_SESSION_NAMESPACE = UUID("6f1c2a4e-8b3d-4e5f-9a7b-1c2d3e4f5a6b")
# 由雙人局的兩位學生與 submissionId 推導 pair_id 用的固定命名空間（uuid5，#196）。
# 改了它，之後寫入的雙人場次就和已寫入的搭檔那一筆對不起來 —— 不要改。
PAIR_NAMESPACE = UUID("e83fbe25-fea0-452c-a756-1f349495500c")
# 以下上限只擋不可能出現的值；正常遊戲送出的成績都在範圍內。
MAX_STAGE = 6
MAX_SESSION_MS = 2 * 60 * 60 * 1000
# 裝置時鐘快多少都收，時間會校正（見 shift_future_times）；快超過這個值才記警告。
CLOCK_SKEW_WARNING = timedelta(minutes=5)
# 用 sentAt 算出的裝置時鐘偏差小於這個值就不校正：差的多半是網路延遲，不是時鐘不準。
CLOCK_OFFSET_TOLERANCE = timedelta(minutes=1)
# 用 sentAt 校正後的結束時間早於這一天就不採用 sentAt（#55）：本系統這之前還沒有成績，
# 只有手寫、帶極端 sentAt 的請求會算出這種時間（例如西元 3000 年的 sentAt 會把起訖移到 1053 年）。
EARLIEST_CORRECTED_TIME = datetime(2020, 1, 1)
# MariaDB DATETIME 能存的最早年份。更早的時間寫入會失敗（回 500、前端當成可重送），先當成時間戳記無效。
MIN_DATETIME_YEAR = 1000
# 同一位學生、同一個「第幾天」、同一款遊戲的場次上限。可以重玩，所以放寬到 20，只擋灌資料。
MAX_SESSIONS_PER_DAY_GAME = 20
UNITY_CORE_STATS = (
    ("correct", "correct_count", to_int),
    ("wrong", "wrong_count", to_int),
    ("accuracy", "accuracy", to_float),
    ("duration", "duration", to_float),
    ("stage", "stage", to_int),
)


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
    # 前端為每一局產生一次的 UUID；逾時後重送同一筆時沿用。後端用「學生身分 +
    # submissionId」推導場次 UUID（見 submission_session_id），重複寫入撞主鍵就當作
    # 已收過（見 create_session）。必填：沒帶的話每次送出都會多一列。
    # 雙人局兩位玩家送同一個 submissionId，後端用它和兩位學生推導 pair_id（見 derive_pair_id）。
    # 前端不再送 pairId（#196）；舊前端送了也會被忽略。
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


class InvalidTimestampError(ValueError):
    """Unity timestamp 無法轉為可寫入的 datetime。"""


class OutOfRangeError(ValueError):
    """數值是數字，但超出這個欄位可能出現的範圍。"""


def parse_game_name(lesson_id: str) -> str:
    stripped = lesson_id.strip()
    if not stripped:
        raise ValueError("lessonId 不可為空")
    if "_" not in stripped:
        return stripped
    return stripped.rsplit("_", 1)[-1]


def ms_to_datetime(ms: int) -> datetime:
    """將 Unix 毫秒轉成 MariaDB 使用的 UTC naive datetime。DATETIME 存不下的年份也算無效。"""
    try:
        value = datetime.fromtimestamp(ms / 1000, tz=timezone.utc).replace(tzinfo=None)
    except (ValueError, OverflowError, OSError) as exc:
        raise InvalidTimestampError("時間戳記無效") from exc
    if value.year < MIN_DATETIME_YEAR:
        raise InvalidTimestampError("時間戳記無效")
    return value


def shift_future_times(
    start_time: datetime, end_time: datetime, now: datetime
) -> tuple[datetime, datetime, timedelta]:
    """結束時間晚於伺服器現在時，把起訖一起往回平移到收件時間，時長不變。

    成績不能重收，所以裝置時鐘快也不拒絕。回傳 (開始, 結束, 平移量)；沒有平移時平移量是 0。
    有帶 sentAt 的成績已先用 device_clock_offset 校正過，通常不會再走到這裡的平移；
    這裡是給沒帶 sentAt 的舊前端，以及 sentAt 不可信時的最後一道。
    沒帶 sentAt 時，時鐘慢的裝置和隔天才補送的舊成績分不出來，照原值存；
    時鐘快的裝置上，前半場補送成功的時間若晚於後半場，前半的開始時間會排到
    後半之後，老師端就不會把這兩筆合併成一局。
    """
    skew = end_time - now
    if skew <= timedelta(0):
        return start_time, end_time, timedelta(0)
    return start_time - skew, now, skew


def device_clock_offset(
    sent_at_ms: int | None, end_time: datetime, now: datetime
) -> timedelta:
    """裝置時鐘比伺服器慢多少（快則為負）。起訖加上它就是伺服器時鐘上的時間。

    sentAt 是送出當下的裝置時間，和伺服器現在的差就是裝置時鐘的偏差（外加網路延遲）。
    這樣分得出「時鐘慢 30 分鐘、剛玩完就送」（偏差 30 分鐘，要校正）和
    「時鐘正常、30 分鐘前玩完現在才補送」（偏差約 0，不動）。
    以下情況回 0，不校正：沒帶 sentAt、sentAt 無效、sentAt 早於結束時間（不可能，資料不可信）、
    偏差小於 CLOCK_OFFSET_TOLERANCE、校正後的結束時間早於 EARLIEST_CORRECTED_TIME（sentAt 遠在未來，不可信）。
    已知限制：玩的時候和補送的時候裝置時鐘不一樣（例如中間被對時），校正量會是錯的。
    """
    if sent_at_ms is None:
        return timedelta(0)
    try:
        sent_at = ms_to_datetime(sent_at_ms)
    except InvalidTimestampError:
        return timedelta(0)
    if sent_at < end_time:
        return timedelta(0)
    offset = now - sent_at
    if abs(offset) < CLOCK_OFFSET_TOLERANCE:
        return timedelta(0)
    # 不寫成 end_time + offset：sentAt 是西元 9999 年時會算出西元 1 年以前，datetime 直接 OverflowError。
    if offset < EARLIEST_CORRECTED_TIME - end_time:
        return timedelta(0)
    return offset


def format_level_accuracy(value: Any) -> str | None:
    """將每關正確率轉為逗號分隔的 0–1 字串，最多包含六關。"""
    if value is None:
        return None
    if isinstance(value, str):
        parts = [part.strip() for part in value.split(",")]
    elif isinstance(value, (list, tuple)):
        parts = [str(part).strip() for part in value]
    else:
        parts = [str(value).strip()]

    numbers: list[str] = []
    for part in parts:
        if part == "":
            continue
        try:
            number = float(part)
        except (TypeError, ValueError) as exc:
            raise ValueError("levelAccuracy 必須是 0 到 1 的數字") from exc
        if number != number or number < 0 or number > 1:
            raise ValueError("levelAccuracy 必須是 0 到 1 的數字")
        numbers.append(f"{round(number, 4):.4f}")
    if not numbers:
        return None
    if len(numbers) > 6:
        raise ValueError("levelAccuracy 最多 6 關")
    return ",".join(numbers)


def optional_float(value: Any, name: str) -> float | None:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} 必須是數字") from exc
    if not math.isfinite(number) or number < 0:
        raise ValueError(f"{name} 必須是不小於 0 的數字")
    return number


def optional_duration_ms(value: Any, name: str) -> float | None:
    number = optional_float(value, name)
    if number is not None and number > MAX_SESSION_MS:
        raise OutOfRangeError(f"{name} 超過單場時長上限")
    return number


def check_core_stat_ranges(game_name: str, stats: dict[str, Any]) -> None:
    if not 0 <= stats["accuracy"] <= 1:
        raise OutOfRangeError(f"{game_name}_accuracy 必須是 0 到 1")
    for suffix, column in (("correct", "correct_count"), ("wrong", "wrong_count")):
        if stats[column] < 0:
            raise OutOfRangeError(f"{game_name}_{suffix} 不可為負數")
    if not 0 <= stats["stage"] <= MAX_STAGE:
        raise OutOfRangeError(f"{game_name}_stage 必須是 0 到 {MAX_STAGE}")
    if not 0 <= stats["duration"] <= MAX_SESSION_MS:
        raise OutOfRangeError(f"{game_name}_duration 必須是 0 到 {MAX_SESSION_MS} 毫秒")


def optional_ratio(value: Any) -> float | None:
    number = optional_float(value, "aimRatio")
    if number is not None and number > 1:
        raise ValueError("aimRatio 必須是 0 到 1")
    return number


def optional_count(value: Any, name: str = "questionCount") -> int | None:
    number = optional_float(value, name)
    if number is None:
        return None
    if not number.is_integer():
        raise ValueError(f"{name} 必須是整數")
    return int(number)


def format_levels_played(value: Any) -> str | None:
    """玩過的關卡轉成由小到大、逗號分隔的字串（例如 "1,2,3"）。沒有關卡時是 None。"""
    if value is None:
        return None
    parts = value if isinstance(value, (list, tuple)) else str(value).split(",")
    levels: set[int] = set()
    for part in parts:
        text = str(part).strip()
        if text == "":
            continue
        if not (text.isascii() and text.isdigit()) or not 1 <= int(text) <= MAX_STAGE:
            raise ValueError(f"DCCS_levelsPlayed 必須是 1 到 {MAX_STAGE} 的關卡")
        levels.add(int(text))
    return ",".join(str(level) for level in sorted(levels)) or None


def dccs_detail_stats(stats: list[UnityStat]) -> dict[str, Any]:
    """DCCS 另送的細項（#195），欄位見 queries.DCCS_DETAIL_COLUMNS。沒帶的存 NULL；有帶就要合格。"""
    by_name = {item.apiname: item.value for item in stats}
    result: dict[str, Any] = {}
    for column in queries.DCCS_DETAIL_COLUMNS:
        key = f"DCCS_{column}"
        if key not in by_name:
            continue
        if column == "levelsPlayed":
            result[column] = format_levels_played(by_name[key])
        else:
            result[column] = optional_count(by_name[key], key)
    return result


def unity_core_stats(game_name: str, stats: list[UnityStat]) -> dict[str, Any]:
    by_name = {item.apiname: item.value for item in stats}
    result: dict[str, Any] = {}
    for suffix, column, cast in UNITY_CORE_STATS:
        key = f"{game_name}_{suffix}"
        if key not in by_name:
            raise ValueError(f"缺少必要統計：{key}")
        try:
            result[column] = cast(by_name[key])
        except ValueError as exc:
            raise ValueError(f"{key} 必須是數字") from exc
    check_core_stat_ranges(game_name, result)
    level_key = f"{game_name}_levelAccuracy"
    if level_key in by_name:
        result["level_accuracy"] = format_level_accuracy(by_name[level_key])
    optional_fields = (
        ("avgReactionMs", "avg_reaction_ms", lambda value: optional_duration_ms(value, "avgReactionMs")),
        ("questionCount", "question_count", optional_count),
        ("aimRatio", "aim_ratio", optional_ratio),
        ("focusMs", "focus_ms", lambda value: optional_duration_ms(value, "focusMs")),
    )
    for suffix, column, cast in optional_fields:
        key = f"{game_name}_{suffix}"
        if key in by_name:
            result[column] = cast(by_name[key])
    return result


def normalize_submission_id(value: str) -> str:
    """submissionId 必須是 UUID；統一成小寫標準格式，重送時大小寫不同也認得出來。"""
    try:
        return str(UUID(value.strip()))
    except (AttributeError, ValueError) as exc:
        raise ValueError("submissionId 格式錯誤") from exc


def submission_session_id(data: UnityGamePayload) -> str:
    """由學生身分與 submissionId 推導場次 UUID。

    不直接拿 submissionId 當 uuid：assessment_result 主鍵是 (grade, case_id, school, uuid)，
    別的學生送同一個 submissionId 不會撞主鍵，會出現兩列同 uuid；而報表
    （queries.fetch_game_stats_by_uuids）把 uuid 當全域唯一，會配錯學生的成績。
    uuid5 是確定性的：同一位學生重送得到同一個 UUID（撞主鍵 → 冪等），
    不同學生得到不同 UUID。用 JSON 陣列編碼身分欄位，欄位內容含分隔符也不會混淆。
    """
    submission_id = normalize_submission_id(data.submissionId)
    name = json.dumps([data.grade, data.caseId, data.school, submission_id], ensure_ascii=False)
    return str(uuid5(SUBMISSION_SESSION_NAMESPACE, name))


def derive_pair_id(data: UnityGamePayload, partner: Identity) -> str:
    """雙人局的 pair_id（#196）：由場域、兩位學生與這一局的 submissionId 推導。

    同一局兩位玩家各送一筆，兩筆的 submissionId 相同、搭檔互為對方，推導出同一個 pair_id；
    兩位學生排序後再編碼，誰先送都一樣。搭檔來自 X-Partner-Authorization，已確認同場域。
    同一位學生同一個 submissionId 只會有一列（場次 UUID 由它推導），所以一個 pair_id
    每位學生最多一列，同一對學生玩的不同局不會併在一起。
    uuid5 只露出雜湊值，回應與匯出裡看不到學生身分或登入帳號（ADR-0004）。
    """
    players = sorted([[data.grade, data.caseId], [partner.grade, partner.case_id]])
    name = json.dumps(
        [data.school, players, normalize_submission_id(data.submissionId)], ensure_ascii=False
    )
    return str(uuid5(PAIR_NAMESPACE, name))


def persist_unity_session(
    payload: UnityGameDataRequest, partner: Identity | None = None
) -> SessionAcceptResponse:
    """寫入一筆成績。雙人局要帶 partner（create_session 驗過的搭檔），用來推導 pair_id。"""
    game_name = parse_game_name(payload.lessonId)
    if game_name not in KNOWN_GAME_NAMES:
        raise ValueError(f"不支援的遊戲：{game_name}")

    db_game_type = normalize_game_type_for_db(game_name)
    if db_game_type is None:
        raise ValueError(f"不支援的遊戲：{game_name}")

    data = payload.data
    start_time = ms_to_datetime(data.startTime)
    end_time = ms_to_datetime(data.endTime)
    if end_time < start_time:
        raise ValueError("endTime 不可早於 startTime")
    if end_time - start_time > timedelta(milliseconds=MAX_SESSION_MS):
        raise OutOfRangeError("單場時長超過上限")
    # 伺服器收到這筆成績的時間，存進 assessment_result.received_at（#140）。
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    clock_offset = device_clock_offset(payload.sentAt, end_time, now)
    start_time += clock_offset
    end_time += clock_offset
    start_time, end_time, clock_skew = shift_future_times(start_time, end_time, now)

    mode = data.mode
    if mode == "double" and game_name not in DOUBLE_CAPABLE_GAMES:
        raise ValueError("雙人版僅支援 DAT／DCCS／EFT／TGame")
    if mode == "double" and partner is None:
        raise ValueError("雙人版要有搭檔")
    pair_id = derive_pair_id(data, partner) if mode == "double" else None

    stats = unity_core_stats(game_name, data.stats)
    if game_name == "DCCS":
        stats.update(dccs_detail_stats(data.stats))
    if game_name in ASSETS_USED_GAMES:
        stats["assets_used"] = normalize_assets_used(game_name, data.assets)
    derived_session_id = submission_session_id(data)
    # 格式都檢查過之後、查場次數與寫入之前驗票：沒有這位學生開局拿的票就不收（#147）。
    # 身分已在 create_session 確認等於登入的學生。回傳的簽發時間是開局時的伺服器時間（#140）。
    ticket_issued_at = score_ticket.verify(
        payload.ticket,
        grade=data.grade,
        case_id=data.caseId,
        school=data.school,
        game=game_name,
        submission_id=normalize_submission_id(data.submissionId),
        now=datetime.now(timezone.utc),
    )
    # 總校正量：正值是往後移（裝置時鐘慢），負值是往前移（裝置時鐘快）。
    correction = clock_offset - clock_skew
    # 收件時間、校正秒數、開局票簽發時間都由後端填，不收前端傳來的值（#140）。
    receipt = {
        "received_at": now,
        "clock_correction_seconds": round(correction.total_seconds()),
        "ticket_issued_at": ticket_issued_at,
    }
    if abs(correction) > CLOCK_SKEW_WARNING:
        logger.warning(
            "裝置時鐘%s %d 秒，起訖時間已校正：sessionId=%s school=%s grade=%s caseId=%s",
            "慢" if correction > timedelta(0) else "快", abs(correction).total_seconds(),
            derived_session_id, data.school, data.grade, data.caseId,
        )
    try:
        # 場次上限在寫入的同一個交易裡檢查（#192）；已寫入的那一場重送或由第 3 關更新為第 6 關，不算新的一場。
        session_id = writes.insert_session_with_stats(
            session_id=derived_session_id,
            grade=data.grade,
            case_id=data.caseId,
            school=data.school,
            start_time=start_time,
            game_type=db_game_type,
            current_day=data.currentDay,
            end_time=end_time,
            stats=stats,
            mode=mode,
            pair_id=pair_id,
            receipt=receipt,
            day_limit=MAX_SESSIONS_PER_DAY_GAME,
        )
    except pymysql.IntegrityError as exc:
        if not (exc.args and exc.args[0] == 1062):
            raise
        # 場次 UUID 由學生身分 + submissionId 推導，撞到的是這位學生同一個 submissionId 已寫入的列：
        # 中場先送的第 3 關（現在送來第 6 關就更新），或回應逾時後重送的同一筆（不動）。
        # UUID 不含遊戲：那一列是另一款遊戲時，upgrade_session_stats 丟 SubmissionGameMismatch（#192）。
        upgraded = writes.upgrade_session_stats(
            session_id=derived_session_id,
            grade=data.grade,
            case_id=data.caseId,
            school=data.school,
            game_type=db_game_type,
            end_time=end_time,
            stats=stats,
            receipt=receipt,
        )
        logger.info(
            "同一場已存在，%s：sessionId=%s",
            "更新為較高關卡的成績" if upgraded else "視為已接收",
            derived_session_id,
        )
        return SessionAcceptResponse(sessionId=derived_session_id)
    return SessionAcceptResponse(sessionId=session_id)


@router.post("/api/sessions", response_model=SessionAcceptResponse, status_code=201)
def create_session(
    payload: UnityGameDataRequest,
    identity: Identity = Depends(require_student),
    x_partner_authorization: str | None = Header(default=None),
) -> SessionAcceptResponse:
    data = payload.data
    if (identity.grade, identity.case_id, identity.school) != (data.grade, data.caseId, data.school):
        raise HTTPException(status_code=403, detail="成績身分與登入學生不符")
    partner: Identity | None = None
    if data.mode == "double":
        partner = get_current_identity(x_partner_authorization)
        if partner.subject_type != "student":
            raise HTTPException(status_code=403, detail="搭檔必須是學生")
        if (partner.grade, partner.case_id, partner.school) == (
            identity.grade, identity.case_id, identity.school
        ):
            raise HTTPException(status_code=400, detail="搭檔不可是本人")
        # 用 400 而不是 403：前端把 403 當成可重試，這筆會一直補送、擋住後面的成績。
        # 雙人登入已擋下不同場域的兩位，正常走不到這裡（#196）。
        if partner.school != identity.school:
            raise HTTPException(status_code=400, detail="搭檔必須是同一個場域的學生")
    try:
        response = persist_unity_session(payload, partner)
    except InvalidTimestampError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OutOfRangeError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except score_ticket.TicketError as exc:
        # 用 400 而不是 403：前端把 403 當成可重試，補送會卡在這筆、擋住後面的成績；
        # 400 會被移到被退回清單。同一台電腦有人埋假成績時會出現在這裡。
        logger.warning(
            "成績票不符，拒收：%s school=%s grade=%s caseId=%s submissionId=%s",
            exc, data.school, data.grade, data.caseId, data.submissionId,
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except writes.DayLimitReached as exc:
        # 用 409 而不是 429：DCCS 補送佇列把 429 當成暫時失敗，會一直重送並卡住後面的成績。
        raise HTTPException(status_code=409, detail="這一天這款遊戲的場次已達上限") from exc
    except writes.SubmissionGameMismatch as exc:
        # 409：前端（shared/score-outbox.js、DCCS 的 client.js）把它當成永久拒絕，移到被退回清單，不會重送。
        logger.warning(
            "submissionId 已用在另一款遊戲，拒收：lessonId=%s school=%s grade=%s caseId=%s submissionId=%s",
            payload.lessonId, data.school, data.grade, data.caseId, data.submissionId,
        )
        raise HTTPException(
            status_code=409, detail="這個 submissionId 已經用在另一款遊戲的成績"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except pymysql.IntegrityError as exc:
        if exc.args and exc.args[0] == 1452:
            # 外鍵拒絕寫入：這位學生不在 student 表。正常走不到，上面已確認成績身分就是登入的學生；
            # 留著處理學生在請求途中被刪除的情況。寫成績不會替他建回來（#157）。
            logger.warning(
                "學生不在 student 表，拒絕寫入：%s_%s school=%s",
                payload.data.grade, payload.data.caseId, payload.data.school,
            )
            raise HTTPException(
                status_code=400, detail="找不到這位學生，成績沒有存進系統"
            ) from exc
        logger.exception("資料庫完整性檢查失敗")
        raise HTTPException(status_code=500, detail="資料庫寫入失敗") from exc
    except Exception as exc:
        logger.exception("資料庫寫入失敗")
        raise HTTPException(status_code=500, detail="資料庫寫入失敗") from exc

    logger.info("寫入 Unity 場次：sessionId=%s", response.sessionId)
    return response


@router.post("/api/sessions/ticket", response_model=TicketResponse)
def create_ticket(
    payload: TicketRequest, identity: Identity = Depends(require_student)
) -> TicketResponse:
    """學生開一局時拿成績票（#147）。票綁這位學生、這款遊戲與這一局的 submissionId，不寫資料庫。"""
    if payload.gameId not in KNOWN_GAME_NAMES:
        raise HTTPException(status_code=400, detail="不支援的遊戲類型")
    try:
        submission_id = normalize_submission_id(payload.submissionId)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TicketResponse(ticket=score_ticket.issue(
        grade=identity.grade,
        case_id=identity.case_id,
        school=identity.school,
        game=payload.gameId,
        submission_id=submission_id,
        now=datetime.now(timezone.utc),
    ))


@router.get("/api/games", response_model=GameListResponse)
def list_games() -> GameListResponse:
    """遊戲大廳使用的靜態遊戲清單。公開端點，不包含學生資料。

    使用 KNOWN_GAME_NAMES／DOUBLE_CAPABLE_GAMES 作為來源。
    前端使用此清單，避免重複設定而與後端不同步。
    """
    return GameListResponse(
        games=[
            GameItem(gameType=name, doubleCapable=name in DOUBLE_CAPABLE_GAMES)
            for name in sorted(KNOWN_GAME_NAMES)
        ]
    )
