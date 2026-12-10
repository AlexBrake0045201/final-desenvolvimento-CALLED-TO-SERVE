import * as THREE from 'three';

function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  anisotropy: number,
  repeatX = 1,
  repeatY = 1,
  isColor = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WorldTextureSet {
  asphalt: THREE.CanvasTexture;
  calcadaPaulista: THREE.CanvasTexture;
  concreteTile: THREE.CanvasTexture;
  stuccoWarm: THREE.CanvasTexture;
  brick: THREE.CanvasTexture;
  roofTile: THREE.CanvasTexture;
  metalShutter: THREE.CanvasTexture;
  bark: THREE.CanvasTexture;
  grass: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  streetSignNS: THREE.CanvasTexture;
  streetSignEW: THREE.CanvasTexture;
  padariaSign: THREE.CanvasTexture;
  mercadinhoSign: THREE.CanvasTexture;
  dispose: () => void;
}

function createStreetSignTexture(streetName: string, cep: string, anisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(512, 192);
  ctx.fillStyle = '#0e3468';
  ctx.fillRect(0, 0, 512, 192);
  ctx.strokeStyle = '#f2f4f7';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, 492, 172);

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText(streetName, 256, 86);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 20px sans-serif';
  ctx.fillText(`VILA MARIANA · ${cep}`, 256, 138);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createShopFasciaTexture(
  title: string,
  subtitle: string,
  bgHex: string,
  accentHex: string,
  anisotropy: number
): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(512, 128);
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 512, 10);
  ctx.fillRect(0, 118, 512, 10);

  ctx.fillStyle = '#f8f5ec';
  ctx.textAlign = 'center';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText(title, 256, 66);

  ctx.fillStyle = '#e2dccd';
  ctx.font = '600 18px sans-serif';
  ctx.fillText(subtitle, 256, 98);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createWorldTextures(maxAnisotropy: number): WorldTextureSet {
  const aniso = Math.min(maxAnisotropy || 1, 8);

  // 1. São Paulo Urban Asphalt
  const [asphC, asphCtx] = createCanvas(512, 512);
  asphCtx.fillStyle = '#2d3036';
  asphCtx.fillRect(0, 0, 512, 512);
  const randA = mulberry32(101);
  for (let i = 0; i < 24000; i++) {
    const x = randA() * 512;
    const y = randA() * 512;
    const v = 32 + Math.floor(randA() * 36);
    asphCtx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    asphCtx.fillRect(x, y, 1.5, 1.5);
  }
  asphCtx.strokeStyle = 'rgba(18, 19, 22, 0.55)';
  asphCtx.lineWidth = 1.6;
  for (let c = 0; c < 5; c++) {
    asphCtx.beginPath();
    let cx = randA() * 512;
    let cy = randA() * 512;
    asphCtx.moveTo(cx, cy);
    for (let s = 0; s < 6; s++) {
      cx += (randA() - 0.5) * 70;
      cy += (randA() - 0.5) * 70;
      asphCtx.lineTo(cx, cy);
    }
    asphCtx.stroke();
  }
  const asphalt = finalizeTexture(asphC, aniso, 14, 14);

  // 2. Calçada Paulista (black & white Portuguese stone mosaic)
  const [cpC, cpCtx] = createCanvas(512, 512);
  cpCtx.fillStyle = '#d6d2c9';
  cpCtx.fillRect(0, 0, 512, 512);
  const randCP = mulberry32(202);
  const cell = 16;
  for (let gy = 0; gy < 512; gy += cell) {
    for (let gx = 0; gx < 512; gx += cell) {
      const nx = (gx / 512) * Math.PI * 4;
      const ny = (gy / 512) * Math.PI * 4;
      const wave = Math.sin(nx) + Math.cos(ny);
      const isBlack = wave > 0.25;
      const jitter = (randCP() - 0.5) * 14;
      if (isBlack) {
        const b = Math.max(24, Math.min(54, Math.round(36 + jitter)));
        cpCtx.fillStyle = `rgb(${b},${b + 1},${b + 2})`;
      } else {
        const w = Math.max(198, Math.min(234, Math.round(218 + jitter)));
        cpCtx.fillStyle = `rgb(${w},${w - 3},${w - 9})`;
      }
      cpCtx.fillRect(gx + 1, gy + 1, cell - 2, cell - 2);
      cpCtx.strokeStyle = 'rgba(70, 68, 62, 0.35)';
      cpCtx.lineWidth = 1;
      cpCtx.strokeRect(gx + 0.5, gy + 0.5, cell - 1, cell - 1);
    }
  }
  const calcadaPaulista = finalizeTexture(cpC, aniso, 10, 10);

  // 3. Concrete Sidewalk Tiles
  const [concC, concCtx] = createCanvas(512, 512);
  concCtx.fillStyle = '#a8a59e';
  concCtx.fillRect(0, 0, 512, 512);
  const randC = mulberry32(303);
  const tile = 64;
  for (let ty = 0; ty < 512; ty += tile) {
    for (let tx = 0; tx < 512; tx += tile) {
      const shade = 158 + Math.floor(randC() * 22);
      concCtx.fillStyle = `rgb(${shade},${shade - 2},${shade - 6})`;
      concCtx.fillRect(tx + 2, ty + 2, tile - 4, tile - 4);
      concCtx.strokeStyle = 'rgba(65,64,60,0.45)';
      concCtx.lineWidth = 2;
      concCtx.strokeRect(tx + 1, ty + 1, tile - 2, tile - 2);
    }
  }
  for (let i = 0; i < 9000; i++) {
    const x = randC() * 512;
    const y = randC() * 512;
    const v = 120 + Math.floor(randC() * 65);
    concCtx.fillStyle = `rgba(${v},${v},${v},0.22)`;
    concCtx.fillRect(x, y, 2, 2);
  }
  const concreteTile = finalizeTexture(concC, aniso, 14, 14);

  // 4. Stucco Plaster
  const [stC, stCtx] = createCanvas(256, 256);
  stCtx.fillStyle = '#ece9e2';
  stCtx.fillRect(0, 0, 256, 256);
  const randS = mulberry32(404);
  for (let i = 0; i < 12000; i++) {
    const x = randS() * 256;
    const y = randS() * 256;
    const v = 215 + Math.floor(randS() * 35);
    stCtx.fillStyle = `rgba(${v},${v - 2},${v - 5},0.35)`;
    stCtx.fillRect(x, y, 2, 2);
  }
  const grad = stCtx.createLinearGradient(0, 180, 0, 256);
  grad.addColorStop(0, 'rgba(60,55,48,0)');
  grad.addColorStop(1, 'rgba(60,55,48,0.18)');
  stCtx.fillStyle = grad;
  stCtx.fillRect(0, 180, 256, 76);
  const stuccoWarm = finalizeTexture(stC, aniso, 2, 1);

  // 5. Brazilian Tijolinho Brick Wall
  const [brC, brCtx] = createCanvas(256, 256);
  brCtx.fillStyle = '#8b8378';
  brCtx.fillRect(0, 0, 256, 256);
  const randB = mulberry32(505);
  const bw = 32;
  const bh = 16;
  for (let row = 0; row < 16; row++) {
    const offset = (row % 2) * (bw / 2);
    for (let col = -1; col < 9; col++) {
      const r = 148 + Math.floor(randB() * 36);
      const g = 72 + Math.floor(randB() * 24);
      const b = 46 + Math.floor(randB() * 18);
      brCtx.fillStyle = `rgb(${r},${g},${b})`;
      brCtx.fillRect(col * bw + offset + 1.5, row * bh + 1.5, bw - 3, bh - 3);
    }
  }
  const brick = finalizeTexture(brC, aniso, 3, 2);

  // 6. Terracotta Colonial Roof Tiles
  const [rfC, rfCtx] = createCanvas(256, 256);
  rfCtx.fillStyle = '#9f4a2e';
  rfCtx.fillRect(0, 0, 256, 256);
  const randR = mulberry32(606);
  for (let x = 0; x < 256; x += 16) {
    const lg = rfCtx.createLinearGradient(x, 0, x + 16, 0);
    lg.addColorStop(0, '#77331d');
    lg.addColorStop(0.5, '#be5c39');
    lg.addColorStop(1, '#6f2e1a');
    rfCtx.fillStyle = lg;
    rfCtx.fillRect(x, 0, 16, 256);
  }
  for (let y = 0; y < 256; y += 24) {
    rfCtx.fillStyle = 'rgba(30,12,6,0.28)';
    rfCtx.fillRect(0, y, 256, 3);
    for (let x = 0; x < 256; x += 16) {
      if (randR() > 0.65) {
        rfCtx.fillStyle = 'rgba(255,195,140,0.08)';
        rfCtx.fillRect(x + 2, y + 3, 12, 18);
      }
    }
  }
  const roofTile = finalizeTexture(rfC, aniso, 4, 3);

  // 7. Corrugated Roll-up Metal Shop Shutter
  const [shC, shCtx] = createCanvas(256, 256);
  shCtx.fillStyle = '#6f7882';
  shCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 8) {
    shCtx.fillStyle = '#8b95a0';
    shCtx.fillRect(0, y, 256, 4);
    shCtx.fillStyle = '#4a5159';
    shCtx.fillRect(0, y + 4, 256, 4);
  }
  const metalShutter = finalizeTexture(shC, aniso, 1, 1);

  // 8. Tree Bark
  const [bkC, bkCtx] = createCanvas(256, 256);
  bkCtx.fillStyle = '#534436';
  bkCtx.fillRect(0, 0, 256, 256);
  const randBk = mulberry32(707);
  for (let i = 0; i < 650; i++) {
    const x = randBk() * 256;
    const y = randBk() * 256;
    const h = 10 + randBk() * 28;
    bkCtx.fillStyle = randBk() > 0.5 ? 'rgba(34,26,18,0.45)' : 'rgba(112,96,78,0.35)';
    bkCtx.fillRect(x, y, 2 + randBk() * 2, h);
  }
  const bark = finalizeTexture(bkC, aniso, 2, 2);

  // 9. Urban Grass / Park Lawn
  const [grC, grCtx] = createCanvas(256, 256);
  grCtx.fillStyle = '#486b3a';
  grCtx.fillRect(0, 0, 256, 256);
  const randG = mulberry32(808);
  for (let i = 0; i < 12000; i++) {
    const x = randG() * 256;
    const y = randG() * 256;
    const g = 88 + Math.floor(randG() * 52);
    grCtx.fillStyle = `rgb(${Math.floor(g * 0.62)},${g},${Math.floor(g * 0.45)})`;
    grCtx.fillRect(x, y, 2, 2);
  }
  const grass = finalizeTexture(grC, aniso, 4, 4);

  // 10. Soft Radial Contact Shadow Disc
  const [csC, csCtx] = createCanvas(128, 128);
  const csGrad = csCtx.createRadialGradient(64, 64, 8, 64, 64, 60);
  csGrad.addColorStop(0, 'rgba(10, 12, 16, 0.56)');
  csGrad.addColorStop(0.55, 'rgba(10, 12, 16, 0.25)');
  csGrad.addColorStop(1, 'rgba(10, 12, 16, 0)');
  csCtx.fillStyle = csGrad;
  csCtx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.CanvasTexture(csC);
  contactShadow.colorSpace = THREE.SRGBColorSpace;
  contactShadow.needsUpdate = true;

  // 11. São Paulo Street Signs & Shop Fascias
  const streetSignNS = createStreetSignTexture('R. DOMINGOS DE MORAIS', '04010-100', aniso);
  const streetSignEW = createStreetSignTexture('RUA VERGUEIRO', '04101-200', aniso);
  const padariaSign = createShopFasciaTexture('PADARIA PAULISTA', 'PÃO QUENTE · CAFÉ · DOCES', '#1a4f36', '#e4b84b', aniso);
  const mercadinhoSign = createShopFasciaTexture('MERCADINHO DA VILA', 'HORTIFRUTI · BEBIDAS', '#1f4570', '#e08d3c', aniso);

  return {
    asphalt,
    calcadaPaulista,
    concreteTile,
    stuccoWarm,
    brick,
    roofTile,
    metalShutter,
    bark,
    grass,
    contactShadow,
    streetSignNS,
    streetSignEW,
    padariaSign,
    mercadinhoSign,
    dispose: () => {
      asphalt.dispose();
      calcadaPaulista.dispose();
      concreteTile.dispose();
      stuccoWarm.dispose();
      brick.dispose();
      roofTile.dispose();
      metalShutter.dispose();
      bark.dispose();
      grass.dispose();
      contactShadow.dispose();
      streetSignNS.dispose();
      streetSignEW.dispose();
      padariaSign.dispose();
      mercadinhoSign.dispose();
    },
  };
}

