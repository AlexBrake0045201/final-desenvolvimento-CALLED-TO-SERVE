import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Battery,
  Bell,
  Bike,
  Calendar,
  ChevronLeft,
  Clock,
  Compass,
  Droplets,
  Grid2x2,
  Map as MapIcon,
  MapPin,
  Navigation,
  RefreshCw,
  RotateCcw,
  Signal,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  addDaysISO,
  DayPeriod,
  getDayInfoFromISO,
  getGameCalendarState,
  subscribeCalendar,
} from '../game/calendar';
import {
  ActiveGpsTarget,
  clearActiveGpsTarget,
  getActiveGpsTarget,
  getHouseById,
  getHousePool,
  InteractiveHouse,
  releaseHouse,
  setActiveGpsTarget,
  subscribeHousePool,
} from '../game/housePool';
import {
  cancelAppointment,
  formatAppointmentTimeLabel,
  getAppointments,
  getDueBaptismAppointments,
  getFixedRoutineAppointmentsForWeek,
  rescheduleAppointment,
  ResolvedAppointment,
  resolveAppointmentStatus,
  subscribePlanner,
} from '../game/planner';
import { MissionaryRpgState } from '../game/rpgState';
import {
  DayClockSnapshot,
  DoorTarget,
  MinimapSnapshot,
  MissionMapMarker,
  SceneMode,
  WorldColliders,
} from '../game/types';

export type PhoneAppId = 'home' | 'planejador' | 'pesquisadores' | 'mapa';

export interface PhonePushNotification {
  id: string;
  title: string;
  body: string;
}

interface PhoneUIProps {
  isOpen: boolean;
  initialApp?: PhoneAppId;
  rpgState: MissionaryRpgState;
  dayClock?: DayClockSnapshot;
  playerX: number;
  playerZ: number;
  colliders?: WorldColliders | null;
  snapshot?: MinimapSnapshot;
  chapelDoor?: DoorTarget | null;
  sceneMode?: SceneMode;
  isRidingBike?: boolean;
  pushNotification: PhonePushNotification | null;
  onDismissNotification: () => void;
  onClose: () => void;
  onNotifyToast?: (msg: string) => void;
  onResetMission?: () => void;
  onSummonBicycles?: () => void;
}

function statusMeta(status: ResolvedAppointment['effectiveStatus']): {
  label: string;
  colorClass: string;
} {
  if (status === 'pendente') return { label: 'Agora', colorClass: 'text-[#e8c678]' };
  if (status === 'concluido') return { label: 'Concluído', colorClass: 'text-[#6ee7b7]' };
  if (status === 'nao_realizado') return { label: 'Perdido', colorClass: 'text-[#fda4af]' };
  return { label: 'Agendado', colorClass: 'text-[#7dd3fc]' };
}

