import {
  addDaysISO,
  DayPeriod,
  getDayInfoFromISO,
  getGameCalendarState,
} from './calendar';
import {
  calculateApproachSuccess,
  generateNPCProfile,
  NPCArchetype,
  NPCProfile,
} from './npcProfile';
import {
  Appointment,
  getAppointments,
  getResolvedAppointments,
  markAppointmentCompleted,
  registerAppointment,
} from './planner';
import { getHouseById, occupyHouseById } from './housePool';
import {
  consumeSpiritForApproach,
  getRpgState,
  getSpiritLevel,
  upsertAreaBookContact,
} from './rpgState';
import { DoorTarget, MissionMapMarker } from './types';

export type ResidentArchetype =
  | 'receptivo'
  | 'ocupado'
  | 'duvida_sincera'
  | 'pedido_servico'
  | 'visita_retorno';

export type DialogueChoiceAction =
  | 'share_scripture'
  | 'offer_service'
  | 'invite_sunday'
  | 'schedule_visit'
  | 'complete_return_visit'
  | 'polite_farewell';

export interface DialogueChoice {
  id: DialogueChoiceAction;
  label: string;
  sublabel: string;
  disabled?: boolean;
}

export interface ResidentProgress {
  residenceId: string;
  name: string;
  archetype: ResidentArchetype;
  bond: number; // 0..100
  contacted: boolean;
  serviceDone: boolean;
  invitedSunday: boolean;
  lastOutcome: string;
  npcProfile?: NPCProfile;
}

export interface DailyMissionProgress {
  dateISO: string;
  contactsMade: number;
  contactsTarget: number;
  returnVisitsDone: number;
  returnVisitsTarget: number;
  serviceActsDone: number;
  serviceActsTarget: number;
  dayEndedAtHome: boolean;
}

export interface DoorEncounterSession {
  door: DoorTarget;
  isHome: boolean;
  residentName: string;
  archetype: ResidentArchetype;
  archetypeLabel: string;
  bond: number;
  npcProfile: NPCProfile;
  pendingAppointment: Appointment | null;
  scheduledAppointment: Appointment | null;
  speakerLine: string;
  companionNote: string;
  scriptureRef?: string;
  choices: DialogueChoice[];
  canScheduleReturn: boolean;
  resolved: boolean;
  resultSummary?: string;
  inviteSucceeded?: boolean;
}

