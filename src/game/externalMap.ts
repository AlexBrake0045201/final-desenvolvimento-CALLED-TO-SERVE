import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ResourceTracker } from './core/ResourceTracker';
import {
  applyDirtGradientShader,
  getAsphaltPbr,
  getBrickPbr,
  getGraniteKerbPbr,
  getRoofTilePbr,
  getSharedArchitecturalTextures,
  getSidewalkPbr,
  getSoilPbr,
} from './materials/pbrCache';
import { ACTOR_RADIUS, isPointBlocked } from './physics';
import { SpatialWorldGrid, WorldColliders } from './types';
import { ExtractedTreeAnchor } from './vegetation';

export const EXTERNAL_MAP_URL =
  'https://raw.githubusercontent.com/AlexBrake0045201/called-to-serve-map/main/residential-neighbourhood-360-x-360-m-9-tiles.glb';

export const EXTERNAL_MAP_BYTES = 26819156;

export interface DetachedHouseSlot {
  id: string;
  plot: string;
  centerX: number;
  centerZ: number;
  width: number;
  depth: number;
  height: number;
  yaw: number;
  variantIndex: number;
  maxFrontExtent: number;
  maxLeftExtent: number;
  maxRightExtent: number;
}

export interface ParkedCarShadowSlot {
  x: number;
  y: number;
  z: number;
  width: number;
  length: number;
  yaw: number;
}

export interface LoadedExternalMap {
  group: THREE.Group;
  colliders: WorldColliders;
  playerSpawn: { x: number; z: number; yaw: number };
  companionSpawn: { x: number; z: number; yaw: number };
  treeAnchors: ExtractedTreeAnchor[];
  detachedHouseSlots: DetachedHouseSlot[];
  parkedCarShadows: ParkedCarShadowSlot[];
  streetLampPositions: Array<{ x: number; y: number; z: number }>;
  nightMaterials: {
    glassMats: THREE.MeshStandardMaterial[];
    streetLensMats: THREE.MeshStandardMaterial[];
  };
  surfaceGrid: Uint8Array;
  tileCount: number;
  meshCount: number;
  dispose: () => void;
}

const GROUND_MATS = new Set([
  'Asphalt',
  'Asphalt patch, darker',
  'Road markings, white',
  'Road markings, yellow',
  'Paving slabs, light',
  'Paving slabs, mid',
  'Paving slabs, warm',
  'Paving bed and joints',
  'Kerbs, granite',
  'Gutter, concrete',
  'Tactile paving, yellow',
  'Concrete (ramps, aprons)',
  'Grass',
  'Play court, green acrylic',
  'Sand pit and safety surface',
  'Cast iron (grates, covers)',
  'Tree pit soil and mulch',
]);

// Sub-parts that should NOT cast extra shadow-map passes (adjacent roofs/walls/car bodies cast shadows)
const NO_SHADOW_CAST_MATS = new Set([
  ...GROUND_MATS,
  'Tyres',
  'Wheel rims, alloy',
  'Headlights',
  'Tail lights',
  'Number plates, blank',
  'Car trim and bumpers, black',
  'Window frames, dark grey',
  'Window frames, white',
  'Window glass',
  'Street light lens, lit',
  'Signal lens, green lit',
  'Signal lens, red lit',
  'Signal lenses, unlit',
  'Pedestrian signal, white lit',
]);

// High canopies / signal lenses do not block pedestrian walking at torso height
const NON_BLOCKING_DECOR_MATS = new Set([
  'Tree foliage',
  'Tree foliage, dark',
  'Tree foliage, light',
  'Street light lens, lit',
  'Signal lens, green lit',
  'Signal lens, red lit',
  'Signal lenses, unlit',
  'Pedestrian signal, white lit',
]);

// Thin poles/hydrants/railings/stripped-tree-bark block walking collision but should not jerk the 3rd-person camera
const THIN_POLE_CAMERA_SKIP = new Set([
  'Street furniture, dark grey metal',
  'Signal poles, galvanised',
  'Hydrants, red',
  'Hydrant caps and markers, yellow',
  'Railings, fire escapes and canopies, black steel',
  'Tree bark',
]);

const FOLIAGE_MATS = new Set([
  'Tree foliage',
  'Tree foliage, dark',
  'Tree foliage, light',
]);

const CAR_MATS = new Set([
  'Car paint, blue',
  'Car paint, graphite',
  'Car paint, red',
  'Car paint, silver',
  'Car paint, white',
  'Car glass, tinted',
  'Car trim and bumpers, black',
  'Tyres',
  'Wheel rims, alloy',
]);

const CAR_HIDE_MATS = new Set([
  ...CAR_MATS,
  'Headlights',
  'Tail lights',
  'Number plates, blank',
]);

const PLOT3_PILOT_LOT_STRIP_MATS = new Set([
  'Hedges',
  'Garden fences, stained timber',
]);

const PLOT3_PILOT_STRIP_MATS = new Set([
  'House walls, pale grey',
  'Roof slates, dark grey',
  'Window frames, dark grey',
  'Window frames, white',
  'Window glass',
  'Doors, dark timber',
  'Garage doors, white',
  'Brick, red',
  ...PLOT3_PILOT_LOT_STRIP_MATS,
]);

/**
 * Removes only House 1 structural triangles and its lot fences/hedges in Plot_3 after
 * spatialGrid & radar rasterization, cloning geometry so shared geometries on other houses/plots remain intact.
 */
function stripPlot3PilotHouseTriangles(
  rawScene: THREE.Object3D,
  uniqueGeos: Set<THREE.BufferGeometry>
): void {
  const replacedGeos = new Set<THREE.BufferGeometry>();

  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    if (!mesh.name.startsWith('Plot_3')) return;

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const hasLotFenceOrHedge = mats.some((m) => PLOT3_PILOT_LOT_STRIP_MATS.has(m?.name || ''));
    const hasHouseMat = mats.some((m) => PLOT3_PILOT_STRIP_MATS.has(m?.name || ''));
    if (!hasHouseMat) return;

    const geo = mesh.geometry;
    const pos = geo?.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) return;

    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) return;

    const mw = mesh.matrixWorld;
    const keptTris: number[] = [];
    let removedCount = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      _vA.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(mw);

      const cx = (_vA.x + _vB.x + _vC.x) / 3;
      const cz = (_vA.z + _vB.z + _vC.z) / 3;
      const triMaxY = Math.max(_vA.y, _vB.y, _vC.y);

      const isHedge = mats.some((m) => m?.name === 'Hedges');
      const inBounds = hasLotFenceOrHedge
        ? cx >= -14.4 &&
          cx <= 4.6 &&
          cz >= 21.5 &&
          (cz <= 41.2 || (isHedge && cx <= -11.6 && cz <= 45.2)) &&
          triMaxY >= 0.43
        : cx >= -11.95 && cx <= 4.25 && cz >= 29.65 && cz <= 40.95 && triMaxY >= 0.43;

      if (inBounds) {
        removedCount++;
      } else {
        keptTris.push(t);
      }
    }

    if (removedCount === 0) return;

    if (keptTris.length === 0) {
      mesh.visible = false;
      replacedGeos.add(geo);
      return;
    }

    const newGeo = geo.clone();
    if (idx) {
      const IndexCtor = pos.count > 65535 ? Uint32Array : Uint16Array;
      const newIndices = new IndexCtor(keptTris.length * 3);
      for (let k = 0; k < keptTris.length; k++) {
        const srcT = keptTris[k];
        newIndices[k * 3] = idx.getX(srcT * 3);
        newIndices[k * 3 + 1] = idx.getX(srcT * 3 + 1);
        newIndices[k * 3 + 2] = idx.getX(srcT * 3 + 2);
      }
      newGeo.setIndex(new THREE.BufferAttribute(newIndices, 1));
    } else {
      for (const attrName of Object.keys(newGeo.attributes)) {
        const attr = newGeo.attributes[attrName] as THREE.BufferAttribute;
        const itemSize = attr.itemSize;
        const ArrCtor = attr.array.constructor as new (len: number) => THREE.TypedArray;
        const newArr = new ArrCtor(keptTris.length * 3 * itemSize);
        const srcArr = attr.array;
        for (let k = 0; k < keptTris.length; k++) {
          const srcT = keptTris[k];
          for (let v = 0; v < 3; v++) {
            const srcBase = (srcT * 3 + v) * itemSize;
            const dstBase = (k * 3 + v) * itemSize;
            for (let c = 0; c < itemSize; c++) {
              newArr[dstBase + c] = srcArr[srcBase + c];
            }
          }
        }
        newGeo.setAttribute(
          attrName,
          new THREE.BufferAttribute(newArr, itemSize, attr.normalized)
        );
      }
    }

    newGeo.computeBoundingBox();
    newGeo.computeBoundingSphere();
    mesh.geometry = newGeo;
    uniqueGeos.add(newGeo);
    replacedGeos.add(geo);
  });

  if (replacedGeos.size > 0) {
    const stillUsed = new Set<THREE.BufferGeometry>();
    rawScene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && (obj as THREE.Mesh).geometry) {
        stillUsed.add((obj as THREE.Mesh).geometry);
      }
    });
    for (const oldGeo of replacedGeos) {
      if (!stillUsed.has(oldGeo)) {
        uniqueGeos.delete(oldGeo);
        oldGeo.dispose();
      }
    }
  }
}

const DETACHED_PLOT_PREFIX_RE = /^Plot_(0|0_1|2|2_1|3|4|4_1)_-_/i;

const DETACHED_LOT_STRIP_MATS = new Set([
  'Hedges',
  'Garden fences, stained timber',
]);

// Everything in Plot_0/2/3/4 NOT in this preserve set (e.g. walls, roofs, tiles, gables, fascia,
// trim, windows, doors, garages, red brick chimneys, fences, hedges) is stripped inside house OBBs.
const DETACHED_PRESERVE_MATS = new Set([
  'Asphalt',
  'Asphalt patch, darker',
  'Road markings, white',
  'Road markings, yellow',
  'Paving slabs, light',
  'Paving slabs, mid',
  'Paving slabs, warm',
  'Paving bed and joints',
  'Kerbs, granite',
  'Gutter, concrete',
  'Tactile paving, yellow',
  'Concrete (ramps, aprons)',
  'Grass',
  'Play court, green acrylic',
  'Sand pit and safety surface',
  'Cast iron (grates, covers)',
  'Tree pit soil and mulch',
  'Tree bark',
  'Tree foliage',
  'Tree foliage, dark',
  'Tree foliage, light',
  ...CAR_MATS,
  'Headlights',
  'Tail lights',
  'Number plates, blank',
  'Street furniture, dark grey metal',
  'Signal poles, galvanised',
  'Hydrants, red',
  'Hydrant caps and markers, yellow',
  'Stainless steel',
  'Bench slats, hardwood',
  'Playground, blue',
  'Playground, red',
  'Playground, yellow',
  // Plot_3 commercial strip buildings & plaza accessories
  'Brick, brown',
  'Brick, buff',
  'Awning fabric, red and cream',
  'Shop fittings',
  'Shop glazing (alpha-blended)',
  'Sign fascia, dark green (blank)',
  'Railings, fire escapes and canopies, black steel',
]);

