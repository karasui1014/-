/* =========================================================================
 * app.js — おかいものメモ（コアロジック）
 *  - リストCRUD ＋ localStorage 永続化（壊れたデータでも必ず起動する）
 *  - 予測入力（学習辞書 catalog）＋ サジェスト ＋「いつもの」
 *  - 売り場順の並び替え（categories.js）／予算・合計／買い忘れ・在庫
 *  - 献立（recipes.js）→ 材料をリストへ。家にある調味料・買い足し・次の買い物の管理
 *  - 料理写真・称号・シェア・バックアップ・ご褒美演出
 * 依存：categories.js（window.OKAIMONO_CATEGORIES）、recipes.js（window.OKAIMONO_RECIPES）
 * ========================================================================= */
/* クリックジャッキング対策（保険）。
 * GitHub Pages ではHTTPヘッダ(X-Frame-Options/CSP frame-ancestors)を付けられないため、
 * 別オリジンのiframeに埋め込まれていたらトップに復帰、無理なら表示を止める。 */
(function () {
  'use strict';
  try {
    if (window.top && window.self !== window.top) {
      window.top.location.replace(window.self.location.href);
    }
  } catch (e) {
    try { document.documentElement.style.display = 'none'; } catch (e2) {}
  }
})();

(function () {
  'use strict';

  var APP_START = Date.now();   // ローディング画面の最低表示時間の計測に使う
  var CAT = window.OKAIMONO_CATEGORIES;
  var R = window.OKAIMONO_RECIPES;
  var DAY = 86400000;
  var MAX_QTY = 99;

  /* ---------- localStorage キー ---------- */
  var KEYS = {
    items:     'okaimono.items',
    catalog:   'okaimono.catalog',
    staples:   'okaimono.staples',
    budget:    'okaimono.budget',
    settings:  'okaimono.settings',
    inventory: 'okaimono.inventory',
    recipes:   'okaimono.recipes',
    cooks:     'okaimono.cooks',     // 献立ごとの「作った回数」
    photos:    'okaimono.photos',    // 献立ごとの料理写真（dataURL）
    plans:     'okaimono.plans',     // これから作る献立
    pantry:    'okaimono.pantry',    // 「家にある」調味料など（献立から省く）
    favs:      'okaimono.favs'       // お気に入りの献立
  };
  var STORES_KEY = 'okaimono.stores';   // stores.js が持つ「保存したお店」（バックアップには含める）
  var UI_KEY = 'okaimono.ui';           // 最後に見ていたタブ（この端末だけの一時的なもの）

  // このアプリのURL（SNSシェアのフォールバック用）
  var APP_URL = location.href.split('#')[0].split('?')[0];

  /* =====================================================================
   * 読み込んだデータの検査
   *  - 端末の不調や手で直したバックアップなど、想定外の形でも「使える分だけ」にして必ず起動する。
   * ===================================================================== */
  function map() { return Object.create(null); }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function rows(v) { return Array.isArray(v) ? v.filter(isObj) : []; }
  function text(v, max) {
    if (typeof v === 'number') v = String(v);
    return typeof v === 'string' ? v.trim().slice(0, max || 60) : '';
  }
  function num(v, lo, hi, dflt) {
    v = (v === null || v === '' || typeof v === 'boolean') ? NaN : Number(v);
    return isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt;
  }
  function int(v, lo, hi, dflt) { v = num(v, lo, hi, dflt); return v === dflt ? v : Math.round(v); }
  function priceOf(v) { return v == null ? null : num(v, 0, 9999999, null); }
  function flags(v) {
    var out = map();
    if (isObj(v)) Object.keys(v).forEach(function (k) { if (v[k]) out[k] = true; });
    return out;
  }
  function ingredients(v) {
    var seen = map(), out = [];
    rows(v).forEach(function (it) {
      var n = text(it.name, 40);
      if (!n || seen[n]) return;
      seen[n] = true;
      out.push({ name: n, qty: int(it.qty, 1, MAX_QTY, 1), unit: text(it.unit, 10) });
    });
    return out;
  }
  function names(v) {
    var seen = map();
    return (Array.isArray(v) ? v : []).map(function (n) { return text(n, 40); })
      .filter(function (n) { return n && !seen[n] && (seen[n] = true); });
  }

  var CLEAN = {
    items: function (v) {
      var ids = map();
      return rows(v).map(function (it) {
        var name = text(it.name, 40);
        if (!name) return null;
        var id = text(it.id, 40);
        if (!id || ids[id]) id = uid();
        ids[id] = true;
        var o = {
          id: id, name: name, category: CAT.classify(name),
          qty: int(it.qty, 1, MAX_QTY, 1), unit: text(it.unit, 10),
          price: priceOf(it.price), prevPrice: priceOf(it.prevPrice),
          checked: it.checked === true, checkedAt: num(it.checkedAt, 0, Infinity, undefined),
          addedAt: num(it.addedAt, 0, Infinity, 0)
        };
        if (it.fromPlan === true) {
          o.fromPlan = true;
          o.need = int(it.need, 0, MAX_QTY, o.qty);
          o.own = int(it.own, 0, MAX_QTY, 0);
          o.extra = int(it.extra, 0, MAX_QTY, 0);
          o.adj = int(it.adj, -MAX_QTY, MAX_QTY, 0);
        }
        return o;
      }).filter(Boolean);
    },
    catalog: function (v) {
      var seen = map();
      return rows(v).map(function (c) {
        var name = text(c.name, 40);
        if (!name || seen[name]) return null;
        seen[name] = true;
        return {
          name: name, category: CAT.classify(name), count: int(c.count, 0, 1e6, 0),
          lastUsed: num(c.lastUsed, 0, Infinity, 0), defaultUnit: text(c.defaultUnit, 10), defaultPrice: priceOf(c.defaultPrice)
        };
      }).filter(Boolean);
    },
    staples: names,
    budget: function (v) { return { amount: isObj(v) ? int(v.amount, 0, 9999999, 0) : 0 }; },
    settings: function (v) {
      var s = isObj(v) ? v : {};
      ['sortByAisle', 'showBudget', 'showReminder'].forEach(function (k) { if (typeof s[k] !== 'boolean') s[k] = true; });
      s.servings = int(s.servings, 1, 20, 2);
      if (s.lastBackup !== undefined) s.lastBackup = num(s.lastBackup, 0, Infinity, 0);
      if (s.titleSeen !== undefined) s.titleSeen = int(s.titleSeen, 0, 9, 0);
      return s;
    },
    inventory: function (v) {
      var seen = map();
      return rows(v).map(function (i) {
        var name = text(i.name, 40);
        if (!name || seen[name]) return null;
        seen[name] = true;
        return {
          name: name, lastBought: num(i.lastBought, 0, Infinity, 0), intervalDays: int(i.intervalDays, 1, 365, 7),
          history: (Array.isArray(i.history) ? i.history : []).filter(function (t) { return typeof t === 'number' && isFinite(t); }).slice(-8),
          manual: i.manual === true
        };
      }).filter(Boolean);
    },
    recipes: function (v) {
      var ids = map();
      return rows(v).map(function (r) {
        var name = text(r.name, 40), items = ingredients(r.items);
        if (!name || !items.length) return null;
        var id = text(r.id, 40);
        if (!id || ids[id]) id = 'u' + uid();
        ids[id] = true;
        return { id: id, name: name, emoji: text(r.emoji, 8) || '🍽️', custom: true, items: items };
      }).filter(Boolean);
    },
    cooks: function (v) {
      var out = {};
      if (isObj(v)) Object.keys(v).forEach(function (k) {
        var n = isObj(v[k]) ? int(v[k].count, 0, 99999, 0) : 0;
        if (n > 0) out[k] = { count: n, last: num(v[k].last, 0, Infinity, 0) };
      });
      return out;
    },
    photos: function (v) {
      var out = {};
      if (isObj(v)) Object.keys(v).forEach(function (k) {
        if (typeof v[k] === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(v[k])) out[k] = v[k];
      });
      return out;
    },
    plans: function (v) {
      return rows(v).map(function (p) {
        var name = text(p.name, 40), items = ingredients(p.items);
        if (!name) return null;
        return {
          id: text(p.id, 40) || 'p' + uid(), rid: text(p.rid, 80), name: name, emoji: text(p.emoji, 8) || '🍽️',
          servings: int(p.servings, 1, 20, 2), base: int(p.base, 1, 20, 2), items: items,
          skip: flags(p.skip), got: flags(p.got), done: p.done === true, doneAt: num(p.doneAt, 0, Infinity, 0),
          legacy: !isObj(p.got)     // v2.2 以前の形（買った・外したの記録がない）
        };
      }).filter(Boolean);
    },
    pantry: names,
    favs: names
  };

  /* ---------- ストレージ ---------- */
  var savedJson = map();     // 最後に書いた内容。変わったキーだけを書く（タブを2つ開いていても巻き戻さない）
  var frozen = false;        // 復元の直後など、もう書いてはいけないとき
  var lastFullWarn = 0;

  function readRaw(key) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : undefined;
    } catch (e) { return undefined; }
  }
  function save(key, value) {
    if (frozen) return false;
    var json = JSON.stringify(value);
    if (savedJson[key] === json) return true;
    try {
      localStorage.setItem(key, json);
      savedJson[key] = json;
      return true;
    } catch (e) {
      // だまって消えるのがいちばん困るので、保存できなかったことは必ず伝える。
      if (Date.now() - lastFullWarn > 20000) {
        lastFullWarn = Date.now();
        setTimeout(function () {
          toast('⚠️ 端末の保存容量がいっぱいで、変更を保存できませんでした。写真を減らしてみてね', { ms: 6000 });
        }, 0);
      }
      return false;
    }
  }
  function persist() {
    Object.keys(KEYS).forEach(function (k) {
      if (k !== 'photos') save(KEYS[k], state[k]);   // 写真は大きいので別に保存する
    });
  }

  /* ---------- 状態 ---------- */
  var state = {};
  Object.keys(KEYS).forEach(function (k) { state[k] = CLEAN[k](readRaw(KEYS[k])); });

  // 称号の「演出済みレベル」。初回は今のレベルにそろえて、過去分の連続演出を防ぐ。
  if (state.settings.titleSeen === undefined) {
    state.settings.titleSeen = currentTitleIndex(distinctCookedCount());
  }
  // 初回起動だけ「いつもの」のおすすめを用意（消したら、もう勝手に戻さない）。
  if (!state.settings.seeded) {
    if (!state.staples.length && !state.items.length && !state.catalog.length) {
      state.staples = ['牛乳', 'たまご', '食パン', 'お米', 'トイレットペーパー', 'キャベツ'];
    }
    state.settings.seeded = true;
  }

  /* ---------- DOM ヘルパ ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  }
  function btn(cls, txt, fn, label) {
    var b = el('button', cls, txt);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function yen(n) { return '¥' + Number(n).toLocaleString('ja-JP'); }
  function clampQty(n) { return Math.max(1, Math.min(MAX_QTY, Math.round(n) || 1)); }
  function calmMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  // 日本語変換の確定の Enter を「決定」と取りちがえない
  function composing(e) { return e.isComposing || e.keyCode === 229; }

  /* =====================================================================
   * 予測学習（catalog）
   * ===================================================================== */
  function catalogEntry(name) {
    for (var i = 0; i < state.catalog.length; i++) {
      if (state.catalog[i].name === name) return state.catalog[i];
    }
    return null;
  }

  // 商品を追加したときに学習辞書を更新（頻度・最近使った日・単位/単価を記憶）。
  function learn(item) {
    var entry = catalogEntry(item.name);
    if (!entry) {
      entry = { name: item.name, category: item.category, count: 0, lastUsed: 0, defaultUnit: item.unit || '', defaultPrice: null };
      state.catalog.push(entry);
    }
    entry.count += 1;
    entry.lastUsed = Date.now();
    if (item.price != null) entry.defaultPrice = item.price;
  }

  function byUse(a, b) {
    return (b.count - a.count) || ((b.lastUsed || 0) - (a.lastUsed || 0));
  }

  // はじめて使う人でも候補が出るよう、よくある品名も持っておく。
  var COMMON = (function () {
    var seen = map(), out = [];
    ('牛乳 たまご 食パン バナナ りんご みかん いちご ヨーグルト チーズ バター マヨネーズ ケチャップ 納豆 豆腐 キャベツ レタス トマト きゅうり にんじん 玉ねぎ じゃがいも ' +
     'お茶 コーヒー ビール アイス チョコレート ポテトチップス ハム ベーコン ウインナー 冷凍うどん 冷凍餃子 カップ麺 ' +
     'トイレットペーパー ティッシュ 洗剤 柔軟剤 シャンプー ハンドソープ 歯磨き粉 ゴミ袋 ラップ アルミホイル キッチンペーパー スポンジ 電池').split(' ')
      .concat(R.list.concat(R.zubora).reduce(function (a, r) { return a.concat(r.items.map(function (i) { return i.name; })); }, []))
      .forEach(function (n) { if (!seen[n]) { seen[n] = true; out.push(n); } });
    return out;
  })();

  // 「しょうゆ」と「醤油」のような書き方の違いを、献立で使っている名前にそろえる。
  var STD = map();
  COMMON.forEach(function (n) { var k = R.key(n); if (!STD[k]) STD[k] = n; });
  function std(name) { return STD[R.key(name)] || name; }

  migratePlans();
  persist();

  // 入力文字列に対するサジェスト候補（よく買う順 → よくある品名）。
  function suggestFor(query) {
    var inList = map(), out = [], seen = map();
    state.items.forEach(function (it) { if (!it.checked) inList[it.name] = true; });
    function hit(name) { return !query || R.match(name, query) !== -1; }
    state.catalog.slice().sort(byUse).forEach(function (c) {
      if (inList[c.name] || seen[c.name] || !hit(c.name)) return;
      seen[c.name] = true; out.push(c);
    });
    if (query) {
      COMMON.map(function (n) { return { n: n, at: R.match(n, query) }; })
        .filter(function (x) { return x.at !== -1 && !inList[x.n] && !seen[x.n] && x.n !== query; })
        .sort(function (a, b) { return (a.at > 0) - (b.at > 0) || a.n.length - b.n.length; })
        .forEach(function (x) { out.push({ name: x.n, category: CAT.classify(x.n), count: 0, defaultPrice: null }); });
    }
    return out.slice(0, 8);
  }

  /* =====================================================================
   * アイテム操作
   * ===================================================================== */
  function findItem(id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return state.items[i];
    return null;
  }
  // まだ買っていない同じ品（たまねぎ／玉ねぎ のような書き方の違いも同じとみなす）。
  function findOpen(name) {
    var near = null;
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      if (it.checked) continue;
      if (it.name === name) return it;
      if (!near && R.sameName(it.name, name)) near = it;
    }
    return near;
  }
  function makeItem(name, qty) {
    var entry = catalogEntry(name);
    var price = entry ? entry.defaultPrice : null;
    return {
      id: uid(), name: name, category: CAT.classify(name), qty: clampQty(qty), unit: (entry && entry.defaultUnit) || '',
      price: price, prevPrice: price,     // 前回の値段は、今回の値段と比べるために残す
      checked: false, addedAt: Date.now()
    };
  }

  // 保存・描画なしの追加。もう入っていれば数を足す。
  function putItem(name, qty) {
    var it = findOpen(name), merged = !!it;
    if (it) {
      if (it.fromPlan) it.extra = Math.min(MAX_QTY, (it.extra || 0) + qty);
      it.qty = it.fromPlan ? planQty(it) : clampQty(it.qty + qty);
    } else {
      it = makeItem(name, qty);
      state.items.push(it);
    }
    learn(it);
    return { item: it, merged: merged };
  }
  function addItem(name, qty) {
    name = text(name, 40);
    if (!name) return null;
    var res = putItem(name, clampQty(qty || 1));
    persist();
    render();
    flashCard(res.item.id);
    if (res.merged) toast('「' + res.item.name + '」はもうあるので、×' + res.item.qty + ' にしたよ');
    return res.item;
  }

  // 「にんじん、玉ねぎ×2」「牛乳 2本」や、家族から届いたリスト（・で始まる行）を品物に分ける。
  var COUNTER = '(?:個|本|袋|パック|枚|缶|箱|玉|束|丁|房|切れ|つ|点|セット)';
  function parseList(str) {
    var lines = String(str || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    var bullets = lines.filter(function (l) { return /^[・●○□☐▢•\-*]/.test(l); });
    if (bullets.length) lines = bullets;
    else if (lines.length > 1) lines = lines.filter(function (l) { return !/^(🧺|🍳|✅)/.test(l); });
    var out = [];
    lines.forEach(function (line) {
      line.replace(/^[・●○□☐▢•\-*]\s*/, '').split(/[、,，]/).forEach(function (part) {
        var name = part.trim(), qty = 0;
        var half = name.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
        var m = half.match(/^(.*?\S)\s*[×xX✕]\s*(\d{1,2})$/) || half.match(new RegExp('^(.*?[^\\d\\s.])\\s*(\\d{1,2})' + COUNTER + '$'));
        if (m) { name = m[1].trim(); qty = parseInt(m[2], 10); }
        name = text(name, 40);
        if (name) out.push({ name: name, qty: qty });
      });
    });
    return out;
  }
  // 入力欄からの追加。複数なら、まとめて入れて「元に戻す」も出す。
  function addText(str, qty) {
    var list = parseList(str);
    if (!list.length) return false;
    if (list.length === 1) { addItem(list[0].name, list[0].qty || qty || 1); return true; }
    withUndo(list.length + '品をリストに入れたよ', function () {
      list.forEach(function (x) { putItem(x.name, clampQty(x.qty || 1)); });
    });
    return true;
  }

  function toggleChecked(id) {
    var it = findItem(id);
    if (!it) return;
    it.checked = !it.checked;
    if (it.checked) {
      it.checkedAt = Date.now();
      // 対応端末では、カゴに入れた手応えを小さな振動で返す（Android等）。
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
      recordPurchase(it.name, it.checkedAt);   // 在庫・購入周期を学習
      if (!isAllComplete()) reward();   // 全部完了する瞬間はコンプリート演出にまとめる
    } else {
      forgetPurchase(it.name, it.checkedAt);   // 押しまちがいは、買った記録にも残さない
      state.items = mergeSame(state.items);    // 同じ品をもう書いていたら、1行にまとめる
    }
    persist();
    render();
  }

  // リストの全品が完了済みか（1品以上あって、全部チェック済み）。
  function isAllComplete() {
    return state.items.length > 0 && state.items.every(function (i) { return i.checked; });
  }

  function changeQty(id, delta) {
    var it = findItem(id);
    if (!it) return;
    var next = clampQty(it.qty + delta);
    // 献立の材料は「手で足した/減らした分」を覚えて、献立や人数が変わっても保つ。
    if (it.fromPlan) it.adj = (it.adj || 0) + (next - it.qty);
    it.qty = next;
    persist();
    render();
  }

  // 値段は画面を作り直さずに反映する（入力の直後に別のボタンを押しても、その1回が効くように）。
  function setPrice(it, value) {
    it.price = value === '' ? null : priceOf(value);
    var entry = catalogEntry(it.name);
    if (entry && it.price != null) entry.defaultPrice = it.price;
    save(KEYS.items, state.items);
    save(KEYS.catalog, state.catalog);
    updateBudget();
  }

  /* ---------- 元に戻す ---------- */
  // op を実行し、「元に戻す」つきで知らせる。戻すときは、その間に増えた品・付けたチェックを消さない。
  function withUndo(msg, op) {
    var before = clone({ items: state.items, plans: state.plans, pantry: state.pantry });
    op();
    persist();
    render();
    var after = map(), afterPlans = map();
    state.items.forEach(function (i) { after[i.id] = true; });
    state.plans.forEach(function (p) { afterPlans[p.id] = true; });
    toast(msg, {
      undo: function () {
        var now = map(), had = map(), hadPlan = map();
        state.items.forEach(function (i) { now[i.id] = i; });
        var items = before.items.filter(function (b) {
          had[b.id] = true;
          return now[b.id] || !after[b.id];     // 操作のあとで本人が消したものは戻さない
        });
        items.forEach(function (b) {
          var n = now[b.id];
          if (n) { b.checked = n.checked; b.checkedAt = n.checkedAt; b.price = n.price; }
        });
        state.items.forEach(function (i) { if (!had[i.id] && !after[i.id]) items.push(i); });
        before.plans.forEach(function (p) { hadPlan[p.id] = true; });
        state.plans = CLEAN.plans(before.plans).concat(state.plans.filter(function (p) { return !hadPlan[p.id] && !afterPlans[p.id]; }));
        state.items = mergeSame(items);
        state.pantry = before.pantry;
        syncPlanItems();
        persist();
        render();
      }
    });
  }
  // 同じ品（書き方の違いもふくむ）の未購入が2行になったら、1行にまとめる。
  function mergeSame(items) {
    var open = map();
    return items.filter(function (it) {
      if (it.checked) return true;
      var key = R.key(it.name), first = open[key];
      if (!first) { open[key] = it; return true; }
      if (first.fromPlan) { first.extra = (first.extra || 0) + (it.fromPlan ? 0 : it.qty); first.qty = planQty(first); }
      else if (it.fromPlan) { it.extra = (it.extra || 0) + first.qty; Object.keys(it).forEach(function (k) { if (k !== 'id') first[k] = it[k]; }); first.qty = planQty(first); }
      else first.qty = clampQty(first.qty + it.qty);
      return false;
    });
  }

  function removeItem(id) {
    var it = findItem(id);
    if (!it) return;
    var pantry = it.fromPlan && !it.checked && R.isPantry(it.name);
    withUndo(pantry ? '「' + it.name + '」は家にあるんだね。次の献立でも省くよ' : '「' + it.name + '」を消したよ', function () {
      state.items = state.items.filter(function (x) { return x !== it; });
      if (!it.fromPlan) return;
      if (pantry) setPantry(it.name, true);
      activePlans().forEach(function (p) {
        if (!pantry && hasIngredient(p, it.name)) (it.checked ? p.got : p.skip)[it.name] = true;
      });
    });
  }

  // カゴに入れた品を片付ける。献立には「もう買った」と記録し、そろった献立は「これから作る」へ移す。
  function clearChecked() {
    var got = map();
    state.items.forEach(function (it) { if (it.checked) got[it.name] = true; });
    state.items = state.items.filter(function (it) { return !it.checked; });
    var waiting = map();
    state.items.forEach(function (it) { if (it.fromPlan) waiting[it.name] = true; });
    activePlans().forEach(function (p) {
      var left = false;
      p.items.forEach(function (ing) {
        if (got[ing.name] && !waiting[ing.name]) p.got[ing.name] = true;
        if (waiting[ing.name] && !p.skip[ing.name] && !p.got[ing.name] && !inPantry(ing.name)) left = true;
      });
      if (!left) { p.done = true; p.doneAt = Date.now(); }
    });
    syncPlanItems();
  }

  /* =====================================================================
   * 作る献立 → 必要な材料
   *  - 献立の材料は1つにまとめる。醤油・お米のような「1つあれば足りるもの」は品数や人数で増やさない。
   *  - 数量 = max(手で入れた分 own, 献立で要る分 need) + あとから足した分 extra + −/＋ の調整 adj
   *  - skip=この献立では買わない / got=もう買った / pantry=家にある（どの献立でも省く）
   * ===================================================================== */
  function recipeKey(r) { return r.id || ('n:' + r.name); }
  function activePlans() { return state.plans.filter(function (p) { return !p.done; }); }
  function donePlans() { return state.plans.filter(function (p) { return p.done; }); }
  function hasIngredient(p, name) { return p.items.some(function (i) { return i.name === name; }); }
  function planOf(r) {
    var key = recipeKey(r);
    for (var i = 0; i < state.plans.length; i++) if (state.plans[i].rid === key) return state.plans[i];
    return null;
  }
  function activePlan(r) { var p = planOf(r); return p && !p.done ? p : null; }

  function inPantry(name) { return state.pantry.indexOf(name) !== -1; }
  function setPantry(name, on) {
    var has = inPantry(name);
    if (on && !has) state.pantry.push(name);
    if (!on && has) state.pantry = state.pantry.filter(function (n) { return n !== name; });
  }

  // 献立1つ分の「買う量」。大きな野菜は使う割合で数える。
  function amount(ing, servings, base) {
    if (R.isBulk(ing.name)) return 1;
    return ing.qty * (servings / (base || 2)) * R.portion(ing.name);
  }
  function planNeeds() {
    var need = map();
    activePlans().forEach(function (p) {
      p.items.forEach(function (ing) {
        var n = ing.name;
        if (p.skip[n] || p.got[n] || inPantry(n)) return;
        var e = need[n] || (need[n] = { qty: 0, unit: ing.unit });
        e.qty = R.isBulk(n) ? 1 : e.qty + amount(ing, p.servings, p.base);
      });
    });
    Object.keys(need).forEach(function (n) { need[n].qty = clampQty(Math.ceil(need[n].qty - 0.01)); });
    return need;
  }
  function planQty(it) {
    return clampQty(Math.max(it.own || 0, it.need || 0) + (it.extra || 0) + (it.adj || 0));
  }

  // リストの「献立の材料」を、いまの献立に合わせて直す（チェック・値段・手での調整は保つ）。
  function syncPlanItems() {
    var need = planNeeds(), linked = map(), best = map();
    // 材料ごとに、対応する行を1つ決める。献立の行 → 自分で書いた行 → もうカゴにある行 の順。
    // （「しょうゆ」と書いてあれば「醤油」の行として使い、2行に分けない）
    function rank(it) { return (it.fromPlan ? 2 : 0) + (it.checked ? 0 : 1); }
    state.items.forEach(function (it) {
      var name = need[it.name] ? it.name : std(it.name);
      if (need[name] && (!best[name] || rank(it) > rank(best[name]))) best[name] = it;
    });
    Object.keys(best).forEach(function (name) {
      var it = best[name];
      if (it.name !== name) { it.name = name; it.category = CAT.classify(name); }
    });
    state.items = state.items.filter(function (it) {
      var n = need[it.name];
      if (n && best[it.name] === it) {
        if (!it.fromPlan) { it.fromPlan = true; it.own = it.qty; it.need = it.checked ? it.qty : 0; it.extra = 0; it.adj = 0; }
        // もうカゴに入れた品でも、必要な数が増えたら「まだ買うもの」に戻す
        if (it.checked && n.qty > it.need && !R.isBulk(it.name)) it.checked = false;
        it.need = n.qty;
        it.qty = planQty(it);
        linked[it.name] = true;
        return true;
      }
      if (!it.fromPlan) return true;
      // 献立では要らなくなった。自分で入れた分と、もうカゴに入れた物は残す。
      var mine = (it.own || 0) + (it.extra || 0);
      delete it.fromPlan; delete it.need; delete it.own; delete it.extra; delete it.adj;
      if (it.checked) return true;
      it.qty = clampQty(mine);
      return mine > 0;
    });
    Object.keys(need).forEach(function (name) {
      if (linked[name]) return;
      var it = makeItem(name, need[name].qty);
      it.fromPlan = true; it.need = need[name].qty; it.own = 0; it.extra = 0; it.adj = 0;
      state.items.push(it);
    });
    state.items = mergeSame(state.items);
  }
  // 自分の献立の「しょうゆ」も、ほかの献立の「醤油」と同じ材料として数える。
  function stdItems(r) {
    return ingredients(r.items.map(function (i) { return { name: std(i.name), qty: i.qty, unit: i.unit }; }));
  }

  function addPlan(r, servings, skip) {
    var p = planOf(r);
    if (!p) { p = { id: 'p' + uid() }; state.plans.push(p); }
    p.rid = recipeKey(r); p.name = r.name; p.emoji = r.emoji || '🍽️';
    p.servings = int(servings, 1, 20, 2); p.base = r.base || 2;
    p.items = stdItems(r);
    p.skip = skip || map(); p.got = map(); p.done = false; p.doneAt = 0;
    syncPlanItems();
    persist();
    render();
  }
  function removePlan(id, msg) {
    withUndo(msg, function () {
      state.plans = state.plans.filter(function (p) { return p.id !== id; });
      syncPlanItems();
    });
  }
  function setPlanServings(p, n) {
    p.servings = int(n, 1, 20, 2);
    syncPlanItems();
    persist();
    render();
  }

  // v2.2 以前の献立には「買った・外した」の記録がない。いまリストに無い材料は、もう済んだものとして扱う
  // （次に献立を足したとき、買いおわった材料が全部もどってくるのを防ぐ）。
  function migratePlans() {
    var changed = false, now = Date.now(), inList = map();
    state.items.forEach(function (it) { inList[it.name] = true; });
    state.plans.forEach(function (p) {
      if (!p.rid) {
        var r = searchPool().filter(function (x) { return x.name === p.name; })[0];
        p.rid = r ? recipeKey(r) : 'g:' + p.name;
      }
      if (p.legacy) {
        changed = true;
        p.items.forEach(function (i) { if (!inList[i.name]) p.got[i.name] = true; });
        if (p.items.every(function (i) { return p.got[i.name]; })) { p.done = true; p.doneAt = now; }
      }
      delete p.legacy;
      p.items.forEach(function (i) {
        var n = std(i.name);
        if (n === i.name || hasIngredient(p, n)) return;
        [p.skip, p.got].forEach(function (m) { if (m[i.name]) { m[n] = true; delete m[i.name]; } });
        i.name = n;
        changed = true;
      });
    });
    // 買い物ずみの献立は2週間でおかたづけ
    state.plans = state.plans.filter(function (p) { return !p.done || now - p.doneAt < 14 * DAY; });
    if (changed) syncPlanItems();
  }

  /* ---------- 作る献立の表示（リストのいちばん上） ---------- */
  var planArea = $('#planArea');
  var homeOpen = false;    // 「家にある」の一覧を開いているか
  function stepper(value, unit, onChange, label) {
    var box = el('div', 'stepper');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    var out = el('span', 'stepper-num');
    var minus = btn('stepper-btn', '−', function () { set(value - 1); }, label + 'を減らす');
    var plus = btn('stepper-btn', '＋', function () { set(value + 1); }, label + 'を増やす');
    function draw() { out.textContent = value + unit; minus.disabled = value <= 1; plus.disabled = value >= 20; }
    function set(v) { value = Math.max(1, Math.min(20, v)); draw(); onChange(value); }
    out.setAttribute('aria-live', 'polite');
    box.appendChild(minus); box.appendChild(out); box.appendChild(plus);
    draw();
    return box;
  }

  function renderPlan() {
    var act = activePlans(), done = donePlans();
    var keep = keepFocus(planArea);
    planArea.textContent = '';
    planArea.hidden = !state.plans.length;
    if (planArea.hidden) return;

    if (act.length) {
      var head = el('div', 'plan-head');
      head.appendChild(el('h2', null, '🍳 作る献立'));
      var seasonings = state.items.filter(function (it) { return it.fromPlan && !it.checked && !it.own && !it.extra && R.isPantry(it.name); });
      if (seasonings.length >= 2) {
        head.appendChild(btn('mini-btn', '🧂 調味料は家にある', function () {
          withUndo('🧂 ' + seasonings.length + '品を「家にある」にしたよ', function () {
            seasonings.forEach(function (it) { setPantry(it.name, true); });
            syncPlanItems();
          });
        }));
      }
      planArea.appendChild(head);
    }
    act.forEach(function (p) {
      var row = el('div', 'plan-row');
      var open = btn('plan-open', null, function () { openRecipe(recipeOfPlan(p)); }, p.name + 'の作り方と材料');
      open.appendChild(el('span', 'plan-emoji', p.emoji));
      open.appendChild(el('span', 'plan-name', p.name));
      row.appendChild(open);
      var st = stepper(p.servings, '人前', function (v) { setPlanServings(p, v); }, p.name + 'の人数');
      st.querySelectorAll('button').forEach(function (b, i) { b.dataset.fk = p.id + i; });
      row.appendChild(st);
      row.appendChild(btn('icon-btn', '✕', function () { removePlan(p.id, '「' + p.name + '」を献立から外したよ'); }, p.name + 'を献立から外す'));
      planArea.appendChild(row);
    });

    // 買わないことにした材料。タップでリストに戻せる。
    var off = map();
    act.forEach(function (p) {
      p.items.forEach(function (i) { if (!p.got[i.name] && (p.skip[i.name] || inPantry(i.name))) off[i.name] = true; });
    });
    var offNames = Object.keys(off);
    if (offNames.length) {
      var home = el('div', 'plan-home'), folded = offNames.length > 2 && !homeOpen;
      if (offNames.length > 2) {      // 多いときは畳んで、買うものを上に出す
        var fold = btn('plan-home-fold', '🏠 家にある・買わない ' + offNames.length + '品 ' + (folded ? '▾' : '▴'), function () {
          homeOpen = !homeOpen; renderPlan();
        });
        fold.setAttribute('aria-expanded', folded ? 'false' : 'true');
        fold.dataset.fk = 'home';
        home.appendChild(fold);
      } else home.appendChild(el('span', 'plan-home-label', '🏠 家にある・買わない'));
      if (!folded) offNames.forEach(function (n) {
        home.appendChild(btn('home-chip', n + ' ＋', function () {
          setPantry(n, false);
          activePlans().forEach(function (p) { delete p.skip[n]; });
          syncPlanItems(); persist(); render();
          toast('「' + n + '」をリストに戻したよ');
        }, n + 'をリストに戻す'));
      });
      planArea.appendChild(home);
    }

    if (done.length) {
      planArea.appendChild(el('h2', 'plan-done-head', '👩‍🍳 材料がそろった献立（これから作る）'));
      done.forEach(function (p) {
        var row = el('div', 'plan-row is-done');
        var open = btn('plan-open', null, function () { openRecipe(recipeOfPlan(p)); }, p.name + 'の作り方を見る');
        open.appendChild(el('span', 'plan-emoji', p.emoji));
        open.appendChild(el('span', 'plan-name', p.name));
        open.appendChild(el('span', 'plan-how', '作り方 ›'));
        row.appendChild(open);
        row.appendChild(btn('icon-btn', '✕', function () { removePlan(p.id, '「' + p.name + '」をおかたづけしたよ'); }, p.name + 'を片付ける'));
        planArea.appendChild(row);
      });
    }
    keep();
  }
  // 献立の行から、元のレシピ（消えていたら献立に控えた材料）を取り出す。
  function recipeOfPlan(p) {
    return searchPool().filter(function (r) { return recipeKey(r) === p.rid; })[0] ||
      { id: p.rid, name: p.name, emoji: p.emoji, items: p.items, base: p.base, inferred: true };
  }

  /* =====================================================================
   * レンダリング
   *  - render()    ：リストまわり（よく呼ばれるので軽く）
   *  - renderMenu()：献立の一覧（検索・お気に入り・写真などが変わったときだけ）
   *  - 見えていないタブは、開いたときに描く
   * ===================================================================== */
  var listArea = $('#listArea');
  var emptyState = $('#emptyState');
  var completeBanner = $('#completeBanner');
  var listSummary = $('#listSummary');
  var nextTripBtn = $('#nextTripBtn');
  var wasComplete = isAllComplete();   // 起動時にすでに完了済みなら演出はスキップ
  var currentTab = '';
  var stale = map();

  function onTab(tab, fn) { if (currentTab === tab) fn(); else stale[tab] = true; }
  function render() {
    onTab('list', renderListTab);
    onTab('staples', renderStaples);
    onTab('settings', renderSettings);
    renderTabBadge();
    markPlanned();
  }
  function renderListTab() {
    renderPlan();
    renderDue();
    renderList();
    updateBudget();
  }
  function renderSettings() { renderInventory(); renderPantry(); }

  // 描き直しても、キーボードやスイッチ操作の位置（フォーカス）を失わない。
  function keepFocus(root) {
    var a = document.activeElement, key = a && root.contains(a) && a.dataset ? a.dataset.fk : null;
    return function () {
      if (!key) return;
      var again = root.querySelector('[data-fk="' + key + '"]');
      if (again) again.focus({ preventScroll: true });
    };
  }

  function renderList() {
    var complete = isAllComplete();
    completeBanner.hidden = !complete;
    if (complete && !wasComplete) celebrateComplete();
    wasComplete = complete;

    var keep = keepFocus(listArea);
    listArea.textContent = '';
    emptyState.hidden = state.items.length > 0;
    listSummary.hidden = !state.items.length;
    if (!state.items.length) return;

    var open = state.items.filter(function (i) { return !i.checked; });
    var done = state.items.filter(function (i) { return i.checked; });
    $('#leftText').textContent = open.length ? 'のこり ' + open.length + '点' : '全部カゴに入れたよ';
    $('#leftSub').textContent = open.length && done.length ? '全' + state.items.length + '点' : '';

    // どの献立に使う品か（🍛 など）を、名前の横に小さく出す
    var uses = map();
    activePlans().forEach(function (p) {
      p.items.forEach(function (i) { (uses[i.name] = uses[i.name] || []).push(p); });
    });

    if (state.settings.sortByAisle) {
      var groups = map();
      open.forEach(function (it) { (groups[it.category] = groups[it.category] || []).push(it); });
      CAT.list.slice().sort(function (a, b) { return a.order - b.order; }).forEach(function (cat) {
        if (groups[cat.key]) listArea.appendChild(group(cat.emoji, cat.label, groups[cat.key], uses));
      });
    } else {
      open.forEach(function (it) { listArea.appendChild(itemCard(it, uses[it.name], true)); });
    }
    if (done.length) listArea.appendChild(group('🛒', 'カゴに入れた', done, uses));
    keep();
  }

  function group(emoji, label, items, uses) {
    var wrap = el('section', 'aisle');
    var head = el('h2', 'aisle-head');
    head.appendChild(el('span', 'aisle-emoji', emoji));
    head.appendChild(el('span', null, label));
    head.appendChild(el('span', 'aisle-count', items.length + '点'));
    wrap.appendChild(head);
    items.forEach(function (it) { wrap.appendChild(itemCard(it, uses[it.name], false)); });
    return wrap;
  }

  function itemCard(it, usedBy, showCat) {
    var card = el('div', 'item-card' + (it.checked ? ' is-checked' : ''));
    card.dataset.id = it.id;

    var check = btn('check-btn', '✓', function () { toggleChecked(it.id); }, it.name + 'をカゴに入れる');
    check.setAttribute('aria-pressed', it.checked ? 'true' : 'false');
    check.dataset.fk = it.id + 'c';
    card.appendChild(check);

    // 名前のどこをタップしてもチェックできる（買い物中は片手なので、的を大きく）
    var body = el('div', 'item-body');
    var name = el('div', 'item-name', it.name);
    if (usedBy && !it.checked) {
      var tag = el('span', 'item-for', usedBy.map(function (p) { return p.emoji; }).slice(0, 4).join(''));
      tag.title = usedBy.map(function (p) { return p.name; }).join('、') + ' の材料';
      name.appendChild(tag);
    }
    body.appendChild(name);
    body.addEventListener('click', function (e) { if (!e.target.closest('input')) toggleChecked(it.id); });

    var meta = el('div', 'item-meta');
    if (showCat) {
      var cat = CAT.getCategory(it.category);
      meta.appendChild(el('span', null, cat.emoji + ' ' + cat.label));
    }
    if (state.settings.showBudget && !it.checked) {
      var wrap = el('label', 'item-price');
      wrap.appendChild(el('span', null, '¥'));
      var input = el('input', 'item-price-input');
      input.type = 'number'; input.inputMode = 'numeric'; input.min = '0'; input.placeholder = '単価';
      input.setAttribute('aria-label', it.name + 'の単価');
      input.setAttribute('enterkeyhint', 'done');
      input.dataset.fk = it.id + 'p';
      if (it.price != null) input.value = it.price;
      wrap.appendChild(input);
      meta.appendChild(wrap);
      var prev = el('span', 'item-prev-price');
      var drawPrev = function () {
        if (it.prevPrice == null) return;
        var diff = it.price == null ? 0 : it.price - it.prevPrice;
        prev.textContent = '前回' + yen(it.prevPrice) + (diff > 0 ? ' ↑' : diff < 0 ? ' ↓' : '');
        prev.className = 'item-prev-price' + (diff > 0 ? ' is-up' : diff < 0 ? ' is-down' : '');
      };
      drawPrev();
      meta.appendChild(prev);
      input.addEventListener('input', function () { setPrice(it, input.value); drawPrev(); });
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !composing(e)) input.blur(); });
    }
    if (meta.childNodes.length) body.appendChild(meta);
    card.appendChild(body);

    if (it.checked) {
      if (it.qty > 1) card.appendChild(el('span', 'qty-done', '×' + it.qty));
    } else {
      var q = el('div', 'qty-group');
      var minus = btn('qty-btn', '−', function () { changeQty(it.id, -1); }, it.name + 'の数を減らす');
      var plus = btn('qty-btn', '＋', function () { changeQty(it.id, 1); }, it.name + 'の数を増やす');
      minus.disabled = it.qty <= 1;
      minus.dataset.fk = it.id + 'm'; plus.dataset.fk = it.id + 'a';
      q.appendChild(minus); q.appendChild(el('span', 'qty-num', String(it.qty))); q.appendChild(plus);
      card.appendChild(q);
    }
    card.appendChild(btn('icon-btn', '🗑', function () { removeItem(it.id); }, it.name + 'を削除'));
    return card;
  }

  function flashCard(id) {
    if (calmMotion()) return;
    requestAnimationFrame(function () {
      var card = listArea.querySelector('.item-card[data-id="' + id + '"]');
      if (!card || !card.animate) return;
      card.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }, { transform: 'scale(1)' }],
        { duration: 280, easing: 'ease' }
      );
    });
  }

  // リストタブに「のこり何点」のバッジを出す（献立を選んでいる間も、入ったことが分かる）。
  var tabBadge = $('#tabBadge');
  function renderTabBadge() {
    var n = state.items.filter(function (i) { return !i.checked; }).length;
    tabBadge.hidden = !n;
    tabBadge.textContent = n > 99 ? '99+' : n;
  }

  /* =====================================================================
   * 予算・合計
   * ===================================================================== */
  function calcTotal() {
    return state.items.reduce(function (sum, it) { return sum + (it.price || 0) * it.qty; }, 0);
  }
  function updateBudget() {
    var show = state.settings.showBudget, total = calcTotal(), budget = state.budget.amount;
    $('#totalWrap').hidden = !(show && (total > 0 || budget > 0));
    $('#totalText').textContent = yen(total);
    $('#budgetOfText').textContent = budget > 0 ? '/ ' + yen(budget) : '';
    var over = show && budget > 0 && total > budget;
    var meter = $('#budgetMeter');
    meter.hidden = !(show && budget > 0);
    var pct = budget > 0 ? Math.min(100, Math.round(total / budget * 100)) : 0;
    meter.setAttribute('aria-valuenow', pct);
    $('#budgetFill').style.width = pct + '%';
    $('#budgetFill').classList.toggle('is-over', over);
    $('#budgetWarn').hidden = !over;
    if (over) $('#budgetWarn').textContent = '🐱 予算を ' + yen(total - budget) + ' オーバーしてるよ〜';
  }

  /* =====================================================================
   * よく買うもの（staples ＋ catalog 上位）
   * ===================================================================== */
  var staplesArea = $('#staplesArea');
  function openNames() {
    var m = map();
    state.items.forEach(function (it) { if (!it.checked) m[it.name] = true; });
    return m;
  }
  function renderStaples() {
    staplesArea.textContent = '';
    var inList = openNames(), seen = map(), list = [];
    state.staples.forEach(function (n) { if (!seen[n]) { seen[n] = true; list.push({ name: n, pinned: true }); } });
    state.catalog.slice().sort(byUse).slice(0, 16).forEach(function (c) {
      if (!seen[c.name]) { seen[c.name] = true; list.push({ name: c.name, pinned: false }); }
    });
    if (!list.length) {
      staplesArea.appendChild(el('p', 'chip-empty', 'まだありません。買い物すると、ここに「よく買うもの」がたまります🛒'));
      return;
    }
    list.forEach(function (n) {
      var added = !!inList[n.name];
      var chip = el('span', 'chip is-split' + (added ? ' is-added' : ''));
      var main = btn('chip-main', null, function () {
        if (openNames()[n.name]) { toast('「' + n.name + '」はもうリストに入ってるよ'); return; }
        addItem(n.name, 1);
        toast('「' + n.name + '」をリストに入れたよ');
      }, n.name + (added ? '（リストに入っています）' : 'をリストに追加'));
      main.appendChild(el('span', 'chip-cat', added ? '✓' : CAT.getCategory(CAT.classify(n.name)).emoji));
      main.appendChild(el('span', null, n.name));
      chip.appendChild(main);
      if (n.pinned) {
        chip.appendChild(btn('chip-x', '✕', function () {
          var at = state.staples.indexOf(n.name);
          state.staples = state.staples.filter(function (s) { return s !== n.name; });
          persist(); renderStaples();
          toast('「' + n.name + '」を「いつもの」から外したよ', {
            undo: function () { state.staples.splice(at, 0, n.name); persist(); render(); }
          });
        }, n.name + 'を「いつもの」から外す'));
      }
      staplesArea.appendChild(chip);
    });
  }

  /* =====================================================================
   * 買い忘れ・在庫
   * ===================================================================== */
  var dueArea = $('#dueArea');
  var dueChips = $('#dueChips');
  var inventoryArea = $('#inventoryArea');
  var dueHidden = false;   // この起動中だけ非表示（リロードで戻る）

  // カゴに入れた（＝買った）ときに在庫・購入周期を記録／学習する。
  function recordPurchase(name, now) {
    var inv = state.inventory.filter(function (x) { return x.name === name; })[0];
    if (!inv) {
      inv = { name: name, lastBought: 0, intervalDays: 7, history: [], manual: false };
      state.inventory.push(inv);
    }
    var last = inv.history.length ? inv.history[inv.history.length - 1] : 0;
    // 直近12時間以内のチェックは同じ買い物とみなし、履歴を増やさない。
    if (now - last > DAY / 2) inv.history = inv.history.concat(now).slice(-8);
    inv.lastBought = now;
    learnCycle(inv);
  }
  // 手動設定がなければ、購入間隔の平均から周期を自動推定。
  function learnCycle(inv) {
    var h = inv.history;
    if (inv.manual || h.length < 2) return;
    inv.intervalDays = Math.max(2, Math.min(90, Math.round((h[h.length - 1] - h[0]) / (h.length - 1) / DAY)));
  }
  // カゴから戻したら、いま付けた「買った」の記録を取り消す。
  function forgetPurchase(name, at) {
    var inv = state.inventory.filter(function (x) { return x.name === name; })[0];
    if (!inv || inv.lastBought !== at) return;
    if (inv.history[inv.history.length - 1] === at) inv.history.pop();
    inv.lastBought = inv.history[inv.history.length - 1] || 0;
    learnCycle(inv);
    if (!inv.lastBought && !inv.manual) state.inventory.splice(state.inventory.indexOf(inv), 1);
  }
  // 買う周期が分かっているか。1回買っただけのもの（献立のしらたき等）を「そろそろ？」と言わない。
  function hasCycle(inv) { return inv.manual || inv.history.length >= 2; }

  // 周期を過ぎていて、今リストに無いものを「そろそろ」候補に。
  function dueItems() {
    if (!state.settings.showReminder || dueHidden) return [];
    var now = Date.now(), inList = map();
    state.items.forEach(function (it) { inList[R.key(it.name)] = true; });
    function late(inv) { return (now - inv.lastBought) / (inv.intervalDays * DAY); }
    return state.inventory.filter(function (inv) {
      return inv.lastBought > 0 && hasCycle(inv) && !inList[R.key(inv.name)] && !inPantry(inv.name) && late(inv) >= 1;
    }).sort(function (a, b) { return late(b) - late(a); }).slice(0, 8);
  }

  function renderDue() {
    var due = dueItems(), now = Date.now();
    dueArea.hidden = !due.length;
    dueChips.textContent = '';
    due.forEach(function (inv) {
      var chip = btn('chip', null, function () { addItem(inv.name, 1); });
      chip.appendChild(el('span', 'chip-cat', CAT.getCategory(CAT.classify(inv.name)).emoji));
      chip.appendChild(el('span', null, inv.name));
      chip.appendChild(el('span', 'chip-sub', Math.floor((now - inv.lastBought) / DAY) + '日前'));
      dueChips.appendChild(chip);
    });
  }

  function renderInventory() {
    inventoryArea.textContent = '';
    if (!state.inventory.length) {
      inventoryArea.appendChild(el('p', 'inv-empty', 'まだ記録がありません。カゴに入れると、ここに記録されます🧺'));
      return;
    }
    var now = Date.now();
    state.inventory.slice().sort(function (a, b) { return b.lastBought - a.lastBought; }).forEach(function (inv) {
      var row = el('div', 'inv-row');
      row.appendChild(el('span', 'inv-emoji', CAT.getCategory(CAT.classify(inv.name)).emoji));
      var body = el('div', 'inv-body');
      body.appendChild(el('div', 'inv-name', inv.name));
      var meta = el('div', 'inv-meta');
      function draw() {
        var days = inv.lastBought ? Math.floor((now - inv.lastBought) / DAY) : null;
        var due = days != null && hasCycle(inv) && days >= inv.intervalDays;
        meta.classList.toggle('is-due', due);
        meta.textContent = (due ? '🔔 そろそろ · ' : '') +
          (days == null ? '' : '前回 ' + (days === 0 ? '今日' : days + '日前') + ' · ') +
          (hasCycle(inv) ? '約' + inv.intervalDays + '日ごと' : '周期はこれから');
      }
      draw();
      body.appendChild(meta);
      row.appendChild(body);

      var iv = el('label', 'inv-interval');
      var input = el('input');
      input.type = 'number'; input.inputMode = 'numeric'; input.min = '1'; input.max = '365'; input.value = inv.intervalDays;
      input.setAttribute('aria-label', inv.name + 'を買う周期（日）');
      input.addEventListener('change', function () {
        inv.intervalDays = int(input.value, 1, 365, inv.intervalDays);
        inv.manual = true;
        input.value = inv.intervalDays;
        persist(); draw(); stale.list = true;
      });
      iv.appendChild(input);
      iv.appendChild(el('span', null, '日'));
      row.appendChild(iv);
      row.appendChild(btn('icon-btn', '🗑', function () {
        state.inventory = state.inventory.filter(function (x) { return x !== inv; });
        persist(); render();
        toast('「' + inv.name + '」の記録を消したよ', { undo: function () { state.inventory.push(inv); persist(); render(); } });
      }, inv.name + 'の記録を削除'));
      inventoryArea.appendChild(row);
    });
  }

  // 「家にある」と覚えている調味料など。切らしたら✕で外すと、また献立から買うようになる。
  function renderPantry() {
    var area = $('#pantryArea');
    area.textContent = '';
    if (!state.pantry.length) {
      area.appendChild(el('p', 'chip-empty', 'まだありません。献立の材料から「お醤油」などを消すと、ここに覚えます。'));
      return;
    }
    state.pantry.forEach(function (n) {
      var chip = el('span', 'chip is-split');
      chip.appendChild(el('span', 'chip-main', n));
      chip.appendChild(btn('chip-x', '✕', function () {
        withUndo('「' + n + '」を切らしたんだね。次の献立から買うよ', function () { setPantry(n, false); syncPlanItems(); });
      }, n + 'を切らした（また買う）'));
      area.appendChild(chip);
    });
  }

  /* =====================================================================
   * 下から出るシート（レシピ・シェア共通）
   *  - Escape／背景タップ／スマホの「戻る」で閉じる。閉じたら元の場所へ戻る。
   * ===================================================================== */
  var sheet = null;          // { box, onClose, opener }
  var sheetInHistory = false;
  var ignorePop = 0;

  function openSheet(opts) {
    var opener = sheet ? sheet.opener : document.activeElement;
    if (sheet) dropSheet();
    dropGuide();
    var back = el('div', 'sheet-backdrop');
    var box = el('div', 'sheet ' + (opts.cls || ''));
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'sheetTitle');
    box.tabIndex = -1;

    var head = el('div', 'sheet-head');
    if (opts.emoji) head.appendChild(el('span', 'sheet-emoji', opts.emoji));
    var title = el('h2', 'sheet-title', opts.title);
    title.id = 'sheetTitle';
    head.appendChild(title);
    if (opts.headButton) head.appendChild(opts.headButton);
    head.appendChild(btn('icon-btn', '✕', function () { closeSheet(); }, '閉じる'));
    box.appendChild(head);
    var body = el('div', 'sheet-body');
    box.appendChild(body);
    var foot = el('div', 'sheet-foot');
    box.appendChild(foot);

    sheet = { back: back, opener: opener, onClose: opts.onClose };
    opts.build(body, foot);
    if (!foot.childNodes.length) box.removeChild(foot);
    back.appendChild(box);
    back.addEventListener('click', function (e) { if (e.target === back) closeSheet(); });
    back.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); closeSheet(); return; }
      if (e.key !== 'Tab') return;
      // キーボードの移動をシートの中だけに保つ
      var f = Array.prototype.filter.call(box.querySelectorAll('button, a[href], input, textarea'), function (n) { return !n.disabled && n.offsetParent; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    document.body.appendChild(back);
    document.body.classList.add('has-sheet');
    if (!sheetInHistory) {
      try { history.pushState({ sheet: true }, ''); sheetInHistory = true; } catch (e) {}
    }
    box.focus({ preventScroll: true });
  }
  function dropSheet() {
    var s = sheet;
    sheet = null;
    if (s.back.parentNode) s.back.parentNode.removeChild(s.back);
    if (s.onClose) s.onClose();
    return s;
  }
  function closeSheet(fromPop) {
    if (!sheet) return;
    var s = dropSheet();
    document.body.classList.remove('has-sheet');
    if (sheetInHistory) {
      sheetInHistory = false;
      if (!fromPop) { ignorePop++; history.back(); }
    }
    if (s.opener && s.opener.isConnected && s.opener.focus) s.opener.focus({ preventScroll: true });
  }
  window.addEventListener('popstate', function () {
    if (ignorePop > 0) {
      ignorePop--;
      // 閉じてすぐ別のレシピを開いたときは、そのぶんの「戻る」を用意し直す
      if (sheet) { try { history.pushState({ sheet: true }, ''); sheetInHistory = true; } catch (e) {} }
      return;
    }
    if (sheet) closeSheet(true);
  });

  /* =====================================================================
   * 献立（レシピ）
   * ===================================================================== */
  var recipeArea = $('#recipeArea');
  var recipeNoMatch = $('#recipeNoMatch');
  var recipeInfo = $('#recipeInfo');
  var recipeSearch = $('#recipeSearch');
  var recipeQuery = '';
  var genre = 'all';       // しぼりこみ中のジャンル（all / fav / quick / wa …）

  function searchPool() { return state.recipes.concat(R.list, R.zubora); }
  // クックパッドの検索URL（作り方を見る）。
  function cookpadUrl(name) { return 'https://cookpad.com/search/' + encodeURIComponent(name); }
  function outLink(cls, label, href) {
    var a = el('a', cls, label);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }
  function defaultServings(r) { return r.base === 1 ? 1 : state.settings.servings; }

  function isFav(r) { return state.favs.indexOf(recipeKey(r)) !== -1; }
  function toggleFav(r) {
    var key = recipeKey(r), on = !isFav(r);
    state.favs = on ? state.favs.concat(key) : state.favs.filter(function (k) { return k !== key; });
    persist();
    if (genre === 'fav') renderRecipes(); else markFavs();
    toast(on ? '♥「' + r.name + '」をお気に入りに入れたよ' : 'お気に入りから外したよ');
  }
  function favButton(r) {
    var b = btn('fav-btn', '', function (e) { e.stopPropagation(); toggleFav(r); });
    b.dataset.fav = recipeKey(r);
    b.dataset.name = r.name;
    drawFav(b);
    return b;
  }
  function drawFav(b) {
    var on = state.favs.indexOf(b.dataset.fav) !== -1;
    b.textContent = on ? '♥' : '♡';
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.setAttribute('aria-label', b.dataset.name + 'をお気に入りに' + (on ? '入れています' : '入れる'));
  }
  function markFavs() { document.querySelectorAll('.fav-btn').forEach(drawFav); }

  // 主な食材（どこの家にもある調味料をのぞく）の重なりが多い献立を「似ているメニュー」として返す。
  function similarRecipes(target, n) {
    var mine = map();
    target.items.forEach(function (it) { if (!R.isBulk(it.name)) mine[it.name] = true; });
    var related = R.related[target.name] || [];
    return searchPool().filter(function (r) { return r.name !== target.name; }).map(function (r) {
      var s = related.indexOf(r.name) !== -1 ? 1.5 : 0;
      r.items.forEach(function (it) { if (mine[it.name]) s++; });
      return { r: r, s: s };
    }).filter(function (x) { return x.s >= 1; })
      .sort(function (a, b) { return b.s - a.s; })
      .slice(0, n).map(function (x) { return x.r; });
  }

  /* ---------- 献立カード ---------- */
  function recipeCard(r) {
    var photo = state.photos[recipeKey(r)], cnt = cookCount(r);
    var card = el('article', 'recipe-card' + (r.custom ? ' is-custom' : ''));

    var open = btn('recipe-open', null, function () { openRecipe(r); }, r.name + 'の材料と作り方');
    if (photo) {
      var img = el('img', 'recipe-photo');
      img.src = photo; img.alt = ''; img.loading = 'lazy';
      open.appendChild(img);
    } else {
      open.appendChild(el('span', 'recipe-emoji', r.emoji || '🍽️'));
    }
    open.appendChild(el('span', 'recipe-name', r.name));
    var meta = [];
    if (r.min) meta.push('⏱ 約' + r.min + '分');
    if (r.custom) meta.push('✏️ 自分の献立');
    if (cnt) meta.push('🍳 ' + cnt + '回');
    if (meta.length) open.appendChild(el('span', 'recipe-meta', meta.join('　')));
    open.appendChild(el('span', 'recipe-items', r.items.map(function (it) { return it.name; }).join('、')));
    card.appendChild(open);
    card.appendChild(favButton(r));

    var make = btn('recipe-add-btn', '', function () {
      var p = activePlan(r);
      if (p) removePlan(p.id, '「' + r.name + '」を献立から外したよ');
      else makeThis(r, defaultServings(r));
    });
    make.dataset.rid = recipeKey(r);
    make.dataset.name = r.name;
    drawPlanned(make);
    card.appendChild(make);
    return card;
  }
  function drawPlanned(b) {
    var on = state.plans.some(function (p) { return !p.done && p.rid === b.dataset.rid; });
    b.textContent = on ? '✓ 作る予定' : '🍳 これを作る';
    b.classList.toggle('is-planned', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.setAttribute('aria-label', b.dataset.name + (on ? '（作る予定に入っています。押すと外します）' : 'を作る。材料をリストに入れる'));
  }
  function markPlanned() { document.querySelectorAll('.recipe-add-btn').forEach(drawPlanned); }

  function makeThis(r, servings, skip) {
    var before = state.items.filter(function (i) { return !i.checked; }).length;
    addPlan(r, servings, skip);
    var added = state.items.filter(function (i) { return !i.checked; }).length - before;
    toast('🍳「' + r.name + '」' + (added > 0 ? 'の材料をリストに入れたよ' : 'を作る献立に入れたよ'), {
      action: { label: 'リストを見る', fn: function () { selectTab('list'); } }
    });
    if (!calmMotion()) {
      tabBadge.classList.remove('is-pop');
      void tabBadge.offsetWidth;
      tabBadge.classList.add('is-pop');
    }
  }

  /* ---------- しぼりこみ ---------- */
  function inGenre(r) {
    if (genre === 'all') return true;
    if (genre === 'fav') return isFav(r);
    if (genre === 'quick') return r.min > 0 && r.min <= 15;
    return (r.tags || []).indexOf(genre) !== -1;
  }
  function chipRow(area, list, current, pick) {
    area.textContent = '';
    list.forEach(function (g) {
      var on = current === g.key;
      var c = btn('chip' + (on ? ' is-on' : ''), null, function () { pick(g.key); });
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (g.emoji) c.appendChild(el('span', 'chip-cat', g.emoji));
      c.appendChild(el('span', null, g.label));
      area.appendChild(c);
    });
  }
  function drawGenres() {
    chipRow($('#genreChips'), [{ key: 'all', label: 'すべて' }, { key: 'fav', label: 'お気に入り', emoji: '♥' }].concat(R.genres), genre, function (k) {
      genre = k;
      drawGenres(); renderRecipes();
    });
  }
  function visibleRecipes() {
    var q = recipeQuery.trim();
    // 検索とお気に入りは、ズボラメシや自作もまとめて探す
    var pool = q || genre === 'fav' || genre === 'quick' ? searchPool() : state.recipes.concat(R.list);
    return (q ? R.search(q, pool) : pool).filter(inGenre);
  }

  function renderRecipes() {
    var q = recipeQuery.trim(), list = visibleRecipes();
    recipeArea.textContent = '';
    list.forEach(function (r) { recipeArea.appendChild(recipeCard(r)); });

    recipeInfo.hidden = !(q || genre !== 'all');
    recipeInfo.textContent = '';
    if (!recipeInfo.hidden) {
      recipeInfo.appendChild(el('span', null, (q ? '「' + q + '」の献立 ' : '') + list.length + '件'));
      recipeInfo.appendChild(btn('mini-btn', '✕ クリア', function () {
        recipeQuery = ''; recipeSearch.value = ''; genre = 'all';
        drawGenres(); renderRecipes();
      }));
    }

    recipeNoMatch.hidden = list.length > 0;
    recipeNoMatch.textContent = '';
    if (list.length) return;
    if (!q) {
      recipeNoMatch.appendChild(el('p', 'nomatch-title', genre === 'fav' ? 'まだお気に入りがないよ' : '当てはまる献立がないよ'));
      if (genre === 'fav') recipeNoMatch.appendChild(el('p', 'section-note', '献立カードの ♡ を押すと、ここに集まります。'));
      return;
    }
    recipeNoMatch.appendChild(el('p', 'nomatch-title', '「' + q + '」は、まだ登録がないよ'));
    if (R.guess(q)) recipeNoMatch.appendChild(btn('big-btn', '🔎 材料を予想してみる', function () { decideRecipe(q); }));
    recipeNoMatch.appendChild(outLink('big-btn ghost', '🍳 クックパッドで「' + q + '」を探す ↗', cookpadUrl(q)));
    recipeNoMatch.appendChild(btn('ghost-btn', '✏️ この名前で自分の献立をつくる', function () { openCustomForm({ name: q, items: [] }); }));
  }

  /* ---------- 「決定」：入力した料理名の材料を出す ---------- */
  function decideRecipe(query) {
    var q = (query || '').trim();
    if (!q) { toast('作りたい料理や、使いたい食材を入れてね'); recipeSearch.focus(); return; }
    recipeQuery = q;
    recipeSearch.value = q;
    recipeSearch.blur();
    if (genre !== 'all') { genre = 'all'; drawGenres(); }
    renderRecipes();
    var res = /[\s　、,，]/.test(q) ? { ingredient: true } : R.resolve(q, searchPool());
    if (res && res.recipe) {
      openRecipe(res.recipe, { query: q, approx: res.approx });
      return;
    }
    if (!recipeInfo.hidden) recipeInfo.scrollIntoView({ block: 'center', behavior: calmMotion() ? 'auto' : 'smooth' });
  }

  /* ---------- おまかせ：いまのしぼりこみから1つ選ぶ ---------- */
  var lastLucky = '';
  function lucky() {
    var pool = visibleRecipes().filter(function (r) { return !activePlan(r) && recipeKey(r) !== lastLucky; });
    if (!pool.length) pool = visibleRecipes();
    if (!pool.length) { toast('えらべる献立がないよ'); return; }
    // 最近作ったものは出にくくする
    var week = Date.now() - 7 * DAY;
    var fresh = pool.filter(function (r) { var c = state.cooks[recipeKey(r)]; return !c || c.last < week; });
    if (fresh.length) pool = fresh;
    var r = pool[Math.floor(Math.random() * pool.length)];
    lastLucky = recipeKey(r);
    openRecipe(r, { lucky: true });
  }

  /* =====================================================================
   * レシピのシート：人数・材料（買う/家にある）・作り方・写真・シェア
   * ===================================================================== */
  function amountText(it, servings, base) {
    if (R.isPantry(it.name)) return '';
    var n = clampQty(Math.ceil(amount(it, servings, base) - 0.01));
    var unit = R.unitOf(it.name) || it.unit;
    return unit ? n + unit : (n > 1 ? '×' + n : '');
  }

  function openRecipe(r, info) {
    info = info || {};
    var ings = stdItems(r);
    var plan = activePlan(r), base = plan ? plan.base : (r.base || 2);
    var servings = plan ? plan.servings : defaultServings(r);
    var off = map();     // 今回は買わない材料
    ings.forEach(function (it) {
      if (inPantry(it.name) || (plan && (plan.skip[it.name] || plan.got[it.name]))) off[it.name] = true;
    });

    openSheet({
      title: r.name, emoji: r.emoji || '🍽️', cls: 'recipe-sheet',
      headButton: r.inferred ? null : favButton(r),
      onClose: wakeOff,
      build: function (body, foot) {
        var note = info.lucky ? '🎲 きょうは、これはどう？' :
          r.inferred ? '🔎 料理名から予想した材料です。いらないものはタップで外してね' :
          info.approx ? '「' + info.query + '」に近い献立だよ' : '';
        if (note) body.appendChild(el('p', 'sheet-note', note));

        var facts = [];
        if (r.min) facts.push('⏱ 約' + r.min + '分');
        R.genres.forEach(function (g) { if ((r.tags || []).indexOf(g.key) !== -1) facts.push(g.emoji + ' ' + g.label); });
        if (facts.length) body.appendChild(el('p', 'sheet-facts', facts.join('　')));

        var photo = state.photos[recipeKey(r)];
        if (photo) {
          var img = el('img', 'sheet-photo');
          img.src = photo; img.alt = r.name + 'の写真';
          body.appendChild(img);
        }

        // 材料
        var ih = el('div', 'sheet-sub');
        ih.appendChild(el('h3', null, '🧺 材料'));
        ih.appendChild(stepper(servings, '人前', function (v) {
          servings = v;
          if (plan) setPlanServings(plan, v);
          drawItems();
        }, r.name + 'の人数'));
        body.appendChild(ih);
        body.appendChild(el('p', 'sheet-hint', 'タップで「買う / 買わない」を切りかえ。調味料は「家にある」と覚えるよ'));
        var ul = el('div', 'ing-list');
        body.appendChild(ul);
        var makeBtn = btn('big-btn', '', function () {
          if (plan) { closeSheet(); removePlan(plan.id, '「' + r.name + '」を献立から外したよ'); return; }
          var skip = map();
          ings.forEach(function (it) { if (off[it.name] && !inPantry(it.name)) skip[it.name] = true; });
          closeSheet();
          makeThis(r, servings, skip);
        });
        function drawItems() {
          var focus = keepFocus(ul), buy = 0;
          ul.textContent = '';
          ings.forEach(function (it, i) {
            var on = !off[it.name], bought = plan && plan.got[it.name];
            if (on) buy++;
            var row = btn('ing' + (on ? '' : ' is-off'), null, function () { setBuy(it.name, !on); drawItems(); });
            row.setAttribute('aria-pressed', on ? 'true' : 'false');
            row.dataset.fk = 'i' + i;
            row.appendChild(el('span', 'ing-check', on ? '✓' : ''));
            row.appendChild(el('span', 'ing-name', CAT.getCategory(CAT.classify(it.name)).emoji + ' ' + it.name));
            row.appendChild(el('span', 'ing-qty', on ? amountText(it, servings, base) : (bought ? '買った' : R.isPantry(it.name) ? '家にある' : '買わない')));
            ul.appendChild(row);
          });
          makeBtn.className = 'big-btn' + (plan ? ' ghost' : '');
          makeBtn.textContent = plan ? '✓ 作る予定に入ってるよ（外す）' : '🍳 これを作る' + (buy ? '（' + buy + '品をリストへ）' : '（買うものなし）');
          focus();
        }
        function setBuy(name, on) {
          if (on) delete off[name]; else off[name] = true;
          if (on || R.isPantry(name)) setPantry(name, !on);
          if (plan) {
            if (on) { delete plan.skip[name]; delete plan.got[name]; }
            else if (!R.isPantry(name)) plan.skip[name] = true;
          }
          syncPlanItems(); persist(); render();
        }
        drawItems();

        var more = R.extraSeasonings(r).filter(function (n) { return !inPantry(n); });
        if (more.length) {
          var mw = el('div', 'ing-more');
          mw.appendChild(el('span', 'ing-more-label', '🧂 ほかに使う調味料（なければタップで追加）'));
          more.forEach(function (n) {
            var b = btn('home-chip', n + ' ＋', function () {
              if (!openNames()[n]) addItem(n, 1);
              b.textContent = n + ' ✓'; b.disabled = true;
              toast('「' + n + '」をリストに入れたよ');
            }, n + 'をリストに追加');
            mw.appendChild(b);
          });
          body.appendChild(mw);
        }

        // 作り方
        body.appendChild(el('h3', 'sheet-h', '👩‍🍳 作り方'));
        if (r.steps && r.steps.length) {
          var ol = el('ol', 'steps');
          r.steps.forEach(function (s, i) {
            var li = el('li');
            var b = btn('step', null, function () {
              var done = b.classList.toggle('is-done');
              b.setAttribute('aria-pressed', done ? 'true' : 'false');
            });
            b.setAttribute('aria-pressed', 'false');
            b.appendChild(el('span', 'step-num', String(i + 1)));
            b.appendChild(el('span', 'step-text', s));
            li.appendChild(b);
            ol.appendChild(li);
          });
          body.appendChild(ol);
          var tip = el('p', 'sheet-hint', 'おわった手順はタップで消せるよ');
          body.appendChild(tip);
          wakeOn(function () { tip.textContent += '。見ている間は画面が消えません'; });
        } else {
          body.appendChild(el('p', 'sheet-hint', 'かんたんな手順はまだ登録がないよ。レシピサイトで探してね👇'));
        }
        body.appendChild(outLink('ghost-btn', '🍳 クックパッドで作り方を見る ↗', cookpadUrl(r.name)));

        // 作った記録・写真（予想の献立は、保存してから使える）
        if (r.inferred) {
          body.appendChild(btn('ghost-btn', '⭐ 自分の献立に保存する', function () {
            openCustomForm({ name: r.name, items: ings.filter(function (it) { return !off[it.name] || inPantry(it.name); }) });
            closeSheet();
          }));
        } else {
          body.appendChild(el('h3', 'sheet-h', '📷 作ったら記録'));
          var cnt = cookCount(r);
          body.appendChild(el('p', 'sheet-hint', cnt ? '🍳 作った ' + cnt + '回' : '料理の写真をのせると「作った +1」。3種類ごとに称号があがるよ'));
          var acts = el('div', 'sheet-acts');
          acts.appendChild(btn('ghost-btn', photo ? '📷 また作った（写真をかえる・+1）' : '📷 写真をのせる（作った +1）', function () {
            pickPhoto(r, function () { if (sheet) openRecipe(r); });
          }));
          if (photo) {
            acts.appendChild(btn('ghost-btn', '📤 写真をシェア', function () { shareDish(r); }));
            acts.appendChild(btn('ghost-btn', '🗑 写真を消す', function () { removePhoto(r); openRecipe(r); }));
          }
          if (cnt) acts.appendChild(btn('ghost-btn', '↩︎ 回数を1つ戻す', function () { decCook(r); openRecipe(r); }));
          if (r.custom) {
            acts.appendChild(btn('ghost-btn', '✏️ この献立を直す', function () { openCustomForm(r); closeSheet(); }));
            acts.appendChild(btn('ghost-btn danger', '🗑 この献立を消す', function () { closeSheet(); removeCustom(r); }));
          }
          body.appendChild(acts);
        }

        var sims = similarRecipes(r, 4);
        if (sims.length || info.lucky) {
          body.appendChild(el('h3', 'sheet-h', '🍽️ ほかの献立'));
          var sw = el('div', 'chip-wrap');
          if (info.lucky) sw.appendChild(btn('chip', '🎲 もう一回えらぶ', lucky));
          sims.forEach(function (s) { sw.appendChild(btn('chip', (s.emoji || '🍽️') + ' ' + s.name, function () { openRecipe(s); })); });
          body.appendChild(sw);
        }
        foot.appendChild(makeBtn);
      }
    });
  }

  // 作り方を見ている間、画面が消えないようにする（対応端末のみ）。
  var wake = null;
  function wakeOn(ok) {
    if (!navigator.wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (w) {
      if (!sheet) { w.release(); return; }
      if (wake) wake.release().catch(function () {});
      wake = w;
      if (ok) ok();
    }).catch(function () {});
  }
  function wakeOff() {
    if (wake) wake.release().catch(function () {});
    wake = null;
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && sheet && wake) wakeOn();
  });

  /* ---------- ズボラメシ（時短・節約メニュー） ---------- */
  var zuboraCat = 'all';   // 表示中のカテゴリ
  function renderZubora() {
    chipRow($('#zuboraCats'), [{ key: 'all', label: 'ぜんぶ' }].concat(R.zuboraCats), zuboraCat, function (k) { zuboraCat = k; renderZubora(); });
    var area = $('#zuboraArea');
    area.textContent = '';
    R.zubora.forEach(function (r) {
      if (zuboraCat === 'all' || r.cat === zuboraCat) area.appendChild(recipeCard(r));
    });
  }
  function renderMenu() {
    renderRecipes();
    if (!$('#zuboraPane').hidden) renderZubora();
    renderTitle();
  }

  /* ---------- 自分の献立（つくる・直す・消す） ---------- */
  var customForm = $('#customForm');
  var customOpen = $('#customOpen');
  var recipeName = $('#recipeName');
  var recipeItems = $('#recipeItems');
  var editingId = '';

  function showCustom(on) {
    customForm.hidden = !on;
    customOpen.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) { editingId = ''; recipeName.value = ''; recipeItems.value = ''; }
    $('#customTitle').textContent = editingId ? '✏️ 自分の献立を直す' : '✏️ 自分の献立をつくる';
  }
  function openCustomForm(r) {
    selectTab('menu');
    showMenuPane('recipes');
    editingId = r.id && r.custom ? r.id : '';
    recipeName.value = r.name || '';
    recipeItems.value = (r.items || []).map(function (i) { return i.name + (i.qty > 1 ? '×' + i.qty : ''); }).join('、');
    showCustom(true);
    customForm.scrollIntoView({ block: 'center' });
    setTimeout(function () { (recipeName.value ? recipeItems : recipeName).focus(); }, 60);
  }
  function saveCustomRecipe() {
    var name = text(recipeName.value, 20);
    var items = ingredients(parseList(recipeItems.value).map(function (x) { return { name: x.name, qty: x.qty || 1 }; }));
    if (!name) { toast('献立の名前を入れてね'); recipeName.focus(); return; }
    if (!items.length) { toast('材料を入れてね'); recipeItems.focus(); return; }
    var old = state.recipes.filter(function (r) { return r.id === editingId; })[0];
    if (old) {
      old.name = name; old.items = items;
      var p = activePlan(old);
      if (p) { p.name = name; p.items = stdItems(old); syncPlanItems(); }
    } else {
      state.recipes.unshift({ id: 'u' + uid(), name: name, emoji: R.dishEmoji(name), custom: true, items: items });
    }
    persist();
    showCustom(false);
    recipeQuery = ''; recipeSearch.value = ''; genre = 'all';
    drawGenres(); render(); renderRecipes();
    toast('「' + name + '」を保存したよ✨');
  }
  function removeCustom(r) {
    var at = state.recipes.indexOf(r);
    if (at === -1) return;
    state.recipes.splice(at, 1);
    persist(); renderRecipes();
    toast('「' + r.name + '」を消したよ', {
      undo: function () { state.recipes.splice(at, 0, r); persist(); renderRecipes(); }
    });
  }

  /* =====================================================================
   * 称号・スタンプ（作った献立の種類でランクアップ）
   * 3種類ごとにスタンプ→称号。10段階で「料理の創造神」へ。
   * ===================================================================== */
  var TITLES = [
    { name: '料理初心者',     icon: '🍳' },
    { name: 'キッチン見習い', icon: '🧑‍🍳' },
    { name: '献立ハンター',   icon: '🎯' },
    { name: '食材テイマー',   icon: '🥕' },
    { name: '味の錬金術師',   icon: '⚗️' },
    { name: '食卓の守護者',   icon: '🛡️' },
    { name: '美食の探求者',   icon: '🔭' },
    { name: 'レジェンドシェフ', icon: '🏆' },
    { name: '献立大賢者',     icon: '🔮' },
    { name: '料理の創造神',   icon: '👑' }
  ];

  function cookCount(r) {
    var c = state.cooks[recipeKey(r)];
    return (c && c.count) || 0;
  }
  // 「作った（1回以上）」献立の種類数。
  function distinctCookedCount() { return Object.keys(state.cooks).length; }
  function currentTitleIndex(n) { return Math.min(9, Math.floor(n / 3)); }   // 9 = TITLES の最終index

  // 写真をのせたとき自動で +1 する（手動ボタンは廃止）。
  function incCook(r) {
    var key = recipeKey(r), c = state.cooks[key] || { count: 0, last: 0 };
    state.cooks[key] = { count: c.count + 1, last: Date.now() };
    persist();
    reward();
    renderMenu();
    var idx = currentTitleIndex(distinctCookedCount());
    if (idx > (state.settings.titleSeen || 0)) {      // 新しい称号に到達したらお祝い
      state.settings.titleSeen = idx;
      persist();
      celebrateTitle(idx);
    }
  }
  // 間違えてカウントしたときに 1つ戻す。
  function decCook(r) {
    var key = recipeKey(r), c = state.cooks[key];
    if (!c) return;
    if (c.count > 1) c.count -= 1; else delete state.cooks[key];
    persist();
    renderMenu();
    toast('「' + r.name + '」のカウントを1つ戻したよ');
  }

  /* ---------- 称号バッジ（献立タブの上。タップでスタンプと称号コレクションを開く） ---------- */
  var titleBadge = $('#titleBadge');
  var cookProgress = $('#cookProgress');
  titleBadge.addEventListener('click', function () {
    cookProgress.hidden = !cookProgress.hidden;
    titleBadge.setAttribute('aria-expanded', cookProgress.hidden ? 'false' : 'true');
  });

  function renderTitle() {
    var n = distinctCookedCount(), idx = currentTitleIndex(n), t = TITLES[idx];
    var maxed = idx >= TITLES.length - 1, within = maxed ? 3 : n - idx * 3;
    $('#tbIcon').textContent = t.icon;
    $('#tbName').textContent = t.name;
    $('#tbCount').textContent = maxed ? '作った ' + n + '種類' : 'あと' + (3 - within) + '種類で次へ';
    titleBadge.className = 'title-badge tl-' + idx + (idx >= 5 ? ' glam' : '') + (idx >= 8 ? ' glam-max' : '');

    $('#cpCount').textContent = '作った献立 ' + n + '種類';
    // 次の称号の名前はまだ見せない（獲得したときのお楽しみ）。
    $('#cpNext').textContent = maxed ? '最高位の称号を達成！もう料理の神さまです✨'
      : 'あと ' + (3 - within) + ' 種類で 次の称号 をゲット🌟（名前はお楽しみ）';

    var card = $('#stampCard');
    card.textContent = '';
    var row = el('div', 'stamp-row');
    for (var s = 0; s < 3; s++) row.appendChild(el('div', 'stamp' + (s < within ? ' is-filled' : ''), s < within ? '⭐' : '○'));
    card.appendChild(row);
    // 称号コレクション（未獲得の名前は「？？？」で伏せる）
    var chips = el('div', 'title-chips');
    TITLES.forEach(function (x, i) {
      var got = i <= idx;
      var chip = el('div', 'title-chip' + (i === idx ? ' is-current' : (got ? '' : ' is-locked')));
      chip.appendChild(el('span', 'tc-ico', got ? x.icon : '🔒'));
      chip.appendChild(el('span', null, got ? x.name : '？？？'));
      chips.appendChild(chip);
    });
    card.appendChild(chips);
  }

  /* =====================================================================
   * 料理写真のアップロード ＆ SNSシェア（X / インスタ / Facebook）
   *  - スマホは Web Share API（navigator.share）で各アプリへ直接投稿
   *  - PCはダウンロード＋X/Facebookのフォールバック
   * ===================================================================== */
  // 端末内（localStorage・およそ5MB）に保存するため、縮小したJPEGにする。
  function shrinkImage(src, maxDim, quality) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        try { resolve(canvas.toDataURL('image/jpeg', quality)); } catch (e) { reject(e); }
      };
      img.onerror = function () { reject(new Error('load error')); };
      img.src = src;
    });
  }

  // 写真を書き込む。リストの保存に使う余裕（約20万文字）まで食いつぶすなら、保存しない。
  function writePhotos(photos) {
    var key = KEYS.photos, old = null, probe = 'okaimono._room';
    try {
      old = localStorage.getItem(key);
      localStorage.setItem(key, JSON.stringify(photos));
      localStorage.setItem(probe, new Array(200001).join('0'));
      localStorage.removeItem(probe);
      return true;
    } catch (e) {
      try {
        localStorage.removeItem(probe);
        if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
      } catch (e2) {}
      return false;
    }
  }
  // 入りきらないときは、前からある写真を小さくしてから、もう一度ためす。
  function storePhoto(key, dataUrl) {
    var next = {};
    Object.keys(state.photos).forEach(function (k) { next[k] = state.photos[k]; });
    next[key] = dataUrl;
    if (writePhotos(next)) { state.photos = next; return Promise.resolve(true); }
    var olds = Object.keys(next).filter(function (k) { return k !== key && next[k].length > 70000; });
    return olds.reduce(function (chain, k) {
      return chain.then(function () {
        return shrinkImage(next[k], 600, 0.66).then(function (small) {
          if (small.length < next[k].length) next[k] = small;
        }).catch(function () {});
      });
    }, Promise.resolve()).then(function () {
      if (!writePhotos(next)) return false;
      state.photos = next;
      return true;
    });
  }

  function pickPhoto(r, done) {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.hidden = true;
    document.body.appendChild(input);     // 画面に付けておかないと、iPhone で選んだ写真が届かないことがある
    input.addEventListener('cancel', function () { input.remove(); });
    input.addEventListener('change', function () {
      input.remove();
      var f = input.files && input.files[0];
      if (!f) return;
      var url = URL.createObjectURL(f);
      shrinkImage(url, 900, 0.76).then(function (dataUrl) {
        return storePhoto(recipeKey(r), dataUrl);
      }).then(function (ok) {
        if (!ok) { toast('写真の保存容量がいっぱいです🙏 古い写真を消すと、のせられるよ', { ms: 5000 }); return; }
        incCook(r);       // 写真をのせたら「作った」を自動で +1（間違えたら「回数を1つ戻す」）
        toast('📷「' + r.name + '」の写真をのせて、作った +1！');
        if (done) done();
      }).catch(function () { toast('写真を読み込めませんでした😢'); })
        .then(function () { URL.revokeObjectURL(url); });
    });
    input.click();
  }
  function removePhoto(r) {
    var key = recipeKey(r), old = state.photos[key];
    if (!old) return;
    delete state.photos[key];
    writePhotos(state.photos);
    renderMenu();
    toast('写真を消したよ', {
      undo: function () { state.photos[key] = old; writePhotos(state.photos); renderMenu(); if (sheet) openRecipe(r); }
    });
  }

  function dataURLtoFile(dataUrl, name) {
    var arr = dataUrl.split(','), bin = atob(arr[1]), n = bin.length, u8 = new Uint8Array(n);
    while (n--) u8[n] = bin.charCodeAt(n);
    return new File([u8], name, { type: (arr[0].match(/:(.*?);/) || [])[1] || 'image/jpeg' });
  }
  // ファイルつきの共有ができる端末なら共有して true。
  function shareFile(file, extra, onDone) {
    if (!navigator.share || !navigator.canShare) return false;
    try {
      var data = { files: [file] };
      if (extra) data.text = extra;
      if (!navigator.canShare(data)) return false;
      navigator.share(data).then(onDone || function () {}, function () {});   // やめたときは何もしない
      return true;
    } catch (e) { return false; }
  }

  function shareDish(r) {
    var dataUrl = state.photos[recipeKey(r)];
    var msg = '🍳今日のごはんは「' + r.name + '」♪ #おかいものメモ #おうちごはん';
    if (dataUrl && shareFile(dataURLtoFile(dataUrl, 'dish.jpg'), msg)) return;
    openSheet({
      title: r.name + 'をシェア', emoji: '📤',
      build: function (body) {
        var save = el('a', 'big-btn ghost', '📥 画像を保存（インスタ投稿用）');
        save.href = dataUrl;
        save.download = r.name + '.jpg';
        body.appendChild(save);
        body.appendChild(outLink('big-btn ghost', '𝕏 に投稿 ↗', 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(msg)));
        body.appendChild(outLink('big-btn ghost', '📘 Facebookでシェア ↗', 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(APP_URL)));
        body.appendChild(el('p', 'sheet-hint', 'Instagramは、画像を保存してからアプリで投稿してね。'));
      }
    });
  }

  /* =====================================================================
   * 買い物リストをテキストで共有（家族にLINE等で送る）
   *  - 受け取った人は、そのまま入力欄に貼りつけると自分のリストに入れられる（parseList）。
   * ===================================================================== */
  function buildListText() {
    var open = state.items.filter(function (i) { return !i.checked; });
    if (!open.length) return '';
    var lines = ['🧺 おかいものリスト'], act = activePlans(), groups = map();
    if (act.length) lines.push('🍳 献立：' + act.map(function (p) { return p.name + '（' + p.servings + '人前）'; }).join('、'));
    // 未購入の品を売り場順にまとめる（送られた人が店内を回りやすい順）。
    open.forEach(function (it) { (groups[it.category] = groups[it.category] || []).push(it); });
    CAT.list.slice().sort(function (a, b) { return a.order - b.order; }).forEach(function (cat) {
      if (!groups[cat.key]) return;
      lines.push('', cat.emoji + ' ' + cat.label);
      groups[cat.key].forEach(function (it) { lines.push('・' + it.name + (it.qty > 1 ? ' ×' + it.qty : '')); });
    });
    return lines.join('\n');
  }
  function copyText(str) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(str);
    return new Promise(function (resolve, reject) {
      var ta = el('textarea');
      ta.value = str;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }
  $('#shareListBtn').addEventListener('click', function () {
    var str = buildListText();
    if (!str) { toast('送るものがないよ。買うものを入れてね'); return; }
    if (navigator.share) { navigator.share({ text: str }).catch(function () {}); return; }
    copyText(str).then(function () { toast('📋 リストをコピーしたよ！LINEなどに貼ってね'); })
      .catch(function () { toast('コピーできませんでした😢'); });
  });

  /* ---------- 小さなお知らせ（undo＝元に戻す／action＝ボタン つき） ---------- */
  var toastTimer = null;
  var toastGuide = false;    // 「リストを見る」のような案内つき。画面を移ったら用ずみ
  function dropGuide() {
    var t = document.getElementById('appToast');
    if (toastGuide && t) t.classList.remove('is-show');
  }
  function toast(msg, opts) {
    opts = opts || {};
    var t = document.getElementById('appToast');
    if (!t) {
      t = el('div', 'app-toast');
      t.id = 'appToast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    var action = opts.undo ? { label: '元に戻す', fn: opts.undo } : opts.action;
    t.textContent = '';
    t.appendChild(el('span', 'toast-msg', msg));
    if (action) t.appendChild(btn('toast-undo', action.label, function () { t.classList.remove('is-show'); action.fn(); }));
    t.classList.toggle('has-undo', !!action);
    toastGuide = !!opts.action;
    t.classList.add('is-show');
    clearTimeout(toastTimer);
    // ボタンつきは、押す余裕があるよう長めに表示する。
    toastTimer = setTimeout(function () { t.classList.remove('is-show'); }, opts.ms || (action ? 6000 : 2200));
  }
  window.okaimonoToast = toast;   // stores.js（お店タブ）からも使う

  /* =====================================================================
   * ご褒美演出
   * ===================================================================== */
  var rewardLayer = $('#rewardLayer');
  var PRAISE = ['えらい！', 'やったね♪', 'ナイス買い物！', 'すてき✨', 'グッジョブ👍', 'かしこい！'];
  var CONFETTI = ['#ffb6c8', '#b9e7d4', '#d8c7f0', '#ffd9a0', '#bfe0ff'];
  // msg のふきだし＋紙ふぶき n 枚。動きを減らす設定なら、ふきだしだけを静かに出す。
  function celebrate(msg, cls, n, spread, top, ms) {
    var wrap = el('div');
    wrap.appendChild(el('div', 'reward-bubble ' + cls, msg));
    for (var i = 0; i < (calmMotion() ? 0 : n); i++) {
      var c = el('div', 'confetti');
      c.style.left = (50 - spread / 2 + Math.random() * spread) + '%';
      c.style.top = top + '%';
      c.style.background = CONFETTI[i % CONFETTI.length];
      c.style.animationDelay = (Math.random() * 0.3) + 's';
      wrap.appendChild(c);
    }
    rewardLayer.appendChild(wrap);
    setTimeout(function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }, ms);
  }
  function reward() { rewardLayer.textContent = ''; celebrate(PRAISE[Math.floor(Math.random() * PRAISE.length)] + ' 🐱', '', 14, 30, 34, 1300); }
  function celebrateComplete() { celebrate('🎉 コンプリート！🎉', 'reward-complete', 26, 84, 22, 1700); }
  function celebrateTitle(idx) {
    rewardLayer.textContent = '';
    celebrate(TITLES[idx].icon + ' 称号「' + TITLES[idx].name + '」獲得！', 'reward-title', 30, 88, 24, 2200);
  }

  /* =====================================================================
   * 入力の候補（買うもの・料理名で共通）
   *  - ↑↓で選んで Enter、Escape で閉じる。読み上げにも候補の数と選択を伝える。
   * ===================================================================== */
  function comboBox(input, box, find, pick, enter) {
    var active = -1;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', box.id);
    input.setAttribute('aria-expanded', 'false');
    box.setAttribute('role', 'listbox');

    function options() { return box.querySelectorAll('.suggest-item'); }
    function hide() {
      box.hidden = true; active = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function show() {
      var found = find(input.value.trim());
      box.textContent = '';
      active = -1;
      input.removeAttribute('aria-activedescendant');
      if (!found.rows.length) { hide(); return; }
      box.appendChild(el('div', 'suggest-hint', found.hint));
      found.rows.forEach(function (d, i) {
        var row = el('div', 'suggest-item');
        row.id = box.id + i;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.appendChild(el('span', 's-emoji', d.emoji));
        row.appendChild(el('span', 's-name', d.name));
        if (d.meta) row.appendChild(el('span', 's-meta', d.meta));
        // mousedown で受けて、入力欄のフォーカスが外れる前に確定する
        row.addEventListener('mousedown', function (e) { e.preventDefault(); hide(); pick(d.name); });
        box.appendChild(row);
      });
      box.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }
    function move(d) {
      var o = options();
      if (box.hidden || !o.length) return;
      active = Math.max(0, Math.min(o.length - 1, active + d));
      o.forEach(function (r, i) {
        r.classList.toggle('is-active', i === active);
        r.setAttribute('aria-selected', i === active ? 'true' : 'false');
      });
      input.setAttribute('aria-activedescendant', o[active].id);
      o[active].scrollIntoView({ block: 'nearest' });
    }
    input.addEventListener('input', show);
    input.addEventListener('focus', show);
    input.addEventListener('blur', function () { setTimeout(hide, 140); });
    input.addEventListener('keydown', function (e) {
      if (composing(e)) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Escape') hide();
      else if (e.key === 'Enter') {
        e.preventDefault();
        var row = !box.hidden && options()[active];
        if (row) { hide(); pick(row.querySelector('.s-name').textContent); }
        else { hide(); enter(); }
      }
    });
    return { show: show, hide: hide };
  }

  /* ---------- 追加バー ---------- */
  var nameInput = $('#nameInput');
  var qtyInput = $('#qtyInput');
  function addFromBar(value) {
    if (!addText(value, int(qtyInput.value, 1, MAX_QTY, 1))) { nameInput.focus(); return; }
    nameInput.value = '';
    qtyInput.value = '1';
    nameInput.focus();
    addCombo.hide();
  }
  var addCombo = comboBox(nameInput, $('#suggestBox'), function (q) {
    // 「にんじん、玉ね」のように続けて入れているときは、最後の言葉で候補を出す
    var last = q.split(/[、,，]/).pop().trim();
    return {
      hint: last ? 'もしかして…' : 'よく買うもの',
      rows: (q && !last ? [] : suggestFor(last)).map(function (c) {
        return {
          name: c.name, emoji: CAT.getCategory(CAT.classify(c.name)).emoji,
          meta: [c.defaultPrice != null ? yen(c.defaultPrice) : '', c.count ? c.count + '回' : ''].filter(Boolean).join(' · ')
        };
      })
    };
  }, function (name) {
    var parts = nameInput.value.split(/[、,，]/);
    parts[parts.length - 1] = name;
    addFromBar(parts.join('、'));
  }, function () { addFromBar(nameInput.value); });
  $('#addForm').addEventListener('submit', function (e) { e.preventDefault(); addFromBar(nameInput.value); });
  // 家族から届いたリスト（何行もあるもの）を貼りつけたら、まとめて入れる。
  nameInput.addEventListener('paste', function (e) {
    var str = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (!/\n/.test(str.trim())) return;
    e.preventDefault();
    addFromBar(str);
  });

  /* ---------- 料理名の検索 ---------- */
  comboBox(recipeSearch, $('#recipeSuggest'), function (q) {
    var registered = map();
    if (q) searchPool().forEach(function (r) { registered[r.name] = r; });
    return {
      hint: '🔎 もしかして…（タップで材料を見る）',
      rows: (q ? R.predict(q, 8) : []).map(function (n) {
        return { name: n, emoji: registered[n] ? registered[n].emoji : R.dishEmoji(n), meta: registered[n] ? '作り方あり' : '材料を予想' };
      })
    };
  }, decideRecipe, function () { decideRecipe(recipeSearch.value); });
  var searchTimer = null;
  recipeSearch.addEventListener('input', function () {
    recipeQuery = recipeSearch.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderRecipes, 90);    // 打っている間は、描き直しを少しまとめる
  });
  $('#recipeDecideBtn').addEventListener('click', function () { decideRecipe(recipeSearch.value); });
  $('#luckyBtn').addEventListener('click', lucky);
  customOpen.addEventListener('click', function () {
    showCustom(customForm.hidden);
    if (!customForm.hidden) recipeName.focus();
  });
  customForm.addEventListener('submit', function (e) { e.preventDefault(); saveCustomRecipe(); });
  $('#customCancel').addEventListener('click', function () { showCustom(false); customOpen.focus(); });

  // 献立／ズボラメシ の切り替え
  function showMenuPane(which) {
    var zub = which === 'zubora';
    $('#recipesPane').hidden = zub;
    $('#zuboraPane').hidden = !zub;
    [['#segRecipes', !zub], ['#segZubora', zub]].forEach(function (x) {
      $(x[0]).classList.toggle('is-active', x[1]);
      $(x[0]).setAttribute('aria-pressed', x[1] ? 'true' : 'false');
    });
    if (zub) renderZubora();
    saveUi();
  }
  $('#segRecipes').addEventListener('click', function () { showMenuPane('recipes'); });
  $('#segZubora').addEventListener('click', function () { showMenuPane('zubora'); });

  /* =====================================================================
   * タブ切替
   * ===================================================================== */
  var tabBtns = Array.prototype.slice.call(document.querySelectorAll('.tab-btn'));
  var menuScroll = 0;
  var TAB_DRAW = { list: renderListTab, staples: renderStaples, settings: renderSettings };

  function selectTab(target) {
    if (currentTab === 'menu') menuScroll = window.scrollY;
    dropGuide();
    var again = currentTab === target;
    currentTab = target;
    document.body.dataset.tab = target;
    tabBtns.forEach(function (b) {
      var on = b.dataset.target === target;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) { p.hidden = p.dataset.tab !== target; });
    $('#addBar').hidden = target !== 'list';      // 追加バーはリストタブのみ
    if (stale[target] && TAB_DRAW[target]) { delete stale[target]; TAB_DRAW[target](); }
    // 献立は見ていた場所へ戻す。ほかは先頭から（リストなら「作る献立」が一番上に見える）。
    window.scrollTo(0, target === 'menu' && !again ? menuScroll : 0);
    saveUi();
  }
  tabBtns.forEach(function (b, i) {
    b.addEventListener('click', function () { selectTab(b.dataset.target); });
    b.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      var next = tabBtns[(i + d + tabBtns.length) % tabBtns.length];
      selectTab(next.dataset.target);
      next.focus();
    });
  });
  function saveUi() {
    if (frozen || !currentTab) return;
    try { localStorage.setItem(UI_KEY, JSON.stringify({ tab: currentTab, zubora: !$('#zuboraPane').hidden, t: Date.now() })); } catch (e) {}
  }

  /* =====================================================================
   * 設定 UI
   * ===================================================================== */
  function drawSettings() {
    $('#budgetInput').value = state.budget.amount || '';
    $('#sortToggle').checked = state.settings.sortByAisle;
    $('#budgetToggle').checked = state.settings.showBudget;
    $('#reminderToggle').checked = state.settings.showReminder;
    var box = $('#servingsBox');
    box.textContent = '';
    drawBackup();
    box.appendChild(stepper(state.settings.servings, '人', function (v) { state.settings.servings = v; persist(); }, 'いつもの人数'));
    var theme = state.settings.theme || 'auto';
    document.querySelectorAll('.theme-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.themeVal === theme);
      b.setAttribute('aria-pressed', b.dataset.themeVal === theme ? 'true' : 'false');
    });
  }
  $('#budgetInput').addEventListener('input', function () {
    state.budget.amount = int(this.value, 0, 9999999, 0);
    persist(); stale.list = true;
  });
  [['#sortToggle', 'sortByAisle'], ['#budgetToggle', 'showBudget'], ['#reminderToggle', 'showReminder']].forEach(function (x) {
    $(x[0]).addEventListener('change', function () { state.settings[x[1]] = this.checked; persist(); render(); });
  });
  document.querySelectorAll('.theme-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      state.settings.theme = b.dataset.themeVal;
      persist();
      if (window.okaimonoTheme) window.okaimonoTheme.set(state.settings.theme);
      drawSettings();
    });
  });

  $('#clearCheckedBtn').addEventListener('click', function () {
    if (!state.items.some(function (i) { return i.checked; })) { toast('カゴに入れたものは、まだないよ'); return; }
    withUndo('カゴに入れたものを片付けたよ', clearChecked);
  });
  $('#clearAllBtn').addEventListener('click', function () {
    if (!state.items.length && !state.plans.length) { toast('リストはもう空っぽだよ'); return; }
    if (!confirm('リストと「作る献立」を全部消しますか？')) return;
    withUndo('リストを全部消したよ', function () { state.items = []; state.plans = []; });
  });
  nextTripBtn.addEventListener('click', function () {
    withUndo('🛍️ おつかれさま！次のお買い物もいってらっしゃい♪', clearChecked);
  });
  $('#dueClose').addEventListener('click', function () { dueHidden = true; renderDue(); });

  // 「いつもの」登録
  var newStaple = $('#newStapleInput');
  $('#stapleForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var list = parseList(newStaple.value).map(function (x) { return x.name; });
    if (!list.length) { newStaple.focus(); return; }
    state.staples = names(list.concat(state.staples));
    persist();
    newStaple.value = '';
    renderStaples();
    toast('「' + list.join('、') + '」を「いつもの」に登録したよ⭐');
  });

  /* ---------- バックアップ（書き出し／復元） ---------- */
  function exportData() {
    var data = {};
    Object.keys(KEYS).forEach(function (k) { data[KEYS[k]] = state[k]; });
    data[STORES_KEY] = readRaw(STORES_KEY) || [];
    var json = JSON.stringify({ app: 'okaimono-memo', format: 2, exportedAt: new Date().toISOString(), data: data });
    var d = new Date(), pad = function (n) { return (n < 10 ? '0' : '') + n; };
    // 保存日は、本当に保存（共有）できたときだけ書きかえる
    function done() {
      state.settings.lastBackup = d.getTime();
      persist();
      drawBackup();
      toast('💾 バックアップを保存したよ');
    }
    var fname = 'okaimono-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '.json';
    // iPhone のホーム画面アプリでは「ダウンロード」が使いにくいので、共有シート（"ファイル"に保存）を出す
    if (isIOS() && shareFile(new File([json], fname, { type: 'application/json' }), '', done)) return;
    var url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    var a = el('a');
    a.href = url; a.download = fname;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1000);
    done();
  }

  function drawBackup() {
    var at = state.settings.lastBackup;
    $('#backupLast').textContent = at ? '前回の保存：' + new Date(at).toLocaleDateString('ja-JP') : 'まだ保存したことがありません';
  }

  function importData(file) {
    var reader = new FileReader();
    reader.onerror = function () { toast('ファイルを読めませんでした😢'); };
    reader.onload = function () {
      var p = null;
      try { p = JSON.parse(String(reader.result)); } catch (e) {}
      if (!isObj(p) || p.app !== 'okaimono-memo' || !isObj(p.data)) { toast('このファイルは復元できません😢'); return; }
      // 知っているデータだけを、形を検査してから書く（こわれたファイルでアプリが開けなくなるのを防ぐ）
      var next = {};
      Object.keys(KEYS).forEach(function (k) { next[KEYS[k]] = CLEAN[k](p.data[KEYS[k]]); });
      next[KEYS.settings].seeded = true;
      if (Array.isArray(p.data[STORES_KEY])) next[STORES_KEY] = rows(p.data[STORES_KEY]);
      // 旧形式の献立は、次に開いたときに引き継ぎ処理をするので、もとの形のまま渡す
      if (Array.isArray(p.data[KEYS.plans])) next[KEYS.plans] = rows(p.data[KEYS.plans]);
      if (!confirm('今のデータを、このファイルの内容に置き換えます。よろしいですか？\n\n' +
        'リスト ' + next[KEYS.items].length + '品・自分の献立 ' + next[KEYS.recipes].length + '件・写真 ' + Object.keys(next[KEYS.photos]).length + '枚')) return;

      var backup = {}, keys = Object.keys(next);
      keys.forEach(function (k) { backup[k] = localStorage.getItem(k); });
      try {
        keys.forEach(function (k) { localStorage.removeItem(k); });
        keys.forEach(function (k) { localStorage.setItem(k, JSON.stringify(next[k])); });
      } catch (e) {
        // 途中で入りきらなくなったら、元のデータに戻す
        keys.forEach(function (k) { localStorage.removeItem(k); });
        keys.forEach(function (k) { if (backup[k] !== null) { try { localStorage.setItem(k, backup[k]); } catch (e2) {} } });
        toast('容量が足りず、復元できませんでした。データは元のままです', { ms: 5000 });
        return;
      }
      frozen = true;
      toast('📂 復元したよ！読み込み直します…');
      setTimeout(function () { location.reload(); }, 700);
    };
    reader.readAsText(file);
  }
  var importFile = $('#importFile');
  $('#exportBtn').addEventListener('click', exportData);
  $('#importBtn').addEventListener('click', function () { importFile.click(); });
  importFile.addEventListener('change', function () {
    var f = importFile.files && importFile.files[0];
    if (f) importData(f);
    importFile.value = '';   // 同じファイルをもう一度選べるように
  });

  // 別のタブ（ホーム画面のアプリとブラウザなど）で変わったら、こちらにも反映する。
  window.addEventListener('storage', function (e) {
    Object.keys(KEYS).forEach(function (k) {
      if (KEYS[k] !== e.key || frozen) return;
      state[k] = CLEAN[k](readRaw(e.key));
      if (k === 'plans') state.plans.forEach(function (p) { delete p.legacy; });
      savedJson[e.key] = JSON.stringify(state[k]);
      render();
      if (k === 'recipes' || k === 'photos' || k === 'cooks' || k === 'favs') renderMenu();
      if (k === 'settings') {
        drawSettings();
        if (window.okaimonoTheme) window.okaimonoTheme.set(state.settings.theme);
      }
    });
  });

  /* =====================================================================
   * ホーム画面に追加（スマホでアプリ化）
   *  - Android/Chrome: beforeinstallprompt を捕まえてワンタップ追加
   *  - iOS/Safari: 自動プロンプトが無いので、共有メニューの手順を案内
   * ===================================================================== */
  var installBanner = $('#installBanner');
  var installBtn = $('#installBtn');
  var deferredPrompt = null;

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
           window.navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);     // iPadOS は Mac と名乗る
  }
  function dismissInstall() {
    installBanner.hidden = true;
    state.settings.installDismissed = true;
    persist();
  }
  function showInstallBanner(ios) {
    if (isStandalone() || state.settings.installDismissed) return;
    $('#installText').textContent = ios
      ? '共有ボタン → 「ホーム画面に追加」で、アプリのように使えます'
      : 'ホーム画面に追加して、アプリみたいに使えます♪';
    installBtn.hidden = ios;
    installBanner.hidden = false;
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    showInstallBanner(false);
  });
  window.addEventListener('appinstalled', dismissInstall);
  installBtn.addEventListener('click', function () {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then(function () { deferredPrompt = null; installBanner.hidden = true; });
  });
  $('#installClose').addEventListener('click', dismissInstall);
  if (isIOS()) showInstallBanner(true);

  /* =====================================================================
   * Service Worker 登録（PWA）＋ 自動アップデート
   *  - 新しいバージョンを公開すると、新SWが制御を引き継いだ瞬間に
   *    自動でページを再読み込みして最新版に切り替える。
   *  - 書きかけの入力やレシピを見ている最中は待ち、手が空いてから更新する。
   * ===================================================================== */
  if ('serviceWorker' in navigator) {
    var swFirst = !navigator.serviceWorker.controller;  // 初回はまだ制御者がいない
    var updating = false;
    var busy = function () {
      var a = document.activeElement;
      return !!sheet || !!nameInput.value || !!recipeName.value || !!recipeItems.value || !!newStaple.value ||
        !!(a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.value && a.type !== 'checkbox');
    };
    var update = function () {
      if (busy()) { setTimeout(update, 3000); return; }
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (swFirst) { swFirst = false; return; }  // 初回登録の制御取得は除く
      if (updating) return;
      updating = true;
      update();
    });
    var checkUpdate = function () {
      navigator.serviceWorker.getRegistration().then(function (reg) { if (reg) return reg.update(); }).catch(function () {});
    };
    // 画面が出てから登録する。ページの load は待たない（電波が弱いと文字の読み込みで長く待たされる）
    setTimeout(function () {
      navigator.serviceWorker.register('sw.js').then(checkUpdate).catch(function () { /* オフライン無効でも動く */ });
      setInterval(checkUpdate, 60 * 60 * 1000);
    }, 600);
    // タブに戻ってきたタイミングでも更新を確認（公開直後をすばやく反映）。
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkUpdate(); });
  }

  // ホーム画面のアプリとして使っているなら、容量不足のときもデータを消さないよう端末に頼む。
  if (isStandalone() && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});

  /* =====================================================================
   * 起動
   *  - ホームは「献立」。ただし30分以内に戻ってきたときは、さっき見ていたタブを開く
   *    （店内でアプリを切り替えても、リストの続きから見られるように）。
   * ===================================================================== */
  try { history.scrollRestoration = 'manual'; } catch (e) {}
  var ui = readRaw(UI_KEY);
  var recent = isObj(ui) && Date.now() - ui.t < 30 * 60000 && Date.now() >= ui.t;
  stale.list = stale.staples = stale.settings = true;
  drawGenres();
  drawSettings();
  if (recent && ui.zubora) showMenuPane('zubora');
  renderMenu();
  selectTab(recent && tabBtns.some(function (b) { return b.dataset.target === ui.tab; }) ? ui.tab : 'menu');
  renderTabBadge();

  /* ---------- ローディング画面（モフモフ子ねこ）を隠す ---------- */
  // はじめはゆっくり、すぐ戻ってきたときは短く。タップすればすぐ始められる。
  (function () {
    var ls = document.getElementById('loadingScreen');
    if (!ls) return;
    var gone = false;
    function hide() {
      if (gone) return;
      gone = true;
      ls.classList.add('is-hidden');
      setTimeout(function () { if (ls.parentNode) ls.parentNode.removeChild(ls); }, 500);
    }
    ls.addEventListener('click', hide);
    setTimeout(hide, Math.max(0, (recent ? 350 : 1100) - (Date.now() - APP_START)));
  })();
})();
