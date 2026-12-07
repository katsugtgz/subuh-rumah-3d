import React from 'react';
import {
  AtmosphereState,
  LIGHTING_PRESETS,
  LightingPresetId,
} from '../world/lightingModel';
import {
  LiveWeatherReport,
  WEATHER_CITY_PRESETS,
  WeatherControlMode,
} from '../world/weatherModel';
import { ROOM_VANTAGES, RoomId } from '../world/houseLayout';

interface BottomControlDockProps {
  atmosphere: AtmosphereState;
  timeMinutes: number;
  vignetteStrength: number;
  blindsOpen: boolean;
  activeLampsCount: number;
  currentRoomId: RoomId;
  dockCollapsed: boolean;
  weatherMode: WeatherControlMode;
  selectedCityId: string;
  activeWeather: LiveWeatherReport | null;
  weatherLoading: boolean;
  handycamHudOpen: boolean;
  zoomMultiplier: number;
  isZoomedIn: boolean;
  onToggleCollapse: () => void;
  onSelectPreset: (preset: LightingPresetId) => void;
  onChangeTimeMinutes: (minutes: number) => void;
  onChangeVignette: (strength: number) => void;
  onToggleBlinds: () => void;
  onToggleNearestLamp: () => void;
  onSelectRoom: (roomId: RoomId) => void;
  onChangeWeatherMode: (mode: WeatherControlMode) => void;
  onSelectCity: (cityId: string) => void;
  onRequestGpsWeather: () => void;
  onToggleHandycamHud: () => void;
  onQuickZoomToggle: () => void;
  onOpenGenieModal: () => void;
}

const COMPACT_PRESET_LABELS: Record<LightingPresetId, string> = {
  subuh: 'Subuh',
  pagi: 'Pagi',
  sore: 'Sore',
};

const COMPACT_ROOM_LABELS: Record<RoomId, string> = {
  living: 'R. Tamu',
  hallway: 'Lorong',
  bedroom: 'Kamar Tidur',
  dining: 'R. Makan',
  foyer: 'Tangga',
  upstairs: 'Lantai 2',
  study: 'R. Belajar',
};

const WEATHER_MODES: Array<{ id: WeatherControlMode; label: string }> = [
  { id: 'live', label: 'Cuaca Live' },
  { id: 'clear', label: 'Cerah' },
  { id: 'mist', label: 'Kabut' },
  { id: 'rain', label: 'Hujan' },
  { id: 'storm', label: 'Badai' },
];

