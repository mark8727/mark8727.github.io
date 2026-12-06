// 記帳網站：用 Google 登入後，從雲端硬碟下載 ledger.db，在瀏覽器裡用 sql.js 查詢並顯示。
// 資料只存在這個分頁的記憶體裡，關掉頁面就清除。
"use strict";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
// 與 upload_backup.py 的 APP_PROPERTY 一致，用來找到資料庫檔案
const DRIVE_QUERY = "appProperties has { key='ledger' and value='main' } and trashed = false";
const SQL_WASM_BASE = "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/";
const TYPES = ["支出", "收入", "內部轉帳", "待確認"];
// ATM 提領現金的分類（計入支出，轉帳不算）
const CASH = "日常現金消費";

let db = null;

// ---------- 小工具 ----------

/** 金額加千分位 */
const fmt = (n) => Math.round(n || 0).toLocaleString("zh-TW");

/** 避免摘要中的特殊字元被當成 HTML */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

/** 執行 SQL 並把結果轉成物件陣列 */
function query(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

const $ = (id) => document.getElementById(id);

// ---------- 讀取資料 ----------

/** 是否為本機開發模式（只在 localhost 加 ?dev 時，從本機測試伺服器讀資料庫） */
function isDevMode() {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  return local && new URLSearchParams(location.search).has("dev");
}

// 首頁（../home.js）登入後暫存在這個分頁的權杖，與 home.js 的 TOKEN_KEY 一致
const TOKEN_KEY = "ledger_token";

/** 讀取首頁暫存且尚未過期的權杖（到期前 1 分鐘就不用），沒有就回傳 null */
function getStoredToken() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || "null");
    if (saved?.token && saved.expiresAt - 60 * 1000 > Date.now()) return saved.token;
  } catch { /* 格式錯誤就當作沒有 */ }
  sessionStorage.removeItem(TOKEN_KEY);
  return null;
}

/** 用 Google 登入取得存取權杖（直接開這頁、沒有從首頁登入時使用） */
function getAccessToken() {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) {
      reject(new Error("Google 登入元件尚未載入，請稍後再試"));
      return;
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: window.LEDGER_CONFIG.clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => (resp.error ? reject(new Error(resp.error)) : resolve(resp.access_token)),
      // 登入視窗被關閉或被瀏覽器擋住時，顯示看得懂的訊息
      error_callback: (err) => reject(new Error({
        popup_closed: "登入視窗已關閉",
        popup_failed_to_open: "登入視窗被瀏覽器擋住，請允許此網站開啟彈出式視窗後再試",
      }[err.type] || err.type)),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

/** 從雲端硬碟找到並下載資料庫檔案 */
async function downloadFromDrive(token) {
  const headers = { Authorization: `Bearer ${token}` };
  const listUrl = "https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({
    q: DRIVE_QUERY, fields: "files(id,modifiedTime)", pageSize: "1",
  });
  const listResp = await fetch(listUrl, { headers });
  if (!listResp.ok) throw new Error(`查詢雲端硬碟失敗（${listResp.status}）`);
  const files = (await listResp.json()).files || [];
  if (!files.length) throw new Error("雲端硬碟上找不到記帳資料，請先在電腦執行上傳程式");

  const fileResp = await fetch(`https://www.googleapis.com/drive/v3/files/${files[0].id}?alt=media`, { headers });
  if (!fileResp.ok) throw new Error(`下載資料失敗（${fileResp.status}）`);
  return fileResp.arrayBuffer();
}

/** 開發模式：從本機測試伺服器讀取資料庫 */
async function downloadDev() {
  const resp = await fetch("/ledger.db", { cache: "no-store" });
  if (!resp.ok) throw new Error(`本機讀取失敗（${resp.status}）`);
  return resp.arrayBuffer();
}

/** 登入按鈕：取得資料庫後顯示主畫面 */
async function handleLogin() {
  const btn = $("login-btn");
  const msg = $("login-msg");
  btn.disabled = true;
  msg.textContent = "讀取中…";
  try {
    // 登入視窗必須在按下按鈕的當下就開啟，手機瀏覽器才不會擋掉；
    // 所以先送出登入請求，再同時下載 sql.js，不能等 sql.js 下載完才登入
    const bufferPromise = isDevMode()
      ? downloadDev()
      : (getStoredToken() ? Promise.resolve(getStoredToken()) : getAccessToken()).then(downloadFromDrive);
    const [SQL, buffer] = await Promise.all([
      initSqlJs({ locateFile: (f) => SQL_WASM_BASE + f }),
      bufferPromise,
    ]);
    db = new SQL.Database(new Uint8Array(buffer));
    showApp();
  } catch (err) {
    // 暫存的權杖失效（例如已被撤銷）時清掉，下次按登入改走 Google 登入
    sessionStorage.removeItem(TOKEN_KEY);
    msg.textContent = `無法讀取資料：${err.message}`;
    btn.disabled = false;
  }
}

