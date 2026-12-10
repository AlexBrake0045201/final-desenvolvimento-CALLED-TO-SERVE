import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ResourceTracker } from './core/ResourceTracker';
import { WorldColliders } from './types';

export interface ExtractedTreeAnchor {
  x: number;
  z: number;
  minY: number;
  maxY: number;
  trunkRadius: number;
  isStreet: boolean;
}

export interface VegetationSystemHandle {
  group: THREE.Group;
  treeCount: number;
  shrubCount: number;
  update: (elapsedTime: number) => void;
  dispose: () => void;
}

export type TreeSpeciesId = 'sibipiruna' | 'oiti' | 'ipe' | 'palmeira';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Prevents dark or white mipmap fringes on alpha-tested foliage by flooding transparent
 * pixels (alpha === 0) with deep foliage green RGB while keeping alpha = 0.
 */
function bleedTransparentRgb(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  bgR: number,
  bgG: number,
  bgB: number
): void {
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 18) {
      d[i] = bgR;
      d[i + 1] = bgG;
      d[i + 2] = bgB;
      d[i + 3] = 0;
    } else if (d[i + 3] < 210) {
      // Boost semi-transparent edge alpha slightly for crisp mipmapped cutouts
      d[i + 3] = Math.min(255, Math.round(d[i + 3] * 1.25));
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Draws a single botanical ovate/elliptical leaf with midrib & subtle lighting gradient.
 */
function drawBotanicalLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  width: number,
  baseHex: string,
  tipHex: string,
  veinHex: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  const grad = ctx.createLinearGradient(0, 0, 0, -length);
  grad.addColorStop(0, baseHex);
  grad.addColorStop(1, tipHex);

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-width, -length * 0.25, -width * 0.85, -length * 0.72, 0, -length);
  ctx.bezierCurveTo(width * 0.85, -length * 0.72, width, -length * 0.25, 0, 0);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = veinHex;
  ctx.lineWidth = Math.max(1, width * 0.08);
  ctx.beginPath();
  ctx.moveTo(0, -length * 0.06);
  ctx.lineTo(0, -length * 0.88);
  ctx.stroke();

  ctx.restore();
}

/**
 * Generates a 1024x1024 2x2 botanical foliage atlas:
 * - UV Top-Left  (u 0..0.5, v 0.5..1.0): Broad tropical evergreen sprig (Oiti / Mangueira)
 * - UV Top-Right (u 0.5..1, v 0.5..1.0): Compound feathery bipinnate sprig (Sibipiruna)
 * - UV Bot-Left  (u 0..0.5, v 0.0..0.5): Dense rounded ornamental shrub sprig
 * - UV Bot-Right (u 0.5..1, v 0.0..0.5): Pinnate palm frond feathering
 */
export function createFoliageAtlasTexture(
  maxAniso: number,
  withBlossoms = false
): THREE.CanvasTexture {
  const size = maxAniso <= 2 ? 512 : 1024;
  const scale = size / 1024;
  const half = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  if (scale !== 1) {
    ctx.scale(scale, scale);
  }
  const rand = mulberry32(withBlossoms ? 9123 : 4821);

  // Q0: Canvas top-left (Broad tropical leaf sprig)
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, half, half);
    ctx.clip();

    // Fine woody twigs
    ctx.strokeStyle = '#4b3b29';
    ctx.lineCap = 'round';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(256, 488);
    ctx.quadraticCurveTo(252, 330, 260, 140);
    ctx.stroke();
    ctx.lineWidth = 4.5;
    for (const [bx, by, tx, ty] of [
      [256, 390, 128, 280],
      [256, 360, 386, 252],
      [258, 260, 146, 152],
      [258, 240, 368, 142],
    ]) {
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    }

    // Back shadow leaves
    for (let i = 0; i < 42; i++) {
      const lx = 110 + rand() * 292;
      const ly = 110 + rand() * 345;
      const ang = (rand() - 0.5) * Math.PI * 1.45;
      const len = 64 + rand() * 44;
      const w = 22 + rand() * 14;
      drawBotanicalLeaf(ctx, lx, ly, ang, len, w, '#27461d', '#3a6529', 'rgba(72,108,48,0.45)');
    }
    // Mid-tone & sunlit outer leaves
    for (let i = 0; i < 48; i++) {
      const cx = 256 + (rand() - 0.5) * 265;
      const cy = 265 + (rand() - 0.5) * 295;
      const distRatio = Math.hypot(cx - 256, cy - 265) / 210;
      const ang = Math.atan2(cx - 256, -(cy - 440)) + (rand() - 0.5) * 0.9;
      const len = 58 + rand() * 42;
      const w = 20 + rand() * 12;
      const bright = distRatio > 0.45;
      drawBotanicalLeaf(
        ctx,
        cx,
        cy,
        ang,
        len,
        w,
        bright ? '#3d6e2a' : '#325a23',
        bright ? '#689c41' : '#508035',
        'rgba(145,186,88,0.42)'
      );
    }

    if (withBlossoms) {
      // Natural Brazilian Ipê-Amarelo blossom clusters nestled among foliage
      for (let c = 0; c < 18; c++) {
        const bx = 92 + rand() * 328;
        const by = 82 + rand() * 320;
        for (let p = 0; p < 9; p++) {
          const px = bx + (rand() - 0.5) * 34;
          const py = by + (rand() - 0.5) * 34;
          const r = 8 + rand() * 9;
          const grad = ctx.createRadialGradient(px, py, 1, px, py, r);
          grad.addColorStop(0, '#ffe86b');
          grad.addColorStop(0.65, '#f0b829');
          grad.addColorStop(1, '#c88b16');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.ellipse(px, py, r, r * 0.72, rand() * Math.PI, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  // Q1: Canvas top-right (Compound feathery bipinnate Sibipiruna sprig)
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(half, 0, half, half);
    ctx.clip();

    const originX = half + 256;
    const originY = 480;
    const rachisCount = 9;
    for (let r = 0; r < rachisCount; r++) {
      const spread = ((r / (rachisCount - 1)) - 0.5) * 1.65;
      const len = 240 + (1 - Math.abs(spread)) * 125;
      const endX = originX + Math.sin(spread) * len;
      const endY = originY - Math.cos(spread) * len;

      ctx.strokeStyle = '#53442e';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(originX, originY);
      ctx.quadraticCurveTo(
        originX + Math.sin(spread) * len * 0.45,
        originY - Math.cos(spread) * len * 0.6,
        endX,
        endY
      );
      ctx.stroke();

      const steps = 15;
      for (let s = 2; s <= steps; s++) {
        const t = s / steps;
        const sx = THREE.MathUtils.lerp(originX, endX, t);
        const sy = THREE.MathUtils.lerp(originY, endY, t);
        const leafSize = (1 - t * 0.38) * (24 + rand() * 10);
        for (const side of [-1, 1]) {
          const ang = spread + side * (1.05 + (rand() - 0.5) * 0.25);
          const shade = rand();
          drawBotanicalLeaf(
            ctx,
            sx,
            sy,
            ang,
            leafSize * 1.45,
            leafSize * 0.48,
            shade > 0.5 ? '#355f24' : '#2a4d1d',
            shade > 0.4 ? '#689d3e' : '#538331',
            'rgba(140,180,82,0.35)'
          );
        }
      }
    }
    ctx.restore();
  }

  // Q2: Canvas bottom-left (Compact shrub / lush hedge cluster)
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, half, half, half);
    ctx.clip();

    for (let i = 0; i < 64; i++) {
      const cx = 75 + rand() * 362;
      const cy = half + 75 + rand() * 380;
      const ang = (rand() - 0.5) * Math.PI * 1.5;
      const len = 46 + rand() * 34;
      const w = 17 + rand() * 11;
      const isDark = i < 24;
      drawBotanicalLeaf(
        ctx,
        cx,
        cy,
        ang,
        len,
        w,
        isDark ? '#25431c' : '#396728',
        isDark ? '#3a622a' : '#65983e',
        'rgba(130,170,78,0.35)'
      );
    }
    ctx.restore();
  }

  // Q3: Canvas bottom-right (Pinnate palm frond blade)
  {
    ctx.save();
    ctx.beginPath();
    ctx.rect(half, half, half, half);
    ctx.clip();

    const cx = half + 256;
    const startY = size - 22;
    const endY = half + 24;

    // Central palm petiole spine
    ctx.strokeStyle = '#6c7c39';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, startY);
    ctx.lineTo(cx, endY);
    ctx.stroke();

    // Symmetrical feathery leaflets
    const pairs = 28;
    for (let i = 1; i <= pairs; i++) {
      const t = i / (pairs + 1);
      const y = THREE.MathUtils.lerp(startY - 18, endY + 12, t);
      const taper = Math.sin(Math.pow(t, 0.72) * Math.PI);
      const leafletLen = 65 + taper * 175;
      for (const side of [-1, 1]) {
        const ang = side * (0.95 - t * 0.42) + (rand() - 0.5) * 0.08;
        drawBotanicalLeaf(
          ctx,
          cx,
          y,
          ang,
          leafletLen,
          12 + taper * 6,
          '#2e5721',
          '#5b8c36',
          'rgba(145,180,82,0.38)'
        );
      }
    }
    ctx.restore();
  }

  bleedTransparentRgb(ctx, size, size, 48, 78, 34);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAniso || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates seamless furrowed tropical tree bark albedo + normal maps.
 */
