// 網站設定：Client ID 與地圖金鑰都會出現在網頁原始碼，不是密碼，可以放在 GitHub 上
// （地圖金鑰在 Google Cloud Console 限制只有 mark8727.github.io 能用、只能呼叫地圖與 Places API）
window.LEDGER_CONFIG = {
  // Google Cloud「網頁應用程式」類型的 OAuth 用戶端 ID
  clientId: "844636247624-sbdfrn7ecap45bk9h2qpb8scinisrh7k.apps.googleusercontent.com",
  // 美食地圖用的 Google 地圖 API 金鑰（Maps JavaScript API＋Places API (New)）
  mapsApiKey: "AIzaSyAI9R1-4BzPxH80m3Zxipq_Tz5mXQDRet8",
  // 地圖 ID（Advanced Markers 需要）；留空時用 Google 的 DEMO_MAP_ID
  mapsMapId: "",
};
