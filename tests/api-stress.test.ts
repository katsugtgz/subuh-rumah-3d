import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

interface RingLog {
  push: (chunk: Buffer | string) => void;
  tail: () => string;
}

function createRingLog(maxLines = 120): RingLog {
  const lines: string[] = [];
  let partial = '';
  return {
    push(chunk) {
      partial += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const parts = partial.split(/\r?\n/);
      partial = parts.pop() ?? '';
      for (const line of parts) {
        if (!line) continue;
        lines.push(line);
        if (lines.length > maxLines) lines.shift();
      }
    },
    tail() {
      const all = partial ? [...lines, partial] : lines;
      return all.join('\n');
    },
  };
}

function normalizeCoordKey(lat: number, lon: number): string {
  const norm = (v: number): string => {
    const rounded = Number(v.toFixed(2));
    return (Object.is(rounded, -0) || rounded === 0 ? 0 : rounded).toFixed(2);
  };
  return `${norm(lat)},${norm(lon)}`;
}

interface MockOpenMeteo {
  url: string;
  getTotalHits: () => number;
  getCoordHits: (lat: number, lon: number) => number;
  setDelayMs: (ms: number) => void;
  resetCounts: () => void;
  close: () => Promise<void>;
}

async function startMockOpenMeteoServer(): Promise<MockOpenMeteo> {
  let totalHits = 0;
  let delayMs = 0;
  const hitsByCoord = new Map<string, number>();

  const srv = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const lat = Number(reqUrl.searchParams.get('latitude') ?? 0);
    const lon = Number(reqUrl.searchParams.get('longitude') ?? 0);
    const key = Number.isFinite(lat) && Number.isFinite(lon) ? normalizeCoordKey(lat, lon) : 'invalid';

    totalHits += 1;
    hitsByCoord.set(key, (hitsByCoord.get(key) ?? 0) + 1);

    const payload = JSON.stringify({
      latitude: lat,
      longitude: lon,
      current: {
        temperature_2m: Number((24.0 + ((Math.abs(lat) + Math.abs(lon)) % 5) * 0.25).toFixed(2)),
        relative_humidity_2m: 72,
        precipitation: 0,
        cloud_cover: 20,
        weather_code: 1,
        wind_speed_10m: 7.5,
      },
    });

    const send = () => {
      if (res.writableEnded) return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(payload);
    };

    if (delayMs > 0) {
      setTimeout(send, delayMs);
    } else {
      send();
    }
  });

  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = srv.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock Open-Meteo HTTP server');
  }

  return {
    url: `http://127.0.0.1:${addr.port}/v1/forecast`,
    getTotalHits: () => totalHits,
    getCoordHits: (lat: number, lon: number) => hitsByCoord.get(normalizeCoordKey(lat, lon)) ?? 0,
    setDelayMs: (ms: number) => {
      delayMs = ms;
    },
    resetCounts: () => {
      totalHits = 0;
      hitsByCoord.clear();
    },
    close: () =>
      new Promise<void>((resolve) => {
        srv.close(() => resolve());
      }),
  };
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(
  baseUrl: string,
  proc: ChildProcess,
  stdoutLog: RingLog,
  stderrLog: RingLog,
  timeoutMs = 15000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(
        `Server exited early with code ${proc.exitCode}\nstdout:\n${stdoutLog.tail()}\nstderr:\n${stderrLog.tail()}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(
    `Server at ${baseUrl} did not become healthy within ${timeoutMs}ms\nstdout:\n${stdoutLog.tail()}\nstderr:\n${stderrLog.tail()}`,
  );
}

function getProcessMemoryMB(pid: number): number | null {
  if (process.platform === 'win32') {
    try {
      const csv = execFileSync(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', timeout: 5000 },
      ).trim();
      const cols = csv.match(/"([^"]*)"/g);
      if (cols && cols.length >= 5) {
        const digits = cols[4].replace(/[^\d]/g, '');
        const kb = Number(digits);
        if (digits.length > 0 && Number.isFinite(kb) && kb > 0) {
          return kb / 1024;
        }
      }
    } catch {
      // Fall through to PowerShell query
    }
    try {
      const out = execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`],
        { encoding: 'utf8', timeout: 8000 },
      ).trim();
      const bytes = Number(out);
      return Number.isFinite(bytes) && bytes > 0 ? bytes / (1024 * 1024) : null;
    } catch {
      return null;
    }
  }

  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    const kb = Number(out);
    return Number.isFinite(kb) && kb > 0 ? kb / 1024 : null;
  } catch {
    return null;
  }
}

