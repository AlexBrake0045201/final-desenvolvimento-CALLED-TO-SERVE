import * as THREE from 'three';
import { ArchitecturalTexturePack, createArchitecturalTextures } from '../architecturalTextures';
import { ResourceTracker } from '../core/ResourceTracker';

export interface SurfacePbrMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
}

export interface UniformPbrPack {
  cottonBump: THREE.CanvasTexture;
  twillNormal: THREE.CanvasTexture;
  twillRoughness: THREE.CanvasTexture;
  leatherMap: THREE.CanvasTexture;
  leatherNormal: THREE.CanvasTexture;
  leatherRoughness: THREE.CanvasTexture;
  nylonMap: THREE.CanvasTexture;
  nylonBump: THREE.CanvasTexture;
  nylonRoughness: THREE.CanvasTexture;
  webbingMap: THREE.CanvasTexture;
  tireTreadMap: THREE.CanvasTexture;
}

function hash2d(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function tileableNoise(x: number, y: number, period: number, seed: number): number {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = x0 + 1 >= period ? 0 : x0 + 1;
  const y1 = y0 + 1 >= period ? 0 : y0 + 1;
  const fx = px - x0;
  const fy = py - y0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2d(x0, y0, seed);
  const b = hash2d(x1, y0, seed);
  const c = hash2d(x0, y1, seed);
  const d = hash2d(x1, y1, seed);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}

function tileableFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileableNoise(u * period, v * period, period, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return [canvas, canvas.getContext('2d')!];
}

function makeTextureFromCanvas(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  aniso: number,
  repX = 1,
  repY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repX, repY);
  tex.anisotropy = Math.max(1, aniso);
  tex.needsUpdate = true;
  return tex;
}