interface SlotStripBox {
  slot: DetachedHouseSlot;
  cosYaw: number;
  sinYaw: number;
}

function collectComponentCentroids(
  mesh: THREE.Mesh,
  out: Array<{ cx: number; cz: number }>
): void {
  const geo = mesh.geometry;
  const pos = geo?.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return;
  const idx = geo.index;
  const vCount = pos.count;
  const parent = new Int32Array(vCount);
  for (let i = 0; i < vCount; i++) parent[i] = i;

  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const vMap = new Map<string, number>();
  for (let i = 0; i < vCount; i++) {
    const k = `${Math.round(pos.getX(i) * 100)},${Math.round(pos.getY(i) * 100)},${Math.round(pos.getZ(i) * 100)}`;
    const ex = vMap.get(k);
    if (ex !== undefined) unite(ex, i);
    else vMap.set(k, i);
  }

  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vCount / 3);
  for (let t = 0; t < triCount; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3;
    const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    unite(a, b);
    unite(a, c);
  }

  const comps = new Map<number, { sx: number; sz: number; n: number }>();
  const mw = mesh.matrixWorld;
  for (let i = 0; i < vCount; i++) {
    const r = find(i);
    _vA.fromBufferAttribute(pos, i).applyMatrix4(mw);
    let comp = comps.get(r);
    if (!comp) {
      comp = { sx: 0, sz: 0, n: 0 };
      comps.set(r, comp);
    }
    comp.sx += _vA.x;
    comp.sz += _vA.z;
    comp.n++;
  }
  for (const c of comps.values()) {
    out.push({ cx: c.sx / c.n, cz: c.sz / c.n });
  }
}

/**
 * Extracts oriented bounding boxes (OBBs) for all isolated detached houses in Plot_0/2/3/4
 * (excluding Plot_3 House 1 Pilot House, Plot_3 commercial buildings, and Plot_1 row blocks),
 * determines exact front yaw via GLB doors/garages/stoops + street curb probes, computes safe
 * sidewalk/asphalt setbacks, and strips all original house architectural triangles cleanly.
 */
