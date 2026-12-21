#!/usr/bin/env bash
# 建立或輪換 Railway 正式庫的三個資料庫帳號，權限照 db_grants.sql
# （理由見 backend/README.md「資料庫帳號與權限」、docs/adr/0001-least-privilege-db-accounts.md）：
# - app_ro（只讀）與 game_writer（網站的寫入：只能改 app 會改的欄位、刪不了成績、不能改表結構）：
#   帳密寫進 webgames 服務的 DB_USER／DB_PASSWORD／DB_WRITE_USER／DB_WRITE_PASSWORD。
# - roster_admin（import_roster.py、manage_passwords.py 用，#234）：密碼寫進 mariadb 服務的
#   ROSTER_ADMIN_PASSWORD，不放進 webgames 的變數；執行那兩支腳本時才帶進容器（README）。
#
# 用 bash 執行（Windows 用 Git Bash）：
#   bash backend/railway_db_accounts.sh                 # 三個帳號都建立或輪換
#   bash backend/railway_db_accounts.sh --admin         # 只建立或輪換 roster_admin，順便套用 db_grants.sql
#   bash backend/railway_db_accounts.sh --grants-only   # 只重新套用 db_grants.sql，不動密碼與變數
# --grants-only 要三個帳號都已經存在；管理帳號還沒建時 db_grants.sql 的第一句就失敗，什麼都不改。
#
# webgames-test 的帳號（連 AttentionLessonPlan_test）用環境變數換掉預設值，例如：
#   DATABASE=AttentionLessonPlan_test READ_USER=wg_stage_reader WRITE_USER=wg_stage_writer \
#     ADMIN_USER=wg_stage_admin ADMIN_VARIABLE=STAGE_ADMIN_PASSWORD bash backend/railway_db_accounts.sh --admin
# 不加 --admin、--grants-only 時還要加 APP_SERVICE=webgames-test，讀寫帳密才會寫進那個服務。
#
# 需要：railway CLI 已登入、openssl（Git Bash 內建）。
#
# 密碼在本機用 openssl 產生，只經由 stdin 送進 mariadb 容器和 Railway 變數，
# 不會出現在指令參數、畫面或任何檔案裡。
#
# 這支腳本不會重新部署任何服務，也不會刪除其他帳號。變數寫好後，下一次部署才會用新帳號：
# - 第一次拆分：合併對應的 PR 時一起部署。
# - 之後輪換讀寫帳號的密碼：腳本跑完時資料庫裡的舊密碼就失效了，要馬上重新部署 webgames（指令在最後的輸出）。
# - roster_admin 不用部署：腳本執行時才從 mariadb 的變數讀密碼，那個變數不會進 mariadb 容器以外的地方。
set -euo pipefail

# WebGames 專案的 ID。railway ssh 不接受專案名稱，只接受 ID。
PROJECT="${RAILWAY_PROJECT:-4dd5ada5-d73e-4e52-ad1c-02b04945a52a}"
ENVIRONMENT="${RAILWAY_ENVIRONMENT:-production}"
APP_SERVICE="${APP_SERVICE:-webgames}"
DB_SERVICE="${DB_SERVICE:-mariadb}"
DATABASE="${DATABASE:-AttentionLessonPlan}"
READ_USER="${READ_USER:-app_ro}"
WRITE_USER="${WRITE_USER:-game_writer}"
ADMIN_USER="${ADMIN_USER:-roster_admin}"
ADMIN_VARIABLE="${ADMIN_VARIABLE:-ROSTER_ADMIN_PASSWORD}"
GRANTS_SQL="$(dirname "$0")/db_grants.sql"
case "${1:-}" in
  "") MODE=all ;;
  --admin) MODE=admin ;;
  --grants-only) MODE=grants ;;
  *) echo "不認得的參數：$1（可用 --admin、--grants-only，或不加）" >&2; exit 1 ;;
esac

