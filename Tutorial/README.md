# Tutorial

還沒搬進遊戲資料夾的說明頁（#189 一款一款搬，搬完這個資料夾就刪掉）。已經搬的遊戲，說明頁是 `<代號>/tutorial.html`，兩種模式共用：漂浮泡泡在 `EFT/tutorial.html`。

各遊戲開始前的說明頁。`Select/` 選完遊戲後先到這裡，玩家按開始才進入遊戲本體。

說明頁會先經過 `shared/require-student.js`。單人頁要求單人登入，雙人頁要求雙人登入。

## 頁面

| 檔案 | 遊戲 | 接著前往 |
| --- | --- | --- |
| `DCCS_tutorial.html` | 賽道攔截・單人 | `DCCS_single/index.html` |
| `DCCS_double_tutorial.html` | 賽道攔截・雙人 | `DCCS_double/index.html` |
| `DAT_tutorial.html` | 動物追擊令・單人 | `DAT_single/DAT_single.html` |
| `DAT_double_tutorial.html` | 動物追擊令・雙人 | `DAT_double/DAT_double.html` |
| `TGame_tutorial.html` | 勇闖迷宮・單人 | `TGame_single/index.html` |
| `TGame_double_tutorial.html` | 勇闖迷宮・雙人 | `TGame_double/index.html` |
| `InstructionGame_tutorial.html` | 指令出擊 | `IM_single/index.html` |

動物追擊令的兩個說明頁可以選「進入練習模式」（`?mode=practice`）或「不練習，直接挑戰」（`?mode=game`）。其餘遊戲從說明頁直接開始。

每個說明頁最下方都有「返回選遊戲」，回到 `Select/index.html` 重選，不必按瀏覽器的上一頁。

`shared/tutorial.css` 是所有說明頁共用的版面。遊戲規則的完整行為寫在各遊戲資料夾的 README，這一頁只放給玩家看的操作與規則摘要。
