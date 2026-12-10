/**
 * Progressive-web-app glue:
 *   - Safe update lifecycle: shows a persistent "Reload now" toast button when a new
 *     service worker is waiting, then sends `SKIP_WAITING` and reloads cleanly (never
 *     deletes lazy worker chunks out from under an open tab!)
 *   - Fixes `hadController` bug on subsequent updates in long-lived tabs
 *   - Wires the Install button to `beforeinstallprompt`
 */

export function setupPwa({ toast, installButton = null, enable = false }) {
  setupInstallPrompt(installButton);
  if (!enable || !('serviceWorker' in navigator)) return;

  let controlled = Boolean(navigator.serviceWorker.controller);
  let reloading = false;

  const promptReload = (waiting) => {
    toast('A new version of InkFlow is ready.', {
      type: 'info',
      timeout: 0,
      action: {
        label: 'Reload now',
        onClick: () => {
          reloading = true;
          waiting.postMessage({ type: 'SKIP_WAITING' });
        },
      },
    });
  };

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) {
      window.location.reload();
      return;
    }
    if (controlled) {
      toast('InkFlow was updated.', {
        type: 'info',
        timeout: 0,
        action: { label: 'Reload', onClick: () => window.location.reload() },
      });
    } else {
      controlled = true;
      toast('InkFlow is ready to work offline.', { type: 'success' });
    }
  });

  const register = async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      if (reg.waiting && controlled) promptReload(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            promptReload(next);
          }
        });
      });
    } catch (err) {
      console.warn('Offline support is unavailable:', err && err.message);
    }
  };

  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

function setupInstallPrompt(button) {
  if (!button) return;
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event;
    button.hidden = false;
  });
  button.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    try {
      await deferred.userChoice;
    } finally {
      deferred = null;
      button.hidden = true;
    }
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    button.hidden = true;
  });
}
