const DEFAULT_STATE = {
  isRunning: false,
  sessionId: 0,
  mode: "mega", // "ultra" | "mega"
  megaThreads: 6,
  delayMs: 150,
  dailyLimit: 15000,

  authToken: null,
  userId: null,
  userInfo: null,

  // Персональные ID папок закладок аккаунта
  bookmarkTypeIds: {
    reading: 74994755,
    planned: null,
    completed: 74994756,
    dropped: 74994758,
    favorite: null
  },

  likeMode: "chance",
  likeChance: 85,
  streakLikeMin: 4,
  streakLikeMax: 7,
  streakSkipMin: 1,
  streakSkipMax: 2,
  streakPhase: "like",
  streakRemaining: 5,

  bookmarkChance: 75,
  bookmarkFinishType: 3, // 3 = Прочитано, 7 = Любимое

  customQueue: [],
  visitedSlugs: [],
  searchLetterIdx: 0,
  activeWorkers: {},
  completedTitles: [],

  stats: {
    totalRead: 0,
    totalLikes: 0,
    totalBookmarks: 0,
    sessionRead: 0,
    dailyHistory: {},
    logs: []
  }
};

const IGNORED_SLUGS = new Set([
  "manga", "manhva", "manhua", "rukomiks", "zapadnikomiks", "indoneziiskii-komiks", "drugoe",
  "catalog", "main", "bookmarks", "history", "news", "rating", "top", "search", "user",
  "antigeroi", "artefakt", "vestern", "zveroljudi", "netperevodchika", "reinkarnatsiya",
  "sistema", "magiya", "podzemelya", "kultivatsiya", "romantika", "fentezi", "ekshen"
]);

const SEARCH_QUERIES = [
  "а", "и", "о", "е", "в", "с", "к", "н", "п", "р", "т", "м", "д", "л", "з", "б", "г", "ч", "ш",
  "уровень", "система", "маг", "меч", "король", "мир", "бог", "демон", "герой", "жизнь", "перерождение",
  "академия", "ранг", "подземелье", "император", "дракон", "некромант", "охотник", "рыцарь", "принцесса"
];

let titlePool = [];
let inFlightSlugs = new Set();
let isFetchingPool = false;
let activeAbortController = null;

let memState = null;
let flushTimer = null;

async function ensureState() {
  if (memState) return memState;
  const { state } = await chrome.storage.local.get("state");
  memState = state
    ? {
        ...DEFAULT_STATE,
        ...state,
        bookmarkTypeIds: { ...DEFAULT_STATE.bookmarkTypeIds, ...(state.bookmarkTypeIds || {}) },
        stats: { ...DEFAULT_STATE.stats, ...(state.stats || {}) }
      }
    : { ...DEFAULT_STATE };
  return memState;
}

function flushStateSoon(immediate = false) {
  if (immediate) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (memState) chrome.storage.local.set({ state: memState });
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (memState) chrome.storage.local.set({ state: memState });
  }, 350);
}

function pushLog(text, type = "info") {
  if (!memState) return;
  memState.stats.logs.unshift({ time: new Date().toLocaleTimeString(), text, type });
  if (memState.stats.logs.length > 400) memState.stats.logs.length = 400;
  flushStateSoon();
}

chrome.runtime.onInstalled.addListener(async () => {
  const st = await ensureState();
  st.isRunning = false;
  st.activeWorkers = {};
  flushStateSoon(true);
});

