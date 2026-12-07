import { GoogleGenAI } from '@google/genai';

export type GenieMoveInput =
  | 'key_w'
  | 'key_a'
  | 'key_s'
  | 'key_d'
  | 'arrow_up'
  | 'arrow_down'
  | 'arrow_left'
  | 'arrow_right';

export interface ActiveGenieController {
  sendKey: (action: 'key_down' | 'key_up', input: GenieMoveInput) => Promise<void>;
  steerWorld: (text: string) => Promise<boolean>;
  stop: () => Promise<void>;
}

const SEED_TARGET_W = 640;
const SEED_TARGET_H = 360;
const SESSION_FETCH_TIMEOUT_MS = 15_000;
const SESSION_STOP_TIMEOUT_MS = 2_000;
let scratchSeedCanvas: HTMLCanvasElement | null = null;
let scratchSeedCtx: CanvasRenderingContext2D | null = null;

function createAbortError(): DOMException {
  return new DOMException('Sesi Genie 4 dibatalkan.', 'AbortError');
}

export function releaseScratchSeedCanvas(): void {
  if (scratchSeedCanvas) {
    scratchSeedCanvas.width = 0;
    scratchSeedCanvas.height = 0;
    scratchSeedCanvas = null;
  }
  scratchSeedCtx = null;
}

function getScratchSeedCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!scratchSeedCanvas) {
    scratchSeedCanvas = document.createElement('canvas');
    scratchSeedCanvas.width = SEED_TARGET_W;
    scratchSeedCanvas.height = SEED_TARGET_H;
    scratchSeedCtx = scratchSeedCanvas.getContext('2d');
  } else if (
    scratchSeedCanvas.width !== SEED_TARGET_W ||
    scratchSeedCanvas.height !== SEED_TARGET_H
  ) {
    scratchSeedCanvas.width = SEED_TARGET_W;
    scratchSeedCanvas.height = SEED_TARGET_H;
  }
  if (!scratchSeedCtx) {
    scratchSeedCtx = scratchSeedCanvas.getContext('2d');
  }
  if (!scratchSeedCtx) return null;
  return { canvas: scratchSeedCanvas, ctx: scratchSeedCtx };
}

/**
 * Compresses a 3D canvas frame into a 16:9 JPEG guaranteed to be < 42 KB raw bytes
 * so the WebRTC DataChannel `world_setup` JSON stays strictly under the 64 KB limit.
 */
export function captureCanvasSeedJpeg(sourceCanvas: HTMLCanvasElement | null): string | null {
  if (!sourceCanvas || sourceCanvas.width === 0 || sourceCanvas.height === 0) {
    return null;
  }
  const scratch = getScratchSeedCanvas();
  if (!scratch) return null;
  const { canvas: off, ctx } = scratch;
  const targetW = SEED_TARGET_W;
  const targetH = SEED_TARGET_H;

  // Center-crop to 16:9 aspect ratio
  const srcAspect = sourceCanvas.width / sourceCanvas.height;
  const dstAspect = targetW / targetH;
  let sx = 0;
  let sy = 0;
  let sw = sourceCanvas.width;
  let sh = sourceCanvas.height;
  if (srcAspect > dstAspect) {
    sw = sourceCanvas.height * dstAspect;
    sx = (sourceCanvas.width - sw) * 0.5;
  } else {
    sh = sourceCanvas.width / dstAspect;
    sy = (sourceCanvas.height - sh) * 0.5;
  }

  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, targetW, targetH);

  const qualities = [0.72, 0.56, 0.42, 0.3];
  for (const q of qualities) {
    const dataUrl = off.toDataURL('image/jpeg', q);
    const base64 = dataUrl.split(',')[1] ?? '';
    const rawByteEstimate = Math.ceil((base64.length * 3) / 4);
    if (rawByteEstimate > 0 && rawByteEstimate < 42000) {
      return base64;
    }
  }
  return null;
}

interface TeardownableSession {
  complete: () => Promise<unknown>;
  detach: () => void;
}

async function teardownGenieSession(
  session: TeardownableSession,
  endedLoop: Promise<void> | null,
  videoEl: HTMLVideoElement,
  skipComplete: boolean,
): Promise<void> {
  try {
    if (!skipComplete) {
      let timerId: number | null = null;
      const timeoutPromise = new Promise<void>((resolve) => {
        timerId = window.setTimeout(resolve, SESSION_STOP_TIMEOUT_MS);
      });
      const finishPromise = (async () => {
        await session.complete();
        if (endedLoop) {
          await endedLoop;
        }
      })().catch(() => {});
      try {
        await Promise.race([finishPromise, timeoutPromise]);
      } finally {
        if (timerId !== null) {
          window.clearTimeout(timerId);
        }
      }
    }
  } catch {
    // Ignore teardown errors; always detach in finally
  } finally {
    try {
      session.detach();
    } catch {
      // Ignore secondary detach errors
    }
    try {
      if (videoEl.srcObject !== null) {
        videoEl.srcObject = null;
      }
    } catch {
      // Ignore media detach errors
    }
  }
}