export function createBarkTextures(maxAniso: number): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
} {
  const size = 256;
  const heightField = new Float32Array(size * size);
  const rand = mulberry32(3311);

  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const colCtx = colCanvas.getContext('2d')!;
  colCtx.fillStyle = '#5c4d3e';
  colCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 900; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1.5 + rand() * 3.5;
    const h = 14 + rand() * 36;
    const dark = rand() > 0.42;
    colCtx.fillStyle = dark ? 'rgba(34, 26, 20, 0.46)' : 'rgba(126, 112, 95, 0.34)';
    colCtx.fillRect(x, y, w, h);
    if (y + h > size) {
      colCtx.fillRect(x, y - size, w, h);
    }
  }

  // Subtle lichen mottling
  for (let i = 0; i < 60; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 3 + rand() * 7;
    colCtx.fillStyle = 'rgba(116, 128, 92, 0.16)';
    colCtx.beginPath();
    colCtx.arc(x, y, r, 0, Math.PI * 2);
    colCtx.fill();
  }

  // Derive normal map from luminance height field
  const img = colCtx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < size * size; i++) {
    heightField[i] = (d[i * 4] * 0.4 + d[i * 4 + 1] * 0.45 + d[i * 4 + 2] * 0.15) / 255;
  }

  const nrmCanvas = document.createElement('canvas');
  nrmCanvas.width = size;
  nrmCanvas.height = size;
  const nrmCtx = nrmCanvas.getContext('2d')!;
  const nrmImg = nrmCtx.createImageData(size, size);
  const nd = nrmImg.data;
  const strength = 2.6;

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
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = Math.min(maxAniso || 1, 4);
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

interface MeshAccumulator {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
}

function createAccumulator(): MeshAccumulator {
  return { positions: [], normals: [], uvs: [], colors: [], indices: [] };
}

function accumulatorToGeometry(acc: MeshAccumulator): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
  geo.setIndex(acc.indices);
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/**
 * Appends a tapered, smoothly curved branch or trunk tube with root buttress flare option.
 */
function addBranchTube(
  acc: MeshAccumulator,
  controlPoints: THREE.Vector3[],
  radiusStart: number,
  radiusEnd: number,
  lengthSteps: number,
  radialSegs: number,
  rootFlare: boolean,
  aoBase = 0.65,
  aoTip = 0.92
): void {
  const curve = new THREE.CatmullRomCurve3(controlPoints);
  const baseVertIdx = acc.positions.length / 3;
  const upHint = new THREE.Vector3(0, 0, 1);

  for (let i = 0; i <= lengthSteps; i++) {
    const t = i / lengthSteps;
    const p = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();
    if (Math.abs(tangent.dot(upHint)) > 0.92) upHint.set(1, 0, 0);
    const binormal = new THREE.Vector3().crossVectors(tangent, upHint).normalize();
    const normalAxis = new THREE.Vector3().crossVectors(binormal, tangent).normalize();

    let radius = THREE.MathUtils.lerp(radiusStart, radiusEnd, Math.pow(t, 0.85));
    if (rootFlare && t < 0.22) {
      radius *= 1 + Math.pow(1 - t / 0.22, 1.8) * 0.45;
    }

    const ao = THREE.MathUtils.lerp(aoBase, aoTip, t);

    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2;
      const lobe = rootFlare && t < 0.2 ? 1 + 0.12 * Math.cos(theta * 5) * (1 - t / 0.2) : 1;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const nx = binormal.x * cosT + normalAxis.x * sinT;
      const ny = binormal.y * cosT + normalAxis.y * sinT;
      const nz = binormal.z * cosT + normalAxis.z * sinT;

      acc.positions.push(p.x + nx * radius * lobe, p.y + ny * radius * lobe, p.z + nz * radius * lobe);
      acc.normals.push(nx, ny, nz);
      acc.uvs.push(u * 1.4, t * 2.8);
      acc.colors.push(ao, ao, ao);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < lengthSteps; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = baseVertIdx + i * stride + j;
      const b = a + stride;
      const c = a + 1;
      const d = b + 1;
      acc.indices.push(a, b, c, c, b, d);
    }
  }
}

/**
 * Appends a curved, cambered 3x3-vertex (8 triangles) botanical sprig card into the canopy mesh.
 * Vertex normals point spherically outward from clusterCenter (blended upward) so the entire
 * tree canopy receives continuous volumetric sunlight instead of flat card facets.
 */
function addVolumetricSprigCard(
  acc: MeshAccumulator,
  center: THREE.Vector3,
  clusterCenter: THREE.Vector3,
  crownCenter: THREE.Vector3,
  crownRadius: number,
  width: number,
  height: number,
  yaw: number,
  pitch: number,
  roll: number,
  uvBounds: [number, number, number, number],
  tintR = 1,
  tintG = 1,
  tintB = 1
): void {
  const baseIdx = acc.positions.length / 3;
  const euler = new THREE.Euler(pitch, yaw, roll, 'YXZ');
  const quat = new THREE.Quaternion().setFromEuler(euler);
  const [uMin, uMax, vMin, vMax] = uvBounds;

  const vPos = new THREE.Vector3();
  const nrm = new THREE.Vector3();

  for (let row = 0; row < 3; row++) {
    const ty = row / 2; // 0..1
    const localY = (ty - 0.5) * height;
    for (let col = 0; col < 3; col++) {
      const tx = col / 2; // 0..1
      const localX = (tx - 0.5) * width;
      // Gentle natural cup/arch camber so cards look 3D from edge-on angles
      const localZ =
        -Math.pow(tx - 0.5, 2) * width * 0.42 - Math.pow(ty - 0.5, 2) * height * 0.25;

      vPos.set(localX, localY, localZ).applyQuaternion(quat).add(center);
      acc.positions.push(vPos.x, vPos.y, vPos.z);

      // Volumetric smoothed normal from sub-cluster center blended toward sky
      nrm.subVectors(vPos, clusterCenter);
      if (nrm.lengthSq() < 1e-5) nrm.set(0, 1, 0);
      nrm.normalize();
      nrm.y += 0.36;
      nrm.normalize();
      acc.normals.push(nrm.x, nrm.y, nrm.z);

      acc.uvs.push(THREE.MathUtils.lerp(uMin, uMax, tx), THREE.MathUtils.lerp(vMin, vMax, ty));

      // Interior canopy ambient occlusion (dark core -> bright sunlit perimeter)
      const relDist = vPos.distanceTo(crownCenter) / Math.max(crownRadius, 0.8);
      const ao = THREE.MathUtils.clamp(0.46 + 0.56 * relDist, 0.42, 1.04);
      acc.colors.push(ao * tintR, ao * tintG, ao * tintB);
    }
  }

  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 2; c++) {
      const a = baseIdx + r * 3 + c;
      const b = a + 1;
      const d = a + 3;
      const e = d + 1;
      acc.indices.push(a, b, d, b, e, d);
    }
  }
}

