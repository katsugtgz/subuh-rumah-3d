import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActiveGenieController,
  GenieMoveInput,
  captureCanvasSeedJpeg,
  connectGenieLiveWorld,
  releaseScratchSeedCanvas,
} from '../services/genieClient';
import {
  LightingPresetId,
  buildGenieWorldPrompt,
  buildVignetteGradient,
} from '../world/lightingModel';

interface GenieWorldModalProps {
  isOpen: boolean;
  preset: LightingPresetId;
  roomName: string;
  blindsOpen: boolean;
  vignetteStrength: number;
  vignetteTintRgba: string;
  getSourceCanvas: () => HTMLCanvasElement | null;
  onClose: () => void;
}

const KEY_TO_GENIE_MOVE: Record<string, GenieMoveInput> = {
  KeyW: 'key_w',
  KeyA: 'key_a',
  KeyS: 'key_s',
  KeyD: 'key_d',
  ArrowUp: 'arrow_up',
  ArrowDown: 'arrow_down',
  ArrowLeft: 'arrow_left',
  ArrowRight: 'arrow_right',
};

export const GenieWorldModal: React.FC<GenieWorldModalProps> = React.memo(({
  isOpen,
  preset,
  roomName,
  blindsOpen,
  vignetteStrength,
  vignetteTintRgba,
  getSourceCanvas,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controllerRef = useRef<ActiveGenieController | null>(null);
  const connectAbortRef = useRef<AbortController | null>(null);
  const connectSeqRef = useRef<number>(0);
  const pressedKeysRef = useRef<Set<string>>(new Set());
  const steerTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const isOpenRef = useRef<boolean>(isOpen);

  useLayoutEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const [status, setStatus] = useState<'idle' | 'connecting' | 'streaming' | 'ended' | 'error'>(
    'idle',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(120);
  const [steerInput, setSteerInput] = useState<string>('');
  const [steerCooldown, setSteerCooldown] = useState<boolean>(false);
  const [stopping, setStopping] = useState<boolean>(false);
  const [useSeedFrame, setUseSeedFrame] = useState<boolean>(true);

  const vignetteCss = useMemo(
    () => buildVignetteGradient(vignetteStrength, vignetteTintRgba),
    [vignetteStrength, vignetteTintRgba],
  );

  const clearSteerTimer = useCallback(() => {
    if (steerTimerRef.current !== null) {
      window.clearTimeout(steerTimerRef.current);
      steerTimerRef.current = null;
    }
  }, []);

  const stopActiveSession = useCallback(async () => {
    connectSeqRef.current += 1;
    clearSteerTimer();
    const pendingAbort = connectAbortRef.current;
    connectAbortRef.current = null;
    pendingAbort?.abort();
    const ctrl = controllerRef.current;
    controllerRef.current = null;
    pressedKeysRef.current.clear();
    if (videoRef.current && videoRef.current.srcObject !== null) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // Ignore media detach errors
      }
    }
    if (ctrl) {
      await ctrl.stop();
    }
  }, [clearSteerTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      isOpenRef.current = false;
      stopActiveSession().catch(() => {});
      releaseScratchSeedCanvas();
    };
  }, [stopActiveSession]);

  const wasOpenRef = useRef<boolean>(isOpen);
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!isOpen && wasOpen) {
      setSteerCooldown(false);
      setStopping(false);
      stopActiveSession().catch(() => {});
      setStatus('idle');
      setErrorMessage(null);
      setSecondsLeft(120);
    }
  }, [isOpen, stopActiveSession]);

  // 120s session cap countdown while streaming
  useEffect(() => {
    if (!isOpen || status !== 'streaming') return;
    setSecondsLeft(120);
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [status]);

  // Forward trained WASD / Arrow keys to Genie 4 while streaming
  useEffect(() => {
    if (!isOpen || status !== 'streaming') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.target instanceof HTMLInputElement) return;
      const mapped = KEY_TO_GENIE_MOVE[e.code];
      if (!mapped || !controllerRef.current) return;
      pressedKeysRef.current.add(e.code);
      controllerRef.current.sendKey('key_down', mapped).catch(() => {});
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const mapped = KEY_TO_GENIE_MOVE[e.code];
      if (!mapped || !controllerRef.current) return;
      if (pressedKeysRef.current.has(e.code)) {
        pressedKeysRef.current.delete(e.code);
        controllerRef.current.sendKey('key_up', mapped).catch(() => {});
      }
    };

    const releaseAll = () => {
      if (!controllerRef.current) return;
      for (const code of pressedKeysRef.current) {
        const mapped = KEY_TO_GENIE_MOVE[code];
        if (mapped) {
          controllerRef.current.sendKey('key_up', mapped).catch(() => {});
        }
      }
      pressedKeysRef.current.clear();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', releaseAll);
    return () => {
      releaseAll();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', releaseAll);
    };
  }, [isOpen, status]);

  const handleStartStream = async () => {
    if (!videoRef.current || status === 'connecting' || stopping) return;
    await stopActiveSession();
    if (!mountedRef.current || !isOpenRef.current || !videoRef.current) return;

    const seq = ++connectSeqRef.current;
    const abortCtrl = new AbortController();
    connectAbortRef.current = abortCtrl;
    setStatus('connecting');
    setErrorMessage(null);

    try {
      const srcCanvas = useSeedFrame ? getSourceCanvas() : null;
      const seedJpegBase64 = srcCanvas ? captureCanvasSeedJpeg(srcCanvas) : null;
      const prompt = buildGenieWorldPrompt(preset, roomName, blindsOpen);

      const ctrl = await connectGenieLiveWorld({
        videoEl: videoRef.current,
        worldPrompt: prompt,
        seedJpegBase64,
        signal: abortCtrl.signal,
        onError: (msg) => {
          if (!mountedRef.current || !isOpenRef.current || connectSeqRef.current !== seq) return;
          setErrorMessage(msg);
          setStatus('error');
        },
        onEnded: () => {
          if (!mountedRef.current || !isOpenRef.current || connectSeqRef.current !== seq) return;
          controllerRef.current = null;
          setStatus('ended');
        },
      });

      if (
        !mountedRef.current ||
        !isOpenRef.current ||
        connectSeqRef.current !== seq ||
        abortCtrl.signal.aborted
      ) {
        await ctrl.stop().catch(() => {});
        return;
      }

      controllerRef.current = ctrl;
      setStatus('streaming');
    } catch (err) {
      if (
        !mountedRef.current ||
        !isOpenRef.current ||
        connectSeqRef.current !== seq ||
        abortCtrl.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setStatus('error');
    } finally {
      if (connectAbortRef.current === abortCtrl) {
        connectAbortRef.current = null;
      }
    }
  };

  const handleCloseClick = async () => {
    if (stopping) return;
    setStopping(true);
    isOpenRef.current = false;
    clearSteerTimer();
    setSteerCooldown(false);
    try {
      await stopActiveSession();
    } finally {
      if (mountedRef.current) {
        setStopping(false);
      }
      onClose();
    }
  };

  const triggerSteer = async (promptText: string) => {
    const ctrl = controllerRef.current;
    const seq = connectSeqRef.current;
    if (!ctrl || steerCooldown || !promptText.trim()) return;
    setSteerCooldown(true);
    clearSteerTimer();
    try {
      await ctrl.steerWorld(promptText);
    } catch (err) {
      if (mountedRef.current && isOpenRef.current && connectSeqRef.current === seq) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
        setStatus('error');
      }
    } finally {
      if (mountedRef.current && isOpenRef.current && connectSeqRef.current === seq) {
        clearSteerTimer();
        steerTimerRef.current = window.setTimeout(() => {
          steerTimerRef.current = null;
          if (mountedRef.current && isOpenRef.current && connectSeqRef.current === seq) {
            setSteerCooldown(false);
          }
        }, 2100);
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-4 sm:p-6 bg-[#04060c]/92"
      role="dialog"
      aria-modal="true"
      aria-labelledby="genie-modal-title"
    >
      <div className="w-full max-w-4xl rounded-xl bg-[#0b101d] border border-white/14 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-white/10">
          <div>
            <h2 id="genie-modal-title" className="text-base font-semibold text-white">
              Dunia Interaktif Real-Time Genie 4 ({roomName})
            </h2>
            <p className="text-xs text-[#97a8c7]">
              Simulasi video interaktif 720p @ 24 fps &amp; audio stereo 48 kHz dari sudut pandang ruangan 3D saat ini
            </p>
          </div>
          <div className="flex items-center gap-3">
            {status === 'streaming' && (
              <span className="text-xs font-mono-tabular text-[#bcd0f5]">
                Sisa Sesi {secondsLeft}s / 120s
              </span>
            )}
            <button
              type="button"
              disabled={stopping}
              onClick={handleCloseClick}
              className="px-3 py-1.5 rounded-lg bg-[#172138] hover:bg-[#223052] disabled:opacity-50 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {stopping ? 'Menutup...' : 'Kembali ke Rumah 3D'}
            </button>
          </div>
        </div>

        {/* 16:9 WebRTC Video Stage with Matching Vignette */}
        <div className="relative w-full aspect-video bg-[#050811] overflow-hidden">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            className="w-full h-full object-cover"
          />

          {/* Optical Vignette Overlay on Genie Stream */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background: vignetteCss,
            }}
          />

          {status !== 'streaming' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#060913]/88">
              {status === 'connecting' ? (
                <div className="max-w-md space-y-2">
                  <p className="text-sm font-medium text-white">
                    Menghubungkan WebRTC ke Genie 4 (models/genie-4)...
                  </p>
                  <p className="text-xs text-[#95a7c7]">
                    Membuat ephemeral token aman &amp; mengirim tangkapan ruangan {roomName}.
                  </p>
                </div>
              ) : status === 'error' ? (
                <div className="max-w-lg space-y-4">
                  <p className="text-sm font-semibold text-[#ffb4a2]">
                    Sesi Genie 4 Tidak Dapat Dimulai
                  </p>
                  <p className="text-xs leading-relaxed text-[#d4def2]">
                    {errorMessage}
                  </p>
                  <div className="flex items-center justify-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={handleStartStream}
                      className="px-4 py-2 rounded-lg bg-[#254580] hover:bg-[#2f569e] text-xs font-medium text-white transition-colors cursor-pointer"
                    >
                      Coba Hubungkan Lagi
                    </button>
                    <button
                      type="button"
                      disabled={stopping}
                      onClick={handleCloseClick}
                      className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/16 disabled:opacity-50 text-xs font-medium text-white transition-colors cursor-pointer"
                    >
                      Lanjut di Rumah 3D Lokal
                    </button>
                  </div>
                </div>
              ) : (
                <div className="max-w-md space-y-4">
                  <p className="text-sm text-[#dce5f7]">
                    {status === 'ended'
                      ? 'Sesi 120 detik Genie 4 telah selesai.'
                      : `Ubah sudut pandang 3D ${roomName} menjadi dunia video interaktif Genie 4 yang bisa dijelajahi dengan tombol WASD.`}
                  </p>
                  <label className="inline-flex items-center gap-2 text-xs text-[#a9b9d6] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useSeedFrame}
                      onChange={(e) => setUseSeedFrame(e.target.checked)}
                      className="rounded border-white/20"
                    />
                    Gunakan tangkapan kamera ruangan 3D saat ini sebagai gambar awal (16:9)
                  </label>
                  <div>
                    <button
                      type="button"
                      onClick={handleStartStream}
                      className="px-5 py-2.5 rounded-lg bg-[#e6eefc] hover:bg-white text-[#081021] text-xs font-semibold transition-colors cursor-pointer shadow-lg"
                    >
                      Mulai Dunia Genie 4
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Controls for Active Genie Session */}
        <div className="px-5 py-3.5 bg-[#090d18] border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={status !== 'streaming' || steerCooldown}
              onClick={() =>
                triggerSteer(
                  'Transition lighting to deep 5 AM pre-dawn cobalt blue filtering softly through Venetian window blinds into a dark room',
                )
              }
              className="px-3 py-1.5 rounded-md bg-[#16233d] hover:bg-[#1f3154] disabled:opacity-40 text-xs text-[#d6e2f9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Arahkan: Subuh Biru
            </button>
            <button
              type="button"
              disabled={status !== 'streaming' || steerCooldown}
              onClick={() =>
                triggerSteer(
                  'Warm golden sunrise god-rays stream diagonally through tall window blinds with floating dust motes and long floor shadows',
                )
              }
              className="px-3 py-1.5 rounded-md bg-[#2b2114] hover:bg-[#3d2e1b] disabled:opacity-40 text-xs text-[#ffe0a6] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Arahkan: Sinar Pagi
            </button>
            <button
              type="button"
              disabled={status !== 'streaming' || steerCooldown}
              onClick={() =>
                triggerSteer(
                  'Late afternoon amber-orange sunset rays slice across the floor with deep moody vignette shadows',
                )
              }
              className="px-3 py-1.5 rounded-md bg-[#2e1913] hover:bg-[#42231a] disabled:opacity-40 text-xs text-[#ffb88c] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Arahkan: Senja Sore
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!steerInput.trim()) return;
              triggerSteer(steerInput);
              setSteerInput('');
            }}
            className="flex items-center gap-2 flex-1 min-w-[220px] max-w-sm"
          >
            <input
              type="text"
              value={steerInput}
              onChange={(e) => setSteerInput(e.target.value)}
              disabled={status !== 'streaming' || steerCooldown}
              placeholder="Ketik arahan suasana dunia..."
              aria-label="Ketik arahan perubahan dunia Genie 4"
              className="w-full px-3 py-1.5 rounded-md bg-[#11182b] border border-white/12 text-xs text-white placeholder-[#6f80a3] disabled:opacity-40"
            />
            <button
              type="submit"
              disabled={status !== 'streaming' || steerCooldown || !steerInput.trim()}
              className="px-3 py-1.5 rounded-md bg-[#254580] hover:bg-[#3159a3] disabled:opacity-40 text-xs font-medium text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              Kirim
            </button>
          </form>

          {status === 'streaming' && (
            <button
              type="button"
              onClick={async () => {
                await stopActiveSession();
                setStatus('ended');
              }}
              className="px-3 py-1.5 rounded-md bg-[#5e1f24] hover:bg-[#7a282f] text-xs font-medium text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              Hentikan Sesi
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

GenieWorldModal.displayName = 'GenieWorldModal';
