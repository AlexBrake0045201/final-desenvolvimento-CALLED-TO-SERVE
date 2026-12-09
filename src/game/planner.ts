import {
  addDaysISO,
  compareDatePeriodSlot,
  DayPeriod,
  GameCalendarState,
  getDayInfoFromISO,
  getGameCalendarState,
  getWeekDays,
  getWeekStartISO,
  isValidISODate,
  WeekdayKey,
} from './calendar';

export type StoredAppointmentStatus = 'agendado' | 'concluido' | 'nao_realizado';
export type AppointmentStatus = StoredAppointmentStatus | 'pendente';
export type AppointmentSource = 'npc_dialogue' | 'rotina_fixa';

export interface ResidenceLocation {
  x: number;
  y: number;
  z: number;
  label?: string;
}

export interface Appointment {
  id: string;
  personName: string;
  npcId: string | null;
  dateISO: string; // YYYY-MM-DD
  weekday: WeekdayKey;
  weekdayLabel: string;
  period: DayPeriod;
  residenceId: string | null;
  residenceRef: string;
  location: ResidenceLocation | null;
  lessonOrCommitment: string;
  notes: string;
  status: StoredAppointmentStatus;
  source: AppointmentSource;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedAppointment extends Appointment {
  effectiveStatus: AppointmentStatus;
}

export interface RegisterAppointmentInput {
  personName: string;
  npcId?: string | null;
  dateISO: string;
  period: DayPeriod;
  residenceId?: string | null;
  residenceRef?: string;
  location?: ResidenceLocation | null;
  lessonOrCommitment?: string;
  notes?: string;
  source?: AppointmentSource;
}

export interface RegistrarCompromissoInput {
  nomeAmigo: string;
  casaOuLocal: string;
  licaoOuCompromisso: string;
  dateISO?: string;
  period?: DayPeriod;
  npcId?: string | null;
  residenceId?: string | null;
  location?: ResidenceLocation | null;
  source?: AppointmentSource;
}

export interface WeeklyDerivedSummary {
  importante: string[];
  prioridades: string[];
  rotas: string[];
}

const PLANNER_STORAGE_KEY = 'cts_weekly_planner_v1';

const FIXED_WEEKLY_ROUTINE_SPECS: ReadonlyArray<{
  weekday: WeekdayKey;
  period: DayPeriod;
  title: string;
  place: string;
  commitment: string;
}> = [
  {
    weekday: 'segunda',
    period: 'manha',
    title: 'Dia de Preparação (P-Day)',
    place: 'Casa da Dupla · Vila Mariana',
    commitment: 'Organização pessoal, cartas à família e compras da semana',
  },
  {
    weekday: 'terca',
    period: 'manha',
    title: 'Estudo de Pregar Meu Evangelho',
    place: 'Casa da Dupla',
    commitment: 'Estudo pessoal e em dupla das lições e escrituras',
  },
  {
    weekday: 'quarta',
    period: 'manha',
    title: 'Conferência de Distrito',
    place: 'Capela da Vila Mariana',
    commitment: 'Reunião semanal de treinamento e metas do Distrito',
  },
  {
    weekday: 'quinta',
    period: 'manha',
    title: 'Planejamento de Área',
    place: 'Casa da Dupla',
    commitment: 'Revisão do Livro de Área e preparação das visitas de retorno',
  },
  {
    weekday: 'sexta',
    period: 'manha',
    title: 'Conselho e Serviço Cristão',
    place: 'Capela da Vila Mariana',
    commitment: 'Coordenação com a ala e serviço comunitário no bairro',
  },
  {
    weekday: 'sabado',
    period: 'manha',
    title: 'Preparação Dominical',
    place: 'Casa da Dupla',
    commitment: 'Confirmar presença dos amigos da Igreja para o domingo',
  },
  {
    weekday: 'domingo',
    period: 'manha',
    title: 'Reunião Sacramental',
    place: 'Capela da Vila Mariana',
    commitment: 'Culto dominical (9h) e recepção aos amigos e famílias',
  },
];

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function generateAppointmentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `appt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeLocation(loc: unknown): ResidenceLocation | null {
  if (!loc || typeof loc !== 'object') return null;
  const raw = loc as Partial<ResidenceLocation>;
  if (
    typeof raw.x === 'number' &&
    Number.isFinite(raw.x) &&
    typeof raw.y === 'number' &&
    Number.isFinite(raw.y) &&
    typeof raw.z === 'number' &&
    Number.isFinite(raw.z)
  ) {
    return {
      x: raw.x,
      y: raw.y,
      z: raw.z,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined,
    };
  }
  return null;
}

function normalizeStoredAppointment(raw: unknown): Appointment | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<Appointment>;
  // Ignore legacy manual entries and fixed routines (fixed routines are generated dynamically per week)
  if (obj.source !== 'npc_dialogue') {
    return null;
  }
  if (
    typeof obj.id !== 'string' ||
    !obj.id.trim() ||
    typeof obj.personName !== 'string' ||
    !obj.personName.trim() ||
    typeof obj.dateISO !== 'string' ||
    !isValidISODate(obj.dateISO) ||
    (obj.period !== 'manha' && obj.period !== 'tarde')
  ) {
    return null;
  }

  const dayInfo = getDayInfoFromISO(obj.dateISO);
  const validStatus: StoredAppointmentStatus =
    obj.status === 'concluido' || obj.status === 'nao_realizado' ? obj.status : 'agendado';
  const notesText = typeof obj.notes === 'string' ? obj.notes.trim() : '';
  const lessonText =
    typeof obj.lessonOrCommitment === 'string' && obj.lessonOrCommitment.trim()
      ? obj.lessonOrCommitment.trim()
      : notesText || 'Visita missionária';

  return {
    id: obj.id,
    personName: obj.personName.trim(),
    npcId: typeof obj.npcId === 'string' && obj.npcId.trim() ? obj.npcId.trim() : null,
    dateISO: obj.dateISO,
    weekday: dayInfo.weekdayKey,
    weekdayLabel: dayInfo.weekdayName,
    period: obj.period,
    residenceId:
      typeof obj.residenceId === 'string' && obj.residenceId.trim() ? obj.residenceId.trim() : null,
    residenceRef: typeof obj.residenceRef === 'string' ? obj.residenceRef.trim() : '',
    location: sanitizeLocation(obj.location),
    lessonOrCommitment: lessonText,
    notes: notesText || lessonText,
    status: validStatus,
    source: 'npc_dialogue',
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
  };
}

function loadAppointmentsFromStorage(): Appointment[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(PLANNER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: Appointment[] = [];
    for (const item of parsed) {
      const normalized = normalizeStoredAppointment(item);
      if (normalized) out.push(normalized);
    }
    return out;
  } catch {
    return [];
  }
}

let appointmentsCache: Appointment[] = loadAppointmentsFromStorage();
const plannerListeners = new Set<(appointments: Appointment[]) => void>();

function sortAppointments(list: Appointment[]): Appointment[] {
  return [...list].sort((a, b) => {
    if (a.dateISO !== b.dateISO) return a.dateISO < b.dateISO ? -1 : 1;
    if (a.period !== b.period) return a.period === 'manha' ? -1 : 1;
    if (a.source !== b.source) return a.source === 'rotina_fixa' ? -1 : 1;
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
  });
}

function persistAndNotifyPlanner(): void {
  appointmentsCache = sortAppointments(appointmentsCache);
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(PLANNER_STORAGE_KEY, JSON.stringify(appointmentsCache));
    } catch {
      // Ignore quota errors
    }
  }
  const copy = appointmentsCache.map((a) => ({ ...a }));
  plannerListeners.forEach((fn) => fn(copy));
}

export function reloadPlannerFromStorage(): Appointment[] {
  appointmentsCache = sortAppointments(loadAppointmentsFromStorage());
  const copy = appointmentsCache.map((a) => ({ ...a }));
  plannerListeners.forEach((fn) => fn(copy));
  return copy;
}

export function getFixedRoutineAppointmentsForWeek(weekStartISO: string): Appointment[] {
  const days = getWeekDays(getWeekStartISO(weekStartISO));
  const out: Appointment[] = [];
  for (const day of days) {
    for (const spec of FIXED_WEEKLY_ROUTINE_SPECS) {
      if (spec.weekday !== day.weekdayKey) continue;
      out.push({
        id: `rotina_${day.dateISO}_${spec.period}`,
        personName: spec.title,
        npcId: null,
        dateISO: day.dateISO,
        weekday: day.weekdayKey,
        weekdayLabel: day.weekdayName,
        period: spec.period,
        residenceId: null,
        residenceRef: spec.place,
        location: null,
        lessonOrCommitment: spec.commitment,
        notes: spec.commitment,
        status: 'agendado',
        source: 'rotina_fixa',
        createdAt: `${day.dateISO}T08:00:00.000Z`,
        updatedAt: `${day.dateISO}T08:00:00.000Z`,
      });
    }
  }
  return out;
}

/**
 * Computes the live status of an appointment against the current game date & period.
 * - Completed or explicitly unfulfilled visits stay as marked.
 * - Scheduled visits become 'pendente' when their scheduled date & period arrive.
 * - Uncompleted visits whose date & period have already passed become 'nao_realizado' (Perdido).
 */
export function resolveAppointmentStatus(
  appointment: Appointment,
  calendar: GameCalendarState = getGameCalendarState()
): AppointmentStatus {
  if (appointment.status === 'concluido') return 'concluido';
  if (appointment.status === 'nao_realizado') return 'nao_realizado';

  const cmp = compareDatePeriodSlot(
    appointment.dateISO,
    appointment.period,
    calendar.currentDateISO,
    calendar.currentPeriod
  );
  if (cmp === 0) return 'pendente';
  if (cmp < 0) return 'nao_realizado';
  return 'agendado';
}

export function getAppointments(): Appointment[] {
  return appointmentsCache.map((a) => ({ ...a }));
}

export function getResolvedAppointments(
  calendar: GameCalendarState = getGameCalendarState()
): ResolvedAppointment[] {
  return appointmentsCache.map((a) => ({
    ...a,
    effectiveStatus: resolveAppointmentStatus(a, calendar),
  }));
}

export function getAppointmentsForWeek(
  weekStartISO: string,
  calendar: GameCalendarState = getGameCalendarState()
): ResolvedAppointment[] {
  const start = getWeekStartISO(weekStartISO);
  const dynamicAppts = appointmentsCache.filter(
    (a) => getWeekStartISO(a.dateISO) === start
  );
  const fixedRoutines = getFixedRoutineAppointmentsForWeek(start);
  const merged = sortAppointments([...fixedRoutines, ...dynamicAppts]);

  return merged.map((a) => ({
    ...a,
    effectiveStatus: resolveAppointmentStatus(a, calendar),
  }));
}

export function getPendingAppointments(
  calendar: GameCalendarState = getGameCalendarState()
): ResolvedAppointment[] {
  return getResolvedAppointments(calendar).filter((a) => a.effectiveStatus === 'pendente');
}

export function getWeeklyDerivedSummary(
  weekStartISO: string,
  calendar: GameCalendarState = getGameCalendarState()
): WeeklyDerivedSummary {
  const weekAppts = getAppointmentsForWeek(weekStartISO, calendar);
  const dialogueAppts = weekAppts.filter((a) => a.source === 'npc_dialogue');
  const pendingOrFuture = dialogueAppts.filter(
    (a) => a.effectiveStatus === 'pendente' || a.effectiveStatus === 'agendado'
  );
  const completedCount = dialogueAppts.filter((a) => a.effectiveStatus === 'concluido').length;
  const activeRoutines = weekAppts.filter(
    (a) =>
      a.source === 'rotina_fixa' &&
      (a.effectiveStatus === 'pendente' || a.effectiveStatus === 'agendado')
  );

  const importante: string[] = [];
  if (pendingOrFuture.length > 0) {
    for (const appt of pendingOrFuture.slice(0, 3)) {
      importante.push(
        `${appt.personName} · ${appt.lessonOrCommitment} (${appt.weekdayLabel})`
      );
    }
  } else {
    importante.push('Caminhar pelo bairro e abordar novos amigos nas calçadas e portões.');
    if (activeRoutines[0]) {
      importante.push(`${activeRoutines[0].personName} (${activeRoutines[0].weekdayLabel})`);
    }
  }

  const prioridades: string[] = [
    `Visitas pendentes/agendadas na semana: ${pendingOrFuture.length}`,
    `Visitas e ensinamentos concluídos: ${completedCount}`,
    activeRoutines[0]
      ? `Próxima rotina fixa: ${activeRoutines[0].personName}`
      : 'Manter a obediência ao horário diário da dupla',
  ];

  const routeSet = new Set<string>();
  for (const appt of pendingOrFuture) {
    if (appt.residenceRef) routeSet.add(appt.residenceRef);
  }
  const rotas = Array.from(routeSet).slice(0, 3);
  if (rotas.length === 0) {
    rotas.push('Quarteirão Piloto · Vila Mariana', 'Praça Central e calçadas próximas');
  }

  return { importante, prioridades, rotas };
}

/**
 * Internal game registration function invoked by NPC dialogue & return-visit systems.
 */
export function registerAppointment(input: RegisterAppointmentInput): Appointment {
  const personName = input.personName.trim();
  if (!personName) {
    throw new Error('Informe o nome da pessoa ou família.');
  }
  if (!isValidISODate(input.dateISO)) {
    throw new Error(`Data de compromisso inválida: ${input.dateISO}`);
  }
  if (input.period !== 'manha' && input.period !== 'tarde') {
    throw new Error(`Período inválido: ${String(input.period)}`);
  }

  const dayInfo = getDayInfoFromISO(input.dateISO);
  const now = new Date().toISOString();
  const lessonText =
    input.lessonOrCommitment?.trim() || input.notes?.trim() || 'Visita missionária';
  const notesText = input.notes?.trim() || lessonText;

  const created: Appointment = {
    id: generateAppointmentId(),
    personName,
    npcId: input.npcId?.trim() || null,
    dateISO: input.dateISO,
    weekday: dayInfo.weekdayKey,
    weekdayLabel: dayInfo.weekdayName,
    period: input.period,
    residenceId: input.residenceId?.trim() || null,
    residenceRef: input.residenceRef?.trim() || '',
    location: sanitizeLocation(input.location ?? null),
    lessonOrCommitment: lessonText,
    notes: notesText,
    status: 'agendado',
    source: input.source === 'rotina_fixa' ? 'rotina_fixa' : 'npc_dialogue',
    createdAt: now,
    updatedAt: now,
  };

  appointmentsCache = [...appointmentsCache, created];
  persistAndNotifyPlanner();
  return { ...created };
}

/**
 * Função interna principal chamada automaticamente ao aceitar compromissos em diálogos.
 * Evita duplicidade para o mesmo amigo/NPC e atualiza a Agenda Semanal reativamente.
 */
export function registrarCompromissoNaAgenda(input: RegistrarCompromissoInput): Appointment {
  const cal = getGameCalendarState();
  const defaultSlot =
    cal.currentPeriod === 'manha'
      ? { dateISO: cal.currentDateISO, period: 'tarde' as DayPeriod }
      : { dateISO: addDaysISO(cal.currentDateISO, 1), period: 'manha' as DayPeriod };

  const targetDateISO =
    input.dateISO && isValidISODate(input.dateISO) ? input.dateISO : defaultSlot.dateISO;
  const targetPeriod: DayPeriod =
    input.period === 'manha' || input.period === 'tarde' ? input.period : defaultSlot.period;

  const nomeAmigo = input.nomeAmigo.trim();
  const casaOuLocal = input.casaOuLocal.trim() || 'Vila Mariana';
  const licaoOuCompromisso = input.licaoOuCompromisso.trim() || 'Lição 1';
  const npcId = input.npcId?.trim() || null;

  const existingIdx = appointmentsCache.findIndex((a) => {
    if (a.status !== 'agendado') return false;
    if (npcId && a.npcId === npcId) return true;
    return (
      a.personName.toLowerCase() === nomeAmigo.toLowerCase() &&
      a.dateISO === targetDateISO &&
      a.period === targetPeriod
    );
  });

  if (existingIdx >= 0) {
    const existing = appointmentsCache[existingIdx];
    const dayInfo = getDayInfoFromISO(targetDateISO);
    const updated: Appointment = {
      ...existing,
      personName: nomeAmigo,
      dateISO: targetDateISO,
      weekday: dayInfo.weekdayKey,
      weekdayLabel: dayInfo.weekdayName,
      period: targetPeriod,
      residenceId: input.residenceId?.trim() || existing.residenceId,
      residenceRef: casaOuLocal,
      location:
        input.location !== undefined ? sanitizeLocation(input.location) : existing.location,
      lessonOrCommitment: licaoOuCompromisso,
      notes: licaoOuCompromisso,
      updatedAt: new Date().toISOString(),
    };
    appointmentsCache = [
      ...appointmentsCache.slice(0, existingIdx),
      updated,
      ...appointmentsCache.slice(existingIdx + 1),
    ];
    persistAndNotifyPlanner();
    return { ...updated };
  }

  return registerAppointment({
    personName: nomeAmigo,
    npcId,
    dateISO: targetDateISO,
    period: targetPeriod,
    residenceId: input.residenceId ?? null,
    residenceRef: casaOuLocal,
    location: input.location ?? null,
    lessonOrCommitment: licaoOuCompromisso,
    notes: licaoOuCompromisso,
    source: input.source === 'rotina_fixa' ? 'rotina_fixa' : 'npc_dialogue',
  });
}

export function setAppointmentStatus(
  id: string,
  status: StoredAppointmentStatus
): Appointment | null {
  const idx = appointmentsCache.findIndex((a) => a.id === id);
  if (idx < 0) return null;
  const current = appointmentsCache[idx];
  const updated: Appointment = {
    ...current,
    status,
    updatedAt: new Date().toISOString(),
  };
  appointmentsCache = [
    ...appointmentsCache.slice(0, idx),
    updated,
    ...appointmentsCache.slice(idx + 1),
  ];
  persistAndNotifyPlanner();
  return { ...updated };
}

export function markAppointmentCompleted(id: string): Appointment | null {
  return setAppointmentStatus(id, 'concluido');
}

export function getAppointmentResidenceLocation(id: string): ResidenceLocation | null {
  const appt = appointmentsCache.find((a) => a.id === id);
  return appt?.location ? { ...appt.location } : null;
}

export function subscribePlanner(
  listener: (appointments: Appointment[]) => void
): () => void {
  plannerListeners.add(listener);
  return () => plannerListeners.delete(listener);
}