function extractAndStripDetachedHouses(
  rawScene: THREE.Object3D,
  uniqueGeos: Set<THREE.BufferGeometry>,
  curbGrid: Uint8Array,
  carGrid: Uint8Array,
  gridMinX: number,
  gridMinZ: number,
  cellSize: number,
  cols: number,
  rows: number
): DetachedHouseSlot[] {
  interface RawHouseComp {
    plot: string;
    cx: number;
    cz: number;
    minY: number;
    maxY: number;
    angleRad: number;
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
    wU: number;
    dV: number;
  }

  const rawMains: RawHouseComp[] = [];
  const stoops: Array<{ cx: number; cz: number }> = [];
  const doorAnchors: Array<{ cx: number; cz: number }> = [];
  const garageAnchors: Array<{ cx: number; cz: number }> = [];

  // 1. Connected-component extraction over residential walls, doors, garages & stoops
  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const prefixMatch = mesh.name.match(DETACHED_PLOT_PREFIX_RE);
    if (!prefixMatch) return;

    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const matName = mat?.name || '';
    if (matName.startsWith('Doors')) {
      collectComponentCentroids(mesh, doorAnchors);
      return;
    }
    if (matName.startsWith('Garage')) {
      collectComponentCentroids(mesh, garageAnchors);
      return;
    }
    if (!matName.startsWith('House walls')) return;

    const plot = `Plot_${prefixMatch[1]}`;
    const geo = mesh.geometry;
    const pos = geo?.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos || pos.count < 3) return;

    const idx = geo.index;
    const vCount = pos.count;
    const parent = new Int32Array(vCount);
    for (let i = 0; i < vCount; i++) parent[i] = i;

    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const unite = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const vMap = new Map<string, number>();
    for (let i = 0; i < vCount; i++) {
      const k = `${Math.round(pos.getX(i) * 100)},${Math.round(pos.getY(i) * 100)},${Math.round(pos.getZ(i) * 100)}`;
      const ex = vMap.get(k);
      if (ex !== undefined) unite(ex, i);
      else vMap.set(k, i);
    }

    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vCount / 3);
    for (let t = 0; t < triCount; t++) {
      const a = idx ? idx.getX(t * 3) : t * 3;
      const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      unite(a, b);
      unite(a, c);
    }

    const comps = new Map<number, number[]>();
    for (let i = 0; i < vCount; i++) {
      const r = find(i);
      let list = comps.get(r);
      if (!list) {
        list = [];
        comps.set(r, list);
      }
      list.push(i);
    }

    const mw = mesh.matrixWorld;
    const bins = new Float64Array(90);

    for (const verts of comps.values()) {
      const vset = new Set(verts);
      let minY = Infinity;
      let maxY = -Infinity;
      let sx = 0;
      let sz = 0;

      for (const vi of verts) {
        _vA.fromBufferAttribute(pos, vi).applyMatrix4(mw);
        minY = Math.min(minY, _vA.y);
        maxY = Math.max(maxY, _vA.y);
        sx += _vA.x;
        sz += _vA.z;
      }

      if (maxY - minY < 0.6) {
        stoops.push({ cx: sx / verts.length, cz: sz / verts.length });
        continue;
      }

      // Compute dominant horizontal edge orientation in [0, 90) degrees for OBB alignment
      bins.fill(0);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        if (!vset.has(i0)) continue;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const pts = [i0, i1, i2];
        for (let e = 0; e < 3; e++) {
          _vA.fromBufferAttribute(pos, pts[e]).applyMatrix4(mw);
          _vB.fromBufferAttribute(pos, pts[(e + 1) % 3]).applyMatrix4(mw);
          const dx = _vB.x - _vA.x;
          const dz = _vB.z - _vA.z;
          const len = Math.hypot(dx, dz);
          if (len > 0.5 && Math.abs(_vB.y - _vA.y) < 0.2) {
            let deg = ((Math.atan2(dz, dx) * 180) / Math.PI) % 90;
            if (deg < 0) deg += 90;
            bins[Math.round(deg) % 90] += len;
          }
        }
      }

      let bestDeg = 0;
      let bestW = 0;
      for (let d = 0; d < 90; d++) {
        if (bins[d] > bestW) {
          bestW = bins[d];
          bestDeg = d;
        }
      }

      const rad = (bestDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      let uMin = Infinity;
      let uMax = -Infinity;
      let vMin = Infinity;
      let vMax = -Infinity;

      for (const vi of verts) {
        _vA.fromBufferAttribute(pos, vi).applyMatrix4(mw);
        const u = _vA.x * cos + _vA.z * sin;
        const v = -_vA.x * sin + _vA.z * cos;
        uMin = Math.min(uMin, u);
        uMax = Math.max(uMax, u);
        vMin = Math.min(vMin, v);
        vMax = Math.max(vMax, v);
      }

      const wU = uMax - uMin;
      const dV = vMax - vMin;
      const uMid = (uMin + uMax) * 0.5;
      const vMid = (vMin + vMax) * 0.5;
      const cx = uMid * cos - vMid * sin;
      const cz = uMid * sin + vMid * cos;

      // Keep main detached house bodies (min side >= 7.5 m, major side >= 12 m)
      if (Math.min(wU, dV) < 7.5 || Math.max(wU, dV) < 12.0) continue;

      // Exclude Plot_3 House 1 Pilot House already replaced
      if (plot === 'Plot_3' && cx >= -12.5 && cx <= 4.6 && cz >= 29.5 && cz <= 41.2) {
        continue;
      }

      rawMains.push({
        plot,
        cx,
        cz,
        minY,
        maxY,
        angleRad: rad,
        uMin,
        uMax,
        vMin,
        vMax,
        wU,
        dV,
      });
    }
  });

  // Sort deterministically by plot + position for consistent palette assignment
  rawMains.sort((a, b) => a.plot.localeCompare(b.plot) || a.cx - b.cx || a.cz - b.cz);

  const getCurb = (wx: number, wz: number): number => {
    const gx = Math.floor((wx - gridMinX) / cellSize);
    const gz = Math.floor((wz - gridMinZ) / cellSize);
    if (gx < 0 || gx >= cols || gz < 0 || gz >= rows) return 1;
    return curbGrid[gz * cols + gx];
  };

  const getCar = (wx: number, wz: number): number => {
    const gx = Math.floor((wx - gridMinX) / cellSize);
    const gz = Math.floor((wz - gridMinZ) / cellSize);
    if (gx < 0 || gx >= cols || gz < 0 || gz >= rows) return 0;
    return carGrid[gz * cols + gx];
  };

  const probeStreetScore = (cx: number, cz: number, nx: number, nz: number, halfD: number): number => {
    let score = 0;
    for (let dist = halfD + 1.0; dist <= halfD + 15.0; dist += 1.0) {
      const c = getCurb(cx + nx * dist, cz + nz * dist);
      if (c === 1) score += 2.0; // Asphalt street / kerb
      else if (c === 2) score += 1.2; // Paving sidewalk
    }
    return score;
  };

  const countFootprint5x5Overlaps = (
    cx: number,
    cz: number,
    yawRad: number,
    w: number,
    d: number
  ): number => {
    const cy = Math.cos(yawRad);
    const sy = Math.sin(yawRad);
    const halfSpanX = w * 0.5 + 0.56;
    const minZ = -d * 0.5 - 0.5;
    const maxZ = d * 0.5 + 1.62;
    let hits = 0;
    for (let ix = 0; ix < 5; ix++) {
      const lx = -halfSpanX + (ix / 4) * (halfSpanX * 2);
      for (let iz = 0; iz < 5; iz++) {
        const lz = minZ + (iz / 4) * (maxZ - minZ);
        const wx = cx + lx * cy + lz * sy;
        const wz = cz - lx * sy + lz * cy;
        if (getCurb(wx, wz) > 0 || getCar(wx, wz) > 0) hits++;
      }
    }
    return hits;
  };

  // 2. Score all 4 orthogonal OBB rotations using GLB doors/garages/stoops, street proximity, & 5x5 grid clearance
  const slots: DetachedHouseSlot[] = [];
  const stripBoxes: SlotStripBox[] = [];

  rawMains.forEach((h, idx) => {
    const cos = Math.cos(h.angleRad);
    const sin = Math.sin(h.angleRad);

    const candidates = [
      { nx: -sin, nz: cos, w: h.wU, d: h.dV },
      { nx: sin, nz: -cos, w: h.wU, d: h.dV },
      { nx: cos, nz: sin, w: h.dV, d: h.wU },
      { nx: -cos, nz: -sin, w: h.dV, d: h.wU },
    ];

    const centerCurb = getCurb(h.cx, h.cz);
    let bestCand = candidates[0];
    let bestScore = -Infinity;

    for (const c of candidates) {
      const cYaw = Math.atan2(c.nx, c.nz);
      const cy = Math.cos(cYaw);
      const sy = Math.sin(cYaw);
      const halfW = c.w * 0.5;
      const halfD = c.d * 0.5;
      let score = 0;

      for (const dr of doorAnchors) {
        const dx = dr.cx - h.cx;
        const dz = dr.cz - h.cz;
        if (dx * dx + dz * dz > 144) continue;
        const lx = dx * cy - dz * sy;
        const lz = dx * sy + dz * cy;
        if (Math.abs(lx) <= halfW + 1.2 && lz >= halfD * 0.45 && lz <= halfD + 1.8) {
          score += 18;
        }
      }
      for (const ga of garageAnchors) {
        const dx = ga.cx - h.cx;
        const dz = ga.cz - h.cz;
        if (dx * dx + dz * dz > 144) continue;
        const lx = dx * cy - dz * sy;
        const lz = dx * sy + dz * cy;
        if (Math.abs(lx) <= halfW + 1.2 && lz >= halfD * 0.25 && lz <= halfD + 1.6) {
          score += 14;
        }
      }
      for (const st of stoops) {
        const dx = st.cx - h.cx;
        const dz = st.cz - h.cz;
        if (dx * dx + dz * dz > 144) continue;
        const lx = dx * cy - dz * sy;
        const lz = dx * sy + dz * cy;
        if (Math.abs(lx) <= halfW + 1.5 && lz >= halfD * 0.65 && lz <= halfD + 2.8) {
          score += 8;
        }
      }

      score += probeStreetScore(h.cx, h.cz, c.nx, c.nz, halfD) * 0.45;
      if (centerCurb === 0) {
        const overlaps5x5 = countFootprint5x5Overlaps(h.cx, h.cz, cYaw, c.w, c.d);
        score -= overlaps5x5 * 3.5;
      }
      if (score > bestScore) {
        bestScore = score;
        bestCand = c;
      }
    }

    const yaw = Math.atan2(bestCand.nx, bestCand.nz);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Measure safe distance to sidewalk paving or asphalt curb along the front corridor
    let maxFrontExtent = 16.0;
    const frontScanHalfW = Math.min(bestCand.w * 0.36, 5.2);
    const startZ = Math.max(0.5, bestCand.d * 0.5 - 0.5);
    let startedOnAsphalt = false;
    {
      for (let lx = -frontScanHalfW; lx <= frontScanHalfW; lx += 0.5) {
        if (getCurb(h.cx + lx * cosY + startZ * sinY, h.cz - lx * sinY + startZ * cosY) === 1) {
          startedOnAsphalt = true;
          break;
        }
      }
    }
    for (let lz = startZ; lz <= 16.0; lz += 0.25) {
      let hit = false;
      for (let lx = -frontScanHalfW; lx <= frontScanHalfW; lx += 0.5) {
        const c = getCurb(h.cx + lx * cosY + lz * sinY, h.cz - lx * sinY + lz * cosY);
        if (startedOnAsphalt ? c === 2 : c > 0) {
          hit = true;
          break;
        }
      }
      if (hit) {
        maxFrontExtent = lz;
        break;
      }
    }

    let maxLeftExtent = 12.0;
    let maxRightExtent = 12.0;
    if (centerCurb === 0) {
      const sideEndZ = Math.min(maxFrontExtent - 0.1, bestCand.d * 0.5 + 4.8);
      const startSide = Math.max(3.0, bestCand.w * 0.35);
      for (let dist = startSide; dist <= 12.0; dist += 0.25) {
        let hitL = false;
        let hitR = false;
        for (let lz = -bestCand.d * 0.5 - 0.3; lz <= sideEndZ; lz += 0.5) {
          if (!hitL && getCurb(h.cx - dist * cosY + lz * sinY, h.cz + dist * sinY + lz * cosY) > 0) {
            hitL = true;
          }
          if (!hitR && getCurb(h.cx + dist * cosY + lz * sinY, h.cz - dist * sinY + lz * cosY) > 0) {
            hitR = true;
          }
          if (hitL && hitR) break;
        }
        if (hitL && maxLeftExtent === 12.0) maxLeftExtent = dist;
        if (hitR && maxRightExtent === 12.0) maxRightExtent = dist;
        if (maxLeftExtent < 12.0 && maxRightExtent < 12.0) break;
      }
    }

    const slot: DetachedHouseSlot = {
      id: `${h.plot}_house_${idx}`,
      plot: h.plot,
      centerX: h.cx,
      centerZ: h.cz,
      width: bestCand.w,
      depth: bestCand.d,
      height: Math.max(2.8, h.maxY - h.minY),
      yaw,
      variantIndex: idx,
      maxFrontExtent,
      maxLeftExtent,
      maxRightExtent,
    };
    slots.push(slot);
    stripBoxes.push({
      slot,
      cosYaw: cosY,
      sinYaw: sinY,
    });
  });

  if (stripBoxes.length === 0) return slots;

  // 3. Strip original GLB triangles inside each detected slot's OBB
  const replacedGeos = new Set<THREE.BufferGeometry>();

  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    if (!DETACHED_PLOT_PREFIX_RE.test(mesh.name)) return;

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const isConcreteStoop = mats.some((m) => (m?.name || '') === 'Concrete (ramps, aprons)');
    const isLotDecor = mats.some((m) => DETACHED_LOT_STRIP_MATS.has(m?.name || ''));
    const isHouseStruct =
      !isConcreteStoop &&
      !isLotDecor &&
      mats.some((m) => {
        const name = m?.name || '';
        return name.length > 0 && !DETACHED_PRESERVE_MATS.has(name);
      });
    if (!isHouseStruct && !isLotDecor && !isConcreteStoop) return;

    const geo = mesh.geometry;
    const pos = geo?.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) return;

    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) return;

    const mw = mesh.matrixWorld;
    const keptTris: number[] = [];
    let removedCount = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      _vA.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(mw);

      const cx = (_vA.x + _vB.x + _vC.x) / 3;
      const cz = (_vA.z + _vB.z + _vC.z) / 3;
      const triMaxY = Math.max(_vA.y, _vB.y, _vC.y);

      let strip = false;
      const minYThresh = isConcreteStoop ? 0.44 : isLotDecor ? 0.42 : 0.38;
      if (triMaxY >= minYThresh) {
        for (let s = 0; s < stripBoxes.length; s++) {
          const sb = stripBoxes[s];
          const sl = sb.slot;
          const dx = cx - sl.centerX;
          const dz = cz - sl.centerZ;
          if (dx * dx + dz * dz > 576) continue;

          const lx = dx * sb.cosYaw - dz * sb.sinYaw;
          const lz = dx * sb.sinYaw + dz * sb.cosYaw;

          if (isLotDecor) {
            if (
              Math.abs(lx) <= sl.width * 0.5 + 6.8 &&
              lz >= -sl.depth * 0.5 - 8.5 &&
              lz <= sl.depth * 0.5 + 6.5
            ) {
              strip = true;
              break;
            }
          } else if (isConcreteStoop) {
            // Strip only raised 0.16m GLB front stoop blocks (preserve flat 0.40..0.42 driveways)
            if (
              Math.abs(lx) <= sl.width * 0.5 + 0.9 &&
              lz >= -sl.depth * 0.5 - 0.5 &&
              lz <= sl.depth * 0.5 + 2.8
            ) {
              strip = true;
              break;
            }
          } else {
            if (
              triMaxY <= 0.4 + sl.height + 2.5 &&
              Math.abs(lx) <= sl.width * 0.5 + 1.65 &&
              lz >= -sl.depth * 0.5 - 1.65 &&
              lz <= sl.depth * 0.5 + 3.85
            ) {
              strip = true;
              break;
            }
          }
        }
      }

      if (strip) {
        removedCount++;
      } else {
        keptTris.push(t);
      }
    }

    if (removedCount === 0) return;

    if (keptTris.length === 0) {
      mesh.visible = false;
      replacedGeos.add(geo);
      return;
    }

    const newGeo = geo.clone();
    if (idx) {
      const IndexCtor = pos.count > 65535 ? Uint32Array : Uint16Array;
      const newIndices = new IndexCtor(keptTris.length * 3);
      for (let k = 0; k < keptTris.length; k++) {
        const srcT = keptTris[k];
        newIndices[k * 3] = idx.getX(srcT * 3);
        newIndices[k * 3 + 1] = idx.getX(srcT * 3 + 1);
        newIndices[k * 3 + 2] = idx.getX(srcT * 3 + 2);
      }
      newGeo.setIndex(new THREE.BufferAttribute(newIndices, 1));
    } else {
      for (const attrName of Object.keys(newGeo.attributes)) {
        const attr = newGeo.attributes[attrName] as THREE.BufferAttribute;
        const itemSize = attr.itemSize;
        const ArrCtor = attr.array.constructor as new (len: number) => THREE.TypedArray;
        const newArr = new ArrCtor(keptTris.length * 3 * itemSize);
        const srcArr = attr.array;
        for (let k = 0; k < keptTris.length; k++) {
          const srcT = keptTris[k];
          for (let v = 0; v < 3; v++) {
            const srcBase = (srcT * 3 + v) * itemSize;
            const dstBase = (k * 3 + v) * itemSize;
            for (let c = 0; c < itemSize; c++) {
              newArr[dstBase + c] = srcArr[srcBase + c];
            }
          }
        }
        newGeo.setAttribute(attrName, new THREE.BufferAttribute(newArr, itemSize, attr.normalized));
      }
    }

    newGeo.computeBoundingBox();
    newGeo.computeBoundingSphere();
    mesh.geometry = newGeo;
    uniqueGeos.add(newGeo);
    replacedGeos.add(geo);
  });

  if (replacedGeos.size > 0) {
    const stillUsed = new Set<THREE.BufferGeometry>();
    rawScene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && (obj as THREE.Mesh).geometry) {
        stillUsed.add((obj as THREE.Mesh).geometry);
      }
    });
    for (const oldGeo of replacedGeos) {
      if (!stillUsed.has(oldGeo)) {
        uniqueGeos.delete(oldGeo);
        oldGeo.dispose();
      }
    }
  }

  return slots;
}

const ROAD_ZFIGHT_STRIP_MATS = new Set([
  'Concrete (ramps, aprons)',
  'Paving slabs, light',
  'Paving slabs, mid',
  'Paving slabs, warm',
  'Paving bed and joints',
]);

/**
 * Removes duplicate GLB driveway/apron/slab horizontal triangles (non-Asphalt) sitting flush
 * with ground over asphalt road cells (`curbGrid === 1 && surfaceGrid <= 3`), eliminating
 * gray striped Z-fighting next to detached houses. Also strips the two opaque placeholder
 * railing slabs on Plot_3's green play court so `urbanLife.ts` can render a real chain-link fence.
 */
