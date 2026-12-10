import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarPlus,
  CheckCircle2,
  DoorOpen,
  Droplets,
  HeartHandshake,
  Sparkles,
} from 'lucide-react';
import { getGameCalendarState } from '../game/calendar';
import { InteriorLessonContext } from '../game/engine';
import { getHouseById } from '../game/housePool';
import {
  calculateBaptismInviteChance,
  calculateLessonSuccess,
  generateNPCProfile,
  getLessonThemeBonus,
  LESSON_TOPICS,
  LessonThemeId,
  LessonTopicOption,
  NPCProfile,
} from '../game/npcProfile';
import {
  Appointment,
  formatAppointmentTimeLabel,
  ResidenceLocation,
  scheduleAutoReturnVisit,
  scheduleBaptismAppointment,
} from '../game/planner';
import {
  addMissionPoints,
  AreaBookContact,
  consumeSpiritForLesson,
  getRpgState,
  LESSON_SPIRIT_COST,
  MissionaryRpgState,
  subscribeRpgState,
  upsertAreaBookContact,
} from '../game/rpgState';

interface LessonUIProps {
  context: InteriorLessonContext;
  chapelLocation: ResidenceLocation | null;
  onVisitProgressed?: () => void;
  onScheduledNotification?: (title: string, body: string) => void;
  onNotifyToast?: (message: string) => void;
  onCloseAndExit: () => void;
}

interface TaughtFeedback {
  topicTitle: string;
  accepted: boolean;
  reply: string;
  testemunhoGain: number;
  chanceUsed: number;
}