interface ClusterNode {
  pos: THREE.Vector3;
  rx: number;
  ry: number;
  rz: number;
  cards: number;
}

function populateClusters(
  acc: MeshAccumulator,
  clusters: ClusterNode[],
  crownCenter: THREE.Vector3,
  crownRadius: number,
  uvBounds: [number, number, number, number],
  cardScale: number,
  seed: number
): void {
  const rand = mulberry32(seed);
  const tmpPos = new THREE.Vector3();

  for (const cl of clusters) {
    for (let i = 0; i < cl.cards; i++) {
      const isInner = i < Math.ceil(cl.cards * 0.28);
      const u = rand() * Math.PI * 2;
      const v = Math.acos(2 * rand() - 1);
      const rad = isInner ? 0.15 + rand() * 0.32 : 0.42 + rand() * 0.55;

      tmpPos.set(
        cl.pos.x + Math.sin(v) * Math.cos(u) * cl.rx * rad,
        cl.pos.y + Math.cos(v) * cl.ry * rad,
        cl.pos.z + Math.sin(v) * Math.sin(u) * cl.rz * rad
      );

      const w = (1.28 + rand() * 0.52) * cardScale;
      const h = (1.12 + rand() * 0.48) * cardScale;
      const yaw = rand() * Math.PI * 2;
      const pitch = (rand() - 0.5) * 1.25;
      const roll = (rand() - 0.5) * 0.75;

      const shade = isInner ? 0.84 : 0.94 + rand() * 0.12;
      addVolumetricSprigCard(
        acc,
        tmpPos,
        cl.pos,
        crownCenter,
        crownRadius,
        w,
        h,
        yaw,
        pitch,
        roll,
        uvBounds,
        shade,
        shade,
        shade
      );
    }
  }
}

const UV_BROAD: [number, number, number, number] = [0.02, 0.48, 0.52, 0.98];
const UV_FEATHERY: [number, number, number, number] = [0.52, 0.98, 0.52, 0.98];
const UV_SHRUB: [number, number, number, number] = [0.02, 0.48, 0.02, 0.48];
const UV_PALM: [number, number, number, number] = [0.52, 0.98, 0.02, 0.48];

/**
 * Species 0: Sibipiruna / Tipuana — high sidewalk clearance, spreading layered Brazilian avenue canopy.
 */
export function buildSibipirunaArchetype(): {
  woodGeo: THREE.BufferGeometry;
  canopyGeo: THREE.BufferGeometry;
} {
  const wood = createAccumulator();
  const canopy = createAccumulator();

  addBranchTube(
    wood,
    [
      new THREE.Vector3(0, -0.06, 0),
      new THREE.Vector3(0.05, 1.35, -0.03),
      new THREE.Vector3(-0.04, 2.75, 0.06),
      new THREE.Vector3(0.02, 3.65, 0.02),
    ],
    0.2,
    0.115,
    6,
    8,
    true
  );

  const limbTips: Array<[number, number, number]> = [
    [1.45, 5.05, 0.72],
    [-1.38, 5.2, 0.65],
    [0.52, 5.45, -1.48],
    [-0.78, 4.95, -1.12],
    [0.12, 5.85, 0.22],
  ];

  for (const [lx, ly, lz] of limbTips) {
    addBranchTube(
      wood,
      [
        new THREE.Vector3(0.02, 3.15, 0.02),
        new THREE.Vector3(lx * 0.52, THREE.MathUtils.lerp(3.2, ly, 0.55), lz * 0.52),
        new THREE.Vector3(lx, ly, lz),
      ],
      0.095,
      0.032,
      4,
      5,
      false,
      0.55,
      0.72
    );
  }

  const clusters: ClusterNode[] = [
    { pos: new THREE.Vector3(1.55, 5.25, 0.78), rx: 1.55, ry: 0.92, rz: 1.45, cards: 10 },
    { pos: new THREE.Vector3(-1.48, 5.42, 0.68), rx: 1.5, ry: 0.9, rz: 1.4, cards: 10 },
    { pos: new THREE.Vector3(0.55, 5.65, -1.52), rx: 1.45, ry: 0.92, rz: 1.5, cards: 9 },
    { pos: new THREE.Vector3(-0.85, 5.1, -1.15), rx: 1.35, ry: 0.85, rz: 1.3, cards: 8 },
    { pos: new THREE.Vector3(0.1, 6.1, 0.15), rx: 1.65, ry: 1.05, rz: 1.55, cards: 11 },
  ];

  populateClusters(
    canopy,
    clusters,
    new THREE.Vector3(0, 5.45, 0),
    2.9,
    UV_FEATHERY,
    1.18,
    101
  );

  return {
    woodGeo: accumulatorToGeometry(wood),
    canopyGeo: accumulatorToGeometry(canopy),
  };
}

/**
 * Species 1: Oiti / Mangueira Urbana — sturdy trunk, lush asymmetrical rounded tropical crown.
 */
export function buildOitiArchetype(): {
  woodGeo: THREE.BufferGeometry;
  canopyGeo: THREE.BufferGeometry;
} {
  const wood = createAccumulator();
  const canopy = createAccumulator();

  addBranchTube(
    wood,
    [
      new THREE.Vector3(0, -0.06, 0),
      new THREE.Vector3(-0.06, 1.15, 0.04),
      new THREE.Vector3(0.05, 2.35, -0.03),
      new THREE.Vector3(0.0, 3.15, 0.0),
    ],
    0.22,
    0.125,
    6,
    8,
    true
  );

  const limbTips: Array<[number, number, number]> = [
    [1.12, 4.45, 0.82],
    [-1.18, 4.55, 0.55],
    [0.42, 4.75, -1.18],
    [-0.68, 4.35, -0.95],
  ];

  for (const [lx, ly, lz] of limbTips) {
    addBranchTube(
      wood,
      [
        new THREE.Vector3(0, 2.65, 0),
        new THREE.Vector3(lx * 0.5, THREE.MathUtils.lerp(2.7, ly, 0.55), lz * 0.5),
        new THREE.Vector3(lx, ly, lz),
      ],
      0.1,
      0.035,
      4,
      5,
      false,
      0.52,
      0.68
    );
  }

  const clusters: ClusterNode[] = [
    { pos: new THREE.Vector3(1.15, 4.55, 0.85), rx: 1.32, ry: 1.05, rz: 1.25, cards: 10 },
    { pos: new THREE.Vector3(-1.22, 4.65, 0.52), rx: 1.28, ry: 1.08, rz: 1.28, cards: 10 },
    { pos: new THREE.Vector3(0.42, 4.88, -1.2), rx: 1.25, ry: 1.02, rz: 1.28, cards: 9 },
    { pos: new THREE.Vector3(-0.72, 4.45, -0.92), rx: 1.18, ry: 0.95, rz: 1.18, cards: 8 },
    { pos: new THREE.Vector3(0.05, 5.45, 0.05), rx: 1.48, ry: 1.15, rz: 1.42, cards: 12 },
  ];

  populateClusters(canopy, clusters, new THREE.Vector3(0, 4.8, 0), 2.55, UV_BROAD, 1.14, 202);

  return {
    woodGeo: accumulatorToGeometry(wood),
    canopyGeo: accumulatorToGeometry(canopy),
  };
}