function stripRoadZFightingAndCourtPlaceholders(
  rawScene: THREE.Object3D,
  uniqueGeos: Set<THREE.BufferGeometry>,
  curbGrid: Uint8Array,
  surfaceGrid: Uint8Array,
  groundY: Float32Array,
  gridMinX: number,
  gridMinZ: number,
  cellSize: number,
  cols: number,
  rows: number
): void {
  const isRoadCell = (wx: number, wz: number): boolean => {
    const gx = Math.floor((wx - gridMinX) / cellSize);
    const gz = Math.floor((wz - gridMinZ) / cellSize);
    if (gx < 0 || gx >= cols || gz < 0 || gz >= rows) return false;
    const cid = gz * cols + gx;
    return curbGrid[cid] === 1 && surfaceGrid[cid] <= 3;
  };

  const sampleGroundY = (wx: number, wz: number): number => {
    const gx = Math.max(0, Math.min(cols - 1, Math.floor((wx - gridMinX) / cellSize)));
    const gz = Math.max(0, Math.min(rows - 1, Math.floor((wz - gridMinZ) / cellSize)));
    return groundY[gz * cols + gx];
  };

  const replacedGeos = new Set<THREE.BufferGeometry>();

  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const matName = mats[0]?.name || '';

    const isPlotApronMesh =
      mesh.name.startsWith('Plot_') && mats.some((m) => ROAD_ZFIGHT_STRIP_MATS.has(m?.name || ''));
    const isPlot3CourtPlaceholder =
      mesh.name.startsWith('Plot_3') &&
      matName === 'Railings, fire escapes and canopies, black steel';

    if (!isPlotApronMesh && !isPlot3CourtPlaceholder) return;

    const geo = mesh.geometry;
    const pos = geo?.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) return;
    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) return;

    const mw = mesh.matrixWorld;
    const keptTris: number[] = [];
    let removedCount = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      _vA.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(mw);

      const cx = (_vA.x + _vB.x + _vC.x) / 3;
      const cy = (_vA.y + _vB.y + _vC.y) / 3;
      const cz = (_vA.z + _vB.z + _vC.z) / 3;

      let strip = false;
      if (isPlot3CourtPlaceholder) {
        if (cx >= -46.2 && cx <= -17.8 && cz >= -6.2 && cz <= 10.2) {
          strip = true;
        }
      } else if (isPlotApronMesh) {
        const localGY = sampleGroundY(cx, cz);
        const nearGround =
          Math.abs(cy - localGY) < 0.06 ||
          Math.abs(cy - 0.4) < 0.06 ||
          Math.abs(cy - 0.25) < 0.06;
        if (nearGround) {
          const abX = (_vA.x + _vB.x) * 0.5;
          const abZ = (_vA.z + _vB.z) * 0.5;
          const bcX = (_vB.x + _vC.x) * 0.5;
          const bcZ = (_vB.z + _vC.z) * 0.5;
          const caX = (_vC.x + _vA.x) * 0.5;
          const caZ = (_vC.z + _vA.z) * 0.5;
          if (
            isRoadCell(cx, cz) ||
            isRoadCell(_vA.x, _vA.z) ||
            isRoadCell(_vB.x, _vB.z) ||
            isRoadCell(_vC.x, _vC.z) ||
            isRoadCell(abX, abZ) ||
            isRoadCell(bcX, bcZ) ||
            isRoadCell(caX, caZ)
          ) {
            strip = true;
          }
        }
      }

      if (strip) {
        removedCount++;
      } else {
        keptTris.push(t);
      }
    }

    if (removedCount === 0) return;
    if (keptTris.length === 0) {
      mesh.visible = false;
      replacedGeos.add(geo);
      return;
    }

    const newGeo = geo.clone();
    if (idx) {
      const IndexCtor = pos.count > 65535 ? Uint32Array : Uint16Array;
      const newIndices = new IndexCtor(keptTris.length * 3);
      for (let k = 0; k < keptTris.length; k++) {
        const srcT = keptTris[k];
        newIndices[k * 3] = idx.getX(srcT * 3);
        newIndices[k * 3 + 1] = idx.getX(srcT * 3 + 1);
        newIndices[k * 3 + 2] = idx.getX(srcT * 3 + 2);
      }
      newGeo.setIndex(new THREE.BufferAttribute(newIndices, 1));
    } else {
      for (const attrName of Object.keys(newGeo.attributes)) {
        const attr = newGeo.attributes[attrName] as THREE.BufferAttribute;
        const itemSize = attr.itemSize;
        const ArrCtor = attr.array.constructor as new (len: number) => THREE.TypedArray;
        const newArr = new ArrCtor(keptTris.length * 3 * itemSize);
        const srcArr = attr.array;
        for (let k = 0; k < keptTris.length; k++) {
          const srcT = keptTris[k];
          for (let v = 0; v < 3; v++) {
            const srcBase = (srcT * 3 + v) * itemSize;
            const dstBase = (k * 3 + v) * itemSize;
            for (let c = 0; c < itemSize; c++) {
              newArr[dstBase + c] = srcArr[srcBase + c];
            }
          }
        }
        newGeo.setAttribute(attrName, new THREE.BufferAttribute(newArr, itemSize, attr.normalized));
      }
    }

    newGeo.computeBoundingBox();
    newGeo.computeBoundingSphere();
    mesh.geometry = newGeo;
    uniqueGeos.add(newGeo);
    replacedGeos.add(geo);
  });

  if (replacedGeos.size > 0) {
    const stillUsed = new Set<THREE.BufferGeometry>();
    rawScene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && (obj as THREE.Mesh).geometry) {
        stillUsed.add((obj as THREE.Mesh).geometry);
      }
    });
    for (const oldGeo of replacedGeos) {
      if (!stillUsed.has(oldGeo)) {
        uniqueGeos.delete(oldGeo);
        oldGeo.dispose();
      }
    }
  }
}

// Palette codes (RGBA) for the pre-baked top-down Minimap radar canvas
const PALETTE_RGBA: ReadonlyArray<[number, number, number, number]> = [
  [18, 22, 29, 255],   // 0: empty / out of bounds
  [28, 34, 42, 255],   // 1: asphalt road
  [226, 232, 240, 255],// 2: road markings white
  [234, 179, 8, 255],  // 3: road markings yellow
  [54, 62, 74, 255],   // 4: sidewalk / paving slabs / kerb / apron
  [40, 78, 52, 255],   // 5: grass / park
  [33, 96, 68, 255],   // 6: play court green
  [124, 108, 82, 255], // 7: sand pit
  [100, 116, 139, 255],// 8: parked cars
  [66, 90, 70, 255],   // 9: garden fences / hedges
  [140, 76, 62, 255],  // 10: roof terracotta
  [112, 83, 66, 255],  // 11: roof brown
  [74, 83, 98, 255],   // 12: roof slates dark grey
  [136, 128, 118, 255],// 13: building walls / trim / playground
];

function groundPaletteForMat(matName: string): number {
  if (matName === 'Road markings, white') return 2;
  if (matName === 'Road markings, yellow' || matName === 'Tactile paving, yellow') return 3;
  if (matName === 'Grass' || matName === 'Tree pit soil and mulch') return 5;
  if (matName === 'Play court, green acrylic') return 6;
  if (matName === 'Sand pit and safety surface') return 7;
  if (
    matName === 'Paving slabs, light' ||
    matName === 'Paving slabs, mid' ||
    matName === 'Paving slabs, warm' ||
    matName === 'Paving bed and joints' ||
    matName === 'Kerbs, granite' ||
    matName === 'Concrete (ramps, aprons)'
  ) {
    return 4;
  }
  return 1; // Asphalt / patch / gutter / cast iron
}

function topPaletteForMat(matName: string): number {
  if (CAR_MATS.has(matName)) return 8;
  if (matName === 'Garden fences, stained timber' || matName === 'Hedges') return 9;
  if (matName === 'Roof tiles, terracotta') return 10;
  if (matName === 'Roof shingles, brown') return 11;
  if (matName === 'Roof slates, dark grey') return 12;
  return 13;
}

function pointInTri2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number
): boolean {
  const v0x = cx - ax;
  const v0z = cz - az;
  const v1x = bx - ax;
  const v1z = bz - az;
  const v2x = px - ax;
  const v2z = pz - az;
  const d00 = v0x * v0x + v0z * v0z;
  const d01 = v0x * v1x + v0z * v1z;
  const d02 = v0x * v2x + v0z * v2z;
  const d11 = v1x * v1x + v1z * v1z;
  const d12 = v1x * v2x + v1z * v2z;
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) < 1e-10) return false;
  const inv = 1 / denom;
  const u = (d11 * d02 - d01 * d12) * inv;
  const v = (d00 * d12 - d01 * d02) * inv;
  return u >= -0.02 && v >= -0.02 && u + v <= 1.02;
}

function distToSegSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  let t = lenSq > 1e-10 ? (wx * vx + wz * vz) / lenSq : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = px - (ax + t * vx);
  const dz = pz - (az + t * vz);
  return dx * dx + dz * dz;
}

function findClearSpawn(
  preferredX: number,
  preferredZ: number,
  world: WorldColliders
): { x: number; z: number } {
  const pad = ACTOR_RADIUS + 0.35;
  const isClear = (x: number, z: number) =>
    !isPointBlocked(x, z, pad, world) && world.groundHeightAt(x, z) >= 0.1;

  if (isClear(preferredX, preferredZ)) {
    return { x: preferredX, z: preferredZ };
  }
  for (let radius = 0.6; radius <= 18; radius += 0.6) {
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const cx = preferredX + Math.cos(ang) * radius;
      const cz = preferredZ + Math.sin(ang) * radius;
      if (isClear(cx, cz)) {
        return { x: cx, z: cz };
      }
    }
  }
  return { x: preferredX, z: preferredZ };
}

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _nrm = new THREE.Vector3();
const _treeVert = new THREE.Vector3();