// ---------- 共用畫面元件 ----------

/** 數字卡 */
function statsHtml(items) {
  return items.map(([label, value, cls = ""]) => `
    <div class="stat"><div class="label">${esc(label)}</div>
    <div class="value ${cls}">${fmt(value)}</div></div>`).join("");
}

/** 分類橫條圖（單一數列，直接標示金額與占比） */
function categoryBarsHtml(rows) {
  if (!rows.length) return `<div class="empty">沒有支出</div>`;
  const total = rows.reduce((s, r) => s + r.total, 0);
  const max = rows[0].total;
  return rows.map((r) => {
    const pct = total ? (r.total / total) * 100 : 0;
    const tip = `${r.category}\n${fmt(r.total)} 元（${pct.toFixed(1)}%）\n${r.cnt} 筆`;
    return `<div class="bar-row" data-tip="${esc(tip)}">
      <div class="name">${esc(r.category)}</div>
      <div class="bar-track"><div class="bar" style="width:${(r.total / max) * 100}%"></div></div>
      <div class="num">${fmt(r.total)}<span>${pct.toFixed(0)}%</span></div>
    </div>`;
  }).join("");
}

/** 明細清單；待確認的項目用黃底標示 */
function txListHtml(rows) {
  if (!rows.length) return `<div class="empty">沒有符合的明細</div>`;
  return rows.map((r) => {
    const inflow = r.direction === "流入";
    const pending = r.type === "待確認";
    const meta = [r.date, r.source, r.category, r.note].filter(Boolean).map(esc).join("・");
    return `<div class="tx${pending ? " pending" : ""}">
      <div class="desc"><span class="badge">${esc(r.type)}</span>${esc(r.description)}</div>
      <div class="amt${inflow ? " in" : ""}">${inflow ? "+" : "−"}${fmt(Math.abs(r.amount))}</div>
      <div class="meta">${meta}</div>
    </div>`;
  }).join("");
}

/** 某帳單月份的收入、支出與日常現金消費 */
function monthTotals(month) {
  const t = { 收入: 0, 支出: 0 };
  for (const r of query("SELECT type, SUM(amount) AS s FROM transactions WHERE bill_month = ? GROUP BY type", [month])) {
    t[r.type] = r.s;
  }
  t.cash = query(`SELECT COALESCE(SUM(amount), 0) AS s FROM transactions
    WHERE bill_month = ? AND type = '支出' AND category = ?`, [month, CASH])[0].s;
  return t;
}

/** 資料中所有信用卡（來源名稱以「卡」結尾），新增其他卡也會自動出現 */
function cardSources() {
  return query("SELECT DISTINCT source FROM transactions WHERE source LIKE '%卡' ORDER BY source").map((r) => r.source);
}

/** 依條件加總各張信用卡的支出（where 為額外的 SQL 條件） */
function cardTotals(where = "1 = 1", params = []) {
  const totals = Object.fromEntries(cardSources().map((c) => [c, 0]));
  for (const r of query(`SELECT source, SUM(amount) AS s FROM transactions
      WHERE type = '支出' AND source LIKE '%卡' AND ${where} GROUP BY source`, params)) {
    totals[r.source] = r.s;
  }
  return totals;
}

/** 每月固定項目（例如孝親費）在某月份是否已完成 */
function fixedStatus(month) {
  return query(`SELECT f.name, f.reminder,
      EXISTS (SELECT 1 FROM transactions t WHERE t.bill_month = ? AND t.category = f.category) AS done
    FROM fixed_items f ORDER BY f.name`, [month]);
}

// ---------- 提醒區 ----------