/**
 * Species 2: Ipê-Amarelo — sculptural bifurcated trunk & layered sunlit golden-accented crown.
 */
export function buildIpeArchetype(): {
  woodGeo: THREE.BufferGeometry;
  canopyGeo: THREE.BufferGeometry;
} {
  const wood = createAccumulator();
  const canopy = createAccumulator();

  addBranchTube(
    wood,
    [
      new THREE.Vector3(0, -0.06, 0),
      new THREE.Vector3(0.08, 1.25, 0.04),
      new THREE.Vector3(-0.04, 2.5, -0.05),
      new THREE.Vector3(0.02, 3.35, 0.02),
    ],
    0.19,
    0.11,
    6,
    8,
    true
  );

  for (const [lx, ly, lz] of [
    [1.25, 4.9, 0.62],
    [-1.12, 4.8, -0.78],
    [0.25, 5.35, -1.15],
    [-0.55, 5.15, 0.98],
  ]) {
    addBranchTube(
      wood,
      [
        new THREE.Vector3(0, 2.85, 0),
        new THREE.Vector3(lx * 0.55, THREE.MathUtils.lerp(2.9, ly, 0.58), lz * 0.55),
        new THREE.Vector3(lx, ly, lz),
      ],
      0.088,
      0.028,
      4,
      5,
      false,
      0.54,
      0.72
    );
  }

  const clusters: ClusterNode[] = [
    { pos: new THREE.Vector3(1.28, 5.05, 0.65), rx: 1.3, ry: 0.95, rz: 1.25, cards: 9 },
    { pos: new THREE.Vector3(-1.15, 4.95, -0.8), rx: 1.25, ry: 0.95, rz: 1.25, cards: 9 },
    { pos: new THREE.Vector3(0.28, 5.5, -1.15), rx: 1.28, ry: 0.95, rz: 1.22, cards: 9 },
    { pos: new THREE.Vector3(-0.58, 5.3, 1.02), rx: 1.25, ry: 0.92, rz: 1.25, cards: 9 },
    { pos: new THREE.Vector3(0, 5.85, 0), rx: 1.45, ry: 1.02, rz: 1.4, cards: 10 },
  ];

  populateClusters(canopy, clusters, new THREE.Vector3(0, 5.25, 0), 2.5, UV_BROAD, 1.15, 303);

  return {
    woodGeo: accumulatorToGeometry(wood),
    canopyGeo: accumulatorToGeometry(canopy),
  };
}

/**
 * Species 3: Palmeira Jerivá — curved ringed palm trunk with 12 arching pinnate fronds.
 */
export function buildPalmeiraArchetype(): {
  woodGeo: THREE.BufferGeometry;
  canopyGeo: THREE.BufferGeometry;
} {
  const wood = createAccumulator();
  const canopy = createAccumulator();

  const crownTop = new THREE.Vector3(0.18, 6.25, -0.12);
  addBranchTube(
    wood,
    [
      new THREE.Vector3(0, -0.06, 0),
      new THREE.Vector3(-0.12, 1.85, 0.08),
      new THREE.Vector3(0.06, 4.15, -0.05),
      crownTop,
    ],
    0.18,
    0.095,
    9,
    7,
    true,
    0.66,
    0.9
  );

  // 12 arching pinnate fronds in 2 natural whorls
  const [uMin, uMax, vMin, vMax] = UV_PALM;
  const frondCount = 12;
  const p = new THREE.Vector3();
  const right = new THREE.Vector3();
  const nrm = new THREE.Vector3();

  for (let f = 0; f < frondCount; f++) {
    const isUpper = f % 2 === 0;
    const az = (f / frondCount) * Math.PI * 2 + (isUpper ? 0 : 0.14);
    const dirX = Math.sin(az);
    const dirZ = Math.cos(az);
    const reach = isUpper ? 2.35 : 2.65;
    const apexY = isUpper ? 1.15 : 0.62;
    const tipDrop = isUpper ? -0.15 : -0.78;

    const curve = new THREE.CatmullRomCurve3([
      crownTop.clone(),
      new THREE.Vector3(
        crownTop.x + dirX * reach * 0.38,
        crownTop.y + apexY,
        crownTop.z + dirZ * reach * 0.38
      ),
      new THREE.Vector3(
        crownTop.x + dirX * reach * 0.76,
        crownTop.y + apexY * 0.55,
        crownTop.z + dirZ * reach * 0.76
      ),
      new THREE.Vector3(
        crownTop.x + dirX * reach,
        crownTop.y + tipDrop,
        crownTop.z + dirZ * reach
      ),
    ]);

    const segs = 6;
    const baseIdx = canopy.positions.length / 3;
    right.set(dirZ, 0, -dirX).normalize();

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      curve.getPoint(t, p);
      const halfWidth = 0.24 + Math.sin(t * Math.PI) * 0.42;
      const vCoord = THREE.MathUtils.lerp(vMin, vMax, t);
      const ao = THREE.MathUtils.lerp(0.68, 1.0, t);

      // Left edge, center spine (slightly raised for V-crease), right edge
      for (let k = 0; k < 3; k++) {
        const side = k - 1; // -1, 0, +1
        const droop = side === 0 ? 0.08 : -0.09;
        canopy.positions.push(
          p.x + right.x * side * halfWidth,
          p.y + droop,
          p.z + right.z * side * halfWidth
        );
        nrm.set(dirX * 0.35 + right.x * side * 0.25, 0.9, dirZ * 0.35 + right.z * side * 0.25).normalize();
        canopy.normals.push(nrm.x, nrm.y, nrm.z);
        canopy.uvs.push(THREE.MathUtils.lerp(uMin, uMax, (side + 1) * 0.5), vCoord);
        canopy.colors.push(ao, ao, ao);
      }
    }

    for (let s = 0; s < segs; s++) {
      const a = baseIdx + s * 3;
      const b = a + 3;
      canopy.indices.push(a, b, a + 1, a + 1, b, b + 1);
      canopy.indices.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
    }
  }

  return {
    woodGeo: accumulatorToGeometry(wood),
    canopyGeo: accumulatorToGeometry(canopy),
  };
}

/**
 * Low organic ornamental shrub archetype (0.65m tall) for lawns & tree beds.
 */
export function buildShrubGeometry(seed: number, radiusScale: number): THREE.BufferGeometry {
  const acc = createAccumulator();
  const clusters: ClusterNode[] = [
    { pos: new THREE.Vector3(0, 0.32, 0), rx: 0.48 * radiusScale, ry: 0.32, rz: 0.48 * radiusScale, cards: 10 },
    { pos: new THREE.Vector3(0.22 * radiusScale, 0.26, 0.14), rx: 0.36 * radiusScale, ry: 0.25, rz: 0.34 * radiusScale, cards: 6 },
    { pos: new THREE.Vector3(-0.2 * radiusScale, 0.28, -0.14), rx: 0.35 * radiusScale, ry: 0.26, rz: 0.35 * radiusScale, cards: 6 },
  ];
  populateClusters(
    acc,
    clusters,
    new THREE.Vector3(0, 0.28, 0),
    0.58 * radiusScale,
    UV_SHRUB,
    0.52 * radiusScale,
    seed
  );
  return accumulatorToGeometry(acc);
}

export interface FoliageWindAnchor {
  minY: number;
  maxY: number;
  radialScale?: number;
}

