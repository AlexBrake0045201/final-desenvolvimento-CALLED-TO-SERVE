export type DayPeriod = 'manha' | 'tarde';

/** 0 = segunda-feira ... 6 = domingo */
export type WeekdayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type WeekdayKey =
  | 'segunda'
  | 'terca'
  | 'quarta'
  | 'quinta'
  | 'sexta'
  | 'sabado'
  | 'domingo';

export interface GameCalendarState {
  currentDateISO: string; // YYYY-MM-DD
  currentPeriod: DayPeriod;
}

export interface WeekDayInfo {
  dateISO: string;
  dayNumber: number;
  monthIndex: number;
  year: number;
  weekdayIndex: WeekdayIndex;
  weekdayKey: WeekdayKey;
  weekdayName: string;
  shortName: string;
  monthName: string;
  fullLabel: string;
}

export const WEEKDAY_META: ReadonlyArray<{
  index: WeekdayIndex;
  key: WeekdayKey;
  name: string;
  shortName: string;
}> = [
  { index: 0, key: 'segunda', name: 'Segunda-feira', shortName: 'Seg' },
  { index: 1, key: 'terca', name: 'Terça-feira', shortName: 'Ter' },
  { index: 2, key: 'quarta', name: 'Quarta-feira', shortName: 'Qua' },
  { index: 3, key: 'quinta', name: 'Quinta-feira', shortName: 'Qui' },
  { index: 4, key: 'sexta', name: 'Sexta-feira', shortName: 'Sex' },
  { index: 5, key: 'sabado', name: 'Sábado', shortName: 'Sáb' },
  { index: 6, key: 'domingo', name: 'Domingo', shortName: 'Dom' },
];

export const MONTH_NAMES_PT: ReadonlyArray<string> = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const CALENDAR_STORAGE_KEY = 'cts_game_calendar_v1';
const DEFAULT_CALENDAR_STATE: GameCalendarState = {
  currentDateISO: '2026-05-11', // Segunda-feira inicial do campo missionário
  currentPeriod: 'manha',
};

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null;
}

