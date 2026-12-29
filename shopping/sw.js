/* =========================================================================
 * sw.js — おかいものメモ Service Worker
 *  - アプリ一式を端末に置き、機内モードや電波の弱い店内でも必ず開けるようにする。
 *  - 公開するときは CACHE の番号を上げる。全部のファイルがそろったときだけ新しい版に
 *    切り替わる（途中で電波が切れても、古い版のまま動き続ける）。
 * ========================================================================= */
var CACHE = 'okaimono-v20';
var FONTS = 'okaimono-fonts-v1';      // 文字と地図の部品。アプリを更新しても取り直さない

// これがそろわないと動かないもの
var APP_SHELL = [
  './index.html',
  './style.css',
  './theme.js',
  './categories.js',
  './recipes.js',
  './app.js',
  './stores.js'
];
// なくても動くもの（失敗しても更新は続ける）
var EXTRAS = [
  './manifest.json',
  './favicon.svg',
  './favicon-16.png',
  './favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

function store(cache, url) {
  // HTTPキャッシュを避けて、必ず最新を取り込む
  return fetch(new Request(url, { cache: 'reload' })).then(function (res) {
    if (!res.ok) throw new Error(url + ' ' + res.status);
    return cache.put(url, res);
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(APP_SHELL.map(function (url) { return store(cache, url); }).concat(
        EXTRAS.map(function (url) { return store(cache, url).catch(function () {}); })
      ));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      // 同じサイトにある別のアプリのキャッシュには、さわらない
      return Promise.all(keys.filter(function (k) {
        return k.indexOf('okaimono-') === 0 && k !== CACHE && k !== FONTS;
      }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function fromFonts(event, refresh) {
  return caches.open(FONTS).then(function (cache) {
    return cache.match(event.request).then(function (hit) {
      if (hit && !refresh) return hit;
      var net = fetch(event.request).then(function (res) {
        if (res.status === 200) { var copy = res.clone(); event.waitUntil(cache.put(event.request, copy).catch(function () {})); }
        return res;
      });
      if (!hit) return net;
      event.waitUntil(net.catch(function () {}));
      return hit;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  if (url.origin === self.location.origin) {
    // 画面を開くときは、「?utm=…」などが付いたURLでも、いつも端末の index.html を出す
    var key = req.mode === 'navigate' ? './index.html' : req;
    event.respondWith(caches.open(CACHE).then(function (cache) {
      return cache.match(key, { ignoreSearch: true });
    }).then(function (hit) { return hit || fetch(req); }));
    return;
  }
  // 文字の設定は、あるものをすぐ使って裏で更新。文字の本体と地図の部品は変わらないので使い回す。
  if (url.hostname === 'fonts.googleapis.com') event.respondWith(fromFonts(event, true));
  else if (url.hostname === 'fonts.gstatic.com' || url.hostname === 'unpkg.com') event.respondWith(fromFonts(event, false));
  // それ以外（地図の画像・お店の検索）は、そのままネットへ
});
