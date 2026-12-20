# 正式站（Railway 的 webgames 服務）的建置方式（#198）。
# Railway 看到根目錄有 Dockerfile 就用它建置，不用 Railpack，也不看後台的建置指令。
# 相依套件照 backend/uv.lock 安裝：CI、本機、正式站用同一份鎖檔。
# 後台只留 healthcheck（/health），見 README 的「正式環境」。

# Python 跟 CI 同版（3.13）。只鎖到小版本，作業系統的安全更新跟著基底映像走。
FROM python:3.13-slim
# uv 鎖到確切版本，每次建置的安裝行為一樣。升級時改這裡。
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /bin/uv

# UV_COMPILE_BYTECODE：建置時先編好 .pyc，容器啟動時不用再編。
# UV_LINK_MODE=copy：uv 的快取和 .venv 不在同一個檔案系統，直接複製，不必每次警告。
# UV_PYTHON_DOWNLOADS=never：只用映像裡的 Python，不另外下載。
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1
WORKDIR /app

# 先只複製相依套件的清單再安裝：只改程式時，這一層用快取，不重裝套件。
COPY backend/pyproject.toml backend/uv.lock backend/
RUN uv sync --locked --no-dev --project backend

# 頁面資料夾也要：後端把它們掛在 /app/ 底下（main.py 的 _SITE_DIRECTORIES）。
COPY . .
ENV PATH="/app/backend/.venv/bin:$PATH"
EXPOSE 8080
CMD ["uvicorn", "main:app", "--app-dir", "/app/backend", "--host", "0.0.0.0", "--port", "8080"]
