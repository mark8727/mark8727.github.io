// HelloGitHub 月刊閱讀頁：每次從 GitHub 即時讀取月刊 Markdown，本站不複製、不保存原文（授權 CC BY-NC-ND 4.0）。
// 看到喜歡的專案可以按 ♡ 加入我的最愛，存在自己的 Google 雲端硬碟（只存名稱、連結、期數、分類、一句說明與備註）。
"use strict";

const REPO = "521xueweihan/HelloGitHub";
const REPO_URL = `https://github.com/${REPO}`;
const LIST_URL = `https://api.github.com/repos/${REPO}/contents/content`;
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/master/content/`;
const LICENSE_URL = "https://creativecommons.org/licenses/by-nc-nd/4.0/deed.zh-hant";
const ISSUE_RE = /^HelloGitHub(\d+)\.md$/;
const ITEM_RE = /^\s*(\d+)、/;           // 月刊裡每個專案的開頭，例如「12、[名稱](連結)：說明」
const LIST_CACHE_KEY = "hg_issue_list";  // 期數清單暫存在分頁（GitHub API 未登入每小時只能查 60 次）
const LAST_ISSUE_KEY = "hg_last_issue";  // 上次看到第幾期（只存數字）

// 我的最愛在雲端硬碟上的檔案標記（與 ledger.db、美食地圖的我的最愛區分）
const FAV_QUERY = "appProperties has { key='ledger' and value='hellogithub-favorites' } and trashed = false";
const FAV_FILE_NAME = "HelloGitHub_我的最愛.json";
const DEV_FAV_KEY = "hg_favorites_dev";

const $ = (id) => document.getElementById(id);

let issues = [];          // 期數，由新到舊，例如 [116, 115, …, 1]
let current = null;       // 目前顯示的期數
let currentItems = new Map(); // 目前這期的專案：id（GitHub 連結）→ 資料
let activeTab = "issue";

// ---------- 小工具 ----------

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

/** 是否為本機開發模式（只在 localhost 加 ?dev 時：不檢查登入，我的最愛存在瀏覽器裡） */
function isDevMode() {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  return local && new URLSearchParams(location.search).has("dev");
}

function setStatus(text) { $("status").textContent = text; }

/** 只接受 http(s) 網址，避免 javascript: 之類的連結 */
function safeUrl(u) {
  try {
    const url = new URL(u, REPO_URL);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}

/** 月刊的連結會先經過 hellogithub.com 的點擊統計，收藏時取出真正的專案網址 */
function realUrl(href) {
  try {
    const url = new URL(href);
    const target = url.searchParams.get("target");
    if (url.hostname.endsWith("hellogithub.com") && target) return safeUrl(target) || href;
  } catch { /* 不是完整網址就照原樣 */ }
  return href;
}

// ---------- 我的最愛（雲端硬碟 JSON 檔） ----------

const Fav = {
  items: [],      // [{ id, name, url, issue, no, category, desc, note, addedAt }]，id＝專案網址
  fileId: null,
  loaded: false,  // 讀取成功前不允許存檔，避免在雲端硬碟上另外建一個空的檔案
  saving: Promise.resolve(),

  has(id) { return this.items.some((f) => f.id === id); },
  get(id) { return this.items.find((f) => f.id === id); },

  /** 呼叫雲端硬碟 API；權杖過期時清除並提示重新登入 */
  async drive(url, options = {}) {
    const token = LedgerAuth.getToken();
    if (!token) throw new Error("登入已過期，請回記帳頁重新登入");
    const resp = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` } });
    if (resp.status === 401) {
      LedgerAuth.clearToken();
      throw new Error("登入已過期，請回記帳頁重新登入");
    }
    if (!resp.ok) throw new Error(`雲端硬碟錯誤（${resp.status}）`);
    return resp;
  },

  async load() {
    if (isDevMode()) {
      this.items = JSON.parse(localStorage.getItem(DEV_FAV_KEY) || "{}").items || [];
      this.loaded = true;
      return;
    }
    const list = await this.drive("https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({
      q: FAV_QUERY, fields: "files(id)", pageSize: "1",
    }));
    const files = (await list.json()).files || [];
    if (!files.length) { this.items = []; this.loaded = true; return; }
    this.fileId = files[0].id;
    const file = await this.drive(`https://www.googleapis.com/drive/v3/files/${this.fileId}?alt=media`);
    const data = await file.json();
    this.items = Array.isArray(data.items) ? data.items : [];
    this.loaded = true;
  },

  /** 存檔：依序排隊，避免連點時兩次寫入互相覆蓋 */
  save() {
    if (!this.loaded) { setStatus("我的最愛尚未讀取成功，這次修改沒有儲存"); return this.saving; }
    this.saving = this.saving.then(() => this.write()).catch((err) => setStatus(`我的最愛儲存失敗：${err.message}`));
    return this.saving;
  },

  async write() {
    const body = JSON.stringify({ version: 1, items: this.items }, null, 1);
    if (isDevMode()) { localStorage.setItem(DEV_FAV_KEY, body); return; }
    if (this.fileId) {
      await this.drive(`https://www.googleapis.com/upload/drive/v3/files/${this.fileId}?uploadType=media`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body,
      });
      return;
    }
    // 第一次儲存：建立檔案，並加上標記方便之後找到
    const meta = { name: FAV_FILE_NAME, mimeType: "application/json", appProperties: { ledger: "hellogithub-favorites" } };
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    form.append("file", new Blob([body], { type: "application/json" }));
    const resp = await this.drive("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
      method: "POST", body: form,
    });
    this.fileId = (await resp.json()).id;
  },

  add(item) {
    if (this.has(item.id)) return;
    this.items.unshift({ ...item, note: "", addedAt: new Date().toLocaleDateString("sv") });
    this.save();
  },

  remove(id) {
    this.items = this.items.filter((f) => f.id !== id);
    this.save();
  },

  setNote(id, note) {
    const f = this.get(id);
    if (!f) return;
    f.note = note;
    this.save();
  },
};

