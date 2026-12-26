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

import queries
import score_ticket
import writes
from assets_used import normalize_assets_used
from converters import INT_MAX, INT_MIN, to_float, to_int
from games import (
    ASSET_GAMES,
    DB_TYPE_BY_ID,
    DOUBLE_CAPABLE_GAMES,
    KNOWN_GAME_NAMES,
    InvalidTimestampError,
    ms_to_datetime,
    normalize_submission_id,
    parse_game_name,
)
from models import (
    SessionAcceptResponse,
    TicketRequest,
    TicketResponse,
    UnityGameDataRequest,
    UnityGamePayload,
    UnityStat,
)
from deps import Identity, get_current_identity, require_student

logger = logging.getLogger(__name__)

router = APIRouter(tags=["sessions"])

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
# 同一位學生、同一個「第幾天」、同一款遊戲的場次上限。可以重玩，所以放寬到 20，只擋灌資料。
MAX_SESSIONS_PER_DAY_GAME = 20
UNITY_CORE_STATS = (
    ("correct", "correct_count", to_int),
    ("wrong", "wrong_count", to_int),
    ("accuracy", "accuracy", to_float),
    ("duration", "duration", to_float),
    ("stage", "stage", to_int),
)


class OutOfRangeError(ValueError):
    """數值是數字，但超出這個欄位可能出現的範圍。"""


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
    except (TypeError, ValueError, OverflowError) as exc:
        # OverflowError：大到轉不成 float 的整數（JSON 可以寫任意長的整數）。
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
    if number > INT_MAX:
        # 存在 INT 欄位；不先擋，資料庫拒絕寫入會變成 500。
        raise OutOfRangeError(f"{name} 超出範圍")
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
        # null 也算沒帶：當成 0 存進去的話，分不出是真的 0 還是遊戲漏了值。
        value = by_name.get(key)
        if value is None:
            raise ValueError(f"缺少必要統計：{key}")
        try:
            result[column] = cast(value)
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


def submission_session_id(data: UnityGamePayload) -> str:
    """由學生身分與 submissionId 推導場次 UUID。

    不直接拿 submissionId 當 uuid：assessment_result 主鍵是 (grade, case_id, school, uuid)，
    別的學生送同一個 submissionId 不會撞主鍵，會出現兩列同 uuid；而報表
    （queries.fetch_stats_for_rows）把 uuid 當全域唯一，會配錯學生的成績。
    uuid5 是確定性的：同一位學生重送得到同一個 UUID（撞主鍵 → 冪等），
    不同學生得到不同 UUID。用 JSON 陣列編碼身分欄位，欄位內容含分隔符也不會混淆。
    """
    submission_id = normalize_submission_id(data.submissionId)
    name = json.dumps([data.grade, data.caseId, data.school, submission_id], ensure_ascii=False)
    return str(uuid5(SUBMISSION_SESSION_NAMESPACE, name))


def derive_pair_id(data: UnityGamePayload, partner: tuple[str, str]) -> str:
    """雙人局的 pair_id（#196）：由場域、兩位學生與這一局的 submissionId 推導。

    同一局兩位玩家各送一筆，兩筆的 submissionId 相同、搭檔互為對方，推導出同一個 pair_id；
    兩位學生排序後再編碼，誰先送都一樣。partner 是搭檔的（年級、個案編號），已確認同場域。
    同一位學生同一個 submissionId 只會有一列（場次 UUID 由它推導），所以一個 pair_id
    每位學生最多一列，同一對學生玩的不同局不會併在一起。
    uuid5 只露出雜湊值，回應與匯出裡看不到學生身分或登入帳號（ADR-0004）。
    """
    players = sorted([[data.grade, data.caseId], list(partner)])
    name = json.dumps(
        [data.school, players, normalize_submission_id(data.submissionId)], ensure_ascii=False
    )
    return str(uuid5(PAIR_NAMESPACE, name))