export function LessonUI({
  context,
  chapelLocation,
  onVisitProgressed,
  onScheduledNotification,
  onNotifyToast,
  onCloseAndExit,
}: LessonUIProps) {
  const [rpgState, setRpgState] = useState<MissionaryRpgState>(() => getRpgState());
  const [taughtIds, setTaughtIds] = useState<LessonThemeId[]>([]);
  const [feedback, setFeedback] = useState<TaughtFeedback | null>(null);
  const [baptismOutcome, setBaptismOutcome] = useState<{
    accepted: boolean;
    message: string;
    appointment?: Appointment;
  } | null>(null);
  const [scheduledReturnAppt, setScheduledReturnAppt] = useState<Appointment | null>(null);
  const hasCountedVisitRef = useRef(false);
  const fallbackProfileRef = useRef<NPCProfile>(generateNPCProfile('curioso', context.personName.length * 17 + 7));

  useEffect(() => {
    setRpgState(getRpgState());
    return subscribeRpgState((next) => setRpgState(next));
  }, []);

  const contact = useMemo<AreaBookContact | null>(() => {
    const byId = context.npcId
      ? rpgState.livroDeArea.find((c) => c.id === context.npcId)
      : undefined;
    if (byId) return byId;
    return (
      rpgState.livroDeArea.find(
        (c) => c.name.toLowerCase() === context.personName.toLowerCase()
      ) ?? null
    );
  }, [rpgState.livroDeArea, context.npcId, context.personName]);

  const npcProfile: NPCProfile = contact?.npcProfile ?? fallbackProfileRef.current;
  const testemunho = Math.max(0, Math.min(100, Math.round(npcProfile.testemunhoCristo)));
  const visitCount = contact?.visitCount ?? 1;
  const isBaptismScheduled = Boolean(contact?.baptismScheduled && !contact?.baptized);
  const isAlreadyBaptized = Boolean(contact?.baptized);

  // Pick 3 topic cards per teaching step (prioritizing untaught topics in this visit)
  const displayedTopics = useMemo<LessonTopicOption[]>(() => {
    const untaught = LESSON_TOPICS.filter((t) => !taughtIds.includes(t.id));
    if (untaught.length >= 3) return untaught.slice(0, 3);
    const pad = LESSON_TOPICS.filter((t) => taughtIds.includes(t.id));
    return [...untaught, ...pad].slice(0, 3);
  }, [taughtIds]);

  const maxTopicsPerVisit = 2;
  const canTeachMore = taughtIds.length < maxTopicsPerVisit && !isAlreadyBaptized;
  const canInviteBaptism =
    (visitCount >= 2 || testemunho >= 45) && !isBaptismScheduled && !isAlreadyBaptized;

  const persistContactUpdate = (
    nextProfile: NPCProfile,
    nextVisitCount: number,
    extra?: Partial<AreaBookContact>
  ) => {
    const cal = getGameCalendarState();
    const house = getHouseById(context.door.id);
    const nextTestemunho = Math.round(nextProfile.testemunhoCristo);
    const defaultStatus = nextTestemunho >= 80
      ? 'Pronto para o Batismo!'
      : nextTestemunho >= 45
        ? 'Fé em Crescimento'
        : `Em Ensino · Visita ${nextVisitCount}`;

    const contactId = contact?.id ?? context.npcId ?? `npc_${context.door.id}`;
    upsertAreaBookContact({
      id: contactId,
      name: contact?.name ?? context.personName,
      address: house?.endereco ?? contact?.address ?? context.address,
      casaId: contact?.casaId ?? house?.id ?? context.door.id,
      statusLabel: extra?.statusLabel ?? (contact?.baptismScheduled ? 'Batismo Marcado!' : defaultStatus),
      notes:
        extra?.notes ??
        contact?.notes ??
        `Recebidos na sala de estar. Testemunho de Jesus Cristo: ${nextTestemunho}%.`,
      bond: Math.min(100, (contact?.bond ?? 35) + 12),
      savedAtISO: contact?.savedAtISO ?? cal.currentDateISO,
      necessidadeDescoberta: contact?.necessidadeDescoberta ?? null,
      npcProfile: nextProfile,
      visitCount: nextVisitCount,
      baptismDateISO: extra?.baptismDateISO ?? contact?.baptismDateISO ?? null,
      baptismScheduled: extra?.baptismScheduled ?? contact?.baptismScheduled ?? false,
      baptized: contact?.baptized ?? false,
      baptizedAtISO: contact?.baptizedAtISO ?? null,
    });
  };

  const handleTeachTopic = (topic: LessonTopicOption) => {
    if (!canTeachMore) return;

    const spiritBefore = rpgState.spiritLevel;
    consumeSpiritForLesson();

    const bonus = getLessonThemeBonus(topic, npcProfile, contact?.necessidadeDescoberta);
    const chance = calculateLessonSuccess(npcProfile, spiritBefore, bonus);
    const roll = Math.random() * 100;
    const accepted = roll < chance;

    const gain = accepted ? 18 + Math.floor(Math.random() * 8) : 5;
    const nextTestemunho = Math.min(100, npcProfile.testemunhoCristo + gain);
    const nextResistencia = accepted
      ? Math.max(0, npcProfile.resistencia - 3)
      : Math.max(0, npcProfile.resistencia - 1);

    const updatedProfile: NPCProfile = {
      ...npcProfile,
      testemunhoCristo: nextTestemunho,
      resistencia: nextResistencia,
    };

    const nextVisits = hasCountedVisitRef.current ? visitCount : visitCount + 1;
    if (!hasCountedVisitRef.current) {
      hasCountedVisitRef.current = true;
      onVisitProgressed?.();
    }

    if (accepted) {
      addMissionPoints(30);
    }

    persistContactUpdate(updatedProfile, nextVisits, {
      notes: accepted
        ? `Lição "${topic.title}" tocante (+${gain}% Testemunho).`
        : `Dúvidas sinceras sobre "${topic.title}" (+${gain}% Testemunho).`,
    });

    setTaughtIds((prev) => (prev.includes(topic.id) ? prev : [...prev, topic.id]));
    setFeedback({
      topicTitle: topic.title,
      accepted,
      reply: accepted ? topic.positiveReply : topic.doubtReply,
      testemunhoGain: gain,
      chanceUsed: Math.round(chance),
    });
  };

  const handleInviteBaptism = () => {
    if (!canInviteBaptism) return;
    const chance = calculateBaptismInviteChance(npcProfile, rpgState.spiritLevel, visitCount);
    const accepted = Math.random() * 100 < chance;

    if (accepted) {
      const appt = scheduleBaptismAppointment({
        personName: context.personName,
        npcId: contact?.id ?? context.npcId ?? `npc_${context.door.id}`,
        residenceId: context.door.id,
        chapelLocation,
      });
      const nextProfile: NPCProfile = {
        ...npcProfile,
        testemunhoCristo: Math.min(100, npcProfile.testemunhoCristo + 6),
      };
      persistContactUpdate(nextProfile, visitCount, {
        baptismScheduled: true,
        baptismDateISO: appt.dateISO,
        statusLabel: 'Batismo Marcado!',
        notes: `Batismo agendado para ${appt.weekdayLabel} (tarde) na Capela da Vila Mariana.`,
      });
      addMissionPoints(45);
      setBaptismOutcome({
        accepted: true,
        appointment: appt,
        message: `"Sim! Quero seguir o exemplo do Salvador e marcar meu batismo para ${appt.weekdayLabel} à tarde!"`,
      });
      onScheduledNotification?.(
        'Batismo Agendado!',
        `${context.personName} · ${appt.weekdayLabel}, ${formatAppointmentTimeLabel(appt.period)} na Capela`
      );
      onNotifyToast?.(`Batismo de ${context.personName} agendado para ${appt.weekdayLabel}!`);
    } else {
      const nextProfile: NPCProfile = {
        ...npcProfile,
        testemunhoCristo: Math.min(100, npcProfile.testemunhoCristo + 3),
      };
      persistContactUpdate(nextProfile, visitCount);
      setBaptismOutcome({
        accepted: false,
        message:
          '"Ainda sinto que preciso estudar mais algumas lições e orar para ter certeza antes de marcar a data."',
      });
    }
  };

  const handleScheduleReturn = (daysAhead: 2 | 3) => {
    const house = getHouseById(context.door.id);
    const appt = scheduleAutoReturnVisit({
      personName: context.personName,
      npcId: contact?.id ?? context.npcId ?? `npc_${context.door.id}`,
      residenceId: context.door.id,
      residenceRef: house?.endereco ?? context.address,
      location: house
        ? { x: house.x, y: house.y, z: house.z, label: house.endereco }
        : { x: context.door.x, y: context.door.y, z: context.door.z, label: context.address },
      daysAhead,
      lessonLabel:
        testemunho >= 60
          ? 'Visita de Preparação para o Batismo'
          : `Visita de Retorno · Lição ${Math.min(4, visitCount + 1)}`,
    });
    setScheduledReturnAppt(appt);
    onScheduledNotification?.(
      'Retorno Confirmado',
      `${context.personName} · ${appt.weekdayLabel}, ${formatAppointmentTimeLabel(appt.period)}`
    );
    onNotifyToast?.(`Próxima visita marcada para ${appt.weekdayLabel} (+${daysAhead} dias)`);
  };

  const handleExit = () => {
    if (!scheduledReturnAppt && !isBaptismScheduled && !isAlreadyBaptized) {
      const house = getHouseById(context.door.id);
      const autoAppt = scheduleAutoReturnVisit({
        personName: context.personName,
        npcId: contact?.id ?? context.npcId ?? `npc_${context.door.id}`,
        residenceId: context.door.id,
        residenceRef: house?.endereco ?? context.address,
        location: house
          ? { x: house.x, y: house.y, z: house.z, label: house.endereco }
          : { x: context.door.x, y: context.door.y, z: context.door.z, label: context.address },
        daysAhead: 2,
      });
      onNotifyToast?.(`Retorno automático anotado para ${autoAppt.weekdayLabel}`);
    }
    onCloseAndExit();
  };

  const inviteChancePreview = Math.round(
    calculateBaptismInviteChance(npcProfile, rpgState.spiritLevel, visitCount)
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Lição na casa de ${context.personName}`}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="pointer-events-auto fixed inset-x-0 bottom-0 z-40 flex justify-center p-3 sm:p-5 bg-gradient-to-t from-black/80 via-black/45 to-transparent"
    >
      <div className="w-full max-w-3xl max-h-[84dvh] overflow-y-auto rounded-2xl border border-[#e8c678]/45 bg-[#111620]/96 p-4 sm:p-5 text-[#f4efe4] shadow-[0_24px_60px_rgba(0,0,0,0.8)]">
        {/* Top Lesson HUD: Name, Spirit Level, and Testemunho de Cristo */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-white/10 pb-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-[#e8c678]/18 px-2 py-0.5 text-[11px] font-bold text-[#e8c678]">
                <BookOpen className="h-3 w-3" />
                <span>Sala de Estar · Visita {visitCount}</span>
              </span>
              <span className="text-[11px] font-medium text-[#7dd3fc]">
                {npcProfile.archetypeLabel}
                {contact?.necessidadeDescoberta ? ` · Busca ${contact.necessidadeDescoberta}` : ''}
              </span>
            </div>
            <h2 className="mt-1 font-display text-2xl font-bold tracking-wide text-white leading-tight truncate">
              {context.personName}
            </h2>
            <p className="text-xs text-[#a8b0be] truncate">{context.address}</p>
          </div>

          <div className="flex flex-col sm:items-end gap-2 shrink-0">
            <div className="flex items-center gap-2 text-xs">
              <Sparkles className="h-3.5 w-3.5 text-[#7dd3fc]" />
              <span className="text-[#c8c2b6]">Espírito da Dupla:</span>
              <strong className="tabular-nums text-[#7dd3fc]">
                {Math.round(rpgState.spiritLevel)}%
              </strong>
              <span className="text-[10px] text-[#9fa8b7]">(-{LESSON_SPIRIT_COST}% / princípio)</span>
            </div>

            <div className="w-full sm:w-56">
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-[#e8c678]">Testemunho de Jesus Cristo</span>
                <span
                  className={`font-bold tabular-nums ${
                    testemunho >= 80 ? 'text-[#fde7a9]' : 'text-[#e8c678]'
                  }`}
                >
                  {testemunho}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Testemunho de Jesus Cristo"
                aria-valuenow={testemunho}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2.5 w-full overflow-hidden rounded-full bg-white/12 ring-1 ring-white/10"
              >
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${testemunho}%`,
                    background:
                      testemunho >= 80
                        ? 'linear-gradient(90deg, #f59e0b 0%, #fde7a9 65%, #ffffff 100%)'
                        : 'linear-gradient(90deg, #e8c678 0%, #fde7a9 60%, #7dd3fc 100%)',
                  }}
                />
              </div>
              {testemunho >= 80 && (
                <div className="mt-1 text-[10px] font-bold text-[#6ee7b7]">
                  Fé sólida para o batismo (≥ 80%)
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Researcher Reaction Bubble */}
        {feedback && (
          <div
            className={`mt-3.5 rounded-xl border p-3.5 ${
              feedback.accepted
                ? 'border-[#e8c678]/55 bg-[#1b2432]'
                : 'border-sky-400/35 bg-[#151e2b]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#e8c678]">{feedback.topicTitle}</span>
              <span
                className={`font-bold tabular-nums ${
                  feedback.accepted ? 'text-[#6ee7b7]' : 'text-[#7dd3fc]'
                }`}
              >
                {feedback.accepted
                  ? `Tocou o coração (+${feedback.testemunhoGain}% Testemunho)`
                  : `Dúvida sincera (+${feedback.testemunhoGain}% Testemunho)`}
              </span>
            </div>
            <p className="mt-1.5 text-sm leading-relaxed text-[#f4efe4]">
              {feedback.reply}
            </p>
          </div>
        )}

        {/* Baptism Invitation Feedback */}
        {baptismOutcome && (
          <div
            className={`mt-3 rounded-xl border p-3.5 ${
              baptismOutcome.accepted
                ? 'border-[#fde7a9]/70 bg-[#252014]'
                : 'border-white/15 bg-[#171d28]'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-bold text-[#fde7a9]">
              <Droplets className="h-4 w-4" />
              <span>
                {baptismOutcome.accepted
                  ? `Desafio Batismal Aceito · ${baptismOutcome.appointment?.weekdayLabel ?? 'Sábado'} à tarde`
                  : 'Resposta ao Desafio Batismal'}
              </span>
            </div>
            <p className="mt-1 text-sm text-[#f4efe4]">{baptismOutcome.message}</p>
            {baptismOutcome.accepted && testemunho < 80 && (
              <p className="mt-1.5 text-[11px] text-[#e8c678]">
                Lembrete: continue ensinando nas próximas visitas para elevar o Testemunho acima de 80% antes do dia do batismo na Capela.
              </p>
            )}
          </div>
        )}

        {/* 3 Selectable Lesson Topic Cards */}
        <div className="mt-3.5">
          <div className="mb-2 flex items-center justify-between text-xs text-[#b8b1a4]">
            <span>
              {canTeachMore
                ? `Escolha um princípio do Evangelho para ensinar (${taughtIds.length}/${maxTopicsPerVisit} nesta visita):`
                : 'Princípios desta visita concluídos. Combine o próximo passo ou saia da casa.'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {displayedTopics.map((topic) => {
              const alreadyTaught = taughtIds.includes(topic.id);
              const bonus = getLessonThemeBonus(
                topic,
                npcProfile,
                contact?.necessidadeDescoberta
              );
              const chance = Math.round(
                calculateLessonSuccess(npcProfile, rpgState.spiritLevel, bonus)
              );
              const disabled = alreadyTaught || !canTeachMore;

              return (
                <button
                  key={topic.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => handleTeachTopic(topic)}
                  className={`flex flex-col justify-between rounded-xl border p-3 text-left transition-all ${
                    alreadyTaught
                      ? 'border-[#6ee7b7]/40 bg-[#14221e] opacity-75 cursor-default'
                      : disabled
                        ? 'border-white/10 bg-white/4 opacity-55 cursor-not-allowed'
                        : 'border-white/15 bg-[#18202d] hover:border-[#e8c678]/80 hover:bg-[#1f2939] cursor-pointer'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="text-xs font-bold text-white leading-snug">
                        {topic.title}
                      </span>
                      {alreadyTaught ? (
                        <CheckCircle2 className="h-4 w-4 text-[#6ee7b7] shrink-0" />
                      ) : (
                        <span className="shrink-0 rounded bg-[#e8c678]/18 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[#e8c678]">
                          {chance}%
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-[#c8c2b6]">
                      {topic.subtitle}
                    </p>
                  </div>

                  <div className="mt-2.5 pt-2 border-t border-white/8 flex items-center justify-between text-[10px]">
                    <span className="text-[#9fa8b7] truncate pr-1">{topic.scripture.split('—')[0]}</span>
                    {bonus > 0 && !alreadyTaught && (
                      <span className="shrink-0 font-bold text-[#6ee7b7]">+15% Afinidade</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Baptism Challenge + Auto-Return + Exit Footer */}
        <div className="mt-4 pt-3.5 border-t border-white/10 flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {canInviteBaptism && (
              <button
                type="button"
                onClick={handleInviteBaptism}
                className="min-h-[42px] px-4 rounded-xl bg-gradient-to-r from-[#e8c678] to-[#f6d98f] text-[#11151b] text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-lg hover:brightness-105 cursor-pointer"
              >
                <HeartHandshake className="h-4 w-4" />
                <span>Convidar para o Batismo ({inviteChancePreview}%)</span>
              </button>
            )}

            {isBaptismScheduled && !baptismOutcome && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#e8c678]/50 bg-[#e8c678]/14 px-3 py-2 text-xs font-semibold text-[#fde7a9]">
                <Droplets className="h-3.5 w-3.5" />
                <span>Batismo agendado no Planejador</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => handleScheduleReturn(2)}
              className={`min-h-[40px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                scheduledReturnAppt
                  ? 'border-[#6ee7b7]/50 bg-[#152822] text-[#6ee7b7]'
                  : 'border-white/18 bg-white/6 text-[#f4efe4] hover:bg-white/12'
              }`}
            >
              <CalendarPlus className="h-3.5 w-3.5 text-[#e8c678]" />
              <span>Retorno +2 dias</span>
            </button>

            <button
              type="button"
              onClick={() => handleScheduleReturn(3)}
              className="min-h-[40px] px-3 rounded-lg border border-white/18 bg-white/6 text-[#f4efe4] hover:bg-white/12 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarPlus className="h-3.5 w-3.5 text-[#7dd3fc]" />
              <span>Retorno +3 dias</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleExit}
            className="min-h-[42px] px-4 rounded-xl bg-[#7dd3fc] hover:bg-[#9ae0fd] text-[#0c1018] text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <DoorOpen className="h-4 w-4" />
            <span>Encerrar Visita e Sair</span>
          </button>
        </div>
      </div>
    </div>
  );
}
