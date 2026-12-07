"""
Empirical Differential Audit Probe for Subuh - Rumah 3D & Cahaya Vignette.

Measures:
1. True Apples-to-Apples Hardware GPU Benchmarks (1920x1080 at DPR=1 and DPR=2):
   - default_aa_ibl_1sync: /?autostart=1 (MSAA=ON, RoomEnvironment PMREM=ON) driven by
     1-in-flight MessageChannel + gl.fenceSync(SYNC_GPU_COMMANDS_COMPLETE, 0) + gl.flush()
     (matching baseline-metrics.json methodology)
   - uncapped_noaa_noibl_8sync: /?autostart=1&uncapped=1 (as-shipped syncQueue=8, MSAA=OFF, PMREM=OFF)
   - uncapped_noaa_noibl_1sync: /?autostart=1&uncapped=1 constrained to 1-in-flight GPU sync
   - Presets (subuh/pagi/sore) + 4/4 lamps shader recompilation check + raw spike distribution
2. Matched 1920x1080 Visual Fidelity Diff (default AA+PMREM vs ?uncapped=1 No-AA/No-IBL):
   - Living Room (Subuh 05:05 & Pagi 06:15 clear), Bedroom (Subuh 05:05 clear),
     Dining (Pagi 06:15 clear), Storm Patio (Dining, Subuh 05:05 storm)
   - Plus comparison vs original unmodified baseline-subuh.png if present
   - Saves composite comparison PNGs (Default | Uncapped | 8x Amplified Diff + 2x Zoom Crops)
3. Real WEBGL_lose_context -> restoreContext() Probe (both default & uncapped) &
   Real React unmount / HouseSceneController.dispose() VRAM + raw WebGL2 + listener leak probe.

Usage:
  python tests/neon-audit-probe.py [--port 3129] [--screenshot-dir <dir>] [--report-path qa-reports/neon-audit-report.json]
"""

from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw
from playwright.sync_api import ConsoleMessage, Error as PlaywrightError, Page, Route, sync_playwright

CHROME_EXE = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
PROJECT_DIR = Path(r"C:\Users\asd\.gemini\antigravity\scratch\subuh-rumah-3d-cahaya-vignette")
DEFAULT_SCREENSHOT_DIR = Path(
    r"C:\Users\asd\.gemini\antigravity\brain\acb0a6a2-2555-4ca9-bc45-efc6e6093e6c"
)
DEFAULT_REPORT_PATH = PROJECT_DIR / "qa-reports" / "neon-audit-report.json"
BASELINE_METRICS_PATH = PROJECT_DIR / "qa-reports" / "baseline-metrics.json"
BASELINE_SCREENSHOT_PATH = Path(
    r"C:\Users\asd\.gemini\antigravity\brain\01be09a5-5864-482c-87f0-406ec50488bf\baseline-subuh.png"
)

CHROME_ARGS = [
    "--headless=new",
    "--ignore-gpu-blocklist",
    "--enable-precise-memory-info",
    "--js-flags=--expose-gc",
]

ROOM_MAP = [
    ("Ruang Tamu", "living"),
    ("Lorong Kamar", "hallway"),
    ("Kamar Tidur", "bedroom"),
    ("Ruang Makan & Dapur", "dining"),
    ("Teras Dalam & Tangga", "foyer"),
    ("Lantai 2 · Ruang Atas", "upstairs"),
    ("Ruang Belajar", "study"),
]

WEATHER_MODES = ["clear", "mist", "rain", "storm"]

MOCK_WEATHER_JSON = json.dumps(
    {
        "locationName": "Jakarta",
        "condition": "clear",
        "temperatureC": 25.0,
        "humidity": 78,
        "windSpeedKmh": 6.0,
        "precipitationMm": 0.0,
        "cloudCover": 20,
        "wmoCode": 1,
        "labelId": "Cerah Berawan",
        "updatedAt": "2026-12-07T05:05:00Z",
        "isFallback": False,
    }
)


