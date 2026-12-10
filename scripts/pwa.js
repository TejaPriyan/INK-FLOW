/**
 * Build-time helpers for offline support. vite.config.js uses them to emit sw.js next to the
 * bundle; the tests use them to run the service worker in a sandbox.
 *
 * The service worker precaches EVERYTHING the build produced (app, styles, all Web Worker
 * files, icons, manifest), so every mode works offline after the first visit, not just the
 * parts that happened to be used online. Files are served cache-first; a new build has a
 * new cache name derived from full asset contents (including index.html and public/), so
 * returning visitors pick up every release cleanly without breaking active lazy chunks.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Fallback list of files from public/ copied verbatim into dist/. */
export const PUBLIC_FILES = [
  'manifest.webmanifest',
  'favicon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
];

const IGNORED_PUBLIC = new Set(['.DS_Store', 'Thumbs.db', '.gitkeep']);

/**
 * Recursively discovers all files in a `public/` directory as POSIX relative paths.
 * Falls back to PUBLIC_FILES if the directory does not exist.
 * @param {string} publicDir
 * @returns {string[]}
 */
export function discoverPublicFiles(publicDir) {
  if (!publicDir || !existsSync(publicDir)) return [...PUBLIC_FILES];
  const found = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_PUBLIC.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) found.push(rel);
    }
  };
  walk(publicDir, '');
  found.sort();
  return found;
}

/**
 * The list of URLs to precache, relative to sw.js.
 * @param {string[]} bundleFiles file names of the build output
 * @param {string[]} [publicFiles] files copied from public/
 */
export function precacheList(bundleFiles, publicFiles = PUBLIC_FILES) {
  const skip = (f) => f === 'sw.js' || f.endsWith('.map') || f.endsWith('.DS_Store');
  const list = ['./', 'index.html', ...bundleFiles.filter((f) => !skip(f)), ...publicFiles];
  return [...new Set(list)];
}

/**
 * Computes a deterministic 10-char cache version hash from the asset manifest, every bundle
 * file's contents (including unhashed files such as index.html), and every public file's bytes.
 * @param {{
 *   assets: string[],
 *   bundle?: Record<string, { code?: string, source?: string | Uint8Array }>,
 *   publicFiles?: string[],
 *   publicDir?: string,
 * }} opts
 */
export function computeSwVersion({ assets, bundle = {}, publicFiles = PUBLIC_FILES, publicDir = '' }) {
  const hash = createHash('sha256').update(assets.join('\n'));
  for (const name of Object.keys(bundle).sort()) {
    if (name === 'sw.js' || name.endsWith('.map')) continue;
    const item = bundle[name];
    hash.update('\0B:').update(name).update('\0');
    if (item && typeof item.code === 'string') hash.update(item.code);
    else if (item && item.source !== undefined) hash.update(item.source);
  }
  if (publicDir) {
    for (const file of [...publicFiles].sort()) {
      const full = join(publicDir, file);
      if (existsSync(full)) {
        hash.update('\0P:').update(file).update('\0').update(readFileSync(full));
      }
    }
  }
  return hash.digest('hex').slice(0, 10);
}

/**
 * Source text of the service worker.
 * @param {{version: string, assets: string[]}} options
 */
export function serviceWorkerSource({ version, assets }) {
  return `/* InkFlow service worker, generated at build time. Do not edit. */
const CACHE = 'inkflow-${version}';
const SHARE_CACHE = 'inkflow-share';
const ASSETS = ${JSON.stringify(assets, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => {
        // Take over immediately on first install; on updates wait for user-triggered reload
        // so open tabs never lose lazy-loaded worker chunks from the previous cache.
        if (!self.registration || !self.registration.active) return self.skipWaiting();
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith('inkflow-') && n !== CACHE && n !== SHARE_CACHE)
            .map((n) => caches.delete(n))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === 'POST' && url.searchParams.has('share-target')) {
    event.respondWith(handleShareTarget(request));
    return;
  }
  if (request.method !== 'GET') return;
  event.respondWith(respond(request));
});

async function handleShareTarget(request) {
  try {
    const form = await request.formData();
    const file = form.get('image');
    if (file) {
      const cache = await caches.open(SHARE_CACHE);
      await cache.put(
        './__shared_image__',
        new Response(file, { headers: { 'Content-Type': file.type || 'image/png' } })
      );
      return Response.redirect('./?shared=1', 303);
    }
  } catch {
    // Fall through to app root if share payload could not be parsed.
  }
  return Response.redirect('./', 303);
}

async function respond(request) {
  const cache = await caches.open(CACHE);
  // ?debug, ?shared=1 and other query strings must not defeat the cache
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  try {
    const response = await fetch(request);
    // Only cache complete 200 responses (skips 206 Partial Content, 204, opaque 0, errors)
    if (response && response.status === 200) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    if (request.mode === 'navigate') {
      const shell = (await cache.match('./index.html')) || (await cache.match('./'));
      if (shell) return shell;
    }
    return Response.error();
  }
}
`;
}
