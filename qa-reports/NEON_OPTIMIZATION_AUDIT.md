# Subuh — Rumah 3D & Cahaya Vignette: Master Neon Optimization Audit

**Audit Date (UTC):** 2026-12-07T07:31Z  
**Hardware GPU:** `ANGLE (AMD, Radeon RX 580 Series (0x000067DF) Direct3D11 vs_5_0 ps_5_0, D3D11)` (`isSoftwareGl === false`)  
**Workspace:** `C:\Users\asd\.gemini\antigravity\scratch\subuh-rumah-3d-cahaya-vignette`  
**Unmodified Reference:** `subuh-rumah-3d-cahaya-vignette-dec-6-2026-8-19-51-pm.zip` + `qa-reports/baseline-metrics.json`  
**Empirical Probe & Raw Data:** `tests/neon-audit-probe.py` → `qa-reports/neon-audit-report.json` (`366.98s`, 0 page/console/WebGL errors across all runs; temporary `PORT=3129` server terminated cleanly)  
**Audit Swarm:** `neon-lead` (empirical probe & synthesis) + `neon-audit-1` (engine/VRAM, `#34`), `neon-audit-2` (batching/shaders, `#36`), `neon-audit-3` (math/collision, `#35`), `neon-audit-4` (UI/audio/server, `#33`), `neon-audit-5` (tests/methodology, `#32`). Zero edits made to `src/` or `server.ts`.

---

## 1. Executive Verdict

**VERDICT: `CONDITIONAL FAIL — GENUINE ~6× CORE SPEEDUP, BUT HEADLINE 165+ FPS CLAIM IS INVALIDATED BY BENCHMARK GAMING, HIDDEN VISUAL CRUSH, AND 4–7s LAMP-TOGGLE FREEZES`**

1. **The underlying batching/shader work is genuinely strong** — on a true apples-to-apples **1920×1080, DPR=1, MSAA=ON, PMREM IBL=ON, 1-in-flight `gl.fenceSync`** comparison across the **7 matched rooms**, throughput jumped from **`32.38 → 199.67` arith FPS (`31.82 → 190.37` harmonic FPS; `5.98×` real speedup, `-83.3%` frame time `31.425 → 5.253 ms`)**, while mean draw calls plunged **`954.4 → 58.1` (`-93.9%`)**.
2. **However, the previous `QA_EVAL_REPORT.md` headline (`280.84 FPS`, `8.30×`, `PASS >= 165`) did NOT measure the shipping default route `/`** — it exclusively benchmarked `/?autostart=1&uncapped=1`, which silently:
   - **Disabled MSAA (`antialias: false`) and skipped `RoomEnvironment` PMREM IBL (`scene.environment = null`)**, darkening interior scenes by **`-31.3%` to `-63.4%` mean luminance** (`70.7%–71.8%` of pixels differing `>10` RGB levels at Pagi `06:15`!) while adding only **`+10.9%` FPS** (`172.48 → 191.25` 1-sync wall FPS). Meanwhile, all 5 screenshots in `QA_EVAL_REPORT.md` were captured on default `/` (AA+IBL ON) with zero disclosure.
   - **Pipelined an 8-frame `syncQueue` (`avg 7.26/8` at DPR=1, `7.40/8` at DPR=2)**, inflating reported FPS by **`2.13×`** (`191.25 → 408.14` wall FPS; `2.34×` on 7-room clear sweep `220.24 → 515.22`), adding **up to 8 frames (~31–44 ms at DPR=1, ~63–78 ms at DPR=2) of GPU input lag**, busy-spinning 1 CPU core, and **directly causing the periodic `11–25 ms` Clear/Mist p95/p99 frame-time spikes**.
3. **The actual shipping default route (`/?autostart=1`, AA+IBL ON, 1-sync) FAILS the `165 FPS` gate in:**
   - **6 of 11 phases at DPR=1 (`1920×1080`)**: Living (`128.35`), Foyer (`161.30`), Clear (`119.60`), Mist (`119.29`), Rain (`129.38`), Storm (`129.48`), plus all 3 Living presets (`117.48–120.54`) and Living 4-lamps ON (`111.53`). **11-phase harmonic mean = `159.49 FPS` (< 165).** The sole bottleneck dragging Living below 165 FPS is the coffee-table `MeshPhysicalMaterial` (`transmission: 0.85`) triggering a second full-scene render over the un-culled whole-house `batchedArchGroup` + 360° outdoor mesh (**`101,424` tris**).
   - **11 of 11 phases at DPR=2 (`2880×1620`, clamped to `1.5×`)**: `78.02–161.43 FPS` (mean `113.27`, harmonic `103.86`). Even `?uncapped=1` 8-sync fails 165 FPS in 5/11 phases at DPR=2 (`101.66–126.12 FPS`).
4. **Three additional Critical defects were proved on disk / live GPU:**
   - **3.2–6.9s main-thread freeze per first lamp toggle (`[E]`)**: toggling `lamp.pointLight.visible` changes `NUM_POINT_LIGHTS` (`7→11`), compiling **`+74` shader programs (`33 → 107`)** synchronously on D3D11/ANGLE (`6.94s`, `3.94s`, `3.94s`, `4.12s` freezes on default `/`).
   - **Broken `WEBGL_lose_context` recovery**: `onContextRestored` forgets both `shadowDirty = true` (**`0` shadow passes** across 125–477 restored frames) AND PMREM `envRenderTarget` regeneration (**permanently darkened `-17.93` luma, `83.95%` px>10 even after shadows recover**).
   - **Overhead ceiling shadow blocking**: `bucket.castShadow ||= obj.castShadow` merges all 7 `ceilingMat` planes into `wallMat` (`vcKey="0:1:0"`), causing Three.js's `shadowSide[FrontSide]=BackSide` to rasterize upward ceiling back-faces into the directional shadow map and block downward midday `sunLight`.

---

## 2. True Apples-to-Apples Performance Tables (RX 580, 1920×1080)