def make_init_script(mode: str, deterministic_rng: bool = False) -> str:
    """
    Build addInitScript JS for one of:
      - 'raf_1sync': drive window.requestAnimationFrame via MessageChannel + 1-in-flight gl.fenceSync
      - 'passive': observe GL draw calls, syncQueue depth, shadow passes, resources, listeners
      - 'mc_1sync': force app's ?uncapped=1 MessageChannel loop to wait until previous fenceSync completes (depth <= 1)
    """
    rng_js = ""
    if deterministic_rng:
        rng_js = """
        let __seed = 0x51a7c0de;
        Math.random = function() {
            __seed |= 0;
            __seed = (__seed + 0x6D2B79F5) | 0;
            let t = Math.imul(__seed ^ (__seed >>> 15), 1 | __seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        """

    return f"""
    (() => {{
        const MODE = {json.dumps(mode)};
        {rng_js}
        const OrigMessageChannel = window.MessageChannel;
        const origGetContext = HTMLCanvasElement.prototype.getContext;
        const origRAF = window.requestAnimationFrame.bind(window);
        const origCAF = window.cancelAnimationFrame.bind(window);

        const state = {{
            mode: MODE,
            contexts: [],
            mainGl: null,
            gpuRenderer: 'unknown',
            contextAttrs: null,
            sampling: false,
            frameDeltas: [],
            frameDrawCalls: [],
            queueDepthSamples: [],
            maxQueueDepth: 0,
            currentFrameDraws: 0,
            lastCompletedMs: 0,
            lastSubmitMs: 0,
            submitDeltas: [],
            shadowPassCount: 0,
            totalShadowDraws: 0,
            liveSyncs: new Set(),
            lastCreatedSync: null,
            syncArmedForNextPost: false,
            // Raw WebGL2 resource tracking on main context
            res: {{
                buffers: new Set(),
                textures: new Set(),
                framebuffers: new Set(),
                renderbuffers: new Set(),
                vaos: new Set(),
                programs: new Set(),
                shaders: new Set(),
                syncs: new Set(),
            }},
            resTotals: {{
                buffersCreated: 0, buffersDeleted: 0,
                texturesCreated: 0, texturesDeleted: 0,
                framebuffersCreated: 0, framebuffersDeleted: 0,
                renderbuffersCreated: 0, renderbuffersDeleted: 0,
                vaosCreated: 0, vaosDeleted: 0,
                programsCreated: 0, programsDeleted: 0,
                shadersCreated: 0, shadersDeleted: 0,
                syncsCreated: 0, syncsDeleted: 0,
            }},
            listeners: {{
                windowAdded: [],
                windowRemoved: 0,
                docAdded: [],
                docRemoved: 0,
            }},
            activeWinListeners: new Map(),
            activeDocListeners: new Map(),
        }};

        // Track window/document event listeners for dispose leak verification
        const origWinAdd = window.addEventListener.bind(window);
        const origWinRem = window.removeEventListener.bind(window);
        window.addEventListener = function(type, fn, opts) {{
            if (typeof fn === 'function') {{
                const key = type;
                let s = state.activeWinListeners.get(key);
                if (!s) {{ s = new Set(); state.activeWinListeners.set(key, s); }}
                s.add(fn);
            }}
            return origWinAdd(type, fn, opts);
        }};
        window.removeEventListener = function(type, fn, opts) {{
            if (typeof fn === 'function') {{
                const s = state.activeWinListeners.get(type);
                if (s && s.delete(fn)) state.listeners.windowRemoved++;
            }}
            return origWinRem(type, fn, opts);
        }};
        const origDocAdd = document.addEventListener.bind(document);
        const origDocRem = document.removeEventListener.bind(document);
        document.addEventListener = function(type, fn, opts) {{
            if (typeof fn === 'function') {{
                let s = state.activeDocListeners.get(type);
                if (!s) {{ s = new Set(); state.activeDocListeners.set(type, s); }}
                s.add(fn);
            }}
            return origDocAdd(type, fn, opts);
        }};
        document.removeEventListener = function(type, fn, opts) {{
            if (typeof fn === 'function') {{
                const s = state.activeDocListeners.get(type);
                if (s && s.delete(fn)) state.listeners.docRemoved++;
            }}
            return origDocRem(type, fn, opts);
        }};

        function instrumentGl(gl, canvas) {{
            if (gl.__neonWrapped) return;
            gl.__neonWrapped = true;
            const ctxEntry = {{ gl, canvas, isMain: false }};
            state.contexts.push(ctxEntry);

            try {{
                const ext = gl.getExtension('WEBGL_debug_renderer_info');
                const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
                if (r) state.gpuRenderer = String(r);
            }} catch (_) {{}}

            let boundFbo = null;
            let vpW = 0, vpH = 0;
            let inShadowPass = false;

            const origBindFbo = gl.bindFramebuffer.bind(gl);
            gl.bindFramebuffer = function(target, fb) {{
                boundFbo = fb;
                if (fb === null) inShadowPass = false;
                return origBindFbo(target, fb);
            }};

            const origViewport = gl.viewport.bind(gl);
            gl.viewport = function(x, y, w, h) {{
                vpW = w; vpH = h;
                if (ctxEntry.isMain && boundFbo !== null && w === 1024 && h === 1024 && x === 0 && y === 0) {{
                    if (!inShadowPass) {{
                        inShadowPass = true;
                        state.shadowPassCount++;
                    }}
                }} else {{
                    inShadowPass = false;
                }}
                return origViewport(x, y, w, h);
            }};

            function promoteIfMain() {{
                if (!ctxEntry.isMain && !gl.isContextLost() && (canvas.width >= 300 || canvas.isConnected)) {{
                    // Mark previous non-connected contexts non-main
                    for (const c of state.contexts) {{
                        if (c !== ctxEntry && (!c.canvas.isConnected || c.gl.isContextLost())) {{
                            c.isMain = false;
                        }}
                    }}
                    ctxEntry.isMain = true;
                    state.mainGl = gl;
                    try {{ state.contextAttrs = gl.getContextAttributes(); }} catch (_) {{}}
                }}
            }}

            for (const fnName of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {{
                if (typeof gl[fnName] === 'function') {{
                    const orig = gl[fnName].bind(gl);
                    gl[fnName] = function(...args) {{
                        promoteIfMain();
                        if (ctxEntry.isMain) {{
                            state.currentFrameDraws++;
                            if (inShadowPass) state.totalShadowDraws++;
                        }}
                        return orig(...args);
                    }};
                }}
            }}

            if (typeof gl.fenceSync === 'function') {{
                const origFence = gl.fenceSync.bind(gl);
                gl.fenceSync = function(cond, flags) {{
                    promoteIfMain();
                    const s = origFence(cond, flags);
                    if (s && ctxEntry.isMain) {{
                        state.liveSyncs.add(s);
                        state.lastCreatedSync = s;
                        state.syncArmedForNextPost = true;
                        state.res.syncs.add(s);
                        state.resTotals.syncsCreated++;
                        const depth = state.liveSyncs.size;
                        if (state.sampling) {{
                            state.queueDepthSamples.push(depth);
                            if (depth > state.maxQueueDepth) state.maxQueueDepth = depth;
                            if (MODE !== 'raf_1sync') {{
                                const now = performance.now();
                                if (state.lastSubmitMs > 0) {{
                                    state.submitDeltas.push(now - state.lastSubmitMs);
                                    state.frameDrawCalls.push(state.currentFrameDraws);
                                }}
                                state.lastSubmitMs = now;
                                state.currentFrameDraws = 0;
                            }}
                        }} else if (MODE !== 'raf_1sync') {{
                            state.currentFrameDraws = 0;
                        }}
                    }}
                    return s;
                }};
            }}

            if (typeof gl.deleteSync === 'function') {{
                const origDelSync = gl.deleteSync.bind(gl);
                gl.deleteSync = function(s) {{
                    if (s) {{
                        state.liveSyncs.delete(s);
                        if (state.lastCreatedSync === s) state.lastCreatedSync = null;
                        if (state.res.syncs.delete(s)) state.resTotals.syncsDeleted++;
                    }}
                    return origDelSync(s);
                }};
            }}

            // Raw resource creation/deletion tracking (only count for non-probe contexts; filter on lookup)
            const pairs = [
                ['createBuffer', 'deleteBuffer', 'buffers', 'buffersCreated', 'buffersDeleted'],
                ['createTexture', 'deleteTexture', 'textures', 'texturesCreated', 'texturesDeleted'],
                ['createFramebuffer', 'deleteFramebuffer', 'framebuffers', 'framebuffersCreated', 'framebuffersDeleted'],
                ['createRenderbuffer', 'deleteRenderbuffer', 'renderbuffers', 'renderbuffersCreated', 'renderbuffersDeleted'],
                ['createVertexArray', 'deleteVertexArray', 'vaos', 'vaosCreated', 'vaosDeleted'],
                ['createProgram', 'deleteProgram', 'programs', 'programsCreated', 'programsDeleted'],
                ['createShader', 'deleteShader', 'shaders', 'shadersCreated', 'shadersDeleted'],
            ];
            for (const [createFn, delFn, setKey, cKey, dKey] of pairs) {{
                if (typeof gl[createFn] === 'function' && typeof gl[delFn] === 'function') {{
                    const origC = gl[createFn].bind(gl);
                    const origD = gl[delFn].bind(gl);
                    gl[createFn] = function(...args) {{
                        const obj = origC(...args);
                        if (obj) {{
                            promoteIfMain();
                            // Track on context itself to avoid mixing probe canvas
                            if (!gl.__neonRes) gl.__neonRes = {{
                                buffers: new Set(), textures: new Set(), framebuffers: new Set(),
                                renderbuffers: new Set(), vaos: new Set(), programs: new Set(), shaders: new Set(),
                                created: {{}}, deleted: {{}}
                            }};
                            gl.__neonRes[setKey].add(obj);
                            gl.__neonRes.created[setKey] = (gl.__neonRes.created[setKey] || 0) + 1;
                        }}
                        return obj;
                    }};
                    gl[delFn] = function(obj) {{
                        if (obj && gl.__neonRes && gl.__neonRes[setKey].delete(obj)) {{
                            gl.__neonRes.deleted[setKey] = (gl.__neonRes.deleted[setKey] || 0) + 1;
                        }}
                        return origD(obj);
                    }};
                }}
            }}
        }}

        HTMLCanvasElement.prototype.getContext = function(type, attrs) {{
            const ctx = origGetContext.call(this, type, attrs);
            if (ctx && (type === 'webgl2' || type === 'webgl')) {{
                instrumentGl(ctx, this);
                if (!ctx.isContextLost() && (attrs && ('antialias' in attrs || 'powerPreference' in attrs))) {{
                    // Main Three.js renderer passes powerPreference:'high-performance'
                    for (const c of state.contexts) {{
                        if (c.gl === ctx) {{
                            c.isMain = true;
                            state.mainGl = ctx;
                            try {{ state.contextAttrs = ctx.getContextAttributes(); }} catch (_) {{}}
                        }}
                    }}
                }}
            }}
            return ctx;
        }};

        // Mode 1: raf_1sync — Exact baseline-metrics.json 1-in-flight MessageChannel + gl.fenceSync harness
        if (MODE === 'raf_1sync') {{
            let nextId = 1;
            const pending = new Map();
            let driverActive = false;
            const driverCh = new OrigMessageChannel();
            const pollCh = new OrigMessageChannel();
            let waitingSync = null;

            function pollSync() {{
                const gl = state.mainGl;
                if (!waitingSync || !gl || gl.isContextLost()) {{
                    waitingSync = null;
                    driverActive = false;
                    if (pending.size > 0) scheduleDriver();
                    return;
                }}
                const status = gl.getSyncParameter(waitingSync, gl.SYNC_STATUS);
                if (status === gl.UNSIGNALED) {{
                    pollCh.port2.postMessage(null);
                    return;
                }}
                gl.deleteSync(waitingSync);
                waitingSync = null;
                const doneMs = performance.now();
                if (state.sampling) {{
                    if (state.lastCompletedMs > 0) {{
                        state.frameDeltas.push(doneMs - state.lastCompletedMs);
                        state.frameDrawCalls.push(state.currentFrameDraws);
                    }}
                    state.lastCompletedMs = doneMs;
                }}
                state.currentFrameDraws = 0;
                driverActive = false;
                if (pending.size > 0) scheduleDriver();
            }}
            pollCh.port1.onmessage = pollSync;

            function runFrame() {{
                if (pending.size === 0) {{
                    driverActive = false;
                    return;
                }}
                const batch = Array.from(pending.entries());
                pending.clear();
                state.currentFrameDraws = 0;
                const ts = performance.now();
                for (const [, cb] of batch) {{
                    try {{ cb(ts); }} catch (err) {{ setTimeout(() => {{ throw err; }}, 0); }}
                }}
                const gl = state.mainGl;
                if (state.currentFrameDraws > 0 && gl && typeof gl.fenceSync === 'function' && !gl.isContextLost()) {{
                    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
                    gl.flush();
                    if (sync) {{
                        waitingSync = sync;
                        pollCh.port2.postMessage(null);
                        return;
                    }}
                }}
                driverActive = false;
                if (pending.size > 0) scheduleDriver();
            }}
            driverCh.port1.onmessage = runFrame;

            function scheduleDriver() {{
                if (driverActive) return;
                driverActive = true;
                driverCh.port2.postMessage(null);
            }}

            window.requestAnimationFrame = function(cb) {{
                const id = nextId++;
                pending.set(id, cb);
                scheduleDriver();
                return id;
            }};
            window.cancelAnimationFrame = function(id) {{
                pending.delete(id);
            }};
        }}

        // Mode 2: mc_1sync — Constrain ONLY HouseSceneController's ?uncapped=1 MessageChannel
        // (leaving React 19's internal scheduler MessageChannel untouched!) to 1-in-flight GPU fenceSync
        if (MODE === 'mc_1sync') {{
            const pollCh = new OrigMessageChannel();
            const waitingQueue = [];
            let polling = false;

            function pollAppSync() {{
                const gl = state.mainGl;
                while (waitingQueue.length > 0) {{
                    const item = waitingQueue[0];
                    if (item.sync && state.liveSyncs.has(item.sync) && gl && !gl.isContextLost()) {{
                        const status = gl.getSyncParameter(item.sync, gl.SYNC_STATUS);
                        if (status === gl.UNSIGNALED) {{
                            pollCh.port2.postMessage(null);
                            return;
                        }}
                    }}
                    waitingQueue.shift();
                    const doneMs = performance.now();
                    if (state.sampling) {{
                        if (state.lastCompletedMs > 0) {{
                            state.frameDeltas.push(doneMs - state.lastCompletedMs);
                        }}
                        state.lastCompletedMs = doneMs;
                    }}
                    item.deliver();
                }}
                polling = false;
            }}
            pollCh.port1.onmessage = pollAppSync;

            window.MessageChannel = function WrappedMessageChannel() {{
                const inner = new OrigMessageChannel();
                const origPost = inner.port2.postMessage.bind(inner.port2);
                inner.port2.postMessage = function(msg, transfer) {{
                    if (state.syncArmedForNextPost && msg === null) {{
                        state.syncArmedForNextPost = false;
                        const sync = state.lastCreatedSync;
                        waitingQueue.push({{
                            sync,
                            deliver: () => origPost(msg),
                        }});
                        if (!polling) {{
                            polling = true;
                            pollCh.port2.postMessage(null);
                        }}
                        return;
                    }}
                    return transfer ? origPost(msg, transfer) : origPost(msg);
                }};
                return inner;
            }};
        }}

        window.__NEON_PROBE__ = {{
            startSample() {{
                state.frameDeltas = [];
                state.submitDeltas = [];
                state.frameDrawCalls = [];
                state.queueDepthSamples = [];
                state.maxQueueDepth = state.liveSyncs.size;
                state.lastCompletedMs = 0;
                state.lastSubmitMs = 0;
                state.currentFrameDraws = 0;
                state.sampling = true;
            }},
            stopSample() {{
                state.sampling = false;
                const deltas = state.frameDeltas.length > 0 ? state.frameDeltas : state.submitDeltas;
                const sorted = deltas.slice().sort((a, b) => a - b);
                const n = sorted.length;
                const sum = deltas.reduce((acc, v) => acc + v, 0);
                const avg = n > 0 ? sum / n : 0;
                const fps = avg > 0 ? 1000 / avg : 0;
                const pct = (p) => n > 0 ? sorted[Math.min(n - 1, Math.floor((n - 1) * p))] : 0;
                const avgDraws = state.frameDrawCalls.length > 0
                    ? state.frameDrawCalls.reduce((a, b) => a + b, 0) / state.frameDrawCalls.length
                    : 0;
                const avgQ = state.queueDepthSamples.length > 0
                    ? state.queueDepthSamples.reduce((a, b) => a + b, 0) / state.queueDepthSamples.length
                    : (MODE === 'raf_1sync' ? 1 : 0);
                const c = state.mainGl ? state.mainGl.canvas : document.querySelector('canvas');
                return {{
                    mode: MODE,
                    samples: n,
                    gpuSyncedFps: Number(fps.toFixed(2)),
                    avgFrameMs: Number(avg.toFixed(3)),
                    medianFrameMs: Number(pct(0.50).toFixed(3)),
                    p90FrameMs: Number(pct(0.90).toFixed(3)),
                    p95FrameMs: Number(pct(0.95).toFixed(3)),
                    p99FrameMs: Number(pct(0.99).toFixed(3)),
                    maxFrameMs: n > 0 ? Number(sorted[n - 1].toFixed(3)) : 0,
                    minFrameMs: n > 0 ? Number(sorted[0].toFixed(3)) : 0,
                    spikesGt10ms: deltas.filter(v => v > 10).length,
                    spikesGt16ms: deltas.filter(v => v > 16.67).length,
                    spikeIndicesGt10ms: deltas
                        .map((v, i) => v > 10 ? [i, Number(v.toFixed(2))] : null)
                        .filter(Boolean)
                        .slice(0, 40),
                    avgGlDrawCalls: Number(avgDraws.toFixed(1)),
                    avgQueueDepth: Number(avgQ.toFixed(2)),
                    maxQueueDepth: state.maxQueueDepth,
                    gpuRenderer: state.gpuRenderer,
                    contextAttrs: state.contextAttrs,
                    canvasSize: c ? [c.width, c.height] : [0, 0],
                    dpr: window.devicePixelRatio,
                    shadowPassCount: state.shadowPassCount,
                    totalShadowDraws: state.totalShadowDraws,
                }};
            }},
            getShadowCounters() {{
                return {{
                    shadowPassCount: state.shadowPassCount,
                    totalShadowDraws: state.totalShadowDraws,
                }};
            }},
            resetShadowCounters() {{
                state.shadowPassCount = 0;
                state.totalShadowDraws = 0;
            }},
            getRawGlResources() {{
                const gl = state.mainGl;
                const r = gl && gl.__neonRes;
                if (!r) return null;
                return {{
                    live: {{
                        buffers: r.buffers.size,
                        textures: r.textures.size,
                        framebuffers: r.framebuffers.size,
                        renderbuffers: r.renderbuffers.size,
                        vaos: r.vaos.size,
                        programs: r.programs.size,
                        shaders: r.shaders.size,
                        syncs: state.liveSyncs.size,
                    }},
                    created: r.created,
                    deleted: r.deleted,
                    syncsCreated: state.resTotals.syncsCreated,
                    syncsDeleted: state.resTotals.syncsDeleted,
                    contextLost: gl.isContextLost(),
                    contextAttrs: state.contextAttrs,
                    canvasSize: [gl.canvas.width, gl.canvas.height],
                }};
            }},
            getActiveListeners() {{
                const win = {{}};
                for (const [k, s] of state.activeWinListeners.entries()) {{
                    if (s.size > 0) win[k] = s.size;
                }}
                const doc = {{}};
                for (const [k, s] of state.activeDocListeners.entries()) {{
                    if (s.size > 0) doc[k] = s.size;
                }}
                return {{
                    window: win,
                    document: doc,
                    windowRemovedCount: state.listeners.windowRemoved,
                    docRemovedCount: state.listeners.docRemoved,
                }};
            }},
            loseMainContext() {{
                const gl = state.mainGl;
                if (!gl) return {{ ok: false, reason: 'no mainGl' }};
                const ext = gl.getExtension('WEBGL_lose_context');
                if (!ext) return {{ ok: false, reason: 'no WEBGL_lose_context' }};
                window.__NEON_LOSE_EXT__ = ext;
                ext.loseContext();
                return {{ ok: true, isLost: gl.isContextLost() }};
            }},
            restoreMainContext() {{
                const ext = window.__NEON_LOSE_EXT__;
                if (!ext) return {{ ok: false, reason: 'no ext saved' }};
                ext.restoreContext();
                return {{ ok: true }};
            }},
            getGlErrors() {{
                const gl = state.mainGl;
                if (!gl || gl.isContextLost()) return [];
                const errs = [];
                for (let i = 0; i < 8; i++) {{
                    const e = gl.getError();
                    if (e === 0) break;
                    errs.push(e);
                }}
                return errs;
            }},
        }};
    }})();
    """


