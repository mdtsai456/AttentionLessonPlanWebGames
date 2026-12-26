// =============================================================================
// Select / 學生選遊戲頁
// 單人模式顯示五款遊戲與一份進度。雙人模式左右各顯示一份選單，不含指令出擊，
// 並分別顯示當日進度。兩人皆按「選好了」且選擇相同遊戲後，才進入遊戲。
// 進度使用後端的當日場次。五款遊戲都是完成前 3 關為 50%，打完後段為 100%。
// =============================================================================

const GAMES = WebGameGames;
const { emptyProgress, dayProgress } = WebGameApi;

/** 雙人模式只列有雙人版的遊戲（沒有指令出擊）。 */
const DUO_GAMES = GAMES.filter((game) => game.double);

/** 選完遊戲先到該遊戲資料夾的說明頁，兩種模式共用一份，依登入模式顯示操作方式（#189）。 */
const tutorialOf = (gameId) => `../${gameId}/tutorial.html`;

/** 等待遮罩上稱呼另一位玩家。 */
const PARTNER_NAME = { 1: "玩家二", 2: "玩家一" };

// 模式只在這裡讀一次。require-student.js 驗證過，只會是 single 或 double。
const isDouble = WebGameAuth.mode === "double";
// 登入的學生（單人 1 位、雙人 2 位），見 shared/require-student.js。
const loggedIn = WebGameAuth.players();

const singleStage = document.getElementById("single-stage");
const dualStage = document.getElementById("dual-stage");
const gameList = document.getElementById("game-list");
const errorMsg = document.getElementById("error-msg");
const enterBtn = document.getElementById("enter-btn");
const logoutBtn = document.getElementById("logout-btn");

const state = {
  selectedGameId: null,
  progressByGame: {},
};

const players = {
  1: { selectedGameId: null, confirmed: false, progressByGame: {} },
  2: { selectedGameId: null, confirmed: false, progressByGame: {} },
};

// 沒有存進系統的成績（見下方 watchUnsentScores）：載入時的補送結束前不列待送，
// 那時列出來的可能下一秒就送出去了。init() 會用到，要宣告在它之前。
let pendingChecked = false;
// noTicket：沒有成績票的待送成績（#175），補送不拿票，送出去一定被退回，不能標成待補送。
const UNSENT_STATUS = { rejected: "被退回", pending: "待補送", noTicket: "沒有成績票，補送會被退回" };

init();

/**
 * 進入頁面後，先用骨架（進度 0%）立即畫出清單，避免等待進度資料時整塊空白，
 * 再各自等自己的進度回來後更新畫面。雙人模式兩位玩家的進度分開等待，
 * 其中一位回來得慢，不會拖累另一位的清單一起停在空白。
 */
function init() {
  celebrateAttention();
  watchUnsentScores();
  renderAccounts();
  const games = isDouble ? DUO_GAMES : GAMES;
  singleStage.hidden = isDouble;
  dualStage.hidden = !isDouble;
  if (isDouble) {
    [1, 2].forEach((slot) => {
      players[slot].progressByGame = emptyProgress(DUO_GAMES);
      renderPlayerGames(slot);
    });
  } else {
    state.progressByGame = emptyProgress(GAMES);
    renderGames();
  }
  loadProgress();
  // 五個說明頁共用樣式與腳本，各自只多一個小小的 HTML（海報這一頁已經載了）。
  games.forEach((game) => window.WebGamePrefetch?.page(tutorialOf(game.id)));
}

/** 向後端讀當日進度並重畫清單。雙人各讀各的，一位回來得慢不會拖累另一位。 */
function loadProgress() {
  if (!isDouble) {
    fetchStudentProgress(1).then((progress) => {
      state.progressByGame = progress;
      renderGames();
    });
    return;
  }
  [1, 2].forEach(async (slot) => {
    players[slot].progressByGame = await fetchStudentProgress(slot);
    renderPlayerGames(slot);
  });
}

/** 在標題下顯示登入帳號與第幾天（登入時填的），讓學生確認沒有登錯。 */
function renderAccounts() {
  document.querySelectorAll("[data-who]").forEach((element) => {
    const player = loggedIn[Number(element.dataset.who) - 1];
    if (player) element.textContent = `帳號 ${player.account}・第 ${player.currentDay} 天`;
  });
}

function renderGames() {
  renderList(gameList, GAMES, state.progressByGame);
  markSelectedGame(gameList, state.selectedGameId);
}

