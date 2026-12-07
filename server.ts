import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'node:zlib';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_WEATHER_CACHE = 128;
const WEATHER_TTL_MS = 5 * 60 * 1000;
const WEATHER_FALLBACK_TTL_MS = 20 * 1000;
const WEATHER_FETCH_TIMEOUT_MS = 4500;

const GENIE_RATE_WINDOW_MS = 60 * 1000;
const GENIE_RATE_MAX_REQUESTS = 10;
const MAX_RATE_LIMIT_IPS = 2048;
const GENIE_UPSTREAM_TIMEOUT_MS = 15 * 1000;

const GZIP_MIN_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^(?:text\/(?!event-stream)|application\/(?:javascript|x-javascript|json|xml)|image\/svg\+xml)/i;
const HASHED_ASSET_RE =
  /-[A-Za-z0-9_-]{8,}\.(?:js|mjs|css|woff2?|png|jpe?g|webp|svg|avif)$/i;

interface WeatherBasePayload {
  condition: string;
  labelId: string;
  temperatureC: number;
  humidity: number;
  precipitationMm: number;
  cloudCover: number;
  windSpeedKmh: number;
  wmoCode: number;
  isFallback: boolean;
  updatedAt: string;
}

function classifyWmo(
  code: number,
  precip: number,
  clouds: number,
  hum: number,
): { condition: string; labelId: string } {
  if (code >= 95) return { condition: 'storm', labelId: 'Hujan Badai' };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || precip >= 0.35) {
    return precip >= 4.5 || code === 65 || code === 82
      ? { condition: 'storm', labelId: 'Hujan Badai' }
      : { condition: 'rain', labelId: 'Hujan Rintik' };
  }
  if (
    code === 45 ||
    code === 48 ||
    (code >= 71 && code <= 77) ||
    code === 85 ||
    code === 86 ||
    (hum >= 91 && clouds >= 65)
  ) {
    return { condition: 'mist', labelId: 'Berkabut Lembap' };
  }
  if (code === 2 || code === 3 || clouds >= 58) {
    return { condition: 'cloudy', labelId: 'Berawan Teduh' };
  }
  return { condition: 'clear', labelId: 'Cerah' };
}

function parseCoord(raw: unknown, fallback: number, min: number, max: number): number | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

function formatCoordKey(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  return normalized.toFixed(2);
}

function finiteOr(raw: unknown, fallback: number): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

function buildFallbackWeather(safeCity: string, updatedAt: string): WeatherBasePayload & { locationName: string } {
  const lower = safeCity.toLowerCase();
  const isHighland = lower.includes('bandung') || lower.includes('bogor');
  return {
    condition: isHighland ? 'rain' : 'mist',
    labelId: isHighland ? 'Hujan Rintik' : 'Berkabut Lembap',
    temperatureC: isHighland ? 20.5 : 24.0,
    humidity: 93,
    precipitationMm: isHighland ? 1.8 : 0.1,
    cloudCover: 86,
    windSpeedKmh: 9,
    wmoCode: isHighland ? 61 : 45,
    locationName: safeCity,
    isFallback: true,
    updatedAt,
  };
}

