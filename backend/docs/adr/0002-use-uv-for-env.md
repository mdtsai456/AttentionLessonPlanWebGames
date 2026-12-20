# 用 uv 管理環境並鎖定相依版本

日期：2026-09-08 · 狀態：accepted

> 修訂（2026-12）：部署已由 Zeabur 改為 Railway，文中的 Zeabur 是當時的狀況。

## 脈絡

`requirements.txt` / `requirements-dev.txt` 只寫下限（`fastapi>=0.110.0`…），沒有
lock file。`pip install` 每次都抓當下最新版，本機、CI、部署三邊裝到的版本可能不同。

已經咬到一次：新版 `anyio`（4.10+）對 `anyio.abc.BlockingPortal` 這個別名發
`DeprecationWarning`，而 `starlette.testclient` 仍走舊路徑；`pytest.ini` 設了
`filterwarnings = error`，於是 `pytest` 連測試都**收集不起來**。

廠商也指定用 [`uv`](https://docs.astral.sh/uv/)。

## 決策

- 新增 `pyproject.toml`：`[project].dependencies` 放原本 `requirements.txt` 的四項、
  `[dependency-groups].dev` 放 `pytest`、`httpx`。`requires-python = ">=3.10"`（2026-12-19 起改為 `>=3.11`，原因見 README「開發」）。
- 明確加上 `anyio<4.10` 約束，直到 `starlette` 端修正。
- `uv lock` 產生 `uv.lock` 並**進版控** —— 版本從此鎖定。
- 日常指令改為 `uv sync --group dev`、`uv run uvicorn …`、`uv run pytest`。
- `requirements.txt` / `requirements-dev.txt` 保留為 `uv export --no-hashes` 的**產物**，
  供現行 Zeabur 部署流程（吃 `requirements.txt`）使用。不手改；改相依一律改
  `pyproject.toml` → `uv lock` → 重新 `uv export`。
- `Procfile` 不變（`uvicorn main:app …`）。
- 2026-12-19 補充（#132）：部署已從 Zeabur 換到 Railway，同樣照 `requirements.txt` 安裝。
  `fastapi[standard]` 改成 `fastapi`，讓 `uv.lock` 和 `requirements.txt` 裝的套件一致；
  CI 每次重新 `uv export` 並比對，不一致就失敗。
- 2026-12-19 補充（#142）：拿掉 `anyio<4.10`，改成 `anyio>=4.14.2`。`uv audit` 查到 4.9.0 有兩則
  安全性公告（PYSEC-2026-4024、PYSEC-2026-4025）。starlette 還是走舊路徑，所以改在 `pytest.ini`
  只排除這一則警告：它只在 import 測試用的 `starlette.testclient` 時出現，正式環境不會載入。

## 效果

- 三邊版本一致；`anyio` 收集崩潰的問題消失。
- 部署流程零改動（`requirements.txt` 仍在，只是變成鎖定版的匯出）。
- 日後若 Zeabur 改吃 `pyproject.toml` / `uv.lock`，可直接刪掉匯出的 `requirements*.txt`。

## 補記（2026-12-20，#198）

`requirements.txt`、`requirements-dev.txt` 與 `Procfile` 刪掉了。正式站（Railway）改用根目錄的
`Dockerfile` 建置，裡面直接跑 `uv sync --locked --no-dev`，照 `uv.lock` 安裝，不再需要匯出；
CI 比對匯出檔的步驟一併拿掉。上面「保留為匯出產物」與「`Procfile` 不變」兩條已不適用。