function updateFavCount() {
  $("fav-count").textContent = Fav.items.length ? `（${Fav.items.length}）` : "";
}

// ---------- 月刊 ----------

/** 讀取期數清單（同一個分頁只向 GitHub 查一次） */
async function loadIssueList() {
  const cached = sessionStorage.getItem(LIST_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const resp = await fetch(LIST_URL, { headers: { Accept: "application/vnd.github+json" } });
  if (resp.status === 403 || resp.status === 429) throw new Error("GitHub 查詢次數暫時用完，請過一陣子再試");
  if (!resp.ok) throw new Error(`讀取期數清單失敗（${resp.status}）`);
  const list = (await resp.json())
    .map((f) => ISSUE_RE.exec(f.name)?.[1])
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => b - a);
  sessionStorage.setItem(LIST_CACHE_KEY, JSON.stringify(list));
  return list;
}

const pad = (n) => String(n).padStart(2, "0");

/** Markdown 轉成安全的 HTML（過濾掉 script、事件屬性等） */
function renderMarkdown(md) {
  const html = window.marked.parse(md, { gfm: true });
  return window.DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "iframe"] });
}

/** 讀一期月刊並顯示 */
async function showIssue(n) {
  current = n;
  $("issue-select").value = String(n);
  $("prev-btn").disabled = n === issues[issues.length - 1];
  $("next-btn").disabled = n === issues[0];
  localStorage.setItem(LAST_ISSUE_KEY, String(n));
  const fileName = `HelloGitHub${pad(n)}.md`;
  $("source").innerHTML = `內容來源：<a href="${esc(`${REPO_URL}/blob/master/content/${fileName}`)}" target="_blank" rel="noopener noreferrer">HelloGitHub 第 ${n} 期</a>（作者 521xueweihan），`
    + `授權 <a href="${LICENSE_URL}" target="_blank" rel="noopener noreferrer">CC BY-NC-ND 4.0</a>，本站即時讀取原文、不保存`;
  $("article").innerHTML = '<p class="empty">讀取中…</p>';
  setStatus("");
  try {
    const resp = await fetch(RAW_BASE + fileName);
    if (!resp.ok) throw new Error(`讀取失敗（${resp.status}）`);
    const md = await resp.text();
    if (current !== n) return; // 讀取期間已切換到別期
    $("article").innerHTML = renderMarkdown(md);
    decorateArticle(n);
    window.scrollTo({ top: 0 });
  } catch (err) {
    $("article").innerHTML = "";
    setStatus(`第 ${n} 期${err.message}`);
  }
}

