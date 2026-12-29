// このファイルを置いた場所（例 / や /glowup-posture-app/k3x…/）。GitHub Pages のようなサブパスでも動くよう、パスはすべてここから作る
const BASE = new URL('./', self.location.href).pathname;
// 同じドメインに別のアプリ（例 github.io のマイページ）があっても混ざらないよう、/ 以外では置き場の名前に場所を付ける
// （/ のときは今までと同じ名前＝今の端末に保存済みのモデルをそのまま使う）
const TAG = BASE === '/' ? '' : '@' + BASE;
const CACHE = 'glowup-shell-v4' + TAG;
// 姿勢推定のモデル・WASM 用の置き場（アプリの版を上げても消さない）。更新後にネットがない所でも検出できるように
const MODELS = 'glowup-models-v1' + TAG;
// WASM（分析を動かす部品）はライブラリ（@mediapipe/tasks-vision）の版と組。版ごとに置き場を分け、版を上げたら古い置き場は消す。
// ※ package.json の版を上げたら、ここも合わせる（npm run check の check-sw で確かめる）
const WASM_VERSION = '0.10.21';
const WASM_CACHE = 'glowup-wasm-' + WASM_VERSION + TAG;
// アプリの画面（index.html など）をネットに取りに行くとき、待つのはここまで。端末に保存があればそれを使う（電波が弱い所で開くのが止まらないように）
const SHELL_WAIT_MS = 4000;
// 版を分ける前の置き場（MODELS）に入っている WASM の版。今の版と同じときだけ、ネットがないときの代わりに使う（版の食い違いを防ぐ）
const LEGACY_WASM_VERSION = '0.10.21';

const MEDIA = BASE + 'mediapipe/';
const ASSETS = BASE + 'assets/';
const MODEL_FULL = MEDIA + 'pose_landmarker_full.task';

/** このアプリ（この場所）の置き場か。ほかのアプリ・別の場所に置いた版の置き場は消さない */
function ownCache(key) {
  if (!key.startsWith('glowup-')) return false;
  return TAG ? key.endsWith(TAG) : !key.includes('@');
}

/**
 * 本物のモデルファイルか。公開先によっては、ないファイルにも index.html を 200 で返すので、
 * HTML を「モデル」として保存してずっと使い続けないように、種類（HTML でない）と大きさ（1MB 以上）を確かめる。
 */
function looksLikeModel(response) {
  if (!response || !response.ok) return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (type.includes('text/html')) return false;
  const len = Number(response.headers.get('content-length') || 0);
  return !(len > 0 && len < 1000000);
}

/** モデルを取りに行き、本物なら置き場に入れる（大きさが分からないときは中身を読んで確かめる） */
async function fetchModel(request) {
  const response = await fetch(request);
  if (!looksLikeModel(response)) return response;
  if (!Number(response.headers.get('content-length') || 0)) {
    const blob = await response.clone().blob();
    if (blob.size < 1000000) return response;
  }
  const copy = response.clone();
  caches.open(MODELS).then((cache) => cache.put(request, copy)).catch(() => undefined);
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([BASE, BASE + 'index.html', BASE + 'manifest.webmanifest'])));
  // モデルは先読みしておく（待たない・失敗しても入れ替えは止めない）
  caches.open(MODELS)
    .then(async (cache) => {
      const hit = await cache.match(MODEL_FULL);
      if (!hit || !looksLikeModel(hit)) await fetchModel(new Request(MODEL_FULL));
    })
    .catch(() => undefined);
  // WASM も先読み（SIMD 版。待たない・失敗しても止めない）
  caches.open(WASM_CACHE)
    .then(async (cache) => {
      for (const path of [MEDIA + 'wasm/vision_wasm_internal.js', MEDIA + 'wasm/vision_wasm_internal.wasm']) {
        const hit = await cache.match(path);
        if (hit && looksLikeWasm(path, hit)) continue;
        const response = await fetch(new Request(path));
        if (looksLikeWasm(path, response)) await cache.put(path, response);
      }
    })
    .catch(() => undefined);
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => ownCache(key) && key !== CACHE && key !== MODELS && key !== WASM_CACHE).map((key) => caches.delete(key)))),
  );
  self.clients.claim();
});