export interface MissionaryUniformOptions {
  surname: string;
  tieColor: string;
  tieStripeColor: string;
}

export interface PlayerPbrAtlasSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  clearcoatMap: THREE.CanvasTexture;
  sheenColorMap: THREE.CanvasTexture;
  dispose: () => void;
}

export interface CompanionPartPbrMaps {
  map: THREE.CanvasTexture;
  normalMap?: THREE.CanvasTexture;
  roughnessMap?: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Draws clean tailored shirt base under the 3D collar, placket, tie, and nametag:
 * crisp white cotton chest with subtle left pocket stitching and waist dress belt
 * (zero 2D tie, zero 2D collar shadow, and zero duplicate center placket lines).
 */
function drawCleanTailoredShirtBase(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  topY: number,
  scale: number
): void {
  ctx.save();
  ctx.translate(centerX, topY);
  ctx.scale(scale, scale);

  // Ultra-soft anatomical AO beneath the 3D folded collar & tie knot (zero hard edges)
  const collarAo = ctx.createRadialGradient(0, 6, 4, 0, 10, 44);
  collarAo.addColorStop(0, 'rgba(32, 40, 62, 0.13)');
  collarAo.addColorStop(0.55, 'rgba(32, 40, 62, 0.05)');
  collarAo.addColorStop(1, 'rgba(32, 40, 62, 0)');
  ctx.fillStyle = collarAo;
  ctx.fillRect(-46, -10, 92, 58);

  // Subtle AO tracks under backpack shoulder straps on upper chest
  for (const sx of [-62, 62]) {
    const strapAo = ctx.createLinearGradient(sx - 14, 0, sx + 14, 0);
    strapAo.addColorStop(0, 'rgba(36, 42, 58, 0)');
    strapAo.addColorStop(0.5, 'rgba(36, 42, 58, 0.065)');
    strapAo.addColorStop(1, 'rgba(36, 42, 58, 0)');
    ctx.fillStyle = strapAo;
    ctx.fillRect(sx - 14, 4, 28, 150);
  }

  // Subtle side/shoulder tailoring seam hints
  ctx.strokeStyle = 'rgba(155, 165, 182, 0.14)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-64, 18);
  ctx.lineTo(-74, 232);
  ctx.moveTo(64, 18);
  ctx.lineTo(74, 232);
  ctx.stroke();

  // Subtle left-chest shirt pocket stitching under the 3D pocket mesh
  ctx.fillStyle = '#dde1e8';
  ctx.fillRect(24, 58, 30, 34);
  ctx.strokeStyle = 'rgba(132, 144, 164, 0.28)';
  ctx.lineWidth = 1;
  ctx.strokeRect(24, 58, 30, 34);

  // Soft tuck shadow right above the leather dress belt
  const beltAo = ctx.createLinearGradient(0, 214, 0, 234);
  beltAo.addColorStop(0, 'rgba(28, 34, 48, 0)');
  beltAo.addColorStop(1, 'rgba(28, 34, 48, 0.12)');
  ctx.fillStyle = beltAo;
  ctx.fillRect(-90, 214, 185, 20);

  // Dark matte leather dress belt & brushed silver buckle at waist
  ctx.fillStyle = '#181412';
  ctx.fillRect(-90, 234, 185, 16);
  ctx.fillStyle = '#aeb7c4';
  ctx.fillRect(-9, 236, 18, 12);
  ctx.fillStyle = '#24201e';
  ctx.fillRect(-5, 239, 10, 6);

  ctx.restore();
}

function enhanceWarmSkinPixel(
  r: number,
  g: number,
  b: number,
  x: number,
  y: number,
  rand: () => number,
  isFaceZone: boolean
): [number, number, number] {
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const micro = (rand() - 0.5) * 4.5;
  // Natural hemoglobin / blood-undertone warmth across cheeks, nose, and ears in face UV
  const cheekNoseBlush = isFaceZone
    ? Math.exp(-Math.pow((x - 256) / 132, 2) - Math.pow((y - 295) / 110, 2)) * 11.5
    : 0;
  const earWarmth = isFaceZone
    ? Math.exp(-Math.pow((Math.abs(x - 256) - 185) / 48, 2) - Math.pow((y - 280) / 70, 2)) * 10.0
    : 0;
  const blush = cheekNoseBlush + earWarmth;

  if (lum < 72) {
    return [
      THREE.MathUtils.clamp(Math.round(r * 1.38 + 14 + micro), 0, 255),
      THREE.MathUtils.clamp(Math.round(g * 1.2 + 8 + micro * 0.7), 0, 255),
      THREE.MathUtils.clamp(Math.round(b * 1.04 + 3 + micro * 0.5), 0, 255),
    ];
  }
  return [
    THREE.MathUtils.clamp(Math.round(r * 0.96 + 7 + blush + micro), 0, 255),
    THREE.MathUtils.clamp(Math.round(g * 0.9 + 2 + blush * 0.28 + micro * 0.8), 0, 255),
    THREE.MathUtils.clamp(Math.round(b * 0.83 + blush * 0.12 + micro * 0.6), 0, 255),
  ];
}

function enhanceIrisAndEyeRegion(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  size: number,
  irisHex: string,
  irisEdgeHex: string
): void {
  const imgData = ctx.getImageData(x0, y0, size, size);
  const d = imgData.data;

  // Locate iris centroid by finding darkest colored pixels inside eye UV region
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum < 115) {
        sumX += x;
        sumY += y;
        count++;
      }
    }
  }

  const cx = count > 24 ? sumX / count : size * 0.5;
  const cy = count > 24 ? sumY / count : size * 0.5;

  // Subtle moist sclera tone refinement (avoid dead pure-white look)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum > 155) {
        const edgeDist = Math.hypot(x - cx, y - cy) / (size * 0.45);
        const cornerShade = THREE.MathUtils.clamp(1 - Math.max(0, edgeDist - 0.55) * 0.22, 0.84, 1);
        d[i] = Math.round(Math.min(246, d[i] * 0.97) * cornerShade);
        d[i + 1] = Math.round(Math.min(242, d[i + 1] * 0.95) * cornerShade);
        d[i + 2] = Math.round(Math.min(240, d[i + 2] * 0.94) * cornerShade);
      }
    }
  }
  ctx.putImageData(imgData, x0, y0);

  // Paint crisp radial iris fibers, dark limbal ring, deep pupil, and subtle catchlight
  const irisR = size * 0.165;
  const px = x0 + cx;
  const py = y0 + cy;

  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, irisR, 0, Math.PI * 2);
  ctx.clip();

  const rad = ctx.createRadialGradient(px, py, irisR * 0.28, px, py, irisR);
  rad.addColorStop(0, irisHex);
  rad.addColorStop(0.74, irisEdgeHex);
  rad.addColorStop(1, '#121010');
  ctx.fillStyle = rad;
  ctx.fillRect(px - irisR, py - irisR, irisR * 2, irisR * 2);

  // Fine radial iris stroma striations
  const rnd = mulberry32(4141);
  for (let a = 0; a < 48; a++) {
    const ang = (a / 48) * Math.PI * 2 + (rnd() - 0.5) * 0.08;
    const r0 = irisR * (0.34 + rnd() * 0.08);
    const r1 = irisR * (0.86 + rnd() * 0.08);
    ctx.strokeStyle = rnd() > 0.45 ? 'rgba(255,228,185,0.22)' : 'rgba(18,12,8,0.28)';
    ctx.lineWidth = Math.max(1, size * 0.008);
    ctx.beginPath();
    ctx.moveTo(px + Math.cos(ang) * r0, py + Math.sin(ang) * r0);
    ctx.lineTo(px + Math.cos(ang) * r1, py + Math.sin(ang) * r1);
    ctx.stroke();
  }

  // Deep dark pupil
  ctx.fillStyle = '#07080a';
  ctx.beginPath();
  ctx.arc(px, py, irisR * 0.36, 0, Math.PI * 2);
  ctx.fill();

  // Limbal outer ring
  ctx.strokeStyle = 'rgba(14, 16, 22, 0.72)';
  ctx.lineWidth = Math.max(1.5, size * 0.022);
  ctx.beginPath();
  ctx.arc(px, py, irisR * 0.95, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle baked corneal micro-glint (natural sparkle even under soft shadow)
  ctx.fillStyle = 'rgba(255, 250, 240, 0.72)';
  ctx.beginPath();
  ctx.arc(px - irisR * 0.28, py - irisR * 0.28, irisR * 0.13, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/**
 * Generates synchronized 1024x1024 PBR atlases for the single-mesh player
 * (`missionary_base.glb`), preserving exact UV zones:
 * - Face skin [0..512, 0..512]
 * - Woven white shirt [0..512, 512..1024] (NO 2D tie/nametag)
 * - Tailored dark twill trousers [512..768, 0..256]
 * - Living glossy eyes [768..1024, 0..256]
 * - Matte leather shoes [512..1024, 256..768]
 * - Hands & crown hair [512..1024, 768..1024]
 */
export function bakePlayerPbrAtlases(
  baseImage: CanvasImageSource,
  baseNormalImage: CanvasImageSource | null,
  maxAnisotropy: number,
  texSize = 1024
): PlayerPbrAtlasSet {
  const size = texSize <= 512 ? 512 : 1024;
  const scale = size / 1024;
  const invScale = 1 / scale;
  const aniso = Math.min(maxAnisotropy || 1, 8);
  const rand = mulberry32(2026);

  const [albedoC, albedoCtx] = createCanvas(size, size);
  albedoCtx.drawImage(baseImage, 0, 0, size, size);

  const [normalC, normalCtx] = createCanvas(size, size);
  if (baseNormalImage) {
    normalCtx.drawImage(baseNormalImage, 0, 0, size, size);
  } else {
    normalCtx.fillStyle = 'rgb(128, 128, 255)';
    normalCtx.fillRect(0, 0, size, size);
  }

  const [roughC, roughCtx] = createCanvas(size, size);
  const [coatC, coatCtx] = createCanvas(size, size);
  const [sheenC, sheenCtx] = createCanvas(size, size);

  // Neutral shirt normal base first to erase hoodie/logo bumps cleanly
  normalCtx.fillStyle = 'rgb(128, 128, 255)';
  normalCtx.fillRect(0, 512 * scale, 512 * scale, 512 * scale);
  // Smooth cornea normal on eyes
  normalCtx.fillRect(768 * scale, 0, 256 * scale, 256 * scale);

  // Base roughness & clearcoat & sheen zones
  roughCtx.fillStyle = 'rgb(148, 148, 148)'; // 0.58 skin default
  roughCtx.fillRect(0, 0, size, size);
  coatCtx.fillStyle = '#000000';
  coatCtx.fillRect(0, 0, size, size);
  sheenCtx.fillStyle = '#ffaa88'; // Warm dermal subsurface scatter tint for face/skin
  sheenCtx.fillRect(0, 0, size, size);

  const albedoData = albedoCtx.getImageData(0, 0, size, size);
  const aD = albedoData.data;
  const normalData = normalCtx.getImageData(0, 0, size, size);
  const nD = normalData.data;
  const roughData = roughCtx.getImageData(0, 0, size, size);
  const rD = roughData.data;
  const coatData = coatCtx.getImageData(0, 0, size, size);
  const cD = coatData.data;
  const sheenData = sheenCtx.getImageData(0, 0, size, size);
  const sD = sheenData.data;

  for (let py = 0; py < size; py++) {
    const y = py * invScale;
    for (let px = 0; px < size; px++) {
      const x = px * invScale;
      const idx = (py * size + px) * 4;
      const r = aD[idx];
      const g = aD[idx + 1];
      const b = aD[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      if (x < 512 && y < 512) {
        // FACE / NECK SKIN
        const [sr, sg, sb] = enhanceWarmSkinPixel(r, g, b, x, y, rand, true);
        aD[idx] = sr;
        aD[idx + 1] = sg;
        aD[idx + 2] = sb;

        // Micro skin-pore relief on normalMap
        const poreNoise = Math.sin(x * 1.45 + y * 0.65) * Math.cos(y * 1.55 - x * 0.5);
        const poreBump = Math.round((rand() - 0.5) * 10 + poreNoise * 5);
        nD[idx] = THREE.MathUtils.clamp(nD[idx] + poreBump, 64, 192);
        nD[idx + 1] = THREE.MathUtils.clamp(nD[idx + 1] + Math.round((rand() - 0.5) * 10), 64, 192);

        // Natural skin roughness (~0.58 = 148/255, slightly smoother T-zone)
        const tZone = Math.exp(-Math.pow((x - 256) / 72, 2)) * 10;
        const rVal = Math.round(THREE.MathUtils.clamp(148 - tZone + (rand() - 0.5) * 14, 130, 166));
        rD[idx] = rD[idx + 1] = rD[idx + 2] = rVal;
      } else if (x < 512 && y >= 512) {
        // WHITE DRESS SHIRT (physically calibrated cotton ~0.82 sRGB so direct sunlight preserves fold detail)
        const isFrontChestPanel = x >= 45 && x <= 235 && y >= 725 && y <= 975;
        const isBackTorsoPanel = x >= 285 && x <= 475 && y >= 725 && y <= 975;
        const rawFold = THREE.MathUtils.clamp((lum - 16) / 48, 0.84, 1.0);
        const foldFactor = isFrontChestPanel || isBackTorsoPanel ? 0.96 : rawFold;
        const weave = ((px & 1) ^ (py & 1)) === 0 ? 3 : -3;
        const shade = Math.round(224 * (0.88 + 0.12 * foldFactor)) + weave;
        aD[idx] = THREE.MathUtils.clamp(shade, 172, 228);
        aD[idx + 1] = THREE.MathUtils.clamp(shade, 172, 228);
        aD[idx + 2] = THREE.MathUtils.clamp(shade + 2, 174, 231);

        // Cotton weave micro-normals
        const nx = 128 + (((px & 1) === 0 ? 5 : -5) + Math.round((rand() - 0.5) * 4));
        const ny = 128 + (((py & 1) === 0 ? 5 : -5) + Math.round((rand() - 0.5) * 4));
        nD[idx] = nx;
        nD[idx + 1] = ny;
        nD[idx + 2] = 255;

        // Matte cotton roughness (~0.90) + subtle fabric sheen
        const srVal = 228 + (weave > 0 ? 5 : -4);
        rD[idx] = rD[idx + 1] = rD[idx + 2] = srVal;
        sD[idx] = 216;
        sD[idx + 1] = 220;
        sD[idx + 2] = 228;
      } else if (x >= 512 && x < 768 && y < 256) {
        // DRESS TROUSERS (tailored dark charcoal-navy twill with pressed crease & fold shading)
        const twill = ((px + py) % 4 < 2 ? 2 : -2);
        const creaseDistA = Math.abs(x - 576);
        const creaseDistB = Math.abs(x - 704);
        const creasePinch = Math.max(
          Math.exp(-Math.pow(creaseDistA / 3.2, 2)),
          Math.exp(-Math.pow(creaseDistB / 3.2, 2))
        );
        const kneeFold = Math.exp(-Math.pow((y - 128) / 26, 2)) * 0.14;
        const factor = THREE.MathUtils.clamp(lum / 80, 0.38, 1.15) * (1.0 - kneeFold + creasePinch * 0.12);
        aD[idx] = THREE.MathUtils.clamp(Math.round(23 * factor) + twill, 8, 56);
        aD[idx + 1] = THREE.MathUtils.clamp(Math.round(26 * factor) + twill, 10, 60);
        aD[idx + 2] = THREE.MathUtils.clamp(Math.round(35 * factor) + twill, 14, 72);

        const creaseSlope = creaseDistA < 6 ? (x - 576) * 4 : creaseDistB < 6 ? (x - 704) * 4 : 0;
        nD[idx] = THREE.MathUtils.clamp(128 + twill * 3 + creaseSlope, 96, 160);
        nD[idx + 1] = 128 - twill * 3;
        nD[idx + 2] = 254;

        rD[idx] = rD[idx + 1] = rD[idx + 2] = 216 + twill * 2; // ~0.85
        sD[idx] = 68;
        sD[idx + 1] = 74;
        sD[idx + 2] = 92;
      } else if (x >= 768 && y < 256) {
        // LIVING GLOSSY EYES (wet cornea roughness ~0.04, clearcoat = 1.0)
        rD[idx] = rD[idx + 1] = rD[idx + 2] = 10;
        cD[idx] = cD[idx + 1] = cD[idx + 2] = 255;
        sD[idx] = sD[idx + 1] = sD[idx + 2] = 0;
      } else if (x >= 512 && y >= 256 && y < 768) {
        // DRESS LEATHER SHOES (semi-gloss polished leather)
        const pebble = (rand() - 0.5) * 5;
        const factor = THREE.MathUtils.clamp(lum / 220, 0.35, 1.05);
        aD[idx] = THREE.MathUtils.clamp(Math.round(30 * factor + pebble), 10, 62);
        aD[idx + 1] = THREE.MathUtils.clamp(Math.round(23 * factor + pebble * 0.8), 8, 52);
        aD[idx + 2] = THREE.MathUtils.clamp(Math.round(20 * factor + pebble * 0.7), 6, 48);

        nD[idx] = THREE.MathUtils.clamp(128 + Math.round((rand() - 0.5) * 14), 105, 152);
        nD[idx + 1] = THREE.MathUtils.clamp(128 + Math.round((rand() - 0.5) * 14), 105, 152);

        rD[idx] = rD[idx + 1] = rD[idx + 2] = THREE.MathUtils.clamp(Math.round(98 + pebble * 2), 82, 116); // ~0.38
        cD[idx] = cD[idx + 1] = cD[idx + 2] = 56; // subtle leather polish clearcoat
        sD[idx] = sD[idx + 1] = sD[idx + 2] = 0;
      } else {
        // HANDS & CROWN HAIR [512..1024, 768..1024]
        const isWarmSkin = r > b + 16 && lum > 72;
        if (isWarmSkin) {
          const [sr, sg, sb] = enhanceWarmSkinPixel(r, g, b, x, y, rand, false);
          aD[idx] = sr;
          aD[idx + 1] = sg;
          aD[idx + 2] = sb;
          nD[idx] = THREE.MathUtils.clamp(nD[idx] + Math.round((rand() - 0.5) * 10), 64, 192);
          nD[idx + 1] = THREE.MathUtils.clamp(nD[idx + 1] + Math.round((rand() - 0.5) * 10), 64, 192);
          rD[idx] = rD[idx + 1] = rD[idx + 2] = 148; // 0.58
          sD[idx] = 255;
          sD[idx + 1] = 170;
          sD[idx + 2] = 136;
        } else {
          // Directional hair strands with anisotropic-style sheen
          const strand = Math.sin(x * 0.95 + Math.sin(y * 0.08) * 3.0) * 0.5 + 0.5;
          const microHair = (rand() - 0.5) * 8;
          aD[idx] = THREE.MathUtils.clamp(Math.round(r * (0.86 + strand * 0.24) + microHair), 10, 140);
          aD[idx + 1] = THREE.MathUtils.clamp(Math.round(g * (0.86 + strand * 0.24) + microHair), 8, 120);
          aD[idx + 2] = THREE.MathUtils.clamp(Math.round(b * (0.86 + strand * 0.24) + microHair), 6, 105);
          nD[idx] = THREE.MathUtils.clamp(Math.round(128 + (strand - 0.5) * 28), 90, 166);
          nD[idx + 1] = 128;
          nD[idx + 2] = 252;
          rD[idx] = rD[idx + 1] = rD[idx + 2] = THREE.MathUtils.clamp(Math.round(138 - strand * 26), 96, 164);
          sD[idx] = 110;
          sD[idx + 1] = 86;
          sD[idx + 2] = 68;
        }
      }
    }
  }

  albedoCtx.putImageData(albedoData, 0, 0);
  normalCtx.putImageData(normalData, 0, 0);
  roughCtx.putImageData(roughData, 0, 0);
  coatCtx.putImageData(coatData, 0, 0);
  sheenCtx.putImageData(sheenData, 0, 0);

  // Enhance player's rich warm-brown iris details cleanly inside [768..1024, 0..256]
  enhanceIrisAndEyeRegion(albedoCtx, 768 * scale, 0, 256 * scale, '#5c3c24', '#2c1b0f');

  // Clean shirt base under the 3D accessories (zero 2D tie/collar/placket lines)
  drawCleanTailoredShirtBase(albedoCtx, 135 * scale, 749 * scale, scale);
  albedoCtx.fillStyle = '#181412';
  albedoCtx.fillRect(285 * scale, 982 * scale, 195 * scale, 16 * scale);

  const makeTex = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = false;
    t.anisotropy = aniso;
    t.needsUpdate = true;
    return t;
  };

  const map = makeTex(albedoC, true);
  const normalMap = makeTex(normalC, false);
  const roughnessMap = makeTex(roughC, false);
  const clearcoatMap = makeTex(coatC, false);
  const sheenColorMap = makeTex(sheenC, true);

  return {
    map,
    normalMap,
    roughnessMap,
    clearcoatMap,
    sheenColorMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      clearcoatMap.dispose();
      sheenColorMap.dispose();
    },
  };
}

/**
 * Generates high-resolution PBR maps for companion skin (Wolf3D_Head & Wolf3D_Body).
 */
export function bakeCompanionSkinPbr(
  baseImage: CanvasImageSource,
  baseNormalImage: CanvasImageSource | null,
  maxAnisotropy: number,
  isHead: boolean
): CompanionPartPbrMaps {
  const size = 512;
  const aniso = Math.min(maxAnisotropy || 1, 8);
  const rand = mulberry32(isHead ? 3011 : 3022);

  const [c, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;

  const [rc, rctx] = createCanvas(size, size);
  const rImg = rctx.createImageData(size, size);
  const rD = rImg.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const [sr, sg, sb] = enhanceWarmSkinPixel(d[i], d[i + 1], d[i + 2], x, y, rand, isHead);
      d[i] = sr;
      d[i + 1] = sg;
      d[i + 2] = sb;

      const tZone = isHead ? Math.exp(-Math.pow((x - 256) / 72, 2)) * 10 : 0;
      const rv = THREE.MathUtils.clamp(Math.round(148 - tZone + (rand() - 0.5) * 14), 130, 166); // ~0.58
      rD[i] = rD[i + 1] = rD[i + 2] = rv;
      rD[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  const [nc, nctx] = createCanvas(size, size);
  if (baseNormalImage) {
    nctx.drawImage(baseNormalImage, 0, 0, size, size);
  } else {
    nctx.fillStyle = 'rgb(128, 128, 255)';
    nctx.fillRect(0, 0, size, size);
  }
  const nImg = nctx.getImageData(0, 0, size, size);
  const nD = nImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const pore = Math.sin(x * 1.35 + y * 0.7) * Math.cos(y * 1.4 - x * 0.55);
      nD[i] = THREE.MathUtils.clamp(nD[i] + Math.round((rand() - 0.5) * 9 + pore * 4), 60, 196);
      nD[i + 1] = THREE.MathUtils.clamp(nD[i + 1] + Math.round((rand() - 0.5) * 9), 60, 196);
    }
  }
  nctx.putImageData(nImg, 0, 0);

  const makeTex = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = false;
    t.anisotropy = aniso;
    t.needsUpdate = true;
    return t;
  };

  const map = makeTex(c, true);
  const normalMap = makeTex(nc, false);
  const roughnessMap = makeTex(rc, false);
  return {
    map,
    normalMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
    },
  };
}