const RESIDENT_POOL: ReadonlyArray<{
  name: string;
  archetype: ResidentArchetype;
  greeting: string;
  companionHint: string;
  scripture: string;
}> = [
  {
    name: 'Dona Helena Costa',
    archetype: 'receptivo',
    greeting:
      'Bom dia, Élderes! Que alegria ver vocês por aqui no bairro. Aceitam um copo de água? Tenho pensado muito sobre como fortalecer a paz em casa.',
    companionHint: 'Ela parece muito receptiva a uma escritura breve sobre paz e oração em família.',
    scripture: 'João 14:27 — "Deixo-vos a paz, a minha paz vos dou."',
  },
  {
    name: 'Sr. Carlos Eduardo',
    archetype: 'duvida_sincera',
    greeting:
      'Olá, rapazes. Eu sempre vejo vocês caminhando com fé, mas confesso que às vezes é difícil entender como Deus guia nossa vida quando tudo aperta no trabalho.',
    companionHint: 'Escute com empatia e compartilhe uma promessa simples sobre fé no dia a dia.',
    scripture: 'Alma 32:21 — "Fé é esperar nas coisas que não se veem, mas são verdadeiras."',
  },
  {
    name: 'Mariana & Lucas',
    archetype: 'pedido_servico',
    greeting:
      'Oi, Élderes! Desculpem a correria — estamos tentando organizar uns móveis e caixas pesados na varanda depois da mudança. Se puderem dar uma mão rápida, ficamos muito gratos!',
    companionHint: 'Uma ótima oportunidade para servir primeiro e abrir portas pelo exemplo.',
    scripture: 'Mosias 2:17 — "Quando estais a serviço de vosso próximo, estais apenas a serviço de vosso Deus."',
  },
  {
    name: 'Sr. Roberto Nogueira',
    archetype: 'ocupado',
    greeting:
      'Opa, boa tarde! Estou saindo para resolver umas entregas agora mesmo e não consigo parar muito tempo. Mas digam rápido, do que se trata?',
    companionHint: 'Seja breve, gentil e deixe um convite objetivo ou horário melhor para voltar.',
    scripture: 'Mateus 5:16 — "Assim resplandeça a vossa luz diante dos homens."',
  },
  {
    name: 'Dona Beatriz Santos',
    archetype: 'receptivo',
    greeting:
      'Que surpresa boa! Minha neta perguntou hoje cedo sobre a igreja da região. Vocês têm alguns minutos para conversar aqui no portão?',
    companionHint: 'Convide para a reunião dominical ou marque uma visita com a família toda.',
    scripture: '3 Néfi 18:21 — "Orai ao Pai em vossas famílias, sempre em meu nome."',
  },
  {
    name: 'Prof. Henrique Lima',
    archetype: 'duvida_sincera',
    greeting:
      'Olá, jovens! Sou professor aqui perto e admiro a dedicação de vocês. Como vocês enxergam o propósito do estudo das escrituras hoje em dia?',
    companionHint: 'Compartilhe um versículo prático e sugira uma leitura conjunta.',
    scripture: '2 Néfi 32:3 — "Banqueteai-vos com as palavras de Cristo."',
  },
  {
    name: 'Camila Oliveira',
    archetype: 'pedido_servico',
    greeting:
      'Oi, Élderes! Estou cuidando do jardim da frente e carregando uns sacos de terra. Será que vocês poderiam me ajudar a mover os vasos maiores para o sol?',
    companionHint: 'Serviço cristão simples constrói confiança genuína na vizinhança.',
    scripture: 'Gálatas 5:13 — "Servi-vos uns aos outros pelo amor."',
  },
  {
    name: 'Seu Antônio Ferreira',
    archetype: 'ocupado',
    greeting:
      'Boa tarde, jovens. Agora estou no meio de um telefonema importante da família, mas agradeço o cumprimento!',
    companionHint: 'Respeite o tempo dele e ofereça passar em outro período.',
    scripture: 'Provérbios 15:1 — "A resposta branda desvia o furor."',
  },
  {
    name: 'Família Almeida',
    archetype: 'receptivo',
    greeting:
      'Sejam bem-vindos, Élderes! Estávamos justamente comentando sobre ensinar bons valores para as crianças aqui no bairro.',
    companionHint: 'Família aberta ao evangelho: excelente oportunidade de retorno.',
    scripture: 'Doutrina e Convênios 88:119 — "Estabelecei uma casa de oração e uma casa de fé."',
  },
  {
    name: 'Patrícia Souza',
    archetype: 'duvida_sincera',
    greeting:
      'Oi! Posso fazer uma pergunta sincera? Quando oramos em silêncio, como reconhecer se a resposta vem mesmo de Deus?',
    companionHint: 'Fale com clareza sobre paz no coração e na mente.',
    scripture: 'Doutrina e Convênios 8:2 — "Eu te falarei em tua mente e em teu coração."',
  },
];

const ARCHETYPE_LABELS: Record<ResidentArchetype, string> = {
  receptivo: 'Receptivo',
  ocupado: 'Ocupado no momento',
  duvida_sincera: 'Com dúvida sincera',
  pedido_servico: 'Precisa de ajuda prática',
  visita_retorno: 'Visita de retorno',
};

const RESIDENTS_STORAGE_KEY = 'cts_residents_progress_v1';
const DAILY_STORAGE_KEY = 'cts_daily_mission_progress_v1';
const SEEDED_KEY = 'cts_seeded_initial_visits_v1';

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage restriction
  }
  return null;
}

export class MissionLoopController {
  private residentMap = new Map<string, ResidentProgress>();
  private doors: DoorTarget[] = [];
  private activeSession: DoorEncounterSession | null = null;
  private dailyProgress: DailyMissionProgress;
  private mapMarkers: MissionMapMarker[] = [];

  constructor() {
    this.dailyProgress = this.loadDailyProgress();
    this.loadResidentProgress();
  }

  private mapResidentToNpcArchetype(archetype: ResidentArchetype, seed: number): NPCArchetype {
    if (archetype === 'ocupado') return seed % 3 === 0 ? 'cetico' : 'ocupado';
    if (archetype === 'duvida_sincera') return seed % 4 === 0 ? 'cetico' : 'curioso';
    if (archetype === 'pedido_servico') return 'curioso';
    return 'religioso';
  }

