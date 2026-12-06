// Google 登入（整頁跳轉）：首頁與記帳頁共用。
// 不用彈出式視窗，iPhone 主畫面圖示開啟的網頁 App 也能登入：
//   按登入 → 整頁跳到 Google 登入頁 → 登入後跳回原頁，網址 # 後面帶著存取權杖 → 存進這個分頁後立刻從網址清掉。
// 權杖只暫存在 sessionStorage（這個分頁有效，關掉就清除），約 1 小時後失效。
// 需要在 Google Cloud Console 的網頁用戶端「已授權的重新導向 URI」加入 REDIRECT_PATHS 對應的完整網址。
"use strict";

const LedgerAuth = (() => {
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
  const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
  const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
  const TOKEN_KEY = "ledger_token";
  // 防偽造用的一次性代碼：跳去 Google 前產生，跳回來時比對；用 localStorage 是因為少數手機在跳轉後分頁暫存會被清掉
  const STATE_KEY = "ledger_oauth_state";
  // 權杖到期前 1 分鐘就視為過期，避免用到一半失效
  const EXPIRY_MARGIN_MS = 60 * 1000;

  /** 讀取暫存且尚未過期的權杖，沒有就回傳 null */
  function getToken() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || "null");
      if (saved?.token && saved.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return saved.token;
    } catch { /* 格式錯誤就當作沒有 */ }
    sessionStorage.removeItem(TOKEN_KEY);
    return null;
  }

  /** 清除暫存的權杖（權杖失效時用） */
  function clearToken() {
    sessionStorage.removeItem(TOKEN_KEY);
  }

  /**
   * 跳到 Google 登入頁。
   * @param {string} redirectPath 登入後跳回的路徑，例如 "/" 或 "/ledger/"，必須已登記在 Google Cloud Console
   */
  function login(redirectPath) {
    const state = crypto.getRandomValues(new Uint32Array(4)).join("-");
    localStorage.setItem(STATE_KEY, state);
    location.href = AUTH_URL + "?" + new URLSearchParams({
      client_id: window.LEDGER_CONFIG.clientId,
      redirect_uri: location.origin + redirectPath,
      response_type: "token",
      scope: DRIVE_SCOPE,
      include_granted_scopes: "true",
      state,
    });
  }

  /**
   * 處理從 Google 跳回來的結果：成功就存下權杖，並把網址 # 後面的內容清掉。
   * @returns {string} 錯誤訊息；沒有錯誤（或不是從 Google 跳回來）回傳空字串
   */
  function handleRedirect() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (!params.has("access_token") && !params.has("error")) return "";

    // 先把權杖從網址清掉，避免留在瀏覽紀錄或被分享出去
    history.replaceState(null, "", location.pathname + location.search);
    const expected = localStorage.getItem(STATE_KEY);
    localStorage.removeItem(STATE_KEY);

    if (!expected || params.get("state") !== expected) return "登入驗證失敗，請重新登入";
    if (params.has("error")) {
      return params.get("error") === "access_denied" ? "已取消登入" : `登入失敗：${params.get("error")}`;
    }
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify({
      token: params.get("access_token"),
      expiresAt: Date.now() + Number(params.get("expires_in") || 3600) * 1000,
    }));
    return "";
  }

  /** 登出：撤銷權杖並清除暫存 */
  async function logout() {
    const token = getToken();
    clearToken();
    if (!token) return;
    try {
      await fetch(REVOKE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
      });
    } catch { /* 撤銷失敗也沒關係：權杖已清除，約 1 小時後自動失效 */ }
  }

  return { getToken, clearToken, login, handleRedirect, logout };
})();
