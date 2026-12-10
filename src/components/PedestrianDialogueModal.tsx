import { useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarCheck,
  CalendarPlus,
  CheckCircle2,
  HandHelping,
  HeartHandshake,
  Home,
  MessageCircle,
  MoonStar,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { DayPeriod } from '../game/calendar';
import {
  DailyMissionProgress,
  DialogueChoiceAction,
  DoorEncounterSession,
} from '../game/missionLoop';
import {
  getSpiritualAttunementInfo,
  NPCProfile,
} from '../game/npcProfile';
import {
  PedestrianApproachChoice,
  PedestrianEncounterSession,
} from '../game/pedestrianSystem';

interface PedestrianDialogueModalProps {
  pedestrianSession?: PedestrianEncounterSession | null;
  doorSession?: DoorEncounterSession | null;
  spiritLevel: number;
  dailyProgress: DailyMissionProgress;
  nightFactor: number;
  onSelectPedestrianApproach: (choice: PedestrianApproachChoice) => void;
  onConfirmPedestrianVisit: () => void;
  onClosePedestrian: () => void;
  onSelectDoorChoice: (choiceId: DialogueChoiceAction) => void;
  onScheduleDoorVisit: (dayOffset: 0 | 1, period: DayPeriod) => void;
  onFinishDayAndSleep: () => void;
  onCloseDoor: () => void;
}

function SpiritualAttunementRing({
  npcProfile,
  spiritLevel,
  size = 38,
}: {
  npcProfile: NPCProfile;
  spiritLevel: number;
  size?: number;
}) {
  const info = getSpiritualAttunementInfo(npcProfile, spiritLevel);
  const roundedChance = Math.round(info.finalChance);
  const stroke = 3.5;
  const radius = (size - stroke * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - info.finalChance / 100);

  return (
    <div
      className="flex items-center gap-2"
      title={`${info.label} (${roundedChance}%) · Resistência ${npcProfile.resistencia}`}
    >
      <div
        className="relative flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        aria-label={`${info.label}: ${roundedChance}%`}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
          aria-hidden="true"
        >
          {/* Outer capture-ring border */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius + 2}
            fill="none"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth={1}
          />
          {/* Inner background track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth={stroke}
          />
          {/* Dynamic probability arc (Pokémon GO style) */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={info.colorHex}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-all duration-300"
          />
        </svg>
        <span
          className="absolute text-[10px] font-bold tabular-nums leading-none"
          style={{ color: info.colorHex }}
        >
          {roundedChance}%
        </span>
      </div>
      <div className="leading-tight">
        <div className={`text-[11px] font-semibold ${info.badgeTextClass}`}>
          {info.label}
        </div>
        <div className="text-[10px] text-[#9fa8b7] tabular-nums">
          Testemunho {Math.round(npcProfile.testemunhoCristo)}/100
        </div>
      </div>
    </div>
  );
}

export function PedestrianDialogueModal({
  pedestrianSession = null,
  doorSession = null,
  spiritLevel,
  dailyProgress,
  nightFactor,
  onSelectPedestrianApproach,
  onConfirmPedestrianVisit,
  onClosePedestrian,
  onSelectDoorChoice,
  onScheduleDoorVisit,
  onFinishDayAndSleep,
  onCloseDoor,
}: PedestrianDialogueModalProps) {
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);

  const doorId = doorSession?.door.id ?? null;
  const doorIsHome = doorSession?.isHome ?? false;

  useEffect(() => {
    setShowSchedulePicker(false);
  }, [doorId, doorIsHome]);

  useEffect(() => {
    if (!pedestrianSession && !doorSession) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (pedestrianSession) onClosePedestrian();
        else onCloseDoor();
        return;
      }
      if (e.repeat) return;
      if (pedestrianSession && pedestrianSession.turn === 1) {
        if (e.key === '1') {
          e.preventDefault();
          onSelectPedestrianApproach('caridade');
        } else if (e.key === '2') {
          e.preventDefault();
          onSelectPedestrianApproach('fe');
        } else if (e.key === '3') {
          e.preventDefault();
          onSelectPedestrianApproach('direta');
        }
      } else if (!pedestrianSession && doorSession && !doorSession.isHome && !doorSession.resolved) {
        const idx = Number(e.key) - 1;
        if (Number.isInteger(idx) && idx >= 0 && idx < doorSession.choices.length) {
          const ch = doorSession.choices[idx];
          if (!ch.disabled) {
            e.preventDefault();
            onSelectDoorChoice(ch.id);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    doorSession,
    onCloseDoor,
    onClosePedestrian,
    onSelectDoorChoice,
    onSelectPedestrianApproach,
    pedestrianSession,
  ]);

  if (pedestrianSession) {
    const attunement = getSpiritualAttunementInfo(pedestrianSession.npcProfile, spiritLevel);
    const chanceRounded = Math.round(attunement.finalChance);

    return (
      <section
        aria-label={`Conversa na rua com ${pedestrianSession.name}`}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center px-3 pb-2.5 sm:px-6 sm:pb-4"
        style={{
          background:
            'linear-gradient(180deg, rgba(8,11,16,0) 0%, rgba(8,11,16,0.52) 42%, rgba(8,11,16,0.88) 100%)',
        }}
      >
        <div className="pointer-events-auto w-full max-w-4xl rounded-xl border border-white/14 bg-[#0b1017]/86 px-3.5 py-2.5 sm:px-5 sm:py-3 text-[#f4efe4] shadow-2xl">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 flex items-center gap-2 flex-wrap">
              <h2 className="text-sm sm:text-base font-semibold text-white truncate">
                {pedestrianSession.name}
              </h2>
              <span className="text-[11px] sm:text-xs font-medium text-[#7dd3fc]">
                {pedestrianSession.npcProfile.archetypeLabel}
              </span>
              <span aria-hidden="true" className="text-white/25">
                ·
              </span>
              <span className="text-[11px] sm:text-xs text-[#a8b0be]">
                Turno {pedestrianSession.turn}/3
              </span>
              {pedestrianSession.necessidadeDescoberta && (
                <>
                  <span aria-hidden="true" className="text-white/25">
                    ·
                  </span>
                  <span className="text-[11px] sm:text-xs font-medium text-[#8ce3b4]">
                    Necessidade: {pedestrianSession.necessidadeOculta}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {pedestrianSession.turn < 3 && (
                <SpiritualAttunementRing
                  npcProfile={pedestrianSession.npcProfile}
                  spiritLevel={spiritLevel}
                />
              )}

              <button
                type="button"
                onClick={onClosePedestrian}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#a8b0be] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label="Encerrar conversa"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <p className="mt-1.5 text-sm sm:text-[15px] leading-snug text-[#faf6ec]">
            “{pedestrianSession.speakerLine}”
          </p>
          <p
            className={`mt-0.5 text-[11px] sm:text-xs truncate ${
              pedestrianSession.attemptOutcome === 'accepted'
                ? 'font-medium text-[#8ce3b4]'
                : pedestrianSession.attemptOutcome === 'rejected'
                  ? 'font-medium text-[#fca5a5]'
                  : 'text-[#a5afbe]'
            }`}
          >
            {pedestrianSession.companionHint}
          </p>

          {pedestrianSession.turn === 1 ? (
            <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onSelectPedestrianApproach('caridade')}
                className="min-h-[44px] px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.15] border border-white/14 hover:border-[#6ee7b7]/60 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <HeartHandshake className="w-4 h-4 text-[#6ee7b7] shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs sm:text-[13px] font-medium text-white truncate">
                    [Caridade] Ouvir o dia
                  </span>
                  <span className="block text-[11px] text-[#9fa8b7] truncate">
                    Revela necessidade · -6 Resistência
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => onSelectPedestrianApproach('fe')}
                className="min-h-[44px] px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.15] border border-white/14 hover:border-[#e8c678]/60 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4 text-[#e8c678] shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs sm:text-[13px] font-medium text-white truncate">
                    [Fé] Falar de Deus
                  </span>
                  <span className="block text-[11px] text-[#9fa8b7] truncate">
                    +6 Testemunho · -3 Resistência
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => onSelectPedestrianApproach('direta')}
                className="min-h-[44px] px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.15] border border-white/14 hover:border-[#93c5fd]/60 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <BookOpen className="w-4 h-4 text-[#93c5fd] shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs sm:text-[13px] font-medium text-white truncate">
                    [Direta] Entregar folheto
                  </span>
                  <span className="block text-[11px] text-[#9fa8b7] truncate">
                    Abordagem objetiva da dupla
                  </span>
                </span>
              </button>
            </div>
          ) : pedestrianSession.turn === 2 ? (
            <div className="mt-2.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <button
                type="button"
                onClick={onConfirmPedestrianVisit}
                className="flex-1 min-h-[46px] px-4 py-2 rounded-lg bg-[#e8c678] hover:bg-[#f0d28b] text-[#11151b] font-bold text-xs sm:text-sm flex items-center justify-center gap-2.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <CalendarCheck className="w-4 h-4 shrink-0" />
                <span>Convidar para Lição 1</span>
                <span
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold bg-[#11151b]/15 text-[#11151b] tabular-nums"
                  title="Consome 10 pontos de Espírito"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: attunement.colorHex }}
                  />
                  {attunement.label.replace('Sintonia ', '')} {chanceRounded}% · -10 Espírito
                </span>
              </button>

              <button
                type="button"
                onClick={onClosePedestrian}
                className="min-h-[46px] px-5 py-2 rounded-lg bg-white/[0.10] hover:bg-white/[0.18] border border-white/15 text-white font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <MessageCircle className="w-4 h-4 text-[#e8c678]" />
                <span>Despedir-se com gentileza</span>
              </button>
            </div>
          ) : (
            <div className="mt-2.5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-[#d8d2c5]">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold tabular-nums ${
                    pedestrianSession.attemptOutcome === 'accepted'
                      ? 'border-emerald-400/40 bg-emerald-500/14 text-[#8ce3b4]'
                      : 'border-rose-400/40 bg-rose-500/14 text-[#fca5a5]'
                  }`}
                >
                  {pedestrianSession.attemptOutcome === 'accepted'
                    ? 'Convite aceito'
                    : 'Convite recusado'}{' '}
                  · {pedestrianSession.rolledChance ?? chanceRounded}%
                </span>
              </div>

              <button
                type="button"
                onClick={onClosePedestrian}
                className="min-h-[44px] px-6 py-2 rounded-lg bg-[#e8c678] hover:bg-[#f0d28b] text-[#11151b] font-bold text-xs sm:text-sm transition-colors cursor-pointer"
              >
                Continuar no bairro
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!doorSession) return null;

  const choiceIcon = (id: DialogueChoiceAction) => {
    if (id === 'share_scripture') return <BookOpen className="w-4 h-4 text-[#e8c678] shrink-0" />;
    if (id === 'offer_service') return <HandHelping className="w-4 h-4 text-emerald-400 shrink-0" />;
    if (id === 'complete_return_visit') {
      return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    }
    if (id === 'invite_sunday') return <Sparkles className="w-4 h-4 text-sky-300 shrink-0" />;
    return <CheckCircle2 className="w-4 h-4 text-slate-400 shrink-0" />;
  };

  if (doorSession.isHome) {
    const isNight = nightFactor >= 0.35;
    return (
      <section
        aria-label="Casa da Dupla"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center px-3 pb-2.5 sm:px-6 sm:pb-4"
        style={{
          background:
            'linear-gradient(180deg, rgba(8,11,16,0) 0%, rgba(8,11,16,0.52) 42%, rgba(8,11,16,0.88) 100%)',
        }}
      >
        <div className="pointer-events-auto w-full max-w-4xl rounded-xl border border-white/14 bg-[#0b1017]/86 px-3.5 py-2.5 sm:px-5 sm:py-3.5 text-[#f4efe4] shadow-2xl">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.14em] text-[#e8c678] font-semibold">
                {isNight ? <MoonStar className="w-3.5 h-3.5" /> : <Home className="w-3.5 h-3.5" />}
                <span>{doorSession.archetypeLabel}</span>
              </span>
              <span aria-hidden="true" className="text-white/25">
                ·
              </span>
              <h2 className="text-sm sm:text-base font-semibold text-white truncate">
                {doorSession.residentName}
              </h2>
              <span className="text-[11px] sm:text-xs text-[#a8b0be] truncate">
                {doorSession.door.address}
              </span>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden sm:flex items-center gap-2.5 text-[11px] text-[#c8c2b6] tabular-nums">
                <span>
                  Contatos:{' '}
                  <strong className="text-white">
                    {dailyProgress.contactsMade}/{dailyProgress.contactsTarget}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-white/25">
                  ·
                </span>
                <span>
                  Retornos:{' '}
                  <strong className="text-white">
                    {dailyProgress.returnVisitsDone}/{dailyProgress.returnVisitsTarget}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-white/25">
                  ·
                </span>
                <span>
                  Serviço:{' '}
                  <strong className="text-white">
                    {dailyProgress.serviceActsDone}/{dailyProgress.serviceActsTarget}
                  </strong>
                </span>
              </div>

              <button
                type="button"
                onClick={onCloseDoor}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#a8b0be] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <p className="mt-1.5 text-sm sm:text-[15px] leading-snug text-[#faf6ec]">
            {doorSession.speakerLine}
          </p>

          <div className="mt-2.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <button
              type="button"
              onClick={onFinishDayAndSleep}
              className="flex-1 min-h-[44px] px-4 py-2 rounded-lg bg-[#e8c678] hover:bg-[#f0d28b] text-[#11151b] font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Sun className="w-4 h-4" />
              <span>Encerrar dia e descansar (08:30)</span>
            </button>
            <button
              type="button"
              onClick={onCloseDoor}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-white/[0.10] hover:bg-white/[0.18] border border-white/15 text-white font-semibold text-xs sm:text-sm transition-colors cursor-pointer"
            >
              Continuar no bairro
            </button>
          </div>
        </div>
      </section>
    );
  }

  const bondPct = Math.max(4, Math.min(100, doorSession.bond));

  return (
    <section
      aria-label={`Conversa na porta com ${doorSession.residentName}`}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center px-3 pb-2.5 sm:px-6 sm:pb-4"
      style={{
        background:
          'linear-gradient(180deg, rgba(8,11,16,0) 0%, rgba(8,11,16,0.52) 42%, rgba(8,11,16,0.88) 100%)',
      }}
    >
      <div className="pointer-events-auto w-full max-w-4xl rounded-xl border border-white/14 bg-[#0b1017]/86 px-3.5 py-2.5 sm:px-5 sm:py-3 text-[#f4efe4] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0 flex items-center gap-2 flex-wrap">
            <h2 className="text-sm sm:text-base font-semibold text-white truncate">
              {doorSession.residentName}
            </h2>
            <span className="text-[11px] sm:text-xs font-medium text-[#e8c678]">
              {doorSession.archetypeLabel}
            </span>
            <span className="text-[11px] sm:text-xs font-medium text-[#7dd3fc]">
              ({doorSession.npcProfile.archetypeLabel})
            </span>
            <span aria-hidden="true" className="text-white/25">
              ·
            </span>
            <span className="text-[11px] sm:text-xs text-[#a8b0be] truncate">
              {doorSession.door.address}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            <SpiritualAttunementRing
              npcProfile={doorSession.npcProfile}
              spiritLevel={spiritLevel}
            />

            <div className="hidden md:flex items-center gap-2">
              <span className="text-[11px] text-[#a8b0be]">Vínculo</span>
              <div
                className="relative h-2 w-20 overflow-hidden rounded-sm bg-white/14"
                role="progressbar"
                aria-label={`Vínculo com ${doorSession.residentName}`}
                aria-valuenow={doorSession.bond}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full bg-[#e8c678] transition-all duration-300"
                  style={{ width: `${bondPct}%` }}
                />
              </div>
              <span className="text-xs font-semibold tabular-nums text-[#e8c678]">
                {doorSession.bond}%
              </span>
            </div>

            <button
              type="button"
              onClick={onCloseDoor}
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[#a8b0be] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              aria-label="Fechar conversa"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <p className="mt-1.5 text-sm sm:text-[15px] leading-snug text-[#faf6ec]">
          “{doorSession.speakerLine}”
        </p>
        {doorSession.resultSummary ? (
          <p
            className={`mt-0.5 text-[11px] sm:text-xs font-medium truncate ${
              doorSession.inviteSucceeded === false ? 'text-[#fca5a5]' : 'text-[#8ce3b4]'
            }`}
          >
            {doorSession.resultSummary}
          </p>
        ) : (
          <p className="mt-0.5 text-[11px] sm:text-xs text-[#a5afbe] truncate">
            Companheiro: {doorSession.companionNote}
          </p>
        )}

        {!doorSession.resolved ? (
          <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {doorSession.choices.map((ch) => (
              <button
                key={ch.id}
                type="button"
                disabled={ch.disabled}
                onClick={() => onSelectDoorChoice(ch.id)}
                className="min-h-[44px] px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.15] border border-white/14 hover:border-[#e8c678]/60 text-left flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                {choiceIcon(ch.id)}
                <span className="min-w-0 flex-1">
                  <span className="block text-xs sm:text-[13px] font-medium text-white truncate">
                    {ch.label}
                  </span>
                  <span className="block text-[11px] text-[#9fa8b7] truncate">{ch.sublabel}</span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="mt-2.5 space-y-2">
            {doorSession.canScheduleReturn &&
              !doorSession.scheduledAppointment &&
              showSchedulePicker && (
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => onScheduleDoorVisit(0, 'tarde')}
                    className="min-h-[42px] px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-[#e8c678] hover:text-[#11151b] border border-white/14 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Hoje · Tarde
                  </button>
                  <button
                    type="button"
                    onClick={() => onScheduleDoorVisit(1, 'manha')}
                    className="min-h-[42px] px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-[#e8c678] hover:text-[#11151b] border border-white/14 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Amanhã · Manhã
                  </button>
                  <button
                    type="button"
                    onClick={() => onScheduleDoorVisit(1, 'tarde')}
                    className="min-h-[42px] px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-[#e8c678] hover:text-[#11151b] border border-white/14 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Amanhã · Tarde
                  </button>
                </div>
              )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              {doorSession.canScheduleReturn &&
                !doorSession.scheduledAppointment &&
                !showSchedulePicker && (
                  <button
                    type="button"
                    onClick={() => setShowSchedulePicker(true)}
                    className="flex-1 min-h-[44px] px-4 py-2 rounded-lg bg-[#e8c678] hover:bg-[#f0d28b] text-[#11151b] font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <CalendarPlus className="w-4 h-4" />
                    <span>Agendar visita de retorno na Agenda Semanal</span>
                  </button>
                )}

              <button
                type="button"
                onClick={onCloseDoor}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-white/[0.10] hover:bg-white/[0.18] border border-white/15 text-white font-semibold text-xs sm:text-sm transition-colors cursor-pointer"
              >
                Voltar ao bairro
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
