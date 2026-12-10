# InkFlow Architecture

InkFlow is a zero-dependency client-side creative studio built on **Canvas 2D**, **ES Modules**, and **6 dedicated Web Workers**. Every mode compiles an image into a single unified timed drawing representation (`Drawing`), so live playback, scrubbing, PNG, SVG, GIF, and Video exports are guaranteed to match pixel-for-pixel.

## High-Level Data Flow

```text
Image (Drop / Paste / Webcam / Sample / OS File Handler)
   │
   ▼  loadImage.js (alpha-on-white flatten, sharp SVG rasterisation, GPU cleanup)
Source Image
   │
   ├──► Heavy Stage: mode.analyze(image, params, ctx, prev?)
   │      Runs in a dedicated Web Worker (with cooperative main-thread fallback).
   │      Cached by analysisKey(mode, image, params) — style sliders never re-run analysis.
   │
   ▼
Compact Analysis Object (typed arrays, transferable via binary codecs)
   │
   ├──► Light Stage: mode.build(analysis, params, { image })  [< 10 ms]
   │      Produces a timed Drawing { width, height, background, overlay, styles, ops, cursor }.
   │
   ▼
Unified Drawing IR
   ├──► Live Stage (Renderer + Playback @ 60 fps with snapshot cache)
   ├──► PNG Export (1× / 2× / 3×, finished or current frame, optional transparency)
   ├──► SVG Export (static, CSS self-drawing, or Plotter/Laser inline paths)
   ├──► GIF Export (single-pass render → gif.worker.js median-cut + Bayer + LZW)
   ├──► Video Export (MediaRecorder H.264/WebM with 1:1 / 9:16 / 16:9 social framing)
   └──► String Art Maker Pack (A4/US Letter Nail List PDF, 1:1 Drilling Template PDF, CSV, TXT)
```

## Module Map

### 1. Core Algorithms (`src/core/`)
All modules under `src/core/` operate exclusively on typed arrays (`Float32Array`, `Uint8Array`, `Int32Array`) with **zero DOM dependencies**, enabling execution both in Web Workers and directly inside `node --test`:
- **Image & Tone:** `loadImage.js`, `grayscale.js` (alpha-on-white planes, area-average downscale + bilinear upscale, masked percentiles), `blur.js` (row-major separable box/Gaussian blur), `tone.js` (symmetric unsharp mask + density maps), `noise.js` (seeded PRNG + 2D Perlin/fBm).
- **Contours & Strokes:** `canny.js` (Scharr 3×3 gradient, bilinear-interpolated NMS, bounds-safe hysteresis), `tracePaths.js` (2×2 L-elbow thinning, EMA tangent tracking), `simplify.js` (closed-loop RDP, Taubin non-shrinking smoothing, typed-array Chaikin), `order.js` (nearest-neighbour + closed-loop seam rotation + 2-opt).
- **Artist Portrait:** `hatch.js` (portrait highlight-preserving tone curve, smoothed structure-tensor flow field, 3-tier cross-hatching / contour form-flow / parallel engraving, spatial face-first patch ordering) + `portraitCodec.js`.
- **Painter:** `painter.js` (structure-tensor Hertzmann painterly solver, bidirectional error-peak growth, perceptual redmean distance, colour-drift guard, exact union anti-aliased rasterisation, fast charcoal underdrawing extraction) + `painterCodec.js`.
- **One-Line:** `stipple.js` (over-relaxed Lloyd relaxation `ω=1.45` with hoisted CSR buffers), `tsp.js` (`K=16` grid-indexed neighbours, 2-opt with cached distances, Or-opt relocation), `spline.js` (centripetal Catmull-Rom), `stippleTour.js`.
- **String Art:** `stringArt.js` (multiplicative shading solver, 3×-faster per-thread candidate caching, square collinear-chord skip, incremental resume continuation) + `stringLayout.js`.
- **GIF Encoder:** `gif.js` (dynamic power-of-two Global Color Table, variance-weighted median cut, optional Bayer 4×4 dithering, flat open-addressed LZW hash table, frame differencing).

### 2. Web Workers (`src/workers/`)
To prevent the main UI bundle from pulling in heavy solver code (eliminating Vite mixed-import warnings), each mode imports only lightweight codecs and invokes its worker via `client.js`:
1. `sketch.worker.js` — Sketch Replay & Whiteboard contour analysis
2. `portrait.worker.js` — Artist Portrait contours, flow field & 3-tier hatching
3. `paint.worker.js` — Painter colour preprocessing, stroke solver & underdrawing
4. `tsp.worker.js` — One-Line Lloyd stippling & TSP + Or-opt solver
5. `string.worker.js` — String Art inner-hull target prep & resumable greedy solver
6. `gif.worker.js` — Off-thread GIF quantization & LZW compression

### 3. Rendering Engine (`src/engine/`)
- **`drawOps.js`:** Builds timed stroke/custom ops, zero-copy chunked paths (`buildPathChunks`), `penPosition()`, and live-style `penState()`.
- **`renderer.js`:** Maintains a committed offscreen layer plus a live display overlay, batches compatible opaque strokes with stateful Canvas 2D style tracking, caches periodic snapshots capped strictly within a 96 MB budget (with `0×0` GPU cleanup), and caps per-style grain `CanvasPattern` creation at 32 styles so no mode can ever stall the main thread.
- **`textures.js`:** Scale-invariant procedural paper, kraft, parchment, canvas weave, Belgian linen, cold-press watercolour, toothy `pastel-paper`, chalkboard, and blueprint surfaces.
- **`sprites.js`:** Path2D vector cursors (`drawHandCursor`, `drawFountainCursor`, and live-colour `drawBrushCursor`).
- **`playback.js`:** Deterministic `requestAnimationFrame` clock supporting variable speed (`0.25×`–`16×`), loop playback, seeking, and clean state events.

### 4. Offline PWA (`scripts/pwa.js`, `src/pwa.js`, `vite.config.js`)
At build time, `vite.config.js` discovers every file in `public/` and hashes full bundle + `index.html` + public file bytes into a 10-character cache version. The generated `dist/sw.js` precaches all 6 Web Workers and app assets, waits cleanly for user-triggered `SKIP_WAITING` on updates (never invalidating active lazy worker chunks), guards against caching `206 Partial Content`, and handles mobile Web Share Target uploads.
