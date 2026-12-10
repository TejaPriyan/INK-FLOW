import { App } from './app.js';
import { setupPwa } from './pwa.js';
import { toast } from './ui/toast.js';

const app = new App();
app.start();

const params = new URLSearchParams(window.location.search);

// Offline support is on for production builds. `?sw` switches it on elsewhere (testing).
setupPwa({
  toast,
  installButton: document.querySelector('#btn-install'),
  enable: Boolean(import.meta.env && import.meta.env.PROD) || params.has('sw'),
});

// `?debug` exposes the app on window for manual poking in the console.
if (params.has('debug')) window.__inkflow = app;
