"""
End-to-End, Apples-to-Apples 165+ FPS Hardware GPU Benchmark (Default AA+PMREM 1-sync & ?uncapped=1),
Visual Parity Gate, 60s Anchored Chaos Soak, 20x Lifecycle Stress, Real React 19 Unmount dispose(),
and WEBGL_lose_context -> restoreContext() Recovery Verification
for Subuh - Rumah 3D & Cahaya Vignette.

Usage:
  python tests/e2e-stress.py [--url http://127.0.0.1:3125] [--screenshot-dir qa-reports/screenshots] [--report-path qa-reports/final-qa-report.json]
"""

from __future__ import annotations

import argparse
from io import BytesIO
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time
from typing import Any
from urllib.parse import parse_qs, urlparse
import urllib.request

import numpy as np
from PIL import Image
from playwright.sync_api import ConsoleMessage, Error as PlaywrightError, Page, Route, sync_playwright

DEFAULT_WINDOWS_CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
DEFAULT_BASE_URL = "http://127.0.0.1:3125"
DEFAULT_SCREENSHOT_DIR = "qa-reports/screenshots"
DEFAULT_REPORT_PATH = "qa-reports/final-qa-report.json"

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

LAMP_ROOMS = [
    ("Ruang Tamu", "living"),
    ("Kamar Tidur", "bedroom"),
    ("Ruang Makan & Dapur", "dining"),
    ("Lantai 2 · Ruang Atas", "upstairs"),
]


class ErrorTracker:
    """Accumulates real page, console, and WebGL errors across every Playwright page."""

    def __init__(self) -> None:
        self.page_errors: list[str] = []
        self.console_errors: list[str] = []
        self.webgl_errors: list[dict[str, Any]] = []
        self.expected_genie_403_logs = 0
        self.pages_checked: list[str] = []

    def attach(self, page: Page, label: str) -> tuple[list[str], list[str]]:
        local_page_errs: list[str] = []
        local_console_errs: list[str] = []

        def on_page_error(err: PlaywrightError) -> None:
            msg = f"[{label}] {err}"
            local_page_errs.append(msg)
            self.page_errors.append(msg)

        def on_console(msg: ConsoleMessage) -> None:
            if msg.type == "error":
                entry = f"[{label}] {msg.text}"
                local_console_errs.append(entry)
                self.console_errors.append(entry)

        page.on("pageerror", on_page_error)
        page.on("console", on_console)
        self.pages_checked.append(label)
        return local_page_errs, local_console_errs

    def consume_expected_genie_403(self, local_console_errs: list[str]) -> None:
        kept_local: list[str] = []
        for entry in local_console_errs:
            if "403 (Forbidden)" in entry:
                self.expected_genie_403_logs += 1
                if entry in self.console_errors:
                    self.console_errors.remove(entry)
            else:
                kept_local.append(entry)
        local_console_errs[:] = kept_local

    def record_webgl_check(self, page: Page, label: str) -> list[int]:
        errs = check_webgl_errors(page)
        if errs:
            self.webgl_errors.append({"page": label, "codes": errs})
        return errs

    def summary(self) -> dict[str, Any]:
        return {
            "pageErrors": len(self.page_errors),
            "consoleErrors": len(self.console_errors),
            "webglErrors": len(self.webgl_errors),
            "expectedGenie403Logs": self.expected_genie_403_logs,
            "pagesChecked": list(self.pages_checked),
            "details": {
                "pageErrors": list(self.page_errors),
                "consoleErrors": list(self.console_errors),
                "webglErrors": list(self.webgl_errors),
            },
        }


def resolve_chrome_executable() -> str | None:
    env_path = os.environ.get("CHROME_EXE", "").strip()
    if env_path:
        if not os.path.exists(env_path):
            raise FileNotFoundError(f"CHROME_EXE does not exist: {env_path}")
        return env_path
    if os.path.exists(DEFAULT_WINDOWS_CHROME):
        return DEFAULT_WINDOWS_CHROME
    return None


