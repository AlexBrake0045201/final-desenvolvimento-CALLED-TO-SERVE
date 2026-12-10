import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Armchair,
  Award,
  Bell,
  Bike,
  CalendarPlus,
  Camera,
  ChevronDown,
  ChevronUp,
  Church,
  Clock,
  DoorOpen,
  Droplets,
  Home,
  Map as MapIcon,
  Maximize2,
  Menu,
  MessageCircle,
  Minimize2,
  Monitor,
  MousePointerClick,
  Navigation,
  Play,
  Smartphone,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { FullMapModal } from './components/FullMapModal';
import { LessonUI } from './components/LessonUI';
import { MentalPrayerButton } from './components/MentalPrayerButton';
import { Minimap } from './components/Minimap';
import { PhoneAppId, PhonePushNotification, PhoneUI } from './components/PhoneUI';
import { PhotoModeHud } from './components/PhotoModeHud';
import { PedestrianDialogueModal } from './components/PedestrianDialogueModal';
import { TouchControls } from './components/TouchControls';
import { DayPeriod, getGameCalendarState, subscribeCalendar } from './game/calendar';
import {
  BikeUiState,
  CalledToServeEngine,
  InteriorLessonContext,
  PhotoCaptureResult,
  PhotoModeUiState,
  PlatformMode,
  PrayerUiState,
} from './game/engine';
import {
  adoptFreeHouseForNpc,
  clearActiveGpsTarget,
  releaseHouse,
  setActiveGpsTarget,
} from './game/housePool';
import {
  DailyMissionProgress,
  DialogueChoiceAction,
  DoorEncounterSession,
} from './game/missionLoop';
import {
  PedestrianApproachChoice,
  PedestrianEncounterSession,
} from './game/pedestrianSystem';
import {
  formatAppointmentTimeLabel,
  getAppointments,
  getDueBaptismAppointments,
  postponeBaptismAppointment,
  ResolvedAppointment,
  scheduleAutoReturnVisit,
  subscribePlanner,
} from './game/planner';
import {
  adjustSpiritLevel,
  getRpgState,
  MissionaryRpgState,
  recordBaptismSuccess,
  registrarContatoECompromisso,
  resetAllMissionProgress,
  subscribeRpgState,
  upsertAreaBookContact,
} from './game/rpgState';
import {
  CameraPerspective,
  DayPhaseId,
  DoorTarget,
  MinimapSnapshot,
  SceneMode,
  WorldColliders,
} from './game/types';
import { useIsMobile } from './hooks/useIsMobile';

function cameraModeLabel(mode: CameraPerspective): string {
  if (mode === 'firstPerson') return '1ª Pessoa';
  if (mode === 'wide') return '3ª Pessoa Ampla';
  return 'Sobre o Ombro';
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function detectTouchDeviceHint(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return coarse || (navigator.maxTouchPoints ?? 0) > 0;
}

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

function getFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function requestFullscreenSilently(): void {
  try {
    const el = document.documentElement as FullscreenElement;
    if (typeof el.requestFullscreen === 'function') {
      const res = el.requestFullscreen();
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      const res = el.webkitRequestFullscreen();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => {});
      }
    }
  } catch {
    // Ignore browser/iframe fullscreen restrictions
  }
}

function exitFullscreenSilently(): void {
  try {
    const doc = document as FullscreenDocument;
    if (typeof doc.exitFullscreen === 'function') {
      const res = doc.exitFullscreen();
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } else if (typeof doc.webkitExitFullscreen === 'function') {
      const res = doc.webkitExitFullscreen();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => {});
      }
    }
  } catch {
    // Ignore fullscreen exit errors
  }
}

const INITIAL_SNAPSHOT: MinimapSnapshot = {
  playerX: -2.0,
  playerZ: 46.5,
  playerYaw: 0.35,
  companionX: -3.35,
  companionZ: 45.95,
  companionYaw: 0.35,
  cameraYaw: 0.35,
  speed: 0,
  isRunning: false,
};

