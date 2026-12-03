let initializedForm = false;
let activeLogFilter = "all";

function parseQueue(raw) {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/remanga\.org\/manga\/([^/?#]+)/);
      return m ? m[1] : s.replace(/^\/+|\/+$/g, "");
    })
    .filter(Boolean);
}

function collectConfig() {
  return {
    mode: document.getElementById("modeSelect").value,
    megaThreads: Math.min(24, Math.max(2, parseInt(document.getElementById("megaThreads").value, 10) || 12)),
    delayMs: Math.max(150, parseInt(document.getElementById("delayMs").value, 10) || 450),
    likeMode: document.getElementById("likeMode").value,
    dailyLimit: parseInt(document.getElementById("dailyLimit").value, 10) || 3000,
    bookmarkChance: Math.min(100, Math.max(0, parseInt(document.getElementById("bookmarkChance").value, 10) || 0)),
    bookmarkFinishType: parseInt(document.getElementById("bookmarkFinishType").value, 10) || 3,
    customQueue: parseQueue(document.getElementById("customQueueInput").value)
  };
}

document.querySelectorAll(".filter-btn[data-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeLogFilter = btn.dataset.filter;
    document.querySelectorAll(".filter-btn[data-filter]").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderDashboard();
  });
});

document.getElementById("clearLogsBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "CLEAR_LOGS" });
  setTimeout(renderDashboard, 150);
});

async function renderDashboard() {
  const { state } = await chrome.storage.local.get("state");
  if (!state) return;

  if (!initializedForm) {
    document.getElementById("modeSelect").value = state.mode || "mega";
    document.getElementById("megaThreads").value = state.megaThreads ?? 3;
    document.getElementById("delayMs").value = state.delayMs ?? 450;
    document.getElementById("likeMode").value = state.likeMode ?? "streak";
    document.getElementById("dailyLimit").value = state.dailyLimit ?? 3000;
    document.getElementById("bookmarkChance").value = state.bookmarkChance ?? 45;
    document.getElementById("bookmarkFinishType").value = String(state.bookmarkFinishType ?? 3);
    document.getElementById("customQueueInput").value = (state.customQueue || []).join("\n");
    initializedForm = true;
  }

  document.getElementById("totalRead").textContent = state.stats.totalRead || 0;
  document.getElementById("totalLikes").textContent = state.stats.totalLikes || 0;
  document.getElementById("totalBookmarks").textContent = state.stats.totalBookmarks || 0;
  document.getElementById("visitedCount").textContent = (state.visitedSlugs || []).length;
  document.getElementById("uName").textContent =
    state.userInfo?.username || (state.authToken ? "Токен активен" : "Обнови F5");

  const toggleBtn = document.getElementById("mainToggleBtn");
  toggleBtn.textContent = state.isRunning ? "Остановить все потоки" : "Запустить";
  toggleBtn.className = state.isRunning ? "mega-stop" : "mega-start";

  // Активные потоки
  const workers = Object.entries(state.activeWorkers || {});
  const workersGrid = document.getElementById("workersGrid");
  if (!workers.length) {
    workersGrid.innerHTML = `<div style="color:#64748b; font-size:13px;">${
      state.isRunning ? "Загрузка списка манхв с каталога..." : "Потоки остановлены."
    }</div>`;
  } else {
    workersGrid.innerHTML = workers
      .map(
        ([id, w]) => `
        <div class="worker-card">
          <img src="${w.coverUrl || ""}" alt="" />
          <div>
            <div class="worker-badge">ПОТОК #${id}</div>
            <div class="worker-title" title="${w.titleName}">${w.titleName}</div>
            <div class="worker-ch">${w.chapter}</div>
          </div>
        </div>`
      )
      .join("");
  }

  // Фильтрация и рендер логов
  const rawLogs = state.stats.logs || [];
  const filteredLogs =
    activeLogFilter === "all"
      ? rawLogs
      : rawLogs.filter((l) => l.type === activeLogFilter);

  document.getElementById("logBox").innerHTML = filteredLogs.length
    ? filteredLogs
        .map((l) => `<div class="log-item log-${l.type || "info"}">[${l.time}] ${l.text}</div>`)
        .join("")
    : `<div style="color:#64748b;">Логи по выбранному фильтру пока пусты...</div>`;

  // Прочитанные манхвы
  const completed = state.completedTitles || [];
  const completedList = document.getElementById("completedList");
  if (completed.length) {
    completedList.innerHTML = completed
      .map(
        (t) => `
        <div class="comp-item">
          <div class="comp-left">
            <img src="${t.coverUrl || ""}" alt="" />
            <div>
              <div style="font-weight:600; font-size:13px;">${t.titleName}</div>
              <div class="comp-meta">${t.chaptersRead} гл. • ${t.likesGiven} ❤️ • ${t.finishedAt}</div>
            </div>
          </div>
          <span style="font-size:11.5px; color:#c084fc; font-weight:600;">${t.bookmarkLabel}</span>
        </div>`
      )
      .join("");
  }
}

document.getElementById("saveCfgBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "UPDATE_CONFIG", config: collectConfig() });
});

document.getElementById("mainToggleBtn").addEventListener("click", async () => {
  const { state } = await chrome.storage.local.get("state");
  if (state?.isRunning) {
    chrome.runtime.sendMessage({ type: "STOP_ENGINE" });
  } else {
    chrome.runtime.sendMessage({ type: "START_ENGINE", config: collectConfig() });
  }
  setTimeout(renderDashboard, 300);
});

document.getElementById("refreshBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "REFRESH_PROFILE" });
  setTimeout(renderDashboard, 700);
});

document.getElementById("clearVisitedBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "CLEAR_VISITED" });
  setTimeout(renderDashboard, 300);
});

document.getElementById("resetStatsBtn").addEventListener("click", () => {
  if (confirm("Сбросить всю статистику и список прочитанных манхв?")) {
    chrome.runtime.sendMessage({ type: "RESET_ALL_STATS" });
    setTimeout(renderDashboard, 300);
  }
});

document.getElementById("exportCsvBtn").addEventListener("click", async () => {
  const { state } = await chrome.storage.local.get("state");
  if (!state) return;
  const rows = [["Тайтл", "Slug", "Прочитано глав", "Лайков", "Закладка", "Время"]];
  for (const t of state.completedTitles || []) {
    rows.push([`"${t.titleName}"`, t.slug, t.chaptersRead, t.likesGiven, t.bookmarkLabel, t.finishedAt]);
  }
  const csv = rows.map((r) => r.join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `remanga_completed_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
});

setInterval(renderDashboard, 1000);
renderDashboard();