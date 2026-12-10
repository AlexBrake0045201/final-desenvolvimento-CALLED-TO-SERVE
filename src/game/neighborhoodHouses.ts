import * as THREE from 'three';
import { ResourceTracker } from './core/ResourceTracker';
import { DetachedHouseSlot } from './externalMap';
import { applyDirtGradientShader, getRoofTilePbr, getSharedArchitecturalTextures, getSoilPbr } from './materials/pbrCache';
import { DoorTarget, SpatialWorldGrid } from './types';

export interface NeighborhoodHousesHandle {
  group: THREE.Group;
  houseCount: number;
  drawCallCount: number;
  doorTargets: DoorTarget[];
  nightMaterials: {
    glassMats: THREE.MeshStandardMaterial[];
    curtainMats: THREE.MeshStandardMaterial[];
    sconceMats: THREE.MeshStandardMaterial[];
  };
  dispose: () => void;
}

const VILA_MARIANA_STREETS = [
  'Rua Vergueiro',
  'Rua Domingos de Morais',
  'Rua Sena Madureira',
  'Rua França Pinto',
  'Rua Afonso Celso',
  'Rua Joaquim Távora',
  'Rua Pelotas',
  'Rua Dionísio da Costa',
];

const GROUND_Y = 0.4;

interface PaletteConfig {
  stuccoColor: number;
  roofColor: number;
  roofRoughness: number;
  woodColor: number;
  trimColor: number;
  sashColor: number;
}

// 4 contemporary Brazilian residential palettes sharing the same PBR textures
const PALETTES: ReadonlyArray<PaletteConfig> = [
  // 0: Areia Quente + Telha Terracota (padrão Casa-Piloto)
  {
    stuccoColor: 0xffffff,
    roofColor: 0xffffff,
    roofRoughness: 0.78,
    woodColor: 0xffffff,
    trimColor: 0xf1ece3,
    sashColor: 0x262c34,
  },
  // 1: Off-White Gelo + Telha Grafite Escura + Madeira Ripada Mel
  {
    stuccoColor: 0xf0f4f7,
    roofColor: 0x3b414b,
    roofRoughness: 0.72,
    woodColor: 0xffd79e,
    trimColor: 0xf6f7f8,
    sashColor: 0x222830,
  },
  // 2: Cinza-Quente Suave + Telha Cerâmica + Detalhes em Pedra Natural
  {
    stuccoColor: 0xd0ccc5,
    roofColor: 0xf4ded0,
    roofRoughness: 0.79,
    woodColor: 0xe6d4be,
    trimColor: 0xf2eee7,
    sashColor: 0x2b3038,
  },
  // 3: Palha/Creme Acolhedor + Telha Terracota + Esquadrias e Guarda-Corpo Brancos
  {
    stuccoColor: 0xf8ecd2,
    roofColor: 0xeb9e7d,
    roofRoughness: 0.77,
    woodColor: 0xf0d2b0,
    trimColor: 0xf7f4ed,
    sashColor: 0xeee9df,
  },
];

function applyBoxWorldUvs(
  geo: THREE.BufferGeometry,
  sx: number,
  sy: number,
  sz: number,
  tileMeters: number
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  if (!pos || !norm || !uv) return;

  const inv = 1 / Math.max(0.05, tileMeters);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));

    if (ny >= nx && ny >= nz) {
      uv.setXY(i, (x + sx * 0.5) * inv, (z + sz * 0.5) * inv);
    } else if (nx >= nz) {
      uv.setXY(i, (z + sz * 0.5) * inv, (y + sy * 0.5) * inv);
    } else {
      uv.setXY(i, (x + sx * 0.5) * inv, (y + sy * 0.5) * inv);
    }
  }
  uv.needsUpdate = true;
}

function createGableRoofSlopeGeometry(
  lengthAlongRidge: number,
  runHorizontal: number,
  riseVertical: number,
  thickness: number,
  sideSign: 1 | -1,
  ridgeAlongX: boolean,
  tileMeters: number
): THREE.BufferGeometry {
  const slopeLen = Math.hypot(runHorizontal, riseVertical);
  const hl = lengthAlongRidge * 0.5;
  const dirH = sideSign * runHorizontal;
  const dirY = -riseVertical;
  const nLen = Math.hypot(dirH, dirY);

  let pH = (riseVertical / nLen) * sideSign;
  let pY = runHorizontal / nLen;
  if (pY < 0) {
    pH = -pH;
    pY = -pY;
  }
  const offH = pH * thickness;
  const offY = pY * thickness;

  const tR: [number, number] = [0, riseVertical];
  const tE: [number, number] = [sideSign * runHorizontal, 0];
  const bE: [number, number] = [tE[0] - offH, tE[1] - offY];
  const bR: [number, number] = [tR[0] - offH, tR[1] - offY];

  const to3D = (along: number, cross: [number, number]): [number, number, number] =>
    ridgeAlongX ? [along, cross[1], cross[0]] : [cross[0], cross[1], along];

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    ud: [number, number]
  ) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(...ua, ...ub, ...uc, ...ua, ...uc, ...ud);
  };

  const uLen = lengthAlongRidge / tileMeters;
  const vSlope = slopeLen / tileMeters;
  const vThick = thickness / tileMeters;

  const pTR0 = to3D(-hl, tR);
  const pTR1 = to3D(hl, tR);
  const pTE0 = to3D(-hl, tE);
  const pTE1 = to3D(hl, tE);
  const pBE0 = to3D(-hl, bE);
  const pBE1 = to3D(hl, bE);
  const pBR0 = to3D(-hl, bR);
  const pBR1 = to3D(hl, bR);

  const flipWinding = (ridgeAlongX && sideSign < 0) || (!ridgeAlongX && sideSign > 0);
  const emitOrientedQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number],
    uv3: [number, number]
  ) => {
    if (!flipWinding) pushQuad(p0, p1, p2, p3, uv0, uv1, uv2, uv3);
    else pushQuad(p0, p3, p2, p1, uv0, uv3, uv2, uv1);
  };

  emitOrientedQuad(pTR0, pTE0, pTE1, pTR1, [0, vSlope], [0, 0], [uLen, 0], [uLen, vSlope]);
  emitOrientedQuad(pBR0, pBR1, pBE1, pBE0, [0, vSlope], [uLen, vSlope], [uLen, 0], [0, 0]);
  emitOrientedQuad(pTE0, pBE0, pBE1, pTE1, [0, vThick], [0, 0], [uLen, 0], [uLen, vThick]);
  emitOrientedQuad(pTR0, pTR1, pBR1, pBR0, [0, vThick], [uLen, vThick], [uLen, 0], [0, 0]);
  emitOrientedQuad(pTR0, pBR0, pBE0, pTE0, [0, vSlope], [0, vSlope - vThick], [vSlope, 0], [vSlope, vThick]);
  emitOrientedQuad(pTR1, pTE1, pBE1, pBR1, [0, vSlope], [vSlope, vThick], [vSlope, 0], [0, vSlope - vThick]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function createTriangularGableGeometry(
  baseWidth: number,
  height: number,
  thickness: number,
  alongZBase: boolean,
  tileMeters: number
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-baseWidth * 0.5, 0);
  shape.lineTo(baseWidth * 0.5, 0);
  shape.lineTo(0, height);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    steps: 1,
  });
  geo.translate(0, 0, -thickness * 0.5);
  if (alongZBase) geo.rotateY(Math.PI * 0.5);
  geo.computeVertexNormals();

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const inv = 1 / tileMeters;
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(norm.getX(i));
    uv.setXY(i, (nx > 0.5 ? pos.getZ(i) : pos.getX(i)) * inv, pos.getY(i) * inv);
  }
  uv.needsUpdate = true;
  return geo;
}

interface BatchBucket {
  matKey: string;
  castShadow: boolean;
  renderOrder: number;
  positions: number[];
  normals: number[];
  uvs: number[];
}

/**
 * Merges static geometry primitives into per-(quadrant, material) buffers so all 68 houses
 * render with ~20 visible draw calls while maintaining frustum culling.
 */
class StaticBatchCollector {
  private buckets = new Map<string, BatchBucket>();
  private normalMat = new THREE.Matrix3();
  private tmpPos = new THREE.Vector3();
  private tmpNorm = new THREE.Vector3();

