import * as THREE from 'three';
import { ResourceTracker } from './core/ResourceTracker';
import { DetachedHouseSlot } from './externalMap';
import { DoorTarget, SpatialWorldGrid, WorldColliders } from './types';

export interface ChapelLandmarkHandle {
  group: THREE.Group;
  doorTarget: DoorTarget;
  dispose: () => void;
}

function getGridCell(
  grid: SpatialWorldGrid,
  x: number,
  z: number
): { blocked: number; preservedBlocked: number; curb: number; car: number; surface: number } {
  const col = Math.floor((x - grid.minX) / grid.cellSize);
  const row = Math.floor((z - grid.minZ) / grid.cellSize);
  if (col < 0 || col >= grid.cols || row < 0 || row >= grid.rows) {
    return { blocked: 1, preservedBlocked: 1, curb: 1, car: 1, surface: 0 };
  }
  const idx = row * grid.cols + col;
  return {
    blocked: grid.blocked[idx] ?? 0,
    preservedBlocked: grid.preservedBlocked?.[idx] ?? 0,
    curb: grid.curbGrid?.[idx] ?? 0,
    car: grid.carGrid?.[idx] ?? 0,
    surface: grid.surfaceGrid?.[idx] ?? 0,
  };
}

function stampBlockedBox(
  grid: SpatialWorldGrid | undefined,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  maxY: number
): void {
  if (!grid) return;
  const c0 = Math.max(0, Math.floor((minX - grid.minX) / grid.cellSize));
  const c1 = Math.min(grid.cols - 1, Math.floor((maxX - grid.minX) / grid.cellSize));
  const r0 = Math.max(0, Math.floor((minZ - grid.minZ) / grid.cellSize));
  const r1 = Math.min(grid.rows - 1, Math.floor((maxZ - grid.minZ) / grid.cellSize));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const idx = r * grid.cols + c;
      grid.blocked[idx] = 1;
      grid.maxHeight[idx] = Math.max(grid.maxHeight[idx], maxY);
    }
  }
}

function clearBlockedBox(
  grid: SpatialWorldGrid | undefined,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): void {
  if (!grid) return;
  const c0 = Math.max(0, Math.floor((minX - grid.minX) / grid.cellSize));
  const c1 = Math.min(grid.cols - 1, Math.floor((maxX - grid.minX) / grid.cellSize));
  const r0 = Math.max(0, Math.floor((minZ - grid.minZ) / grid.cellSize));
  const r1 = Math.min(grid.rows - 1, Math.floor((maxZ - grid.minZ) / grid.cellSize));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const idx = r * grid.cols + c;
      grid.blocked[idx] = 0;
    }
  }
}

function isFootprintClear(
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  colliders: WorldColliders,
  detachedHouseSlots: DetachedHouseSlot[]
): boolean {
  // Keep clear of Plot_3 curated Pilot House, School, Green Court & Central Plaza
  if (cx + halfW > -17.5 && cx - halfW < 8.5 && cz + halfD > 18.0 && cz - halfD < 46.0) {
    return false;
  }
  if (cx + halfW > -50.0 && cx - halfW < -3.0 && cz + halfD > -46.0 && cz - halfD < 15.5) {
    return false;
  }
  if (cx + halfW > 6.5 && cx - halfW < 47.0 && cz + halfD > -46.5 && cz - halfD < -4.5) {
    return false;
  }

  for (let i = 0; i < detachedHouseSlots.length; i++) {
    const s = detachedHouseSlots[i];
    if (
      Math.abs(cx - s.centerX) < halfW + s.width * 0.5 + 2.5 &&
      Math.abs(cz - s.centerZ) < halfD + s.depth * 0.5 + 2.5
    ) {
      return false;
    }
  }

  for (let i = 0; i < colliders.aabbs.length; i++) {
    const b = colliders.aabbs[i];
    if (
      cx + halfW > b.minX - 1.2 &&
      cx - halfW < b.maxX + 1.2 &&
      cz + halfD > b.minZ - 1.2 &&
      cz - halfD < b.maxZ + 1.2
    ) {
      return false;
    }
  }

  const grid = colliders.spatialGrid;
  if (!grid) return true;
  for (let dz = -halfD; dz <= halfD; dz += 1.2) {
    for (let dx = -halfW; dx <= halfW; dx += 1.2) {
      const cell = getGridCell(grid, cx + dx, cz + dz);
      if (cell.surface !== 5 || cell.blocked !== 0 || cell.preservedBlocked !== 0 || cell.curb !== 0 || cell.car !== 0) {
        return false;
      }
    }
  }
  return true;
}

