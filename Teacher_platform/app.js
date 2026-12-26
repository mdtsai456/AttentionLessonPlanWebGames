// =============================================================================
// Teacher_platform / 老師後台：查看學生進度
// 還沒選學生時顯示場域總覽（overview.js）；選擇學生與施測日後，展開當日五款遊戲的成績與明細。
// 名單與場次來自後端。五款遊戲都是完成前 3 關為 50%，打完後段為 100%。
// =============================================================================

const GAMES = WebGameGames;
const { dayProgress } = WebGameApi;
const { finiteOrNull, isSecondHalf, compareStart, playDetail } = WebGameOverviewStats;
const { escapeHtml, reactionLabel, taipeiTime } = WebGameTeacherFormat;

const studentSelect = document.getElementById("student-select");
const studentSearch = document.getElementById("student-search");
const dayRow = document.getElementById("day-row");
const gameList = document.getElementById("game-list");
const unplayedGames = document.getElementById("unplayed-games");
const emptyHint = document.getElementById("empty-hint");
const schoolOverview = document.getElementById("school-overview");
const reportView = document.getElementById("report-view");
const dayDetail = document.getElementById("day-detail");
const dayPrompt = document.getElementById("day-prompt");
const reportRetry = document.getElementById("report-retry");
const unlockLogin = document.getElementById("unlock-login");
const unlockLoginStatus = document.getElementById("unlock-login-status");
const dayTitle = document.getElementById("day-title");
const recordsBody = document.getElementById("records-tbody");
const logoutBtn = document.getElementById("logout-btn");

const DAY_PROMPT = "請選擇第幾天，查看當天成績。";
const DAY_PROMPT_LOADING = "成績載入中…";
const DAY_PROMPT_ERROR = "成績讀取失敗，請檢查網路後重試。";

/** 每次換學生加一；回應回來時編號不同就是舊學生的，直接丟掉。 */
let reportRequestId = 0;

const state = {
  students: [], // [{ id, name, grade, school, sessionCount, lastPlayedAt }]
  sessions: [], // 目前學生的場次資料。選擇施測日時，用於計算進度。
  reportStatus: "idle", // "idle" | "loading" | "ready" | "error"。目前學生的場次讀取狀態。
  selectedStudentId: "",
  selectedDay: null, // 未選擇施測日時為 null。
  overviewReady: false, // 名單讀到且至少有一位學生時，沒選學生就顯示場域總覽。
  progressByGame: {}, // { [gameId]: 0 | 50 | 100 }
  detailByGame: {}, // { [gameId]: { reached, accuracy, levelAccuracy, ...metrics } }
};

init();

/** 進入頁面後讀取學生名單。require-student.js 已驗證過老師登入。 */
async function init() {
  const { teacherName, school } = WebGameAuth.teacher();
  document.getElementById("view-teacher-name").textContent = `${teacherName} 老師`;
  document.getElementById("view-teacher-school").textContent = school;

  // 被退回的成績（#139，rejected.js）和學生名單各自讀，誰慢都不拖住誰。
  WebGameRejected.load();
  // 名單回來前，選單與提示卡寫「學生名單載入中…」、搜尋框停用（index.html 的初始內容）。
  const records = startSchoolRecords();
  const students = await fetchTeacherStudents();
  state.students = students || [];
  renderStudents();
  if (students) showStudentsLoaded();
  else showStudentsError();
  if (state.students.length) startOverview(records);
  renderDays();
  renderProgress();
}

/** 場域總覽：records 是進頁面時和名單一起送出的全場域成績；點學生卡等於在選單選了這位學生。 */
function startOverview(records) {
  WebGameOverview.init({
    games: GAMES,
    school: teacherSchool(),
    fetchSchoolRecords,
    onRefresh: refreshStudents,
    onPickStudent: (studentId) => {
      selectStudent(studentId);
      renderStudents();
      window.scrollTo(0, 0);
      // 剛點的學生卡跟著總覽藏起來了：焦點移到學生標題，鍵盤與報讀軟體從這裡接著走。
      document.getElementById("view-student-key").focus();
    },
  });
  state.overviewReady = true;
  renderStudents();
  WebGameOverview.load(state.students, records);
}

