import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ResourceTracker } from './core/ResourceTracker';
import { DetachedHouseSlot } from './externalMap';
import { getSoilPbr } from './materials/pbrCache';
import { SpatialWorldGrid, WorldColliders } from './types';
import {
  acquireSharedVegetationAssets,
  createInstancedLayer,
  mulberry32,
  TreeSpeciesId,
} from './vegetation';

export interface UrbanEnhancementsHandle {
  group: THREE.Group;
  groveTreeCount: number;
  shrubCount: number;
  tuftCount: number;
  benchCount: number;
  lampCount: number;
  lampPositions: Array<{ x: number; y: number; z: number }>;
  lampGlowMat: THREE.MeshStandardMaterial;
  update: (elapsedTime: number) => void;
  dispose: () => void;
}

const COURT_MIN_X = -46.0;
const COURT_MAX_X = -18.0;
const COURT_MIN_Z = -6.0;
const COURT_MAX_Z = 10.0;
const COURT_CENTER_Z = 2.0;
const COURT_FLOOR_Y = 0.421;
const COURT_FENCE_H = 2.85;
// Walk-in gate on East fence facing plaza path, clear of East futsal goal (Z: 0.5..3.5)
const COURT_GATE_MIN_Z = 6.2;
const COURT_GATE_MAX_Z = 8.6;

function bleedAlphaRgb(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number
): void {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 20) {
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = 0;
    } else if (d[i + 3] < 215) {
      d[i + 3] = Math.min(255, Math.round(d[i + 3] * 1.3));
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Procedural seamless diamond galvanized chain-link wire mesh texture.
 */
function createChainLinkTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cells = 6;
  const step = size / cells;

  // Two diagonal wire sets with metallic highlight + shadow rim for crisp sunlight glints
  ctx.lineCap = 'square';
  for (let pass = 0; pass < 2; pass++) {
    ctx.strokeStyle = pass === 0 ? 'rgba(130, 140, 152, 0.95)' : 'rgba(222, 230, 238, 0.98)';
    ctx.lineWidth = pass === 0 ? 4.4 : 2.3;
    const offset = pass === 0 ? 1.1 : -0.6;

    for (let k = -cells; k <= cells * 2; k++) {
      const start = k * step;
      ctx.beginPath();
      ctx.moveTo(start + offset, 0);
      ctx.lineTo(start + size + offset, size);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(start + size + offset, 0);
      ctx.lineTo(start + offset, size);
      ctx.stroke();
    }
  }

  bleedAlphaRgb(ctx, size, size, 178, 186, 196);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(maxAniso || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural square-grid white nylon goal net texture.
 */
function createGoalNetTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const step = size / 8;
  ctx.strokeStyle = 'rgba(242, 246, 250, 0.96)';
  ctx.lineWidth = 2.6;
  for (let i = 0; i <= 8; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  bleedAlphaRgb(ctx, size, size, 238, 242, 246);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(maxAniso || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural Brazilian interlocking concrete stone paver textures for the Plot_3 plaza walkways.
 */
function createPlazaStoneTextures(maxAniso: number): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
} {
  const size = 256;
  const rand = mulberry32(84512);
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const ctx = colCanvas.getContext('2d')!;

  // Mortar bed
  ctx.fillStyle = '#7e766b';
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 4;
  const rowH = size / rows;
  const colW = size / cols;
  const heightField = new Float32Array(size * size);
  heightField.fill(0.18);

  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x0 = c * colW + stagger + 2;
      const y0 = r * rowH + 2;
      const bw = colW - 4;
      const bh = rowH - 4;

      const warmShift = (rand() - 0.5) * 18;
      const baseR = Math.round(192 + warmShift);
      const baseG = Math.round(182 + warmShift * 0.85);
      const baseB = Math.round(166 + warmShift * 0.65);
      ctx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
      ctx.fillRect(x0, y0, bw, bh);

      // Subtle stone grain
      for (let g = 0; g < 14; g++) {
        const gx = x0 + rand() * bw;
        const gy = y0 + rand() * bh;
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,250,242,0.14)' : 'rgba(65,58,50,0.12)';
        ctx.fillRect(gx, gy, 2 + rand() * 4, 1.5 + rand() * 3);
      }

      const stoneElev = 0.62 + rand() * 0.22;
      const px0 = Math.max(0, Math.floor(x0));
      const px1 = Math.min(size - 1, Math.floor(x0 + bw));
      const py0 = Math.max(0, Math.floor(y0));
      const py1 = Math.min(size - 1, Math.floor(y0 + bh));
      for (let py = py0; py <= py1; py++) {
        for (let px = px0; px <= px1; px++) {
          heightField[py * size + px] = stoneElev;
        }
      }
    }
  }

  const nrmCanvas = document.createElement('canvas');
  nrmCanvas.width = size;
  nrmCanvas.height = size;
  const nrmCtx = nrmCanvas.getContext('2d')!;
  const nrmImg = nrmCtx.createImageData(size, size);
  const nd = nrmImg.data;
  const strength = 2.4;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength;
      const len = Math.hypot(-dx, -dy, 1) || 1;
      const idx = (y * size + x) * 4;
      nd[idx] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
      nd[idx + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
      nd[idx + 2] = Math.round(((1 / len) * 0.5 + 0.5) * 255);
      nd[idx + 3] = 255;
    }
  }
  nrmCtx.putImageData(nrmImg, 0, 0);

  const map = new THREE.CanvasTexture(colCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = Math.min(maxAniso || 1, 8);
  map.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(nrmCanvas);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = Math.min(maxAniso || 1, 4);
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

function getGridCell(
  grid: SpatialWorldGrid,
  wx: number,
  wz: number
): { blocked: number; curb: number; car: number; surface: number; preservedBlocked: number; maxHeight: number; groundY: number } {
  const gx = Math.floor((wx - grid.minX) / grid.cellSize);
  const gz = Math.floor((wz - grid.minZ) / grid.cellSize);
  if (gx < 0 || gx >= grid.cols || gz < 0 || gz >= grid.rows) {
    return { blocked: 1, curb: 1, car: 0, surface: 0, preservedBlocked: 1, maxHeight: 0, groundY: 0.4 };
  }
  const cid = gz * grid.cols + gx;
  return {
    blocked: grid.blocked[cid],
    curb: grid.curbGrid ? grid.curbGrid[cid] : 0,
    car: grid.carGrid ? grid.carGrid[cid] : 0,
    surface: grid.surfaceGrid ? grid.surfaceGrid[cid] : 0,
    preservedBlocked: grid.preservedBlocked ? grid.preservedBlocked[cid] : 0,
    maxHeight: grid.maxHeight[cid],
    groundY: grid.groundY[cid],
  };
}

function stampBlockedBox(
  grid: SpatialWorldGrid | undefined,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  height: number
): void {
  if (!grid) return;
  const gx0 = Math.max(0, Math.floor((minX - grid.minX) / grid.cellSize));
  const gx1 = Math.min(grid.cols - 1, Math.floor((maxX - grid.minX) / grid.cellSize));
  const gz0 = Math.max(0, Math.floor((minZ - grid.minZ) / grid.cellSize));
  const gz1 = Math.min(grid.rows - 1, Math.floor((maxZ - grid.minZ) / grid.cellSize));
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const cid = gz * grid.cols + gx;
      grid.blocked[cid] = 1;
      if (height > grid.maxHeight[cid]) grid.maxHeight[cid] = height;
      if (grid.obstacleTopY && height > grid.obstacleTopY[cid]) grid.obstacleTopY[cid] = height;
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
  const gx0 = Math.max(0, Math.floor((minX - grid.minX) / grid.cellSize));
  const gx1 = Math.min(grid.cols - 1, Math.floor((maxX - grid.minX) / grid.cellSize));
  const gz0 = Math.max(0, Math.floor((minZ - grid.minZ) / grid.cellSize));
  const gz1 = Math.min(grid.rows - 1, Math.floor((maxZ - grid.minZ) / grid.cellSize));
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const cid = gz * grid.cols + gx;
      grid.blocked[cid] = 0;
      grid.maxHeight[cid] = grid.groundY[cid];
    }
  }
}

function stampBlockedCircle(
  grid: SpatialWorldGrid | undefined,
  cx: number,
  cz: number,
  radius: number,
  height: number,
  blocksCamera = radius >= 0.42
): void {
  if (!grid) return;
  const gx0 = Math.max(0, Math.floor((cx - radius - grid.minX) / grid.cellSize));
  const gx1 = Math.min(grid.cols - 1, Math.floor((cx + radius - grid.minX) / grid.cellSize));
  const gz0 = Math.max(0, Math.floor((cz - radius - grid.minZ) / grid.cellSize));
  const gz1 = Math.min(grid.rows - 1, Math.floor((cz + radius - grid.minZ) / grid.cellSize));
  const rSq = radius * radius;
  for (let gz = gz0; gz <= gz1; gz++) {
    const cellZ = grid.minZ + (gz + 0.5) * grid.cellSize;
    for (let gx = gx0; gx <= gx1; gx++) {
      const cellX = grid.minX + (gx + 0.5) * grid.cellSize;
      const dx = cellX - cx;
      const dz = cellZ - cz;
      if (dx * dx + dz * dz <= rSq) {
        const cid = gz * grid.cols + gx;
        grid.blocked[cid] = 1;
        if (blocksCamera && height > grid.maxHeight[cid]) grid.maxHeight[cid] = height;
        if (grid.obstacleTopY && height > grid.obstacleTopY[cid]) grid.obstacleTopY[cid] = height;
      }
    }
  }
}

