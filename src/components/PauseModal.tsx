import React from 'react';

interface PauseModalProps {
  isOpen: boolean;
  formattedTime: string;
  phaseLabel: string;
  roomName: string;
  vignettePercent: number;
  activeLampsCount: number;
  onResume: () => void;
  onResetPosition: () => void;
  onReturnTitle: () => void;
}

export const PauseModal: React.FC<PauseModalProps> = React.memo(({
  isOpen,
  formattedTime,
  phaseLabel,
  roomName,
  vignettePercent,
  activeLampsCount,
  onResume,
  onResetPosition,
  onReturnTitle,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-6 bg-[#04070f]/86"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pause-modal-title"
    >
      <div className="w-full max-w-md rounded-xl bg-[#0b101d] border border-white/14 p-6 shadow-2xl">
        <h2 id="pause-modal-title" className="font-display text-2xl font-semibold text-white mb-1">
          Eksplorasi Dijeda
        </h2>
        <p className="text-xs text-[#9db0d1] mb-5">
          {roomName} · {phaseLabel}
        </p>

        {/* 3 Tabular Stat Tiles */}
        <div className="grid grid-cols-3 gap-3 mb-6">
          <div className="p-3 rounded-lg bg-[#11192c] border border-white/8">
            <div className="text-[11px] text-[#8ca0c4] mb-1">Waktu</div>
            <div className="text-lg font-semibold text-white font-mono-tabular">
              {formattedTime}
            </div>
          </div>
          <div className="p-3 rounded-lg bg-[#11192c] border border-white/8">
            <div className="text-[11px] text-[#8ca0c4] mb-1">Vignette</div>
            <div className="text-lg font-semibold text-white font-mono-tabular">
              {vignettePercent}%
            </div>
          </div>
          <div className="p-3 rounded-lg bg-[#11192c] border border-white/8">
            <div className="text-[11px] text-[#8ca0c4] mb-1">Lampu</div>
            <div className="text-lg font-semibold text-white font-mono-tabular">
              {activeLampsCount}/4
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onResume();
            }}
            className="w-full py-2.5 px-4 rounded-lg bg-[#e6eefc] hover:bg-white text-[#091020] text-sm font-semibold transition-colors cursor-pointer"
          >
            Lanjutkan Eksplorasi
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onResetPosition();
            }}
            className="w-full py-2.5 px-4 rounded-lg bg-[#152038] hover:bg-[#1d2c4d] text-white text-sm font-medium transition-colors cursor-pointer"
          >
            Reset Posisi ke Ruang Tamu
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onReturnTitle();
            }}
            className="w-full py-2.5 px-4 rounded-lg bg-transparent hover:bg-white/6 border border-white/12 text-[#b3c2df] text-sm font-medium transition-colors cursor-pointer"
          >
            Kembali ke Layar Utama
          </button>
        </div>
      </div>
    </div>
  );
});

PauseModal.displayName = 'PauseModal';