function extractGroundedTreeTrunks(
  mesh: THREE.Mesh,
  isStreet: boolean,
  out: ExtractedTreeAnchor[]
): void {
  const pos = mesh.geometry?.attributes?.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return;
  const idx = mesh.geometry.index;
  const vCount = pos.count;

  const parent = new Int32Array(vCount);
  for (let i = 0; i < vCount; i++) parent[i] = i;

  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Merge coincident boundary vertices so split UV/normal seams stay one trunk component
  const vMap = new Map<string, number>();
  for (let i = 0; i < vCount; i++) {
    const k = `${Math.round(pos.getX(i) * 500)},${Math.round(pos.getY(i) * 500)},${Math.round(pos.getZ(i) * 500)}`;
    const existing = vMap.get(k);
    if (existing !== undefined) unite(existing, i);
    else vMap.set(k, i);
  }

  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vCount / 3);
  for (let t = 0; t < triCount; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3;
    const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    unite(a, b);
    unite(a, c);
  }

  interface TrunkBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
    sumX: number;
    sumZ: number;
    n: number;
  }

  const comps = new Map<number, TrunkBounds>();
  const mw = mesh.matrixWorld;

  for (let i = 0; i < vCount; i++) {
    const r = find(i);
    _treeVert.fromBufferAttribute(pos, i).applyMatrix4(mw);
    let box = comps.get(r);
    if (!box) {
      box = {
        minX: _treeVert.x,
        maxX: _treeVert.x,
        minY: _treeVert.y,
        maxY: _treeVert.y,
        minZ: _treeVert.z,
        maxZ: _treeVert.z,
        sumX: 0,
        sumZ: 0,
        n: 0,
      };
      comps.set(r, box);
    } else {
      if (_treeVert.x < box.minX) box.minX = _treeVert.x;
      if (_treeVert.x > box.maxX) box.maxX = _treeVert.x;
      if (_treeVert.y < box.minY) box.minY = _treeVert.y;
      if (_treeVert.y > box.maxY) box.maxY = _treeVert.y;
      if (_treeVert.z < box.minZ) box.minZ = _treeVert.z;
      if (_treeVert.z > box.maxZ) box.maxZ = _treeVert.z;
    }
    if (_treeVert.y < 1.2) {
      box.sumX += _treeVert.x;
      box.sumZ += _treeVert.z;
      box.n++;
    }
  }

  for (const box of comps.values()) {
    if (box.minY < 1.5 && box.n > 0) {
      out.push({
        x: box.sumX / box.n,
        z: box.sumZ / box.n,
        minY: box.minY,
        maxY: box.maxY,
        trunkRadius: Math.max(box.maxX - box.minX, box.maxZ - box.minZ) * 0.5,
        isStreet,
      });
    }
  }
}

const PBR_UV_SCALE_BY_MAT: Record<string, number> = {
  Asphalt: 3.4,
  'Asphalt patch, darker': 3.2,
  'Paving slabs, light': 2.6,
  'Paving slabs, mid': 2.6,
  'Paving slabs, warm': 2.6,
  'Paving bed and joints': 2.6,
  'Concrete (ramps, aprons)': 3.0,
  'Kerbs, granite': 1.8,
  'Gutter, concrete': 2.2,
  'House walls, pale grey': 3.2,
  'Brick, brown': 2.4,
  'Brick, buff': 2.4,
  'Brick, red': 2.4,
  'Roof tiles, terracotta': 2.4,
  'Roof shingles, brown': 2.4,
  'Roof slates, dark grey': 2.4,
};