# conda 啟用時把 SSL_CERT_FILE／SSL_CERT_DIR 指到它自己的憑證包，railway CLI 就不信任
# Windows 憑證庫裡的公司憑證，連線失敗（invalid peer certificate: UnknownIssuer）。
# 只拿掉 conda 設的（conda 會另外設 __CONDA_OPENSSL_CERT_*_SET），自己設的不動。
[[ -n "${__CONDA_OPENSSL_CERT_FILE_SET:-}" ]] && unset SSL_CERT_FILE
[[ -n "${__CONDA_OPENSSL_CERT_DIR_SET:-}" ]] && unset SSL_CERT_DIR

for tool in railway openssl; do
  command -v "$tool" >/dev/null || { echo "找不到 $tool，請先安裝。" >&2; exit 1; }
done

# db_grants.sql 換上這次的庫名與帳號。
grant_sql() {
  sed -e "s/@DATABASE@/$DATABASE/g" -e "s/@READ_USER@/$READ_USER/g" \
      -e "s/@WRITE_USER@/$WRITE_USER/g" -e "s/@ADMIN_USER@/$ADMIN_USER/g" "$GRANTS_SQL"
}

# 權限只印出 information_schema 的內容；SHOW GRANTS 會印出密碼雜湊，所以不用。
# 欄位層級的權限印成 UPDATE(欄位,…)。
show_privileges_sql() {
  local grantees="\"'$READ_USER'@'%'\", \"'$WRITE_USER'@'%'\", \"'$ADMIN_USER'@'%'\""
  printf '%s\n' \
    "SELECT GRANTEE, TABLE_SCHEMA, '*' AS TABLE_NAME,
            GROUP_CONCAT(PRIVILEGE_TYPE ORDER BY PRIVILEGE_TYPE) AS privileges
       FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE IN ($grantees)
      GROUP BY GRANTEE, TABLE_SCHEMA
     UNION ALL
     SELECT GRANTEE, TABLE_SCHEMA, TABLE_NAME, GROUP_CONCAT(PRIVILEGE_TYPE ORDER BY PRIVILEGE_TYPE)
       FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE IN ($grantees)
      GROUP BY GRANTEE, TABLE_SCHEMA, TABLE_NAME
     UNION ALL
     SELECT GRANTEE, TABLE_SCHEMA, TABLE_NAME,
            CONCAT(PRIVILEGE_TYPE, '(', GROUP_CONCAT(COLUMN_NAME ORDER BY COLUMN_NAME), ')')
       FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE IN ($grantees)
      GROUP BY GRANTEE, TABLE_SCHEMA, TABLE_NAME, PRIVILEGE_TYPE
      ORDER BY 1, 2, 3, 4;"
}

# 建立帳號，已經有就換密碼。
account_sql() {
  printf '%s\n' \
    "CREATE USER IF NOT EXISTS '$1'@'%' IDENTIFIED BY '$2';" \
    "ALTER USER '$1'@'%' IDENTIFIED BY '$2';"
}

# mariadb 用 batch 模式執行，遇到第一個錯誤就停。
run_as_root() {
  railway ssh -p "$PROJECT" -e "$ENVIRONMENT" -s "$DB_SERVICE" -- \
    sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" --batch --table'
}

set_variable() {
  local service=$1
  shift
  railway variable set "$@" -p "$PROJECT" -e "$ENVIRONMENT" -s "$service" --skip-deploys >/dev/null
}

variables_of() {
  railway variable list -p "$PROJECT" -e "$ENVIRONMENT" -s "$1" --kv
}

value_of() { printf '%s\n' "$1" | sed -n "s/^$2=//p"; }

confirm() {
  read -r -p "輸入 yes 繼續：" answer
  [[ "$answer" == yes ]] || { echo "已取消，沒有改任何東西。"; exit 1; }
}

