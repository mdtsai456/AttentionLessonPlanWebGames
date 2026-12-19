# 素材平台用 WebGames 的老師帳號登入

日期：2026-12-19 · 狀態：accepted

## 脈絡

素材平台（`mdtsai456/AttentionLessonPlan`，另一個 Railway 專案）存放每位學生的遊戲圖片：
動物追擊令的動物、漂浮泡泡的箭頭。它原本沒有登入，任何人都能替任何學生上傳或刪除圖片
（issue #152）。上傳的是各場域的老師，每位老師在 WebGames 已經有自己的帳號，而且只能看
自己場域的學生（[ADR 0004](0004-teacher-student-password-login.md) 第 5 點）。

素材平台要做到兩件事：老師只能替自己場域的學生上傳，異動紀錄寫得出是哪一位老師。
學生屬於哪個場域只記在 WebGames 的資料庫，所以素材平台得問 WebGames。

## 決策

1. **素材平台自己有登入頁**，老師輸入 WebGames 的老師帳號密碼；素材平台的伺服器呼叫
   `POST /api/service/asset-login`（`routers/asset_service.py`）核對。素材平台的管理員帳號
   在素材平台本機核對，不經過這裡。
2. **核對不建立 WebGames 的登入。** 一般的老師登入會刪掉同帳號原本的登入
   （[ADR 0005](0005-block-duplicate-login.md)），沿用它的話，老師登入素材平台就會被踢出
   老師平台。所以把帳號密碼核對拆成 `routers/auth.py` 的 `authenticate_teacher`，老師登入和
   這個端點共用；這個端點只核對、不寫 `login_session`。
3. **失敗次數和 WebGames 登入共用同一把鎖**（`login_throttle` 的 `teacher:帳號`）。從素材平台
   猜密碼和從老師平台猜一樣會被鎖，被鎖時回 `429` 和 `Retry-After`。
4. **用共用金鑰證明呼叫者是素材平台的伺服器。** 兩個服務在不同的 Railway 專案，私有網路
   不通，呼叫走公開的 HTTPS。金鑰放在請求標頭 `X-Asset-Service-Key`，兩邊的環境變數
   `ASSET_SERVICE_KEY` 設同一個值，至少 32 個字元。讀金鑰、固定時間比對、記下呼叫者的
   程式抽到 `service_key.py`，分析匯出（`X-Analysis-Key`）也改用它。
5. **金鑰沒設、太短或不對都回 `404`。** 分析匯出在金鑰不對時回 `401`；這裡不同，因為帳號
   密碼錯也是 `401`，素材平台要分得出「金鑰設定錯」（顯示暫時無法核對）和「老師打錯密碼」。
6. **成功時回傳老師的場域，以及該場域學生的登入帳號、年級、個案編號**
   （`queries.fetch_student_accounts`）。一般 API 不回傳學生帳號（`routers/assets.py`），
   這裡是只給帶金鑰伺服器的例外：素材平台的資料夾就是用登入帳號命名的。
7. **回傳資料庫裡的老師帳號寫法**（`fetch_teacher_by_account` 多查 `account`）。MariaDB 比對
   帳號不分大小寫，老師打 `t001` 也登得進去，素材平台的異動紀錄要記成 `T001`。
8. **每次放行或拒絕都寫一行存取紀錄**（logger `asset_service.access`），不記密碼和金鑰；
   帳號是呼叫端給的，用 `repr` 寫進去，換行不會變成另一行。

## 後果

- 老師在兩個網站各登入一次，用同一組帳號密碼。
- WebGames 掛掉時老師登不進素材平台；素材平台的管理員帳號不受影響。
- 素材平台在老師登入時拿到學生清單，存在自己的 session 裡；登入期間新增的學生要重新登入
  才看得到。
- 金鑰要在兩個 Railway 專案各設一次，換金鑰時兩邊一起換。沒設時這個端點不存在，部署順序
  不影響 WebGames 本身。