  public initDoors(doors: DoorTarget[]): void {
    this.doors = doors;

    for (let i = 0; i < doors.length; i++) {
      const door = doors[i];
      if (door.isMissionaryHome || door.isChapel) continue;
      if (!this.residentMap.has(door.id)) {
        const seed = this.hashDoorIndex(door.id, i);
        const tpl = RESIDENT_POOL[seed % RESIDENT_POOL.length];
        const npcProfile = generateNPCProfile(
          this.mapResidentToNpcArchetype(tpl.archetype, seed),
          seed
        );
        this.residentMap.set(door.id, {
          residenceId: door.id,
          name: tpl.name,
          archetype: tpl.archetype,
          bond: tpl.archetype === 'receptivo' ? 25 : tpl.archetype === 'ocupado' ? 10 : 18,
          contacted: false,
          serviceDone: false,
          invitedSunday: false,
          lastOutcome: '',
          npcProfile,
        });
      }
    }

    this.seedInitialReturnVisitsIfEmpty(doors);
    // Sync housePool occupancy with any active visit appointments stored in planner
    for (const appt of getAppointments()) {
      if (
        appt.residenceId &&
        appt.status === 'agendado' &&
        appt.appointmentType !== 'baptism' &&
        appt.residenceId !== 'chapel_vila_mariana'
      ) {
        occupyHouseById(
          appt.residenceId,
          appt.npcId || `res_${appt.residenceId}`,
          appt.personName
        );
      }
    }
    this.rebuildMapMarkers();
  }

  private hashDoorIndex(id: string, fallback: number): number {
    let h = fallback * 31;
    for (let i = 0; i < id.length; i++) {
      h = (h * 33 + id.charCodeAt(i)) >>> 0;
    }
    return h;
  }

  private getTemplateForDoor(doorId: string): (typeof RESIDENT_POOL)[number] {
    const idx = this.hashDoorIndex(doorId, 0);
    return RESIDENT_POOL[idx % RESIDENT_POOL.length];
  }

  private seedInitialReturnVisitsIfEmpty(doors: DoorTarget[]): void {
    const storage = getSafeStorage();
    if (storage?.getItem(SEEDED_KEY) === '1') return;
    if (getAppointments().length > 0) {
      storage?.setItem(SEEDED_KEY, '1');
      return;
    }

    // Pick 2 real neighborhood houses fairly close to spawn (radius ~35m..110m from center plaza)
    const candidates = doors
      .filter((d) => !d.isMissionaryHome && !d.isChapel)
      .map((d) => ({ door: d, dist: Math.hypot(d.x - 4, d.z - 22) }))
      .filter((entry) => entry.dist >= 16 && entry.dist <= 95)
      .sort((a, b) => a.dist - b.dist);

    if (candidates.length >= 2) {
      const cal = getGameCalendarState();
      const firstDoor = candidates[0].door;
      const secondDoor = candidates[Math.min(2, candidates.length - 1)].door;

      const firstResident = this.residentMap.get(firstDoor.id);
      const secondResident = this.residentMap.get(secondDoor.id);

      if (firstResident) {
        firstResident.archetype = 'visita_retorno';
        firstResident.bond = 48;
      }
      if (secondResident) {
        secondResident.archetype = 'visita_retorno';
        secondResident.bond = 42;
      }

      registerAppointment({
        personName: firstResident?.name || 'Dona Helena Costa',
        npcId: `res_${firstDoor.id}`,
        dateISO: cal.currentDateISO,
        period: cal.currentPeriod,
        residenceId: firstDoor.id,
        residenceRef: firstDoor.address,
        location: { x: firstDoor.x, y: firstDoor.y, z: firstDoor.z, label: firstDoor.address },
        lessonOrCommitment: 'Lição 1 · Paz no lar',
        notes: 'Retorno agendado para compartilhar escritura sobre paz no lar.',
        source: 'npc_dialogue',
      });

      registerAppointment({
        personName: secondResident?.name || 'Família Almeida',
        npcId: `res_${secondDoor.id}`,
        dateISO: cal.currentDateISO,
        period: 'tarde',
        residenceId: secondDoor.id,
        residenceRef: secondDoor.address,
        location: { x: secondDoor.x, y: secondDoor.y, z: secondDoor.z, label: secondDoor.address },
        lessonOrCommitment: 'Convite · Reunião de Domingo',
        notes: 'Confirmar presença na reunião de domingo.',
        source: 'npc_dialogue',
      });

      this.saveResidentProgress();
      storage?.setItem(SEEDED_KEY, '1');
    }
  }