export const BottomControlDock: React.FC<BottomControlDockProps> = React.memo(({
  atmosphere,
  timeMinutes,
  vignetteStrength,
  blindsOpen,
  activeLampsCount,
  currentRoomId,
  dockCollapsed,
  weatherMode,
  selectedCityId,
  activeWeather,
  weatherLoading,
  handycamHudOpen,
  zoomMultiplier,
  isZoomedIn,
  onToggleCollapse,
  onSelectPreset,
  onChangeTimeMinutes,
  onChangeVignette,
  onToggleBlinds,
  onToggleNearestLamp,
  onSelectRoom,
  onChangeWeatherMode,
  onSelectCity,
  onRequestGpsWeather,
  onToggleHandycamHud,
  onQuickZoomToggle,
  onOpenGenieModal,
}) => {
  return (
    <div
      className="fixed bottom-3 left-1/2 -translate-x-1/2 z-20 w-[min(94vw,900px)] max-w-full pointer-events-none flex flex-col items-center"
      aria-label="Panel kontrol pencahayaan, cuaca, kamera, dan ruangan"
    >
      {/* Collapse / Expand Cinema Mode Toggle Tab */}
      <button
        type="button"
        aria-expanded={!dockCollapsed}
        onClick={(e) => {
          e.currentTarget.blur();
          onToggleCollapse();
        }}
        className="pointer-events-auto mb-1.5 px-3 py-1 rounded-md bg-[#090d17]/92 border border-white/12 text-xs font-medium text-[#b9c6df] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-md"
      >
        {dockCollapsed ? '▴ Tampilkan Kontrol [H]' : '▾ Sembunyikan Panel [H]'}
      </button>

      {/* Main Responsive Contained Dock (2 Minimalist Rows, Zero Overflow) */}
      <div
        aria-hidden={dockCollapsed}
        inert={dockCollapsed ? true : undefined}
        className={`w-full max-w-full box-border overflow-hidden rounded-xl bg-[#090d17]/94 border border-white/12 shadow-2xl transition-all duration-200 ${
          dockCollapsed
            ? 'opacity-0 translate-y-6 pointer-events-none max-h-0 p-0 border-0'
            : 'opacity-100 translate-y-0 pointer-events-auto p-2.5 sm:px-3.5 sm:py-2.5'
        }`}
      >
        {/* Row 1: Lighting Presets + Time & Vignette Sliders + Minimalist Weather */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pb-2 border-b border-white/10">
          {/* Preset Switcher + Sliders */}
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div
              className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[#111829] border border-white/8 shrink-0"
              role="group"
              aria-label="Preset waktu pencahayaan"
            >
              {LIGHTING_PRESETS.map((p) => {
                const isSelected =
                  atmosphere.presetMatch === p.id &&
                  Math.abs(timeMinutes - p.timeMinutes) < 42;
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-label={p.label}
                    aria-pressed={isSelected}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onSelectPreset(p.id);
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isSelected
                        ? p.id === 'subuh'
                          ? 'bg-[#284f9e] text-white'
                          : p.id === 'pagi'
                            ? 'bg-[#946424] text-white'
                            : 'bg-[#99481e] text-white'
                        : 'text-[#9fb0cf] hover:text-white'
                    }`}
                  >
                    {COMPACT_PRESET_LABELS[p.id]}
                  </button>
                );
              })}
            </div>

            {/* Time Slider */}
            <div className="flex items-center gap-1.5 shrink-0">
              <label
                htmlFor="house-time-slider"
                className="text-xs text-[#c7d5ef] whitespace-nowrap shrink-0 font-mono-tabular"
              >
                {atmosphere.formattedTime}
              </label>
              <input
                id="house-time-slider"
                type="range"
                min={270}
                max={1100}
                step={5}
                value={Math.round(timeMinutes)}
                onChange={(e) => onChangeTimeMinutes(Number(e.target.value))}
                onPointerUp={(e) => e.currentTarget.blur()}
                onKeyUp={(e) => e.currentTarget.blur()}
                className="time-slider w-20 sm:w-24"
                aria-label="Geser waktu dari Subuh 04:30 hingga Petang 18:20"
              />
            </div>

            {/* Vignette Slider */}
            <div className="flex items-center gap-1.5 shrink-0">
              <label
                htmlFor="vignette-slider"
                className="text-xs text-[#9fb0cf] whitespace-nowrap shrink-0 font-mono-tabular"
              >
                Vig {Math.round(vignetteStrength * 100)}%
              </label>
              <input
                id="vignette-slider"
                type="range"
                min={0}
                max={100}
                step={2}
                value={Math.round(vignetteStrength * 100)}
                onChange={(e) => onChangeVignette(Number(e.target.value) / 100)}
                onPointerUp={(e) => e.currentTarget.blur()}
                onKeyUp={(e) => e.currentTarget.blur()}
                className="time-slider w-16 sm:w-20"
                aria-label="Intensitas efek gelap tepi vignette"
              />
            </div>
          </div>

          {/* Minimalist Real-Time Weather Strip */}
          <div className="flex items-center gap-1.5 flex-wrap min-w-0 max-w-full">
            <span className="text-xs text-[#b8cae8] font-mono-tabular whitespace-nowrap shrink-0">
              {weatherLoading
                ? '...'
                : activeWeather
                  ? `${Math.round(activeWeather.temperatureC)}°C`
                  : '24°C'}
            </span>

            <select
              id="weather-city-select"
              value={selectedCityId}
              onChange={(e) => {
                const val = e.target.value;
                e.currentTarget.blur();
                if (val === 'gps') {
                  onRequestGpsWeather();
                } else {
                  onSelectCity(val);
                }
              }}
              aria-label="Pilih lokasi cuaca real-time"
              className="px-2 py-1 rounded-md bg-[#121a2c] border border-white/10 text-xs text-[#dce7fb] cursor-pointer"
            >
              {WEATHER_CITY_PRESETS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="gps">Lokasi GPS</option>
            </select>

            <select
              id="weather-mode-select"
              value={weatherMode}
              onChange={(e) => {
                const mode = e.target.value as WeatherControlMode;
                e.currentTarget.blur();
                onChangeWeatherMode(mode);
              }}
              aria-label="Mode efek cuaca"
              className="px-2 py-1 rounded-md bg-[#121a2c] border border-white/10 text-xs text-[#dce7fb] cursor-pointer"
            >
              {WEATHER_MODES.map((wm) => (
                <option key={wm.id} value={wm.id}>
                  {wm.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Row 2: Simple Room Navigation + Contained Action Controls */}
        <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2 pt-2">
          {/* 7 Concise Room Buttons */}
          <div
            className="flex flex-wrap items-center gap-1 min-w-0 max-w-full"
            role="navigation"
            aria-label="Pindah sudut pandang ruangan"
          >
            {ROOM_VANTAGES.map((room) => {
              const active = room.id === currentRoomId;
              return (
                <button
                  key={room.id}
                  type="button"
                  aria-label={room.name}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSelectRoom(room.id);
                  }}
                  className={`px-2 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white/16 text-white border border-white/20'
                      : 'text-[#9fb0cf] hover:text-white hover:bg-white/6 border border-transparent'
                  }`}
                >
                  {COMPACT_ROOM_LABELS[room.id]}
                </button>
              );
            })}
          </div>

          {/* Quick Interactive Toggles (100% contained, wraps cleanly on narrow screens) */}
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5 min-w-0 max-w-full">
            <button
              type="button"
              aria-pressed={blindsOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleBlinds();
              }}
              className="px-2 py-1 rounded-md bg-[#141c2f] hover:bg-[#1c2742] border border-white/10 text-xs font-medium text-[#d4def2] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {blindsOpen ? 'Tirai [B]' : 'Tirai Tutup [B]'}
            </button>

            <button
              type="button"
              aria-pressed={activeLampsCount > 0}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleNearestLamp();
              }}
              className={`px-2 py-1 rounded-md border text-xs font-medium font-mono-tabular transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeLampsCount > 0
                  ? 'bg-[#593a18] border-[#d99343]/45 text-[#ffdfa8]'
                  : 'bg-[#141c2f] hover:bg-[#1c2742] border-white/10 text-[#d4def2]'
              }`}
            >
              Lampu [E] · {activeLampsCount}
            </button>

            <button
              type="button"
              aria-pressed={isZoomedIn}
              onClick={(e) => {
                e.currentTarget.blur();
                onQuickZoomToggle();
              }}
              className={`px-2 py-1 rounded-md border text-xs font-medium font-mono-tabular transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isZoomedIn
                  ? 'bg-[#213b6b] border-[#7aa7f7]/45 text-white'
                  : 'bg-[#141c2f] hover:bg-[#1c2742] border-white/10 text-[#d4def2]'
              }`}
              title="Tahan C, Klik Kanan, atau Scroll Mouse untuk Zoom"
            >
              Zoom {zoomMultiplier.toFixed(1)}x [C]
            </button>

            <button
              type="button"
              aria-label="Handycam [V]"
              aria-pressed={handycamHudOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleHandycamHud();
              }}
              className={`px-2 py-1 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                handycamHudOpen
                  ? 'bg-white/16 border-white/25 text-white'
                  : 'bg-[#141c2f] hover:bg-[#1c2742] border-white/10 text-[#b9c8e4]'
              }`}
            >
              Cam [V]
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onOpenGenieModal();
              }}
              className="px-2.5 py-1 rounded-md bg-[#dde7fb] hover:bg-white text-[#091122] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Genie 4
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

BottomControlDock.displayName = 'BottomControlDock';
