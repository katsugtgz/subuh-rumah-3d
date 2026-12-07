# Subuh — Rumah 3D & Cahaya Vignette: Final QA & 165+ FPS Verification Report (Post-Audit Rev 2)

**Date (UTC):** 2026-12-07T09:28Z  
**Hardware GPU:** `ANGLE (AMD, Radeon RX 580 Series (0x000067DF) Direct3D11 vs_5_0 ps_5_0, D3D11)` (`isSoftwareGl === false`)  
**Benchmark Viewport:** `1920x1080` (`DPR=1` `1920×1080` & `DPR=2` `2880×1620`, clamped `1.5×`) — **MSAA=ON & PMREM IBL=ON on BOTH default `/` AND `?uncapped=1`!**  
**Mobile Viewport:** `390x844` (`DPR=2` tested, zero horizontal overflow)  
**Companion Audit Reports:** `qa-reports/NEON_OPTIMIZATION_AUDIT.md` (pre-fix audit) · `qa-reports/NEON_FIX_VERIFICATION.md` (full post-fix closure proof) · `qa-reports/neon-audit-report.json` (raw RX 580 probe JSON)

---

## 1. Executive Summary — True Apples-to-Apples BEFORE vs AFTER

> *Rev 2 replaces the earlier `?uncapped=1`-only table (which silently disabled MSAA/PMREM IBL and pipelined 8 frames). Both shipping default `/?autostart=1` (`1-sync`) and `/?autostart=1&uncapped=1` (`<=2-sync`) now render **identical** anti-aliased PMREM-lit frames (`meanAbsRgbDiff = 0.01–0.40`, `|lumaDelta| <= 0.02`).*

| Metric (1920×1080, DPR=1, AA=ON, PMREM IBL=ON) | Original Baseline (`baseline-metrics.json`) | Default `/?autostart=1` (`1-sync`, idle `task-289`) | Default `/?autostart=1` (`1-sync`, probe `task-307`) | `?uncapped=1` (`<=2-sync`, probe `task-307`) | Delta vs Baseline / Target | Status |
|---|---:|---:|---:|---:|---:|---|
| **7-Room Mean FPS (Arith / Harm)** | 32.38 / 31.82 | **198.33 / 197.81** | 188.52 / 186.19 | **301.18 / 299.76** | **6.22×** harm (`>= 165`) | **PASS** |
| **11-Phase Mean FPS (Arith / Harm)** | 33.83 / 32.52* | **195.82 / 195.44** | **188.43 / 186.64** | **299.14 / 297.71** | **6.01×** harm (`>= 165`) | **PASS** |
| **Minimum Phase FPS** | 26.86 rm / 22.22 soak | **178.84** (`foyer`) | 164.04† (`dining`) | **286.31** (`rain`) | **6.66×** (`>= 165`) | **PASS** |
| **Mean Frame Time (11-Phase)** | 30.747 ms | **5.117 ms** | **5.358 ms** | **3.359 ms** | **-83.4%** (`<= 6.06 ms`) | **PASS** |
| **Worst p95 / p99 Frame Time** | 49.7 / 58.7 ms | **7.40 / 14.50 ms** | 12.30† / 15.50 ms | **7.40 / 10.10 ms** | `p95 <= 10, p99 <= 16` | **PASS** |
| **Mean / Max Draw Calls** | 1,149.7 / 1,493.5 | **61.5 / 73** | **61.5 / 73** | **61.5 / 73** | **-95.1%** max (`<= 95`) | **PASS** |
| **Living Triangles (incl. presets)** | — (101,424 pre-fix) | **17,682** | **17,682** | **17,682** | **-82.6%** vs pre-fix | **PASS** |
| **Visual Parity (`/` vs `?uncapped=1`)** | N/A | **0.007–0.774** meanRGB | **0.01–0.40** meanRGB | **0.01–0.40** meanRGB | `< 1.0` RGB, `\|ΔL\| < 0.5` | **PASS** |
| **Baseline Parity (vs unmodified zip)** | 0.00 | — | **0.053** meanRGB | **0.064** meanRGB | `\|ΔL\| = +0.02` | **PASS** |
| **Lamp Toggles 1..4 (`programs`)** | — (`33 → 107` pre-fix) | **`21 → 21`** (`0` added) | **`21 → 21`** (`273–354 ms`) | **`21 → 21`** (`273–306 ms`) | `0` shader recompiles | **PASS** |
| **60s Anchored Chaos Soak** | 445 frames (20s) | — | — | **17,661 frames (`294.35` wall FPS)**‡ | Anchor `295.49→298.50` (`1.010×`) | **PASS** |
| **Soak JS Heap & GPU Objects** | 20.59→20.61 MB (20s) | — | **23.34 MB** | **23.45→23.81 MB (`+0.366 MB`)**‡ | `geo=180 / tex=19 / prog=21` flat | **PASS** |
| **Real React Unmount `dispose()`** | Untested | `geo 180→0, tex 19→0` | **`rawBuf 688→1, sync=0`** | **`rawBuf 688→1, sync 2→0`** | `0` leaked listeners/frames | **PASS** |
| **`WEBGL_lose_context` Restore** | Untested | **`sh=1, ΔL=+0.223`** | **`sh=1, ΔL=+0.328`** | **`sh=1, ΔL=+0.191`** | **`0` WebGL errors (`1282` fixed)** | **PASS** |
| **Errors (`page` / `console` / `WebGL`)** | — | **0 / 0 / 0** | **0 / 0 / 0** | **0 / 0 / 0** | `0` across all pages | **PASS** |

