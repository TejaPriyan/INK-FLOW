# Changelog

All notable changes to **InkFlow** are documented here.

## [0.5.0] - 2026-12-10

### Added
- **New 6th Mode — Artist Portrait (`portrait`):** Multi-stage fine-art ink & graphite portrait engine (`src/core/hatch.js`, `src/workers/portrait.worker.js`, `src/modes/portrait.js`) that draws structural guide contours, crisp facial features & flowing hair, 3-tier directional shading (**Classic cross-hatch**, **Contour form-flow**, and **Parallel engraving**), deep shadow accents, and optional **white chalk highlights** on toned kraft paper — animated live with an **Artist Hand + Fountain Pen** cursor.
- **Real-Painter Studio Tools (`painter`):**
  - **Bristle Brush** medium (multi-filament hog-bristle strokes offset along the stroke normal).
  - **Palette Knife** medium (bold flat-capped impasto slabs with cast shadows and bright knife-edge highlights).
  - **Heavy Impasto** (3D sculpted paint ridges), **Watercolor Wash** (multiply glazes), **Matte Gouache**, and rebuilt zero-freeze **Soft Pastel** with `pastel-paper` tooth overlay.
  - **Charcoal Underdrawing** toggle (sketches loose artist guide contours before painting, plus crisp ink accents on Watercolor for Line & Wash).
  - **Live Artist Paintbrush cursor** (`src/engine/sprites.js`) whose bristle tip dips dynamically into each stroke's live paint colour and diameter.
  - **Studio Color Harmony** glazing moods (*Natural photo*, *Golden Rembrandt*, *Nordic twilight*, *Impressionist vivid*, *Old Master muted*).
- **Sketch, One-Line, String Art & Whiteboard Upgrades:**
  - **Sketch:** Authentic translucent overlapping Marker, plus **Fountain pen**, **Charcoal**, and **Brush pen**; **Toned kraft** & **Vintage parchment** papers; off-thread `sketch.worker.js`.
  - **One-Line:** **Solid / Translucent / Luminous glow** line styles, `K=16` TSP with Or-opt polish, over-relaxed Lloyd stippling (`ω=1.45`), and **Gold on obsidian** preset.
  - **String Art:** Multiplicative shading model matching Canvas 2D, 3×-faster CMY/RGB per-thread candidate caching, inner-hull photo mapping (recovers the 26% lost border), circular masking before auto-levels, square-frame collinear chord skip, **incremental continuation** when increasing line count, and **Sepia** thread palette.
  - **Whiteboard:** **Radial bloom** colour reveal, inclusive **Hand styles** (`light`, `medium`, `deep`, `cartoon glove`), grounded contact shadow, wobble control, and clean off-stage hand exit.
- **Export & Maker Pack Upgrades:**
  - **1:1 Printable Nail Drilling Template PDF** (`buildNailTemplatePdf`) tiled across A4 or US Letter pages with alignment crosshairs and a 5.0 cm physical calibration scale bar.
  - Physical **thread length estimator** (metres & feet) + A4/US Letter selector + colour swatches in String Art PDF/TXT.
  - **SVG Export** expanded to Portrait, String Art (with nail markers), and Painter; added **Plotter / Laser inline mode** (AxiDraw/Cricut/LightBurn) and transparent background toggle.
  - **GIF Export** offloaded to `gif.worker.js` with compact dynamic Global Color Tables, variance-weighted median cut, flat open-addressed LZW hash table, and optional Bayer 4×4 dithering.
  - **Video & PNG Export:** H.264 Level 4.0/5.0 codec selection, social aspect framing (`Original`, `1:1`, `9:16`, `16:9`), transparent PNG, current-frame PNG capture, Clipboard copy, and Web Share API support.
- **Interactive Stage, Webcam & PWA:**
  - **Zoom & Pan** (wheel/pinch/buttons/`0`), **Hold-to-Compare** original photo (`C`), **Theater mode** (`F`), **Loop toggle** (`L`), **Jump to finish** (`End`), **Toggle cursor** (`P`), and **Front/Rear webcam flip**.
  - Safe `SKIP_WAITING` PWA update banner, full-content SW cache hashing (busts on `index.html` changes), OS `file_handlers` & mobile `share_target`, and stripped C2PA bloat from `favicon.svg` (7.9 KB → 271 bytes).
- **Tests & CI:** Expanded unit test suite from 84 to **106 tests**; added PR test/build checks to GitHub Actions.

### Fixed
- **Soft Pastel tab freeze:** Replaced per-style grain `CanvasPattern` generation in Painter with fast multi-pass pastel strokes + global `pastel-paper` overlay, and added a hard >32 grain-style safety cap in `Renderer`.
- **Core algorithms:** Fixed Canny hysteresis row-wrap bug, horizontal blur clamp on wide strips, `percentile` upper-bound overshoot, `resamplePolyline` 1-point collapse, `catmullRom` zero-spacing guard, `makeSampler` zero-density prefix bias, TSP negative-coordinate grid & 4-city 2-opt, `packLayers` modulo-256 RGB wraparound, and `ImageBitmap`/temp-canvas GPU memory leaks.
- **Export & UI:** Fixed non-looping GIFs omitting `NETSCAPE2.0`, RFC 4180 CSV escaping, square String Art PDF diagram copy & empty-thread crashes, XML control-char & colour sanitization in SVG, `Settings` resistance to corrupted localStorage primitives/arrays, and `Playback` state emission across the `ended` boundary.

## [0.4.0] - Initial Baseline
- Core 5 modes (Sketch Replay, Painter, One-Line, String Art, Whiteboard), Canvas 2D playback engine, basic PNG/SVG/GIF/Video/PDF exports, and offline PWA support.
