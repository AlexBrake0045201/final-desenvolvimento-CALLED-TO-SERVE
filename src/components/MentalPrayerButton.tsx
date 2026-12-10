import { Sparkles } from 'lucide-react';
import { PrayerUiState } from '../game/engine';

interface MentalPrayerButtonProps {
  prayerUi: PrayerUiState;
  spiritLevel: number;
  compact?: boolean;
  showShortcutBadge?: boolean;
  onTrigger: () => void;
}

export function MentalPrayerButton({
  prayerUi,
  spiritLevel,
  compact = false,
  showShortcutBadge = true,
  onTrigger,
}: MentalPrayerButtonProps) {
  const isFull = spiritLevel >= 100;
  const onCooldown = !prayerUi.isPraying && prayerUi.prayerCooldown > 0;
  const disabled = prayerUi.isPraying || onCooldown || isFull;

  const sizePx = compact ? 56 : 64;
  const strokeWidth = compact ? 3.5 : 4;
  const radius = (sizePx - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;

  const cooldownFraction = onCooldown
    ? Math.max(0, Math.min(1, prayerUi.prayerCooldown / 12.0))
    : 0;
  const activeFraction = prayerUi.isPraying
    ? Math.max(0, Math.min(1, prayerUi.prayerProgress))
    : 0;

  const activeOffset = circumference * (1 - activeFraction);
  const cooldownDeg = Math.round(cooldownFraction * 360);

  return (
    <div className="flex flex-col items-center gap-1 select-none">
      {prayerUi.isPraying && (
        <span
          className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold tracking-wide shadow-md whitespace-nowrap ${
            prayerUi.isMovingBonus
              ? 'border-[#e8c678]/65 bg-[#12161d]/92 text-[#fde7a9]'
              : 'border-sky-300/45 bg-[#12161d]/92 text-sky-200'
          }`}
        >
          {prayerUi.isMovingBonus ? 'Movimento +12%' : 'Parado +6%'}
        </span>
      )}

      <button
        type="button"
        disabled={disabled}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onTrigger}
        title={
          prayerUi.isPraying
            ? 'Oração Mental em andamento'
            : onCooldown
              ? `Recarga: ${Math.ceil(prayerUi.prayerCooldown)}s`
              : isFull
                ? 'Espírito já está em 100%'
                : 'Oração Mental (Q)'
        }
        aria-label={
          prayerUi.isPraying
            ? `Oração Mental ativa (${prayerUi.prayerRemaining.toFixed(1)} segundos restantes)`
            : onCooldown
              ? `Oração Mental em recarga (${Math.ceil(prayerUi.prayerCooldown)} segundos)`
              : isFull
                ? 'Oração Mental indisponível (Espírito em 100%)'
                : 'Ativar Oração Mental (Q)'
        }
        style={{ width: sizePx, height: sizePx }}
        className={`relative flex flex-col items-center justify-center rounded-full border transition-all duration-150 shadow-lg overflow-hidden ${
          prayerUi.isPraying
            ? 'border-[#fde7a9] bg-[#2a2211]/92 text-[#fde7a9] shadow-[0_0_18px_rgba(255,190,68,0.45)] cursor-default'
            : onCooldown || isFull
              ? 'border-white/15 bg-[#0e1218]/86 text-white/45 cursor-not-allowed'
              : 'border-[#e8c678]/75 bg-[#12161d]/88 text-[#f4efe4] hover:border-[#fde7a9] hover:bg-[#1b222e] active:scale-95 cursor-pointer'
        }`}
      >
        {/* Cooldown radial dark sweep overlay */}
        {onCooldown && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              background: `conic-gradient(rgba(6, 9, 14, 0.84) ${cooldownDeg}deg, rgba(6, 9, 14, 0.25) ${cooldownDeg}deg)`,
            }}
          />
        )}

        {/* Active 4s radial SVG ring */}
        <svg
          width={sizePx}
          height={sizePx}
          viewBox={`0 0 ${sizePx} ${sizePx}`}
          className="pointer-events-none absolute inset-0 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={sizePx / 2}
            cy={sizePx / 2}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth={strokeWidth}
          />
          {prayerUi.isPraying && (
            <circle
              cx={sizePx / 2}
              cy={sizePx / 2}
              r={radius}
              fill="none"
              stroke="#ffbe44"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={activeOffset}
            />
          )}
        </svg>

        <div className="relative z-10 flex flex-col items-center justify-center leading-none">
          {onCooldown ? (
            <span className="text-sm font-bold tabular-nums text-[#f4efe4]/85">
              {Math.ceil(prayerUi.prayerCooldown)}s
            </span>
          ) : (
            <>
              <Sparkles
                className={`${compact ? 'w-4 h-4' : 'w-[18px] h-[18px]'} ${
                  prayerUi.isPraying
                    ? 'text-[#ffcf66]'
                    : isFull
                      ? 'text-white/35'
                      : 'text-[#e8c678]'
                }`}
              />
              <span className="mt-1 text-[9px] font-semibold uppercase tracking-wide">
                {prayerUi.isPraying
                  ? `${prayerUi.prayerRemaining.toFixed(1)}s`
                  : isFull
                    ? '100%'
                    : 'Orar'}
              </span>
            </>
          )}
        </div>
      </button>

      {showShortcutBadge && (
        <span className="rounded bg-[#12161d]/88 border border-white/14 px-1.5 py-0.5 text-[10px] font-bold text-[#e8c678] tracking-wide shadow">
          Q · Oração
        </span>
      )}
    </div>
  );
}