describe('Server hardening & API stress suite', () => {
  let mockMeteo: MockOpenMeteo | null = null;
  let serverProc: ChildProcess | null = null;
  const stdoutLog = createRingLog(120);
  const stderrLog = createRingLog(120);
  let baseUrl = '';
  let port = 3124;

  before(async () => {
    mockMeteo = await startMockOpenMeteoServer();
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      GEMINI_API_KEY: '',
      OPEN_METEO_BASE_URL: mockMeteo.url,
    };

    serverProc = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Always drain child stdout/stderr into bounded ring buffers to prevent >64KB pipe deadlocks
    serverProc.stdout?.on('data', (chunk) => stdoutLog.push(chunk));
    serverProc.stderr?.on('data', (chunk) => stderrLog.push(chunk));

    await waitForHealth(baseUrl, serverProc, stdoutLog, stderrLog);
  });

  after(async () => {
    if (serverProc) {
      const proc = serverProc;
      serverProc = null;
      if (proc.exitCode === null && !proc.killed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              proc.kill('SIGKILL');
            } catch {
              // ignore
            }
            resolve();
          }, 3000);
          proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          proc.kill('SIGTERM');
        });
      }
    }
    if (mockMeteo) {
      await mockMeteo.close();
      mockMeteo = null;
    }
  });

  it('GET /api/health returns ok with X-Content-Type-Options: nosniff and omits X-Powered-By', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null, 'X-Powered-By header must be disabled');
    const body = (await res.json()) as { status: string; genieConfigured: boolean };
    assert.equal(body.status, 'ok');
    assert.equal(body.genieConfigured, false);
  });

  it('Production /assets serves immutable headers + 404 on miss, index.html is no-cache, and /api/unknown returns 404 JSON', async () => {
    const assetsDir = path.join(process.cwd(), 'dist', 'assets');
    assert.ok(fs.existsSync(assetsDir), 'dist/assets directory must exist after build');
    const files = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js') || f.endsWith('.css'));
    assert.ok(files.length > 0, 'Expected at least one built asset under dist/assets');

    const assetRes = await fetch(`${baseUrl}/assets/${files[0]}`);
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    const assetBuf = await assetRes.arrayBuffer();
    assert.ok(assetBuf.byteLength > 0);

    // Missing /assets/* must return 404 (fallthrough: false), never SPA index.html 200
    const missingAssetRes = await fetch(`${baseUrl}/assets/__nonexistent_bundle_xyz__.js`);
    assert.equal(missingAssetRes.status, 404);
    assert.equal(missingAssetRes.headers.get('x-content-type-options'), 'nosniff');
    await missingAssetRes.arrayBuffer();

    // SPA index.html must disable stale immutable caching
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    const htmlCacheControl = htmlRes.headers.get('cache-control') ?? '';
    assert.ok(
      htmlCacheControl.toLowerCase().includes('no-cache'),
      `Expected Cache-Control containing no-cache on /, got "${htmlCacheControl}"`,
    );
    await htmlRes.text();

    // Unknown /api/* route must return structured 404 JSON
    const unknownApiRes = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(unknownApiRes.status, 404);
    assert.equal(unknownApiRes.headers.get('x-content-type-options'), 'nosniff');
    const ct = unknownApiRes.headers.get('content-type') ?? '';
    assert.ok(ct.includes('application/json'), `Expected JSON 404 for /api/unknown, got "${ct}"`);
    const unknownBody = (await unknownApiRes.json()) as { error?: unknown };
    assert.equal(typeof unknownBody.error, 'string');
    assert.ok((unknownBody.error as string).length > 0);
  });

  it('GET /api/weather proves isFallback=false, inFlight coalescing, -0.00 normalization, and true LRU eviction at 128 entries', async () => {
    assert.ok(mockMeteo, 'Mock Open-Meteo server must be active');
    mockMeteo.resetCounts();

    // 1. inFlight coalescing: 12 simultaneous misses for the exact same uncached coord -> 1 upstream call
    mockMeteo.setDelayMs(75);
    const coalesceResults = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        fetch(`${baseUrl}/api/weather?lat=10.00&lon=20.00&city=Coalesce_${idx}`).then(async (r) => {
          assert.equal(r.status, 200);
          return (await r.json()) as Record<string, unknown>;
        }),
      ),
    );
    mockMeteo.setDelayMs(0);

    for (const data of coalesceResults) {
      assert.equal(data.isFallback, false, 'Expected live mocked response (isFallback === false)');
    }
    assert.equal(
      mockMeteo.getCoordHits(10.0, 20.0),
      1,
      `Expected 1 coalesced upstream call for (10.00, 20.00), got ${mockMeteo.getCoordHits(10.0, 20.0)}`,
    );

    // 2. -0.00 === 0.00 coordinate normalization
    const negZeroRes = await fetch(`${baseUrl}/api/weather?lat=-0.001&lon=-0.001&city=NegZero`);
    assert.equal(negZeroRes.status, 200);
    assert.equal(((await negZeroRes.json()) as Record<string, unknown>).isFallback, false);

    const posZeroRes = await fetch(`${baseUrl}/api/weather?lat=0.001&lon=0.001&city=PosZero`);
    assert.equal(posZeroRes.status, 200);
    assert.equal(((await posZeroRes.json()) as Record<string, unknown>).isFallback, false);
    assert.equal(
      mockMeteo.getCoordHits(0, 0),
      1,
      `Expected -0.00 and 0.00 to share 1 cache entry, got ${mockMeteo.getCoordHits(0, 0)} upstream hits`,
    );

    // 3. Fill all 128 LRU slots with distinct coordinates c[0]..c[127]
    const coordFor = (i: number) => ({
      lat: (20.0 + i * 0.1).toFixed(2),
      lon: '30.00',
    });

    const hitsBeforeFill = mockMeteo.getTotalHits();
    for (let i = 0; i < 128; i++) {
      const { lat, lon } = coordFor(i);
      const res = await fetch(`${baseUrl}/api/weather?lat=${lat}&lon=${lon}&city=Lru${i}`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.isFallback, false);
    }
    assert.equal(
      mockMeteo.getTotalHits() - hitsBeforeFill,
      128,
      'Expected exactly 128 upstream misses to fill MAX_WEATHER_CACHE=128',
    );

    // 4. Promote c[0] to MRU via cache hit (and confirm safeCity alias on c[127] does not bypass cache)
    const c0 = coordFor(0);
    const promoteRes = await fetch(`${baseUrl}/api/weather?lat=${c0.lat}&lon=${c0.lon}&city=Lru0Again`);
    assert.equal(promoteRes.status, 200);
    assert.equal(((await promoteRes.json()) as Record<string, unknown>).isFallback, false);

    const c127 = coordFor(127);
    const aliasRes = await fetch(`${baseUrl}/api/weather?lat=${c127.lat}&lon=${c127.lon}&city=DifferentCityLabel`);
    assert.equal(aliasRes.status, 200);
    const aliasBody = (await aliasRes.json()) as Record<string, unknown>;
    assert.equal(aliasBody.isFallback, false);
    assert.equal(
      mockMeteo.getTotalHits() - hitsBeforeFill,
      128,
      'Cache hit promotion and alternate city label must not trigger upstream misses',
    );

    // 5. Insert 129th entry c[128] -> under true LRU, c[1] is evicted while promoted c[0] stays cached
    const c128 = coordFor(128);
    const insert129Res = await fetch(`${baseUrl}/api/weather?lat=${c128.lat}&lon=${c128.lon}&city=Lru128`);
    assert.equal(insert129Res.status, 200);
    assert.equal(((await insert129Res.json()) as Record<string, unknown>).isFallback, false);
    assert.equal(mockMeteo.getTotalHits() - hitsBeforeFill, 129);

    const checkC0Res = await fetch(`${baseUrl}/api/weather?lat=${c0.lat}&lon=${c0.lon}&city=Lru0Check`);
    assert.equal(checkC0Res.status, 200);
    assert.equal(((await checkC0Res.json()) as Record<string, unknown>).isFallback, false);
    assert.equal(
      mockMeteo.getTotalHits() - hitsBeforeFill,
      129,
      'Promoted c[0] must remain cached under true LRU (was evicted — FIFO regression!)',
    );

    const c1 = coordFor(1);
    const checkC1Res = await fetch(`${baseUrl}/api/weather?lat=${c1.lat}&lon=${c1.lon}&city=Lru1Check`);
    assert.equal(checkC1Res.status, 200);
    assert.equal(((await checkC1Res.json()) as Record<string, unknown>).isFallback, false);
    assert.equal(
      mockMeteo.getTotalHits() - hitsBeforeFill,
      130,
      'Untouched oldest c[1] must be evicted once cache exceeds MAX_WEATHER_CACHE=128',
    );
  });

  it('POST /api/genie/session enforces 403 missing key, 400 malformed JSON, 413 >256KB body without stack dumps, and 429 rate limiting', async () => {
    // 1. Missing paid key -> 403
    const missingKeyRes = await fetch(`${baseUrl}/api/genie/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(missingKeyRes.status, 403);
    assert.equal(missingKeyRes.headers.get('x-content-type-options'), 'nosniff');
    const missingKeyBody = (await missingKeyRes.json()) as {
      error?: string;
      code?: string;
      details?: unknown;
    };
    assert.equal(missingKeyBody.code, 'MISSING_PAID_KEY');
    assert.ok(missingKeyBody.error);
    assert.equal(missingKeyBody.details, undefined, 'Must not expose raw details in production');

    // 2. Malformed JSON -> 400 without stack trace
    const badJsonRes = await fetch(`${baseUrl}/api/genie/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken": [1, 2,',
    });
    assert.equal(badJsonRes.status, 400);
    assert.equal(badJsonRes.headers.get('x-content-type-options'), 'nosniff');
    const badJsonText = await badJsonRes.text();
    assert.ok(!badJsonText.includes('SyntaxError'), 'Must not leak SyntaxError stack');
    assert.ok(!badJsonText.includes('node_modules'), 'Must not leak stack path');
    const badJson = JSON.parse(badJsonText) as { error?: string };
    assert.equal(badJson.error, 'JSON tidak valid.');

    // 3. Payload > 256KB -> 413 without stack trace
    const oversizedPayload = JSON.stringify({ pad: 'x'.repeat(280 * 1024) });
    const tooLargeRes = await fetch(`${baseUrl}/api/genie/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    assert.equal(tooLargeRes.status, 413);
    assert.equal(tooLargeRes.headers.get('x-content-type-options'), 'nosniff');
    const tooLargeText = await tooLargeRes.text();
    assert.ok(!tooLargeText.includes('PayloadTooLargeError'), 'Must not leak error stack');
    assert.ok(!tooLargeText.includes('node_modules'), 'Must not leak stack path');
    const tooLargeJson = JSON.parse(tooLargeText) as { error?: string };
    assert.equal(tooLargeJson.error, 'Payload terlalu besar.');

    // 4. Sliding-window rate limit (10 req / 60s) -> must return 429 JSON cleanly
    let nonRateLimitedCount = 1; // Counts the initial 403 valid request above
    let saw429 = false;
    for (let i = 0; i < 12; i++) {
      const rlRes = await fetch(`${baseUrl}/api/genie/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(rlRes.headers.get('x-content-type-options'), 'nosniff');
      const text = await rlRes.text();
      assert.ok(!text.includes('node_modules'), 'Must not leak stack path on rate limit');
      const body = JSON.parse(text) as { error?: string };
      assert.equal(typeof body.error, 'string');
      assert.ok((body.error as string).length > 0);
      if (rlRes.status === 429) {
        saw429 = true;
        break;
      }
      assert.equal(rlRes.status, 403, `Expected 403 before 429 limit, got ${rlRes.status}`);
      nonRateLimitedCount += 1;
    }
    assert.equal(saw429, true, 'Expected POST /api/genie/session to return HTTP 429 after 10 req/60s');
    assert.ok(
      nonRateLimitedCount <= 10,
      `Rate limiter allowed ${nonRateLimitedCount} valid requests before 429 (expected <= 10)`,
    );
  });

  it('GET /api/weather handles 540+ concurrent fuzzed & 260 unique lat/lon requests with p95 < 200ms and bounded heap (delta < 35MB)', async () => {
    assert.ok(serverProc?.pid, 'Server PID must be available');
    assert.ok(mockMeteo, 'Mock Open-Meteo server must be active');
    mockMeteo.setDelayMs(0);

    const memBeforeMB = getProcessMemoryMB(serverProc.pid);
    assert.notEqual(
      memBeforeMB,
      null,
      `Failed to sample server process memory before stress test (pid=${serverProc.pid})`,
    );

    const invalidCoords = [
      'lat=&lon=',
      'lat=&lon=106.8',
      'lat=-6.2&lon=',
      'lat=%20&lon=%20',
      'lat=NaN&lon=106.8',
      'lat=-6.2&lon=NaN',
      'lat=Infinity&lon=106.8',
      'lat=-6.2&lon=-Infinity',
      'lat=-95&lon=106.8',
      'lat=95&lon=106.8',
      'lat=-6.2&lon=-195',
      'lat=-6.2&lon=195',
      'lat=abc&lon=def',
    ];

    const fuzzCities = [
      '<script>alert(1)</script>',
      "'; DROP TABLE weather; --",
      'Jakarta Selatan 🚀✨ 日本語',
      'Bandung-' + 'X'.repeat(120),
      '!!!@@@###$$$',
      'Bogor, Jawa Barat',
    ];

    type ReqSpec = { query: string; expectStatus: number; checkCity?: (loc: string) => void };
    const specs: ReqSpec[] = [];

    // 260 unique lat/lon coordinates to force cache churn past MAX_WEATHER_CACHE (128)
    for (let i = 0; i < 260; i++) {
      const lat = (-8.5 + i * 0.02).toFixed(4);
      const lon = (105.0 + i * 0.02).toFixed(4);
      specs.push({
        query: `lat=${lat}&lon=${lon}&city=Kota_${i}`,
        expectStatus: 200,
      });
    }

    // 143 fuzzed invalid coordinate requests (11 full cycles of all 13 invalid cases incl. blank lat/lon)
    for (let i = 0; i < invalidCoords.length * 11; i++) {
      specs.push({
        query: invalidCoords[i % invalidCoords.length],
        expectStatus: 400,
      });
    }

    // 140 fuzzed XSS/SQLi/Unicode city string requests on valid coords
    for (let i = 0; i < 140; i++) {
      const city = fuzzCities[i % fuzzCities.length];
      specs.push({
        query: `lat=-6.2088&lon=106.8456&city=${encodeURIComponent(city)}`,
        expectStatus: 200,
        checkCity: (loc: string) => {
          assert.ok(loc.length > 0 && loc.length <= 48, `Unexpected locationName length: ${loc}`);
          assert.ok(!/[<>;"`$]/.test(loc), `Unsafe chars leaked into locationName: ${loc}`);
        },
      });
    }

    assert.ok(specs.length >= 540, `Expected >= 540 requests, got ${specs.length}`);

    const startedAt = performance.now();
    const CONCURRENCY = 64;
    let cursor = 0;
    const latencies: number[] = [];

    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= specs.length) return;
        const spec = specs[idx];
        const t0 = performance.now();
        const res = await fetch(`${baseUrl}/api/weather?${spec.query}`);
        latencies.push(performance.now() - t0);
        assert.equal(
          res.status,
          spec.expectStatus,
          `Unexpected status ${res.status} (expected ${spec.expectStatus}) for ${spec.query}`,
        );
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        const data = (await res.json()) as Record<string, unknown>;
        if (spec.expectStatus === 200) {
          assert.equal(data.isFallback, false, `Expected mocked live payload for ${spec.query}`);
          assert.equal(typeof data.condition, 'string');
          assert.equal(typeof data.temperatureC, 'number');
          assert.equal(typeof data.locationName, 'string');
          if (spec.checkCity) spec.checkCity(data.locationName as string);
        } else {
          assert.equal(typeof data.error, 'string');
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    const elapsedMs = performance.now() - startedAt;

    latencies.sort((a, b) => a - b);
    const p95Ms = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
    const memAfterMB = getProcessMemoryMB(serverProc.pid);
    assert.notEqual(
      memAfterMB,
      null,
      `Failed to sample server process memory after stress test (pid=${serverProc.pid})`,
    );

    const deltaMB = (memAfterMB as number) - (memBeforeMB as number);
    assert.ok(p95Ms < 200, `Expected p95 latency < 200ms against local mock, got ${p95Ms.toFixed(1)}ms`);
    assert.ok(elapsedMs < 15000, `${specs.length} requests took too long: ${elapsedMs.toFixed(1)}ms`);
    assert.ok(
      deltaMB < 35,
      `Server memory grew too much: before=${(memBeforeMB as number).toFixed(1)}MB after=${(memAfterMB as number).toFixed(1)}MB delta=${deltaMB.toFixed(1)}MB`,
    );

    console.log(
      `[api-stress] ${specs.length} requests completed in ${elapsedMs.toFixed(1)}ms ` +
        `(p95=${p95Ms.toFixed(1)}ms, upstreamHits=${mockMeteo.getTotalHits()}, ` +
        `memBefore=${(memBeforeMB as number).toFixed(1)}MB, memAfter=${(memAfterMB as number).toFixed(1)}MB, delta=${deltaMB.toFixed(1)}MB)`,
    );
  });
});
