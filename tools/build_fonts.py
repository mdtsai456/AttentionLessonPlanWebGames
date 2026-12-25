#!/usr/bin/env python3
"""把 tools/fonts/ 的完整字型切成小檔放進 shared/fonts/，並更新 shared/theme.css 的 @font-face。

完整字型有三萬多字、4.6 MB，頁面實際只用一千多字。切成：
- core：網站原始檔裡出現過的字，每一頁都會下載。
- rare-1 … rare-N：其餘的字依碼位分段。畫面真的出現某一段的字（例如題庫新增的罕用字）時，
  瀏覽器才依 unicode-range 下載那一段，所以漏收的字照樣顯示正確的字型，只是晚一點。

頁面或題庫（TGame/asset/主題資料.csv）加了新字後重跑，新字就會收進 core。
tests/unit/fonts.test.mjs 檢查頁面文字與題庫都在 core 裡。

檔名帶內容的雜湊（MaokenAssortedSans-TC.core.1a2b3c4d.woff2）：內容一變檔名就變，
後端對這種檔名回「永久可快取」（backend/main.py 的 SiteFiles），瀏覽器換頁時不必每次重新問伺服器。

用法（需要 fonttools 與 brotli，只有重產字型時才要裝）：
    pip install fonttools==4.69.1 brotli
    python tools/build_fonts.py
"""
from __future__ import annotations

import hashlib
import re
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from fontTools import subset

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "tools" / "fonts" / "MaokenAssortedSans-TC.woff2"
OUT_DIR = ROOT / "shared" / "fonts"
THEME = ROOT / "shared" / "theme.css"
STUDENT_DIRS = ("Home", "Select", "shared", "DCCS", "DAT", "EFT", "TGame", "IM")
TEXT_SUFFIXES = {".html", ".js", ".css", ".csv", ".json"}
RARE_SLICES = 8
BEGIN = "/* 以下由 tools/build_fonts.py 產生，不要手改 */"
END = "/* 產生的部分到這裡 */"


def used_characters() -> set[int]:
    chars = set(range(0x20, 0x7F))
    for name in STUDENT_DIRS:
        for path in sorted((ROOT / name).rglob("*")):
            if path.suffix in TEXT_SUFFIXES:
                chars.update(map(ord, path.read_text(encoding="utf-8")))
    return chars


def to_ranges(codepoints: list[int]) -> str:
    parts, start, last = [], codepoints[0], codepoints[0]
    for code in [*codepoints[1:], None]:
        if code is not None and code == last + 1:
            last = code
            continue
        parts.append(f"U+{start:X}" if start == last else f"U+{start:X}-{last:X}")
        start = last = code
    return ", ".join(parts)


def write_slice(name: str, codepoints: list[int]) -> str:
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.recalc_timestamp = False  # 同樣的輸入每次產生相同的檔案
    font = subset.load_font(str(SOURCE), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    unhashed = OUT_DIR / f"MaokenAssortedSans-TC.{name}.woff2"
    subset.save_font(font, str(unhashed), options)
    path = unhashed.rename(unhashed.with_suffix(f".{content_hash(unhashed)}.woff2"))
    print(f"{path.name}: {len(codepoints)} 字、{path.stat().st_size // 1024} KB")
    return path.name


def content_hash(path: Path) -> str:
    """檔名裡的雜湊：內容 SHA-256 的前 8 個十六進位字。backend/tests/test_site_files.py 用同樣的算法核對。"""
    return hashlib.sha256(path.read_bytes()).hexdigest()[:8]


def font_face(file_name: str, unicode_range: str) -> str:
    return (
        "@font-face {\n"
        '  font-family: "MaokenAssortedSans";\n'
        f'  src: url("fonts/{file_name}") format("woff2");\n'
        "  font-weight: 400 800;\n"
        "  font-display: swap;\n"
        "  size-adjust: 120%;\n"
        f"  unicode-range: {unicode_range};\n"
        "}"
    )


def main() -> None:
    available = set(subset.load_font(str(SOURCE), subset.Options()).getBestCmap())
    core = sorted(used_characters() & available)
    rare = sorted(available - set(core))
    size = -(-len(rare) // RARE_SLICES)

    OUT_DIR.mkdir(exist_ok=True)
    for old in OUT_DIR.glob("MaokenAssortedSans-TC.*.woff2"):
        old.unlink()
    parts = [(f"rare-{i + 1}", rare[i * size:(i + 1) * size]) for i in range(RARE_SLICES)]
    parts.append(("core", core))
    # 每一份各自切、各自壓縮，互不相干：分給多個程序同時做。
    with ProcessPoolExecutor(max_workers=5) as pool:
        names = list(pool.map(write_slice, *zip(*parts)))
    # rare 的範圍寫成連續一段，會和 core 重疊；同一個字以後面宣告的為準，所以 core 放最後。
    ranges = [f"U+{part[0]:X}-{part[-1]:X}" for _, part in parts[:-1]] + [to_ranges(core)]
    faces = [font_face(name, unicode_range) for name, unicode_range in zip(names, ranges)]

    text = THEME.read_text(encoding="utf-8")
    block = BEGIN + "\n" + "\n\n".join(faces) + "\n" + END
    pattern = re.compile(re.escape(BEGIN) + ".*?" + re.escape(END), re.DOTALL)
    assert pattern.search(text), "theme.css 裡找不到產生區塊的標記"
    THEME.write_text(pattern.sub(lambda _: block, text), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