function renderPlayerGames(slot) {
  const list = dualStage.querySelector(`[data-game-list="${slot}"]`);
  const player = players[slot];
  renderList(list, DUO_GAMES, player.progressByGame);
  markSelectedGame(list, player.selectedGameId);
}

/** 海報只畫一次，之後只換進度：學生正按著的按鈕、鍵盤焦點不會因為進度回來就消失。 */
function renderList(list, games, progressByGame) {
  if (!list.firstElementChild) list.innerHTML = games.map(gameCard).join("");
  games.forEach((game, index) => {
    const percent = progressByGame[game.id];
    const row = list.children[index].querySelector(".progress-row");
    row.setAttribute("aria-label", `${game.name}進度 ${percent}%`);
    row.innerHTML = `<div class="progress-track" data-progress="${percent}">${
      progressMark("mid", percent === 50)}${progressMark("end", percent === 100)}</div>`;
  });
}

function markSelectedGame(list, gameId) {
  list.querySelectorAll("[data-select-game]").forEach((button) => {
    const selected = button.dataset.selectGame === gameId;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

/** 進度分前半、後半兩段。整款打完時勾在後半，只打完前半時勾在前半；還沒打的那段是空的。 */
function progressMark(position, reached) {
  return `<span class="progress-mark mark-${position}${reached ? " is-reached" : ""}">${reached ? "✓" : ""}</span>`;
}

function gameCard(game) {
  return `
    <article class="game-item" data-game-id="${game.id}">
      <button type="button" class="btn-game" data-select-game="${game.id}">
        <img src="../shared/posters/${game.poster}" alt="" width="560" height="720" draggable="false">
        <span class="game-name">${game.name}</span>
      </button>
      <div class="progress-row" role="img"></div>
    </article>
  `;
}

gameList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-select-game]");
  if (!button) return;
  selectGame(button.dataset.selectGame);
});

enterBtn.addEventListener("click", () => {
  enterSelectedGame();
});

dualStage.addEventListener("click", (event) => {
  const panel = event.target.closest("[data-player]");
  if (!panel) return;
  const slot = Number(panel.dataset.player);
  if (event.target.closest("[data-wait]")) {
    cancelConfirm(slot);
    return;
  }
  if (players[slot].confirmed) return;
  const button = event.target.closest("[data-select-game]");
  if (button) {
    selectPlayerGame(slot, button.dataset.selectGame);
    return;
  }
  if (event.target.closest("[data-enter]")) confirmPlayer(slot);
});

// 按上一頁回來（bfcache）時，畫面停在離開前的樣子：清掉「準備進入遊戲…」讓兩人重新確認。
window.addEventListener("pageshow", (event) => {
  if (event.persisted && isDouble) [1, 2].forEach(cancelConfirm);
});
// 登入重新驗證過後（require-student.js），補送玩那一局留下的成績，進度也重讀。
window.addEventListener("webgame:restored", () => {
  flushUnsentScores();
  loadProgress();
});

logoutBtn.addEventListener("click", async () => {
  const message = isDouble ? "兩位學生都會一起登出，回到登入頁。" : "登出後會回到登入頁。";
  const labels = { title: "確定要登出嗎？", stayText: "取消", leaveText: "登出" };
  if (!(await window.confirmLeave(message, labels))) return;
  WebGameLogin.signOut();
});

function selectGame(gameId) {
  state.selectedGameId = gameId;
  prefetchGame(gameId);
  errorMsg.textContent = "";
  markSelectedGame(gameList, gameId);
}

function selectPlayerGame(slot, gameId) {
  players[slot].selectedGameId = gameId;
  prefetchGame(gameId);
  playerError(slot).textContent = "";
  markSelectedGame(dualStage.querySelector(`[data-game-list="${slot}"]`), gameId);
}

function confirmPlayer(slot) {
  const player = players[slot];
  if (!player.selectedGameId) {
    playerError(slot).textContent = "請先選擇一個遊戲";
    return;
  }
  player.confirmed = true;
  playerError(slot).textContent = "";
  showWait(slot, `已選：${gameName(player.selectedGameId)}（點此取消）\n等待${PARTNER_NAME[slot]}確認`);
  tryLaunch();
}

function cancelConfirm(slot) {
  players[slot].confirmed = false;
  waitMask(slot).hidden = true;
  waitMask(slot).disabled = false;
}

