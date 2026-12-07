<div align="center">

# Subuh — Rumah 3D & Cahaya Vignette

**A 165+ FPS first-person WebGL2 atmospheric explorer set inside a two-story Indonesian/suburban home — from 05:05 Subuh blue hour to golden sunrise god-rays, copper dusk, real-time Open-Meteo weather shaders, and an Outlast-style Handycam optical zoom.**

[![Play Live Demo](https://img.shields.io/badge/Play%20Live%20Demo-GitHub%20Pages-254580?style=for-the-badge&logo=github)](https://katsugtgz.github.io/subuh-rumah-3d/)
[![Deploy Demo to GitHub Pages](https://github.com/katsugtgz/subuh-rumah-3d/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/katsugtgz/subuh-rumah-3d/actions/workflows/deploy-pages.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Three.js](https://img.shields.io/badge/Three.js-0.187-black?logo=threedotjs)](https://threejs.org/)
[![React](https://img.shields.io/badge/React-19-149eca?logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178c6?logo=typescript)](https://www.typescriptlang.org/)

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/showcase/01-subuh-blue-hour.gif" alt="05:05 Subuh Blue Hour Living Room & Interactive Table Lamp" width="100%" />
      <br />
      <sub><b>05:05 Subuh Blue Hour</b> · Cobalt dawn blinds, vignette &amp; interactive warm lamp <code>[E]</code></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/showcase/02-pagi-godrays-study.gif" alt="06:15 Pagi Banget Study Room Volumetric God-Rays" width="100%" />
      <br />
      <sub><b>06:15 Pagi Banget</b> · Diagonal sunrise god-rays, mullion light grids &amp; GPU dust motes</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/showcase/03-storm-handycam-zoom.gif" alt="Storm Weather & Handycam Optical Zoom Viewfinder" width="100%" />
      <br />
      <sub><b>Storm &amp; Handycam Zoom</b> · GPU rain streaks, swaying 3D trees &amp; <code>1.0x–5.2x</code> viewfinder <code>[C]</code></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/showcase/04-upstairs-sunset-tour.gif" alt="17:35 Senja Sore Lantai 2 Reading Loft & Stairwell Gallery" width="100%" />
      <br />
      <sub><b>17:35 Senja Sore</b> · Copper-amber dusk shafts across the Lantai 2 reading loft &amp; stairwell gallery</sub>
    </td>
  </tr>
</table>

**[Play Live on GitHub Pages](https://katsugtgz.github.io/subuh-rumah-3d/)** · **[Skip Title Screen (`?autostart=1`)](https://katsugtgz.github.io/subuh-rumah-3d/?autostart=1)** · **[Uncapped High-Refresh Mode (`?autostart=1&uncapped=1`)](https://katsugtgz.github.io/subuh-rumah-3d/?autostart=1&uncapped=1)**

</div>

---

## Highlights

- **Connected 7-Zone Two-Story House (`src/world/houseLayout.ts`)**: Walk seamlessly from **Ruang Tamu** (Living Room), **Lorong Kamar** (Hallway), **Kamar Tidur** (Bedroom), **Ruang Makan & Dapur** (Dining & Kitchen), and **Ruang Belajar** (Study) up a walkable **16-step carpeted staircase** to **Lantai 2 · Ruang Atas** (Second-Floor Loft) with balustrade and furniture collision.
- **Continuous Time-of-Day & Optical Vignette (`src/world/lightingModel.ts`)**: Smoothly scrub from **04:30** pre-dawn (`Subuh Dingin 05:05`) through **06:15** golden sunrise (`Pagi Banget`) to **18:20** dusk (`Senja Sore 17:35`), dynamically modulating volumetric window shafts, slatted floor cookies, sky-dome gradients, fog density, exposure, and radial edge vignette.
- **Live Weather Shaders (`src/world/weatherModel.ts`, `outdoorBuilder.ts`, `windowRig.ts`)**: Fetches real-time weather from Open-Meteo (for Jakarta, Bandung, Bogor, Yogyakarta, Tokyo, or browser GPS) or lets you preview `Clear`, `Mist`, `Rain`, and `Storm` with GPU-animated rain streaks, drifting mist wisps, vertex-shader tree wind sway, wet patio specular response, and thunder/lightning flashes.
- **OptiFine + Outlast Handycam Optical Zoom (`src/components/HandycamOverlay.tsx`)**: Smooth rectilinear FOV interpolation (`1.0x` / `24mm` up to `5.2x` / `125mm`), proportional mouse-look sensitivity scaling, handheld breathing micro-roll, telephoto vignette darkening, and camcorder W/T HUD (`[V]`).
- **Procedural WebAudio Soundscape (`src/audio/ambientAudio.ts`)**: Synthesizes dawn breeze through blinds, weather-reactive rain patter, distant morning bird chirps, wall-clock ticks, surface-aware footsteps (`carpet` / `tile` / `wood`), lamp clicks, and camcorder lens servo sounds — zero external audio assets required.
- **Optional Genie 4 Real-Time World Stream (`src/services/genieClient.ts`, `server.ts`)**: When self-hosted with a paid `GEMINI_API_KEY`, seeds Google `models/genie-4` over WebRTC with a compressed 16:9 frame from your current 3D room view.

---

## Controls

| Input | Action |
|---|---|
| `W` `A` `S` `D` / Arrow Keys | Walk / Strafe (`ArrowLeft` / `ArrowRight` also turn camera) |
| `Shift` (Hold) | Brisk walk (`3.3 m/s`) |
| Left Mouse Drag | Look around smoothly |
| `E` or Click Lamp | Toggle nearest same-floor interactive lamp (4 lamps total) |
| `B` | Open / tilt Venetian &amp; vertical window blinds |
| Hold `C` / Right Mouse / Scroll / `+` `-` `0` | OptiFine + Handycam optical zoom (`1.0x` – `5.2x`) |
| `V` | Toggle Handycam viewfinder HUD |
| `H` | Collapse / expand bottom control dock (Cinema Mode) |
| `M` | Mute / unmute procedural WebAudio |
| `P` / `Esc` | Pause exploration (drops render loop to 0 FPS) |

---

## Performance & Engine Architecture

Engineered and audited for **165+ FPS** hardware throughput and flat multi-hour memory stability on `ANGLE AMD Radeon RX 580` (`1920×1080`, **MSAA ON**, **PMREM IBL ON**):

- **Static Batching & Blind Instancing**: Merged static house architecture, furniture, trees, and neighbor houses via normalized `BufferGeometry` merging and converted all `118` blind slats into `5` settle-gated `InstancedMesh` draws (`1,493.5` max draw calls down to **`73` max / `61.5` mean**).
- **Exact 3D Sutherland-Hodgman Window Portal Culling**: Partitions the interior into 7 spatial room zones and the exterior into 4 cardinal sectors, clipping outdoor visibility through window portals (`101,424` tris in Living Room down to **`17,682` tris**, `-82.5%`).
- **Zero-Allocation Hot Path & GPU Particles**: Pre-parsed RGB keyframes with frozen 1-slot memoization, zero-CPU-upload vertex-shader dust/mist/rain (`onBeforeCompile`), and fixed `NUM_POINT_LIGHTS` intensity toggling (`0` runtime shader compilation stalls).
- **Clean Lifecycle & Recovery**: 0-FPS loop suspension when paused or tab-hidden, full `WEBGL_lose_context` recovery (restoring shadow maps and PMREM IBL with `0` GL errors), and deterministic `dispose()` cleanup (`0` leaked geometries, textures, or `InstancedMesh` buffers).

| Configuration (`1920×1080`) | Original Baseline | Optimized Default (`1-sync`, AA+IBL ON) | Optimized `?uncapped=1` (`<=2-sync`, AA+IBL ON) |
|---|---:|---:|---:|
| **7-Room Mean FPS (Arith / Harm)** | 32.38 / 31.82 | **198.33 / 197.81** (`6.22×`) | **301.18 / 299.76** (`9.42×`) |
| **11-Phase Mean FPS (Arith / Harm)** | 33.83 / 32.52 | **195.82 / 195.44** (`5.12 ms`) | **299.14 / 297.71** (`3.36 ms`) |
| **Max Draw Calls / Frame** | 1,493.5 | **73** (`-95.1%`) | **73** (`-95.1%`) |
| **60s Chaos Soak Drift** | 22.22 FPS (20s) | — | **294.35 FPS** (`17,661` frames, `+0.366 MB` heap) |

Full audit and verification data live in [qa-reports/QA_EVAL_REPORT.md](qa-reports/QA_EVAL_REPORT.md), [qa-reports/NEON_OPTIMIZATION_AUDIT.md](qa-reports/NEON_OPTIMIZATION_AUDIT.md), and [qa-reports/NEON_FIX_VERIFICATION.md](qa-reports/NEON_FIX_VERIFICATION.md).

---

## Hosting Compatibility: GitHub Pages vs. Self-Hosted

| Feature | GitHub Pages (Static) | Node / Express (`npm run dev` / Vercel / Render) |
|---|:---:|:---:|
| Full 3D House, Lighting, Vignette, Handycam Zoom &amp; WebAudio | Yes | Yes |
| Real-Time City &amp; GPS Weather | Yes *(direct browser Open-Meteo CORS fallback)* | Yes *(server-side LRU-128 `/api/weather` proxy)* |
| Real-Time Genie 4 WebRTC World Stream | Needs backend key *(shows friendly prompt)* | Yes *(requires paid `GEMINI_API_KEY`)* |

---

## Local Development & Testing

**Prerequisites:** Node.js 20+ (or 22 LTS) and Python 3.10+ (optional, for Playwright GPU E2E suites).

```bash
git clone https://github.com/katsugtgz/subuh-rumah-3d.git
cd subuh-rumah-3d
npm install
```

1. **Start full-stack dev server** (optional: copy `.env.example` to `.env` and add `GEMINI_API_KEY` for Genie 4):
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.
2. **Run typecheck, unit/fuzz tests, and server API stress tests**:
   ```bash
   npm run lint
   npm test
   npm run test:api
   ```
3. **Build static bundle** (output in `dist/`, ready for GitHub Pages):
   ```bash
   npm run build
   ```

---

## License

Licensed under the [Apache License 2.0](LICENSE).