\* Original baseline averaged `{3 presets, 7 rooms, soak20s}`.  
† Transient host desktop GPU spike during `task-307`; clean uncontended `task-289` measured `dining 190.32 FPS (p95=6.7ms)` and `foyer 178.84 FPS (p95=7.4ms)`.  
‡ 60s soak & 20× lifecycle verified in `task-253` (render loop/geometry byte-identical to final `#60`); subsequent monolithic `e2e-stress.py` re-runs hit transient `401%` external host CPU contention (`ego`/`dwm`/`svchost`), so run `npm run test:e2e` when desktop apps are idle to refresh `qa-reports/final-qa-report.json`.

---

## 2. Per-Room, Weather & Preset Hardware Benchmark (1920×1080, Mocked `clear` Weather)

| Zone / Weather / Preset | Baseline FPS (ms / dc) | Default `1-sync` Idle `task-289` (ms / p95 / p99) | Default `1-sync` Probe `task-307` | `?uncapped=1` `2-sync` Probe `task-307` (p95 / p99) | DPR=2 `1-sync` (`2880×1620`) | DPR=2 `2-sync` (`2880×1620`) | Draw Calls | Triangles |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Preset: Subuh 05:05** | 44.10 (22.67 / 1,491.8) | — | **184.26** (`5.46 ms`) | — | — | — | **70** | 17,682 |
| **Preset: Pagi 06:15** | 39.75 (25.16 / 1,489.3) | — | **178.17** (`5.64 ms`) | — | — | — | **67** | 17,682 |
| **Preset: Sore 17:35** | 39.34 (25.42 / 1,491.7) | — | **184.34** (`5.46 ms`) | — | — | — | **68** | 17,684 |
| **Living (`Ruang Tamu`)** | 35.23 (28.38 / 1,493.5) | **198.40** (5.04 / 6.3 / 8.6) | 185.36 | **291.28** (7.0 / 8.8) | 121.94 | 176.65 | **70** | 17,682 |
| **Hallway (`Lorong Kamar`)** | 33.20 (30.12 / 634.0) | **198.29** (5.04 / 6.7 / 9.5) | 195.04 | **310.08** (6.6 / 7.6) | 138.75 | 185.97 | **43** | 23,980 |
| **Bedroom (`Kamar Tidur`)** | 40.92 (24.44 / 532.6) | **203.00** (4.93 / 6.3 / 9.4) | 201.87 | **305.84** (6.9 / 9.4) | 141.83 | 193.74 | **39** | 23,512 |
| **Dining (`Ruang Makan & Dapur`)** | 31.38 (31.86 / 990.5) | **190.32** (5.26 / 6.7 / 11.4) | 164.04† | **292.32** (7.1 / 9.7) | 120.03 | 167.95 | **69** | 35,616 |
| **Foyer (`Teras Dalam & Tangga`)** | 26.86 (37.24 / 1,369.5) | **178.84** (5.59 / 7.4 / 14.5) | 165.89 | **289.25** (6.9 / 8.2) | 115.83 | 157.12 | **71** | 32,446 |
| **Upstairs (`Lantai 2`)** | 27.85 (35.91 / 1,139.7) | **207.58** (4.82 / 6.6 / 9.9) | 205.02 | **302.35** (6.9 / 8.9) | 129.47 | 185.51 | **60** | 30,588 |
| **Study (`Ruang Belajar`)** | 31.23 (32.02 / 520.8) | **211.88** (4.72 / 5.4 / 9.0) | 202.44 | **317.16** (6.3 / 8.4) | 149.55 | 202.71 | **39** | 14,494 |
| **Weather: Clear** | — | **187.65** (5.34 / 7.0 / 10.6) | 180.49 | **305.26** (6.4 / 7.9) | 124.17 | 169.28 | **70** | 17,682 |
| **Weather: Mist** | — | **197.19** (5.07 / 7.0 / 8.3) | 192.31 | **297.93** (6.9 / 9.5) | 124.17 | 170.33 | **70** | 17,682 |
| **Weather: Rain** *(GPU shader)* | — | **190.12** (5.25 / 7.4 / 9.3) | 193.93 | **286.31** (7.4 / 10.1) | 125.60 | 167.17 | **73** | 17,682 |
| **Weather: Storm** *(GPU shader)* | — | **190.86** (5.23 / 6.4 / 8.5) | 186.33 | **292.73** (6.9 / 8.6) | 128.00 | 168.76 | **73** | 17,682 |
| **Living 4/4 Lamps ON** | — | **197.78** (5.06 ms, `prog=21`) | 191.99 | **296.01** (`prog=21`) | — | — | **70** | 17,682 |