function tryLaunch() {
  if (!players[1].confirmed || !players[2].confirmed) return;
  const [first, second] = [players[1].selectedGameId, players[2].selectedGameId];
  if (first !== second) {
    cancelConfirm(1);
    cancelConfirm(2);
    const message = `玩家一選「${gameName(first)}」，玩家二選「${gameName(second)}」，請選擇同一個遊戲`;
    playerError(1).textContent = message;
    playerError(2).textContent = message;
    return;
  }
  // 導向說明頁要等登入驗證，會停留幾秒；先告訴兩人正在進入，遮罩也不能再取消。
  [1, 2].forEach((slot) => {
    showWait(slot, "準備進入遊戲…");
    waitMask(slot).disabled = true;
  });
  goToGame(first);
}

function waitMask(slot) {
  return dualStage.querySelector(`[data-wait="${slot}"]`);
}

function showWait(slot, text) {
  waitMask(slot).textContent = text;
  waitMask(slot).hidden = false;
}

function gameName(gameId) {
  return GAMES.find((game) => game.id === gameId).name;
}

function playerError(slot) {
  return dualStage.querySelector(`[data-error="${slot}"]`);
}

function enterSelectedGame() {
  if (!state.selectedGameId) {
    errorMsg.textContent = "請先選擇一個遊戲";
    return;
  }
  errorMsg.textContent = "";
  goToGame(state.selectedGameId);
}

/** 選了哪一款就先抓那款遊戲，說明頁已經在 init() 抓好了。 */
function prefetchGame(gameId) {
  window.WebGamePrefetch?.page(`../${gameId}/${WebGameAuth.mode}.html`);
}

function goToGame(gameId) {
  location.href = tutorialOf(gameId);
}

/** 等這台電腦的待送成績補送完，再讀取第 slot 位學生（1 或 2）當日的進度。 */
async function fetchStudentProgress(slot) {
  await WebGameOutbox.settled();
  const games = isDouble ? DUO_GAMES : GAMES;
  const { token, studentKey, school, currentDay: day } = loggedIn[slot - 1];
  const errorText = (isDouble ? dualStage : singleStage).querySelector(`[data-progress-error="${slot}"]`);

  try {
    const body = await WebGameApi.authGetJson(
      `/students/${encodeURIComponent(studentKey)}/report?school=${encodeURIComponent(school)}`,
      token
    );
    errorText.textContent = "";
    return dayProgress(body.records || [], day, games);
  } catch {
    // 讀取失敗時說明，免得 0% 看起來像沒玩過；進度仍以 0 顯示，可以選遊戲。
    errorText.textContent =
      "進度讀取失敗，請檢查網路後重新整理頁面。";
    return emptyProgress(games);
  }
}

/**
 * 手錶判定專心時，顯示煙火。每次登入僅顯示一次。登入時會清空 sessionStorage。
 * 未達標時，每次返回此頁都重新查詢。雙人模式分別查詢兩位學生，任一位達標即顯示煙火。
 * 雙人模式的提示使用「你們」，不指明達標的學生，避免互相比較。
 */
async function celebrateAttention() {
  const SHOWN_KEY = "attention_fireworks_shown";
  if (sessionStorage.getItem(SHOWN_KEY) || !window.showFireworks) return;

  const results = await Promise.all(loggedIn.map((player) => WebGameApi.fetchAttention(player.token)));
  if (!results.includes(1)) return;

  const message = isDouble
    ? "聽說這裡有專心的小朋友，原來是你們！"
    : "聽說這裡有專心的小朋友，原來是你！";
  sessionStorage.setItem(SHOWN_KEY, "1");
  window.showFireworks(message);
}

// ---------------------------------------------------------------------------
// 留在這台電腦、沒有存進系統的成績：被後端退回的（#125 第 2 項，不會再送），以及還沒送出的（#146，
// 要等那位學生下次在這台電腦登入才會補送）。這些只在這台電腦的 localStorage；這裡提醒在場的老師，
// 並可下載成檔案交給管理人員。
// 待補送的不分學生、模式都列：要處理的是這台電腦。被退回的只列目前登入的學生自己的（#139），
// 下一位學生登入同一台電腦看不到上一位的；被退回的也會回報後端，老師平台看得到。處理完可以清除。
// 還沒送出、但沒有成績票的（玩的當下拿不到票，#175）不說會補送：補送時一定被退回。
// ---------------------------------------------------------------------------

/**
 * [{ key, status: "rejected" | "pending" | "noTicket", payload }]，被退回的在前。正在送的不列（WebGameOutbox.listAllPending，
 * 含遊戲頁正在背景補拿票的）。
 */
