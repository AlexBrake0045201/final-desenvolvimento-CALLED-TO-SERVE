import { DayPeriod } from './calendar';
import {
  Appointment,
  registrarCompromissoNaAgenda,
  ResidenceLocation,
} from './planner';

export type MissionaryAttributeKey =
  | 'fe'
  | 'esperanca'
  | 'caridade'
  | 'conhecimento'
  | 'paciencia'
  | 'humildade'
  | 'diligencia'
  | 'obediencia';

export type MissionaryAttributes = Record<MissionaryAttributeKey, number>;

export interface MissionaryProfile {
  id: 'elder1' | 'elder2';
  title: string;
  roleLabel: string;
  name: string;
  attributes: MissionaryAttributes;
}

export interface AreaBookContact {
  id: string;
  name: string;
  address: string;
  statusLabel: string;
  notes: string;
  bond: number;
  savedAtISO: string;
  necessidadeDescoberta?: 'Família' | 'Propósito' | 'Paz' | null;
}

export interface MissionaryRpgState {
  elder1: MissionaryProfile;
  elder2: MissionaryProfile;
  espirito: number; // 0..100
  livroDeArea: AreaBookContact[];
}

export interface AttributeDescriptor {
  key: MissionaryAttributeKey;
  label: string;
  description: string;
}

export const ATTRIBUTE_DESCRIPTORS: ReadonlyArray<AttributeDescriptor> = [
  {
    key: 'fe',
    label: 'Fé',
    description: 'Confiança firme em Jesus Cristo para agir com coragem.',
  },
  {
    key: 'esperanca',
    label: 'Esperança',
    description: 'Otimismo sereno e expectativa nas promessas do Senhor.',
  },
  {
    key: 'caridade',
    label: 'Caridade',
    description: 'Amor puro de Cristo demonstrado ao servir os moradores.',
  },
  {
    key: 'conhecimento',
    label: 'Conhecimento',
    description: 'Domínio das escrituras e das lições de Pregar Meu Evangelho.',
  },
  {
    key: 'paciencia',
    label: 'Paciência',
    description: 'Calma para ouvir dúvidas sinceras e respeitar o tempo de cada pessoa.',
  },
  {
    key: 'humildade',
    label: 'Humildade',
    description: 'Mansidão para aprender, pedir auxílio e reconhecer a mão de Deus.',
  },
  {
    key: 'diligencia',
    label: 'Diligência',
    description: 'Constância, esforço diário e zelo pelo trabalho na área.',
  },
  {
    key: 'obediencia',
    label: 'Obediência',
    description: 'Fidelidade exata e voluntária aos padrões e horários missionários.',
  },
];

const RPG_STORAGE_KEY = 'cts_pregar_meu_evangelho_rpg_v1';

function clampAttribute(value: number): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(1, Math.min(10, Math.round(value)));
}

function clampSpirit(value: number): number {
  if (!Number.isFinite(value)) return 70;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function createInitialAttributes(): MissionaryAttributes {
  return {
    fe: 2,
    esperanca: 2,
    caridade: 2,
    conhecimento: 2,
    paciencia: 2,
    humildade: 2,
    diligencia: 2,
    obediencia: 2,
  };
}

export function createInitialRpgState(): MissionaryRpgState {
  return {
    elder1: {
      id: 'elder1',
      title: 'Élder 1',
      roleLabel: 'Jogador',
      name: 'Élder Oliveira',
      attributes: createInitialAttributes(),
    },
    elder2: {
      id: 'elder2',
      title: 'Élder 2',
      roleLabel: 'Companheiro',
      name: 'Élder Santos',
      attributes: createInitialAttributes(),
    },
    espirito: 70,
    livroDeArea: [],
  };
}

function normalizeAttributes(raw: Partial<MissionaryAttributes> | undefined): MissionaryAttributes {
  const base = createInitialAttributes();
  if (!raw || typeof raw !== 'object') return base;
  for (const { key } of ATTRIBUTE_DESCRIPTORS) {
    if (typeof raw[key] === 'number') {
      base[key] = clampAttribute(raw[key]!);
    }
  }
  return base;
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

    return {
      elder1: {
        ...fallback.elder1,
        name:
          typeof parsed.elder1?.name === 'string' && parsed.elder1.name.trim()
            ? parsed.elder1.name
            : fallback.elder1.name,
        attributes: normalizeAttributes(parsed.elder1?.attributes),
      },
      elder2: {
        ...fallback.elder2,
        name:
          typeof parsed.elder2?.name === 'string' && parsed.elder2.name.trim()
            ? parsed.elder2.name
            : fallback.elder2.name,
        attributes: normalizeAttributes(parsed.elder2?.attributes),
      },
      espirito:
        typeof parsed.espirito === 'number' ? clampSpirit(parsed.espirito) : fallback.espirito,
      livroDeArea: contacts,
    };
  } catch {
    return fallback;
  }
}

let state: MissionaryRpgState = loadInitialState();
const listeners = new Set<(nextState: MissionaryRpgState) => void>();

function cloneState(source: MissionaryRpgState): MissionaryRpgState {
  return {
    elder1: {
      ...source.elder1,
      attributes: { ...source.elder1.attributes },
    },
    elder2: {
      ...source.elder2,
      attributes: { ...source.elder2.attributes },
    },
    espirito: source.espirito,
    livroDeArea: source.livroDeArea.map((c) => ({ ...c })),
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

export function adjustSpiritLevel(delta: number): void {
  const next = clampSpirit(state.espirito + delta);
  if (next === state.espirito) return;
  state = {
    ...state,
    espirito: next,
  };
  persistAndEmit();
}

export function adjustMissionaryAttribute(
  elderId: 'elder1' | 'elder2',
  attribute: MissionaryAttributeKey,
  delta: number
): void {
  const currentProfile = state[elderId];
  const nextVal = clampAttribute(currentProfile.attributes[attribute] + delta);
  if (nextVal === currentProfile.attributes[attribute]) return;
  state = {
    ...state,
    [elderId]: {
      ...currentProfile,
      attributes: {
        ...currentProfile.attributes,
        [attribute]: nextVal,
      },
    },
  };
  persistAndEmit();
}

export function upsertAreaBookContact(contact: AreaBookContact): void {
  const idx = state.livroDeArea.findIndex((item) => item.id === contact.id);
  const nextContacts = [...state.livroDeArea];
  if (idx >= 0) {
    nextContacts[idx] = { ...contact };
  } else {
    nextContacts.unshift({ ...contact });
  }
  state = {
    ...state,
    livroDeArea: nextContacts,
  };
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
  });
}

export { registrarCompromissoNaAgenda };

export function resetRpgState(): void {
  state = createInitialRpgState();
  persistAndEmit();
}