def persist_unity_session(
    payload: UnityGameDataRequest, partner: Identity | None = None
) -> SessionAcceptResponse:
    """寫入一筆成績。雙人局要帶 partner（create_session 驗過、送出當下一起登入的搭檔）。"""
    game_name = parse_game_name(payload.lessonId)
    db_game_type = DB_TYPE_BY_ID.get(game_name)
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

    stats = unity_core_stats(game_name, data.stats)
    if game_name == "DCCS":
        stats.update(dccs_detail_stats(data.stats))
    if game_name in ASSET_GAMES:
        stats["assets_used"] = normalize_assets_used(game_name, data.assets)
    session_id = submission_session_id(data)
    # 格式都檢查過之後、查場次數與寫入之前驗票：沒有這位學生開局拿的票就不收（#147）。
    # 身分已在 create_session 確認等於登入的學生。回傳的簽發時間是開局時的伺服器時間（#140）。
    ticket = score_ticket.verify(
        payload.ticket,
        grade=data.grade,
        case_id=data.caseId,
        school=data.school,
        game=game_name,
        submission_id=normalize_submission_id(data.submissionId),
        now=datetime.now(timezone.utc),
    )
    # 搭檔以開局票為準：成績留在電腦、之後和別人登入才補送時，送出當下的搭檔（partner）不是一起玩的那位。
    # 2026-12-25 以前簽的票沒有搭檔，才用送出當下的。
    pair_id = (
        derive_pair_id(data, ticket.partner or (partner.grade, partner.case_id))
        if mode == "double" else None
    )
    # 總校正量：正值是往後移（裝置時鐘慢），負值是往前移（裝置時鐘快）。
    correction = clock_offset - clock_skew
    # 收件時間、校正秒數、開局票簽發時間都由後端填，不收前端傳來的值（#140）。
    receipt = {
        "received_at": now,
        # 存在 INT 欄位：裝置時鐘差到幾十年以上（例如 endTime 是西元 9999 年）就存到上下限，成績照收。
        "clock_correction_seconds": max(INT_MIN, min(INT_MAX, round(correction.total_seconds()))),
        "ticket_issued_at": ticket.issued_at,
    }
    if abs(correction) > CLOCK_SKEW_WARNING:
        logger.warning(
            "裝置時鐘%s %d 秒，起訖時間已校正：sessionId=%s school=%s grade=%s caseId=%s",
            "慢" if correction > timedelta(0) else "快", abs(correction).total_seconds(),
            session_id, data.school, data.grade, data.caseId,
        )
    try:
        # 場次上限在寫入的同一個交易裡檢查（#192）；已寫入的那一場重送或由第 3 關更新為第 6 關，不算新的一場。
        writes.insert_session_with_stats(
            session_id=session_id,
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
        # 要更新時票不是那一局開局時的，丟 UpgradeTicketMismatch（#235）。
        upgraded = writes.upgrade_session_stats(
            session_id=session_id,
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
            session_id,
        )
    return SessionAcceptResponse(sessionId=session_id)


def require_partner(identity: Identity, partner_authorization: str | None) -> Identity:
    """X-Partner-Authorization 的搭檔：要是登入中、同場域的另一位學生。"""
    partner = get_current_identity(partner_authorization)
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
    return partner


@router.post("/api/sessions", response_model=SessionAcceptResponse, status_code=201)
def create_session(
    payload: UnityGameDataRequest,
    identity: Identity = Depends(require_student),
    x_partner_authorization: str | None = Header(default=None),
) -> SessionAcceptResponse:
    data = payload.data
    if (identity.grade, identity.case_id, identity.school) != (data.grade, data.caseId, data.school):
        raise HTTPException(status_code=403, detail="成績身分與登入學生不符")
    partner = (
        require_partner(identity, x_partner_authorization) if data.mode == "double" else None
    )
    try:
        response = persist_unity_session(payload, partner)
    except OutOfRangeError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except score_ticket.TicketError as exc:
        # 用 400 而不是 403：前端把 403 當成可重試，補送會卡在這筆、擋住後面的成績；
        # 400 會被移到被退回清單。同一台電腦有人埋假成績時會出現在這裡。
        logger.warning(
            "成績票不符，拒收：%s school=%s grade=%s caseId=%s submissionId=%r",
            exc, data.school, data.grade, data.caseId, data.submissionId,
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except writes.DayLimitReached as exc:
        # 用 409 而不是 429：shared/score-outbox.js 把 429 當成暫時失敗，會一直重送。
        raise HTTPException(status_code=409, detail="這一天這款遊戲的場次已達上限") from exc
    except writes.SubmissionGameMismatch as exc:
        # 409：前端（shared/score-outbox.js）把它當成永久拒絕，移到被退回清單，不會重送。
        logger.warning(
            "submissionId 已用在另一款遊戲，拒收：lessonId=%r school=%s grade=%s caseId=%s submissionId=%r",
            payload.lessonId, data.school, data.grade, data.caseId, data.submissionId,
        )
        raise HTTPException(
            status_code=409, detail="這個 submissionId 已經用在另一款遊戲的成績"
        ) from exc
    except writes.UpgradeTicketMismatch as exc:
        # 409：前端當成永久拒絕，移到被退回清單並回報老師平台，原本那一場不動（#235）。
        # 同一局留底補送的第 6 關帶的是開局那張票，不會走到這裡；走到這裡的是之後才重新拿票的那一筆。
        logger.warning(
            "覆寫已存的那一場，票不是那一局開局時的，拒收：lessonId=%r school=%s grade=%s caseId=%s submissionId=%r",
            payload.lessonId, data.school, data.grade, data.caseId, data.submissionId,
        )
        raise HTTPException(
            status_code=409, detail="這一局已經存過，只能用開局時的同一張成績票更新"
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
    payload: TicketRequest,
    identity: Identity = Depends(require_student),
    x_partner_authorization: str | None = Header(default=None),
) -> TicketResponse:
    """學生開一局時拿成績票（#147）。票綁這位學生、這款遊戲與這一局的 submissionId，不寫資料庫。

    雙人局帶 X-Partner-Authorization（一起登入的搭檔），搭檔簽進票裡，這一局的 pair_id 用他算。
    """
    if payload.gameId not in KNOWN_GAME_NAMES:
        raise HTTPException(status_code=400, detail="不支援的遊戲類型")
    try:
        submission_id = normalize_submission_id(payload.submissionId)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    partner = (
        require_partner(identity, x_partner_authorization)
        if x_partner_authorization is not None else None
    )
    return TicketResponse(ticket=score_ticket.issue(
        grade=identity.grade,
        case_id=identity.case_id,
        school=identity.school,
        game=payload.gameId,
        submission_id=submission_id,
        now=datetime.now(timezone.utc),
        partner=(partner.grade, partner.case_id) if partner else None,
    ))