function unsentScores() {
  const rejected = WebGameOutbox.listOwnRejected().map(({ key, payload }) => ({ key, status: "rejected", payload }));
  const pending = pendingChecked
    ? WebGameOutbox.listAllPending().map(({ key, payload }) => ({ key, status: payload.ticket ? "pending" : "noTicket", payload }))
    : [];
  return rejected.concat(pending);
}

function unsentLabel({ status, payload }) {
  const data = payload.data;
  const code = String(payload.lessonId || "").split("_").pop();
  const game = GAMES.find((item) => item.id === code);
  const played = Number.isFinite(Number(data.endTime)) ? new Date(Number(data.endTime)).toLocaleString("zh-TW", { hour12: false }) : "時間不明";
  const mode = data.mode === "double" ? "雙人" : "單人";
  return `${UNSENT_STATUS[status]}：${game ? game.name : payload.lessonId || "未知遊戲"}（${mode}）・${data.school || "--"} ${data.grade || "--"} ${data.caseId || "--"}・第 ${data.currentDay ?? "--"} 天・${played}`;
}

function renderUnsentScores() {
  const entries = unsentScores();
  document.getElementById("unsent-notice").hidden = entries.length === 0;
  document.getElementById("unsent-text").textContent = `這台電腦有 ${entries.length} 筆成績沒有存進系統，請告訴老師。`;
  const list = document.getElementById("unsent-list");
  list.replaceChildren(...entries.map((entry) => {
    const item = document.createElement("li");
    item.textContent = unsentLabel(entry);
    return item;
  }));
  const canClear = entries.some((entry) => entry.status === "rejected");
  document.getElementById("unsent-clear").hidden = !canClear;
  document.getElementById("unsent-clear-hint").hidden = !canClear;
  if (entries.length === 0) toggleUnsentDialog(false);
}

/** 對話框開著時，後面的頁面（含登出鈕）不能操作，按 Tab 也不會跑過去。 */
function toggleUnsentDialog(open) {
  document.getElementById("unsent-dialog").hidden = !open;
  const behind = [singleStage, dualStage, document.getElementById("unsent-notice"), logoutBtn];
  behind.forEach((element) => { element.inert = open; });
}

/**
 * 老師下載、處理完之後清掉這位（雙人是兩位）學生被退回的成績。待補送的不動：還要等補送。
 * 先用和登出同一個頁內確認框（shared/leave-confirm.js）問過。
 */
async function clearRejectedScores() {
  const count = WebGameOutbox.listOwnRejected().length;
  if (count === 0) return;
  const message = `會從這台電腦刪掉 ${count} 筆被退回的成績，刪掉之後就找不回來。請確定已經下載檔案或處理好了。`;
  const labels = { title: "確定要清除嗎？", stayText: "取消", leaveText: "清除" };
  const ok = await window.confirmLeave(message, labels);
  const clear = document.getElementById("unsent-clear");
  if (!ok) {
    clear.focus();
    return;
  }
  WebGameOutbox.clearOwnRejected();
  renderUnsentScores();
  const close = document.getElementById("unsent-close");
  if (!document.getElementById("unsent-dialog").hidden) close.focus();
  else document.getElementById("unsent-open").focus();
}

function downloadUnsentScores() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const body = JSON.stringify({ exportedAt: now.toISOString(), scores: unsentScores() }, null, 2);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
  link.download = `unsent-scores-${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** 補送可能把成績送出去或移到被退回區；補送完才列待送。 */
function flushUnsentScores() {
  const afterFlush = () => {
    pendingChecked = true;
    renderUnsentScores();
  };
  WebGameOutbox.flush().then(afterFlush, afterFlush);
}

function watchUnsentScores() {
  const dialog = document.getElementById("unsent-dialog");
  const open = document.getElementById("unsent-open");
  const close = () => {
    toggleUnsentDialog(false);
    open.focus();
  };
  open.addEventListener("click", () => {
    renderUnsentScores();
    toggleUnsentDialog(true);
    document.getElementById("unsent-download").focus();
  });
  document.getElementById("unsent-close").addEventListener("click", close);
  document.getElementById("unsent-download").addEventListener("click", downloadUnsentScores);
  document.getElementById("unsent-clear").addEventListener("click", clearRejectedScores);
  // 掛在 document：點過對話框裡的文字，焦點會回到頁面本身，Esc 照樣要能關。
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });
  renderUnsentScores();
  flushUnsentScores();
  // 別的分頁（例如遊戲頁）留下、送出或退回成績時跟著更新。
  window.addEventListener("storage", (event) => {
    if (event.key === null || /^webgame_(pending|rejected|sending)_/.test(event.key)) renderUnsentScores();
  });
}