function findChapelLocation(
  colliders: WorldColliders,
  detachedHouseSlots: DetachedHouseSlot[]
): { cx: number; cz: number; facingYaw: number } {
  // Prefer open lawn on Plot_3 east of Pilot House or north of Pilot House near central plaza
  const candidates: Array<{ cx: number; cz: number; facingYaw: number }> = [
    { cx: 22.0, cz: 10.0, facingYaw: Math.PI },
    { cx: 22.0, cz: 22.0, facingYaw: Math.PI },
    { cx: 28.0, cz: 16.0, facingYaw: -Math.PI * 0.5 },
    { cx: -2.0, cz: 7.0, facingYaw: Math.PI },
    { cx: 3.0, cz: 7.0, facingYaw: 0 },
    { cx: 34.0, cz: 26.0, facingYaw: Math.PI },
  ];

  for (const c of candidates) {
    if (isFootprintClear(c.cx, c.cz, 4.6, 5.8, colliders, detachedHouseSlots)) {
      return c;
    }
  }

  // Fallback spiral scan over Plot_3
  for (let radius = 4; radius <= 44; radius += 3) {
    for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 6) {
      const cx = Math.round(18 + Math.cos(angle) * radius);
      const cz = Math.round(14 + Math.sin(angle) * radius);
      if (isFootprintClear(cx, cz, 4.4, 5.4, colliders, detachedHouseSlots)) {
        return { cx, cz, facingYaw: Math.PI };
      }
    }
  }

  return { cx: 22.0, cz: 14.0, facingYaw: Math.PI };
}

