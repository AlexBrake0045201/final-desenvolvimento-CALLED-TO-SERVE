import * as THREE from 'three';

export interface ArchitecturalTexturePack {
  stuccoMap: THREE.CanvasTexture;
  stuccoNormal: THREE.CanvasTexture;
  stuccoRoughness: THREE.CanvasTexture;
  stoneMap: THREE.CanvasTexture;
  stoneNormal: THREE.CanvasTexture;
  woodSlatsMap: THREE.CanvasTexture;
  woodSlatsNormal: THREE.CanvasTexture;
  roofTileMap: THREE.CanvasTexture;
  roofTileNormal: THREE.CanvasTexture;
  garageDoorMap: THREE.CanvasTexture;
  garageDoorNormal: THREE.CanvasTexture;
  porchTileMap: THREE.CanvasTexture;
  porchTileNormal: THREE.CanvasTexture;
  mulchMap: THREE.CanvasTexture;
  mulchNormal: THREE.CanvasTexture;
  dispose: () => void;
}

function hash2d(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function tileableNoise(x: number, y: number, period: number, seed: number): number {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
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
    sum += amp * tileableNoise(u * period, v * period, period, seed + o * 19);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

function buildNormalTexture(
  heightMap: Float32Array,
  size: number,
  strength: number,
  aniso: number,
  tracked: THREE.CanvasTexture[]
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heightMap[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = tr + 2 * r + br - (tl + 2 * l + bl);
      const dY = bl + 2 * b + br - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = aniso;
  tex.needsUpdate = true;
  tracked.push(tex);
  return tex;
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  aniso: number,
  tracked: THREE.CanvasTexture[]
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = aniso;
  tex.needsUpdate = true;
  tracked.push(tex);
  return tex;
}

export function createArchitecturalTextures(
  maxAnisotropy: number,
  texSize = 512
): ArchitecturalTexturePack {
  const aniso = Math.min(Math.max(1, maxAnisotropy || 1), 8);
  const hiSize = texSize >= 1024 ? 1024 : texSize >= 512 ? 512 : 256;
  const midSize = texSize >= 512 ? 512 : 256;
  const tracked: THREE.CanvasTexture[] = [];

  // 1. Reboco texturizado quente (#ddd3c4) + normal + roughness (~0.88)
  const stuccoSize = hiSize;
  const stuccoColorCanvas = document.createElement('canvas');
  stuccoColorCanvas.width = stuccoSize;
  stuccoColorCanvas.height = stuccoSize;
  const stuccoColorCtx = stuccoColorCanvas.getContext('2d')!;
  const stuccoColorImg = stuccoColorCtx.createImageData(stuccoSize, stuccoSize);

  const stuccoRoughCanvas = document.createElement('canvas');
  stuccoRoughCanvas.width = stuccoSize;
  stuccoRoughCanvas.height = stuccoSize;
  const stuccoRoughCtx = stuccoRoughCanvas.getContext('2d')!;
  const stuccoRoughImg = stuccoRoughCtx.createImageData(stuccoSize, stuccoSize);

  const stuccoHeight = new Float32Array(stuccoSize * stuccoSize);
  for (let y = 0; y < stuccoSize; y++) {
    const v = y / stuccoSize;
    for (let x = 0; x < stuccoSize; x++) {
      const u = x / stuccoSize;
      const broad = tileableFbm(u, v, 4, 3, 11);
      const trowel = tileableFbm(u * 2.0, v * 2.0, 8, 2, 37);
      const grit = hash2d(x, y, 71);
      const h = broad * 0.45 + trowel * 0.35 + grit * 0.2;
      stuccoHeight[y * stuccoSize + x] = h;

      // Base #ddd3c4 -> (221, 211, 196)
      const delta = (broad - 0.5) * 14 + (trowel - 0.5) * 9 + (grit - 0.5) * 7;
      const idx = (y * stuccoSize + x) * 4;
      stuccoColorImg.data[idx] = Math.max(0, Math.min(255, Math.round(221 + delta)));
      stuccoColorImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(211 + delta * 0.96)));
      stuccoColorImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(196 + delta * 0.9)));
      stuccoColorImg.data[idx + 3] = 255;

      // Matte roughness ~ 0.88 (224/255)
      const roughVal = Math.max(198, Math.min(246, Math.round(224 + (grit - 0.5) * 18 - (trowel - 0.5) * 12)));
      stuccoRoughImg.data[idx] = roughVal;
      stuccoRoughImg.data[idx + 1] = roughVal;
      stuccoRoughImg.data[idx + 2] = roughVal;
      stuccoRoughImg.data[idx + 3] = 255;
    }
  }
  stuccoColorCtx.putImageData(stuccoColorImg, 0, 0);
  stuccoRoughCtx.putImageData(stuccoRoughImg, 0, 0);
  const stuccoMap = finalizeTexture(stuccoColorCanvas, true, aniso, tracked);
  const stuccoRoughness = finalizeTexture(stuccoRoughCanvas, false, aniso, tracked);
  const stuccoNormal = buildNormalTexture(stuccoHeight, stuccoSize, 1.35, aniso, tracked);

  // 2. Pedra natural filetada (warm gray irregular horizontal strips with balanced aspect ratio)
  const stoneSize = midSize;
  const stoneCanvas = document.createElement('canvas');
  stoneCanvas.width = stoneSize;
  stoneCanvas.height = stoneSize;
  const stoneCtx = stoneCanvas.getContext('2d')!;
  const stoneImg = stoneCtx.createImageData(stoneSize, stoneSize);
  const stoneHeight = new Float32Array(stoneSize * stoneSize);

  const rowCount = 8;
  const rowH = stoneSize / rowCount;
  const rowCols: number[] = [];
  const rowOffsets: number[] = [];
  for (let r = 0; r < rowCount; r++) {
    rowCols.push(2 + Math.floor(hash2d(r, 1, 201) * 3));
    rowOffsets.push(hash2d(r, 2, 211) * stoneSize);
  }

  for (let y = 0; y < stoneSize; y++) {
    const rowFloat = y / rowH;
    const rowIdx = Math.floor(rowFloat) % rowCount;
    const rowFrac = rowFloat - Math.floor(rowFloat);
    const cols = rowCols[rowIdx];
    const colW = stoneSize / cols;
    const offX = rowOffsets[rowIdx];

    for (let x = 0; x < stoneSize; x++) {
      const shiftedX = (x + offX) % stoneSize;
      const colFloat = shiftedX / colW;
      const colIdx = Math.floor(colFloat) % cols;
      const colFrac = colFloat - Math.floor(colFloat);

      const u = x / stoneSize;
      const v = y / stoneSize;
      const grain = tileableFbm(u, v, 14, 3, 223);
      const fine = hash2d(x, y, 241);

      const jointY = Math.min(rowFrac, 1 - rowFrac) * rowH;
      const jointX = Math.min(colFrac, 1 - colFrac) * colW;
      const jointEdge = Math.min(jointY, jointX);
      const isMortar = jointEdge < 1.8;
      const bevel = Math.min(1, Math.max(0, (jointEdge - 1.3) / 2.6));

      const stoneTone = hash2d(colIdx, rowIdx, 257);
      const stoneDepth = 0.45 + stoneTone * 0.25 + grain * 0.28 + fine * 0.06;
      const h = isMortar ? 0.12 + fine * 0.05 : 0.25 + bevel * stoneDepth * 0.72;
      stoneHeight[y * stoneSize + x] = h;

      const idx = (y * stoneSize + x) * 4;
      if (isMortar) {
        const m = 90 + (fine - 0.5) * 14;
        stoneImg.data[idx] = m;
        stoneImg.data[idx + 1] = m - 3;
        stoneImg.data[idx + 2] = m - 7;
      } else {
        const baseR = 132 + (stoneTone - 0.5) * 34 + (grain - 0.5) * 26 + (bevel - 0.5) * 10;
        const baseG = baseR - 5 + (hash2d(colIdx, rowIdx, 271) - 0.5) * 8;
        const baseB = baseR - 12 + (hash2d(colIdx, rowIdx, 281) - 0.5) * 8;
        stoneImg.data[idx] = Math.max(40, Math.min(220, Math.round(baseR)));
        stoneImg.data[idx + 1] = Math.max(38, Math.min(215, Math.round(baseG)));
        stoneImg.data[idx + 2] = Math.max(34, Math.min(208, Math.round(baseB)));
      }
      stoneImg.data[idx + 3] = 255;
    }
  }
  stoneCtx.putImageData(stoneImg, 0, 0);
  const stoneMap = finalizeTexture(stoneCanvas, true, aniso, tracked);
  stoneMap.repeat.set(1.15, 1.0);
  const stoneNormal = buildNormalTexture(stoneHeight, stoneSize, 2.8, aniso, tracked);
  stoneNormal.repeat.set(1.15, 1.0);

  // 3. Madeira ripada natural (vertical slats with wood grain and dark grooves)
  const woodSize = midSize;
  const woodCanvas = document.createElement('canvas');
  woodCanvas.width = woodSize;
  woodCanvas.height = woodSize;
  const woodCtx = woodCanvas.getContext('2d')!;
  const woodImg = woodCtx.createImageData(woodSize, woodSize);
  const woodHeight = new Float32Array(woodSize * woodSize);
  const slatCount = 16;
  const slatW = woodSize / slatCount;

  for (let y = 0; y < woodSize; y++) {
    const v = y / woodSize;
    for (let x = 0; x < woodSize; x++) {
      const slatFloat = x / slatW;
      const slatIdx = Math.floor(slatFloat) % slatCount;
      const slatFrac = slatFloat - Math.floor(slatFloat);
      const edgePx = Math.min(slatFrac, 1 - slatFrac) * slatW;

      const grain = tileableFbm((x / woodSize) * 6, v, 8, 3, 307 + slatIdx * 7);
      const streak = Math.sin((x + slatIdx * 13) * 1.15 + grain * 5.2) * 0.5 + 0.5;
      const tone = hash2d(slatIdx, 3, 331);

      const isGroove = edgePx < 1.85;
      const bevel = Math.min(1, Math.max(0, (edgePx - 1.3) / 1.9));
      const h = isGroove ? 0.08 : 0.3 + bevel * (0.62 + streak * 0.08);
      woodHeight[y * woodSize + x] = h;

      const idx = (y * woodSize + x) * 4;
      if (isGroove) {
        woodImg.data[idx] = 36;
        woodImg.data[idx + 1] = 24;
        woodImg.data[idx + 2] = 16;
      } else {
        const shade = (tone - 0.5) * 26 + (streak - 0.5) * 18 + (grain - 0.5) * 16;
        woodImg.data[idx] = Math.max(45, Math.min(200, Math.round(142 + shade)));
        woodImg.data[idx + 1] = Math.max(30, Math.min(160, Math.round(92 + shade * 0.72)));
        woodImg.data[idx + 2] = Math.max(18, Math.min(115, Math.round(54 + shade * 0.48)));
      }
      woodImg.data[idx + 3] = 255;
    }
  }
  woodCtx.putImageData(woodImg, 0, 0);
  const woodSlatsMap = finalizeTexture(woodCanvas, true, aniso, tracked);
  const woodSlatsNormal = buildNormalTexture(woodHeight, woodSize, 2.4, aniso, tracked);

  // 4. Telha cerâmica (burnt terracotta waves #8a523e)
  const roofSize = hiSize;
  const roofCanvas = document.createElement('canvas');
  roofCanvas.width = roofSize;
  roofCanvas.height = roofSize;
  const roofCtx = roofCanvas.getContext('2d')!;
  const roofImg = roofCtx.createImageData(roofSize, roofSize);
  const roofHeight = new Float32Array(roofSize * roofSize);
  const tileCols = 10;
  const tileRows = 8;

  for (let y = 0; y < roofSize; y++) {
    const v = y / roofSize;
    const rowPos = v * tileRows;
    const rowIdx = Math.floor(rowPos) % tileRows;
    const rowFrac = rowPos - Math.floor(rowPos);

    for (let x = 0; x < roofSize; x++) {
      const u = x / roofSize;
      const colPos = u * tileCols;
      const colIdx = Math.floor(colPos) % tileCols;
      const colFrac = colPos - Math.floor(colPos);

      // Barrel tile arch + course step overlap
      const wave = 0.5 + 0.5 * Math.cos((colFrac - 0.5) * Math.PI * 2);
      const lapDrop = rowFrac < 0.14 ? (rowFrac / 0.14) * 0.32 : 0.32 + (1 - rowFrac) * 0.18;
      const micro = tileableFbm(u, v, 12, 3, 409);
      const h = wave * 0.58 + lapDrop * 0.35 + micro * 0.07;
      roofHeight[y * roofSize + x] = h;

      const tileVar = hash2d(colIdx, rowIdx, 421);
      const lapShadow = rowFrac < 0.12 ? 0.72 + (rowFrac / 0.12) * 0.28 : 1.0;
      const waveShade = 0.85 + wave * 0.22;
      const kiln = (tileVar - 0.5) * 22 + (micro - 0.5) * 16;

      // Base terracotta #8a523e -> (138, 82, 62)
      const idx = (y * roofSize + x) * 4;
      roofImg.data[idx] = Math.max(48, Math.min(205, Math.round((138 + kiln) * lapShadow * waveShade)));
      roofImg.data[idx + 1] = Math.max(28, Math.min(145, Math.round((82 + kiln * 0.68) * lapShadow * waveShade)));
      roofImg.data[idx + 2] = Math.max(20, Math.min(115, Math.round((62 + kiln * 0.52) * lapShadow * waveShade)));
      roofImg.data[idx + 3] = 255;
    }
  }
  roofCtx.putImageData(roofImg, 0, 0);
  const roofTileMap = finalizeTexture(roofCanvas, true, aniso, tracked);
  const roofTileNormal = buildNormalTexture(roofHeight, roofSize, 3.0, aniso, tracked);

  // 5. Portão metálico frisado (satin light grey horizontal slats)
  const garageSize = 256;
  const garageCanvas = document.createElement('canvas');
  garageCanvas.width = garageSize;
  garageCanvas.height = garageSize;
  const garageCtx = garageCanvas.getContext('2d')!;
  const garageImg = garageCtx.createImageData(garageSize, garageSize);
  const garageHeight = new Float32Array(garageSize * garageSize);
  const panelCount = 12;
  const panelH = garageSize / panelCount;

  for (let y = 0; y < garageSize; y++) {
    const pFloat = y / panelH;
    const pFrac = pFloat - Math.floor(pFloat);
    const edge = Math.min(pFrac, 1 - pFrac) * panelH;
    const groove = edge < 2.2;
    const rib = Math.sin(pFrac * Math.PI) * 0.08;

    for (let x = 0; x < garageSize; x++) {
      const fine = hash2d(x, y, 503);
      const brush = tileableFbm((x / garageSize) * 0.5, (y / garageSize) * 4, 8, 2, 521);
      const h = groove ? 0.18 : 0.72 + rib + (brush - 0.5) * 0.04;
      garageHeight[y * garageSize + x] = h;

      const idx = (y * garageSize + x) * 4;
      const base = groove ? 158 : 208 + (brush - 0.5) * 8 + (fine - 0.5) * 4;
      garageImg.data[idx] = Math.round(base - 2);
      garageImg.data[idx + 1] = Math.round(base);
      garageImg.data[idx + 2] = Math.round(base + 4);
      garageImg.data[idx + 3] = 255;
    }
  }
  garageCtx.putImageData(garageImg, 0, 0);
  const garageDoorMap = finalizeTexture(garageCanvas, true, aniso, tracked);
  const garageDoorNormal = buildNormalTexture(garageHeight, garageSize, 2.2, aniso, tracked);

  // 6. Piso cerâmico externo antiderrapante com rejunte
  const porchSize = 256;
  const porchCanvas = document.createElement('canvas');
  porchCanvas.width = porchSize;
  porchCanvas.height = porchSize;
  const porchCtx = porchCanvas.getContext('2d')!;
  const porchImg = porchCtx.createImageData(porchSize, porchSize);
  const porchHeight = new Float32Array(porchSize * porchSize);
  const gridN = 4;
  const cellPx = porchSize / gridN;

  for (let y = 0; y < porchSize; y++) {
    const rowF = y / cellPx;
    const rowIdx = Math.floor(rowF) % gridN;
    const rowFrac = rowF - Math.floor(rowF);

    for (let x = 0; x < porchSize; x++) {
      const colF = x / cellPx;
      const colIdx = Math.floor(colF) % gridN;
      const colFrac = colF - Math.floor(colF);

      const u = x / porchSize;
      const v = y / porchSize;
      const fleck = tileableFbm(u, v, 16, 3, 601);
      const grit = hash2d(x, y, 617);
      const minEdge = Math.min(
        Math.min(rowFrac, 1 - rowFrac) * cellPx,
        Math.min(colFrac, 1 - colFrac) * cellPx
      );
      const isGrout = minEdge < 1.9;
      const tileTone = hash2d(colIdx, rowIdx, 631);

      const h = isGrout ? 0.16 : 0.72 + fleck * 0.16 + grit * 0.08;
      porchHeight[y * porchSize + x] = h;

      const idx = (y * porchSize + x) * 4;
      if (isGrout) {
        porchImg.data[idx] = 122;
        porchImg.data[idx + 1] = 117;
        porchImg.data[idx + 2] = 109;
      } else {
        const delta = (tileTone - 0.5) * 14 + (fleck - 0.5) * 18 + (grit - 0.5) * 8;
        porchImg.data[idx] = Math.max(90, Math.min(230, Math.round(186 + delta)));
        porchImg.data[idx + 1] = Math.max(85, Math.min(225, Math.round(177 + delta * 0.96)));
        porchImg.data[idx + 2] = Math.max(78, Math.min(215, Math.round(164 + delta * 0.9)));
      }
      porchImg.data[idx + 3] = 255;
    }
  }
  porchCtx.putImageData(porchImg, 0, 0);
  const porchTileMap = finalizeTexture(porchCanvas, true, aniso, tracked);
  const porchTileNormal = buildNormalTexture(porchHeight, porchSize, 1.85, aniso, tracked);

  // 7. Terra escura e casca de árvore granulada (organic planter soil/mulch)
  const mulchSize = 256;
  const mulchCanvas = document.createElement('canvas');
  mulchCanvas.width = mulchSize;
  mulchCanvas.height = mulchSize;
  const mulchCtx = mulchCanvas.getContext('2d')!;
  const mulchImg = mulchCtx.createImageData(mulchSize, mulchSize);
  const mulchHeight = new Float32Array(mulchSize * mulchSize);

  for (let y = 0; y < mulchSize; y++) {
    const v = y / mulchSize;
    for (let x = 0; x < mulchSize; x++) {
      const u = x / mulchSize;
      const clump = tileableFbm(u, v, 10, 3, 709);
      const chip = tileableFbm(u * 2.0, v * 1.3, 24, 2, 733);
      const grit = hash2d(x, y, 751);
      const speck = chip > 0.68 ? 1 : 0;
      const h = clump * 0.45 + chip * 0.38 + grit * 0.17;
      mulchHeight[y * mulchSize + x] = h;

      const idx = (y * mulchSize + x) * 4;
      const tone = (clump - 0.5) * 28 + (chip - 0.5) * 22 + (grit - 0.5) * 14 + speck * 16;
      mulchImg.data[idx] = Math.max(24, Math.min(110, Math.round(62 + tone)));
      mulchImg.data[idx + 1] = Math.max(18, Math.min(88, Math.round(45 + tone * 0.78)));
      mulchImg.data[idx + 2] = Math.max(12, Math.min(68, Math.round(31 + tone * 0.6)));
      mulchImg.data[idx + 3] = 255;
    }
  }
  mulchCtx.putImageData(mulchImg, 0, 0);
  const mulchMap = finalizeTexture(mulchCanvas, true, aniso, tracked);
  const mulchNormal = buildNormalTexture(mulchHeight, mulchSize, 2.5, aniso, tracked);

  return {
    stuccoMap,
    stuccoNormal,
    stuccoRoughness,
    stoneMap,
    stoneNormal,
    woodSlatsMap,
    woodSlatsNormal,
    roofTileMap,
    roofTileNormal,
    garageDoorMap,
    garageDoorNormal,
    porchTileMap,
    porchTileNormal,
    mulchMap,
    mulchNormal,
    dispose: () => {
      for (const tex of tracked) {
        tex.dispose();
      }
    },
  };
}

export const createArchitecturalPbrSet = createArchitecturalTextures;
