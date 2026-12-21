"""每個回應的 Content-Security-Policy（#236）。

規則只寫在同資料夾的 csp.json。瀏覽器測試的假後端（tests/support/csp.mjs）讀同一份檔案、用同樣的方式組成標頭，
所以測試跑在和正式站一樣的規則下；要改規則只改 csp.json。

為什麼要有：老師與學生的 token 放在 localStorage（shared/login-share.js），頁面一旦被插入程式就拿得到。
目前沒找到這種漏洞，這是縱深防禦：就算被插入 HTML，瀏覽器也不執行，偷到的東西也送不出去。

- script-src 'self'：只執行本站的 .js 檔，不執行行內 <script>、onclick 屬性、eval。
  遊戲代號原本寫在行內 <script>，改成 require-student.js 的 data-game 屬性。
- style-src 允許 'unsafe-inline'：五支共用程式在執行時插入 <style>（audio、game-lock、image-wait、
  leave-confirm、賽道攔截的 overlays），漂浮泡泡與老師平台的畫面另有 5 個 style 屬性。改成 CSS 檔會改變
  樣式的套用順序，風險比好處大。CSS 不能執行程式；能把頁面資料帶出去的是 url() 之類的載入，
  它們受 img-src、font-src 限制，只能連到本站、Google Fonts 與素材平台，所以放行行內樣式不會讓偷 token 變可能。
- font-src、style-src 的 Google Fonts：各頁的 Nunito 字型。
- img-src 的 data:：勇闖迷宮沒有圖片的項目用程式產生的 SVG 文字卡。
- img-src 的 ASSET_API_BASE：動物追擊令、漂浮泡泡的學生素材由瀏覽器直接向素材平台載入。
  csp.json 裡寫 "ASSET_API_BASE" 的位置換成環境變數 ASSET_API_BASE 的來源（scheme://主機[:port]），
  沒設就拿掉：那時後端也不會回任何素材網址（routers/assets.py）。
- connect-src 'self'：fetch 只打本站的 /api 與本站的檔案。
- object-src、base-uri 'none'，form-action 'self'：沒用到的能力一律關掉。
- frame-ancestors 'none'：不准別的網站用 iframe 嵌入（老師頁被嵌入可做點擊劫持）。
"""

from __future__ import annotations

import json
import logging
import re
import urllib.parse
from pathlib import Path

logger = logging.getLogger(__name__)

POLICY_FILE = Path(__file__).with_name("csp.json")
# csp.json 裡代表「素材平台的來源」的字。
ASSET_PLACEHOLDER = "ASSET_API_BASE"

# CSP 的主機只能是英數字、點與連字號；其他字元（空白、分號、逗號）會讓標頭變成另一條規則。
_HOST = re.compile(r"^[a-z0-9.-]+$")


def asset_origin(base: str | None) -> str | None:
    """ASSET_API_BASE 的來源，例如 https://assets.example:8443。沒設或格式不對回 None。

    只取 scheme、主機與 port；帳密與路徑不放進標頭。
    """
    base = (base or "").strip()
    if not base:
        return None
    try:
        parts = urllib.parse.urlsplit(base)
        scheme, host, port = parts.scheme, (parts.hostname or "").lower(), parts.port
    except ValueError:  # 例如括號沒關的 IPv6 位址、超出範圍的 port
        scheme, host, port = "", "", None
    if scheme not in ("http", "https") or not _HOST.match(host):
        logger.warning("ASSET_API_BASE 不是 http(s)://主機 的格式，CSP 的 img-src 不放素材平台")
        return None
    return f"{scheme}://{host}" + (f":{port}" if port else "")


def build(asset_base: str | None) -> str:
    """組成 Content-Security-Policy 標頭。asset_base 是 ASSET_API_BASE 的值。"""
    directives = json.loads(POLICY_FILE.read_text(encoding="utf-8"))
    origin = asset_origin(asset_base)
    rules = []
    for name, sources in directives.items():
        values = [origin if source == ASSET_PLACEHOLDER else source for source in sources]
        rules.append(" ".join([name, *[value for value in values if value]]))
    return "; ".join(rules)
