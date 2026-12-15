// 美食地圖：用 Google Places API（New）即時查詢附近餐廳，依評分排序；我的最愛存在自己的 Google 雲端硬碟。
// 依 Google 條款，評分、評論等資料不長期保存，每次都即時查詢；我的最愛只存地點 ID、店名與自己的備註。
"use strict";

// 常用類型（點了就當成關鍵字搜尋）
const CHIPS = ["美食", "拉麵", "日式料理", "火鍋", "燒肉", "牛肉麵", "小吃", "早午餐",
  "咖啡廳", "甜點", "韓式料理", "泰式料理", "義式料理", "素食"];
// 定位失敗時的預設中心：台北車站
const DEFAULT_CENTER = { lat: 25.0478, lng: 121.5170 };
const MAX_RADIUS_M = 50000;
const MIN_RADIUS_M = 100;
// 搜尋結果要取得的欄位（含評論，屬於 Places 計費等級最高的 SKU）
const BASE_FIELDS = ["id", "displayName", "location", "rating", "userRatingCount", "priceLevel",
  "regularOpeningHours", "utcOffsetMinutes", "businessStatus", "googleMapsURI", "formattedAddress"];
const SEARCH_FIELDS = [...BASE_FIELDS, "reviews"];
// 價格區間（例如 $200–400）較新，若這版地圖程式不支援就自動改用 priceLevel
let usePriceRange = true;
const PRICE_LEVELS = { FREE: "免費", INEXPENSIVE: "$", MODERATE: "$$", EXPENSIVE: "$$$", VERY_EXPENSIVE: "$$$$" };
const REVIEWS_SHOWN = 2;
// 每台裝置每天最多呼叫幾次（Google 這個專案的配額無法自行調低，改在網頁端擋）
// search：搜尋美食、搜尋區域與停車目的地（SearchTextRequest）；detail：我的最愛讀取店家資訊、店家自己的停車選項（GetPlaceRequest）
// parking：找附近停車場（SearchNearbyRequest）；charging：找附近充電站（SearchTextRequest）
const DAILY_LIMITS = { search: 30, detail: 30, parking: 30, charging: 30 };
// 停車場要取得的欄位（不含評論，比較省額度）
const PARK_FIELDS = ["id", "displayName", "location", "rating", "userRatingCount",
  "regularOpeningHours", "utcOffsetMinutes", "businessStatus", "googleMapsURI", "formattedAddress"];
// 充電站多取得充電槍資料（種類、數量、最大功率、目前可用數）
const EV_FIELDS = [...PARK_FIELDS, "evChargeOptions"];
// 充電槍種類（Google 的 EVConnectorType）→ 顯示名稱；順序也是篩選選單的順序
const EV_TYPES = {
  CCS_COMBO_2: "CCS2", CCS_COMBO_1: "CCS1", TYPE_2: "Type 2", J1772: "J1772（Type 1）",
  CHADEMO: "CHAdeMO", TESLA: "Tesla", NACS: "NACS", UNSPECIFIED_GB_T: "GB/T",
  UNSPECIFIED_WALL_OUTLET: "一般插座", OTHER: "其他",
};
const EV_TYPE_KEY = "food_ev_type"; // 記住上次選的充電槍種類
// 店家自己提供的停車方式（Place 的 parkingOptions 欄位）
const PARKING_OPTIONS = {
  hasFreeParkingLot: "免費停車場", hasPaidParkingLot: "付費停車場",
  hasFreeGarageParking: "免費室內停車", hasPaidGarageParking: "付費室內停車",
  hasFreeStreetParking: "免費路邊停車", hasPaidStreetParking: "付費路邊停車",
  hasValetParking: "代客泊車",
};
const QUOTA_KEY = "food_quota";

// 我的最愛在雲端硬碟上的檔案標記（與 ledger.db 的 value='main' 區分）
const FAV_QUERY = "appProperties has { key='ledger' and value='food-favorites' } and trashed = false";
const FAV_FILE_NAME = "美食地圖_我的最愛.json";
const DEV_FAV_KEY = "food_favorites_dev";

const $ = (id) => document.getElementById(id);
const cfg = window.LEDGER_CONFIG || {};

let map = null;
let circle = null;
let meMarker = null;
let Place = null;
let AdvancedMarkerElement = null;
let SearchNearbyRankPreference = null;
let destMarker = null;       // 停車場分頁的目的地標記
let markers = [];            // 目前地圖上的店家標記
// 停車場分頁：目的地 { id, name, location }、附近停車場、店家自己的停車選項（null＝沒查或沒資料）
const parking = { target: null, lots: [], storeOptions: null };
// 充電站分頁：目的地、附近充電站、搜尋時篩選的充電槍種類（""＝不限）
const charging = { target: null, stations: [], type: "" };
const DEST_TABS = ["parking", "charging"]; // 有「目的地」的分頁
let lastResults = [];        // 最近一次搜尋結果（Place 物件）
let activeTab = "results";
const detailCache = new Map(); // 我的最愛的即時資訊（只存在這個分頁的記憶體）

// ---------- 小工具 ----------

/** 避免店名、評論中的特殊字元被當成 HTML */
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

