import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  UserCheck,
  X,
} from 'lucide-react';
import {
  addDaysISO,
  DayPeriod,
  formatPeriodLabel,
  formatWeekRangeLabel,
  GameCalendarState,
  getDayInfoFromISO,
  getGameCalendarState,
  getWeekDays,
  getWeekStartISO,
  subscribeCalendar,
} from '../game/calendar';
import {
  AppointmentStatus,
  getAppointmentsForWeek,
  getWeeklyDerivedSummary,
  reloadPlannerFromStorage,
  ResolvedAppointment,
  subscribePlanner,
} from '../game/planner';

interface WeeklyPlannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPlayAudio?: (kind: 'open' | 'close' | 'flip' | 'write') => void;
}

const STATUS_DISPLAY: Record<
  AppointmentStatus,
  { label: 'Pendente' | 'Concluído' | 'Perdido'; inkClass: string; badgeClass: string; lineClass: string }
> = {
  agendado: {
    label: 'Pendente',
    inkClass: 'text-[#1e2e4a]',
    badgeClass: 'text-[#284066] font-semibold',
    lineClass: '',
  },
  pendente: {
    label: 'Pendente',
    inkClass: 'text-[#7c410d]',
    badgeClass: 'text-[#964d0c] font-semibold',
    lineClass: 'bg-[#d99b38]/14',
  },
  concluido: {
    label: 'Concluído',
    inkClass: 'text-[#245238]',
    badgeClass: 'text-[#245238] font-semibold',
    lineClass: 'line-through decoration-[#245238]/65 opacity-80',
  },
  nao_realizado: {
    label: 'Perdido',
    inkClass: 'text-[#7b2929]',
    badgeClass: 'text-[#872b2b] font-semibold',
    lineClass: 'opacity-75',
  },
};

function StatusInkGlyph({ status }: { status: AppointmentStatus }) {
  if (status === 'concluido') {
    return <Check className="w-3 h-3 shrink-0 text-[#245238]" strokeWidth={2.5} />;
  }
  if (status === 'pendente') {
    return <Clock className="w-3 h-3 shrink-0 text-[#964d0c]" strokeWidth={2.2} />;
  }
  if (status === 'nao_realizado') {
    return <X className="w-3 h-3 shrink-0 text-[#872b2b]" strokeWidth={2.4} />;
  }
  return (
    <span
      aria-hidden="true"
      className="inline-block w-2 h-2 shrink-0 rounded-full border-[1.6px] border-[#284066]"
    />
  );
}