/**
 * 場域總覽的「重新整理」：名單也重讀，場次數、最後評測時間與新加入的學生才會跟著更新。
 * 名單讀不到就沿用原來的；場域成績那邊會顯示讀取失敗與重試。
 * 總覽只在沒選學生時顯示，所以這裡沒有哪位學生的畫面要跟著更新；之後點進學生會重讀他的成績。
 */
async function refreshStudents() {
  const records = startSchoolRecords();
  const students = await fetchTeacherStudents();
  if (students) {
    state.students = students;
    renderStudents();
  }
  WebGameOverview.load(state.students, records);
}

studentSelect.addEventListener("change", () => {
  selectStudent(studentSelect.value);
});

studentSearch.addEventListener("input", () => {
  renderStudents();
});

logoutBtn.addEventListener("click", () => WebGameLogin.signOut());

dayRow.addEventListener("click", (event) => {
  const button = event.target.closest("[data-day]");
  if (!button || button.disabled) return; // 未選擇學生時，停用施測日按鈕。
  selectDay(Number(button.dataset.day));
});

reportRetry.addEventListener("click", () => {
  if (state.selectedStudentId) selectStudent(state.selectedStudentId);
});

unlockLogin.addEventListener("click", unlockSelectedStudent);

/**
 * 學生密碼輸錯太多次被暫停登入時，老師替他解除。後端只認老師自己場域的學生。
 * 等待期間若已換成別的學生，結果不顯示在新學生底下。
 */
async function unlockSelectedStudent() {
  const studentId = state.selectedStudentId;
  if (!studentId) return;
  unlockLogin.disabled = true;
  unlockLoginStatus.textContent = "";
  let message = "解除失敗，請稍後再試。";
  try {
    const res = await WebGameApi.authPostTimed(
      `/me/students/${encodeURIComponent(studentId)}/unlock-login`,
      teacherToken()
    );
    if (res.ok) {
      const body = await res.json();
      message = body.wasLocked ? "已解除，學生現在可以登入。" : "這個帳號目前沒有被鎖定。";
    }
  } catch {
    // 連不上後端時顯示上面的失敗訊息。
  }
  unlockLogin.disabled = false;
  if (state.selectedStudentId === studentId) unlockLoginStatus.textContent = message;
}

/**
 * 切換學生時，先清除上一位的場次、已選施測日與進度，再重新取得該學生的場次。
 * 載入中與讀取失敗時，停用施測日按鈕。較晚返回的舊學生回應直接丟棄。
 * @param {string} studentId 下拉選單的 value。空字串表示返回「請選擇學生」。
 */
async function selectStudent(studentId) {
  const requestId = ++reportRequestId;
  state.selectedStudentId = studentId;
  unlockLoginStatus.textContent = "";
  state.selectedDay = null;
  state.progressByGame = {};
  state.detailByGame = {};
  state.sessions = [];
  state.reportStatus = studentId ? "loading" : "idle";
  renderDays();
  renderProgress();
  if (!studentId) return;

  let sessions = null;
  try {
    sessions = await fetchStudentReport(studentId);
  } catch {
    sessions = null;
  }
  if (requestId !== reportRequestId) return; // 期間已換成別的學生
  state.sessions = sessions || [];
  state.reportStatus = sessions ? "ready" : "error";
  // 這裡拿到的是最新的成績，順手更新總覽，回去看時數字一致。
  if (sessions && state.overviewReady) WebGameOverview.setReport(studentId, sessions);
  if (sessions) updateStudent(studentId, sessions);
  renderDays();
  renderProgress();
}

/** 名單上的場次數與最後評測時間換成剛讀到的，標頭和選單才不會和下面的成績對不起來。 */
function updateStudent(studentId, sessions) {
  const student = state.students.find((item) => item.id === studentId);
  // 名單剛重讀過、這位學生已經不在場域裡：沒有名單資料可更新，下面的成績照樣顯示。
  if (!student) return;
  student.sessionCount = sessions.length;
  student.lastPlayedAt = sessions.map((session) => session.startTime).sort().pop() || "";
  renderStudents();
}

/** 選擇施測日後，立即更新選取狀態與進度。選擇學生時，已取得場次資料。 */
function selectDay(day) {
  if (!state.selectedStudentId || state.reportStatus !== "ready") return;
  state.selectedDay = day;
  state.progressByGame = dayProgress(state.sessions, day, GAMES);
  state.detailByGame = detailFromSessions(state.sessions, day);
  markSelectedDay(day);
  renderProgress();
}

