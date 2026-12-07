import React from 'react';
import { LIGHTING_PRESETS, LightingPresetId } from '../world/lightingModel';

interface TitleScreenOverlayProps {
  selectedPreset: LightingPresetId;
  onSelectPreset: (preset: LightingPresetId) => void;
  onStart: () => void;
}

export const TitleScreenOverlay: React.FC<TitleScreenOverlayProps> = React.memo(({
  selectedPreset,
  onSelectPreset,
  onStart,
}) => {
  const activePresetDef =
    LIGHTING_PRESETS.find((p) => p.id === selectedPreset) ?? LIGHTING_PRESETS[0];

  return (
    <div
      className="fixed inset-0 z-30 flex flex-col justify-between p-6 sm:p-12 pointer-events-none"
      style={{
        background:
          'linear-gradient(90deg, rgba(4, 7, 15, 0.86) 0%, rgba(4, 7, 15, 0.52) 48%, rgba(4, 7, 15, 0.12) 100%)',
      }}
    >
      {/* Top quiet atmospheric timestamp */}
      <div className="flex items-center gap-3 text-xs tracking-wide text-[#9db2d8]/85 font-mono-tabular">
        <span>{activePresetDef.shortTime} WIB</span>
        <span aria-hidden="true">·</span>
        <span>Eksplorasi Interior 3D &amp; Cahaya Jendela</span>
      </div>

      {/* Main negative-space left-third lockup */}
      <div className="max-w-lg pointer-events-auto my-auto">
        {/* Custom inline SVG emblem + display lockup */}
        <svg
          viewBox="0 0 420 112"
          className="w-full max-w-[390px] h-auto mb-4 overflow-visible"
          role="img"
          aria-label="Subuh — Rumah & Cahaya Vignette"
        >
          {/* Slatted Venetian window light icon */}
          <g transform="translate(2, 12)">
            <rect
              x="0"
              y="0"
              width="52"
              height="74"
              rx="2"
              fill="#0c1730"
              stroke="#6b96e8"
              strokeWidth="1.5"
            />
            <line x1="26" y1="3" x2="26" y2="71" stroke="#365899" strokeWidth="1.2" />
            {[10, 20, 30, 40, 50, 60].map((y) => (
              <rect
                key={y}
                x="5"
                y={y}
                width="42"
                height="4.5"
                fill={selectedPreset === 'subuh' ? '#588ef0' : selectedPreset === 'pagi' ? '#ffd27d' : '#ff8c42'}
                opacity={0.85 - y * 0.006}
              />
            ))}
          </g>

          <text
            x="70"
            y="56"
            fill="#f1f5fc"
            fontFamily="Fraunces, Georgia, serif"
            fontSize="54"
            fontWeight="600"
            letterSpacing="-0.02em"
          >
            Subuh
          </text>
          <text
            x="72"
            y="84"
            fill="#a7b8d6"
            fontFamily="Plus Jakarta Sans, sans-serif"
            fontSize="15"
            fontWeight="500"
            letterSpacing="0.03em"
          >
            Ruang Kenangan · Pagi Keemasan · Senja Sore
          </text>
        </svg>

        <p className="text-sm sm:text-[15px] leading-relaxed text-[#c6d1e6]/90 mb-6 max-w-[44ch]">
          Telusuri rumah dua lantai yang hening dengan bias biru tirai subuh saat bangun sekolah,
          cuaca lokal real-time, berkas sinar pagi keemasan, hingga bayangan hangat senja sore.
        </p>

        {/* Lighting mood selector before entering */}
        <div
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0b101d]/95 border border-white/12 mb-6"
          role="group"
          aria-label="Pilih waktu pencahayaan awal"
        >
          {LIGHTING_PRESETS.map((preset) => {
            const active = selectedPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={(e) => {
                  if (e.detail > 0) {
                    e.currentTarget.blur();
                  }
                  onSelectPreset(preset.id);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#254580] text-white shadow-sm'
                    : 'text-[#a3b1cc] hover:text-white'
                }`}
              >
                {preset.label} · {preset.shortTime}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-4">
          <button
            type="button"
            data-start="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStart();
            }}
            className="px-6 py-3 rounded-lg bg-[#e8eef9] text-[#09101f] font-semibold text-sm hover:bg-white transition-transform active:scale-[0.98] whitespace-nowrap shrink-0 cursor-pointer shadow-lg"
          >
            Masuk ke Rumah
          </button>
        </div>
      </div>

      {/* Single flat borderless inline control hint along bottom safe margin */}
      <div className="text-xs text-[#95a4c2]/85 tracking-wide">
        WASD Jalan · Geser Mouse Lihat · Tahan C / Klik Kanan / Scroll Zoom Handycam · E Lampu · B Tirai · Esc Jeda
      </div>
    </div>
  );
});

TitleScreenOverlay.displayName = 'TitleScreenOverlay';