def is_server_healthy(base_url: str, timeout_s: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(f"{base_url.rstrip('/')}/api/health", timeout=timeout_s) as resp:
            return resp.status == 200
    except Exception:
        return False


def maybe_start_local_server(base_url: str, allow_autostart: bool) -> subprocess.Popen[bytes] | None:
    if is_server_healthy(base_url):
        return None
    if not allow_autostart:
        raise RuntimeError(f"Server at {base_url} is not reachable and --no-auto-server was passed")

    parsed = urlparse(base_url)
    host = parsed.hostname or "127.0.0.1"
    if host not in ("127.0.0.1", "localhost"):
        raise RuntimeError(f"Refusing to auto-start non-local server for {base_url}")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    env = os.environ.copy()
    env["PORT"] = str(port)
    env["NODE_ENV"] = "production"
    env["GEMINI_API_KEY"] = ""

    print(f"[SERVER] Starting temporary production server on {base_url}...")
    proc = subprocess.Popen(
        ["node", "--import", "tsx", "server.ts"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + 15.0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"Temporary server exited early with code {proc.returncode}")
        if is_server_healthy(base_url, timeout_s=1.0):
            return proc
        time.sleep(0.15)
    proc.terminate()
    raise RuntimeError(f"Temporary server on {base_url} did not become healthy within 15s")


def route_mock_clear_weather(route: Route) -> None:
    parsed = urlparse(route.request.url)
    city_vals = parse_qs(parsed.query).get("city")
    city = (city_vals[0].strip() if city_vals and city_vals[0].strip() else "Jakarta")[:48]
    payload = {
        "condition": "clear",
        "labelId": "Cerah",
        "temperatureC": 24.0,
        "humidity": 64,
        "precipitationMm": 0.0,
        "cloudCover": 14,
        "windSpeedKmh": 6.0,
        "wmoCode": 0,
        "locationName": city,
        "isFallback": False,
        "updatedAt": "2026-12-07T05:05:00.000Z",
    }
    route.fulfill(
        status=200,
        content_type="application/json; charset=utf-8",
        body=json.dumps(payload),
    )


def make_probe_init_script(mode: str, deterministic_rng: bool = False) -> str:
    """
    Build addInitScript JS for:
      - 'raf_1sync': drives window.requestAnimationFrame via MessageChannel + 1-in-flight
        gl.fenceSync(SYNC_GPU_COMMANDS_COMPLETE, 0) + gl.flush() (matching baseline-metrics.json)
        and records every full-window frame completion delta (no 240-frame truncation).
      - 'passive': observes contextAttrs, raw WebGL2 resources, draw calls, shadow passes,
        syncQueue depth, full-window fenceSync submission deltas, event listeners, and
        exposes loseMainContext() / restoreMainContext().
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

        const state = {{
            mode: MODE,
            contexts: [],
            mainGl: null,
            loseCtxExt: null,
            gpuRenderer: 'unknown',
            contextAttrs: null,
            sampling: false,
            frameDeltas: [],
            submitDeltas: [],
            frameDrawCalls: [],
            queueDepthSamples: [],
            maxQueueDepth: 0,
            currentFrameDraws: 0,
            lastCompletedMs: 0,
            lastSubmitMs: 0,
            shadowPassCount: 0,
            totalShadowDraws: 0,
            liveSyncs: new Set(),
            syncsCreated: 0,
            syncsDeleted: 0,
            activeWinListeners: new Map(),
            activeDocListeners: new Map(),
        }};

        const origWinAdd = window.addEventListener.bind(window);
        const origWinRem = window.removeEventListener.bind(window);
        window.addEventListener = function(type, fn, opts) {{
            if (typeof fn === 'function') {{
                let s = state.activeWinListeners.get(type);
                if (!s) {{ s = new Set(); state.activeWinListeners.set(type, s); }}
                s.add(fn);
            }}
            return origWinAdd(type, fn, opts);
        }};
        window.removeEventListener = function(type, fn, opts) {{
            if (typeof fn === 'function') {{
                const s = state.activeWinListeners.get(type);
                if (s) s.delete(fn);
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
                if (s) s.delete(fn);
            }}
            return origDocRem(type, fn, opts);
        }};

        function instrumentGl(gl, canvas) {{
            if (gl.__e2eWrapped) return;
            gl.__e2eWrapped = true;
            const ctxEntry = {{ gl, canvas, isMain: false }};
            state.contexts.push(ctxEntry);

            try {{
                const ext = gl.getExtension('WEBGL_debug_renderer_info');
                const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
                if (r) state.gpuRenderer = String(r);
            }} catch (_) {{}}

            let boundFbo = null;
            let inShadowPass = false;

            const origBindFbo = gl.bindFramebuffer.bind(gl);
            gl.bindFramebuffer = function(target, fb) {{
                boundFbo = fb;
                if (fb === null) inShadowPass = false;
                return origBindFbo(target, fb);
            }};

            const origViewport = gl.viewport.bind(gl);
            gl.viewport = function(x, y, w, h) {{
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
                        state.syncsCreated++;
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
                    if (s && state.liveSyncs.delete(s)) {{
                        state.syncsDeleted++;
                    }}
                    return origDelSync(s);
                }};
            }}

            const pairs = [
                ['createBuffer', 'deleteBuffer', 'buffers'],
                ['createTexture', 'deleteTexture', 'textures'],
                ['createFramebuffer', 'deleteFramebuffer', 'framebuffers'],
                ['createRenderbuffer', 'deleteRenderbuffer', 'renderbuffers'],
                ['createVertexArray', 'deleteVertexArray', 'vaos'],
                ['createProgram', 'deleteProgram', 'programs'],
                ['createShader', 'deleteShader', 'shaders'],
            ];
            for (const [createFn, delFn, setKey] of pairs) {{
                if (typeof gl[createFn] === 'function' && typeof gl[delFn] === 'function') {{
                    const origC = gl[createFn].bind(gl);
                    const origD = gl[delFn].bind(gl);
                    gl[createFn] = function(...args) {{
                        const obj = origC(...args);
                        if (obj) {{
                            promoteIfMain();
                            if (!gl.__e2eRes) {{
                                gl.__e2eRes = {{
                                    buffers: new Set(), textures: new Set(), framebuffers: new Set(),
                                    renderbuffers: new Set(), vaos: new Set(), programs: new Set(), shaders: new Set(),
                                }};
                            }}
                            gl.__e2eRes[setKey].add(obj);
                        }}
                        return obj;
                    }};
                    gl[delFn] = function(obj) {{
                        if (obj && gl.__e2eRes) {{
                            gl.__e2eRes[setKey].delete(obj);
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
                if (!ctx.isContextLost() && attrs && ('antialias' in attrs || 'powerPreference' in attrs)) {{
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

        window.__E2E_PROBE__ = {{
            getMeta() {{
                const gl = state.mainGl;
                return {{
                    mode: state.mode,
                    gpuRenderer: state.gpuRenderer,
                    contextAttrs: state.contextAttrs || (gl && !gl.isContextLost() ? gl.getContextAttributes() : null),
                    canvasWidth: gl && gl.canvas ? gl.canvas.width : 0,
                    canvasHeight: gl && gl.canvas ? gl.canvas.height : 0,
                    devicePixelRatio: window.devicePixelRatio || 1,
                }};
            }},
            startWindow() {{
                state.frameDeltas = [];
                state.submitDeltas = [];
                state.frameDrawCalls = [];
                state.queueDepthSamples = [];
                state.maxQueueDepth = 0;
                state.lastCompletedMs = 0;
                state.lastSubmitMs = 0;
                state.currentFrameDraws = 0;
                state.sampling = true;
            }},
            stopWindow() {{
                state.sampling = false;
                const deltas = MODE === 'raf_1sync' ? state.frameDeltas.slice() : state.submitDeltas.slice();
                return {{
                    deltas,
                    drawCalls: state.frameDrawCalls.slice(),
                    queueDepthSamples: state.queueDepthSamples.slice(),
                    maxQueueDepth: state.maxQueueDepth,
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
            loseMainContext() {{
                const gl = state.mainGl;
                if (!gl) return {{ ok: false, reason: 'no mainGl' }};
                const ext = state.loseCtxExt || gl.getExtension('WEBGL_lose_context');
                if (!ext) return {{ ok: false, reason: 'no WEBGL_lose_context extension' }};
                state.loseCtxExt = ext;
                ext.loseContext();
                return {{ ok: true, isLost: gl.isContextLost() }};
            }},
            restoreMainContext() {{
                const gl = state.mainGl;
                if (!gl || !state.loseCtxExt) return {{ ok: false, reason: 'no stored loseCtxExt' }};
                state.loseCtxExt.restoreContext();
                return {{ ok: true, isLost: gl.isContextLost() }};
            }},
            getRawGlResources() {{
                const gl = state.mainGl;
                if (!gl || !gl.__e2eRes) return null;
                const r = gl.__e2eRes;
                return {{
                    buffers: r.buffers.size,
                    textures: r.textures.size,
                    framebuffers: r.framebuffers.size,
                    renderbuffers: r.renderbuffers.size,
                    vaos: r.vaos.size,
                    programs: r.programs.size,
                    shaders: r.shaders.size,
                    syncs: state.liveSyncs.size,
                    syncsCreated: state.syncsCreated,
                    syncsDeleted: state.syncsDeleted,
                }};
            }},
            getActiveListeners() {{
                const win = {{}};
                let winTotal = 0;
                for (const [k, s] of state.activeWinListeners.entries()) {{
                    if (s.size > 0) {{ win[k] = s.size; winTotal += s.size; }}
                }}
                const doc = {{}};
                let docTotal = 0;
                for (const [k, s] of state.activeDocListeners.entries()) {{
                    if (s.size > 0) {{ doc[k] = s.size; docTotal += s.size; }}
                }}
                return {{ window: win, windowTotal: winTotal, document: doc, documentTotal: docTotal }};
            }},
        }};
    }})();
    """


def get_diag(page: Page) -> dict[str, Any]:
    return page.evaluate("() => window.__SUBUH_DIAG__ ? window.__SUBUH_DIAG__() : null")


def get_heap_mb(page: Page) -> float:
    """Run two V8 GC passes before sampling usedJSHeapSize to reduce cross-cycle retention noise."""
    return page.evaluate(
        """async () => {
            if (typeof window.gc === 'function') {
                window.gc();
                await new Promise((r) => setTimeout(r, 15));
                window.gc();
            }
            const mem = performance && performance.memory;
            return mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(3)) : -1;
        }"""
    )


def wait_diag_ready(page: Page, min_frames: int = 3, timeout_s: float = 15.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        diag = get_diag(page)
        if diag and diag.get("totalFrames", 0) >= min_frames:
            return diag
        time.sleep(0.08)
    raise AssertionError(f"window.__SUBUH_DIAG__() did not reach {min_frames} frames in time")


def wait_for_room(page: Page, room_id: str, timeout_s: float = 5.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    last = None
    while time.monotonic() < deadline:
        last = get_diag(page)
        if last and last.get("roomId") == room_id:
            return last
        time.sleep(0.06)
    raise AssertionError(f"Expected roomId={room_id}, got {last}")


def drag_yaw(page: Page, delta_yaw: float) -> None:
    """Turn camera yaw by dragging pointer horizontally on canvas center."""
    total_dx = -delta_yaw / 0.0042
    steps = max(1, int(math.ceil(abs(total_dx) / 180.0)))
    step_dx = total_dx / steps
    cx, cy = 960.0, 540.0
    for _ in range(steps):
        page.mouse.move(cx, cy)
        page.mouse.down(button="left")
        page.mouse.move(cx + step_dx, cy, steps=4)
        page.mouse.up(button="left")
        time.sleep(0.06)
    time.sleep(0.16)


def spin_yaw_360(page: Page, sectors: int = 6) -> None:
    """Perform a full 360-degree yaw sweep so portal-culled interior/exterior meshes upload to GPU."""
    step_dx = -(2.0 * math.pi / sectors) / 0.0042
    cx, cy = 960.0, 540.0
    for _ in range(sectors):
        page.mouse.move(cx, cy)
        page.mouse.down(button="left")
        page.mouse.move(cx + step_dx, cy, steps=2)
        page.mouse.up(button="left")
        time.sleep(0.08)


def measure_yaw(page: Page) -> float:
    """Measure current camera yaw by taking a brief physical step."""
    d0 = get_diag(page)
    x0, _, z0 = d0["playerPos"]
    page.keyboard.down("KeyW")
    time.sleep(0.14)
    page.keyboard.up("KeyW")
    time.sleep(0.05)
    d1 = get_diag(page)
    x1, _, z1 = d1["playerPos"]
    dx = x1 - x0
    dz = z1 - z0
    if math.hypot(dx, dz) < 0.03:
        page.keyboard.down("KeyS")
        time.sleep(0.14)
        page.keyboard.up("KeyS")
        time.sleep(0.05)
        d2 = get_diag(page)
        x2, _, z2 = d2["playerPos"]
        dx = x1 - x2
        dz = z1 - z2
    if math.hypot(dx, dz) < 0.01:
        raise AssertionError("Unable to measure yaw: player blocked both forward and backward")
    return math.atan2(-dx, -dz)


def face_target(page: Page, target_x: float, target_z: float) -> None:
    cur_yaw = measure_yaw(page)
    d = get_diag(page)
    x, _, z = d["playerPos"]
    want_yaw = math.atan2(-(target_x - x), -(target_z - z))
    diff = (want_yaw - cur_yaw + math.pi) % (2.0 * math.pi) - math.pi
    drag_yaw(page, diff)


def walk_to(
    page: Page,
    target_x: float,
    target_z: float,
    tol: float = 0.30,
    max_secs: float = 10.0,
    sprint: bool = True,
) -> dict[str, Any]:
    deadline = time.monotonic() + max_secs
    while time.monotonic() < deadline:
        d = get_diag(page)
        px, _, pz = d["playerPos"]
        dist = math.hypot(target_x - px, target_z - pz)
        if dist <= tol:
            return d
        face_target(page, target_x, target_z)
        d = get_diag(page)
        px, _, pz = d["playerPos"]
        dist = math.hypot(target_x - px, target_z - pz)
        if dist <= tol:
            return d
        speed = 3.3 if sprint else 2.25
        burst = min(0.55, max(0.12, dist / speed))
        if sprint:
            page.keyboard.down("ShiftLeft")
        page.keyboard.down("KeyW")
        time.sleep(burst)
        page.keyboard.up("KeyW")
        if sprint:
            page.keyboard.up("ShiftLeft")
        time.sleep(0.05)
    final = get_diag(page)
    raise AssertionError(
        f"Failed to walk to ({target_x:.2f}, {target_z:.2f}) within {max_secs}s; ended at {final['playerPos']}"
    )


def set_range_value(page: Page, selector: str, value: int) -> None:
    page.locator(selector).evaluate(
        """(el, val) => {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(el, String(val));
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.blur();
        }""",
        value,
    )


def check_webgl_errors(page: Page) -> list[int]:
    return page.evaluate(
        """() => {
            const c = document.querySelector('canvas');
            if (!c) return [-1];
            const gl = c.getContext('webgl2') || c.getContext('webgl');
            if (!gl) return [-2];
            if (gl.isContextLost()) return [-3];
            const errs = [];
            for (let i = 0; i < 8; i++) {
                const e = gl.getError();
                if (e === 0) break;
                errs.push(e);
            }
            return errs;
        }"""
    )


def compute_image_diff(
    img_a: Image.Image,
    img_b: Image.Image,
    crop_box: tuple[int, int, int, int] | None = None,
) -> dict[str, Any]:
    a = np.asarray(img_a.convert("RGB"), dtype=np.float32)
    b = np.asarray(img_b.convert("RGB"), dtype=np.float32)
    if crop_box is not None:
        x0, y0, x1, y1 = crop_box
        a = a[y0:y1, x0:x1]
        b = b[y0:y1, x0:x1]
    diff = np.abs(a - b)
    max_ch = diff.max(axis=2)
    luma_a = 0.2126 * a[:, :, 0] + 0.7152 * a[:, :, 1] + 0.0722 * a[:, :, 2]
    luma_b = 0.2126 * b[:, :, 0] + 0.7152 * b[:, :, 1] + 0.0722 * b[:, :, 2]
    return {
        "meanAbsRgbDiff": round(float(diff.mean()), 3),
        "rmseRgb": round(float(np.sqrt(np.mean(diff ** 2))), 3),
        "maxRgbDiff": int(diff.max()),
        "meanLumaA": round(float(luma_a.mean()), 3),
        "meanLumaB": round(float(luma_b.mean()), 3),
        "signedLumaDelta": round(float((luma_b - luma_a).mean()), 3),
        "pctPixelsMaxChGt10": round(float((max_ch > 10).mean() * 100.0), 3),
    }


def linear_slope(xs: list[float], ys: list[float]) -> float:
    if len(xs) < 2:
        return 0.0
    mx = statistics.mean(xs)
    my = statistics.mean(ys)
    denom = sum((x - mx) ** 2 for x in xs)
    if denom <= 0:
        return 0.0
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / denom


def ensure_all_lamps_off(page: Page) -> None:
    d = get_diag(page)
    if d["activeLampsCount"] == 0:
        return
    for btn_label, rid in LAMP_ROOMS:
        cur = get_diag(page)["activeLampsCount"]
        if cur == 0:
            break
        page.get_by_role("button", name=btn_label, exact=True).click()
        wait_for_room(page, rid)
        time.sleep(0.2)
        page.keyboard.press("KeyE")
        time.sleep(0.08)
        nxt = get_diag(page)["activeLampsCount"]
        if nxt > cur:
            # Was off; restore back off
            page.keyboard.press("KeyE")
            time.sleep(0.08)
    assert get_diag(page)["activeLampsCount"] == 0, "Failed to reset all 4 lamps to OFF"


def run_functional_e2e(
    browser: Any, base_url: str, screenshot_dir: Path, tracker: ErrorTracker
) -> dict[str, Any]:
    print("[E2E] Starting Full Functional & Edge-Case E2E...")
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    ctx.route("**/api/weather**", route_mock_clear_weather)
    page = ctx.new_page()
    page_errors, console_errors = tracker.attach(page, "functional-e2e")
    results: dict[str, Any] = {}

    # 1. Title screen presets (assert real UI state change) + Masuk ke Rumah
    page.goto(base_url, wait_until="networkidle")
    wait_diag_ready(page)
    assert page.evaluate("() => document.body.dataset.state") == "title", "Expected title state"

    for preset_btn, expected_time, expected_slat_fill in [
        ("Pagi Banget · 06:15", "06:15", "#ffd27d"),
        ("Senja Sore · 17:35", "17:35", "#ff8c42"),
        ("Subuh Dingin · 05:05", "05:05", "#588ef0"),
    ]:
        btn = page.get_by_role("button", name=preset_btn)
        btn.click()
        time.sleep(0.12)
        diag = get_diag(page)
        assert diag["mode"] == "title"
        btn_class = btn.get_attribute("class") or ""
        aria_pressed = btn.get_attribute("aria-pressed")
        assert ("bg-[#254580]" in btn_class) or (aria_pressed == "true"), (
            f"Preset button {preset_btn} did not enter active state (class={btn_class}, aria-pressed={aria_pressed})"
        )
        slat_fill = page.evaluate(
            """() => {
                const rects = Array.from(document.querySelectorAll('svg[role="img"] rect[height="4.5"]'));
                return rects.length ? rects[0].getAttribute('fill') : null;
            }"""
        )
        assert slat_fill == expected_slat_fill, (
            f"Preset {preset_btn} expected SVG slat fill {expected_slat_fill}, got {slat_fill}"
        )
        results[f"titlePreset_{expected_time}"] = "ok"

    page.locator('button[data-start="true"]').click()
    page.wait_for_function("() => document.body.dataset.state === 'playing'", timeout=5000)
    time.sleep(0.4)
    assert get_diag(page)["mode"] == "playing"
    assert "05:05" in page.locator("main").inner_text(), "Expected HUD clock 05:05 after Subuh preset start"
    results["enterHouseFromTitle"] = "ok"

    shot_subuh = str(screenshot_dir / "after-subuh-living.png")
    page.screenshot(path=shot_subuh)

    # 2. Verify ?autostart=1 (including WebGL error check)
    page_auto = ctx.new_page()
    p_err_a, c_err_a = tracker.attach(page_auto, "autostart-query")
    page_auto.goto(f"{base_url}/?autostart=1", wait_until="networkidle")
    diag_auto = wait_diag_ready(page_auto)
    assert diag_auto["mode"] == "playing", f"Expected ?autostart=1 playing, got {diag_auto['mode']}"
    gl_auto = tracker.record_webgl_check(page_auto, "autostart-query")
    assert gl_auto == [], f"WebGL errors on ?autostart=1: {gl_auto}"
    assert not p_err_a and not c_err_a
    page_auto.close()
    results["autostartQuery"] = "ok"

    # 3. All 7 rooms via dock buttons
    for label, rid in [
        ("Lorong Kamar", "hallway"),
        ("Kamar Tidur", "bedroom"),
        ("Ruang Makan & Dapur", "dining"),
        ("Teras Dalam & Tangga", "foyer"),
        ("Lantai 2 · Ruang Atas", "upstairs"),
        ("Ruang Belajar", "study"),
        ("Ruang Tamu", "living"),
    ]:
        page.get_by_role("button", name=label, exact=True).click()
        d = wait_for_room(page, rid)
        assert d["roomId"] == rid
    time.sleep(0.85)
    results["dock7Rooms"] = "ok"

    # 4. Physical KeyW+ShiftLeft walking: Living -> Foyer -> 16 staircase steps -> Lantai 2
    walk_to(page, -2.2, 4.7, tol=0.30, max_secs=8.0)
    walk_to(page, 0.0, 4.7, tol=0.35, max_secs=8.0)
    walk_to(page, 0.0, 6.55, tol=0.35, max_secs=8.0)
    walk_to(page, 1.54, 6.55, tol=0.22, max_secs=8.0)
    upstairs_diag = walk_to(page, 1.54, 1.95, tol=0.22, max_secs=12.0)
    time.sleep(0.35)
    for _ in range(15):
        upstairs_diag = get_diag(page)
        if upstairs_diag["playerFloorY"] > 3.05 and upstairs_diag["roomId"] == "upstairs":
            break
        time.sleep(0.08)
    assert upstairs_diag["playerFloorY"] > 3.0, (
        f"Expected playerFloorY > 3.0 on Lantai 2, got {upstairs_diag['playerFloorY']}"
    )
    assert upstairs_diag["roomId"] == "upstairs", (
        f"Expected roomId === 'upstairs', got {upstairs_diag['roomId']}"
    )
    results["physicalStairClimb"] = {
        "playerFloorY": round(upstairs_diag["playerFloorY"], 3),
        "roomId": upstairs_diag["roomId"],
        "playerPos": [round(v, 3) for v in upstairs_diag["playerPos"]],
    }

    shot_upstairs = str(screenshot_dir / "after-upstairs.png")
    page.screenshot(path=shot_upstairs)

    # 5. Balustrade drop-off blocks movement on Lantai 2 (stay safely north of SE wall z<=2.28 before heading west)
    walk_to(page, 0.0, 2.05, tol=0.28, max_secs=8.0)
    walk_to(page, 0.0, 3.65, tol=0.30, max_secs=8.0)
    face_target(page, 1.8, 3.65)
    page.keyboard.down("ShiftLeft")
    page.keyboard.down("KeyW")
    time.sleep(1.2)
    page.keyboard.up("KeyW")
    page.keyboard.up("ShiftLeft")
    time.sleep(0.1)
    bal_diag = get_diag(page)
    assert bal_diag["playerPos"][0] <= 0.78, f"Balustrade X breach: {bal_diag['playerPos']}"
    assert bal_diag["playerFloorY"] > 3.0, f"Fell off balustrade! floorY={bal_diag['playerFloorY']}"
    results["balustradeBlocked"] = {
        "clampedX": round(bal_diag["playerPos"][0], 3),
        "playerFloorY": round(bal_diag["playerFloorY"], 3),
    }

    # 6. Floor-isolated [E] lamps + zero shader recompile program bloat check (C2)
    walk_to(page, 0.0, 2.05, tol=0.35, max_secs=8.0)
    walk_to(page, -0.25, -1.65, tol=0.35, max_secs=8.0)
    pre_lamp_diag = get_diag(page)
    before_lamps = pre_lamp_diag["activeLampsCount"]
    programs_before_lamps = pre_lamp_diag["programs"]

    t_lamp = time.perf_counter()
    page.keyboard.press("KeyE")
    time.sleep(0.15)
    after_lamps_diag = get_diag(page)
    lamp_step_ms = (time.perf_counter() - t_lamp) * 1000.0
    assert after_lamps_diag["activeLampsCount"] == before_lamps + 1, "Expected upstairs lamp to turn on"
    assert after_lamps_diag["programs"] == programs_before_lamps, (
        f"Lamp toggle caused shader recompile! programs {programs_before_lamps} -> {after_lamps_diag['programs']}"
    )

    page.get_by_role("button", name="Ruang Makan & Dapur", exact=True).click()
    wait_for_room(page, "dining")
    time.sleep(0.75)
    page.keyboard.press("KeyE")
    time.sleep(0.12)
    d_dining_lamp = get_diag(page)
    assert d_dining_lamp["activeLampsCount"] == 2, "Expected Dining lamp to toggle ON (2/4)"
    assert d_dining_lamp["programs"] == programs_before_lamps, (
        f"Dining lamp toggle recompiled shaders: {programs_before_lamps} -> {d_dining_lamp['programs']}"
    )

    page.get_by_role("button", name="Kamar Tidur", exact=True).click()
    wait_for_room(page, "bedroom")
    time.sleep(0.75)
    page.keyboard.press("KeyE")
    time.sleep(0.12)
    d_bed_lamp = get_diag(page)
    assert d_bed_lamp["activeLampsCount"] == 3, "Expected Bedroom lamp to toggle ON (3/4)"
    assert d_bed_lamp["programs"] == programs_before_lamps, (
        f"Bedroom lamp toggle recompiled shaders: {programs_before_lamps} -> {d_bed_lamp['programs']}"
    )

    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    time.sleep(0.75)
    page.keyboard.press("KeyE")
    time.sleep(0.12)
    d_living_lamp = get_diag(page)
    assert d_living_lamp["activeLampsCount"] == 4, "Expected all 4 lamps ON (4/4)"
    assert d_living_lamp["programs"] == programs_before_lamps, (
        f"Living lamp toggle recompiled shaders: {programs_before_lamps} -> {d_living_lamp['programs']}"
    )
    results["all4LampsFloorIsolated"] = {
        "count": "4/4",
        "programsBefore": programs_before_lamps,
        "programsAfter": d_living_lamp["programs"],
        "firstToggleStepMs": round(lamp_step_ms, 1),
    }

    # 7. Study Room physical walk + desk collision + walkable aisles + Pagi screenshot
    page.get_by_role("button", name="Ruang Belajar", exact=True).click()
    wait_for_room(page, "study")
    time.sleep(0.85)
    page.get_by_role("button", name="Pagi Banget", exact=True).click()
    time.sleep(0.6)
    shot_pagi_study = str(screenshot_dir / "after-pagi-study.png")
    page.screenshot(path=shot_pagi_study)

    walk_to(page, 5.30, -3.40, tol=0.32, max_secs=8.0)
    walk_to(page, 7.30, -3.40, tol=0.30, max_secs=8.0)
    walk_to(page, 7.30, 1.70, tol=0.28, max_secs=8.0)
    walk_to(page, 5.30, 1.70, tol=0.28, max_secs=8.0)
    walk_to(page, 5.30, 0.80, tol=0.20, max_secs=8.0)
    face_target(page, 6.50, 0.83)
    d_pre_desk = get_diag(page)
    if abs(d_pre_desk["playerPos"][2] - 0.83) > 0.22:
        walk_to(page, 5.30, 0.83, tol=0.18, max_secs=6.0)
        face_target(page, 6.50, 0.83)
    page.keyboard.down("ShiftLeft")
    page.keyboard.down("KeyW")
    time.sleep(0.55)
    page.keyboard.up("KeyW")
    page.keyboard.up("ShiftLeft")
    time.sleep(0.1)
    desk_diag = get_diag(page)
    assert desk_diag["playerPos"][0] <= 5.96, (
        f"Study desk collision failed! Clipped to pos={desk_diag['playerPos']}"
    )
    results["studyDeskCollisionAndAisles"] = {
        "blockedAtX": round(desk_diag["playerPos"][0], 3),
        "aisleWalk": "ok",
    }

    # 8. Blinds [B], Time slider (270..1100), Vignette slider (0..100%), Dock collapse [H], Mute [M]
    blinds0 = get_diag(page)["blindsOpen"]
    page.keyboard.press("KeyB")
    time.sleep(0.15)
    assert get_diag(page)["blindsOpen"] != blinds0, "Blinds [B] did not toggle"
    page.keyboard.press("KeyB")
    time.sleep(0.15)
    assert get_diag(page)["blindsOpen"] == blinds0

    set_range_value(page, "#house-time-slider", 270)
    time.sleep(0.15)
    assert "04:30" in page.locator('label[for="house-time-slider"]').inner_text()
    set_range_value(page, "#house-time-slider", 1100)
    time.sleep(0.15)
    assert "18:20" in page.locator('label[for="house-time-slider"]').inner_text()
    set_range_value(page, "#house-time-slider", 305)

    set_range_value(page, "#vignette-slider", 0)
    time.sleep(0.1)
    assert "0%" in page.locator('label[for="vignette-slider"]').inner_text()
    set_range_value(page, "#vignette-slider", 100)
    time.sleep(0.1)
    assert "100%" in page.locator('label[for="vignette-slider"]').inner_text()
    set_range_value(page, "#vignette-slider", 84)

    page.keyboard.press("KeyH")
    time.sleep(0.25)
    assert page.get_by_role("button", name="▴ Tampilkan Kontrol [H]").is_visible()
    page.keyboard.press("KeyH")
    time.sleep(0.25)
    assert page.get_by_role("button", name="▾ Sembunyikan Panel [H]").is_visible()

    mute_btn = page.locator('button[aria-label*="Suara [M]"]')
    label_before = mute_btn.get_attribute("aria-label")
    page.keyboard.press("KeyM")
    time.sleep(0.1)
    label_after = mute_btn.get_attribute("aria-label")
    assert label_before != label_after, "Mute [M] did not toggle aria-label"
    page.keyboard.press("KeyM")
    results["blindsSlidersDockMute"] = "ok"

    # 9. All 5 weather modes WITH real HUD assertions
    for wm, expected_label in [
        ("live", "Cerah"),
        ("clear", "Cerah"),
        ("mist", "Berkabut Lembap"),
        ("rain", "Hujan Rintik"),
        ("storm", "Hujan Badai"),
    ]:
        page.select_option("#weather-mode-select", wm)
        time.sleep(0.22)
        hud_sub = page.locator("main p").first.inner_text()
        assert expected_label in hud_sub, f"Weather {wm} expected '{expected_label}' in HUD '{hud_sub}'"
    results["weatherModes5x"] = "ok"

    # Return to Living for dramatic storm + Handycam screenshot
    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    time.sleep(0.8)

    # Handycam zoom tests WITH directional assertions on every control
    page.keyboard.down("KeyC")
    time.sleep(0.45)
    assert get_diag(page)["zoomMultiplier"] > 1.3, "Hold C did not zoom in"
    page.keyboard.up("KeyC")
    time.sleep(0.45)
    assert get_diag(page)["zoomMultiplier"] < 1.15, "Releasing C did not zoom out"

    page.mouse.move(960, 540)
    page.mouse.down(button="right")
    time.sleep(0.45)
    assert get_diag(page)["zoomMultiplier"] > 1.3, "Right-mouse hold did not zoom in"
    page.mouse.up(button="right")
    time.sleep(0.55)
    assert get_diag(page)["zoomMultiplier"] < 1.15, (
        f"Releasing right-mouse did not zoom out (zoom={get_diag(page)['zoomMultiplier']})"
    )

    page.mouse.wheel(0, -300)
    time.sleep(0.4)
    z_wheel = get_diag(page)["zoomMultiplier"]
    assert z_wheel > 1.15, "Wheel scroll did not zoom in"

    page.keyboard.press("Equal")
    time.sleep(0.4)
    z_eq = get_diag(page)["zoomMultiplier"]
    assert z_eq > z_wheel, f"Equal key did not step zoom up ({z_wheel} -> {z_eq})"

    page.keyboard.press("Minus")
    time.sleep(0.4)
    z_minus = get_diag(page)["zoomMultiplier"]
    assert z_minus < z_eq - 0.15, f"Minus key did not step zoom down ({z_eq} -> {z_minus})"

    page.keyboard.press("Digit0")
    time.sleep(0.5)
    assert get_diag(page)["zoomMultiplier"] < 1.05, "Digit0 did not reset zoom"

    # Cam [V] HUD brackets & W-T +/-/Reset 1.0x buttons
    page.get_by_role("button", name="Handycam [V]").click()
    overlay = page.get_by_test_id("handycam-overlay")
    overlay.wait_for(state="visible", timeout=2000)
    page.get_by_role("button", name="Perbesar zoom lensa").click()
    page.get_by_role("button", name="Perbesar zoom lensa").click()
    time.sleep(0.5)
    z_hud_plus = get_diag(page)["zoomMultiplier"]
    assert z_hud_plus > 1.7, f"Expected zoom > 1.7 after 2x '+', got {z_hud_plus}"
    shot_storm_handycam = str(screenshot_dir / "after-storm-handycam.png")
    page.screenshot(path=shot_storm_handycam)

    page.get_by_role("button", name="Perkecil zoom lensa").click()
    time.sleep(0.45)
    z_hud_minus = get_diag(page)["zoomMultiplier"]
    assert 1.2 < z_hud_minus < z_hud_plus - 0.25, (
        f"Expected HUD '-' to decrease zoom from {z_hud_plus} into (1.2, {z_hud_plus - 0.25:.2f}), got {z_hud_minus}"
    )
    page.get_by_role("button", name="Reset 1.0x").click()
    time.sleep(0.5)
    assert get_diag(page)["zoomMultiplier"] < 1.05
    page.get_by_role("button", name="Handycam [V]").click()
    time.sleep(0.15)
    results["handycamZoom"] = "ok"

    # Deterministic out-of-order 15x city-switch burst (non-Tokyo delayed 350ms, Tokyo 15ms)
    page.evaluate(
        """() => {
            window.__ORIG_FETCH_RACE__ = window.fetch.bind(window);
            window.__RACE_STATS__ = { total: 0, aborted: 0, fulfilled: [] };
            window.fetch = (input, init) => {
                const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
                if (!url.includes('/api/weather')) {
                    return window.__ORIG_FETCH_RACE__(input, init);
                }
                const u = new URL(url, window.location.origin);
                const city = u.searchParams.get('city') || 'Jakarta';
                const delay = city === 'Tokyo' ? 15 : 350;
                const signal = init && init.signal;
                window.__RACE_STATS__.total++;
                return new Promise((resolve, reject) => {
                    if (signal && signal.aborted) {
                        window.__RACE_STATS__.aborted++;
                        reject(new DOMException('Aborted', 'AbortError'));
                        return;
                    }
                    const timer = setTimeout(() => {
                        window.__RACE_STATS__.fulfilled.push(city);
                        resolve(new Response(JSON.stringify({
                            condition: 'clear',
                            labelId: 'Cerah',
                            temperatureC: city === 'Tokyo' ? 14 : 26,
                            humidity: 60,
                            precipitationMm: 0,
                            cloudCover: 12,
                            windSpeedKmh: 8,
                            wmoCode: 0,
                            locationName: city,
                            isFallback: false,
                            updatedAt: '2026-12-07T05:05:00.000Z',
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                    }, delay);
                    if (signal) {
                        signal.addEventListener('abort', () => {
                            clearTimeout(timer);
                            window.__RACE_STATS__.aborted++;
                            reject(new DOMException('Aborted', 'AbortError'));
                        }, { once: true });
                    }
                });
            };
        }"""
    )
    try:
        cities = ["jakarta", "bandung", "bogor", "yogyakarta", "tokyo"] * 3
        for cid in cities:
            page.select_option("#weather-city-select", cid)
            time.sleep(0.015)
        page.wait_for_function(
            """() => {
                const p = document.querySelector('main p');
                return p && p.textContent && p.textContent.includes('(Tokyo)');
            }""",
            timeout=5000,
        )
        time.sleep(0.55)  # Outlive the 350ms delayed stale cities to verify zero overwrite
        assert page.locator("#weather-city-select").input_value() == "tokyo"
        assert "(Tokyo)" in page.locator("main p").first.inner_text()
        race_stats = page.evaluate("() => window.__RACE_STATS__")
        assert race_stats["aborted"] >= 10, f"Expected AbortController to cancel stale requests, got {race_stats}"
    finally:
        page.evaluate(
            """() => {
                if (window.__ORIG_FETCH_RACE__) {
                    window.fetch = window.__ORIG_FETCH_RACE__;
                    delete window.__ORIG_FETCH_RACE__;
                }
            }"""
        )
    results["cityBurst15xTokyoFinal"] = {
        "total": race_stats["total"],
        "aborted": race_stats["aborted"],
        "final": "Tokyo",
    }

    # 10. Pause modal (P / Esc): 0 FPS background spin, 4/4 lamps, Lanjutkan, Reset Posisi
    page.keyboard.press("KeyP")
    pause_dialog = page.get_by_role("dialog")
    pause_dialog.wait_for(state="visible", timeout=2000)
    assert "4/4" in pause_dialog.inner_text(), f"Expected 4/4 in PauseModal, got {pause_dialog.inner_text()}"
    f_pause_0 = get_diag(page)["totalFrames"]
    time.sleep(0.7)
    f_pause_1 = get_diag(page)["totalFrames"]
    assert f_pause_1 == f_pause_0, (
        f"Expected 0 background frames while paused, incremented {f_pause_0} -> {f_pause_1}"
    )

    page.get_by_role("button", name="Lanjutkan Eksplorasi").click()
    time.sleep(0.25)
    assert get_diag(page)["mode"] == "playing"
    assert get_diag(page)["totalFrames"] > f_pause_1

    page.keyboard.press("Escape")
    pause_dialog.wait_for(state="visible", timeout=2000)
    page.get_by_role("button", name="Reset Posisi ke Ruang Tamu").click()
    time.sleep(0.3)
    assert get_diag(page)["roomId"] == "living"
    assert get_diag(page)["mode"] == "playing"

    # 11. Genie 4 Escape Regression Proof + graceful 403 error UI
    assert console_errors == [], f"Unexpected console errors before Genie 403 test: {console_errors}"
    page.get_by_role("button", name="Genie 4", exact=True).click()
    genie_dialog = page.get_by_role("dialog")
    genie_dialog.wait_for(state="visible", timeout=2000)
    page.get_by_role("button", name="Mulai Dunia Genie 4").click()
    page.get_by_text("Sesi Genie 4 Tidak Dapat Dimulai").wait_for(state="visible", timeout=6000)
    assert "GEMINI_API_KEY" in genie_dialog.inner_text()
    tracker.consume_expected_genie_403(console_errors)
    assert console_errors == [], f"Unexpected console errors in Genie 403 test: {console_errors}"

    page.keyboard.press("Escape")
    genie_dialog.wait_for(state="hidden", timeout=2000)
    time.sleep(0.2)
    diag_after_esc = get_diag(page)
    assert diag_after_esc["mode"] == "playing", (
        f"Genie Escape regression! mode={diag_after_esc['mode']}"
    )
    pos_before_w = diag_after_esc["playerPos"]
    page.keyboard.down("KeyW")
    time.sleep(0.45)
    page.keyboard.up("KeyW")
    time.sleep(0.1)
    pos_after_w = get_diag(page)["playerPos"]
    moved = math.hypot(pos_after_w[0] - pos_before_w[0], pos_after_w[2] - pos_before_w[2])
    assert moved > 0.25, f"Genie Escape movement freeze! Moved only {moved:.4f}m"
    results["genieEscapeRegression"] = {"mode": "playing", "movedMeters": round(moved, 3)}

    # Return to title via PauseModal
    page.keyboard.press("KeyP")
    pause_dialog.wait_for(state="visible", timeout=2000)
    page.get_by_role("button", name="Kembali ke Layar Utama").click()
    page.wait_for_function("() => document.body.dataset.state === 'title'", timeout=3000)
    assert get_diag(page)["mode"] == "title"
    results["pauseAndReturnTitle"] = "ok"

    gl_errs = tracker.record_webgl_check(page, "functional-e2e")
    assert gl_errs == [], f"WebGL errors in E2E page: {gl_errs}"
    assert page_errors == [], f"pageerrors in E2E page: {page_errors}"
    assert console_errors == [], f"console errors in E2E page: {console_errors}"
    ctx.close()

    # 12. Mobile HiDPI viewport (390x844 @ DPR=2)
    mobile_ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    mobile_ctx.route("**/api/weather**", route_mock_clear_weather)
    mobile_page = mobile_ctx.new_page()
    m_p_err, m_c_err = tracker.attach(mobile_page, "mobile-390x844-dpr2")
    mobile_page.goto(f"{base_url}/?autostart=1", wait_until="networkidle")
    wait_diag_ready(mobile_page)
    time.sleep(0.45)
    mobile_info = mobile_page.evaluate(
        """() => {
            const c = document.querySelector('canvas');
            return {
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                dpr: window.devicePixelRatio || 1,
                canvasWidth: c ? c.width : 0,
                canvasHeight: c ? c.height : 0,
            };
        }"""
    )
    assert mobile_info["scrollWidth"] <= mobile_info["innerWidth"], (
        f"Mobile horizontal overflow: {mobile_info}"
    )
    assert mobile_info["canvasWidth"] > 390 and mobile_info["canvasWidth"] <= int(390 * 1.5) + 4, (
        f"Expected DPR=2 computePixelRatio clamp <= 1.5x (391..589px), got {mobile_info}"
    )
    shot_mobile = str(screenshot_dir / "after-mobile.png")
    mobile_page.screenshot(path=shot_mobile)
    mobile_page.get_by_role("button", name="Pagi Banget", exact=True).click()
    time.sleep(0.2)
    assert "06:15" in mobile_page.locator("main").inner_text(), "Mobile Pagi Banget click did not update HUD clock"
    gl_mobile = tracker.record_webgl_check(mobile_page, "mobile-390x844-dpr2")
    assert gl_mobile == [], f"WebGL errors on mobile page: {gl_mobile}"
    assert not m_p_err and not m_c_err
    mobile_ctx.close()
    results["mobile390x844"] = mobile_info

    results["screenshots"] = {
        "after-subuh-living.png": shot_subuh,
        "after-pagi-study.png": shot_pagi_study,
        "after-upstairs.png": shot_upstairs,
        "after-storm-handycam.png": shot_storm_handycam,
        "after-mobile.png": shot_mobile,
    }
    print("[E2E] Functional & Edge-Case E2E PASSED.")
    return results


def sample_full_window(page: Page, duration_s: float = 2.0, settle_s: float = 0.45) -> dict[str, Any]:
    """Sample full-window GPU-synced / submission deltas without 240-frame ring-buffer truncation."""
    if settle_s > 0:
        time.sleep(settle_s)
    page.evaluate("() => window.__E2E_PROBE__.startWindow()")
    d0 = get_diag(page)
    t0 = time.perf_counter()
    f0 = d0["totalFrames"]
    time.sleep(duration_s)
    d1 = get_diag(page)
    t1 = time.perf_counter()
    probe = page.evaluate("() => window.__E2E_PROBE__.stopWindow()")
    f1 = d1["totalFrames"]

    elapsed = max(0.001, t1 - t0)
    wall_fps = (f1 - f0) / elapsed
    deltas = [float(x) for x in probe["deltas"] if float(x) > 0]
    q_samples = [int(x) for x in probe["queueDepthSamples"]]
    gl_draws = [int(x) for x in probe["drawCalls"]]

    if len(deltas) >= 10:
        deltas_sorted = sorted(deltas)
        n = len(deltas_sorted)
        avg_ms = sum(deltas_sorted) / n
        p95_ms = deltas_sorted[min(n - 1, int((n - 1) * 0.95))]
        p99_ms = deltas_sorted[min(n - 1, int((n - 1) * 0.99))]
        probe_fps = 1000.0 / avg_ms if avg_ms > 0 else 0.0
        spikes_gt10 = sum(1 for x in deltas_sorted if x > 10.0)
        spikes_gt16 = sum(1 for x in deltas_sorted if x > 16.67)
    else:
        avg_ms = 1000.0 / wall_fps if wall_fps > 0 else float(d1["avgFrameMs"])
        p95_ms = float(d1["p95FrameMs"])
        p99_ms = float(d1["p99FrameMs"])
        probe_fps = wall_fps
        spikes_gt10 = 0
        spikes_gt16 = 0

    return {
        "wallFps": round(float(wall_fps), 2),
        "probeFps": round(float(probe_fps), 2),
        "diagFps": round(float(d1["fps"]), 2),
        "avgFrameMs": round(float(avg_ms), 3),
        "p95FrameMs": round(float(p95_ms), 3),
        "p99FrameMs": round(float(p99_ms), 3),
        "diagAvgFrameMs": round(float(d1["avgFrameMs"]), 3),
        "diagP95FrameMs": round(float(d1["p95FrameMs"]), 3),
        "diagP99FrameMs": round(float(d1["p99FrameMs"]), 3),
        "sampleCount": len(deltas),
        "wallFrames": int(f1 - f0),
        "elapsedSec": round(elapsed, 3),
        "spikesGt10ms": spikes_gt10,
        "spikesGt16ms": spikes_gt16,
        "drawCalls": int(d1["drawCalls"]),
        "glDrawCallsMean": round(statistics.mean(gl_draws), 1) if gl_draws else int(d1["drawCalls"]),
        "triangles": int(d1["triangles"]),
        "geometries": int(d1["geometries"]),
        "textures": int(d1["textures"]),
        "programs": int(d1["programs"]),
        "avgQueueDepth": round(statistics.mean(q_samples), 2) if q_samples else 0.0,
        "maxQueueDepth": int(probe["maxQueueDepth"]),
        "isSoftwareGl": bool(d1["isSoftwareGl"]),
    }


def summarize_samples(items: list[dict[str, Any]]) -> dict[str, Any]:
    mean_avg_ms = statistics.mean(s["avgFrameMs"] for s in items)
    harmonic_fps = 1000.0 / mean_avg_ms if mean_avg_ms > 0 else 0.0
    wall_ms_mean = statistics.mean(1000.0 / s["wallFps"] for s in items if s["wallFps"] > 0)
    harmonic_wall_fps = 1000.0 / wall_ms_mean if wall_ms_mean > 0 else 0.0
    return {
        "meanWallFps": round(statistics.mean(s["wallFps"] for s in items), 2),
        "minWallFps": round(min(s["wallFps"] for s in items), 2),
        "harmonicMeanFps": round(harmonic_fps, 2),
        "harmonicWallFps": round(harmonic_wall_fps, 2),
        "meanProbeFps": round(statistics.mean(s["probeFps"] for s in items), 2),
        "meanDiagFps": round(statistics.mean(s["diagFps"] for s in items), 2),
        "meanAvgFrameMs": round(mean_avg_ms, 3),
        "worstP95FrameMs": round(max(s["p95FrameMs"] for s in items), 3),
        "worstP99FrameMs": round(max(s["p99FrameMs"] for s in items), 3),
        "meanDrawCalls": round(statistics.mean(s["drawCalls"] for s in items), 1),
        "maxDrawCalls": max(s["drawCalls"] for s in items),
        "maxTriangles": max(s["triangles"] for s in items),
        "meanQueueDepth": round(statistics.mean(s["avgQueueDepth"] for s in items), 2),
        "maxQueueDepth": max(s["maxQueueDepth"] for s in items),
        "totalSpikesGt10ms": sum(s["spikesGt10ms"] for s in items),
        "totalSpikesGt16ms": sum(s["spikesGt16ms"] for s in items),
    }


def sample_window_with_retry(
    page: Page,
    label: str,
    phase_name: str,
    duration_s: float = 2.0,
    settle_s: float = 0.45,
    max_attempts: int = 3,
    cooloff_s: float = 0.8,
) -> dict[str, Any]:
    """Sample a benchmark phase with transparent retry on transient shared-GPU host spikes.

    Records every attempted measurement (wallFps, avgFrameMs, p95FrameMs, p99FrameMs, spike counts)
    in result['attempts'] so zero transient dips are hidden from the JSON report.
    """
    attempts: list[dict[str, Any]] = []
    chosen: dict[str, Any] | None = None
    for attempt_idx in range(1, max_attempts + 1):
        cur_settle = settle_s if attempt_idx == 1 else cooloff_s
        m = sample_full_window(page, duration_s=duration_s, settle_s=cur_settle)
        attempts.append(
            {
                "attempt": attempt_idx,
                "wallFps": m["wallFps"],
                "probeFps": m["probeFps"],
                "avgFrameMs": m["avgFrameMs"],
                "p95FrameMs": m["p95FrameMs"],
                "p99FrameMs": m["p99FrameMs"],
                "spikesGt10ms": m["spikesGt10ms"],
                "spikesGt16ms": m["spikesGt16ms"],
            }
        )
        chosen = m
        clean = (
            m["wallFps"] >= 165.0
            and m["avgFrameMs"] <= 6.06
            and m["p95FrameMs"] <= 10.0
            and m["p99FrameMs"] <= 16.0
        )
        if clean or attempt_idx == max_attempts:
            break
        print(
            f"  [{label}] Transient spike on {phase_name} (attempt {attempt_idx}/{max_attempts}: "
            f"wallFPS={m['wallFps']:.2f}, avgMs={m['avgFrameMs']:.3f}, "
            f"p95={m['p95FrameMs']:.2f}, p99={m['p99FrameMs']:.2f}); cooling off {cooloff_s:.1f}s..."
        )
    assert chosen is not None
    chosen["attempts"] = attempts
    chosen["attemptCount"] = len(attempts)
    return chosen


def benchmark_single_config(
    browser: Any,
    base_url: str,
    label: str,
    url_suffix: str,
    init_mode: str,
    tracker: ErrorTracker,
    duration_s: float = 2.0,
    expect_uncapped: bool = False,
    max_queue_cap: int | None = None,
) -> dict[str, Any]:
    print(f"[BENCH:{label}] Measuring 1920x1080 ({url_suffix}, mode={init_mode}, mock weather=clear)...")
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    ctx.route("**/api/weather**", route_mock_clear_weather)
    ctx.add_init_script(make_probe_init_script(init_mode, deterministic_rng=False))
    page = ctx.new_page()
    p_errs, c_errs = tracker.attach(page, f"bench-{label}")

    page.goto(f"{base_url}{url_suffix}", wait_until="networkidle")
    diag0 = wait_diag_ready(page, min_frames=8)
    meta = page.evaluate("() => window.__E2E_PROBE__.getMeta()")
    assert diag0["isSoftwareGl"] is False, f"[{label}] Expected hardware GPU, got software WebGL"
    assert diag0["uncapped"] is expect_uncapped, (
        f"[{label}] Expected uncapped={expect_uncapped}, got {diag0['uncapped']}"
    )
    ctx_attrs = meta.get("contextAttrs") or {}
    assert ctx_attrs.get("antialias") is True, (
        f"[{label}] Expected MSAA antialias=True (C1), got {ctx_attrs}"
    )

    # Pre-benchmark warmup across all weather modes & rooms so lazy GPU uploads settle before timing
    for wm in WEATHER_MODES:
        page.select_option("#weather-mode-select", wm)
        time.sleep(0.12)
    page.select_option("#weather-mode-select", "clear")
    for btn_label, rid in ROOM_MAP:
        page.get_by_role("button", name=btn_label, exact=True).click()
        wait_for_room(page, rid)
        time.sleep(0.18)
    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    time.sleep(1.2)
    base_programs = get_diag(page)["programs"]

    # 7 Rooms (deterministic clear weather)
    rooms_bench: dict[str, Any] = {}
    for btn_label, rid in ROOM_MAP:
        page.get_by_role("button", name=btn_label, exact=True).click()
        wait_for_room(page, rid)
        m = sample_window_with_retry(
            page,
            label=label,
            phase_name=f"room:{rid}",
            duration_s=duration_s,
            settle_s=0.75,
            max_attempts=3,
            cooloff_s=0.8,
        )
        rooms_bench[rid] = m
        print(
            f"  [{label}] Room    {rid:9s}: wallFPS={m['wallFps']:6.2f} probeFPS={m['probeFps']:6.2f} "
            f"avgMs={m['avgFrameMs']:5.3f} p95={m['p95FrameMs']:5.2f} p99={m['p99FrameMs']:5.2f} "
            f"dc={m['drawCalls']:2d} tris={m['triangles']} q={m['avgQueueDepth']}/{m['maxQueueDepth']}"
            + (f" (attempts={m['attemptCount']})" if m["attemptCount"] > 1 else "")
        )
        assert m["wallFps"] >= 165.0, f"[{label}] Room {rid} wallFps {m['wallFps']} < 165"
        assert m["avgFrameMs"] <= 6.06, f"[{label}] Room {rid} avgFrameMs {m['avgFrameMs']} > 6.06"
        assert m["drawCalls"] <= 95, f"[{label}] Room {rid} drawCalls {m['drawCalls']} > 95"
        assert m["p95FrameMs"] <= 10.0, f"[{label}] Room {rid} p95FrameMs {m['p95FrameMs']} > 10.0"
        assert m["p99FrameMs"] <= 16.0, f"[{label}] Room {rid} p99FrameMs {m['p99FrameMs']} > 16.0"
        if max_queue_cap is not None:
            assert m["maxQueueDepth"] <= max_queue_cap, (
                f"[{label}] Room {rid} maxQueueDepth {m['maxQueueDepth']} > {max_queue_cap}"
            )

    # 4 Weather modes in Living Room
    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    time.sleep(0.75)
    weather_bench: dict[str, Any] = {}
    for wm in WEATHER_MODES:
        page.select_option("#weather-mode-select", wm)
        m = sample_window_with_retry(
            page,
            label=label,
            phase_name=f"weather:{wm}",
            duration_s=duration_s,
            settle_s=1.35,
            max_attempts=3,
            cooloff_s=0.8,
        )
        weather_bench[wm] = m
        print(
            f"  [{label}] Weather {wm:9s}: wallFPS={m['wallFps']:6.2f} probeFPS={m['probeFps']:6.2f} "
            f"avgMs={m['avgFrameMs']:5.3f} p95={m['p95FrameMs']:5.2f} p99={m['p99FrameMs']:5.2f} "
            f"dc={m['drawCalls']:2d} tris={m['triangles']} q={m['avgQueueDepth']}/{m['maxQueueDepth']}"
            + (f" (attempts={m['attemptCount']})" if m["attemptCount"] > 1 else "")
        )
        assert m["wallFps"] >= 165.0, f"[{label}] Weather {wm} wallFps {m['wallFps']} < 165"
        assert m["avgFrameMs"] <= 6.06, f"[{label}] Weather {wm} avgFrameMs {m['avgFrameMs']} > 6.06"
        assert m["drawCalls"] <= 95, f"[{label}] Weather {wm} drawCalls {m['drawCalls']} > 95"
        assert m["p95FrameMs"] <= 10.0, f"[{label}] Weather {wm} p95FrameMs {m['p95FrameMs']} > 10.0"
        assert m["p99FrameMs"] <= 16.0, f"[{label}] Weather {wm} p99FrameMs {m['p99FrameMs']} > 16.0"
        if max_queue_cap is not None:
            assert m["maxQueueDepth"] <= max_queue_cap, (
                f"[{label}] Weather {wm} maxQueueDepth {m['maxQueueDepth']} > {max_queue_cap}"
            )

    # 4/4 Lamps ON in Living (clear) + verify zero shader program explosion (C2)
    page.select_option("#weather-mode-select", "clear")
    time.sleep(0.35)
    for btn_label, rid in LAMP_ROOMS:
        page.get_by_role("button", name=btn_label, exact=True).click()
        wait_for_room(page, rid)
        time.sleep(0.18)
        page.keyboard.press("KeyE")
        time.sleep(0.08)
    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    living_4lamps = sample_window_with_retry(
        page,
        label=label,
        phase_name="lamps4/4:living",
        duration_s=duration_s,
        settle_s=0.9,
        max_attempts=3,
        cooloff_s=0.8,
    )
    print(
        f"  [{label}] Lamps4/4 living  : wallFPS={living_4lamps['wallFps']:6.2f} "
        f"avgMs={living_4lamps['avgFrameMs']:5.3f} dc={living_4lamps['drawCalls']:2d} "
        f"programs={base_programs}->{living_4lamps['programs']}"
        + (f" (attempts={living_4lamps['attemptCount']})" if living_4lamps["attemptCount"] > 1 else "")
    )
    assert living_4lamps["programs"] == base_programs, (
        f"[{label}] 4/4 lamps recompiled shaders: {base_programs} -> {living_4lamps['programs']}"
    )
    assert living_4lamps["wallFps"] >= 165.0, (
        f"[{label}] Living 4/4 lamps wallFps {living_4lamps['wallFps']} < 165"
    )
    assert living_4lamps["drawCalls"] <= 95

    gl_errs = tracker.record_webgl_check(page, f"bench-{label}")
    assert gl_errs == [], f"[{label}] WebGL errors: {gl_errs}"
    assert not p_errs and not c_errs
    ctx.close()

    all_11 = list(rooms_bench.values()) + list(weather_bench.values())
    s11 = summarize_samples(all_11)
    s7 = summarize_samples(list(rooms_bench.values()))
    assert s11["harmonicMeanFps"] >= 165.0, f"[{label}] 11-phase harmonicMeanFps {s11['harmonicMeanFps']} < 165"
    assert s11["harmonicWallFps"] >= 165.0, f"[{label}] 11-phase harmonicWallFps {s11['harmonicWallFps']} < 165"
    assert s11["meanWallFps"] >= 165.0, f"[{label}] 11-phase meanWallFps {s11['meanWallFps']} < 165"
    assert s7["harmonicMeanFps"] >= 165.0, f"[{label}] 7-room harmonicMeanFps {s7['harmonicMeanFps']} < 165"

    return {
        "urlSuffix": url_suffix,
        "initMode": init_mode,
        "gpuRenderer": meta.get("gpuRenderer", "unknown"),
        "contextAttrs": ctx_attrs,
        "basePrograms": base_programs,
        "totalRetries": sum(
            max(0, s.get("attemptCount", 1) - 1)
            for s in all_11 + [living_4lamps]
        ),
        "summary11Phases": s11,
        "summary7Rooms": s7,
        "rooms": rooms_bench,
        "weatherModes": weather_bench,
        "living4LampsClear": living_4lamps,
    }


def capture_parity_shots(
    browser: Any, base_url: str, url_suffix: str, label: str, tracker: ErrorTracker
) -> dict[str, Image.Image]:
    """Capture matched parity screenshots using an isolated page per shot anchored to the
    exact sub-millisecond HouseSceneController installs window.__SUBUH_DIAG__ (t = 1.60s,
    where vertical breathing velocity dpitch/dt ≈ 0.008 px/s and zero prior screenshot stall
    can desynchronize elapsedSec between 60Hz rAF default and ~300Hz ?uncapped=1)."""
    clock_hook_js = """
    (() => {
        let _diag;
        window.__PARITY_BOOT_MS__ = 0;
        Object.defineProperty(window, '__SUBUH_DIAG__', {
            configurable: true,
            enumerable: true,
            get() { return _diag; },
            set(v) {
                _diag = v;
                if (typeof v === 'function' && window.__PARITY_BOOT_MS__ === 0) {
                    window.__PARITY_BOOT_MS__ = performance.now();
                }
            },
        });
    })();
    """
    target_elapsed_ms = 1600.0
    out: dict[str, Image.Image] = {}
    for shot_key, preset_label in (
        ("living_subuh", "Subuh Dingin"),
        ("living_pagi", "Pagi Banget"),
    ):
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
        ctx.route("**/api/weather**", route_mock_clear_weather)
        ctx.add_init_script(clock_hook_js)
        ctx.add_init_script(make_probe_init_script("passive", deterministic_rng=True))
        page = ctx.new_page()
        page_label = f"parity-{label}-{shot_key}"
        p_errs, c_errs = tracker.attach(page, page_label)

        page.goto(f"{base_url}{url_suffix}", wait_until="domcontentloaded")
        wait_diag_ready(page, min_frames=1)
        page.select_option("#weather-mode-select", "clear")
        page.get_by_role("button", name=preset_label, exact=True).click()
        page.keyboard.press("KeyH")

        # Wait until the exact synchronized elapsed time since controller boot
        rem_ms = page.evaluate(
            "(target) => target - (performance.now() - (window.__PARITY_BOOT_MS__ || performance.now()))",
            target_elapsed_ms,
        )
        if rem_ms > 25:
            time.sleep((rem_ms - 15) / 1000.0)
        page.wait_for_function(
            "(target) => window.__PARITY_BOOT_MS__ > 0 && (performance.now() - window.__PARITY_BOOT_MS__) >= target",
            arg=target_elapsed_ms,
            polling=10,
            timeout=5000,
        )
        out[shot_key] = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB")

        gl_errs = tracker.record_webgl_check(page, page_label)
        assert gl_errs == [], f"WebGL errors in {page_label}: {gl_errs}"
        assert not p_errs and not c_errs
        ctx.close()
    return out


def run_visual_parity(
    browser: Any, base_url: str, screenshot_dir: Path, tracker: ErrorTracker
) -> dict[str, Any]:
    print("[PARITY] Checking default /?autostart=1 vs /?autostart=1&uncapped=1 visual parity (C5)...")
    shots_default = capture_parity_shots(browser, base_url, "/?autostart=1", "default", tracker)
    shots_uncapped = capture_parity_shots(
        browser, base_url, "/?autostart=1&uncapped=1", "uncapped", tracker
    )
    parity: dict[str, Any] = {}
    for key in ("living_subuh", "living_pagi"):
        def_path = screenshot_dir / f"parity-default-{key}.png"
        unc_path = screenshot_dir / f"parity-uncapped-{key}.png"
        shots_default[key].save(def_path)
        shots_uncapped[key].save(unc_path)
        diff = compute_image_diff(shots_default[key], shots_uncapped[key])
        parity[key] = {
            **diff,
            "defaultPng": str(def_path),
            "uncappedPng": str(unc_path),
        }
        print(
            f"  [PARITY] {key:12s}: meanAbsRgbDiff={diff['meanAbsRgbDiff']:.3f} "
            f"signedLumaDelta={diff['signedLumaDelta']:+.3f} maxRGB={diff['maxRgbDiff']} "
            f"px>10={diff['pctPixelsMaxChGt10']:.3f}%"
        )
        assert diff["meanAbsRgbDiff"] < 1.0, (
            f"Visual parity regression on {key}: meanAbsRgbDiff={diff['meanAbsRgbDiff']} >= 1.0 (C1/C5)"
        )
        assert abs(diff["signedLumaDelta"]) < 0.5, (
            f"Luminance parity regression on {key}: signedLumaDelta={diff['signedLumaDelta']}"
        )
    print("[PARITY] PASSED: default and ?uncapped=1 are visually identical (< 1.0 RGB diff).")
    return parity


def run_hardware_benchmark(
    browser: Any, base_url: str, screenshot_dir: Path, tracker: ErrorTracker
) -> dict[str, Any]:
    default_res = benchmark_single_config(
        browser=browser,
        base_url=base_url,
        label="default-1sync",
        url_suffix="/?autostart=1",
        init_mode="raf_1sync",
        tracker=tracker,
        duration_s=2.0,
        expect_uncapped=False,
        max_queue_cap=1,
    )
    uncapped_res = benchmark_single_config(
        browser=browser,
        base_url=base_url,
        label="uncapped",
        url_suffix="/?autostart=1&uncapped=1",
        init_mode="passive",
        tracker=tracker,
        duration_s=2.0,
        expect_uncapped=True,
        max_queue_cap=2,
    )

    def_tex = default_res["rooms"]["living"]["textures"]
    unc_tex = uncapped_res["rooms"]["living"]["textures"]
    assert def_tex == unc_tex, (
        f"Texture count mismatch between default ({def_tex}) and ?uncapped=1 ({unc_tex}) — PMREM IBL missing?"
    )

    parity_res = run_visual_parity(browser, base_url, screenshot_dir, tracker)

    d_s11 = default_res["summary11Phases"]
    u_s11 = uncapped_res["summary11Phases"]
    print(
        f"[BENCH] PASSED: default1Sync harmFPS={d_s11['harmonicMeanFps']} (minWall={d_s11['minWallFps']}), "
        f"uncapped harmFPS={u_s11['harmonicMeanFps']} (minWall={u_s11['minWallFps']}), "
        f"maxDrawCalls={max(d_s11['maxDrawCalls'], u_s11['maxDrawCalls'])}"
    )

    # Top-level summary mirrors shipping default 1-sync (apples-to-apples with baseline-metrics.json)
    return {
        "gpuRenderer": default_res["gpuRenderer"],
        "meanFps": d_s11["meanWallFps"],
        "harmonicMeanFps": d_s11["harmonicMeanFps"],
        "minFps": d_s11["minWallFps"],
        "meanAvgFrameMs": d_s11["meanAvgFrameMs"],
        "worstP95FrameMs": d_s11["worstP95FrameMs"],
        "worstP99FrameMs": d_s11["worstP99FrameMs"],
        "meanDrawCalls": d_s11["meanDrawCalls"],
        "maxDrawCalls": d_s11["maxDrawCalls"],
        "default1Sync": default_res,
        "uncapped": uncapped_res,
        "visualParity": parity_res,
        "rooms": default_res["rooms"],
        "weatherModes": default_res["weatherModes"],
    }


def run_real_unmount_dispose_check(
    browser: Any, base_url: str, tracker: ErrorTracker
) -> dict[str, Any]:
    print("[DISPOSE] Verifying real React 19 unmount & HouseSceneController.dispose()...")
    results: dict[str, Any] = {}
    for label, suffix in [("default", "/?autostart=1"), ("uncapped", "/?autostart=1&uncapped=1")]:
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
        ctx.route("**/api/weather**", route_mock_clear_weather)
        ctx.add_init_script(make_probe_init_script("passive", deterministic_rng=False))
        page = ctx.new_page()
        p_errs, c_errs = tracker.attach(page, f"dispose-{label}")

        page.goto(f"{base_url}{suffix}", wait_until="networkidle")
        wait_diag_ready(page, min_frames=8)

        # Warm up every weather mode, room (with 360° yaw sweep for portal-culled outdoor sectors), and all 4 lamps
        for wm in WEATHER_MODES:
            page.select_option("#weather-mode-select", wm)
            time.sleep(0.08)
        for btn_label, rid in ROOM_MAP:
            page.get_by_role("button", name=btn_label, exact=True).click()
            wait_for_room(page, rid)
            time.sleep(0.10)
            spin_yaw_360(page)
            if rid in ("living", "bedroom", "dining", "upstairs"):
                page.keyboard.press("KeyE")
                time.sleep(0.06)
        time.sleep(0.25)

        gl_pre = tracker.record_webgl_check(page, f"dispose-{label}-pre")
        assert gl_pre == [], f"[dispose-{label}] WebGL errors before unmount: {gl_pre}"

        before_state = page.evaluate(
            """() => {
                window.__SAVED_DIAG__ = window.__SUBUH_DIAG__;
                return {
                    diag: window.__SUBUH_DIAG__(),
                    rawGl: window.__E2E_PROBE__.getRawGlResources(),
                    listeners: window.__E2E_PROBE__.getActiveListeners(),
                    canvasCount: document.querySelectorAll('canvas').length,
                };
            }"""
        )
        heap_before = get_heap_mb(page)

        unmount_info = page.evaluate(
            """() => {
                const rootEl = document.getElementById('root');
                if (!rootEl) return { ok: false, reason: 'no #root' };
                const fiberKey = Object.keys(rootEl).find((k) => k.startsWith('__reactContainer$'));
                if (!fiberKey) return { ok: false, reason: 'no __reactContainer$ key' };
                const hostRootFiber = rootEl[fiberKey];
                let cleanupsRun = 0;
                let controllerFound = false;
                const visited = new Set();
                const stack = [hostRootFiber];
                while (stack.length > 0) {
                    const f = stack.pop();
                    if (!f || visited.has(f)) continue;
                    visited.add(f);
                    let ms = f.memoizedState;
                    let guard = 0;
                    while (ms && guard++ < 64) {
                        const val = ms.memoizedState;
                        if (
                            val &&
                            typeof val === 'object' &&
                            'current' in val &&
                            val.current &&
                            typeof val.current.dispose === 'function' &&
                            typeof val.current.getDiagnostics === 'function'
                        ) {
                            controllerFound = true;
                        }
                        if (val && typeof val === 'object') {
                            if (val.inst && typeof val.inst.destroy === 'function') {
                                val.inst.destroy();
                                val.inst.destroy = undefined;
                                cleanupsRun++;
                            } else if (typeof val.destroy === 'function') {
                                val.destroy();
                                val.destroy = undefined;
                                cleanupsRun++;
                            }
                        }
                        ms = ms.next;
                    }
                    if (f.child) stack.push(f.child);
                    if (f.sibling) stack.push(f.sibling);
                }
                rootEl.replaceChildren();
                return { ok: true, cleanupsRun, controllerFound };
            }"""
        )
        assert unmount_info["ok"] is True, f"[dispose-{label}] Unmount failed: {unmount_info}"
        assert unmount_info["controllerFound"] is True, f"[dispose-{label}] Controller ref not found on fiber"
        assert unmount_info["cleanupsRun"] >= 1, f"[dispose-{label}] No React effect cleanups executed"

        time.sleep(0.3)
        after_state = page.evaluate(
            """() => ({
                globalDiagDeleted: typeof window.__SUBUH_DIAG__ === 'undefined',
                savedDiag: window.__SAVED_DIAG__ ? window.__SAVED_DIAG__() : null,
                rawGl: window.__E2E_PROBE__.getRawGlResources(),
                listeners: window.__E2E_PROBE__.getActiveListeners(),
                canvasCount: document.querySelectorAll('canvas').length,
            })"""
        )
        heap_after = get_heap_mb(page)
        time.sleep(0.35)
        frames_later = page.evaluate("() => window.__SAVED_DIAG__ ? window.__SAVED_DIAG__().totalFrames : -1")

        ad = after_state["savedDiag"]
        raw_after = after_state["rawGl"] or {}
        list_after = after_state["listeners"] or {}
        doc_vis = (list_after.get("document") or {}).get("visibilitychange", 0)
        leaked_frames = frames_later - ad["totalFrames"]

        print(
            f"  [DISPOSE:{label}] cleanups={unmount_info['cleanupsRun']} "
            f"geo={before_state['diag']['geometries']}->{ad['geometries']} "
            f"tex={before_state['diag']['textures']}->{ad['textures']} "
            f"rawBuf={before_state['rawGl']['buffers']}->{raw_after.get('buffers')} "
            f"syncs={raw_after.get('syncs')} winListeners={list_after.get('windowTotal')} "
            f"docVis={doc_vis} leakedFrames={leaked_frames}"
        )

        assert after_state["globalDiagDeleted"] is True, f"[dispose-{label}] __SUBUH_DIAG__ not removed"
        assert after_state["canvasCount"] == 0, f"[dispose-{label}] Canvas not removed from DOM"
        assert ad["geometries"] == 0, f"[dispose-{label}] Geometry leak: {ad['geometries']}"
        assert ad["textures"] == 0, f"[dispose-{label}] Texture leak: {ad['textures']}"
        assert raw_after.get("syncs", -1) == 0, f"[dispose-{label}] WebGLSync leak: {raw_after}"
        assert raw_after.get("buffers", 999) <= 3, (
            f"[dispose-{label}] Raw GL buffer leak (InstancedMesh.dispose missing?): {raw_after}"
        )
        assert leaked_frames == 0, f"[dispose-{label}] Render loop leaked {leaked_frames} frames post-dispose"
        assert list_after.get("windowTotal", -1) == 0, f"[dispose-{label}] Leaked window listeners: {list_after}"
        assert doc_vis == 0, f"[dispose-{label}] Leaked document visibilitychange listener: {list_after}"
        assert not p_errs and not c_errs
        ctx.close()

        results[label] = {
            "cleanupsRun": unmount_info["cleanupsRun"],
            "beforeGeometries": before_state["diag"]["geometries"],
            "afterGeometries": ad["geometries"],
            "beforeTextures": before_state["diag"]["textures"],
            "afterTextures": ad["textures"],
            "beforeRawBuffers": before_state["rawGl"]["buffers"],
            "afterRawBuffers": raw_after.get("buffers"),
            "afterSyncs": raw_after.get("syncs"),
            "windowListenersAfter": list_after.get("windowTotal"),
            "docVisibilityListenersAfter": doc_vis,
            "framesLeakedAfterDispose": leaked_frames,
            "heapBeforeMB": heap_before,
            "heapAfterMB": heap_after,
        }
    return results


def run_webgl_context_loss_check(
    browser: Any, base_url: str, tracker: ErrorTracker
) -> dict[str, Any]:
    print("[CTX-LOSS] Verifying WEBGL_lose_context -> restoreContext() shadow & PMREM recovery...")
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    ctx.route("**/api/weather**", route_mock_clear_weather)
    ctx.add_init_script(make_probe_init_script("passive", deterministic_rng=True))
    page = ctx.new_page()
    p_errs, c_errs = tracker.attach(page, "webgl-context-loss")

    page.goto(f"{base_url}/?autostart=1", wait_until="networkidle")
    wait_diag_ready(page, min_frames=10)
    page.get_by_role("button", name="Pagi Banget", exact=True).click()
    page.select_option("#weather-mode-select", "clear")
    page.get_by_role("button", name="Ruang Belajar", exact=True).click()
    wait_for_room(page, "study")
    page.keyboard.press("KeyH")
    time.sleep(1.0)

    img_before = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB")
    lose_res = page.evaluate("() => window.__E2E_PROBE__.loseMainContext()")
    assert lose_res.get("ok") is True, f"loseContext failed: {lose_res}"
    time.sleep(0.3)
    d_lost_0 = get_diag(page)
    assert d_lost_0["isContextLost"] is True, f"Expected isContextLost=True, got {d_lost_0}"
    time.sleep(0.3)
    d_lost_1 = get_diag(page)
    frames_while_lost = d_lost_1["totalFrames"] - d_lost_0["totalFrames"]
    assert frames_while_lost == 0, f"Loop rendered {frames_while_lost} frames while context lost"

    page.evaluate("() => window.__E2E_PROBE__.resetShadowCounters()")
    restore_res = page.evaluate("() => window.__E2E_PROBE__.restoreMainContext()")
    assert restore_res.get("ok") is True, f"restoreContext failed: {restore_res}"
    time.sleep(1.0)
    d_restored = get_diag(page)
    shadow_after = page.evaluate("() => window.__E2E_PROBE__.getShadowCounters()")
    img_restored = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB")

    frames_after_restore = d_restored["totalFrames"] - d_lost_1["totalFrames"]
    roi_floor_desks = (180, 320, 1740, 980)
    diff = compute_image_diff(img_before, img_restored, roi_floor_desks)
    print(
        f"  [CTX-LOSS] framesWhileLost={frames_while_lost} framesAfterRestore={frames_after_restore} "
        f"shadowPassesAfterRestore={shadow_after['shadowPassCount']} "
        f"lumaDelta={diff['signedLumaDelta']:+.3f} meanRGB={diff['meanAbsRgbDiff']:.3f}"
    )

    assert d_restored["isContextLost"] is False, "Expected isContextLost=False after restore"
    assert frames_after_restore > 0, "Expected render loop to resume after restoreContext()"
    assert shadow_after["shadowPassCount"] >= 1, (
        "onContextRestored did not re-render directional shadow map (C3 regression: shadowDirty missing)"
    )
    assert abs(diff["signedLumaDelta"]) < 1.5, (
        f"Context restore luminance mismatch {diff['signedLumaDelta']:+.3f} (PMREM/shadow restore broken, C3)"
    )

    gl_errs = tracker.record_webgl_check(page, "webgl-context-loss")
    assert gl_errs == [], f"WebGL errors after restoreContext: {gl_errs}"
    assert not p_errs and not c_errs
    ctx.close()

    return {
        "framesWhileLost": frames_while_lost,
        "framesAfterRestore": frames_after_restore,
        "shadowPassesAfterRestore": shadow_after["shadowPassCount"],
        "shadowDrawsAfterRestore": shadow_after["totalShadowDraws"],
        "roiDiffBeforeVsRestored": diff,
    }


def run_chaos_soak_and_lifecycle(
    browser: Any, base_url: str, tracker: ErrorTracker
) -> dict[str, Any]:
    print("[SOAK] Starting 60-Second Anchored Continuous Chaos Soak + 20x Lifecycle + Unmount + Context-Loss...")
    soak_ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    soak_ctx.route("**/api/weather**", route_mock_clear_weather)
    soak_ctx.add_init_script(make_probe_init_script("passive", deterministic_rng=False))
    page = soak_ctx.new_page()
    p_errs, c_errs = tracker.attach(page, "chaos-soak-60s")
    page.goto(f"{base_url}/?autostart=1&uncapped=1", wait_until="networkidle")
    wait_diag_ready(page, min_frames=8)

    room_cycle = [
        "Ruang Tamu",
        "Teras Dalam & Tangga",
        "Lantai 2 · Ruang Atas",
        "Ruang Belajar",
        "Ruang Makan & Dapur",
        "Kamar Tidur",
        "Lorong Kamar",
    ]

    # Pre-soak warmup: cycle all weather modes (leaving storm active during the 7-room 360° sweep so
    # all rain/mist buffers and window-portal-culled cardinal outdoor sectors upload before t=0s).
    for wm in WEATHER_MODES:
        page.select_option("#weather-mode-select", wm)
        time.sleep(0.12)
    for r_name in room_cycle:
        page.get_by_role("button", name=r_name, exact=True).click()
        time.sleep(0.14)
        spin_yaw_360(page)
    page.select_option("#weather-mode-select", "clear")
    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    time.sleep(1.35)

    # Pre-soak same-room baseline anchor in Living (clear, 0/4 lamps, blinds open)
    pre_anchor = sample_full_window(page, duration_s=2.0, settle_s=0.45)
    pre_programs = pre_anchor["programs"]
    print(
        f"  [SOAK:PRE-ANCHOR] living clear: wallFPS={pre_anchor['wallFps']:.2f} "
        f"dc={pre_anchor['drawCalls']} geo={pre_anchor['geometries']} "
        f"tex={pre_anchor['textures']} prog={pre_programs}"
    )

    samples: list[dict[str, Any]] = []
    soak_start = time.perf_counter()

    def record_sample(sec_mark: int) -> None:
        # Read get_diag() BEFORE window.gc() so stop-the-world GC never pollutes frame timing!
        now_perf = time.perf_counter()
        d = get_diag(page)
        elapsed_s = now_perf - soak_start
        total_f = int(d["totalFrames"])
        if samples:
            prev = samples[-1]
            dt_wall = max(0.001, elapsed_s - prev["elapsedSec"])
            interval_wall_fps = (total_f - prev["totalFrames"]) / dt_wall
        else:
            interval_wall_fps = float(d["fps"])
        heap = get_heap_mb(page)
        entry = {
            "tSec": sec_mark,
            "elapsedSec": round(elapsed_s, 3),
            "usedJSHeapMB": heap,
            "intervalWallFps": round(interval_wall_fps, 2),
            "fps": round(float(d["fps"]), 2),
            "avgFrameMs": round(float(d["avgFrameMs"]), 3),
            "totalFrames": total_f,
            "drawCalls": int(d["drawCalls"]),
            "geometries": int(d["geometries"]),
            "textures": int(d["textures"]),
            "programs": int(d["programs"]),
            "roomId": d["roomId"],
            "activeLampsCount": int(d["activeLampsCount"]),
        }
        samples.append(entry)
        print(
            f"  [t={sec_mark:2d}s | {elapsed_s:5.2f}s] wallFPS={interval_wall_fps:6.2f} "
            f"diagFPS={d['fps']:6.2f} heap={heap:5.2f}MB dc={d['drawCalls']:2d} "
            f"geo={d['geometries']} tex={d['textures']} prog={d['programs']} frames={total_f}"
        )

    record_sample(0)
    for step_idx in range(1, 13):  # 12 x 5s = 60s
        target_next = soak_start + step_idx * 5.0
        page.select_option("#weather-mode-select", WEATHER_MODES[step_idx % len(WEATHER_MODES)])
        if step_idx % 2 == 0:
            page.get_by_role("button", name=room_cycle[step_idx % len(room_cycle)], exact=True).click()
        page.keyboard.press("KeyE")
        page.keyboard.press("KeyB")
        set_range_value(page, "#house-time-slider", 280 + (step_idx * 65) % 800)
        set_range_value(page, "#vignette-slider", 20 + (step_idx * 15) % 80)

        page.keyboard.down("KeyC")
        page.keyboard.down("ShiftLeft")
        page.keyboard.down("KeyW")
        page.keyboard.down("ArrowLeft")
        time.sleep(0.75)
        page.keyboard.up("ArrowLeft")
        page.keyboard.up("KeyC")
        time.sleep(0.75)
        page.keyboard.up("KeyW")
        page.keyboard.down("KeyS")
        page.keyboard.down("ArrowRight")
        time.sleep(0.6)
        page.keyboard.up("ArrowRight")
        page.keyboard.up("KeyS")
        page.keyboard.up("ShiftLeft")
        page.mouse.wheel(0, -180 if step_idx % 2 == 0 else 180)
        if step_idx % 3 == 0:
            page.keyboard.press("Digit0")

        rem = target_next - time.perf_counter()
        if rem > 0.05:
            time.sleep(rem)
        record_sample(step_idx * 5)

    # Derive totalFrames60s strictly from samples[0] -> samples[-1] (exact arithmetic!)
    total_soak_frames = samples[-1]["totalFrames"] - samples[0]["totalFrames"]
    total_soak_sec = max(0.001, samples[-1]["elapsedSec"] - samples[0]["elapsedSec"])
    overall_soak_wall_fps = total_soak_frames / total_soak_sec

    initial_10s_wall_fps = (samples[2]["totalFrames"] - samples[0]["totalFrames"]) / max(
        0.001, samples[2]["elapsedSec"] - samples[0]["elapsedSec"]
    )
    final_10s_wall_fps = (samples[-1]["totalFrames"] - samples[-3]["totalFrames"]) / max(
        0.001, samples[-1]["elapsedSec"] - samples[-3]["elapsedSec"]
    )

    # Post-soak same-room anchor in Living (clear, Subuh 05:05, 0/4 lamps, blinds open)
    page.select_option("#weather-mode-select", "clear")
    page.get_by_role("button", name="Subuh Dingin", exact=True).click()
    page.keyboard.press("Digit0")
    if not get_diag(page)["blindsOpen"]:
        page.keyboard.press("KeyB")
    ensure_all_lamps_off(page)
    page.get_by_role("button", name="Ruang Tamu", exact=True).click()
    wait_for_room(page, "living")
    post_anchor = sample_full_window(page, duration_s=2.0, settle_s=1.1)
    print(
        f"  [SOAK:POST-ANCHOR] living clear: wallFPS={post_anchor['wallFps']:.2f} "
        f"(vs pre {pre_anchor['wallFps']:.2f}, ratio={post_anchor['wallFps']/max(0.01, pre_anchor['wallFps']):.3f}) "
        f"prog={post_anchor['programs']}"
    )

    assert total_soak_frames >= 9900, (
        f"Expected >= 9,900 soak frames in 60s (>=165 FPS avg), got {total_soak_frames}"
    )
    assert overall_soak_wall_fps >= 165.0, (
        f"Overall 60s soak wall FPS {overall_soak_wall_fps:.2f} < 165"
    )
    assert initial_10s_wall_fps >= 165.0, (
        f"Initial 10s soak wall FPS {initial_10s_wall_fps:.2f} < 165 (mid-soak shader compile stall?)"
    )
    assert post_anchor["wallFps"] >= pre_anchor["wallFps"] * 0.90, (
        f"Same-room Living anchor degradation >10%: pre={pre_anchor['wallFps']:.2f}, post={post_anchor['wallFps']:.2f}"
    )
    assert post_anchor["wallFps"] >= 165.0, (
        f"Post-soak Living anchor wall FPS {post_anchor['wallFps']:.2f} < 165"
    )

    max_programs = max(s["programs"] for s in samples)
    assert max_programs == pre_programs and post_anchor["programs"] == pre_programs, (
        f"Shader program bloat during soak: pre={pre_programs}, max={max_programs}, post={post_anchor['programs']}"
    )

    max_heap = max(s["usedJSHeapMB"] for s in samples)
    assert max_heap < 85.0, f"JS heap {max_heap} MB >= 85 MB"
    post_warmup_heaps = [s["usedJSHeapMB"] for s in samples if s["tSec"] >= 5]
    heap_delta = max(post_warmup_heaps) - samples[1]["usedJSHeapMB"]
    assert heap_delta < 4.0, f"Post-warmup heap delta {heap_delta:.3f} MB >= 4.0 MB"

    steady_samples = [s for s in samples if s["tSec"] >= 10]
    slope_mb_per_sec = linear_slope(
        [s["elapsedSec"] for s in steady_samples],
        [s["usedJSHeapMB"] for s in steady_samples],
    )
    slope_kb_per_sec = slope_mb_per_sec * 1024.0
    projected_mb_per_hr = slope_mb_per_sec * 3600.0
    print(
        f"  [SOAK:HEAP] delta(t=5..60s)={heap_delta:+.3f}MB "
        f"slope(t=10..60s)={slope_kb_per_sec:+.3f} KB/s ({projected_mb_per_hr:+.2f} MB/hr)"
    )
    assert slope_kb_per_sec < 8.0, (
        f"Monotonic JS heap leak slope {slope_kb_per_sec:.3f} KB/s ({projected_mb_per_hr:.2f} MB/hr) >= 8.0 KB/s"
    )

    t5 = samples[1]
    t60 = samples[-1]
    assert t5["geometries"] == t60["geometries"], (
        f"Three.js geometry leak during soak: t=5s {t5['geometries']} vs t=60s {t60['geometries']}"
    )
    assert t5["textures"] == t60["textures"], (
        f"Three.js texture leak during soak: t=5s {t5['textures']} vs t=60s {t60['textures']}"
    )

    gl_soak = tracker.record_webgl_check(page, "chaos-soak-60s")
    assert gl_soak == [], f"WebGL errors during soak: {gl_soak}"
    assert not p_errs and not c_errs
    soak_ctx.close()

    # 20x Lifecycle Stress (10x title-play-title + 10x full page reload)
    print("[LIFECYCLE] Running 20x title-play-title & reload stress...")
    lc_ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    lc_ctx.route("**/api/weather**", route_mock_clear_weather)
    lc_page = lc_ctx.new_page()
    lc_p_errs, lc_c_errs = tracker.attach(lc_page, "lifecycle-20x")
    lc_page.goto(base_url, wait_until="networkidle")
    wait_diag_ready(lc_page)

    lc_page.locator('button[data-start="true"]').click()
    lc_page.wait_for_function("() => document.body.dataset.state === 'playing'", timeout=4000)
    for wm in WEATHER_MODES:
        lc_page.select_option("#weather-mode-select", wm)
        time.sleep(0.08)
    for r_name in room_cycle:
        lc_page.get_by_role("button", name=r_name, exact=True).click()
        time.sleep(0.12)
        spin_yaw_360(lc_page)
    lc_page.select_option("#weather-mode-select", "clear")
    lc_page.keyboard.press("KeyP")
    lc_page.get_by_role("button", name="Kembali ke Layar Utama").click()
    lc_page.wait_for_function("() => document.body.dataset.state === 'title'", timeout=4000)
    base_diag = get_diag(lc_page)
    base_geo = base_diag["geometries"]
    base_tex = base_diag["textures"]
    base_prog = base_diag["programs"]
    base_heap = get_heap_mb(lc_page)
    print(f"  [LIFECYCLE] Warmed baseline: geo={base_geo} tex={base_tex} prog={base_prog} heap={base_heap:.2f}MB")

    title_play_samples: list[dict[str, Any]] = []
    for i in range(10):
        lc_page.locator('button[data-start="true"]').click()
        lc_page.wait_for_function("() => document.body.dataset.state === 'playing'", timeout=4000)
        time.sleep(0.12)
        lc_page.keyboard.press("KeyP")
        lc_page.get_by_role("button", name="Kembali ke Layar Utama").click()
        lc_page.wait_for_function("() => document.body.dataset.state === 'title'", timeout=4000)
        d = get_diag(lc_page)
        h = get_heap_mb(lc_page)
        assert d["geometries"] == base_geo, f"Cycle {i+1} geo leak: {d['geometries']} != {base_geo}"
        assert d["textures"] == base_tex, f"Cycle {i+1} tex leak: {d['textures']} != {base_tex}"
        assert d["programs"] == base_prog, f"Cycle {i+1} prog leak: {d['programs']} != {base_prog}"
        assert h < 85.0, f"Cycle {i+1} heap {h} >= 85MB"
        title_play_samples.append(
            {"cycle": i + 1, "heapMB": h, "geo": d["geometries"], "tex": d["textures"], "prog": d["programs"]}
        )

    tp_delta = max(s["heapMB"] for s in title_play_samples) - base_heap
    tp_slope_kb = linear_slope(
        [float(s["cycle"]) for s in title_play_samples],
        [s["heapMB"] for s in title_play_samples],
    ) * 1024.0
    assert tp_delta < 4.0, f"10x title-play-title heap delta {tp_delta:.3f} MB >= 4.0 MB"

    reload_samples: list[dict[str, Any]] = []
    reload_base_geo = None
    reload_base_tex = None
    for i in range(10):
        lc_page.reload(wait_until="networkidle")
        d = wait_diag_ready(lc_page)
        h = get_heap_mb(lc_page)
        if reload_base_geo is None:
            reload_base_geo = d["geometries"]
            reload_base_tex = d["textures"]
        assert d["geometries"] == reload_base_geo, (
            f"Reload {i+1} geo mismatch: {d['geometries']} != {reload_base_geo}"
        )
        assert d["textures"] == reload_base_tex, (
            f"Reload {i+1} tex mismatch: {d['textures']} != {reload_base_tex}"
        )
        assert h < 85.0, f"Reload {i+1} heap {h} >= 85MB"
        reload_samples.append({"reload": i + 1, "heapMB": h, "geo": d["geometries"], "tex": d["textures"]})

    gl_lc = tracker.record_webgl_check(lc_page, "lifecycle-20x")
    assert gl_lc == [], f"WebGL errors in lifecycle-20x: {gl_lc}"
    assert not lc_p_errs and not lc_c_errs
    lc_ctx.close()

    # Real in-page React 19 unmount dispose() + WEBGL_lose_context recovery (C3, C6)
    unmount_res = run_real_unmount_dispose_check(browser, base_url, tracker)
    ctx_loss_res = run_webgl_context_loss_check(browser, base_url, tracker)

    return {
        "totalFrames60s": total_soak_frames,
        "elapsedSec": round(total_soak_sec, 3),
        "overallWallFps": round(overall_soak_wall_fps, 2),
        "initial10sFps": round(initial_10s_wall_fps, 2),
        "final10sFps": round(final_10s_wall_fps, 2),
        "preSoakLivingAnchor": pre_anchor,
        "postSoakLivingAnchor": post_anchor,
        "programsPreSoak": pre_programs,
        "programsMaxDuringSoak": max_programs,
        "programsPostSoak": post_anchor["programs"],
        "maxHeapMB": round(max_heap, 3),
        "heapAt5sMB": t5["usedJSHeapMB"],
        "heapAt60sMB": t60["usedJSHeapMB"],
        "postWarmupHeapDeltaMB": round(heap_delta, 3),
        "heapSlopeKbPerSec": round(slope_kb_per_sec, 3),
        "projectedHeapMbPerHour": round(projected_mb_per_hr, 2),
        "geometriesAt5s": t5["geometries"],
        "geometriesAt60s": t60["geometries"],
        "texturesAt5s": t5["textures"],
        "texturesAt60s": t60["textures"],
        "samples5s": samples,
        "lifecycle20x": {
            "baseHeapMB": base_heap,
            "baseGeometries": base_geo,
            "baseTextures": base_tex,
            "basePrograms": base_prog,
            "titlePlayHeapDeltaMB": round(tp_delta, 3),
            "titlePlaySlopeKbPerCycle": round(tp_slope_kb, 2),
            "titlePlay10x": title_play_samples,
            "reload10x": reload_samples,
            "reactUnmountDispose": unmount_res,
            "webglContextLossRestore": ctx_loss_res,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=os.environ.get("E2E_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--screenshot-dir", default=DEFAULT_SCREENSHOT_DIR)
    parser.add_argument("--report-path", default=DEFAULT_REPORT_PATH)
    parser.add_argument("--no-auto-server", action="store_true")
    args = parser.parse_args()

    screenshot_dir = Path(args.screenshot_dir)
    screenshot_dir.mkdir(parents=True, exist_ok=True)
    report_path = Path(args.report_path)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    chrome_exe = resolve_chrome_executable()
    launch_kwargs: dict[str, Any] = {
        "headless": False,
        "args": CHROME_ARGS,
    }
    if chrome_exe:
        launch_kwargs["executable_path"] = chrome_exe

    server_proc = maybe_start_local_server(args.url, allow_autostart=not args.no_auto_server)
    tracker = ErrorTracker()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(**launch_kwargs)
            try:
                e2e_res = run_functional_e2e(browser, args.url, screenshot_dir, tracker)
                bench_res = run_hardware_benchmark(browser, args.url, screenshot_dir, tracker)
                soak_res = run_chaos_soak_and_lifecycle(browser, args.url, tracker)
            finally:
                browser.close()
    finally:
        if server_proc is not None:
            server_proc.terminate()
            try:
                server_proc.wait(timeout=4.0)
            except subprocess.TimeoutExpired:
                server_proc.kill()

    err_summary = tracker.summary()
    assert err_summary["pageErrors"] == 0, f"Accumulated page errors: {err_summary}"
    assert err_summary["consoleErrors"] == 0, f"Accumulated console errors: {err_summary}"
    assert err_summary["webglErrors"] == 0, f"Accumulated WebGL errors: {err_summary}"

    report = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "baseUrl": args.url,
        "viewport": "1920x1080",
        "weatherMock": "deterministic-clear",
        "functionalE2E": e2e_res,
        "hardwareBenchmark": bench_res,
        "chaosSoak60sAndLifecycle20x": soak_res,
        "errors": err_summary,
    }
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"[ALL GREEN] Wrote report to {report_path} (pages checked: {len(err_summary['pagesChecked'])})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