function renderAlerts(latestMonth) {
  const parts = [];
  // 待確認項目：需要到 Excel 修改分類
  const pending = query("SELECT * FROM transactions WHERE type = '待確認' ORDER BY date");
  if (pending.length) {
    parts.push(`<div class="alert"><strong>有 ${pending.length} 筆待確認項目，請到 Excel 修改分類</strong><ul>
      ${pending.map((r) => `<li>${esc(r.date)} ${esc(r.description)} ${fmt(r.amount)} 元</li>`).join("")}</ul></div>`);
  }
  // 最新月份的固定項目未完成
  for (const f of fixedStatus(latestMonth).filter((f) => !f.done)) {
    parts.push(`<div class="alert"><strong>${esc(latestMonth)} ${esc(f.name)}</strong>${esc(f.reminder)}</div>`);
  }
  $("alerts").innerHTML = parts.join("");
}

// ---------- 每月收支 ----------

function renderMonth(month) {
  const t = monthTotals(month);
  const balance = t.收入 - t.支出;
  $("month-stats").innerHTML = statsHtml([
    ["收入", t.收入], ["支出", t.支出],
    ["結餘", balance, balance >= 0 ? "positive" : ""], [CASH, t.cash],
  ]);
  // 各張信用卡本月消費
  $("month-cards").innerHTML = statsHtml(Object.entries(cardTotals("bill_month = ?", [month])));
  $("month-categories").innerHTML = categoryBarsHtml(query(`SELECT category, SUM(amount) AS total, COUNT(*) AS cnt
    FROM transactions WHERE bill_month = ? AND type = '支出' GROUP BY category ORDER BY total DESC`, [month]));

  const fixed = fixedStatus(month);
  $("month-fixed").innerHTML = fixed.length
    ? fixed.map((f) => `<div class="fixed-item ${f.done ? "done" : "missing"}">${esc(f.name)}${f.done ? "：已完成" : `：${esc(f.reminder)}`}</div>`).join("")
    : `<div class="empty">沒有設定固定項目</div>`;

  $("month-list").innerHTML = txListHtml(query(
    "SELECT * FROM transactions WHERE bill_month = ? ORDER BY date DESC, id DESC", [month]));
}

// ---------- 總表 ----------

function renderOverview() {
  const months = query(`SELECT bill_month AS m,
      SUM(CASE WHEN type = '收入' THEN amount ELSE 0 END) AS income,
      SUM(CASE WHEN type = '支出' THEN amount ELSE 0 END) AS expense,
      SUM(CASE WHEN type = '支出' AND category = ? THEN amount ELSE 0 END) AS cash
    FROM transactions GROUP BY bill_month ORDER BY bill_month`, [CASH]);
  // 各月各卡消費
  const cards = cardSources();
  for (const m of months) m.cards = cardTotals("bill_month = ?", [m.m]);

  // 收入、支出並排直條圖（同一個金額軸）
  const max = Math.max(1, ...months.flatMap((m) => [m.income, m.expense]));
  $("trend-chart").innerHTML = months.map((m) => {
    const tip = `${m.m}\n收入 ${fmt(m.income)}\n支出 ${fmt(m.expense)}\n結餘 ${fmt(m.income - m.expense)}`;
    return `<div class="group" data-tip="${esc(tip)}">
      <div class="pair">
        <div class="col income" style="height:${(m.income / max) * 100}%"></div>
        <div class="col expense" style="height:${(m.expense / max) * 100}%"></div>
      </div>
      <div class="tick">${esc(m.m)}</div>
    </div>`;
  }).join("");

  // 各月彙總表（新的月份在上面），最後一列是合計
  const sum = (k) => months.reduce((s, m) => s + m[k], 0);
  const cardSum = (c) => months.reduce((s, m) => s + m.cards[c], 0);
  const row = (label, i, e, cash, cardValues) => `<tr><td>${esc(label)}</td><td>${fmt(i)}</td><td>${fmt(e)}</td>
    <td>${fmt(i - e)}</td><td>${fmt(cash)}</td>${cardValues.map((v) => `<td>${fmt(v)}</td>`).join("")}</tr>`;
  $("overview-table").innerHTML = `<thead><tr><th>帳單月份</th><th>收入</th><th>支出</th><th>結餘</th>
      <th>${CASH}</th>${cards.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
    <tbody>${[...months].reverse().map((m) => row(m.m, m.income, m.expense, m.cash, cards.map((c) => m.cards[c]))).join("")}</tbody>
    <tfoot>${row("合計", sum("income"), sum("expense"), sum("cash"), cards.map(cardSum))}</tfoot>`;

  $("overview-categories").innerHTML = categoryBarsHtml(query(`SELECT category, SUM(amount) AS total, COUNT(*) AS cnt
    FROM transactions WHERE type = '支出' GROUP BY category ORDER BY total DESC`));
}

