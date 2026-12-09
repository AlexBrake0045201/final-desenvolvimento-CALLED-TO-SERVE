import { Camera, EyeOff, Gauge, Mountain, X } from 'lucide-react';
import { PhotoCaptureResult, PhotoModeUiState } from '../game/engine';

interface PhotoModeHudProps {
  state: PhotoModeUiState;
  captureNotice: PhotoCaptureResult | null;
  onCapture: () => void;
  onHideHud: () => void;
  onExit: () => void;
}

export function PhotoModeHud({
  state,
  captureNotice,
  onCapture,
  onHideHud,
  onExit,
}: PhotoModeHudProps) {
  return (
    <div className="pointer-events-none absolute inset-0 z-20 select-none">
      {/* Subtle Viewfinder Corner Brackets */}
      <div className="absolute top-4 left-4 h-5 w-5 border-t border-l border-white/30" />
      <div className="absolute top-4 right-4 h-5 w-5 border-t border-r border-white/30" />
      <div className="absolute bottom-4 left-4 h-5 w-5 border-b border-l border-white/30" />
      <div className="absolute bottom-4 right-4 h-5 w-5 border-b border-r border-white/30" />

      {/* Top-Left Photo Mode Telemetry Bar */}
      <div className="pointer-events-auto absolute top-5 left-5 flex items-center gap-4 rounded-lg border border-white/12 bg-[#10141b]/88 px-4 py-2.5 shadow-lg">
        <div className="flex items-center gap-2">
          <Camera className="h-4 w-4 text-[#e8c678]" />
          <span className="font-display text-sm font-semibold tracking-wider text-[#f4efe4] whitespace-nowrap">
            MODO FOTOGRAFIA
          </span>
        </div>

        <div className="h-4 w-px bg-white/15" aria-hidden="true" />

        <div className="flex items-center gap-4 text-xs text-[#d6d0c4] tabular-nums">
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <Mountain className="h-3.5 w-3.5 text-[#e8c678]" />
            <span className="text-[#9fa7b3]">Altitude</span>
            <strong className="font-semibold text-[#f4efe4]">
              {state.altitude.toFixed(1)} m
            </strong>
          </div>

          <span aria-hidden="true" className="text-white/25">
            ·
          </span>

          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <Gauge className="h-3.5 w-3.5 text-[#e8c678]" />
            <span className="text-[#9fa7b3]">Velocidade</span>
            <strong className="font-semibold text-[#f4efe4]">
              {state.targetSpeed.toFixed(1)} m/s
            </strong>
            {state.isBoosting && (
              <span className="text-[11px] font-semibold text-[#e8c678]">· Turbo</span>
            )}
          </div>
        </div>
      </div>

      {/* Top-Right Quick Exit Button */}
      <div className="pointer-events-auto absolute top-5 right-5 flex items-center gap-2">
        <button
          type="button"
          onClick={onExit}
          aria-label="Sair do modo fotografia"
          className="flex items-center gap-1.5 rounded-lg border border-white/12 bg-[#10141b]/88 px-3 py-2 text-xs font-medium text-[#e6dfd2] transition-colors hover:bg-[#19202b] hover:text-white cursor-pointer whitespace-nowrap shrink-0 shadow-lg focus-visible:outline-2 focus-visible:outline-[#e8c678]"
        >
          <X className="h-3.5 w-3.5 text-[#e8c678]" />
          <span>Sair (F6)</span>
        </button>
      </div>

      {/* Saved PNG Toast Feedback */}
      {captureNotice && (
        <div className="pointer-events-none absolute top-18 left-1/2 -translate-x-1/2 rounded-lg border border-[#e8c678]/40 bg-[#10141b]/92 px-4 py-2 text-xs text-[#f4efe4] shadow-lg whitespace-nowrap tabular-nums">
          <span className="font-semibold text-[#e8c678]">Foto salva</span>
          <span aria-hidden="true" className="mx-2 text-white/30">
            ·
          </span>
          <span>{captureNotice.filename}</span>
          <span aria-hidden="true" className="mx-2 text-white/30">
            ·
          </span>
          <span className="text-[#b8c0cc]">
            {captureNotice.width} × {captureNotice.height}
          </span>
        </div>
      )}

      {/* Bottom-Center Photo Mode Controls Dock */}
      <div className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1.5 max-w-[95vw]">
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={onCapture}
            className="flex items-center gap-2 rounded-md bg-[#e8c678] px-4 py-1.5 text-xs font-semibold text-[#11151b] transition-colors hover:bg-[#f1d38d] cursor-pointer whitespace-nowrap shrink-0 shadow-lg focus-visible:outline-2 focus-visible:outline-white"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Capturar Foto (F12)</span>
          </button>

          <button
            type="button"
            onClick={onHideHud}
            className="flex items-center gap-1.5 rounded-md border border-white/12 bg-[#10141b]/88 px-3 py-1.5 text-xs font-medium text-[#d8d2c5] transition-colors hover:bg-[#19202b] hover:text-white cursor-pointer whitespace-nowrap shrink-0 shadow-lg focus-visible:outline-2 focus-visible:outline-[#e8c678]"
          >
            <EyeOff className="h-3.5 w-3.5 text-[#e8c678]" />
            <span>Ocultar HUD (H)</span>
          </button>
        </div>

        <div className="hidden sm:flex pointer-events-auto flex-wrap items-center justify-center gap-x-3.5 gap-y-1 rounded-lg border border-white/12 bg-[#10141b]/88 px-4 py-2 text-xs text-[#dfd9cc] shadow-lg">
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">WASD</strong> Voar
          </span>
          <span aria-hidden="true" className="text-white/25">
            ·
          </span>
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">Espaço</strong> Subir
          </span>
          <span aria-hidden="true" className="text-white/25">
            ·
          </span>
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">Ctrl</strong> Descer
          </span>
          <span aria-hidden="true" className="text-white/25">
            ·
          </span>
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">Shift</strong> Turbo
          </span>
          <span aria-hidden="true" className="text-white/25">
            ·
          </span>
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">Mouse</strong> Olhar
          </span>
          <span aria-hidden="true" className="text-white/25">
            ·
          </span>
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">Scroll</strong> Velocidade
          </span>
          <span aria-hidden="true" className="text-white/25">
            ·
          </span>
          <span className="whitespace-nowrap">
            <strong className="font-semibold text-[#e8c678]">H</strong> Ocultar HUD
          </span>
        </div>
      </div>
    </div>
  );
}
