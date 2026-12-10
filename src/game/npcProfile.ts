export type NPCArchetype = 'cetico' | 'ocupado' | 'curioso' | 'religioso';

export interface NPCProfile {
  archetype: NPCArchetype;
  archetypeLabel: string;
  receptividadeBase: number; // 0.15 .. 0.75
  aberturaEspiritual: number; // 0.5 .. 1.5
  resistencia: number; // 0 .. 40
  testemunhoCristo: number; // starts 5 .. 25, max 100
}

export type SpiritualAttunementTier = 'baixa' | 'media' | 'alta';

export interface SpiritualAttunementInfo {
  tier: SpiritualAttunementTier;
  label: string;
  colorHex: string;
  ringBgClass: string;
  badgeTextClass: string;
  finalChance: number;
}

export const NPC_ARCHETYPE_LABELS: Record<NPCArchetype, string> = {
  cetico: 'Cético',
  ocupado: 'Ocupado',
  curioso: 'Curioso',
  religioso: 'Religioso',
};

const ARCHETYPE_RANGES: Record<
  NPCArchetype,
  {
    recMin: number;
    recMax: number;
    abMin: number;
    abMax: number;
    resMin: number;
    resMax: number;
    testMin: number;
    testMax: number;
  }
> = {
  cetico: {
    recMin: 0.15,
    recMax: 0.30,
    abMin: 0.80,
    abMax: 1.20,
    resMin: 24,
    resMax: 40,
    testMin: 5,
    testMax: 12,
  },
  ocupado: {
    recMin: 0.28,
    recMax: 0.46,
    abMin: 0.55,
    abMax: 1.15,
    resMin: 16,
    resMax: 32,
    testMin: 8,
    testMax: 16,
  },
  curioso: {
    recMin: 0.44,
    recMax: 0.62,
    abMin: 0.90,
    abMax: 1.35,
    resMin: 6,
    resMax: 18,
    testMin: 12,
    testMax: 21,
  },
  religioso: {
    recMin: 0.55,
    recMax: 0.75,
    abMin: 1.05,
    abMax: 1.50,
    resMin: 0,
    resMax: 12,
    testMin: 15,
    testMax: 25,
  },
};

const ARCHETYPES: ReadonlyArray<NPCArchetype> = [
  'cetico',
  'ocupado',
  'curioso',
  'religioso',
];