/** 兩點距離（公尺） */
function distanceM(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const fmtDist = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

/** 圓形範圍的外接矩形（Text Search 的 locationRestriction 只接受矩形，之後再用距離過濾） */
function circleBounds(c, r) {
  const dLat = r / 111320;
  const dLng = r / (111320 * Math.cos((c.lat * Math.PI) / 180));
  return { south: c.lat - dLat, north: c.lat + dLat, west: c.lng - dLng, east: c.lng + dLng };
}

const centerLiteral = () => map.getCenter().toJSON();

/** 範圍（公尺），限制在合理區間 */
function radiusM() {
  const km = parseFloat($("radius").value);
  const m = Number.isFinite(km) ? km * 1000 : 1000;
  return Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, m));
}

function setStatus(text) { $("status").textContent = text; }

/** Google 地圖的店家網址（沒有即時資料時，用地點 ID 組出來） */
function mapsUrl(id, name, uri) {
  return uri || "https://www.google.com/maps/search/?api=1&" +
    new URLSearchParams({ query: name || "餐廳", query_place_id: id });
}

// ---------- 每日次數上限 ----------

const Quota = {
  /** 今天的用量（換日就歸零） */
  read() {
    const today = new Date().toLocaleDateString("sv"); // YYYY-MM-DD（本地時間）
    try {
      const saved = JSON.parse(localStorage.getItem(QUOTA_KEY) || "{}");
      if (saved.date === today) return saved;
    } catch { /* 格式錯誤就重新計算 */ }
    return { date: today, search: 0, detail: 0 };
  },

  /** 用掉一次；已達上限就回傳 false，不可呼叫 API */
  take(kind) {
    const q = this.read();
    if ((q[kind] || 0) >= DAILY_LIMITS[kind]) return false;
    q[kind] = (q[kind] || 0) + 1;
    localStorage.setItem(QUOTA_KEY, JSON.stringify(q));
    return true;
  },

  left(kind) { return Math.max(0, DAILY_LIMITS[kind] - (this.read()[kind] || 0)); },
};

const QUOTA_MSG = {
  search: `今天的搜尋次數已達上限（${DAILY_LIMITS.search} 次），明天會自動恢復`,
  detail: `今天讀取我的最愛店家資訊的次數已達上限（${DAILY_LIMITS.detail} 次），先只顯示店名`,
  parking: `今天找停車場的次數已達上限（${DAILY_LIMITS.parking} 次），明天會自動恢復`,
  charging: `今天找充電站的次數已達上限（${DAILY_LIMITS.charging} 次），明天會自動恢復`,
};

// ---------- 我的最愛（雲端硬碟 JSON 檔） ----------

