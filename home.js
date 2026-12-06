// 首頁登入：用 Google 登入取得雲端硬碟的存取權杖，暫存在這個分頁（sessionStorage），
// 點「記帳」進入記帳頁面時直接使用，不用再登入一次。
// sessionStorage 只在這個分頁有效，關掉分頁就清除；權杖本身約 1 小時後過期。
"use strict";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
// 與 ledger/app.js 的 TOKEN_KEY 一致
const TOKEN_KEY = "ledger_token";
// 權杖到期前 1 分鐘就視為過期，避免進到記帳頁才失效
const EXPIRY_MARGIN_MS = 60 * 1000;

const $ = (id) => document.getElementById(id);

/** 讀取暫存且尚未過期的權杖，沒有就回傳 null */
function getStoredToken() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || "null");
    if (saved?.token && saved.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return saved.token;
  } catch { /* 格式錯誤就當作沒有 */ }
  sessionStorage.removeItem(TOKEN_KEY);
  return null;
}

/** 切換登入前／登入後的畫面 */
function showMenu(loggedIn) {
  $("login-view").hidden = loggedIn;
  $("menu-view").hidden = !loggedIn;
}

/** 登入按鈕：取得權杖並暫存 */
function handleLogin() {
  const btn = $("login-btn");
  const msg = $("login-msg");
  if (!window.google?.accounts?.oauth2) {
    msg.textContent = "Google 登入元件尚未載入，請稍後再試";
    return;
  }
  btn.disabled = true;
  msg.textContent = "登入中…";
  const client = google.accounts.oauth2.initTokenClient({
    client_id: window.LEDGER_CONFIG.clientId,
    scope: DRIVE_SCOPE,
    callback: (resp) => {
      btn.disabled = false;
      if (resp.error) {
        msg.textContent = `登入失敗：${resp.error}`;
        return;
      }
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify({
        token: resp.access_token,
        expiresAt: Date.now() + Number(resp.expires_in || 3600) * 1000,
      }));
      msg.textContent = "";
      showMenu(true);
    },
    error_callback: (err) => {
      btn.disabled = false;
      msg.textContent = {
        popup_closed: "登入視窗已關閉",
        popup_failed_to_open: "登入視窗被瀏覽器擋住，請允許此網站開啟彈出式視窗後再試",
      }[err.type] || `登入失敗：${err.type}`;
    },
  });
  client.requestAccessToken({ prompt: "" });
}

/** 登出：撤銷權杖並清除暫存 */
function handleLogout() {
  const token = getStoredToken();
  sessionStorage.removeItem(TOKEN_KEY);
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  $("login-msg").textContent = "已登出";
  showMenu(false);
}

if (!window.LEDGER_CONFIG?.clientId) {
  $("login-msg").textContent = "尚未設定 Google Client ID（ledger/config.js）";
  $("login-btn").disabled = true;
}
$("login-btn").addEventListener("click", handleLogin);
$("ledger-btn").addEventListener("click", () => { location.href = "ledger/"; });
$("logout-btn").addEventListener("click", handleLogout);
showMenu(Boolean(getStoredToken()));
