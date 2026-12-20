# 正式站（Railway 的 webgames 服務）的建置方式（#198）。
# Railway 看到根目錄有 Dockerfile 就用它建置，不用 Railpack，也不看後台的建置指令。
# 相依套件照 backend/uv.lock 安裝：CI、本機、正式站用同一份鎖檔。
# 後台只留 healthcheck（/health），見 README 的「正式環境」。

# 兩個基底映像都釘 digest（#236）：標籤可以被改指到別的映像，digest 不會，每次建置拿到同一個映像。
# 標籤留著給人看，實際用的是 @sha256: 那段。釘住之後作業系統的安全更新不會自己進來，
# 要定期（或 Debian、Python 有安全公告時）換 digest，開 PR 合併。查最新 digest（印出的 Digest 那一行）：
#   docker buildx imagetools inspect python:3.13-slim
#   docker buildx imagetools inspect ghcr.io/astral-sh/uv:0.14.0
# 沒有 buildx 時：docker pull python:3.13-slim，再 docker inspect --format '{{index .RepoDigests 0}}' python:3.13-slim。
# 要的是多平台清單（index）的 digest，不是某個平台（linux/amd64）自己的 digest。

# Python 跟 CI 同版（3.13）。
FROM python:3.13-slim@sha256:608ead88b4be5e5f73e861b3fc7cc07076c9565a907051140a252e4d7be36534
# uv 鎖到確切版本，每次建置的安裝行為一樣。升級時標籤和 digest 一起改。
COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /bin/uv

# UV_COMPILE_BYTECODE：建置時先編好 .pyc，容器啟動時不用再編。
# UV_LINK_MODE=copy：uv 的快取和 .venv 不在同一個檔案系統，直接複製，不必每次警告。
# UV_PYTHON_DOWNLOADS=never：只用映像裡的 Python，不另外下載。
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1

# 程式用 app 帳號跑，不用 root（#236）。程式被打穿時，也改不了 /app 底下的檔案，
# 例如每位訪客都會載入的 /app/shared/*.js。有家目錄和 sh：railway ssh 進來跑腳本時用得到。
RUN useradd --system --create-home app
WORKDIR /app

# 先只複製相依套件的清單再安裝：只改程式時，這一層用快取，不重裝套件。
COPY backend/pyproject.toml backend/uv.lock backend/
RUN uv sync --locked --no-dev --project backend

# 頁面資料夾也要：後端把它們掛在 /app/ 底下（main.py 的 _SITE_DIRECTORIES）。
# COPY 進來的檔案屬於 root。再拿掉群組與其他人的寫入權限：從 GitHub 建置時本來就沒有（644／755），
# 這行什麼都不改；從權限是 777 的資料夾（例如 Windows 上的 WSL /mnt/c）建置時，app 才不會變成可寫。
COPY . .
RUN find /app ! -type l -perm /022 -exec chmod go-w {} +
ENV PATH="/app/backend/.venv/bin:$PATH"
USER app
EXPOSE 8080
CMD ["uvicorn", "main:app", "--app-dir", "/app/backend", "--host", "0.0.0.0", "--port", "8080"]