// ---------- 搜尋 ----------

function renderSearch() {
  const where = ["date BETWEEN ? AND ?"];
  const params = [$("s-from").value || "0000-01-01", $("s-to").value || "9999-12-31"];
  if ($("s-type").value) { where.push("type = ?"); params.push($("s-type").value); }
  if ($("s-category").value) { where.push("category = ?"); params.push($("s-category").value); }
  const kw = $("s-keyword").value.trim();
  if (kw) {
    where.push("(description LIKE ? OR note LIKE ? OR category LIKE ?)");
    params.push(...Array(3).fill(`%${kw}%`));
  }
  const rows = query(`SELECT * FROM transactions WHERE ${where.join(" AND ")} ORDER BY date DESC, id DESC`, params);
  const sumOf = (pred) => rows.filter(pred).reduce((s, r) => s + r.amount, 0);
  const expense = (r) => r.type === "支出";
  // 搜尋結果的合計：收支、日常現金消費、各卡消費
  $("search-stats").innerHTML = statsHtml([
    ["筆數", rows.length], ["支出", sumOf(expense)], ["收入", sumOf((r) => r.type === "收入")],
    [CASH, sumOf((r) => expense(r) && r.category === CASH)],
    ...cardSources().map((c) => [c, sumOf((r) => expense(r) && r.source === c)]),
  ]);
  $("search-list").innerHTML = txListHtml(rows);
}

function initSearch() {
  const range = query("SELECT MIN(date) AS lo, MAX(date) AS hi FROM transactions")[0];
  $("s-from").value = range.lo || "";
  $("s-to").value = range.hi || "";
  $("s-type").innerHTML = `<option value="">全部</option>` + TYPES.map((t) => `<option>${esc(t)}</option>`).join("");
  $("s-category").innerHTML = `<option value="">全部</option>` + query(
    "SELECT DISTINCT category FROM transactions WHERE category IS NOT NULL ORDER BY category")
    .map((r) => `<option>${esc(r.category)}</option>`).join("");
  // 任何條件變動就重新查詢
  $("search-form").addEventListener("input", renderSearch);
  $("search-form").addEventListener("submit", (e) => { e.preventDefault(); renderSearch(); });
  renderSearch();
}

// ---------- 分頁與提示框 ----------

function initTabs() {
  for (const btn of document.querySelectorAll(".tabs button")) {
    btn.addEventListener("click", () => {
      for (const b of document.querySelectorAll(".tabs button")) {
        b.setAttribute("aria-selected", String(b === btn));
        $(`tab-${b.dataset.tab}`).hidden = b !== btn;
      }
    });
  }
}

/** 長條圖的提示框：滑鼠移過或手機點擊時顯示 */
function initTooltip() {
  const tip = $("tooltip");
  const show = (e) => {
    const target = e.target.closest("[data-tip]");
    if (!target) { tip.hidden = true; return; }
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    const x = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${e.clientY + 12}px`;
  };
  document.addEventListener("pointermove", show);
  document.addEventListener("pointerdown", show);
  document.addEventListener("scroll", () => { tip.hidden = true; }, { passive: true });
}

// ---------- 主畫面 ----------

function showApp() {
  $("login-view").hidden = true;
  $("app-view").hidden = false;

  const updated = query("SELECT value FROM meta WHERE key = 'updated_at'")[0];
  $("updated").textContent = updated ? `資料更新：${updated.value}` : "";

  const months = query("SELECT DISTINCT bill_month AS m FROM transactions ORDER BY m DESC").map((r) => r.m);
  const select = $("month-select");
  select.innerHTML = months.map((m) => `<option>${esc(m)}</option>`).join("");
  select.addEventListener("change", () => renderMonth(select.value));

  if (months.length) {
    renderAlerts(months[0]);
    renderMonth(months[0]);
  }
  renderOverview();
  initSearch();
  initTabs();
  initTooltip();
}

// 尚未設定 Client ID 時提示（開發模式不需要）
if (!window.LEDGER_CONFIG?.clientId && !isDevMode()) {
  $("login-msg").textContent = "尚未設定 Google Client ID（config.js）";
  $("login-btn").disabled = true;
}
$("login-btn").addEventListener("click", handleLogin);
// 從首頁登入後進來：直接讀取資料，不用再按登入
if (!isDevMode() && getStoredToken()) handleLogin();
