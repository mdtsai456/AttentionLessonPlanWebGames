"""純轉換工具，不依賴 FastAPI，也不存取資料庫。"""

from __future__ import annotations

import math
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

# Unity 的 TGame 在資料庫中儲存為 TGAME。
GAME_TYPE_TO_DB = {"TGame": "TGAME", "TGAME": "TGAME"}
GAME_TYPE_FROM_DB = {"TGAME": "TGame"}


def normalize_game_type_for_db(game_type: str | None) -> str | None:
    if not game_type or not game_type.strip():
        return None

    normalized = game_type.strip()
    return GAME_TYPE_TO_DB.get(normalized, normalized.upper())


def normalize_game_type_from_db(game_type: str) -> str:
    return GAME_TYPE_FROM_DB.get(game_type, game_type)


def normalize_mode_for_db(mode: str | None) -> str | None:
    """將查詢參數 ?mode= 正規化為資料庫值。

    與 normalize_game_type_for_db 相同，None 或空白值回傳 None，不加入篩選條件。
    其他值執行 strip().lower() 後回傳。無效值如 "foo" 會使 SQL 回傳空結果，不拋出錯誤。
    此行為與 ?game_type= 的既有處理相同。
    """
    if not mode or not mode.strip():
        return None
    return mode.strip().lower()


def format_datetime(value: datetime | None) -> str | None:
    """API 回傳的時間一律用這個格式：ISO 8601 UTC，到秒，結尾帶 Z（例如 2026-12-21T01:00:00Z）。

    沒有值回 None（JSON 的 null）。資料庫的 DATETIME 都存不帶時區的 UTC；帶時區的值先換成 UTC。
    同一個格式的字串，字典序就是時間序。
    """
    if value is None:
        return None
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value.isoformat(timespec="seconds") + "Z"


def _finite_number(value: Any, cast: Callable[[Any], Any]) -> Any:
    """None 視為 0；布林、NaN／Infinity、陣列／物件等非數字一律 ValueError。

    呼叫端（POST /api/sessions）把 ValueError 對應成 400；TypeError／OverflowError
    會落到 500「資料庫寫入失敗」，所以這裡統一轉成 ValueError。
    bool 是 int 的子類別，float(True) 會變成 1.0，必須先擋下來。
    """
    if isinstance(value, bool):
        raise ValueError(f"不是有限數字：{value!r}")
    if value is None:
        return cast(0)
    try:
        number = float(value)
        result = cast(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"不是有限數字：{value!r}") from exc
    if not math.isfinite(number):
        raise ValueError(f"不是有限數字：{value!r}")
    return result


# MariaDB INT 欄位的範圍。超過時資料庫會拒絕寫入並回 500，這裡先擋成 ValueError（400）。
INT_MIN, INT_MAX = -(2**31), 2**31 - 1


def to_int(value: Any) -> int:
    result = _finite_number(value, int)
    if not INT_MIN <= result <= INT_MAX:
        raise ValueError(f"整數超出範圍：{value!r}")
    return result


def to_float(value: Any) -> float:
    return _finite_number(value, float)


def normalize_school(school: str | None) -> str | None:
    """school 為空字串或只有空白時，視為未提供，不加入場域篩選條件。"""
    if school is None:
        return None
    return school.strip() or None


def split_student_key(student_key: str) -> tuple[str, str]:
    """G1_S03 → (G1, S03)。只在第一個底線切開，個案編號可以有底線，年級不行。格式不對時拋 ValueError。"""
    parts = student_key.strip().split("_", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise ValueError("studentKey 格式應為 G1_S03（grade_caseId）")
    return parts[0], parts[1]