export function isValidISODate(dateISO: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return false;
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseISODateUTC(dateISO: string): Date {
  const [y, m, d] = dateISO.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatISODateUTC(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysISO(dateISO: string, days: number): string {
  const dt = parseISODateUTC(dateISO);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatISODateUTC(dt);
}

export function getWeekdayIndexFromISO(dateISO: string): WeekdayIndex {
  const jsDay = parseISODateUTC(dateISO).getUTCDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  return ((jsDay + 6) % 7) as WeekdayIndex;
}

export function getWeekStartISO(dateISO: string): string {
  const wd = getWeekdayIndexFromISO(dateISO);
  return addDaysISO(dateISO, -wd);
}

export function getDayInfoFromISO(dateISO: string): WeekDayInfo {
  const dt = parseISODateUTC(dateISO);
  const weekdayIndex = getWeekdayIndexFromISO(dateISO);
  const meta = WEEKDAY_META[weekdayIndex];
  const dayNumber = dt.getUTCDate();
  const monthIndex = dt.getUTCMonth();
  const year = dt.getUTCFullYear();
  const monthName = MONTH_NAMES_PT[monthIndex] ?? '';
  return {
    dateISO,
    dayNumber,
    monthIndex,
    year,
    weekdayIndex,
    weekdayKey: meta.key,
    weekdayName: meta.name,
    shortName: meta.shortName,
    monthName,
    fullLabel: `${meta.name}, ${dayNumber} de ${monthName}`,
  };
}

export function getWeekDays(weekStartISO: string): WeekDayInfo[] {
  const normalizedStart = getWeekStartISO(weekStartISO);
  const days: WeekDayInfo[] = [];
  for (let i = 0; i < 7; i++) {
    days.push(getDayInfoFromISO(addDaysISO(normalizedStart, i)));
  }
  return days;
}

export function formatWeekRangeLabel(weekStartISO: string): string {
  const start = getDayInfoFromISO(getWeekStartISO(weekStartISO));
  const end = getDayInfoFromISO(addDaysISO(start.dateISO, 6));
  if (start.year === end.year && start.monthIndex === end.monthIndex) {
    return `${start.dayNumber} – ${end.dayNumber} de ${start.monthName} de ${start.year}`;
  }
  if (start.year === end.year) {
    return `${start.dayNumber} de ${start.monthName} – ${end.dayNumber} de ${end.monthName} de ${start.year}`;
  }
  return `${start.dayNumber} de ${start.monthName} de ${start.year} – ${end.dayNumber} de ${end.monthName} de ${end.year}`;
}

export function formatPeriodLabel(period: DayPeriod): string {
  return period === 'manha' ? 'Manhã' : 'Tarde';
}

export function compareDatePeriodSlot(
  aDateISO: string,
  aPeriod: DayPeriod,
  bDateISO: string,
  bPeriod: DayPeriod
): -1 | 0 | 1 {
  if (aDateISO < bDateISO) return -1;
  if (aDateISO > bDateISO) return 1;
  if (aPeriod === bPeriod) return 0;
  return aPeriod === 'manha' ? -1 : 1;
}

function loadCalendarState(): GameCalendarState {
  const storage = getSafeStorage();
  if (!storage) return { ...DEFAULT_CALENDAR_STATE };
  try {
    const raw = storage.getItem(CALENDAR_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CALENDAR_STATE };
    const parsed = JSON.parse(raw) as Partial<GameCalendarState>;
    if (
      parsed.currentDateISO &&
      isValidISODate(parsed.currentDateISO) &&
      (parsed.currentPeriod === 'manha' || parsed.currentPeriod === 'tarde')
    ) {
      return {
        currentDateISO: parsed.currentDateISO,
        currentPeriod: parsed.currentPeriod,
      };
    }
  } catch {
    // Ignore malformed stored calendar state
  }
  return { ...DEFAULT_CALENDAR_STATE };
}

let calendarState: GameCalendarState = loadCalendarState();
const calendarListeners = new Set<(state: GameCalendarState) => void>();

function persistAndNotifyCalendar(): void {
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(CALENDAR_STORAGE_KEY, JSON.stringify(calendarState));
    } catch {
      // Ignore quota errors
    }
  }
  const snapshot = { ...calendarState };
  calendarListeners.forEach((fn) => fn(snapshot));
}

export function getGameCalendarState(): GameCalendarState {
  return { ...calendarState };
}

/**
 * Integration hook for the future time-of-day / day-progression system.
 * Single canonical source of truth for current in-game date & period.
 */
export function setGameCalendarDateTime(dateISO: string, period: DayPeriod): GameCalendarState {
  if (!isValidISODate(dateISO)) {
    throw new Error(`Data inválida para o calendário do jogo: ${dateISO}`);
  }
  calendarState = {
    currentDateISO: dateISO,
    currentPeriod: period,
  };
  persistAndNotifyCalendar();
  return getGameCalendarState();
}

export function advanceGamePeriod(): GameCalendarState {
  if (calendarState.currentPeriod === 'manha') {
    calendarState = {
      ...calendarState,
      currentPeriod: 'tarde',
    };
  } else {
    calendarState = {
      currentDateISO: addDaysISO(calendarState.currentDateISO, 1),
      currentPeriod: 'manha',
    };
  }
  persistAndNotifyCalendar();
  return getGameCalendarState();
}

export function resetGameCalendar(): GameCalendarState {
  calendarState = { ...DEFAULT_CALENDAR_STATE };
  persistAndNotifyCalendar();
  return getGameCalendarState();
}

export function subscribeCalendar(
  listener: (state: GameCalendarState) => void
): () => void {
  calendarListeners.add(listener);
  return () => calendarListeners.delete(listener);
}
