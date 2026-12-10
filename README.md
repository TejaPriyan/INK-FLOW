# InkFlow

[![Live on Vercel](https://img.shields.io/badge/Live-inkflowdraw.vercel.app-000000?logo=vercel&logoColor=white)](https://inkflowdraw.vercel.app/)
[![Deploy to GitHub Pages](https://github.com/TejaPriyan/INK-FLOW/actions/workflows/deploy.yml/badge.svg)](https://github.com/TejaPriyan/INK-FLOW/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)
[![PWA Offline Ready](https://img.shields.io/badge/PWA-Offline%20Ready-6b3fe0.svg)](https://inkflowdraw.vercel.app/)

**Upload an image and watch it draw itself.** Six distinct artistic modes running 100% in your browser — nothing is uploaded, nothing is tracked, and after the first visit it works completely offline.

👉 **Live App:** **[https://inkflowdraw.vercel.app](https://inkflowdraw.vercel.app/)** *(GitHub Pages mirror: [tejapriyan.github.io/INK-FLOW](https://tejapriyan.github.io/INK-FLOW/))*

![InkFlow drawing a portrait across modes](docs/demo.gif)

![The InkFlow studio interface](docs/screenshot.png)

---

## Six Artistic Drawing Modes

| Mode | What it does | How it works |
| --- | --- | --- |
| **1. Sketch Replay** | Traces outlines stroke by stroke in **Ink**, **Fountain pen**, **Marker** (translucent overlapping), **Pencil**, **Charcoal**, **Brush pen**, and **Chalk** across 6 paper surfaces. | Scharr 3×3 gradient, bilinear NMS, L-elbow thinning, Taubin non-shrinking smoothing, closed-loop RDP, 2-opt stroke ordering with seam rotation, Perlin hand wobble. |
| **2. Artist Portrait** | Draws portraits like a real fine-art sketch artist — light construction lines → crisp eyes/nose/lips/hair contours → **3-tier directional cross-hatching** (preserving paper-white highlights) → deep shadow accents → optional **white chalk highlights**, animated with an **Artist Hand + Fountain Pen**. | Highlight-preserving portrait tone curve, smoothed structure tensor, **Classic cross-hatch**, **Contour form-flow**, and **Parallel engraving** shading ordered patch-by-patch from the face outward across 5 mediums (*Fountain pen*, *Graphite*, *Blue ballpoint*, *Sanguine/Sepia*, *Charcoal & white chalk*). |
| **3. Painter** | Repaints photos like a fine-art studio artist in **Alla Prima Oil**, **Bristle Brush** (multi-filament brush hairs), **Heavy Impasto** (3D ridges), **Palette Knife** (flat chiseled slabs), **Watercolor Wash**, **Matte Gouache**, and **Soft Pastel**, with optional **Charcoal Underdrawing**, **Studio Color Harmony**, and a live **Paintbrush cursor** dipped in each stroke's colour. | Upgraded Hertzmann painterly solver with smoothed structure tensors, bidirectional error-peak growth, perceptual redmean colour distance, exact union anti-aliasing, and fast charcoal underdrawing extraction. |
| **4. One-Line** | One unbroken continuous line that never lifts — closer winding means darker tone — in **Solid**, **Translucent**, or **Luminous glow** ink styles. | Over-relaxed weighted Lloyd stippling (`ω = 1.45`), `K = 16` nearest-neighbour + 2-opt + Or-opt travelling-salesman tour, centripetal Catmull-Rom spline smoothing. |
| **5. String Art** | Continuous thread wound across 150–300 nails on a circle or square in **Black**, **Sepia**, **White**, **CMY**, or **RGB** thread. | Multiplicative shading model matching Canvas 2D, inner-hull image mapping, circular masked auto-levels, collinear square-side chord skip, and incremental continuation when increasing line count. |
| **6. Whiteboard** | An inclusive artist hand with a marker doodles the outline, then the original colours bloom in via **Wipe**, **Fade**, **Radial bloom**, or **Sweep**. | Shared Sketch contour worker with grounded contact-shadow vector hand sprites (*Light*, *Medium*, *Deep*, *Cartoon glove*) and smooth off-stage exit. |

![Finished drawings across InkFlow modes](docs/modes.png)

---

## Exports & Maker Tools

| Format | Modes | Highlights |
| --- | --- | --- |
| **PNG Image** | All 6 | `1×`, `2×`, or `3×` sharpness; finished drawing or current timeline frame; optional **transparent background**; Save file or **Copy to clipboard**. |
| **SVG Vector** | Sketch, Portrait, Painter, One-Line, String Art | Static vector, **CSS self-drawing animated SVG** (respects `prefers-reduced-motion`), or **Plotter / Laser-ready inline SVG** (AxiDraw, Cricut, LightBurn). Includes nail pins on String Art. |
| **Animated GIF** | All 6 | Encoded off-thread (`gif.worker.js`) with compact dynamic Global Color Tables, variance-weighted median cut, optional Bayer 4×4 dithering, and flat open-addressed LZW. |
| **Video (MP4 / WebM)** | All 6 | `720p` or `1080p` H.264 / WebM with **Original**, **Square (1:1)**, **Vertical (9:16 Reels/Shorts)**, and **Widescreen (16:9)** framing. |
| **Printable Nail List (PDF)** | String Art | **A4** or **US Letter**, accurate circle/square numbering diagram, thread colour swatches, estimated physical thread length (`m` & `ft`), and winding steps. |
| **1:1 Nail Drilling Template (PDF)** | String Art | Full-scale printable template tiled across A4/US Letter pages with alignment crosshairs and a **5.0 cm physical scale check bar**. |
| **Nail Order (CSV & TXT)** | String Art | RFC 4180 CSV (`thread,step,from_nail,to_nail`) and plain-text winding guide with thread length estimates. |

---

## Interactive Stage & Keyboard Shortcuts

- **Zoom & Pan:** Scroll wheel, pinch-to-zoom, toolbar buttons, or drag when zoomed in (`0` resets zoom).
- **Hold to Compare:** Hold **Compare** (or `C`) to peek at the original photo underneath.
- **Theater Mode:** Press `F` (or click the expand icon) to hide chrome and watch full-bleed.
- **Camera Capture:** Built-in webcam modal with **Front / Rear camera flip** on mobile & tablets.
- **Mobile & OS Integration:** Supports PWA install, OS *"Open with InkFlow"* (`file_handlers`), and mobile Share Sheet (`share_target`).

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `R` | Restart drawing |
| `L` | Toggle loop playback |
| `End` | Jump to finished drawing |
| `←` / `→` | Scrub back / forward (hold `Shift` for bigger steps) |
| `1` – `6` | Switch drawing mode |
| `C` (hold) | Compare with original photo |
| `0` | Reset stage zoom |
| `F` | Toggle theater view |
| `P` | Toggle pen / brush / hand cursor |
| `Esc` | Close export menu, camera modal, or mobile controls sheet |

---

## Run Locally

Requires [Node.js](https://nodejs.org/) 18 or newer.

```bash
git clone https://github.com/TejaPriyan/INK-FLOW.git
cd INK-FLOW
npm ci
npm run dev        # development server at http://localhost:5173
npm test           # 106 unit tests via node --test (zero extra test frameworks)
npm run build      # production build in dist/ (generates sw.js)
npm run preview    # serve dist/ locally with offline PWA service worker active
```

Add `?debug` (`http://localhost:5173/?debug`) to expose the running app instance on `window.__inkflow`.

---

## Deploy to GitHub Pages

InkFlow is a zero-backend static site built with `base: './'`, so it runs cleanly from any subpath (including `https://tejapriyan.github.io/INK-FLOW/`) or custom domain.

- **Automatic (GitHub Actions):** [.github/workflows/deploy.yml](.github/workflows/deploy.yml) runs `npm test` and `npm run build` on pull requests and pushes to `main`, and automatically publishes `dist/` to GitHub Pages on `main`.
- **Other static hosts:** Deploy the `dist/` folder directly to Netlify, Cloudflare Pages, Vercel, or any static file host — no rewrites or environment variables required.

---

## Project Layout

```text
index.html              Application shell & zero-flash theme boot
public/                 PWA manifest (file_handlers + share_target), icons, 271-byte favicon
scripts/pwa.js          Build-time service worker generator & content-hash helper
vite.config.js          Vite config + offline service-worker plugin
src/
  main.js, app.js       Entry point and main application controller
  core/                 Zero-DOM typed-array algorithms & codecs (canny, tracePaths, simplify,
                        order, hatch, painter, stipple, tsp, spline, stringArt, gif, tone, noise)
  engine/               Unified Drawing IR, snapshot Renderer, Playback clock, procedural textures,
                        Path2D vector cursors (marker hand, fountain-pen hand, live paintbrush)
  modes/                6 self-contained modes: sketch, portrait, painter, oneline, string, whiteboard
  workers/              6 dedicated ES Web Workers (sketch, portrait, paint, tsp, string, gif)
  export/               PNG, SVG, GIF, Video, Nail List CSV/TXT, and pure-ASCII PDF writers
  ui/                   Sidebar, controls, tabs, stage zoom/pan, timeline, webcam, toasts, settings
  pwa.js                Service worker registration, safe SKIP_WAITING reload prompt, install CTA
tests/                  106 unit tests via Node's native test runner
docs/                   Architecture reference and README media
```

---

## Documentation & Community

- [Architecture Guide](docs/ARCHITECTURE.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
- [Security & Privacy Policy](SECURITY.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE) © 2026 InkFlow contributors.
