import React from 'react';
import {
  HandycamZoomSnapshot,
  LiveWeatherReport,
  MAX_ZOOM_MULT,
  MIN_ZOOM_MULT,
} from '../world/weatherModel';

interface HandycamOverlayProps {
  visible: boolean;
  dockCollapsed: boolean;
  zoom: HandycamZoomSnapshot;
  weather: LiveWeatherReport | null;
  formattedTime: string;
  onStepZoom: (delta: number) => void;
  onResetZoom: () => void;
}

export const HandycamOverlay: React.FC<HandycamOverlayProps> = React.memo(({
  visible,
  dockCollapsed,
  zoom,
  weather,
  formattedTime,
  onStepZoom,
  onResetZoom,
}) => {
  if (!visible) return null;

  const progressPct = Math.round(
    ((zoom.zoomMultiplier - MIN_ZOOM_MULT) / (MAX_ZOOM_MULT - MIN_ZOOM_MULT)) * 100,
  );

  const bottomBracketClass = dockCollapsed ? 'bottom-10' : 'bottom-36';
  const bottomStampClass = dockCollapsed ? 'bottom-11' : 'bottom-[148px]';

  return (
    <div
      data-testid="handycam-overlay"
      className="fixed inset-0 z-15 pointer-events-none select-none"
      aria-label="Jendela bidik kamera Handycam"
    >
      {/* 4 Crisp Optical Viewfinder Corner Brackets positioned clear of Header & Bottom Dock */}
      <div
        aria-hidden="true"
        className="fixed top-24 left-5 sm:left-8 w-8 h-8 sm:w-9 sm:h-9 border-t-2 border-l-2 border-[#e2ecfc]/55"
      />
      <div
        aria-hidden="true"
        className="fixed top-24 right-5 sm:right-8 w-8 h-8 sm:w-9 sm:h-9 border-t-2 border-r-2 border-[#e2ecfc]/55"
      />
      <div
        aria-hidden="true"
        className={`fixed ${bottomBracketClass} left-5 sm:left-8 w-8 h-8 sm:w-9 sm:h-9 border-b-2 border-l-2 border-[#e2ecfc]/55 transition-all duration-200`}
      />
      <div
        aria-hidden="true"
        className={`fixed ${bottomBracketClass} right-5 sm:right-8 w-8 h-8 sm:w-9 sm:h-9 border-b-2 border-r-2 border-[#e2ecfc]/55 transition-all duration-200`}
      />

      {/* Subtle Center Focus Brackets */}
      <svg
        viewBox="0 0 120 60"
        className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-24 h-12"
        aria-hidden="true"
      >
        <path
          d="M 38 16 L 28 16 L 28 44 L 38 44 M 82 16 L 92 16 L 92 44 L 82 44"
          fill="none"
          stroke="rgba(226, 236, 252, 0.36)"
          strokeWidth="1.5"
        />
        <line
          x1="55"
          y1="30"
          x2="65"
          y2="30"
          stroke="rgba(226, 236, 252, 0.42)"
          strokeWidth="1.3"
        />
        <line
          x1="60"
          y1="25"
          x2="60"
          y2="35"
          stroke="rgba(226, 236, 252, 0.42)"
          strokeWidth="1.3"
        />
      </svg>

      {/* Top-Center Compact Optical Lens Readout + Interactive W/T Rocker */}
      <div className="fixed top-16 md:top-4 left-1/2 -translate-x-1/2 flex items-center gap-2.5 px-3 py-1 rounded-lg bg-[#070b14]/88 border border-white/15 text-xs text-[#dce7fb] shadow-lg pointer-events-auto max-w-[92vw]">
        <span className="font-mono-tabular font-semibold text-[#f1f6ff] whitespace-nowrap shrink-0">
          {zoom.zoomMultiplier.toFixed(1)}x
        </span>
        <span className="text-white/30" aria-hidden="true">
          ·
        </span>
        <span className="font-mono-tabular text-[#a9bce0] whitespace-nowrap shrink-0">
          {zoom.focalLengthMm}mm
        </span>

        {/* Optical W --- T Gauge */}
        <div className="hidden sm:flex items-center gap-1.5 w-28">
          <span className="text-[11px] font-mono-tabular text-[#8ca2cc]">W</span>
          <div className="relative flex-1 h-1.5 rounded-full bg-white/14 overflow-hidden">
            <div
              className="h-full bg-[#cfe0ff] transition-transform duration-75 origin-left"
              style={{ transform: `scaleX(${Math.max(0.06, progressPct / 100)})` }}
            />
          </div>
          <span className="text-[11px] font-mono-tabular text-[#8ca2cc]">T</span>
        </div>

        <div className="flex items-center gap-1 ml-1">
          <button
            type="button"
            aria-label="Perkecil zoom lensa"
            onClick={(e) => {
              e.currentTarget.blur();
              onStepZoom(-0.5);
            }}
            className="w-6 h-6 rounded bg-white/10 hover:bg-white/20 text-white font-mono-tabular text-xs flex items-center justify-center cursor-pointer transition-colors"
          >
            −
          </button>
          <button
            type="button"
            aria-label="Perbesar zoom lensa"
            onClick={(e) => {
              e.currentTarget.blur();
              onStepZoom(0.5);
            }}
            className="w-6 h-6 rounded bg-white/10 hover:bg-white/20 text-white font-mono-tabular text-xs flex items-center justify-center cursor-pointer transition-colors"
          >
            +
          </button>
          {zoom.isZoomedIn && (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onResetZoom();
              }}
              className="px-2 h-6 rounded bg-white/10 hover:bg-white/20 text-[#dbe7ff] font-mono-tabular text-[11px] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              Reset 1.0x
            </button>
          )}
        </div>
      </div>

      {/* Bottom-Right Diegetic Camcorder Timestamp & Weather Stamp (anchored cleanly above dock) */}
      <div
        className={`fixed right-12 ${bottomStampClass} hidden md:flex items-center gap-2 font-mono-tabular text-xs text-[#cad8f2]/85 transition-all duration-200`}
        style={{ textShadow: '0 1px 6px rgba(0, 0, 0, 0.95)' }}
      >
        <span>CAM · {formattedTime}</span>
        {weather && (
          <>
            <span aria-hidden="true">·</span>
            <span>
              {Math.round(weather.temperatureC)}°C {weather.labelId}
            </span>
          </>
        )}
      </div>
    </div>
  );
});

HandycamOverlay.displayName = 'HandycamOverlay';