/** 調整顯示：連結開新分頁、圖片延遲載入，並在每個專案前面加上 ♡ */
function decorateArticle(issue) {
  const root = $("article");
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = safeUrl(a.getAttribute("href"));
    if (!href) { a.removeAttribute("href"); return; }
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  });
  root.querySelectorAll("img").forEach((img) => {
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
  });

  currentItems = new Map();
  let category = "";
  root.querySelectorAll("h2, h3, p").forEach((el) => {
    if (el.tagName === "H2") { category = ""; return; }
    if (el.tagName === "H3") { category = el.textContent.trim(); return; }
    const m = ITEM_RE.exec(el.textContent);
    const link = el.querySelector("a[href]");
    if (!m || !link) return;
    const url = realUrl(link.href);
    // 說明：「：」後面的第一句，太長就截斷
    const text = el.textContent.replace(ITEM_RE, "");
    const after = text.slice(text.indexOf("：") + 1);
    const desc = (after.split("。")[0] || after).trim().slice(0, 80);
    const item = { id: url, name: link.textContent.trim(), url, issue, no: Number(m[1]), category, desc };
    currentItems.set(url, item);
    el.classList.add("hg-item");
    el.dataset.id = url;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fav-btn";
    btn.dataset.fav = url;
    el.prepend(btn);
  });
  refreshHearts();
}

/** 依我的最愛更新月刊裡每個 ♡ 的狀態 */
function refreshHearts() {
  $("article").querySelectorAll("[data-fav]").forEach((btn) => {
    const on = Fav.has(btn.dataset.fav);
    btn.textContent = on ? "♥" : "♡";
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? "移出我的最愛" : "加入我的最愛";
  });
}

// ---------- 我的最愛清單 ----------

function favCard(f) {
  const meta = [f.category, `第 ${f.issue} 期 #${f.no}`, f.addedAt ? `${f.addedAt} 加入` : ""].filter(Boolean).map(esc).join("・");
  return `
    <article class="fav-card" data-id="${esc(f.id)}">
      <div class="p-head">
        <h3><a href="${esc(safeUrl(f.url))}" target="_blank" rel="noopener noreferrer">${esc(f.name)}</a></h3>
        <button type="button" class="fav-btn" data-fav="${esc(f.id)}" aria-pressed="true" title="移出我的最愛">♥</button>
      </div>
      <div class="muted">${meta}</div>
      ${f.desc ? `<p class="desc">${esc(f.desc)}</p>` : ""}
      <div class="p-note">
        <span>${f.note ? `📝 ${esc(f.note)}` : ""}</span>
        <span>
          <button type="button" class="link-btn" data-goto="${esc(f.issue)}">看原文</button>
          <button type="button" class="link-btn" data-note="${esc(f.id)}">${f.note ? "改備註" : "加備註"}</button>
        </span>
      </div>
    </article>`;
}

function renderFavs() {
  updateFavCount();
  if (!Fav.items.length) {
    $("favs").innerHTML = '<p class="empty">還沒有我的最愛。在月刊裡按專案前面的 ♡ 就能加入。</p>';
    return;
  }
  const filter = $("fav-filter").value.trim().toLowerCase();
  const rows = Fav.items.filter((f) => !filter
    || `${f.name} ${f.category} ${f.desc} ${f.note}`.toLowerCase().includes(filter));
  $("favs").innerHTML = rows.length ? rows.map(favCard).join("") : '<p class="empty">沒有符合的項目。</p>';
}