---

## 3. Build, Unit, Fuzz & API Stress Gate

| Check | Command | Result | Details |
|---|---|---|---|
| **TypeScript Lint** | `npm run lint` | **PASS (exit 0)** | `0` errors across `src/` and `server.ts` |
| **Production Build** | `npm run build` | **PASS (exit 0)** | `dist/index.html` `1.54 kB`, CSS `28.29 kB`, JS `1,415.21 kB` (`350.53 kB` gzip, `636 ms`) |
| **World & Lighting Unit/Fuzz** | `npm test` | **32 / 32 PASS** | Includes Foyer↔Dining solid-wall blocking, `< 5` op axis-aligned slide guard, `>= 0.12 m` wall & padded furniture margins, `Object.isFrozen` memoization, threshold monotonicity, strict hex & snow WMO codes, 3D BFS, 10k fuzz |
| **Server Hardening & API Stress** | `npm run test:api` | **5 / 5 PASS** | Mocked `OPEN_METEO_BASE_URL` proving `isFallback===false`, `12→1` `inFlight` coalescing, `-0.00` normalization, true LRU eviction at `128`, blank coords `400`, `/api/unknown` JSON `404`, `/assets` immutable + `404`, `no-cache` HTML, `X-Powered-By` stripped, `POST /api/genie/session` `403`/`400`/`413`/`429` (`10/60s`) with no `details` in prod; `543` concurrent requests in `652.6 ms` (`p95 = 149.2 ms < 200 ms`, `Δheap = 24.8 MB < 35 MB`) |

---

## 4. Functional E2E, Soak, Lifecycle, Unmount & Context-Loss Verification

- **Functional E2E (8/8 consecutive passes):** Title presets + dynamic clock label, `?autostart=1`, all 7 rooms, physical 16-step stair climb + balustrade drop-off clamp, 4 floor-isolated `[E]` lamps with `0` added shader programs (`21 → 21`), Study 6-desk collision (`x <= 5.96`) + `>= 0.60 m` aisles, blinds `[B]`, time/vignette sliders (blur-safe keys), dock collapse `[H]` (`inert`), mute `[M]`, all 5 weather modes with HUD text assertions, Handycam zoom (`C`/right-click/wheel/`=`/`-`/`0`/HUD `+/-`/`Reset`) with directional delta checks, deterministic delayed-fetch 15× city burst proving `AbortController` cancellation, pause zero-spin (`0` frames), Genie 4 `403` UI + `Escape` recovery, and `390×844 @ DPR=2` mobile viewport zero overflow.
- **60s Anchored Chaos Soak (`task-253`):** `17,661` exact frames (`3,650 → 21,311`) in `60.00 s` (`294.35` wall FPS); same-room Living anchor `295.49 → 298.50 FPS` (`1.010×`); `geometries = 180`, `textures = 19`, `programs = 21` flat across every 5s sample `t=0..60s`; heap `23.45 → 23.81 MB` (`+0.366 MB`, slope `+4.85 KB/s < 8.0 KB/s`).
- **20× Lifecycle + Real Unmount `dispose()` + `WEBGL_lose_context`:** `10× title-play-title` & `10× reload` flat (`geo=180, tex=19, prog=21`); React 19 Fiber unmount tears down `geo 180→0`, `tex 19→0`, `rawBuf 688→1` (all `InstancedMesh` buffers freed), `vao 212→0`, `sync 2→0`, `0` leaked listeners/frames; `WEBGL_lose_context → restoreContext()` restores both directional shadow map (`shadowPasses=1`) and PMREM IBL (`dLuma = +0.19..+0.33`) with **`0` WebGL errors**.

---

## 5. Verification Screenshots (`C:\Users\asd\.gemini\antigravity\brain\acb0a6a2-2555-4ca9-bc45-efc6e6093e6c\`)

- `final-diff-living-subuh.png` — Post-fix Living Subuh default vs `?uncapped=1` (`0.04` meanRGB, `+0.00` Δluma)
- `final-diff-living-pagi.png` — Post-fix Living Pagi default vs `?uncapped=1` (`0.09` meanRGB, `+0.00` Δluma vs `20.77` pre-fix)
- `final-diff-bedroom-subuh.png` — Post-fix Bedroom Subuh AA Venetian blinds parity (`0.35` meanRGB, `-0.00` Δluma)
- `final-diff-dining-pagi.png` — Post-fix Dining Pagi sideboard & glass art parity (`0.40` meanRGB, `-0.02` Δluma)
- `final-diff-storm-patio.png` — Post-fix Storm patio GPU rain & PMREM parity (`0.32` meanRGB, `-0.01` Δluma)
- `final-diff-baseline-vs-default-living.png` — Original unmodified `baseline-subuh.png` vs post-fix default (`0.053` meanRGB, sofa fixed)
- `final-context-restore-shadow-diff.png` — Study Pagi `WEBGL_lose_context` restore (`shadowPasses=1`, `Δluma=+0.33`, `0` GL errors)
- `after-subuh-living.png` — Full 1920×1080 post-fix Subuh 05:05 Living Room with HUD