function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return false;
  if (!/\bgzip\b/i.test(raw)) return false;
  return !/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s*,|\s*$)/i.test(raw);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout (${timeoutMs}ms)`)), timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function createGzipMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (req.method === 'HEAD' || req.headers.range !== undefined || !acceptsGzip(req.headers['accept-encoding'])) {
      next();
      return;
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origWriteHead = res.writeHead.bind(res);
    const origOn = res.on.bind(res);

    let mode: 'pending' | 'passthrough' | 'gzip' = 'pending';
    let gz: zlib.Gzip | null = null;
    let internalDrain = false;

    const toBuffer = (chunk: unknown, encoding?: BufferEncoding): Buffer | null => {
      if (chunk === undefined || chunk === null) return null;
      if (Buffer.isBuffer(chunk)) return chunk;
      if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (typeof chunk === 'string') return Buffer.from(chunk, encoding ?? 'utf8');
      return Buffer.from(String(chunk), encoding ?? 'utf8');
    };

    const shouldCompress = (firstChunkLen: number, isEnd: boolean): boolean => {
      const status = res.statusCode;
      if (status < 200 || status === 204 || status === 205 || status === 206 || status === 304) {
        return false;
      }
      if (res.getHeader('Content-Encoding')) {
        return false;
      }
      const contentType = String(res.getHeader('Content-Type') ?? '');
      if (!COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType)) {
        return false;
      }
      res.vary('Accept-Encoding');
      if (isEnd) {
        return firstChunkLen >= GZIP_MIN_BYTES;
      }
      const rawLen = res.getHeader('Content-Length');
      if (rawLen !== undefined) {
        const numericLen = Number(rawLen);
        if (Number.isFinite(numericLen) && numericLen < GZIP_MIN_BYTES) {
          return false;
        }
      }
      return true;
    };

    const prepareGzipHeaders = () => {
      res.removeHeader('Content-Length');
      const etag = res.getHeader('ETag');
      if (typeof etag === 'string' && !etag.startsWith('W/')) {
        res.setHeader('ETag', `W/${etag}`);
      }
      res.setHeader('Content-Encoding', 'gzip');
    };

    const initGzipStream = () => {
      mode = 'gzip';
      res.writeHead = origWriteHead;
      prepareGzipHeaders();
      gz = zlib.createGzip({ level: 6 });
      gz.on('data', (compressed: Buffer) => {
        if (!origWrite(compressed) && gz) {
          gz.pause();
        }
      });
      origOn('drain', () => {
        if (!internalDrain && gz) {
          gz.resume();
        }
      });
      gz.on('end', () => {
        if (!res.writableEnded) {
          origEnd();
        }
      });
      gz.on('error', () => {
        if (!res.destroyed) {
          res.destroy();
        }
      });
      origOn('close', () => {
        if (gz && !gz.destroyed) {
          gz.destroy();
        }
      });
    };

    res.writeHead = function patchedWriteHead(
      statusCode: number,
      reasonOrHeaders?: unknown,
      maybeHeaders?: unknown,
    ) {
      res.statusCode = statusCode;
      const headersObj =
        typeof reasonOrHeaders === 'string'
          ? (maybeHeaders as Record<string, unknown> | undefined)
          : (reasonOrHeaders as Record<string, unknown> | undefined);
      if (headersObj && typeof headersObj === 'object' && !Array.isArray(headersObj)) {
        for (const [key, val] of Object.entries(headersObj)) {
          if (val !== undefined) {
            res.setHeader(key, val as string | number | readonly string[]);
          }
        }
      }
      if (mode === 'passthrough') {
        return origWriteHead(statusCode);
      }
      return res;
    } as typeof res.writeHead;

    res.write = function patchedWrite(
      chunk: unknown,
      encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
      cb?: (error: Error | null | undefined) => void,
    ): boolean {
      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;

      if (mode === 'pending') {
        const buf = toBuffer(chunk, encoding);
        if (shouldCompress(buf ? buf.length : 0, false)) {
          initGzipStream();
        } else {
          mode = 'passthrough';
          res.writeHead = origWriteHead;
        }
      }

      if (mode === 'passthrough' || !gz) {
        return origWrite(chunk as string | Uint8Array, encoding as BufferEncoding, callback);
      }

      const buf = toBuffer(chunk, encoding);
      if (!buf || buf.length === 0) {
        callback?.(null);
        return true;
      }
      const ok = gz.write(buf, callback);
      if (!ok) {
        gz.once('drain', () => {
          internalDrain = true;
          res.emit('drain');
          internalDrain = false;
        });
      }
      return ok;
    } as typeof res.write;

    res.end = function patchedEnd(
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void,
    ) {
      const hasChunk = typeof chunkOrCb !== 'function' && chunkOrCb !== undefined && chunkOrCb !== null;
      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      const callback =
        typeof chunkOrCb === 'function'
          ? (chunkOrCb as () => void)
          : typeof encodingOrCb === 'function'
            ? encodingOrCb
            : cb;

      if (mode === 'pending') {
        const buf = hasChunk ? toBuffer(chunkOrCb, encoding) : null;
        if (buf && shouldCompress(buf.length, true)) {
          mode = 'gzip';
          res.writeHead = origWriteHead;
          prepareGzipHeaders();
          zlib.gzip(buf, { level: 6 }, (err, compressed) => {
            if (res.destroyed || res.writableEnded) return;
            if (err) {
              res.removeHeader('Content-Encoding');
              res.setHeader('Content-Length', buf.length);
              origEnd(buf, callback);
              return;
            }
            res.setHeader('Content-Length', compressed.length);
            origEnd(compressed, callback);
          });
          return res;
        }
        mode = 'passthrough';
        res.writeHead = origWriteHead;
      }

      if (mode === 'passthrough' || !gz) {
        if (hasChunk) {
          return origEnd(chunkOrCb as string | Uint8Array, encoding as BufferEncoding, callback);
        }
        return origEnd(callback);
      }

      if (callback) {
        res.once('finish', callback);
      }
      const buf = hasChunk ? toBuffer(chunkOrCb, encoding) : null;
      if (buf && buf.length > 0) {
        gz.end(buf);
      } else {
        gz.end();
      }
      return res;
    } as typeof res.end;

    next();
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  const port = Number(process.env.PORT) || 3000;
  const openMeteoBase =
    process.env.OPEN_METEO_BASE_URL || 'https://api.open-meteo.com/v1/forecast';

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.use(createGzipMiddleware());

  app.use(express.json({ limit: '256kb' }));
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err && typeof err === 'object') {
        const bodyErr = err as { type?: string; status?: number; statusCode?: number };
        const status = bodyErr.status ?? bodyErr.statusCode;
        if (
          bodyErr.type === 'entity.too.large' ||
          bodyErr.type === 'parameters.too.many' ||
          status === 413
        ) {
          res.status(413).json({ error: 'Payload terlalu besar.' });
          return;
        }
        if (
          bodyErr.type === 'encoding.unsupported' ||
          bodyErr.type === 'charset.unsupported' ||
          status === 415
        ) {
          res.status(415).json({ error: 'Format encoding atau charset tidak didukung.' });
          return;
        }
        if (
          bodyErr.type === 'entity.parse.failed' ||
          bodyErr.type === 'request.aborted' ||
          bodyErr.type === 'request.size.invalid' ||
          (err instanceof SyntaxError && status === 400)
        ) {
          res.status(400).json({ error: 'JSON tidak valid.' });
          return;
        }
      }
      next(err);
    },
  );

  // True LRU weather cache keyed strictly by normalized lat,lon (excluding city label)
  const weatherCache = new Map<string, { expiresAt: number; payload: WeatherBasePayload }>();
  const inFlightWeather = new Map<string, Promise<WeatherBasePayload>>();

  const getWeatherCache = (key: string): WeatherBasePayload | null => {
    const entry = weatherCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      weatherCache.delete(key);
      return null;
    }
    // Promote hit to most-recently-used position
    weatherCache.delete(key);
    weatherCache.set(key, entry);
    return entry.payload;
  };

  const setWeatherCache = (key: string, payload: WeatherBasePayload, ttlMs: number) => {
    const now = Date.now();
    for (const [entryKey, entry] of weatherCache) {
      if (entry.expiresAt <= now) {
        weatherCache.delete(entryKey);
      }
    }
    if (weatherCache.has(key)) {
      weatherCache.delete(key);
    } else {
      while (weatherCache.size >= MAX_WEATHER_CACHE) {
        const lruKey = weatherCache.keys().next().value;
        if (lruKey === undefined) break;
        weatherCache.delete(lruKey);
      }
    }
    weatherCache.set(key, { expiresAt: now + ttlMs, payload });
  };

  // Per-IP sliding-window rate limiter for paid Genie 4 session minting (10 req / 60s)
  const genieRateLog = new Map<string, number[]>();

  const checkGenieRateLimit = (ip: string): { allowed: boolean; retryAfterSec: number } => {
    const now = Date.now();
    const cutoff = now - GENIE_RATE_WINDOW_MS;

    let timestamps = genieRateLog.get(ip);
    if (timestamps) {
      timestamps = timestamps.filter((t) => t > cutoff);
      genieRateLog.delete(ip);
    } else {
      timestamps = [];
    }

    if (timestamps.length >= GENIE_RATE_MAX_REQUESTS) {
      genieRateLog.set(ip, timestamps);
      const retryAfterSec = Math.max(
        1,
        Math.ceil((timestamps[0] + GENIE_RATE_WINDOW_MS - now) / 1000),
      );
      return { allowed: false, retryAfterSec };
    }

    if (genieRateLog.size >= MAX_RATE_LIMIT_IPS) {
      for (const [k, list] of genieRateLog) {
        const fresh = list.filter((t) => t > cutoff);
        if (fresh.length === 0) {
          genieRateLog.delete(k);
        } else {
          genieRateLog.set(k, fresh);
        }
      }
      while (genieRateLog.size >= MAX_RATE_LIMIT_IPS) {
        const oldestIp = genieRateLog.keys().next().value;
        if (oldestIp === undefined) break;
        genieRateLog.delete(oldestIp);
      }
    }

    timestamps.push(now);
    genieRateLog.set(ip, timestamps);
    return { allowed: true, retryAfterSec: 0 };
  };

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', genieConfigured: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.get('/api/weather', async (req, res) => {
    const rawLat = parseCoord(req.query.lat, -6.2088, -90, 90);
    const rawLon = parseCoord(req.query.lon, 106.8456, -180, 180);
    if (rawLat === null || rawLon === null) {
      res.status(400).json({ error: 'Koordinat lokasi (lat/lon) tidak valid.' });
      return;
    }

    const rawCity = typeof req.query.city === 'string' ? req.query.city.trim() : 'Jakarta';
    const safeCity =
      rawCity.replace(/[^\p{L}\p{N}\s.,'-]/gu, '').slice(0, 48) || 'Lokasi Lokal';

    const cacheKey = `${formatCoordKey(rawLat)},${formatCoordKey(rawLon)}`;
    const respondWithCity = (base: WeatherBasePayload) => {
      if (base.isFallback) {
        res.json(buildFallbackWeather(safeCity, base.updatedAt));
        return;
      }
      res.json({ ...base, locationName: safeCity });
    };

    const cached = getWeatherCache(cacheKey);
    if (cached) {
      respondWithCity(cached);
      return;
    }

    let pending = inFlightWeather.get(cacheKey);
    if (!pending) {
      pending = (async (): Promise<WeatherBasePayload> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), WEATHER_FETCH_TIMEOUT_MS);
        try {
          const url = new URL(openMeteoBase);
          url.searchParams.set('latitude', rawLat.toFixed(4));
          url.searchParams.set('longitude', rawLon.toFixed(4));
          url.searchParams.set(
            'current',
            'temperature_2m,relative_humidity_2m,precipitation,cloud_cover,weather_code,wind_speed_10m',
          );
          url.searchParams.set('timezone', 'auto');

          const upstream = await fetch(url.toString(), {
            signal: controller.signal,
            headers: { Accept: 'application/json', 'User-Agent': 'aistudio-subuh-3d/1.0' },
          });

          if (!upstream.ok) {
            throw new Error(`Open-Meteo HTTP ${upstream.status}`);
          }

          const data = (await upstream.json()) as {
            current?: {
              temperature_2m?: unknown;
              relative_humidity_2m?: unknown;
              precipitation?: unknown;
              cloud_cover?: unknown;
              weather_code?: unknown;
              wind_speed_10m?: unknown;
            };
          };

          const cur = data.current ?? {};
          const temperatureC = finiteOr(cur.temperature_2m, 24);
          const humidity = finiteOr(cur.relative_humidity_2m, 82);
          const precipitationMm = Math.max(0, finiteOr(cur.precipitation, 0));
          const cloudCover = Math.min(100, Math.max(0, finiteOr(cur.cloud_cover, 40)));
          const wmoCode = finiteOr(cur.weather_code, 1);
          const windSpeedKmh = Math.max(0, finiteOr(cur.wind_speed_10m, 8));
          const { condition, labelId } = classifyWmo(wmoCode, precipitationMm, cloudCover, humidity);

          const payload: WeatherBasePayload = {
            condition,
            labelId,
            temperatureC,
            humidity,
            precipitationMm,
            cloudCover,
            windSpeedKmh,
            wmoCode,
            isFallback: false,
            updatedAt: new Date().toISOString(),
          };
          setWeatherCache(cacheKey, payload, WEATHER_TTL_MS);
          return payload;
        } catch {
          // Deterministic realistic fallback cached briefly (20s) when upstream is unreachable
          const nowIso = new Date().toISOString();
          const { locationName: _ignored, ...fallbackBase } = buildFallbackWeather(safeCity, nowIso);
          setWeatherCache(cacheKey, fallbackBase, WEATHER_FALLBACK_TTL_MS);
          return fallbackBase;
        } finally {
          clearTimeout(timer);
        }
      })().finally(() => {
        if (inFlightWeather.get(cacheKey) === pending) {
          inFlightWeather.delete(cacheKey);
        }
      });
      inFlightWeather.set(cacheKey, pending);
    }

    const result = await pending;
    respondWithCity(result);
  });

  app.post('/api/genie/session', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = checkGenieRateLimit(clientIp);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Terlalu banyak permintaan sesi Genie 4. Silakan coba lagi sebentar lagi.',
        code: 'RATE_LIMITED',
      });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      res.status(403).json({
        error:
          'API key berbayar belum dikonfigurasi. Buka panel Settings > Secrets di AI Studio dan pilih GEMINI_API_KEY dengan billing aktif untuk menjalankan dunia real-time Genie 4.',
        code: 'MISSING_PAID_KEY',
      });
      return;
    }

    try {
      const serverAi = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      });

      const interaction = await withTimeout(
        serverAi.interactions.create({
          model: 'models/genie-4',
          api_version: 'v1beta',
        }),
        GENIE_UPSTREAM_TIMEOUT_MS,
        'Genie interaction.create',
      );

      if (!interaction.id) {
        throw new Error('Server tidak mengembalikan interaction ID untuk Genie 4.');
      }

      const tokenResp = await withTimeout(
        serverAi.interactions.authTokens.create(interaction.id, {
          api_version: 'v1beta',
        }),
        GENIE_UPSTREAM_TIMEOUT_MS,
        'Genie authTokens.create',
      );

      if (!tokenResp.auth_token) {
        throw new Error('Gagal membuat ephemeral auth token untuk sesi WebRTC Genie 4.');
      }

      res.json({
        interactionId: interaction.id,
        authToken: tokenResp.auth_token,
      });
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error('[api/genie/session]', rawMsg);
      const statusMatch =
        /429|RESOURCE_EXHAUSTED/i.test(rawMsg)
          ? 429
          : /403|PERMISSION_DENIED|400|API_KEY_INVALID/i.test(rawMsg)
            ? 403
            : /timeout/i.test(rawMsg)
              ? 504
              : 500;

      let userMessage = 'Gagal membuat sesi Genie 4. Silakan coba lagi.';
      if (statusMatch === 429 || statusMatch === 403) {
        userMessage =
          'Model Genie 4 memerlukan API key dengan billing berbayar aktif. Silakan periksa atau ganti GEMINI_API_KEY melalui panel Settings > Secrets di AI Studio.';
      } else if (statusMatch === 504) {
        userMessage = 'Waktu tunggu server Genie 4 habis. Silakan coba lagi.';
      } else if (process.env.NODE_ENV !== 'production') {
        userMessage = rawMsg;
      }

      const body: { error: string; details?: string } = { error: userMessage };
      if (process.env.NODE_ENV !== 'production') {
        body.details = rawMsg;
      }
      res.status(statusMatch).json(body);
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  const distPath = path.resolve(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distPath);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        fallthrough: false,
        setHeaders: (res, filePath) => {
          if (HASHED_ASSET_RE.test(path.basename(filePath))) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      }),
    );
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Final catch-all 4-arg JSON error handler (handles malformed URI like /%c0%af, /assets 404, etc.)
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const httpErr =
        err && typeof err === 'object'
          ? (err as { status?: number; statusCode?: number })
          : {};
      const rawStatus = httpErr.status ?? httpErr.statusCode;

      if (err instanceof URIError || rawStatus === 400) {
        res.status(400).json({ error: 'Permintaan tidak valid.' });
        return;
      }
      if (typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 500) {
        res.status(rawStatus).json({
          error: rawStatus === 404 ? 'Resource tidak ditemukan.' : 'Permintaan ditolak.',
        });
        return;
      }
      console.error('[server]', err);
      res.status(500).json({ error: 'Terjadi kesalahan internal server.' });
    },
  );

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    const forceTimer = setTimeout(() => process.exit(0), 2000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
