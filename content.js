// Передаём токен из localStorage/cookies в background.js при заходе на remanga.org
(function syncAuthToken() {
  let token = null;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const val = localStorage.getItem(key) || "";
    if (key.toLowerCase().includes("token") && val.length > 15) {
      const clean = val.replace(/^"|"$/g, "");
      token = clean.startsWith("Bearer ") ? clean : `Bearer ${clean}`;
      break;
    }
  }
  if (!token) {
    const m = document.cookie.match(/(?:^|;\s*)(?:token|access_token)=([^;]+)/);
    if (m) token = `Bearer ${m[1]}`;
  }
  if (token) {
    chrome.runtime.sendMessage({ type: "SYNC_TOKEN", token }).catch(() => {});
  }
})();