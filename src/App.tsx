/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AmbientHouseAudio } from './audio/ambientAudio';
import { BottomControlDock } from './components/BottomControlDock';
import { GenieWorldModal } from './components/GenieWorldModal';
import { HandycamOverlay } from './components/HandycamOverlay';
import { PauseModal } from './components/PauseModal';
import { TitleScreenOverlay } from './components/TitleScreenOverlay';
import { HouseSceneController } from './world/HouseSceneController';
import { ROOM_VANTAGES, RoomId, RoomVantage } from './world/houseLayout';
import {
  LIGHTING_PRESETS,
  LightingPresetId,
  buildVignetteGradient,
  evaluateAtmosphere,
} from './world/lightingModel';
import {
  DEFAULT_HOLD_ZOOM_MULT,
  HandycamZoomSnapshot,
  LiveWeatherReport,
  MIN_ZOOM_MULT,
  WEATHER_CITY_PRESETS,
  WEATHER_LABELS_ID,
  WeatherControlMode,
  applyWeatherToAtmosphere,
  buildSyntheticWeatherReport,
  classifyWmoWeatherCode,
  computeZoomSnapshot,
} from './world/weatherModel';

type ShellState = 'title' | 'playing' | 'paused';

export default function App() {
  const initialAutostart = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, []);

  const [shellState, setShellState] = useState<ShellState>(
    initialAutostart ? 'playing' : 'title',
  );
  const [selectedPreset, setSelectedPreset] = useState<LightingPresetId>('subuh');
  const [timeMinutes, setTimeMinutes] = useState<number>(305); // 05:05 Subuh
  const [vignetteStrength, setVignetteStrength] = useState<number>(0.84);
  const [blindsOpen, setBlindsOpen] = useState<boolean>(true);
  const [currentRoom, setCurrentRoom] = useState<RoomVantage>(ROOM_VANTAGES[0]);
  const [activeLampsCount, setActiveLampsCount] = useState<number>(0);
  const [hoveredLampLabel, setHoveredLampLabel] = useState<string | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [genieModalOpen, setGenieModalOpen] = useState<boolean>(false);

  // Real-time local weather state
  const [selectedCityId, setSelectedCityId] = useState<string>('jakarta');
  const [weatherMode, setWeatherMode] = useState<WeatherControlMode>('live');
  const [liveWeatherReport, setLiveWeatherReport] = useState<LiveWeatherReport | null>(null);
  const [weatherLoading, setWeatherLoading] = useState<boolean>(true);

  // OptiFine + Outlast Handycam Zoom & Viewfinder HUD state
  const [zoomSnapshot, setZoomSnapshot] = useState<HandycamZoomSnapshot>(() =>
    computeZoomSnapshot(MIN_ZOOM_MULT),
  );
  const [handycamHudOpen, setHandycamHudOpen] = useState<boolean>(false);

  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const sceneCtrlRef = useRef<HouseSceneController | null>(null);
  const audioRef = useRef<AmbientHouseAudio | null>(null);
  const shellStateRef = useRef<ShellState>(shellState);
  const isZoomedInRef = useRef<boolean>(zoomSnapshot.isZoomedIn);
  const blindsOpenRef = useRef<boolean>(blindsOpen);
  const mutedRef = useRef<boolean>(muted);
  const weatherAbortRef = useRef<AbortController | null>(null);
  const weatherRequestIdRef = useRef<number>(0);

  useLayoutEffect(() => {
    shellStateRef.current = shellState;
  }, [shellState]);

  useLayoutEffect(() => {
    isZoomedInRef.current = zoomSnapshot.isZoomedIn;
  }, [zoomSnapshot.isZoomedIn]);

  useLayoutEffect(() => {
    blindsOpenRef.current = blindsOpen;
  }, [blindsOpen]);

  useLayoutEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const activeWeatherReport = useMemo<LiveWeatherReport | null>(() => {
    if (weatherMode === 'live') {
      return liveWeatherReport;
    }
    return buildSyntheticWeatherReport(weatherMode, liveWeatherReport);
  }, [weatherMode, liveWeatherReport]);

  const baseAtmosphere = useMemo(() => evaluateAtmosphere(timeMinutes), [timeMinutes]);
  const weatherEffects = useMemo(
    () => applyWeatherToAtmosphere(baseAtmosphere, activeWeatherReport),
    [baseAtmosphere, activeWeatherReport],
  );
  const atmosphere = weatherEffects.atmosphere;

  // Fetch real-time weather from server proxy, falling back directly to Open-Meteo on static hosts (GitHub Pages)
  const fetchLocalWeather = useCallback(async (lat: number, lon: number, cityName: string) => {
    weatherAbortRef.current?.abort();
    const controller = new AbortController();
    weatherAbortRef.current = controller;
    const reqId = ++weatherRequestIdRef.current;

    setWeatherLoading(true);
    try {
      let data: LiveWeatherReport | null = null;
      const isStaticPagesHost =
        typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');
      if (!isStaticPagesHost) {
        try {
          const params = new URLSearchParams({
            lat: String(lat),
            lon: String(lon),
            city: cityName,
          });
          const resp = await fetch(`/api/weather?${params.toString()}`, {
            signal: controller.signal,
          });
          if (resp.ok) {
            const contentType = resp.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
              data = (await resp.json()) as LiveWeatherReport;
            }
          }
        } catch (proxyErr) {
          if (controller.signal.aborted || reqId !== weatherRequestIdRef.current) return;
          if (proxyErr instanceof DOMException && proxyErr.name === 'AbortError') return;
        }
      }

      if (!data) {
        const openMeteoUrl = new URL('https://api.open-meteo.com/v1/forecast');
        openMeteoUrl.searchParams.set('latitude', lat.toFixed(4));
        openMeteoUrl.searchParams.set('longitude', lon.toFixed(4));
        openMeteoUrl.searchParams.set(
          'current',
          'temperature_2m,relative_humidity_2m,precipitation,cloud_cover,weather_code,wind_speed_10m',
        );
        openMeteoUrl.searchParams.set('timezone', 'auto');

        const directResp = await fetch(openMeteoUrl.toString(), {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!directResp.ok) {
          throw new Error(`Open-Meteo HTTP ${directResp.status}`);
        }
        const raw = (await directResp.json()) as {
          current?: {
            temperature_2m?: number;
            relative_humidity_2m?: number;
            precipitation?: number;
            cloud_cover?: number;
            weather_code?: number;
            wind_speed_10m?: number;
          };
        };
        const cur = raw.current ?? {};
        const temperatureC = Number(cur.temperature_2m ?? 24);
        const humidity = Number(cur.relative_humidity_2m ?? 82);
        const precipitationMm = Number(cur.precipitation ?? 0);
        const cloudCover = Number(cur.cloud_cover ?? 40);
        const wmoCode = Number(cur.weather_code ?? 1);
        const windSpeedKmh = Number(cur.wind_speed_10m ?? 8);
        const condition = classifyWmoWeatherCode(wmoCode, precipitationMm, cloudCover, humidity);
        data = {
          condition,
          labelId: WEATHER_LABELS_ID[condition],
          temperatureC,
          humidity,
          precipitationMm,
          cloudCover,
          windSpeedKmh,
          wmoCode,
          locationName: cityName,
          isFallback: false,
          updatedAt: new Date().toISOString(),
        };
      }

      if (reqId !== weatherRequestIdRef.current) return;
      setLiveWeatherReport(data);
    } catch (err) {
      if (controller.signal.aborted || reqId !== weatherRequestIdRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setLiveWeatherReport({
        ...buildSyntheticWeatherReport('mist', null),
        locationName: cityName,
        isFallback: true,
      });
    } finally {
      if (reqId === weatherRequestIdRef.current) {
        setWeatherLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const defCity = WEATHER_CITY_PRESETS[0];
    fetchLocalWeather(defCity.lat, defCity.lon, defCity.name);
    return () => {
      weatherRequestIdRef.current += 1;
      weatherAbortRef.current?.abort();
      weatherAbortRef.current = null;
    };
  }, [fetchLocalWeather]);

  // Mount Three.js scene and procedural audio once (before effects syncing into them)
  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    const audio = new AmbientHouseAudio();
    audio.setPaused(!initialAutostart);
    audioRef.current = audio;

    const ctrl = new HouseSceneController(
      mountEl,
      {
        onRoomChange: (room) => setCurrentRoom(room),
        onLampStateChange: (count, hovered) => {
          setActiveLampsCount(count);
          setHoveredLampLabel(hovered);
        },
        onZoomChange: (snap) => {
          isZoomedInRef.current = snap.isZoomedIn;
          setZoomSnapshot(snap);
        },
      },
      audio,
      initialAutostart ? 'playing' : 'title',
    );
    sceneCtrlRef.current = ctrl;

    return () => {
      ctrl.dispose();
      sceneCtrlRef.current = null;
      audio.dispose();
      audioRef.current = null;
    };
  }, [initialAutostart]);

  // Sync active weather report into Three.js controller whenever it updates
  useEffect(() => {
    sceneCtrlRef.current?.setWeatherReport(activeWeatherReport);
  }, [activeWeatherReport]);

  // Mirror shell state onto document.body.dataset.state
  useEffect(() => {
    document.body.dataset.state = shellState;
  }, [shellState]);

  // Keep procedural audio paused whenever on title, paused, or inside Genie 4 modal
  useEffect(() => {
    audioRef.current?.setPaused(shellState !== 'playing' || genieModalOpen);
  }, [shellState, genieModalOpen]);

  const handleStartHouse = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    document.body.dataset.state = 'playing';
    shellStateRef.current = 'playing';
    setShellState('playing');
    audioRef.current?.setPaused(false);
    audioRef.current?.start();
    sceneCtrlRef.current?.setMode('playing');
  }, []);

  const handleSelectPreset = useCallback((presetId: LightingPresetId) => {
    const def = LIGHTING_PRESETS.find((p) => p.id === presetId);
    if (!def) return;
    setSelectedPreset(presetId);
    setTimeMinutes(def.timeMinutes);
    setVignetteStrength(def.defaultVignette);
    sceneCtrlRef.current?.setTimeMinutes(def.timeMinutes);
    audioRef.current?.setPreset(presetId);
  }, []);

  const handleChangeTimeMinutes = useCallback((mins: number) => {
    setTimeMinutes(mins);
    const evalState = evaluateAtmosphere(mins);
    setSelectedPreset(evalState.presetMatch);
    sceneCtrlRef.current?.setTimeMinutes(mins);
    audioRef.current?.setPreset(evalState.presetMatch);
  }, []);

  const handleToggleBlinds = useCallback(() => {
    const next = !blindsOpenRef.current;
    blindsOpenRef.current = next;
    setBlindsOpen(next);
    sceneCtrlRef.current?.setBlindsOpen(next);
  }, []);

  const handleToggleNearestLamp = useCallback(() => {
    sceneCtrlRef.current?.toggleNearestLamp();
  }, []);

  const handleSelectRoom = useCallback((roomId: RoomId) => {
    sceneCtrlRef.current?.goToRoom(roomId, false);
  }, []);

  const handleSelectCity = useCallback(
    (cityId: string) => {
      const found = WEATHER_CITY_PRESETS.find((c) => c.id === cityId);
      if (!found) return;
      setSelectedCityId(cityId);
      setWeatherMode('live');
      fetchLocalWeather(found.lat, found.lon, found.name);
    },
    [fetchLocalWeather],
  );

  const handleRequestGpsWeather = useCallback(() => {
    if (!navigator.geolocation) return;
    weatherAbortRef.current?.abort();
    weatherAbortRef.current = null;
    const gpsReqId = ++weatherRequestIdRef.current;
    setWeatherLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (gpsReqId !== weatherRequestIdRef.current) return;
        setSelectedCityId('gps');
        setWeatherMode('live');
        fetchLocalWeather(pos.coords.latitude, pos.coords.longitude, 'Lokasi GPS');
      },
      () => {
        if (gpsReqId !== weatherRequestIdRef.current) return;
        setWeatherLoading(false);
      },
      { timeout: 5000 },
    );
  }, [fetchLocalWeather]);

  const handleQuickZoomToggle = useCallback(() => {
    if (isZoomedInRef.current) {
      sceneCtrlRef.current?.resetZoom();
    } else {
      sceneCtrlRef.current?.setZoomTarget(DEFAULT_HOLD_ZOOM_MULT);
    }
  }, []);

  const handleStepZoom = useCallback((delta: number) => {
    sceneCtrlRef.current?.stepZoom(delta);
  }, []);

  const handleResetZoom = useCallback(() => {
    sceneCtrlRef.current?.resetZoom();
  }, []);

  const handleToggleCollapse = useCallback(() => {
    setDockCollapsed((prev) => !prev);
  }, []);

  const handleToggleHandycamHud = useCallback(() => {
    setHandycamHudOpen((prev) => !prev);
  }, []);

  const handleOpenGenieModal = useCallback(() => {
    sceneCtrlRef.current?.setMode('paused');
    audioRef.current?.setPaused(true);
    setGenieModalOpen(true);
  }, []);

  const handleCloseGenieModal = useCallback(() => {
    setGenieModalOpen(false);
    if (shellStateRef.current === 'playing') {
      sceneCtrlRef.current?.setMode('playing');
      // Audio resumes via the [shellState, genieModalOpen] effect right after
      // GenieWorldModal unmounts and detaches its WebRTC <video> stream.
    }
  }, []);

  const handleGetSourceCanvas = useCallback(
    () => sceneCtrlRef.current?.renderFreshCanvas() ?? null,
    [],
  );

  const handleResume = useCallback(() => {
    shellStateRef.current = 'playing';
    setShellState('playing');
    sceneCtrlRef.current?.setMode('playing');
    audioRef.current?.setPaused(false);
  }, []);

  const handleResetPosition = useCallback(() => {
    sceneCtrlRef.current?.resetZoom();
    sceneCtrlRef.current?.goToRoom('living', true);
    shellStateRef.current = 'playing';
    setShellState('playing');
    sceneCtrlRef.current?.setMode('playing');
    audioRef.current?.setPaused(false);
  }, []);

  const handleReturnTitle = useCallback(() => {
    sceneCtrlRef.current?.resetZoom();
    setHoveredLampLabel(null);
    shellStateRef.current = 'title';
    setShellState('title');
    sceneCtrlRef.current?.setMode('title');
    audioRef.current?.setPaused(true);
  }, []);

  const handleToggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    audioRef.current?.setMuted(next);
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (genieModalOpen) {
        if (e.code === 'Escape' && !e.repeat) {
          e.preventDefault();
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          handleCloseGenieModal();
        }
        return;
      }

      if (e.repeat) {
        return;
      }

      const isFormTarget =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement;
      if (isFormTarget) {
        if (e.code === 'Escape') {
          e.preventDefault();
          (e.target as HTMLElement).blur();
        } else {
          return;
        }
      }

      if (shellStateRef.current === 'title') {
        if (e.code === 'Enter' || e.code === 'Space') {
          if (e.target instanceof HTMLButtonElement) {
            return;
          }
          e.preventDefault();
          handleStartHouse();
        }
        return;
      }

      if (
        shellStateRef.current === 'playing' &&
        (e.code === 'KeyW' ||
          e.code === 'KeyA' ||
          e.code === 'KeyS' ||
          e.code === 'KeyD' ||
          e.code === 'ArrowUp' ||
          e.code === 'ArrowDown' ||
          e.code === 'ArrowLeft' ||
          e.code === 'ArrowRight' ||
          e.code === 'KeyE' ||
          e.code === 'KeyB')
      ) {
        audioRef.current?.start();
      }

      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        const next: ShellState = shellStateRef.current === 'playing' ? 'paused' : 'playing';
        shellStateRef.current = next;
        setShellState(next);
        sceneCtrlRef.current?.setMode(next);
        audioRef.current?.setPaused(next !== 'playing');
      } else if (e.code === 'KeyH' && shellStateRef.current === 'playing') {
        setDockCollapsed((prev) => !prev);
      } else if (e.code === 'KeyB' && shellStateRef.current === 'playing') {
        handleToggleBlinds();
      } else if (e.code === 'KeyV' && shellStateRef.current === 'playing') {
        setHandycamHudOpen((prev) => !prev);
      } else if (e.code === 'KeyM') {
        handleToggleMute();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    genieModalOpen,
    handleCloseGenieModal,
    handleStartHouse,
    handleToggleBlinds,
    handleToggleMute,
  ]);

  const effectiveVignette = Math.min(0.98, vignetteStrength + zoomSnapshot.extraVignette);
  const vignetteCss = useMemo(
    () => buildVignetteGradient(effectiveVignette, atmosphere.vignetteTintRgba),
    [effectiveVignette, atmosphere.vignetteTintRgba],
  );
  const handycamVisible =
    shellState === 'playing' &&
    !genieModalOpen &&
    (zoomSnapshot.isZoomedIn || handycamHudOpen);
  const pauseModalOpen = shellState === 'paused' && !genieModalOpen;
  const dockZoomMultiplier = Number(zoomSnapshot.zoomMultiplier.toFixed(1));

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#05070c]">
      {/* Isolated Three.js WebGL Canvas Mount */}
      <div
        ref={canvasMountRef}
        data-testid="house-3d-canvas"
        className="fixed inset-0 w-full h-full z-0"
      />

      {/* Cinematic Optical Radial Vignette Overlay (tightens naturally on Handycam zoom) */}
      <div
        data-testid="vignette-overlay"
        className="fixed inset-0 z-10 pointer-events-none transition-opacity duration-200"
        style={{ background: vignetteCss }}
      />

      {/* Outlast / OptiFine Handycam Optical Viewfinder Overlay */}
      {handycamVisible && (
        <HandycamOverlay
          visible
          dockCollapsed={dockCollapsed}
          zoom={zoomSnapshot}
          weather={activeWeatherReport}
          formattedTime={atmosphere.formattedTime}
          onStepZoom={handleStepZoom}
          onResetZoom={handleResetZoom}
        />
      )}

      {/* Title Screen */}
      {shellState === 'title' && (
        <TitleScreenOverlay
          selectedPreset={selectedPreset}
          onSelectPreset={handleSelectPreset}
          onStart={handleStartHouse}
        />
      )}

      {/* Playing Perimeter HUD */}
      {shellState !== 'title' && (
        <>
          {/* Top-Left Quiet Diegetic Room, Time & Live Weather Readout */}
          <div className="fixed top-4 left-5 z-20 pointer-events-none max-w-[calc(100vw-118px)] sm:max-w-md">
            <div
              className="flex items-baseline gap-2.5"
              style={{ textShadow: '0 2px 10px rgba(0, 0, 0, 0.9)' }}
            >
              <span className="font-mono-tabular text-2xl sm:text-[28px] font-medium text-[#f2f6fd] tracking-tight">
                {atmosphere.formattedTime}
              </span>
              <span className="text-sm font-semibold text-[#d3dff5]">
                {currentRoom.name}
              </span>
            </div>
            <p
              className="text-xs text-[#9cb0d4] mt-0.5"
              style={{ textShadow: '0 1px 6px rgba(0, 0, 0, 0.95)' }}
            >
              {atmosphere.phaseLabel}
              {activeWeatherReport
                ? ` · ${activeWeatherReport.labelId} ${Math.round(activeWeatherReport.temperatureC)}°C (${activeWeatherReport.locationName})`
                : ''}{' '}
              · {currentRoom.subtitle}
            </p>
          </div>

          {/* Center Interactive Lamp Hover Prompt */}
          {hoveredLampLabel && shellState === 'playing' && !genieModalOpen && (
            <div className="fixed left-1/2 top-1/2 -translate-x-1/2 translate-y-5 z-20 pointer-events-none px-3 py-1 rounded-md bg-[#090d17]/90 border border-white/14 text-xs text-[#f2f6fd]">
              Klik atau tekan [E] · {hoveredLampLabel}
            </div>
          )}

          {/* Top-Right Compact SVG Utility Buttons (Mute [M], Pause [P]) */}
          <div className="fixed top-4 right-5 z-20 flex items-center gap-2 pointer-events-auto">
            <button
              type="button"
              tabIndex={-1}
              aria-label={muted ? 'Nyalakan Suara [M]' : 'Bisukan Suara [M]'}
              onClick={(e) => {
                e.currentTarget.blur();
                handleToggleMute();
              }}
              className="w-10 h-10 rounded-lg bg-[#090d17]/90 hover:bg-[#141d33] border border-white/12 flex items-center justify-center text-[#d8e2f7] transition-colors cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="1.8">
                <path d="M11 5L6 9H2v6h4l5 4V5z" strokeLinejoin="round" />
                {muted ? (
                  <path d="M22 9l-6 6M16 9l6 6" strokeLinecap="round" />
                ) : (
                  <path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" strokeLinecap="round" />
                )}
              </svg>
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Jeda Eksplorasi [P]"
              onClick={(e) => {
                e.currentTarget.blur();
                shellStateRef.current = 'paused';
                setShellState('paused');
                sceneCtrlRef.current?.setMode('paused');
                audioRef.current?.setPaused(true);
              }}
              className="w-10 h-10 rounded-lg bg-[#090d17]/90 hover:bg-[#141d33] border border-white/12 flex items-center justify-center text-[#d8e2f7] transition-colors cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current">
                <rect x="6" y="5" width="4" height="14" rx="1" />
                <rect x="14" y="5" width="4" height="14" rx="1" />
              </svg>
            </button>
          </div>

          {/* Unified Collapsible Bottom Control Dock */}
          <BottomControlDock
            atmosphere={atmosphere}
            timeMinutes={timeMinutes}
            vignetteStrength={vignetteStrength}
            blindsOpen={blindsOpen}
            activeLampsCount={activeLampsCount}
            currentRoomId={currentRoom.id}
            dockCollapsed={dockCollapsed}
            weatherMode={weatherMode}
            selectedCityId={selectedCityId}
            activeWeather={activeWeatherReport}
            weatherLoading={weatherLoading}
            handycamHudOpen={handycamHudOpen}
            zoomMultiplier={dockZoomMultiplier}
            isZoomedIn={zoomSnapshot.isZoomedIn}
            onToggleCollapse={handleToggleCollapse}
            onSelectPreset={handleSelectPreset}
            onChangeTimeMinutes={handleChangeTimeMinutes}
            onChangeVignette={setVignetteStrength}
            onToggleBlinds={handleToggleBlinds}
            onToggleNearestLamp={handleToggleNearestLamp}
            onSelectRoom={handleSelectRoom}
            onChangeWeatherMode={setWeatherMode}
            onSelectCity={handleSelectCity}
            onRequestGpsWeather={handleRequestGpsWeather}
            onToggleHandycamHud={handleToggleHandycamHud}
            onQuickZoomToggle={handleQuickZoomToggle}
            onOpenGenieModal={handleOpenGenieModal}
          />
        </>
      )}

      {/* Pause Modal */}
      {pauseModalOpen && (
        <PauseModal
          isOpen
          formattedTime={atmosphere.formattedTime}
          phaseLabel={atmosphere.phaseLabel}
          roomName={currentRoom.name}
          vignettePercent={Math.round(effectiveVignette * 100)}
          activeLampsCount={activeLampsCount}
          onResume={handleResume}
          onResetPosition={handleResetPosition}
          onReturnTitle={handleReturnTitle}
        />
      )}

      {/* Genie 4 Real-Time Interactive World Modal */}
      {genieModalOpen && (
        <GenieWorldModal
          isOpen
          preset={atmosphere.presetMatch}
          roomName={currentRoom.name}
          blindsOpen={blindsOpen}
          vignetteStrength={effectiveVignette}
          vignetteTintRgba={atmosphere.vignetteTintRgba}
          getSourceCanvas={handleGetSourceCanvas}
          onClose={handleCloseGenieModal}
        />
      )}
    </main>
  );
}