export function PhoneUI({
  isOpen,
  initialApp = 'home',
  rpgState,
  dayClock,
  playerX,
  playerZ,
  colliders = null,
  snapshot,
  chapelDoor = null,
  sceneMode = 'outdoor',
  isRidingBike = false,
  pushNotification,
  onDismissNotification,
  onClose,
  onNotifyToast,
  onResetMission,
  onSummonBicycles,
}: PhoneUIProps) {
  const [activeApp, setActiveApp] = useState<PhoneAppId>(initialApp);
  const [calendar, setCalendar] = useState(() => getGameCalendarState());
  const [appointmentsTick, setAppointmentsTick] = useState(0);
  const [houses, setHouses] = useState<InteractiveHouse[]>(() => getHousePool());
  const [activeGps, setActiveGps] = useState<ActiveGpsTarget | null>(() => getActiveGpsTarget());
  const [rescheduleTargetId, setRescheduleTargetId] = useState<string | null>(null);
  const [showRoutines, setShowRoutines] = useState(false);
  const [pesquisadoresTab, setPesquisadoresTab] = useState<'ativos' | 'batizados'>('ativos');
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const mapCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setActiveApp(initialApp);
  }, [initialApp, isOpen]);

  useEffect(() => {
    if (!isOpen) setConfirmResetOpen(false);
  }, [isOpen]);

  useEffect(() => {
    const unsubCal = subscribeCalendar((next) => setCalendar(next));
    const unsubPlan = subscribePlanner(() => setAppointmentsTick((n) => n + 1));
    const unsubPool = subscribeHousePool(() => {
      setHouses(getHousePool());
      setActiveGps(getActiveGpsTarget());
    });
    return () => {
      unsubCal();
      unsubPlan();
      unsubPool();
    };
  }, []);

  const houseById = useMemo(() => {
    const map = new Map<string, InteractiveHouse>();
    for (const h of houses) {
      map.set(h.id, h);
    }
    return map;
  }, [houses]);

  const sortedAppointments = useMemo<ResolvedAppointment[]>(() => {
    void appointmentsTick;
    const dynamicAppts = getAppointments();
    const fixed = showRoutines
      ? getFixedRoutineAppointmentsForWeek(calendar.currentDateISO)
      : [];
    const merged = [...dynamicAppts, ...fixed].sort((a, b) => {
      if (a.dateISO !== b.dateISO) return a.dateISO < b.dateISO ? -1 : 1;
      if (a.period !== b.period) return a.period === 'manha' ? -1 : 1;
      if (a.source !== b.source) return a.source === 'npc_dialogue' ? -1 : 1;
      return a.createdAt < b.createdAt ? -1 : 1;
    });
    return merged.map((a) => ({
      ...a,
      effectiveStatus: resolveAppointmentStatus(a, calendar),
    }));
  }, [appointmentsTick, calendar, showRoutines]);

  const dueBaptisms = useMemo(() => {
    void appointmentsTick;
    return getDueBaptismAppointments(calendar);
  }, [appointmentsTick, calendar]);

  const activeContacts = useMemo(
    () => rpgState.livroDeArea.filter((c) => !c.baptized),
    [rpgState.livroDeArea]
  );

  const pendingOrScheduledCount = useMemo(
    () =>
      sortedAppointments.filter(
        (a) =>
          a.source === 'npc_dialogue' &&
          (a.effectiveStatus === 'pendente' || a.effectiveStatus === 'agendado')
      ).length,
    [sortedAppointments]
  );

  // Merge map markers so researchers, scheduled baptisms, and Chapel are always clickable
  const mapMarkers = useMemo<MissionMapMarker[]>(() => {
    const base = snapshot?.missionMarkers ? [...snapshot.missionMarkers] : [];
    const hasId = new Set(base.map((m) => m.id));

    if (chapelDoor && !hasId.has(chapelDoor.id)) {
      base.push({
        id: chapelDoor.id,
        x: chapelDoor.x,
        z: chapelDoor.z,
        kind: 'chapel',
        label: 'Capela da Vila Mariana · Pia Batismal',
        residenceId: chapelDoor.id,
        residenceRef: chapelDoor.address,
      });
      hasId.add(chapelDoor.id);
    }

    for (const c of activeContacts) {
      if (!c.casaId) continue;
      const h = houseById.get(c.casaId);
      if (!h) continue;
      const isBaptism = Boolean(c.baptismScheduled);
      const existing = base.find((m) => m.residenceId === h.id || m.id === h.id);
      if (existing) {
        if (isBaptism) existing.kind = 'baptism_visit';
        if (!existing.npcId) existing.npcId = c.id;
        existing.label = `${c.name} · ${h.endereco}`;
        if (!existing.residenceRef) existing.residenceRef = h.endereco;
      } else {
        base.push({
          id: h.id,
          x: h.x,
          z: h.z,
          kind: isBaptism ? 'baptism_visit' : 'scheduled_visit',
          label: `${c.name} · ${h.endereco}`,
          npcId: c.id,
          residenceId: h.id,
          residenceRef: h.endereco,
        });
      }
    }

    return base;
  }, [snapshot?.missionMarkers, chapelDoor, activeContacts, houseById]);

  const selectedMarker = useMemo(
    () => mapMarkers.find((m) => m.id === selectedMarkerId) ?? mapMarkers[0] ?? null,
    [mapMarkers, selectedMarkerId]
  );

  const selectedContact = useMemo(() => {
    if (!selectedMarker) return null;
    if (selectedMarker.npcId) {
      const byId = rpgState.livroDeArea.find((c) => c.id === selectedMarker.npcId);
      if (byId) return byId;
    }
    if (selectedMarker.residenceId) {
      const byHouse = rpgState.livroDeArea.find(
        (c) => c.casaId === selectedMarker.residenceId && !c.baptized
      );
      if (byHouse) return byHouse;
    }
    return null;
  }, [selectedMarker, rpgState.livroDeArea]);

  // Render interactive 2D neighborhood map inside the Phone Mapa app
  useEffect(() => {
    if (!isOpen || activeApp !== 'mapa') return;
    const canvas = mapCanvasRef.current;
    if (!canvas || !colliders) return;

    const size = 276;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#0f141c';
    ctx.fillRect(0, 0, size, size);

    const grid = colliders.spatialGrid;
    const minX = grid ? grid.minX : colliders.worldBounds.minX;
    const minZ = grid ? grid.minZ : colliders.worldBounds.minZ;
    const worldSpanX = grid
      ? grid.cols * grid.cellSize
      : colliders.worldBounds.maxX - colliders.worldBounds.minX;
    const worldSpanZ = grid
      ? grid.rows * grid.cellSize
      : colliders.worldBounds.maxZ - colliders.worldBounds.minZ;

    if (grid?.radarCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(grid.radarCanvas, 0, 0, size, size);
    } else {
      ctx.save();
      ctx.scale(size / worldSpanX, size / worldSpanZ);
      ctx.translate(-minX, -minZ);
      ctx.fillStyle = '#1d2229';
      for (const r of colliders.roads) {
        ctx.fillRect(r.minX, r.minZ, r.maxX - r.minX, r.maxZ - r.minZ);
      }
      for (const sw of colliders.sidewalks) {
        ctx.fillStyle = sw.kind === 'plaza' ? '#274b34' : '#313844';
        ctx.fillRect(sw.minX, sw.minZ, sw.maxX - sw.minX, sw.maxZ - sw.minZ);
      }
      for (const b of colliders.aabbs) {
        ctx.fillStyle = b.kind === 'building' ? b.color ?? '#586375' : '#636b78';
        ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
      }
      ctx.restore();
    }

    const toX = (wx: number) => ((wx - minX) / worldSpanX) * size;
    const toY = (wz: number) => ((wz - minZ) / worldSpanZ) * size;

    // Active orthogonal street-aligned GPS route preview
    if (snapshot?.gpsRoute && snapshot.gpsRoute.length >= 2) {
      ctx.save();
      ctx.strokeStyle = snapshot.gpsIsBaptism ? '#fbbf24' : '#38bdf8';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(toX(snapshot.gpsRoute[0].x), toY(snapshot.gpsRoute[0].z));
      for (let i = 1; i < snapshot.gpsRoute.length; i++) {
        ctx.lineTo(toX(snapshot.gpsRoute[i].x), toY(snapshot.gpsRoute[i].z));
      }
      ctx.stroke();
      ctx.restore();
    } else if (activeGps) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(toX(playerX), toY(playerZ));
      ctx.lineTo(toX(activeGps.x), toY(activeGps.z));
      ctx.stroke();
      ctx.restore();
    }

    // Draw markers
    for (const marker of mapMarkers) {
      const mx = toX(marker.x);
      const my = toY(marker.z);
      const isSelected = selectedMarker?.id === marker.id;

      ctx.save();
      ctx.translate(mx, my);
      if (isSelected) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 10, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.strokeStyle = '#0b0e14';
      ctx.lineWidth = 1.6;
      if (marker.kind === 'chapel') {
        ctx.fillStyle = '#c084fc';
        ctx.beginPath();
        ctx.moveTo(0, -7);
        ctx.lineTo(6.5, 0);
        ctx.lineTo(0, 7);
        ctx.lineTo(-6.5, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Inner golden cross dot
        ctx.fillStyle = '#fde68a';
        ctx.fillRect(-1.2, -3.6, 2.4, 7.2);
        ctx.fillRect(-3.6, -1.2, 7.2, 2.4);
      } else if (marker.kind === 'home') {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(-4.5, -4.5, 9, 9);
        ctx.strokeRect(-4.5, -4.5, 9, 9);
      } else {
        ctx.fillStyle =
          marker.kind === 'baptism_visit'
            ? '#fbbf24'
            : marker.kind === 'pending_visit'
              ? '#34d399'
              : '#60a5fa';
        ctx.beginPath();
        ctx.arc(0, 0, marker.kind === 'baptism_visit' ? 6 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Parked bicycle icon
    if (
      snapshot &&
      !snapshot.isRidingBike &&
      snapshot.bikeX !== undefined &&
      snapshot.bikeZ !== undefined
    ) {
      const bx = toX(snapshot.bikeX);
      const by = toY(snapshot.bikeZ);
      ctx.save();
      ctx.translate(bx, by);
      ctx.fillStyle = '#e8c678';
      ctx.strokeStyle = '#0b0e14';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, -4.5);
      ctx.lineTo(4, 0);
      ctx.lineTo(0, 4.5);
      ctx.lineTo(-4, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Real-time Elders player triangle
    const px = toX(playerX);
    const py = toY(playerZ);
    const yaw = snapshot?.playerYaw ?? 0;
    const pAngle = Math.atan2(Math.sin(yaw), -Math.cos(yaw));
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(pAngle);
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#0b0e14';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }, [isOpen, activeApp, colliders, snapshot, playerX, playerZ, mapMarkers, selectedMarker, activeGps]);

  if (!isOpen) return null;

  const formattedClock = dayClock?.formattedTime ?? '09:00';
  const phaseLabel =
    dayClock?.phaseLabel ?? (calendar.currentPeriod === 'manha' ? 'Manhã' : 'Tarde');
  const weekdayLabel =
    dayClock?.weekdayLabel ?? getDayInfoFromISO(calendar.currentDateISO).weekdayName;

  const handleTraceChapelGps = () => {
    if (!chapelDoor) {
      onNotifyToast?.('Localização da Capela indisponível no momento.');
      return;
    }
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
    onNotifyToast?.('Rota GPS traçada até a Capela da Vila Mariana!');
  };

  const handleActivateGpsForAppointment = (appt: ResolvedAppointment) => {
    if (activeGps?.appointmentId === appt.id) {
      clearActiveGpsTarget(true);
      onNotifyToast?.('Rota GPS desativada');
      return;
    }

    if (appt.appointmentType === 'baptism' || appt.residenceId === 'chapel_vila_mariana') {
      handleTraceChapelGps();
      return;
    }

    const house = appt.residenceId ? getHouseById(appt.residenceId) : null;
    if (house) {
      setActiveGpsTarget({
        appointmentId: appt.id,
        houseId: house.id,
        personName: appt.personName,
        endereco: house.endereco,
        x: house.x,
        y: house.y,
        z: house.z,
        doorX: house.doorX,
        doorY: house.doorY,
        doorZ: house.doorZ,
        isAuto: false,
      });
      onNotifyToast?.(`Rota GPS ativada: ${house.endereco}`);
    } else if (appt.location) {
      setActiveGpsTarget({
        appointmentId: appt.id,
        houseId: appt.residenceId || appt.id,
        personName: appt.personName,
        endereco: appt.residenceRef || 'Endereço da visita',
        x: appt.location.x,
        y: appt.location.y,
        z: appt.location.z,
        doorX: appt.location.x,
        doorY: appt.location.y,
        doorZ: appt.location.z,
        isAuto: false,
      });
      onNotifyToast?.(`Rota GPS ativada: ${appt.residenceRef || appt.personName}`);
    } else {
      onNotifyToast?.('Este compromisso não possui endereço no mapa.');
    }
  };

  const handleActivateGpsForContact = (
    contactId: string,
    contactName: string,
    houseId: string | null | undefined
  ) => {
    if (!houseId) return;
    if (activeGps?.houseId === houseId) {
      clearActiveGpsTarget(true);
      onNotifyToast?.('Rota GPS desativada');
      return;
    }
    const house = getHouseById(houseId);
    if (!house) return;
    setActiveGpsTarget({
      appointmentId: `contact_${contactId}`,
      houseId: house.id,
      personName: contactName,
      endereco: house.endereco,
      x: house.x,
      y: house.y,
      z: house.z,
      doorX: house.doorX,
      doorY: house.doorY,
      doorZ: house.doorZ,
      isAuto: false,
    });
    onNotifyToast?.(`Rota GPS ativada: ${house.endereco}`);
  };

  const handleTraceMarkerGps = (marker: MissionMapMarker) => {
    if (marker.kind === 'chapel') {
      handleTraceChapelGps();
      return;
    }
    const house = marker.residenceId ? getHouseById(marker.residenceId) : getHouseById(marker.id);
    if (house) {
      setActiveGpsTarget({
        appointmentId: `map_${marker.id}`,
        houseId: house.id,
        personName: selectedContact?.name ?? marker.label,
        endereco: house.endereco,
        x: house.x,
        y: house.y,
        z: house.z,
        doorX: house.doorX,
        doorY: house.doorY,
        doorZ: house.doorZ,
        isAuto: false,
      });
      onNotifyToast?.(`Rota GPS traçada: ${house.endereco}`);
      return;
    }
    setActiveGpsTarget({
      appointmentId: `map_${marker.id}`,
      houseId: marker.residenceId ?? marker.id,
      personName: selectedContact?.name ?? marker.label,
      endereco: marker.label,
      x: marker.x,
      y: 0,
      z: marker.z,
      doorX: marker.x,
      doorY: 0,
      doorZ: marker.z,
      isAuto: false,
    });
    onNotifyToast?.(`Rota GPS traçada: ${marker.label}`);
  };

  const handleMapCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = mapCanvasRef.current;
    if (!canvas || !colliders || mapMarkers.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) / rect.width) * 276;
    const clickY = ((e.clientY - rect.top) / rect.height) * 276;

    const grid = colliders.spatialGrid;
    const minX = grid ? grid.minX : colliders.worldBounds.minX;
    const minZ = grid ? grid.minZ : colliders.worldBounds.minZ;
    const worldSpanX = grid
      ? grid.cols * grid.cellSize
      : colliders.worldBounds.maxX - colliders.worldBounds.minX;
    const worldSpanZ = grid
      ? grid.rows * grid.cellSize
      : colliders.worldBounds.maxZ - colliders.worldBounds.minZ;

    let closest: MissionMapMarker | null = null;
    let bestDist = 22;
    for (const m of mapMarkers) {
      const mx = ((m.x - minX) / worldSpanX) * 276;
      const my = ((m.z - minZ) / worldSpanZ) * 276;
      const d = Math.hypot(mx - clickX, my - clickY);
      if (d < bestDist) {
        bestDist = d;
        closest = m;
      }
    }
    if (closest) {
      setSelectedMarkerId(closest.id);
    }
  };

  const handleReschedule = (id: string, dayOffset: 0 | 1, period: DayPeriod) => {
    const targetDate =
      dayOffset === 0 ? calendar.currentDateISO : addDaysISO(calendar.currentDateISO, 1);
    const updated = rescheduleAppointment(id, targetDate, period);
    setRescheduleTargetId(null);
    if (updated) {
      onNotifyToast?.(
        `Reagendado: ${updated.personName} (${updated.weekdayLabel} · ${formatAppointmentTimeLabel(period)})`
      );
    }
  };

  const handleCancel = (appt: ResolvedAppointment) => {
    if (appt.source !== 'npc_dialogue') return;
    const removed = cancelAppointment(appt.id);
    if (!removed) return;
    if (activeGps?.appointmentId === appt.id) {
      clearActiveGpsTarget(true);
    }
    if (removed.residenceId) {
      const stillReferenced = getAppointments().some(
        (other) =>
          other.residenceId === removed.residenceId &&
          other.status === 'agendado'
      );
      const stillLinkedContact = rpgState.livroDeArea.some(
        (c) => c.casaId === removed.residenceId
      );
      if (!stillReferenced && !stillLinkedContact) {
        releaseHouse(removed.residenceId);
      }
    }
    onNotifyToast?.(`Visita cancelada: ${removed.personName}`);
  };

  const activeGpsDistance = activeGps
    ? Math.round(Math.hypot(activeGps.x - playerX, activeGps.z - playerZ))
    : null;

  const appTitle =
    activeApp === 'planejador'
      ? 'Planejador'
      : activeApp === 'pesquisadores'
        ? 'Pesquisadores'
        : activeApp === 'mapa'
          ? 'Mapa da Área'
          : '';

  return (
    <aside
      aria-label="Smartphone da Dupla"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="pointer-events-auto fixed right-3 bottom-3 sm:right-5 sm:bottom-16 z-35 w-[min(344px,calc(100vw-24px))] h-[min(570px,calc(100dvh-5.2rem))] flex flex-col rounded-[28px] border-2 border-white/20 bg-[#0c1018] text-[#f4efe4] shadow-[0_24px_60px_rgba(0,0,0,0.72)] overflow-hidden select-none"
    >
      {/* Top Phone Speaker & Status Bar */}
      <div className="shrink-0 bg-[#080b11] px-4 pt-2.5 pb-2 border-b border-white/10">
        <div className="mx-auto mb-1.5 h-1 w-12 rounded-full bg-white/18" aria-hidden="true" />
        <div className="flex items-center justify-between text-[11px] font-semibold text-[#dfd9cc] tabular-nums">
          <span>
            {formattedClock} - {phaseLabel}
          </span>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-medium text-[#9fa8b7]">{weekdayLabel}</span>
            <Signal className="h-3 w-3 text-[#e8c678]" />
            <Battery className="h-3.5 w-3.5 text-[#8ce3b4]" />
          </div>
        </div>
      </div>

      {/* Gold Baptism Day Alert Banner */}
      {dueBaptisms.length > 0 && (
        <div className="shrink-0 mx-3 mt-2.5 rounded-xl border border-[#fde68a]/80 bg-gradient-to-r from-[#2c2210] to-[#1e2432] p-2.5 shadow-lg">
          <div className="flex items-start gap-2">
            <Droplets className="h-4 w-4 text-[#fde68a] shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-extrabold text-[#fde68a] leading-tight">
                Dia do Batismo de {dueBaptisms[0].personName}! Vá até a Capela
              </div>
              <button
                type="button"
                onClick={handleTraceChapelGps}
                className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-[#fde68a] px-2 py-1 text-[10px] font-extrabold text-[#11151b] hover:bg-[#fef08a] cursor-pointer"
              >
                <Navigation className="h-3 w-3" />
                <span>Traçar Rota para a Capela</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-Phone 4-second Push Notification Banner */}
      {pushNotification && (
        <div className="shrink-0 mx-3 mt-2.5 rounded-xl border border-[#e8c678]/60 bg-[#18202c] p-2.5 shadow-lg">
          <div className="flex items-start gap-2">
            <Bell className="h-4 w-4 text-[#e8c678] shrink-0 mt-0.5" />
            <button
              type="button"
              onClick={() => setActiveApp('planejador')}
              className="min-w-0 flex-1 text-left cursor-pointer"
            >
              <div className="text-[11px] font-bold text-[#e8c678] leading-tight">
                {pushNotification.title}
              </div>
              <div className="mt-0.5 text-[11px] text-[#f4efe4] leading-snug">
                {pushNotification.body}
              </div>
            </button>
            <button
              type="button"
              onClick={onDismissNotification}
              aria-label="Dispensar notificação"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#9fa8b7] hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* App Header Bar (Home / Back + Close) */}
      <div className="shrink-0 flex items-center justify-between px-4 py-2 border-b border-white/8 bg-[#0f141e]">
        {activeApp === 'home' ? (
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-[#e8c678]" />
            <span className="text-xs font-bold tracking-wide text-white uppercase">
              MissionApp
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setRescheduleTargetId(null);
              setActiveApp('home');
            }}
            className="flex min-h-[36px] items-center gap-1 rounded-lg px-2 -ml-2 text-xs font-semibold text-[#e8c678] hover:bg-white/8 cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Início</span>
          </button>
        )}

        <div className="flex items-center gap-1">
          {activeApp !== 'home' && (
            <span className="text-xs font-semibold text-white mr-1">
              {appTitle}
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Guardar celular"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#a8b0be] hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Screen Content */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3">
        {activeApp === 'home' && (
          <>
            {/* Top Clock Widget */}
            <div className="rounded-2xl border border-white/10 bg-[#141b26] p-4">
              <div className="flex items-baseline justify-between">
                <div className="font-display text-4xl font-bold tracking-tight text-white tabular-nums leading-none">
                  {formattedClock}
                </div>
                <span className="text-xs font-semibold text-[#e8c678]">{phaseLabel}</span>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#a8b0be]">
                <span>{weekdayLabel} · Vila Mariana</span>
                <span className="tabular-nums text-[#7dd3fc]">
                  Espírito {Math.round(rpgState.spiritLevel)}% · {rpgState.missionPoints} pts
                </span>
              </div>
            </div>

            {/* Active GPS Route Card */}
            {activeGps && (
              <div className="rounded-xl border border-[#e8c678]/50 bg-[#1a222f] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#e8c678] uppercase tracking-wider">
                    <Navigation className="h-3.5 w-3.5" />
                    <span>Rota GPS Ativa</span>
                  </div>
                  {activeGpsDistance !== null && (
                    <span className="text-[11px] font-semibold tabular-nums text-[#7dd3fc]">
                      {activeGpsDistance} m
                    </span>
                  )}
                </div>
                <div className="mt-1 text-xs font-semibold text-white truncate">
                  {activeGps.personName}
                </div>
                <div className="text-[11px] text-[#c8c2b6] truncate">
                  {activeGps.endereco}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearActiveGpsTarget(true);
                    onNotifyToast?.('Rota GPS desativada');
                  }}
                  className="mt-2 w-full min-h-[36px] rounded-lg border border-white/15 bg-white/8 text-[11px] font-semibold text-[#f4efe4] hover:bg-white/15 cursor-pointer"
                >
                  Parar Rota GPS
                </button>
              </div>
            )}

            {/* App Grid */}
            <div>
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#9fa8b7]">
                Aplicativos da Missão
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setActiveApp('planejador')}
                  className="group flex flex-col items-start justify-between min-h-[100px] rounded-2xl border border-[#e8c678]/35 bg-[#151d2a] p-3.5 text-left hover:border-[#e8c678]/75 hover:bg-[#1a2434] transition-colors cursor-pointer"
                >
                  <div className="flex w-full items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e8c678]/18 text-[#e8c678]">
                      <Calendar className="h-5 w-5" />
                    </div>
                    <span className="text-xs font-bold tabular-nums text-[#e8c678]">
                      {pendingOrScheduledCount}
                    </span>
                  </div>
                  <div className="mt-2">
                    <div className="text-xs font-bold text-white">Planejador</div>
                    <div className="text-[10px] text-[#a8b0be]">Visitas &amp; Batismos</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveApp('pesquisadores')}
                  className="group flex flex-col items-start justify-between min-h-[100px] rounded-2xl border border-[#7dd3fc]/35 bg-[#151d2a] p-3.5 text-left hover:border-[#7dd3fc]/75 hover:bg-[#1a2434] transition-colors cursor-pointer"
                >
                  <div className="flex w-full items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#7dd3fc]/16 text-[#7dd3fc]">
                      <Users className="h-5 w-5" />
                    </div>
                    <span className="text-xs font-bold tabular-nums text-[#7dd3fc]">
                      {activeContacts.length}
                    </span>
                  </div>
                  <div className="mt-2">
                    <div className="text-xs font-bold text-white">Pesquisadores</div>
                    <div className="text-[10px] text-[#a8b0be]">
                      {rpgState.batizados.length > 0
                        ? `${rpgState.batizados.length} batizado(s)`
                        : 'Contatos & Fé'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveApp('mapa')}
                  className="group flex flex-col items-start justify-between min-h-[100px] rounded-2xl border border-[#6ee7b7]/35 bg-[#151d2a] p-3.5 text-left hover:border-[#6ee7b7]/75 hover:bg-[#1a2434] transition-colors cursor-pointer"
                >
                  <div className="flex w-full items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#6ee7b7]/16 text-[#6ee7b7]">
                      <MapIcon className="h-5 w-5" />
                    </div>
                    <span className="text-xs font-bold tabular-nums text-[#6ee7b7]">
                      {mapMarkers.length}
                    </span>
                  </div>
                  <div className="mt-2">
                    <div className="text-xs font-bold text-white">Mapa da Área</div>
                    <div className="text-[10px] text-[#a8b0be]">Casas &amp; Capela</div>
                  </div>
                </button>

                <div
                  aria-disabled="true"
                  className="flex flex-col items-start justify-between min-h-[100px] rounded-2xl border border-dashed border-white/14 bg-[#10151f] p-3.5 text-left opacity-60"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/6 text-[#9fa8b7]">
                    <Grid2x2 className="h-4 w-4" />
                  </div>
                  <div className="mt-2">
                    <div className="text-xs font-semibold text-[#c8c2b6]">Escrituras</div>
                    <div className="text-[10px] text-[#8f98a6]">Em breve</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Quick Action: Call Both Bicycles when outdoors on foot */}
            {sceneMode === 'outdoor' && !isRidingBike && onSummonBicycles && (
              <button
                type="button"
                onClick={onSummonBicycles}
                className="w-full min-h-[38px] rounded-xl border border-[#e8c678]/45 bg-[#e8c678]/12 hover:bg-[#e8c678]/20 text-xs font-semibold text-[#f4efe4] flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Bike className="h-4 w-4 text-[#e8c678]" />
                <span>Chamar Bicicletas (B)</span>
              </button>
            )}

            {/* Discreet Mission Progress Reset */}
            {onResetMission && (
              <div className="pt-2 border-t border-white/8">
                {!confirmResetOpen ? (
                  <button
                    type="button"
                    onClick={() => setConfirmResetOpen(true)}
                    className="w-full min-h-[34px] rounded-lg border border-white/10 bg-white/4 hover:bg-rose-500/12 hover:border-rose-400/35 text-[11px] font-medium text-[#9fa8b7] hover:text-[#fda4af] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Novo Jogo / Resetar Área</span>
                  </button>
                ) : (
                  <div className="rounded-xl border border-rose-400/40 bg-rose-950/35 p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-[#fecdd3] text-center">
                      Zerar contatos, agenda, batismos e relógio?
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmResetOpen(false)}
                        className="min-h-[32px] rounded-lg border border-white/15 bg-white/8 text-[11px] font-semibold text-[#f4efe4] cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmResetOpen(false);
                          onResetMission();
                        }}
                        className="min-h-[32px] rounded-lg bg-rose-500 hover:bg-rose-400 text-[11px] font-bold text-white cursor-pointer"
                      >
                        Sim, Resetar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {activeApp === 'mapa' && (
          <div className="space-y-2.5">
            <div className="relative overflow-hidden rounded-xl border border-white/12 bg-[#0b0f17] flex justify-center">
              <canvas
                ref={mapCanvasRef}
                onClick={handleMapCanvasClick}
                aria-label="Mapa interativo da área da missão"
                className="block w-[276px] h-[276px] cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] text-[#b8b1a4]">
              <span className="flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full bg-[#60a5fa]" />
                <span>Visitas</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full bg-[#fbbf24]" />
                <span>Batismo</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block h-2 w-2 rotate-45 bg-[#c084fc]" />
                <span>Capela</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block h-2 w-2 bg-[#f59e0b]" />
                <span>Casa</span>
              </span>
            </div>

            {selectedMarker && (
              <div className="rounded-xl border border-white/12 bg-[#141b26] p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">
                      {selectedContact?.name ?? selectedMarker.label}
                    </div>
                    <div className="text-[11px] text-[#9fa8b7] truncate">
                      {selectedMarker.kind === 'chapel'
                        ? 'Pia Batismal · Vila Mariana'
                        : selectedContact?.address ?? selectedMarker.label}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      selectedMarker.kind === 'chapel'
                        ? 'bg-[#c084fc]/20 text-[#e9d5ff]'
                        : selectedMarker.kind === 'baptism_visit'
                          ? 'bg-[#fbbf24]/20 text-[#fde68a]'
                          : 'bg-[#60a5fa]/20 text-[#93c5fd]'
                    }`}
                  >
                    {selectedMarker.kind === 'chapel'
                      ? 'Capela'
                      : selectedMarker.kind === 'baptism_visit'
                        ? 'Batismo'
                        : selectedMarker.kind === 'home'
                          ? 'Dupla'
                          : 'Pesquisador'}
                  </span>
                </div>

                {selectedContact && (
                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-[#dfd9cc]">Testemunho de Cristo</span>
                      <span className="font-bold tabular-nums text-[#e8c678]">
                        {Math.round(selectedContact.npcProfile?.testemunhoCristo ?? 0)}%
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(
                            0,
                            Math.min(100, Math.round(selectedContact.npcProfile?.testemunhoCristo ?? 0))
                          )}%`,
                          background: 'linear-gradient(90deg, #e8c678 0%, #fde7a9 65%, #7dd3fc 100%)',
                        }}
                      />
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => handleTraceMarkerGps(selectedMarker)}
                  className="w-full min-h-[36px] rounded-lg bg-[#e8c678] hover:bg-[#f2d48f] text-[#0c1018] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Navigation className="h-3.5 w-3.5" />
                  <span>Traçar Rota GPS</span>
                </button>
              </div>
            )}
          </div>
        )}

        {activeApp === 'planejador' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9fa8b7]">
                Visitas &amp; Batismos ({sortedAppointments.length})
              </span>
              <button
                type="button"
                onClick={() => setShowRoutines((v) => !v)}
                className="text-[11px] font-medium text-[#7dd3fc] hover:text-white cursor-pointer"
              >
                {showRoutines ? 'Ocultar rotina' : 'Ver rotina fixa'}
              </button>
            </div>

            {sortedAppointments.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-[#141b26] p-4 text-center text-xs text-[#a8b0be]">
                Nenhuma visita marcada ainda. Converse com moradores na rua ou nas casas para agendar!
              </div>
            ) : (
              sortedAppointments.map((appt) => {
                const status = statusMeta(appt.effectiveStatus);
                const isGpsActive = activeGps?.appointmentId === appt.id;
                const isBaptism = appt.appointmentType === 'baptism';
                const canGps =
                  appt.source === 'npc_dialogue' &&
                  (isBaptism || appt.residenceId || appt.location) &&
                  appt.effectiveStatus !== 'concluido';
                const linkedHouse = appt.residenceId ? houseById.get(appt.residenceId) : null;
                const enderecoLabel = isBaptism
                  ? 'Capela da Vila Mariana · Pia Batismal'
                  : linkedHouse?.endereco || appt.residenceRef || 'Vila Mariana';

                return (
                  <div
                    key={appt.id}
                    className={`rounded-xl border p-3 transition-colors ${
                      isBaptism
                        ? 'border-[#fde68a]/65 bg-[#201c13]'
                        : isGpsActive
                          ? 'border-[#e8c678]/65 bg-[#1a2230]'
                          : 'border-white/10 bg-[#141b26]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {isBaptism && <Droplets className="h-3.5 w-3.5 text-[#fde68a] shrink-0" />}
                          <div className="text-xs font-bold text-white truncate">
                            {appt.personName}
                          </div>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#c8c2b6] tabular-nums">
                          <Clock className="h-3 w-3 text-[#e8c678] shrink-0" />
                          <span>
                            {appt.weekdayLabel} · {formatAppointmentTimeLabel(appt.period)}
                          </span>
                        </div>
                      </div>
                      <span className={`text-[10px] font-bold uppercase shrink-0 ${status.colorClass}`}>
                        {status.label}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#9fa8b7]">
                      <MapPin className="h-3 w-3 text-[#7dd3fc] shrink-0" />
                      <span className="truncate">{enderecoLabel}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[#dfd9cc]">
                      {appt.lessonOrCommitment}
                    </div>

                    {appt.source === 'npc_dialogue' && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {canGps && (
                          <button
                            type="button"
                            onClick={() => handleActivateGpsForAppointment(appt)}
                            className={`flex-1 min-h-[38px] px-2.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                              isGpsActive
                                ? 'bg-[#7dd3fc] text-[#0c1018]'
                                : 'bg-[#e8c678] text-[#0c1018] hover:bg-[#f2d48f]'
                            }`}
                          >
                            <Navigation className="h-3.5 w-3.5 shrink-0" />
                            <span>{isGpsActive ? 'Rota GPS Ativa' : 'Ativar Rota GPS'}</span>
                          </button>
                        )}

                        {appt.effectiveStatus !== 'concluido' && (
                          <button
                            type="button"
                            onClick={() =>
                              setRescheduleTargetId((prev) => (prev === appt.id ? null : appt.id))
                            }
                            aria-label={`Reagendar visita com ${appt.personName}`}
                            className="min-h-[38px] px-2.5 rounded-lg border border-white/14 bg-white/6 hover:bg-white/12 text-[11px] font-medium text-[#e5dfd3] flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>Reagendar</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleCancel(appt)}
                          aria-label={`Cancelar visita com ${appt.personName}`}
                          className="min-h-[38px] w-9 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-[#fda4af] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    {rescheduleTargetId === appt.id && (
                      <div className="mt-2 grid grid-cols-3 gap-1.5 border-t border-white/10 pt-2">
                        <button
                          type="button"
                          onClick={() => handleReschedule(appt.id, 0, 'tarde')}
                          className="min-h-[34px] rounded border border-white/14 bg-white/8 hover:bg-[#e8c678] hover:text-[#0c1018] text-[10px] font-semibold cursor-pointer"
                        >
                          Hoje · Tarde
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReschedule(appt.id, 1, 'manha')}
                          className="min-h-[34px] rounded border border-white/14 bg-white/8 hover:bg-[#e8c678] hover:text-[#0c1018] text-[10px] font-semibold cursor-pointer"
                        >
                          Amanhã · Manhã
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReschedule(appt.id, 1, 'tarde')}
                          className="min-h-[34px] rounded border border-white/14 bg-white/8 hover:bg-[#e8c678] hover:text-[#0c1018] text-[10px] font-semibold cursor-pointer"
                        >
                          Amanhã · Tarde
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeApp === 'pesquisadores' && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#141b26] p-1 border border-white/10">
              <button
                type="button"
                onClick={() => setPesquisadoresTab('ativos')}
                className={`min-h-[32px] rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  pesquisadoresTab === 'ativos'
                    ? 'bg-[#7dd3fc] text-[#0c1018]'
                    : 'text-[#c8c2b6] hover:text-white'
                }`}
              >
                Ativos ({activeContacts.length})
              </button>
              <button
                type="button"
                onClick={() => setPesquisadoresTab('batizados')}
                className={`min-h-[32px] rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  pesquisadoresTab === 'batizados'
                    ? 'bg-[#e8c678] text-[#0c1018]'
                    : 'text-[#c8c2b6] hover:text-white'
                }`}
              >
                Batizados ({rpgState.batizados.length})
              </button>
            </div>

            {pesquisadoresTab === 'ativos' ? (
              activeContacts.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-[#141b26] p-4 text-center text-xs text-[#a8b0be]">
                  Nenhum pesquisador ativo ainda. Aborde pessoas na rua e convide para a Lição 1!
                </div>
              ) : (
                activeContacts.map((contact) => {
                  const testemunho = Math.max(
                    0,
                    Math.min(100, Math.round(contact.npcProfile?.testemunhoCristo ?? 0))
                  );
                  const linkedHouse = contact.casaId ? houseById.get(contact.casaId) : null;
                  const houseAddress = linkedHouse?.endereco || contact.address;
                  const isGpsActive = Boolean(contact.casaId && activeGps?.houseId === contact.casaId);

                  return (
                    <div
                      key={contact.id}
                      className={`rounded-xl border p-3 ${
                        contact.baptismScheduled
                          ? 'border-[#fde68a]/55 bg-[#1e1b14]'
                          : 'border-white/10 bg-[#141b26]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {contact.name}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#7dd3fc]">
                            {contact.npcProfile?.archetypeLabel ?? contact.statusLabel}
                            {contact.necessidadeDescoberta
                              ? ` · ${contact.necessidadeDescoberta}`
                              : ''}
                          </div>
                        </div>
                        <span className="text-[10px] font-semibold text-[#e8c678] shrink-0">
                          {contact.statusLabel}
                        </span>
                      </div>

                      <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#c8c2b6]">
                        <MapPin className="h-3 w-3 text-[#e8c678] shrink-0" />
                        <span className="truncate">{houseAddress}</span>
                      </div>

                      {contact.notes && (
                        <p className="mt-1 text-[11px] leading-snug text-[#9fa8b7]">
                          {contact.notes}
                        </p>
                      )}

                      {/* Testemunho de Cristo visual progress bar (0% - 100%) */}
                      <div className="mt-2.5">
                        <div className="flex items-center justify-between text-[11px] mb-1">
                          <span className="flex items-center gap-1 text-[#dfd9cc]">
                            <Sparkles className="h-3 w-3 text-[#e8c678]" />
                            <span>Testemunho de Cristo</span>
                          </span>
                          <span className="font-bold tabular-nums text-[#e8c678]">
                            {testemunho}%
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={`Testemunho de Cristo de ${contact.name}`}
                          aria-valuenow={testemunho}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          className="h-2 w-full overflow-hidden rounded-full bg-white/10"
                        >
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${testemunho}%`,
                              background: 'linear-gradient(90deg, #e8c678 0%, #fde7a9 65%, #7dd3fc 100%)',
                            }}
                          />
                        </div>
                      </div>

                      {linkedHouse && (
                        <button
                          type="button"
                          onClick={() =>
                            handleActivateGpsForContact(contact.id, contact.name, linkedHouse.id)
                          }
                          className={`mt-2.5 w-full min-h-[36px] rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                            isGpsActive
                              ? 'bg-[#7dd3fc] text-[#0c1018]'
                              : 'border border-[#e8c678]/45 bg-[#e8c678]/14 text-[#f8e7ba] hover:bg-[#e8c678]/25'
                          }`}
                        >
                          <Navigation className="h-3.5 w-3.5" />
                          <span>{isGpsActive ? 'Rota GPS Ativa' : 'Ativar Rota GPS até a Casa'}</span>
                        </button>
                      )}
                    </div>
                  );
                })
              )
            ) : rpgState.batizados.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-[#141b26] p-4 text-center text-xs text-[#a8b0be]">
                Nenhum batismo realizado ainda. Ensine lições até alcançar 80% de Testemunho e convide para o batismo na Capela!
              </div>
            ) : (
              rpgState.batizados.map((b) => (
                <div
                  key={b.id}
                  className="rounded-xl border border-[#fde68a]/45 bg-[#1b1913] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Award className="h-4 w-4 text-[#fde68a] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">{b.name}</div>
                        <div className="text-[11px] text-[#c8c2b6] truncate">{b.address}</div>
                      </div>
                    </div>
                    <span className="shrink-0 rounded bg-[#fde68a]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#fde68a]">
                      {b.finalTestemunho}% Fé
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] text-[#d8d2c5]">{b.notes}</p>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Bottom Phone Home Indicator Bar */}
      <div className="shrink-0 bg-[#080b11] py-2 flex items-center justify-center border-t border-white/10">
        <button
          type="button"
          onClick={() => {
            setRescheduleTargetId(null);
            setActiveApp('home');
          }}
          aria-label="Voltar para a tela inicial do celular"
          className="h-1.5 w-24 rounded-full bg-white/30 hover:bg-white/55 transition-colors cursor-pointer"
        />
      </div>
    </aside>
  );
}
