// 場域總覽：還沒選學生時，先看整個場域。
// 整體趨勢、每位學生的小卡、五款遊戲第一個月對第二個月。數字都由 overview-stats.js 算。
(function (global) {
  const Stats = global.WebGameOverviewStats;
  const { escapeHtml, reactionLabel } = global.WebGameTeacherFormat;
  const { ALL_GAMES, WEEKS, WEEKS_PER_CYCLE, TOTAL_DAYS } = Stats;

  /** 進步或退步不到這個幅度就當持平，避免把一兩題的差距說成趨勢。 */
  const FLAT_POINTS = 2;
  const INK = "#2f7a3e";
  const GRID = "#e3ebe5";

  const el = (id) => document.getElementById(id);
  let dom = null;
  let options = null;

  const state = {
    students: [],
    reports: new Map(), // studentId → { status: "loading" | "ready" | "error", summary }
    game: ALL_GAMES,
    metric: "accuracy",
    sort: "list", // 學生一覽："list" 依名單 | "decline" 退步最多的在前
    loadId: 0, // 每次重新讀取加一，舊的回應回來時直接丟掉
    loadedAt: null,
  };

  function gameName(gameId) {
    const game = options.games.find((item) => item.id === gameId);
    return game ? game.name : gameId;
  }

  function formatPercent(value, digits = 0) {
    return value == null ? "—" : `${(value * 100).toFixed(digits)}%`;
  }

  function formatSeconds(ms) {
    return ms == null ? "—" : `${(ms / 1000).toFixed(2)} 秒`;
  }

  function formatValue(value, metric, digits) {
    return metric === "accuracy" ? formatPercent(value, digits) : formatSeconds(value);
  }

  /** 進步幅度用百分點，並同時給符號與文字，不只靠顏色。 */
  function changeBadge(change) {
    if (change == null) return '<span class="ov-change is-none">尚無法比較</span>';
    // 先取到顯示的位數再比：浮點誤差會讓剛好 2.0 的變化有時算持平、有時算進步。
    const points = Math.round(change * 1000) / 10;
    if (Math.abs(points) < FLAT_POINTS) {
      return `<span class="ov-change is-flat">─ 持平（${points >= 0 ? "+" : "−"}${Math.abs(points).toFixed(1)}）</span>`;
    }
    return points > 0
      ? `<span class="ov-change is-up">▲ 進步 ${points.toFixed(1)} 個百分點</span>`
      : `<span class="ov-change is-down">▼ 退步 ${Math.abs(points).toFixed(1)} 個百分點</span>`;
  }

  function readySummaries() {
    return state.students
      .map((student) => state.reports.get(student.id))
      .filter((report) => report && report.status === "ready")
      .map((report) => report.summary);
  }

  function countByStatus(status) {
    return state.students.filter((student) => {
      const report = state.reports.get(student.id);
      return report && report.status === status;
    }).length;
  }

  // ---------------------------------------------------------------------------
  // 讀取

  /**
   * 一次讀完全場域的成績。整批失敗時每位都標成讀取失敗，畫面顯示重試。
   * records 是呼叫端和名單同時送出的那個請求；按「重試」時沒有，這裡自己讀。
   */
  async function load(students, records = options.fetchSchoolRecords()) {
    const loadId = ++state.loadId;
    state.students = students.slice();
    state.reports = new Map(students.map((student) => [student.id, { status: "loading", summary: null }]));
    state.loadedAt = null;
    render();

    let recordsById = new Map();
    try {
      recordsById = await records;
    } catch {
      // 留空：下面每位都會標成讀取失敗。
    }
    if (loadId !== state.loadId) return;
    for (const student of state.students) {
      // 讀取期間老師可能已經點進這位學生，那邊拿到的比較新，不要蓋掉。
      if (state.reports.get(student.id).status !== "loading") continue;
      const records = recordsById.get(student.id);
      state.reports.set(student.id, records
        ? { status: "ready", summary: Stats.summarizeStudent(records) }
        : { status: "error", summary: null });
    }
    state.loadedAt = new Date();
    render();
  }

  /** 逐日頁面剛讀到這位學生最新的成績，總覽一起更新。 */
  function setReport(studentId, records) {
    if (!state.reports.has(studentId)) return;
    state.reports.set(studentId, { status: "ready", summary: Stats.summarizeStudent(records) });
    render();
  }

  // ---------------------------------------------------------------------------
  // 畫面

  function render() {
    if (!dom) return;
    renderStatus();
    const summaries = readySummaries();
    const loading = countByStatus("loading");
    dom.body.hidden = !summaries.length;
    dom.refresh.disabled = loading > 0;
    if (!summaries.length) return;
    renderTrend(summaries);
    renderStudents();
    renderGames(summaries);
  }

  function renderStatus() {
    const total = state.students.length;
    const loading = countByStatus("loading");
    const failed = state.students.filter((student) => state.reports.get(student.id).status === "error");

    const time = state.loadedAt
      ? `，${String(state.loadedAt.getHours()).padStart(2, "0")}:${String(state.loadedAt.getMinutes()).padStart(2, "0")} 讀取`
      : "";
    dom.sub.textContent = `${options.school || "--"} · ${total} 位學生 · 僅計單人模式${time}`;

    let html = "";
    if (loading) {
      html = '<p class="ov-loading">成績載入中…</p>';
    } else if (total && failed.length === total) {
      html = '<p class="ov-error">成績讀取失敗，請檢查網路後重試。</p>'
        + '<button type="button" class="btn-text" data-action="retry">重試</button>';
    } else if (failed.length) {
      const names = failed.map((student) => escapeHtml(student.name)).join("、");
      html = `<p class="ov-error">${total} 位學生中有 ${failed.length} 位的成績讀取失敗，以下數字不含這 ${failed.length} 位：${names}</p>`
        + '<button type="button" class="btn-text" data-action="retry">重試</button>';
    }
    dom.status.innerHTML = html;
    dom.status.hidden = !html;
  }

  function renderControls() {
    if (!dom.game.options.length) {
      dom.game.innerHTML = `<option value="${ALL_GAMES}">全部遊戲</option>`
        + options.games.map((game) => `<option value="${escapeHtml(game.id)}">${escapeHtml(game.name)}</option>`).join("");
    }
    dom.game.value = state.game;
    const single = state.game !== ALL_GAMES;
    dom.metricButtons.forEach((button) => {
      const metric = button.dataset.metric;
      if (metric === "reactionMs") {
        button.disabled = !single;
        button.textContent = reactionLabel(state.game);
        button.title = single ? "" : "先選一款遊戲。五款的反應時間性質不同，不能混在一起平均。";
      }
      button.setAttribute("aria-pressed", String(metric === state.metric));
    });
  }

  /** 趨勢圖這一塊：選單、按鈕、標題與圖。切換遊戲或指標時只重畫這裡。 */
  function renderTrend(summaries) {
    renderControls();
    const hasData = summaries.some((summary) => summary.lastDay != null);
    const metric = state.metric;
    const query = { game: state.game, metric };
    const weeks = Stats.schoolWeekly(summaries, query);
    const cycles = Stats.schoolCycles(summaries, query);
    const label = metric === "accuracy" ? "正確率" : reactionLabel(state.game);
    const scope = state.game === ALL_GAMES ? "全部遊戲" : gameName(state.game);

    if (!hasData) {
      dom.headline.innerHTML = "";
      dom.trend.innerHTML = '<p class="ov-empty">這個場域還沒有任何成績。</p>';
      dom.note.textContent = "";
      dom.table.innerHTML = "";
      return;
    }

    dom.headline.innerHTML = cycles.change == null
      ? `<span class="ov-headline-label">${escapeHtml(scope)} · ${label}</span><span class="ov-change is-none">還沒有學生同時有兩個月的成績，無法比較前後</span>`
      : `<span class="ov-headline-label">${escapeHtml(scope)} · ${label}</span>`
        + `<span class="ov-headline-value">第一個月 <strong>${formatValue(cycles.first, metric, 1)}</strong>`
        + ` → 第二個月 <strong>${formatValue(cycles.second, metric, 1)}</strong></span>`
        + (metric === "accuracy" ? changeBadge(cycles.change) : reactionBadge(cycles));

    dom.trend.innerHTML = trendSvg(weeks, metric, `${scope}${label}，第 1 到第 8 週`);
    dom.note.textContent = "每位學生先算自己那一週的平均，再把有成績的學生平均起來，每位學生份量相同。"
      + (cycles.students ? `前後比較只算兩個月都有成績的 ${cycles.students} 位學生。` : "");
    dom.table.innerHTML = `
      <table class="report-table">
        <thead><tr><th>訓練週</th><th>${label}</th><th>有成績的學生</th></tr></thead>
        <tbody>${weeks.map((week) => `
          <tr><td>第 ${week.week} 週${week.week === WEEKS_PER_CYCLE + 1 ? "（休息一個月後）" : ""}</td>
          <td>${formatValue(week.value, metric, 1)}</td><td>${week.students} 位</td></tr>`).join("")}
        </tbody>
      </table>`;
  }

  /** 反應時間是越短越好，文字要講清楚方向。 */
  function reactionBadge(cycles) {
    if (!(cycles.first > 0)) return '<span class="ov-change is-none">尚無法比較</span>';
    const ratio = (cycles.second - cycles.first) / cycles.first;
    if (Math.abs(ratio) < 0.02) return '<span class="ov-change is-flat">─ 持平</span>';
    return ratio < 0
      ? `<span class="ov-change is-up">▼ 變快 ${(Math.abs(ratio) * 100).toFixed(1)}%</span>`
      : `<span class="ov-change is-down">▲ 變慢 ${(ratio * 100).toFixed(1)}%</span>`;
  }

  function niceCeil(max) {
    if (!(max > 0)) return 1;
    const exp = 10 ** Math.floor(Math.log10(max));
    const frac = max / exp;
    return (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10) * exp;
  }

  // pad：第一點與最後一點離繪圖區邊緣的距離，數字標籤才不會壓到縱軸刻度。
  // w：圖的座標寬度。放圖的框比它寬就照比例放大；比它窄時改用框的寬度畫（一個單位就是 1px），
  // 字才不會跟著縮小（#279）；比 minW 還窄就在框裡左右捲（style.css 的 .ov-trend svg 是同一個數字）。
  const TREND = { w: 1000, minW: 560, h: 300, l: 58, r: 16, t: 26, b: 58, pad: 48, gap: 1.3 };

  let drawWidth = TREND.w;

  /** 這次要畫多寬。總覽被藏起來時（正在看某位學生）量不到，沿用上一次的。 */
  function trendWidth() {
    const box = dom.trend.clientWidth;
    if (box) drawWidth = Math.min(TREND.w, Math.max(TREND.minW, box));
    return drawWidth;
  }

  /** 相鄰兩週的距離。 */
  function weekStep(w) {
    return (w - TREND.l - TREND.r - TREND.pad * 2) / (WEEKS - 1 + TREND.gap);
  }

  /** 第 4、5 週之間多留一段，那是休息的一個月。 */
  function weekX(week, w) {
    return TREND.l + TREND.pad + (week - 1 + (week > WEEKS_PER_CYCLE ? TREND.gap : 0)) * weekStep(w);
  }

  /** 有值的週連成線。沒資料的週與休息的那個月都把線斷開。 */
  function segments(weeks) {
    const parts = [];
    let current = [];
    weeks.forEach((week) => {
      if (week.week === WEEKS_PER_CYCLE + 1 || week.value == null) {
        if (current.length) parts.push(current);
        current = [];
      }
      if (week.value != null) current.push(week);
    });
    if (current.length) parts.push(current);
    return parts;
  }

  function trendSvg(weeks, metric, title) {
    const { h, l, r, t, b } = TREND;
    const w = trendWidth();
    const x = (week) => weekX(week, w);
    const percent = metric === "accuracy";
    const values = weeks.map((week) => week.value).filter((value) => value != null);
    // 正確率固定畫 0～100%，不把軸切短來放大起伏。
    const top = percent ? 1 : niceCeil(Math.max(...values, 0));
    const ticks = (percent ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1]).map((step) => step * top);
    const y = (value) => t + (1 - value / top) * (h - t - b);
    const tickText = (value) => (percent ? `${Math.round(value * 100)}%` : formatSeconds(value));

    const grid = ticks.map((tick) => `
      <line x1="${l}" x2="${w - r}" y1="${y(tick)}" y2="${y(tick)}" stroke="${GRID}" stroke-width="1"/>
      <text x="${l - 10}" y="${y(tick) + 4}" text-anchor="end" class="ov-axis">${tickText(tick)}</text>`).join("");

    const restInset = weekStep(w) * 0.4;
    const restLeft = x(WEEKS_PER_CYCLE) + restInset;
    const restRight = x(WEEKS_PER_CYCLE + 1) - restInset;
    const rest = `
      <rect x="${restLeft}" y="${t}" width="${restRight - restLeft}" height="${h - t - b}" fill="#f1f6f2"/>
      <text x="${(restLeft + restRight) / 2}" y="${t + (h - t - b) / 2 + 4}" text-anchor="middle" class="ov-rest">休息一個月</text>`;

    const months = [[1, WEEKS_PER_CYCLE, "第一個月"], [WEEKS_PER_CYCLE + 1, WEEKS, "第二個月"]].map(([from, to, text]) => `
      <line x1="${x(from) - 14}" x2="${x(to) + 14}" y1="${h - 22}" y2="${h - 22}" stroke="#c3d1c7" stroke-width="1"/>
      <text x="${(x(from) + x(to)) / 2}" y="${h - 6}" text-anchor="middle" class="ov-month">${text}</text>`).join("");

    const lines = segments(weeks).map((part) => `
      <polyline fill="none" stroke="${INK}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"
        points="${part.map((week) => `${x(week.week)},${y(week.value)}`).join(" ")}"/>`).join("");

    // 只在每個月的頭尾直接標數字，其餘滑過去或用鍵盤聚焦再看，圖才不會擠。
    const labelled = new Set([1, WEEKS_PER_CYCLE, WEEKS_PER_CYCLE + 1, WEEKS]);
    const points = weeks.map((week) => {
      const cx = x(week.week);
      const axis = `<text x="${cx}" y="${h - b + 20}" text-anchor="middle" class="ov-axis">第 ${week.week} 週</text>`;
      if (week.value == null) {
        return `${axis}<text x="${cx}" y="${t + (h - t - b) / 2}" text-anchor="middle" class="ov-axis">無資料</text>`;
      }
      const text = formatValue(week.value, metric, 1);
      const tip = `第 ${week.week} 週　${text}　${week.students} 位學生有成績`;
      return `${axis}
        <g class="ov-point" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}" data-x="${cx}" data-y="${y(week.value)}">
          <circle cx="${cx}" cy="${y(week.value)}" r="22" fill="transparent"/>
          <circle cx="${cx}" cy="${y(week.value)}" r="5" fill="#ffffff" stroke="${INK}" stroke-width="2"/>
          ${labelled.has(week.week) ? `<text x="${cx}" y="${y(week.value) - 12}" text-anchor="middle" class="ov-value">${text}</text>` : ""}
        </g>`;
    }).join("");

    return `<svg viewBox="0 0 ${w} ${h}" role="group" aria-label="${escapeHtml(title)}">${grid}${rest}${months}${lines}${points}</svg>
      <div class="ov-tip" hidden></div>`;
  }

  /** 學生小卡裡的迷你趨勢。所有卡片共用 0～100% 的刻度，才能互相比較。 */
  function sparkline(weeks) {
    const w = 168;
    const h = 44;
    const pad = 5;
    const gap = 0.9;
    const unit = (w - pad * 2) / (WEEKS - 1 + gap);
    const x = (week) => pad + (week - 1 + (week > WEEKS_PER_CYCLE ? gap : 0)) * unit;
    const y = (value) => pad + (1 - value) * (h - pad * 2);
    const parts = segments(weeks.map((value, index) => ({ week: index + 1, value })));
    const lines = parts.map((part) => (part.length > 1
      ? `<polyline fill="none" stroke="${INK}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${part.map((week) => `${x(week.week)},${y(week.value)}`).join(" ")}"/>`
      : `<circle cx="${x(part[0].week)}" cy="${y(part[0].value)}" r="2" fill="${INK}"/>`)).join("");
    const last = parts.length ? parts[parts.length - 1][parts[parts.length - 1].length - 1] : null;
    const dot = last ? `<circle cx="${x(last.week)}" cy="${y(last.value)}" r="3" fill="${INK}"/>` : "";
    const restX = (x(WEEKS_PER_CYCLE) + x(WEEKS_PER_CYCLE + 1)) / 2;
    return `<svg viewBox="0 0 ${w} ${h}" class="ov-spark" aria-hidden="true">
      <line x1="${pad}" x2="${w - pad}" y1="${y(0.5)}" y2="${y(0.5)}" stroke="${GRID}" stroke-width="1"/>
      <line x1="${restX}" x2="${restX}" y1="${pad}" y2="${h - pad}" stroke="#c3d1c7" stroke-width="1" stroke-dasharray="2 3"/>
      ${lines}${dot}</svg>`;
  }

  /** 退步最多的在前；還不能比較前後的學生排最後，維持名單順序。 */
  function byDecline(students) {
    const changeOf = ({ id }) => {
      const { status, summary } = state.reports.get(id);
      return (status === "ready" ? Stats.studentCycles(summary).change : null) ?? Infinity;
    };
    return students
      .map((student) => ({ student, change: changeOf(student) }))
      .sort((a, b) => (a.change === b.change ? 0 : a.change - b.change))
      .map(({ student }) => student);
  }

  function renderStudents() {
    const students = state.sort === "decline" ? byDecline(state.students) : state.students;
    dom.students.innerHTML = students.map((student) => {
      const report = state.reports.get(student.id);
      const name = escapeHtml(student.name);
      const open = `<button type="button" class="ov-student" data-student="${escapeHtml(student.id)}" aria-label="查看 ${name} 的逐日成績">`;
      if (report.status === "loading") {
        return `${open}<span class="ov-student-name">${name}</span><span class="ov-student-meta">載入中…</span></button>`;
      }
      if (report.status === "error") {
        return `${open}<span class="ov-student-name">${name}</span><span class="ov-student-meta ov-error">成績讀取失敗</span></button>`;
      }
      const summary = report.summary;
      if (summary.lastDay == null) {
        return `${open}<span class="ov-student-name">${name}</span><span class="ov-student-meta">尚無成績</span></button>`;
      }
      const cycles = Stats.studentCycles(summary);
      // 這裡是「這個月的正確率」，用那個月所有成績；進步幅度才只比兩個月都有的遊戲。
      const latest = cycles.secondAll != null ? ["第二個月", cycles.secondAll] : ["第一個月", cycles.firstAll];
      const partial = summary.partialDays ? `，另有 ${summary.partialDays} 次沒做完` : "";
      return `${open}
        <span class="ov-student-name">${name}</span>
        <span class="ov-student-meta">已完成 ${summary.completedDays}／${TOTAL_DAYS} 次${partial}</span>
        ${sparkline(Stats.studentWeekly(summary))}
        <span class="ov-student-score">${latest[0]}正確率 <strong>${formatPercent(latest[1])}</strong></span>
        ${changeBadge(cycles.change)}
      </button>`;
    }).join("");
  }

  function renderGames(summaries) {
    const rows = Stats.schoolGames(summaries);
    const pos = (value) => `${(value * 100).toFixed(2)}%`;
    dom.games.innerHTML = rows.map((row) => {
      const name = escapeHtml(gameName(row.gameId));
      if (row.change == null) {
        return `<div class="ov-game"><span class="ov-game-name">${name}</span>
          <span class="ov-track"></span><span class="ov-game-text ov-change is-none">尚無法比較</span></div>`;
      }
      const left = Math.min(row.first, row.second);
      const width = Math.abs(row.second - row.first);
      const tip = `${name}：第一個月 ${formatPercent(row.first, 1)}，第二個月 ${formatPercent(row.second, 1)}，${row.students} 位學生`;
      return `<div class="ov-game" title="${tip}">
        <span class="ov-game-name">${name}</span>
        <span class="ov-track" role="img" aria-label="${tip}">
          <span class="ov-track-bar" style="left:${pos(left)};width:${pos(width)}"></span>
          <span class="ov-dot is-first" style="left:${pos(row.first)}"></span>
          <span class="ov-dot is-second" style="left:${pos(row.second)}"></span>
        </span>
        <span class="ov-game-text">${formatPercent(row.first)} → <strong>${formatPercent(row.second)}</strong> ${changeBadge(row.change)}</span>
      </div>`;
    }).join("");
  }

  // ---------------------------------------------------------------------------
  // 互動

  function showTip(point) {
    const tip = dom.trend.querySelector(".ov-tip");
    const svg = dom.trend.querySelector("svg");
    if (!tip || !svg) return;
    const { width } = svg.getBoundingClientRect();
    const scale = width / svg.viewBox.baseVal.width;
    tip.textContent = point.dataset.tip;
    tip.hidden = false;
    // 提示框以資料點為中心、放在上方；靠近左右邊緣時往內推，上面放不下就改放下方，不被圖表的邊界裁掉。
    const half = tip.offsetWidth / 2;
    const y = Number(point.dataset.y) * scale;
    tip.style.left = `${Math.min(Math.max(Number(point.dataset.x) * scale, half), width - half)}px`;
    tip.style.top = `${y}px`;
    tip.classList.toggle("is-below", y < tip.offsetHeight + 14);
  }

  function hideTip() {
    const tip = dom.trend.querySelector(".ov-tip");
    if (tip) tip.hidden = true;
  }

  function bind() {
    dom.game.addEventListener("change", () => {
      state.game = dom.game.value;
      // 切回全部遊戲時，反應時間不適用，回到正確率。
      if (state.game === ALL_GAMES) state.metric = "accuracy";
      renderTrend(readySummaries());
    });
    dom.metricButtons.forEach((button) => button.addEventListener("click", () => {
      state.metric = button.dataset.metric;
      renderTrend(readySummaries());
    }));
    dom.sort.addEventListener("change", () => {
      state.sort = dom.sort.value;
      renderStudents();
    });
    dom.refresh.addEventListener("click", () => {
      // 名單重讀期間也不能再按；讀完由 load() 的 render() 接手。
      dom.refresh.disabled = true;
      options.onRefresh();
    });
    dom.status.addEventListener("click", (event) => {
      if (event.target.closest('[data-action="retry"]')) load(state.students);
    });
    dom.students.addEventListener("click", (event) => {
      const button = event.target.closest("[data-student]");
      if (button) options.onPickStudent(button.dataset.student);
    });
    ["mouseover", "focusin"].forEach((type) => dom.trend.addEventListener(type, (event) => {
      const point = event.target.closest(".ov-point");
      if (point) showTip(point);
    }));
    ["mouseout", "focusout"].forEach((type) => dom.trend.addEventListener(type, (event) => {
      if (event.target.closest(".ov-point")) hideTip();
    }));
  }

  /**
   * @param {{ games: {id: string, name: string}[], school: string,
   *           fetchSchoolRecords: () => Promise<Map<string, object[]>>,
   *           onRefresh: () => void,
   *           onPickStudent: (studentId: string) => void }} config
   *   onRefresh：按了「重新整理」；呼叫端重讀名單與成績後再呼叫 load(students, records)。
   */
  function init(config) {
    options = config;
    dom = {
      sub: el("overview-sub"),
      refresh: el("overview-refresh"),
      status: el("overview-status"),
      body: el("overview-body"),
      game: el("overview-game"),
      metricButtons: [...document.querySelectorAll("#overview-metric [data-metric]")],
      headline: el("overview-headline"),
      trend: el("overview-trend"),
      note: el("overview-trend-note"),
      table: el("overview-trend-table"),
      sort: el("overview-sort"),
      students: el("overview-students"),
      games: el("overview-games"),
    };
    bind();
    // 視窗縮放、平板轉向，或從學生的頁面回到總覽後，放圖的框寬度變了就照新的寬度重畫。
    new ResizeObserver(() => {
      const svg = dom.trend.querySelector("svg");
      if (svg && svg.viewBox.baseVal.width !== trendWidth()) renderTrend(readySummaries());
    }).observe(dom.trend);
  }

  global.WebGameOverview = { init, load, setReport };
})(window);
