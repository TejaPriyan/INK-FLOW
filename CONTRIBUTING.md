# Contributing to InkFlow

Thank you for your interest in contributing to **InkFlow**! Everything in InkFlow is vanilla JavaScript (ES modules), Canvas 2D, and Web Workers with **zero runtime dependencies**, making it fast to hack on and easy to understand.

## Quick Setup

Requires [Node.js](https://nodejs.org/) 18 or newer (Node 20+ recommended).

```bash
git clone https://github.com/TejaPriyan/INK-FLOW.git
cd INK-FLOW
npm ci
npm run dev      # live dev server at http://localhost:5173
```

Add `?debug` (`http://localhost:5173/?debug`) to inspect the live app instance via `window.__inkflow` in browser DevTools.

## Scripts & Quality Gates

```bash
npm test         # runs all unit tests with Node's built-in test runner (no extra framework)
npm run build    # production Vite build + service worker generation (must emit zero warnings)
npm run preview  # preview dist/ locally with offline PWA service worker active
```

Before opening a pull request, make sure:
1. `npm test` passes with **0 failures**.
2. `npm run build` succeeds with **0 Vite warnings** (no accidental worker-module leaks into the main entry chunk).
3. Any new algorithm, mode, or bug fix includes regression tests in `tests/`.
4. Code follows `.editorconfig` (2 spaces, UTF-8, LF line endings) and introduces no runtime dependencies.

## Architecture Overview

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design. In short:

- **`src/core/`** — Pure typed-array image processing, geometry, and encoding algorithms (zero DOM dependencies so they run both in Web Workers and in `node --test`).
- **`src/workers/`** — Dedicated ES module Web Workers for every heavy algorithm (`sketch`, `portrait`, `paint`, `tsp`, `string`, `gif`).
- **`src/engine/`** — Unified timed `Drawing` intermediate representation (`drawOps.js`), incremental snapshot `Renderer`, `Playback` clock, procedural `textures.js`, and vector cursor `sprites.js`.
- **`src/modes/`** — Self-contained mode definitions (`controls`, `presets`, `analyze()`, `build()`).
- **`src/export/`** — PNG, SVG (static/animated/plotter), GIF, Video, and String Art Maker PDF/CSV/TXT exporters.
- **`src/ui/`** — Accessible, framework-free UI controls, stage zoom/pan/compare, timeline, webcam, toasts, and hardened localStorage settings.

### Adding a New Drawing Mode

1. Keep heavy computation in a pure module under `src/core/` with a lightweight binary codec (`src/core/<mode>Codec.js`) and a worker under `src/workers/<mode>.worker.js`.
2. Export a mode descriptor in `src/modes/<mode>.js` with `{ id, label, short, icon, tagline, busyTitle, available, controls, presets, analyze, build }`.
3. Add a 24×24 SVG icon in `src/ui/icons.js`, a light/dark accent variable (`--ink-<mode>`) in `src/style.css`, register the mode in `src/modes/index.js`, and add SVG support in `src/export/index.js` if applicable.
4. Add unit tests in `tests/modes.test.js` and `tests/upgrades.test.js`.

## Reporting Bugs & Suggesting Features

Use the GitHub [Issue Templates](https://github.com/TejaPriyan/INK-FLOW/issues/new/choose) for bug reports and feature proposals. For security issues, see [SECURITY.md](SECURITY.md).
