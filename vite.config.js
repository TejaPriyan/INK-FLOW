import { defineConfig } from 'vite';
import { join } from 'node:path';
import { computeSwVersion, discoverPublicFiles, precacheList, serviceWorkerSource } from './scripts/pwa.js';

/** Emits sw.js: a service worker that precaches the whole build for offline use. */
function offlineSupport() {
  return {
    name: 'inkflow-offline-support',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const publicDir = join(process.cwd(), 'public');
      const publicFiles = discoverPublicFiles(publicDir);
      const assets = precacheList(Object.keys(bundle), publicFiles);
      const version = computeSwVersion({ assets, bundle, publicFiles, publicDir });
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: serviceWorkerSource({ version, assets }),
      });
    },
  };
}

// A relative base lets the production build work from any sub-path
// (GitHub Pages project sites, plain folders, static hosts).
export default defineConfig({
  base: './',
  plugins: [offlineSupport()],
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
  worker: {
    format: 'es',
  },
});