function seededUnit(seed: number, salt: number): number {
  const x = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function lerpRange(min: number, max: number, t: number): number {
  return min + (max - min) * Math.max(0, Math.min(1, t));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function generateNPCProfile(
  archetype?: NPCArchetype,
  seed?: number
): NPCProfile {
  const r0 = seed !== undefined ? seededUnit(seed, 1) : Math.random();
  const r1 = seed !== undefined ? seededUnit(seed, 2) : Math.random();
  const r2 = seed !== undefined ? seededUnit(seed, 3) : Math.random();
  const r3 = seed !== undefined ? seededUnit(seed, 4) : Math.random();
  const r4 = seed !== undefined ? seededUnit(seed, 5) : Math.random();

  const chosenArchetype =
    archetype ?? ARCHETYPES[Math.min(ARCHETYPES.length - 1, Math.floor(r0 * ARCHETYPES.length))];
  const cfg = ARCHETYPE_RANGES[chosenArchetype];

  return {
    archetype: chosenArchetype,
    archetypeLabel: NPC_ARCHETYPE_LABELS[chosenArchetype],
    receptividadeBase: round2(lerpRange(cfg.recMin, cfg.recMax, r1)),
    aberturaEspiritual: round2(lerpRange(cfg.abMin, cfg.abMax, r2)),
    resistencia: Math.round(lerpRange(cfg.resMin, cfg.resMax, r3)),
    testemunhoCristo: Math.round(lerpRange(cfg.testMin, cfg.testMax, r4)),
  };
}

/**
 * Pure probability motor (Pokémon GO style approach success calculation).
 * Strict range: [5, 95] — never 100% guaranteed even at spiritLevel === 100.
 */
export function calculateApproachSuccess(npc: NPCProfile, spiritLevel: number): number {
  const clampedSpirit = Math.max(0, Math.min(100, Number.isFinite(spiritLevel) ? spiritLevel : 0));
  const rawChance =
    npc.receptividadeBase * 100 +
    clampedSpirit * 0.45 * npc.aberturaEspiritual -
    npc.resistencia;
  const finalChance = Math.min(95, Math.max(5, rawChance));
  return finalChance;
}

export function getSpiritualAttunementInfo(
  npc: NPCProfile,
  spiritLevel: number
): SpiritualAttunementInfo {
  const finalChance = calculateApproachSuccess(npc, spiritLevel);
  if (finalChance >= 68) {
    return {
      tier: 'alta',
      label: 'Sintonia Alta',
      colorHex: '#34d399',
      ringBgClass: 'text-emerald-400',
      badgeTextClass: 'text-[#8ce3b4]',
      finalChance,
    };
  }
  if (finalChance >= 42) {
    return {
      tier: 'media',
      label: 'Sintonia Média',
      colorHex: '#f5b942',
      ringBgClass: 'text-amber-400',
      badgeTextClass: 'text-[#f3cf7a]',
      finalChance,
    };
  }
  return {
    tier: 'baixa',
    label: 'Sintonia Baixa',
    colorHex: '#f87171',
    ringBgClass: 'text-rose-400',
    badgeTextClass: 'text-[#fca5a5]',
    finalChance,
  };
}

export type LessonThemeId =
  | 'restauracao'
  | 'plano_salvacao'
  | 'fe_arrependimento'
  | 'livro_mormon';

export interface LessonTopicOption {
  id: LessonThemeId;
  title: string;
  subtitle: string;
  scripture: string;
  principleText: string;
  positiveReply: string;
  doubtReply: string;
  bestArchetypes: readonly NPCArchetype[];
  bestNeeds: readonly ('Família' | 'Propósito' | 'Paz')[];
}

export const LESSON_TOPICS: ReadonlyArray<LessonTopicOption> = [
  {
    id: 'restauracao',
    title: 'A Restauração do Evangelho',
    subtitle: 'Deus ama Seus filhos e chamou profetas vivos nos últimos dias.',
    scripture: 'Tiago 1:5 — "Se algum de vós tem falta de sabedoria, peça-a a Deus."',
    principleText:
      'Explicamos como o Pai Celestial responde orações sinceras e restaurou a Igreja de Jesus Cristo com Sua autoridade completa.',
    positiveReply:
      'Faz tanto sentido que Deus continue falando conosco hoje! Senti uma paz muito clara ao ouvir sobre a oração de Joseph Smith.',
    doubtReply:
      'É uma história interessante, mas ainda preciso pensar e orar com calma sobre o que ela significa para mim.',
    bestArchetypes: ['curioso', 'religioso'],
    bestNeeds: ['Propósito'],
  },
  {
    id: 'plano_salvacao',
    title: 'O Plano de Salvação',
    subtitle: 'De onde viemos, por que estamos aqui e o propósito eterno da família.',
    scripture: 'Alma 34:32 — "Esta vida é o tempo para os homens se prepararem para encontrar Deus."',
    principleText:
      'Compartilhamos sobre o amor do Pai Celestial, nosso propósito nesta Terra e a esperança da vida eterna ao lado de quem amamos.',
    positiveReply:
      'Saber que nossa vida e nossa família têm um propósito tão grande trouxe um consolo enorme ao meu coração!',
    doubtReply:
      'Confesso que ainda tenho dúvidas sobre algumas partes desse plano, principalmente nos dias mais difíceis.',
    bestArchetypes: ['ocupado', 'religioso'],
    bestNeeds: ['Família', 'Propósito'],
  },
  {
    id: 'fe_arrependimento',
    title: 'Fé em Jesus Cristo e Arrependimento',
    subtitle: 'Paz no coração ao confiar no Salvador e recomeçar cada dia.',
    scripture: 'Morôni 10:32 — "Vinde a Cristo, sede aperfeiçoados nele."',
    principleText:
      'Testificamos sobre a graça e o sacrifício de Jesus Cristo, que nos fortalece para mudar, perdoar e sentir paz verdadeira.',
    positiveReply:
      'Senti muito o Espírito ao falar do Salvador. Quero colocar mais fé em Jesus Cristo nas decisões da minha semana.',
    doubtReply:
      'Eu acredito em Deus, mas às vezes acho difícil saber como mudar meus hábitos no dia a dia.',
    bestArchetypes: ['religioso', 'cetico'],
    bestNeeds: ['Paz'],
  },
  {
    id: 'livro_mormon',
    title: 'O Livro de Mórmon e Oração',
    subtitle: 'Um segundo testemunho de Jesus Cristo que fortalece o testemunho pessoal.',
    scripture: 'Morôni 10:4–5 — "Pelo poder do Espírito Santo podeis saber a verdade de todas as coisas."',
    principleText:
      'Convidamos a ler alguns versículos do Livro de Mórmon e perguntar a Deus em oração sincera se esta mensagem é verdadeira.',
    positiveReply:
      'Gostei muito de saber que posso ler e pedir uma resposta direta a Deus! Vou separar uns minutos para ler hoje à noite.',
    doubtReply:
      'Vou guardar o capítulo sugerido, mas ainda não tenho certeza de quando vou conseguir ler com atenção.',
    bestArchetypes: ['curioso', 'cetico'],
    bestNeeds: ['Paz', 'Propósito'],
  },
];

export function getLessonThemeBonus(
  topic: LessonTopicOption,
  npc: NPCProfile,
  necessidadeDescoberta?: 'Família' | 'Propósito' | 'Paz' | null
): number {
  const archetypeMatch = topic.bestArchetypes.includes(npc.archetype);
  const needMatch = Boolean(necessidadeDescoberta && topic.bestNeeds.includes(necessidadeDescoberta));
  return archetypeMatch || needMatch ? 15 : 0;
}

/**
 * Exact Lesson Teaching Probability Formula (strictly clamped [10, 95], never 100%).
 */
export function calculateLessonSuccess(
  npc: NPCProfile,
  spiritLevel: number,
  themeBonus: number
): number {
  const clampedSpirit = Math.max(0, Math.min(100, Number.isFinite(spiritLevel) ? spiritLevel : 0));
  const rawLessonChance =
    npc.receptividadeBase * 100 +
    clampedSpirit * 0.5 * npc.aberturaEspiritual +
    themeBonus -
    npc.resistencia;
  return Math.min(95, Math.max(10, rawLessonChance));
}

export function calculateBaptismInviteChance(
  npc: NPCProfile,
  spiritLevel: number,
  visitCount: number
): number {
  const clampedSpirit = Math.max(0, Math.min(100, Number.isFinite(spiritLevel) ? spiritLevel : 0));
  const raw =
    npc.testemunhoCristo * 0.72 +
    clampedSpirit * 0.3 * npc.aberturaEspiritual +
    npc.receptividadeBase * 22 +
    Math.min(12, Math.max(0, visitCount - 1) * 4) -
    npc.resistencia * 0.55;
  return Math.min(95, Math.max(10, raw));
}

