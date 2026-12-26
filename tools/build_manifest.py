#!/usr/bin/env python3
"""依賽道攔截（DCCS/）的 levels.json 與 assets/ 產生 manifest.json。

單人、雙人共用這一份。只使用標準函式庫。
設定錯誤或素材不夠出題時印出原因並停止，不寫出 manifest.json：遊戲不必再檢查素材。
同樣的 levels.json 與 assets/ 每次產生的內容都相同，CI 會重產並檢查沒有差異。

用法：python3 tools/build_manifest.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
GAME_DIR = ROOT / "DCCS"
# 素材與遊戲位於同一資料夾。manifest 的 src 使用 ASSET_DIR_NAME 作為前綴，
# 並相對於 assetBase，也就是遊戲資料夾，解析路徑。
ASSET_DIR_NAME = "assets"

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}

# shape/ 是唯一的保留名稱，用作形狀閥素材資料夾，不列入語意類別。
SHAPE_DIR_NAME = "shape"

VALID_OBJECT_RULES = {"model", "category"}


def url_quote_path(rel_parts: list[str]) -> str:
    """逐段進行 URL 編碼，保留可由 assetBase 解析的相對路徑。"""
    return "/".join(quote(part) for part in rel_parts)


def list_images(dir_path: Path) -> list[Path]:
    if not dir_path.is_dir():
        return []
    files = [
        p
        for p in dir_path.iterdir()
        if p.is_file() and p.suffix.lower() in IMAGE_EXTS and not p.name.startswith(".")
    ]
    files.sort(key=lambda p: p.name)
    return files


def discover_category_dirs(material_dir: Path) -> list[Path]:
    """列出 assets/ 下的語意類別，排除 shape/ 與隱藏項目。"""
    dirs = []
    for p in material_dir.iterdir():
        if not p.is_dir():
            continue
        if p.name == SHAPE_DIR_NAME:
            continue
        if p.name.startswith("."):
            continue
        dirs.append(p)
    dirs.sort(key=lambda p: p.name)
    return dirs


def build_shapes(material_dir: Path) -> list[dict]:
    shape_dir = material_dir / SHAPE_DIR_NAME
    shapes = []
    for img in list_images(shape_dir):
        rel = [ASSET_DIR_NAME, SHAPE_DIR_NAME, img.name]
        shapes.append(
            {
                "id": f"{SHAPE_DIR_NAME}/{img.stem}",
                "src": url_quote_path(rel),
            }
        )
    return shapes


def build_categories(category_dirs: list[Path]) -> list[dict]:
    categories = []
    for d in category_dirs:
        images = []
        for img in list_images(d):
            rel = [ASSET_DIR_NAME, d.name, img.name]
            images.append(
                {
                    "id": f"{d.name}/{img.stem}",
                    "src": url_quote_path(rel),
                    "categoryId": d.name,
                }
            )
        categories.append(
            {
                "id": d.name,
                "images": images,
            }
        )
    categories.sort(key=lambda c: c["id"])
    return categories


def load_levels_config(levels_config_path: Path) -> list[dict] | None:
    """讀取遊戲資料夾的 levels.json，並驗證格式。
    錯誤時回傳 None，由呼叫端輸出錯誤並以非 0 結束。

    檢查缺少欄位、型別錯誤與長度不符。關卡只來自 levels.json，不從 assets/ 的資料夾推導：
    改素材對應只改這個檔，新增類別資料夾也不會多出一關。
    素材夠不夠由 build_levels() 檢查。
    """
    if not levels_config_path.is_file():
        print(f"錯誤：找不到關卡設計表 {levels_config_path}", file=sys.stderr)
        return None

    try:
        with levels_config_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
    except json.JSONDecodeError as exc:
        print(f"錯誤：{levels_config_path} 不是合法的 JSON：{exc}", file=sys.stderr)
        return None

    levels = data.get("levels") if isinstance(data, dict) else None
    if not isinstance(levels, list) or len(levels) == 0:
        print(f"錯誤：{levels_config_path} 的 \"levels\" 必須是非空陣列", file=sys.stderr)
        return None

    for i, lv in enumerate(levels):
        level_no = i + 1
        if not isinstance(lv, dict):
            print(f"錯誤：levels.json 第 {level_no} 關不是物件", file=sys.stderr)
            return None

        shape_count = lv.get("shapeCount")
        if not isinstance(shape_count, int) or isinstance(shape_count, bool) or shape_count < 1:
            print(
                f"錯誤：levels.json 第 {level_no} 關 shapeCount 不合法：{shape_count!r}"
                "（必須是 >= 1 的整數）",
                file=sys.stderr,
            )
            return None

        object_count = lv.get("objectCount")
        if not isinstance(object_count, int) or isinstance(object_count, bool) or object_count < 1:
            print(
                f"錯誤：levels.json 第 {level_no} 關 objectCount 不合法：{object_count!r}"
                "（必須是 >= 1 的整數）",
                file=sys.stderr,
            )
            return None

        object_rule = lv.get("objectRule")
        if object_rule not in VALID_OBJECT_RULES:
            print(
                f"錯誤：levels.json 第 {level_no} 關 objectRule 不合法：{object_rule!r}"
                f"（只能是 {sorted(VALID_OBJECT_RULES)!r}）",
                file=sys.stderr,
            )
            return None

        if object_rule == "model":
            source_category = lv.get("sourceCategory")
            if not isinstance(source_category, str) or not source_category:
                print(
                    f"錯誤：levels.json 第 {level_no} 關（model）缺少合法的 sourceCategory"
                    f"：{source_category!r}（必須是非空字串，即 assets/ 底下的資料夾名稱）",
                    file=sys.stderr,
                )
                return None
        else:  # object_rule == "category"
            source_categories = lv.get("sourceCategories")
            if not isinstance(source_categories, list) or len(source_categories) == 0:
                print(
                    f"錯誤：levels.json 第 {level_no} 關（category）缺少合法的 "
                    f"sourceCategories 陣列：{source_categories!r}",
                    file=sys.stderr,
                )
                return None
            if not all(isinstance(c, str) and c for c in source_categories):
                print(
                    f"錯誤：levels.json 第 {level_no} 關 sourceCategories 內含非字串或空字串"
                    f"：{source_categories!r}",
                    file=sys.stderr,
                )
                return None
            if len(source_categories) != object_count:
                print(
                    f"錯誤：levels.json 第 {level_no} 關 sourceCategories 長度"
                    f"（{len(source_categories)}）與 objectCount（{object_count}）不符",
                    file=sys.stderr,
                )
                return None

    return levels


def build_levels(levels_config: list[dict], categories: list[dict], num_shapes: int) -> list[dict] | None:
    """每關補上 index、levelNo。素材不夠出題時印出每一項缺少的素材並回傳 None（條件見 DCCS/SPEC.md 1.6）。"""
    image_counts = {category["id"]: len(category["images"]) for category in categories}
    levels = []
    problems = []

    for index, level in enumerate(levels_config):
        level_no = index + 1
        if num_shapes < level["shapeCount"]:
            problems.append(f"第 {level_no} 關要 {level['shapeCount']} 個形狀，只有 {num_shapes} 個")

        # category 關每一類至少要兩張圖：第一張是閥上的代表圖，其他的當目標。
        if level["objectRule"] == "model":
            source = {"sourceCategory": level["sourceCategory"]}
            needed = {level["sourceCategory"]: level["objectCount"]}
        else:
            source = {"sourceCategories": level["sourceCategories"]}
            needed = dict.fromkeys(level["sourceCategories"], 2)
        for category_id, count in needed.items():
            if image_counts.get(category_id, 0) < count:
                problems.append(
                    f"第 {level_no} 關要類別 {category_id} 的 {count} 張圖，"
                    f"只有 {image_counts.get(category_id, 0)} 張"
                )

        levels.append(
            {
                "index": index,
                "levelNo": level_no,
                "shapeCount": level["shapeCount"],
                "objectCount": level["objectCount"],
                "objectRule": level["objectRule"],
                **source,
            }
        )

    for problem in problems:
        print(f"錯誤：{problem}", file=sys.stderr)
    return None if problems else levels


def build_game(game_dir: Path) -> int:
    material_dir = game_dir / ASSET_DIR_NAME
    manifest_path = game_dir / "manifest.json"
    if not material_dir.is_dir():
        print(f"錯誤：找不到素材目錄 ({material_dir})", file=sys.stderr)
        return 1

    levels_config = load_levels_config(game_dir / "levels.json")
    if levels_config is None:
        return 1

    shapes = build_shapes(material_dir)
    categories = build_categories(discover_category_dirs(material_dir))
    levels = build_levels(levels_config, categories, len(shapes))
    if levels is None:
        return 1

    # 背景是 css/style.css 裡畫布的 CSS 背景；列在這裡是讓遊戲等它載完才開局。
    manifest = {
        "backgrounds": {
            "single": url_quote_path([ASSET_DIR_NAME, "Single.webp"]),
        },
        "shapes": shapes,
        "categories": categories,
        "levels": levels,
    }

    # newline="\n"：Windows 上產生的也是 LF，和 CI 重產的逐位元相同。
    with manifest_path.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"已產生 {manifest_path.relative_to(ROOT).as_posix()}：{len(levels)} 關")
    return 0


def main() -> int:
    return build_game(GAME_DIR)


if __name__ == "__main__":
    raise SystemExit(main())
