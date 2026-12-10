import { isPointBlocked } from './physics';
import { DoorTarget, WorldColliders } from './types';

export interface InteractiveHouse {
  id: string;
  endereco: string;
  /** Walkable ground threshold in front of the door (for GPS & door ring) */
  x: number;
  y: number;
  z: number;
  /** Exact 3D door center coordinates */
  doorX: number;
  doorY: number;
  doorZ: number;
  facingYaw: number;
  ocupada: boolean;
  residentNpcId: string | null;
  residentName: string | null;
}

export interface ActiveGpsTarget {
  appointmentId: string | null;
  houseId: string;
  personName: string;
  endereco: string;
  x: number;
  y: number;
  z: number;
  doorX: number;
  doorY: number;
  doorZ: number;
  isAuto: boolean;
}

interface StoredOccupancy {
  houseId: string;
  residentNpcId: string | null;
  residentName: string | null;
}

const HOUSE_POOL_STORAGE_KEY = 'cts_interactive_house_pool_v1';
const TARGET_POOL_SIZE = 15;

let poolCache: InteractiveHouse[] = [];
let activeGpsTarget: ActiveGpsTarget | null = null;
const dismissedAutoAppointments = new Set<string>();
const listeners = new Set<() => void>();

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

function loadStoredOccupancy(): Map<string, StoredOccupancy> {
  const map = new Map<string, StoredOccupancy>();
  const storage = getSafeStorage();
  if (!storage) return map;
  try {
    const raw = storage.getItem(HOUSE_POOL_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return map;
    for (const item of parsed) {
      if (item && typeof item.houseId === 'string') {
        map.set(item.houseId, {
          houseId: item.houseId,
          residentNpcId: typeof item.residentNpcId === 'string' ? item.residentNpcId : null,
          residentName: typeof item.residentName === 'string' ? item.residentName : null,
        });
      }
    }
  } catch {
    // Ignore malformed storage
  }
  return map;
}

function saveOccupancy(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const occupied: StoredOccupancy[] = poolCache
      .filter((h) => h.ocupada)
      .map((h) => ({
        houseId: h.id,
        residentNpcId: h.residentNpcId,
        residentName: h.residentName,
      }));
    storage.setItem(HOUSE_POOL_STORAGE_KEY, JSON.stringify(occupied));
  } catch {
    // Ignore quota errors
  }
}

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

function computeWalkableThreshold(
  door: DoorTarget,
  world: WorldColliders
): { x: number; y: number; z: number } {
  const yaw = door.facingYaw ?? 0;
  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);

  // March outward from the door along local +Z until clear of the porch collider
  for (let d = 1.35; d <= 3.8; d += 0.25) {
    const cx = door.x + fwdX * d;
    const cz = door.z + fwdZ * d;
    if (!isPointBlocked(cx, cz, 0.36, world)) {
      return {
        x: cx,
        y: world.groundHeightAt(cx, cz),
        z: cz,
      };
    }
  }

  // Fallback radial probes around the front threshold
  const fallbackD = 2.0;
  const fx = door.x + fwdX * fallbackD;
  const fz = door.z + fwdZ * fallbackD;
  return {
    x: fx,
    y: world.groundHeightAt(fx, fz),
    z: fz,
  };
}

/**
 * Registers 10–15 existing neighborhood houses from loaded DoorTargets,
 * calculating walkable porch thresholds and restoring saved occupancy.
 */
export function initHousePool(
  doors: DoorTarget[],
  world: WorldColliders
): InteractiveHouse[] {
  const nonHomeDoors = doors.filter((d) => !d.isMissionaryHome && !d.isChapel);
  const stored = loadStoredOccupancy();

  // Sort by proximity to neighborhood center (4, 22) so all 10–15 houses are central & varied
  const sorted = [...nonHomeDoors].sort((a, b) => {
    const distA = Math.hypot(a.x - 4, a.z - 22);
    const distB = Math.hypot(b.x - 4, b.z - 22);
    return distA - distB;
  });

  // Always include any house already occupied in storage even if outside top 15
  const selectedDoors: DoorTarget[] = [];
  const selectedIds = new Set<string>();

  for (const d of sorted) {
    if (stored.has(d.id)) {
      selectedDoors.push(d);
      selectedIds.add(d.id);
    }
  }
  for (const d of sorted) {
    if (selectedDoors.length >= TARGET_POOL_SIZE) break;
    if (!selectedIds.has(d.id)) {
      selectedDoors.push(d);
      selectedIds.add(d.id);
    }
  }

  poolCache = selectedDoors.map((door) => {
    const threshold = computeWalkableThreshold(door, world);
    const saved = stored.get(door.id);
    return {
      id: door.id,
      endereco: door.address,
      x: threshold.x,
      y: threshold.y,
      z: threshold.z,
      doorX: door.x,
      doorY: door.y,
      doorZ: door.z,
      facingYaw: door.facingYaw ?? 0,
      ocupada: Boolean(saved),
      residentNpcId: saved?.residentNpcId ?? null,
      residentName: saved?.residentName ?? null,
    };
  });

  notifyListeners();
  return getHousePool();
}

