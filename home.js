// 首頁：用 Google 登入（整頁跳轉，見 ledger/auth.js），登入後顯示「記帳」「美食&停車地圖」「HelloGitHub」按鈕。
// 權杖暫存在這個分頁，進入記帳頁時直接使用，不用再登入一次。
"use strict";

const $ = (id) => document.getElementById(id);

/** 切換登入前／登入後的畫面 */
function showMenu(loggedIn) {
  $("login-view").hidden = loggedIn;
  $("menu-view").hidden = !loggedIn;
}

/** 登出：撤銷權杖並回到登入畫面 */
async function handleLogout() {
  await LedgerAuth.logout();
  $("login-msg").textContent = "已登出";
  showMenu(false);
}

$("login-msg").textContent = LedgerAuth.handleRedirect();
if (!window.LEDGER_CONFIG?.clientId) {
  $("login-msg").textContent = "尚未設定 Google Client ID（ledger/config.js）";
  $("login-btn").disabled = true;
}
$("login-btn").addEventListener("click", () => {
  $("login-btn").disabled = true;
  $("login-msg").textContent = "前往 Google 登入…";
  LedgerAuth.login("/");
});
$("ledger-btn").addEventListener("click", () => { location.href = "ledger/"; });
$("food-btn").addEventListener("click", () => { location.href = "ledger/food.html"; });
$("hg-btn").addEventListener("click", () => { location.href = "ledger/hellogithub.html"; });
$("logout-btn").addEventListener("click", handleLogout);
showMenu(Boolean(LedgerAuth.getToken()));