const Fav = {
  items: [],      // [{ id, name, note, addedAt }]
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
    const meta = { name: FAV_FILE_NAME, mimeType: "application/json", appProperties: { ledger: "food-favorites" } };
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    form.append("file", new Blob([body], { type: "application/json" }));
    const resp = await this.drive("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
      method: "POST", body: form,
    });
    this.fileId = (await resp.json()).id;
  },

  add(place) {
    if (this.has(place.id)) return;
    this.items.unshift({ id: place.id, name: place.displayName || "", note: "", addedAt: new Date().toLocaleDateString("sv") });
    detailCache.set(place.id, place);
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

// ---------- 載入 Google 地圖 ----------

/** 載入 Maps JavaScript API（用 script 標籤，因為網頁的 CSP 不允許內嵌程式） */
function loadMapsScript() {
  return new Promise((resolve, reject) => {
    window.__foodMapsReady = resolve;
    const s = document.createElement("script");
    s.src = "https://maps.googleapis.com/maps/api/js?" + new URLSearchParams({
      key: cfg.mapsApiKey, v: "weekly", language: "zh-TW", region: "TW",
      loading: "async", callback: "__foodMapsReady",
    });
    s.async = true;
    s.onerror = () => reject(new Error("無法載入 Google 地圖"));
    document.head.appendChild(s);
  });
}

// API key 錯誤（未啟用 API、網域未授權等）時 Google 會呼叫這個函式
window.gm_authFailure = () => setStatus("Google 地圖金鑰驗證失敗：請確認 API 已啟用、金鑰的網站限制包含這個網址");

async function initMap() {
  await loadMapsScript();
  const { Map, Circle } = await google.maps.importLibrary("maps");
  ({ Place, SearchNearbyRankPreference } = await google.maps.importLibrary("places"));
  ({ AdvancedMarkerElement } = await google.maps.importLibrary("marker"));

  map = new Map($("map"), {
    center: DEFAULT_CENTER, zoom: 15, mapId: cfg.mapsMapId || "DEMO_MAP_ID",
    gestureHandling: "greedy", clickableIcons: false,
    streetViewControl: false, mapTypeControl: false, fullscreenControl: false,
  });
  circle = new Circle({
    map, center: DEFAULT_CENTER, radius: radiusM(), clickable: false,
    strokeColor: "#257de0", strokeOpacity: 0.7, strokeWeight: 1, fillColor: "#257de0", fillOpacity: 0.06,
  });
  // 拖曳地圖時範圍圈跟著中心移動；拖曳結束後顯示「在這個區域搜尋」
  map.addListener("center_changed", () => circle.setCenter(map.getCenter()));
  map.addListener("dragend", () => { if (!DEST_TABS.includes(activeTab) && $("keyword").value.trim()) $("redo-btn").hidden = false; });
}

/** 把地圖縮放到剛好看得到整個範圍圈 */
function fitCircle() {
  circle.setRadius(radiusM());
  map.fitBounds(circle.getBounds(), 0);
}

/** 移到目前 GPS 位置 */
function locate({ quiet = false } = {}) {
  if (!navigator.geolocation) { if (!quiet) setStatus("這個瀏覽器不支援定位"); return; }
  if (!quiet) setStatus("定位中…");
  navigator.geolocation.getCurrentPosition((pos) => {
    const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    map.setCenter(here);
    fitCircle();
    if (!meMarker) {
      const dot = document.createElement("div");
      dot.className = "me-dot";
      meMarker = new AdvancedMarkerElement({ map, position: here, content: dot, title: "目前位置", zIndex: 1 });
    } else {
      meMarker.position = here;
    }
    setStatus(quiet ? "" : "已移到目前位置");
  }, (err) => {
    setStatus(quiet ? "" : `無法定位：${err.code === 1 ? "請允許網站使用位置資訊" : err.message}`);
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
}

/** 搜尋區域（地名），把地圖移過去 */
async function searchArea(text) {
  if (!Quota.take("search")) { setStatus(QUOTA_MSG.search); return; }
  setStatus(`尋找「${text}」…`);
  try {
    const { places } = await Place.searchByText({
      textQuery: text, fields: ["location", "viewport"], maxResultCount: 1, language: "zh-TW", region: "tw",
    });
    if (!places.length) { setStatus(`找不到「${text}」`); return; }
    map.setCenter(places[0].location);
    fitCircle();
    setStatus("");
    if ($("keyword").value.trim()) searchFood();
  } catch (err) {
    setStatus(`區域搜尋失敗：${err.message}`);
  }
}

// ---------- 搜尋美食 ----------

/** 呼叫 Text Search；價格區間欄位不支援時自動改用不含它的欄位重試 */
async function textSearch(request) {
  const fields = usePriceRange ? [...SEARCH_FIELDS, "priceRange"] : SEARCH_FIELDS;
  try {
    return (await Place.searchByText({ ...request, fields })).places;
  } catch (err) {
    if (usePriceRange && /priceRange/i.test(String(err?.message || err))) {
      usePriceRange = false;
      return textSearch(request);
    }
    throw err;
  }
}

async function searchFood() {
  const keyword = $("keyword").value.trim();
  if (!keyword) { setStatus("請選擇類型或輸入關鍵字"); return; }
  if (!Quota.take("search")) { setStatus(QUOTA_MSG.search); return; }
  $("redo-btn").hidden = true;
  $("search-btn").disabled = true;
  showTab("results");
  setStatus("搜尋中…");

  const center = centerLiteral();
  const radius = radiusM();
  const minRating = parseFloat($("min-rating").value);
  circle.setRadius(radius);
  const request = {
    textQuery: keyword,
    locationRestriction: circleBounds(center, radius),
    maxResultCount: 20,
    language: "zh-TW",
    region: "tw",
  };
  if (minRating > 0) request.minRating = minRating;
  if ($("open-now").checked) request.isOpenNow = true;

  try {
    const places = await textSearch(request);
    // 矩形範圍再用實際距離過濾成圓形，依評分高到低（同分時評論數多的優先）
    lastResults = places
      .filter((p) => p.location && distanceM(center, p.location.toJSON()) <= radius)
      .filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY")
      .sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.userRatingCount || 0) - (a.userRatingCount || 0));
    await renderResults();
    setStatus(lastResults.length
      ? `找到 ${lastResults.length} 家（每次最多查 20 家，範圍 ${fmtDist(radius)}；今天還能搜尋 ${Quota.left("search")} 次）`
      : "這個範圍內沒有符合的店家，試試放大範圍或降低評分");
  } catch (err) {
    setStatus(`搜尋失敗：${err.message}`);
  } finally {
    $("search-btn").disabled = false;
  }
}

// ---------- 顯示 ----------

/** 價格：優先用價格區間（$200–400），沒有就用等級（$～$$$$） */
function priceText(p) {
  const r = usePriceRange ? p.priceRange : null;
  const lo = r?.startPrice?.units;
  const hi = r?.endPrice?.units;
  if (lo != null && hi != null) return `$${Number(lo).toLocaleString()}–${Number(hi).toLocaleString()}`;
  if (lo != null) return `$${Number(lo).toLocaleString()} 以上`;
  return PRICE_LEVELS[p.priceLevel] || "";
}

/** 今天的營業時間文字，例如「星期一: 11:00 – 21:00」 */
function todayHours(p) {
  const list = p.regularOpeningHours?.weekdayDescriptions;
  if (!list?.length) return "";
  return list[(new Date().getDay() + 6) % 7] || "";
}

/**
 * 目前是否營業：用每週營業時段與店家時區自己計算（Place.isOpen() 只在 beta 版提供）。
 * 取不到營業時間就回傳 undefined。
 */
function openState(p) {
  const periods = p.regularOpeningHours?.periods;
  if (!periods?.length || p.utcOffsetMinutes == null) return undefined;
  const WEEK = 7 * 1440;
  const local = new Date(Date.now() + p.utcOffsetMinutes * 60000); // 用 UTC 欄位讀出店家當地時間
  const now = local.getUTCDay() * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes();
  const toMin = (pt) => pt.day * 1440 + pt.hour * 60 + pt.minute;
  return periods.some(({ open, close }) => {
    if (!open) return false;
    if (!close) return true; // 只有開始沒有結束＝24 小時營業
    const start = toMin(open);
    let end = toMin(close);
    if (end <= start) end += WEEK; // 跨過週六午夜
    return (now >= start && now < end) || (now + WEEK >= start && now + WEEK < end);
  });
}

/** 一家店的卡片 */
function placeCard(p, { index, open, fav, center }) {
  const id = p.id;
  const name = p.displayName || fav?.name || "（店名）";
  const metaParts = [];
  if (p.rating != null) metaParts.push(`<span class="star">★ ${p.rating.toFixed(1)}</span>（${(p.userRatingCount || 0).toLocaleString()}）`);
  const price = priceText(p);
  if (price) metaParts.push(esc(price));
  if (p.location && center) metaParts.push(fmtDist(distanceM(center, p.location.toJSON())));

  const openBadge = open === true ? '<span class="open">營業中</span>'
    : open === false ? '<span class="closed">休息中</span>' : "";
  const hours = todayHours(p);
  const reviews = (p.reviews || []).filter((r) => r.text).slice(0, REVIEWS_SHOWN).map((r) => `
      <p class="review clamp" title="點一下展開">「${esc(r.text)}」
        <span class="by">— ${esc(r.authorAttribution?.displayName || "Google 使用者")}${r.rating ? `・★${r.rating}` : ""}${r.relativePublishTimeDescription ? `・${esc(r.relativePublishTimeDescription)}` : ""}</span>
      </p>`).join("");
  const isFav = Fav.has(id);
  const note = Fav.get(id)?.note;

  return `
    <article class="place" data-id="${esc(id)}">
      <div class="p-head">
        ${index != null ? `<span class="rank">${index + 1}</span>` : ""}
        <h3>${esc(name)}</h3>
        <button type="button" class="fav-btn" data-fav="${esc(id)}" aria-pressed="${isFav}" title="${isFav ? "移出我的最愛" : "加入我的最愛"}">${isFav ? "♥" : "♡"}</button>
      </div>
      ${metaParts.length ? `<div class="p-meta">${metaParts.join("・")}</div>` : ""}
      ${p.formattedAddress ? `<div class="p-hours">📍 ${esc(p.formattedAddress)}</div>` : ""}
      ${openBadge || hours ? `<div class="p-hours">${openBadge}${esc(hours)}</div>` : ""}
      ${reviews}
      ${isFav ? `<div class="p-note"><span>${note ? `📝 ${esc(note)}` : ""}</span><button type="button" class="link-btn" data-note="${esc(id)}">${note ? "改備註" : "加備註"}</button></div>` : ""}
      <div class="p-links">
        <a class="gmap" href="${esc(mapsUrl(id, name, p.googleMapsURI))}" target="_blank" rel="noopener">在 Google 地圖查看照片與評論 ›</a>
        ${p.location ? `<button type="button" class="park-btn" data-park="${esc(id)}">🅿️ 停車資訊</button>` : ""}
      </div>
    </article>`;
}

/** Google 地圖導航網址 */
function navUrl(p) {
  const loc = p.location.toJSON();
  return "https://www.google.com/maps/dir/?api=1&" + new URLSearchParams({
    destination: `${loc.lat},${loc.lng}`, destination_place_id: p.id, travelmode: "driving",
  });
}

/** 一個停車場的卡片 */
function parkCard(p, { index, open }) {
  const name = p.displayName || "停車場";
  const metaParts = [fmtDist(distanceM(parking.target.location, p.location.toJSON()))];
  if (p.rating != null) metaParts.push(`<span class="star">★ ${p.rating.toFixed(1)}</span>（${(p.userRatingCount || 0).toLocaleString()}）`);
  const openBadge = open === true ? '<span class="open">營業中</span>'
    : open === false ? '<span class="closed">休息中</span>' : "";
  const hours = todayHours(p);
  return `
    <article class="place" data-id="${esc(p.id)}">
      <div class="p-head">
        <span class="rank park">${index + 1}</span>
        <h3>${esc(name)}</h3>
      </div>
      <div class="p-meta">${metaParts.join("・")}</div>
      ${p.formattedAddress ? `<div class="p-hours">${esc(p.formattedAddress)}</div>` : ""}
      ${openBadge || hours ? `<div class="p-hours">${openBadge}${esc(hours)}</div>` : ""}
      <div class="p-links">
        <a class="gmap" href="${esc(navUrl(p))}" target="_blank" rel="noopener">導航 ›</a>
        <a class="gmap" href="${esc(mapsUrl(p.id, name, p.googleMapsURI))}" target="_blank" rel="noopener">查看費率與評論 ›</a>
      </div>
    </article>`;
}

/** 清掉地圖上的店家標記，再依清單重新放上 */
function drawMarkers(places) {
  markers.forEach((m) => { m.map = null; });
  markers = places.filter((p) => p.location).map((p, i) => {
    const pin = document.createElement("div");
    if (activeTab === "parking") {
      pin.className = "pin park";
      pin.textContent = "P";
    } else if (activeTab === "charging") {
      pin.className = "pin ev";
      pin.textContent = `⚡${evCount(p) || ""}`;
    } else {
      pin.className = "pin" + (Fav.has(p.id) ? " fav" : "");
      pin.textContent = activeTab === "results" ? (p.rating != null ? p.rating.toFixed(1) : "–") : "♥";
    }
    const marker = new AdvancedMarkerElement({ map, position: p.location, content: pin, title: p.displayName || "", zIndex: 100 - i, gmpClickable: true });
    marker.addEventListener("gmp-click", () => selectPlace(p.id, { scroll: true }));
    marker.placeId = p.id;
    return marker;
  });
}

/** 標示選到的店：卡片加框、地圖標記放大；scroll 時把卡片捲到畫面中 */
function selectPlace(id, { scroll = false, pan = false } = {}) {
  const panel = $({ results: "results", favs: "favs", parking: "parking", charging: "charging" }[activeTab]);
  panel.querySelectorAll(".place").forEach((el) => el.classList.toggle("selected", el.dataset.id === id));
  markers.forEach((m) => m.content.classList.toggle("selected", m.placeId === id));
  const marker = markers.find((m) => m.placeId === id);
  if (pan && marker) map.panTo(marker.position);
  if (scroll) panel.querySelector(`.place[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function renderResults() {
  const center = centerLiteral();
  const states = lastResults.map(openState);
  $("results").innerHTML = lastResults.length
    ? lastResults.map((p, i) => placeCard(p, { index: i, open: states[i], center })).join("")
    : '<p class="empty">還沒有搜尋結果。選一個類型，或輸入關鍵字後按「搜尋」。</p>';
  if (activeTab === "results") drawMarkers(lastResults);
}

/** 取得我的最愛的即時資訊（不含評論，比較省額度）；同一個分頁只查一次 */
async function favDetail(f) {
  if (detailCache.has(f.id)) return detailCache.get(f.id);
  if (!Quota.take("detail")) { setStatus(QUOTA_MSG.detail); return null; }
  const fields = usePriceRange ? [...BASE_FIELDS, "priceRange"] : BASE_FIELDS;
  try {
    const place = new Place({ id: f.id });
    await place.fetchFields({ fields });
    detailCache.set(f.id, place);
    return place;
  } catch {
    detailCache.set(f.id, null); // 記下失敗，這個分頁不再重查（避免一直消耗次數）
    return null; // 店家已不存在或查詢失敗：只顯示存下來的店名
  }
}

async function renderFavs() {
  updateFavCount();
  if (!Fav.items.length) {
    $("favs").innerHTML = '<p class="empty">還沒有我的最愛。在搜尋結果按 ♡ 就能加入。</p>';
    if (activeTab === "favs") drawMarkers([]);
    return;
  }
  const filter = $("fav-filter").value.trim().toLowerCase();
  const items = Fav.items.filter((f) => !filter || `${f.name} ${f.note}`.toLowerCase().includes(filter));
  if (!detailCacheReady(items)) $("favs").innerHTML = '<p class="empty">讀取中…</p>';

  const center = centerLiteral();
  const places = await Promise.all(items.map(favDetail));
  const states = places.map((p) => (p ? openState(p) : undefined));
  // 依離目前地圖中心的距離排序，沒有位置的排最後
  const rows = items.map((f, i) => ({ f, p: places[i], open: states[i] }))
    .sort((a, b) => dist(a.p) - dist(b.p));
  function dist(p) { return p?.location ? distanceM(center, p.location.toJSON()) : Infinity; }

  $("favs").innerHTML = rows.length
    ? rows.map(({ f, p, open }) => placeCard(p || { id: f.id }, { open, fav: f, center })).join("")
    : '<p class="empty">沒有符合的店家。</p>';
  if (activeTab === "favs") drawMarkers(rows.map((r) => r.p).filter(Boolean));
}

const detailCacheReady = (items) => items.every((f) => detailCache.has(f.id));

/** 找到某家店的 Place 物件（搜尋結果或我的最愛快取） */
const findPlace = (id) => lastResults.find((p) => p.id === id) || detailCache.get(id);

// ---------- 停車場 ----------

const parkRadius = () => parseInt($("park-radius").value, 10) || 500;

/** 目前分頁的目的地（停車場、充電站分頁才有） */
const currentTarget = () => ({ parking: parking.target, charging: charging.target }[activeTab] || null);

/** 目的地標記（📍），只在停車場、充電站分頁顯示 */
function drawDest() {
  const target = currentTarget();
  if (!target) { if (destMarker) destMarker.map = null; return; }
  if (!destMarker) {
    const flag = document.createElement("div");
    flag.className = "dest-pin";
    flag.textContent = "📍";
    destMarker = new AdvancedMarkerElement({ content: flag, zIndex: 200 });
  }
  destMarker.position = target.location;
  destMarker.title = target.name;
  destMarker.map = map;
}

/** 店家自己提供的停車方式文字；沒有資料就回傳空字串 */
function storeParkingText(opts) {
  if (!opts) return "";
  const list = Object.entries(PARKING_OPTIONS).filter(([k]) => opts[k] === true).map(([, v]) => v);
  return list.join("、");
}

function renderParking() {
  const t = parking.target;
  if (!t) {
    $("park-target").innerHTML = "";
    $("parking").innerHTML = '<p class="empty">輸入要去的地點後按「找停車」，或在美食店家卡片按「🅿️ 停車資訊」。</p>';
  } else {
    const store = storeParkingText(parking.storeOptions);
    $("park-target").innerHTML = `
      <div class="park-target">
        <div><b>📍 ${esc(t.name)}</b>${t.address ? `<span class="muted"> ${esc(t.address)}</span>` : ""}</div>
        ${t.isStore ? `<div class="p-hours">店家提供：${store ? esc(store) : "Google 上沒有這家店的停車資料"}</div>` : ""}
      </div>`;
    const states = parking.lots.map(openState);
    $("parking").innerHTML = parking.lots.length
      ? parking.lots.map((p, i) => parkCard(p, { index: i, open: states[i] })).join("")
      : `<p class="empty">${fmtDist(parkRadius())} 內找不到停車場，試試放大範圍。</p>`;
  }
  if (activeTab === "parking") { drawMarkers(parking.lots); drawDest(); }
}

/** 找目的地附近的停車場（依距離由近到遠） */
async function searchParking() {
  const t = parking.target;
  if (!t) return;
  if (!Quota.take("parking")) { setStatus(QUOTA_MSG.parking); return; }
  const radius = parkRadius();
  setStatus("尋找附近停車場…");
  $("park-btn").disabled = true;
  map.setCenter(t.location);
  circle.setRadius(radius);
  map.fitBounds(circle.getBounds(), 0);
  try {
    const { places } = await Place.searchNearby({
      fields: PARK_FIELDS,
      locationRestriction: { center: t.location, radius },
      includedTypes: ["parking"],
      maxResultCount: 20,
      rankPreference: SearchNearbyRankPreference.DISTANCE,
      language: "zh-TW",
      region: "tw",
    });
    parking.lots = places.filter((p) => p.location && p.businessStatus !== "CLOSED_PERMANENTLY");
    renderParking();
    setStatus(parking.lots.length
      ? `找到 ${parking.lots.length} 個停車場（範圍 ${fmtDist(radius)}，最多 20 個；今天還能找 ${Quota.left("parking")} 次）`
      : "");
  } catch (err) {
    setStatus(`停車場搜尋失敗：${err.message}`);
  } finally {
    $("park-btn").disabled = false;
  }
}

/** 搜尋目的地（地名或地址），回傳 { id, name, address, location }；找不到或失敗回傳 null */
async function findDest(text) {
  if (!Quota.take("search")) { setStatus(QUOTA_MSG.search); return null; }
  setStatus(`尋找「${text}」…`);
  try {
    const { places } = await Place.searchByText({
      textQuery: text, fields: ["id", "displayName", "location", "formattedAddress"],
      maxResultCount: 1, language: "zh-TW", region: "tw", locationBias: centerLiteral(),
    });
    if (!places.length) { setStatus(`找不到「${text}」`); return null; }
    const p = places[0];
    return { id: p.id, name: p.displayName || text, address: p.formattedAddress, location: p.location.toJSON(), isStore: false };
  } catch (err) {
    setStatus(`地點搜尋失敗：${err.message}`);
    return null;
  }
}

/** 停車場分頁的「找停車」：先找到目的地，再找附近停車場 */
async function searchParkingDest(text) {
  const target = await findDest(text);
  if (!target) return;
  parking.target = target;
  parking.storeOptions = null;
  parking.lots = [];
  await searchParking();
}

/** 用目前地圖中心找停車場（不用先搜尋地點，省一次搜尋次數） */
function searchParkingHere() {
  parking.target = { id: null, name: "地圖中心", address: "", location: centerLiteral(), isStore: false };
  parking.storeOptions = null;
  parking.lots = [];
  searchParking();
}

/** 店家卡片的「停車資訊」：查店家自己的停車選項，並找附近停車場 */
async function showParkingFor(id) {
  const p = findPlace(id);
  if (!p?.location) { setStatus("這家店沒有位置資料，無法找停車場"); return; }
  parking.target = { id: p.id, name: p.displayName || Fav.get(id)?.name || "店家", address: p.formattedAddress, location: p.location.toJSON(), isStore: true };
  parking.storeOptions = null;
  parking.lots = [];
  $("park-input").value = parking.target.name;
  showTab("parking");
  // 店家自己的停車選項：另外查一次（GetPlaceRequest），不影響停車場搜尋
  if (Quota.take("detail")) {
    try {
      const d = new Place({ id: p.id });
      await d.fetchFields({ fields: ["parkingOptions"] });
      if (parking.target?.id === p.id) parking.storeOptions = d.parkingOptions || null;
    } catch { /* 查不到就顯示「沒有停車資料」 */ }
  }
  await searchParking();
}

// ---------- 充電站 ----------

const evRadius = () => parseInt($("ev-radius").value, 10) || 2000;

/** 充電位置總數（Google 沒有資料時回傳 0） */
function evCount(p) {
  const ev = p.evChargeOptions;
  if (!ev) return 0;
  return ev.connectorCount || (ev.connectorAggregations || []).reduce((s, a) => s + (a.count || 0), 0);
}

/** 各種充電槍的明細，例如「CCS2 × 4・最高 120 kW・可用 2」；篩選的種類排最前面並標示 */
function evPlugs(p) {
  const list = [...(p.evChargeOptions?.connectorAggregations || [])]
    .sort((a, b) => (b.type === charging.type) - (a.type === charging.type) || (b.maxChargeRateKw || 0) - (a.maxChargeRateKw || 0));
  return list.map((a) => {
    const parts = [`${esc(EV_TYPES[a.type] || a.type || "未知")} × ${a.count ?? "?"}`];
    if (a.maxChargeRateKw) parts.push(`最高 ${Math.round(a.maxChargeRateKw)} kW`);
    if (a.availableCount != null) parts.push(`可用 ${a.availableCount}`);
    if (a.outOfServiceCount) parts.push(`故障 ${a.outOfServiceCount}`);
    return `<li class="${a.type === charging.type ? "match" : ""}">${parts.join("・")}</li>`;
  }).join("");
}

/** 一個充電站的卡片 */
function evCard(p, { index, open }) {
  const name = p.displayName || "充電站";
  const metaParts = [fmtDist(distanceM(charging.target.location, p.location.toJSON()))];
  if (p.rating != null) metaParts.push(`<span class="star">★ ${p.rating.toFixed(1)}</span>（${(p.userRatingCount || 0).toLocaleString()}）`);
  const count = evCount(p);
  const openBadge = open === true ? '<span class="open">營業中</span>'
    : open === false ? '<span class="closed">休息中</span>' : "";
  const hours = todayHours(p);
  const plugs = evPlugs(p);
  return `
    <article class="place" data-id="${esc(p.id)}">
      <div class="p-head">
        <span class="rank ev">${index + 1}</span>
        <h3>${esc(name)}</h3>
      </div>
      <div class="p-meta">${metaParts.join("・")}</div>
      <div class="ev-count">${count ? `⚡ 共 ${count} 個充電位置` : "⚡ Google 上沒有充電位置資料"}</div>
      ${plugs ? `<ul class="ev-plugs">${plugs}</ul>` : ""}
      ${p.formattedAddress ? `<div class="p-hours">📍 ${esc(p.formattedAddress)}</div>` : ""}
      ${openBadge || hours ? `<div class="p-hours">${openBadge}${esc(hours)}</div>` : ""}
      <div class="p-links">
        <a class="gmap" href="${esc(navUrl(p))}" target="_blank" rel="noopener">導航 ›</a>
        <a class="gmap" href="${esc(mapsUrl(p.id, name, p.googleMapsURI))}" target="_blank" rel="noopener">查看費率與評論 ›</a>
      </div>
    </article>`;
}

function renderCharging() {
  const t = charging.target;
  if (!t) {
    $("ev-target").innerHTML = "";
    $("charging").innerHTML = '<p class="empty">輸入要去的地點後按「找充電站」，或用地圖中心找。</p>';
  } else {
    const typeName = charging.type ? EV_TYPES[charging.type] : "";
    $("ev-target").innerHTML = `
      <div class="park-target">
        <div><b>📍 ${esc(t.name)}</b>${t.address ? `<span class="muted"> ${esc(t.address)}</span>` : ""}</div>
        <div class="p-hours">充電槍：${typeName ? `只看 ${esc(typeName)}` : "不限種類"}</div>
      </div>`;
    const states = charging.stations.map(openState);
    $("charging").innerHTML = charging.stations.length
      ? charging.stations.map((p, i) => evCard(p, { index: i, open: states[i] })).join("")
      : `<p class="empty">${fmtDist(evRadius())} 內找不到${typeName ? `有 ${esc(typeName)} 的` : ""}充電站，試試放大範圍${typeName ? "或改成不限種類" : ""}。</p>`;
  }
  if (activeTab === "charging") { drawMarkers(charging.stations); drawDest(); }
}

/** 找目的地附近的充電站，可篩選充電槍種類；依距離由近到遠 */
async function searchCharging() {
  const t = charging.target;
  if (!t) return;
  if (!Quota.take("charging")) { setStatus(QUOTA_MSG.charging); return; }
  const radius = evRadius();
  charging.type = $("ev-type").value;
  setStatus("尋找附近充電站…");
  $("ev-btn").disabled = true;
  map.setCenter(t.location);
  circle.setRadius(radius);
  map.fitBounds(circle.getBounds(), 0);
  const request = {
    textQuery: "電動車充電站",
    includedType: "electric_vehicle_charging_station",
    useStrictTypeFiltering: true,
    locationRestriction: circleBounds(t.location, radius),
    fields: EV_FIELDS,
    maxResultCount: 20,
    language: "zh-TW",
    region: "tw",
  };
  // 篩選充電槍種類：由 Google 端過濾，只回傳有這種充電槍的充電站
  if (charging.type) request.evSearchOptions = { connectorTypes: [charging.type] };
  try {
    const { places } = await Place.searchByText(request);
    // 矩形範圍再用實際距離過濾成圓形，依距離排序
    const dist = (p) => distanceM(t.location, p.location.toJSON());
    charging.stations = places
      .filter((p) => p.location && p.businessStatus !== "CLOSED_PERMANENTLY" && dist(p) <= radius)
      .sort((a, b) => dist(a) - dist(b));
    renderCharging();
    setStatus(charging.stations.length
      ? `找到 ${charging.stations.length} 個充電站（範圍 ${fmtDist(radius)}，最多 20 個；今天還能找 ${Quota.left("charging")} 次）`
      : "");
  } catch (err) {
    setStatus(`充電站搜尋失敗：${err.message}`);
  } finally {
    $("ev-btn").disabled = false;
  }
}

/** 充電站分頁的「找充電站」：先找到目的地，再找附近充電站 */
async function searchChargingDest(text) {
  const target = await findDest(text);
  if (!target) return;
  charging.target = target;
  charging.stations = [];
  await searchCharging();
}

/** 用目前地圖中心找充電站（不用先搜尋地點，省一次搜尋次數） */
function searchChargingHere() {
  charging.target = { id: null, name: "地圖中心", address: "", location: centerLiteral(), isStore: false };
  charging.stations = [];
  $("ev-input").value = "";
  searchCharging();
}

// ---------- 互動 ----------

function showTab(name) {
  activeTab = name;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $("tab-results").hidden = name !== "results";
  $("tab-favs").hidden = name !== "favs";
  $("tab-parking").hidden = name !== "parking";
  $("tab-charging").hidden = name !== "charging";
  $("redo-btn").hidden = true;
  // 範圍圈：停車場、充電站分頁用各自的範圍，其他分頁用美食搜尋範圍
  circle.setRadius(name === "parking" ? parkRadius() : name === "charging" ? evRadius() : radiusM());
  drawDest();
  if (name === "favs") renderFavs();
  else if (name === "parking") renderParking();
  else if (name === "charging") renderCharging();
  else drawMarkers(lastResults);
}

async function toggleFav(id) {
  if (!Fav.loaded) { setStatus("我的最愛還沒讀取完成，請稍後再試"); return; }
  if (Fav.has(id)) {
    const name = Fav.get(id).name;
    if (activeTab === "favs" && !confirm(`把「${name}」移出我的最愛？`)) return;
    Fav.remove(id);
  } else {
    const place = findPlace(id);
    if (place) Fav.add(place);
  }
  updateFavCount();
  if (activeTab === "favs") renderFavs();
  else await renderResults();
}

function editNote(id) {
  const f = Fav.get(id);
  if (!f) return;
  const note = prompt(`「${f.name}」的備註（想點的菜、跟誰去…）`, f.note || "");
  if (note === null) return;
  Fav.setNote(id, note.trim());
  if (activeTab === "favs") renderFavs();
  else renderResults();
}

/** 卡片上的點擊：愛心、備註、展開評論、選取店家 */
function onCardClick(e) {
  const favBtn = e.target.closest("[data-fav]");
  if (favBtn) { toggleFav(favBtn.dataset.fav); return; }
  const noteBtn = e.target.closest("[data-note]");
  if (noteBtn) { editNote(noteBtn.dataset.note); return; }
  const parkBtn = e.target.closest("[data-park]");
  if (parkBtn) { showParkingFor(parkBtn.dataset.park); return; }
  if (e.target.closest("a")) return;
  const review = e.target.closest(".review");
  if (review) review.classList.toggle("clamp");
  const card = e.target.closest(".place");
  if (card) selectPlace(card.dataset.id, { pan: true });
}

function initControls() {
  $("chips").innerHTML = CHIPS.map((c) => `<button type="button" class="chip">${esc(c)}</button>`).join("");
  $("chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    $("keyword").value = chip.textContent;
    $("chips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
    searchFood();
  });
  $("keyword").addEventListener("input", () => {
    $("chips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c.textContent === $("keyword").value.trim()));
  });
  $("food-form").addEventListener("submit", (e) => { e.preventDefault(); $("keyword").blur(); searchFood(); });
  $("radius").addEventListener("change", fitCircle);
  $("area-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("area-input").value.trim();
    $("area-input").blur();
    if (text) searchArea(text);
  });
  $("gps-btn").addEventListener("click", () => locate());
  $("redo-btn").addEventListener("click", searchFood);
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("results").addEventListener("click", onCardClick);
  $("favs").addEventListener("click", onCardClick);
  $("fav-filter").addEventListener("input", renderFavs);
  $("parking").addEventListener("click", onCardClick);
  $("park-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("park-input").value.trim();
    $("park-input").blur();
    // 目的地沒變（例如只改範圍）就不重新搜尋地點，省一次搜尋次數
    if (parking.target && text === parking.target.name) searchParking();
    else if (text) searchParkingDest(text);
    else setStatus("請輸入要去的地點");
  });
  $("park-here").addEventListener("click", searchParkingHere);
  $("park-radius").addEventListener("change", () => {
    if (activeTab === "parking") { circle.setRadius(parkRadius()); map.fitBounds(circle.getBounds(), 0); }
  });

  // 充電站
  $("ev-type").innerHTML = '<option value="">不限種類</option>'
    + Object.entries(EV_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  $("ev-type").value = EV_TYPES[localStorage.getItem(EV_TYPE_KEY)] ? localStorage.getItem(EV_TYPE_KEY) : "";
  $("ev-type").addEventListener("change", () => localStorage.setItem(EV_TYPE_KEY, $("ev-type").value));
  $("charging").addEventListener("click", onCardClick);
  $("ev-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("ev-input").value.trim();
    $("ev-input").blur();
    // 目的地沒變（只改範圍或充電槍種類）就不重新搜尋地點；空白且已有目的地（例如地圖中心）也直接重找
    if (charging.target && (text === charging.target.name || (!text && !charging.target.id))) searchCharging();
    else if (text) searchChargingDest(text);
    else setStatus("請輸入要去的地點");
  });
  $("ev-here").addEventListener("click", searchChargingHere);
  $("ev-radius").addEventListener("change", () => {
    if (activeTab === "charging") { circle.setRadius(evRadius()); map.fitBounds(circle.getBounds(), 0); }
  });
}

// ---------- 啟動 ----------

function showGate(msg, { loginLink = true } = {}) {
  $("gate-msg").textContent = msg;
  $("gate-view").querySelector("a").hidden = !loginLink;
  $("gate-view").hidden = false;
}

async function main() {
  // 美食地圖只給登入後的本人使用（我的最愛也要用登入權杖存取雲端硬碟）
  if (!isDevMode() && !LedgerAuth.getToken()) { showGate("請先登入 Mark的工具箱，再進入地圖搜索。"); return; }
  if (!cfg.mapsApiKey) { showGate("尚未設定 Google 地圖金鑰（config.js 的 mapsApiKey）。", { loginLink: false }); return; }

  $("food-view").hidden = false;
  initControls();
  $("results").innerHTML = '<p class="empty">選一個類型，或輸入關鍵字後按「搜尋」。</p>';
  try {
    await initMap();
  } catch (err) {
    setStatus(err.message);
    return;
  }
  fitCircle();
  locate({ quiet: true });
  Fav.load()
    .then(updateFavCount)
    .catch((err) => setStatus(`讀取我的最愛失敗：${err.message}`));
}

main();