def route_mock_weather(route: Route) -> None:
    route.fulfill(status=200, content_type="application/json", body=MOCK_WEATHER_JSON)


def start_prod_server(port: int) -> subprocess.Popen[str]:
    env = os.environ.copy()
    env["PORT"] = str(port)
    env["NODE_ENV"] = "production"
    # Use npx.cmd on Windows so Popen spawns directly without cmd /c orphan ambiguity
    proc = subprocess.Popen(
        ["npx.cmd", "tsx", "server.ts"],
        cwd=str(PROJECT_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    health_url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            out = proc.stdout.read() if proc.stdout else ""
            raise RuntimeError(f"Server exited prematurely (code {proc.returncode}): {out}")
        try:
            with urllib.request.urlopen(health_url, timeout=1.5) as resp:
                if resp.status == 200:
                    print(f"[SERVER] Production server ready on port {port} (pid={proc.pid})")
                    return proc
        except Exception:
            time.sleep(0.25)
    stop_prod_server(proc)
    raise RuntimeError(f"Server did not become healthy on {health_url} within 25s")


def stop_prod_server(proc: subprocess.Popen[str] | None) -> None:
    if proc is None:
        return
    try:
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            check=False,
        )
    except Exception:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
    print(f"[SERVER] Stopped server tree (pid={proc.pid})")


def wait_diag(page: Page, min_frames: int = 5, timeout_s: float = 20.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        d = page.evaluate("() => window.__SUBUH_DIAG__ ? window.__SUBUH_DIAG__() : null")
        if d and d.get("totalFrames", 0) >= min_frames:
            return d
        time.sleep(0.08)
    raise AssertionError("Timed out waiting for __SUBUH_DIAG__")


def wait_room(page: Page, room_id: str, timeout_s: float = 8.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    last = None
    while time.monotonic() < deadline:
        last = page.evaluate("() => window.__SUBUH_DIAG__ ? window.__SUBUH_DIAG__() : null")
        if last and last.get("roomId") == room_id:
            return last
        time.sleep(0.05)
    raise AssertionError(f"Expected room {room_id}, got {last}")


def get_heap_mb(page: Page) -> float:
    return page.evaluate(
        """() => {
            if (typeof window.gc === 'function') window.gc();
            const m = performance && performance.memory;
            return m ? Number((m.usedJSHeapSize / (1024 * 1024)).toFixed(3)) : -1;
        }"""
    )


def sample_config_window(page: Page, duration_s: float = 2.2) -> dict[str, Any]:
    time.sleep(0.45)
    d0 = page.evaluate("() => window.__SUBUH_DIAG__()")
    page.evaluate("() => window.__NEON_PROBE__.startSample()")
    t0 = time.perf_counter()
    f0 = d0["totalFrames"]
    time.sleep(duration_s)
    probe = page.evaluate("() => window.__NEON_PROBE__.stopSample()")
    d1 = page.evaluate("() => window.__SUBUH_DIAG__()")
    t1 = time.perf_counter()
    wall_fps = (d1["totalFrames"] - f0) / max(0.001, t1 - t0)
    return {
        "probeFps": probe["gpuSyncedFps"],
        "diagFps": round(float(d1["fps"]), 2),
        "wallFps": round(float(wall_fps), 2),
        "probeSamples": probe["samples"],
        "wallFrames": int(d1["totalFrames"] - f0),
        "probeAvgMs": probe["avgFrameMs"],
        "probeMedianMs": probe["medianFrameMs"],
        "probeP90Ms": probe["p90FrameMs"],
        "probeP95Ms": probe["p95FrameMs"],
        "probeP99Ms": probe["p99FrameMs"],
        "probeMaxMs": probe["maxFrameMs"],
        "diagAvgMs": round(float(d1["avgFrameMs"]), 3),
        "diagP95Ms": round(float(d1["p95FrameMs"]), 3),
        "diagP99Ms": round(float(d1["p99FrameMs"]), 3),
        "spikesGt10ms": probe["spikesGt10ms"],
        "spikesGt16ms": probe["spikesGt16ms"],
        "spikeIndicesGt10ms": probe["spikeIndicesGt10ms"],
        "drawCalls": int(d1["drawCalls"]),
        "glDrawCalls": probe["avgGlDrawCalls"],
        "triangles": int(d1["triangles"]),
        "geometries": int(d1["geometries"]),
        "textures": int(d1["textures"]),
        "programs": int(d1["programs"]),
        "avgQueueDepth": probe["avgQueueDepth"],
        "maxQueueDepth": probe["maxQueueDepth"],
        "canvasSize": probe["canvasSize"],
        "antialias": bool((probe["contextAttrs"] or {}).get("antialias")),
        "isSoftwareGl": bool(d1["isSoftwareGl"]),
    }


def run_benchmark_config(
    browser: Any,
    base_url: str,
    config_name: str,
    url_suffix: str,
    init_mode: str,
    dpr: int,
    duration_s: float = 2.2,
    include_presets: bool = False,
    include_lamps_check: bool = False,
) -> dict[str, Any]:
    print(f"\n[BENCH] Config={config_name} DPR={dpr} URL={url_suffix} mode={init_mode}")
    ctx = browser.new_context(
        viewport={"width": 1920, "height": 1080},
        device_scale_factor=dpr,
    )
    ctx.route("**/api/weather**", route_mock_weather)
    ctx.add_init_script(make_init_script(init_mode, deterministic_rng=False))
    page = ctx.new_page()
    page_errors: list[str] = []
    console_errors: list[str] = []
    page.on("pageerror", lambda e: page_errors.append(str(e)))
    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

    page.goto(f"{base_url}{url_suffix}", wait_until="networkidle")
    wait_diag(page, min_frames=10)
    time.sleep(0.5)

    meta = page.evaluate(
        """() => {
            const p = window.__NEON_PROBE__.stopSample();
            const d = window.__SUBUH_DIAG__();
            return {
                gpuRenderer: p.gpuRenderer,
                contextAttrs: p.contextAttrs,
                canvasSize: p.canvasSize,
                windowDpr: window.devicePixelRatio,
                effectivePixelRatio: Number((p.canvasSize[0] / 1920).toFixed(3)),
                uncappedFlag: d.uncapped,
                isSoftwareGl: d.isSoftwareGl,
                initialPrograms: d.programs,
                initialGeometries: d.geometries,
                initialTextures: d.textures,
            };
        }"""
    )
    print(
        f"  GPU={meta['gpuRenderer']} backbuffer={meta['canvasSize'][0]}x{meta['canvasSize'][1]} "
        f"(effDPR={meta['effectivePixelRatio']}) AA={(meta['contextAttrs'] or {}).get('antialias')} "
        f"uncapped={meta['uncappedFlag']}"
    )

    presets_res: dict[str, Any] = {}
    if include_presets:
        for label, pid in [
            ("Subuh Dingin", "subuh"),
            ("Pagi Banget", "pagi"),
            ("Senja Sore", "sore"),
        ]:
            page.get_by_role("button", name=label, exact=True).click()
            time.sleep(0.5)
            m = sample_config_window(page, duration_s)
            presets_res[pid] = m
            print(
                f"  Preset  {pid:9s}: wallFPS={m['wallFps']:6.2f} probeFPS={m['probeFps']:6.2f} "
                f"diagFPS={m['diagFps']:6.2f} avgMs={m['probeAvgMs']:6.3f} "
                f"p95={m['probeP95Ms']:6.2f} p99={m['probeP99Ms']:6.2f} "
                f"dc={m['drawCalls']} glDc={m['glDrawCalls']} tris={m['triangles']} q={m['avgQueueDepth']}/{m['maxQueueDepth']}"
            )
        page.get_by_role("button", name="Subuh Dingin", exact=True).click()
        time.sleep(0.5)

    rooms_res: dict[str, Any] = {}
    for btn_label, rid in ROOM_MAP:
        page.get_by_role("button", name=btn_label, exact=True).click()
        wait_room(page, rid)
        time.sleep(0.75)
        m = sample_config_window(page, duration_s)
        rooms_res[rid] = m
        print(
            f"  Room    {rid:9s}: wallFPS={m['wallFps']:6.2f} probeFPS={m['probeFps']:6.2f} "
            f"diagFPS={m['diagFps']:6.2f} avgMs={m['probeAvgMs']:6.3f} "
            f"p95={m['probeP95Ms']:6.2f} p99={m['probeP99Ms']:6.2f} "
            f"dc={m['drawCalls']} tris={m['triangles']} q={m['avgQueueDepth']}/{m['maxQueueDepth']}"
        )

    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_room(page, "living")
    time.sleep(0.75)

    weather_res: dict[str, Any] = {}
    for wm in WEATHER_MODES:
        page.select_option("#weather-mode-select", wm)
        m = sample_config_window(page, duration_s)
        weather_res[wm] = m
        print(
            f"  Weather {wm:9s}: wallFPS={m['wallFps']:6.2f} probeFPS={m['probeFps']:6.2f} "
            f"diagFPS={m['diagFps']:6.2f} avgMs={m['probeAvgMs']:6.3f} "
            f"p95={m['probeP95Ms']:6.2f} p99={m['probeP99Ms']:6.2f} "
            f"spikes>10={m['spikesGt10ms']} >16={m['spikesGt16ms']} "
            f"dc={m['drawCalls']} tris={m['triangles']} q={m['avgQueueDepth']}/{m['maxQueueDepth']}"
        )

    lamps_check: dict[str, Any] | None = None
    if include_lamps_check:
        # Reset weather to clear, toggle lamps on in all 4 rooms and measure program explosion & FPS hit
        page.select_option("#weather-mode-select", "clear")
        time.sleep(0.4)
        before_d = page.evaluate("() => window.__SUBUH_DIAG__()")
        lamp_steps = []
        for btn_label, rid in [
            ("Ruang Tamu", "living"),
            ("Kamar Tidur", "bedroom"),
            ("Ruang Makan & Dapur", "dining"),
            ("Lantai 2 · Ruang Atas", "upstairs"),
        ]:
            page.get_by_role("button", name=btn_label, exact=True).click()
            wait_room(page, rid)
            time.sleep(0.35)
            t_press = time.perf_counter()
            page.keyboard.press("KeyE")
            time.sleep(0.25)
            after_step = page.evaluate("() => window.__SUBUH_DIAG__()")
            lamp_steps.append(
                {
                    "room": rid,
                    "activeLamps": after_step["activeLampsCount"],
                    "programs": after_step["programs"],
                    "stepWallMs": round((time.perf_counter() - t_press) * 1000, 1),
                }
            )
        page.get_by_role("button", name="Ruang Tamu", exact=True).click()
        wait_room(page, "living")
        time.sleep(0.6)
        living_4lamps = sample_config_window(page, duration_s)
        lamps_check = {
            "programsBefore": before_d["programs"],
            "programsAfter4Lamps": living_4lamps["programs"],
            "steps": lamp_steps,
            "living4LampsClear": living_4lamps,
        }
        print(
            f"  Lamps 4/4 Living : programs {before_d['programs']} -> {living_4lamps['programs']}, "
            f"wallFPS={living_4lamps['wallFps']:6.2f} (vs 0-lamp clear {weather_res['clear']['wallFps']:6.2f})"
        )

    gl_errors = page.evaluate("() => window.__NEON_PROBE__.getGlErrors()")
    heap_mb = get_heap_mb(page)
    ctx.close()

    all_rw = list(rooms_res.values()) + list(weather_res.values())
    room_only = list(rooms_res.values())

    def summarize(items: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "meanWallFps": round(statistics.mean(x["wallFps"] for x in items), 2),
            "minWallFps": round(min(x["wallFps"] for x in items), 2),
            "maxWallFps": round(max(x["wallFps"] for x in items), 2),
            "meanProbeFps": round(statistics.mean(x["probeFps"] for x in items), 2),
            "minProbeFps": round(min(x["probeFps"] for x in items), 2),
            "meanDiagFps": round(statistics.mean(x["diagFps"] for x in items), 2),
            "minDiagFps": round(min(x["diagFps"] for x in items), 2),
            "meanProbeAvgMs": round(statistics.mean(x["probeAvgMs"] for x in items), 3),
            "worstProbeP95Ms": round(max(x["probeP95Ms"] for x in items), 3),
            "worstProbeP99Ms": round(max(x["probeP99Ms"] for x in items), 3),
            "meanDiagAvgMs": round(statistics.mean(x["diagAvgMs"] for x in items), 3),
            "worstDiagP95Ms": round(max(x["diagP95Ms"] for x in items), 3),
            "worstDiagP99Ms": round(max(x["diagP99Ms"] for x in items), 3),
            "meanDrawCalls": round(statistics.mean(x["drawCalls"] for x in items), 1),
            "maxDrawCalls": max(x["drawCalls"] for x in items),
            "meanTriangles": round(statistics.mean(x["triangles"] for x in items), 0),
            "maxTriangles": max(x["triangles"] for x in items),
            "meanQueueDepth": round(statistics.mean(x["avgQueueDepth"] for x in items), 2),
            "maxQueueDepth": max(x["maxQueueDepth"] for x in items),
            "totalSpikesGt10ms": sum(x["spikesGt10ms"] for x in items),
            "totalSpikesGt16ms": sum(x["spikesGt16ms"] for x in items),
        }

    return {
        "config": config_name,
        "urlSuffix": url_suffix,
        "initMode": init_mode,
        "dpr": dpr,
        "meta": meta,
        "summary11Phases": summarize(all_rw),
        "summary7Rooms": summarize(room_only),
        "presets": presets_res,
        "rooms": rooms_res,
        "weatherModes": weather_res,
        "lampsCheck": lamps_check,
        "heapMB": heap_mb,
        "errors": {
            "pageErrors": page_errors,
            "consoleErrors": console_errors,
            "glErrors": gl_errors,
        },
    }


def compute_image_diff(img_a: Image.Image, img_b: Image.Image, crop_box: tuple[int, int, int, int] | None = None) -> dict[str, Any]:
    a = np.asarray(img_a.convert("RGB"), dtype=np.float32)
    b = np.asarray(img_b.convert("RGB"), dtype=np.float32)
    if crop_box is not None:
        x0, y0, x1, y1 = crop_box
        a = a[y0:y1, x0:x1]
        b = b[y0:y1, x0:x1]
    diff = np.abs(a - b)
    max_ch_diff = diff.max(axis=2)
    luma_a = 0.2126 * a[:, :, 0] + 0.7152 * a[:, :, 1] + 0.0722 * a[:, :, 2]
    luma_b = 0.2126 * b[:, :, 0] + 0.7152 * b[:, :, 1] + 0.0722 * b[:, :, 2]
    luma_diff = np.abs(luma_a - luma_b)
    return {
        "meanAbsRgbDiff": round(float(diff.mean()), 3),
        "rmseRgb": round(float(np.sqrt(np.mean(diff ** 2))), 3),
        "maxRgbDiff": int(diff.max()),
        "meanAbsLumaDiff": round(float(luma_diff.mean()), 3),
        "maxLumaDiff": round(float(luma_diff.max()), 2),
        "meanLumaA": round(float(luma_a.mean()), 3),
        "meanLumaB": round(float(luma_b.mean()), 3),
        "signedLumaDeltaBMinusA": round(float((luma_b - luma_a).mean()), 3),
        "pctPixelsMaxChGt2": round(float((max_ch_diff > 2).mean() * 100.0), 3),
        "pctPixelsMaxChGt5": round(float((max_ch_diff > 5).mean() * 100.0), 3),
        "pctPixelsMaxChGt10": round(float((max_ch_diff > 10).mean() * 100.0), 3),
        "pctPixelsMaxChGt20": round(float((max_ch_diff > 20).mean() * 100.0), 3),
        "pctPixelsLumaGt5": round(float((luma_diff > 5).mean() * 100.0), 3),
        "pctPixelsLumaGt10": round(float((luma_diff > 10).mean() * 100.0), 3),
        "p99MaxChDiff": round(float(np.percentile(max_ch_diff, 99)), 2),
    }


def make_heatmap(img_a: Image.Image, img_b: Image.Image, gain: float = 8.0) -> Image.Image:
    a = np.asarray(img_a.convert("RGB"), dtype=np.float32)
    b = np.asarray(img_b.convert("RGB"), dtype=np.float32)
    mag = np.clip(np.abs(a - b).max(axis=2) * gain, 0, 255).astype(np.uint8)
    # Inferno-ish ramp: black -> indigo -> crimson -> gold -> white
    rgb = np.zeros((mag.shape[0], mag.shape[1], 3), dtype=np.uint8)
    t = mag.astype(np.float32) / 255.0
    rgb[:, :, 0] = np.clip((t * 3.0) * 255, 0, 255).astype(np.uint8)
    rgb[:, :, 1] = np.clip(((t - 0.35) * 2.4) * 255, 0, 255).astype(np.uint8)
    rgb[:, :, 2] = np.clip((np.sin(t * math.pi) * 0.65 + np.maximum(0, t - 0.75) * 3.5) * 255, 0, 255).astype(np.uint8)
    return Image.fromarray(rgb, mode="RGB")


def save_triptych(
    img_a: Image.Image,
    img_b: Image.Image,
    label_a: str,
    label_b: str,
    title: str,
    out_path: Path,
    gain: float = 8.0,
    zoom_box: tuple[int, int, int, int] | None = None,
) -> None:
    heat = make_heatmap(img_a, img_b, gain=gain)
    panel_w, panel_h = 640, 360
    header_h = 46
    sub_h = 26
    crop_h = 280 if zoom_box else 0
    total_w = panel_w * 3
    total_h = header_h + sub_h + panel_h + (sub_h + crop_h if zoom_box else 0)
    canvas = Image.new("RGB", (total_w, total_h), (12, 16, 26))
    draw = ImageDraw.Draw(canvas)

    draw.text((16, 14), title, fill=(235, 242, 255))
    labels = [label_a, label_b, f"Abs Diff Heatmap ({int(gain)}x gain)"]
    imgs = [img_a, img_b, heat]
    for i, (im, lbl) in enumerate(zip(imgs, labels)):
        x = i * panel_w
        draw.rectangle([x, header_h, x + panel_w - 1, header_h + sub_h - 1], fill=(24, 32, 48))
        draw.text((x + 10, header_h + 6), lbl, fill=(190, 215, 255))
        resized = im.resize((panel_w, panel_h), Image.Resampling.LANCZOS)
        canvas.paste(resized, (x, header_h + sub_h))

    if zoom_box:
        y_top = header_h + sub_h + panel_h
        zx0, zy0, zx1, zy1 = zoom_box
        # Draw ROI outline on top panels
        sx = panel_w / img_a.width
        sy = panel_h / img_a.height
        for i in range(3):
            ox = i * panel_w
            draw.rectangle(
                [
                    ox + int(zx0 * sx),
                    header_h + sub_h + int(zy0 * sy),
                    ox + int(zx1 * sx),
                    header_h + sub_h + int(zy1 * sy),
                ],
                outline=(80, 220, 255),
                width=2,
            )
        for i, (im, lbl) in enumerate(zip(imgs, [f"Zoom ROI: {label_a}", f"Zoom ROI: {label_b}", f"Zoom ROI Diff ({int(gain)}x)"])):
            x = i * panel_w
            draw.rectangle([x, y_top, x + panel_w - 1, y_top + sub_h - 1], fill=(20, 26, 40))
            draw.text((x + 10, y_top + 6), lbl, fill=(140, 225, 255))
            crop = im.crop(zoom_box).resize((panel_w, crop_h), Image.Resampling.NEAREST)
            canvas.paste(crop, (x, y_top + sub_h))

    canvas.save(out_path)


def capture_visual_set(browser: Any, base_url: str, url_suffix: str, shots_spec: list[dict[str, Any]]) -> dict[str, Image.Image]:
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    ctx.route("**/api/weather**", route_mock_weather)
    ctx.add_init_script(make_init_script("passive", deterministic_rng=True))
    page = ctx.new_page()
    page.goto(f"{base_url}{url_suffix}", wait_until="networkidle")
    wait_diag(page, min_frames=8)
    time.sleep(0.5)

    out: dict[str, Image.Image] = {}
    dock_hidden = False
    for spec in shots_spec:
        want_hidden = spec.get("hideDock", True)
        if want_hidden != dock_hidden:
            page.keyboard.press("KeyH")
            time.sleep(0.25)
            dock_hidden = want_hidden

        if dock_hidden:
            # Show dock briefly to click buttons reliably, then re-hide
            page.keyboard.press("KeyH")
            time.sleep(0.2)
            dock_hidden = False

        page.get_by_role("button", name=spec["presetLabel"], exact=True).click()
        page.select_option("#weather-mode-select", spec["weather"])
        page.get_by_role("button", name=spec["roomLabel"], exact=True).click()
        wait_room(page, spec["roomId"])
        if want_hidden:
            page.keyboard.press("KeyH")
            dock_hidden = True
        time.sleep(1.1)  # Settle teleport + time/weather damp

        # Render via canvas or full screenshot (full screenshot includes vignette & lighting!)
        png_bytes = page.screenshot(type="png")
        from io import BytesIO
        out[spec["id"]] = Image.open(BytesIO(png_bytes)).convert("RGB")
        print(f"  [SHOT] {url_suffix} -> {spec['id']} captured")

    ctx.close()
    return out


def run_visual_diff(browser: Any, base_url: str, screenshot_dir: Path, prefix: str = "") -> dict[str, Any]:
    print("\n[VISUAL] Capturing matched 1920x1080 default (/?autostart=1) vs /?autostart=1&uncapped=1...")
    specs = [
        {
            "id": "living_subuh_dock",
            "roomLabel": "Ruang Tamu",
            "roomId": "living",
            "presetLabel": "Subuh Dingin",
            "weather": "clear",
            "hideDock": False,
            "roi": (420, 480, 1280, 860),  # coffee table glass + sofa edges
            "title": "Living Room Subuh 05:05 Clear (with HUD)",
        },
        {
            "id": "living_subuh",
            "roomLabel": "Ruang Tamu",
            "roomId": "living",
            "presetLabel": "Subuh Dingin",
            "weather": "clear",
            "hideDock": True,
            "roi": (420, 500, 1320, 900),  # coffee table glass + sofa edges
            "outFile": f"{prefix}diff-living-subuh.png",
            "title": "Living Room Subuh 05:05 Clear - Coffee Table Glass & Sofa",
        },
        {
            "id": "living_pagi",
            "roomLabel": "Ruang Tamu",
            "roomId": "living",
            "presetLabel": "Pagi Banget",
            "weather": "clear",
            "hideDock": True,
            "roi": (420, 500, 1320, 900),
            "outFile": f"{prefix}diff-living-pagi.png",
            "title": "Living Room Pagi 06:15 Clear - Glass & Blinds AA",
        },
        {
            "id": "bedroom_subuh",
            "roomLabel": "Kamar Tidur",
            "roomId": "bedroom",
            "presetLabel": "Subuh Dingin",
            "weather": "clear",
            "hideDock": True,
            "roi": (480, 320, 1440, 740),  # mirror, dresser, Venetian window, bed
            "outFile": f"{prefix}diff-bedroom-subuh.png",
            "title": "Bedroom Subuh 05:05 Clear - Mirror, Bed & Cherry Dresser",
        },
        {
            "id": "dining_pagi",
            "roomLabel": "Ruang Makan & Dapur",
            "roomId": "dining",
            "presetLabel": "Pagi Banget",
            "weather": "clear",
            "hideDock": True,
            "roi": (360, 340, 1520, 840),  # sideboard glass art, table, chandelier, patio door
            "outFile": f"{prefix}diff-dining-pagi.png",
            "title": "Dining Pagi 06:15 Clear - Sideboard Glass Art, Table & Patio",
        },
        {
            "id": "storm_patio",
            "roomLabel": "Ruang Makan & Dapur",
            "roomId": "dining",
            "presetLabel": "Subuh Dingin",
            "weather": "storm",
            "hideDock": True,
            "roi": (520, 260, 1540, 780),  # patio sliding door & storm mist/rain
            "outFile": f"{prefix}diff-storm-patio.png",
            "title": "Storm Patio (Dining) Subuh 05:05 Storm - Reflections & Blinds",
        },
    ]

    imgs_default = capture_visual_set(browser, base_url, "/?autostart=1", specs)
    imgs_uncapped = capture_visual_set(browser, base_url, "/?autostart=1&uncapped=1", specs)

    metrics: dict[str, Any] = {}
    saved_files: dict[str, str] = {}
    for spec in specs:
        sid = spec["id"]
        a = imgs_default[sid]
        b = imgs_uncapped[sid]
        full_diff = compute_image_diff(a, b)
        # Viewport without top 110px pill and bottom 70px collapse button
        scene_diff = compute_image_diff(a, b, (0, 110, 1920, 1000))
        roi_diff = compute_image_diff(a, b, spec["roi"])
        metrics[sid] = {
            "full1920x1080": full_diff,
            "sceneExcludingHud": scene_diff,
            "furnitureRoi": roi_diff,
            "roiBox": list(spec["roi"]),
        }
        print(
            f"  [DIFF] {sid:18s}: meanRGB={full_diff['meanAbsRgbDiff']:5.2f} "
            f"meanLuma={full_diff['meanAbsLumaDiff']:5.2f} "
            f"lumaDelta(unc-def)={full_diff['signedLumaDeltaBMinusA']:+6.2f} "
            f"maxRGB={full_diff['maxRgbDiff']:3d} "
            f"px>5={full_diff['pctPixelsMaxChGt5']:5.2f}% "
            f"px>10={full_diff['pctPixelsMaxChGt10']:5.2f}% "
            f"px>20={full_diff['pctPixelsMaxChGt20']:5.2f}% "
            f"(ROI meanRGB={roi_diff['meanAbsRgbDiff']:5.2f}, ROI px>10={roi_diff['pctPixelsMaxChGt10']:5.2f}%)"
        )
        if "outFile" in spec:
            out_path = screenshot_dir / spec["outFile"]
            caption = (
                f"{spec['title']} | meanAbsRGB={full_diff['meanAbsRgbDiff']:.2f}, "
                f"lumaDelta={full_diff['signedLumaDeltaBMinusA']:+.2f}, "
                f"px>10={full_diff['pctPixelsMaxChGt10']:.2f}%, maxDiff={full_diff['maxRgbDiff']}"
            )
            save_triptych(
                a,
                b,
                "Default /?autostart=1",
                "Uncapped /?autostart=1&uncapped=1",
                caption,
                out_path,
                gain=8.0,
                zoom_box=spec["roi"],
            )
            saved_files[spec["outFile"]] = str(out_path)

    # Compare against original unmodified baseline-subuh.png if available
    baseline_cmp: dict[str, Any] | None = None
    if BASELINE_SCREENSHOT_PATH.exists():
        base_img = Image.open(BASELINE_SCREENSHOT_PATH).convert("RGB")
        if base_img.size == (1920, 1080):
            cur_def = imgs_default["living_subuh_dock"]
            cur_unc = imgs_uncapped["living_subuh_dock"]
            # Compare upper/middle 3D canvas (exclude bottom dock & top weather badge which may have diff live weather)
            roi_3d = (0, 140, 1920, 820)
            baseline_cmp = {
                "baselinePath": str(BASELINE_SCREENSHOT_PATH),
                "baselineVsCurrentDefaultFull": compute_image_diff(base_img, cur_def),
                "baselineVsCurrentDefault3D": compute_image_diff(base_img, cur_def, roi_3d),
                "baselineVsCurrentUncappedFull": compute_image_diff(base_img, cur_unc),
                "baselineVsCurrentUncapped3D": compute_image_diff(base_img, cur_unc, roi_3d),
            }
            out_base = screenshot_dir / f"{prefix}diff-baseline-vs-default-living.png"
            d3 = baseline_cmp["baselineVsCurrentDefault3D"]
            save_triptych(
                base_img,
                cur_def,
                "Original Unmodified baseline-subuh.png",
                "Current Default /?autostart=1 (AA + PMREM)",
                f"Original Baseline vs Current Default (3D ROI: meanRGB={d3['meanAbsRgbDiff']:.2f}, lumaDelta={d3['signedLumaDeltaBMinusA']:+.2f}, px>10={d3['pctPixelsMaxChGt10']:.2f}%)",
                out_base,
                gain=6.0,
                zoom_box=(420, 460, 1300, 820),
            )
            saved_files[f"{prefix}diff-baseline-vs-default-living.png"] = str(out_base)
            print(
                f"  [BASE] baseline vs current default 3D ROI: meanRGB={d3['meanAbsRgbDiff']:.2f}, "
                f"lumaDelta={d3['signedLumaDeltaBMinusA']:+.2f}, px>10={d3['pctPixelsMaxChGt10']:.2f}%"
            )

    return {
        "pairs": metrics,
        "baselineComparison": baseline_cmp,
        "savedFiles": saved_files,
    }


def run_context_loss_probe(browser: Any, base_url: str, screenshot_dir: Path, prefix: str = "") -> dict[str, Any]:
    print("\n[CTX-LOSS] Testing WEBGL_lose_context -> restoreContext() on default & uncapped...")
    from io import BytesIO

    results: dict[str, Any] = {}
    for label, suffix in [("default_aa_ibl", "/?autostart=1"), ("uncapped", "/?autostart=1&uncapped=1")]:
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
        ctx.route("**/api/weather**", route_mock_weather)
        ctx.add_init_script(make_init_script("passive", deterministic_rng=True))
        page = ctx.new_page()
        page_errors: list[str] = []
        console_errors: list[str] = []
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

        page.goto(f"{base_url}{suffix}", wait_until="networkidle")
        wait_diag(page, min_frames=10)
        # Go to sunlit Study Room Pagi 06:15 where directional shadows are sharpest!
        page.get_by_role("button", name="Pagi Banget", exact=True).click()
        page.select_option("#weather-mode-select", "clear")
        page.get_by_role("button", name="Ruang Belajar", exact=True).click()
        wait_room(page, "study")
        page.keyboard.press("KeyH")
        time.sleep(1.1)

        diag_before = page.evaluate("() => window.__SUBUH_DIAG__()")
        shadow_before = page.evaluate("() => window.__NEON_PROBE__.getShadowCounters()")
        img_before = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB")

        # Lose context
        lose_res = page.evaluate("() => window.__NEON_PROBE__.loseMainContext()")
        time.sleep(0.35)
        diag_lost_0 = page.evaluate("() => window.__SUBUH_DIAG__()")
        time.sleep(0.35)
        diag_lost_1 = page.evaluate("() => window.__SUBUH_DIAG__()")

        # Reset shadow pass counter right before restore
        page.evaluate("() => window.__NEON_PROBE__.resetShadowCounters()")
        restore_res = page.evaluate("() => window.__NEON_PROBE__.restoreMainContext()")
        time.sleep(1.0)
        diag_restored = page.evaluate("() => window.__SUBUH_DIAG__()")
        shadow_after_restore = page.evaluate("() => window.__NEON_PROBE__.getShadowCounters()")
        img_restored = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB")

        # Now force shadowDirty = true via toggling blinds [B] twice (back to open)
        page.keyboard.press("KeyB")
        time.sleep(0.25)
        page.keyboard.press("KeyB")
        time.sleep(0.9)
        shadow_after_blinds = page.evaluate("() => window.__NEON_PROBE__.getShadowCounters()")
        img_triggered = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB")
        gl_errors = page.evaluate("() => window.__NEON_PROBE__.getGlErrors()")

        roi_floor_desks = (180, 320, 1740, 980)
        diff_before_vs_restored = compute_image_diff(img_before, img_restored, roi_floor_desks)
        diff_restored_vs_triggered = compute_image_diff(img_restored, img_triggered, roi_floor_desks)
        diff_before_vs_triggered = compute_image_diff(img_before, img_triggered, roi_floor_desks)

        out_file = None
        if label == "default_aa_ibl":
            out_path = screenshot_dir / f"{prefix}context-restore-shadow-diff.png"
            save_triptych(
                img_before,
                img_restored,
                "Before WEBGL_lose_context (Study Pagi 06:15)",
                f"After restoreContext() (shadowPasses={shadow_after_restore['shadowPassCount']})",
                f"WEBGL_lose_context Restore ({label}) | meanRGB={diff_before_vs_restored['meanAbsRgbDiff']:.2f}, lumaDelta={diff_before_vs_restored['signedLumaDeltaBMinusA']:+.2f}, px>10={diff_before_vs_restored['pctPixelsMaxChGt10']:.2f}%, shadowAfterTrigger={shadow_after_blinds['shadowPassCount']}",
                out_path,
                gain=6.0,
                zoom_box=(400, 480, 1480, 920),
            )
            out_file = str(out_path)
            # Also save restored vs blinds-triggered shadow recovery diff
            out_path2 = screenshot_dir / f"{prefix}context-restore-vs-retrigger.png"
            save_triptych(
                img_restored,
                img_triggered,
                "After restoreContext()",
                "After [B][B] Blinds Toggle",
                f"Shadow Parity Post-Restore ({label}) | meanRGB={diff_restored_vs_triggered['meanAbsRgbDiff']:.2f}, lumaDelta={diff_restored_vs_triggered['signedLumaDeltaBMinusA']:+.2f}, px>10={diff_restored_vs_triggered['pctPixelsMaxChGt10']:.2f}%",
                out_path2,
                gain=6.0,
                zoom_box=(400, 480, 1480, 920),
            )

        ctx.close()
        results[label] = {
            "loseResult": lose_res,
            "restoreResult": restore_res,
            "framesBeforeLoss": diag_before["totalFrames"],
            "isContextLostDuringLoss": diag_lost_0["isContextLost"],
            "framesAdvancedWhileLost": diag_lost_1["totalFrames"] - diag_lost_0["totalFrames"],
            "isContextLostAfterRestore": diag_restored["isContextLost"],
            "framesRenderedAfterRestore": diag_restored["totalFrames"] - diag_lost_1["totalFrames"],
            "shadowPassesBeforeLoss": shadow_before["shadowPassCount"],
            "shadowPassesAfterRestoreBeforeTrigger": shadow_after_restore["shadowPassCount"],
            "shadowDrawsAfterRestoreBeforeTrigger": shadow_after_restore["totalShadowDraws"],
            "shadowPassesAfterBlindsTrigger": shadow_after_blinds["shadowPassCount"],
            "shadowDrawsAfterBlindsTrigger": shadow_after_blinds["totalShadowDraws"],
            "diffBeforeVsRestored": diff_before_vs_restored,
            "diffRestoredVsTriggered": diff_restored_vs_triggered,
            "diffBeforeVsTriggered": diff_before_vs_triggered,
            "screenshot": out_file,
            "errors": {
                "pageErrors": page_errors,
                "consoleErrors": console_errors,
                "glErrors": gl_errors,
            },
        }
        print(
            f"  [{label}] lost={diag_lost_0['isContextLost']} "
            f"framesWhileLost={diag_lost_1['totalFrames'] - diag_lost_0['totalFrames']} "
            f"framesAfterRestore={diag_restored['totalFrames'] - diag_lost_1['totalFrames']} "
            f"shadowPasses: before={shadow_before['shadowPassCount']}, "
            f"afterRestore={shadow_after_restore['shadowPassCount']}, "
            f"afterBlinds={shadow_after_blinds['shadowPassCount']} | "
            f"diffBeforeVsRestored(meanRGB={diff_before_vs_restored['meanAbsRgbDiff']}, px>10={diff_before_vs_restored['pctPixelsMaxChGt10']}%) "
            f"diffRestoredVsTrig(meanRGB={diff_restored_vs_triggered['meanAbsRgbDiff']}, px>10={diff_restored_vs_triggered['pctPixelsMaxChGt10']}%)"
        )
    return results


def run_dispose_probe(browser: Any, base_url: str) -> dict[str, Any]:
    print("\n[DISPOSE] Testing real React unmount & HouseSceneController.dispose() VRAM cleanup...")
    results: dict[str, Any] = {}
    for label, suffix in [("default_aa_ibl", "/?autostart=1"), ("uncapped", "/?autostart=1&uncapped=1")]:
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
        ctx.route("**/api/weather**", route_mock_weather)
        ctx.add_init_script(make_init_script("passive", deterministic_rng=False))
        page = ctx.new_page()
        page_errors: list[str] = []
        console_errors: list[str] = []
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

        page.goto(f"{base_url}{suffix}", wait_until="networkidle")
        wait_diag(page, min_frames=10)

        # Warm up every room, every weather mode, and toggle all 4 lamps so ALL GPU resources are uploaded!
        for wm in WEATHER_MODES:
            page.select_option("#weather-mode-select", wm)
            time.sleep(0.1)
        for btn_label, rid in ROOM_MAP:
            page.get_by_role("button", name=btn_label, exact=True).click()
            wait_room(page, rid)
            time.sleep(0.18)
            if rid in ("living", "bedroom", "dining", "upstairs"):
                page.keyboard.press("KeyE")
                time.sleep(0.08)
        time.sleep(0.3)

        heap_before = get_heap_mb(page)
        before_state = page.evaluate(
            """() => {
                window.__SAVED_DIAG__ = window.__SUBUH_DIAG__;
                return {
                    diag: window.__SUBUH_DIAG__(),
                    rawGl: window.__NEON_PROBE__.getRawGlResources(),
                    listeners: window.__NEON_PROBE__.getActiveListeners(),
                    canvasCount: document.querySelectorAll('canvas').length,
                };
            }"""
        )

        # Trigger genuine React unmount cleanup via React 19 Fiber tree on #root
        unmount_info = page.evaluate(
            """() => {
                const rootEl = document.getElementById('root');
                if (!rootEl) return { ok: false, reason: 'no #root' };
                const fiberKey = Object.keys(rootEl).find(k => k.startsWith('__reactContainer$'));
                if (!fiberKey) return { ok: false, reason: 'no __reactContainer$ key', keys: Object.keys(rootEl) };
                const hostRootFiber = rootEl[fiberKey];
                // Walk fiber tree to run every passive effect destroy() callback (exact React unmount cleanup)
                let cleanupsRun = 0;
                let controllerFound = false;
                const visited = new Set();
                const stack = [hostRootFiber];
                while (stack.length > 0) {
                    const f = stack.pop();
                    if (!f || visited.has(f)) continue;
                    visited.add(f);
                    // Check memoizedState for HouseSceneController ref (diagnostic only)
                    let ms = f.memoizedState;
                    let guard = 0;
                    while (ms && guard++ < 64) {
                        const val = ms.memoizedState;
                        if (val && typeof val === 'object' && 'current' in val && val.current && typeof val.current.dispose === 'function' && typeof val.current.getDiagnostics === 'function') {
                            controllerFound = true;
                        }
                        // React 19 effect hook stores Effect object with inst.destroy (or destroy)
                        if (val && typeof val === 'object') {
                            if (val.inst && typeof val.inst.destroy === 'function') {
                                try {
                                    val.inst.destroy();
                                    val.inst.destroy = undefined;
                                    cleanupsRun++;
                                } catch (e) {
                                    return { ok: false, reason: 'inst.destroy threw: ' + String(e) };
                                }
                            } else if (typeof val.destroy === 'function') {
                                try {
                                    val.destroy();
                                    val.destroy = undefined;
                                    cleanupsRun++;
                                } catch (e) {
                                    return { ok: false, reason: 'destroy threw: ' + String(e) };
                                }
                            }
                        }
                        ms = ms.next;
                    }
                    if (f.child) stack.push(f.child);
                    if (f.sibling) stack.push(f.sibling);
                }
                rootEl.replaceChildren();
                return { ok: true, method: 'react19-fiber-effect-destroy', cleanupsRun, controllerFound };
            }"""
        )

        time.sleep(0.35)
        heap_after = get_heap_mb(page)
        after_state = page.evaluate(
            """() => {
                const savedDiag = window.__SAVED_DIAG__ ? window.__SAVED_DIAG__() : null;
                return {
                    globalDiagDeleted: typeof window.__SUBUH_DIAG__ === 'undefined',
                    savedDiag,
                    rawGl: window.__NEON_PROBE__.getRawGlResources(),
                    listeners: window.__NEON_PROBE__.getActiveListeners(),
                    canvasCount: document.querySelectorAll('canvas').length,
                };
            }"""
        )
        time.sleep(0.4)
        frames_later = page.evaluate("() => window.__SAVED_DIAG__ ? window.__SAVED_DIAG__().totalFrames : -1")
        ctx.close()

        bd = before_state["diag"]
        ad = after_state["savedDiag"]
        br = before_state["rawGl"]["live"] if before_state["rawGl"] else {}
        ar = after_state["rawGl"]["live"] if after_state["rawGl"] else {}

        results[label] = {
            "unmountInfo": unmount_info,
            "before": {
                "geometries": bd["geometries"],
                "textures": bd["textures"],
                "programs": bd["programs"],
                "totalFrames": bd["totalFrames"],
                "canvasCount": before_state["canvasCount"],
                "heapMB": heap_before,
                "rawGlLive": br,
                "listeners": before_state["listeners"],
            },
            "after": {
                "globalDiagDeleted": after_state["globalDiagDeleted"],
                "geometries": ad["geometries"] if ad else -1,
                "textures": ad["textures"] if ad else -1,
                "programs": ad["programs"] if ad else -1,
                "totalFrames": ad["totalFrames"] if ad else -1,
                "framesAfterExtra400ms": frames_later,
                "framesLeakedAfterDispose": (frames_later - ad["totalFrames"]) if ad else -1,
                "canvasCount": after_state["canvasCount"],
                "heapMB": heap_after,
                "heapDeltaMB": round(heap_after - heap_before, 3),
                "rawGlLive": ar,
                "rawGlCreated": after_state["rawGl"]["created"] if after_state["rawGl"] else {},
                "rawGlDeleted": after_state["rawGl"]["deleted"] if after_state["rawGl"] else {},
                "syncsCreated": after_state["rawGl"]["syncsCreated"] if after_state["rawGl"] else 0,
                "syncsDeleted": after_state["rawGl"]["syncsDeleted"] if after_state["rawGl"] else 0,
                "listeners": after_state["listeners"],
            },
            "errors": {
                "pageErrors": page_errors,
                "consoleErrors": console_errors,
            },
        }
        print(
            f"  [{label}] cleanups={unmount_info.get('cleanupsRun')} "
            f"three.info: geo {bd['geometries']}->{ad['geometries']}, "
            f"tex {bd['textures']}->{ad['textures']}, "
            f"prog {bd['programs']}->{ad['programs']} | "
            f"rawGL live: buf {br.get('buffers')}->{ar.get('buffers')}, "
            f"tex {br.get('textures')}->{ar.get('textures')}, "
            f"fbo {br.get('framebuffers')}->{ar.get('framebuffers')}, "
            f"rbo {br.get('renderbuffers')}->{ar.get('renderbuffers')}, "
            f"vao {br.get('vaos')}->{ar.get('vaos')}, "
            f"prog {br.get('programs')}->{ar.get('programs')}, "
            f"sync {br.get('syncs')}->{ar.get('syncs')} | "
            f"canvas={after_state['canvasCount']} heap={heap_before}->{heap_after}MB"
        )
    return results


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=3129)
    parser.add_argument("--url", default="")
    parser.add_argument("--duration", type=float, default=2.2)
    parser.add_argument("--screenshot-dir", default=str(DEFAULT_SCREENSHOT_DIR))
    parser.add_argument("--report-path", default=str(DEFAULT_REPORT_PATH))
    parser.add_argument("--prefix", default="")
    args = parser.parse_args()

    screenshot_dir = Path(args.screenshot_dir)
    screenshot_dir.mkdir(parents=True, exist_ok=True)
    report_path = Path(args.report_path)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    server_proc: subprocess.Popen[str] | None = None
    base_url = args.url.rstrip("/") if args.url else f"http://127.0.0.1:{args.port}"

    t_start = time.perf_counter()
    try:
        if not args.url:
            server_proc = start_prod_server(args.port)

        baseline_data = None
        if BASELINE_METRICS_PATH.exists():
            baseline_data = json.loads(BASELINE_METRICS_PATH.read_text(encoding="utf-8"))

        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path=CHROME_EXE,
                headless=False,
                args=CHROME_ARGS,
            )
            try:
                benchmarks: dict[str, Any] = {}
                # 1x DPR (1920x1080 backbuffer)
                benchmarks["dpr1_default_aa_ibl_1sync"] = run_benchmark_config(
                    browser, base_url, "default_aa_ibl_1sync", "/?autostart=1", "raf_1sync", 1,
                    duration_s=args.duration, include_presets=True, include_lamps_check=True,
                )
                benchmarks["dpr1_uncapped_2sync"] = run_benchmark_config(
                    browser, base_url, "uncapped_2sync", "/?autostart=1&uncapped=1", "passive", 1,
                    duration_s=args.duration, include_presets=False, include_lamps_check=True,
                )
                benchmarks["dpr1_uncapped_1sync"] = run_benchmark_config(
                    browser, base_url, "uncapped_1sync", "/?autostart=1&uncapped=1&sync=1", "passive", 1,
                    duration_s=args.duration, include_presets=False, include_lamps_check=False,
                )

                # 2x DPR (clamped to 1.5x -> 2880x1620 by computePixelRatio)
                benchmarks["dpr2_default_aa_ibl_1sync"] = run_benchmark_config(
                    browser, base_url, "default_aa_ibl_1sync", "/?autostart=1", "raf_1sync", 2,
                    duration_s=args.duration, include_presets=False, include_lamps_check=False,
                )
                benchmarks["dpr2_uncapped_2sync"] = run_benchmark_config(
                    browser, base_url, "uncapped_2sync", "/?autostart=1&uncapped=1", "passive", 2,
                    duration_s=args.duration, include_presets=False, include_lamps_check=False,
                )
                benchmarks["dpr2_uncapped_1sync"] = run_benchmark_config(
                    browser, base_url, "uncapped_1sync", "/?autostart=1&uncapped=1&sync=1", "passive", 2,
                    duration_s=args.duration, include_presets=False, include_lamps_check=False,
                )

                visual_diff = run_visual_diff(browser, base_url, screenshot_dir, prefix=args.prefix)
                ctx_loss = run_context_loss_probe(browser, base_url, screenshot_dir, prefix=args.prefix)
                dispose_res = run_dispose_probe(browser, base_url)
            finally:
                browser.close()

        report = {
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "elapsedSec": round(time.perf_counter() - t_start, 2),
            "viewport": "1920x1080",
            "baseUrl": base_url,
            "baselineReference": {
                "meanGpuSyncedFps": baseline_data["aggregateAcrossAllPhases"]["meanGpuSyncedFps"] if baseline_data else None,
                "meanAvgFrameMs": baseline_data["aggregateAcrossAllPhases"]["meanAvgFrameMs"] if baseline_data else None,
                "meanDrawCallsPerFrame": baseline_data["aggregateAcrossAllPhases"]["meanDrawCallsPerFrame"] if baseline_data else None,
                "soak20sFps": baseline_data["soak20s"]["gpuSyncedFps"] if baseline_data else None,
                "rooms": {k: v["gpuSyncedFps"] for k, v in baseline_data["rooms"].items()} if baseline_data else {},
                "presets": {k: v["gpuSyncedFps"] for k, v in baseline_data["presets"].items()} if baseline_data else {},
            },
            "benchmarks": benchmarks,
            "visualDiff": visual_diff,
            "contextLossProbe": ctx_loss,
            "disposeProbe": dispose_res,
        }
        report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"\n[DONE] Wrote full empirical audit report to {report_path} in {report['elapsedSec']}s")
        return 0
    finally:
        stop_prod_server(server_proc)


if __name__ == "__main__":
    sys.exit(main())