export default function App() {
  const isMobile = useIsMobile();
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<CalledToServeEngine | null>(null);

  const recommendedPlatform = useMemo<PlatformMode>(
    () => (isMobile || detectTouchDeviceHint() ? 'mobile' : 'pc'),
    [isMobile]
  );

  const [loadProgress, setLoadProgress] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isTitleScreen, setIsTitleScreen] = useState(true);
  const [platformMode, setPlatformMode] = useState<PlatformMode>(() =>
    isMobile ? 'mobile' : 'pc'
  );
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPointerLocked, setIsPointerLocked] = useState(false);
  const [pointerLockBlocked, setPointerLockBlocked] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [isMapOpen, setIsMapOpen] = useState(false);
  const [isPhoneOpen, setIsPhoneOpen] = useState(false);
  const [phoneInitialApp, setPhoneInitialApp] = useState<PhoneAppId>('home');
  const [pushNotification, setPushNotification] = useState<PhonePushNotification | null>(null);
  const [rpgState, setRpgState] = useState<MissionaryRpgState>(() => getRpgState());
  const [doorEncounter, setDoorEncounter] = useState<DoorEncounterSession | null>(null);
  const [pedestrianEncounter, setPedestrianEncounter] =
    useState<PedestrianEncounterSession | null>(null);
  const [dailyProgress, setDailyProgress] = useState<DailyMissionProgress>({
    dateISO: '',
    contactsMade: 0,
    contactsTarget: 3,
    returnVisitsDone: 0,
    returnVisitsTarget: 1,
    serviceActsDone: 0,
    serviceActsTarget: 1,
    dayEndedAtHome: false,
  });
  const [daySpeed, setDaySpeed] = useState<number>(1);
  const [isMuted, setIsMuted] = useState(false);
  const [colliders, setColliders] = useState<WorldColliders | null>(null);
  const [snapshot, setSnapshot] = useState<MinimapSnapshot>(INITIAL_SNAPSHOT);
  const [bikeUi, setBikeUi] = useState<BikeUiState>({
    nearBike: false,
    isRidingBike: false,
    eyelidAmount: 0,
    isTransitioning: false,
    nearInteractable: null,
    cameraMode: 'ots',
    focusZoom: false,
    reticleTarget: null,
    nearDoorAddress: null,
    nearDoorIsHome: false,
    nearDoorIsChapel: false,
    nearDoorIsGpsTarget: false,
    nearPedestrianName: null,
    sceneMode: 'outdoor',
    nearChairsToSit: false,
  });
  const [fadeAlpha, setFadeAlpha] = useState(0);
  const [sceneMode, setSceneMode] = useState<SceneMode>('outdoor');
  const [activeLessonCtx, setActiveLessonCtx] = useState<InteriorLessonContext | null>(null);
  const [baptismCeremonyCtx, setBaptismCeremonyCtx] = useState<InteriorLessonContext | null>(null);
  const [baptismCeremonyRecorded, setBaptismCeremonyRecorded] = useState(false);
  const [chapelDoor, setChapelDoor] = useState<DoorTarget | null>(null);
  const [chapelModalState, setChapelModalState] = useState<{
    door: DoorTarget;
    kind: 'postpone' | 'info';
    candidateName?: string;
    testemunho?: number;
    appointmentId?: string;
    npcId?: string | null;
    houseId?: string | null;
    address?: string;
  } | null>(null);
  const [dueBaptisms, setDueBaptisms] = useState<ResolvedAppointment[]>(() =>
    getDueBaptismAppointments(getGameCalendarState())
  );
  const [photoUi, setPhotoUi] = useState<PhotoModeUiState>({
    active: false,
    altitude: 0,
    targetSpeed: 14,
    currentSpeed: 0,
    isBoosting: false,
  });
  const [prayerUi, setPrayerUi] = useState<PrayerUiState>({
    isPraying: false,
    prayerProgress: 0,
    prayerRemaining: 0,
    prayerCooldown: 0,
    isMovingBonus: false,
  });
  const [spiritPulse, setSpiritPulse] = useState<'up' | 'down' | null>(null);
  const [photoHudHidden, setPhotoHudHidden] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [captureNotice, setCaptureNotice] = useState<PhotoCaptureResult | null>(null);
  const [contextToast, setContextToast] = useState<string | null>(null);
  const [dialogueFocus, setDialogueFocus] = useState(false);

  const flashTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pushTimerRef = useRef<number | null>(null);
  const spiritPulseTimerRef = useRef<number | null>(null);
  const prevSpiritLevelRef = useRef<number>(getRpgState().spiritLevel);
  const prevCameraModeRef = useRef<CameraPerspective>('ots');

  useEffect(() => {
    const initial = getRpgState();
    setRpgState(initial);
    prevSpiritLevelRef.current = initial.spiritLevel;
    return subscribeRpgState((next) => {
      setRpgState(next);
      const diff = next.spiritLevel - prevSpiritLevelRef.current;
      if (Math.abs(diff) >= 0.4) {
        prevSpiritLevelRef.current = next.spiritLevel;
        setSpiritPulse(diff > 0 ? 'up' : 'down');
        if (spiritPulseTimerRef.current !== null) {
          window.clearTimeout(spiritPulseTimerRef.current);
        }
        spiritPulseTimerRef.current = window.setTimeout(() => {
          setSpiritPulse(null);
          spiritPulseTimerRef.current = null;
        }, 550);
      }
    });
  }, []);

  useEffect(() => {
    const refreshDue = () => {
      setDueBaptisms(getDueBaptismAppointments(getGameCalendarState()));
    };
    refreshDue();
    const unsubCal = subscribeCalendar(refreshDue);
    const unsubPlan = subscribePlanner(refreshDue);
    return () => {
      unsubCal();
      unsubPlan();
    };
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new CalledToServeEngine(
      container,
      {
        onLoadProgress: (pct) => setLoadProgress(pct),
        onReady: (worldColliders) => {
          setColliders(worldColliders);
          setChapelDoor(engine.getChapelDoorTarget());
          setIsReady(true);
        },
        onError: (msg) => setErrorMsg(msg),
        onPointerLockChange: (locked) => {
          setIsPointerLocked(locked);
          if (locked) setPointerLockBlocked(false);
        },
        onPointerLockUnavailable: () => setPointerLockBlocked(true),
        onFrameHud: (snap) => setSnapshot(snap),
        onBikeUiChange: (nextBikeUi) => setBikeUi(nextBikeUi),
        onPhotoModeChange: (nextPhotoUi) => setPhotoUi(nextPhotoUi),
        onPrayerUiChange: (nextPrayerUi) => setPrayerUi(nextPrayerUi),
        onFadeAlphaChange: (alpha) => setFadeAlpha(alpha),
        onSceneModeChange: (mode) => {
          setSceneMode(mode);
          if (mode === 'outdoor') {
            setActiveLessonCtx(null);
            setBaptismCeremonyCtx(null);
            setBaptismCeremonyRecorded(false);
          }
        },
        onLessonTriggered: (ctx) => {
          setIsPhoneOpen(false);
          setIsMapOpen(false);
          setActiveLessonCtx(ctx);
          if (document.pointerLockElement) {
            try {
              document.exitPointerLock?.();
            } catch {
              // Ignore pointer lock exit errors
            }
          }
        },
        onChapelEncounter: (door) => {
          setIsPhoneOpen(false);
          setIsMapOpen(false);
          if (document.pointerLockElement) {
            try {
              document.exitPointerLock?.();
            } catch {
              // Ignore pointer lock exit errors
            }
          }

          const cal = getGameCalendarState();
          const currentRpg = getRpgState();
          const dueList = getDueBaptismAppointments(cal);
          const scheduledBaptisms = getAppointments().filter(
            (a) => a.appointmentType === 'baptism' && a.status === 'agendado'
          );
          const candidateAppt = dueList[0] ?? scheduledBaptisms[0] ?? null;
          const scheduledContact =
            (candidateAppt
              ? currentRpg.livroDeArea.find(
                  (c) =>
                    !c.baptized &&
                    ((candidateAppt.npcId && c.id === candidateAppt.npcId) ||
                      c.name.toLowerCase() === candidateAppt.personName.toLowerCase())
                )
              : undefined) ??
            currentRpg.livroDeArea.find((c) => c.baptismScheduled && !c.baptized);

          if (candidateAppt || scheduledContact) {
            const candidateName =
              scheduledContact?.name ?? candidateAppt?.personName ?? 'Pesquisador';
            const testemunho = Math.round(scheduledContact?.npcProfile?.testemunhoCristo ?? 0);
            const npcId = scheduledContact?.id ?? candidateAppt?.npcId ?? null;
            const address = scheduledContact?.address ?? door.address;

            if (testemunho >= 80) {
              engine.enterBaptismRoom({
                door,
                npcId,
                personName: candidateName,
                address,
              });
            } else {
              setChapelModalState({
                door,
                kind: 'postpone',
                candidateName,
                testemunho,
                appointmentId: candidateAppt?.id,
                npcId,
                houseId: scheduledContact?.casaId ?? null,
                address,
              });
            }
          } else {
            setChapelModalState({ door, kind: 'info' });
          }
        },
        onBaptismSceneReady: (ctx) => {
          setBaptismCeremonyRecorded(false);
          setBaptismCeremonyCtx(ctx);
        },
        onDoorEncounter: (session, progress) => {
          setDoorEncounter(session ? { ...session } : null);
          setDailyProgress(progress);
          if (session && document.pointerLockElement) {
            try {
              document.exitPointerLock?.();
            } catch {
              // Ignore pointer lock exit errors
            }
          }
        },
        onDoorEntryTriggered: (door) => {
          showToast(`Chegou em ${door.address}`);
        },
        onDailyProgressChange: (progress) => setDailyProgress(progress),
        onPedestrianEncounter: (session) => {
          setPedestrianEncounter(session ? { ...session } : null);
          if (session && document.pointerLockElement) {
            try {
              document.exitPointerLock?.();
            } catch {
              // Ignore pointer lock exit errors
            }
          }
        },
      },
      isMobile
    );

    engineRef.current = engine;
    engine.start().catch((err) => {
      console.error('Failed to initialize 3D engine:', err);
      const exactMessage =
        err instanceof Error ? err.message : String(err || 'Erro desconhecido ao carregar cena 3D.');
      setErrorMsg((prev) => prev ?? exactMessage);
    });

    return () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (pushTimerRef.current !== null) window.clearTimeout(pushTimerRef.current);
      if (spiritPulseTimerRef.current !== null) window.clearTimeout(spiritPulseTimerRef.current);
      engine.dispose();
      engineRef.current = null;
    };
  }, [isMobile]);

  const showToast = useCallback((message: string, enableDialogueDof = false) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setContextToast(message);
    setDialogueFocus(enableDialogueDof);
    toastTimerRef.current = window.setTimeout(() => {
      setContextToast(null);
      setDialogueFocus(false);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const triggerPhonePush = useCallback((title: string, body: string) => {
    if (pushTimerRef.current !== null) window.clearTimeout(pushTimerRef.current);
    setPushNotification({
      id: `push_${Date.now()}`,
      title,
      body,
    });
    pushTimerRef.current = window.setTimeout(() => {
      setPushNotification(null);
      pushTimerRef.current = null;
    }, 4000);
  }, []);

  useEffect(() => {
    if (prevCameraModeRef.current === bikeUi.cameraMode) return;
    prevCameraModeRef.current = bikeUi.cameraMode;
    if (!isTitleScreen && isReady && !photoUi.active) {
      showToast(`Câmera: ${cameraModeLabel(bikeUi.cameraMode)}`);
    }
  }, [bikeUi.cameraMode, isTitleScreen, isReady, photoUi.active, showToast]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(getFullscreenElement()));
    };
    onFullscreenChange();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    };
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (getFullscreenElement()) {
      exitFullscreenSilently();
    } else {
      requestFullscreenSilently();
    }
  }, []);

  const handleSelectPlatformAndPlay = useCallback((mode: PlatformMode) => {
    if (mode === 'mobile' && !getFullscreenElement()) {
      requestFullscreenSilently();
    }
    if (!engineRef.current) return;
    setPlatformMode(mode);
    setIsMenuOpen(false);
    setIsMapOpen(false);
    setIsPhoneOpen(false);
    setDoorEncounter(null);
    setPedestrianEncounter(null);
    setIsTitleScreen(false);
    engineRef.current.startGameplay(mode);
  }, []);

  const handleSwitchPlatformMode = useCallback(
    (nextMode: PlatformMode) => {
      if (!engineRef.current) return;
      setPlatformMode(nextMode);
      engineRef.current.setPlatformMode(nextMode);
      setIsMenuOpen(false);
      if (nextMode === 'pc') {
        showToast('Modo PC ativado · Teclado WASD e Mouse');
      } else {
        showToast('Modo Celular ativado · Joystick e Touch');
      }
    },
    [showToast]
  );

  const handleReturnToTitle = useCallback(() => {
    setIsMenuOpen(false);
    setIsMapOpen(false);
    setIsPhoneOpen(false);
    setDoorEncounter(null);
    setPedestrianEncounter(null);
    setDaySpeed(1);
    setIsTitleScreen(true);
    engineRef.current?.closeDoorEncounter();
    engineRef.current?.closePedestrianEncounter();
    engineRef.current?.returnToTitleScreen();
  }, []);

  const handleToggleMute = useCallback(() => {
    if (!engineRef.current) return;
    setIsMuted(engineRef.current.toggleMute());
  }, []);

  const handleJumpDayPhase = useCallback(
    (phase: DayPhaseId) => {
      engineRef.current?.jumpToDayPhase(phase);
      const label =
        phase === 'manha'
          ? 'Manhã (08:30)'
          : phase === 'tarde'
            ? 'Tarde Dourada (16:30)'
            : phase === 'entardecer'
              ? 'Anoitecer (18:09)'
              : 'Noite (20:15)';
      showToast(`Fase do dia: ${label}`);
    },
    [showToast]
  );

  const handleSetDaySpeed = useCallback((mult: number) => {
    setDaySpeed(mult);
    engineRef.current?.setDaySpeedMultiplier(mult);
  }, []);

  useEffect(() => {
    engineRef.current?.setInputPaused(
      isTitleScreen ||
        isMenuOpen ||
        isMapOpen ||
        Boolean(doorEncounter) ||
        Boolean(activeLessonCtx) ||
        Boolean(baptismCeremonyCtx) ||
        Boolean(chapelModalState)
    );
  }, [
    isTitleScreen,
    isMenuOpen,
    isMapOpen,
    doorEncounter,
    activeLessonCtx,
    baptismCeremonyCtx,
    chapelModalState,
  ]);

  useEffect(() => {
    engineRef.current?.setDialogueFocusActive(
      dialogueFocus || Boolean(doorEncounter) || Boolean(pedestrianEncounter)
    );
  }, [dialogueFocus, doorEncounter, pedestrianEncounter]);

  const handleTogglePhone = useCallback(
    (app?: PhoneAppId) => {
      if (!isReady || errorMsg || isTitleScreen || doorEncounter || pedestrianEncounter) return;
      setIsMenuOpen(false);
      setIsMapOpen(false);
      if (app) {
        setPhoneInitialApp(app);
        setIsPhoneOpen(true);
        if (document.pointerLockElement) {
          try {
            document.exitPointerLock?.();
          } catch {
            // Ignore pointer lock exit errors
          }
        }
        return;
      }
      setIsPhoneOpen((prev) => {
        const next = !prev;
        if (next) {
          setPhoneInitialApp('home');
          if (document.pointerLockElement) {
            try {
              document.exitPointerLock?.();
            } catch {
              // Ignore pointer lock exit errors
            }
          }
        }
        return next;
      });
    },
    [isReady, errorMsg, isTitleScreen, doorEncounter, pedestrianEncounter]
  );

  const handleToggleMap = useCallback(() => {
    if (!isReady || errorMsg || isTitleScreen) return;
    setIsMenuOpen(false);
    setIsPhoneOpen(false);
    setIsMapOpen((prev) => {
      const next = !prev;
      if (next && document.pointerLockElement) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore pointer lock exit errors
        }
      }
      return next;
    });
  }, [isReady, errorMsg, isTitleScreen]);

  const handleTogglePhotoMode = useCallback(() => {
    if (!isReady || errorMsg || isTitleScreen || bikeUi.isTransitioning || !engineRef.current) {
      return;
    }
    setIsMenuOpen(false);
    setIsMapOpen(false);
    setIsPhoneOpen(false);
    engineRef.current.setInputPaused(false);
    const nextActive = engineRef.current.togglePhotoMode();
    if (nextActive) {
      setPhotoHudHidden(false);
    }
  }, [isReady, errorMsg, isTitleScreen, bikeUi.isTransitioning]);

  const handleCapturePhoto = useCallback(() => {
    if (!isReady || errorMsg || isTitleScreen || !engineRef.current) return;
    const result = engineRef.current.capturePhotoPng();
    if (!result) return;

    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);

    setShutterFlash(true);
    setCaptureNotice(result);
    flashTimerRef.current = window.setTimeout(() => {
      setShutterFlash(false);
      flashTimerRef.current = null;
    }, 110);
    noticeTimerRef.current = window.setTimeout(() => {
      setCaptureNotice(null);
      noticeTimerRef.current = null;
    }, 2600);
  }, [isReady, errorMsg, isTitleScreen]);

  const handleSelectDialogueChoice = useCallback(
    (choiceId: DialogueChoiceAction) => {
      const currentSession = doorEncounter;
      const updatedSession = engineRef.current?.selectDialogueChoice(choiceId) ?? null;

      if (currentSession && !currentSession.isHome && choiceId !== 'polite_farewell') {
        const activeSession = updatedSession ?? currentSession;
        const bondGain =
          choiceId === 'offer_service' || choiceId === 'complete_return_visit'
            ? 22
            : choiceId === 'invite_sunday'
              ? activeSession.inviteSucceeded
                ? 20
                : 4
              : 16;
        upsertAreaBookContact({
          id: currentSession.door.id,
          name: currentSession.residentName,
          address: currentSession.door.address,
          statusLabel: activeSession.archetypeLabel,
          notes:
            choiceId === 'offer_service'
              ? 'Serviço cristão prestado na visita ao lar.'
              : choiceId === 'invite_sunday'
                ? activeSession.inviteSucceeded
                  ? 'Aceitou o convite para a reunião dominical na capela.'
                  : 'Convite dominical recusado no momento.'
                : 'Mensagem do evangelho compartilhada no portão.',
          bond: Math.min(100, currentSession.bond + bondGain),
          npcProfile: activeSession.npcProfile,
          savedAtISO: dailyProgress.dateISO || new Date().toISOString().slice(0, 10),
        });
        if (choiceId !== 'invite_sunday') {
          adjustSpiritLevel(3);
        }
      }
    },
    [dailyProgress.dateISO, doorEncounter]
  );

  const handleScheduleDialogueVisit = useCallback(
    (dayOffset: 0 | 1, period: DayPeriod) => {
      const currentSession = doorEncounter;
      engineRef.current?.scheduleReturnVisit(dayOffset, period);
      if (currentSession && !currentSession.isHome) {
        upsertAreaBookContact({
          id: currentSession.door.id,
          name: currentSession.residentName,
          address: currentSession.door.address,
          statusLabel: 'Visita de retorno agendada',
          notes: `Retorno combinado (${dayOffset === 0 ? 'Hoje · Tarde' : period === 'manha' ? 'Amanhã · Manhã' : 'Amanhã · Tarde'}).`,
          bond: Math.min(100, currentSession.bond + 12),
          npcProfile: currentSession.npcProfile,
          savedAtISO: dailyProgress.dateISO || new Date().toISOString().slice(0, 10),
        });
        adjustSpiritLevel(2);
      }
    },
    [dailyProgress.dateISO, doorEncounter]
  );

  const handleFinishDayAndSleep = useCallback(() => {
    engineRef.current?.finishDayAtHomeAndRest();
    adjustSpiritLevel(8);
    showToast('Dia encerrado na Casa da Dupla · Manhã seguinte (08:30)');
  }, [showToast]);

  const handleCloseDoorEncounter = useCallback(() => {
    engineRef.current?.closeDoorEncounter();
  }, []);

  const handleSelectPedestrianApproach = useCallback((choice: PedestrianApproachChoice) => {
    engineRef.current?.selectPedestrianApproach(choice);
  }, []);

  const handleConfirmPedestrianVisit = useCallback(() => {
    const completed = engineRef.current?.confirmPedestrianVisit();
    if (!completed) return;
    if (completed.attemptOutcome === 'accepted') {
      const adoptedHouse = adoptFreeHouseForNpc(completed.id, completed.name);
      const houseAddress = adoptedHouse?.endereco ?? 'Vila Mariana';
      const appt = registrarContatoECompromisso({
        contact: {
          id: completed.id,
          name: completed.name,
          address: houseAddress,
          casaId: adoptedHouse?.id ?? null,
          statusLabel: 'Lição 1 Pendente',
          necessidadeDescoberta: completed.necessidadeDescoberta
            ? completed.necessidadeOculta
            : null,
          notes: completed.necessidadeDescoberta
            ? `Necessidade descoberta: ${completed.necessidadeOculta}. Casa vinculada para visita.`
            : 'Contato amigável feito na rua. Visita marcada em domicílio.',
          bond: completed.receptividade,
          npcProfile: completed.npcProfile,
          savedAtISO: dailyProgress.dateISO || new Date().toISOString().slice(0, 10),
        },
        licaoOuCompromisso: completed.necessidadeDescoberta
          ? `Lição 1 (${completed.necessidadeOculta})`
          : 'Lição 1 · Primeira Visita',
        residenceId: adoptedHouse?.id ?? null,
        location: adoptedHouse
          ? {
              x: adoptedHouse.x,
              y: adoptedHouse.y,
              z: adoptedHouse.z,
              label: adoptedHouse.endereco,
            }
          : null,
      });

      const timeStr = formatAppointmentTimeLabel(appt.period);
      triggerPhonePush(
        'Nova visita marcada',
        `${completed.name} - ${appt.weekdayLabel}, ${timeStr} em ${houseAddress}`
      );
      showToast(`${completed.name} aceitou! Visita marcada em ${houseAddress}`);
    } else {
      showToast(`${completed.name} não pôde parar desta vez (-10 Espírito)`);
    }
  }, [dailyProgress.dateISO, showToast, triggerPhonePush]);

  const handleClosePedestrianEncounter = useCallback(() => {
    engineRef.current?.closePedestrianEncounter();
  }, []);

  const handleTriggerMentalPrayer = useCallback(() => {
    engineRef.current?.triggerMentalPrayer();
  }, []);

  const handleCloseLessonAndExit = useCallback(() => {
    setActiveLessonCtx(null);
    engineRef.current?.exitInteriorToOutdoor();
  }, []);

  const handlePostponeBaptism = useCallback(() => {
    if (!chapelModalState) return;
    if (chapelModalState.appointmentId) {
      postponeBaptismAppointment(chapelModalState.appointmentId, 3);
    }
    if (chapelModalState.candidateName) {
      scheduleAutoReturnVisit({
        personName: chapelModalState.candidateName,
        npcId: chapelModalState.npcId,
        residenceId: chapelModalState.houseId,
        residenceRef: chapelModalState.address || 'Vila Mariana',
        daysAhead: 2,
        lessonLabel: 'Preparação para o Batismo (Fortalecer Testemunho)',
      });
    }
    setChapelModalState(null);
    showToast('Batismo adiado (+3 dias) e visita de preparação remarcada!');
  }, [chapelModalState, showToast]);

  const handleFinishBaptismCeremony = useCallback(() => {
    if (baptismCeremonyCtx && !baptismCeremonyRecorded) {
      const current = getRpgState();
      const matched = current.livroDeArea.find(
        (c) =>
          (baptismCeremonyCtx.npcId && c.id === baptismCeremonyCtx.npcId) ||
          c.name.toLowerCase() === baptismCeremonyCtx.personName.toLowerCase()
      );
      const finalTestemunho = Math.max(80, Math.round(matched?.npcProfile?.testemunhoCristo ?? 85));
      const casaId = matched?.casaId;
      recordBaptismSuccess({
        npcId: matched?.id ?? baptismCeremonyCtx.npcId,
        personName: baptismCeremonyCtx.personName,
        address: matched?.address ?? baptismCeremonyCtx.address,
        finalTestemunho,
        dateISO: getGameCalendarState().currentDateISO,
      });
      if (casaId && casaId !== 'chapel_vila_mariana') {
        releaseHouse(casaId);
      }
      setBaptismCeremonyRecorded(true);
    }
    setBaptismCeremonyCtx(null);
    engineRef.current?.exitInteriorToOutdoor();
    showToast('Batismo registrado em Pesquisadores → Batizados!');
  }, [baptismCeremonyCtx, baptismCeremonyRecorded, showToast]);

  const handleResetMission = useCallback(() => {
    resetAllMissionProgress();
    engineRef.current?.syncResetWorldState();
    setActiveLessonCtx(null);
    setBaptismCeremonyCtx(null);
    setBaptismCeremonyRecorded(false);
    setChapelModalState(null);
    setDoorEncounter(null);
    setPedestrianEncounter(null);
    setPushNotification(null);
    setIsPhoneOpen(false);
    setIsMapOpen(false);
    setIsMenuOpen(false);
    showToast('Novo Jogo iniciado · Progresso da área zerado.');
  }, [showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target) || isTitleScreen) return;
      if ((e.code === 'Tab' || e.code === 'KeyP') && !e.repeat) {
        e.preventDefault();
        handleTogglePhone();
      } else if (e.code === 'F6' && !e.repeat) {
        e.preventDefault();
        handleTogglePhotoMode();
      } else if (e.code === 'F12' && !e.repeat) {
        e.preventDefault();
        handleCapturePhoto();
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        handleToggleMap();
      } else if (e.code === 'Escape') {
        if (isPhoneOpen) {
          setIsPhoneOpen(false);
        } else if (isMapOpen) {
          setIsMapOpen(false);
        } else if (!doorEncounter && !pedestrianEncounter) {
          setIsMenuOpen((prev) => !prev);
        }
      } else if (e.code === 'KeyH') {
        if (photoUi.active) {
          setPhotoHudHidden((prev) => !prev);
        } else {
          setControlsCollapsed((prev) => !prev);
        }
      } else if (e.code === 'KeyU') {
        if (engineRef.current) {
          setIsMuted(engineRef.current.toggleMute());
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    doorEncounter,
    handleCapturePhoto,
    handleToggleMap,
    handleTogglePhone,
    handleTogglePhotoMode,
    isMapOpen,
    isPhoneOpen,
    isTitleScreen,
    pedestrianEncounter,
    photoUi.active,
  ]);

  const handlePlayClick = useCallback(() => {
    engineRef.current?.requestPointerLock();
  }, []);

  // Touch control callbacks (memoized so TouchControls effect cleanup never misfires)
  const handleTouchMove = useCallback((x: number, y: number) => {
    engineRef.current?.setTouchMove(x, y);
  }, []);

  const handleTouchCameraDelta = useCallback((dx: number, dy: number) => {
    engineRef.current?.addTouchCameraDelta(dx, dy);
  }, []);

  const handleTouchSprint = useCallback((active: boolean) => {
    engineRef.current?.setTouchSprint(active);
  }, []);

  const handleTouchBrake = useCallback((active: boolean) => {
    engineRef.current?.setTouchBrake(active);
  }, []);

  const handleTouchDroneVertical = useCallback((v: number) => {
    engineRef.current?.setTouchDroneVertical(v);
  }, []);

  const handleTouchBikeToggle = useCallback(() => {
    engineRef.current?.triggerBikeToggle();
  }, []);

  const handleCycleCamera = useCallback(() => {
    engineRef.current?.cycleCameraPerspective();
  }, []);

  const handleTouchFocusZoom = useCallback((active: boolean) => {
    engineRef.current?.setTouchFocusZoom(active);
  }, []);

  const handleJump = useCallback(() => {
    engineRef.current?.triggerJump();
  }, []);

  const handleSummonBicycles = useCallback(() => {
    const ok = engineRef.current?.summonBicycles();
    if (ok) {
      showToast('Bicicletas trazidas até a dupla!');
    }
  }, [showToast]);

  const handleTouchInteract = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const kind = engine.triggerContextInteraction();
    if (
      kind === 'bike' ||
      kind === 'house' ||
      kind === 'pedestrian' ||
      kind === 'chapel' ||
      kind === 'chair'
    ) {
      return;
    }
    if (kind === 'companion') {
      showToast('Élder Santos: "Vamos visitar os moradores deste quarteirão!"', true);
      engine.playNotebookAudio('flip');
      return;
    }
    handleTogglePhone();
  }, [handleTogglePhone, showToast]);

  const showGameHud = isReady && !isTitleScreen && !errorMsg;
  const isModalBlocking =
    isMenuOpen ||
    isMapOpen ||
    Boolean(doorEncounter) ||
    Boolean(pedestrianEncounter) ||
    Boolean(activeLessonCtx) ||
    Boolean(baptismCeremonyCtx) ||
    Boolean(chapelModalState);

  return (
    <main className="relative w-screen h-[100dvh] overflow-hidden bg-[#12161d] select-none touch-none">
      {/* Isolated WebGL Viewport Container (already live behind Title Screen) */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Cinematic Title Screen with Explicit PC / Mobile Selection */}
      {isReady && isTitleScreen && !errorMsg && (
        <section
          aria-label="Tela inicial"
          className="absolute inset-0 z-25 flex flex-col justify-between px-5 py-7 sm:px-10 sm:py-10"
          style={{
            background:
              'linear-gradient(180deg, rgba(11,15,21,0.56) 0%, rgba(11,15,21,0.22) 44%, rgba(11,15,21,0.84) 100%)',
          }}
        >
          {/* Top Brand Lockup */}
          <div className="mx-auto w-full max-w-4xl pt-2 text-center sm:text-left">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-[#e8c678]">
              Vila Mariana · São Paulo
            </p>
            <h1 className="mt-2 font-display text-5xl sm:text-7xl font-bold tracking-wide text-[#f4efe4] leading-[0.95] drop-shadow-lg">
              CALLED TO SERVE
            </h1>
            <p className="mt-3 max-w-xl text-sm sm:text-base text-[#ddd6c8] mx-auto sm:mx-0 drop-shadow">
              Explore o quarteirão ao pôr do sol com Élder Oliveira e Élder Santos. Escolha como deseja jogar:
            </p>
          </div>

          {/* Center-Bottom Platform Choice Cards */}
          <div className="mx-auto w-full max-w-3xl pb-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-5">
              <button
                type="button"
                onClick={() => handleSelectPlatformAndPlay('pc')}
                className={`group flex items-center gap-4 rounded-xl border px-5 py-4 sm:py-5 text-left transition-colors cursor-pointer shadow-2xl backdrop-blur-md focus-visible:outline-2 focus-visible:outline-[#e8c678] ${
                  recommendedPlatform === 'pc'
                    ? 'border-[#e8c678]/80 bg-[#141923]/88 hover:bg-[#1b2230]/95'
                    : 'border-white/20 bg-[#141923]/80 hover:border-[#e8c678]/70 hover:bg-[#1b2230]/92'
                }`}
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#e8c678]/35 bg-[#e8c678]/14 text-[#e8c678]">
                  <Monitor className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-display text-xl sm:text-2xl font-bold tracking-wide text-[#f4efe4]">
                    JOGAR NO PC
                  </div>
                  <p className="mt-0.5 text-xs sm:text-sm text-[#c7c0b3]">
                    Teclado WASD + Mouse · Gráficos Máximos
                  </p>
                </div>
                <Play className="h-5 w-5 shrink-0 text-[#e8c678] transition-transform group-hover:translate-x-0.5" />
              </button>

              <button
                type="button"
                onClick={() => handleSelectPlatformAndPlay('mobile')}
                className={`group flex items-center gap-4 rounded-xl border px-5 py-4 sm:py-5 text-left transition-colors cursor-pointer shadow-2xl backdrop-blur-md focus-visible:outline-2 focus-visible:outline-[#e8c678] ${
                  recommendedPlatform === 'mobile'
                    ? 'border-[#e8c678]/80 bg-[#141923]/88 hover:bg-[#1b2230]/95'
                    : 'border-white/20 bg-[#141923]/80 hover:border-[#e8c678]/70 hover:bg-[#1b2230]/92'
                }`}
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#e8c678]/35 bg-[#e8c678]/14 text-[#e8c678]">
                  <Smartphone className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-display text-xl sm:text-2xl font-bold tracking-wide text-[#f4efe4]">
                    JOGAR NO CELULAR
                  </div>
                  <p className="mt-0.5 text-xs sm:text-sm text-[#c7c0b3]">
                    Controles Touch · Otimizado para 60 FPS
                  </p>
                </div>
                <Play className="h-5 w-5 shrink-0 text-[#e8c678] transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#c8c2b6]/85">
              <span>Você pode alternar entre Modo PC e Celular a qualquer momento no menu.</span>
              <button
                type="button"
                onClick={handleToggleMute}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-[#12161d]/75 px-3 py-1.5 text-xs font-medium text-[#e5dfd3] hover:text-white cursor-pointer"
              >
                {isMuted ? (
                  <VolumeX className="h-3.5 w-3.5 text-[#e8c678]" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 text-[#e8c678]" />
                )}
                <span>{isMuted ? 'Áudio Silenciado' : 'Áudio Ativo'}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* PC Top-Left Title, Neighborhood Context & Discreet Spirit/Contacts HUD */}
      {showGameHud && platformMode === 'pc' && !photoUi.active && !shutterFlash && (
        <header className="pointer-events-none absolute top-5 left-5 z-10 flex flex-col items-start gap-2">
          <div className="bg-[#12161d]/85 border border-white/12 rounded-lg px-4 py-2.5 shadow-lg">
            <h1 className="font-display text-2xl font-bold tracking-wide text-[#f4efe4] leading-none">
              CALLED TO SERVE
            </h1>
            <div className="mt-1.5 flex items-center gap-2 text-xs font-medium text-[#c8c2b6]">
              <span>Quarteirão Piloto · São Paulo</span>
              <span aria-hidden="true">·</span>
              <span>Élder Oliveira &amp; Élder Santos</span>
            </div>
          </div>

          <div
            aria-label="Indicador de Espírito e Contatos Salvos"
            className={`flex items-center gap-3.5 rounded-lg border bg-[#12161d]/84 px-3.5 py-2 text-xs shadow-lg transition-all duration-300 ${
              spiritPulse === 'up'
                ? 'border-[#fde7a9]/80 shadow-[0_0_16px_rgba(253,231,169,0.35)] scale-[1.03]'
                : spiritPulse === 'down'
                  ? 'border-sky-300/60 shadow-[0_0_14px_rgba(125,211,252,0.28)] scale-[0.99]'
                  : 'border-white/12'
            }`}
          >
            <div className="flex items-center gap-2">
              <Sparkles
                className={`h-3.5 w-3.5 transition-transform duration-300 ${
                  spiritPulse === 'up'
                    ? 'scale-125 text-[#fde7a9]'
                    : spiritPulse === 'down'
                      ? 'scale-95 text-sky-300'
                      : 'text-[#e8c678]'
                }`}
              />
              <span className="text-[#c8c2b6]">Espírito</span>
              <div className="h-2 w-24 overflow-hidden rounded-full bg-white/12 ring-1 ring-white/10">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(0, Math.min(100, rpgState.spiritLevel))}%`,
                    background: 'linear-gradient(90deg, #e8c678 0%, #fde7a9 62%, #7dd3fc 100%)',
                  }}
                />
              </div>
              <span
                className={`font-semibold tabular-nums transition-colors duration-300 ${
                  spiritPulse === 'up'
                    ? 'text-[#fde7a9]'
                    : spiritPulse === 'down'
                      ? 'text-sky-200'
                      : 'text-[#e8c678]'
                }`}
              >
                {Math.round(rpgState.spiritLevel)}%
              </span>
            </div>
            <span aria-hidden="true" className="text-white/20">·</span>
            <div className="flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 text-[#e8c678]" />
              <span className="text-[#c8c2b6]">Contatos Salvos:</span>
              <span className="font-semibold tabular-nums text-[#f4efe4]">
                {rpgState.livroDeArea.length}
              </span>
            </div>
            {snapshot.dayClock && (
              <>
                <span aria-hidden="true" className="text-white/20">·</span>
                <span className="font-medium tabular-nums text-[#d8d2c5]">
                  {snapshot.dayClock.formattedTime} · {snapshot.dayClock.phaseLabel}
                </span>
              </>
            )}
          </div>
        </header>
      )}

      {/* PC Bottom-Left Circular Minimap */}
      {showGameHud && platformMode === 'pc' && !photoUi.active && !shutterFlash && (
        <div className="absolute bottom-5 left-5 z-10">
          <button
            type="button"
            onClick={handleToggleMap}
            title="Abrir mapa completo (M)"
            aria-label="Abrir mapa completo"
            className="block rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-[#e8c678]"
          >
            <Minimap colliders={colliders} snapshot={snapshot} size={168} />
          </button>
        </div>
      )}

      {/* Mobile Top-Left Compact Minimap (leaves bottom-left clear for Virtual Joystick) */}
      {showGameHud && platformMode === 'mobile' && !photoUi.active && !shutterFlash && (
        <div className="absolute top-3 left-3 z-20">
          <button
            type="button"
            onClick={handleToggleMap}
            title="Abrir mapa completo"
            aria-label="Abrir mapa completo"
            className="block rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-[#e8c678]"
          >
            <Minimap colliders={colliders} snapshot={snapshot} size={104} />
          </button>
        </div>
      )}

      {/* Top-Right Controls: Pointer Lock Prompt (PC) + Discreet Pause / Mode Switcher */}
      {showGameHud && !photoUi.active && !shutterFlash && !isModalBlocking && (
        <>
          <div
            className={`pointer-events-none absolute z-20 flex items-center gap-2 ${
              platformMode === 'mobile' ? 'top-3 right-3' : 'top-5 right-5'
            }`}
          >
            {platformMode === 'pc' && !isPointerLocked && !pointerLockBlocked && (
              <button
                type="button"
                onClick={handlePlayClick}
                className="pointer-events-auto flex items-center gap-2 rounded-lg bg-[#12161d]/90 hover:bg-[#1b222d] border border-[#e8c678]/45 px-4 py-2.5 text-xs font-semibold text-[#f7f2e8] transition-colors cursor-pointer shadow-lg focus-visible:outline-2 focus-visible:outline-[#e8c678]"
              >
                <MousePointerClick className="w-4 h-4 text-[#e8c678]" />
                <span className="whitespace-nowrap">Clique na tela para travar câmera</span>
              </button>
            )}

            {platformMode === 'mobile' && (
              <button
                type="button"
                onClick={() => handleTogglePhone()}
                aria-label="Abrir Celular"
                className={`pointer-events-auto flex h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer shadow-lg ${
                  isPhoneOpen
                    ? 'border-[#e8c678] bg-[#e8c678] text-[#11151b]'
                    : 'border-[#e8c678]/40 bg-[#12161d]/88 hover:bg-[#1b222d] text-[#f4efe4]'
                }`}
              >
                <Smartphone className={`w-4 h-4 ${isPhoneOpen ? 'text-[#11151b]' : 'text-[#e8c678]'}`} />
                <span>Celular</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              aria-label={isFullscreen ? 'Sair da tela cheia' : 'Ativar tela cheia'}
              className={`pointer-events-auto flex items-center justify-center rounded-lg bg-[#12161d]/88 hover:bg-[#1b222d] border border-white/15 text-[#f4efe4] transition-colors cursor-pointer shadow-lg focus-visible:outline-2 focus-visible:outline-[#e8c678] ${
                platformMode === 'mobile' ? 'h-11 w-11' : 'h-9 w-9'
              }`}
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4 text-[#e8c678]" />
              ) : (
                <Maximize2 className="w-4 h-4 text-[#e8c678]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setIsMenuOpen(true)}
              aria-label="Abrir menu e alternar modo"
              className={`pointer-events-auto flex items-center gap-1.5 rounded-lg bg-[#12161d]/88 hover:bg-[#1b222d] border border-white/15 px-3 text-xs font-semibold text-[#f4efe4] transition-colors cursor-pointer shadow-lg focus-visible:outline-2 focus-visible:outline-[#e8c678] ${
                platformMode === 'mobile' ? 'h-11' : 'h-9'
              }`}
            >
              <Menu className="w-4 h-4 text-[#e8c678]" />
              <span>Menu</span>
            </button>
          </div>

          {/* Mobile Discreet Spirit & Contacts Strip directly beneath top-right buttons */}
          {platformMode === 'mobile' && (
            <div
              aria-label="Indicador de Espírito e Contatos Salvos"
              className={`pointer-events-none absolute top-16 right-3 z-15 flex items-center gap-2.5 rounded-lg border bg-[#12161d]/84 px-2.5 py-1.5 text-[11px] shadow-lg transition-all duration-300 ${
                spiritPulse === 'up'
                  ? 'border-[#fde7a9]/80 scale-[1.03]'
                  : spiritPulse === 'down'
                    ? 'border-sky-300/60 scale-[0.99]'
                    : 'border-white/12'
              }`}
            >
              <span className="flex items-center gap-1.5 text-[#d8d2c5]">
                <Sparkles className="h-3 w-3 text-[#e8c678]" />
                <span>Espírito</span>
                <span className="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-white/12">
                  <span
                    className="block h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.max(0, Math.min(100, rpgState.spiritLevel))}%`,
                      background: 'linear-gradient(90deg, #e8c678 0%, #fde7a9 62%, #7dd3fc 100%)',
                    }}
                  />
                </span>
                <strong className="font-semibold tabular-nums text-[#e8c678]">
                  {Math.round(rpgState.spiritLevel)}%
                </strong>
              </span>
              <span aria-hidden="true" className="text-white/20">·</span>
              <span className="flex items-center gap-1 text-[#d8d2c5]">
                <Users className="h-3 w-3 text-[#e8c678]" />
                <span>Contatos:</span>
                <strong className="font-semibold tabular-nums text-[#f4efe4]">
                  {rpgState.livroDeArea.length}
                </strong>
              </span>
              {snapshot.dayClock && (
                <>
                  <span aria-hidden="true" className="text-white/20">·</span>
                  <span className="tabular-nums text-[#c8c2b6]">
                    {snapshot.dayClock.formattedTime}
                  </span>
                </>
              )}
            </div>
          )}
        </>
      )}

      {/* Minimalist RDR2 Center Gaze Reticle (hidden on Title Screen, Drone Mode F6, and modals) */}
      {showGameHud &&
        !photoUi.active &&
        !shutterFlash &&
        !isModalBlocking &&
        bikeUi.eyelidAmount < 0.2 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-15 flex items-center justify-center"
          >
            <div
              className={`rounded-full transition-all duration-150 ${
                bikeUi.reticleTarget !== null
                  ? 'h-[6px] w-[6px] bg-[#f8e29c] ring-2 ring-[#0b0e14]/80 shadow-[0_0_6px_rgba(232,198,120,0.65)]'
                  : bikeUi.focusZoom
                    ? 'h-[5px] w-[5px] bg-white/95 ring-1 ring-[#0b0e14]/80 shadow-[0_0_4px_rgba(0,0,0,0.75)]'
                    : 'h-[4.5px] w-[4.5px] bg-white/82 ring-1 ring-black/65 shadow-[0_0_3px_rgba(0,0,0,0.7)]'
              }`}
            />
          </div>
        )}

      {/* Mobile GTA-Style Multitouch Controls */}
      {showGameHud &&
        (isMobile || platformMode === 'mobile') &&
        !shutterFlash &&
        !pedestrianEncounter &&
        !doorEncounter &&
        !activeLessonCtx &&
        !baptismCeremonyCtx &&
        !chapelModalState && (
          <TouchControls
            nearBike={bikeUi.nearBike}
            isRidingBike={bikeUi.isRidingBike}
            isTransitioning={bikeUi.isTransitioning}
            nearInteractable={bikeUi.nearInteractable}
            nearDoorIsHome={bikeUi.nearDoorIsHome}
            sceneMode={sceneMode}
            cameraMode={bikeUi.cameraMode}
            focusZoom={bikeUi.focusZoom}
            photoModeActive={photoUi.active}
            paused={isModalBlocking}
            prayerUi={prayerUi}
            spiritLevel={rpgState.spiritLevel}
            onMove={handleTouchMove}
            onCameraDelta={handleTouchCameraDelta}
            onSprintChange={handleTouchSprint}
            onBrakeChange={handleTouchBrake}
            onBikeToggle={handleTouchBikeToggle}
            onInteract={handleTouchInteract}
            onCycleCamera={handleCycleCamera}
            onFocusZoomChange={handleTouchFocusZoom}
            onDroneVerticalChange={handleTouchDroneVertical}
            onMentalPrayer={handleTriggerMentalPrayer}
            onJump={handleJump}
            onSummonBikes={handleSummonBicycles}
          />
        )}

      {/* PC Bottom-Center Collapsible Controls Dock */}
      {showGameHud &&
        platformMode === 'pc' &&
        !photoUi.active &&
        !shutterFlash &&
        !isModalBlocking && (
        <div className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center">
          <div className="pointer-events-auto mb-1.5 flex flex-wrap items-center justify-center gap-1.5">
            <button
              type="button"
              onClick={() => setControlsCollapsed((v) => !v)}
              className="flex items-center gap-1.5 rounded-md bg-[#12161d]/88 border border-white/12 px-3 py-1 text-[11px] font-medium text-[#d8d2c5] hover:text-white transition-colors cursor-pointer"
            >
              {controlsCollapsed ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  <span>Controles (H)</span>
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  <span>Ocultar Controles (H)</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => handleTogglePhone()}
              aria-label="Abrir Celular"
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                isPhoneOpen
                  ? 'border-[#e8c678] bg-[#e8c678] text-[#11151b]'
                  : 'border-[#e8c678]/40 bg-[#12161d]/88 text-[#f4efe4] hover:text-white'
              }`}
            >
              <Smartphone className={`w-3.5 h-3.5 ${isPhoneOpen ? 'text-[#11151b]' : 'text-[#e8c678]'}`} />
              <span>Celular (TAB/P)</span>
            </button>
            <button
              type="button"
              onClick={handleToggleMap}
              aria-label="Abrir mapa completo"
              className="flex items-center gap-1.5 rounded-md bg-[#12161d]/88 border border-white/12 px-2.5 py-1 text-[11px] font-medium text-[#d8d2c5] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MapIcon className="w-3.5 h-3.5 text-[#e8c678]" />
              <span>Mapa (M)</span>
            </button>
            <button
              type="button"
              onClick={handleTogglePhotoMode}
              aria-label="Ativar modo fotografia"
              className="flex items-center gap-1.5 rounded-md bg-[#12161d]/88 border border-white/12 px-2.5 py-1 text-[11px] font-medium text-[#d8d2c5] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Camera className="w-3.5 h-3.5 text-[#e8c678]" />
              <span>Foto (F6)</span>
            </button>
            {sceneMode === 'outdoor' && !bikeUi.isRidingBike && (
              <button
                type="button"
                onClick={handleSummonBicycles}
                aria-label="Chamar bicicletas"
                className="flex items-center gap-1.5 rounded-md bg-[#12161d]/88 border border-[#e8c678]/35 px-2.5 py-1 text-[11px] font-medium text-[#f4efe4] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Bike className="w-3.5 h-3.5 text-[#e8c678]" />
                <span>Chamar Bikes (B)</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={isMuted ? 'Ativar áudio' : 'Silenciar áudio'}
              className="flex items-center gap-1.5 rounded-md bg-[#12161d]/88 border border-white/12 px-2.5 py-1 text-[11px] font-medium text-[#d8d2c5] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isMuted ? (
                <VolumeX className="w-3.5 h-3.5 text-[#e8c678]" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[#e8c678]" />
              )}
              <span>Áudio (U)</span>
            </button>
          </div>

          {/* Contextual Pedestrian / Door / Bicycle Interaction Prompt */}
          {!isModalBlocking &&
            !bikeUi.isTransitioning &&
            !bikeUi.isRidingBike &&
            bikeUi.nearInteractable === 'pedestrian' && (
              <div className="pointer-events-none mb-2.5 flex items-center gap-2.5 rounded-lg border border-[#e8c678]/45 bg-[#12161d]/92 px-3.5 py-2 text-xs font-medium text-[#f4efe4] shadow-lg">
                <span className="inline-flex items-center justify-center rounded bg-[#e8c678] px-1.5 py-0.5 text-[11px] font-bold text-[#11151b]">
                  E
                </span>
                <MessageCircle className="w-4 h-4 text-[#e8c678]" />
                <span>
                  Falar · {bikeUi.nearPedestrianName ?? 'Morador'}
                </span>
              </div>
            )}

          {!isModalBlocking &&
            !bikeUi.isTransitioning &&
            !bikeUi.isRidingBike &&
            bikeUi.nearInteractable === 'chapel' && (
              <div className="pointer-events-none mb-2.5 flex items-center gap-2.5 rounded-lg border border-[#c084fc]/60 bg-[#12161d]/92 px-3.5 py-2 text-xs font-medium text-[#f4efe4] shadow-lg">
                <span className="inline-flex items-center justify-center rounded bg-[#e8c678] px-1.5 py-0.5 text-[11px] font-bold text-[#11151b]">
                  E
                </span>
                <Church className="w-4 h-4 text-[#e9d5ff]" />
                <span>Entrar na Capela · Pia Batismal</span>
              </div>
            )}

          {!isModalBlocking &&
            !bikeUi.isTransitioning &&
            !bikeUi.isRidingBike &&
            bikeUi.nearInteractable === 'chair' && (
              <div className="pointer-events-none mb-2.5 flex items-center gap-2.5 rounded-lg border border-[#e8c678]/65 bg-[#12161d]/92 px-3.5 py-2 text-xs font-medium text-[#f4efe4] shadow-lg">
                <span className="inline-flex items-center justify-center rounded bg-[#e8c678] px-1.5 py-0.5 text-[11px] font-bold text-[#11151b]">
                  E
                </span>
                <Armchair className="w-4 h-4 text-[#e8c678]" />
                <span>Sentar para Ensinar</span>
              </div>
            )}

          {!isModalBlocking &&
            !bikeUi.isTransitioning &&
            !bikeUi.isRidingBike &&
            bikeUi.nearInteractable === 'house' &&
            bikeUi.nearDoorAddress && (
              <div className="pointer-events-none mb-2.5 flex items-center gap-2.5 rounded-lg border border-[#e8c678]/45 bg-[#12161d]/92 px-3.5 py-2 text-xs font-medium text-[#f4efe4] shadow-lg">
                <span className="inline-flex items-center justify-center rounded bg-[#e8c678] px-1.5 py-0.5 text-[11px] font-bold text-[#11151b]">
                  E
                </span>
                {bikeUi.nearDoorIsHome ? (
                  <Home className="w-4 h-4 text-[#e8c678]" />
                ) : (
                  <DoorOpen className="w-4 h-4 text-[#e8c678]" />
                )}
                <span>
                  {bikeUi.nearDoorIsHome
                    ? 'Entrar na Casa da Dupla'
                    : `Bater na Porta / Entrar · ${bikeUi.nearDoorAddress}`}
                </span>
              </div>
            )}

          {!isModalBlocking &&
            !bikeUi.isTransitioning &&
            bikeUi.nearBike &&
            !bikeUi.isRidingBike &&
            bikeUi.nearInteractable !== 'house' &&
            bikeUi.nearInteractable !== 'chapel' &&
            bikeUi.nearInteractable !== 'chair' &&
            bikeUi.nearInteractable !== 'pedestrian' && (
              <div className="pointer-events-none mb-2.5 flex items-center gap-2.5 rounded-lg border border-[#e8c678]/45 bg-[#12161d]/92 px-3.5 py-2 text-xs font-medium text-[#f4efe4] shadow-lg">
                <span className="inline-flex items-center justify-center rounded bg-[#e8c678] px-1.5 py-0.5 text-[11px] font-bold text-[#11151b]">
                  E
                </span>
                <Bike className="w-4 h-4 text-[#e8c678]" />
                <span>Montar na bicicleta</span>
              </div>
            )}

          {!controlsCollapsed && (
            <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 rounded-lg bg-[#12161d]/88 border border-white/12 px-4 py-2 text-xs text-[#dfd9cc] shadow-lg">
              {bikeUi.isRidingBike ? (
                <>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">WASD</strong> Pedalar / Dirigir
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Shift</strong> Acelerar
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Espaço</strong> Bunny Hop
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">S</strong> Frear
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">E</strong> Desmontar
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Mouse</strong> Câmera
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">V</strong> Perspectiva
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Botão Dir.</strong> Foco
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Q</strong> Oração
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">TAB/P</strong> Celular
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">M</strong> Mapa
                  </span>
                </>
              ) : (
                <>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">WASD</strong> Mover
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Shift</strong> Correr
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Espaço</strong> Pular
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">B</strong> Chamar Bikes
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">V</strong> Câmera
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Q</strong> Oração
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">TAB/P</strong> Celular
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">M</strong> Mapa
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="whitespace-nowrap">
                    <strong className="text-[#e8c678] font-semibold">Esc</strong> Menu
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* PC Bottom-Right Mental Prayer Button */}
      {showGameHud &&
        platformMode === 'pc' &&
        !photoUi.active &&
        !shutterFlash &&
        !pedestrianEncounter &&
        !doorEncounter &&
        !isModalBlocking && (
          <div className="absolute bottom-5 right-5 z-10">
            <MentalPrayerButton
              prayerUi={prayerUi}
              spiritLevel={rpgState.spiritLevel}
              onTrigger={handleTriggerMentalPrayer}
            />
          </div>
        )}

      {/* Independent Photo / Drone Mode HUD (F6) */}
      {showGameHud &&
        photoUi.active &&
        !photoHudHidden &&
        !shutterFlash &&
        !isModalBlocking && (
          <PhotoModeHud
            state={photoUi}
            captureNotice={captureNotice}
            onCapture={handleCapturePhoto}
            onHideHud={() => setPhotoHudHidden(true)}
            onExit={handleTogglePhotoMode}
          />
        )}

      {/* Brief Camera Shutter Flash Feedback */}
      {shutterFlash && (
        <div
          className="pointer-events-none absolute inset-0 z-40 bg-white/25"
          aria-hidden="true"
        />
      )}

      {/* Normal Mode Capture Confirmation Toast */}
      {!photoUi.active && !shutterFlash && captureNotice && (
        <div className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 z-30 rounded-lg border border-[#e8c678]/40 bg-[#10141b]/92 px-4 py-2 text-xs text-[#f4efe4] shadow-lg whitespace-nowrap tabular-nums">
          <span className="font-semibold text-[#e8c678]">Foto salva</span>
          <span aria-hidden="true" className="mx-2 text-white/30">
            ·
          </span>
          <span>{captureNotice.filename}</span>
          <span aria-hidden="true" className="mx-2 text-white/30">
            ·
          </span>
          <span className="text-[#b8c0cc]">
            {captureNotice.width} × {captureNotice.height}
          </span>
        </div>
      )}

      {/* Contextual Interaction / Mode Switch Toast */}
      {contextToast && !isTitleScreen && (
        <div
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-30 rounded-lg border border-[#e8c678]/45 bg-[#10141b]/92 px-4 py-2 text-xs font-medium text-[#f4efe4] shadow-lg max-w-[90vw] text-center ${
            platformMode === 'mobile' ? 'top-28' : 'top-16'
          }`}
        >
          {contextToast}
        </div>
      )}

      {/* Pause & Platform Switcher Modal */}
      {showGameHud && isMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Menu do jogo"
          className="absolute inset-0 z-35 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-white/15 bg-[#12161d]/96 p-5 text-[#f4efe4] shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-2xl font-bold tracking-wide leading-none">
                  MENU DO JOGO
                </h2>
                <p className="mt-1 text-xs text-[#b8b1a4]">
                  Modo atual: {platformMode === 'pc' ? 'PC (Teclado e Mouse)' : 'Celular (Touch)'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsMenuOpen(false)}
                aria-label="Fechar menu"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/12 bg-white/5 text-[#d8d2c5] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => setIsMenuOpen(false)}
                className="flex h-11 items-center justify-center gap-2 rounded-lg bg-[#e8c678] px-4 text-sm font-bold text-[#11151b] hover:bg-[#f0d28b] cursor-pointer"
              >
                <Play className="h-4 w-4" />
                <span>Continuar Jogo</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleSwitchPlatformMode(platformMode === 'pc' ? 'mobile' : 'pc')
                }
                className="flex h-11 items-center justify-center gap-2 rounded-lg border border-[#e8c678]/45 bg-[#1a202b] px-4 text-sm font-semibold text-[#f4efe4] hover:bg-[#222a38] cursor-pointer"
              >
                {platformMode === 'pc' ? (
                  <>
                    <Smartphone className="h-4 w-4 text-[#e8c678]" />
                    <span>Alternar para Modo Celular</span>
                  </>
                ) : (
                  <>
                    <Monitor className="h-4 w-4 text-[#e8c678]" />
                    <span>Alternar para Modo PC</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleTogglePhone()}
                className="flex h-11 items-center justify-center gap-2 rounded-lg border border-[#e8c678]/35 bg-[#e8c678]/12 px-3 text-xs font-semibold text-[#f8e7ba] hover:bg-[#e8c678]/20 cursor-pointer"
              >
                <Smartphone className="h-4 w-4 text-[#e8c678]" />
                <span>Celular (TAB/P)</span>
              </button>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleTogglePhone('pesquisadores')}
                  className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/12 bg-white/5 px-3 text-xs font-medium text-[#e6dfd2] hover:bg-white/10 cursor-pointer"
                >
                  <Users className="h-4 w-4 text-[#e8c678]" />
                  <span>Pesquisadores</span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleMap}
                  className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/12 bg-white/5 px-3 text-xs font-medium text-[#e6dfd2] hover:bg-white/10 cursor-pointer"
                >
                  <MapIcon className="h-4 w-4 text-[#e8c678]" />
                  <span>Mapa</span>
                </button>
                <button
                  type="button"
                  onClick={handleTogglePhotoMode}
                  className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/12 bg-white/5 px-3 text-xs font-medium text-[#e6dfd2] hover:bg-white/10 cursor-pointer"
                >
                  <Camera className="h-4 w-4 text-[#e8c678]" />
                  <span>Modo Foto</span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleMute}
                  className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/12 bg-white/5 px-3 text-xs font-medium text-[#e6dfd2] hover:bg-white/10 cursor-pointer"
                >
                  {isMuted ? (
                    <VolumeX className="h-4 w-4 text-[#e8c678]" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-[#e8c678]" />
                  )}
                  <span>{isMuted ? 'Ativar Som' : 'Silenciar'}</span>
                </button>
              </div>

              {/* Daily Objectives & Day-Night Cycle Controls */}
              <div className="mt-1 rounded-lg border border-white/12 bg-white/[0.04] p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-semibold text-[#e8c678]">
                    <Clock className="h-3.5 w-3.5" />
                    <span>Ciclo do Dia &amp; Metas</span>
                  </span>
                  {snapshot.dayClock && (
                    <span className="tabular-nums text-[#d8d2c5]">
                      {snapshot.dayClock.formattedTime} · {snapshot.dayClock.phaseLabel}
                    </span>
                  )}
                </div>

                <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] text-[#cfc8ba]">
                  <div className="rounded border border-white/10 bg-[#0d1118]/70 px-2 py-1 flex items-center justify-between">
                    <span>Contatos</span>
                    <strong className="tabular-nums text-[#f4efe4]">
                      {dailyProgress.contactsMade}/{dailyProgress.contactsTarget}
                    </strong>
                  </div>
                  <div className="rounded border border-white/10 bg-[#0d1118]/70 px-2 py-1 flex items-center justify-between">
                    <span>Retornos</span>
                    <strong className="tabular-nums text-[#f4efe4]">
                      {dailyProgress.returnVisitsDone}/{dailyProgress.returnVisitsTarget}
                    </strong>
                  </div>
                  <div className="rounded border border-white/10 bg-[#0d1118]/70 px-2 py-1 flex items-center justify-between">
                    <span>Serviço</span>
                    <strong className="tabular-nums text-[#f4efe4]">
                      {dailyProgress.serviceActsDone}/{dailyProgress.serviceActsTarget}
                    </strong>
                  </div>
                  <div className="rounded border border-white/10 bg-[#0d1118]/70 px-2 py-1 flex items-center justify-between">
                    <span>Casa à noite</span>
                    <strong className={dailyProgress.dayEndedAtHome ? 'text-[#6ee7b7]' : 'text-[#e8c678]'}>
                      {dailyProgress.dayEndedAtHome ? 'Concluído' : 'Pendente'}
                    </strong>
                  </div>
                </div>

                <div className="mt-2.5 grid grid-cols-4 gap-1.5">
                  {(
                    [
                      ['manha', 'Manhã'],
                      ['tarde', 'Tarde'],
                      ['entardecer', 'Anoitecer'],
                      ['noite', 'Noite'],
                    ] as const
                  ).map(([phaseId, label]) => {
                    const active = snapshot.dayClock?.phase === phaseId;
                    return (
                      <button
                        key={phaseId}
                        type="button"
                        onClick={() => handleJumpDayPhase(phaseId)}
                        className={`h-8 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'border-[#e8c678] bg-[#e8c678]/20 text-[#f8e7ba]'
                            : 'border-white/12 bg-white/5 text-[#d8d2c5] hover:bg-white/10'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#b8b1a4]">Velocidade do relógio:</span>
                  <div className="flex items-center gap-1.5">
                    {[1, 4, 10].map((mult) => (
                      <button
                        key={mult}
                        type="button"
                        onClick={() => handleSetDaySpeed(mult)}
                        className={`h-7 px-2.5 rounded border text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${
                          daySpeed === mult
                            ? 'border-[#e8c678] bg-[#e8c678] text-[#11151b]'
                            : 'border-white/12 bg-white/5 text-[#d8d2c5] hover:bg-white/10'
                        }`}
                      >
                        {mult}×
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleReturnToTitle}
                className="mt-1 flex h-10 items-center justify-center gap-2 rounded-lg border border-white/10 bg-transparent px-4 text-xs font-medium text-[#b8b1a4] hover:bg-white/5 hover:text-white cursor-pointer"
              >
                <Home className="h-3.5 w-3.5" />
                <span>Voltar à Tela Inicial</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cinematic Eyelid Closing Transition Overlay (Mount / Dismount) */}
      {bikeUi.eyelidAmount > 0.002 && (
        <div
          className="pointer-events-none absolute inset-0 z-35 overflow-hidden"
          aria-hidden="true"
        >
          <div
            className="absolute inset-0 bg-[#040508]"
            style={{ opacity: Math.min(1, Math.pow(bikeUi.eyelidAmount, 1.35)) }}
          />
          <div
            className="absolute top-0 left-0 right-0"
            style={{
              height: `${Math.min(56, bikeUi.eyelidAmount * 56)}%`,
              background:
                'linear-gradient(to bottom, #040508 76%, rgba(4, 5, 8, 0.92) 90%, rgba(4, 5, 8, 0) 100%)',
            }}
          />
          <div
            className="absolute bottom-0 left-0 right-0"
            style={{
              height: `${Math.min(56, bikeUi.eyelidAmount * 56)}%`,
              background:
                'linear-gradient(to top, #040508 76%, rgba(4, 5, 8, 0.92) 90%, rgba(4, 5, 8, 0) 100%)',
            }}
          />
        </div>
      )}

      {/* 4-Second Smartphone Push Notification (shown when Smartphone is closed) */}
      {showGameHud && !isPhoneOpen && pushNotification && (
        <div
          role="status"
          className={`pointer-events-auto fixed z-35 w-[min(320px,calc(100vw-24px))] rounded-xl border border-[#e8c678]/65 bg-[#111722] p-3 text-[#f4efe4] shadow-2xl ${
            platformMode === 'mobile' ? 'top-26 right-3' : 'top-16 right-5'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <Bell className="h-4 w-4 text-[#e8c678] shrink-0 mt-0.5" />
            <button
              type="button"
              onClick={() => handleTogglePhone('planejador')}
              className="min-w-0 flex-1 text-left cursor-pointer"
            >
              <div className="text-xs font-bold text-[#e8c678]">{pushNotification.title}</div>
              <div className="mt-0.5 text-[11px] leading-snug text-[#efeae0]">
                {pushNotification.body}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setPushNotification(null)}
              aria-label="Fechar notificação"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#9fa8b7] hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Gold Baptism Day Alert Chip (Outdoor when Phone closed) */}
      {showGameHud &&
        !isPhoneOpen &&
        !isModalBlocking &&
        sceneMode === 'outdoor' &&
        dueBaptisms.length > 0 && (
          <div className="pointer-events-auto fixed top-24 left-1/2 -translate-x-1/2 z-25 flex items-center gap-2.5 rounded-xl border border-[#fde68a]/80 bg-[#231d11]/94 px-3.5 py-2 text-xs text-[#fde68a] shadow-2xl max-w-[92vw]">
            <Droplets className="h-4 w-4 shrink-0 text-[#fde68a]" />
            <span className="font-bold truncate">
              Dia do Batismo de {dueBaptisms[0].personName}! Vá até a Capela
            </span>
            {chapelDoor && (
              <button
                type="button"
                onClick={() => {
                  const yaw = chapelDoor.facingYaw ?? 0;
                  setActiveGpsTarget({
                    appointmentId: 'chapel_baptism_route',
                    houseId: chapelDoor.id,
                    personName: 'Capela da Vila Mariana',
                    endereco: chapelDoor.address,
                    x: chapelDoor.x + Math.sin(yaw) * 2.1,
                    y: chapelDoor.y,
                    z: chapelDoor.z + Math.cos(yaw) * 2.1,
                    doorX: chapelDoor.x,
                    doorY: chapelDoor.y,
                    doorZ: chapelDoor.z,
                    isAuto: false,
                  });
                  showToast('Rota GPS traçada até a Capela!');
                }}
                className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[#fde68a] px-2 py-1 text-[10px] font-extrabold text-[#11151b] hover:bg-[#fef08a] cursor-pointer"
              >
                <Navigation className="h-3 w-3" />
                <span>GPS Capela</span>
              </button>
            )}
          </div>
        )}

      {/* Living Room Exit Button before sitting at chairs */}
      {showGameHud && sceneMode === 'house_interior' && !activeLessonCtx && !isModalBlocking && (
        <div className="pointer-events-auto fixed top-20 left-1/2 -translate-x-1/2 z-25 flex items-center gap-3 rounded-xl border border-[#e8c678]/50 bg-[#12161d]/92 px-3.5 py-2 text-xs text-[#f4efe4] shadow-xl">
          <span>Caminhe até as duas cadeiras iluminadas para iniciar a lição</span>
          <button
            type="button"
            onClick={() => engineRef.current?.exitInteriorToOutdoor()}
            className="shrink-0 rounded-lg border border-white/20 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
          >
            Sair da Casa
          </button>
        </div>
      )}

      {/* Dockable Right-Side Missionary Smartphone (non-blocking movement) */}
      {showGameHud &&
        !photoUi.active &&
        !doorEncounter &&
        !pedestrianEncounter &&
        !activeLessonCtx &&
        !baptismCeremonyCtx &&
        !chapelModalState && (
          <PhoneUI
            isOpen={isPhoneOpen}
            initialApp={phoneInitialApp}
            rpgState={rpgState}
            dayClock={snapshot.dayClock}
            playerX={snapshot.playerX}
            playerZ={snapshot.playerZ}
            colliders={colliders}
            snapshot={snapshot}
            chapelDoor={chapelDoor}
            sceneMode={sceneMode}
            isRidingBike={bikeUi.isRidingBike}
            pushNotification={pushNotification}
            onDismissNotification={() => setPushNotification(null)}
            onClose={() => setIsPhoneOpen(false)}
            onNotifyToast={(msg) => showToast(msg)}
            onResetMission={handleResetMission}
            onSummonBicycles={handleSummonBicycles}
          />
        )}

      {/* Unified Bottom-of-Screen Cinematic Dialogue (Pedestrians + Neighborhood Doors + Casa da Dupla) */}
      {showGameHud && (pedestrianEncounter || doorEncounter) && (
        <PedestrianDialogueModal
          pedestrianSession={pedestrianEncounter}
          doorSession={doorEncounter}
          spiritLevel={rpgState.spiritLevel}
          dailyProgress={dailyProgress}
          nightFactor={snapshot.dayClock?.nightFactor ?? 0}
          onSelectPedestrianApproach={handleSelectPedestrianApproach}
          onConfirmPedestrianVisit={handleConfirmPedestrianVisit}
          onClosePedestrian={handleClosePedestrianEncounter}
          onSelectDoorChoice={handleSelectDialogueChoice}
          onScheduleDoorVisit={handleScheduleDialogueVisit}
          onFinishDayAndSleep={handleFinishDayAndSleep}
          onCloseDoor={handleCloseDoorEncounter}
        />
      )}

      {/* Living Room Interior Lesson UI (Phase 3) */}
      {showGameHud && activeLessonCtx && (
        <LessonUI
          context={activeLessonCtx}
          chapelLocation={
            chapelDoor
              ? {
                  x: chapelDoor.x,
                  y: chapelDoor.y,
                  z: chapelDoor.z,
                  label: chapelDoor.address,
                }
              : null
          }
          onVisitProgressed={() => engineRef.current?.recordInteriorVisitCompleted()}
          onScheduledNotification={(title, body) => triggerPhonePush(title, body)}
          onNotifyToast={(msg) => showToast(msg)}
          onCloseAndExit={handleCloseLessonAndExit}
        />
      )}

      {/* Chapel Encounter Modal (Testemunho < 80 Postponement or Info) */}
      {showGameHud && chapelModalState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Capela da Vila Mariana"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#e8c678]/50 bg-[#121620] p-5 text-[#f4efe4] shadow-2xl">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#c084fc]/18 text-[#e9d5ff]">
                <Church className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-display text-2xl font-bold leading-none text-white">
                  Capela da Vila Mariana
                </h2>
                <p className="mt-1 text-xs text-[#a8b0be]">Pia Batismal e Reuniões da Ala</p>
              </div>
            </div>

            {chapelModalState.kind === 'postpone' ? (
              <div className="mt-4 space-y-3">
                <div className="rounded-xl border border-amber-400/40 bg-amber-950/30 p-3.5">
                  <div className="text-xs font-bold text-[#fde68a]">
                    Preparação Espiritual Necessária ({chapelModalState.testemunho ?? 0}% / 80%)
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#f4efe4]">
                    {chapelModalState.candidateName} chegou à Capela, mas seu Testemunho de Jesus Cristo ainda está em{' '}
                    <strong>{chapelModalState.testemunho ?? 0}%</strong> (mínimo de <strong>80%</strong> para entrar nas águas do batismo).
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    onClick={handlePostponeBaptism}
                    className="flex-1 min-h-[42px] rounded-xl bg-[#e8c678] hover:bg-[#f2d48f] text-[#11151b] px-4 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <CalendarPlus className="h-4 w-4" />
                    <span>Adiar Batismo (+3 dias) e Remarcar Visita</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setChapelModalState(null)}
                    className="min-h-[42px] rounded-xl border border-white/15 bg-white/8 hover:bg-white/14 px-4 text-xs font-semibold text-white cursor-pointer"
                  >
                    Fechar
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <p className="text-sm leading-relaxed text-[#dfd9cc]">
                  Esta é a Capela da Ala Vila Mariana. Quando um pesquisador aceitar o desafio batismal e atingir{' '}
                  <strong className="text-[#fde68a]">80% de Testemunho de Jesus Cristo</strong>, traga-o aqui no dia combinado para o batismo na pia batismal.
                </p>
                <button
                  type="button"
                  onClick={() => setChapelModalState(null)}
                  className="w-full min-h-[40px] rounded-xl bg-[#e8c678] hover:bg-[#f2d48f] text-[#11151b] text-xs font-extrabold cursor-pointer"
                >
                  Continuar Missão
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Baptism Room Celebration Overlay */}
      {showGameHud && sceneMode === 'baptism_room' && baptismCeremonyCtx && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Batismo Realizado"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed inset-x-0 bottom-5 z-40 flex justify-center px-4"
        >
          <div className="w-full max-w-lg rounded-2xl border-2 border-[#fde68a]/80 bg-[#121620]/95 p-5 text-center text-[#f4efe4] shadow-[0_24px_60px_rgba(0,0,0,0.85)]">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#fde68a]/20 text-[#fde68a]">
              <Award className="h-6 w-6" />
            </div>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-wide text-[#fde68a]">
              Batismo Realizado!
            </h2>
            <p className="mt-1.5 text-sm text-[#f4efe4]">
              <strong>{baptismCeremonyCtx.personName}</strong> entrou pelas águas do batismo na Capela da Vila Mariana com fé firme em Jesus Cristo.
            </p>
            <div className="mt-3 inline-flex items-center gap-2 rounded-full border border-[#fde68a]/40 bg-[#fde68a]/12 px-3.5 py-1 text-xs font-bold text-[#fde68a]">
              <Droplets className="h-3.5 w-3.5" />
              <span>+150 Pontos da Missão · Novo Membro na Ala</span>
            </div>

            <div className="mt-4">
              <button
                type="button"
                onClick={handleFinishBaptismCeremony}
                className="w-full min-h-[44px] rounded-xl bg-gradient-to-r from-[#e8c678] to-[#fde68a] text-[#11151b] text-sm font-extrabold hover:brightness-105 cursor-pointer"
              >
                Concluir e Sair da Capela
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 0.7s Smooth Fade-to-Black Scene Transition Overlay */}
      {fadeAlpha > 0.005 && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-50 bg-black"
          style={{
            opacity: fadeAlpha,
            pointerEvents: fadeAlpha > 0.02 ? 'auto' : 'none',
          }}
        />
      )}

      {/* Full Neighborhood Map Overlay */}
      {showGameHud && isMapOpen && (
        <FullMapModal
          colliders={colliders}
          snapshot={snapshot}
          onClose={() => setIsMapOpen(false)}
        />
      )}

      {/* Loading Backdrop */}
      {!isReady && !errorMsg && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#12161d]">
          <div className="w-full max-w-sm px-6 text-center">
            <h2 className="font-display text-4xl font-bold tracking-wide text-[#f4efe4]">
              CALLED TO SERVE
            </h2>
            <p className="mt-2 text-sm text-[#b9b3a7]">
              Carregando mapa 3D e missionários...
            </p>
            <div className="mt-5 h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full bg-[#e8c678] transition-all duration-200"
                style={{ width: `${Math.max(8, loadProgress)}%` }}
              />
            </div>
            <p className="mt-2 text-xs tabular-nums text-[#8f8a80]">{loadProgress}%</p>
          </div>
        </div>
      )}

      {/* WebGL Error State */}
      {errorMsg && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#12161d] p-6">
          <div className="max-w-md rounded-xl border border-white/15 bg-[#191f29] p-6 text-center">
            <h2 className="font-display text-2xl font-bold text-[#f4efe4]">
              Erro ao Carregar Jogo 3D
            </h2>
            <p className="mt-2 text-sm text-[#c8c2b6]">{errorMsg}</p>
          </div>
        </div>
      )}
    </main>
  );
}
