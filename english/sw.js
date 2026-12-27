/* つたわる英語 — 電波がないときもアプリを開けるようにする係
   - ページ本体はいつも通信を優先（自動アップデートのじゃまをしない）。つながらないとき・遅すぎるときだけ、残しておいた前回の版を出す
   - このフォルダ（english/）の中だけを担当し、ほかのアプリのデータには触らない */
const CACHE = "tsutawaru-v1";
const PAGE = new URL("./", self.registration.scope).href;
const FILES = ["manifest.json", "favicon.svg", "favicon-32.png", "favicon-16.png", "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png"];
const WAIT = 4000;   // これより遅ければ、残してある版を先に出す

self.addEventListener("install", ev => {
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then(async c => {
    await c.add(new Request(PAGE, { cache: "no-cache" }));
    await Promise.all(FILES.map(f => c.add(new URL(f, PAGE).href).catch(() => {})));   // アイコンが欠けても本体は使えるように
  }));
});

self.addEventListener("activate", ev => {
  ev.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith("tsutawaru-") && n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function openPage(ev) {
  const cache = await caches.open(CACHE);
  const fromNet = (async () => {
    const res = await fetch(ev.request.url, { cache: "no-cache", credentials: "same-origin" });
    if (!res.ok || !/text\/html/.test(res.headers.get("content-type") || "")) return res;
    // Wi-Fi のログイン画面などを本体として残さないよう、このアプリのページだけを保存する
    const text = await res.clone().text();
    if (text.includes('id="appScript"')) await cache.put(PAGE, new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } }));
    return res.redirected ? new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } }) : res;
  })();
  ev.waitUntil(fromNet.catch(() => {}));
  const saved = await cache.match(PAGE);
  if (!saved) return fromNet;
  const slow = new Promise(ok => setTimeout(() => ok(null), WAIT));
  try { return (await Promise.race([fromNet, slow])) || saved; }
  catch (e) { return saved; }
}

self.addEventListener("fetch", ev => {
  const req = ev.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || !url.href.startsWith(PAGE)) return;
  const isPage = url.pathname === new URL(PAGE).pathname || url.pathname === new URL("index.html", PAGE).pathname;
  if (req.mode === "navigate") { if (isPage) ev.respondWith(openPage(ev)); return; }
  if (url.search || isPage) return;                 // 更新の確認（?_=...）はいつも通信する
  ev.respondWith(caches.match(req, { cacheName: CACHE }).then(hit => {
    const net = fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; });
    if (hit) { net.catch(() => {}); return hit; }
    return net;
  }));
});