export function buildNeighborhoodChapel(params: {
  colliders: WorldColliders;
  detachedHouseSlots: DetachedHouseSlot[];
  castShadows: boolean;
  resourceTracker: ResourceTracker;
  mobileLite: boolean;
}): ChapelLandmarkHandle {
  const { colliders, detachedHouseSlots, castShadows, resourceTracker, mobileLite } = params;
  const pos = findChapelLocation(colliders, detachedHouseSlots);
  const groundY = colliders.groundHeightAt(pos.cx, pos.cz);

  const root = new THREE.Group();
  root.name = 'capela-vila-mariana';
  root.position.set(pos.cx, groundY, pos.cz);
  root.rotation.y = pos.facingYaw;

  const disposables: Array<() => void> = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(() => g.dispose());
    return g;
  };
  const makeMat = (opts: { color: number; roughness?: number; emissive?: number; emissiveIntensity?: number }) => {
    const m = mobileLite
      ? new THREE.MeshLambertMaterial({
          color: opts.color,
          emissive: opts.emissive ?? 0x000000,
          emissiveIntensity: opts.emissiveIntensity ?? 0,
        })
      : new THREE.MeshStandardMaterial({
          color: opts.color,
          roughness: opts.roughness ?? 0.78,
          metalness: 0.05,
          emissive: opts.emissive ?? 0x000000,
          emissiveIntensity: opts.emissiveIntensity ?? 0,
        });
    disposables.push(() => m.dispose());
    return m;
  };

  const brickCreamMat = makeMat({ color: 0xe6dccb, roughness: 0.85 });
  const trimStoneMat = makeMat({ color: 0xd4cbbd, roughness: 0.75 });
  const roofSlateMat = makeMat({ color: 0x3b444f, roughness: 0.68 });
  const steepleWhiteMat = makeMat({ color: 0xf4f1ea, roughness: 0.55 });
  const woodDoorMat = makeMat({ color: 0x6b4228, roughness: 0.65 });
  const windowGlassMat = makeMat({
    color: 0xb7d4e8,
    roughness: 0.2,
    emissive: 0xffd591,
    emissiveIntensity: 0.25,
  });
  const goldAccentMat = makeMat({
    color: 0xe6b655,
    roughness: 0.35,
    emissive: 0xd4962a,
    emissiveIntensity: 0.45,
  });
  const stoneWalkMat = makeMat({ color: 0xbdb3a2, roughness: 0.9 });

  // Stone courtyard apron leading up to front doors (+Z local)
  const apron = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(8.6, 0.06, 12.2)), stoneWalkMat);
  apron.position.set(0, 0.03, 1.1);
  apron.receiveShadow = !mobileLite;
  root.add(apron);

  // Main chapel hall
  const hallW = 7.4;
  const hallH = 4.2;
  const hallD = 8.4;
  const hall = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(hallW, hallH, hallD)), brickCreamMat);
  hall.position.set(0, hallH * 0.5 + 0.06, -0.6);
  hall.castShadow = castShadows;
  hall.receiveShadow = !mobileLite;
  root.add(hall);

  // Base stone plinth
  const plinth = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(hallW + 0.24, 0.42, hallD + 0.24)), trimStoneMat);
  plinth.position.set(0, 0.24, -0.6);
  root.add(plinth);

  // Pitched roof (two simple angled slabs meeting at ridge)
  const roofSlabGeo = trackGeo(new THREE.BoxGeometry(4.4, 0.22, hallD + 0.6));
  const leftRoof = new THREE.Mesh(roofSlabGeo, roofSlateMat);
  leftRoof.position.set(-1.95, hallH + 0.95, -0.6);
  leftRoof.rotation.z = 0.48;
  leftRoof.castShadow = castShadows;
  root.add(leftRoof);

  const rightRoof = new THREE.Mesh(roofSlabGeo, roofSlateMat);
  rightRoof.position.set(1.95, hallH + 0.95, -0.6);
  rightRoof.rotation.z = -0.48;
  rightRoof.castShadow = castShadows;
  root.add(rightRoof);

  // Entry portico (+Z front)
  const portico = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.4, 3.6, 1.6)), trimStoneMat);
  portico.position.set(0, 1.86, 4.1);
  portico.castShadow = castShadows;
  root.add(portico);

  // Wooden double entrance door
  const doorFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.92, 2.45, 0.18)), trimStoneMat);
  doorFrame.position.set(0, 1.28, 4.86);
  root.add(doorFrame);

  const doorPanel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.62, 2.28, 0.22)), woodDoorMat);
  doorPanel.position.set(0, 1.2, 4.89);
  root.add(doorPanel);

  // Gold plaque above chapel door
  const plaque = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.35, 0.42, 0.14)), goldAccentMat);
  plaque.position.set(0, 2.95, 4.92);
  root.add(plaque);

  // Tall side arched/rectangular chapel windows
  const winGeo = trackGeo(new THREE.BoxGeometry(0.14, 2.2, 0.9));
  for (const sx of [-3.74, 3.74]) {
    for (const wz of [-2.8, -0.6, 1.6]) {
      const win = new THREE.Mesh(winGeo, windowGlassMat);
      win.position.set(sx, 2.25, wz);
      root.add(win);
    }
  }

  // Iconic white steeple spire rising from portico roof
  const towerBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.7, 2.6, 1.7)), steepleWhiteMat);
  towerBase.position.set(0, 4.9, 3.85);
  towerBase.castShadow = castShadows;
  root.add(towerBase);

  const spireCone = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(1.05, 4.4, 4)), steepleWhiteMat);
  spireCone.position.set(0, 8.4, 3.85);
  spireCone.rotation.y = Math.PI * 0.25;
  spireCone.castShadow = castShadows;
  root.add(spireCone);

  const spireFinial = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.16, 8, 8)), goldAccentMat);
  spireFinial.position.set(0, 10.65, 3.85);
  root.add(spireFinial);

  // Glowing golden welcome pad in front of chapel door
  const welcomeRing = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(0.72, 0.96, 28)),
    goldAccentMat
  );
  welcomeRing.rotation.x = -Math.PI / 2;
  welcomeRing.position.set(0, 0.08, 6.1);
  root.add(welcomeRing);

  // Compute world-space door center & facing direction
  const sinY = Math.sin(pos.facingYaw);
  const cosY = Math.cos(pos.facingYaw);
  const doorLocalZ = 5.45;
  const doorWorldX = pos.cx + sinY * doorLocalZ;
  const doorWorldZ = pos.cz + cosY * doorLocalZ;

  // Stamp building collider cleanly into AABB list & spatialGrid (keeping front apron walkable)
  const minX = pos.cx - 4.1;
  const maxX = pos.cx + 4.1;
  const minZ = pos.cz - 4.8;
  const maxZ = pos.cz + 4.6;
  stampBlockedBox(colliders.spatialGrid, minX, maxX, minZ, maxZ, groundY + 10.5);
  clearBlockedBox(colliders.spatialGrid, doorWorldX - 1.8, doorWorldX + 1.8, doorWorldZ - 0.6, doorWorldZ + 2.4);

  colliders.aabbs.push({
    id: 'chapel_vila_mariana_building',
    minX,
    maxX,
    minZ,
    maxZ,
    maxY: groundY + 10.5,
    kind: 'building',
  });

  resourceTracker.trackObject(root);

  const doorTarget: DoorTarget = {
    id: 'chapel_vila_mariana',
    address: 'Capela da Vila Mariana · Pia Batismal',
    x: doorWorldX,
    y: groundY,
    z: doorWorldZ,
    radius: 3.1,
    isChapel: true,
    facingYaw: pos.facingYaw,
  };

  return {
    group: root,
    doorTarget,
    dispose: () => {
      root.removeFromParent();
      for (const d of disposables) d();
    },
  };
}