function buildNormalCanvas(heightMap: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;

  for (let y = 0; y < size; y++) {
    const ym1 = isPow2 ? (y - 1) & mask : (y - 1 + size) % size;
    const yp1 = isPow2 ? (y + 1) & mask : (y + 1) % size;
    const rowT = ym1 * size;
    const rowM = y * size;
    const rowB = yp1 * size;
    for (let x = 0; x < size; x++) {
      const xm1 = isPow2 ? (x - 1) & mask : (x - 1 + size) % size;
      const xp1 = isPow2 ? (x + 1) & mask : (x + 1) % size;

      const tl = heightMap[rowT + xm1];
      const t = heightMap[rowT + x];
      const tr = heightMap[rowT + xp1];
      const l = heightMap[rowM + xm1];
      const r = heightMap[rowM + xp1];
      const bl = heightMap[rowB + xm1];
      const b = heightMap[rowB + x];
      const br = heightMap[rowB + xp1];

      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;

      const idx = (rowM + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function makeAoTextureFromCanvas(
  canvas: HTMLCanvasElement,
  aniso: number,
  repX = 1,
  repY = 1
): THREE.CanvasTexture {
  const tex = makeTextureFromCanvas(canvas, false, aniso, repX, repY);
  tex.channel = 0;
  return tex;
}

function clampTexSize(size: number): number {
  if (size >= 1024) return 1024;
  return size >= 512 ? 512 : 256;
}

function getOrCreateCached<T extends THREE.Texture>(
  tracker: ResourceTracker | undefined,
  key: string,
  factory: () => T
): T {
  return tracker ? tracker.getOrCreateTexture(key, factory) : factory();
}

/**
 * High-definition procedural PBR asphalt (aggregate stone grit, wheel-track polish, hairline cracks, crevice AO).
 */
export function getAsphaltPbr(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): SurfacePbrMaps {
  const size = clampTexSize(texSize);
  const aniso = Math.max(1, maxAniso || 1);
  const keyPrefix = `pbr:asphalt:${size}`;

  const existingMap = getOrCreateCached(tracker, `${keyPrefix}:map`, () => {
    const [colC, colCtx] = makeCanvas(size);
    const colImg = colCtx.createImageData(size, size);
    const [roughC, roughCtx] = makeCanvas(size);
    const roughImg = roughCtx.createImageData(size, size);
    const [aoC, aoCtx] = makeCanvas(size);
    const aoImg = aoCtx.createImageData(size, size);
    const heightMap = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const macro = tileableFbm(u, v, 4, 3, 101);
        const aggregate = tileableFbm(u, v, 24, 3, 137);
        const fineGrit = tileableNoise(u * 64, v * 64, 64, 163);
        const grit = hash2d(x, y, 173);

        // Longitudinal tire-track wear lanes, weathered repair patches & branching hairline cracks
        const tireTrack = Math.pow(Math.sin(u * Math.PI * 2.0 + macro * 0.65) * 0.5 + 0.5, 2.2);
        const patchNoise = tileableFbm(u * 1.5, v * 1.5, 3, 2, 181);
        const repairPatch = patchNoise > 0.67 ? THREE.MathUtils.smoothstep(patchNoise, 0.67, 0.74) : 0.0;
        const crackNoise = Math.abs(tileableFbm(u * 2.0, v, 6, 3, 199) - 0.5);
        const crackNoiseB = Math.abs(tileableFbm(u, v * 2.0, 8, 2, 211) - 0.5);
        const crackA = crackNoise < 0.014 ? 1.0 - crackNoise / 0.014 : 0.0;
        const crackB = crackNoiseB < 0.009 ? (1.0 - crackNoiseB / 0.009) * 0.68 : 0.0;
        const crack = Math.max(crackA, crackB);

        const h = aggregate * 0.46 + fineGrit * 0.24 + grit * 0.28 + repairPatch * 0.08 - crack * 0.58;
        heightMap[y * size + x] = h;

        const speck = grit > 0.87 ? 12 : grit < 0.11 ? -12 : 0;
        const dust = (macro - 0.5) * 18 - tireTrack * 16 - repairPatch * 18;
        const base = 174 + dust + (aggregate - 0.5) * 26 + (fineGrit - 0.5) * 14 + speck - crack * 48;
        const idx = (y * size + x) * 4;
        colImg.data[idx] = THREE.MathUtils.clamp(Math.round(base), 56, 224);
        colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(base - 1), 56, 222);
        colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(base - 3), 54, 220);
        colImg.data[idx + 3] = 255;

        const rough = THREE.MathUtils.clamp(
          Math.round(226 - tireTrack * 32 - repairPatch * 14 + (1 - aggregate) * 18 + crack * 26),
          154,
          248
        );
        roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = rough;
        roughImg.data[idx + 3] = 255;

        const aoVal = THREE.MathUtils.clamp(
          Math.round(238 - crack * 110 - (1 - aggregate) * 26 - (grit < 0.15 ? 16 : 0)),
          95,
          255
        );
        aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = aoVal;
        aoImg.data[idx + 3] = 255;
      }
    }

    colCtx.putImageData(colImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    aoCtx.putImageData(aoImg, 0, 0);
    const normalCanvas = buildNormalCanvas(heightMap, size, 2.6);

    const map = makeTextureFromCanvas(colC, true, aniso);
    const normalMap = makeTextureFromCanvas(normalCanvas, false, aniso);
    const roughnessMap = makeTextureFromCanvas(roughC, false, aniso);
    const aoMap = makeAoTextureFromCanvas(aoC, aniso);

    if (tracker) {
      tracker.getOrCreateTexture(`${keyPrefix}:normal`, () => normalMap);
      tracker.getOrCreateTexture(`${keyPrefix}:roughness`, () => roughnessMap);
      tracker.getOrCreateTexture(`${keyPrefix}:ao`, () => aoMap);
    } else {
      map.userData._siblingNormal = normalMap;
      map.userData._siblingRoughness = roughnessMap;
      map.userData._siblingAo = aoMap;
    }
    return map;
  });

  const normalMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:normal`,
    () => (existingMap.userData._siblingNormal as THREE.CanvasTexture) ?? existingMap
  );
  const roughnessMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:roughness`,
    () => (existingMap.userData._siblingRoughness as THREE.CanvasTexture) ?? existingMap
  );
  const aoMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:ao`,
    () => (existingMap.userData._siblingAo as THREE.CanvasTexture) ?? existingMap
  );

  return { map: existingMap, normalMap, roughnessMap, aoMap };
}

/**
 * High-definition concrete sidewalk slabs (recessed grout joints, weathered cracks, slab tone shift, AO).
 */
export function getSidewalkPbr(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): SurfacePbrMaps {
  const size = clampTexSize(texSize);
  const aniso = Math.max(1, maxAniso || 1);
  const keyPrefix = `pbr:sidewalk:${size}`;

  const map = getOrCreateCached(tracker, `${keyPrefix}:map`, () => {
    const [colC, colCtx] = makeCanvas(size);
    const colImg = colCtx.createImageData(size, size);
    const [roughC, roughCtx] = makeCanvas(size);
    const roughImg = roughCtx.createImageData(size, size);
    const [aoC, aoCtx] = makeCanvas(size);
    const aoImg = aoCtx.createImageData(size, size);
    const heightMap = new Float32Array(size * size);

    const gridN = 4;
    const cellPx = size / gridN;
    const jointPx = size >= 1024 ? 5.6 : size >= 512 ? 3.2 : 1.8;

    for (let y = 0; y < size; y++) {
      const rowF = y / cellPx;
      const rowIdx = Math.floor(rowF) % gridN;
      const rowFrac = rowF - Math.floor(rowF);
      const v = y / size;

      for (let x = 0; x < size; x++) {
        const colF = x / cellPx;
        const colIdx = Math.floor(colF) % gridN;
        const colFrac = colF - Math.floor(colF);
        const u = x / size;

        const minEdge = Math.min(
          Math.min(rowFrac, 1 - rowFrac) * cellPx,
          Math.min(colFrac, 1 - colFrac) * cellPx
        );
        const isGrout = minEdge < jointPx;
        const bevel = THREE.MathUtils.clamp((minEdge - jointPx * 0.7) / (jointPx * 1.8), 0, 1);

        const slabTone = hash2d(colIdx, rowIdx, 251);
        const grain = tileableFbm(u, v, 14, 3, 277);
        const mossEdge = tileableFbm(u, v, 8, 2, 283);
        const grit = hash2d(x, y, 293);
        const crackN = Math.abs(tileableFbm(u, v, 6, 3, 313) - 0.5);
        const isHairline = crackN < 0.01 && slabTone > 0.44;
        const crackStrength = isHairline ? 1.0 - crackN / 0.01 : 0.0;

        const h = isGrout
          ? 0.12 + grit * 0.06
          : 0.48 + bevel * 0.34 + grain * 0.14 + grit * 0.04 - crackStrength * 0.28;
        heightMap[y * size + x] = h;

        const idx = (y * size + x) * 4;
        if (isGrout) {
          const mossFactor = mossEdge > 0.52 ? (mossEdge - 0.52) * 2.1 : 0;
          const g = 112 + Math.round((grit - 0.5) * 16 - mossEdge * 14);
          colImg.data[idx] = THREE.MathUtils.clamp(Math.round(g - mossFactor * 26), 60, 145);
          colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(g + mossFactor * 8), 64, 148);
          colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(g - 8 - mossFactor * 22), 52, 138);
          roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = 244;
          const aoG = THREE.MathUtils.clamp(Math.round(104 + (grit - 0.5) * 16), 78, 134);
          aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = aoG;
        } else {
          const cornerDirt = (1.0 - bevel) * THREE.MathUtils.clamp((mossEdge - 0.42) * 2.2, 0, 1);
          const shade =
            208 +
            (slabTone - 0.5) * 18 +
            (grain - 0.5) * 22 +
            (grit - 0.5) * 9 -
            crackStrength * 34 -
            cornerDirt * 24;
          colImg.data[idx] = THREE.MathUtils.clamp(Math.round(shade - cornerDirt * 10), 118, 234);
          colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(shade - 2), 118, 231);
          colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(shade - 7 - cornerDirt * 12), 110, 226);

          const rough = THREE.MathUtils.clamp(
            Math.round(218 + (1 - grain) * 20 + (slabTone - 0.5) * 14 + crackStrength * 16),
            188,
            246
          );
          roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = rough;

          const aoS = THREE.MathUtils.clamp(
            Math.round(205 + bevel * 42 - crackStrength * 75 - (1 - grain) * 18),
            110,
            255
          );
          aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = aoS;
        }
        colImg.data[idx + 3] = 255;
        roughImg.data[idx + 3] = 255;
        aoImg.data[idx + 3] = 255;
      }
    }

    colCtx.putImageData(colImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    aoCtx.putImageData(aoImg, 0, 0);
    const normalCanvas = buildNormalCanvas(heightMap, size, 2.35);

    const colorTex = makeTextureFromCanvas(colC, true, aniso);
    const normalTex = makeTextureFromCanvas(normalCanvas, false, aniso);
    const roughTex = makeTextureFromCanvas(roughC, false, aniso);
    const aoTex = makeAoTextureFromCanvas(aoC, aniso);

    if (tracker) {
      tracker.getOrCreateTexture(`${keyPrefix}:normal`, () => normalTex);
      tracker.getOrCreateTexture(`${keyPrefix}:roughness`, () => roughTex);
      tracker.getOrCreateTexture(`${keyPrefix}:ao`, () => aoTex);
    } else {
      colorTex.userData._siblingNormal = normalTex;
      colorTex.userData._siblingRoughness = roughTex;
      colorTex.userData._siblingAo = aoTex;
    }
    return colorTex;
  });

  const normalMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:normal`,
    () => (map.userData._siblingNormal as THREE.CanvasTexture) ?? map
  );
  const roughnessMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:roughness`,
    () => (map.userData._siblingRoughness as THREE.CanvasTexture) ?? map
  );
  const aoMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:ao`,
    () => (map.userData._siblingAo as THREE.CanvasTexture) ?? map
  );

  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Speckled granite kerb / stone curb texture set with recessed joint AO.
 */