chrome.webRequest.onBeforeSendHeaders.addListener(
  async (details) => {
    const authHeader = details.requestHeaders?.find(
      (h) => h.name.toLowerCase() === "authorization"
    );
    const idMatch = details.url.match(/\/api\/v2\/users\/(\d+)\//);
    const st = await ensureState();

    let changed = false;
    if (authHeader?.value?.startsWith("Bearer ") && st.authToken !== authHeader.value) {
      st.authToken = authHeader.value;
      changed = true;
    }
    if (idMatch && st.userId !== idMatch[1]) {
      st.userId = idMatch[1];
      changed = true;
    }
    if (changed) {
      flushStateSoon(true);
      if (st.authToken) fetchAccountProfile(st.authToken, st.userId);
    }
  },
  { urls: ["https://api.remanga.org/*"] },
  ["requestHeaders"]
);

// Обновление ID папок закладок при ручном клике на сайте
chrome.webRequest.onBeforeRequest.addListener(
  async (details) => {
    if (details.tabId < 0) return;
    if (!["POST", "PUT"].includes(details.method)) return;
    if (!details.url.includes("bookmarks")) return;
    try {
      const bytes = details.requestBody?.raw?.[0]?.bytes;
      if (!bytes) return;
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      const typeId = Number(parsed?.type);
      if (!typeId) return;

      const st = await ensureState();
      if (typeId !== st.bookmarkTypeIds.dropped) {
        if (!st.bookmarkTypeIds.reading) st.bookmarkTypeIds.reading = typeId;
        else if (st.bookmarkTypeIds.reading !== typeId) st.bookmarkTypeIds.completed = typeId;
        flushStateSoon(true);
        pushLog(`🔖 Обновлён ID папки закладок: ${typeId}`, "bookmark");
      }
    } catch (_) {}
  },
  { urls: ["https://api.remanga.org/*"] },
  ["requestBody"]
);

async function fetchAccountProfile(token, userId) {
  const endpoints = [
    "https://api.remanga.org/api/v2/users/current/",
    userId ? `https://api.remanga.org/api/v2/users/${userId}/` : null
  ].filter(Boolean);

  for (const url of endpoints) {
    try {
      const res = await fetchWithTimeout(url, {
        headers: { Authorization: token, "x-client-name": "web" }
      }, 6000);
      if (!res.ok) continue;
      const json = await res.json();
      const user = json.content || json;
      if (!user || (!user.username && !user.id)) continue;

      const st = await ensureState();
      st.userInfo = {
        id: user.id || userId || "—",
        username: user.username || "Читатель",
        level: user.level ?? user.rank?.level ?? 0,
        exp: user.exp ?? 0,
        chaptersReadTotal: user.chapters_read ?? user.views_count ?? 0
      };
      flushStateSoon(true);
      break;
    } catch (_) {}
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    const st = await ensureState();

    if (msg.type === "SYNC_TOKEN" && msg.token) {
      if (st.authToken !== msg.token) {
        st.authToken = msg.token;
        flushStateSoon(true);
        fetchAccountProfile(msg.token, st.userId);
      }
    } else if (msg.type === "START_ENGINE") {
      await startEngine(msg.config);
    } else if (msg.type === "STOP_ENGINE") {
      await stopEngine("Остановлено пользователем.");
    } else if (msg.type === "UPDATE_CONFIG") {
      Object.assign(st, msg.config);
      flushStateSoon(true);
      pushLog("Настройки синхронизированы.", "info");
    } else if (msg.type === "REFRESH_PROFILE") {
      if (st.authToken) await fetchAccountProfile(st.authToken, st.userId);
    } else if (msg.type === "CLEAR_VISITED") {
      st.visitedSlugs = [];
      st.searchLetterIdx = 0;
      titlePool = [];
      inFlightSlugs.clear();
      flushStateSoon(true);
      pushLog("История пройденных манхв очищена.", "info");
    } else if (msg.type === "CLEAR_LOGS") {
      st.stats.logs = [];
      flushStateSoon(true);
    } else if (msg.type === "RESET_ALL_STATS") {
      st.stats = { ...DEFAULT_STATE.stats, logs: [] };
      st.completedTitles = [];
      flushStateSoon(true);
      pushLog("Вся статистика и история очищены.", "info");
    }
    sendResponse({ ok: true });
  })();
  return true;
});