export function WeeklyPlannerModal({
  isOpen,
  onClose,
  onPlayAudio,
}: WeeklyPlannerModalProps) {
  const [rendered, setRendered] = useState(isOpen);
  const [isClosing, setIsClosing] = useState(false);

  const [calendar, setCalendar] = useState<GameCalendarState>(() => getGameCalendarState());
  const [plannerTick, setPlannerTick] = useState(0);

  const currentWeekStart = useMemo(
    () => getWeekStartISO(calendar.currentDateISO),
    [calendar.currentDateISO]
  );
  const [viewingWeekStart, setViewingWeekStart] = useState<string>(currentWeekStart);

  const [flipDirection, setFlipDirection] = useState<'next' | 'prev' | null>(null);
  const [flipKey, setFlipKey] = useState(0);
  const [selectedAppointmentId, setSelectedAppointmentId] = useState<string | null>(null);

  const flipTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (isOpen) {
      reloadPlannerFromStorage();
      const freshCal = getGameCalendarState();
      const weekStart = getWeekStartISO(freshCal.currentDateISO);
      setCalendar(freshCal);
      setViewingWeekStart(weekStart);
      setSelectedAppointmentId(null);
      setIsClosing(false);
      setRendered(true);
    } else if (rendered) {
      setIsClosing(true);
      closeTimerRef.current = window.setTimeout(() => {
        setRendered(false);
        setIsClosing(false);
      }, 185);
    }
  }, [isOpen, rendered]);

  useEffect(() => {
    const unsubCal = subscribeCalendar((next) => setCalendar(next));
    const unsubPlanner = subscribePlanner(() => setPlannerTick((n) => n + 1));
    return () => {
      unsubCal();
      unsubPlanner();
      if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (selectedAppointmentId !== null) {
          setSelectedAppointmentId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, selectedAppointmentId, onClose]);

  const weekDays = useMemo(() => getWeekDays(viewingWeekStart), [viewingWeekStart]);
  const weekAppointments = useMemo(() => {
    void plannerTick;
    return getAppointmentsForWeek(viewingWeekStart, calendar);
  }, [viewingWeekStart, calendar, plannerTick]);

  const weeklySummary = useMemo(() => {
    void plannerTick;
    return getWeeklyDerivedSummary(viewingWeekStart, calendar);
  }, [viewingWeekStart, calendar, plannerTick]);

  const appointmentsBySlot = useMemo(() => {
    const map = new Map<string, ResolvedAppointment[]>();
    for (const appt of weekAppointments) {
      const key = `${appt.dateISO}_${appt.period}`;
      const list = map.get(key);
      if (list) list.push(appt);
      else map.set(key, [appt]);
    }
    return map;
  }, [weekAppointments]);

  const selectedAppointment = useMemo(() => {
    if (!selectedAppointmentId) return null;
    return weekAppointments.find((a) => a.id === selectedAppointmentId) ?? null;
  }, [selectedAppointmentId, weekAppointments]);

  const weekStats = useMemo(() => {
    let pending = 0;
    let dialogueVisits = 0;
    for (const a of weekAppointments) {
      if (a.source === 'npc_dialogue') {
        dialogueVisits++;
        if (a.effectiveStatus === 'pendente' || a.effectiveStatus === 'agendado') {
          pending++;
        }
      }
    }
    return { total: dialogueVisits, pending };
  }, [weekAppointments]);

  const currentDayInfo = useMemo(
    () => getDayInfoFromISO(calendar.currentDateISO),
    [calendar.currentDateISO]
  );

  if (!rendered) return null;

  const triggerPageTurn = (targetWeekStart: string, dir: 'next' | 'prev') => {
    if (targetWeekStart === viewingWeekStart) return;
    setFlipDirection(dir);
    setFlipKey((k) => k + 1);
    setViewingWeekStart(targetWeekStart);
    setSelectedAppointmentId(null);
    onPlayAudio?.('flip');
    if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
    flipTimerRef.current = window.setTimeout(() => setFlipDirection(null), 330);
  };

  const handlePrevWeek = () => {
    triggerPageTurn(addDaysISO(viewingWeekStart, -7), 'prev');
  };

  const handleNextWeek = () => {
    triggerPageTurn(addDaysISO(viewingWeekStart, 7), 'next');
  };

  const handleReturnCurrentWeek = () => {
    if (viewingWeekStart === currentWeekStart) return;
    const dir = currentWeekStart > viewingWeekStart ? 'next' : 'prev';
    triggerPageTurn(currentWeekStart, dir);
  };

  const isViewingCurrentWeek = viewingWeekStart === currentWeekStart;

  const renderPeriodArea = (
    day: (typeof weekDays)[number],
    period: DayPeriod,
    list: ResolvedAppointment[],
    isToday: boolean
  ) => {
    const isCurrentSlot = isToday && calendar.currentPeriod === period;
    return (
      <div
        className={`flex-1 basis-0 min-h-0 overflow-hidden flex flex-col ${
          period === 'manha' ? 'border-b border-[#634b30]/35' : ''
        } ${isCurrentSlot ? 'bg-[#d4a446]/10' : ''}`}
      >
        <div className="shrink-0 flex items-center justify-between gap-1 px-2 py-1 border-b border-[#7a5d3b]/15 bg-[#e6d8b9]/25">
          <span
            className={`font-notebook-serif text-[10px] font-bold tracking-[0.12em] uppercase ${
              isCurrentSlot ? 'text-[#87490a]' : 'text-[#5b452c]/85'
            }`}
          >
            {period === 'manha' ? 'MANHÃ' : 'TARDE'}
          </span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden notebook-scrollbar px-1.5 py-1 space-y-0.5">
          {list.length === 0 ? (
            <div className="w-full px-0.5 py-0.5 font-handwriting text-[15px] leading-5 text-[#7a644a]/45">
              —
            </div>
          ) : (
            list.map((appt) => {
              const st = STATUS_DISPLAY[appt.effectiveStatus];
              const isSelected = selectedAppointmentId === appt.id;
              const isRoutine = appt.source === 'rotina_fixa';
              return (
                <button
                  key={appt.id}
                  type="button"
                  onClick={() => setSelectedAppointmentId(appt.id)}
                  className={`w-full min-w-0 max-w-full overflow-hidden text-left flex items-start gap-1 rounded px-1 py-0.5 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#c58e2f]/22 ring-1 ring-[#9c6918]/45'
                      : 'hover:bg-[#6b4f31]/10'
                  }`}
                >
                  <span className="mt-[5px] shrink-0">
                    <StatusInkGlyph status={appt.effectiveStatus} />
                  </span>
                  <span className="min-w-0 flex-1 overflow-hidden">
                    <span
                      className={`block truncate font-handwriting text-[16px] leading-[21px] ${
                        isRoutine ? 'italic text-[#4f3a24]' : st.inkClass
                      } ${st.lineClass}`}
                    >
                      {appt.personName}
                    </span>
                    <span className="flex items-center gap-1 text-[10px] leading-tight text-[#5e4a33]/85 min-w-0 overflow-hidden">
                      <span className={`${st.badgeClass} shrink-0`}>{st.label}</span>
                      {appt.residenceRef && (
                        <>
                          <span aria-hidden="true" className="shrink-0">
                            ·
                          </span>
                          <span className="truncate">{appt.residenceRef}</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-40 overflow-y-auto flex items-start justify-center bg-[#090b0f]/76 p-2 sm:p-4 lg:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Caderno de Planejamento Semanal"
    >
      {/* Physical Leather-Bound Open Horizontal Planner */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative my-auto w-full max-w-[1320px] lg:h-[clamp(600px,91vh,790px)] rounded-[14px] p-2.5 sm:p-3.5 notebook-leather ${
          isClosing ? 'animate-notebook-exit' : 'animate-notebook-enter'
        }`}
      >
        <div className="pointer-events-none absolute inset-[6px] rounded-[10px] border border-dashed border-[#c99e5c]/22" />

        <span className="pointer-events-none absolute top-0 left-0 w-5 h-5 rounded-tl-[14px] border-t-2 border-l-2 border-[#b8924f]/55" />
        <span className="pointer-events-none absolute top-0 right-0 w-5 h-5 rounded-tr-[14px] border-t-2 border-r-2 border-[#b8924f]/55" />
        <span className="pointer-events-none absolute bottom-0 left-0 w-5 h-5 rounded-bl-[14px] border-b-2 border-l-2 border-[#b8924f]/55" />
        <span className="pointer-events-none absolute bottom-0 right-0 w-5 h-5 rounded-br-[14px] border-b-2 border-r-2 border-[#b8924f]/55" />

        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-3 right-14 w-5 h-9 bg-gradient-to-b from-[#6f1b20] to-[#4c1014] shadow-md"
          style={{ clipPath: 'polygon(0 0, 100% 0, 100% 100%, 50% 76%, 0 100%)' }}
        />

        {/* Open Paper Spread Sheet */}
        <div className="notebook-spread-paper relative w-full lg:h-full flex flex-col min-w-0 min-h-0 rounded-[6px] overflow-hidden text-[#2b1f14]">
          <div
            aria-hidden="true"
            className="hidden lg:block pointer-events-none absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-[10px] z-10 bg-gradient-to-r from-transparent via-[#523b24]/10 to-transparent"
          />

          {flipDirection && (
            <div
              key={flipKey}
              aria-hidden="true"
              className={`hidden lg:block pointer-events-none absolute top-0 bottom-0 w-1/2 z-20 bg-gradient-to-r from-[#ede2c8] via-[#f5eedc] to-[#d9cab0] shadow-xl ${
                flipDirection === 'next'
                  ? 'left-1/2 animate-flip-next'
                  : 'left-0 animate-flip-prev'
              }`}
            />
          )}

          <div className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden notebook-scrollbar flex flex-col">
            <div className="min-w-[900px] lg:min-w-0 w-full flex-1 min-h-0 flex flex-col px-4 sm:px-6 pt-3 pb-3.5">
              {/* Top Utility & Week Navigation Bar (Read-Only Navigation) */}
              <div className="shrink-0 flex items-center justify-between gap-3 pb-2 border-b border-[#634b30]/35">
                <div className="flex items-center gap-3 text-[11px] font-notebook-serif text-[#5b452c] min-w-0">
                  <span className="italic truncate">Élder Oliveira &amp; Élder Santos</span>
                  <span aria-hidden="true" className="text-[#7a5d3b]/45">
                    |
                  </span>
                  <span className="tabular-nums whitespace-nowrap">
                    Hoje:{' '}
                    <strong className="font-semibold text-[#2b1f14]">
                      {currentDayInfo.fullLabel}
                    </strong>{' '}
                    · {formatPeriodLabel(calendar.currentPeriod)}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={handlePrevWeek}
                      aria-label="Semana anterior"
                      className="inline-flex items-center gap-0.5 rounded px-2 py-1 text-[11px] font-semibold text-[#3c2c1c] hover:bg-[#6b4f31]/12 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReturnCurrentWeek}
                      disabled={isViewingCurrentWeek}
                      className={`rounded px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        isViewingCurrentWeek
                          ? 'text-[#6a543b]/65 cursor-default'
                          : 'text-[#87490a] bg-[#d4a446]/18 hover:bg-[#d4a446]/30 cursor-pointer'
                      }`}
                    >
                      Semana atual
                    </button>
                    <button
                      type="button"
                      onClick={handleNextWeek}
                      aria-label="Próxima semana"
                      className="inline-flex items-center gap-0.5 rounded px-2 py-1 text-[11px] font-semibold text-[#3c2c1c] hover:bg-[#6b4f31]/12 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <span>Próxima</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <span aria-hidden="true" className="h-3.5 w-px bg-[#7a5d3b]/28" />

                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Fechar caderno"
                    className="inline-flex items-center gap-1 rounded border border-[#7a5d3b]/32 hover:bg-[#6b4f31]/12 px-2 py-1 text-[11px] font-medium text-[#3c2c1c] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Fechar (P)</span>
                  </button>
                </div>
              </div>

              {/* Centered Editorial Sheet Title */}
              <div className="shrink-0 flex items-baseline justify-between gap-4 py-2">
                <span className="font-notebook-serif text-[11px] text-[#634c34] tabular-nums w-[185px]">
                  {weekStats.total}{' '}
                  {weekStats.total === 1 ? 'visita de amigos na semana' : 'visitas de amigos na semana'}
                </span>
                <div className="text-center">
                  <h2 className="font-notebook-serif text-[20px] sm:text-[23px] font-semibold tracking-[0.22em] text-[#24190f] uppercase leading-tight">
                    PLANEJAMENTO SEMANAL
                  </h2>
                  <p className="mt-0.5 font-notebook-serif text-[11.5px] text-[#5d4730] tabular-nums">
                    {formatWeekRangeLabel(viewingWeekStart)}
                  </p>
                </div>
                <span className="font-notebook-serif text-[11px] text-right tabular-nums w-[185px]">
                  {weekStats.pending > 0 ? (
                    <span className="text-[#8d490c] font-semibold">
                      {weekStats.pending} visita{weekStats.pending === 1 ? '' : 's'} pendente
                      {weekStats.pending === 1 ? '' : 's'}
                    </span>
                  ) : (
                    <span className="text-[#634c34]">Atualizado pelos diálogos</span>
                  )}
                </span>
              </div>

              {/* MAIN SCHEDULE: 7 Side-by-Side Vertical Day Columns */}
              <div
                role="region"
                aria-label="Agenda semanal em sete colunas"
                className="flex-1 min-h-[340px] lg:min-h-0 grid grid-cols-7 border border-[#5b442b]/45 bg-[#f7f0df]/45 overflow-hidden"
              >
                {weekDays.map((day, idx) => {
                  const isToday = day.dateISO === calendar.currentDateISO;
                  const morningAppts = appointmentsBySlot.get(`${day.dateISO}_manha`) ?? [];
                  const afternoonAppts = appointmentsBySlot.get(`${day.dateISO}_tarde`) ?? [];

                  return (
                    <section
                      key={day.dateISO}
                      aria-label={day.fullLabel}
                      className={`flex flex-col min-w-0 min-h-0 overflow-hidden ${
                        idx < 6 ? 'border-r border-[#634b30]/35' : ''
                      } ${isToday ? 'bg-[#fbf4df]/75' : ''}`}
                    >
                      <header
                        className={`shrink-0 px-1.5 py-2 border-b border-[#5b442b]/42 text-center ${
                          isToday ? 'bg-[#d4a446]/18' : 'bg-[#e6d7b7]/28'
                        }`}
                      >
                        <h3 className="font-notebook-serif text-[10.5px] xl:text-[12px] font-semibold tracking-[0.03em] xl:tracking-[0.06em] uppercase text-[#24190f] truncate">
                          {day.weekdayName}
                        </h3>
                        <div className="mt-0.5 flex items-center justify-center gap-1 text-[10.5px] font-notebook-serif tabular-nums text-[#5b452c]">
                          <span>
                            {String(day.dayNumber).padStart(2, '0')} {day.monthName.slice(0, 3)}
                          </span>
                          {isToday && (
                            <span className="font-semibold italic text-[#8c4b0e]">· Hoje</span>
                          )}
                        </div>
                      </header>

                      <div className="flex-1 min-h-0 overflow-hidden flex flex-col notebook-ruled-lines">
                        {renderPeriodArea(day, 'manha', morningAppts, isToday)}
                        {renderPeriodArea(day, 'tarde', afternoonAppts, isToday)}
                      </div>
                    </section>
                  );
                })}
              </div>

              {/* BOTTOM AREA: Purely Read-Only Reactive Summaries (IMPORTANTE, PRIORIDADES, ROTAS) */}
              <div
                role="region"
                aria-label="Resumo semanal missionário"
                className="mt-2.5 shrink-0 grid grid-cols-3 border border-[#5b442b]/40 bg-[#f6efe0]/55 overflow-hidden"
              >
                <section
                  aria-label="Importante"
                  className="min-w-0 border-r border-[#634b30]/32 px-3 py-2 flex flex-col"
                >
                  <h3 className="font-notebook-serif text-[11px] font-bold tracking-[0.14em] uppercase text-[#2b1f14] mb-1">
                    IMPORTANTE
                  </h3>
                  <ul className="space-y-0.5">
                    {[0, 1, 2].map((idx) => (
                      <li
                        key={idx}
                        className="h-[24px] border-b border-[#7a5d3b]/32 flex items-center min-w-0"
                      >
                        <span className="truncate font-handwriting text-[15px] leading-5 text-[#1e2e4a]">
                          {weeklySummary.importante[idx] ?? '—'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>

                <section
                  aria-label="Prioridades"
                  className="min-w-0 border-r border-[#634b30]/32 px-3 py-2 flex flex-col"
                >
                  <h3 className="font-notebook-serif text-[11px] font-bold tracking-[0.14em] uppercase text-[#2b1f14] mb-1">
                    PRIORIDADES
                  </h3>
                  <ul className="space-y-0.5">
                    {[0, 1, 2].map((idx) => (
                      <li
                        key={idx}
                        className="h-[24px] border-b border-[#7a5d3b]/32 flex items-center min-w-0"
                      >
                        <span className="truncate font-handwriting text-[15px] leading-5 text-[#1e2e4a]">
                          {weeklySummary.prioridades[idx] ?? '—'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>

                <section aria-label="Rotas" className="min-w-0 px-3 py-2 flex flex-col">
                  <div className="flex items-baseline justify-between gap-2 mb-1">
                    <h3 className="font-notebook-serif text-[11px] font-bold tracking-[0.14em] uppercase text-[#2b1f14]">
                      ROTAS
                    </h3>
                    <span className="font-notebook-serif text-[10px] text-[#6a5339] truncate">
                      Endereços da semana
                    </span>
                  </div>
                  <ul className="space-y-0.5">
                    {[0, 1, 2].map((idx) => (
                      <li
                        key={idx}
                        className="h-[24px] border-b border-[#7a5d3b]/32 flex items-center gap-1.5 min-w-0"
                      >
                        <MapPin
                          aria-hidden="true"
                          className="w-3 h-3 shrink-0 text-[#7d5830]/70"
                        />
                        <span className="truncate font-handwriting text-[15px] leading-5 text-[#1e2e4a]">
                          {weeklySummary.rotas[idx] ?? '—'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          </div>

          {/* Read-Only Info Card When Clicking an Event */}
          {selectedAppointment && (
            <div
              onClick={() => setSelectedAppointmentId(null)}
              className="absolute inset-0 z-30 flex items-center justify-center bg-[#181009]/40 p-4"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                role="region"
                aria-label="Ficha informativa do compromisso"
                className="w-full max-w-[420px] rounded-[6px] border border-[#634b30]/55 bg-[#f6eedb] shadow-2xl overflow-hidden text-[#2b1f14]"
              >
                <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[#634b30]/32 bg-[#e5d5b4]/45">
                  <h3 className="font-notebook-serif text-sm font-bold text-[#24190f]">
                    Ficha do Compromisso
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSelectedAppointmentId(null)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium text-[#5c442a] hover:bg-[#6b4f31]/12 hover:text-[#21160d] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Voltar</span>
                  </button>
                </header>

                <div className="p-4 space-y-3 notebook-ruled-lines">
                  <div className="flex items-start justify-between gap-3 border-b border-[#7a5d3b]/25 pb-2.5">
                    <div>
                      <div className="flex items-center gap-1.5 text-[11px] font-notebook-serif uppercase tracking-wider text-[#6a5238]">
                        <UserCheck className="w-3.5 h-3.5 text-[#7d5830]" />
                        <span>Nome do Amigo</span>
                      </div>
                      <h4 className="mt-0.5 font-handwriting text-[23px] leading-7 font-bold text-[#1e2b45] break-words">
                        {selectedAppointment.personName}
                      </h4>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 rounded border border-[#7a5d3b]/25 bg-[#efe3c8]/75 px-2.5 py-1 text-xs font-notebook-serif shrink-0 ${
                        STATUS_DISPLAY[selectedAppointment.effectiveStatus].badgeClass
                      }`}
                    >
                      <StatusInkGlyph status={selectedAppointment.effectiveStatus} />
                      <span>
                        {STATUS_DISPLAY[selectedAppointment.effectiveStatus].label}
                      </span>
                    </span>
                  </div>

                  <div className="space-y-2 text-xs text-[#3b2b1b]">
                    <div className="flex items-start gap-2">
                      <CalendarClock className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#7d5830]" />
                      <div>
                        <span className="font-notebook-serif font-semibold text-[#5b452c]">
                          Horário:{' '}
                        </span>
                        <span className="tabular-nums">
                          {getDayInfoFromISO(selectedAppointment.dateISO).fullLabel} ·{' '}
                          {formatPeriodLabel(selectedAppointment.period)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      <MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#7d5830]" />
                      <div className="min-w-0 break-words">
                        <span className="font-notebook-serif font-semibold text-[#5b452c]">
                          Casa/Local:{' '}
                        </span>
                        <span>
                          {selectedAppointment.residenceRef || 'Vila Mariana'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      <BookOpen className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#7d5830]" />
                      <div className="min-w-0 break-words">
                        <span className="font-notebook-serif font-semibold text-[#5b452c]">
                          Lição ou Compromisso Pendente:{' '}
                        </span>
                        <span className="font-handwriting text-[17px] leading-5 text-[#1e2e4a]">
                          {selectedAppointment.lessonOrCommitment ||
                            selectedAppointment.notes ||
                            'Visita missionária'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