/** 本物の WASM／読み込み用 JS か（ないファイルの代わりの HTML を保存しない。.wasm は 1MB 以上） */
function looksLikeWasm(pathname, response) {
  if (!response || !response.ok) return false;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (type.includes('text/html')) return false;
  if (pathname.endsWith('.wasm')) {
    const len = Number(response.headers.get('content-length') || 0);
    return !(len > 0 && len < 1000000);
  }
  return true;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // この場所の外（同じドメインの別のアプリなど）は扱わない
  if (!url.pathname.startsWith(BASE)) return;
  // モデル（.task）はファイル名ごとに中身が決まっているので、端末にあればそれを使う（毎回 9MB を取り直さない）
  if (url.pathname.startsWith(MEDIA) && url.pathname.endsWith('.task')) {
    event.respondWith(
      caches.open(MODELS).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit && looksLikeModel(hit)) return hit;
        // 前に HTML などを保存してしまっていたら消して取り直す
        if (hit) await cache.delete(request);
        return fetchModel(request);
      }),
    );
    return;
  }
  // WASM（.wasm と読み込み用の .js）も、端末にあればそれを使う（ネットを待たない）。版ごとの置き場なので、古い版と混ざらない
  if (url.pathname.startsWith(MEDIA)) {
    event.respondWith(
      caches.open(WASM_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit && looksLikeWasm(url.pathname, hit)) return hit;
        if (hit) await cache.delete(request);
        try {
          const response = await fetch(request);
          if (looksLikeWasm(url.pathname, response)) {
            const copy = response.clone();
            cache.put(request, copy).catch(() => undefined);
          }
          return response;
        } catch (err) {
          // 古い置き場（版を分ける前）に残っていれば使う
          if (WASM_VERSION === LEGACY_WASM_VERSION) {
            const old = await caches.open(MODELS).then((c) => c.match(request));
            if (old && looksLikeWasm(url.pathname, old)) return old;
          }
          throw err;
        }
      }),
    );
    return;
  }
  // ビルドした資産（/assets/。名前にハッシュが付き中身は変わらない）は、端末にあればそれを使う（古い index.html と古い資産がそろう）
  if (url.pathname.startsWith(ASSETS)) {
    event.respondWith(cacheFirstAsset(request));
    return;
  }
  // 画面のファイル：ネット優先。ただし SHELL_WAIT_MS 待っても返事がなく、端末に保存があればそれを使う（ネットの返事はあとで保存し直す）
  event.respondWith(networkFirst(request, isPage(request, url)));
});

/** ページそのもの（index.html）か。ページ以外の取得では、HTML の返事を中身として使わない・保存しない */
function isPage(request, url) {
  return request.mode === 'navigate' || url.pathname === BASE || url.pathname.endsWith('.html');
}

/** 中身として使ってよい返事か（ページ以外で HTML が返ったら、ないファイルの代わりの index.html とみなす） */
function usable(response, page) {
  if (!response || !response.ok) return false;
  if (page) return true;
  return !(response.headers.get('content-type') || '').toLowerCase().includes('text/html');
}

async function cacheFirstAsset(request) {
  const hit = await caches.match(request);
  if (hit && usable(hit, false)) return hit;
  const response = await fetch(request);
  if (usable(response, false)) saveShell(request, response);
  return response;
}

function saveShell(request, response) {
  const copy = response.clone();
  caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
}

function networkFirst(request, page) {
  const cachedCopy = async () => {
    const hit = await caches.match(request);
    if (hit && usable(hit, page)) return hit;
    return page ? caches.match(BASE) : undefined;
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; resolve(res); } };
    const timer = setTimeout(async () => {
      const cached = await cachedCopy();
      if (cached) finish(cached);
    }, SHELL_WAIT_MS);
    fetch(request).then(async (response) => {
      clearTimeout(timer);
      if (usable(response, page)) {
        saveShell(request, response);
        finish(response);
        return;
      }
      // 404 やないファイルの代わりの HTML：端末に保存があればそちらを使う
      const cached = await cachedCopy();
      finish(cached || response);
    }).catch(async (err) => {
      clearTimeout(timer);
      const cached = await cachedCopy();
      if (cached) finish(cached);
      else if (!settled) { settled = true; reject(err); }
    });
  });
}
