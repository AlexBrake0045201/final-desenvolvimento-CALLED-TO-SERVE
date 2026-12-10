import { DayPeriod, resetGameCalendar } from './calendar';
import { resetDayClockStorage } from './dayCycle';
import { resetHousePoolState } from './housePool';
import { NPCProfile } from './npcProfile';
import {
  Appointment,
  completeBaptismAppointmentsForNpc,
  registrarCompromissoNaAgenda,
  ResidenceLocation,
  resetPlannerStorage,
} from './planner';

export interface AreaBookContact {
  id: string;
  name: string;
  address: string;
  casaId?: string | null;
  statusLabel: string;
  notes: string;
  bond: number;
  savedAtISO: string;
  necessidadeDescoberta?: 'Família' | 'Propósito' | 'Paz' | null;
  npcProfile?: NPCProfile;
  visitCount?: number;
  baptismDateISO?: string | null;
  baptismScheduled?: boolean;
  baptized?: boolean;
  baptizedAtISO?: string | null;
}

export interface BatizadoRecord {
  id: string;
  name: string;
  address: string;
  baptizedAtISO: string;
  finalTestemunho: number;
  notes: string;
}

export interface MissionaryRpgState {
  spiritLevel: number; // 0..100, starts at 65
  missionPoints: number;
  livroDeArea: AreaBookContact[];
  batizados: BatizadoRecord[];
}

export const INITIAL_SPIRIT_LEVEL = 65;
export const APPROACH_SPIRIT_COST = 10;
export const LESSON_SPIRIT_COST = 8;

const RPG_STORAGE_KEY = 'cts_pregar_meu_evangelho_rpg_v2';

function clampSpirit(value: number): number {
  if (!Number.isFinite(value)) return INITIAL_SPIRIT_LEVEL;
  return Math.max(0, Math.min(100, value));
}

export function createInitialRpgState(): MissionaryRpgState {
  return {
    spiritLevel: INITIAL_SPIRIT_LEVEL,
    missionPoints: 0,
    livroDeArea: [],
    batizados: [],
  };
}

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

function loadInitialState(): MissionaryRpgState {
  const fallback = createInitialRpgState();
  const storage = getSafeStorage();
  if (!storage) return fallback;

  try {
    const raw = storage.getItem(RPG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<MissionaryRpgState>;
    const contacts = Array.isArray(parsed.livroDeArea)
      ? parsed.livroDeArea.filter(
          (c): c is AreaBookContact =>
            Boolean(c && typeof c.id === 'string' && typeof c.name === 'string')
        )
      : [];
    const batizados = Array.isArray(parsed.batizados)
      ? parsed.batizados.filter(
          (b): b is BatizadoRecord =>
            Boolean(b && typeof b.id === 'string' && typeof b.name === 'string')
        )
      : [];

    return {
      spiritLevel:
        typeof parsed.spiritLevel === 'number'
          ? clampSpirit(parsed.spiritLevel)
          : fallback.spiritLevel,
      missionPoints:
        typeof parsed.missionPoints === 'number' && Number.isFinite(parsed.missionPoints)
          ? Math.max(0, Math.round(parsed.missionPoints))
          : 0,
      livroDeArea: contacts,
      batizados,
    };
  } catch {
    return fallback;
  }
}

let state: MissionaryRpgState = loadInitialState();
const listeners = new Set<(nextState: MissionaryRpgState) => void>();

function cloneState(source: MissionaryRpgState): MissionaryRpgState {
  return {
    spiritLevel: source.spiritLevel,
    missionPoints: source.missionPoints,
    livroDeArea: source.livroDeArea.map((c) => ({
      ...c,
      npcProfile: c.npcProfile ? { ...c.npcProfile } : undefined,
    })),
    batizados: source.batizados.map((b) => ({ ...b })),
  };
}

function persistAndEmit(): void {
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(RPG_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota restrictions
    }
  }
  const snapshot = cloneState(state);
  listeners.forEach((listener) => listener(snapshot));
}

export function getRpgState(): MissionaryRpgState {
  return cloneState(state);
}

