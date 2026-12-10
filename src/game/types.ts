export interface AABBCollider {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  kind: 'building' | 'wall' | 'prop';
  color?: string;
}

export interface CircleCollider {
  id: string;
  x: number;
  z: number;
  radius: number;
  maxY: number;
  kind: 'tree' | 'pole';
}

export interface RoadRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface SidewalkRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  kind?: 'sidewalk' | 'plaza';
}

export interface TreePoint {
  x: number;
  z: number;
  radius: number;
}

export interface SpatialWorldGrid {
  minX: number;
  minZ: number;
  cellSize: number;
  cols: number;
  rows: number;
  groundY: Float32Array;
  blocked: Uint8Array;
  maxHeight: Float32Array;
  radarCanvas?: HTMLCanvasElement;
  curbGrid?: Uint8Array;
  carGrid?: Uint8Array;
  surfaceGrid?: Uint8Array;
  preservedBlocked?: Uint8Array;
  preservedMaxHeight?: Float32Array;
  obstacleTopY?: Float32Array;
}

export interface WorldColliders {
  aabbs: AABBCollider[];
  circles: CircleCollider[];
  roads: RoadRect[];
  sidewalks: SidewalkRect[];
  trees: TreePoint[];
  roadMarkings?: RoadRect[];
  poles?: Array<{ x: number; z: number }>;
  spatialGrid?: SpatialWorldGrid;
  worldBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  groundHeightAt: (x: number, z: number) => number;
}

export type LocomotionState = 'idle' | 'walk' | 'run';

export type DayPhaseId = 'manha' | 'tarde' | 'entardecer' | 'noite';

export interface DayClockSnapshot {
  hours: number;
  formattedTime: string;
  phase: DayPhaseId;
  phaseLabel: string;
  nightFactor: number;
  speedMultiplier: number;
  dateISO: string;
  weekdayLabel: string;
}

export type SceneMode = 'outdoor' | 'house_interior' | 'baptism_room';

export interface MissionMapMarker {
  id: string;
  label: string;
  residenceRef: string;
  x: number;
  z: number;
  kind: 'pending_visit' | 'scheduled_visit' | 'baptism_visit' | 'home' | 'chapel' | 'contacted';
  npcId?: string | null;
  residenceId?: string | null;
}

export interface MinimapSnapshot {
  playerX: number;
  playerZ: number;
  playerYaw: number;
  companionX: number;
  companionZ: number;
  companionYaw: number;
  cameraYaw: number;
  speed: number;
  isRunning: boolean;
  bikeX?: number;
  bikeZ?: number;
  bikeYaw?: number;
  isRidingBike?: boolean;
  dayClock?: DayClockSnapshot;
  missionMarkers?: readonly MissionMapMarker[];
  gpsRoute?: ReadonlyArray<{ x: number; z: number }>;
  gpsIsBaptism?: boolean;
}

export interface DoorTarget {
  id: string;
  address: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  isMissionaryHome?: boolean;
  isChapel?: boolean;
  facingYaw?: number;
}

export type CameraPerspective = 'ots' | 'wide' | 'firstPerson';