export function getGraniteKerbPbr(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): SurfacePbrMaps {
  const size = clampTexSize(texSize);
  const aniso = Math.max(1, maxAniso || 1);
  const keyPrefix = `pbr:kerb:${size}`;

  const map = getOrCreateCached(tracker, `${keyPrefix}:map`, () => {
    const [colC, colCtx] = makeCanvas(size);
    const colImg = colCtx.createImageData(size, size);
    const [roughC, roughCtx] = makeCanvas(size);
    const roughImg = roughCtx.createImageData(size, size);
    const [aoC, aoCtx] = makeCanvas(size);
    const aoImg = aoCtx.createImageData(size, size);
    const heightMap = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n1 = tileableFbm(u, v, 10, 3, 401);
        const fleck = hash2d(x, y, 419);
        const darkSpeck = fleck < 0.14 ? -28 : fleck > 0.89 ? 16 : 0;
        const jointLine = Math.abs(v - 0.5) < 0.015 ? 1 : 0;
        heightMap[y * size + x] = n1 * 0.6 + fleck * 0.4 - jointLine * 0.35;

        const base = 198 + (n1 - 0.5) * 20 + darkSpeck - jointLine * 34;
        const idx = (y * size + x) * 4;
        colImg.data[idx] = THREE.MathUtils.clamp(Math.round(base), 90, 236);
        colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(base - 2), 88, 234);
        colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(base - 4), 86, 232);
        colImg.data[idx + 3] = 255;

        const rough = THREE.MathUtils.clamp(Math.round(212 + (1 - n1) * 24), 182, 244);
        roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = rough;
        roughImg.data[idx + 3] = 255;

        const ao = THREE.MathUtils.clamp(Math.round(236 - jointLine * 90 - (1 - n1) * 24), 100, 255);
        aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = ao;
        aoImg.data[idx + 3] = 255;
      }
    }

    colCtx.putImageData(colImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    aoCtx.putImageData(aoImg, 0, 0);
    const normalCanvas = buildNormalCanvas(heightMap, size, 2.05);

    const colorTex = makeTextureFromCanvas(colC, true, aniso);
    const normalTex = makeTextureFromCanvas(normalCanvas, false, aniso);
    const roughTex = makeTextureFromCanvas(roughC, false, aniso);
    const aoTex = makeAoTextureFromCanvas(aoC, aniso);

    if (tracker) {
      tracker.getOrCreateTexture(`${keyPrefix}:normal`, () => normalTex);
      tracker.getOrCreateTexture(`${keyPrefix}:roughness`, () => roughTex);
      tracker.getOrCreateTexture(`${keyPrefix}:ao`, () => aoTex);
    } else {
      colorTex.userData._siblingNormal = normalTex;
      colorTex.userData._siblingRoughness = roughTex;
      colorTex.userData._siblingAo = aoTex;
    }
    return colorTex;
  });

  const normalMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:normal`,
    () => (map.userData._siblingNormal as THREE.CanvasTexture) ?? map
  );
  const roughnessMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:roughness`,
    () => (map.userData._siblingRoughness as THREE.CanvasTexture) ?? map
  );
  const aoMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:ao`,
    () => (map.userData._siblingAo as THREE.CanvasTexture) ?? map
  );
  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Exposed masonry brick PBR with recessed mortar AO for neighborhood buildings.
 */
export function getBrickPbr(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): SurfacePbrMaps {
  const size = clampTexSize(texSize);
  const aniso = Math.max(1, maxAniso || 1);
  const keyPrefix = `pbr:brick:${size}`;

  const map = getOrCreateCached(tracker, `${keyPrefix}:map`, () => {
    const [colC, colCtx] = makeCanvas(size);
    const colImg = colCtx.createImageData(size, size);
    const [roughC, roughCtx] = makeCanvas(size);
    const roughImg = roughCtx.createImageData(size, size);
    const [aoC, aoCtx] = makeCanvas(size);
    const aoImg = aoCtx.createImageData(size, size);
    const heightMap = new Float32Array(size * size);

    const rows = 8;
    const cols = 4;
    const rowH = size / rows;
    const colW = size / cols;
    const mortarPx = size >= 1024 ? 5.2 : size >= 512 ? 3.0 : 1.7;

    for (let y = 0; y < size; y++) {
      const rF = y / rowH;
      const rIdx = Math.floor(rF) % rows;
      const rFrac = rF - Math.floor(rF);
      const stagger = (rIdx % 2) * (colW * 0.5);
      const v = y / size;

      for (let x = 0; x < size; x++) {
        const sx = (x + stagger) % size;
        const cF = sx / colW;
        const cIdx = Math.floor(cF) % cols;
        const cFrac = cF - Math.floor(cF);
        const u = x / size;

        const edge = Math.min(
          Math.min(rFrac, 1 - rFrac) * rowH,
          Math.min(cFrac, 1 - cFrac) * colW
        );
        const mortar = edge < mortarPx;
        const edgeBevel = THREE.MathUtils.clamp((edge - mortarPx * 0.8) / (mortarPx * 1.6), 0, 1);
        const brickVar = hash2d(cIdx, rIdx, 509);
        const clayGrain = tileableFbm(u, v, 16, 3, 523);
        const pit = hash2d(x, y, 541) < 0.08 ? 0.14 : 0.0;

        heightMap[y * size + x] = mortar
          ? 0.14
          : 0.52 + edgeBevel * 0.18 + clayGrain * 0.25 + brickVar * 0.05 - pit;

        const idx = (y * size + x) * 4;
        if (mortar) {
          colImg.data[idx] = 166;
          colImg.data[idx + 1] = 160;
          colImg.data[idx + 2] = 150;
          roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = 242;
          aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = 120;
        } else {
          const val = 204 + (brickVar - 0.5) * 36 + (clayGrain - 0.5) * 22 - pit * 95;
          colImg.data[idx] = THREE.MathUtils.clamp(Math.round(val + 6), 115, 240);
          colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(val), 110, 236);
          colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(val - 5), 104, 230);
          const r = THREE.MathUtils.clamp(Math.round(218 + (1 - clayGrain) * 22), 192, 245);
          roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = r;
          const aoB = THREE.MathUtils.clamp(Math.round(188 + edgeBevel * 56 - pit * 120), 115, 255);
          aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = aoB;
        }
        colImg.data[idx + 3] = 255;
        roughImg.data[idx + 3] = 255;
        aoImg.data[idx + 3] = 255;
      }
    }

    colCtx.putImageData(colImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    aoCtx.putImageData(aoImg, 0, 0);
    const normalCanvas = buildNormalCanvas(heightMap, size, 2.5);

    const colorTex = makeTextureFromCanvas(colC, true, aniso);
    const normalTex = makeTextureFromCanvas(normalCanvas, false, aniso);
    const roughTex = makeTextureFromCanvas(roughC, false, aniso);
    const aoTex = makeAoTextureFromCanvas(aoC, aniso);

    if (tracker) {
      tracker.getOrCreateTexture(`${keyPrefix}:normal`, () => normalTex);
      tracker.getOrCreateTexture(`${keyPrefix}:roughness`, () => roughTex);
      tracker.getOrCreateTexture(`${keyPrefix}:ao`, () => aoTex);
    } else {
      colorTex.userData._siblingNormal = normalTex;
      colorTex.userData._siblingRoughness = roughTex;
      colorTex.userData._siblingAo = aoTex;
    }
    return colorTex;
  });

  const normalMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:normal`,
    () => (map.userData._siblingNormal as THREE.CanvasTexture) ?? map
  );
  const roughnessMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:roughness`,
    () => (map.userData._siblingRoughness as THREE.CanvasTexture) ?? map
  );
  const aoMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:ao`,
    () => (map.userData._siblingAo as THREE.CanvasTexture) ?? map
  );
  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Damp organic soil, loam, pebbles, and mud moisture PBR for tree pits, planters, and sculpted earth.
 */