function ensureWorldBoxUvsForMesh(
  mesh: THREE.Mesh,
  tileMeters: number,
  geoUseCounts: Map<THREE.BufferGeometry, number>,
  uniqueGeos: Set<THREE.BufferGeometry>
): void {
  const srcGeo = mesh.geometry;
  if (!srcGeo) return;
  const pos = srcGeo.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count === 0) return;

  const useCount = geoUseCounts.get(srcGeo) ?? 1;
  let geo = srcGeo;
  if (useCount > 1) {
    geo = srcGeo.clone();
    mesh.geometry = geo;
    uniqueGeos.add(geo);
    geoUseCounts.set(srcGeo, useCount - 1);
    geoUseCounts.set(geo, 1);
  }

  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const nrm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const count = pos.count;
  const uvArr = new Float32Array(count * 2);
  const inv = 1 / Math.max(0.5, tileMeters);
  const mw = mesh.matrixWorld;
  const normalMat = new THREE.Matrix3().getNormalMatrix(mw);

  for (let i = 0; i < count; i++) {
    _vA.fromBufferAttribute(pos, i).applyMatrix4(mw);
    if (nrm) {
      _nrm.fromBufferAttribute(nrm, i).applyMatrix3(normalMat).normalize();
    } else {
      _nrm.set(0, 1, 0);
    }
    const ax = Math.abs(_nrm.x);
    const ay = Math.abs(_nrm.y);
    const az = Math.abs(_nrm.z);
    if (ay >= ax && ay >= az) {
      uvArr[i * 2] = _vA.x * inv;
      uvArr[i * 2 + 1] = _vA.z * inv;
    } else if (ax >= az) {
      uvArr[i * 2] = _vA.z * inv;
      uvArr[i * 2 + 1] = _vA.y * inv;
    } else {
      uvArr[i * 2] = _vA.x * inv;
      uvArr[i * 2 + 1] = _vA.y * inv;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
}

function extractParkedCarShadows(
  carGrid: Uint8Array,
  groundY: Float32Array,
  curbGrid: Uint8Array,
  surfaceGrid: Uint8Array,
  minX: number,
  minZ: number,
  cellSize: number,
  cols: number,
  rows: number
): ParkedCarShadowSlot[] {
  const total = cols * rows;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const results: ParkedCarShadowSlot[] = [];

  for (let start = 0; start < total; start++) {
    if (carGrid[start] !== 1 || visited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    const compCells: number[] = [];

    while (head < tail) {
      const cid = queue[head++];
      compCells.push(cid);
      const gx = cid % cols;
      const gz = Math.floor(cid / cols);

      for (let dz = -1; dz <= 1; dz++) {
        const nz = gz + dz;
        if (nz < 0 || nz >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const nx = gx + dx;
          if (nx < 0 || nx >= cols) continue;
          const nid = nz * cols + nx;
          if (carGrid[nid] === 1 && !visited[nid]) {
            visited[nid] = 1;
            queue[tail++] = nid;
          }
        }
      }
    }

    if (compCells.length < 10) continue;

    let sumX = 0;
    let sumZ = 0;
    for (let i = 0; i < compCells.length; i++) {
      const cid = compCells[i];
      const gx = cid % cols;
      const gz = Math.floor(cid / cols);
      sumX += minX + (gx + 0.5) * cellSize;
      sumZ += minZ + (gz + 0.5) * cellSize;
    }
    const cx = sumX / compCells.length;
    const cz = sumZ / compCells.length;

    let covXX = 0;
    let covZZ = 0;
    let covXZ = 0;
    for (let i = 0; i < compCells.length; i++) {
      const cid = compCells[i];
      const gx = cid % cols;
      const gz = Math.floor(cid / cols);
      const dx = minX + (gx + 0.5) * cellSize - cx;
      const dz = minZ + (gz + 0.5) * cellSize - cz;
      covXX += dx * dx;
      covZZ += dz * dz;
      covXZ += dx * dz;
    }

    const majorAngle = 0.5 * Math.atan2(2 * covXZ, covXX - covZZ);
    const cosA = Math.cos(majorAngle);
    const sinA = Math.sin(majorAngle);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < compCells.length; i++) {
      const cid = compCells[i];
      const gx = cid % cols;
      const gz = Math.floor(cid / cols);
      const dx = minX + (gx + 0.5) * cellSize - cx;
      const dz = minZ + (gz + 0.5) * cellSize - cz;
      const u = dx * cosA + dz * sinA;
      const v = -dx * sinA + dz * cosA;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const spanU = maxU - minU + cellSize;
    const spanV = maxV - minV + cellSize;
    const longIsU = spanU >= spanV;
    const rawLen = longIsU ? spanU : spanV;
    const rawWid = longIsU ? spanV : spanU;
    let yaw = longIsU ? Math.atan2(cosA, sinA) : Math.atan2(-sinA, cosA);

    // Snap yaw near cardinal axes if within 8 degrees so parked cars stay parallel to curbs
    const cardinalSnap = Math.round(yaw / (Math.PI * 0.5)) * (Math.PI * 0.5);
    if (Math.abs(yaw - cardinalSnap) < 0.14) yaw = cardinalSnap;

    // Orient parked car with street yellow centerline on its LEFT (right-hand side parking)
    const dirX0 = Math.sin(yaw);
    const dirZ0 = Math.cos(yaw);
    const leftX = dirZ0;
    const leftZ = -dirX0;
    let leftYellowScore = 0;
    let rightYellowScore = 0;
    let leftSidewalkScore = 0;
    let rightSidewalkScore = 0;
    for (let d = 1.5; d <= 9.5; d += 0.5) {
      const lGx = Math.floor((cx + leftX * d - minX) / cellSize);
      const lGz = Math.floor((cz + leftZ * d - minZ) / cellSize);
      if (lGx >= 0 && lGx < cols && lGz >= 0 && lGz < rows) {
        const lCid = lGz * cols + lGx;
        if (curbGrid[lCid] === 1 && surfaceGrid[lCid] === 3) leftYellowScore += 10 - d;
        if (curbGrid[lCid] === 2) leftSidewalkScore += 10 - d;
      }
      const rGx = Math.floor((cx - leftX * d - minX) / cellSize);
      const rGz = Math.floor((cz - leftZ * d - minZ) / cellSize);
      if (rGx >= 0 && rGx < cols && rGz >= 0 && rGz < rows) {
        const rCid = rGz * cols + rGx;
        if (curbGrid[rCid] === 1 && surfaceGrid[rCid] === 3) rightYellowScore += 10 - d;
        if (curbGrid[rCid] === 2) rightSidewalkScore += 10 - d;
      }
    }
    if (rightYellowScore > leftYellowScore + 0.5 || (leftYellowScore === 0 && rightYellowScore === 0 && leftSidewalkScore > rightSidewalkScore + 1.0)) {
      yaw += Math.PI;
    }

    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);

    const carSlots = rawLen > 6.2 ? Math.max(2, Math.round(rawLen / 4.6)) : 1;
    const subLen = THREE.MathUtils.clamp(rawLen / carSlots + 0.25, 3.6, 5.2);
    const subWid = THREE.MathUtils.clamp(rawWid + 0.22, 1.95, 2.55);

    for (let k = 0; k < carSlots; k++) {
      const offset = carSlots === 1 ? 0 : ((k + 0.5) / carSlots - 0.5) * (rawLen - subLen * 0.15);
      const sx = cx + dirX * offset;
      const sz = cz + dirZ * offset;
      const sgx = Math.max(0, Math.min(cols - 1, Math.floor((sx - minX) / cellSize)));
      const sgz = Math.max(0, Math.min(rows - 1, Math.floor((sz - minZ) / cellSize)));
      const gy = groundY[sgz * cols + sgx];
      results.push({
        x: sx,
        y: gy > -100 ? gy : 0.25,
        z: sz,
        width: subWid,
        length: subLen,
        yaw,
      });
    }
  }

  return results;
}

function createSpatialGroundHeightLookup(
  groundY: Float32Array,
  minX: number,
  minZ: number,
  cellSize: number,
  cols: number,
  rows: number
): (x: number, z: number) => number {
  return (x: number, z: number): number => {
    const gx = Math.max(0, Math.min(cols - 1, Math.floor((x - minX) / cellSize)));
    const gz = Math.max(0, Math.min(rows - 1, Math.floor((z - minZ) / cellSize)));
    return groundY[gz * cols + gx];
  };
}

function createExternalMapDisposer(
  uniqueGeos: Set<THREE.BufferGeometry>,
  uniqueMats: Set<THREE.Material>,
  sharedPbrTexSet: Set<THREE.Texture>
): () => void {
  return () => {
    uniqueGeos.forEach((g) => g.dispose());
    uniqueMats.forEach((m) => {
      const std = m as THREE.MeshStandardMaterial;
      if (std.map && !sharedPbrTexSet.has(std.map)) std.map.dispose();
      if (std.normalMap && !sharedPbrTexSet.has(std.normalMap)) std.normalMap.dispose();
      if (std.roughnessMap && !sharedPbrTexSet.has(std.roughnessMap)) std.roughnessMap.dispose();
      if (std.aoMap && !sharedPbrTexSet.has(std.aoMap)) std.aoMap.dispose();
      if (std.metalnessMap && !sharedPbrTexSet.has(std.metalnessMap)) std.metalnessMap.dispose();
      m.dispose();
    });
  };
}

export async function loadExternalSaoPauloMap(
  maxAnisotropy: number,
  onProgress?: (pct: number) => void,
  resourceTracker?: ResourceTracker,
  texSize = 256,
  mobileLite = false
): Promise<LoadedExternalMap> {
  const loader = new GLTFLoader();
  loader.setCrossOrigin('anonymous');

  let gltf: any;
  try {
    gltf = await new Promise((resolve, reject) => {
      loader.load(
        EXTERNAL_MAP_URL,
        resolve,
        (evt) => {
          const total = evt.total > 0 ? evt.total : EXTERNAL_MAP_BYTES;
          const pct = Math.min(100, Math.round((evt.loaded / total) * 100));
          onProgress?.(pct);
        },
        (err) => reject(err)
      );
    });
  } catch (err) {
    const detail =
      err instanceof Error
        ? err.message
        : typeof err === 'object' && err !== null && 'type' in err
          ? `Falha de rede ou CORS (${String((err as { type?: unknown }).type)})`
          : String(err);
    throw new Error(
      `Falha ao carregar o mapa GLB externo (${EXTERNAL_MAP_URL}): ${detail}`
    );
  }

  onProgress?.(100);

  const rawScene: THREE.Group | undefined = gltf?.scene;
  gltf = null;
  if (!rawScene) {
    throw new Error(
      `O arquivo GLB (${EXTERNAL_MAP_URL}) foi baixado, mas não contém uma cena 3D válida.`
    );
  }

  const mapGroup = new THREE.Group();
  mapGroup.name = 'residential-neighbourhood-360x360';
  mapGroup.add(rawScene);
  mapGroup.updateMatrixWorld(true);

  // Inspect raw bounds and orientation (already Y-up 1:1 meters; rotate only if Z-up)
  const rawBox = new THREE.Box3().setFromObject(rawScene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);
  if (!Number.isFinite(rawSize.x) || rawSize.x < 10 || rawSize.z < 10) {
    throw new Error(
      `Dimensões inválidas detectadas no modelo GLB (${rawSize.x.toFixed(1)} x ${rawSize.y.toFixed(1)} x ${rawSize.z.toFixed(1)}).`
    );
  }

  if (rawSize.z < Math.min(rawSize.x, rawSize.y) * 0.25) {
    rawScene.rotation.x = -Math.PI / 2;
    mapGroup.updateMatrixWorld(true);
  }

  // Verify presence of all 9 street tiles across [-180..180] x [-180..180]
  const tileCenters = new Set<string>();
  const uniqueGeos = new Set<THREE.BufferGeometry>();
  const uniqueMats = new Set<THREE.Material>();
  const sharedPbrTexSet = new Set<THREE.Texture>();
  const geoUseCounts = new Map<THREE.BufferGeometry, number>();
  const treeAnchors: ExtractedTreeAnchor[] = [];
  const aniso = Math.min(Math.max(1, maxAnisotropy || 1), 8);
  let meshCount = 0;

  // Cached procedural PBR surface maps (PC / full quality only; Mobile Lite uses fast MeshLambertMaterial)
  const asphaltPbr = mobileLite ? null : getAsphaltPbr(resourceTracker, aniso, texSize);
  const sidewalkPbr = mobileLite ? null : getSidewalkPbr(resourceTracker, aniso, texSize);
  const kerbPbr = mobileLite ? null : getGraniteKerbPbr(resourceTracker, aniso, texSize);
  const brickPbr = mobileLite ? null : getBrickPbr(resourceTracker, aniso, texSize);
  const soilPbr = mobileLite ? null : getSoilPbr(resourceTracker, aniso, texSize);
  const roofTilePbr = mobileLite ? null : getRoofTilePbr(resourceTracker, aniso, texSize);
  const archPbr = mobileLite ? null : getSharedArchitecturalTextures(resourceTracker, aniso, texSize);

  if (
    asphaltPbr &&
    sidewalkPbr &&
    kerbPbr &&
    brickPbr &&
    soilPbr &&
    roofTilePbr &&
    archPbr
  ) {
    for (const t of [
      asphaltPbr.map,
      asphaltPbr.normalMap,
      asphaltPbr.roughnessMap,
      asphaltPbr.aoMap,
      sidewalkPbr.map,
      sidewalkPbr.normalMap,
      sidewalkPbr.roughnessMap,
      sidewalkPbr.aoMap,
      kerbPbr.map,
      kerbPbr.normalMap,
      kerbPbr.roughnessMap,
      kerbPbr.aoMap,
      brickPbr.map,
      brickPbr.normalMap,
      brickPbr.roughnessMap,
      brickPbr.aoMap,
      soilPbr.map,
      soilPbr.normalMap,
      soilPbr.roughnessMap,
      soilPbr.aoMap,
      roofTilePbr.map,
      roofTilePbr.normalMap,
      roofTilePbr.roughnessMap,
      roofTilePbr.aoMap,
      archPbr.stuccoMap,
      archPbr.stuccoNormal,
      archPbr.stuccoRoughness,
      archPbr.roofTileMap,
      archPbr.roofTileNormal,
    ]) {
      sharedPbrTexSet.add(t);
    }
  }

  const glbGlassMats: THREE.MeshStandardMaterial[] = [];
  const glbStreetLensMats: THREE.MeshStandardMaterial[] = [];
  const streetLampPositions: Array<{ x: number; y: number; z: number }> = [];
  const _lampCenter = new THREE.Vector3();
  const mobileMatMap = new Map<THREE.Material, THREE.Material>();

  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      geoUseCounts.set(mesh.geometry, (geoUseCounts.get(mesh.geometry) ?? 0) + 1);
    }
  });

  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    meshCount++;

    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const matName = mat?.name || '';
    const isOriginalTreeMesh = matName === 'Tree bark' || FOLIAGE_MATS.has(matName);
    const isOriginalCarMesh = CAR_HIDE_MATS.has(matName);

    if (matName === 'Tree bark') {
      extractGroundedTreeTrunks(mesh, mesh.name.startsWith('Streets'), treeAnchors);
    } else if (matName === 'Street light lens, lit' && mesh.geometry) {
      mesh.updateWorldMatrix(true, false);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        mesh.geometry.boundingBox.getCenter(_lampCenter).applyMatrix4(mesh.matrixWorld);
        if (
          Math.abs(_lampCenter.x) <= 178 &&
          Math.abs(_lampCenter.z) <= 178 &&
          Number.isFinite(_lampCenter.y)
        ) {
          streetLampPositions.push({
            x: _lampCenter.x,
            y: _lampCenter.y,
            z: _lampCenter.z,
          });
        }
      }
    }

    mesh.frustumCulled = true;
    mesh.receiveShadow = !mobileLite && !isOriginalTreeMesh && !isOriginalCarMesh;
    mesh.castShadow = !mobileLite && !isOriginalTreeMesh && !isOriginalCarMesh && !NO_SHADOW_CAST_MATS.has(matName);
    if (isOriginalTreeMesh || isOriginalCarMesh) {
      // Replaced visually by organic instanced trees and detailed multi-color .glb cars after spatial rasterization
      mesh.visible = false;
    }

    if (mesh.geometry) {
      uniqueGeos.add(mesh.geometry);
      if (!mobileLite) {
        const uvScale = PBR_UV_SCALE_BY_MAT[matName];
        if (uvScale && !isOriginalTreeMesh) {
          ensureWorldBoxUvsForMesh(mesh, uvScale, geoUseCounts, uniqueGeos);
        }
      }
    }

    if (mobileLite) {
      const convertToMobileLambert = (srcMat: THREE.Material): THREE.Material => {
        const existing = mobileMatMap.get(srcMat);
        if (existing) return existing;
        const std = srcMat as THREE.MeshStandardMaterial;
        const mName = std.name || '';
        const col = std.color ? std.color.clone() : new THREE.Color(0xc8c4bc);
        if (mName === 'Asphalt' || mName === 'Asphalt patch, darker') col.setHex(0x2d3036);
        else if (mName.startsWith('Paving slabs') || mName.startsWith('Concrete')) col.setHex(0xbcb6aa);
        else if (mName === 'Kerbs, granite' || mName === 'Gutter, concrete') col.setHex(0x8e8d87);
        else if (mName === 'Grass') col.setHex(0x4c723c);
        else if (mName === 'House walls, pale grey') col.setHex(0xe0dbd0);
        else if (mName.startsWith('Brick')) col.setHex(0x8c5540);
        else if (mName === 'Roof tiles, terracotta') col.setHex(0xa8503a);

        // Dispose heavy PBR maps from GLB material on Mobile Lite
        std.normalMap?.dispose();
        std.roughnessMap?.dispose();
        std.aoMap?.dispose();
        std.metalnessMap?.dispose();

        const lambert = new THREE.MeshLambertMaterial({
          name: mName,
          color: col,
          map: std.map ?? null,
          transparent: std.transparent,
          opacity: std.opacity,
          side: std.side,
        });
        std.dispose();
        mobileMatMap.set(srcMat, lambert);
        uniqueMats.add(lambert);
        if (
          (mName === 'Window glass' || mName === 'Shop glazing (alpha-blended)') &&
          !glbGlassMats.includes(lambert as unknown as THREE.MeshStandardMaterial)
        ) {
          glbGlassMats.push(lambert as unknown as THREE.MeshStandardMaterial);
        } else if (
          mName === 'Street light lens, lit' &&
          !glbStreetLensMats.includes(lambert as unknown as THREE.MeshStandardMaterial)
        ) {
          glbStreetLensMats.push(lambert as unknown as THREE.MeshStandardMaterial);
        }
        return lambert;
      };

      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map(convertToMobileLambert);
      } else if (mesh.material) {
        mesh.material = convertToMobileLambert(mesh.material);
      }
    } else if (
      asphaltPbr &&
      sidewalkPbr &&
      kerbPbr &&
      brickPbr &&
      soilPbr &&
      roofTilePbr &&
      archPbr
    ) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m || uniqueMats.has(m)) continue;
        uniqueMats.add(m);
        if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const std = m as THREE.MeshStandardMaterial;
          const mName = std.name || '';
          if (mName === 'Asphalt' || mName === 'Asphalt patch, darker') {
            std.map = asphaltPbr.map;
            std.normalMap = asphaltPbr.normalMap;
            std.normalScale.set(0.9, 0.9);
            std.roughnessMap = asphaltPbr.roughnessMap;
            std.aoMap = asphaltPbr.aoMap;
            std.aoMapIntensity = 0.82;
            std.roughness = 0.92;
            std.metalness = 0.0;
            std.envMapIntensity = 0.48;
            std.needsUpdate = true;
        } else if (
          mName === 'Paving slabs, light' ||
          mName === 'Paving slabs, mid' ||
          mName === 'Paving slabs, warm' ||
          mName === 'Paving bed and joints' ||
          mName === 'Concrete (ramps, aprons)'
        ) {
          std.map = sidewalkPbr.map;
          std.normalMap = sidewalkPbr.normalMap;
          std.normalScale.set(0.85, 0.85);
          std.roughnessMap = sidewalkPbr.roughnessMap;
          std.aoMap = sidewalkPbr.aoMap;
          std.aoMapIntensity = 0.85;
          std.roughness = 0.9;
          std.metalness = 0.0;
          std.envMapIntensity = 0.46;
          std.needsUpdate = true;
        } else if (mName === 'Kerbs, granite' || mName === 'Gutter, concrete') {
          std.map = kerbPbr.map;
          std.normalMap = kerbPbr.normalMap;
          std.normalScale.set(0.8, 0.8);
          std.roughnessMap = kerbPbr.roughnessMap;
          std.aoMap = kerbPbr.aoMap;
          std.aoMapIntensity = 0.78;
          std.roughness = 0.86;
          std.metalness = 0.0;
          std.envMapIntensity = 0.48;
          std.needsUpdate = true;
        } else if (mName === 'House walls, pale grey') {
          std.map = archPbr.stuccoMap;
          std.normalMap = archPbr.stuccoNormal;
          std.normalScale.set(0.65, 0.65);
          std.roughnessMap = archPbr.stuccoRoughness;
          std.roughness = 0.9;
          std.metalness = 0.0;
          std.envMapIntensity = 0.48;
          applyDirtGradientShader(std, 0.35, 0.95, 0.24);
        } else if (mName === 'Brick, brown' || mName === 'Brick, buff' || mName === 'Brick, red') {
          std.map = brickPbr.map;
          std.normalMap = brickPbr.normalMap;
          std.normalScale.set(1.0, 1.0);
          std.roughnessMap = brickPbr.roughnessMap;
          std.aoMap = brickPbr.aoMap;
          std.aoMapIntensity = 0.88;
          std.roughness = 0.88;
          std.metalness = 0.0;
          std.envMapIntensity = 0.48;
          applyDirtGradientShader(std, 0.35, 0.95, 0.24);
        } else if (mName === 'Roof tiles, terracotta') {
          std.map = roofTilePbr.map;
          std.normalMap = roofTilePbr.normalMap;
          std.normalScale.set(1.15, 1.15);
          std.roughnessMap = roofTilePbr.roughnessMap;
          std.aoMap = roofTilePbr.aoMap;
          std.aoMapIntensity = 0.86;
          std.roughness = 0.82;
          std.metalness = 0.02;
          std.envMapIntensity = 0.48;
          std.needsUpdate = true;
        } else if (mName === 'Roof shingles, brown' || mName === 'Roof slates, dark grey') {
          std.normalMap = roofTilePbr.normalMap;
          std.normalScale.set(0.95, 0.95);
          std.roughnessMap = roofTilePbr.roughnessMap;
          std.aoMap = roofTilePbr.aoMap;
          std.aoMapIntensity = 0.8;
          std.roughness = 0.8;
          std.metalness = 0.04;
          std.envMapIntensity = 0.5;
          std.needsUpdate = true;
        } else if (mName === 'Tree pit soil and mulch') {
          std.map = soilPbr.map;
          std.normalMap = soilPbr.normalMap;
          std.normalScale.set(1.05, 1.05);
          std.roughnessMap = soilPbr.roughnessMap;
          std.aoMap = soilPbr.aoMap;
          std.aoMapIntensity = 0.9;
          std.roughness = 0.94;
          std.metalness = 0.0;
          std.envMapIntensity = 0.38;
          std.needsUpdate = true;
        } else if (
          mName === 'Window glass' ||
          mName === 'Shop glazing (alpha-blended)' ||
          mName === 'Car glass, tinted'
        ) {
          std.roughness = 0.06;
          std.metalness = 0.22;
          std.envMapIntensity = 1.85;
          if (mName !== 'Car glass, tinted' && !glbGlassMats.includes(std)) {
            glbGlassMats.push(std);
          }
          std.needsUpdate = true;
        } else if (mName === 'Street light lens, lit') {
          if (!glbStreetLensMats.includes(std)) {
            glbStreetLensMats.push(std);
          }
        } else if (mName.startsWith('Car paint')) {
          std.roughness = 0.2;
          std.metalness = 0.5;
          std.envMapIntensity = 1.35;
          std.needsUpdate = true;
        } else if (CAR_MATS.has(mName) || mName === 'Stainless steel') {
          std.envMapIntensity = 1.05;
        } else if (GROUND_MATS.has(mName) || mName === 'Hedges') {
          if (mName === 'Grass') {
            std.normalMap = soilPbr.normalMap;
            std.normalScale.set(0.38, 0.38);
            std.roughnessMap = soilPbr.roughnessMap;
            std.roughness = 0.94;
            if (!std.userData._hasGrassSplat) {
              std.userData._hasGrassSplat = true;
              std.customProgramCacheKey = () => 'extmap-grass-splat-v1';
              std.onBeforeCompile = (shader) => {
                shader.vertexShader = shader.vertexShader
                  .replace(
                    '#include <common>',
                    `#include <common>
varying vec3 vGrassSplatPos;`
                  )
                  .replace(
                    '#include <worldpos_vertex>',
                    `#include <worldpos_vertex>
vec4 gsWp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  gsWp = instanceMatrix * gsWp;
#endif
gsWp = modelMatrix * gsWp;
vGrassSplatPos = gsWp.xyz;`
                  );
                shader.fragmentShader = shader.fragmentShader
                  .replace(
                    '#include <common>',
                    `#include <common>
varying vec3 vGrassSplatPos;
float gsHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float gsNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(gsHash(i), gsHash(i + vec2(1.0, 0.0)), u.x),
    mix(gsHash(i + vec2(0.0, 1.0)), gsHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`
                  )
                  .replace(
                    '#include <color_fragment>',
                    `#include <color_fragment>
{
  vec2 p = vGrassSplatPos.xz;
  float n1 = gsNoise(p * 0.085);
  float n2 = gsNoise(p * 0.36 + vec2(7.1, -4.3));
  float n3 = gsNoise(p * 1.9);
  vec3 olive = vec3(0.16, 0.23, 0.09);
  vec3 dryCapim = vec3(0.27, 0.25, 0.11);
  vec3 earth = vec3(0.23, 0.17, 0.11);
  vec3 tint = mix(olive, dryCapim, smoothstep(0.30, 0.74, n1 * 0.65 + n2 * 0.35));
  tint = mix(tint, earth, smoothstep(0.68, 0.88, n1 * 0.55 + n2 * 0.45) * 0.55);
  tint *= 0.88 + n3 * 0.24;
  diffuseColor.rgb = mix(diffuseColor.rgb, tint, 0.52);
}`
                  );
              };
            }
            std.needsUpdate = true;
          }
          std.envMapIntensity = 0.36;
        } else {
          std.envMapIntensity = 0.54;
        }
        if (std.map && !sharedPbrTexSet.has(std.map)) {
          std.map.anisotropy = aniso;
          std.map.needsUpdate = true;
        }
      }
      }
    }

    if (matName === 'Asphalt' && mesh.name.startsWith('Streets_')) {
      const tb = new THREE.Box3().setFromObject(mesh);
      const tcx = Math.round(((tb.min.x + tb.max.x) * 0.5) / 120) * 120;
      const tcz = Math.round(((tb.min.z + tb.max.z) * 0.5) / 120) * 120;
      tileCenters.add(`${tcx}_${tcz}`);
    }
  });

  if (tileCenters.size < 9) {
    throw new Error(
      `O arquivo GLB carregou apenas ${tileCenters.size} de 9 tiles esperados para o bairro de 360×360 m.`
    );
  }

  // Compute spatial grid bounds strictly covering the 360 x 360 m neighborhood
  const minX = -180;
  const maxX = 180;
  const minZ = -180;
  const maxZ = 180;
  const cellSize = 0.5;
  const cols = Math.round((maxX - minX) / cellSize); // 720
  const rows = Math.round((maxZ - minZ) / cellSize); // 720
  const totalCells = cols * rows;

  const groundY = new Float32Array(totalCells).fill(-999);
  const blocked = new Uint8Array(totalCells);
  const preservedBlocked = new Uint8Array(totalCells);
  const maxHeight = new Float32Array(totalCells);
  const preservedMaxHeight = new Float32Array(totalCells);
  const radarGround = new Uint8Array(totalCells);
  const radarTop = new Uint8Array(totalCells);
  const radarTopY = new Float32Array(totalCells);
  const canopyMask = new Uint8Array(totalCells);
  const curbGrid = new Uint8Array(totalCells); // 1: asphalt/kerb/gutter, 2: sidewalk paving/ramps, 3: playground/court
  const carGrid = new Uint8Array(totalCells); // 1: parked car footprint
  const curbMaxY = new Float32Array(totalCells).fill(-999);
  const obstacleTopY = new Float32Array(totalCells).fill(-999);
  const segThreshSq = (cellSize * 0.52) ** 2;

  rawScene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const matName = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name || '';
    const isGround = GROUND_MATS.has(matName);
    const isFoliage = FOLIAGE_MATS.has(matName);
    const isDecor = NON_BLOCKING_DECOR_MATS.has(matName);
    const isCar = CAR_MATS.has(matName);
    const isStrippableDetached =
      DETACHED_PLOT_PREFIX_RE.test(mesh.name) &&
      (!DETACHED_PRESERVE_MATS.has(matName) || matName === 'Concrete (ramps, aprons)');
    const blocksCamera = !THIN_POLE_CAMERA_SKIP.has(matName);

    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos) return;
    const idx = mesh.geometry.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    const mw = mesh.matrixWorld;

    const gColor = isGround ? groundPaletteForMat(matName) : 0;
    const curbCode =
      matName === 'Asphalt' ||
      matName === 'Asphalt patch, darker' ||
      matName === 'Gutter, concrete' ||
      matName === 'Kerbs, granite' ||
      matName === 'Road markings, white' ||
      matName === 'Road markings, yellow'
        ? 1
        : matName.startsWith('Paving ') ||
            matName === 'Tactile paving, yellow' ||
            (matName === 'Concrete (ramps, aprons)' && mesh.name.startsWith('Streets_'))
          ? 2
          : matName === 'Play court, green acrylic' || matName === 'Sand pit and safety surface'
            ? 3
            : 0;
    const tColor = !isGround && !isDecor ? topPaletteForMat(matName) : 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      _vA.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(mw);

      const tMinX = Math.min(_vA.x, _vB.x, _vC.x);
      const tMaxX = Math.max(_vA.x, _vB.x, _vC.x);
      const tMinZ = Math.min(_vA.z, _vB.z, _vC.z);
      const tMaxZ = Math.max(_vA.z, _vB.z, _vC.z);
      const tMinY = Math.min(_vA.y, _vB.y, _vC.y);
      const tMaxY = Math.max(_vA.y, _vB.y, _vC.y);

      if (tMaxX < minX || tMinX > maxX || tMaxZ < minZ || tMinZ > maxZ) continue;

      if (isGround) {
        _e1.subVectors(_vB, _vA);
        _e2.subVectors(_vC, _vA);
        _nrm.crossVectors(_e1, _e2);
        if (Math.abs(_nrm.y) <= 0.1 * _nrm.length()) continue;
      }

      const gx0 = Math.max(0, Math.floor((tMinX - minX) / cellSize));
      const gx1 = Math.min(cols - 1, Math.floor((tMaxX - minX) / cellSize));
      const gz0 = Math.max(0, Math.floor((tMinZ - minZ) / cellSize));
      const gz1 = Math.min(rows - 1, Math.floor((tMaxZ - minZ) / cellSize));
      if (gx1 < gx0 || gz1 < gz0) continue;

      const singleCell = gx0 === gx1 && gz0 === gz1;

      const protectRoadFromPlotApron =
        mesh.name.startsWith('Plot_') && matName === 'Concrete (ramps, aprons)';

      if (isGround) {
        if (singleCell) {
          const cid = gz0 * cols + gx0;
          const skipCoplanarRoad =
            protectRoadFromPlotApron && curbGrid[cid] === 1 && tMaxY <= curbMaxY[cid] + 0.015;
          if (!skipCoplanarRoad) {
            if (tMaxY >= groundY[cid]) {
              groundY[cid] = tMaxY;
              radarGround[cid] = gColor;
            }
            if (tMaxY >= curbMaxY[cid]) {
              curbMaxY[cid] = tMaxY;
              curbGrid[cid] = curbCode;
            }
          }
        } else {
          for (let gz = gz0; gz <= gz1; gz++) {
            const cz = minZ + (gz + 0.5) * cellSize;
            for (let gx = gx0; gx <= gx1; gx++) {
              const cx = minX + (gx + 0.5) * cellSize;
              if (pointInTri2D(cx, cz, _vA.x, _vA.z, _vB.x, _vB.z, _vC.x, _vC.z)) {
                const cid = gz * cols + gx;
                const skipCoplanarRoad =
                  protectRoadFromPlotApron && curbGrid[cid] === 1 && tMaxY <= curbMaxY[cid] + 0.015;
                if (!skipCoplanarRoad) {
                  if (tMaxY >= groundY[cid]) {
                    groundY[cid] = tMaxY;
                    radarGround[cid] = gColor;
                  }
                  if (tMaxY >= curbMaxY[cid]) {
                    curbMaxY[cid] = tMaxY;
                    curbGrid[cid] = curbCode;
                  }
                }
              }
            }
          }
        }
      } else if (isFoliage) {
        if (singleCell) {
          canopyMask[gz0 * cols + gx0] = 1;
        } else {
          for (let gz = gz0; gz <= gz1; gz++) {
            const cz = minZ + (gz + 0.5) * cellSize;
            for (let gx = gx0; gx <= gx1; gx++) {
              const cx = minX + (gx + 0.5) * cellSize;
              if (pointInTri2D(cx, cz, _vA.x, _vA.z, _vB.x, _vB.z, _vC.x, _vC.z)) {
                canopyMask[gz * cols + gx] = 1;
              }
            }
          }
        }
      } else if (!isDecor) {
        const blocksWalk = tMaxY >= 0.48 && tMinY <= 2.05;
        const marksCar = isCar && tMaxY >= 0.25 && tMinY <= 2.4;
        if (singleCell) {
          const cid = gz0 * cols + gx0;
          if (blocksWalk) {
            blocked[cid] = 1;
            if (!isStrippableDetached) preservedBlocked[cid] = 1;
            if (tMaxY > obstacleTopY[cid]) obstacleTopY[cid] = tMaxY;
          }
          if (marksCar) carGrid[cid] = 1;
          if (blocksCamera && tMaxY > maxHeight[cid]) maxHeight[cid] = tMaxY;
          if (!isStrippableDetached && blocksCamera && tMaxY > preservedMaxHeight[cid]) {
            preservedMaxHeight[cid] = tMaxY;
          }
          if (tMaxY > radarTopY[cid] && tMaxY >= 0.52) {
            radarTopY[cid] = tMaxY;
            radarTop[cid] = tColor;
          }
        } else {
          for (let gz = gz0; gz <= gz1; gz++) {
            const cz = minZ + (gz + 0.5) * cellSize;
            for (let gx = gx0; gx <= gx1; gx++) {
              const cx = minX + (gx + 0.5) * cellSize;
              const hit =
                pointInTri2D(cx, cz, _vA.x, _vA.z, _vB.x, _vB.z, _vC.x, _vC.z) ||
                distToSegSq(cx, cz, _vA.x, _vA.z, _vB.x, _vB.z) <= segThreshSq ||
                distToSegSq(cx, cz, _vB.x, _vB.z, _vC.x, _vC.z) <= segThreshSq ||
                distToSegSq(cx, cz, _vC.x, _vC.z, _vA.x, _vA.z) <= segThreshSq;
              if (hit) {
                const cid = gz * cols + gx;
                if (blocksWalk) {
                  blocked[cid] = 1;
                  if (!isStrippableDetached) preservedBlocked[cid] = 1;
                  if (tMaxY > obstacleTopY[cid]) obstacleTopY[cid] = tMaxY;
                }
                if (marksCar) carGrid[cid] = 1;
                if (blocksCamera && tMaxY > maxHeight[cid]) maxHeight[cid] = tMaxY;
                if (!isStrippableDetached && blocksCamera && tMaxY > preservedMaxHeight[cid]) {
                  preservedMaxHeight[cid] = tMaxY;
                }
                if (tMaxY > radarTopY[cid] && tMaxY >= 0.52) {
                  radarTopY[cid] = tMaxY;
                  radarTop[cid] = tColor;
                }
              }
            }
          }
        }
      }
    }
  });

  // Strip only House 1 structural triangles in Plot_3 after spatialGrid rasterization
  stripPlot3PilotHouseTriangles(rawScene, uniqueGeos);

  // Detect & strip all remaining detached houses in Plot_0/2/3/4 after spatialGrid & radar rasterization
  const detachedHouseSlots = extractAndStripDetachedHouses(
    rawScene,
    uniqueGeos,
    curbGrid,
    carGrid,
    minX,
    minZ,
    cellSize,
    cols,
    rows
  );

  // Strip duplicate horizontal concrete/paving slabs causing Z-fighting over road asphalt & court placeholders
  stripRoadZFightingAndCourtPlaceholders(
    rawScene,
    uniqueGeos,
    curbGrid,
    radarGround,
    groundY,
    minX,
    minZ,
    cellSize,
    cols,
    rows
  );

  // Fill any microscopic sub-cell seam gaps in groundY with asphalt default 0.25,
  // and unlock low ground-level trims / curbs <= 0.35m for smooth step-up movement
  for (let i = 0; i < totalCells; i++) {
    if (groundY[i] < -100) {
      groundY[i] = 0.25;
      radarGround[i] = 1;
    }
    if (blocked[i] === 1 && carGrid[i] === 0 && obstacleTopY[i] > -100 && obstacleTopY[i] - groundY[i] <= 0.35) {
      blocked[i] = 0;
      preservedBlocked[i] = 0;
      if (obstacleTopY[i] > groundY[i]) {
        groundY[i] = obstacleTopY[i];
      }
    }
  }

  // Bake 720x720 radar texture canvas directly from real GLB footprints (browser environment)
  let radarCanvas: HTMLCanvasElement | undefined;
  if (typeof document !== 'undefined') {
    radarCanvas = document.createElement('canvas');
    radarCanvas.width = cols;
    radarCanvas.height = rows;
    const ctx = radarCanvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(cols, rows);
      const data = img.data;
      for (let i = 0; i < totalCells; i++) {
        const palIdx = radarTop[i] > 0 ? radarTop[i] : radarGround[i];
        const rgb = PALETTE_RGBA[palIdx] || PALETTE_RGBA[1];
        let r = rgb[0];
        let g = rgb[1];
        let b = rgb[2];
        if (canopyMask[i]) {
          // Soft translucent green canopy overlay so streets & houses remain readable
          r = Math.round(r * 0.56 + 68 * 0.44);
          g = Math.round(g * 0.56 + 138 * 0.44);
          b = Math.round(b * 0.56 + 78 * 0.44);
        }
        const p = i * 4;
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    }
  }

  const spatialGrid: SpatialWorldGrid = {
    minX,
    minZ,
    cellSize,
    cols,
    rows,
    groundY,
    blocked,
    maxHeight,
    radarCanvas,
    curbGrid,
    carGrid,
    surfaceGrid: radarGround,
    preservedBlocked,
    preservedMaxHeight,
    obstacleTopY,
  };

  const colliders: WorldColliders = {
    aabbs: [],
    circles: [],
    roads: [{ minX, maxX, minZ, maxZ }],
    sidewalks: [],
    trees: [],
    spatialGrid,
    worldBounds: {
      minX: minX + 1.0,
      maxX: maxX - 1.0,
      minZ: minZ + 1.0,
      maxZ: maxZ - 1.0,
    },
    groundHeightAt: createSpatialGroundHeightLookup(groundY, minX, minZ, cellSize, cols, rows),
  };

  // Spawn on the wide sunlit central park sidewalk facing South-East toward houses, parked cars, and avenue
  const pSpawn = findClearSpawn(-2.0, 46.5, colliders);
  const cSpawn = findClearSpawn(pSpawn.x - 1.35, pSpawn.z - 0.55, colliders);

  if (isPointBlocked(pSpawn.x, pSpawn.z, ACTOR_RADIUS, colliders)) {
    throw new Error(
      'Falha de colisão ao posicionar os missionários: nenhum ponto livre encontrado no cenário.'
    );
  }

  const parkedCarShadows = extractParkedCarShadows(
    carGrid,
    groundY,
    curbGrid,
    radarGround,
    minX,
    minZ,
    cellSize,
    cols,
    rows
  );

  return {
    group: mapGroup,
    colliders,
    playerSpawn: { x: pSpawn.x, z: pSpawn.z, yaw: 0.35 },
    companionSpawn: { x: cSpawn.x, z: cSpawn.z, yaw: 0.35 },
    treeAnchors,
    detachedHouseSlots,
    parkedCarShadows,
    streetLampPositions,
    nightMaterials: {
      glassMats: glbGlassMats,
      streetLensMats: glbStreetLensMats,
    },
    surfaceGrid: radarGround,
    tileCount: tileCenters.size,
    meshCount,
    dispose: createExternalMapDisposer(uniqueGeos, uniqueMats, sharedPbrTexSet),
  };
}