export function getHousePool(): InteractiveHouse[] {
  return poolCache.map((h) => ({ ...h }));
}

export function getHouseById(houseId: string | null | undefined): InteractiveHouse | null {
  if (!houseId) return null;
  const found = poolCache.find((h) => h.id === houseId);
  return found ? { ...found } : null;
}

export function getHouseByNpcId(npcId: string | null | undefined): InteractiveHouse | null {
  if (!npcId) return null;
  const found = poolCache.find((h) => h.ocupada && h.residentNpcId === npcId);
  return found ? { ...found } : null;
}

export function adoptFreeHouseForNpc(
  npcId: string,
  npcName: string
): InteractiveHouse | null {
  const existing = poolCache.find((h) => h.ocupada && h.residentNpcId === npcId);
  if (existing) {
    existing.residentName = npcName;
    saveOccupancy();
    notifyListeners();
    return { ...existing };
  }

  const freeHouses = poolCache.filter((h) => !h.ocupada);
  if (freeHouses.length === 0) return null;

  const chosen = freeHouses[Math.floor(Math.random() * freeHouses.length)];
  chosen.ocupada = true;
  chosen.residentNpcId = npcId;
  chosen.residentName = npcName;
  saveOccupancy();
  notifyListeners();
  return { ...chosen };
}

export function occupyHouseById(
  houseId: string,
  npcId: string,
  npcName: string
): InteractiveHouse | null {
  const house = poolCache.find((h) => h.id === houseId);
  if (!house) return null;
  house.ocupada = true;
  house.residentNpcId = npcId;
  house.residentName = npcName;
  saveOccupancy();
  notifyListeners();
  return { ...house };
}

export function releaseHouse(houseId: string): void {
  const house = poolCache.find((h) => h.id === houseId);
  if (!house) return;
  house.ocupada = false;
  house.residentNpcId = null;
  house.residentName = null;
  if (activeGpsTarget?.houseId === houseId) {
    activeGpsTarget = null;
  }
  saveOccupancy();
  notifyListeners();
}

export function releaseHouseByNpcId(npcId: string): void {
  let changed = false;
  for (const h of poolCache) {
    if (h.residentNpcId === npcId) {
      h.ocupada = false;
      h.residentNpcId = null;
      h.residentName = null;
      changed = true;
      if (activeGpsTarget?.houseId === h.id) {
        activeGpsTarget = null;
      }
    }
  }
  if (changed) {
    saveOccupancy();
    notifyListeners();
  }
}

export function getActiveGpsTarget(): ActiveGpsTarget | null {
  return activeGpsTarget ? { ...activeGpsTarget } : null;
}

export function setActiveGpsTarget(target: ActiveGpsTarget | null): void {
  if (target && target.appointmentId && !target.isAuto) {
    dismissedAutoAppointments.delete(target.appointmentId);
  }
  activeGpsTarget = target ? { ...target } : null;
  notifyListeners();
}

export function clearActiveGpsTarget(userDismissed = false): void {
  if (userDismissed && activeGpsTarget?.appointmentId) {
    dismissedAutoAppointments.add(activeGpsTarget.appointmentId);
  }
  if (activeGpsTarget === null) return;
  activeGpsTarget = null;
  notifyListeners();
}

export function isAutoGpsDismissed(appointmentId: string): boolean {
  return dismissedAutoAppointments.has(appointmentId);
}

export function subscribeHousePool(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetHousePoolState(): void {
  for (const h of poolCache) {
    h.ocupada = false;
    h.residentNpcId = null;
    h.residentName = null;
  }
  activeGpsTarget = null;
  dismissedAutoAppointments.clear();
  saveOccupancy();
  notifyListeners();
}