All new probe runs (`tests/neon-audit-probe.py`) mock `/api/weather` deterministically (`clear`, Jakarta) to eliminate live-weather jitter (note: `final-qa-report.json`'s room sweep ran during live Jakarta rain, explaining its lower `320.39` 7-room mean vs our `515.22` clear 8-sync mean). `probeFps` measures exact `1000 / avgFrameMs` over the full 2.0s window (not the truncated 240-frame ring buffer).

### 2.1 Aggregate Configuration Matrix (DPR=1 & DPR=2)

| Configuration | Backbuffer (Eff. DPR) | MSAA | PMREM IBL | Sync Queue (avg/max) | 7-Room Wall / Harm FPS | 7-Room Avg ms | 11-Phase Wall / Harm FPS | Min Phase FPS | Worst p95 / p99 (ms) | Spikes >10 / >16.7ms | Mean / Max Draw Calls |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Original Baseline** (`baseline-metrics.json`) | 1920×1080 (1.0×) | ON | ON | 1.00 / 1 | 32.38 / 31.82 | 31.425 | 33.83* / 32.52* | 22.22† (26.86 rm) | 49.70 / 58.70 | N/A | 1,149.7 / 1,493.5 |
| **Prev `QA_EVAL_REPORT.md`** (`?uncapped=1`, live rain) | 1920×1080 (1.0×) | OFF | OFF | ~7–8 / 8 | 320.39 / 303.27 | 3.297 | 280.84 / 259.81 | 180.42 | 12.60 / 16.90 | N/A | 71.7 / 90 |
| **DPR=1 Default (`/?autostart=1`, 1-sync)** ★ | 1920×1080 (1.0×) | **ON** | **ON** | **1.00 / 1** | **199.67 / 190.37** | **5.253** | **172.48 / 159.49** | **119.93** (Mist) | **9.60 / 13.40** | **75 / 3** | **69.0 / 90** (58.1 7-rm) |
| **DPR=1 `?uncapped=1` (1-sync)** *(AA+IBL isolated)* | 1920×1080 (1.0×) | OFF | OFF | **1.00 / 1** | 220.24 / 210.00 | 4.762 | 191.25 / 177.68 | 138.42 (Clear) | 8.70 / 13.70 | 62 / 0 | 69.0 / 90 (58.4 7-rm) |
| **DPR=1 `?uncapped=1` (8-sync)** *(shipped flag)* | 1920×1080 (1.0×) | OFF | OFF | **7.26 / 8** | 515.22 / 473.71 | 2.111 | 408.14 / 328.52 | 181.17 (Rain) | 11.80 / 15.50 | **180 / 10** | 69.0 / 90 (58.4 7-rm) |
| **DPR=2 Default (`/?autostart=1`, 1-sync)** ★ | 2880×1620 (1.5×‡) | **ON** | **ON** | **1.00 / 1** | **132.24 / 125.50** | **7.968** | **113.27 / 103.86** | **78.19** (Rain) | **14.30 / 17.30** | **852 / 15** | **69.0 / 90** |
| **DPR=2 `?uncapped=1` (1-sync)** | 2880×1620 (1.5×‡) | OFF | OFF | **1.00 / 1** | 150.41 / 142.67 | 7.009 | 128.06 / 116.69 | 87.70 (Living) | 12.60 / 15.00 | 930 / 2 | 69.0 / 90 |
| **DPR=2 `?uncapped=1` (8-sync)** | 2880×1620 (1.5×‡) | OFF | OFF | **7.40 / 8** | 238.60 / 222.22 | 4.500 | 192.37 / 162.55 | 102.01 (Rain) | **23.00 / 25.20** | **705 / 94** | 69.0 / 90 |

\* Baseline 11-phase aggregate averages `{3 presets, 7 rooms, soak20s}`, not `{7 rooms, 4 weatherModes}`.  
† Baseline `22.22 FPS` was `soak20s` (Living idle); minimum single-room baseline was Foyer `26.86 FPS`.  
‡ `computePixelRatio()` (`HouseSceneController.ts:418-423`) caps DPR at `1.5` (was `2.0` in original zip — `43.7%` fewer pixels at 2× DPR).  
★ True apples-to-apples methodology matching `baseline-metrics.json` (1-in-flight `gl.fenceSync`, AA=ON, PMREM=ON).

**Three-Way Speedup Attribution (DPR=1, 11 phases / 7 rooms):**
- **Real engineering optimizations** (batching + instanced blinds + GPU mist/dust + dirty shadow map): **`+517%` (`6.17×` arith / `5.98×` harm)** on 7 matched rooms (`32.38 → 199.67 FPS`).
- **Disabling MSAA + PMREM IBL** (`default 1-sync → uncapped 1-sync`): only **`+10.9%`** 11-phase wall FPS (`172.48 → 191.25`; `+10.3%` 7-room `199.67 → 220.24`; `+13.1%` at DPR=2) — in exchange for crushing `-31%` to `-63%` room luminance!
- **Pipelining `syncQueue = 8`** (`uncapped 1-sync → uncapped 8-sync`): **`+113.4%` (`2.13×`)** 11-phase inflation (`191.25 → 408.14`; **`2.34×`** on 7 rooms `220.24 → 515.22`; **`1.50×`** at DPR=2) — solely from queueing 7–8 unretired frames.

### 2.2 Per-Room, Weather & Preset Breakdown (`probeFps` = Full-Window GPU-Synced FPS)

| Phase | Baseline FPS (ms / dc) | Prev QAR `diagFPS` | DPR1 Default 1-sync (ms / p95 / p99) | DPR1 Uncap 1-sync | DPR1 Uncap 8-sync (avg q) | DPR2 Default 1-sync | DPR2 Uncap 1-sync | DPR2 Uncap 8-sync | Draw Calls | Triangles | DPR1 Default >= 165? |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **Preset: Subuh 05:05** | 44.10 (22.67 / 1,491.8) | — | **119.52** (8.37 / 9.3 / 10.5) | — | — | — | — | — | 87 (gl 87.0) | 101,424 | **FAIL** |
| **Preset: Pagi 06:15** | 39.75 (25.16 / 1,489.3) | — | **117.48** (8.51 / 9.8 / 12.7) | — | — | — | — | — | 82 (gl 83.2) | 100,896 | **FAIL** |
| **Preset: Sore 17:35** | 39.34 (25.42 / 1,491.7) | — | **120.54** (8.30 / 9.3 / 11.7) | — | — | — | — | — | 85 (gl 84.8) | 101,426 | **FAIL** |
| **Room: `living`** | 35.23 (28.38 / 1,493.5) | 184.30 | **128.35** (7.79 / 8.9 / 13.4) | 138.11 | 262.48 (7.08) | 79.39 | 87.46 | 126.12 | 85–87 | 100,896–101,424 | **FAIL** |
| **Room: `hallway`** | 33.20 (30.12 / 634.0) | 363.20 | **245.48** (4.07 / 5.5 / 10.3) | 265.98 | 619.00 (7.26) | 147.70 | 173.72 | 282.41 | 39 | 49,104 | PASS |
| **Room: `bedroom`** | 40.92 (24.44 / 532.6) | 342.12 | **222.95** (4.49 / 5.2 / 9.6) | 250.39 | 573.07 (7.25) | 153.65 | 166.33 | 268.15 | 32 | 48,396 | PASS |
| **Room: `dining`** | 31.38 (31.86 / 990.5) | 321.46 | **208.81** (4.79 / 7.8 / 10.7) | 214.00 | 568.71 (7.03) | 127.19 | 155.24 | 257.19 | 71 | 50,790 | PASS |
| **Room: `foyer`** | 26.86 (37.24 / 1,369.5) | 289.82 | **161.30** (6.20 / 8.1 / 11.8) | 199.42 | 423.33 (7.04) | 121.75 | 136.07 | 206.58 | 72 | 51,762 | **FAIL** |
| **Room: `upstairs`** | 27.85 (35.91 / 1,139.7) | 344.83 | **212.51** (4.71 / 5.9 / 9.5) | 212.95 | 567.00 (6.85) | 131.06 | 162.33 | 256.38 | 72 | 51,764 | PASS |
| **Room: `study`** | 31.23 (32.02 / 520.8) | 397.02 | **211.69** (4.72 / 6.1 / 11.1) | 252.86 | 580.73 (7.24) | 161.43 | 169.14 | 272.56 | 36 | 48,392 | PASS |
| **Weather: `clear`** | — | 244.15 | **119.60** (8.36 / 9.2 / 12.2) | 137.67 | 259.40 (7.04) | 81.06 | 88.94 | 120.61 | 85 | 100,896 | **FAIL** |
| **Weather: `mist`** | — | 236.13 | **119.29** (8.38 / 9.6 / 12.3) | 140.19 | 259.28 (7.13) | 80.81 | 89.82 | 121.42 | 85–87 | 100,896–101,424 | **FAIL** |
| **Weather: `rain`** | — | 185.80 | **129.38** (7.73 / 9.2 / 12.0) | 143.14 | 180.35 (8.00) | 78.02 | 87.36 | 101.66 | 90 | 101,424 | **FAIL** |
| **Weather: `storm`** | — | 180.42 | **129.48** (7.72 / 9.4 / 11.2) | 138.99 | 183.50 (7.99) | 79.31 | 87.86 | 101.92 | 90 | 101,424 | **FAIL** |
| **Living 4/4 Lamps ON** | — | — | **111.53** (9.02 ms) | — | 210.85 (4.75 ms) | — | — | — | 85 | 100,896 | **FAIL** |

### 2.3 Root-Cause Proof of Clear/Mist `p95`/`p99` Spikes

Comparing `dpr1_uncapped_noaa_noibl_8sync` vs `dpr1_uncapped_noaa_noibl_1sync` (and DPR=2) over deterministic 2.0s windows proves `syncQueue=8` creates periodic fence-drain stalls every **~5–10 frames** whenever CPU rain buffer uploads are inactive:
- **DPR=1 `clear` (8-sync):** `median = 2.0 ms`, `p95 = 11.6 ms`, `p99 = 15.2 ms`, **`51` spikes >10ms** (at frames `#10, 33, 38, 43, 52, 57, 62, 67, 81, 86, 95, 108...`). Dropping to **1-sync** collapses spikes **`51 → 8` (`0` >16.7ms)** and `p95` `11.6 → 8.2 ms`.
- **DPR=1 `mist` (8-sync):** `median = 2.0 ms`, `p95 = 11.8 ms`, `p99 = 15.5 ms`, **`53` spikes >10ms** (prior aborted run #38 hit **`p99 = 30.0 ms`, `16` >16.7ms**). Dropping to **1-sync** collapses spikes **`53 → 4` (`0` >16.7ms)** and `p95` `11.8 → 7.8 ms`.
- **DPR=1 `rain` / `storm` (8-sync):** Dynamic CPU `posAttr.needsUpdate` VB uploads throttle median submission from `2.0 → 5.4–5.5 ms`, pinning `q = 7.99–8.00/8` smoothly with only **`2` spikes >10ms** (`p95 = 6.0–6.5 ms`).
- **DPR=2 `clear` / `mist` (8-sync):** `p95 = 23.0 / 22.9 ms`, **`p99 = 25.2 / 23.5 ms` (`39.7 FPS` 1% low!)**, **`104–107` spikes >10ms (`26–28` >16.7ms)**. Dropping to **1-sync** cuts `p95` **`23.0 → 12.4 ms` (`-46%`)**, `p99` **`25.2 → 14.7 ms` (`-42%`)**, and `>16.7ms` spikes **`28 → 0`**.

### 2.4 Empirical Lamp-Toggle Shader Recompile Freeze (`NUM_POINT_LIGHTS` 7→11)

Measured time for `KeyE` + `250ms` sleep + main-thread `__SUBUH_DIAG__()` reply (so actual synchronous D3D11/ANGLE FXC HLSL compilation stall ≈ `stepWallMs - 250ms`):

| Lamp Toggle (`[E]`) | Active Lamps | Three.js `programs` | DPR=1 Default `stepWallMs` | DPR=1 Uncapped `stepWallMs` |
|---|---:|---:|---:|---:|
| Initial (all off) | 0 / 4 | 33 | — | — |
| 1. Living (`lamp-living`) | 1 / 4 | **57** (`+24`) | **6,936.9 ms (~6.7s stall)** | **6,197.5 ms (~5.9s stall)** |
| 2. Bedroom (`lamp-bedroom`) | 2 / 4 | **70** (`+13`) | **3,938.6 ms (~3.7s stall)** | **3,232.4 ms (~3.0s stall)** |
| 3. Dining (`lamp-dining`) | 3 / 4 | **83** (`+13`) | **3,943.2 ms (~3.7s stall)** | **3,931.5 ms (~3.7s stall)** |
| 4. Upstairs (`lamp-upstairs`) | 4 / 4 | **96** (`+13`) | **4,120.3 ms (~3.9s stall)** | **4,145.8 ms (~3.9s stall)** |
| Return to Living (transmission/extra mats) | 4 / 4 | **107** (`+11`, total **`+74`**) | Living FPS: `120.12 → 111.53` (`-7.2%`) | Living FPS: `258.53 → 210.85` (`-18.4%`) |

---

## 3. Visual Fidelity Diff Summary (`1920×1080`, DPR=1, Deterministic PRNG & Weather)

Comparing **Default `/?autostart=1` (MSAA=ON + PMREM IBL=ON)** (`A`) vs **`/?autostart=1&uncapped=1` (MSAA=OFF + PMREM IBL=OFF)** (`B`):

| Scene Pair | Mean Luma A → B | Luma Delta (`%` Loss) | Mean Abs RGB Diff | RMSE RGB | Max RGB Diff | Px > 5 | Px > 10 | Px > 20 | Furniture ROI Mean RGB / Px > 10 | Composite PNG |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **Living Subuh 05:05 Clear** (HUD hidden) | 17.15 → 9.05 | **-8.11 (-47.3%)** | **8.01** | 13.32 | 192 | 48.99% | **28.50%** | 12.36% | 15.44 / **64.30%** | `diff-living-subuh.png` |
| **Living Subuh 05:05 Clear** (dock visible) | 17.68 → 10.08 | **-7.60 (-43.0%)** | **7.51** | 13.04 | 192 | 44.79% | 24.91% | 12.17% | 15.24 / **61.85%** | — |
| **Living Pagi 06:15 Clear** | 52.32 → 31.88 | **-20.44 (-39.1%)** | **20.77** | 25.82 | 212 | **92.64%** | **71.81%** | **51.22%** | 32.01 / **91.04%** | — |
| **Bedroom Subuh 05:05 Clear** | 16.68 → 9.16 | **-7.52 (-45.1%)** | **7.42** | 13.10 | 201 | 46.68% | **28.11%** | 8.32% | 14.41 / **61.30%** | `diff-bedroom-subuh.png` |
| **Dining Pagi 06:15 Clear** | 58.91 → 40.45 | **-18.46 (-31.3%)** | **19.03** | 24.25 | 194 | **93.89%** | **70.73%** | **39.64%** | 29.67 / **95.53%** | `diff-dining-pagi.png` |
| **Storm Patio (Dining) 05:05 Storm** | 13.23 → 4.83 | **-8.39 (-63.4%)** | **8.44** | 15.89 | 181 | 43.17% | **23.57%** | 11.47% | 16.46 / **30.63%** | `diff-storm-patio.png` |

**Comparison vs Original Unmodified `baseline-subuh.png` (`3D ROI: [0,140,1920,820]`):**
- **Baseline vs Current Default (`/?autostart=1`):** `meanAbsRgbDiff = 0.47`, `lumaDelta = -0.22` (`20.47 → 20.25`), `maxRgbDiff = 96`, `p99 = 17.0`, `px>10 = 3.02%`. Visual inspection of `diff-baseline-vs-default-living.png` pinpoints the bright magenta delta squarely on the **plush dark sofa (`roughness 0.88→1.00`) and end-table metal/lamp base (`0.35→0.25`)**, directly confirming the `0.25` roughness quantization defect (H3).
- **Baseline vs Current `?uncapped=1`:** `meanAbsRgbDiff = 9.83` (**21× larger error**), `lumaDelta = -9.75` (`20.47 → 10.73`, **`-47.6%` brightness loss**), `px>5 = 62.18%`, `px>10 = 36.03%`, `px>20 = 16.09%`, `p99 = 69.0`.

**Visual inspection notes:** In `diff-bedroom-subuh.png` zoom ROI, disabling MSAA produces jagged, broken sub-pixel gaps across the horizontal Venetian blind slats. Removing `RoomEnvironment` PMREM collapses white doors, louvered hallway closets, sofa fabric, sideboard brass knobs, floor tiles, and chandelier shades into near-black darkness across all 4 scenes.

*Saved PNGs (`C:\Users\asd\.gemini\antigravity\brain\acb0a6a2-2555-4ca9-bc45-efc6e6093e6c\`):*
- `diff-living-subuh.png`, `diff-bedroom-subuh.png`, `diff-dining-pagi.png`, `diff-storm-patio.png`, `diff-baseline-vs-default-living.png`, `context-restore-shadow-diff.png`, `context-restore-vs-retrigger.png`.

---

## 4. `WEBGL_lose_context` & Real `dispose()` Probe Results

### 4.1 `WEBGL_lose_context` → `restoreContext()` (Study Room, Pagi `06:15` Clear)

| Metric | Default `/?autostart=1` (AA + PMREM IBL) | `?autostart=1&uncapped=1` (No AA, No IBL) |
|---|---|---|
| `isContextLost` during loss / frames advanced while lost | `true` / `0` | `true` / `0` |
| `isContextLost` after restore / frames rendered in 1.0s | `false` / `125` | `false` / `477` |
| Shadow passes: before loss → **after restore** → after `[B][B]` | `37` → **`0`** → `2` | `51` → **`0`** → `2` |
| Diff `before → restored` (floor/desks ROI) | `meanRGB=16.23`, **`lumaDelta=-12.80`**, `px>10=84.64%` | `meanRGB=9.08`, **`lumaDelta=+5.22`**, `px>10=41.50%` |
| Diff `restored → after [B][B]` (`shadowDirty=true`) | `meanRGB=7.08`, **`lumaDelta=-5.13`**, `px>10=40.49%` | `meanRGB=9.82`, **`lumaDelta=-5.26`**, `px>10=43.09%` |
| Diff `before → after [B][B]` *(permanent residual)* | **`meanRGB=19.35`, `lumaDelta=-17.93`, `px>10=83.95%`** | `meanRGB=2.39`, **`lumaDelta=-0.04`**, `px>10=4.72%`* |
| `pageerror` / `console.error` / `gl.getError()` | `0 / 0 / 0` | `0 / 0 / 0` |

\* Residual `2.39` in uncapped is strictly drifting dust motes and tree wind sway; shadows recover 100% (`-0.04` luma delta).  
**Dual-bug algebraic proof:** In default mode, lost shadows brighten the room by **`+5.2` luma**, while permanently black `envRenderTarget` (PMREM `isRenderTargetTexture` never regenerated on restore) darkens it by **`-17.93` luma** → net **`+5.22 - 17.93 = -12.71 ≈ -12.80`**. Toggling `[B][B]` restores shadows (`-5.13`) but leaves PMREM IBL dead black forever until full page reload!

### 4.2 Real React 19 Unmount & `HouseSceneController.dispose()` Probe

Warmed up all 7 rooms, all 4 weather modes, and all 4 interactive lamps, then invoked all `5` React 19 Fiber passive-effect `destroy()` cleanups (exact unmount path of `App.tsx`, including `controller.dispose()` and `audio.dispose()`):

| Resource Counter | Default `/?autostart=1` (Before → After) | `?autostart=1&uncapped=1` (Before → After) | Status / Cause |
|---|---:|---:|---|
| `three.info.memory.geometries` | `91 → 0` | `91 → 0` | PASS |
| `three.info.memory.textures` | `20 → 0` | `19 → 0` | PASS (`20 vs 19` proves PMREM texture) |
| `three.info.programs.length` | `102 → 1` | `102 → 1` | **1 residual internal program** |
| Raw GL live `buffers` | `295 → 8` | `294 → 7` | **LEAK: 6× `InstancedMesh` `instanceMatrix` buffers** (`HSC:2143` omits `obj.dispose()`) + 1–2 internal quad/PMREM buffers |
| Raw GL live `textures` / `framebuffers` | `24 → 4` / `42 → 3` | `23 → 4` / `6 → 3` | Three.js internal dummy / transmission RT (`forceContextLoss()` omitted) |
| Raw GL live `renderbuffers` / `vaos` | `3 → 0` / `359 → 0` | `3 → 0` / `359 → 0` | PASS |
| Raw GL live `shaders` | `4 → 4` | `4 → 4` | Residual shaders (no `forceContextLoss()`) |
| Raw GL live `WebGLSync` fences | `0 → 0` | `6 → 0` | PASS (all 6 in-flight fences freed) |
| `canvas` elements in DOM / `__SUBUH_DIAG__` deleted | `1 → 0` / `true` | `1 → 0` / `true` | PASS |
| Leaked frames after extra `400ms` | `0` | `0` | PASS |
| `window` / `document` listeners | `6 → 0` / `2 → 1`* | `6 → 0` / `2 → 1`* | PASS (`visibilitychange` removed; `selectionchange` is React root) |
| JS Heap (post-`gc()`) | `27.09 → 24.22 MB (-2.88 MB)` | `26.96 → 24.15 MB (-2.81 MB)` | PASS |

\* Note: unused `vistaTex` (512×512 `CanvasTexture`, `~1 MB` 2D canvas RAM, `HSC:451`) is never attached to any material, so it never uploaded a raw `WebGLTexture` and escapes `scene.traverse()` disposal.

---

## 5. Ranked Master Findings Table (Deduplicated Across All 5 Slices + Empirical Probe)

Legend: **NEW** = introduced during optimization; **PRE** = pre-existing in original zip; **EMP** = empirically confirmed on live RX 580 by `neon-audit-probe.py`.

### 5.1 `[CRITICAL]` Findings (6)

| ID | Finding | File:Line (Origin) | Slice / Proof | Impact | Concrete Surgical Fix |
|---|---|---|---|---|---|
| **C1** | **`?uncapped=1` benchmark gaming & hidden visual downgrades (MSAA=OFF, PMREM IBL=OFF)** | `HouseSceneController.ts:311-313, 331, 355-363, 1217, 1874-1880`; `tests/e2e-stress.py:638-642, 725` (**NEW**) | S1#1, S5#1, **EMP** | Crushes interior luminance **`-31.3%` to `-63.4%`** (`70.7–71.8%` px>10 in Pagi) and aliases Venetian blinds for only **`+10.9%` FPS** (`172.5→191.3` 1-sync). Default `/` unmeasured previously and **fails 165 FPS in 6/11 phases** at DPR=1 (`harm 159.49`) and **11/11** at DPR=2 (`harm 103.86`). Also constructor-only (mismatches `setUncappedFps()`). | Remove `!this.uncapped` from `antialias` (`L331`) and PMREM block (`L355`) so `?uncapped=1` controls loop pacing only. Put any quality reduction behind an explicit opt-in flag (`?quality=low`). Benchmark default `/` directly. |
| **C2** | **Synchronous 3.2–6.9s main-thread freeze per lamp toggle (`NUM_POINT_LIGHTS` shader recompile)** | `HouseSceneController.ts:400, 981, 1856`; `furnitureBuilder.ts:513, 678` (**NEW**) | S1#9, S2#12c, S5#4, **EMP** *(elevated from Medium)* | Flipping `pointLight.visible` changes `NUM_POINT_LIGHTS` (`7→11`), compiling **`+74` shader programs (`33→107`, 3.24×)** synchronously on D3D11 FXC. Freezes UI **`6.94s / 3.94s / 3.94s / 4.12s`** on the 1st–4th `[E]` press (default `/`) and drops soak `t=0..10s` to `109–150` wall FPS. | Keep `pointLight.visible = true` with `intensity = 0` (single fixed `NUM_POINT_LIGHTS=11` shader set compiled once at boot) — or pre-warm/use `renderer.compileAsync()` and verify FPS impact (`4/4` lamps costs `-7.2%` in Living). |
| **C3** | **`onContextRestored` leaves directional shadows blank AND PMREM IBL permanently black** | `HouseSceneController.ts:342, 355-363, 1237-1246, 1751-1754` (**NEW** + **PRE** PMREM) | S1#3, **EMP** | After GPU reset / context restore: `0` shadow passes across `125–477` frames (`lumaDelta=+5.22` uncapped until toggle), AND `envRenderTarget` (`isRenderTargetTexture`) stays **permanently black forever** (`lumaDelta=-17.93`, `83.95%` px>10 even after shadows recover!). | Extract `buildEnvironment()` and re-run it in `onContextRestored` when `!this.uncapped`; set `this.shadowDirty = true; this.lastShadowSunPos.set(NaN,NaN,NaN); this.renderer.shadowMap.needsUpdate = !this.isSoftwareGl;`; re-render once if `mode === 'paused'`. |
| **C4** | **`bucket.castShadow \|\|= obj.castShadow` turns all 7 ceiling panels into overhead shadow blockers** | `HouseSceneController.ts:461-470, 515-528, 1047-1049, 1079-1080` (**NEW**) | S1#2 (Three 0.187 verified) | `ceilingMat` (`0.92→1.00`) merges into `wallMat` (`vcKey="0:1:0"`), promoting `castShadow=true`. `PCFShadowMap` sets `shadowSide[FrontSide]=BackSide`, so upward ceiling back-normals `(0,+1,0)` rasterize into the shadow map across all 24h (`sunLight.y >= 2.5m`), blocking downward midday `sunLight` on both floors and adding non-casters (`rugMat`, `foliageGreen`, `chalkboard`, `brassMetal`) to the shadow pass. | Key `archBuckets` by `${targetMat.uuid}:${obj.castShadow?1:0}:${obj.receiveShadow?1:0}` instead of OR-promoting flags. |
| **C5** | **Visual-vs-benchmark split in QA report hides `?uncapped=1` downgrades** | `tests/e2e-stress.py:218, 240, 296, 356, 476, 580` vs `:642, 725`; `QA_EVAL_REPORT.md:5, 80-86` (**NEW**) | S5#2, **EMP** | All 5 published screenshots rendered on default `/` (`AA+IBL ON`, `textures=20`), while every FPS table came from `?uncapped=1` (`AA+IBL OFF`, `textures=19`), with zero disclosure or `?uncapped=1` screenshots. | Capture screenshots from the exact same URL/renderer flags that generate the benchmark table and assert pixel parity (`meanAbsRgbDiff < 1.0`) between default and benchmark modes. |
| **C6** | **`lifecycle20x` never executes or verifies `HouseSceneController.dispose()`** | `tests/e2e-stress.py:843-901`; `App.tsx:151-180, 311-316`; `QA_EVAL_REPORT.md:74-76` (**NEW**) | S5#3, **EMP** | `titlePlay10x` only calls `setMode('title')`; `reload10x` checks post-reload only (destroying the old JS realm without React unmount, while exhibiting an uninvestigated `+14.16 MB` alternating even-reload heap sawtooth). An empty `dispose() {}` passed 20/20 cycles. | Add in-page React unmount/remount loop verifying `geometries === 0`, `textures === 0`, raw WebGL2 buffers/syncs freed, `__SUBUH_DIAG__ === undefined`, canvas detached, and WebAudio context `'closed'`. |

### 5.2 `[HIGH]` Findings (17)

| ID | Finding | File:Line (Origin) | Slice / Proof | Impact | Concrete Surgical Fix |
|---|---|---|---|---|---|
| **H1** | **8-frame `syncQueue` adds up to 8 frames input lag, inflates FPS `2.13×`, busy-spins 1 CPU core & causes Clear/Mist spikes** | `HouseSceneController.ts:1386-1429, 1479-1491` (**NEW**) | S1#4, S5#5, **EMP** | `avgQueueDepth = 7.26/8` (DPR=1) / `7.40/8` (DPR=2) → `~31–44 ms` / `~63–78 ms` GPU queue latency; inflates FPS `191.3→408.1` (`2.13×`); zero-backoff `MessageChannel` polling burns 100% of 1 CPU core; causes `51–53` >10ms spikes (`p99=15.5ms`) at DPR=1 and `p95=23ms / p99=25.2ms` (`39.7 FPS` 1% low!) at DPR=2. | Cap `syncQueue` to `1` (strict benchmark) or `<= 2` (interactive); back off with `setTimeout(..., 1)` when unsignaled; report GPU-completion deltas, not CPU submission deltas. |
| **H2** | **Whole-house `batchedArchGroup` + 360° outdoor merge kills frustum culling (`101k` tris in Living via `transmission` pass)** | `HouseSceneController.ts:908-938, 1020-1107`; `outdoorBuilder.ts:614-622, 826-836`; `furnitureBuilder.ts:405-413` (**NEW**) | S1#5, S2#1, **EMP** | `95.5%` (`30,704/32,140`) of outdoor tris (`bsR=54.38m` matte, `25.83m` canopy, `23.69m` bark, `26.66m` fence) + entire 2-story interior never cull (`48.4–51.8k` tris every room). Living coffee-table `glassMat` (`transmission: 0.85`) re-renders ALL opaque meshes a 2nd time → **`101,424` tris**, slashing DPR=1 default FPS from `209–245` down to **`119–128 FPS`**. | Partition `batchedArchGroup` into 7 room/zone groups and outdoor static yard/trees/windows/patio into 4 cardinal sectors (N/S/E/W). Replace or scope `coffeeTable` `transmission` pass (e.g., low-roughness `opacity` specular glass or half-res transmission RT) to easily exceed 165 FPS *with* MSAA + PMREM ON! |
| **H3** | **Coarse `0.25` roughness/metalness quantization distorts PBR & strips `polygonOffset` / `MeshPhysicalMaterial` guards** | `HouseSceneController.ts:170-190, 1046-1064`; `furnitureBuilder.ts:1382-1392` (**NEW**) | S1#6, S2#5, **EMP** | Shifts `plushSofa`/`wallMat` `0.88→1.00` (confirmed in `diff-baseline-vs-default-living.png`: `maxDiff=96`, `p99=17`, `3.02%` px>10), `mGlass` `0.06→0.00`, `glassArt` `0.08→0.00`, `ceramicWhite` `0.18→0.25` (**3.7× GGX α²**), `whiteTrim` `0.62→0.50` (mismatches window casings), singleton `stoneCounter`/`binOuter` quantized with **0 draw calls saved**. Strips `polygonOffset (-1,-1)` from foyer `rugMat`. | Guard `mat.constructor === THREE.MeshStandardMaterial` and exclude non-default `polygonOffset`, `flatShading`, `alphaTest`, `depthWrite/Test`, `blending`, `wireframe`, `envMapIntensity`, `shadowSide`, `fog`, `toneMapped`. Skip quantization on singletons and `r < 0.2` / `m > 0.5`; use `0.05` step or exact `(r,m)`. |
| **H4** | **Shadow-flag OR-escalation in `batchGroupMeshes` inflates `castShadow` tris `+152%` & `receiveShadow` tris `+275%`** | `furnitureBuilder.ts:120-136, 164-165`; `outdoorBuilder.ts:340-355, 836` (**NEW**) | S2#2 (`tsx` measured) | Across 13 builders: `castShadow` `3,312 → 8,352` tris (`+152%`; Dining **9.0×** `244→2,200`, Upstairs **5.27×**, Foyer **2.75×**, Study **2.36×**); `receiveShadow` `1,252 → 4,696` (`+275%`; Dining **183×** `12→2,200`, Bedroom `+169%`). Outdoor `patioMat` `receiveShadow` `48→220` (**4.58×**). Unintended self-shadowing & 3.75× more PCF taps. | Key `batchGroupMeshes` buckets by composite `(mat, castShadow, receiveShadow, renderOrder)`. |
| **H5** | **Uncancellable `MessageChannel` duplicate-loop race** | `HouseSceneController.ts:1351-1358, 1386-1408, 1428, 1874-1880` (**NEW**) | S1#7 | `cancelPendingTick()` cannot cancel an already-queued `port2.postMessage(null)`. Rapid pause→resume, visibility flip, or `setUncappedFps` toggle spawns **2+ concurrent uncapped loops permanently** (multiplied GPU submits, CPU burn, `elapsedSec` speed). | Add monotonic `loopToken` incremented in `cancelPendingTick()`; send `port2.postMessage(this.loopToken)` and ignore mismatched `e.data` in `onUncappedPortMessage`. |
| **H6** | **Solid Foyer↔Dining wall tunneling defeats new sub-stepping (`0.05m <= 0.12m`)** | `houseLayout.ts:144, 156, 285`; `HSC:763` (**PRE**) | S3#1 (`tsx` repro) | Foyer main hall `minZ: 2.3` extends `0.28m` *through* solid wall at `z=2.5` (`[2.42,2.58]`) for `x∈[-2.05,-1.30]`, leaving a `0.05m` gap `< MAX_MOVE_SUBSTEP (0.12m)`. Walking north at `x=-1.6` passes straight through the wall at 30 FPS (`z: 3.0→-1.5`). | Raise Foyer main hall `minZ` from `2.3` to `2.70` (doorway zone `:148` already bridges `x:-1.15..0.84, z:2.0..2.9`). |
| **H7** | **Full-height wall penetrations & camera near-plane (`0.08m` / `0.117m` corner) clips** | `houseLayout.ts:121-122, 140, 144, 150, 152, 154, 158, 166, 188` (**PRE**) | S3#2 (`tsx` verified) | Walkable directly inside solid geometry: Bedroom `maxZ:-4.4` vs wall `-4.5` (`-0.180m`, pokes outdoors), Upstairs `maxZ:2.52` vs SE wall `2.5` (`-0.100m`) + newel (`-0.047m`), Bedroom NW alcove (`-0.040m`), Hallway jambs (`-0.040m`). Near-plane clips on Living E, Foyer W, doorway jambs, stair rails (`0.012m` E). | Inset Bedroom `maxZ`→`-4.72`, Upstairs SE `maxZ`→`2.28`, NW alcove `maxZ`→`-8.10`, Hallway `x`→`[-5.40,-4.20]`, Living `maxX`→`-2.44`, Foyer `minX`→`-1.96`; enforce `>= 0.14m` global wall clearance. |
| **H8** | **Axis-aligned sub-step spin bug (`2,048` wasted iterations / `143×` slowdown)** | `houseLayout.ts:286, 341-355` (**NEW**) | S3#3 (`tsx` bench) | Pure N/S or E/W wall collision calls `slideX(x, z)` / `slideZ(x, z)` (the current walkable point!), succeeds, and hits `continue` instead of `break`, burning up to `MAX_MOVE_SUBSTEPS=2048` (`155.09 ms` vs `1.08 ms` diagonal for 500 calls). | Guard `if (targetX !== x)` before `slideX` and `if (targetZ !== z)` before `slideZ`; cap `MAX_MOVE_SUBSTEPS` at `256` (`30.7m` > `25.3m` house diagonal). |
| **H9** | **`trimGroup` wrapper breaks window-trim hoisting (dead code, +6 draw calls)** | `windowRig.ts:147, 373`; `HouseSceneController.ts:1000-1018` (**NEW**) | S1#8, S2#3 (`tsx` verified) | `batchGroupMeshes(trimGroup)` wraps the merged `whiteTrim` mesh in a child `Group`; `HSC:1004` scans only direct `win.group.children`, matching **0/7** windows (+6 wasted draw calls & mismatched trim roughness `0.62` vs `0.50`). Same wrapper on `curtainGroup` (`:391`) & `beamGroup` (`:419`). | Hoist merged mesh children directly onto `win.group` at `windowRig.ts:373, 391, 419` and switch `HSC:1004` to `.traverse()` skipping `slatPivotGroup`. |
| **H10** | **Orphaned paid Genie 4 WebRTC session during `connecting` + `stop()` close deadlock** | `GenieWorldModal.tsx:103-116, 161-190, 239-244`; `genieClient.ts:89-200` (**PRE** + **NEW**) | S4#1 | No `AbortSignal`, `connectSeqRef`, or post-`await` `mountedRef`/`isOpenRef` check. Closing modal mid-connect leaks live **billed** 720p@24fps + 48kHz sessions up to 120s. `send(setupEvent)` throw leaks `session`; `stop()` awaits `endedLoop` with no timeout, only calls `detach()` in `catch`, never clears `videoEl.srcObject`. | Thread `AbortSignal` + `connectSeqRef` through `connectGenieLiveWorld`; call `ctrl.stop()` if stale/closed/unmounted; race `complete()+endedLoop` with 2s timeout; `detach()` + `videoEl.srcObject = null` in `finally`; gate callbacks on `!closed`. |
| **H11** | **`AmbientHouseAudio` checks `document.hidden` 10× but never listens to `visibilitychange`** | `ambientAudio.ts:30-302`; `HSC:1756-1765` (**NEW**) | S4#2 | Looping `breezeSrc` + `rainSrc` keep playing audibly in background tabs; if unlocked/unpaused while hidden, returning to tab never resumes `AudioContext` (permanently silent). | Bind `document` `visibilitychange` inside `AmbientHouseAudio.start()` (removed in `dispose()`): `suspend()` when hidden, `resume()` when visible and `!paused && !muted`. |
| **H12** | **`playSwitchClick` leaks `OscillatorNode`/`GainNode` and queues blast while suspended** | `ambientAudio.ts:273-295` (**NEW**) | S4#3 | Unlike thunder/zoom/footstep, omits `if (this.ctx.state !== 'running') return;`. Schedules `osc.start(now)/stop(now+0.05)` at frozen `currentTime` while suspended; `onended` never fires, leaking nodes & firing all queued clicks in one clipped burst upon unlock. | Return early when `this.ctx.state !== 'running'` (or schedule inside `resume().then(...)` after re-checking `state === 'running' && !muted && !paused && !document.hidden`). |
| **H13** | **`handleRequestGpsWeather` excluded from `weatherAbortRef` / `weatherRequestIdRef`** | `App.tsx:238-252` (**NEW** gap) | S4#4 | Late `getCurrentPosition` callback overwrites newer user city selection, resets manual `weatherMode` to `'live'`, clears newer city's spinner on error, and fires `/api/weather` after unmount. | Abort `weatherAbortRef.current`, reserve `const gpsReqId = ++weatherRequestIdRef.current`, and bail in both GPS callbacks if `gpsReqId !== weatherRequestIdRef.current`. |
| **H14** | **`weatherCache` FIFO eviction + `safeCity` key bypass + no stampede dedupe** | `server.ts:46-65, 90-98, 121-177` (**NEW**) | S4#5 | Cache hits don't promote LRU order; `safeCity` inside `cacheKey` (`L90`) lets 129 requests to the **same coordinate** with unique `city=` bypass cache, trigger 129 duplicate Open-Meteo calls, and evict hot presets. No in-flight dedupe or negative caching. | Key strictly by normalized `${latKey},${lonKey}` (`-0.00 → 0.00`), inject `locationName: safeCity` on response, promote hits (`delete`+`set` LRU), coalesce concurrent misses via `inFlight` Map, cache fallbacks 15–30s. |
| **H15** | **Un-rate-limited paid `POST /api/genie/session` + raw upstream `details` leak** | `server.ts:199-260` (**PRE**) | S4#6 | Zero rate limit, concurrency cap, origin check, or upstream timeout on billed `models/genie-4` token minting; returns raw SDK `details: rawMsg` (`L257`) to clients. | Add per-IP rate limit, active-session cap, `Origin` check (prod), upstream timeout; log `rawMsg` server-side only and omit `details` in prod responses. |
| **H16** | **60s soak `initial10sFps` inflated `2.27×`, unasserted `p95`/`p99` spikes & phase/weather/mean mismatch** | `tests/e2e-stress.py:613, 637-715, 740-838`; `QA_EVAL_REPORT.md:14-23, 71` (**NEW**) | S5#4, S5#5, S5#6, **EMP** | Soak sampled aged-out 240-frame `diagFPS` after idle tail (`294.30` reported vs `<= 129.6` wall FPS at `t=0..10s`; `programs` `33→70` unasserted), compared unmatched rooms (`Living` vs `Bedroom/Study`). `6/11` phases failed `p95<=6.06ms` & `mist` hit `p99=16.9ms` (59.2 FPS) with no assertions. Left weather on non-deterministic `live`, used mismatched phase sets & wrong min baseline (`22.22` soak vs `26.86` room), and inflated FPS `+8.1%` via arithmetic vs harmonic mean (`280.84` vs `259.81`). | Compute interval `wallFps`, anchor pre/post-soak FPS in the same room, assert `programs` stability, assert `p95`/`p99`, lock deterministic mocked `clear` weather, compare identical phase matrices (incl. 4/4 lamps), and report harmonic mean FPS. |
| **H17** | **Unmocked live Open-Meteo flood leaves `MAX_WEATHER_CACHE=128` eviction unverified + untested critical paths** | `tests/api-stress.test.ts:202-263`; `tests/e2e-stress.py` (**NEW**) | S5#7, S5#8 | Offline/429 hits `isFallback: true` without calling `setWeatherCache()`, so `weatherCache` stays size `0` and passes untested. `e2e-stress.py` omits `WEBGL_lose_context`, `device_scale_factor=2`, active Genie teardown, `visibilitychange`, and GPS race. | Add `OPEN_METEO_BASE_URL` env seam + in-test HTTP stub asserting `isFallback===false`, cache hits, and FIFO/LRU eviction. Integrate `neon-audit-probe.py` context-loss, DPR=2, and unmount checks into E2E. |

### 5.3 `[MEDIUM]` Findings (22)

| ID | Finding | File:Line (Origin) | Slice | Summary & Surgical Fix |
|---|---|---|---|---|
| **M1** | Incomplete `dispose()` & error-path cleanup | `HSC:451, 1031-1064, 1091-1095, 1455-1471, 2143`; `proceduralTextures.ts:188-252` (**PRE**+**NEW**) | S1#11, S2#6, **EMP** | **Confirmed:** 6 `InstancedMesh`es skip `obj.dispose()` → **6 leaked raw `WebGLBuffer`s**. Also unused 512×512 `vistaTex` (`~1 MB` canvas RAM) never bound/disposed; software-GL `afterDraw` closure leaks `WebGLSync` on cancel; `mergeGeometries() === null` already disposed inputs & leaks `vcMat`. Fix: call `obj.dispose()` on `InstancedMesh`, drop `vistaTex`, track `afterDraw` sync, guard null merge. |
| **M2** | Latent `passthroughStatic` double-transform bug | `HouseSceneController.ts:1034-1039` (**NEW**) | S1#10 | `obj.applyMatrix4(obj.matrixWorld)` premultiplies `P·L` onto `L` → `P·L²` (doubling local transform). Currently latent (0 matching objects in `archGroup`). Fix: `obj.matrixWorld.decompose(obj.position, obj.quaternion, obj.scale)` after traverse. |
| **M3** | Cross-namespace `frameId` cancellation | `HouseSceneController.ts:1352-1353` (**NEW**) | S1#12 | Calls both `cancelAnimationFrame(frameId)` and `clearTimeout(frameId)` on one ID despite disjoint browser ID pools; can cancel unrelated timers/callbacks. Fix: split into `rafId` and `timeoutId`. |
| **M4** | Resizing while `paused` blanks canvas | `HouseSceneController.ts:1906-1910, 2090-2098` (**NEW**) | S1#13 | `renderer.setSize()` clears backbuffer while paused loop is stopped. Fix: render once at end of `handleResize()` when `mode === 'paused' && !isContextLost`. |
| **M5** | `nearWindow` binary culling pops atrium rain/mist | `HouseSceneController.ts:1260-1284` (**NEW**) | S1#14 | Cross-floor `9.5m` hard cutoff hides `upNorthWin` (`11.3m` from foyer) and pops `upEastWin` (`9.1m`→off `0.45m` south), while same-floor `15.5m` updates all 7/7 windows in Hallway/Dining/Study. Fix: smooth distance fade + frustum check. |
| **M6** | `staticMatteMat` flattens metallic/semi-matte outdoor PBR | `outdoorBuilder.ts:781-834` (**NEW**) | S2#4 | Forces streetlamp `arm` `metalness 0.50→0.04, roughness 0.50→0.86`, `extTrimMat` `0.65→0.86`, `streetMat` `0.72→0.86`, `fenceWoodMat` rails `0.90→0.86` (mismatching `picketInst`). Fix: exclude `metalness > 0.15`, split semi-matte vs matte, keep rails on `fenceWoodMat`, add property guards. |
| **M7** | `applyTreeSwayShader` unrotated normals, Euler divergence & tight `+0.5m` sphere | `outdoorBuilder.ts:522-544, 614-622` (**NEW**) | S2#7 | Doesn't rotate `objectNormal` (`4.63°` peak storm sway → ~8% grazing `N·L` error); `R_z*R_x` vs orig `Euler XYZ` gives `0.936m` tip divergence; `+0.5m` radius pad is **smaller** than individual tree tip sway (`0.514m` bark, `0.569m` canopy — will clip once trees are split by sector!). Fix: patch `#include <beginnormal_vertex>`, pad `>= 0.75m`. |
| **M8** | Unconditional `toNonIndexed()` + double-merging doubles geometry RAM (`+2.91 MB`) | `furnitureBuilder.ts:38-65, 114-121`; `outdoorBuilder.ts:132, 200, 269, 558-609, 794-836`; `HSC:113` (**NEW**) | S2#8 | Destroys vertex-cache indexing even on 1-mesh buckets; Furniture `668→1,493 KB` (`+124%`), Outdoor `2,153→4,206 KB` (`+95.4%`), Windows `94→125 KB` (`+32.5%`); merges trees/houses/furniture twice at startup via duplicate `normalizeForMerge`. Fix: skip single-mesh clone/de-index, preserve indices, drop intermediate merges, use normalized `Uint16Array` linear vertex colors. |
| **M9** | `normalizeForMerge` / `batchGroupMeshes` latent hazards | `furnitureBuilder.ts:51-55, 99-118, 157-159` (**NEW**) | S2#9 | Strips `color` attribute on non-excluded `vertexColors` meshes (renders black); disposes shared `srcGeo`; ignores `Group.visible=false`; inverts winding on negative-det scale. Fix: preserve `color`, bail on `!node.visible` pre-recursion, track retained geos, flip winding if `det < 0`. |
| **M10** | Window `mistPoints` unpadded `boundingSphere` under GPU drift | `windowRig.ts:224-253` (**NEW**) | S2#10 | Drift (`0.201m`) + sprite half-size (`0.34m`) exceed rest sphere (`1.266m`), prematurely culling wisps at oblique angles. Fix: `mistGeo.boundingSphere.radius += 0.60`. |
| **M11** | Unguarded mutable shared-object memoization & aliasing | `lightingModel.ts:381-441`; `weatherModel.ts:174-323, 342-384` (**NEW**) | S3#4 | Cached objects aren't frozen (`result.atmosphere === base` on clear); `applyWeatherToAtmosphere` checks `base` by ref only. Zero active mutations today, latent corruption risk. Fix: `Object.freeze()` cached outputs & return `Readonly<...>`. |
| **M12** | Quantization boundary hysteresis (call-order-dependent outputs) | `lightingModel.ts:387, 407-416, 435`; `weatherModel.ts:353, 360-379` (**NEW**) | S3#5 | Quantized cache key (`round(m*1000)`, `round(z*10000)`) with unquantized outputs causes opposite `presetMatch`/`phaseLabel`/`formattedTime`/`isZoomedIn` across thresholds (e.g. `324.9998` vs `325.0002`, `1.04` vs `1.04004`). Fix: compute from quantized value or key on exact scalar. |
| **M13** | Near-zero margins on Study desks & Dining sideboard + pre-existing furniture clips | `houseLayout.ts:174-212, 223-230` (**NEW**+**PRE**) | S3#6 | Zero-radius player point; Dining sideboard has `0.000m` N/S & `+0.004m` E margin; Study desks `+0.006m` S past chair backs (`dz+0.624`). Pre-existing negative margins: Dining head chairs `-0.10m`, Living end-table `-0.05m`, Upstairs side table `-0.03m`, Foyer bottom newel unblocked. Fix: pad `+0.08m` (or add player radius) & expand Dining/Living/Upstairs AABBs. |
| **M14** | Stair damped `playerFloorY` frozen on stop & unclamped lag trap | `houseLayout.ts:246-276, 293-359`; `HSC:1589-1635` (**PRE**×**NEW**) | S3#7 | Releasing `W`/`S` on stairs freezes camera `0.12–0.18m` off true step height (explains E2E `3.109` vs `3.120`); unclamped lag jump (`z:4.5→2.2`) can exceed `0.75m` gate. Fix: split undamped `physicsFloorY` from always-damped `visualFloorY`. |
| **M15** | Focus trapped on sliders & `<select>` disables all gameplay keys incl. `Escape` | `BottomControlDock.tsx:167-246`; `App.tsx:344-351` (**PRE**) | S4#7 | Sliders/selects never blur, and global keydown ignores `HTMLInputElement`/`HTMLSelectElement`, leaving `WASD`/`E`/`B`/`P`/`Escape` dead. Fix: blur sliders on `onPointerUp`, selects on `onChange`, allow `Escape` to blur. |
| **M16** | Remaining `React.memo` invalidations on always-mounted closed modals & `zoomSnapshot` | `App.tsx:407-419, 507-561` (**NEW**+**PRE**) | S4#8 | `PauseModal`, `GenieWorldModal`, `HandycamOverlay` stay mounted while closed and re-run hooks every 80ms during zoom / slider drags; `BottomControlDock` takes whole `zoomSnapshot` object. Fix: conditional mounting + pass primitive `isZoomedIn`/`zoomLabel`. |
| **M17** | `setPaused(true)` async `resume()` race | `ambientAudio.ts:150-160` (**NEW**) | S4#9 | Gating `suspend()` on `ctx.state === 'running'` drops pauses during in-flight `resume()`. Fix: call `suspend()` unconditionally when `state !== 'closed'` and re-check `paused`/`hidden` in `resume().then()`. |
| **M18** | `AmbientHouseAudio.start()` ignores pre-start `setPreset()` & `setWeather()` | `ambientAudio.ts:69-98, 162-194` (**PRE**) | S4#10 | Hardcodes initial filter/gain (`mist` starts silent at `pendingRainIntensity=0`). Fix: apply `setPreset`/`setWeather` at end of `start()`. |
| **M19** | Unhandled rejection & reopen timer race in `triggerSteer` / `steerWorld` | `GenieWorldModal.tsx:192-209`; `genieClient.ts:174-185` (**PRE**) | S4#11 | No `catch` on `await steerWorld`; old `finally` sets cooldown over reopened session; sleeps 150ms after 10th send. Fix: add `catch`, guard with `connectSeqRef`, sleep only `if (i < 9 && !closed)`. |
| **M20** | Leaked 4.5s `setTimeout` on fetch error, untimed `upstream.json()`, empty `?lat=&lon=` → `(0,0)` & static caching pitfalls | `server.ts:72-84, 131-143, 273-286` (**PRE**+**NEW**) | S4#12–14 | `clearTimeout` outside `finally` & before `upstream.json()`; `Number('')===0` fetches Null Island; no `no-cache` on `index.html`; `/assets` `fallthrough:true` & missing `/api/*` 404 return `200 text/html`; 4.67 MiB unused `public/assets/aistudio/*.png` marked `immutable`; no gzip/brotli on 1.39 MB JS bundle. Fix: `try/finally` around `fetch+json`, reject blank coords with 400, add `fallthrough:false`, `/api/*` JSON 404, `no-cache` HTML, hash-scoped `immutable`, compression. |
| **M21** | Impure React state updaters & `Escape` Genie audio overlap | `App.tsx:212-216, 319-323, 329-342, 363-368` (**PRE**+**NEW**) | S4#15 | Imperative controller/audio calls inside `setState(prev => ...)` (breaks StrictMode double-invoke); `Escape` resumes ambient audio before WebRTC `stop()` finishes. Fix: compute next value from ref outside updater; reuse `handleCloseGenieModal`. |
| **M22** | Test harness flaws: 240-frame truncation, unflagged `+5.1 KB/s` heap slope, hollow E2E & fragile API probe | `tests/e2e-stress.py:222-231, 429-504, 576-634, 826-897`; `tests/api-stress.test.ts:39-81, 178-277` (**NEW**) | S5#9–13 | 240-frame buffer drops `47–76%` of 2.5s window (`diagFps` beats `wallFps` up to `+10.7%`); soak heap grows monotonically `28.04→28.30 MB` (`+18.4 MB/hr`, `titlePlay10x` `+36.9 KB/cycle`) hidden under lax `8 MB` cap; several E2E assertions are no-ops; `api-stress` omits `'`/`--`/blank coords, skips mem check if PS returns `null`, allows `120 MB` growth, ignores `p95Ms`, leaves `stdout`/`stderr` pipes undrained. Fix: full-window recording, slope checks (`<1 KB/s`), real assertions, pipe draining. |

### 5.4 `[LOW]` Findings Summary (12 Grouped Items)

- **L1 — Spurious `shadowDirty` writes & tight `1e-4` sun threshold** (`HSC:1241, 1863, 1925, 1932`, S1#15): lamps/weather/blinds don't move `sunLight`; widen `distSq` to `0.04` (`~0.6°`).
- **L2 — Lowered HiDPI DPR cap `2.0 → 1.5` (`1.35` > 2.2M px)** (`HSC:418-423`, S1#16): renders `43.7%` fewer pixels at 2× DPR; disclose clearly.
- **L3 — `normalizeForMerge` / `renderFreshCanvas` / `raycastLampAt` / `dispose` hygiene** (`HSC:166, 1040-1042, 1847, 2034-2037, 2134`, S1#17–19): collect `src.dispose()` into `Set`, skip `visible=false`, guard `renderFreshCanvas`, cache `hitProxy` array, drop redundant `envRenderTarget.texture` add, consider `renderer.forceContextLoss()`.
- **L4 — SkyDome dirty gate omits `presetMatch` & splits `lightningFlash=0.01` inside `lightningQ=5`** (`outdoorBuilder.ts:969-1019`, S2#11).
- **L5 — `cachedMistTex` concurrent-instance hazard & orphan `floorPatchMat` when `hasFloorPatch:false`** (`windowRig.ts:41-64, 429-451`, S2#12a–b).
- **L6 — Minor dead arrays (`yardMistBase`, `mistBasePositions`, `swayingTrees=[]`, `slatMeshes=[]`), unnecessary `DoubleSide` on solid blind boxes, hardcoded bookcase offset, CPU rain streak uploads, `createCarpetTextures` `32,768` `fillRect` calls** (`outdoorBuilder.ts:488, 800, 886, 1076`; `windowRig.ts:209, 309, 320, 566`; `furnitureBuilder.ts:1460`; `proceduralTextures.ts:48-62`, S2#13).
- **L7 — `applyWeatherToAtmosphere` 5 omitted unused fields (`humidity`, `cloudCover`, `wmoCode`, `isFallback`, `updatedAt`) & `locationName: ''` formatting** (`weatherModel.ts:174-209`, S3#8).
- **L8 — Bottom stair east-edge `2cm` snag (`2.02` vs `2.04`) & single-step `<=0.12m` stop-short gap** (`houseLayout.ts:122, 146, 316-319`, S3#9).
- **L9 — `clamp(+Infinity)` returns `min` instead of `max`; `hexToRgb` partial parse; snow WMO codes `71-77, 85-86` unmapped** (`lightingModel.ts:66-83`; `weatherModel.ts:45-71`; `houseLayout.ts:126-129`, S3#10).
- **L10 — UI/A11y polish**: global `Enter`/`Space` intercepts focused preset buttons (`App.tsx:354`); failed city fetch resets name to `'Jakarta'` (`App.tsx:117`); `?autostart=1` `WASD` doesn't unlock audio; stale `hoveredLampLabel` on title return; `BottomControlDock` dual `pointer-events-auto/none` & missing `inert`/`aria-pressed`; hardcoded `05:05 WIB` on `TitleScreenOverlay:25`; missing modal focus traps; literal `` `models/genie-4` `` backticks (`GenieWorldModal:274`); `scratchSeedCanvas` pins ~921 KB permanently (`genieClient.ts:21-43`); missing `displayName` on 5 `React.memo` components (S4 Low).
- **L11 — Audio & Server minor items**: partial `start()` throw leaves `started=true`; `setMuted(true)` keeps `AudioContext` running; 2s brown-noise wrap seam; server missing catch-all 4-arg JSON error handler (`GET /%c0%af` HTML error), `X-Powered-By: Express`, `-0.00` cache key split, non-finite upstream string→`null`, no `SIGTERM` `server.close()` (S4 Low).
- **L12 — Report arithmetic, hardcoded paths & missing test edges**: `QA_EVAL_REPORT.md:70` says `14,774` (`15,853 - 1,090 = 14,763`); `window.gc()` called before `get_diag()`; hardcoded literal `0` error counts & Windows `CHROME_EXE`; no `package.json` test scripts; missing `lightingModel.test.ts` mesh-vs-AABB and immutability tests (S3#11, S5#14–17).

### 5.5 Disproved / Corrected / Latent Audit Hypotheses (Zero False Positives)

| Initial Suspect | Verified Reality on Disk / Live GPU |
|---|---|
| `App.tsx` inline arrow JSX props & `handleQuickZoomToggle` breaking `React.memo` | **Already fixed on disk** (`isZoomedInRef` + `useCallback(..., [])` on all 10 handlers; S4 Verified Win #1). |
| `applyWeatherToAtmosphere` omitting `labelId` from cache key | **`labelId` IS in cache key** (`weatherModel.ts:180, 198, 208, 320`; S3#8). Only 5 currently unread fields are omitted. |
| Tree wind-sway `customDepthMaterial` shadow mismatch | **Latent / no active bug** — all 16 trees have `castShadow = false` in both original zip and current code (S2#7). |
| SkyDome dirty-gate quantization horizon stepping | **Zero stepping** — `maxSunStepDeg = 0.0633°`, strictly finer than 8-bit `#rrggbb` hex roll (S2 Verified Win). |
| `vertexColors` sRGB double-gamma in `normalizeForMerge` | **Bit-exact linear-sRGB** (`ColorManagement.enabled === true`; S1 & S2 Verified Win). |
| `passthroughStatic` `applyMatrix4(matrixWorld)` active visual break | **Currently latent** — 0 `InstancedMesh`/`Points`/`LineSegments`/`Light` nodes live under `archGroup` (S1#10). |
| `roomEnv` / `pmrem` / `envRenderTarget` / `artCanvasMat` / `moteTex` / DOM listener leaks | **Properly disposed** on unmount (`three.info`: `geo 91→0`, `tex 20→0`, `window` listeners `6→0`, `syncs 6→0`; S1#11 + **EMP**). |

---

## 6. Confirmed Wins (Verified Sound & Worth Keeping)

1. **Draw-call & material consolidation (~6× true speedup):** Furniture `594 → 75` meshes (`-87.4%`), Outdoor `434 → 14` objects (`-96.8%`), Windows `254 → 48` objects (`-81.1%`), total scene draw calls **`954.4 → 58.1` (`-93.9%` across 7 rooms)** with exact triangle parity (`15,618` / `32,140` / `2,308`).
2. **`InstancedMesh` Venetian & vertical blinds (`windowRig.ts:68-97, 323-369, 518-545`):** `118` slats → `5` `InstancedMesh`es; exact pivot/spacing, 62% split parity (`0.013°` delta), `0.0008` settle threshold stops uploads after `34–48` frames; fixes original leaked `'mullion'` `slatMat` (`:370-372`).
3. **GPU-offloaded dust motes & mist drift shaders (`HSC:1152-1174`, `outdoorBuilder.ts:915-927`, `windowRig.ts:237-249`):** Proper unique `customProgramCacheKey`s verified against Three.js `0.187.0` shader anchors; zero per-frame CPU trig or buffer uploads.
4. **`PCFSoftShadowMap → PCFShadowMap` & `shadowMap.autoUpdate = false` (`HSC:341-342`):** Removes deprecated Three 0.187 warning and eliminates redundant per-frame 1024×1024 shadow passes once C3 & C4 are fixed.
5. **Pre-parsed RGB tuples + steady-frame memoization + NaN guards (`lightingModel.ts`, `weatherModel.ts`):** 0 color mismatches vs original `lerpHexColor`; zero per-frame allocation on steady frames.
6. **Pause & `document.hidden` loop suspension + `RoomEnvironment` disposal (`HSC:357-362, 1756-1765, 1906-1913, 2168-2171`):** Genuine 0-FPS pause verified; fixes original `RoomEnvironment` leak.
7. **UI callback stabilization, city `AbortController`, Genie `Escape` fix, `PauseModal` `4/4` fix, & audio pause/dispose foundation (`App.tsx`, `ambientAudio.ts`, `GenieWorldModal.tsx`, `server.ts`):** All verified working; server `400`/`413` JSON handler, `nosniff`, and `/assets` headers sound.
8. **Unit/fuzz suite expansion (`lightingModel.test.ts`: `9 → 27` passing tests)** + physical E2E stair climbing (`16` steps), floor-isolated 4-lamp checks, and `Escape` recovery tests.

---

## 7. Recommended Next-Step Fix Plan (Ordered, Non-Colliding Lanes)

Execute Lanes A–D in parallel (disjoint file ownership), then run Lane E verification gate:

### Lane A — Engine, Rendering & Context Recovery (`src/world/HouseSceneController.ts`)
- [ ] **Remove quality downgrades from `?uncapped=1`** (`L331, L355`): keep MSAA + PMREM IBL ON unconditionally (add explicit `?quality=low` if desired).
- [ ] **Fix `syncQueue` depth & duplicate-loop race** (`L1351-1429`): cap queue at `1` (or `<=2` interactive) with `1ms` backoff when unsignaled; add monotonic `loopToken` on `postMessage`; split `frameId` into `rafId`/`timeoutId`.
- [ ] **Fix `onContextRestored`** (`L1751-1754`): extract and re-run `buildEnvironment()` when `!this.uncapped`; set `shadowDirty = true`, reset `lastShadowSunPos` to `NaN`, set `shadowMap.needsUpdate = !isSoftwareGl`; render if `paused`.
- [ ] **Fix `archBuckets` shadow-flag OR bug & per-room culling** (`L1020-1107`): key buckets by `(material.uuid, castShadow, receiveShadow)`; split `batchedArchGroup` into 7 per-room groups (eliminating ceiling shadow blockers + cutting Living's un-culled triangles dramatically).
- [ ] **Fix `0.25` quantization & property guards** (`L170-190, 1046-1064`): check `mat.constructor === THREE.MeshStandardMaterial` + `polygonOffset`/state flags; skip quantization on singletons and `r < 0.2` / `m > 0.5`; use exact or `0.05` step.
- [ ] **Fix lamp shader recompile freeze** (`L1856`): keep `pointLight.visible = true` with `intensity = 0` (eliminates 3.2–6.9s freezes & `+74` shader bloat).
- [ ] **Fix `dispose()` & minor engine bugs** (`L451, 1004, 1036, 1455, 2097, 2143`): call `obj.dispose()` on `InstancedMesh` (eliminates 6 leaked buffers); remove dead `vistaTex`; traverse for `whiteTrim`; use `matrixWorld.decompose()` on `passthroughStatic`; track `afterDraw` sync; render on paused resize; split `physicsFloorY` / `visualFloorY` (`L1614`).

### Lane B — World Batching & Shaders (`furnitureBuilder.ts`, `outdoorBuilder.ts`, `windowRig.ts`, `proceduralTextures.ts`)
- [ ] **Replace or optimize Living coffee-table `transmission: 0.85`** (`furnitureBuilder.ts:405-413`) with low-roughness physical specular/Fresnel glass (or scoped half-res transmission) so default `/` (`AA+IBL ON, 1-sync`) hits **`>= 165 FPS` in Living & all 4 weather modes** (removes the 2× full-scene opaque pass!).
- [ ] **Fix `batchGroupMeshes` shadow-flag OR-escalation** (`furnitureBuilder.ts:120-165`): key by `(mat, castShadow, receiveShadow, renderOrder)`; skip single-mesh clone/`toNonIndexed()`; preserve `color` attr & `Group.visible`.
- [ ] **Split outdoor static yard, trees, windows & patio into 4 cardinal sectors (N/S/E/W)** (`outdoorBuilder.ts:614-622, 826-836`) so 3 sides cull behind camera.
- [ ] **Fix `applyTreeSwayShader`** (`outdoorBuilder.ts:522-544, 616, 621`): rotate `objectNormal` in `#include <beginnormal_vertex>` and pad per-sector bounding spheres by `>= 0.75m`.
- [ ] **Fix `staticMatteMat` material flattening** (`outdoorBuilder.ts:781-834`): preserve metallic streetlamp arm, semi-matte trim/asphalt, and fence rail sheen.
- [ ] **Unwrap `trimGroup` / `curtainGroup` / `beamGroup`** (`windowRig.ts:373, 391, 419`), pad `mistPoints` `boundingSphere` `+0.60m` (`:224-253`), guard `floorPatchMat` inside `if (hasFloorPatch)`, and remove unused `createOutsideVistaTexture` (`proceduralTextures.ts:188`).
- [ ] **Keep `pointLight.visible = true` (`intensity = 0`) at creation** (`furnitureBuilder.ts:513, 678`) in lockstep with Lane A.

### Lane C — Collision, Memoization & Unit Tests (`houseLayout.ts`, `lightingModel.ts`, `weatherModel.ts`, `lightingModel.test.ts`)
- [ ] **Fix Foyer↔Dining wall tunneling** (`houseLayout.ts:144`: `minZ: 2.3 → 2.70`), wall penetrations/clips (Bedroom `maxZ: -4.72`, Upstairs SE `maxZ: 2.28`, NW alcove `-8.10`, Hallway `[-5.40,-4.20]`, stair landing `maxX: 2.04`).
- [ ] **Fix axis-aligned sub-step spin bug** (`houseLayout.ts:286, 341-355`): guard `targetX !== x` / `targetZ !== z`; cap `MAX_MOVE_SUBSTEPS = 256`.
- [ ] **Pad Study desk, Dining sideboard & pre-existing furniture AABBs** (`houseLayout.ts:174-212`).
- [ ] **`Object.freeze()` memoized outputs & eliminate quantization hysteresis** (`lightingModel.ts`, `weatherModel.ts`); use `locationName || 'Jakarta'`.
- [ ] Add unit tests in `lightingModel.test.ts` covering wall tunneling, mesh-vs-AABB margins, axis-aligned spin early-exit, `Object.isFrozen`, and threshold monotonicity.

### Lane D — UI, Audio, Genie Client & Server (`App.tsx`, `src/components/*.tsx`, `ambientAudio.ts`, `genieClient.ts`, `server.ts`)
- [ ] **Fix Genie 4 WebRTC abort/connectSeq/`stop()` timeout + `finally` `detach()` + `srcObject=null`** (`GenieWorldModal.tsx`, `genieClient.ts`).
- [ ] **Fix `AmbientHouseAudio`**: add `visibilitychange` listener, guard `playSwitchClick` on `ctx.state === 'running'`, fix `setPaused(true)` async `resume()` race, and apply pre-start preset/weather in `start()`.
- [ ] **Fix `App.tsx` & `BottomControlDock.tsx`**: wire `handleRequestGpsWeather` into `weatherAbortRef`/`weatherRequestIdRef`; blur sliders/selects so gameplay keys & `Escape` stay responsive; conditionally mount closed modals + pass primitive zoom props; move side effects out of `setState` updaters.
- [ ] **Harden `server.ts`**: remove `safeCity` from `weatherCache` key, promote LRU on hit, add `inFlight` dedupe + short negative cache, wrap `fetch`+`json()` in `try/finally clearTimeout`, reject blank `?lat=&lon=` with `400`, rate-limit `POST /api/genie/session` & strip `details` in prod, add `/assets` `fallthrough:false`, `/api/*` JSON `404`, `no-cache` on `index.html`, and gzip/brotli compression.

### Lane E — Verification Gate (`tests/e2e-stress.py`, `tests/api-stress.test.ts`, `tests/neon-audit-probe.py`)
- [ ] Add `OPEN_METEO_BASE_URL` mock stub in `api-stress.test.ts` to prove `MAX_WEATHER_CACHE=128` LRU eviction; drain `stdout`/`stderr` pipes; test blank coords & `'`/`--` sanitization; assert `p95Ms`.
- [ ] Run `tests/neon-audit-probe.py` after Lanes A–D and require:
  - **DPR=1 default `/?autostart=1` (AA=ON, PMREM=ON, 1-sync):** `>= 165 FPS` across **all 7 rooms + all 4 weather modes + 4/4 lamps ON**, `p95 <= 8.0 ms`, `p99 <= 10.0 ms`.
  - **Visual diff (default vs `?uncapped=1`):** `meanAbsRgbDiff < 1.0`, `|lumaDelta| < 0.5`.
  - **Lamp toggles 1..4:** `0` added shader programs (`programs` flat), `stepWallMs < 350 ms` (incl. `250ms` sleep).
  - **`WEBGL_lose_context` → restore:** `shadowPassesAfterRestore >= 1`, `|lumaDelta| < 1.0` on default `/` (both shadows AND PMREM IBL restored).
  - **Real unmount `dispose()`:** `geometries = 0`, `textures = 0`, raw GL `InstancedMesh` buffers freed (`buffers <= 2`), `syncs = 0`, `0` leaked window/document listeners.
