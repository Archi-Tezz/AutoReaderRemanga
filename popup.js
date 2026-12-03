document.addEventListener("DOMContentLoaded", async () => {
  const { state } = await chrome.storage.local.get("state");
  let mode = state?.mode || "mega";

  const threadsEl = document.getElementById("megaThreads");
  const delayEl = document.getElementById("delayMs");
  const bmEl = document.getElementById("bookmarkChance");
  const limitEl = document.getElementById("dailyLimit");
  const toggleBtn = document.getElementById("toggleBtn");
  const pill = document.getElementById("statusPill");

  if (state) {
    threadsEl.value = state.megaThreads ?? 3;
    delayEl.value = state.delayMs ?? 450;
    bmEl.value = state.bookmarkChance ?? 45;
    limitEl.value = state.dailyLimit ?? 3000;
    syncUi(state);
  }

  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      mode = btn.dataset.mode;
      highlightMode();
    });
  });

  function highlightMode() {
    document.querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });
    document.getElementById("threadsBox").style.opacity = mode === "mega" ? "1" : "0.4";
    threadsEl.disabled = mode !== "mega";
    if (!toggleBtn.classList.contains("btn-stop")) {
      toggleBtn.textContent = mode === "mega" ? "Запустить MEGA чтение" : "Запустить ULTRA чтение";
    }
  }

  function syncUi(st) {
    document.getElementById("sRead").textContent = st.stats?.sessionRead ?? 0;
    document.getElementById("tRead").textContent = st.stats?.totalRead ?? 0;
    document.getElementById("tLikes").textContent = st.stats?.totalLikes ?? 0;

    pill.textContent = st.isRunning ? `${st.mode.toUpperCase()} ON` : "Ожидание";
    toggleBtn.textContent = st.isRunning
      ? "Остановить"
      : mode === "mega" ? "Запустить MEGA чтение" : "Запустить ULTRA чтение";
    toggleBtn.className = `btn ${st.isRunning ? "btn-stop" : "btn-start"}`;
  }

  toggleBtn.addEventListener("click", async () => {
    const { state: cur } = await chrome.storage.local.get("state");
    if (cur?.isRunning) {
      chrome.runtime.sendMessage({ type: "STOP_ENGINE" });
    } else {
      chrome.runtime.sendMessage({
        type: "START_ENGINE",
        config: {
          mode,
          megaThreads: Math.min(24, Math.max(2, parseInt(threadsEl.value, 10) || 12)),
          delayMs: Math.max(150, parseInt(delayEl.value, 10) || 450),
          bookmarkChance: Math.min(100, Math.max(0, parseInt(bmEl.value, 10) || 0)),
          dailyLimit: parseInt(limitEl.value, 10) || 3000
        }
      });
    }
    setTimeout(async () => {
      const fresh = (await chrome.storage.local.get("state")).state;
      if (fresh) syncUi(fresh);
    }, 250);
  });

  document.getElementById("openDashBtn").addEventListener("click", () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  });

  highlightMode();
});