  private loadResidentProgress(): void {
    const storage = getSafeStorage();
    if (!storage) return;
    try {
      const raw = storage.getItem(RESIDENTS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ResidentProgress[];
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item && typeof item.residenceId === 'string') {
          this.residentMap.set(item.residenceId, item);
        }
      }
    } catch {
      // Ignore malformed data
    }
  }

  private saveResidentProgress(): void {
    const storage = getSafeStorage();
    if (!storage) return;
    try {
      storage.setItem(RESIDENTS_STORAGE_KEY, JSON.stringify(Array.from(this.residentMap.values())));
    } catch {
      // Ignore storage quota errors
    }
  }

  private loadDailyProgress(): DailyMissionProgress {
    const cal = getGameCalendarState();
    const fallback: DailyMissionProgress = {
      dateISO: cal.currentDateISO,
      contactsMade: 0,
      contactsTarget: 3,
      returnVisitsDone: 0,
      returnVisitsTarget: 1,
      serviceActsDone: 0,
      serviceActsTarget: 1,
      dayEndedAtHome: false,
    };

    const storage = getSafeStorage();
    if (!storage) return fallback;
    try {
      const raw = storage.getItem(DAILY_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw) as Partial<DailyMissionProgress>;
      if (parsed.dateISO === cal.currentDateISO) {
        return {
          ...fallback,
          contactsMade: Number(parsed.contactsMade) || 0,
          returnVisitsDone: Number(parsed.returnVisitsDone) || 0,
          serviceActsDone: Number(parsed.serviceActsDone) || 0,
          dayEndedAtHome: Boolean(parsed.dayEndedAtHome),
        };
      }
    } catch {
      // Ignore
    }
    return fallback;
  }

  private saveDailyProgress(): void {
    const storage = getSafeStorage();
    if (!storage) return;
    try {
      storage.setItem(DAILY_STORAGE_KEY, JSON.stringify(this.dailyProgress));
    } catch {
      // Ignore
    }
  }

  public syncDateWithCalendar(): void {
    const cal = getGameCalendarState();
    if (this.dailyProgress.dateISO !== cal.currentDateISO) {
      this.dailyProgress = {
        dateISO: cal.currentDateISO,
        contactsMade: 0,
        contactsTarget: 3,
        returnVisitsDone: 0,
        returnVisitsTarget: 1,
        serviceActsDone: 0,
        serviceActsTarget: 1,
        dayEndedAtHome: false,
      };
      this.saveDailyProgress();
      this.rebuildMapMarkers();
    }
  }

  public getDailyProgress(): DailyMissionProgress {
    this.syncDateWithCalendar();
    return { ...this.dailyProgress };
  }

  public getMapMarkers(): readonly MissionMapMarker[] {
    return this.mapMarkers;
  }

  public rebuildMapMarkers(): void {
    const resolved = getResolvedAppointments();
    const markers: MissionMapMarker[] = [];
    const seenResidences = new Set<string>();

    // Always include Missionary Home
    const homeDoor = this.doors.find((d) => d.isMissionaryHome);
    if (homeDoor) {
      markers.push({
        id: 'marker_home',
        label: 'Casa da Dupla',
        residenceRef: homeDoor.address,
        x: homeDoor.x,
        z: homeDoor.z,
        kind: 'home',
        residenceId: homeDoor.id,
      });
    }

    // Always include Chapel / Baptismal Font
    const chapelDoor = this.doors.find((d) => d.isChapel);
    if (chapelDoor) {
      markers.push({
        id: 'marker_chapel',
        label: 'Capela · Pia Batismal',
        residenceRef: chapelDoor.address,
        x: chapelDoor.x,
        z: chapelDoor.z,
        kind: 'chapel',
        residenceId: chapelDoor.id,
      });
    }

    const contacts = getRpgState().livroDeArea;

    for (let i = 0; i < resolved.length; i++) {
      const appt = resolved[i];
      if (appt.status !== 'agendado') continue;

      const isBaptism = appt.appointmentType === 'baptism';
      let mx = appt.location?.x;
      let mz = appt.location?.z;
      let residenceId = appt.residenceId;

      if (isBaptism) {
        const contact = contacts.find(
          (c) =>
            (appt.npcId && c.id === appt.npcId) ||
            c.name.toLowerCase() === appt.personName.toLowerCase()
        );
        if (contact?.casaId) {
          const doorMatch = this.doors.find((d) => d.id === contact.casaId);
          if (doorMatch) {
            mx = doorMatch.x;
            mz = doorMatch.z;
            residenceId = doorMatch.id;
          }
        }
        if ((mx === undefined || mz === undefined) && chapelDoor) {
          mx = chapelDoor.x;
          mz = chapelDoor.z;
          residenceId = chapelDoor.id;
        }
      }

      if (mx === undefined || mz === undefined) continue;
      if (appt.effectiveStatus === 'pendente' || appt.effectiveStatus === 'agendado') {
        seenResidences.add(residenceId || appt.id);
        markers.push({
          id: `marker_${appt.id}`,
          label: appt.personName,
          residenceRef: appt.residenceRef,
          x: mx,
          z: mz,
          kind: isBaptism
            ? 'baptism_visit'
            : appt.effectiveStatus === 'pendente'
              ? 'pending_visit'
              : 'scheduled_visit',
          npcId: appt.npcId,
          residenceId,
        });
      }
    }

    // Also include active contacts that have an adopted house and baptismScheduled even if appointment list differs
    for (const c of contacts) {
      if (c.baptized || !c.casaId) continue;
      if (seenResidences.has(c.casaId)) continue;
      const doorMatch = this.doors.find((d) => d.id === c.casaId);
      if (!doorMatch) continue;
      markers.push({
        id: `marker_contact_${c.id}`,
        label: c.name,
        residenceRef: c.address,
        x: doorMatch.x,
        z: doorMatch.z,
        kind: c.baptismScheduled ? 'baptism_visit' : 'scheduled_visit',
        npcId: c.id,
        residenceId: doorMatch.id,
      });
    }

    this.mapMarkers = markers;
  }

  public openDoorEncounter(door: DoorTarget, nightFactor: number): DoorEncounterSession {
    this.syncDateWithCalendar();

    if (door.isMissionaryHome) {
      const p = this.getDailyProgress();
      const goalsDone =
        p.contactsMade >= p.contactsTarget &&
        p.returnVisitsDone >= p.returnVisitsTarget &&
        p.serviceActsDone >= p.serviceActsTarget;

      const isEvening = nightFactor >= 0.35;
      const line = isEvening
        ? goalsDone
          ? 'Anoiteceu em Vila Mariana e todas as metas do dia foram alcançadas! Hora de fazer o relatório diário, orar em dupla e descansar.'
          : 'O sol já se pôs no bairro. Deseja encerrar as atividades de hoje e descansar para um novo dia de serviço?'
        : 'Vocês chegaram em casa. Ainda há luz do dia lá fora, mas se quiserem revisar o planejamento ou encerrar o turno para começar a manhã seguinte, é só confirmar.';

      this.activeSession = {
        door,
        isHome: true,
        residentName: 'Apartamento / Casa da Dupla',
        archetype: 'receptivo',
        archetypeLabel: isEvening ? 'Fim de expediente' : 'Base missionária',
        bond: 100,
        npcProfile: generateNPCProfile('religioso', 1),
        pendingAppointment: null,
        scheduledAppointment: null,
        speakerLine: line,
        companionNote: `${p.contactsMade}/${p.contactsTarget} contatos · ${p.returnVisitsDone}/${p.returnVisitsTarget} retorno · ${p.serviceActsDone}/${p.serviceActsTarget} serviço`,
        choices: [],
        canScheduleReturn: false,
        resolved: false,
      };
      return this.activeSession;
    }

    let progress = this.residentMap.get(door.id);
    const tpl = this.getTemplateForDoor(door.id);
    const seed = this.hashDoorIndex(door.id, 7);
    const adoptedHouse = getHouseById(door.id);
    const adoptedContact =
      adoptedHouse?.ocupada && adoptedHouse.residentNpcId
        ? getRpgState().livroDeArea.find((c) => c.id === adoptedHouse.residentNpcId) ?? null
        : null;

    if (!progress) {
      progress = {
        residenceId: door.id,
        name: adoptedContact?.name || adoptedHouse?.residentName || tpl.name,
        archetype: adoptedContact ? 'visita_retorno' : tpl.archetype,
        bond: adoptedContact?.bond ?? (adoptedContact ? 35 : 20),
        contacted: Boolean(adoptedContact),
        serviceDone: false,
        invitedSunday: false,
        lastOutcome: '',
        npcProfile: adoptedContact?.npcProfile
          ? { ...adoptedContact.npcProfile }
          : generateNPCProfile(
              this.mapResidentToNpcArchetype(tpl.archetype, seed),
              seed
            ),
      };
      this.residentMap.set(door.id, progress);
    } else {
      if (adoptedContact) {
        progress.name = adoptedContact.name;
        if (adoptedContact.npcProfile) {
          progress.npcProfile = { ...adoptedContact.npcProfile };
        }
        progress.archetype = 'visita_retorno';
      } else if (!progress.npcProfile) {
        progress.npcProfile = generateNPCProfile(
          this.mapResidentToNpcArchetype(progress.archetype, seed),
          seed
        );
      }
    }

    const cal = getGameCalendarState();
    const allAppts = getResolvedAppointments(cal);
    const pendingAppt =
      allAppts.find(
        (a) => a.residenceId === door.id && a.effectiveStatus === 'pendente'
      ) || null;
    const futureAppt =
      allAppts.find(
        (a) => a.residenceId === door.id && a.effectiveStatus === 'agendado'
      ) || null;

    let effectiveArchetype = progress.archetype;
    let greeting = tpl.greeting;
    let companionNote = tpl.companionHint;

    if (pendingAppt || futureAppt) {
      effectiveArchetype = 'visita_retorno';
      const refAppt = pendingAppt || futureAppt;
      greeting = `Olá, Élderes! Eu estava mesmo esperando por vocês (${refAppt?.weekdayLabel}, ${refAppt?.period === 'manha' ? 'manhã' : 'tarde'}). Que bom que puderam retornar!`;
      companionNote = refAppt?.notes || 'Visita de retorno pronta para dar continuidade ao ensino.';
    } else if (nightFactor > 0.65 && progress.archetype === 'ocupado') {
      greeting =
        'Boa noite, jovens! Já estamos jantando com a família agora, mas agradeço muito passarem aqui.';
    } else if (progress.contacted) {
      greeting = `Oi de novo, Élderes! Como vocês estão? Ficamos pensando na conversa anterior aqui em casa.`;
    }

    const choices: DialogueChoice[] = [];
    if (pendingAppt) {
      choices.push({
        id: 'complete_return_visit',
        label: 'Realizar visita de retorno combinada',
        sublabel: 'Cumpre o compromisso da agenda + fortalece o vínculo',
      });
    }
    choices.push({
      id: 'share_scripture',
      label: 'Compartilhar escritura e mensagem breve',
      sublabel: tpl.scripture.split('—')[0].trim(),
    });
    choices.push({
      id: 'offer_service',
      label:
        effectiveArchetype === 'pedido_servico'
          ? 'Ajudar na tarefa prática imediatamente'
          : 'Oferecer oração ou serviço prático',
      sublabel: 'Serviço cristão ao morador',
    });
    choices.push({
      id: 'invite_sunday',
      label: 'Convidar para a reunião dominical',
      sublabel: progress.invitedSunday
        ? 'Relembrar horário de domingo (9h) · -10 Espírito'
        : 'Convite especial da ala · -10 Espírito',
    });
    choices.push({
      id: 'polite_farewell',
      label: 'Agradecer com cordialidade',
      sublabel: 'Encerrar conversa respeitando o ritmo do morador',
    });

    this.activeSession = {
      door,
      isHome: false,
      residentName: progress.name,
      archetype: effectiveArchetype,
      archetypeLabel: ARCHETYPE_LABELS[effectiveArchetype],
      bond: progress.bond,
      npcProfile: { ...progress.npcProfile! },
      pendingAppointment: pendingAppt,
      scheduledAppointment: futureAppt,
      speakerLine: greeting,
      companionNote,
      scriptureRef: tpl.scripture,
      choices,
      canScheduleReturn: effectiveArchetype !== 'ocupado' || progress.bond >= 20,
      resolved: false,
    };

    return this.activeSession;
  }

  public applyChoice(choiceId: DialogueChoiceAction): DoorEncounterSession | null {
    const s = this.activeSession;
    if (!s || s.isHome) return s;

    const progress = this.residentMap.get(s.door.id);
    if (!progress) return s;

    const firstContactToday = !progress.contacted;

    const npcProfile =
      progress.npcProfile ??
      generateNPCProfile(this.mapResidentToNpcArchetype(progress.archetype, 11), 11);
    progress.npcProfile = npcProfile;

    if (choiceId === 'complete_return_visit' && s.pendingAppointment) {
      markAppointmentCompleted(s.pendingAppointment.id);
      progress.bond = Math.min(100, progress.bond + 28);
      npcProfile.testemunhoCristo = Math.min(100, npcProfile.testemunhoCristo + 15);
      npcProfile.resistencia = Math.max(0, npcProfile.resistencia - 6);
      progress.contacted = true;
      progress.lastOutcome = 'Visita de retorno concluída';
      this.dailyProgress.returnVisitsDone += 1;
      if (firstContactToday) this.dailyProgress.contactsMade += 1;

      s.speakerLine =
        'Essa mensagem tocou muito nosso coração hoje! Muito obrigado por cumprirem a visita combinada. Queremos continuar aprendendo juntos.';
      s.resultSummary = 'Visita de retorno concluída e marcada na Agenda Semanal.';
      s.pendingAppointment = null;
      s.canScheduleReturn = true;
    } else if (choiceId === 'share_scripture') {
      const gain = progress.archetype === 'ocupado' ? 10 : 20;
      progress.bond = Math.min(100, progress.bond + gain);
      npcProfile.testemunhoCristo = Math.min(100, npcProfile.testemunhoCristo + 8);
      npcProfile.resistencia = Math.max(0, npcProfile.resistencia - 4);
      progress.contacted = true;
      if (firstContactToday) this.dailyProgress.contactsMade += 1;
      if (progress.archetype === 'duvida_sincera') {
        s.speakerLine = `Essa escritura (${s.scriptureRef}) faz muito sentido para o momento que estou vivendo. Obrigado por explicarem com tanta clareza!`;
        progress.archetype = 'receptivo';
      } else if (progress.archetype === 'ocupado') {
        s.speakerLine =
          'Bonitas palavras, Élder. Mesmo com a pressa de hoje, levo essa lembrança comigo.';
      } else {
        s.speakerLine = `Que versículo especial: ${s.scriptureRef}. Agradecemos de coração pela visita!`;
      }
      s.resultSummary = 'Mensagem compartilhada com o morador.';
    } else if (choiceId === 'offer_service') {
      const isDirectRequest = progress.archetype === 'pedido_servico';
      const gain = isDirectRequest ? 30 : 18;
      progress.bond = Math.min(100, progress.bond + gain);
      npcProfile.resistencia = Math.max(0, npcProfile.resistencia - 8);
      npcProfile.testemunhoCristo = Math.min(100, npcProfile.testemunhoCristo + 6);
      progress.contacted = true;
      if (!progress.serviceDone) {
        progress.serviceDone = true;
        this.dailyProgress.serviceActsDone += 1;
      }
      if (firstContactToday) this.dailyProgress.contactsMade += 1;
      if (isDirectRequest) {
        progress.archetype = 'receptivo';
      }
      s.speakerLine = isDirectRequest
        ? 'Nossa, vocês tiraram um peso enorme das nossas costas! Muito obrigado mesmo por pararem para ajudar — quando quiserem voltar, a porta estará aberta!'
        : 'Que gesto gentil! Fico muito agradecido pela oração e disposição em ajudar nossa família.';
      s.resultSummary = 'Ato de serviço cristão registrado no dia.';
    } else if (choiceId === 'invite_sunday') {
      const spiritBefore = getSpiritLevel();
      const finalChance = calculateApproachSuccess(npcProfile, spiritBefore);
      consumeSpiritForApproach();
      const accepted = Math.random() * 100 <= finalChance;

      progress.contacted = true;
      if (firstContactToday) this.dailyProgress.contactsMade += 1;
      s.inviteSucceeded = accepted;

      if (accepted) {
        progress.bond = Math.min(100, progress.bond + 20);
        npcProfile.testemunhoCristo = Math.min(100, npcProfile.testemunhoCristo + 12);
        progress.invitedSunday = true;
        s.speakerLine =
          'Domingo às 9h na capela do bairro? Vamos nos organizar para ir conhecer sim, obrigado pelo convite!';
        s.resultSummary = `Convite aceito (${Math.round(finalChance)}% de sintonia · -10 Espírito).`;
      } else {
        progress.bond = Math.min(100, progress.bond + 4);
        s.speakerLine =
          'Agradeço o convite para domingo, Élderes, mas neste fim de semana não vamos conseguir ir.';
        s.resultSummary = `Convite recusado (${Math.round(finalChance)}% de sintonia · -10 Espírito).`;
      }
    } else if (choiceId === 'polite_farewell') {
      progress.bond = Math.min(100, progress.bond + 6);
      progress.contacted = true;
      if (firstContactToday) this.dailyProgress.contactsMade += 1;
      s.speakerLine = 'Tenham uma ótima caminhada pelo bairro, Élderes. Deus os abençoe!';
      s.resultSummary = 'Despedida cordial registrada.';
    }

    if (
      choiceId === 'share_scripture' ||
      choiceId === 'offer_service' ||
      choiceId === 'invite_sunday'
    ) {
      const cal = getGameCalendarState();
      const existingTodayOrActive = getAppointments().some(
        (a) =>
          a.residenceId === s.door.id &&
          (a.dateISO === cal.currentDateISO || a.status === 'agendado')
      );
      if (!existingTodayOrActive) {
        const noteText =
          choiceId === 'offer_service'
            ? 'Contato no portão: serviço cristão prestado à família.'
            : choiceId === 'invite_sunday'
              ? 'Contato no portão: convite feito para a reunião dominical.'
              : `Contato no portão: escritura compartilhada (${s.scriptureRef ?? 'Evangelho'}).`;
        const lessonLabel =
          choiceId === 'offer_service'
            ? 'Serviço Cristão ao Morador'
            : choiceId === 'invite_sunday'
              ? 'Convite · Reunião Dominical'
              : 'Mensagem do Evangelho';
        const logged = registerAppointment({
          personName: s.residentName,
          npcId: `res_${s.door.id}`,
          dateISO: cal.currentDateISO,
          period: cal.currentPeriod,
          residenceId: s.door.id,
          residenceRef: s.door.address,
          location: {
            x: s.door.x,
            y: s.door.y,
            z: s.door.z,
            label: s.door.address,
          },
          lessonOrCommitment: lessonLabel,
          notes: noteText,
          source: 'npc_dialogue',
        });
        markAppointmentCompleted(logged.id);
      }
    }

    s.bond = progress.bond;
    s.npcProfile = { ...npcProfile };
    s.archetype = progress.archetype;
    s.archetypeLabel = ARCHETYPE_LABELS[progress.archetype];
    s.canScheduleReturn = progress.bond >= 18;
    s.resolved = true;

    // Sync updated testemunhoCristo back to street contact if this house was adopted by a Pesquisador
    const adoptedHouse = getHouseById(s.door.id);
    if (adoptedHouse?.ocupada && adoptedHouse.residentNpcId) {
      const existingContact = getRpgState().livroDeArea.find(
        (c) => c.id === adoptedHouse.residentNpcId
      );
      if (existingContact) {
        upsertAreaBookContact({
          ...existingContact,
          bond: Math.min(100, Math.max(existingContact.bond, progress.bond)),
          statusLabel:
            choiceId === 'complete_return_visit'
              ? 'Visita de Retorno Concluída'
              : existingContact.statusLabel,
          npcProfile: { ...npcProfile },
        });
      }
    }

    this.saveResidentProgress();
    this.saveDailyProgress();
    this.rebuildMapMarkers();
    return s;
  }

  public scheduleReturnVisitForActive(dayOffset: 0 | 1, period: DayPeriod): Appointment | null {
    const s = this.activeSession;
    if (!s || s.isHome) return null;

    const cal = getGameCalendarState();
    const targetDateISO = dayOffset === 0 ? cal.currentDateISO : addDaysISO(cal.currentDateISO, 1);
    const targetPeriod: DayPeriod = dayOffset === 0 ? 'tarde' : period;
    const progress = this.residentMap.get(s.door.id);

    const created = registerAppointment({
      personName: s.residentName,
      npcId: `res_${s.door.id}`,
      dateISO: targetDateISO,
      period: targetPeriod,
      residenceId: s.door.id,
      residenceRef: s.door.address,
      location: {
        x: s.door.x,
        y: s.door.y,
        z: s.door.z,
        label: s.door.address,
      },
      lessonOrCommitment:
        progress?.archetype === 'pedido_servico'
          ? 'Visita de Retorno após Serviço'
          : 'Lição 1 · Visita de Retorno',
      notes:
        progress?.archetype === 'pedido_servico'
          ? 'Retorno após apoio prático na residência.'
          : 'Retorno agendado para aprofundar mensagem e convite.',
      source: 'npc_dialogue',
    });

    if (progress) {
      progress.archetype = 'visita_retorno';
      progress.bond = Math.min(100, progress.bond + 12);
      progress.contacted = true;
    }

    s.scheduledAppointment = created;
    s.bond = progress?.bond ?? s.bond;
    s.archetype = 'visita_retorno';
    s.archetypeLabel = ARCHETYPE_LABELS.visita_retorno;
    s.speakerLine = `Combinado! Fica anotado para ${getDayInfoFromISO(targetDateISO).weekdayName}, no período da ${targetPeriod === 'manha' ? 'manhã' : 'tarde'}. Esperamos vocês!`;
    s.resultSummary = 'Visita de retorno adicionada automaticamente ao Planejador e ao Mapa.';
    s.resolved = true;

    this.saveResidentProgress();
    this.saveDailyProgress();
    this.rebuildMapMarkers();
    return created;
  }

  public finishDayAtHome(): void {
    this.dailyProgress.dayEndedAtHome = true;
    this.saveDailyProgress();
    this.activeSession = null;
  }

  public closeSession(): void {
    this.activeSession = null;
  }

  public getActiveSession(): DoorEncounterSession | null {
    return this.activeSession;
  }

  public recordReturnVisitCompleted(): DailyMissionProgress {
    this.dailyProgress.returnVisitsDone += 1;
    this.saveDailyProgress();
    return this.getDailyProgress();
  }

  public resetMissionState(): void {
    this.residentMap.clear();
    this.activeSession = null;
    this.dailyProgress = this.loadDailyProgress();
    if (this.doors.length > 0) {
      this.initDoors(this.doors);
    } else {
      this.rebuildMapMarkers();
    }
  }
}
