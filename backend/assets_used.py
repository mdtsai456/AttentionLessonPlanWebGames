"""成績帶的素材紀錄（data.assets）轉成 dat_result／eft_result.assets_used 的 JSON 字串（#154）。

前端（shared/assets-used.js）在每張圖真的顯示時記下檔名，存檔時把快照放進成績：
    {"shown": ["貓-20261218.png", "builtin:dog.png"], "fallback": null, "failed": [...]}
shown 是依出現順序、不重複的檔名；上傳的圖記網址最後一段，內建圖片記 builtin: 加檔名。
fallback 是整局改用內建圖片的原因；failed 是載不到而換成內建的上傳圖，空的就不帶。

這個欄位只是分析用的附註：格式不對一律存 NULL、記一行 warning，成績照收。
"""

from __future__ import annotations

import json
import logging
from typing import Any

logger = logging.getLogger(__name__)

ASSETS_USED_GAMES = frozenset({"DAT", "EFT"})
FALLBACK_REASONS = frozenset({None, "asset-timeout", "asset-unavailable", "image-failed"})
MAX_NAMES = 50
MAX_NAME_LENGTH = 255
# text 欄位的上限：超過時 MariaDB 拒絕寫入，整筆成績會失敗。
MAX_STORED_BYTES = 65_535


class _Invalid(ValueError):
    pass


def _names(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > MAX_NAMES:
        raise _Invalid
    names = []
    for item in value:
        if not isinstance(item, str):
            raise _Invalid
        name = item.strip()
        if not name or len(name) > MAX_NAME_LENGTH:
            raise _Invalid
        try:
            # 半個 emoji（lone surrogate）編不出 UTF-8，資料庫連線寫入時會丟例外。
            name.encode("utf-8")
        except UnicodeEncodeError:
            raise _Invalid from None
        names.append(name)
    return names


def normalize_assets_used(game_name: str, raw: Any) -> str | None:
    """合格就回傳要存進 assets_used 的 JSON 字串；沒帶、不合格或不是 DAT／EFT 回 None。"""
    if raw is None or game_name not in ASSETS_USED_GAMES:
        return None
    try:
        if not isinstance(raw, dict) or "shown" not in raw:
            raise _Invalid
        shown = _names(raw["shown"])
        fallback = raw.get("fallback")
        if not isinstance(fallback, (str, type(None))) or fallback not in FALLBACK_REASONS:
            raise _Invalid
        failed = _names(raw.get("failed", []))
        stored: dict[str, Any] = {"shown": shown, "fallback": fallback}
        if failed:
            stored["failed"] = failed
        text = json.dumps(stored, ensure_ascii=False, separators=(",", ":"))
        if len(text.encode("utf-8")) > MAX_STORED_BYTES:
            raise _Invalid
    except _Invalid:
        logger.warning("assets 格式不對，改存 NULL：game=%s", game_name)
        return None
    return text
