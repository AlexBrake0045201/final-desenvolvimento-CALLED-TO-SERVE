import { useEffect, useRef, useState } from 'react';
import {
  Armchair,
  ArrowDown,
  ArrowUp,
  Bike,
  Church,
  DoorOpen,
  Eye,
  Hand,
  Home,
  MessageCircle,
  RotateCw,
  Search,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { InteractionKind, PrayerUiState } from '../game/engine';
import { CameraPerspective, SceneMode } from '../game/types';
import { MentalPrayerButton } from './MentalPrayerButton';

interface TouchControlsProps {
  nearBike: boolean;
  isRidingBike: boolean;
  isTransitioning: boolean;
  nearInteractable: InteractionKind;
  nearDoorIsHome?: boolean;
  sceneMode?: SceneMode;
  cameraMode: CameraPerspective;
  focusZoom: boolean;
  photoModeActive: boolean;
  paused: boolean;
  prayerUi: PrayerUiState;
  spiritLevel: number;
  onMove: (x: number, y: number) => void;
  onCameraDelta: (dx: number, dy: number) => void;
  onSprintChange: (active: boolean) => void;
  onBrakeChange: (active: boolean) => void;
  onBikeToggle: () => void;
  onInteract: () => void;
  onCycleCamera: () => void;
  onFocusZoomChange: (active: boolean) => void;
  onDroneVerticalChange: (v: number) => void;
  onMentalPrayer: () => void;
  onJump?: () => void;
  onSummonBikes?: () => void;
}

interface StickVisualState {
  active: boolean;
  originX: number;
  originY: number;
  knobX: number;
  knobY: number;
}

const STICK_MAX_RADIUS = 44;

export function TouchControls({
  nearBike,
  isRidingBike,
  isTransitioning,
  nearInteractable,
  nearDoorIsHome = false,
  sceneMode = 'outdoor',
  cameraMode,
  focusZoom,
  photoModeActive,
  paused,
  prayerUi,
  spiritLevel,
  onMove,
  onCameraDelta,
  onSprintChange,
  onBrakeChange,
  onBikeToggle,
  onInteract,
  onCycleCamera,
  onFocusZoomChange,
  onDroneVerticalChange,
  onMentalPrayer,
  onJump,
  onSummonBikes,
}: TouchControlsProps) {
  const leftZoneRef = useRef<HTMLDivElement | null>(null);
  const joystickPointerIdRef = useRef<number | null>(null);
  const joystickOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const cameraPointerIdRef = useRef<number | null>(null);
  const cameraLastRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const [stickVisual, setStickVisual] = useState<StickVisualState>({
    active: false,
    originX: 0,
    originY: 0,
    knobX: 0,
    knobY: 0,
  });
  const zoomPointerIdRef = useRef<number | null>(null);
  const zoomLastRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [sprintHeld, setSprintHeld] = useState(false);
  const [brakeHeld, setBrakeHeld] = useState(false);
  const [zoomHeld, setZoomHeld] = useState(false);
  const [isPortrait, setIsPortrait] = useState(false);
  const [portraitDismissed, setPortraitDismissed] = useState(false);

  // Detect portrait orientation for discreet landscape recommendation
  useEffect(() => {
    const checkOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth * 1.05);
    };
    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
    };
  }, []);

  // Reset active touch states if modal/pause opens
  useEffect(() => {
    if (!paused) return;
    joystickPointerIdRef.current = null;
    cameraPointerIdRef.current = null;
    zoomPointerIdRef.current = null;
    setStickVisual({ active: false, originX: 0, originY: 0, knobX: 0, knobY: 0 });
    setSprintHeld(false);
    setBrakeHeld(false);
    setZoomHeld(false);
    onMove(0, 0);
    onSprintChange(false);
    onBrakeChange(false);
    onFocusZoomChange(false);
    onDroneVerticalChange(0);
  }, [paused, onMove, onSprintChange, onBrakeChange, onFocusZoomChange, onDroneVerticalChange]);

  // Ensure zeroed outputs on unmount
  useEffect(() => {
    return () => {
      onMove(0, 0);
      onSprintChange(false);
      onBrakeChange(false);
      onFocusZoomChange(false);
      onDroneVerticalChange(0);
    };
  }, [onMove, onSprintChange, onBrakeChange, onFocusZoomChange, onDroneVerticalChange]);

  const handleJoystickPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (paused || isTransitioning) return;
    if (joystickPointerIdRef.current !== null) return;
    const zone = leftZoneRef.current;
    if (!zone) return;

    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors
    }

    const rect = zone.getBoundingClientRect();
    const ox = e.clientX - rect.left;
    const oy = e.clientY - rect.top;

    joystickPointerIdRef.current = e.pointerId;
    joystickOriginRef.current = { x: e.clientX, y: e.clientY };
    setStickVisual({
      active: true,
      originX: ox,
      originY: oy,
      knobX: 0,
      knobY: 0,
    });
    onMove(0, 0);
  };

  const handleJoystickPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joystickPointerIdRef.current !== e.pointerId) return;
    e.preventDefault();

    const rawDx = e.clientX - joystickOriginRef.current.x;
    const rawDy = e.clientY - joystickOriginRef.current.y;
    const dist = Math.hypot(rawDx, rawDy);
    const clampedDist = Math.min(dist, STICK_MAX_RADIUS);
    const scale = dist > 0.001 ? clampedDist / dist : 0;
    const kx = rawDx * scale;
    const ky = rawDy * scale;

    setStickVisual((prev) =>
      prev.active ? { ...prev, knobX: kx, knobY: ky } : prev
    );

    // +X = strafe right, +Y = forward (dragging up is negative screen Y)
    onMove(kx / STICK_MAX_RADIUS, -ky / STICK_MAX_RADIUS);
  };

  const releaseJoystick = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joystickPointerIdRef.current !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    joystickPointerIdRef.current = null;
    setStickVisual({ active: false, originX: 0, originY: 0, knobX: 0, knobY: 0 });
    onMove(0, 0);
  };

  const handleCameraPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (paused) return;
    if (cameraPointerIdRef.current !== null) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors
    }
    cameraPointerIdRef.current = e.pointerId;
    cameraLastRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleCameraPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cameraPointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    const dx = e.clientX - cameraLastRef.current.x;
    const dy = e.clientY - cameraLastRef.current.y;
    cameraLastRef.current = { x: e.clientX, y: e.clientY };
    onCameraDelta(dx * 1.45, dy * 1.45);
  };

  const releaseCamera = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cameraPointerIdRef.current !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    cameraPointerIdRef.current = null;
  };

  const canToggleBike =
    sceneMode === 'outdoor' && (nearBike || isRidingBike) && !isTransitioning && !photoModeActive;
  const interactHighlight = nearInteractable !== null && !photoModeActive;
  const interactLabel =
    nearInteractable === 'bike'
      ? 'Montar'
      : nearInteractable === 'pedestrian'
        ? 'Falar'
        : nearInteractable === 'chapel'
          ? 'Capela'
          : nearInteractable === 'chair'
            ? 'Sentar'
            : nearInteractable === 'house'
              ? nearDoorIsHome
                ? 'Casa'
                : 'Entrar'
              : nearInteractable === 'companion'
                ? 'Santos'
                : 'Interagir';

  const renderInteractIcon = () => {
    if (nearInteractable === 'bike') return <Bike className="w-6 h-6" />;
    if (nearInteractable === 'pedestrian') return <MessageCircle className="w-6 h-6" />;
    if (nearInteractable === 'chapel') return <Church className="w-6 h-6" />;
    if (nearInteractable === 'chair') return <Armchair className="w-6 h-6" />;
    if (nearInteractable === 'house') {
      return nearDoorIsHome ? <Home className="w-6 h-6" /> : <DoorOpen className="w-6 h-6" />;
    }
    if (nearInteractable === 'companion') return <MessageCircle className="w-6 h-6" />;
    return <Hand className="w-6 h-6" />;
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-15 select-none touch-none">
      {/* Discreet Portrait-to-Landscape Orientation Tip positioned cleanly below HUD bar */}
      {isPortrait && !portraitDismissed && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute top-28 right-3 z-30 flex items-center gap-2 rounded-lg border border-[#e8c678]/35 bg-[#12161d]/92 px-3 py-1.5 text-[11px] text-[#f4efe4] shadow-lg max-w-[calc(100vw-8.5rem)]"
        >
          <RotateCw className="w-3.5 h-3.5 text-[#e8c678] shrink-0" />
          <span className="truncate">Gire para horizontal para melhor visão</span>
          <button
            type="button"
            onClick={() => setPortraitDismissed(true)}
            aria-label="Fechar aviso de orientação"
            className="p-0.5 text-[#b6b0a4] hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Left-Half Virtual Analog Joystick Zone */}
      <div
        ref={leftZoneRef}
        onPointerDown={handleJoystickPointerDown}
        onPointerMove={handleJoystickPointerMove}
        onPointerUp={releaseJoystick}
        onPointerCancel={releaseJoystick}
        className="pointer-events-auto absolute left-0 bottom-0 w-1/2 h-[72%] touch-none"
        aria-label="Direcional virtual"
      >
        {/* Resting translucent guide ring when idle */}
        {!stickVisual.active && (
          <div className="pointer-events-none absolute bottom-6 left-6 h-24 w-24 rounded-full border border-[#e8c678]/35 bg-[#12161d]/38 flex items-center justify-center shadow-lg">
            <div className="h-9 w-9 rounded-full border border-[#f4efe4]/35 bg-[#e8c678]/28" />
          </div>
        )}

        {/* Active floating GTA-style analog ring + thumb nub */}
        {stickVisual.active && (
          <div
            className="pointer-events-none absolute h-24 w-24 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#e8c678]/55 bg-[#12161d]/40 backdrop-blur-[2px]"
            style={{ left: stickVisual.originX, top: stickVisual.originY }}
          >
            <div
              className="absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#f4efe4]/65 bg-[#e8c678]/75 shadow-md"
              style={{
                transform: `translate(calc(-50% + ${stickVisual.knobX}px), calc(-50% + ${stickVisual.knobY}px))`,
              }}
            />
          </div>
        )}
      </div>

      {/* Right-Half Camera Drag Zone */}
      <div
        onPointerDown={handleCameraPointerDown}
        onPointerMove={handleCameraPointerMove}
        onPointerUp={releaseCamera}
        onPointerCancel={releaseCamera}
        className="pointer-events-auto absolute right-0 top-14 bottom-0 w-1/2 touch-none"
        aria-label="Área de controle de câmera"
      />

      {/* Bottom-Right Ergonomic Action Thumb Cluster */}
      {photoModeActive ? (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute right-5 bottom-24 z-20 flex flex-col items-center gap-3 touch-none"
        >
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              onDroneVerticalChange(1);
            }}
            onPointerUp={() => onDroneVerticalChange(0)}
            onPointerCancel={() => onDroneVerticalChange(0)}
            onPointerLeave={() => onDroneVerticalChange(0)}
            aria-label="Subir câmera drone"
            className="flex h-13 w-13 items-center justify-center rounded-full border border-white/20 bg-[#12161d]/75 text-[#f4efe4] active:scale-95 active:border-[#e8c678] shadow-lg"
          >
            <ArrowUp className="w-5 h-5" />
          </button>
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              onDroneVerticalChange(-1);
            }}
            onPointerUp={() => onDroneVerticalChange(0)}
            onPointerCancel={() => onDroneVerticalChange(0)}
            onPointerLeave={() => onDroneVerticalChange(0)}
            aria-label="Descer câmera drone"
            className="flex h-13 w-13 items-center justify-center rounded-full border border-white/20 bg-[#12161d]/75 text-[#f4efe4] active:scale-95 active:border-[#e8c678] shadow-lg"
          >
            <ArrowDown className="w-5 h-5" />
          </button>
        </div>
      ) : (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute right-4 bottom-4 z-20 flex items-end gap-2.5 touch-none"
        >
          {/* Utility column: Call Bikes, Brake, Camera Perspective, Hold-to-Zoom Focus, and Jump/Hop */}
          <div className="flex flex-col items-center gap-2">
            {sceneMode === 'outdoor' && !isRidingBike && onSummonBikes && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onSummonBikes}
                aria-label="Chamar bicicletas"
                className="flex flex-col h-11 w-11 items-center justify-center rounded-full border border-[#e8c678]/55 bg-[#12161d]/82 text-[#e8c678] transition-transform active:scale-95 shadow-lg"
              >
                <Bike className="w-4 h-4" />
                <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide">
                  Bikes
                </span>
              </button>
            )}

            {isRidingBike && (
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setBrakeHeld(true);
                  onBrakeChange(true);
                }}
                onPointerUp={() => {
                  setBrakeHeld(false);
                  onBrakeChange(false);
                }}
                onPointerCancel={() => {
                  setBrakeHeld(false);
                  onBrakeChange(false);
                }}
                onPointerLeave={() => {
                  if (brakeHeld) {
                    setBrakeHeld(false);
                    onBrakeChange(false);
                  }
                }}
                aria-label="Frear bicicleta"
                className={`flex flex-col h-11 w-11 items-center justify-center rounded-full border transition-transform active:scale-95 shadow-lg ${
                  brakeHeld
                    ? 'border-[#e8c678] bg-[#e8c678]/30 text-white'
                    : 'border-white/22 bg-[#12161d]/76 text-[#f4efe4]'
                }`}
              >
                <Square className="w-3.5 h-3.5" />
                <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide">
                  Freio
                </span>
              </button>
            )}

            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onCycleCamera}
              aria-label="Alternar perspectiva da câmera"
              className="flex flex-col h-11 w-11 items-center justify-center rounded-full border border-white/22 bg-[#12161d]/76 text-[#f4efe4] transition-transform active:scale-95 shadow-lg"
            >
              <Eye className="w-4 h-4 text-[#e8c678]" />
              <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide">
                {cameraMode === 'firstPerson'
                  ? '1ª'
                  : cameraMode === 'wide'
                    ? 'Ampla'
                    : 'Ombro'}
              </span>
            </button>

            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore capture errors
                }
                zoomPointerIdRef.current = e.pointerId;
                zoomLastRef.current = { x: e.clientX, y: e.clientY };
                setZoomHeld(true);
                onFocusZoomChange(true);
              }}
              onPointerMove={(e) => {
                if (zoomPointerIdRef.current !== e.pointerId) return;
                e.stopPropagation();
                const dx = e.clientX - zoomLastRef.current.x;
                const dy = e.clientY - zoomLastRef.current.y;
                zoomLastRef.current = { x: e.clientX, y: e.clientY };
                onCameraDelta(dx * 1.15, dy * 1.15);
              }}
              onPointerUp={(e) => {
                if (zoomPointerIdRef.current === e.pointerId) {
                  try {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  } catch {
                    // Ignore release errors
                  }
                  zoomPointerIdRef.current = null;
                }
                setZoomHeld(false);
                onFocusZoomChange(false);
              }}
              onPointerCancel={() => {
                zoomPointerIdRef.current = null;
                setZoomHeld(false);
                onFocusZoomChange(false);
              }}
              aria-label="Segurar para focar zoom"
              className={`flex flex-col h-11 w-11 items-center justify-center rounded-full border transition-transform active:scale-95 shadow-lg ${
                zoomHeld || focusZoom
                  ? 'border-[#e8c678] bg-[#e8c678]/32 text-white'
                  : 'border-white/22 bg-[#12161d]/76 text-[#f4efe4]'
              }`}
            >
              <Search className={`w-4 h-4 ${zoomHeld || focusZoom ? 'text-[#f8e4ab]' : 'text-[#e8c678]'}`} />
              <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide">
                Foco
              </span>
            </button>

            {onJump && (
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onJump();
                }}
                aria-label={isRidingBike ? 'Pular com a bicicleta' : 'Pular'}
                className="flex flex-col h-11 w-11 items-center justify-center rounded-full border border-white/24 bg-[#12161d]/80 text-[#f4efe4] transition-transform active:scale-95 active:border-[#e8c678] shadow-lg"
              >
                <ArrowUp className="w-4 h-4 text-[#e8c678]" />
                <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide">
                  Pular
                </span>
              </button>
            )}
          </div>

          {/* Secondary column: Large Mental Prayer button + Bicycle mount/dismount */}
          <div className="flex flex-col items-center gap-3">
            <MentalPrayerButton
              prayerUi={prayerUi}
              spiritLevel={spiritLevel}
              compact={false}
              showShortcutBadge={false}
              onTrigger={onMentalPrayer}
            />

            <button
              type="button"
              disabled={!canToggleBike}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onBikeToggle}
              aria-label={isRidingBike ? 'Descer da bicicleta' : 'Montar na bicicleta'}
              className={`flex flex-col h-14 w-14 items-center justify-center rounded-full border transition-transform active:scale-95 shadow-lg ${
                canToggleBike
                  ? 'border-[#e8c678]/80 bg-[#12161d]/84 text-[#e8c678]'
                  : 'border-white/12 bg-[#12161d]/45 text-white/35'
              }`}
            >
              <Bike className="w-5 h-5" />
              <span className="mt-0.5 text-[9px] font-semibold uppercase tracking-wide">
                {isRidingBike ? 'Descer' : 'Bike'}
              </span>
            </button>
          </div>

          {/* Primary column: Large Interact + Sprint / Pedal */}
          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onInteract}
              aria-label={`Interagir: ${interactLabel}`}
              className={`flex flex-col h-16 w-16 items-center justify-center rounded-full border transition-transform active:scale-95 shadow-lg ${
                interactHighlight
                  ? 'border-[#e8c678] bg-[#e8c678]/28 text-[#f9eed2]'
                  : 'border-white/26 bg-[#12161d]/78 text-[#f4efe4]'
              }`}
            >
              {renderInteractIcon()}
              <span className="mt-0.5 text-[9px] font-semibold uppercase tracking-wide">
                {interactLabel}
              </span>
            </button>

            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                setSprintHeld(true);
                onSprintChange(true);
              }}
              onPointerUp={() => {
                setSprintHeld(false);
                onSprintChange(false);
              }}
              onPointerCancel={() => {
                setSprintHeld(false);
                onSprintChange(false);
              }}
              onPointerLeave={() => {
                if (sprintHeld) {
                  setSprintHeld(false);
                  onSprintChange(false);
                }
              }}
              aria-label={isRidingBike ? 'Pedalar mais rápido' : 'Correr'}
              className={`flex flex-col h-16 w-16 items-center justify-center rounded-full border transition-transform active:scale-95 shadow-lg ${
                sprintHeld
                  ? 'border-[#e8c678] bg-[#e8c678]/35 text-white'
                  : 'border-white/26 bg-[#12161d]/78 text-[#f4efe4]'
              }`}
            >
              <Zap className={`w-5 h-5 ${sprintHeld ? 'text-[#e8c678]' : 'text-[#e8c678]/90'}`} />
              <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide">
                {isRidingBike ? 'Pedal' : 'Correr'}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