export function subscribeRpgState(listener: (nextState: MissionaryRpgState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSpiritLevel(): number {
  return state.spiritLevel;
}

export function adjustSpiritLevel(delta: number): number {
  const next = clampSpirit(state.spiritLevel + delta);
  if (next === state.spiritLevel) return state.spiritLevel;
  state = {
    ...state,
    spiritLevel: next,
  };
  persistAndEmit();
  return next;
}

export function consumeSpiritForApproach(): number {
  const next = Math.max(0, state.spiritLevel - APPROACH_SPIRIT_COST);
  if (next === state.spiritLevel) return state.spiritLevel;
  state = {
    ...state,
    spiritLevel: next,
  };
  persistAndEmit();
  return next;
}

export function consumeSpiritForLesson(): number {
  const next = Math.max(0, state.spiritLevel - LESSON_SPIRIT_COST);
  if (next === state.spiritLevel) return state.spiritLevel;
  state = {
    ...state,
    spiritLevel: next,
  };
  persistAndEmit();
  return next;
}

export function addMissionPoints(delta: number): number {
  const next = Math.max(0, Math.round(state.missionPoints + delta));
  state = {
    ...state,
    missionPoints: next,
  };
  persistAndEmit();
  return next;
}

export function upsertAreaBookContact(contact: AreaBookContact): void {
  const idx = state.livroDeArea.findIndex((item) => item.id === contact.id);
  const nextContacts = [...state.livroDeArea];
  const copy: AreaBookContact = {
    ...contact,
    npcProfile: contact.npcProfile ? { ...contact.npcProfile } : undefined,
  };
  if (idx >= 0) {
    nextContacts[idx] = copy;
  } else {
    nextContacts.unshift(copy);
  }
  state = {
    ...state,
    livroDeArea: nextContacts,
  };
  persistAndEmit();
}

export function recordBaptismSuccess(params: {
  npcId?: string | null;
  personName: string;
  address: string;
  finalTestemunho: number;
  dateISO: string;
}): void {
  const existingIdx = state.livroDeArea.findIndex(
    (c) =>
      (params.npcId && c.id === params.npcId) ||
      c.name.toLowerCase() === params.personName.toLowerCase()
  );

  const nextContacts = [...state.livroDeArea];
  let contactId = params.npcId || `bat_${Date.now().toString(36)}`;
  if (existingIdx >= 0) {
    const existing = nextContacts[existingIdx];
    contactId = existing.id;
    nextContacts[existingIdx] = {
      ...existing,
      baptized: true,
      baptizedAtISO: params.dateISO,
      baptismScheduled: false,
      statusLabel: 'Batizado(a)!',
      casaId: null,
      npcProfile: existing.npcProfile
        ? { ...existing.npcProfile, testemunhoCristo: Math.max(80, params.finalTestemunho) }
        : undefined,
    };
  }

  const alreadyLogged = state.batizados.some(
    (b) => b.id === contactId || b.name.toLowerCase() === params.personName.toLowerCase()
  );
  const nextBatizados = alreadyLogged
    ? state.batizados
    : [
        {
          id: contactId,
          name: params.personName,
          address: params.address,
          baptizedAtISO: params.dateISO,
          finalTestemunho: Math.round(params.finalTestemunho),
          notes: 'Batizado na Capela da Vila Mariana com testemunho firme de Jesus Cristo.',
        },
        ...state.batizados,
      ];

  state = {
    ...state,
    missionPoints: state.missionPoints + 150,
    livroDeArea: nextContacts,
    batizados: nextBatizados,
  };
  completeBaptismAppointmentsForNpc(contactId, params.personName);
  persistAndEmit();
}

export function registrarContatoECompromisso(params: {
  contact: AreaBookContact;
  licaoOuCompromisso: string;
  dateISO?: string;
  period?: DayPeriod;
  residenceId?: string | null;
  location?: ResidenceLocation | null;
}): Appointment {
  upsertAreaBookContact(params.contact);
  return registrarCompromissoNaAgenda({
    nomeAmigo: params.contact.name,
    casaOuLocal: params.contact.address,
    licaoOuCompromisso: params.licaoOuCompromisso,
    dateISO: params.dateISO,
    period: params.period,
    npcId: params.contact.id,
    residenceId: params.residenceId ?? null,
    location: params.location ?? null,
    source: 'npc_dialogue',
    appointmentType: 'visit',
  });
}

export { registrarCompromissoNaAgenda };

export function resetRpgState(): void {
  state = createInitialRpgState();
  persistAndEmit();
}

export function resetAllMissionProgress(): void {
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.removeItem(RPG_STORAGE_KEY);
      storage.removeItem('cts_residents_progress_v1');
      storage.removeItem('cts_daily_mission_progress_v1');
      storage.removeItem('cts_seeded_initial_visits_v1');
      storage.removeItem('cts_interactive_house_pool_v1');
      storage.removeItem('cts_game_calendar_v1');
    } catch {
      // Ignore storage access errors
    }
  }
  resetDayClockStorage();
  resetGameCalendar();
  resetPlannerStorage();
  resetHousePoolState();
  state = createInitialRpgState();
  persistAndEmit();
}