function markSelectedDay(day) {
  dayRow.querySelectorAll("[data-day]").forEach((button) => {
    const selected = Number(button.dataset.day) === day;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

/**
 * 將學生名單加入下拉選單。第一個 option 顯示提示文字。
 * 依年級分組（<optgroup>）；同一年級內，有施測紀錄的學生排前面，已測 0 場的排最後，
 * 其餘維持後端給的順序。
 * 搜尋框有字時只列出 ID 含該字的學生（不分大小寫）；目前選中的學生一律保留，
 * 否則選單會被清回「請選擇學生」，跟下方顯示的報表對不起來。
 */
function renderStudents() {
  const keyword = studentSearch.value.trim().toUpperCase();
  const matched = state.students.filter(
    (student) => student.id === state.selectedStudentId || student.name.toUpperCase().includes(keyword)
  );

  const studentsByGrade = new Map();
  for (const student of matched) {
    if (!studentsByGrade.has(student.grade)) studentsByGrade.set(student.grade, []);
    studentsByGrade.get(student.grade).push(student);
  }

  const groups = [...studentsByGrade]
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .map(([grade, students]) => {
      const options = students
        .sort((a, b) => Number(b.sessionCount > 0) - Number(a.sessionCount > 0))
        .map(
          (student) =>
            `<option value="${escapeHtml(student.id)}">個案 ${escapeHtml(student.name)}（已測 ${escapeHtml(student.sessionCount)} 場）</option>`
        )
        .join("");
      return `<optgroup label="${escapeHtml(grade)}">${options}</optgroup>`;
    })
    .join("");

  const placeholder = keyword && !matched.length ? "找不到符合的學生"
    : state.overviewReady ? "全部學生（場域總覽）" : "請選擇學生";
  studentSelect.innerHTML = `
    <option value="">${placeholder}</option>
    ${groups}
  `;
  studentSelect.value = state.selectedStudentId;
}

/** 每位玩家最多 24 個施測日，天數固定為第 1～24 天。 */
const TRAINING_DAYS = Array.from({ length: 24 }, (_, index) => index + 1);

/**
 * 繪製第 1～24 天的按鈕。
 * 未選擇學生、場次載入中或讀取失敗時，停用所有按鈕。
 */
function renderDays() {
  const hasStudent = Boolean(state.selectedStudentId) && state.reportStatus === "ready";
  const daysWithData = new Set(state.sessions.map((session) => Number(session.currentDay)));

  dayRow.innerHTML = TRAINING_DAYS
    .map((day) => {
      const selected = state.selectedDay === day;
      const hasData = daysWithData.has(day) ? " has-data" : "";
      const disabled = hasStudent ? "" : " disabled";
      return `
        <button
          type="button"
          class="day-btn${selected ? " is-selected" : ""}${hasData}"
          data-day="${day}"
          aria-pressed="${selected}"
          ${disabled}
        >
          第 ${day} 天${hasData ? '<span class="visually-hidden">，有成績</span>' : ""}
        </button>
      `;
    })
    .join("");
}

/**
 * 學生與施測日皆已選擇時，繪製進度清單。
 * 否則顯示「請先選擇學生與天數」或「請選擇第幾天」。
 */
function renderProgress() {
  const hasStudent = Boolean(state.selectedStudentId);
  const hasDay = state.selectedDay != null;
  emptyHint.hidden = hasStudent || state.overviewReady;
  schoolOverview.hidden = hasStudent || !state.overviewReady;
  reportView.hidden = !hasStudent;
  dayPrompt.hidden = !hasStudent || hasDay;
  dayPrompt.textContent =
    state.reportStatus === "loading" ? DAY_PROMPT_LOADING
      : state.reportStatus === "error" ? DAY_PROMPT_ERROR
        : DAY_PROMPT;
  reportRetry.hidden = !hasStudent || hasDay || state.reportStatus !== "error";
  dayDetail.hidden = !hasDay;
  if (hasStudent) fillStudentMeta();
  if (!hasDay) {
    gameList.innerHTML = "";
    recordsBody.innerHTML = "";
    return;
  }

  dayTitle.textContent = `第 ${state.selectedDay} 天的遊戲`;
  const played = GAMES.filter((game) => state.detailByGame[game.id]);
  const unplayed = GAMES.filter((game) => !state.detailByGame[game.id]);
  gameList.innerHTML = played.map((game) => {
    const percent = state.progressByGame[game.id];
    const detail = state.detailByGame[game.id];
    return `
      <article class="game-card">
        <div class="card-head">
          <span>${game.name}</span>
          <span class="card-percent">${percent}%</span>
        </div>
        <div class="progress-track" data-progress="${percent}" role="img" aria-label="${game.name}進度 ${percent}%">
          <div class="progress-fill"></div>
        </div>
        ${renderLevelDetail(detail, game.id)}
      </article>
    `;
  }).join("");
  unplayedGames.hidden = !unplayed.length;
  unplayedGames.textContent = `這天還沒玩：${unplayed.map((game) => game.name).join("、")}`;
  renderRecords();
}

function fillStudentMeta() {
  const student = state.students.find((item) => item.id === state.selectedStudentId);
  if (!student) return;
  document.getElementById("view-student-key").textContent = `受試個案：${student.name}`;
  document.getElementById("view-school-name").textContent =
    `所屬場域：${student.school || teacherSchool()}`;
  document.getElementById("view-total-sessions").textContent = String(student.sessionCount || 0);
  document.getElementById("view-last-played").textContent = taipeiTime(student.lastPlayedAt) || "尚無評測紀錄";
}

function renderRecords() {
  // 依開始時間排（同一秒開始時比 sessionId，不看後端給的順序）；顯示時才轉台灣時間。
  const rows = state.sessions
    .filter((session) => Number(session.currentDay) === Number(state.selectedDay))
    .sort(compareStart);

  if (!rows.length) {
    recordsBody.innerHTML = '<tr><td class="empty-row" colspan="7">這天尚無施測紀錄</td></tr>';
    return;
  }

  recordsBody.innerHTML = rows.map((session) => {
    const stats = session.stats || {};
    const double = session.mode === "double";
    return `
      <tr>
        <td><strong>${escapeHtml(gameLabel(session.gameType))}</strong></td>
        <td><span class="mode-tag ${double ? "double" : "single"}">${double ? "雙人" : "單人"}</span></td>
        <td><strong>${formatAccuracy(stats.accuracy)}</strong></td>
        <td>${escapeHtml(stats.correctCount ?? "—")} / ${escapeHtml(stats.wrongCount ?? "—")}</td>
        <td>${formatDuration(stats.duration)}</td>
        <td>${isSecondHalf(session) ? "6（第 4～6 關）" : escapeHtml(stats.stage ?? "—")}</td>
        <td>${escapeHtml(taipeiTime(session.startTime) || "—")}</td>
      </tr>
    `;
  }).join("");
}

function gameLabel(gameType) {
  const game = GAMES.find((item) => item.id === gameType);
  return game ? game.name : gameType;
}

function renderLevelDetail(detail, gameId) {
  const levels = Array.isArray(detail.levelAccuracy) ? detail.levelAccuracy : null;
  const reached = detail.reached;
  const rows = Array.from({ length: 6 }, (_, index) => {
    const level = index + 1;
    const value = levels ? finiteOrNull(levels[index]) : null;
    let text = "尚未遊玩";
    if (value != null) text = formatAccuracy(value);
    else if (reached != null && level <= reached) text = "尚無各關紀錄";
    return `<li><span>第 ${level} 關</span><strong>${text}</strong></li>`;
  }).join("");
  const note = levels && levels.length ? "" : "這筆是較早的成績，只有整場正確率。";
  return `
    <dl class="metric-list">${renderMetrics(detail, gameId)}</dl>
    <p class="level-accuracy">各關正確率</p>
    <ol class="level-list">${rows}</ol>
    ${note ? `<p class="level-note">${note}</p>` : ""}
  `;
}

function renderMetrics(detail, gameId) {
  const total = finiteOrNull(detail.questionCount);
  const wrong = finiteOrNull(detail.wrongCount);
  const correct = finiteOrNull(detail.correctCount);
  const denom = total != null && total > 0
    ? total
    : (correct != null && wrong != null ? correct + wrong : NaN);
  const error = wrong != null && Number.isFinite(denom) && denom > 0 ? wrong / denom : NaN;
  const rows = [
    ["遊玩時間", formatDuration(detail.duration)],
    [reactionLabel(gameId), formatDuration(detail.avgReactionMs)],
    ["正確率", formatAccuracy(detail.accuracy)],
    ["錯誤率", formatAccuracy(error)],
  ];
  if (gameId !== "IM") {
    rows.push(["總題數", total == null ? "—" : String(total)]);
  }
  if (gameId === "DAT") {
    rows.push(["準心對準時長比", formatAccuracy(detail.aimRatio)]);
    rows.push(["專心時間", formatDuration(detail.focusMs)]);
  }
  return rows
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`)
    .join("");
}

function formatDuration(value) {
  // Number(null) 是 0（有限數字），不能直接丟進 Number.isFinite 判斷，
  // 否則沒有紀錄（null）會被當成「剛好是 0」，顯示「0.0 秒」而不是「—」。
  if (value == null) return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${(number / 1000).toFixed(1)} 秒`;
}

function formatAccuracy(value) {
  // 同 formatDuration：Number(null) 是 0，要先排除 null 才不會誤判成「剛好是 0%」。
  if (value == null) return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const percent = number <= 1 ? Math.round(number * 100) : Math.round(number);
  return `${percent}%`;
}

function teacherToken() {
  return WebGameAuth.teacher().token;
}

function teacherSchool() {
  return WebGameAuth.teacher().school;
}

/** 這位學生的成績。讀取失敗或逾時（WebGameApi.authGetJson）丟出錯誤。 */
async function fetchStudentReport(studentKey) {
  const body = await WebGameApi.authGetJson(
    `/students/${encodeURIComponent(studentKey)}/report?school=${encodeURIComponent(teacherSchool())}`,
    teacherToken()
  );
  return Array.isArray(body.records) ? body.records : [];
}

/** 全場域每位學生的成績：Map（studentKey → records）。讀取失敗或逾時丟出錯誤。 */
async function fetchSchoolRecords() {
  const body = await WebGameApi.authGetJson("/me/students/records", teacherToken());
  return new Map((body.students || []).map((student) => [student.studentKey, student.records]));
}

/**
 * 和名單同時送出全場域的成績，回傳還在等的 Promise，交給場域總覽。
 * 失敗由總覽顯示；先接住一次，成績比名單早失敗時，瀏覽器才不會報成沒有人處理的錯誤。
 */
function startSchoolRecords() {
  const records = fetchSchoolRecords();
  records.catch(() => {});
  return records;
}

/** 讀取登入老師的學生名單。讀取失敗或逾時回傳 null，和「沒有學生」分開。 */
async function fetchTeacherStudents() {
  try {
    const body = await WebGameApi.authGetJson("/me/students", teacherToken());
    return (body.students || []).map((student) => ({
      id: student.studentKey,
      name: student.studentKey,
      grade: student.grade || "未分年級",
      school: student.school,
      sessionCount: student.sessionCount || 0,
      lastPlayedAt: student.lastPlayedAt || "",
    }));
  } catch {
    return null;
  }
}

/** 名單讀到了：搜尋框可用。提示卡之後只在這個場域沒有學生時看得到。 */
function showStudentsLoaded() {
  studentSearch.disabled = false;
  emptyHint.querySelector("h3").textContent = "請於上方選取學生";
}

/** 名單讀不到時，在下拉選單與提示卡說明，不要看起來像是沒有學生。 */
function showStudentsError() {
  studentSearch.disabled = true;
  studentSelect.innerHTML = '<option value="">學生名單讀取失敗</option>';
  emptyHint.querySelector("h3").textContent = "學生名單讀取失敗";
  emptyHint.querySelector("p").textContent = "請檢查網路後重新整理頁面。";
  emptyHint.classList.add("is-error");
}

/**
 * 每個遊戲一張卡片，單人雙人一起看。挑哪一列、前後半怎麼合併由 overview-stats.js 的 playDetail 決定，
 * 和場域總覽同一套規則。
 */
function detailFromSessions(sessions, day) {
  const rowsByGame = {};
  sessions.forEach((session) => {
    if (Number(session.currentDay) !== Number(day)) return;
    const gameId = session.gameType;
    if (!GAMES.some((game) => game.id === gameId)) return;
    (rowsByGame[gameId] = rowsByGame[gameId] || []).push(session);
  });
  return Object.fromEntries(Object.entries(rowsByGame).map(([gameId, rows]) => [gameId, playDetail(rows)]));
}