/**
 * Enhances companion eye texture (EyeLeft / EyeRight) with lifelike radial hazel iris & limbal ring.
 */
export function bakeCompanionEyeTexture(
  baseImage: CanvasImageSource,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);
  enhanceIrisAndEyeRegion(ctx, 0, 0, size, '#5a6e42', '#26341a');

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Repaints the dedicated 1024x1024 Wolf3D_Outfit_Top texture of
 * missionary_companion.glb into a high-resolution woven cotton dress shirt
 * (zero 2D tie or 2D nametag — replaced by authentic 3D accessories).
 */
export function bakeCompanionShirtPbr(
  baseImage: CanvasImageSource,
  maxAnisotropy: number,
  texSize = 1024
): CompanionPartPbrMaps {
  const size = texSize <= 512 ? 512 : 1024;
  const scale = size / 1024;
  const invScale = 1 / scale;
  const aniso = Math.min(maxAnisotropy || 1, 8);
  const rand = mulberry32(5510);

  const [c, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);

  const [nc, nctx] = createCanvas(size, size);
  nctx.fillStyle = 'rgb(128, 128, 255)';
  nctx.fillRect(0, 0, size, size);

  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  const nData = nctx.getImageData(0, 0, size, size);
  const nD = nData.data;

  for (let py = 0; py < size; py++) {
    const y = py * invScale;
    for (let px = 0; px < size; px++) {
      const x = px * invScale;
      const idx = (py * size + px) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const isFrontChestPanel = x >= 90 && x <= 470 && y >= 430 && y <= 935;
      const isBackTorsoPanel = x >= 565 && x <= 955 && y >= 430 && y <= 935;
      const rawFold = THREE.MathUtils.clamp((lum - 16) / 48, 0.84, 1.0);
      const foldFactor = isFrontChestPanel || isBackTorsoPanel ? 0.96 : rawFold;
      const weave = (((px >> 1) & 1) ^ ((py >> 1) & 1)) === 0 ? 3 : -3;
      const shade = Math.round(224 * (0.88 + 0.12 * foldFactor)) + weave;
      data[idx] = THREE.MathUtils.clamp(shade, 172, 228);
      data[idx + 1] = THREE.MathUtils.clamp(shade, 172, 228);
      data[idx + 2] = THREE.MathUtils.clamp(shade + 2, 174, 231);

      nD[idx] = 128 + (((px & 1) === 0 ? 5 : -5) + Math.round((rand() - 0.5) * 4));
      nD[idx + 1] = 128 + (((py & 1) === 0 ? 5 : -5) + Math.round((rand() - 0.5) * 4));
      nD[idx + 2] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  nctx.putImageData(nData, 0, 0);

  // Clean tailored base centered at (271, 475) + back belt
  drawCleanTailoredShirtBase(ctx, 271 * scale, 475 * scale, 2.0 * scale);
  ctx.fillStyle = '#181412';
  ctx.fillRect(560 * scale, 940 * scale, 410 * scale, 32 * scale);

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = aniso;
  map.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(nc);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.flipY = false;
  normalMap.anisotropy = aniso;
  normalMap.needsUpdate = true;

  return {
    map,
    normalMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
    },
  };
}

/**
 * Generates dark tailored twill trouser or dress shoe PBR textures for companion.
 */
export function bakeCompanionGarmentPbr(
  baseImage: CanvasImageSource,
  mode: 'darkSlacks' | 'dressShoes',
  maxAnisotropy: number
): CompanionPartPbrMaps {
  const size = 512;
  const aniso = Math.min(maxAnisotropy || 1, 8);
  const rand = mulberry32(mode === 'darkSlacks' ? 6601 : 6602);

  const [c, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;

  const [nc, nctx] = createCanvas(size, size);
  const nImg = nctx.createImageData(size, size);
  const nD = nImg.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

      if (mode === 'darkSlacks') {
        const twill = (x + y) % 4 < 2 ? 2 : -2;
        const creaseDistA = Math.abs(x - 140);
        const creaseDistB = Math.abs(x - 372);
        const creasePinch = Math.max(
          Math.exp(-Math.pow(creaseDistA / 2.6, 2)),
          Math.exp(-Math.pow(creaseDistB / 2.6, 2))
        );
        const kneeFold = Math.exp(-Math.pow((y - 256) / 42, 2)) * 0.14;
        const f = THREE.MathUtils.clamp(lum / 120, 0.35, 1.1) * (1.0 - kneeFold + creasePinch * 0.12);
        d[i] = THREE.MathUtils.clamp(Math.round(23 * f) + twill, 8, 56);
        d[i + 1] = THREE.MathUtils.clamp(Math.round(26 * f) + twill, 10, 60);
        d[i + 2] = THREE.MathUtils.clamp(Math.round(35 * f) + twill, 14, 72);
        const creaseSlope = creaseDistA < 5 ? (x - 140) * 4 : creaseDistB < 5 ? (x - 372) * 4 : 0;
        nD[i] = THREE.MathUtils.clamp(128 + twill * 4 + creaseSlope, 96, 160);
        nD[i + 1] = 128 - twill * 4;
        nD[i + 2] = 254;
        nD[i + 3] = 255;
      } else {
        const pebble = (rand() - 0.5) * 5;
        const f = THREE.MathUtils.clamp(lum / 200, 0.32, 1.05);
        d[i] = THREE.MathUtils.clamp(Math.round(29 * f + pebble), 8, 58);
        d[i + 1] = THREE.MathUtils.clamp(Math.round(22 * f + pebble * 0.8), 6, 48);
        d[i + 2] = THREE.MathUtils.clamp(Math.round(19 * f + pebble * 0.7), 6, 44);
        nD[i] = THREE.MathUtils.clamp(128 + Math.round((rand() - 0.5) * 14), 104, 152);
        nD[i + 1] = THREE.MathUtils.clamp(128 + Math.round((rand() - 0.5) * 14), 104, 152);
        nD[i + 2] = 254;
        nD[i + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  nctx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = aniso;
  map.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(nc);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.flipY = false;
  normalMap.anisotropy = aniso;
  normalMap.needsUpdate = true;

  return {
    map,
    normalMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
    },
  };
}

/**
 * Generates directional hair-strand PBR maps (albedo, normalMap, roughnessMap) for modular hair.
 */
export function bakeCompanionHairPbr(
  baseImage: CanvasImageSource,
  mode: 'chestnutHair',
  maxAnisotropy: number
): CompanionPartPbrMaps {
  const size = 512;
  const aniso = Math.min(maxAnisotropy || 1, 8);
  const rand = mulberry32(7741);

  const [canvas, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;

  const [nc, nctx] = createCanvas(size, size);
  const nImg = nctx.createImageData(size, size);
  const nD = nImg.data;

  const [rc, rctx] = createCanvas(size, size);
  const rImg = rctx.createImageData(size, size);
  const rD = rImg.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const strand = Math.sin(x * 0.85 + Math.sin(y * 0.06) * 3.5) * 0.5 + 0.5;
      const fine = Math.sin(x * 2.1 + y * 0.12) * 0.5 + 0.5;
      const jitter = (rand() - 0.5) * 8;
      const mod = 0.84 + strand * 0.22 + fine * 0.08;

      if (mode === 'chestnutHair') {
        data[i] = THREE.MathUtils.clamp(Math.round((data[i] * 1.55 + 24) * mod + jitter), 12, 235);
        data[i + 1] = THREE.MathUtils.clamp(Math.round((data[i + 1] * 1.3 + 12) * mod + jitter * 0.8), 10, 210);
        data[i + 2] = THREE.MathUtils.clamp(Math.round((data[i + 2] * 1.1 + 6) * mod + jitter * 0.6), 8, 190);
      }

      nD[i] = THREE.MathUtils.clamp(Math.round(128 + (strand - 0.5) * 34 + (fine - 0.5) * 14), 78, 178);
      nD[i + 1] = 128;
      nD[i + 2] = 250;
      nD[i + 3] = 255;

      // Anisotropic-like sheen along strand crests (lower roughness on ridges, higher in grooves)
      const rVal = THREE.MathUtils.clamp(Math.round(142 - strand * 32 + (1 - fine) * 12), 92, 168);
      rD[i] = rD[i + 1] = rD[i + 2] = rVal;
      rD[i + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  nctx.putImageData(nImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = aniso;
  map.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(nc);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.flipY = false;
  normalMap.anisotropy = aniso;
  normalMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rc);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.flipY = false;
  roughnessMap.anisotropy = aniso;
  roughnessMap.needsUpdate = true;

  return {
    map,
    normalMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
    },
  };
}

export function bakeTintedModularTexture(
  baseImage: CanvasImageSource,
  mode: 'chestnutHair',
  maxAnisotropy: number
): THREE.CanvasTexture {
  return bakeCompanionHairPbr(baseImage, mode, maxAnisotropy).map;
}

/**
 * Generates a casual woven cotton shirt texture for street pedestrians using the
 * Wolf3D_Outfit_Top UV layout (without missionary tie, nametag, or white dress collar).
 */
export function bakePedestrianShirtTexture(
  baseImage: CanvasImageSource,
  hexColor: string,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const size = 512;
  const [c, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;

  const baseColor = new THREE.Color(hexColor);
  const cr = Math.round(baseColor.r * 255);
  const cg = Math.round(baseColor.g * 255);
  const cb = Math.round(baseColor.b * 255);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const fold = THREE.MathUtils.clamp((lum - 14) / 68, 0.78, 1.06);
      const weave = ((x & 1) ^ (y & 1)) === 0 ? 3 : -3;
      data[idx] = THREE.MathUtils.clamp(Math.round(cr * fold) + weave, 0, 255);
      data[idx + 1] = THREE.MathUtils.clamp(Math.round(cg * fold) + weave, 0, 255);
      data[idx + 2] = THREE.MathUtils.clamp(Math.round(cb * fold) + weave, 0, 255);
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates casual denim or beige chino trousers texture for street pedestrians
 * using the Wolf3D_Outfit_Bottom UV layout.
 */
export function bakePedestrianPantsTexture(
  baseImage: CanvasImageSource,
  hexColor: string,
  isDenim: boolean,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const size = 512;
  const [c, ctx] = createCanvas(size, size);
  ctx.drawImage(baseImage, 0, 0, size, size);
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;

  const baseColor = new THREE.Color(hexColor);
  const cr = Math.round(baseColor.r * 255);
  const cg = Math.round(baseColor.g * 255);
  const cb = Math.round(baseColor.b * 255);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const fold = THREE.MathUtils.clamp(lum / 96, 0.62, 1.12);
      const twill = isDenim ? (((x + y) % 3 === 0) ? 5 : -3) : (((x + y) % 4 < 2) ? 2 : -2);
      data[idx] = THREE.MathUtils.clamp(Math.round(cr * fold) + twill, 0, 255);
      data[idx + 1] = THREE.MathUtils.clamp(Math.round(cg * fold) + twill, 0, 255);
      data[idx + 2] = THREE.MathUtils.clamp(Math.round(cb * fold) + (isDenim ? twill + 4 : twill), 0, 255);
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