async function startEngine(incomingConfig = {}) {
  const st = await ensureState();
  Object.assign(st, incomingConfig);

  if (!st.authToken) {
    pushLog("⚠️ Токен авторизации не найден! Обнови (F5) вкладку remanga.org и нажми Старт.", "warn");
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  if ((st.stats.dailyHistory[today]?.read || 0) >= st.dailyLimit) {
    pushLog(`Суточный лимит (${st.dailyLimit} глав) уже выполнен.`, "warn");
    return;
  }

  if (activeAbortController) {
    try { activeAbortController.abort(); } catch (_) {}
  }
  activeAbortController = new AbortController();

  const newSessionId = (st.sessionId || 0) + 1;
  st.sessionId = newSessionId;
  st.isRunning = true;
  st.stats.sessionRead = 0;
  st.activeWorkers = {};
  inFlightSlugs.clear();
  flushStateSoon(true);

  const workersCount = st.mode === "mega" ? Math.min(24, Math.max(2, st.megaThreads || 6)) : 1;
  const label = st.mode === "mega" ? `🚀 MEGA (${workersCount} потоков)` : "⚡ ULTRA (1 поток)";
  pushLog(`Запуск ${label} • сессия #${newSessionId} • интервал ~${st.delayMs} мс`, "info");

  for (let i = 1; i <= workersCount; i++) {
    runReaderWorker(i, newSessionId);
    await sleepBg(90);
  }
}

async function stopEngine(reason) {
  const st = await ensureState();
  st.sessionId = (st.sessionId || 0) + 1;
  st.isRunning = false;
  st.activeWorkers = {};
  inFlightSlugs.clear();

  if (activeAbortController) {
    try { activeAbortController.abort(); } catch (_) {}
    activeAbortController = null;
  }

  pushLog(`🛑 ${reason}`, "warn");
  flushStateSoon(true);
}

function isSessionAlive(sessionId) {
  return Boolean(memState?.isRunning && memState?.sessionId === sessionId);
}

// Загружаем ВСЕ страницы глав ветки (сервер ReManga отдаёт по 50 штук на страницу)
async function fetchAllBranchChapters(branchId, token, sessionId) {
  const mapById = new Map();
  for (let page = 1; page <= 40; page++) {
    if (!isSessionAlive(sessionId)) return [];
    const res = await apiGetWithStatus(
      `https://api.remanga.org/api/v2/titles/chapters/?branch_id=${branchId}&ordering=index&page=${page}&count=50`,
      token
    );
    if (!res.ok || !res.data) break;
    const list = res.data.content || res.data.results || [];
    if (!list.length) break;

    let addedInPage = 0;
    for (const ch of list) {
      if (ch && ch.id && !mapById.has(ch.id)) {
        mapById.set(ch.id, ch);
        addedInPage += 1;
      }
    }

    // Если сервер вернул пустую страницу или не добавил ни одной новой главы — конец ветки
    if (addedInPage === 0) break;
  }

  const all = Array.from(mapById.values());
  all.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return all;
}

// ============================================================================
// ПОТОК ЧТЕНИЯ (читает все главы ветки до самого конца)
// ============================================================================

async function runReaderWorker(workerId, sessionId) {
  while (isSessionAlive(sessionId)) {
    const today = new Date().toISOString().slice(0, 10);
    if ((memState.stats.dailyHistory[today]?.read || 0) >= memState.dailyLimit) {
      return stopEngine(`Суточный лимит (${memState.dailyLimit} глав) выполнен.`);
    }

    const nextItem = await acquireNextTitle(workerId, sessionId);
    if (!isSessionAlive(sessionId)) return;

    if (!nextItem) {
      delete memState.activeWorkers[workerId];
      flushStateSoon();
      pushLog(`⚠️ [П#${workerId}] Новые тайтлы закончились.`, "warn");
      if (Object.keys(memState.activeWorkers).length === 0) {
        return stopEngine("Остановка: все найденные тайтлы прочитаны.");
      }
      return;
    }

    const slug = nextItem.dir;
    const titleRes = await apiGetWithStatus(`https://api.remanga.org/api/v2/titles/${slug}/`, memState.authToken);
    if (!isSessionAlive(sessionId)) return;

    if (!titleRes.ok || !titleRes.data) {
      finalizeSlug(slug);
      continue;
    }

    const content = titleRes.data.content || titleRes.data;
    if (!content || !content.id || content.status?.id === 6 || content.is_licensed) {
      finalizeSlug(slug);
      continue;
    }

    const titleName = content.main_name || content.secondary_name || slug;
    const coverUrl = content.cover?.mid ? `https://remanga.org${content.cover.mid}` : "";

    const branchIds = (Array.isArray(content.branches) ? content.branches : [])
      .map((b) => (typeof b === "object" ? b?.id : b))
      .filter(Boolean);

    if (!branchIds.length) {
      finalizeSlug(slug);
      continue;
    }

    // Выбираем ветку с наибольшим числом доступных глав
    let bestChapters = [];
    for (const bId of branchIds.slice(0, 3)) {
      if (!isSessionAlive(sessionId)) return;
      const chs = await fetchAllBranchChapters(bId, memState.authToken, sessionId);
      if (chs.length > bestChapters.length) bestChapters = chs;
    }
    if (!isSessionAlive(sessionId)) return;

    const freeChapters = bestChapters.filter((c) => !c.is_paid);
    const unreadFree = freeChapters.filter((c) => !c.is_viewed);
    const queueToRead = unreadFree.length > 0 ? unreadFree : freeChapters;

    if ((queueToRead.length < 5 && !nextItem.fromCustomQueue) || !queueToRead.length) {
      finalizeSlug(slug);
      continue;
    }

    pushLog(
      `📖 [П#${workerId}] «${titleName}» — в очереди ${queueToRead.length} из ${bestChapters.length} гл.`,
      "info"
    );

    // Добавляем в закладки ("Читаю" = 74994755)
    const shouldBookmark = Math.random() * 100 < (memState.bookmarkChance ?? 75);
    const readingTypeId = memState.bookmarkTypeIds?.reading;
    let bookmarked = false;

    if (shouldBookmark && content.id && readingTypeId) {
      const bmRes = await setTitleBookmark(content.id, readingTypeId, memState.authToken);
      if (!isSessionAlive(sessionId)) return;
      bookmarked = bmRes.ok;
      if (bookmarked) {
        memState.stats.totalBookmarks = (memState.stats.totalBookmarks || 0) + 1;
        pushLog(`🔖 [П#${workerId}] «${titleName}» → «Читаю»`, "bookmark");
        await sleepBg(150);
      }
    }

    let chaptersReadInTitle = 0;
    let likesInTitle = 0;

    for (let idx = 0; idx < queueToRead.length; idx++) {
      if (!isSessionAlive(sessionId)) return;

      const curDay = new Date().toISOString().slice(0, 10);
      if ((memState.stats.dailyHistory[curDay]?.read || 0) >= memState.dailyLimit) {
        return stopEngine(`Суточный лимит (${memState.dailyLimit} глав) выполнен.`);
      }

      const ch = queueToRead[idx];
      if (ch.is_paid && !ch.is_bought) break;

      const t0 = Date.now();
      memState.activeWorkers[workerId] = {
        slug,
        titleName,
        coverUrl,
        chapter: `Т.${ch.tome} Гл.${ch.chapter} (${idx + 1}/${queueToRead.length})`
      };
      flushStateSoon();

      const needLike = computeShouldLike(memState) && !ch.rated;

      const [viewRes, liked] = await Promise.all([
        apiPostWithStatus("https://api.remanga.org/api/activity/views/", { chapter: ch.id }, memState.authToken),
        needLike
          ? apiPostBool(
              "https://api.remanga.org/api/v2/activity/vote/",
              { type: "chapters", data: { vote_type: 0, chapter: ch.id } },
              memState.authToken
            )
          : Promise.resolve(false)
      ]);

      if (!isSessionAlive(sessionId)) return;

      if (viewRes.ok) {
        chaptersReadInTitle += 1;
        if (liked) likesInTitle += 1;

        memState.stats.totalRead += 1;
        memState.stats.sessionRead += 1;
        if (liked) memState.stats.totalLikes += 1;

        if (!memState.stats.dailyHistory[curDay]) memState.stats.dailyHistory[curDay] = { read: 0, likes: 0 };
        memState.stats.dailyHistory[curDay].read += 1;
        if (liked) memState.stats.dailyHistory[curDay].likes += 1;

        pushLog(
          `[П#${workerId}] «${titleName}» Т.${ch.tome} Гл.${ch.chapter} (${Date.now() - t0}мс)${liked ? " + ❤️" : ""}`,
          "read"
        );
      } else {
        pushLog(`⚠️ [П#${workerId}] Ответ ${viewRes.status} на Гл.${ch.chapter} — пауза 2.5 сек`, "warn");
        await sleepBg(2500);
        idx -= 1;
        continue;
      }

      const baseDelay = memState.delayMs || 150;
      await sleepBg(randInt(Math.max(40, Math.round(baseDelay * 0.7)), Math.round(baseDelay * 1.2)));
    }

    if (!isSessionAlive(sessionId)) return;

    // По завершении тайтла переводим в "Прочитано" (74994756) или "Любимое"
    let bookmarkLabel = bookmarked ? "📖 Читаю" : "Без закладки";
    if (bookmarked && content.id) {
      const wantFav = Number(memState.bookmarkFinishType) === 7;
      const targetTypeId = wantFav
        ? memState.bookmarkTypeIds?.favorite || memState.bookmarkTypeIds?.completed
        : memState.bookmarkTypeIds?.completed;

      if (targetTypeId && targetTypeId !== readingTypeId) {
        const bmEnd = await setTitleBookmark(content.id, targetTypeId, memState.authToken);
        if (bmEnd.ok) {
          bookmarkLabel = wantFav ? "❤️ Любимое" : "✅ Прочитано";
          pushLog(`🔖 [П#${workerId}] «${titleName}» → ${bookmarkLabel}`, "bookmark");
        }
      }
    }

    if (chaptersReadInTitle > 0) {
      if (!memState.completedTitles) memState.completedTitles = [];
      memState.completedTitles.unshift({
        slug,
        titleName,
        coverUrl,
        chaptersRead: chaptersReadInTitle,
        likesGiven: likesInTitle,
        bookmarkLabel,
        finishedAt: new Date().toLocaleTimeString()
      });
      if (memState.completedTitles.length > 250) memState.completedTitles.length = 250;

      pushLog(
        `🏁 [П#${workerId}] Завершена: «${titleName}» (${chaptersReadInTitle} гл., ${likesInTitle} ❤️)`,
        "info"
      );
    }

    finalizeSlug(slug);
    delete memState.activeWorkers[workerId];
    flushStateSoon();
  }
}

// ============================================================================
// ПОИСК МНОГОГЛАВНЫХ МАНХВ
// ============================================================================

async function acquireNextTitle(workerId, sessionId) {
  const visited = new Set(memState.visitedSlugs || []);

  if (memState.customQueue?.length) {
    while (memState.customQueue.length) {
      const slug = memState.customQueue.shift();
      if (slug && !visited.has(slug) && !inFlightSlugs.has(slug)) {
        inFlightSlugs.add(slug);
        flushStateSoon();
        return { dir: slug, fromCustomQueue: true };
      }
    }
    flushStateSoon();
  }

  while (isFetchingPool && isSessionAlive(sessionId)) {
    await sleepBg(150);
  }
  if (!isSessionAlive(sessionId)) return null;

  while (titlePool.length) {
    const slug = titlePool.shift();
    if (slug && !IGNORED_SLUGS.has(slug) && !visited.has(slug) && !inFlightSlugs.has(slug)) {
      inFlightSlugs.add(slug);
      return { dir: slug };
    }
  }

  isFetchingPool = true;
  try {
    let letterIdx = memState.searchLetterIdx || 0;
    while (letterIdx < SEARCH_QUERIES.length && isSessionAlive(sessionId)) {
      const queryWord = SEARCH_QUERIES[letterIdx];
      letterIdx += 1;
      memState.searchLetterIdx = letterIdx;
      flushStateSoon();

      const collectedItems = [];
      for (const p of [1, 2]) {
        const res = await apiGetWithStatus(
          `https://api.remanga.org/api/v2/search/?query=${encodeURIComponent(queryWord)}&page=${p}&count=50`,
          memState.authToken
        );
        const list = res.data?.content || res.data?.results || (Array.isArray(res.data) ? res.data : []);
        collectedItems.push(...list);
      }

      if (collectedItems.length > 0) {
        collectedItems.sort((a, b) => (b.count_chapters || 0) - (a.count_chapters || 0));
        const slugs = Array.from(
          new Set(
            collectedItems
              .map((it) => (it.dir || "").toLowerCase())
              .filter((s) => s && !IGNORED_SLUGS.has(s) && !visited.has(s) && !inFlightSlugs.has(s))
          )
        );

        if (slugs.length > 0) {
          pushLog(`🔎 Запрос «${queryWord}»: загружено ${slugs.length} тайтлов в пул`, "info");
          titlePool.push(...slugs);
          const picked = titlePool.shift();
          inFlightSlugs.add(picked);
          return { dir: picked };
        }
      }
    }
  } finally {
    isFetchingPool = false;
  }

  return null;
}

function finalizeSlug(slug) {
  inFlightSlugs.delete(slug);
  if (!memState) return;
  if (!memState.visitedSlugs.includes(slug)) {
    memState.visitedSlugs.push(slug);
  }
  flushStateSoon();
}

async function setTitleBookmark(titleId, bookmarkTypeId, token) {
  try {
    const res = await fetchWithTimeout("https://api.remanga.org/api/users/bookmarks/", {
      method: "POST",
      headers: {
        Authorization: token,
        "Content-Type": "application/json",
        "x-client-name": "web",
        Accept: "*/*"
      },
      body: JSON.stringify({ title: Number(titleId), type: Number(bookmarkTypeId) })
    }, 6000);
    if (res.ok) return { ok: true };
    return { ok: false, lastError: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, lastError: e?.message || "TIMEOUT" };
  }
}

function computeShouldLike(state) {
  if (state.likeMode === "off") return false;
  if (state.likeMode === "all") return true;
  if (state.likeMode === "chance") return Math.random() * 100 <= state.likeChance;

  if (state.likeMode === "streak") {
    if (state.streakRemaining <= 0) {
      if (state.streakPhase === "like") {
        state.streakPhase = "skip";
        state.streakRemaining = randInt(state.streakSkipMin, state.streakSkipMax);
      } else {
        state.streakPhase = "like";
        state.streakRemaining = randInt(state.streakLikeMin, state.streakLikeMax);
      }
    }
    const doLike = state.streakPhase === "like";
    state.streakRemaining -= 1;
    return doLike;
  }
  return false;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onGlobalAbort = () => controller.abort();
  if (activeAbortController) {
    activeAbortController.signal.addEventListener("abort", onGlobalAbort, { once: true });
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (activeAbortController) {
      activeAbortController.signal.removeEventListener("abort", onGlobalAbort);
    }
  }
}

async function apiGetWithStatus(url, token) {
  try {
    const res = await fetchWithTimeout(url, {
      headers: { Authorization: token, "x-client-name": "web", Accept: "application/json" }
    }, 8000);
    const data = res.ok ? await res.json() : null;
    return { ok: res.ok, status: res.status, data };
  } catch (_) {
    return { ok: false, status: "TIMEOUT", data: null };
  }
}

async function apiPostWithStatus(url, bodyObj, token) {
  try {
    const res = await fetchWithTimeout(url, {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json", "x-client-name": "web" },
      body: JSON.stringify(bodyObj)
    }, 8000);
    return { ok: res.ok, status: res.status };
  } catch (_) {
    return { ok: false, status: "TIMEOUT" };
  }
}

async function apiPostBool(url, bodyObj, token) {
  const r = await apiPostWithStatus(url, bodyObj, token);
  return r.ok;
}

function sleepBg(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (activeAbortController) {
      activeAbortController.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    }
  });
}

function randInt(min, max) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}