export function getSoilPbr(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): SurfacePbrMaps {
  const size = clampTexSize(texSize);
  const aniso = Math.max(1, maxAniso || 1);
  const keyPrefix = `pbr:soil:${size}`;

  const map = getOrCreateCached(tracker, `${keyPrefix}:map`, () => {
    const [colC, colCtx] = makeCanvas(size);
    const colImg = colCtx.createImageData(size, size);
    const [roughC, roughCtx] = makeCanvas(size);
    const roughImg = roughCtx.createImageData(size, size);
    const [aoC, aoCtx] = makeCanvas(size);
    const aoImg = aoCtx.createImageData(size, size);
    const heightMap = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const clod = tileableFbm(u, v, 8, 3, 613);
        const moisture = tileableFbm(u, v, 3, 2, 631);
        const pebble = tileableNoise(u * 28, v * 28, 28, 647);
        const grit = hash2d(x, y, 661);

        const isPebble = pebble > 0.81 ? (pebble - 0.81) * 5.2 : 0;
        const dampPatch = moisture < 0.43 ? (0.43 - moisture) * 2.1 : 0;
        const h = clod * 0.56 + grit * 0.22 + isPebble * 0.42 - dampPatch * 0.22;
        heightMap[y * size + x] = h;

        const idx = (y * size + x) * 4;
        const baseR = 92 + (clod - 0.5) * 32 + isPebble * 38 - dampPatch * 28 + (grit - 0.5) * 14;
        const baseG = 68 + (clod - 0.5) * 24 + isPebble * 34 - dampPatch * 24 + (grit - 0.5) * 10;
        const baseB = 47 + (clod - 0.5) * 16 + isPebble * 30 - dampPatch * 18 + (grit - 0.5) * 8;

        colImg.data[idx] = THREE.MathUtils.clamp(Math.round(baseR), 34, 152);
        colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(baseG), 26, 128);
        colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(baseB), 18, 106);
        colImg.data[idx + 3] = 255;

        // Damp earth is smoother (~0.58), dry dusty clods rougher (~0.95)
        const rough = THREE.MathUtils.clamp(
          Math.round(238 - dampPatch * 92 + (1 - clod) * 14 - isPebble * 24),
          140,
          250
        );
        roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = rough;
        roughImg.data[idx + 3] = 255;

        const ao = THREE.MathUtils.clamp(Math.round(170 + clod * 78 - (1 - pebble) * 18), 95, 255);
        aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = ao;
        aoImg.data[idx + 3] = 255;
      }
    }

    colCtx.putImageData(colImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    aoCtx.putImageData(aoImg, 0, 0);
    const normalCanvas = buildNormalCanvas(heightMap, size, 2.75);

    const colorTex = makeTextureFromCanvas(colC, true, aniso);
    const normalTex = makeTextureFromCanvas(normalCanvas, false, aniso);
    const roughTex = makeTextureFromCanvas(roughC, false, aniso);
    const aoTex = makeAoTextureFromCanvas(aoC, aniso);

    if (tracker) {
      tracker.getOrCreateTexture(`${keyPrefix}:normal`, () => normalTex);
      tracker.getOrCreateTexture(`${keyPrefix}:roughness`, () => roughTex);
      tracker.getOrCreateTexture(`${keyPrefix}:ao`, () => aoTex);
    } else {
      colorTex.userData._siblingNormal = normalTex;
      colorTex.userData._siblingRoughness = roughTex;
      colorTex.userData._siblingAo = aoTex;
    }
    return colorTex;
  });

  const normalMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:normal`,
    () => (map.userData._siblingNormal as THREE.CanvasTexture) ?? map
  );
  const roughnessMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:roughness`,
    () => (map.userData._siblingRoughness as THREE.CanvasTexture) ?? map
  );
  const aoMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:ao`,
    () => (map.userData._siblingAo as THREE.CanvasTexture) ?? map
  );
  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Weathered ceramic barrel roof tiles with lap course shadows, kiln firing variation, and AO.
 */
export function getRoofTilePbr(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): SurfacePbrMaps {
  const size = clampTexSize(texSize);
  const aniso = Math.max(1, maxAniso || 1);
  const keyPrefix = `pbr:rooftile:${size}`;

  const map = getOrCreateCached(tracker, `${keyPrefix}:map`, () => {
    const [colC, colCtx] = makeCanvas(size);
    const colImg = colCtx.createImageData(size, size);
    const [roughC, roughCtx] = makeCanvas(size);
    const roughImg = roughCtx.createImageData(size, size);
    const [aoC, aoCtx] = makeCanvas(size);
    const aoImg = aoCtx.createImageData(size, size);
    const heightMap = new Float32Array(size * size);

    const courses = 8;
    const cols = 10;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      const cF = v * courses;
      const cIdx = Math.floor(cF) % courses;
      const cFrac = cF - Math.floor(cF);
      const lapLip = cFrac < 0.14 ? 1.0 - cFrac / 0.14 : 0.0;

      for (let x = 0; x < size; x++) {
        const u = x / size;
        const colF = u * cols;
        const colIdx = Math.floor(colF) % cols;
        const colFrac = colF - Math.floor(colF);

        // Barrel tile arch across each column
        const arch = Math.sin(colFrac * Math.PI);
        const valleyShadow = Math.pow(1 - arch, 1.8);
        const kilnVar = hash2d(colIdx, cIdx, 709);
        const grain = tileableFbm(u, v, 14, 3, 727);
        const soot = tileableFbm(u, v, 5, 2, 743);

        const h = arch * 0.58 + cFrac * 0.24 + grain * 0.12 - lapLip * 0.35;
        heightMap[y * size + x] = h;

        const idx = (y * size + x) * 4;
        const mossHint = soot > 0.72 && valleyShadow > 0.42 ? (soot - 0.72) * 2.2 : 0;
        const baseR = 176 + (kilnVar - 0.5) * 34 + (grain - 0.5) * 18 - lapLip * 36 - valleyShadow * 28 - mossHint * 45;
        const baseG = 94 + (kilnVar - 0.5) * 22 + (grain - 0.5) * 14 - lapLip * 24 - valleyShadow * 18 + mossHint * 14;
        const baseB = 64 + (kilnVar - 0.5) * 16 + (grain - 0.5) * 10 - lapLip * 18 - valleyShadow * 14 - mossHint * 10;

        colImg.data[idx] = THREE.MathUtils.clamp(Math.round(baseR), 65, 224);
        colImg.data[idx + 1] = THREE.MathUtils.clamp(Math.round(baseG), 42, 165);
        colImg.data[idx + 2] = THREE.MathUtils.clamp(Math.round(baseB), 30, 128);
        colImg.data[idx + 3] = 255;

        const rough = THREE.MathUtils.clamp(
          Math.round(196 + (1 - grain) * 28 + lapLip * 24 + mossHint * 30),
          164,
          246
        );
        roughImg.data[idx] = roughImg.data[idx + 1] = roughImg.data[idx + 2] = rough;
        roughImg.data[idx + 3] = 255;

        const ao = THREE.MathUtils.clamp(
          Math.round(244 - lapLip * 112 - valleyShadow * 68 - (1 - grain) * 16),
          88,
          255
        );
        aoImg.data[idx] = aoImg.data[idx + 1] = aoImg.data[idx + 2] = ao;
        aoImg.data[idx + 3] = 255;
      }
    }

    colCtx.putImageData(colImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    aoCtx.putImageData(aoImg, 0, 0);
    const normalCanvas = buildNormalCanvas(heightMap, size, 2.7);

    const colorTex = makeTextureFromCanvas(colC, true, aniso);
    const normalTex = makeTextureFromCanvas(normalCanvas, false, aniso);
    const roughTex = makeTextureFromCanvas(roughC, false, aniso);
    const aoTex = makeAoTextureFromCanvas(aoC, aniso);

    if (tracker) {
      tracker.getOrCreateTexture(`${keyPrefix}:normal`, () => normalTex);
      tracker.getOrCreateTexture(`${keyPrefix}:roughness`, () => roughTex);
      tracker.getOrCreateTexture(`${keyPrefix}:ao`, () => aoTex);
    } else {
      colorTex.userData._siblingNormal = normalTex;
      colorTex.userData._siblingRoughness = roughTex;
      colorTex.userData._siblingAo = aoTex;
    }
    return colorTex;
  });

  const normalMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:normal`,
    () => (map.userData._siblingNormal as THREE.CanvasTexture) ?? map
  );
  const roughnessMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:roughness`,
    () => (map.userData._siblingRoughness as THREE.CanvasTexture) ?? map
  );
  const aoMap = getOrCreateCached(
    tracker,
    `${keyPrefix}:ao`,
    () => (map.userData._siblingAo as THREE.CanvasTexture) ?? map
  );
  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Deduplicates ArchitecturalTexturePack across pilotHouse, neighborhoodHouses, and externalMap
 * inside ResourceTracker so all architectural textures exist only once in VRAM.
 */
export function getSharedArchitecturalTextures(
  tracker: ResourceTracker | undefined,
  maxAniso: number,
  texSize = 512
): ArchitecturalTexturePack {
  const aniso = Math.max(1, Math.min(maxAniso || 1, 8));
  const size = clampTexSize(texSize);
  if (!tracker) {
    return createArchitecturalTextures(aniso, size);
  }

  let built: ArchitecturalTexturePack | null = null;
  const ensureBuilt = (): ArchitecturalTexturePack => {
    if (!built) {
      built = createArchitecturalTextures(aniso, size);
    }
    return built;
  };

  return {
    stuccoMap: tracker.getOrCreateTexture('arch:stuccoMap', () => ensureBuilt().stuccoMap),
    stuccoNormal: tracker.getOrCreateTexture('arch:stuccoNormal', () => ensureBuilt().stuccoNormal),
    stuccoRoughness: tracker.getOrCreateTexture('arch:stuccoRoughness', () => ensureBuilt().stuccoRoughness),
    stoneMap: tracker.getOrCreateTexture('arch:stoneMap', () => ensureBuilt().stoneMap),
    stoneNormal: tracker.getOrCreateTexture('arch:stoneNormal', () => ensureBuilt().stoneNormal),
    woodSlatsMap: tracker.getOrCreateTexture('arch:woodSlatsMap', () => ensureBuilt().woodSlatsMap),
    woodSlatsNormal: tracker.getOrCreateTexture('arch:woodSlatsNormal', () => ensureBuilt().woodSlatsNormal),
    roofTileMap: tracker.getOrCreateTexture('arch:roofTileMap', () => ensureBuilt().roofTileMap),
    roofTileNormal: tracker.getOrCreateTexture('arch:roofTileNormal', () => ensureBuilt().roofTileNormal),
    garageDoorMap: tracker.getOrCreateTexture('arch:garageDoorMap', () => ensureBuilt().garageDoorMap),
    garageDoorNormal: tracker.getOrCreateTexture('arch:garageDoorNormal', () => ensureBuilt().garageDoorNormal),
    porchTileMap: tracker.getOrCreateTexture('arch:porchTileMap', () => ensureBuilt().porchTileMap),
    porchTileNormal: tracker.getOrCreateTexture('arch:porchTileNormal', () => ensureBuilt().porchTileNormal),
    mulchMap: tracker.getOrCreateTexture('arch:mulchMap', () => ensureBuilt().mulchMap),
    mulchNormal: tracker.getOrCreateTexture('arch:mulchNormal', () => ensureBuilt().mulchNormal),
    // ResourceTracker owns all cached textures and releases them cleanly on disposeMatch()
    dispose: () => {},
  };
}

/**
 * Compact cached fabric, pebbled leather, canvas, and tire tread textures shared across
 * Élderes' uniforms, backpacks, shoes, and bicycle components.
 */
export function getSharedUniformPbrPack(
  tracker: ResourceTracker | undefined,
  maxAniso: number
): UniformPbrPack {
  const aniso = Math.max(1, Math.min(maxAniso || 1, 8));

  const cottonBump = getOrCreateCached(tracker, 'uniform:cottonBump', () => {
    const [c, ctx] = makeCanvas(128);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 128; y += 2) {
      for (let x = 0; x < 128; x += 2) {
        const alt = ((x >> 1) ^ (y >> 1)) & 1;
        ctx.fillStyle = alt ? '#969696' : '#6a6a6a';
        ctx.fillRect(x, y, 2, 2);
      }
    }
    return makeTextureFromCanvas(c, false, aniso, 4, 4);
  });

  const twillNormal = getOrCreateCached(tracker, 'uniform:twillNormal', () => {
    const size = 256;
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        h[y * size + x] = ((x + y) % 4 < 2 ? 0.62 : 0.38) + hash2d(x, y, 611) * 0.08;
      }
    }
    return makeTextureFromCanvas(buildNormalCanvas(h, size, 1.3), false, aniso, 4, 4);
  });

  const twillRoughness = getOrCreateCached(tracker, 'uniform:twillRoughness', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const v = (x + y) % 4 < 2 ? 214 : 226;
        img.data[idx] = img.data[idx + 1] = img.data[idx + 2] = v;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return makeTextureFromCanvas(c, false, aniso, 4, 4);
  });

  const leatherMap = getOrCreateCached(tracker, 'uniform:leatherMap', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const n = tileableFbm(x / size, y / size, 18, 2, 701);
        const p = hash2d(x, y, 719);
        const delta = (n - 0.5) * 14 + (p - 0.5) * 10;
        img.data[idx] = THREE.MathUtils.clamp(Math.round(32 + delta), 14, 56);
        img.data[idx + 1] = THREE.MathUtils.clamp(Math.round(25 + delta * 0.8), 10, 46);
        img.data[idx + 2] = THREE.MathUtils.clamp(Math.round(22 + delta * 0.7), 8, 42);
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return makeTextureFromCanvas(c, true, aniso, 2, 2);
  });

  const leatherNormal = getOrCreateCached(tracker, 'uniform:leatherNormal', () => {
    const size = 256;
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        h[y * size + x] = tileableFbm(x / size, y / size, 24, 2, 733) * 0.7 + hash2d(x, y, 743) * 0.3;
      }
    }
    return makeTextureFromCanvas(buildNormalCanvas(h, size, 1.45), false, aniso, 2, 2);
  });

  const leatherRoughness = getOrCreateCached(tracker, 'uniform:leatherRoughness', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const n = tileableFbm(x / size, y / size, 16, 2, 757);
        const r = THREE.MathUtils.clamp(Math.round(118 + (n - 0.5) * 28), 96, 148);
        img.data[idx] = img.data[idx + 1] = img.data[idx + 2] = r;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return makeTextureFromCanvas(c, false, aniso, 2, 2);
  });

  const nylonMap = getOrCreateCached(tracker, 'uniform:nylonMap', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    ctx.fillStyle = '#16181c';
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y += 2) {
      for (let x = 0; x < size; x += 2) {
        const weave = ((x >> 1) + (y >> 1)) % 2 === 0 ? 3 : -2;
        const grain = (hash2d(x, y, 809) - 0.5) * 5;
        const v = THREE.MathUtils.clamp(Math.round(23 + weave + grain), 14, 34);
        ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
        ctx.fillRect(x, y, 2, 2);
      }
    }
    return makeTextureFromCanvas(c, true, aniso, 2, 2);
  });

  const nylonBump = getOrCreateCached(tracker, 'uniform:nylonBump', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    for (let y = 0; y < size; y += 2) {
      for (let x = 0; x < size; x += 2) {
        const warp = (x >> 1) % 2 === 0;
        const weft = (y >> 1) % 2 === 0;
        const b = warp !== weft ? 156 : 102;
        ctx.fillStyle = `rgb(${b},${b},${b})`;
        ctx.fillRect(x, y, 2, 2);
      }
    }
    return makeTextureFromCanvas(c, false, aniso, 4, 4);
  });

  const nylonRoughness = getOrCreateCached(tracker, 'uniform:nylonRoughness', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    for (let y = 0; y < size; y += 2) {
      for (let x = 0; x < size; x += 2) {
        const warp = (x >> 1) % 2 === 0;
        const weft = (y >> 1) % 2 === 0;
        const r = warp !== weft ? 226 : 242;
        ctx.fillStyle = `rgb(${r},${r},${r})`;
        ctx.fillRect(x, y, 2, 2);
      }
    }
    return makeTextureFromCanvas(c, false, aniso, 4, 4);
  });

  const webbingMap = getOrCreateCached(tracker, 'uniform:webbingMap', () => {
    const [c, ctx] = makeCanvas(128);
    ctx.fillStyle = '#14161a';
    ctx.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 128; y += 3) {
      ctx.fillStyle = y % 6 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, y, 128, 1.5);
    }
    ctx.fillStyle = '#252930';
    ctx.fillRect(4, 0, 3, 128);
    ctx.fillRect(121, 0, 3, 128);
    return makeTextureFromCanvas(c, true, aniso, 1, 14);
  });

  const tireTreadMap = getOrCreateCached(tracker, 'uniform:tireTreadMap', () => {
    const size = 256;
    const [c, ctx] = makeCanvas(size);
    ctx.fillStyle = '#1f2226';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#2d3138';
    for (let x = 0; x < size; x += 16) {
      ctx.fillRect(x, 0, 6, size);
    }
    ctx.fillStyle = '#141619';
    for (let y = 0; y < size; y += 16) {
      ctx.fillRect(0, y, size, 4);
    }
    return makeTextureFromCanvas(c, true, aniso, 14, 2);
  });

  return {
    cottonBump,
    twillNormal,
    twillRoughness,
    leatherMap,
    leatherNormal,
    leatherRoughness,
    nylonMap,
    nylonBump,
    nylonRoughness,
    webbingMap,
    tireTreadMap,
  };
}

/**
 * Adds a subtle ground-base dampness/dirt & ambient grounding gradient onto exterior masonry/stucco walls
 * without changing their base color palette or breaking shared materials.
 */
export function applyDirtGradientShader(
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  groundBaseY = 0.36,
  fadeHeight = 0.85,
  tintStrength = 0.24
): void {
  if (material.userData._hasDirtGradient) return;
  material.userData._hasDirtGradient = true;

  const prevCacheKey = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () =>
    `${prevCacheKey ? prevCacheKey() : ''}:dirt_${groundBaseY.toFixed(2)}_${fadeHeight.toFixed(2)}`;

  const prevCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);

    shader.uniforms.uDirtBaseY = { value: groundBaseY };
    shader.uniforms.uDirtHeight = { value: fadeHeight };
    shader.uniforms.uDirtStrength = { value: tintStrength };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vDirtWorldY;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 dirtWp = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  dirtWp = batchingMatrix * dirtWp;
#endif
#ifdef USE_INSTANCING
  dirtWp = instanceMatrix * dirtWp;
#endif
dirtWp = modelMatrix * dirtWp;
vDirtWorldY = dirtWp.y;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uDirtBaseY;
uniform float uDirtHeight;
uniform float uDirtStrength;
varying float vDirtWorldY;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float dirtMask = 1.0 - smoothstep( uDirtBaseY, uDirtBaseY + uDirtHeight, vDirtWorldY );
diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.62, 0.59, 0.54 ), dirtMask * uDirtStrength );`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float dirtRoughMask = 1.0 - smoothstep( uDirtBaseY, uDirtBaseY + uDirtHeight, vDirtWorldY );
roughnessFactor = clamp( roughnessFactor + dirtRoughMask * 0.10 * uDirtStrength, 0.04, 1.0 );`
      );
  };
  material.needsUpdate = true;
}

/**
 * Multiplicative grounded contact shadow ShaderMaterial (`THREE.MultiplyBlending` requires
 * `premultipliedAlpha: true`, outputting `vec4(mix(vec3(1.0), tint, alpha), 1.0)` so asphalt
 * and sidewalk grain remain completely visible inside the shadow without gray square borders).
 */
export function createContactShadowMaterial(
  opacity = 0.54,
  tintHex = 0x1e2430
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: opacity },
      uTint: { value: new THREE.Color(tintHex) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvPosition = vec4( position, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform vec3 uTint;
      varying vec2 vUv;
      void main() {
        vec2 p = ( vUv - 0.5 ) * 2.0;
        float r2 = dot( p, p );
        float core = exp( -r2 * 3.8 ) * smoothstep( 1.0, 0.18, r2 );
        float strength = clamp( core * uOpacity, 0.0, 0.85 );
        vec3 mulColor = mix( vec3( 1.0 ), uTint, strength );
        gl_FragColor = vec4( mulColor, 1.0 );
      }
    `,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.MultiplyBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    fog: false,
  });
}

export function getCachedContactShadowMaterial(
  tracker: ResourceTracker | undefined,
  key: string,
  opacity = 0.54,
  tintHex = 0x1e2430
): THREE.ShaderMaterial {
  return tracker
    ? tracker.getOrCreateMaterial(key, () => createContactShadowMaterial(opacity, tintHex))
    : createContactShadowMaterial(opacity, tintHex);
}