export interface SharedVegetationSunUniform {
  dir: { value: THREE.Vector3 };
  color: { value: THREE.Color };
}

function createDefaultSunUniform(): SharedVegetationSunUniform {
  return {
    dir: { value: new THREE.Vector3(0.678, 0.4695, 0.569).normalize() },
    color: { value: new THREE.Color(0xfff0d8) },
  };
}

const sunUniformByTracker = new WeakMap<ResourceTracker, SharedVegetationSunUniform>();

export function updateSharedVegetationSun(
  tracker: ResourceTracker | undefined,
  sunDir: THREE.Vector3,
  sunColorHex: number
): void {
  if (!tracker) return;
  let uniform = sunUniformByTracker.get(tracker);
  if (!uniform) {
    uniform = createDefaultSunUniform();
    sunUniformByTracker.set(tracker, uniform);
  }
  uniform.dir.value.copy(sunDir).normalize();
  uniform.color.value.setHex(sunColorHex);
}

/**
 * Builds a stylized multi-blade curved grass tuft geometry with baked dark-root -> olive-mid -> sunlit-tip
 * vertex gradient for dense InstancedMesh scattering across lawns and rolling hillsides.
 */
export function buildStylizedGrassTuftGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rand = mulberry32(99104);
  const bladeCount = 8;

  const rootCol = new THREE.Color(0.11, 0.17, 0.07);
  const midCol = new THREE.Color(0.42, 0.58, 0.25);
  const tipCol = new THREE.Color(0.88, 0.80, 0.42);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < bladeCount; i++) {
    const ang = (i / bladeCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const tilt = 0.22 + rand() * 0.34;
    const isTall = i % 3 === 0;
    const h = isTall ? 0.38 + rand() * 0.20 : 0.24 + rand() * 0.14;
    const w = 0.048 + rand() * 0.022;
    const r = 0.025 + rand() * 0.085;

    const geo = new THREE.PlaneGeometry(w, h, 1, 3);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pos.count * 3);

    for (let v = 0; v < pos.count; v++) {
      const py = pos.getY(v) + h * 0.5; // 0..h
      const t = THREE.MathUtils.clamp(py / h, 0, 1);

      // Smooth taper to crisp tip
      const widthScale = Math.max(0.06, 1.0 - Math.pow(t, 1.35) * 0.92);
      pos.setX(v, pos.getX(v) * widthScale);
      pos.setY(v, py * (1.0 - t * 0.05));
      // Graceful outward arch
      pos.setZ(v, t * t * h * tilt);

      if (t < 0.5) {
        tmpCol.copy(rootCol).lerp(midCol, t * 2.0);
      } else {
        tmpCol.copy(midCol).lerp(tipCol, (t - 0.5) * 2.0);
      }
      cols[v * 3] = tmpCol.r;
      cols[v * 3 + 1] = tmpCol.g;
      cols[v * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.rotateY(ang);
    geo.translate(Math.sin(ang) * r, -0.015, Math.cos(ang) * r);
    geo.computeVertexNormals();
    parts.push(geo);
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Creates a PBR vegetation material with multi-wave vertex-shader wind sway anchored
 * by local height/crown distance + dappled leaf shadows and warm sun subsurface translucency.
 */
export function createFoliageMaterial(
  atlasTex: THREE.CanvasTexture,
  sharedWindUniform: { value: number },
  roughness: number,
  swayStrength: number,
  _castShadows: boolean,
  anchor: FoliageWindAnchor = { minY: 1.8, maxY: 6.2, radialScale: 0 },
  sharedSunUniform: SharedVegetationSunUniform = createDefaultSunUniform()
): {
  material: THREE.MeshStandardMaterial;
  depthMaterial: THREE.MeshDepthMaterial;
} {
  const minY = anchor.minY;
  const maxY = anchor.maxY;
  const radialScale = anchor.radialScale ?? 0;

  const material = new THREE.MeshStandardMaterial({
    map: atlasTex,
    alphaTest: 0.36,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness,
    metalness: 0.02,
    envMapIntensity: 0.54,
  });

  material.customProgramCacheKey = () =>
    `vegetation-foliage-wind-sss-v3-${swayStrength.toFixed(3)}-${minY.toFixed(2)}-${maxY.toFixed(2)}-${radialScale.toFixed(2)}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = sharedWindUniform;
    shader.uniforms.uSwayAmp = { value: swayStrength };
    shader.uniforms.uMinY = { value: minY };
    shader.uniforms.uMaxY = { value: maxY };
    shader.uniforms.uRadialScale = { value: radialScale };
    shader.uniforms.uSunDir = sharedSunUniform.dir;
    shader.uniforms.uSunColor = sharedSunUniform.color;

    shader.vertexShader =
      `uniform float uWindTime;\nuniform float uSwayAmp;\nuniform float uMinY;\nuniform float uMaxY;\nuniform float uRadialScale;\nvarying vec3 vVegViewDir;\n` +
      shader.vertexShader
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            vec3 instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            // Traveling gust across neighborhood + micro leaf flutter
            float gust = sin(uWindTime * 0.62 + instOrigin.x * 0.045 + instOrigin.z * 0.038) * 0.45 + 0.55;
            float phase = uWindTime * 1.48 + instOrigin.x * 0.21 + instOrigin.z * 0.27 + position.x * 0.52 + position.z * 0.52;
            float flutter = uWindTime * 3.15 + position.x * 1.7 + position.y * 1.3 - position.z * 1.5;

            float heightMask = smoothstep(uMinY, uMaxY, position.y);
            float radialMask = uRadialScale > 0.001
              ? smoothstep(0.18, uRadialScale, length(position.xz))
              : 1.0;
            float anchorMask = heightMask * radialMask;

            float amp = uSwayAmp * mix(0.68, 1.35, gust) * anchorMask;
            transformed.x += (sin(phase) + sin(flutter) * 0.24) * amp;
            transformed.z += (cos(phase * 0.84) + cos(flutter * 0.92) * 0.22) * (amp * 0.82);
            transformed.y += sin(phase * 1.55 + flutter * 0.35) * (amp * 0.26);
          #endif
          `
        )
        .replace(
          '#include <project_vertex>',
          /* glsl */ `
          #include <project_vertex>
          vec4 vegWPos = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            vegWPos = instanceMatrix * vegWPos;
          #endif
          vegWPos = modelMatrix * vegWPos;
          vVegViewDir = normalize(vegWPos.xyz - cameraPosition);
          `
        );

    shader.fragmentShader =
      `uniform vec3 uSunDir;\nuniform vec3 uSunColor;\nvarying vec3 vVegViewDir;\n` +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        float vegSunUp = smoothstep(-0.04, 0.16, uSunDir.y);
        float vegBackLit = pow(max(dot(normalize(vVegViewDir), normalize(uSunDir)), 0.0), 2.6);
        outgoingLight += diffuseColor.rgb * uSunColor * (0.04 + 0.34 * vegBackLit) * vegSunUp;
        #include <opaque_fragment>
        `
      );
  };

  // Custom depth material enables crisp dappled leaf shadows under DirectionalLight
  const depthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: atlasTex,
    alphaTest: 0.38,
  });

  return { material, depthMaterial };
}

function createGrassTuftMaterial(
  sharedWindUniform: { value: number },
  sharedSunUniform: SharedVegetationSunUniform
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.0,
    side: THREE.DoubleSide,
    envMapIntensity: 0.32,
  });

  mat.customProgramCacheKey = () => 'vegetation-grass-tuft-wind-sss-v3';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = sharedWindUniform;
    shader.uniforms.uSunDir = sharedSunUniform.dir;
    shader.uniforms.uSunColor = sharedSunUniform.color;

    shader.vertexShader =
      `uniform float uWindTime;\nvarying vec3 vGrassViewDir;\nvarying float vGrassTip;\n` +
      shader.vertexShader
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vGrassTip = smoothstep(0.06, 0.40, position.y);
          #ifdef USE_INSTANCING
            vec3 tOrig = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            float gust = sin(uWindTime * 0.72 + tOrig.x * 0.055 + tOrig.z * 0.042) * 0.45 + 0.55;
            float tPhase = uWindTime * 2.15 + tOrig.x * 0.36 + tOrig.z * 0.31 + position.x * 2.4;
            float ripple = uWindTime * 3.6 + tOrig.x * 0.85 - tOrig.z * 0.75 + position.z * 3.1;
            float tipMask = smoothstep(0.02, 0.36, position.y);
            float bend = (0.028 + 0.024 * gust) * tipMask;
            transformed.x += (sin(tPhase) + sin(ripple) * 0.25) * bend;
            transformed.z += (cos(tPhase * 0.88) + cos(ripple * 0.9) * 0.22) * (bend * 0.82);
            transformed.y -= abs(sin(tPhase)) * 0.008 * tipMask;
          #endif
          `
        )
        .replace(
          '#include <project_vertex>',
          /* glsl */ `
          #include <project_vertex>
          vec4 gWPos = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            gWPos = instanceMatrix * gWPos;
          #endif
          gWPos = modelMatrix * gWPos;
          vGrassViewDir = normalize(gWPos.xyz - cameraPosition);
          `
        );

    shader.fragmentShader =
      `uniform vec3 uSunDir;\nuniform vec3 uSunColor;\nvarying vec3 vGrassViewDir;\nvarying float vGrassTip;\n` +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        float gSunUp = smoothstep(-0.04, 0.16, uSunDir.y);
        float gBackLit = pow(max(dot(normalize(vGrassViewDir), normalize(uSunDir)), 0.0), 2.2);
        outgoingLight += diffuseColor.rgb * uSunColor * (0.05 + 0.42 * gBackLit) * vGrassTip * gSunUp;
        #include <opaque_fragment>
        `
      );
  };

  return mat;
}

export function createInstancedLayer(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  matrices: THREE.Matrix4[],
  colors: THREE.Color[],
  castShadow: boolean,
  receiveShadow: boolean,
  customDepth?: THREE.Material
): THREE.InstancedMesh {
  const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
  inst.castShadow = castShadow;
  inst.receiveShadow = receiveShadow;
  inst.frustumCulled = false; // Zero pop-in near camera edges across 360x360m map
  if (customDepth) inst.customDepthMaterial = customDepth;

  for (let i = 0; i < matrices.length; i++) {
    inst.setMatrixAt(i, matrices[i]);
    inst.setColorAt(i, colors[i]);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  inst.computeBoundingBox();
  return inst;
}

export interface TreeSpeciesArchetype {
  woodGeo: THREE.BufferGeometry;
  canopyGeo: THREE.BufferGeometry;
}

export interface SharedVegetationAssets {
  sharedWindUniform: { value: number };
  sharedSunUniform: SharedVegetationSunUniform;
  foliageGreenTex: THREE.CanvasTexture;
  foliageBlossomTex: THREE.CanvasTexture;
  barkTex: { map: THREE.CanvasTexture | null; normalMap: THREE.CanvasTexture | null };
  barkMat: THREE.Material;
  sibiFoliage: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null };
  oitiFoliage: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null };
  ipeFoliage: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null };
  palmFoliage: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null };
  shrubFoliage: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null };
  sibiGeo: TreeSpeciesArchetype;
  oitiGeo: TreeSpeciesArchetype;
  ipeGeo: TreeSpeciesArchetype;
  palmGeo: TreeSpeciesArchetype;
  shrubGeoA: THREE.BufferGeometry;
  shrubGeoB: THREE.BufferGeometry;
  grassTuftGeo: THREE.BufferGeometry;
  grassTuftMat: THREE.Material;
  disposeIfStandalone: () => void;
}

const windUniformByTracker = new WeakMap<ResourceTracker, { value: number }>();

export function acquireSharedVegetationAssets(
  tracker: ResourceTracker | undefined,
  maxAnisotropy: number,
  castShadows: boolean,
  mobileLite = false
): SharedVegetationAssets {
  let sharedWindUniform: { value: number };
  let sharedSunUniform: SharedVegetationSunUniform;
  if (tracker) {
    let existing = windUniformByTracker.get(tracker);
    if (!existing) {
      existing = { value: 0 };
      windUniformByTracker.set(tracker, existing);
    }
    sharedWindUniform = existing;

    let existingSun = sunUniformByTracker.get(tracker);
    if (!existingSun) {
      existingSun = createDefaultSunUniform();
      sunUniformByTracker.set(tracker, existingSun);
    }
    sharedSunUniform = existingSun;
  } else {
    sharedWindUniform = { value: 0 };
    sharedSunUniform = createDefaultSunUniform();
  }

  const getTex = <T extends THREE.Texture>(key: string, factory: () => T): T =>
    tracker ? tracker.getOrCreateTexture(key, factory) : factory();
  const getGeo = <T extends THREE.BufferGeometry>(key: string, factory: () => T): T =>
    tracker ? tracker.getOrCreateGeometry(key, factory) : factory();
  const getMat = <T extends THREE.Material>(key: string, factory: () => T): T =>
    tracker ? tracker.getOrCreateMaterial(key, factory) : factory();

  const foliageGreenTex = getTex('veg:foliage-green', () =>
    createFoliageAtlasTexture(mobileLite ? 1 : maxAnisotropy, false)
  );
  const foliageBlossomTex = mobileLite
    ? foliageGreenTex
    : getTex('veg:foliage-blossom', () =>
        createFoliageAtlasTexture(maxAnisotropy, true)
      );

  let createdBarkPair: { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } | null = null;
  const ensureBarkPair = () => {
    if (!createdBarkPair) {
      createdBarkPair = createBarkTextures(maxAnisotropy);
    }
    return createdBarkPair;
  };
  const barkMap = mobileLite ? null : getTex('veg:bark-map', () => ensureBarkPair().map);
  const barkNormalMap = mobileLite
    ? null
    : getTex('veg:bark-normal', () => ensureBarkPair().normalMap);
  const barkTex = { map: barkMap, normalMap: barkNormalMap };

  const barkMat = getMat(mobileLite ? 'veg:bark-mat-lite' : 'veg:bark-mat', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0x5c4d3e,
          vertexColors: true,
        })
      : new THREE.MeshStandardMaterial({
          map: barkTex.map,
          normalMap: barkTex.normalMap,
          normalScale: new THREE.Vector2(1.35, 1.35),
          vertexColors: true,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.42,
        })
  );

  const shadowKey = castShadows ? '1' : '0';
  const cacheFoliagePair = (
    name: string,
    tex: THREE.CanvasTexture,
    roughness: number,
    swayAmp: number,
    useShadow: boolean,
    anchor: FoliageWindAnchor
  ): { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null } => {
    if (mobileLite) {
      const material = getMat(`veg:foliage-mat-lite:${name}`, () =>
        new THREE.MeshLambertMaterial({
          map: tex,
          alphaTest: 0.36,
          side: THREE.DoubleSide,
          vertexColors: true,
          color: name === 'ipe' ? 0xe5d66b : 0xffffff,
        })
      );
      return { material, depthMaterial: null };
    }
    let pending: { material: THREE.MeshStandardMaterial; depthMaterial: THREE.MeshDepthMaterial } | null =
      null;
    const ensure = () => {
      if (!pending) {
        pending = createFoliageMaterial(
          tex,
          sharedWindUniform,
          roughness,
          swayAmp,
          useShadow,
          anchor,
          sharedSunUniform
        );
      }
      return pending;
    };
    const material = getMat(`veg:foliage-mat:${name}:${shadowKey}`, () => ensure().material);
    const depthMaterial = getMat(`veg:foliage-depth:${name}:${shadowKey}`, () => ensure().depthMaterial);
    return { material, depthMaterial };
  };

  const sibiFoliage = cacheFoliagePair('sibi', foliageGreenTex, 0.76, 0.048, castShadows, {
    minY: 1.9,
    maxY: 5.8,
  });
  const oitiFoliage = cacheFoliagePair('oiti', foliageGreenTex, 0.64, 0.042, castShadows, {
    minY: 1.8,
    maxY: 5.4,
  });
  const ipeFoliage = cacheFoliagePair('ipe', foliageBlossomTex, 0.72, 0.046, castShadows, {
    minY: 1.8,
    maxY: 5.8,
  });
  const palmFoliage = cacheFoliagePair('palm', foliageGreenTex, 0.66, 0.072, castShadows, {
    minY: 5.2,
    maxY: 6.3,
    radialScale: 1.65,
  });
  const shrubFoliage = cacheFoliagePair('shrub', foliageGreenTex, 0.74, 0.028, false, {
    minY: 0.04,
    maxY: 0.58,
  });

  const cacheTreeArchetype = (
    name: string,
    builder: () => TreeSpeciesArchetype
  ): TreeSpeciesArchetype => {
    let built: TreeSpeciesArchetype | null = null;
    const ensure = () => {
      if (!built) built = builder();
      return built;
    };
    const woodGeo = getGeo(`veg:wood-geo:${name}`, () => ensure().woodGeo);
    const canopyGeo = getGeo(`veg:canopy-geo:${name}`, () => ensure().canopyGeo);
    return { woodGeo, canopyGeo };
  };

  const sibiGeo = cacheTreeArchetype('sibi', buildSibipirunaArchetype);
  const oitiGeo = cacheTreeArchetype('oiti', buildOitiArchetype);
  const ipeGeo = cacheTreeArchetype('ipe', buildIpeArchetype);
  const palmGeo = cacheTreeArchetype('palm', buildPalmeiraArchetype);
  const shrubGeoA = getGeo('veg:shrub-geo-a', () => buildShrubGeometry(711, 1.0));
  const shrubGeoB = getGeo('veg:shrub-geo-b', () => buildShrubGeometry(819, 0.78));
  const grassTuftGeo = getGeo('veg:grass-tuft-geo-v3', () => buildStylizedGrassTuftGeometry());
  const grassTuftMat = getMat(mobileLite ? 'veg:grass-tuft-mat-lite' : 'veg:grass-tuft-mat-v3', () =>
    mobileLite
      ? new THREE.MeshLambertMaterial({
          vertexColors: true,
          side: THREE.DoubleSide,
        })
      : createGrassTuftMaterial(sharedWindUniform, sharedSunUniform)
  );

  const disposeIfStandalone = () => {
    if (tracker) return; // Owned by ResourceTracker shared VRAM cache
    foliageGreenTex.dispose();
    if (foliageBlossomTex !== foliageGreenTex) foliageBlossomTex.dispose();
    barkTex.map?.dispose();
    barkTex.normalMap?.dispose();
    barkMat.dispose();
    sibiFoliage.material.dispose();
    sibiFoliage.depthMaterial?.dispose();
    oitiFoliage.material.dispose();
    oitiFoliage.depthMaterial?.dispose();
    ipeFoliage.material.dispose();
    ipeFoliage.depthMaterial?.dispose();
    palmFoliage.material.dispose();
    palmFoliage.depthMaterial?.dispose();
    shrubFoliage.material.dispose();
    shrubFoliage.depthMaterial?.dispose();
    sibiGeo.woodGeo.dispose();
    sibiGeo.canopyGeo.dispose();
    oitiGeo.woodGeo.dispose();
    oitiGeo.canopyGeo.dispose();
    ipeGeo.woodGeo.dispose();
    ipeGeo.canopyGeo.dispose();
    palmGeo.woodGeo.dispose();
    palmGeo.canopyGeo.dispose();
    shrubGeoA.dispose();
    shrubGeoB.dispose();
    grassTuftGeo.dispose();
    grassTuftMat.dispose();
  };

  return {
    sharedWindUniform,
    sharedSunUniform,
    foliageGreenTex,
    foliageBlossomTex,
    barkTex,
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
    grassTuftGeo,
    grassTuftMat,
    disposeIfStandalone,
  };
}

/**
 * Builds instanced Brazilian residential trees at every extracted GLB trunk anchor
 * plus safe, non-blocking complementary shrubs strictly on grass/tree-bed lawns.
 */
export function buildNeighborhoodVegetation(params: {
  anchors: ExtractedTreeAnchor[];
  colliders: WorldColliders;
  surfaceGrid: Uint8Array;
  playerSpawn: { x: number; z: number };
  companionSpawn: { x: number; z: number };
  maxAnisotropy: number;
  castShadows: boolean;
  resourceTracker?: ResourceTracker;
  mobileLite?: boolean;
}): VegetationSystemHandle {
  const {
    anchors,
    colliders,
    surfaceGrid,
    playerSpawn,
    companionSpawn,
    maxAnisotropy,
    castShadows,
    resourceTracker,
    mobileLite = false,
  } = params;

  const group = new THREE.Group();
  group.name = 'brazilian-neighborhood-vegetation';

  const shared = acquireSharedVegetationAssets(
    resourceTracker,
    maxAnisotropy,
    castShadows,
    mobileLite
  );
  const {
    sharedWindUniform,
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
  } = shared;

  const buckets: Record<
    TreeSpeciesId,
    { matrices: THREE.Matrix4[]; trunkColors: THREE.Color[]; leafColors: THREE.Color[] }
  > = {
    sibipiruna: { matrices: [], trunkColors: [], leafColors: [] },
    oiti: { matrices: [], trunkColors: [], leafColors: [] },
    ipe: { matrices: [], trunkColors: [], leafColors: [] },
    palmeira: { matrices: [], trunkColors: [], leafColors: [] },
  };

  const rand = mulberry32(42077);
  const dummy = new THREE.Object3D();
  const grid = colliders.spatialGrid;

  const isAreaClearForWidePalm = (x: number, z: number): boolean => {
    if (!grid) return false;
    const rad = 2.1;
    const gx0 = Math.max(0, Math.floor((x - rad - grid.minX) / grid.cellSize));
    const gx1 = Math.min(grid.cols - 1, Math.floor((x + rad - grid.minX) / grid.cellSize));
    const gz0 = Math.max(0, Math.floor((z - rad - grid.minZ) / grid.cellSize));
    const gz1 = Math.min(grid.rows - 1, Math.floor((z + rad - grid.minZ) / grid.cellSize));
    for (let gz = gz0; gz <= gz1; gz++) {
      const cz = grid.minZ + (gz + 0.5) * grid.cellSize;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = grid.minX + (gx + 0.5) * grid.cellSize;
        // Ignore the tree's own trunk & lower branches; check surrounding ring for houses/tall walls
        if (Math.hypot(cx - x, cz - z) < 0.75) continue;
        if (grid.maxHeight[gz * grid.cols + gx] > 4.6) return false;
      }
    }
    return true;
  };

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const rPick = rand();

    let species: TreeSpeciesId;
    if (a.isStreet) {
      species = rPick < 0.64 ? 'sibipiruna' : 'oiti';
    } else {
      if (rPick < 0.16 && isAreaClearForWidePalm(a.x, a.z)) {
        species = 'palmeira';
      } else if (rPick < 0.38) {
        species = 'ipe';
      } else if (rPick < 0.69) {
        species = 'oiti';
      } else {
        species = 'sibipiruna';
      }
    }

    const groundY = colliders.groundHeightAt(a.x, a.z);
    const baseY = Math.min(a.minY, groundY);
    const originalH = Math.max(2.6, a.maxY - a.minY);
    const targetScale =
      species === 'palmeira'
        ? THREE.MathUtils.clamp((originalH / 3.4) * (0.94 + rand() * 0.22), 0.88, 1.24)
        : THREE.MathUtils.clamp((originalH / 3.45) * (0.9 + rand() * 0.24), 0.84, 1.22);

    dummy.position.set(a.x, baseY, a.z);
    dummy.rotation.set((rand() - 0.5) * 0.04, rand() * Math.PI * 2, (rand() - 0.5) * 0.04);
    dummy.scale.set(
      targetScale * (0.92 + rand() * 0.16),
      targetScale,
      targetScale * (0.92 + rand() * 0.16)
    );
    dummy.updateMatrix();

    const barkTint = new THREE.Color().setHSL(
      0.075 + (rand() - 0.5) * 0.025,
      0.16 + rand() * 0.12,
      0.86 + rand() * 0.24
    );

    const leafTint =
      species === 'ipe'
        ? new THREE.Color().setHSL(0.24 + (rand() - 0.5) * 0.03, 0.28, 0.94 + rand() * 0.12)
        : species === 'oiti'
          ? new THREE.Color().setHSL(0.27 + (rand() - 0.5) * 0.04, 0.32, 0.82 + rand() * 0.2)
          : species === 'palmeira'
            ? new THREE.Color().setHSL(0.24 + (rand() - 0.5) * 0.03, 0.3, 0.92 + rand() * 0.14)
            : new THREE.Color().setHSL(0.25 + (rand() - 0.5) * 0.045, 0.28, 0.88 + rand() * 0.2);

    buckets[species].matrices.push(dummy.matrix.clone());
    buckets[species].trunkColors.push(barkTint);
    buckets[species].leafColors.push(leafTint);
  }

  const disposables: Array<() => void> = [() => shared.disposeIfStandalone()];

  const attachSpecies = (
    id: TreeSpeciesId,
    geo: { woodGeo: THREE.BufferGeometry; canopyGeo: THREE.BufferGeometry },
    folMat: { material: THREE.Material; depthMaterial: THREE.MeshDepthMaterial | null }
  ) => {
    const b = buckets[id];
    if (b.matrices.length === 0) return;
    const woodInst = createInstancedLayer(
      geo.woodGeo,
      barkMat,
      b.matrices,
      b.trunkColors,
      castShadows,
      !mobileLite
    );
    const leafInst = createInstancedLayer(
      geo.canopyGeo,
      folMat.material,
      b.matrices,
      b.leafColors,
      castShadows,
      !mobileLite,
      castShadows && folMat.depthMaterial ? folMat.depthMaterial : undefined
    );
    woodInst.name = `trees-wood-${id}`;
    leafInst.name = `trees-canopy-${id}`;
    group.add(woodInst, leafInst);
    disposables.push(() => {
      woodInst.dispose();
      leafInst.dispose();
    });
  };

  attachSpecies('sibipiruna', sibiGeo, sibiFoliage);
  attachSpecies('oiti', oitiGeo, oitiFoliage);
  attachSpecies('ipe', ipeGeo, ipeFoliage);
  attachSpecies('palmeira', palmGeo, palmFoliage);

  // Place complementary ornamental shrubs strictly on Grass/Tree-bed cells away from roads/sidewalks (skipped on mobileLite)
  const shrubMatsA: THREE.Matrix4[] = [];
  const shrubColsA: THREE.Color[] = [];
  const shrubMatsB: THREE.Matrix4[] = [];
  const shrubColsB: THREE.Color[] = [];

  if (!mobileLite && grid && surfaceGrid.length === grid.cols * grid.rows) {
    const placedShrubs: Array<{ x: number; z: number }> = [];
    const maxShrubs = 165;

    const isSafeGrassPatch = (wx: number, wz: number): boolean => {
      if (Math.hypot(wx - playerSpawn.x, wz - playerSpawn.z) < 4.5) return false;
      if (Math.hypot(wx - companionSpawn.x, wz - companionSpawn.z) < 4.5) return false;

      const gxC = Math.floor((wx - grid.minX) / grid.cellSize);
      const gzC = Math.floor((wz - grid.minZ) / grid.cellSize);
      if (gxC < 2 || gxC >= grid.cols - 2 || gzC < 2 || gzC >= grid.rows - 2) return false;
      const centerIdx = gzC * grid.cols + gxC;
      if (surfaceGrid[centerIdx] !== 5 || grid.blocked[centerIdx]) return false;

      // Require clear 1.5m x 1.5m grass/soil patch so sidewalks, roads, and walls stay 100% unobstructed
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = (gzC + dz) * grid.cols + (gxC + dx);
          const surf = surfaceGrid[nIdx];
          if (surf === 1 || surf === 4 || surf === 6 || surf === 7) return false;
          if (grid.blocked[nIdx] || grid.maxHeight[nIdx] > 0.65) return false;
        }
      }

      for (let k = 0; k < placedShrubs.length; k++) {
        const dx = placedShrubs[k].x - wx;
        const dz = placedShrubs[k].z - wz;
        if (dx * dx + dz * dz < 2.2 * 2.2) return false;
      }
      return true;
    };

    // Accent shrubs tucked on residential grass near plot trees
    for (let i = 0; i < anchors.length && placedShrubs.length < maxShrubs; i++) {
      const a = anchors[i];
      if (a.isStreet) continue;
      const tries = 6;
      for (let t = 0; t < tries && placedShrubs.length < maxShrubs; t++) {
        const ang = rand() * Math.PI * 2;
        const dist = 1.25 + rand() * 1.65;
        const sx = a.x + Math.cos(ang) * dist;
        const sz = a.z + Math.sin(ang) * dist;
        if (!isSafeGrassPatch(sx, sz)) continue;

        placedShrubs.push({ x: sx, z: sz });
        const sy = colliders.groundHeightAt(sx, sz) - 0.02;
        const sc = 0.72 + rand() * 0.48;
        dummy.position.set(sx, sy, sz);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(sc * (0.9 + rand() * 0.25), sc, sc * (0.9 + rand() * 0.25));
        dummy.updateMatrix();

        const col = new THREE.Color().setHSL(
          0.25 + (rand() - 0.5) * 0.05,
          0.32 + rand() * 0.1,
          0.84 + rand() * 0.2
        );
        if (rand() < 0.55) {
          shrubMatsA.push(dummy.matrix.clone());
          shrubColsA.push(col);
        } else {
          shrubMatsB.push(dummy.matrix.clone());
          shrubColsB.push(col);
        }
      }
    }
  }

  if (shrubMatsA.length > 0) {
    const instA = createInstancedLayer(
      shrubGeoA,
      shrubFoliage.material,
      shrubMatsA,
      shrubColsA,
      false,
      true
    );
    instA.name = 'shrubs-ornamental-a';
    group.add(instA);
    disposables.push(() => instA.dispose());
  }
  if (shrubMatsB.length > 0) {
    const instB = createInstancedLayer(
      shrubGeoB,
      shrubFoliage.material,
      shrubMatsB,
      shrubColsB,
      false,
      true
    );
    instB.name = 'shrubs-ornamental-b';
    group.add(instB);
    disposables.push(() => instB.dispose());
  }

  return {
    group,
    treeCount: anchors.length,
    shrubCount: shrubMatsA.length + shrubMatsB.length,
    update: (elapsedTime: number) => {
      sharedWindUniform.value = elapsedTime;
    },
    dispose: () => {
      disposables.forEach((fn) => fn());
    },
  };
}
