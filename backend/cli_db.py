"""命令列腳本共用：決定要連哪個資料庫。

預設連 TEST_DB_NAME，名稱必須以 _test 結尾。允許 --prod 的腳本加了 --prod 才連 DB_NAME（正式庫）。
seed.py 不允許 --prod：它會刪資料，只能用在測試庫。
"""

from __future__ import annotations

import os


def assert_test_database(name: str) -> None:
    # 不用 assert：python -O 會把 assert 拿掉，這道防線就沒了。
    if not name.endswith("_test"):
        raise SystemExit(f"拒絕在非測試資料庫上執行：{name}")


def select_database(argv: list[str], *, allow_prod: bool) -> str:
    """回傳目標資料庫名稱，並把 DB_NAME 指向它（db.py 每次連線都讀 DB_NAME）。"""
    if "--prod" in argv:
        if not allow_prod:
            raise SystemExit("這個腳本只能用在測試庫（名稱以 _test 結尾），不接受 --prod。")
        name = os.getenv("DB_NAME")
        if not name:
            raise SystemExit("未設定 DB_NAME，無法定位正式庫。")
    else:
        name = os.getenv("TEST_DB_NAME")
        if not name:
            raise SystemExit("未設定 TEST_DB_NAME，拒絕執行（不會去猜正式庫）。")
        assert_test_database(name)
    os.environ["DB_NAME"] = name
    return name
