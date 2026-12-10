import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { PUBLIC_FILES, precacheList, serviceWorkerSource } from '../scripts/pwa.js';

const ORIGIN = 'https://ink.test';
const BASE = `${ORIGIN}/app/`;

/** Runs the generated service worker against tiny fakes of Cache Storage, fetch and the SW scope. */
function boot(assets, { version = 'v1' } = {}) {
  const store = new Map(); // cache name -> Map(url -> Response)
  const calls = { skip: 0, claim: 0, network: [] };
  const state = { online: true, pages: {} };
  const listeners = {};

  class FakeRequest {
    constructor(input, init = {}) {
      this.url = new URL(typeof input === 'string' ? input : input.url, `${BASE}sw.js`).href;
      this.method = init.method || 'GET';
      this.mode = init.mode || 'cors';
    }
  }
  class FakeResponse {
    constructor(body, { status = 200 } = {}) {
      this.body = body;
      this.status = status;
      this.ok = status >= 200 && status < 300;
    }
    clone() {
      return new FakeResponse(this.body, { status: this.status });
    }
    static error() {
      const r = new FakeResponse(null, { status: 0 });
      r.isError = true;
      return r;
    }
  }
  const key = (req, ignoreSearch) => {
    const u = new URL(typeof req === 'string' ? new FakeRequest(req).url : req.url);
    if (ignoreSearch) u.search = '';
    return u.href;
  };
  const fakeFetch = async (req) => {
    const request = typeof req === 'string' ? new FakeRequest(req) : req;
    calls.network.push(request.url);
    if (!state.online) throw new TypeError('offline');
    const body = state.pages[key(request, true)];
    return body === undefined ? new FakeResponse('', { status: 404 }) : new FakeResponse(body);
  };
  const openCache = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const entries = store.get(name);
    return {
      async addAll(requests) {
        for (const r of requests) {
          const res = await fakeFetch(r);
          if (!res.ok) throw new Error(`cannot cache ${r.url}`);
          entries.set(key(r, false), res);
        }
      },
      async put(req, res) {
        entries.set(key(req, false), res);
      },
      async match(req, opts = {}) {
        const wanted = key(req, Boolean(opts.ignoreSearch));
        for (const [k, v] of entries) if (key(k, Boolean(opts.ignoreSearch)) === wanted) return v;
        return undefined;
      },
    };
  };
  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type, fn) => { listeners[type] = fn; },
      skipWaiting: () => { calls.skip++; },
      clients: { claim: async () => { calls.claim++; } },
    },
    caches: {
      open: async (name) => openCache(name),
      keys: async () => [...store.keys()],
      delete: async (name) => store.delete(name),
    },
    Request: FakeRequest,
    Response: FakeResponse,
    fetch: fakeFetch,
    URL,
    Promise,
  };
  vm.runInNewContext(serviceWorkerSource({ version, assets }), sandbox);

  const lifecycle = async (type) => {
    let pending = Promise.resolve();
    listeners[type]({ waitUntil: (p) => { pending = p; } });
    await pending;
  };
  const request = (url, init) => {
    const req = new FakeRequest(url, init);
    let response = null;
    listeners.fetch({ request: req, respondWith: (p) => { response = Promise.resolve(p); } });
    return response;
  };
  for (const asset of assets) state.pages[key(asset, true)] = `content of ${asset}`;
  return { store, calls, state, lifecycle, request, listeners };
}

const ASSETS = precacheList(['assets/app-abc123.js', 'assets/app-def456.css', 'assets/paint.worker-789.js', 'assets/tsp.worker-aaa.js', 'sw.js', 'assets/app-abc123.js.map']);

test('precache list: shell first, no duplicates, no source maps, includes workers and icons', () => {
  assert.equal(ASSETS[0], './');
  assert.ok(ASSETS.includes('index.html'));
  assert.ok(ASSETS.includes('assets/paint.worker-789.js'), 'worker files are cached too, so every mode works offline');
  assert.ok(!ASSETS.includes('sw.js') && !ASSETS.some((f) => f.endsWith('.map')));
  for (const file of PUBLIC_FILES) assert.ok(ASSETS.includes(file), `${file} is precached`);
  assert.equal(new Set(ASSETS).size, ASSETS.length);
  assert.deepEqual(precacheList(['index.html', 'index.html']).filter((f) => f === 'index.html').length, 1);
});

test('service worker: install precaches everything and takes over; activate removes only old InkFlow caches', async () => {
  const sw = boot(ASSETS, { version: 'v2' });
  await sw.lifecycle('install');
  const cache = sw.store.get('inkflow-v2');
  assert.equal(cache.size, ASSETS.length, 'every asset is in the new cache');
  assert.ok([...cache.keys()].includes(`${BASE}assets/paint.worker-789.js`));
  assert.equal(sw.calls.skip, 1, 'the new version does not wait for old tabs to close');

  sw.store.set('inkflow-v1', new Map([['x', 1]]));
  sw.store.set('someone-elses-cache', new Map());
  await sw.lifecycle('activate');
  assert.deepEqual([...sw.store.keys()].sort(), ['inkflow-v2', 'someone-elses-cache']);
  assert.equal(sw.calls.claim, 1);
});

test('service worker: install fails (and so does not activate) when a file cannot be fetched', async () => {
  const sw = boot(ASSETS);
  delete sw.state.pages[`${BASE}assets/app-def456.css`];
  await assert.rejects(() => sw.lifecycle('install'), /cannot cache/);
  assert.equal(sw.calls.skip, 0);
});

test('service worker: cache first, ignoring query strings, with no network needed', async () => {
  const sw = boot(ASSETS);
  await sw.lifecycle('install');
  sw.calls.network.length = 0;
  sw.state.online = false;
  const res = await sw.request(`${BASE}assets/app-abc123.js`);
  assert.equal(res.body, 'content of assets/app-abc123.js');
  const withQuery = await sw.request(`${BASE}?debug`, { mode: 'navigate' });
  assert.equal(withQuery.body, 'content of ./', 'the page loads offline even with ?debug');
  assert.equal(sw.calls.network.length, 0, 'nothing touched the network');
});

test('service worker: unknown same-origin files are fetched and remembered; offline navigation falls back to the shell', async () => {
  const sw = boot(ASSETS);
  await sw.lifecycle('install');
  sw.state.pages[`${BASE}extra.json`] = '{"a":1}';
  const first = await sw.request(`${BASE}extra.json`);
  assert.equal(first.body, '{"a":1}');
  await new Promise((r) => setImmediate(r));
  sw.state.online = false;
  assert.equal((await sw.request(`${BASE}extra.json`)).body, '{"a":1}', 'now served from the cache');

  const page = await sw.request(`${BASE}some/other/page`, { mode: 'navigate' });
  assert.equal(page.body, 'content of index.html', 'offline navigation shows the app');
  const missing = await sw.request(`${BASE}never-cached.png`);
  assert.equal(missing.isError, true, 'other offline misses are plain network errors');
});

test('service worker: leaves other origins and non-GET requests alone', async () => {
  const sw = boot(ASSETS);
  await sw.lifecycle('install');
  assert.equal(sw.request('https://elsewhere.test/x.js'), null);
  assert.equal(sw.request(`${BASE}assets/app-abc123.js`, { method: 'POST' }), null);
});