  public addGeometry(
    quadrant: string,
    matKey: string,
    geo: THREE.BufferGeometry,
    worldMatrix: THREE.Matrix4,
    castShadow: boolean,
    renderOrder = 0
  ): void {
    const key = `${quadrant}:${matKey}:${castShadow ? 1 : 0}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { matKey, castShadow, renderOrder, positions: [], normals: [], uvs: [] };
      this.buckets.set(key, bucket);
    }

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
    if (!pos || !norm) return;

    this.normalMat.getNormalMatrix(worldMatrix);
    const idx = geo.index;
    const count = idx ? idx.count : pos.count;

    for (let k = 0; k < count; k++) {
      const vi = idx ? idx.getX(k) : k;
      this.tmpPos.fromBufferAttribute(pos, vi).applyMatrix4(worldMatrix);
      this.tmpNorm.fromBufferAttribute(norm, vi).applyMatrix3(this.normalMat).normalize();

      bucket.positions.push(this.tmpPos.x, this.tmpPos.y, this.tmpPos.z);
      bucket.normals.push(this.tmpNorm.x, this.tmpNorm.y, this.tmpNorm.z);
      if (uv) {
        bucket.uvs.push(uv.getX(vi), uv.getY(vi));
      } else {
        bucket.uvs.push(0, 0);
      }
    }
  }

  public finalize(
    parent: THREE.Group,
    materials: Record<string, THREE.Material>,
    castShadowsEnabled: boolean,
    trackedGeos: THREE.BufferGeometry[],
    receiveShadowsEnabled = true
  ): number {
    let drawCalls = 0;
    for (const bucket of this.buckets.values()) {
      if (bucket.positions.length === 0) continue;
      const mat = materials[bucket.matKey];
      if (!mat) continue;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.positions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.normals, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uvs, 2));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      trackedGeos.push(geo);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = castShadowsEnabled && bucket.castShadow;
      mesh.receiveShadow = receiveShadowsEnabled;
      mesh.renderOrder = bucket.renderOrder;
      parent.add(mesh);
      drawCalls++;
    }
    return drawCalls;
  }
}

interface ResolvedLotPlacement {
  slot: DetachedHouseSlot;
  centerX: number;
  centerZ: number;
  yaw: number;
  mirrorX: 1 | -1;
  totalW: number;
  mainD: number;
  porchD: number;
  mainZ0: number;
  mainZ1: number;
  mainCZ: number;
  garW: number;
  mainW: number;
  garD: number;
  garX0: number;
  garX1: number;
  garCX: number;
  garZ0: number;
  garZ1: number;
  garCZ: number;
  mainX0: number;
  mainX1: number;
  mainCX: number;
  porchW: number;
  porchX0: number;
  porchX1: number;
  porchCX: number;
  porchZ0: number;
  porchZ1: number;
  porchCZ: number;
  leftWallX: number;
  rightWallX: number;
  wallBackZ: number;
  wallFrontZ: number;
  safeFrontLimit: number;
}

const CURB_CLEARANCE_M = 0.8;

function sampleGridCell(
  grid: SpatialWorldGrid,
  wx: number,
  wz: number
): { curb: number; car: number; preserved: number; groundY: number; surface: number } {
  const gx = Math.floor((wx - grid.minX) / grid.cellSize);
  const gz = Math.floor((wz - grid.minZ) / grid.cellSize);
  if (gx < 0 || gx >= grid.cols || gz < 0 || gz >= grid.rows) {
    return { curb: 1, car: 0, preserved: 1, groundY: 0, surface: 1 };
  }
  const cid = gz * grid.cols + gx;
  return {
    curb: grid.curbGrid ? grid.curbGrid[cid] : 0,
    car: grid.carGrid ? grid.carGrid[cid] : 0,
    preserved: grid.preservedBlocked ? grid.preservedBlocked[cid] : 0,
    groundY: grid.groundY[cid],
    surface: grid.surfaceGrid ? grid.surfaceGrid[cid] : 5,
  };
}

function measureCurbExtents(
  grid: SpatialWorldGrid,
  cx: number,
  cz: number,
  yaw: number,
  w: number,
  d: number
): { maxFront: number; maxLeft: number; maxRight: number } {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const frontScanHalfW = Math.min(w * 0.36, 5.2);
  const startZ = Math.max(0.5, d * 0.5 - 0.5);
  let maxFront = 16.0;
  for (let lz = startZ; lz <= 16.0; lz += 0.25) {
    let hit = false;
    for (let lx = -frontScanHalfW; lx <= frontScanHalfW; lx += 0.45) {
      const cell = sampleGridCell(grid, cx + lx * cosY + lz * sinY, cz - lx * sinY + lz * cosY);
      if (cell.curb > 0 || cell.car > 0) {
        hit = true;
        break;
      }
    }
    if (hit) {
      maxFront = lz;
      break;
    }
  }

  const sideEndZ = Math.min(maxFront - 0.1, d * 0.5 + 4.8);
  const startSide = Math.max(3.0, w * 0.35);
  let maxLeft = 12.0;
  let maxRight = 12.0;
  for (let dist = startSide; dist <= 12.0; dist += 0.25) {
    let hitL = false;
    let hitR = false;
    for (let lz = -d * 0.5 - 0.3; lz <= sideEndZ; lz += 0.45) {
      if (!hitL) {
        const cL = sampleGridCell(grid, cx - dist * cosY + lz * sinY, cz + dist * sinY + lz * cosY);
        if (cL.curb > 0 || cL.car > 0) hitL = true;
      }
      if (!hitR) {
        const cR = sampleGridCell(grid, cx + dist * cosY + lz * sinY, cz - dist * sinY + lz * cosY);
        if (cR.curb > 0 || cR.car > 0) hitR = true;
      }
      if (hitL && hitR) break;
    }
    if (hitL && maxLeft === 12.0) maxLeft = dist;
    if (hitR && maxRight === 12.0) maxRight = dist;
    if (maxLeft < 12.0 && maxRight < 12.0) break;
  }

  return { maxFront, maxLeft, maxRight };
}

function buildLotDimensions(
  slot: DetachedHouseSlot,
  mirrorX: 1 | -1,
  centerX: number,
  centerZ: number,
  yaw: number,
  targetW: number,
  targetD: number,
  maxFront: number,
  maxLeft: number,
  maxRight: number
): ResolvedLotPlacement {
  const minSideCurb = Math.min(maxLeft, maxRight);
  const totalW = Math.min(16.2, Math.max(8.8, Math.min(targetW, (minSideCurb - 1.32) * 2)));
  const defaultMainD = Math.min(9.6, Math.max(7.6, targetD));
  const mainZ0 = -defaultMainD * 0.5;

  // Enforce >= 0.80 m from frontmost masonry wall/pillar/planter edge to curb/sidewalk
  const safeFrontLimit = maxFront - CURB_CLEARANCE_M;
  const maxBodyPlusPorch = Math.max(6.0, safeFrontLimit - 0.38 - mainZ0);

  const porchD =
    maxBodyPlusPorch >= defaultMainD + 1.62
      ? 1.62
      : Math.min(1.52, Math.max(1.16, maxBodyPlusPorch * 0.18));
  const mainD = Math.min(defaultMainD, Math.max(4.8, maxBodyPlusPorch - porchD));
  const mainZ1 = mainZ0 + mainD;
  const mainCZ = (mainZ0 + mainZ1) * 0.5;

  const garW = Math.min(4.05, Math.max(3.15, totalW * 0.268));
  const mainW = totalW - garW;
  const garD = Math.min(mainD * 0.85, Math.max(4.2, mainD - 0.35));

  const garX0 = -totalW * 0.5;
  const garX1 = garX0 + garW;
  const garCX = (garX0 + garX1) * 0.5;
  const garZ1 = mainZ1 - 0.35;
  const garZ0 = garZ1 - garD;
  const garCZ = (garZ0 + garZ1) * 0.5;

  const mainX0 = garX1;
  const mainX1 = totalW * 0.5;
  const mainCX = (mainX0 + mainX1) * 0.5;

  const porchW = Math.min(4.15, Math.max(3.2, mainW * 0.37));
  const porchX0 = mainX0 + Math.min(0.88, mainW * 0.08);
  const porchX1 = porchX0 + porchW;
  const porchCX = (porchX0 + porchX1) * 0.5;
  const porchZ0 = mainZ1;
  const porchZ1 = porchZ0 + porchD;
  const porchCZ = (porchZ0 + porchZ1) * 0.5;

  const wallOffsetOut = 0.56;
  const canonNegLimit = mirrorX === 1 ? maxLeft : maxRight;
  const canonPosLimit = mirrorX === 1 ? maxRight : maxLeft;
  const leftWallX = Math.min(
    -totalW * 0.5 - 0.34,
    Math.max(-totalW * 0.5 - wallOffsetOut, -(canonNegLimit - CURB_CLEARANCE_M - 0.2))
  );
  const rightWallX = Math.max(
    totalW * 0.5 + 0.34,
    Math.min(totalW * 0.5 + wallOffsetOut, canonPosLimit - CURB_CLEARANCE_M - 0.2)
  );
  const wallBackZ = mainZ0 - 0.5;
  const wallFrontZ = Math.max(porchZ1 + 0.14, Math.min(mainZ1 + 4.4, safeFrontLimit - 0.34));

  return {
    slot,
    centerX,
    centerZ,
    yaw,
    mirrorX,
    totalW,
    mainD,
    porchD,
    mainZ0,
    mainZ1,
    mainCZ,
    garW,
    mainW,
    garD,
    garX0,
    garX1,
    garCX,
    garZ0,
    garZ1,
    garCZ,
    mainX0,
    mainX1,
    mainCX,
    porchW,
    porchX0,
    porchX1,
    porchCX,
    porchZ0,
    porchZ1,
    porchCZ,
    leftWallX,
    rightWallX,
    wallBackZ,
    wallFrontZ,
    safeFrontLimit,
  };
}

function evaluateFootprintClearance(
  grid: SpatialWorldGrid,
  lot: ResolvedLotPlacement,
  priorLots: ResolvedLotPlacement[]
): { hardHits: number; haloHits: number; lotHits: number } {
  const cosY = Math.cos(lot.yaw);
  const sinY = Math.sin(lot.yaw);

  const xMinLocal = Math.min(lot.mirrorX * lot.leftWallX, lot.mirrorX * lot.rightWallX) - 0.18;
  const xMaxLocal = Math.max(lot.mirrorX * lot.leftWallX, lot.mirrorX * lot.rightWallX) + 0.18;
  const zMinLocal = lot.wallBackZ - 0.18;
  const zMaxLocal = Math.max(lot.porchZ1 + 0.44, lot.wallFrontZ + 0.32);

  let hardHits = 0;
  let haloHits = 0;

  const nX = Math.max(7, Math.ceil((xMaxLocal - xMinLocal) / 0.45) + 1);
  const nZ = Math.max(7, Math.ceil((zMaxLocal - zMinLocal) / 0.45) + 1);

  for (let ix = 0; ix < nX; ix++) {
    const lx = xMinLocal + (ix / (nX - 1)) * (xMaxLocal - xMinLocal);
    for (let iz = 0; iz < nZ; iz++) {
      const lz = zMinLocal + (iz / (nZ - 1)) * (zMaxLocal - zMinLocal);
      const wx = lot.centerX + lx * cosY + lz * sinY;
      const wz = lot.centerZ - lx * sinY + lz * cosY;
      const c = sampleGridCell(grid, wx, wz);
      if (c.curb > 0 || c.car > 0 || c.preserved > 0 || c.groundY < 0.3) {
        hardHits++;
      }
    }
  }

  // Verify 0.80 m curb/sidewalk/car halo around the entire structural box
  const hx0 = xMinLocal - CURB_CLEARANCE_M;
  const hx1 = xMaxLocal + CURB_CLEARANCE_M;
  const hz0 = zMinLocal - CURB_CLEARANCE_M;
  const hz1 = zMaxLocal + CURB_CLEARANCE_M;
  const checkHaloPt = (lx: number, lz: number) => {
    const wx = lot.centerX + lx * cosY + lz * sinY;
    const wz = lot.centerZ - lx * sinY + lz * cosY;
    const c = sampleGridCell(grid, wx, wz);
    if (c.curb > 0 || c.car > 0) haloHits++;
  };
  for (let ix = 0; ix < nX + 2; ix++) {
    const lx = hx0 + (ix / (nX + 1)) * (hx1 - hx0);
    checkHaloPt(lx, hz0);
    checkHaloPt(lx, hz1);
  }
  for (let iz = 0; iz < nZ + 2; iz++) {
    const lz = hz0 + (iz / (nZ + 1)) * (hz1 - hz0);
    checkHaloPt(hx0, lz);
    checkHaloPt(hx1, lz);
  }

  // Ensure no overlap with previously placed detached houses
  let lotHits = 0;
  for (const prev of priorLots) {
    const dx = lot.centerX - prev.centerX;
    const dz = lot.centerZ - prev.centerZ;
    if (dx * dx + dz * dz > 625) continue;
    const pCos = Math.cos(prev.yaw);
    const pSin = Math.sin(prev.yaw);
    const pXMin = Math.min(prev.mirrorX * prev.leftWallX, prev.mirrorX * prev.rightWallX) - 0.5;
    const pXMax = Math.max(prev.mirrorX * prev.leftWallX, prev.mirrorX * prev.rightWallX) + 0.5;
    const pZMin = prev.wallBackZ - 0.5;
    const pZMax = Math.max(prev.porchZ1 + 0.44, prev.wallFrontZ + 0.35) + 0.5;
    for (const cxLocal of [xMinLocal, 0, xMaxLocal]) {
      for (const czLocal of [zMinLocal, 0, zMaxLocal]) {
        const wx = lot.centerX + cxLocal * cosY + czLocal * sinY;
        const wz = lot.centerZ - cxLocal * sinY + czLocal * cosY;
        const rx = wx - prev.centerX;
        const rz = wz - prev.centerZ;
        const plx = rx * pCos - rz * pSin;
        const plz = rx * pSin + rz * pCos;
        if (plx >= pXMin && plx <= pXMax && plz >= pZMin && plz <= pZMax) {
          lotHits++;
        }
      }
    }
  }

  return { hardHits, haloHits, lotHits };
}

function resolveSafeLotPlacement(
  slot: DetachedHouseSlot,
  mirrorX: 1 | -1,
  grid: SpatialWorldGrid | undefined,
  priorLots: ResolvedLotPlacement[]
): ResolvedLotPlacement {
  if (!grid || !grid.curbGrid) {
    return buildLotDimensions(
      slot,
      mirrorX,
      slot.centerX,
      slot.centerZ,
      slot.yaw,
      slot.width,
      slot.depth,
      slot.maxFrontExtent,
      slot.maxLeftExtent,
      slot.maxRightExtent
    );
  }

  const centerSample = sampleGridCell(grid, slot.centerX, slot.centerZ);
  const sinOrig = Math.sin(slot.yaw);
  const cosOrig = Math.cos(slot.yaw);

  // Fast path: check original lot anchor first if centered on grass
  if (centerSample.curb === 0 && centerSample.car === 0) {
    const ex = measureCurbExtents(grid, slot.centerX, slot.centerZ, slot.yaw, slot.width, slot.depth);
    const direct = buildLotDimensions(
      slot,
      mirrorX,
      slot.centerX,
      slot.centerZ,
      slot.yaw,
      slot.width,
      slot.depth,
      ex.maxFront,
      ex.maxLeft,
      ex.maxRight
    );
    const ev = evaluateFootprintClearance(grid, direct, priorLots);
    if (ev.hardHits === 0 && ev.haloHits === 0 && ev.lotHits === 0) {
      return direct;
    }
  }

  // Case A: Raw GLB center sits directly on asphalt/sidewalk (e.g. Plot_0 / Plot_4 edge lots).
  // Retreat inward onto the lot's adjacent grass block and face outward toward the street/sidewalk.
  if (centerSample.curb > 0) {
    for (let dist = 14.0; dist <= 24.0; dist += 0.5) {
      for (const dirSign of [1, -1]) {
        const cx = slot.centerX + dirSign * dist * sinOrig;
        const cz = slot.centerZ + dirSign * dist * cosOrig;
        if (sampleGridCell(grid, cx, cz).curb > 0) continue;

        for (const yawCand of [slot.yaw + Math.PI, slot.yaw]) {
          const ex = measureCurbExtents(grid, cx, cz, yawCand, slot.width, slot.depth);
          const cand = buildLotDimensions(
            slot,
            mirrorX,
            cx,
            cz,
            yawCand,
            slot.width,
            slot.depth,
            ex.maxFront,
            ex.maxLeft,
            ex.maxRight
          );
          const ev = evaluateFootprintClearance(grid, cand, priorLots);
          if (ev.hardHits === 0 && ev.haloHits === 0 && ev.lotHits === 0) {
            return cand;
          }
        }
      }
    }
  }

  // Case B: Lot is on grass but corner/wall touches a curved cul-de-sac curb or side sidewalk.
  // Shift opposite to the street (inward onto grass) and/or laterally away from the curb,
  // compacting depth/width slightly if needed until 100% grass-only & >= 0.80 m from curb.
  const candidates: Array<{ dx: number; dz: number; sw: number; sd: number; cost: number }> = [];
  for (const dz of [0, -0.5, -1.0, -1.5, -2.0, -2.5, -3.0, -3.5, -4.0, -4.8]) {
    for (const dx of [0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.0, -2.0, 2.5, -2.5, 3.0, -3.0, 3.8, -3.8]) {
      for (const sd of [1.0, 0.92, 0.84]) {
        for (const sw of [1.0, 0.92, 0.85]) {
          candidates.push({
            dx,
            dz,
            sw,
            sd,
            cost: Math.hypot(dx, dz) + (1 - sd) * 7 + (1 - sw) * 7,
          });
        }
      }
    }
  }
  candidates.sort((a, b) => a.cost - b.cost);

  let fallbackBest: ResolvedLotPlacement | null = null;
  let fallbackPenalty = Infinity;

  for (const c of candidates) {
    const cx = slot.centerX + c.dx * cosOrig + c.dz * sinOrig;
    const cz = slot.centerZ - c.dx * sinOrig + c.dz * cosOrig;
    const ex = measureCurbExtents(grid, cx, cz, slot.yaw, slot.width * c.sw, slot.depth * c.sd);
    const cand = buildLotDimensions(
      slot,
      mirrorX,
      cx,
      cz,
      slot.yaw,
      slot.width * c.sw,
      slot.depth * c.sd,
      ex.maxFront,
      ex.maxLeft,
      ex.maxRight
    );
    const ev = evaluateFootprintClearance(grid, cand, priorLots);
    if (ev.hardHits === 0 && ev.haloHits === 0 && ev.lotHits === 0) {
      return cand;
    }
    const pen = ev.hardHits * 100 + ev.haloHits * 10 + ev.lotHits * 200 + c.cost;
    if (pen < fallbackPenalty) {
      fallbackPenalty = pen;
      fallbackBest = cand;
    }
  }

  return (
    fallbackBest ??
    buildLotDimensions(
      slot,
      mirrorX,
      slot.centerX,
      slot.centerZ,
      slot.yaw,
      slot.width,
      slot.depth,
      slot.maxFrontExtent,
      slot.maxLeftExtent,
      slot.maxRightExtent
    )
  );
}

function stampBoxBlocked(
  grid: SpatialWorldGrid,
  cx: number,
  cz: number,
  yaw: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  heightTop: number
): void {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const corners = [
    [x0, z0],
    [x1, z0],
    [x0, z1],
    [x1, z1],
  ];
  let minWX = Infinity;
  let maxWX = -Infinity;
  let minWZ = Infinity;
  let maxWZ = -Infinity;
  for (const [lx, lz] of corners) {
    const wx = cx + lx * cosY + lz * sinY;
    const wz = cz - lx * sinY + lz * cosY;
    minWX = Math.min(minWX, wx);
    maxWX = Math.max(maxWX, wx);
    minWZ = Math.min(minWZ, wz);
    maxWZ = Math.max(maxWZ, wz);
  }
  const gx0 = Math.max(0, Math.floor((minWX - grid.minX) / grid.cellSize));
  const gx1 = Math.min(grid.cols - 1, Math.floor((maxWX - grid.minX) / grid.cellSize));
  const gz0 = Math.max(0, Math.floor((minWZ - grid.minZ) / grid.cellSize));
  const gz1 = Math.min(grid.rows - 1, Math.floor((maxWZ - grid.minZ) / grid.cellSize));

  for (let gz = gz0; gz <= gz1; gz++) {
    const wz = grid.minZ + (gz + 0.5) * grid.cellSize;
    for (let gx = gx0; gx <= gx1; gx++) {
      const wx = grid.minX + (gx + 0.5) * grid.cellSize;
      const dx = wx - cx;
      const dz = wz - cz;
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      if (lx >= x0 - 0.12 && lx <= x1 + 0.12 && lz >= z0 - 0.12 && lz <= z1 + 0.12) {
        const cid = gz * grid.cols + gx;
        grid.blocked[cid] = 1;
        if (heightTop > grid.maxHeight[cid]) {
          grid.maxHeight[cid] = heightTop;
        }
      }
    }
  }
}

export function buildNeighborhoodDetachedHouses(
  slots: DetachedHouseSlot[],
  maxAnisotropy: number,
  castShadows: boolean,
  spatialGrid?: SpatialWorldGrid,
  resourceTracker?: ResourceTracker,
  mobileLite = false
): NeighborhoodHousesHandle {
  const group = new THREE.Group();
  group.name = 'neighborhood-detached-houses';

  if (slots.length === 0) {
    return {
      group,
      houseCount: 0,
      drawCallCount: 0,
      doorTargets: [],
      nightMaterials: {
        glassMats: [],
        curtainMats: [],
        sconceMats: [],
      },
      dispose: () => {},
    };
  }

  const tex = mobileLite ? null : getSharedArchitecturalTextures(resourceTracker, maxAnisotropy);
  const pbrRes = maxAnisotropy <= 4 ? 512 : 1024;
  const roofPbr = mobileLite ? null : getRoofTilePbr(resourceTracker, maxAnisotropy, pbrRes);
  const soilPbr = mobileLite ? null : getSoilPbr(resourceTracker, maxAnisotropy, pbrRes);
  const trackedGeos: THREE.BufferGeometry[] = [];
  const trackedMats: THREE.Material[] = [];
  const trackedInstanced: THREE.InstancedMesh[] = [];
  const trackM = <T extends THREE.Material>(m: T): T => {
    trackedMats.push(m);
    return m;
  };

  // Shared materials across all 68 houses (Desktop PBR vs Mobile Lite MeshLambertMaterial)
  const materials: Record<string, THREE.Material> = mobileLite
    ? {
        stone: trackM(new THREE.MeshLambertMaterial({ color: 0x8d887e })),
        garageDoor: trackM(new THREE.MeshLambertMaterial({ color: 0x4b515a })),
        porchTile: trackM(new THREE.MeshLambertMaterial({ color: 0xc8c0b4 })),
        steppingStone: trackM(
          new THREE.MeshLambertMaterial({
            color: 0xc8c0b4,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          })
        ),
        brushedSteel: trackM(new THREE.MeshLambertMaterial({ color: 0xc2c8d0 })),
        glass: trackM(
          new THREE.MeshLambertMaterial({
            color: 0x456582,
            transparent: true,
            opacity: 0.68,
          })
        ),
        curtain: trackM(new THREE.MeshLambertMaterial({ color: 0xece6dc })),
        interiorShadow: trackM(new THREE.MeshLambertMaterial({ color: 0x1e2228 })),
        flatRoof: trackM(new THREE.MeshLambertMaterial({ color: 0x5c6066 })),
        sconceGlow: trackM(
          new THREE.MeshLambertMaterial({
            color: 0xfff3d8,
            emissive: 0xffb85c,
            emissiveIntensity: 1.5,
          })
        ),
        soil: trackM(new THREE.MeshLambertMaterial({ color: 0x4b3b2c })),
      }
    : {
        stone: trackM(
          new THREE.MeshStandardMaterial({
            map: tex!.stoneMap,
            normalMap: tex!.stoneNormal,
            normalScale: new THREE.Vector2(1.05, 1.05),
            roughness: 0.86,
            metalness: 0.0,
            envMapIntensity: 0.45,
          })
        ),
        garageDoor: trackM(
          new THREE.MeshStandardMaterial({
            map: tex!.garageDoorMap,
            normalMap: tex!.garageDoorNormal,
            normalScale: new THREE.Vector2(0.75, 0.75),
            roughness: 0.42,
            metalness: 0.28,
            envMapIntensity: 0.78,
          })
        ),
        porchTile: trackM(
          new THREE.MeshStandardMaterial({
            map: tex!.porchTileMap,
            normalMap: tex!.porchTileNormal,
            normalScale: new THREE.Vector2(0.75, 0.75),
            roughness: 0.74,
            metalness: 0.02,
            envMapIntensity: 0.5,
          })
        ),
        steppingStone: trackM(
          new THREE.MeshStandardMaterial({
            map: tex!.porchTileMap,
            normalMap: tex!.porchTileNormal,
            normalScale: new THREE.Vector2(0.75, 0.75),
            roughness: 0.76,
            metalness: 0.02,
            envMapIntensity: 0.5,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          })
        ),
        brushedSteel: trackM(
          new THREE.MeshStandardMaterial({
            color: 0xc2c8d0,
            roughness: 0.28,
            metalness: 0.82,
            envMapIntensity: 0.95,
          })
        ),
        glass: trackM(
          new THREE.MeshPhysicalMaterial({
            color: 0x456582,
            roughness: 0.05,
            metalness: 0.12,
            ior: 1.52,
            reflectivity: 0.92,
            clearcoat: 1.0,
            clearcoatRoughness: 0.04,
            envMapIntensity: 1.9,
            transparent: true,
            opacity: 0.68,
          })
        ),
        curtain: trackM(
          new THREE.MeshStandardMaterial({
            color: 0xece6dc,
            roughness: 0.92,
            metalness: 0.0,
            envMapIntensity: 0.24,
          })
        ),
        interiorShadow: trackM(
          new THREE.MeshStandardMaterial({
            color: 0x1e2228,
            roughness: 0.95,
            metalness: 0.0,
            envMapIntensity: 0.12,
          })
        ),
        flatRoof: trackM(
          new THREE.MeshStandardMaterial({
            color: 0x5c6066,
            roughness: 0.9,
            metalness: 0.02,
            envMapIntensity: 0.4,
          })
        ),
        sconceGlow: trackM(
          new THREE.MeshStandardMaterial({
            color: 0xfff3d8,
            emissive: 0xffb85c,
            emissiveIntensity: 1.5,
            roughness: 0.22,
            metalness: 0.0,
          })
        ),
        soil: trackM(
          new THREE.MeshStandardMaterial({
            map: soilPbr!.map,
            normalMap: soilPbr!.normalMap,
            normalScale: new THREE.Vector2(1.15, 1.15),
            roughnessMap: soilPbr!.roughnessMap,
            aoMap: soilPbr!.aoMap,
            aoMapIntensity: 0.9,
            roughness: 0.94,
            metalness: 0.0,
            envMapIntensity: 0.28,
          })
        ),
      };

  const LITE_STUCCO_COLORS = [0xe8dfd0, 0xf0f4f7, 0xe8e2d5, 0xede6da];
  const LITE_ROOF_COLORS = [0x9c4d38, 0x3b414b, 0x7a4232, 0x525862];
  const LITE_WOOD_COLORS = [0x8a5b36, 0xa8713e, 0x734928, 0x946239];

  PALETTES.forEach((p, idx) => {
    if (mobileLite) {
      materials[`stucco_${idx}`] = trackM(
        new THREE.MeshLambertMaterial({
          color: LITE_STUCCO_COLORS[idx % LITE_STUCCO_COLORS.length],
        })
      );
      materials[`roof_${idx}`] = trackM(
        new THREE.MeshLambertMaterial({
          color: LITE_ROOF_COLORS[idx % LITE_ROOF_COLORS.length],
        })
      );
      materials[`wood_${idx}`] = trackM(
        new THREE.MeshLambertMaterial({
          color: LITE_WOOD_COLORS[idx % LITE_WOOD_COLORS.length],
        })
      );
      materials[`trim_${idx}`] = trackM(new THREE.MeshLambertMaterial({ color: p.trimColor }));
      materials[`sash_${idx}`] = trackM(new THREE.MeshLambertMaterial({ color: p.sashColor }));
      return;
    }

    const stuccoMat = trackM(
      new THREE.MeshStandardMaterial({
        color: p.stuccoColor,
        map: tex!.stuccoMap,
        normalMap: tex!.stuccoNormal,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: tex!.stuccoRoughness,
        roughness: 0.9,
        metalness: 0.0,
        envMapIntensity: 0.54,
      })
    );
    applyDirtGradientShader(stuccoMat, 0.4, 0.9, 0.22);
    materials[`stucco_${idx}`] = stuccoMat;
    materials[`roof_${idx}`] = trackM(
      new THREE.MeshStandardMaterial({
        color: p.roofColor,
        map: roofPbr!.map,
        normalMap: roofPbr!.normalMap,
        normalScale: new THREE.Vector2(1.2, 1.2),
        roughnessMap: roofPbr!.roughnessMap,
        aoMap: roofPbr!.aoMap,
        aoMapIntensity: 0.86,
        roughness: p.roofRoughness,
        metalness: idx === 1 ? 0.08 : 0.02,
        envMapIntensity: 0.48,
      })
    );
    materials[`wood_${idx}`] = trackM(
      new THREE.MeshStandardMaterial({
        color: p.woodColor,
        map: tex!.woodSlatsMap,
        normalMap: tex!.woodSlatsNormal,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.68,
        metalness: 0.02,
        envMapIntensity: 0.55,
      })
    );
    materials[`trim_${idx}`] = trackM(
      new THREE.MeshStandardMaterial({
        color: p.trimColor,
        roughness: 0.48,
        metalness: 0.04,
        envMapIntensity: 0.62,
      })
    );
    materials[`sash_${idx}`] = trackM(
      new THREE.MeshStandardMaterial({
        color: p.sashColor,
        roughness: idx === 3 ? 0.45 : 0.36,
        metalness: idx === 3 ? 0.08 : 0.52,
        envMapIntensity: 0.8,
      })
    );
  });

  const collector = new StaticBatchCollector();
  const slotRootMat = new THREE.Matrix4();
  const localMat = new THREE.Matrix4();
  const worldMat = new THREE.Matrix4();
  const tmpEuler = new THREE.Euler();
  const tmpQuat = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3(1, 1, 1);

  interface FoliagePlacement {
    x: number;
    y: number;
    z: number;
    yaw: number;
    scale: number;
    kind: 'grass' | 'broad' | 'shrub';
  }
  const grassPlacements: FoliagePlacement[] = [];
  const broadPlacements: FoliagePlacement[] = [];

  const resolvedLots: ResolvedLotPlacement[] = [];
  for (const slot of slots) {
    const mirrorX: 1 | -1 = Math.floor(slot.variantIndex / PALETTES.length) % 2 === 1 ? -1 : 1;
    resolvedLots.push(resolveSafeLotPlacement(slot, mirrorX, spatialGrid, resolvedLots));
  }

  // Restore non-detached-house colliders inside original stripped house OBBs, then stamp exact final house/wall colliders
  if (spatialGrid && spatialGrid.preservedBlocked && spatialGrid.preservedMaxHeight) {
    for (const lot of resolvedLots) {
      const sl = lot.slot;
      const cosY = Math.cos(sl.yaw);
      const sinY = Math.sin(sl.yaw);
      const hx = sl.width * 0.5 + 1.65;
      const zMin = -sl.depth * 0.5 - 1.65;
      const zMax = sl.depth * 0.5 + 3.85;
      const corners = [
        [-hx, zMin],
        [hx, zMin],
        [-hx, zMax],
        [hx, zMax],
      ];
      let minWX = Infinity;
      let maxWX = -Infinity;
      let minWZ = Infinity;
      let maxWZ = -Infinity;
      for (const [lx, lz] of corners) {
        const wx = sl.centerX + lx * cosY + lz * sinY;
        const wz = sl.centerZ - lx * sinY + lz * cosY;
        minWX = Math.min(minWX, wx);
        maxWX = Math.max(maxWX, wx);
        minWZ = Math.min(minWZ, wz);
        maxWZ = Math.max(maxWZ, wz);
      }
      const gx0 = Math.max(0, Math.floor((minWX - spatialGrid.minX) / spatialGrid.cellSize));
      const gx1 = Math.min(
        spatialGrid.cols - 1,
        Math.floor((maxWX - spatialGrid.minX) / spatialGrid.cellSize)
      );
      const gz0 = Math.max(0, Math.floor((minWZ - spatialGrid.minZ) / spatialGrid.cellSize));
      const gz1 = Math.min(
        spatialGrid.rows - 1,
        Math.floor((maxWZ - spatialGrid.minZ) / spatialGrid.cellSize)
      );
      for (let gz = gz0; gz <= gz1; gz++) {
        const wz = spatialGrid.minZ + (gz + 0.5) * spatialGrid.cellSize;
        for (let gx = gx0; gx <= gx1; gx++) {
          const wx = spatialGrid.minX + (gx + 0.5) * spatialGrid.cellSize;
          const dx = wx - sl.centerX;
          const dz = wz - sl.centerZ;
          const lx = dx * cosY - dz * sinY;
          const lz = dx * sinY + dz * cosY;
          if (Math.abs(lx) <= hx && lz >= zMin && lz <= zMax) {
            const cid = gz * spatialGrid.cols + gx;
            spatialGrid.blocked[cid] = spatialGrid.preservedBlocked[cid];
            spatialGrid.maxHeight[cid] = spatialGrid.preservedMaxHeight[cid];
          }
        }
      }
    }
  }

  const doorTargets: DoorTarget[] = [];

  for (let lotIdx = 0; lotIdx < resolvedLots.length; lotIdx++) {
    const lot = resolvedLots[lotIdx];
    const slot = lot.slot;
    const pIdx = slot.variantIndex % PALETTES.length;
    const mirrorX = lot.mirrorX;
    const isSingleStory = slot.height < 4.5;
    const quadrant = `${lot.centerX >= 0 ? 'E' : 'W'}${lot.centerZ >= 0 ? 'S' : 'N'}`;

    const stuccoKey = `stucco_${pIdx}`;
    const roofKey = `roof_${pIdx}`;
    const woodKey = `wood_${pIdx}`;
    const trimKey = `trim_${pIdx}`;
    const sashKey = `sash_${pIdx}`;

    tmpEuler.set(0, lot.yaw, 0);
    tmpQuat.setFromEuler(tmpEuler);
    tmpPos.set(lot.centerX, 0, lot.centerZ);
    slotRootMat.compose(tmpPos, tmpQuat, tmpScale);

    const addLocalGeo = (
      geo: THREE.BufferGeometry,
      lx: number,
      ly: number,
      lz: number,
      rx: number,
      ry: number,
      rz: number,
      matKey: string,
      shadowCast = true
    ) => {
      tmpEuler.set(rx, ry, rz);
      tmpQuat.setFromEuler(tmpEuler);
      tmpPos.set(lx, ly, lz);
      localMat.compose(tmpPos, tmpQuat, tmpScale);
      worldMat.multiplyMatrices(slotRootMat, localMat);
      collector.addGeometry(
        quadrant,
        matKey,
        geo,
        worldMat,
        shadowCast,
        matKey === 'glass' ? 2 : 0
      );
      geo.dispose();
    };

    const addBox = (
      w: number,
      h: number,
      d: number,
      cx: number,
      cy: number,
      cz: number,
      matKey: string,
      uvScaleMeters?: number,
      shadowCast = true,
      rx = 0,
      ry = 0,
      rz = 0
    ) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      if (uvScaleMeters) applyBoxWorldUvs(geo, w, h, d, uvScaleMeters);
      addLocalGeo(geo, mirrorX * cx, cy, cz, rx, ry, rz, matKey, shadowCast);
    };

    const {
      totalW,
      mainD,
      porchD,
      mainZ0,
      mainZ1,
      mainCZ,
      garW,
      mainW,
      garD,
      garX0,
      garX1,
      garCX,
      garZ0,
      garZ1,
      garCZ,
      mainX0,
      mainX1,
      mainCX,
      porchW,
      porchX0,
      porchX1,
      porchCX,
      porchZ0,
      porchZ1,
      porchCZ,
      leftWallX,
      rightWallX,
      wallBackZ,
      wallFrontZ,
      safeFrontLimit,
    } = lot;

    const wallH = isSingleStory ? 3.35 : 6.1;
    const eaveY = GROUND_Y + wallH;
    const roofRise = isSingleStory ? 1.85 : 2.5;
    const overhang = 0.68;

    if (spatialGrid) {
      const mx0 = Math.min(mirrorX * mainX0, mirrorX * mainX1);
      const mx1 = Math.max(mirrorX * mainX0, mirrorX * mainX1);
      const gx0 = Math.min(mirrorX * garX0, mirrorX * garX1);
      const gx1 = Math.max(mirrorX * garX0, mirrorX * garX1);
      const px0 = Math.min(mirrorX * porchX0, mirrorX * porchX1);
      const px1 = Math.max(mirrorX * porchX0, mirrorX * porchX1);
      const lwX = mirrorX * leftWallX;
      const rwX = mirrorX * rightWallX;
      stampBoxBlocked(spatialGrid, lot.centerX, lot.centerZ, lot.yaw, mx0, mx1, mainZ0, mainZ1, eaveY + roofRise);
      stampBoxBlocked(spatialGrid, lot.centerX, lot.centerZ, lot.yaw, gx0, gx1, garZ0, garZ1, GROUND_Y + 3.1);
      stampBoxBlocked(spatialGrid, lot.centerX, lot.centerZ, lot.yaw, px0, px1, porchZ0, porchZ1, GROUND_Y + 3.8);
      stampBoxBlocked(spatialGrid, lot.centerX, lot.centerZ, lot.yaw, lwX - 0.14, lwX + 0.14, wallBackZ, wallFrontZ, GROUND_Y + 1.65);
      stampBoxBlocked(spatialGrid, lot.centerX, lot.centerZ, lot.yaw, rwX - 0.14, rwX + 0.14, wallBackZ, wallFrontZ, GROUND_Y + 1.65);
      stampBoxBlocked(
        spatialGrid,
        lot.centerX,
        lot.centerZ,
        lot.yaw,
        Math.min(lwX, rwX) - 0.14,
        Math.max(lwX, rwX) + 0.14,
        wallBackZ - 0.14,
        wallBackZ + 0.14,
        GROUND_Y + 1.65
      );
    }

    // 1. MAIN HOUSE BODY
    addBox(mainW + 0.08, 0.66, mainD + 0.08, mainCX, GROUND_Y + 0.33, mainCZ, 'stone', 1.05);
    addBox(mainW + 0.11, 0.05, mainD + 0.11, mainCX, GROUND_Y + 0.675, mainCZ, trimKey, undefined, false);

    const stuccoH = wallH - 0.66;
    addBox(mainW, stuccoH, mainD, mainCX, GROUND_Y + 0.66 + stuccoH * 0.5, mainCZ, stuccoKey, 2.4);

    if (!isSingleStory) {
      // Horizontal architectural white belt between floors
      addBox(mainW + 0.12, 0.22, mainD + 0.12, mainCX, GROUND_Y + 3.18, mainCZ, trimKey);
    }

    // Wood-slat architectural panel on outer right corner (omitted on narrow facades mainW < 7.8 m)
    const WIN_CASING = 0.09;
    const MIN_FACADE_GAP = 0.45;
    const hasSlatPanel = mainW >= 7.8;
    const slatW = hasSlatPanel ? Math.min(1.26, Math.max(1.02, mainW * 0.118)) : 0;
    const slatX = hasSlatPanel
      ? Math.min(mainX1 - slatW * 0.5 - MIN_FACADE_GAP - 0.045, mainX1 - Math.min(1.26, mainW * 0.118))
      : mainX1;
    if (hasSlatPanel) {
      if (isSingleStory) {
        const pH = wallH - 0.72;
        addBox(slatW, pH, 0.045, slatX, GROUND_Y + 0.7 + pH * 0.5, mainZ1 + 0.0225, woodKey, 0.85);
        addBox(0.045, pH, 0.055, slatX - slatW * 0.5 - 0.022, GROUND_Y + 0.7 + pH * 0.5, mainZ1 + 0.025, sashKey);
        addBox(0.045, pH, 0.055, slatX + slatW * 0.5 + 0.022, GROUND_Y + 0.7 + pH * 0.5, mainZ1 + 0.025, sashKey);
      } else {
        // Lower & upper split wood-slat panels separated cleanly by the white belt (3.07 .. 3.29)
        addBox(slatW, 2.36, 0.045, slatX, GROUND_Y + 1.89, mainZ1 + 0.0225, woodKey, 0.85);
        addBox(0.045, 2.36, 0.055, slatX - slatW * 0.5 - 0.022, GROUND_Y + 1.89, mainZ1 + 0.025, sashKey);
        addBox(0.045, 2.36, 0.055, slatX + slatW * 0.5 + 0.022, GROUND_Y + 1.89, mainZ1 + 0.025, sashKey);

        const upH = wallH - 3.31;
        addBox(slatW, upH, 0.045, slatX, GROUND_Y + 3.29 + upH * 0.5, mainZ1 + 0.0225, woodKey, 0.85);
        addBox(0.045, upH, 0.055, slatX - slatW * 0.5 - 0.022, GROUND_Y + 3.29 + upH * 0.5, mainZ1 + 0.025, sashKey);
        addBox(0.045, upH, 0.055, slatX + slatW * 0.5 + 0.022, GROUND_Y + 3.29 + upH * 0.5, mainZ1 + 0.025, sashKey);
      }
    }

    // 2. SIDE GARAGE (no flush ground slab to avoid Z-fighting with GLB driveway/terrain)
    const gDoorW = Math.min(2.8, garW - 0.75);
    const gDoorH = isSingleStory ? 2.15 : 2.28;
    const pierW = Math.max(0.22, (garW - gDoorW) * 0.5);
    const garWallH = isSingleStory ? 2.15 : 2.35;
    const garTopY = GROUND_Y + 0.66 + garWallH;
    const garPlinthH = isSingleStory ? 0.26 : 0.66;

    // Side/rear/flanking-pier stone plinth (never blocks garage threshold)
    addBox(garW + 0.06, garPlinthH, 0.28, garCX, GROUND_Y + garPlinthH * 0.5, garZ0 + 0.1, 'stone', 1.05);
    addBox(0.28, garPlinthH, garD + 0.06, garX0 + 0.1, GROUND_Y + garPlinthH * 0.5, garCZ, 'stone', 1.05);
    addBox(0.28, garPlinthH, garD + 0.06, garX1 - 0.1, GROUND_Y + garPlinthH * 0.5, garCZ, 'stone', 1.05);
    addBox(pierW + 0.04, garPlinthH, 0.28, garX0 + pierW * 0.5, GROUND_Y + garPlinthH * 0.5, garZ1 - 0.1, 'stone', 1.05);
    addBox(pierW + 0.04, garPlinthH, 0.28, garX1 - pierW * 0.5, GROUND_Y + garPlinthH * 0.5, garZ1 - 0.1, 'stone', 1.05);

    if (!isSingleStory) {
      addBox(garW + 0.1, 0.05, 0.3, garCX, GROUND_Y + 0.675, garZ0 + 0.1, trimKey, undefined, false);
      addBox(0.3, 0.05, garD + 0.1, garX0 + 0.1, GROUND_Y + 0.675, garCZ, trimKey, undefined, false);
      addBox(pierW + 0.06, 0.05, 0.3, garX0 + pierW * 0.5, GROUND_Y + 0.675, garZ1 - 0.1, trimKey, undefined, false);
      addBox(pierW + 0.06, 0.05, 0.3, garX1 - pierW * 0.5, GROUND_Y + 0.675, garZ1 - 0.1, trimKey, undefined, false);
    }

    const garStuccoH = garTopY - (GROUND_Y + garPlinthH);
    const garStuccoCY = GROUND_Y + garPlinthH + garStuccoH * 0.5;
    addBox(pierW, garStuccoH, garD, garX0 + pierW * 0.5, garStuccoCY, garCZ, stuccoKey, 2.4);
    addBox(pierW, garStuccoH, garD, garX1 - pierW * 0.5, garStuccoCY, garCZ, stuccoKey, 2.4);
    addBox(gDoorW + 0.08, garStuccoH, 0.26, garCX, garStuccoCY, garZ0 + 0.13, stuccoKey, 2.4);
    const garHeaderH = Math.max(0.24, garTopY - (GROUND_Y + 0.02 + gDoorH));
    addBox(gDoorW + 0.04, garHeaderH, 0.3, garCX, garTopY - garHeaderH * 0.5, garZ1 - 0.15, stuccoKey, 2.4);

    const garParapetY = garTopY + 0.13;
    addBox(garW + 0.12, 0.26, garD + 0.12, garCX, garParapetY, garCZ, trimKey);
    addBox(garW - 0.34, 0.06, garD - 0.34, garCX, garParapetY + 0.01, garCZ, 'flatRoof', undefined, false);

    addBox(gDoorW, gDoorH, 0.05, garCX, GROUND_Y + 0.02 + gDoorH * 0.5, garZ1 - 0.01, 'garageDoor', 1.5);
    addBox(0.14, gDoorH + 0.14, 0.1, garCX - gDoorW * 0.5 - 0.07, GROUND_Y + 0.02 + gDoorH * 0.5, garZ1 + 0.025, trimKey);
    addBox(0.14, gDoorH + 0.14, 0.1, garCX + gDoorW * 0.5 + 0.07, GROUND_Y + 0.02 + gDoorH * 0.5, garZ1 + 0.025, trimKey);
    addBox(gDoorW + 0.28, 0.15, 0.11, garCX, GROUND_Y + 0.02 + gDoorH + 0.075, garZ1 + 0.03, trimKey);
    addBox(0.22, 0.035, 0.04, garCX, GROUND_Y + 0.9, garZ1 + 0.025, 'brushedSteel', undefined, false);

    const isFlatModern = slot.variantIndex % 11 >= 6;

    // 3. LAYERED ROOF (55% Classic Ceramic Gable Roof vs 45% Modern Flat Parapet Roof)
    if (!isFlatModern) {
      const roofLenX = mainW + overhang * 2;
      const roofHalfRun = mainD * 0.5 + overhang;

      const gGeoW = createTriangularGableGeometry(mainD, roofRise - 0.06, 0.26, true, 2.4);
      addLocalGeo(gGeoW, mirrorX * (mainX0 + 0.13), eaveY, mainCZ, 0, 0, 0, stuccoKey, true);
      const gGeoE = createTriangularGableGeometry(mainD, roofRise - 0.06, 0.26, true, 2.4);
      addLocalGeo(gGeoE, mirrorX * (mainX1 - 0.13), eaveY, mainCZ, 0, 0, 0, stuccoKey, true);

      const sSlopeGeo = createGableRoofSlopeGeometry(roofLenX, roofHalfRun, roofRise, 0.12, 1, true, 1.35);
      addLocalGeo(sSlopeGeo, mirrorX * mainCX, eaveY, mainCZ, 0, 0, 0, roofKey, true);
      const nSlopeGeo = createGableRoofSlopeGeometry(roofLenX, roofHalfRun, roofRise, 0.12, -1, true, 1.35);
      addLocalGeo(nSlopeGeo, mirrorX * mainCX, eaveY, mainCZ, 0, 0, 0, roofKey, true);

      // Horizontal front & back wood-slat soffits + fascia + gutters
      addBox(roofLenX - 0.08, 0.04, overhang + 0.06, mainCX, eaveY - 0.04, mainZ1 + overhang * 0.5 - 0.02, woodKey, 0.9, false);
      addBox(roofLenX - 0.08, 0.04, overhang + 0.06, mainCX, eaveY - 0.04, mainZ0 - overhang * 0.5 + 0.02, woodKey, 0.9, false);
      addBox(roofLenX + 0.04, 0.18, 0.055, mainCX, eaveY - 0.02, mainZ1 + overhang + 0.015, trimKey);
      addBox(roofLenX + 0.04, 0.18, 0.055, mainCX, eaveY - 0.02, mainZ0 - overhang - 0.015, trimKey);
      addBox(roofLenX + 0.08, 0.085, 0.1, mainCX, eaveY - 0.11, mainZ1 + overhang + 0.065, trimKey);
      addBox(roofLenX + 0.08, 0.085, 0.1, mainCX, eaveY - 0.11, mainZ0 - overhang - 0.065, trimKey);

      // Gable rake soffits & fascia
      const soffitLen = Math.hypot(roofHalfRun, roofRise);
      const slopeAng = Math.atan2(roofRise, roofHalfRun);
      for (const xEdge of [mainX0 - overhang * 0.5 + 0.02, mainX1 + overhang * 0.5 - 0.02]) {
        addBox(overhang + 0.04, 0.04, soffitLen - 0.08, xEdge, eaveY + roofRise * 0.5 - 0.09, mainCZ + roofHalfRun * 0.5, woodKey, 0.9, false, slopeAng, 0, 0);
        addBox(overhang + 0.04, 0.04, soffitLen - 0.08, xEdge, eaveY + roofRise * 0.5 - 0.09, mainCZ - roofHalfRun * 0.5, woodKey, 0.9, false, -slopeAng, 0, 0);
      }
      for (const xFascia of [mainX0 - overhang - 0.02, mainX1 + overhang + 0.02]) {
        addBox(0.055, 0.18, soffitLen + 0.06, xFascia, eaveY + roofRise * 0.5 + 0.01, mainCZ + roofHalfRun * 0.5, trimKey, undefined, true, slopeAng, 0, 0);
        addBox(0.055, 0.18, soffitLen + 0.06, xFascia, eaveY + roofRise * 0.5 + 0.01, mainCZ - roofHalfRun * 0.5, trimKey, undefined, true, -slopeAng, 0, 0);
      }

      // Ceramic ridge cap
      const ridgeGeo = new THREE.CylinderGeometry(0.13, 0.13, roofLenX + 0.06, 8, 1, false, 0, Math.PI);
      ridgeGeo.rotateZ(Math.PI * 0.5);
      ridgeGeo.rotateX(Math.PI * 0.5);
      addLocalGeo(ridgeGeo, mirrorX * mainCX, eaveY + roofRise + 0.03, mainCZ, 0, 0, 0, roofKey, true);
    } else {
      // Contemporary Brazilian Flat Parapet Roof (Platibanda Reta) + Stepped Accent Volume + Overhanging Eave Cornice
      const parapetH = isSingleStory ? 0.54 : 0.62;
      const parapetT = 0.24;
      const paraY = eaveY + parapetH * 0.5;

      // Perimeter parapet walls concealing the recessed flat waterproof deck
      addBox(mainW + 0.06, parapetH, parapetT, mainCX, paraY, mainZ1 - parapetT * 0.5, stuccoKey, 2.2);
      addBox(mainW + 0.06, parapetH, parapetT, mainCX, paraY, mainZ0 + parapetT * 0.5, stuccoKey, 2.2);
      addBox(parapetT, parapetH, mainD - parapetT * 2 + 0.04, mainX0 + parapetT * 0.5, paraY, mainCZ, stuccoKey, 2.2);
      addBox(parapetT, parapetH, mainD - parapetT * 2 + 0.04, mainX1 - parapetT * 0.5, paraY, mainCZ, stuccoKey, 2.2);

      // Architectural coping fascia & cantilevered shadow-line cornice
      const copingY = eaveY + parapetH + 0.045;
      addBox(mainW + 0.24, 0.09, parapetT + 0.1, mainCX, copingY, mainZ1 - parapetT * 0.5 + 0.03, trimKey);
      addBox(mainW + 0.24, 0.09, parapetT + 0.1, mainCX, copingY, mainZ0 + parapetT * 0.5 - 0.03, trimKey);
      addBox(parapetT + 0.1, 0.09, mainD + 0.18, mainX0 + parapetT * 0.5 - 0.03, copingY, mainCZ, trimKey);
      addBox(parapetT + 0.1, 0.09, mainD + 0.18, mainX1 - parapetT * 0.5 + 0.03, copingY, mainCZ, trimKey);

      // Recessed dark waterproof flat roof slab inside the parapet box
      addBox(mainW - parapetT * 2 + 0.04, 0.08, mainD - parapetT * 2 + 0.04, mainCX, eaveY + 0.16, mainCZ, 'flatRoof', undefined, false);

      // Projecting modern eave soffit slab (beiral reto em madeira + moldura)
      const eaveOut = 0.42;
      addBox(mainW + eaveOut * 2, 0.11, eaveOut + 0.06, mainCX, eaveY - 0.02, mainZ1 + eaveOut * 0.5 - 0.02, trimKey);
      addBox(mainW + eaveOut * 1.9, 0.035, eaveOut, mainCX, eaveY - 0.075, mainZ1 + eaveOut * 0.5 - 0.02, woodKey, 0.9, false);

      // Stepped higher modern architectural volume over living/right wing (platibanda escalonada)
      const stepW = Math.max(2.6, mainW * 0.44);
      const stepX = mainX1 - stepW * 0.5 + 0.06;
      const stepRise = isSingleStory ? 0.36 : 0.44;
      const stepBaseY = eaveY + parapetH;
      addBox(stepW, stepRise, mainD + 0.08, stepX, stepBaseY + stepRise * 0.5, mainCZ, stuccoKey, 2.2);
      addBox(stepW + 0.18, 0.1, mainD + 0.24, stepX, stepBaseY + stepRise + 0.05, mainCZ, sashKey);
      addBox(stepW - 0.36, 0.06, mainD - 0.36, stepX, stepBaseY + stepRise + 0.06, mainCZ, 'flatRoof', undefined, false);

      // Cantilevered mid-floor architectural concrete marquise on two-story modern homes
      if (!isSingleStory) {
        addBox(mainW - porchW + 0.2, 0.14, 0.46, mainX1 - (mainW - porchW) * 0.5, GROUND_Y + 3.18, mainZ1 + 0.22, trimKey);
      }
    }

    // Vertical rainwater downspouts
    const dsH = wallH - 0.12;
    for (const [dx, dz] of [
      [mainX0 - 0.04, mainZ1 + 0.05],
      [mainX1 + 0.04, mainZ1 + 0.05],
      [mainX0 - 0.04, mainZ0 - 0.05],
      [mainX1 + 0.04, mainZ0 - 0.05],
    ]) {
      const dsGeo = new THREE.CylinderGeometry(0.04, 0.04, dsH, 8);
      addLocalGeo(dsGeo, mirrorX * dx, GROUND_Y + dsH * 0.5, dz, 0, 0, 0, trimKey, true);
    }

    // 4. COVERED FRONT PORCH (VARANDA — Gable Pediment OR Contemporary Wood/Steel Pergola)
    const porchTopY = GROUND_Y + 0.25;

    addBox(porchW, 0.2, porchD, porchCX, GROUND_Y + 0.1, porchCZ, 'stone', 1.05);
    addBox(porchW + 0.06, 0.055, porchD + 0.05, porchCX, porchTopY - 0.025, porchCZ + 0.01, 'porchTile', 1.15);

    // Access step on garage-side half of porch
    const stepCX = porchX0 + porchW * 0.27;
    const stepW = porchW * 0.44;
    addBox(stepW, 0.09, 0.42, stepCX, GROUND_Y + 0.045, porchZ1 + 0.21, 'stone', 1.05);
    addBox(stepW + 0.04, 0.045, 0.44, stepCX, GROUND_Y + 0.112, porchZ1 + 0.21, 'porchTile', 1.15);

    const colH = isSingleStory ? 2.52 : 2.74;
    const porchEaveY = porchTopY + colH;
    for (const cx of [porchX0 + 0.18, porchX1 - 0.18]) {
      addBox(0.32, 0.4, 0.32, cx, porchTopY + 0.2, porchZ1 - 0.18, 'stone', 1.05);
      addBox(0.26, colH - 0.48, 0.26, cx, porchTopY + 0.4 + (colH - 0.48) * 0.5, porchZ1 - 0.18, stuccoKey, 2.4);
      addBox(0.32, 0.09, 0.32, cx, porchEaveY - 0.06, porchZ1 - 0.18, trimKey);
    }

    addBox(porchW + 0.08, 0.2, 0.26, porchCX, porchEaveY - 0.07, porchZ1 - 0.18, isFlatModern ? sashKey : trimKey);
    addBox(0.2, 0.18, porchD, porchX0 + 0.18, porchEaveY - 0.07, porchCZ, isFlatModern ? sashKey : trimKey);
    addBox(0.2, 0.18, porchD, porchX1 - 0.18, porchEaveY - 0.07, porchCZ, isFlatModern ? sashKey : trimKey);

    // White/matched slatted balustrade on inner half of porch
    const railX0 = porchCX - 0.08;
    const railX1 = porchX1 - 0.3;
    const railW = Math.max(1.1, railX1 - railX0);
    const railCX = (railX0 + railX1) * 0.5;
    addBox(railW, 0.06, 0.08, railCX, porchTopY + 0.86, porchZ1 - 0.18, trimKey);
    addBox(railW, 0.05, 0.07, railCX, porchTopY + 0.14, porchZ1 - 0.18, trimKey);
    const picketN = 10;
    for (let i = 0; i < picketN; i++) {
      const px = railX0 + 0.07 + (i / (picketN - 1)) * (railW - 0.14);
      addBox(0.042, 0.7, 0.042, px, porchTopY + 0.5, porchZ1 - 0.18, trimKey);
    }
    addBox(0.11, 0.9, 0.11, railX0, porchTopY + 0.45, porchZ1 - 0.18, trimKey);

    const pRoofW = porchW + 0.56;
    if (!isFlatModern) {
      // Classic triangular pediment porch roof
      const pRoofD = porchD + 0.4;
      const pRoofRise = isSingleStory ? 0.95 : 1.12;
      const pRoofCZ = porchCZ + 0.1;

      const pTymp = createTriangularGableGeometry(porchW - 0.1, pRoofRise - 0.05, 0.2, false, 2.0);
      addLocalGeo(pTymp, mirrorX * porchCX, porchEaveY, porchZ1 - 0.16, 0, 0, 0, stuccoKey, true);
      addBox(porchW - 0.12, 0.04, porchD + 0.06, porchCX, porchEaveY - 0.03, porchCZ + 0.02, woodKey, 0.9, false);

      const pSlopeL = createGableRoofSlopeGeometry(pRoofD, pRoofW * 0.5, pRoofRise, 0.095, -1, false, 1.25);
      addLocalGeo(pSlopeL, mirrorX * porchCX, porchEaveY, pRoofCZ, 0, 0, 0, roofKey, true);
      const pSlopeR = createGableRoofSlopeGeometry(pRoofD, pRoofW * 0.5, pRoofRise, 0.095, 1, false, 1.25);
      addLocalGeo(pSlopeR, mirrorX * porchCX, porchEaveY, pRoofCZ, 0, 0, 0, roofKey, true);

      const pSlopeLen = Math.hypot(pRoofW * 0.5, pRoofRise);
      const pSlopeAng = Math.atan2(pRoofRise, pRoofW * 0.5);
      addBox(pSlopeLen + 0.05, 0.14, 0.05, porchCX - pRoofW * 0.25, porchEaveY + pRoofRise * 0.5 + 0.01, pRoofCZ + pRoofD * 0.5 + 0.02, trimKey, undefined, true, 0, 0, mirrorX * pSlopeAng);
      addBox(pSlopeLen + 0.05, 0.14, 0.05, porchCX + pRoofW * 0.25, porchEaveY + pRoofRise * 0.5 + 0.01, pRoofCZ + pRoofD * 0.5 + 0.02, trimKey, undefined, true, 0, 0, -mirrorX * pSlopeAng);

      const pRidgeGeo = new THREE.CylinderGeometry(0.1, 0.1, pRoofD + 0.05, 8, 1, false, 0, Math.PI);
      pRidgeGeo.rotateY(Math.PI * 0.5);
      pRidgeGeo.rotateX(Math.PI * 0.5);
      addLocalGeo(pRidgeGeo, mirrorX * porchCX, porchEaveY + pRoofRise + 0.02, pRoofCZ, 0, 0, 0, roofKey, true);
    } else {
      // Contemporary Pergola Frontal (steel-framed perimeter + slatted wooden rafters casting Golden Hour shadows)
      const pergW = porchW + 0.18;
      const pergD = porchD + 0.18;
      const pergCZ = porchCZ + 0.06;
      const pergY = porchEaveY + 0.06;
      addBox(pergW, 0.14, 0.1, porchCX, pergY, porchZ1 - 0.06, sashKey);
      addBox(0.1, 0.14, pergD, porchX0 + 0.06, pergY, pergCZ, sashKey);
      addBox(0.1, 0.14, pergD, porchX1 - 0.06, pergY, pergCZ, sashKey);
      addBox(pergW, 0.09, 0.09, porchCX, pergY + 0.01, mainZ1 + 0.045, sashKey);

      const rafterCount = 8;
      for (let r = 0; r < rafterCount; r++) {
        const rx = porchX0 + 0.28 + (r / (rafterCount - 1)) * (porchW - 0.56);
        addBox(0.065, 0.13, pergD - 0.06, rx, pergY + 0.01, pergCZ, woodKey, 0.85, true);
      }
    }

    // 5. RECESSED WINDOWS WITH 0.08m CURTAINS, DOOR & SCONCE
    type LocalFace = 'front' | 'back' | 'right' | 'left';
    const buildDeepWindow = (
      face: LocalFace,
      centerAlong: number,
      yBottom: number,
      wallPlane: number,
      w: number,
      h: number,
      mullions = 2,
      horizBar = false
    ) => {
      const yMid = yBottom + h * 0.5;
      let baseLX = 0;
      let baseLZ = 0;
      let faceRotY = 0;

      if (face === 'front') {
        baseLX = mirrorX * centerAlong;
        baseLZ = wallPlane;
        faceRotY = 0;
      } else if (face === 'back') {
        baseLX = mirrorX * centerAlong;
        baseLZ = wallPlane;
        faceRotY = Math.PI;
      } else if (face === 'right') {
        baseLX = mirrorX * wallPlane;
        baseLZ = centerAlong;
        faceRotY = mirrorX * Math.PI * 0.5;
      } else {
        baseLX = mirrorX * wallPlane;
        baseLZ = centerAlong;
        faceRotY = -mirrorX * Math.PI * 0.5;
      }

      const emitPart = (
        pw: number,
        ph: number,
        pd: number,
        px: number,
        py: number,
        pz: number,
        matKey: string,
        shadowCast = true
      ) => {
        const geo = new THREE.BoxGeometry(pw, ph, pd);
        const cosF = Math.cos(faceRotY);
        const sinF = Math.sin(faceRotY);
        const wx = baseLX + px * cosF + pz * sinF;
        const wz = baseLZ - px * sinF + pz * cosF;
        addLocalGeo(geo, wx, yMid + py, wz, 0, faceRotY, 0, matKey, shadowCast);
      };

      // Matte light curtain 0.08 m behind reflective glass
      emitPart(w - 0.08, h - 0.08, 0.012, 0, 0, 0.012, 'curtain', false);
      // Deep shadow reveal perimeter
      emitPart(w - 0.04, 0.03, 0.075, 0, h * 0.5 - 0.025, 0.052, 'interiorShadow', false);
      emitPart(w - 0.04, 0.03, 0.075, 0, -h * 0.5 + 0.025, 0.052, 'interiorShadow', false);
      emitPart(0.03, h - 0.04, 0.075, -w * 0.5 + 0.025, 0, 0.052, 'interiorShadow', false);
      emitPart(0.03, h - 0.04, 0.075, w * 0.5 - 0.025, 0, 0.052, 'interiorShadow', false);
      // Reflective glass
      emitPart(w - 0.08, h - 0.08, 0.014, 0, 0, 0.092, 'glass', false);
      // White masonry casing & projecting sill
      const tw = 0.09;
      emitPart(tw, h + tw * 2, 0.12, -w * 0.5 - tw * 0.5 + 0.01, 0, 0.06, trimKey, true);
      emitPart(tw, h + tw * 2, 0.12, w * 0.5 + tw * 0.5 - 0.01, 0, 0.06, trimKey, true);
      emitPart(w + tw * 2, tw, 0.12, 0, h * 0.5 + tw * 0.5 - 0.01, 0.06, trimKey, true);
      emitPart(w + tw * 2 + 0.08, 0.08, 0.165, 0, -h * 0.5 - 0.035, 0.082, trimKey, true);
      // Sash frame + mullions
      const ft = 0.042;
      emitPart(w, ft, 0.034, 0, h * 0.5 - ft * 0.5, 0.095, sashKey, false);
      emitPart(w, ft, 0.034, 0, -h * 0.5 + ft * 0.5, 0.095, sashKey, false);
      emitPart(ft, h, 0.034, -w * 0.5 + ft * 0.5, 0, 0.095, sashKey, false);
      emitPart(ft, h, 0.034, w * 0.5 - ft * 0.5, 0, 0.095, sashKey, false);
      for (let c = 1; c < mullions; c++) {
        emitPart(0.034, h - ft, 0.034, -w * 0.5 + (c / mullions) * w, 0, 0.095, sashKey, false);
      }
      if (horizBar) {
        emitPart(w - ft, 0.03, 0.034, 0, 0.08, 0.095, sashKey, false);
      }
    };

    // Main front door inside porch + sconce
    const doorW = 1.06;
    const doorH = isSingleStory ? 2.12 : 2.2;
    const doorX = stepCX;
    const doorCY = porchTopY + doorH * 0.5;
    tmpPos.set(doorX, doorCY, mainZ1 + 0.08).applyMatrix4(slotRootMat);
    const streetIdx = Math.abs(Math.round(lot.centerX * 0.13 + lot.centerZ * 0.07)) % VILA_MARIANA_STREETS.length;
    const houseNum = 120 + lotIdx * 14 + (Math.abs(Math.round(lot.centerX + lot.centerZ)) % 10);
    doorTargets.push({
      id: `house_${lotIdx}`,
      address: `${VILA_MARIANA_STREETS[streetIdx]}, ${houseNum}`,
      x: tmpPos.x,
      y: tmpPos.y,
      z: tmpPos.z,
      radius: 1.45,
      facingYaw: lot.yaw,
    });
    addBox(0.1, doorH + 0.09, 0.125, doorX - doorW * 0.5 - 0.05, doorCY + 0.035, mainZ1 + 0.062, trimKey);
    addBox(0.1, doorH + 0.09, 0.125, doorX + doorW * 0.5 + 0.05, doorCY + 0.035, mainZ1 + 0.062, trimKey);
    addBox(doorW + 0.2, 0.1, 0.13, doorX, doorCY + doorH * 0.5 + 0.05, mainZ1 + 0.065, trimKey);
    addBox(doorW - 0.22, doorH - 0.4, 0.012, doorX, doorCY + 0.1, mainZ1 + 0.012, 'curtain', undefined, false);
    addBox(0.11, doorH, 0.044, doorX - doorW * 0.5 + 0.055, doorCY, mainZ1 + 0.082, woodKey, 0.85);
    addBox(0.11, doorH, 0.044, doorX + doorW * 0.5 - 0.055, doorCY, mainZ1 + 0.082, woodKey, 0.85);
    addBox(doorW - 0.22, 0.34, 0.044, doorX, doorCY - doorH * 0.5 + 0.17, mainZ1 + 0.082, woodKey, 0.85);
    addBox(doorW - 0.22, 0.11, 0.044, doorX, doorCY + doorH * 0.5 - 0.055, mainZ1 + 0.082, woodKey, 0.85);
    addBox(doorW - 0.22, doorH - 0.44, 0.014, doorX, doorCY + 0.1, mainZ1 + 0.092, 'glass', undefined, false);
    addBox(0.03, doorH - 0.44, 0.028, doorX, doorCY + 0.1, mainZ1 + 0.094, trimKey, undefined, false);
    addBox(doorW - 0.22, 0.03, 0.028, doorX, doorCY + 0.42, mainZ1 + 0.094, trimKey, undefined, false);
    addBox(doorW - 0.22, 0.03, 0.028, doorX, doorCY - 0.22, mainZ1 + 0.094, trimKey, undefined, false);
    addBox(0.03, 0.22, 0.038, doorX + doorW * 0.5 - 0.07, doorCY - 0.04, mainZ1 + 0.114, 'brushedSteel', undefined, false);

    // Porch window + glowing wall sconce scaled cleanly to maintain >= 0.45 m clearance from door trim
    const doorRightTrim = doorX + doorW * 0.5 + 0.1;
    const porchWinLeftLimit = doorRightTrim + MIN_FACADE_GAP;
    const porchWinRightLimit = porchX1 - 0.36;
    const maxPorchWinW = porchWinRightLimit - porchWinLeftLimit - WIN_CASING * 2;
    const porchWinW = Math.min(1.18, Math.max(0, maxPorchWinW));
    const porchWinX = Math.max(
      porchWinLeftLimit + WIN_CASING + porchWinW * 0.5,
      Math.min(porchWinRightLimit - WIN_CASING - porchWinW * 0.5, railCX)
    );

    const sconceX =
      porchWinW >= 0.45
        ? (doorRightTrim + (porchWinX - porchWinW * 0.5 - WIN_CASING)) * 0.5
        : doorRightTrim + 0.24;
    addBox(0.14, 0.038, 0.1, sconceX, porchTopY + 1.78, mainZ1 + 0.05, sashKey, undefined, false);
    addBox(0.14, 0.038, 0.1, sconceX, porchTopY + 1.56, mainZ1 + 0.05, sashKey, undefined, false);
    addBox(0.11, 0.18, 0.065, sconceX, porchTopY + 1.67, mainZ1 + 0.042, 'sconceGlow', undefined, false);

    if (porchWinW >= 0.45) {
      buildDeepWindow(
        'front',
        porchWinX,
        GROUND_Y + 0.9,
        mainZ1,
        porchWinW,
        1.46,
        porchWinW >= 0.85 ? 2 : 1,
        false
      );
    }

    // Living room window cleanly spaced (>= 0.45 m) between porch roof eave & slat panel (or right wall corner)
    const porchRoofRight = porchCX + pRoofW * 0.5;
    const livingRightBound = hasSlatPanel ? slatX - slatW * 0.5 - 0.045 : mainX1;
    const livingSpan = livingRightBound - porchRoofRight;
    const maxLivingWinW = livingSpan - MIN_FACADE_GAP * 2 - WIN_CASING * 2;
    const hasLivingWin = maxLivingWinW >= 0.48;
    const livingWinW = hasLivingWin
      ? Math.min(1.88, Math.min(maxLivingWinW, Math.max(0.55, (livingSpan - MIN_FACADE_GAP * 2) * 0.68)))
      : 0;
    const livingWinX = (porchRoofRight + livingRightBound) * 0.5;

    if (hasLivingWin) {
      const livingMullions = livingWinW >= 1.4 ? 3 : livingWinW >= 0.9 ? 2 : 1;
      buildDeepWindow('front', livingWinX, GROUND_Y + 0.9, mainZ1, livingWinW, 1.5, livingMullions, false);
    }
    if (hasSlatPanel) {
      buildDeepWindow(
        'front',
        slatX,
        GROUND_Y + 1.18,
        mainZ1 + 0.045,
        Math.min(0.54, slatW * 0.45),
        1.32,
        1,
        true
      );
    }

    if (!isSingleStory) {
      const upLeftBound = mainX0 + MIN_FACADE_GAP;
      const upRightBound = hasLivingWin
        ? livingWinX - livingWinW * 0.5 - WIN_CASING - MIN_FACADE_GAP
        : livingRightBound - MIN_FACADE_GAP;
      const maxUpDoorWinW = upRightBound - upLeftBound - WIN_CASING * 2;
      if (maxUpDoorWinW >= 0.48) {
        const upDoorWinW = Math.min(1.38, maxUpDoorWinW);
        const upDoorWinX = Math.max(
          upLeftBound + WIN_CASING + upDoorWinW * 0.5,
          Math.min(upRightBound - WIN_CASING - upDoorWinW * 0.5, doorX)
        );
        buildDeepWindow(
          'front',
          upDoorWinX,
          GROUND_Y + 3.98,
          mainZ1,
          upDoorWinW,
          1.38,
          upDoorWinW >= 0.9 ? 2 : 1,
          true
        );
      }
      if (hasLivingWin) {
        const livingMullions = livingWinW >= 1.4 ? 3 : livingWinW >= 0.9 ? 2 : 1;
        buildDeepWindow('front', livingWinX, GROUND_Y + 3.98, mainZ1, livingWinW, 1.38, livingMullions, true);
      }
      if (hasSlatPanel) {
        buildDeepWindow(
          'front',
          slatX,
          GROUND_Y + 3.98,
          mainZ1 + 0.045,
          Math.min(0.54, slatW * 0.45),
          1.38,
          1,
          true
        );
      }
    }

    // Side & rear windows (proportionally capped on compact depths)
    const sideWinW1 = Math.min(1.42, Math.max(0.75, (mainD - 1.8) * 0.42));
    const sideWinW2 = Math.min(1.38, Math.max(0.75, (mainD - 1.8) * 0.4));
    buildDeepWindow('right', mainCZ + mainD * 0.22, GROUND_Y + 0.92, mainX1, sideWinW1, 1.42, 2, false);
    buildDeepWindow('right', mainCZ - mainD * 0.22, GROUND_Y + 0.92, mainX1, sideWinW2, 1.42, 2, false);
    buildDeepWindow('left', garCZ, GROUND_Y + 1.58, garX0, Math.min(1.38, Math.max(0.75, garD - 1.6)), 0.68, 2, false);
    buildDeepWindow('back', mainCX + mainW * 0.16, GROUND_Y + 0.92, mainZ0, Math.min(1.72, mainW * 0.3), 1.42, 3, false);
    if (!isSingleStory) {
      buildDeepWindow('right', mainCZ + mainD * 0.22, GROUND_Y + 3.98, mainX1, sideWinW1, 1.38, 2, true);
      buildDeepWindow('right', mainCZ - mainD * 0.22, GROUND_Y + 3.98, mainX1, sideWinW2, 1.38, 2, true);
      buildDeepWindow('left', mainCZ + mainD * 0.2, GROUND_Y + 3.98, mainX0, sideWinW2, 1.38, 2, true);
      buildDeepWindow('left', mainCZ - mainD * 0.2, GROUND_Y + 3.98, mainX0, sideWinW2, 1.38, 2, true);
      buildDeepWindow('back', mainCX + mainW * 0.16, GROUND_Y + 3.98, mainZ0, Math.min(1.72, mainW * 0.3), 1.38, 3, true);
      buildDeepWindow('back', mainCX - mainW * 0.26, GROUND_Y + 3.98, mainZ0, Math.min(1.36, mainW * 0.24), 1.38, 2, true);
    }

    // 6. FULL PERIMETER MASONRY WALLS (LATERAL + REAR), STEPPING STONES & FRONT PLANTER
    const wallStepZ = Math.min(mainZ1 - 0.4, wallFrontZ - 0.45);

    const addSideWallSeg = (wx: number, z0: number, z1: number, h: number) => {
      const len = z1 - z0;
      if (len <= 0.12) return;
      const wcz = (z0 + z1) * 0.5;
      const stoneH = 0.32;
      const capH = 0.07;
      const stH = h - stoneH - capH;
      addBox(0.24, stoneH, len, wx, GROUND_Y + stoneH * 0.5, wcz, 'stone', 1.0);
      addBox(0.19, stH, len, wx, GROUND_Y + stoneH + stH * 0.5, wcz, stuccoKey, 2.2);
      addBox(0.27, capH, len + 0.06, wx, GROUND_Y + stoneH + stH + capH * 0.5, wcz, trimKey);
    };
    const addSidePillar = (wx: number, wz: number, h: number) => {
      const stoneH = 0.34;
      const capH = 0.065;
      const stH = h - stoneH - capH;
      addBox(0.32, stoneH, 0.32, wx, GROUND_Y + stoneH * 0.5, wz, 'stone', 1.0);
      addBox(0.28, stH, 0.28, wx, GROUND_Y + stoneH + stH * 0.5, wz, stuccoKey, 2.0);
      addBox(0.35, capH, 0.35, wx, GROUND_Y + stoneH + stH + capH * 0.5, wz, trimKey);
    };

    for (const wx of [leftWallX, rightWallX]) {
      addSideWallSeg(wx, wallBackZ, wallStepZ, 1.58);
      addSideWallSeg(wx, wallStepZ, wallFrontZ, 1.05);
      addSidePillar(wx, wallStepZ, 1.64);
      addSidePillar(wx, wallFrontZ + 0.14, 1.12);
    }

    // Rear perimeter masonry wall connecting left & right boundary walls + rear corner pillars
    const rearSpanW = rightWallX - leftWallX + 0.24;
    const rearCX = (leftWallX + rightWallX) * 0.5;
    const rearH = 1.58;
    const rearStoneH = 0.32;
    const rearCapH = 0.07;
    const rearStuccoH = rearH - rearStoneH - rearCapH;
    addBox(rearSpanW, rearStoneH, 0.24, rearCX, GROUND_Y + rearStoneH * 0.5, wallBackZ, 'stone', 1.0);
    addBox(
      rearSpanW - 0.04,
      rearStuccoH,
      0.19,
      rearCX,
      GROUND_Y + rearStoneH + rearStuccoH * 0.5,
      wallBackZ,
      stuccoKey,
      2.2
    );
    addBox(
      rearSpanW + 0.06,
      rearCapH,
      0.27,
      rearCX,
      GROUND_Y + rearStoneH + rearStuccoH + rearCapH * 0.5,
      wallBackZ,
      trimKey
    );
    addSidePillar(leftWallX, wallBackZ, 1.64);
    addSidePillar(rightWallX, wallBackZ, 1.64);

    const cosY = Math.cos(lot.yaw);
    const sinY = Math.sin(lot.yaw);

    // Stepping stones from porch step out toward sidewalk: single 0.035m polygon-offset slab, stopped on road/sidewalk/paving
    for (let s = 0; s < 4; s++) {
      const sz = porchZ1 + 0.72 + s * 0.76;
      if (sz + 0.24 > wallFrontZ - 0.04) break;
      let stoneGroundY = GROUND_Y;
      if (spatialGrid) {
        let hitPavedOrRoad = false;
        const samplePts: Array<[number, number]> = [
          [mirrorX * stepCX, sz],
          [mirrorX * stepCX, sz + 0.22],
          [mirrorX * (stepCX - 0.58), sz],
          [mirrorX * (stepCX + 0.58), sz],
          [mirrorX * (stepCX - 0.58), sz + 0.22],
          [mirrorX * (stepCX + 0.58), sz + 0.22],
        ];
        for (const [lx, lz] of samplePts) {
          const wx = lot.centerX + lx * cosY + lz * sinY;
          const wz = lot.centerZ - lx * sinY + lz * cosY;
          const cell = sampleGridCell(spatialGrid, wx, wz);
          if (
            cell.curb > 0 ||
            cell.car > 0 ||
            cell.groundY < 0.3 ||
            (cell.surface > 0 && cell.surface !== 5)
          ) {
            hitPavedOrRoad = true;
            break;
          }
        }
        if (hitPavedOrRoad) break;

        const centerWX = lot.centerX + mirrorX * stepCX * cosY + sz * sinY;
        const centerWZ = lot.centerZ - mirrorX * stepCX * sinY + sz * cosY;
        stoneGroundY = sampleGridCell(spatialGrid, centerWX, centerWZ).groundY;
      }
      addBox(1.22, 0.035, 0.46, stepCX, stoneGroundY + 0.018, sz, 'steppingStone', 1.15, false);
    }

    // Stone-bordered front planter bed in front of living room facade
    const bedX1 = mainX1 - 0.08;
    const bedX0 = Math.min(porchX1 + 0.22, bedX1 - 0.85);
    const bedW = bedX1 - bedX0;
    const bedD = Math.min(1.18, Math.max(0.62, wallFrontZ - mainZ1 - 0.22));
    const bedCX = (bedX0 + bedX1) * 0.5;
    const bedCZ = mainZ1 + bedD * 0.5 + 0.02;
    addBox(bedW, 0.24, 0.13, bedCX, GROUND_Y + 0.12, mainZ1 + bedD - 0.045, 'stone', 0.95);
    addBox(0.13, 0.24, bedD, bedX0 + 0.065, GROUND_Y + 0.12, bedCZ, 'stone', 0.95);
    addBox(0.13, 0.24, bedD, bedX1 - 0.065, GROUND_Y + 0.12, bedCZ, 'stone', 0.95);
    addBox(bedW - 0.24, 0.19, bedD - 0.14, bedCX, GROUND_Y + 0.095, bedCZ - 0.03, 'soil', 1.0, false);

    // Queue tropical landscaping placements in world space using final validated transform
    const pushFoliage = (
      target: FoliagePlacement[],
      lxLocal: number,
      ly: number,
      lz: number,
      scale: number,
      kind: FoliagePlacement['kind']
    ) => {
      const lx = mirrorX * lxLocal;
      target.push({
        x: lot.centerX + lx * cosY + lz * sinY,
        y: ly,
        z: lot.centerZ - lx * sinY + lz * cosY,
        yaw: lot.yaw,
        scale,
        kind,
      });
    };

    const planterSteps = Math.max(4, Math.round(bedW / 0.95));
    for (let p = 0; p < planterSteps; p++) {
      const frac = (p + 0.5) / planterSteps;
      const px = bedX0 + 0.25 + frac * (bedW - 0.5);
      const pz = bedCZ + ((p % 2 === 0 ? 1 : -1) * Math.min(0.14, bedD * 0.18));
      if (p % 2 === 0) {
        pushFoliage(grassPlacements, px, GROUND_Y + 0.18, pz, 0.92 + (p % 3) * 0.08, 'grass');
      } else {
        pushFoliage(broadPlacements, px, GROUND_Y + 0.18, pz, 0.86 + (p % 2) * 0.12, 'broad');
      }
    }
    // 2 corner garden shrubs + front border grass tufts inside safe lot boundary
    const shrubZ = Math.max(bedCZ + 0.35, wallFrontZ - 0.75);
    pushFoliage(broadPlacements, rightWallX - 0.65, GROUND_Y, shrubZ, 1.32, 'shrub');
    pushFoliage(broadPlacements, leftWallX + 0.62, GROUND_Y, Math.max(garZ1 + 0.4, wallFrontZ - 0.85), 1.18, 'shrub');
    const borderTuftZ = Math.min(wallFrontZ - 0.14, safeFrontLimit - 0.22);
    pushFoliage(grassPlacements, porchX1 + 0.6, GROUND_Y, borderTuftZ, 0.98, 'grass');
    pushFoliage(grassPlacements, mainX1 - 0.85, GROUND_Y, borderTuftZ, 1.02, 'grass');
  }

  const staticDrawCalls = collector.finalize(group, materials, castShadows, trackedGeos, !mobileLite);

  let foliageDraws = 0;
  if (!mobileLite) {
    // Build 2 shared InstancedMeshes for all grass tufts and tropical broad leaves across all 68 houses
    const grassGeo = new THREE.PlaneGeometry(0.048, 0.45, 1, 4);
    const gPos = grassGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < gPos.count; i++) {
      const gx = gPos.getX(i);
      const gy = gPos.getY(i) + 0.225;
      const t = gy / 0.45;
      gPos.setX(i, gx * Math.max(0.06, 1.0 - t * 0.94));
      gPos.setY(i, gy * (1.0 - t * 0.22));
      gPos.setZ(i, t * t * 0.21);
    }
    grassGeo.computeVertexNormals();
    trackedGeos.push(grassGeo);

    const broadGeo = new THREE.PlaneGeometry(0.28, 0.5, 2, 5);
    const bPos = broadGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bPos.count; i++) {
      const bx = bPos.getX(i);
      const by = bPos.getY(i) + 0.25;
      const t = by / 0.5;
      const widthCurve =
        t < 0.2
          ? 0.18 + (t / 0.2) * 0.62
          : t < 0.55
            ? 0.8 + ((t - 0.2) / 0.35) * 0.2
            : Math.max(0.05, 1.0 - ((t - 0.55) / 0.45) * 0.95);
      bPos.setX(i, bx * widthCurve);
      bPos.setY(i, by * (1.0 - t * 0.18));
      bPos.setZ(i, Math.pow(t, 1.6) * 0.23 + Math.abs(bx) * 0.15);
    }
    broadGeo.computeVertexNormals();
    trackedGeos.push(broadGeo);

    const foliageMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.68,
        metalness: 0.0,
        side: THREE.DoubleSide,
        envMapIntensity: 0.48,
      })
    );

    const bladesPerTuft = 9;
    const leavesPerBroad = 10;
    const leavesPerShrub = 24;

    const totalGrass = grassPlacements.length * bladesPerTuft;
    const totalBroad = broadPlacements.reduce(
      (sum, p) => sum + (p.kind === 'shrub' ? leavesPerShrub : leavesPerBroad),
      0
    );

    const dummy = new THREE.Object3D();
    dummy.rotation.order = 'YXZ';
    const cLeaf = new THREE.Color();

    if (totalGrass > 0) {
      const grassInst = new THREE.InstancedMesh(grassGeo, foliageMat, totalGrass);
      grassInst.castShadow = false;
      grassInst.receiveShadow = true;
      let gi = 0;
      grassPlacements.forEach((gp, pIdx) => {
        for (let k = 0; k < bladesPerTuft; k++) {
          const s = pIdx * 31 + k * 13 + 7;
          const f1 = ((Math.sin(s * 12.9898) * 43758.5453) % 1 + 1) % 1;
          const f2 = ((Math.sin(s * 78.233) * 29341.713) % 1 + 1) % 1;
          const ang = (k / bladesPerTuft) * Math.PI * 2 + f1 * 0.6;
          const rad = (0.02 + f2 * 0.08) * gp.scale;
          dummy.position.set(gp.x + Math.cos(ang) * rad, gp.y, gp.z + Math.sin(ang) * rad);
          dummy.rotation.set(0.2 + f2 * 0.4, ang, (f1 - 0.5) * 0.25);
          const sx = gp.scale * (0.84 + f1 * 0.36);
          const sy = gp.scale * (0.78 + f2 * 0.46);
          dummy.scale.set(sx, sy, sx);
          dummy.updateMatrix();
          grassInst.setMatrixAt(gi, dummy.matrix);
          cLeaf.setHSL(0.24 + (f1 - 0.5) * 0.04, 0.44 + f2 * 0.14, 0.26 + f1 * 0.11);
          grassInst.setColorAt(gi, cLeaf);
          gi++;
        }
      });
      grassInst.instanceMatrix.needsUpdate = true;
      if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
      grassInst.computeBoundingSphere();
      group.add(grassInst);
      trackedInstanced.push(grassInst);
      foliageDraws++;
    }

    if (totalBroad > 0) {
      const broadInst = new THREE.InstancedMesh(broadGeo, foliageMat, totalBroad);
      broadInst.castShadow = castShadows;
      broadInst.receiveShadow = true;
      let bi = 0;
      broadPlacements.forEach((bp, pIdx) => {
        const isShrub = bp.kind === 'shrub';
        const nLeaves = isShrub ? leavesPerShrub : leavesPerBroad;
        for (let k = 0; k < nLeaves; k++) {
          const s = pIdx * 47 + k * 19 + 11;
          const f1 = ((Math.sin(s * 19.193) * 41253.173) % 1 + 1) % 1;
          const f2 = ((Math.sin(s * 63.711) * 19843.627) % 1 + 1) % 1;
          const tier = isShrub ? Math.floor((k / nLeaves) * 3) : Math.floor((k / nLeaves) * 2);
          const ang = k * 2.39996 + f1 * 0.45;
          const rad = (isShrub ? 0.06 + (2 - tier) * 0.1 + f2 * 0.1 : 0.03 + f2 * 0.09) * bp.scale;
          const yLift = isShrub ? tier * 0.15 * bp.scale : tier * 0.05 * bp.scale;
          dummy.position.set(bp.x + Math.cos(ang) * rad, bp.y + yLift, bp.z + Math.sin(ang) * rad);
          const tiltOut = (isShrub ? 0.34 + (2 - tier) * 0.2 : 0.42 + (1 - tier) * 0.22) + f2 * 0.2;
          dummy.rotation.set(tiltOut, ang, (f1 - 0.5) * 0.22);
          const ls = bp.scale * (0.76 + f1 * 0.44);
          dummy.scale.set(ls, ls, ls);
          dummy.updateMatrix();
          broadInst.setMatrixAt(bi, dummy.matrix);
          cLeaf.setHSL(0.28 + (f1 - 0.5) * 0.035, 0.48 + f2 * 0.13, 0.2 + tier * 0.045 + f1 * 0.07);
          broadInst.setColorAt(bi, cLeaf);
          bi++;
        }
      });
      broadInst.instanceMatrix.needsUpdate = true;
      if (broadInst.instanceColor) broadInst.instanceColor.needsUpdate = true;
      broadInst.computeBoundingSphere();
      group.add(broadInst);
      trackedInstanced.push(broadInst);
      foliageDraws++;
    }
  }

  return {
    group,
    houseCount: slots.length,
    drawCallCount: staticDrawCalls + foliageDraws,
    doorTargets,
    nightMaterials: {
      glassMats: [materials.glass as unknown as THREE.MeshStandardMaterial],
      curtainMats: [materials.curtain as unknown as THREE.MeshStandardMaterial],
      sconceMats: [materials.sconceGlow as unknown as THREE.MeshStandardMaterial],
    },
    dispose: () => {
      trackedInstanced.forEach((inst) => inst.dispose());
      trackedGeos.forEach((g) => g.dispose());
      trackedMats.forEach((m) => m.dispose());
      tex?.dispose();
    },
  };
}