/**
 * Builds Pilar 3 Urban Life enhancements across the neighborhood:
 * 1) Urban groves (trees, shrubs, grass tufts) inside clear residential block interiors
 * 2) Plot_3 Central Plaza around playground (stone paths, benches, lamp posts, planters)
 * 3) Plot_3 School Green Court (galvanized chain-link fence with gate, court lines, futsal goals, basketball hoops)
 */
export function buildUrbanEnhancements(params: {
  colliders: WorldColliders;
  detachedHouseSlots: DetachedHouseSlot[];
  playerSpawn: { x: number; z: number };
  companionSpawn: { x: number; z: number };
  maxAnisotropy: number;
  castShadows: boolean;
  resourceTracker?: ResourceTracker;
  mobileLite?: boolean;
}): UrbanEnhancementsHandle {
  const {
    colliders,
    detachedHouseSlots,
    playerSpawn,
    companionSpawn,
    maxAnisotropy,
    castShadows,
    resourceTracker,
    mobileLite = false,
  } = params;
  const grid = colliders.spatialGrid;

  const group = new THREE.Group();
  group.name = 'urban-life-enhancements';

  const disposables: Array<() => void> = [];
  const getGeo = <T extends THREE.BufferGeometry>(key: string, factory: () => T): T =>
    resourceTracker ? resourceTracker.getOrCreateGeometry(key, factory) : factory();
  const getMat = <T extends THREE.Material>(key: string, factory: () => T): T =>
    resourceTracker ? resourceTracker.getOrCreateMaterial(key, factory) : factory();
  const getTex = <T extends THREE.Texture>(key: string, factory: () => T): T =>
    resourceTracker ? resourceTracker.getOrCreateTexture(key, factory) : factory();

  const sharedVeg = acquireSharedVegetationAssets(
    resourceTracker,
    maxAnisotropy,
    castShadows,
    mobileLite
  );
  const sharedWindUniform = sharedVeg.sharedWindUniform;
  disposables.push(() => sharedVeg.disposeIfStandalone());

  // =========================================================================
  // 0. Precompute slot exclusion helpers for Urban Groves
  // =========================================================================
  const slotHelpers = detachedHouseSlots.map((s) => ({
    cx: s.centerX,
    cz: s.centerZ,
    cosY: Math.cos(s.yaw),
    sinY: Math.sin(s.yaw),
    halfW: s.width * 0.5,
    halfD: s.depth * 0.5,
  }));

  const isInsideCuratedPlot3Zone = (x: number, z: number): boolean => {
    // Plot_3 Pilot House lot
    if (x >= -16.5 && x <= 7.5 && z >= 19.0 && z <= 45.0) return true;
    // Plot_3 School & courtyard
    if (x >= -49.0 && x <= -4.0 && z >= -45.0 && z <= -6.0) return true;
    // Plot_3 Green court + apron
    if (x >= -49.0 && x <= -13.0 && z >= -9.0 && z <= 14.5) return true;
    // Plot_3 Central Plaza zone (curated separately)
    if (x >= 7.0 && x <= 46.0 && z >= -45.5 && z <= -5.5) return true;
    return false;
  };

  const isClearOfDetachedHouses = (x: number, z: number, margin: number): boolean => {
    for (let i = 0; i < slotHelpers.length; i++) {
      const sh = slotHelpers[i];
      const dx = x - sh.cx;
      const dz = z - sh.cz;
      if (dx * dx + dz * dz > (sh.halfW + sh.halfD + margin + 2) ** 2) continue;
      const lx = dx * sh.cosY - dz * sh.sinY;
      const lz = dx * sh.sinY + dz * sh.cosY;
      if (Math.abs(lx) <= sh.halfW + margin && Math.abs(lz) <= sh.halfD + margin) {
        return false;
      }
    }
    return true;
  };

  const isGrassRadiusClear = (x: number, z: number, radius: number): boolean => {
    if (!grid) return false;
    const step = 1.0;
    for (let dz = -radius; dz <= radius; dz += step) {
      for (let dx = -radius; dx <= radius; dx += step) {
        if (dx * dx + dz * dz > radius * radius) continue;
        const c = getGridCell(grid, x + dx, z + dz);
        if (c.surface !== 5 || c.curb !== 0 || c.blocked !== 0 || c.car !== 0 || c.preservedBlocked !== 0) {
          return false;
        }
      }
    }
    return true;
  };

  // =========================================================================
  // 1. SCHOOL ADJACENT GREEN COURT (Plot_3: X[-46,-18], Z[-6,10])
  // =========================================================================
  const courtGroup = new THREE.Group();
  courtGroup.name = 'plot3-school-court';
  group.add(courtGroup);

  // Sync spatialGrid: clear old GLB black wall strips along Z=-6 & Z=10, then stamp real fence + gate
  clearBlockedBox(grid, COURT_MIN_X - 0.5, COURT_MAX_X + 0.5, COURT_MIN_Z - 0.6, COURT_MIN_Z + 0.6);
  clearBlockedBox(grid, COURT_MIN_X - 0.5, COURT_MAX_X + 0.5, COURT_MAX_Z - 0.6, COURT_MAX_Z + 0.6);

  // North, South, West solid fence edges
  stampBlockedBox(grid, COURT_MIN_X - 0.25, COURT_MAX_X + 0.25, COURT_MIN_Z - 0.25, COURT_MIN_Z + 0.25, COURT_FLOOR_Y + COURT_FENCE_H);
  stampBlockedBox(grid, COURT_MIN_X - 0.25, COURT_MAX_X + 0.25, COURT_MAX_Z - 0.25, COURT_MAX_Z + 0.25, COURT_FLOOR_Y + COURT_FENCE_H);
  stampBlockedBox(grid, COURT_MIN_X - 0.25, COURT_MIN_X + 0.25, COURT_MIN_Z - 0.25, COURT_MAX_Z + 0.25, COURT_FLOOR_Y + COURT_FENCE_H);
  // East fence edge split around open walk-in gate [COURT_GATE_MIN_Z, COURT_GATE_MAX_Z]
  stampBlockedBox(grid, COURT_MAX_X - 0.25, COURT_MAX_X + 0.25, COURT_MIN_Z - 0.25, COURT_GATE_MIN_Z - 0.05, COURT_FLOOR_Y + COURT_FENCE_H);
  stampBlockedBox(grid, COURT_MAX_X - 0.25, COURT_MAX_X + 0.25, COURT_GATE_MAX_Z + 0.05, COURT_MAX_Z + 0.25, COURT_FLOOR_Y + COURT_FENCE_H);

  // Chain-link fence materials (cached in ResourceTracker when available)
  const chainTex = getTex('urban:chain-link-tex', () => createChainLinkTexture(mobileLite ? 1 : maxAnisotropy));
  const netTex = getTex('urban:goal-net-tex', () => createGoalNetTexture(mobileLite ? 1 : maxAnisotropy));

  const galvMat = getMat(mobileLite ? 'urban:galv-mat-lite' : 'urban:galv-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xc2cbd4 })
      : new THREE.MeshStandardMaterial({
          color: 0xc2cbd4,
          metalness: 0.78,
          roughness: 0.34,
          envMapIntensity: 0.95,
        })
  );
  const fenceCurbMat = getMat(mobileLite ? 'urban:fence-curb-mat-lite' : 'urban:fence-curb-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xa9a59c })
      : new THREE.MeshStandardMaterial({
          color: 0xa9a59c,
          roughness: 0.88,
          metalness: 0.04,
        })
  );
  const chainWireMat = getMat(mobileLite ? 'urban:chain-wire-mat-lite' : 'urban:chain-wire-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          map: chainTex,
          alphaTest: 0.34,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshStandardMaterial({
          map: chainTex,
          alphaTest: 0.34,
          side: THREE.DoubleSide,
          metalness: 0.68,
          roughness: 0.36,
          envMapIntensity: 0.85,
        })
  );
  const courtLineMat = getMat(mobileLite ? 'urban:court-line-mat-lite' : 'urban:court-line-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0xf4f6f9,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        })
      : new THREE.MeshStandardMaterial({
          color: 0xf4f6f9,
          roughness: 0.62,
          metalness: 0.02,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        })
  );
  const goalPostMat = getMat(mobileLite ? 'urban:goal-post-mat-lite' : 'urban:goal-post-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xf4f6f8 })
      : new THREE.MeshStandardMaterial({
          color: 0xf4f6f8,
          roughness: 0.36,
          metalness: 0.35,
        })
  );
  const netMat = getMat(mobileLite ? 'urban:net-mat-lite' : 'urban:net-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          map: netTex,
          alphaTest: 0.32,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshStandardMaterial({
          map: netTex,
          alphaTest: 0.32,
          side: THREE.DoubleSide,
          roughness: 0.82,
          metalness: 0.0,
        })
  );
  const hoopArmMat = getMat(mobileLite ? 'urban:hoop-arm-mat-lite' : 'urban:hoop-arm-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x243448 })
      : new THREE.MeshStandardMaterial({
          color: 0x243448,
          roughness: 0.42,
          metalness: 0.68,
        })
  );
  const hoopBoardMat = getMat(mobileLite ? 'urban:hoop-board-mat-lite' : 'urban:hoop-board-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xf1f5f9 })
      : new THREE.MeshStandardMaterial({
          color: 0xf1f5f9,
          roughness: 0.28,
          metalness: 0.12,
        })
  );
  const hoopRimMat = getMat(mobileLite ? 'urban:hoop-rim-mat-lite' : 'urban:hoop-rim-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xe85a1c })
      : new THREE.MeshStandardMaterial({
          color: 0xe85a1c,
          roughness: 0.35,
          metalness: 0.52,
        })
  );

  if (!resourceTracker) {
    disposables.push(
      () => chainTex.dispose(),
      () => netTex.dispose(),
      () => galvMat.dispose(),
      () => fenceCurbMat.dispose(),
      () => chainWireMat.dispose(),
      () => courtLineMat.dispose(),
      () => goalPostMat.dispose(),
      () => netMat.dispose(),
      () => hoopArmMat.dispose(),
      () => hoopBoardMat.dispose(),
      () => hoopRimMat.dispose()
    );
  }

  // Build fence segments around the 4 sides (skipping East gate opening)
  const fenceCurbGeos: THREE.BufferGeometry[] = [];
  const fenceMetalGeos: THREE.BufferGeometry[] = [];
  const fenceWireGeos: THREE.BufferGeometry[] = [];
  const fencePostPositions: Array<[number, number, number]> = [];

  const addFenceSpan = (x0: number, z0: number, x1: number, z1: number, maxSegLen = 3.5) => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) return;
    const ang = Math.atan2(dx, dz); // local +Z along span
    const mx = (x0 + x1) * 0.5;
    const mz = (z0 + z1) * 0.5;

    // Concrete curb footing (0.14m high)
    const curb = new THREE.BoxGeometry(0.18, 0.14, len);
    curb.rotateY(ang);
    curb.translate(mx, COURT_FLOOR_Y + 0.07, mz);
    fenceCurbGeos.push(curb);

    // Top & mid rails
    for (const ry of [COURT_FLOOR_Y + 1.42, COURT_FLOOR_Y + COURT_FENCE_H - 0.04]) {
      const rail = new THREE.CylinderGeometry(0.022, 0.022, len, 8);
      rail.rotateX(Math.PI * 0.5);
      rail.rotateY(ang);
      rail.translate(mx, ry, mz);
      fenceMetalGeos.push(rail);
    }

    // Chain-link wire panel
    const wireH = COURT_FENCE_H - 0.18;
    const wire = new THREE.PlaneGeometry(len, wireH);
    const uvAttr = wire.attributes.uv as THREE.BufferAttribute;
    const repU = len * 2.2;
    const repV = wireH * 2.2;
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i) * repU, uvAttr.getY(i) * repV);
    }
    wire.rotateY(ang + Math.PI * 0.5);
    wire.translate(mx, COURT_FLOOR_Y + 0.14 + wireH * 0.5, mz);
    fenceWireGeos.push(wire);

    // Tubular vertical posts spaced ~3.5m -> rendered via single InstancedMesh
    const posts = Math.max(1, Math.round(len / maxSegLen));
    for (let i = 0; i <= posts; i++) {
      const t = i / posts;
      const px = THREE.MathUtils.lerp(x0, x1, t);
      const pz = THREE.MathUtils.lerp(z0, z1, t);
      fencePostPositions.push([px, COURT_FLOOR_Y + COURT_FENCE_H * 0.5, pz]);
    }
  };

  addFenceSpan(COURT_MIN_X, COURT_MIN_Z, COURT_MAX_X, COURT_MIN_Z); // North
  addFenceSpan(COURT_MIN_X, COURT_MAX_Z, COURT_MAX_X, COURT_MAX_Z); // South
  addFenceSpan(COURT_MIN_X, COURT_MIN_Z, COURT_MIN_X, COURT_MAX_Z); // West
  addFenceSpan(COURT_MAX_X, COURT_MIN_Z, COURT_MAX_X, COURT_GATE_MIN_Z); // East North segment
  addFenceSpan(COURT_MAX_X, COURT_GATE_MAX_Z, COURT_MAX_X, COURT_MAX_Z); // East South segment

  // Gate portal header bar & stronger gate posts
  {
    const gateHeader = new THREE.CylinderGeometry(0.034, 0.034, COURT_GATE_MAX_Z - COURT_GATE_MIN_Z, 8);
    gateHeader.rotateX(Math.PI * 0.5);
    gateHeader.translate(
      COURT_MAX_X,
      COURT_FLOOR_Y + COURT_FENCE_H - 0.04,
      (COURT_GATE_MIN_Z + COURT_GATE_MAX_Z) * 0.5
    );
    fenceMetalGeos.push(gateHeader);
  }

  const mergedCurbGeo = mergeGeometries(fenceCurbGeos, false);
  fenceCurbGeos.forEach((g) => g.dispose());
  const curbMesh = new THREE.Mesh(mergedCurbGeo, fenceCurbMat);
  curbMesh.receiveShadow = true;
  curbMesh.castShadow = castShadows;
  courtGroup.add(curbMesh);

  const mergedFenceMetalGeo = mergeGeometries(fenceMetalGeos, false);
  fenceMetalGeos.forEach((g) => g.dispose());
  const fenceMetalMesh = new THREE.Mesh(mergedFenceMetalGeo, galvMat);
  fenceMetalMesh.castShadow = castShadows;
  fenceMetalMesh.receiveShadow = true;
  courtGroup.add(fenceMetalMesh);

  if (fencePostPositions.length > 0) {
    const postGeo = getGeo('urban:fence-post-geo', () =>
      new THREE.CylinderGeometry(0.036, 0.036, COURT_FENCE_H, 8)
    );
    const postInst = new THREE.InstancedMesh(postGeo, galvMat, fencePostPositions.length);
    postInst.castShadow = castShadows;
    postInst.receiveShadow = true;
    const postMat4 = new THREE.Matrix4();
    for (let i = 0; i < fencePostPositions.length; i++) {
      const [px, py, pz] = fencePostPositions[i];
      postMat4.makeTranslation(px, py, pz);
      postInst.setMatrixAt(i, postMat4);
    }
    postInst.instanceMatrix.needsUpdate = true;
    postInst.computeBoundingSphere();
    postInst.name = 'court-fence-posts-instanced';
    courtGroup.add(postInst);
    disposables.push(() => {
      if (!resourceTracker) postGeo.dispose();
      postInst.dispose();
    });
  }

  const mergedFenceWireGeo = mergeGeometries(fenceWireGeos, false);
  fenceWireGeos.forEach((g) => g.dispose());
  const fenceWireMesh = new THREE.Mesh(mergedFenceWireGeo, chainWireMat);
  fenceWireMesh.receiveShadow = true;
  courtGroup.add(fenceWireMesh);

  disposables.push(
    () => mergedCurbGeo.dispose(),
    () => mergedFenceMetalGeo.dispose(),
    () => mergedFenceWireGeo.dispose()
  );

  // Crisp White Multisport Court Markings (Y = 0.427, polygonOffset cleanly above 0.421 court & 0.426 GLB center line)
  const lineGeos: THREE.BufferGeometry[] = [];
  const LINE_Y = COURT_FLOOR_Y + 0.006;
  const LINE_W = 0.07;
  const cMinX = -45.0;
  const cMaxX = -19.0;
  const cMinZ = -5.0;
  const cMaxZ = 9.0;
  const cMidX = (cMinX + cMaxX) * 0.5; // -32.0
  const cMidZ = (cMinZ + cMaxZ) * 0.5; // 2.0

  const addCourtLineRect = (x0: number, z0: number, x1: number, z1: number) => {
    const w = Math.abs(x1 - x0);
    const d = Math.abs(z1 - z0);
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const g = new THREE.PlaneGeometry(w, d);
    g.rotateX(-Math.PI * 0.5);
    g.translate(cx, LINE_Y, cz);
    lineGeos.push(g);
  };

  const addCourtArc = (cx: number, cz: number, r: number, startAngle: number, endAngle: number, segs = 32) => {
    const g = new THREE.RingGeometry(r - LINE_W * 0.5, r + LINE_W * 0.5, segs, 1, startAngle, endAngle - startAngle);
    g.rotateX(-Math.PI * 0.5);
    g.translate(cx, LINE_Y, cz);
    lineGeos.push(g);
  };

  // Outer boundary + center line
  addCourtLineRect(cMinX, cMinZ, cMaxX, cMinZ + LINE_W);
  addCourtLineRect(cMinX, cMaxZ - LINE_W, cMaxX, cMaxZ);
  addCourtLineRect(cMinX, cMinZ, cMinX + LINE_W, cMaxZ);
  addCourtLineRect(cMaxX - LINE_W, cMinZ, cMaxX, cMaxZ);
  addCourtLineRect(cMidX - LINE_W * 0.5, cMinZ, cMidX + LINE_W * 0.5, cMaxZ);
  addCourtArc(cMidX, cMidZ, 2.7, 0, Math.PI * 2, 40);

  // Both ends: futsal penalty semicircle + basketball key & 3pt arc
  for (const side of [-1, 1] as const) {
    const endX = side < 0 ? cMinX : cMaxX;
    const dir = -side; // inward (+1 on West, -1 on East)
    // Futsal goal area arc (r = 3.6m)
    if (side < 0) {
      addCourtArc(endX, cMidZ, 3.6, -Math.PI * 0.5, Math.PI * 0.5, 28);
      addCourtArc(endX + 1.0, cMidZ, 5.2, -Math.PI * 0.44, Math.PI * 0.44, 34);
    } else {
      addCourtArc(endX, cMidZ, 3.6, Math.PI * 0.5, Math.PI * 1.5, 28);
      addCourtArc(endX - 1.0, cMidZ, 5.2, Math.PI * 0.56, Math.PI * 1.44, 34);
    }
    // Basketball key box
    const kx0 = endX;
    const kx1 = endX + dir * 3.8;
    addCourtLineRect(Math.min(kx0, kx1), cMidZ - 1.65, Math.max(kx0, kx1), cMidZ - 1.65 + LINE_W);
    addCourtLineRect(Math.min(kx0, kx1), cMidZ + 1.65 - LINE_W, Math.max(kx0, kx1), cMidZ + 1.65);
    addCourtLineRect(kx1 - LINE_W * 0.5, cMidZ - 1.65, kx1 + LINE_W * 0.5, cMidZ + 1.65);
    addCourtArc(kx1, cMidZ, 1.25, 0, Math.PI * 2, 26);
  }

  const mergedCourtLinesGeo = mergeGeometries(lineGeos, false);
  lineGeos.forEach((g) => g.dispose());
  const courtLinesMesh = new THREE.Mesh(mergedCourtLinesGeo, courtLineMat);
  courtLinesMesh.receiveShadow = true;
  courtGroup.add(courtLinesMesh);
  disposables.push(() => mergedCourtLinesGeo.dispose());

  // 2 Futsal Goals + 2 Basketball Stanchions (West X = -45.0, East X = -19.0, Z = 2.0)
  const goalPostGeos: THREE.BufferGeometry[] = [];
  const goalNetGeos: THREE.BufferGeometry[] = [];
  const hoopMetalGeos: THREE.BufferGeometry[] = [];
  const hoopBoardGeos: THREE.BufferGeometry[] = [];
  const hoopRimGeos: THREE.BufferGeometry[] = [];
  const hoopNetGeos: THREE.BufferGeometry[] = [];

  for (const side of [-1, 1] as const) {
    const goalX = side < 0 ? cMinX : cMaxX; // -45.0 / -19.0
    const backX = goalX + side * 0.88; // toward fence (-45.88 / -18.12)
    const goalHalfW = 1.5;
    const goalH = 2.0;

    // Front posts & crossbar
    for (const gz of [cMidZ - goalHalfW, cMidZ + goalHalfW]) {
      const post = new THREE.CylinderGeometry(0.042, 0.042, goalH, 10);
      post.translate(goalX, COURT_FLOOR_Y + goalH * 0.5, gz);
      goalPostGeos.push(post);

      // Rear ground side bar
      const sideBase = new THREE.CylinderGeometry(0.032, 0.032, 0.88, 8);
      sideBase.rotateZ(Math.PI * 0.5);
      sideBase.translate((goalX + backX) * 0.5, COURT_FLOOR_Y + 0.032, gz);
      goalPostGeos.push(sideBase);

      // Rear top support bar
      const topBar = new THREE.CylinderGeometry(0.028, 0.028, 0.72, 8);
      topBar.rotateZ(Math.PI * 0.5);
      topBar.translate(goalX + side * 0.36, COURT_FLOOR_Y + goalH - 0.04, gz);
      goalPostGeos.push(topBar);

      // Angled rear stanchion strut
      const strutLen = Math.hypot(0.88 - 0.72, goalH - 0.06);
      const strut = new THREE.CylinderGeometry(0.028, 0.028, strutLen, 8);
      strut.rotateZ(side * Math.atan2(0.16, goalH - 0.06));
      strut.translate(goalX + side * 0.8, COURT_FLOOR_Y + goalH * 0.5, gz);
      goalPostGeos.push(strut);

      stampBlockedCircle(grid, goalX, gz, 0.18, COURT_FLOOR_Y + goalH, false);
    }

    const crossbar = new THREE.CylinderGeometry(0.042, 0.042, goalHalfW * 2 + 0.08, 10);
    crossbar.rotateX(Math.PI * 0.5);
    crossbar.translate(goalX, COURT_FLOOR_Y + goalH, cMidZ);
    goalPostGeos.push(crossbar);

    const backBase = new THREE.CylinderGeometry(0.032, 0.032, goalHalfW * 2, 8);
    backBase.rotateX(Math.PI * 0.5);
    backBase.translate(backX, COURT_FLOOR_Y + 0.032, cMidZ);
    goalPostGeos.push(backBase);

    // Futsal net panels (back + top + 2 sides)
    const addNetQuad = (w: number, h: number, rotX: number, rotY: number, tx: number, ty: number, tz: number) => {
      const n = new THREE.PlaneGeometry(w, h);
      const uv = n.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * w * 3.5, uv.getY(i) * h * 3.5);
      }
      if (rotX) n.rotateX(rotX);
      if (rotY) n.rotateY(rotY);
      n.translate(tx, ty, tz);
      goalNetGeos.push(n);
    };
    addNetQuad(goalHalfW * 2, goalH, 0, Math.PI * 0.5, backX, COURT_FLOOR_Y + goalH * 0.5, cMidZ);
    addNetQuad(goalHalfW * 2, 0.85, Math.PI * 0.5, Math.PI * 0.5, goalX + side * 0.42, COURT_FLOOR_Y + goalH - 0.02, cMidZ);
    addNetQuad(0.85, goalH, 0, 0, goalX + side * 0.42, COURT_FLOOR_Y + goalH * 0.5, cMidZ - goalHalfW);
    addNetQuad(0.85, goalH, 0, 0, goalX + side * 0.42, COURT_FLOOR_Y + goalH * 0.5, cMidZ + goalHalfW);

    // Combined Basketball Hoop Stanchion rising just behind the futsal goal (rim height 3.05m above court)
    const mastX = goalX + side * 0.62;
    const inward = -side;
    const mast = new THREE.BoxGeometry(0.14, 3.68, 0.14);
    mast.translate(mastX, COURT_FLOOR_Y + 1.84, cMidZ);
    hoopMetalGeos.push(mast);

    const arm = new THREE.BoxGeometry(1.15, 0.12, 0.12);
    arm.translate(mastX + inward * 0.55, COURT_FLOOR_Y + 3.45, cMidZ);
    hoopMetalGeos.push(arm);

    const brace = new THREE.CylinderGeometry(0.028, 0.028, 0.95, 8);
    brace.rotateZ(side * 0.72);
    brace.translate(mastX + inward * 0.34, COURT_FLOOR_Y + 3.12, cMidZ);
    hoopMetalGeos.push(brace);

    // White Backboard (1.36m x 0.94m) + shooter's orange square frame
    const boardX = mastX + inward * 1.12;
    const boardY = COURT_FLOOR_Y + 3.45;
    const board = new THREE.BoxGeometry(0.04, 0.94, 1.36);
    board.translate(boardX, boardY, cMidZ);
    hoopBoardGeos.push(board);

    const rimX = boardX + inward * 0.32;
    const rimY = COURT_FLOOR_Y + 3.05;
    const rim = new THREE.TorusGeometry(0.225, 0.018, 8, 20);
    rim.rotateX(Math.PI * 0.5);
    rim.translate(rimX, rimY, cMidZ);
    hoopRimGeos.push(rim);

    const rimNeck = new THREE.BoxGeometry(0.14, 0.04, 0.12);
    rimNeck.translate(boardX + inward * 0.08, rimY, cMidZ);
    hoopRimGeos.push(rimNeck);

    // Tapered basket net cone
    const bNet = new THREE.CylinderGeometry(0.21, 0.13, 0.42, 14, 1, true);
    const buv = bNet.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < buv.count; i++) {
      buv.setXY(i, buv.getX(i) * 5, buv.getY(i) * 2.5);
    }
    bNet.translate(rimX, rimY - 0.21, cMidZ);
    hoopNetGeos.push(bNet);
  }

  const mGoalPosts = mergeGeometries(goalPostGeos, false);
  const mGoalNets = mergeGeometries(goalNetGeos, false);
  const mHoopMetal = mergeGeometries(hoopMetalGeos, false);
  const mHoopBoard = mergeGeometries(hoopBoardGeos, false);
  const mHoopRim = mergeGeometries(hoopRimGeos, false);
  const mHoopNet = mergeGeometries(hoopNetGeos, false);
  goalPostGeos.forEach((g) => g.dispose());
  goalNetGeos.forEach((g) => g.dispose());
  hoopMetalGeos.forEach((g) => g.dispose());
  hoopBoardGeos.forEach((g) => g.dispose());
  hoopRimGeos.forEach((g) => g.dispose());
  hoopNetGeos.forEach((g) => g.dispose());

  const goalPostsMesh = new THREE.Mesh(mGoalPosts, goalPostMat);
  goalPostsMesh.castShadow = castShadows;
  goalPostsMesh.receiveShadow = true;

  const goalNetsMesh = new THREE.Mesh(mGoalNets, netMat);
  const hoopMetalMesh = new THREE.Mesh(mHoopMetal, hoopArmMat);
  hoopMetalMesh.castShadow = castShadows;
  const hoopBoardMesh = new THREE.Mesh(mHoopBoard, hoopBoardMat);
  hoopBoardMesh.castShadow = castShadows;
  const hoopRimMesh = new THREE.Mesh(mHoopRim, hoopRimMat);
  const hoopNetMesh = new THREE.Mesh(mHoopNet, netMat);

  courtGroup.add(goalPostsMesh, goalNetsMesh, hoopMetalMesh, hoopBoardMesh, hoopRimMesh, hoopNetMesh);
  disposables.push(
    () => mGoalPosts.dispose(),
    () => mGoalNets.dispose(),
    () => mHoopMetal.dispose(),
    () => mHoopBoard.dispose(),
    () => mHoopRim.dispose(),
    () => mHoopNet.dispose()
  );

  // =========================================================================
  // 2. CENTRAL PLAZA (Plot_3 around Sand Pit X[15..33], Z[-29..-15])
  // =========================================================================
  const plazaGroup = new THREE.Group();
  plazaGroup.name = 'plot3-central-plaza';
  group.add(plazaGroup);

  let createdStoneTex: { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } | null = null;
  const ensureStoneTex = () => {
    if (!createdStoneTex) createdStoneTex = createPlazaStoneTextures(maxAnisotropy);
    return createdStoneTex;
  };
  const stoneTex = mobileLite
    ? null
    : {
        map: getTex('urban:plaza-stone-map', () => ensureStoneTex().map),
        normalMap: getTex('urban:plaza-stone-normal', () => ensureStoneTex().normalMap),
      };

  const stoneWalkMat = getMat(mobileLite ? 'urban:stone-walk-mat-lite' : 'urban:stone-walk-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0xbeb5a6,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        })
      : new THREE.MeshStandardMaterial({
          map: stoneTex!.map,
          normalMap: stoneTex!.normalMap,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughness: 0.86,
          metalness: 0.02,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        })
  );
  const planterCurbMat = getMat(mobileLite ? 'urban:planter-curb-mat-lite' : 'urban:planter-curb-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xc8c0b4 })
      : new THREE.MeshStandardMaterial({
          color: 0xc8c0b4,
          roughness: 0.85,
          metalness: 0.03,
        })
  );
  const soilPbr = mobileLite
    ? null
    : getSoilPbr(resourceTracker, maxAnisotropy, maxAnisotropy <= 4 ? 512 : 1024);
  const mulchSoilMat = getMat(mobileLite ? 'urban:mulch-soil-mat-lite' : 'urban:mulch-soil-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x5c4a38 })
      : new THREE.MeshStandardMaterial({
          map: soilPbr!.map,
          normalMap: soilPbr!.normalMap,
          normalScale: new THREE.Vector2(1.05, 1.05),
          roughnessMap: soilPbr!.roughnessMap,
          aoMap: soilPbr!.aoMap,
          aoMapIntensity: 0.9,
          color: 0xb9a896,
          roughness: 0.95,
          metalness: 0.0,
          envMapIntensity: 0.36,
        })
  );
  const benchWoodMat = getMat(mobileLite ? 'urban:bench-wood-mat-lite' : 'urban:bench-wood-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x9b643b })
      : new THREE.MeshStandardMaterial({
          color: 0x9b643b,
          roughness: 0.72,
          metalness: 0.04,
        })
  );
  const darkIronMat = getMat(mobileLite ? 'urban:dark-iron-mat-lite' : 'urban:dark-iron-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x22262c })
      : new THREE.MeshStandardMaterial({
          color: 0x22262c,
          roughness: 0.44,
          metalness: 0.74,
          envMapIntensity: 0.85,
        })
  );
  const lampGlowMat = getMat(mobileLite ? 'urban:lamp-glow-mat-lite' : 'urban:lamp-glow-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0xfff0c8,
          emissive: 0xffb94a,
          emissiveIntensity: 1.85,
        })
      : new THREE.MeshStandardMaterial({
          color: 0xfff0c8,
          emissive: 0xffb94a,
          emissiveIntensity: 1.85,
          roughness: 0.2,
          metalness: 0.05,
        })
  );
  if (!resourceTracker) {
    disposables.push(
      () => stoneTex?.map.dispose(),
      () => stoneTex?.normalMap.dispose(),
      () => stoneWalkMat.dispose(),
      () => planterCurbMat.dispose(),
      () => mulchSoilMat.dispose(),
      () => benchWoodMat.dispose(),
      () => darkIronMat.dispose(),
      () => lampGlowMat.dispose()
    );
  }

  // Build modular 2m stone path tiles strictly on unblocked grass cells (zero Z-fighting)
  const pathGeos: THREE.BufferGeometry[] = [];
  const addWalkwayStrip = (x0: number, z0: number, x1: number, z1: number) => {
    const step = 1.8;
    for (let x = x0; x < x1 - 0.1; x += step) {
      const tx1 = Math.min(x1, x + step);
      const tw = tx1 - x;
      const cx = (x + tx1) * 0.5;
      for (let z = z0; z < z1 - 0.1; z += step) {
        const tz1 = Math.min(z1, z + step);
        const td = tz1 - z;
        const cz = (z + tz1) * 0.5;

        // Skip if touching any GLB blocked obstacle, sand pit, curb, or road
        if (grid) {
          let safe = true;
          for (const [sx, sz] of [
            [cx, cz],
            [x + 0.25, z + 0.25],
            [tx1 - 0.25, z + 0.25],
            [x + 0.25, tz1 - 0.25],
            [tx1 - 0.25, tz1 - 0.25],
          ]) {
            const cell = getGridCell(grid, sx, sz);
            if (cell.surface !== 5 || cell.curb !== 0 || cell.blocked !== 0) {
              safe = false;
              break;
            }
          }
          if (!safe) continue;
        }

        const gy = colliders.groundHeightAt(cx, cz);
        const tile = new THREE.BoxGeometry(tw, 0.036, td);
        const uv = tile.attributes.uv as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) {
          uv.setXY(i, uv.getX(i) * (tw / 1.8), uv.getY(i) * (td / 1.8));
        }
        tile.translate(cx, gy + 0.018, cz);
        pathGeos.push(tile);
      }
    }
  };

  // Perimeter loop around playground + entry arms to sidewalks & school court gate
  addWalkwayStrip(12.2, -32.2, 35.8, -30.2); // North promenade
  addWalkwayStrip(34.0, -30.2, 36.0, -10.2); // East promenade
  addWalkwayStrip(12.0, -30.2, 14.0, -8.2); // West promenade
  addWalkwayStrip(12.0, -10.2, 36.0, -8.2); // South promenade (south of existing benches at Z=-11.05)
  addWalkwayStrip(22.9, -45.2, 25.1, -32.2); // North sidewalk connector
  addWalkwayStrip(36.0, -23.1, 47.2, -20.9); // East sidewalk connector
  addWalkwayStrip(-16.2, -4.4, 14.0, -2.4); // Plaza-to-Court south-of-school connector
  addWalkwayStrip(12.0, -8.2, 14.0, -4.4); // Join West promenade to connector
  addWalkwayStrip(-16.6, -2.4, -14.6, 8.6); // Court gate apron walk along East court gate

  if (pathGeos.length > 0) {
    const mergedPathGeo = mergeGeometries(pathGeos, false);
    pathGeos.forEach((g) => g.dispose());
    const pathMesh = new THREE.Mesh(mergedPathGeo, stoneWalkMat);
    pathMesh.receiveShadow = true;
    plazaGroup.add(pathMesh);
    disposables.push(() => mergedPathGeo.dispose());
  }

  // Park benches along the plaza promenades (InstancedMesh using cached archetypes)
  const benchSpecs: Array<{ x: number; z: number; yaw: number }> = [
    { x: 18.2, z: -33.0, yaw: 0 }, // Facing +Z toward playground
    { x: 29.8, z: -33.0, yaw: 0 },
    { x: 36.8, z: -26.2, yaw: -Math.PI * 0.5 }, // Facing -X toward playground
    { x: 36.8, z: -16.8, yaw: -Math.PI * 0.5 },
    { x: 11.2, z: -25.2, yaw: Math.PI * 0.5 }, // Facing +X toward playground
    { x: 11.2, z: -16.2, yaw: Math.PI * 0.5 },
  ];

  const benchMatrices: THREE.Matrix4[] = [];
  const benchDummy = new THREE.Object3D();

  for (const b of benchSpecs) {
    if (grid) {
      const c = getGridCell(grid, b.x, b.z);
      if (c.blocked !== 0 || c.curb !== 0) continue;
    }
    const gy = colliders.groundHeightAt(b.x, b.z);
    benchDummy.position.set(b.x, gy, b.z);
    benchDummy.rotation.set(0, b.yaw, 0);
    benchDummy.scale.set(1, 1, 1);
    benchDummy.updateMatrix();
    benchMatrices.push(benchDummy.matrix.clone());

    const hw = Math.abs(Math.cos(b.yaw)) * 0.92 + Math.abs(Math.sin(b.yaw)) * 0.36;
    const hd = Math.abs(Math.sin(b.yaw)) * 0.92 + Math.abs(Math.cos(b.yaw)) * 0.36;
    stampBlockedBox(grid, b.x - hw, b.x + hw, b.z - hd, b.z + hd, gy + 0.92);
  }

  const benchCount = benchMatrices.length;
  if (benchCount > 0) {
    const benchWoodGeo = getGeo('urban:bench-wood-geo', () => {
      const parts: THREE.BufferGeometry[] = [];
      for (let s = 0; s < 4; s++) {
        const slat = new THREE.BoxGeometry(1.66, 0.04, 0.09);
        slat.translate(0, 0.44, -0.14 + s * 0.105);
        parts.push(slat);
      }
      for (let s = 0; s < 3; s++) {
        const slat = new THREE.BoxGeometry(1.66, 0.075, 0.036);
        slat.rotateX(-0.18);
        slat.translate(0, 0.62 + s * 0.11, -0.22 - s * 0.02);
        parts.push(slat);
      }
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      return merged;
    });

    const benchIronGeo = getGeo('urban:bench-iron-geo', () => {
      const parts: THREE.BufferGeometry[] = [];
      for (const sx of [-0.72, 0.72]) {
        const frontLeg = new THREE.BoxGeometry(0.055, 0.44, 0.055);
        frontLeg.translate(sx, 0.22, 0.16);
        parts.push(frontLeg);

        const backPost = new THREE.BoxGeometry(0.055, 0.88, 0.055);
        backPost.rotateX(-0.14);
        backPost.translate(sx, 0.44, -0.18);
        parts.push(backPost);

        const seatBar = new THREE.BoxGeometry(0.05, 0.045, 0.42);
        seatBar.translate(sx, 0.41, 0.0);
        parts.push(seatBar);

        const arm = new THREE.BoxGeometry(0.05, 0.038, 0.36);
        arm.translate(sx, 0.61, 0.02);
        parts.push(arm);
      }
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      return merged;
    });

    const wInst = new THREE.InstancedMesh(benchWoodGeo, benchWoodMat, benchCount);
    wInst.castShadow = castShadows;
    wInst.receiveShadow = true;
    wInst.name = 'plaza-benches-wood-instanced';

    const iInst = new THREE.InstancedMesh(benchIronGeo, darkIronMat, benchCount);
    iInst.castShadow = castShadows;
    iInst.receiveShadow = true;
    iInst.name = 'plaza-benches-iron-instanced';

    for (let i = 0; i < benchCount; i++) {
      wInst.setMatrixAt(i, benchMatrices[i]);
      iInst.setMatrixAt(i, benchMatrices[i]);
    }
    wInst.instanceMatrix.needsUpdate = true;
    iInst.instanceMatrix.needsUpdate = true;
    wInst.computeBoundingSphere();
    iInst.computeBoundingSphere();
    plazaGroup.add(wInst, iInst);

    disposables.push(() => {
      if (!resourceTracker) {
        benchWoodGeo.dispose();
        benchIronGeo.dispose();
      }
      wInst.dispose();
      iInst.dispose();
    });
  }

  // Urban Lamp Posts with warm Golden-Hour emissive lanterns (InstancedMesh using cached archetypes)
  const lampSpecs: Array<{ x: number; z: number; yaw: number }> = [
    { x: 21.8, z: -32.6, yaw: 0 },
    { x: 26.2, z: -43.5, yaw: Math.PI },
    { x: 36.4, z: -24.5, yaw: -Math.PI * 0.5 },
    { x: 45.6, z: -20.2, yaw: -Math.PI * 0.5 },
    { x: 11.4, z: -10.8, yaw: Math.PI * 0.5 },
    { x: 36.2, z: -10.8, yaw: -Math.PI * 0.5 },
    { x: -13.8, z: -1.8, yaw: Math.PI },
    { x: -15.6, z: 9.2, yaw: -Math.PI * 0.5 },
  ];

  const lampMatrices: THREE.Matrix4[] = [];
  const lampPositions: Array<{ x: number; y: number; z: number }> = [];
  for (const lp of lampSpecs) {
    if (grid) {
      const c = getGridCell(grid, lp.x, lp.z);
      if (c.blocked !== 0 || c.curb !== 0) continue;
    }
    const gy = colliders.groundHeightAt(lp.x, lp.z);
    benchDummy.position.set(lp.x, gy, lp.z);
    benchDummy.rotation.set(0, lp.yaw, 0);
    benchDummy.scale.set(1, 1, 1);
    benchDummy.updateMatrix();
    lampMatrices.push(benchDummy.matrix.clone());
    lampPositions.push({
      x: lp.x + Math.sin(lp.yaw) * 0.52,
      y: gy + 3.55,
      z: lp.z + Math.cos(lp.yaw) * 0.52,
    });

    stampBlockedCircle(grid, lp.x, lp.z, 0.26, gy + 3.85, false);
  }

  const lampCount = lampMatrices.length;
  if (lampCount > 0) {
    const lampPoleGeo = getGeo('urban:lamp-pole-geo', () => {
      const parts: THREE.BufferGeometry[] = [];
      const base = new THREE.CylinderGeometry(0.11, 0.14, 0.38, 10);
      base.translate(0, 0.19, 0);
      parts.push(base);

      const pole = new THREE.CylinderGeometry(0.048, 0.072, 3.45, 10);
      pole.translate(0, 0.38 + 1.725, 0);
      parts.push(pole);

      const arm = new THREE.BoxGeometry(0.055, 0.055, 0.55);
      arm.translate(0, 3.74, 0.26);
      parts.push(arm);

      const cap = new THREE.ConeGeometry(0.19, 0.14, 8);
      cap.translate(0, 3.72, 0.52);
      parts.push(cap);

      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      return merged;
    });

    const lampGlowGeo = getGeo('urban:lamp-glow-geo', () => {
      const glow = new THREE.CylinderGeometry(0.12, 0.09, 0.22, 8);
      glow.translate(0, 3.55, 0.52);
      return glow;
    });

    const pInst = new THREE.InstancedMesh(lampPoleGeo, darkIronMat, lampCount);
    pInst.castShadow = castShadows;
    pInst.receiveShadow = true;
    pInst.name = 'plaza-lamp-poles-instanced';

    const gInst = new THREE.InstancedMesh(lampGlowGeo, lampGlowMat, lampCount);
    gInst.name = 'plaza-lamp-lanterns-instanced';

    for (let i = 0; i < lampCount; i++) {
      pInst.setMatrixAt(i, lampMatrices[i]);
      gInst.setMatrixAt(i, lampMatrices[i]);
    }
    pInst.instanceMatrix.needsUpdate = true;
    gInst.instanceMatrix.needsUpdate = true;
    pInst.computeBoundingSphere();
    gInst.computeBoundingSphere();
    plazaGroup.add(pInst, gInst);

    disposables.push(() => {
      if (!resourceTracker) {
        lampPoleGeo.dispose();
        lampGlowGeo.dispose();
      }
      pInst.dispose();
      gInst.dispose();
    });
  }

  // Bordered ornamental planters at Plaza corners
  const planterSpecs: Array<{ x: number; z: number; w: number; d: number }> = [
    { x: 10.2, z: -32.6, w: 2.2, d: 2.2 },
    { x: 37.8, z: -32.6, w: 2.2, d: 2.2 },
    { x: 37.8, z: -10.8, w: 2.2, d: 2.2 },
    { x: 10.2, z: -6.2, w: 2.2, d: 1.8 },
  ];
  const planterWallGeos: THREE.BufferGeometry[] = [];
  const planterSoilGeos: THREE.BufferGeometry[] = [];
  const planterShrubPositions: Array<{ x: number; z: number; y: number; sc: number }> = [];

  for (const pl of planterSpecs) {
    if (grid) {
      const c = getGridCell(grid, pl.x, pl.z);
      if (c.blocked !== 0 || c.curb !== 0) continue;
    }
    const gy = colliders.groundHeightAt(pl.x, pl.z);
    const t = 0.14;
    const h = 0.26;
    const nWall = new THREE.BoxGeometry(pl.w, h, t);
    nWall.translate(pl.x, gy + h * 0.5, pl.z - pl.d * 0.5 + t * 0.5);
    const sWall = new THREE.BoxGeometry(pl.w, h, t);
    sWall.translate(pl.x, gy + h * 0.5, pl.z + pl.d * 0.5 - t * 0.5);
    const wWall = new THREE.BoxGeometry(t, h, pl.d - t * 2);
    wWall.translate(pl.x - pl.w * 0.5 + t * 0.5, gy + h * 0.5, pl.z);
    const eWall = new THREE.BoxGeometry(t, h, pl.d - t * 2);
    eWall.translate(pl.x + pl.w * 0.5 - t * 0.5, gy + h * 0.5, pl.z);
    planterWallGeos.push(nWall, sWall, wWall, eWall);

    const soil = new THREE.BoxGeometry(pl.w - t * 2, 0.18, pl.d - t * 2);
    soil.translate(pl.x, gy + 0.09, pl.z);
    planterSoilGeos.push(soil);

    stampBlockedBox(grid, pl.x - pl.w * 0.5, pl.x + pl.w * 0.5, pl.z - pl.d * 0.5, pl.z + pl.d * 0.5, gy + 0.26);

    for (const [ox, oz, sc] of [
      [-0.45, -0.35, 0.72],
      [0.45, 0.35, 0.68],
      [0.0, 0.0, 0.85],
    ]) {
      planterShrubPositions.push({ x: pl.x + ox, z: pl.z + oz, y: gy + 0.16, sc });
    }
  }

  if (planterWallGeos.length > 0) {
    const mPlanterWall = mergeGeometries(planterWallGeos, false);
    const mPlanterSoil = mergeGeometries(planterSoilGeos, false);
    planterWallGeos.forEach((g) => g.dispose());
    planterSoilGeos.forEach((g) => g.dispose());
    const pwMesh = new THREE.Mesh(mPlanterWall, planterCurbMat);
    pwMesh.castShadow = castShadows;
    pwMesh.receiveShadow = true;
    const psMesh = new THREE.Mesh(mPlanterSoil, mulchSoilMat);
    psMesh.receiveShadow = true;
    plazaGroup.add(pwMesh, psMesh);
    disposables.push(() => mPlanterWall.dispose(), () => mPlanterSoil.dispose());
  }

  // =========================================================================
  // 3. URBAN GROVES (Interior Residential Block Grass Pockets) + PLAZA ACCENT TREES
  // =========================================================================
  const rand = mulberry32(77319);
  const {
    barkMat,
    sibiFoliage,
    oitiFoliage,
    ipeFoliage,
    palmFoliage,
    shrubFoliage,
    sibiGeo,
    oitiGeo,
    ipeGeo,
    palmGeo,
    shrubGeoA,
    shrubGeoB,
    grassTuftGeo: tuftGeo,
    grassTuftMat: tuftMat,
  } = sharedVeg;

  // Scan interior residential block grass pockets
  const candidates: Array<{ x: number; z: number }> = [];
  if (grid) {
    for (let z = -166; z <= 166; z += 4) {
      for (let x = -166; x <= 166; x += 4) {
        if (isInsideCuratedPlot3Zone(x, z)) continue;
        if (Math.hypot(x - playerSpawn.x, z - playerSpawn.z) < 6.0) continue;
        if (Math.hypot(x - companionSpawn.x, z - companionSpawn.z) < 6.0) continue;
        if (!isClearOfDetachedHouses(x, z, 4.6)) continue;
        if (!isGrassRadiusClear(x, z, 3.0)) continue;
        candidates.push({ x, z });
      }
    }
  }

  // Deterministic Fisher-Yates shuffle
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = candidates[i];
    candidates[i] = candidates[j];
    candidates[j] = tmp;
  }

  const groveCenters: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < candidates.length && groveCenters.length < 28; i++) {
    const c = candidates[i];
    let tooClose = false;
    for (let k = 0; k < groveCenters.length; k++) {
      const dx = groveCenters[k].x - c.x;
      const dz = groveCenters[k].z - c.z;
      if (dx * dx + dz * dz < 16.5 * 16.5) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) groveCenters.push(c);
  }

  const placedTrees: Array<{ x: number; z: number }> = colliders.trees.map((t) => ({ x: t.x, z: t.z }));
  const buckets: Record<
    TreeSpeciesId,
    { matrices: THREE.Matrix4[]; trunkColors: THREE.Color[]; leafColors: THREE.Color[] }
  > = {
    sibipiruna: { matrices: [], trunkColors: [], leafColors: [] },
    oiti: { matrices: [], trunkColors: [], leafColors: [] },
    ipe: { matrices: [], trunkColors: [], leafColors: [] },
    palmeira: { matrices: [], trunkColors: [], leafColors: [] },
  };
  const dummy = new THREE.Object3D();
  let groveTreeCount = 0;

  const tryPlaceTree = (tx: number, tz: number, forcedSpecies?: TreeSpeciesId, scaleBias = 1.0): boolean => {
    if (!grid) return false;
    if (Math.hypot(tx - playerSpawn.x, tz - playerSpawn.z) < 5.5) return false;
    if (Math.hypot(tx - companionSpawn.x, tz - companionSpawn.z) < 5.5) return false;
    if (!isClearOfDetachedHouses(tx, tz, 4.2)) return false;
    if (!isGrassRadiusClear(tx, tz, 2.0)) return false;

    for (let i = 0; i < placedTrees.length; i++) {
      const dx = placedTrees[i].x - tx;
      const dz = placedTrees[i].z - tz;
      if (dx * dx + dz * dz < 3.1 * 3.1) return false;
    }

    const rPick = rand();
    const species: TreeSpeciesId =
      forcedSpecies ||
      (rPick < 0.2 ? 'palmeira' : rPick < 0.45 ? 'ipe' : rPick < 0.72 ? 'oiti' : 'sibipiruna');

    const gy = colliders.groundHeightAt(tx, tz);
    const scale = (0.78 + rand() * 0.44) * scaleBias;
    dummy.position.set(tx, gy, tz);
    dummy.rotation.set((rand() - 0.5) * 0.04, rand() * Math.PI * 2, (rand() - 0.5) * 0.04);
    dummy.scale.set(scale * (0.92 + rand() * 0.16), scale, scale * (0.92 + rand() * 0.16));
    dummy.updateMatrix();

    const barkTint = new THREE.Color().setHSL(0.075 + (rand() - 0.5) * 0.025, 0.18 + rand() * 0.1, 0.85 + rand() * 0.22);
    const leafTint =
      species === 'ipe'
        ? new THREE.Color().setHSL(0.24 + (rand() - 0.5) * 0.03, 0.3, 0.94 + rand() * 0.12)
        : new THREE.Color().setHSL(0.26 + (rand() - 0.5) * 0.04, 0.3 + rand() * 0.08, 0.85 + rand() * 0.2);

    buckets[species].matrices.push(dummy.matrix.clone());
    buckets[species].trunkColors.push(barkTint);
    buckets[species].leafColors.push(leafTint);

    placedTrees.push({ x: tx, z: tz });
    stampBlockedCircle(grid, tx, tz, 0.35 * scale, gy + 4.8 * scale);
    groveTreeCount++;
    return true;
  };

  const shrubMatsA: THREE.Matrix4[] = [];
  const shrubColsA: THREE.Color[] = [];
  const shrubMatsB: THREE.Matrix4[] = [];
  const shrubColsB: THREE.Color[] = [];
  const tuftMats: THREE.Matrix4[] = [];
  const tuftCols: THREE.Color[] = [];

  // Populate Plot_3 plaza accent trees outside walkways
  tryPlaceTree(8.8, -34.2, 'ipe', 0.95);
  tryPlaceTree(39.4, -34.0, 'sibipiruna', 0.98);
  tryPlaceTree(39.6, -9.2, 'ipe', 0.96);
  tryPlaceTree(8.5, -13.5, 'oiti', 0.92);

  // Populate Urban Groves in residential block interiors (reduced/clutter-free on mobileLite)
  if (!mobileLite) {
    for (const gc of groveCenters) {
      const clusterTrees = 2 + Math.floor(rand() * 3); // 2..4 trees per pocket
      for (let t = 0; t < clusterTrees; t++) {
        const ang = (t / clusterTrees) * Math.PI * 2 + rand() * 0.8;
        const dist = t === 0 ? rand() * 1.2 : 3.2 + rand() * 3.0;
        tryPlaceTree(gc.x + Math.cos(ang) * dist, gc.z + Math.sin(ang) * dist);
      }

      // Add 3-5 understory shrubs around each grove pocket
      const shrubTries = 4 + Math.floor(rand() * 3);
      for (let s = 0; s < shrubTries; s++) {
        const ang = rand() * Math.PI * 2;
        const dist = 1.6 + rand() * 4.2;
        const sx = gc.x + Math.cos(ang) * dist;
        const sz = gc.z + Math.sin(ang) * dist;
        if (!isClearOfDetachedHouses(sx, sz, 3.6) || !isGrassRadiusClear(sx, sz, 1.0)) continue;
        const sy = colliders.groundHeightAt(sx, sz) - 0.02;
        const sc = 0.65 + rand() * 0.48;
        dummy.position.set(sx, sy, sz);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(sc * (0.9 + rand() * 0.2), sc, sc * (0.9 + rand() * 0.2));
        dummy.updateMatrix();
        const col = new THREE.Color().setHSL(0.25 + (rand() - 0.5) * 0.05, 0.34, 0.84 + rand() * 0.18);
        if (rand() < 0.55) {
          shrubMatsA.push(dummy.matrix.clone());
          shrubColsA.push(col);
        } else {
          shrubMatsB.push(dummy.matrix.clone());
          shrubColsB.push(col);
        }
      }

      // Add 6-9 grass tufts per grove pocket
      const tuftCount = 6 + Math.floor(rand() * 4);
      for (let g = 0; g < tuftCount; g++) {
        const ang = rand() * Math.PI * 2;
        const dist = 1.0 + rand() * 5.2;
        const gx = gc.x + Math.cos(ang) * dist;
        const gz = gc.z + Math.sin(ang) * dist;
        if (!grid) continue;
        const cell = getGridCell(grid, gx, gz);
        if (cell.surface !== 5 || cell.curb !== 0 || cell.blocked !== 0) continue;
        const gy = colliders.groundHeightAt(gx, gz);
        const sc = 0.8 + rand() * 0.65;
        dummy.position.set(gx, gy, gz);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.85 + rand() * 0.35), sc);
        dummy.updateMatrix();
        tuftMats.push(dummy.matrix.clone());
        tuftCols.push(new THREE.Color().setHSL(0.25 + (rand() - 0.5) * 0.045, 0.36, 0.72 + rand() * 0.22));
      }
    }

    // Dense neighborhood lawn & grassy margin scattering (clear of roads, sidewalks, houses, and spawns)
    if (grid) {
      const maxTotalTufts = maxAnisotropy <= 4 ? 1400 : 3400;
      const lawnCandidates: Array<{ x: number; z: number }> = [];
      for (let z = -172; z <= 172; z += 1.45) {
        for (let x = -172; x <= 172; x += 1.45) {
          const jx = x + (rand() - 0.5) * 1.15;
          const jz = z + (rand() - 0.5) * 1.15;
          if (Math.hypot(jx - playerSpawn.x, jz - playerSpawn.z) < 4.2) continue;
          if (Math.hypot(jx - companionSpawn.x, jz - companionSpawn.z) < 4.2) continue;
          // Keep Plot 3 green futsal court, school courtyard, plaza sand pit, and pilot house clear
          if (jx >= -47.0 && jx <= -17.0 && jz >= -7.0 && jz <= 11.0) continue;
          if (jx >= -48.5 && jx <= -4.5 && jz >= -44.5 && jz <= -6.5) continue;
          if (jx >= 13.5 && jx <= 34.5 && jz >= -31.0 && jz <= -13.5) continue;
          if (jx >= -13.5 && jx <= 3.5 && jz >= 22.0 && jz <= 39.5) continue;
          if (!isClearOfDetachedHouses(jx, jz, 0.65)) continue;
          const cell = getGridCell(grid, jx, jz);
          if (cell.surface !== 5 || cell.curb !== 0 || cell.blocked !== 0 || cell.car !== 0 || cell.preservedBlocked !== 0) {
            continue;
          }
          if (!isGrassRadiusClear(jx, jz, 0.55)) continue;
          lawnCandidates.push({ x: jx, z: jz });
        }
      }

      // Shuffle deterministically so density is evenly organic up to the thermal cap
      for (let i = lawnCandidates.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = lawnCandidates[i];
        lawnCandidates[i] = lawnCandidates[j];
        lawnCandidates[j] = tmp;
      }

      for (let i = 0; i < lawnCandidates.length && tuftMats.length < maxTotalTufts; i++) {
        const lc = lawnCandidates[i];
        const gy = colliders.groundHeightAt(lc.x, lc.z);
        const sc = 0.72 + rand() * 0.72;
        dummy.position.set(lc.x, gy, lc.z);
        dummy.rotation.set((rand() - 0.5) * 0.08, rand() * Math.PI * 2, (rand() - 0.5) * 0.08);
        dummy.scale.set(sc, sc * (0.82 + rand() * 0.42), sc);
        dummy.updateMatrix();
        tuftMats.push(dummy.matrix.clone());
        tuftCols.push(new THREE.Color().setHSL(0.245 + (rand() - 0.5) * 0.05, 0.34 + rand() * 0.08, 0.68 + rand() * 0.24));
      }
    }

    // Add planter shrubs
    for (const ps of planterShrubPositions) {
      dummy.position.set(ps.x, ps.y, ps.z);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(ps.sc, ps.sc, ps.sc);
      dummy.updateMatrix();
      const col = new THREE.Color().setHSL(0.26 + (rand() - 0.5) * 0.04, 0.35, 0.9);
      shrubMatsA.push(dummy.matrix.clone());
      shrubColsA.push(col);
    }
  }

  const attachTreeSpecies = (
    id: TreeSpeciesId,
    geo: { woodGeo: THREE.BufferGeometry; canopyGeo: THREE.BufferGeometry },
    folMat: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null }
  ) => {
    const b = buckets[id];
    if (b.matrices.length === 0) return;
    const woodInst = createInstancedLayer(geo.woodGeo, barkMat, b.matrices, b.trunkColors, castShadows, !mobileLite);
    const leafInst = createInstancedLayer(
      geo.canopyGeo,
      folMat.material,
      b.matrices,
      b.leafColors,
      castShadows,
      !mobileLite,
      castShadows && folMat.depthMaterial ? folMat.depthMaterial : undefined
    );
    woodInst.name = `urban-grove-wood-${id}`;
    leafInst.name = `urban-grove-canopy-${id}`;
    group.add(woodInst, leafInst);
    disposables.push(() => {
      woodInst.dispose();
      leafInst.dispose();
    });
  };

  attachTreeSpecies('sibipiruna', sibiGeo, sibiFoliage);
  attachTreeSpecies('oiti', oitiGeo, oitiFoliage);
  attachTreeSpecies('ipe', ipeGeo, ipeFoliage);
  attachTreeSpecies('palmeira', palmGeo, palmFoliage);

  if (shrubMatsA.length > 0) {
    const instA = createInstancedLayer(shrubGeoA, shrubFoliage.material, shrubMatsA, shrubColsA, false, !mobileLite);
    instA.name = 'urban-grove-shrubs-a';
    group.add(instA);
    disposables.push(() => instA.dispose());
  }
  if (shrubMatsB.length > 0) {
    const instB = createInstancedLayer(shrubGeoB, shrubFoliage.material, shrubMatsB, shrubColsB, false, !mobileLite);
    instB.name = 'urban-grove-shrubs-b';
    group.add(instB);
    disposables.push(() => instB.dispose());
  }
  if (tuftMats.length > 0) {
    const instTuft = createInstancedLayer(tuftGeo, tuftMat, tuftMats, tuftCols, false, !mobileLite);
    instTuft.name = 'urban-grove-grass-tufts';
    group.add(instTuft);
    disposables.push(() => instTuft.dispose());
  }

  return {
    group,
    groveTreeCount,
    shrubCount: shrubMatsA.length + shrubMatsB.length,
    tuftCount: tuftMats.length,
    benchCount,
    lampCount,
    lampPositions,
    lampGlowMat: lampGlowMat as unknown as THREE.MeshStandardMaterial,
    update: (elapsedTime: number) => {
      sharedWindUniform.value = elapsedTime;
    },
    dispose: () => {
      disposables.forEach((fn) => fn());
    },
  };
}