echo "專案 $PROJECT（WebGames）／環境 $ENVIRONMENT"
case $MODE in
  grants)
    echo "資料庫服務 $DB_SERVICE 的 $DATABASE：重新套用 $READ_USER、$WRITE_USER、$ADMIN_USER 的權限（db_grants.sql），不動密碼與變數"
    confirm
    { grant_sql; show_privileges_sql; } | run_as_root
    echo "完成：權限已套用。"
    exit 0
    ;;
  admin)
    echo "資料庫服務 $DB_SERVICE 的 $DATABASE：建立或輪換 $ADMIN_USER，並重新套用三個帳號的權限（db_grants.sql）"
    echo "密碼寫進 $DB_SERVICE 服務的 $ADMIN_VARIABLE（不重新部署）；$APP_SERVICE 的變數不動"
    ;;
  all)
    echo "資料庫服務 $DB_SERVICE 的 $DATABASE：建立或輪換 $READ_USER、$WRITE_USER、$ADMIN_USER"
    echo "app 服務 $APP_SERVICE：改寫四個 DB_* 變數；$DB_SERVICE 服務：改寫 $ADMIN_VARIABLE（都不重新部署）"
    ;;
esac
confirm

admin_password=$(openssl rand -hex 24)
if [[ $MODE == all ]]; then
  read_password=$(openssl rand -hex 24)
  write_password=$(openssl rand -hex 24)
fi

echo "1/3 在 $DB_SERVICE 用 root 建立帳號並授權"
# 授權失敗時 mariadb 就停，後面的變數也不會動。
{
  account_sql "$ADMIN_USER" "$admin_password"
  if [[ $MODE == all ]]; then
    account_sql "$READ_USER" "$read_password"
    account_sql "$WRITE_USER" "$write_password"
  fi
  grant_sql
  show_privileges_sql
} | run_as_root

echo "2/3 把帳密寫進變數"
printf '%s' "$admin_password" | set_variable "$DB_SERVICE" "$ADMIN_VARIABLE" --stdin
if [[ $MODE == all ]]; then
  set_variable "$APP_SERVICE" "DB_USER=$READ_USER"
  printf '%s' "$read_password" | set_variable "$APP_SERVICE" DB_PASSWORD --stdin
  set_variable "$APP_SERVICE" "DB_WRITE_USER=$WRITE_USER"
  printf '%s' "$write_password" | set_variable "$APP_SERVICE" DB_WRITE_PASSWORD --stdin
fi

echo "3/3 讀回變數，確認和剛才建立的帳密一致"
db_variables=$(variables_of "$DB_SERVICE")
mismatch=false
[[ "$(value_of "$db_variables" "$ADMIN_VARIABLE")" == "$admin_password" ]] || mismatch=true
if [[ $MODE == all ]]; then
  app_variables=$(variables_of "$APP_SERVICE")
  if [[ "$(value_of "$app_variables" DB_USER)" != "$READ_USER" \
     || "$(value_of "$app_variables" DB_PASSWORD)" != "$read_password" \
     || "$(value_of "$app_variables" DB_WRITE_USER)" != "$WRITE_USER" \
     || "$(value_of "$app_variables" DB_WRITE_PASSWORD)" != "$write_password" ]]; then
    mismatch=true
  fi
  # 管理帳號的密碼不能出現在網站的變數裡（#234）。
  [[ -z "$(value_of "$app_variables" DB_ADMIN_PASSWORD)" ]] || {
    echo "$APP_SERVICE 有 DB_ADMIN_PASSWORD，請到 Railway 後台刪掉：網站不該拿得到管理帳號。" >&2
    mismatch=true
  }
fi
if $mismatch; then
  echo "讀回來的變數和剛建立的帳密不一致。請重跑這支腳本（會重新產生密碼）。" >&2
  exit 1
fi

if [[ $MODE == admin ]]; then
  echo "完成：$ADMIN_USER 已建立或換了密碼，密碼在 $DB_SERVICE 的 $ADMIN_VARIABLE。不用重新部署。"
  exit 0
fi
echo "完成：資料庫帳號與 $APP_SERVICE、$DB_SERVICE 的變數都已更新，還沒部署。"
echo "第一次拆分：合併 PR 時會一起部署。只是輪換密碼的話，現在就執行："
echo "  railway redeploy -p $PROJECT -e $ENVIRONMENT -s $APP_SERVICE -y"