// ---------- 互動 ----------

function showTab(name) {
  activeTab = name;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $("tab-issue").hidden = name !== "issue";
  $("tab-favs").hidden = name !== "favs";
  setStatus("");
  if (name === "favs") renderFavs();
  else refreshHearts();
}

function toggleFav(id) {
  if (!Fav.loaded) { setStatus("我的最愛還沒讀取完成，請稍後再試"); return; }
  if (Fav.has(id)) {
    const f = Fav.get(id);
    if (activeTab === "favs" && !confirm(`把「${f.name}」移出我的最愛？`)) return;
    Fav.remove(id);
  } else {
    const item = currentItems.get(id);
    if (!item) return;
    Fav.add(item);
    setStatus(`已加入我的最愛：${item.name}`);
  }
  updateFavCount();
  if (activeTab === "favs") renderFavs();
  else refreshHearts();
}

function editNote(id) {
  const f = Fav.get(id);
  if (!f) return;
  const note = prompt(`「${f.name}」的備註（想拿來做什麼…）`, f.note || "");
  if (note === null) return;
  Fav.setNote(id, note.trim());
  renderFavs();
}

/** 從我的最愛跳回原文那一期，捲到那個專案並標示 */
async function gotoIssue(n, id) {
  showTab("issue");
  if (current !== n) await showIssue(n);
  const el = $("article").querySelector(`.hg-item[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  $("article").querySelectorAll(".hg-item.selected").forEach((x) => x.classList.remove("selected"));
  el.classList.add("selected");
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}

function onClick(e) {
  const favBtn = e.target.closest("[data-fav]");
  if (favBtn) { toggleFav(favBtn.dataset.fav); return; }
  const noteBtn = e.target.closest("[data-note]");
  if (noteBtn) { editNote(noteBtn.dataset.note); return; }
  const gotoBtn = e.target.closest("[data-goto]");
  if (gotoBtn) gotoIssue(Number(gotoBtn.dataset.goto), gotoBtn.closest(".fav-card").dataset.id);
}

function initControls() {
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("issue-select").addEventListener("change", (e) => showIssue(Number(e.target.value)));
  // 期數清單由新到舊：上一期（較舊）＝清單的下一個
  $("prev-btn").addEventListener("click", () => showIssue(issues[issues.indexOf(current) + 1]));
  $("next-btn").addEventListener("click", () => showIssue(issues[issues.indexOf(current) - 1]));
  $("article").addEventListener("click", onClick);
  $("favs").addEventListener("click", onClick);
  $("fav-filter").addEventListener("input", renderFavs);
}

// ---------- 啟動 ----------

function showGate(msg, { loginLink = true } = {}) {
  $("gate-msg").textContent = msg;
  $("gate-view").querySelector("a").hidden = !loginLink;
  $("gate-view").hidden = false;
}

async function main() {
  if (!isDevMode() && !LedgerAuth.getToken()) { showGate("請先登入 Mark的工具箱，再進入 HelloGitHub。"); return; }
  if (!window.marked || !window.DOMPurify) { showGate("無法載入顯示月刊用的程式，請檢查網路後重新整理。", { loginLink: false }); return; }

  $("hg-view").hidden = false;
  initControls();
  Fav.load()
    .then(() => { updateFavCount(); refreshHearts(); if (activeTab === "favs") renderFavs(); })
    .catch((err) => setStatus(`讀取我的最愛失敗：${err.message}`));

  try {
    issues = await loadIssueList();
  } catch (err) {
    setStatus(err.message);
    return;
  }
  if (!issues.length) { setStatus("找不到任何一期月刊"); return; }
  $("issue-select").innerHTML = issues.map((n) => `<option value="${n}">第 ${n} 期${n === issues[0] ? "（最新）" : ""}</option>`).join("");
  const last = Number(localStorage.getItem(LAST_ISSUE_KEY));
  showIssue(issues.includes(last) ? last : issues[0]);
}

main();