export async function connectGenieLiveWorld(params: {
  videoEl: HTMLVideoElement;
  worldPrompt: string;
  seedJpegBase64?: string | null;
  signal?: AbortSignal;
  onError: (msg: string) => void;
  onEnded: () => void;
}): Promise<ActiveGenieController> {
  const { signal } = params;
  if (signal?.aborted) {
    throw createAbortError();
  }

  const fetchController = new AbortController();
  const onExternalAbort = () => fetchController.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const fetchTimer = window.setTimeout(() => fetchController.abort(), SESSION_FETCH_TIMEOUT_MS);

  let resp: Response;
  let payload: {
    interactionId?: string;
    authToken?: string;
    error?: string;
  };
  try {
    resp = await fetch('/api/genie/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: fetchController.signal,
    });
    payload = (await resp.json().catch(() => ({}))) as {
      interactionId?: string;
      authToken?: string;
      error?: string;
    };
  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (fetchController.signal.aborted) {
      throw new Error('Waktu tunggu pembuatan sesi Genie 4 habis (15 detik).');
    }
    throw err;
  } finally {
    window.clearTimeout(fetchTimer);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  if (!resp.ok || !payload.interactionId || !payload.authToken) {
    if (resp.status === 404 || resp.status === 405) {
      throw new Error(
        'Demo statis GitHub Pages berjalan tanpa server backend. Jalankan aplikasi secara lokal (npm run dev) dengan GEMINI_API_KEY berbayar untuk streaming WebRTC Genie 4.',
      );
    }
    throw new Error(
      payload.error ||
        `Gagal memulai sesi Genie 4 (HTTP ${resp.status}). Pastikan API key berbayar sudah aktif di Settings > Secrets.`,
    );
  }

  const clientAi = new GoogleGenAI({
    apiKey: payload.authToken,
    apiVersion: 'v1beta',
  });

  const session = await clientAi.interactions.connect(payload.interactionId, {
    transport: 'webrtc',
  });

  if (signal?.aborted) {
    await teardownGenieSession(session, null, params.videoEl, false);
    throw createAbortError();
  }

  session.transport.setVideoElement(params.videoEl);

  let closed = false;
  let completedByRemote = false;
  let stopPromise: Promise<void> | null = null;
  const pendingSleepCancels = new Set<() => void>();

  const cancelPendingSleeps = () => {
    for (const cancel of pendingSleepCancels) {
      cancel();
    }
    pendingSleepCancels.clear();
  };

  const endedLoop = (async () => {
    try {
      for await (const event of session.receive()) {
        if (closed) break;
        const evt = event as {
          event_type?: string;
          error?: { message?: string };
        };
        if (evt.event_type === 'error') {
          if (!closed) {
            params.onError(evt.error?.message ?? 'Terjadi kesalahan pada sesi Genie 4.');
          }
        } else if (evt.event_type === 'interaction.completed') {
          completedByRemote = true;
          if (!closed) {
            closed = true;
            cancelPendingSleeps();
            params.onEnded();
          }
          break;
        }
      }
    } catch (err) {
      if (!closed) {
        params.onError(err instanceof Error ? err.message : String(err));
      }
    }
  })();

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    closed = true;
    cancelPendingSleeps();
    signal?.removeEventListener('abort', onSessionAbort);
    stopPromise = teardownGenieSession(session, endedLoop, params.videoEl, completedByRemote);
    return stopPromise;
  };

  const onSessionAbort = () => {
    stop().catch(() => {});
  };
  signal?.addEventListener('abort', onSessionAbort, { once: true });

  const setupEvent: {
    event_type: 'world_setup';
    world_prompt: { text: string };
    reference_image?: { mime_type: 'image/jpeg'; data: string };
  } = {
    event_type: 'world_setup',
    world_prompt: { text: params.worldPrompt },
  };

  if (params.seedJpegBase64) {
    setupEvent.reference_image = {
      mime_type: 'image/jpeg',
      data: params.seedJpegBase64,
    };
  }

  try {
    if (signal?.aborted) {
      throw createAbortError();
    }
    await session.send(setupEvent);
    if (signal?.aborted) {
      throw createAbortError();
    }
  } catch (err) {
    await stop();
    if (signal?.aborted) {
      throw createAbortError();
    }
    throw err;
  }

  const sendKey = async (action: 'key_down' | 'key_up', input: GenieMoveInput) => {
    if (closed) return;
    try {
      await session.send({ event_type: 'user_action', action, input });
    } catch {
      // Ignore transient key sends during teardown
    }
  };

  const sleepInterruptible = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      const finish = () => {
        pendingSleepCancels.delete(cancel);
        resolve();
      };
      const id = window.setTimeout(finish, ms);
      const cancel = () => {
        window.clearTimeout(id);
        pendingSleepCancels.delete(cancel);
        resolve();
      };
      pendingSleepCancels.add(cancel);
    });

  let cooldownUntil = 0;
  const steerWorld = async (text: string): Promise<boolean> => {
    const clean = text.trim();
    if (!clean || closed || Date.now() < cooldownUntil) return false;
    cooldownUntil = Date.now() + 2000;
    for (let i = 0; i < 10; i++) {
      if (closed) break;
      await session.send(clean);
      if (i < 9 && !closed) {
        await sleepInterruptible(150);
      }
    }
    return true;
  };

  return { sendKey, steerWorld, stop };
}
