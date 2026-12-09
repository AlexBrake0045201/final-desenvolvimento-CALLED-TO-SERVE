import * as THREE from 'three';
import { ResourceTracker } from './core/ResourceTracker';
import { getSharedUniformPbrPack } from './materials/pbrCache';

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function createMessengerNylonTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  // 1. Matte black woven nylon / canvas albedo (subtle micro-weave, zero logo, zero sheen)
  const [c, ctx] = createCanvas(512, 512);
  ctx.fillStyle = '#16181c';
  ctx.fillRect(0, 0, 512, 512);

  // Fine ballistic Cordura / canvas cross-weave
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < 512; y += 2) {
    for (let x = 0; x < 512; x += 2) {
      const weave = ((x >> 1) + (y >> 1)) % 2 === 0 ? 3 : -2;
      const grain = (rnd() - 0.5) * 5;
      const v = Math.max(14, Math.min(34, Math.round(23 + weave + grain)));
      ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }

  // Subtle natural textile fold/creasing tone modulation
  const grad = ctx.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, 'rgba(255,255,255,0.02)');
  grad.addColorStop(0.45, 'rgba(0,0,0,0.04)');
  grad.addColorStop(0.75, 'rgba(255,255,255,0.015)');
  grad.addColorStop(1, 'rgba(0,0,0,0.03)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 2);
  map.anisotropy = Math.min(maxAnisotropy || 1, 8);
  map.needsUpdate = true;

  // 2. Linear fiber bump & high-roughness map (NoColorSpace)
  const [bc, bctx] = createCanvas(256, 256);
  const [rc, rctx] = createCanvas(256, 256);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, 256, 256);
  rctx.fillStyle = '#e6e6e6'; // ~0.90 base roughness
  rctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 2) {
    for (let x = 0; x < 256; x += 2) {
      const warp = (x >> 1) % 2 === 0;
      const weft = (y >> 1) % 2 === 0;
      const bVal = warp !== weft ? 156 : 102;
      const rVal = warp !== weft ? 226 : 242; // 0.88..0.95 matte fiber variation
      bctx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
      bctx.fillRect(x, y, 2, 2);
      rctx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
      rctx.fillRect(x, y, 2, 2);
    }
  }

  const bumpMap = new THREE.CanvasTexture(bc);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(4, 4);
  bumpMap.anisotropy = Math.min(maxAnisotropy || 1, 8);
  bumpMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rc);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(4, 4);
  roughnessMap.anisotropy = Math.min(maxAnisotropy || 1, 8);
  roughnessMap.needsUpdate = true;

  return { map, bumpMap, roughnessMap };
}

function createWebbingTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(128, 256);
  ctx.fillStyle = '#14161a';
  ctx.fillRect(0, 0, 128, 256);

  // Horizontal ribbed nylon seatbelt-style weave
  for (let y = 0; y < 256; y += 3) {
    ctx.fillStyle = y % 6 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.12)';
    ctx.fillRect(0, y, 128, 1.5);
  }
  // Subtle stitched edge border
  ctx.fillStyle = '#252930';
  ctx.fillRect(4, 0, 3, 256);
  ctx.fillRect(121, 0, 3, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 14);
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Superellipse point (exponent p > 2 produces softly rounded rectangle corners).
 */
function superellipsePoint(angle: number, halfX: number, halfZ: number, p: number): [number, number] {
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const x = Math.sign(ca) * Math.pow(Math.abs(ca), 2 / p) * halfX;
  const z = Math.sign(sa) * Math.pow(Math.abs(sa), 2 / p) * halfZ;
  return [x, z];
}

/**
 * Builds a hollow, softly contoured horizontal Messenger Bag shell (outer wall,
 * rolled top collar, inner cavity wall, and curved stitched bottom).
 * Local coords: X in [-0.10..0] (hip inner=0 -> outer=-0.10), Y in [-0.25..0], Z in [-0.16..+0.16]
 */
function buildSculptedBagShellGeometry(
  widthZ: number,
  heightY: number,
  depthX: number,
  wallThickness: number,
  isInnerLining: boolean
): THREE.BufferGeometry {
  const radialSegs = 40;
  // Vertical profile rings: if outer shell, includes rolled top rim & outer walls;
  // if inner lining, forms clean open cavity inside.
  const ySteps = isInnerLining ? 10 : 16;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const ringCount = ySteps + 2; // +1 for bottom center closing ring, +1 for top rim lip
  const cols = radialSegs + 1;

  for (let r = 0; r < ringCount; r++) {
    let t = 0; // 0 = top opening, 1 = bottom center
    let isRimFold = false;
    if (!isInnerLining && r === 0) {
      // Inner lip turning slightly down inside the opening so rim has real thickness
      t = 0.03;
      isRimFold = true;
    } else {
      const idx = isInnerLining ? r : r - 1;
      t = Math.min(1, idx / ySteps);
    }

    // Natural gravity silhouette: slightly narrower at top gusset, subtle full lower belly
    const bellyScaleX =
      t < 0.72
        ? 0.88 + 0.17 * Math.sin((t / 0.72) * Math.PI * 0.65)
        : 1.03 * Math.cos(((t - 0.72) / 0.28) * Math.PI * 0.46);
    const bellyScaleZ =
      t < 0.82
        ? 0.96 + 0.05 * Math.sin((t / 0.82) * Math.PI * 0.75)
        : 1.0 - 0.14 * Math.pow((t - 0.82) / 0.18, 2);

    const shrink = isRimFold ? wallThickness * 0.85 : isInnerLining ? wallThickness : 0;
    const halfX = Math.max(0.002, (depthX * 0.5) * bellyScaleX - shrink);
    const halfZ = Math.max(0.002, (widthZ * 0.5) * bellyScaleZ - shrink);

    // Bottom rounds smoothly into base seam
    let y = -t * heightY;
    if (isRimFold) {
      y = -0.012;
    } else if (t > 0.88) {
      const bt = (t - 0.88) / 0.12;
      y = -heightY * (0.94 + 0.06 * Math.sin(bt * Math.PI * 0.5));
    }

    // Bottom cap closes at last ring
    const isBottomCap = r === ringCount - 1;
    const cornerPower = THREE.MathUtils.lerp(4.4, 3.0, t);

    for (let c = 0; c < cols; c++) {
      const u = (c % radialSegs) / radialSegs;
      const angle = u * Math.PI * 2;

      if (isBottomCap) {
        positions.push(-depthX * 0.5, -heightY, 0);
        uvs.push(u, 1);
        continue;
      }

      const [lx, lz] = superellipsePoint(angle, halfX, halfZ, cornerPower);

      // Subtle organic fabric folds & soft pinch near lower corners
      const isOuterPanel = lx < 0;
      const lowerCornerPinch =
        Math.exp(-Math.pow((t - 0.76) / 0.18, 2)) *
        Math.pow(Math.abs(Math.sin(angle * 2)), 2) *
        0.0025;
      const softFabricWave =
        !isInnerLining && !isRimFold
          ? (Math.sin(lz * 26 + t * 5.2) * 0.0018 + Math.cos(lz * 17 - t * 3.8) * 0.0014) *
            Math.sin(t * Math.PI) *
            (isOuterPanel ? 1.15 : 0.75)
          : 0;

      const cx = -depthX * 0.5 + lx + (lx < 0 ? -softFabricWave : softFabricWave * 0.4) + Math.sign(lx) * lowerCornerPinch;
      const cz = lz;
      // Subtle lower center sag
      const sag = Math.exp(-Math.pow(cz / (widthZ * 0.35), 2)) * 0.0035 * Math.sin(t * Math.PI);

      positions.push(cx, y - sag, cz);
      uvs.push(c / radialSegs * 2, t);
    }
  }

  for (let r = 0; r < ringCount - 1; r++) {
    for (let c = 0; c < radialSegs; c++) {
      const a = r * cols + c;
      const b = a + cols;
      const d = b + 1;
      const e = a + 1;
      if (isInnerLining) {
        // Inner cavity lining faces inward toward bag interior
        indices.push(a, b, e);
        indices.push(e, b, d);
      } else {
        // Outer shell faces outward
        indices.push(a, e, b);
        indices.push(e, d, b);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the independent sculpted BagFlap geometry with top curve over the gusset,
 * draped front panel, softly rounded bottom hem, subtle natural creases, and thickness.
 * Pivoted around top-inner edge (0, 0, 0).
 */
function buildSculptedFlapGeometry(
  widthZ: number,
  topDepthX: number,
  frontDropY: number,
  thickness: number
): THREE.BufferGeometry {
  const uSegs = 26; // across Z width
  const vSegs = 20; // along wrap profile from hinge (0) -> top arch -> front drop hem (1)

  const profileSample = (v: number): { x: number; y: number; nx: number; ny: number } => {
    // 0..0.38 arches across top opening (0 -> -topDepthX), 0.38..1.0 drapes down front
    if (v <= 0.38) {
      const k = v / 0.38;
      const arch = Math.sin(k * Math.PI);
      const x = -topDepthX * (k + 0.03 * Math.sin(k * Math.PI * 0.5));
      const y = 0.011 * arch + 0.002 * (1 - k);
      const nx = -0.35 * Math.sin(k * Math.PI * 0.5);
      const ny = 1.0 - 0.45 * k;
      const len = Math.hypot(nx, ny) || 1;
      return { x, y, nx: nx / len, ny: ny / len };
    } else {
      const k = (v - 0.38) / 0.62;
      // Gentle drape curve down the front outer face (-X)
      const x = -topDepthX - 0.008 * Math.sin(k * Math.PI * 0.85) + 0.003 * k;
      const y = -frontDropY * k;
      return { x, y, nx: -1, ny: 0 };
    }
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const gridStride = (vSegs + 1) * (uSegs + 1);

  // Layer 0 = outer fabric surface, Layer 1 = inner flap lining surface
  for (let layer = 0; layer < 2; layer++) {
    const sign = layer === 0 ? 1 : -1;
    for (let iv = 0; iv <= vSegs; iv++) {
      const v = iv / vSegs;
      const p = profileSample(v);
      // Taper lower flap corners smoothly into a messenger-flap rounded hem
      const dropK = Math.max(0, (v - 0.42) / 0.58);
      const hemCurve = Math.pow(dropK, 2.2);

      for (let iu = 0; iu <= uSegs; iu++) {
        const uNorm = iu / uSegs; // 0..1
        const uCentered = uNorm * 2 - 1; // -1..+1
        const cornerRound = Math.pow(Math.abs(uCentered), 3.4);

        const halfW = (widthZ * 0.5) * (1 - 0.045 * dropK * cornerRound);
        const z = uCentered * halfW;
        const yHemLift = 0.019 * hemCurve * cornerRound;

        // Subtle natural fabric drape ripples across the flap face
        const drapeFold =
          (Math.sin(uCentered * Math.PI * 1.8 + v * 2.4) * 0.0022 +
            Math.cos(uCentered * Math.PI * 3.1 - 0.6) * 0.0011) *
          Math.sin(dropK * Math.PI);

        const offset = sign * (thickness * 0.5);
        const x = p.x + p.nx * offset + (layer === 0 ? -drapeFold : -drapeFold * 0.6);
        const y = p.y + yHemLift + p.ny * offset;

        positions.push(x, y, z);
        uvs.push(uNorm * 1.4, v * 1.4);
      }
    }
  }

  // Front & back faces
  for (let iv = 0; iv < vSegs; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const a0 = iv * (uSegs + 1) + iu;
      const b0 = a0 + (uSegs + 1);
      const c0 = b0 + 1;
      const d0 = a0 + 1;
      indices.push(a0, b0, d0, d0, b0, c0);

      const a1 = gridStride + a0;
      const b1 = gridStride + b0;
      const c1 = gridStride + c0;
      const d1 = gridStride + d0;
      indices.push(a1, d1, b1, d1, c1, b1);
    }
  }

  // Stitch perimeter borders between outer and inner layer (no open seams!)
  const stitchEdge = (ringA: number[], ringB: number[], flip: boolean) => {
    for (let i = 0; i < ringA.length - 1; i++) {
      const a0 = ringA[i];
      const a1 = ringA[i + 1];
      const b0 = ringB[i];
      const b1 = ringB[i + 1];
      if (!flip) {
        indices.push(a0, b0, a1, a1, b0, b1);
      } else {
        indices.push(a0, a1, b0, a1, b1, b0);
      }
    }
  };

  const frontBottom: number[] = [];
  const backBottom: number[] = [];
  const frontTop: number[] = [];
  const backTop: number[] = [];
  for (let iu = 0; iu <= uSegs; iu++) {
    frontTop.push(iu);
    backTop.push(gridStride + iu);
    frontBottom.push(vSegs * (uSegs + 1) + iu);
    backBottom.push(gridStride + vSegs * (uSegs + 1) + iu);
  }
  stitchEdge(frontBottom, backBottom, false);
  stitchEdge(frontTop, backTop, true);

  const frontLeft: number[] = [];
  const backLeft: number[] = [];
  const frontRight: number[] = [];
  const backRight: number[] = [];
  for (let iv = 0; iv <= vSegs; iv++) {
    frontLeft.push(iv * (uSegs + 1));
    backLeft.push(gridStride + iv * (uSegs + 1));
    frontRight.push(iv * (uSegs + 1) + uSegs);
    backRight.push(gridStride + iv * (uSegs + 1) + uSegs);
  }
  stitchEdge(frontLeft, backLeft, true);
  stitchEdge(frontRight, backRight, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

interface RibbonControlPoint {
  pos: THREE.Vector3;
  outward: THREE.Vector3;
}

/**
 * Builds a continuous flat 3D webbing ribbon along a body-contour curve with explicit
 * outward anatomical normals so the ~4cm strap always lies flat against shoulder, chest, and back.
 */
function buildFlatStrapRibbonGeometry(
  controlPoints: RibbonControlPoint[],
  width: number,
  thickness: number,
  segments = 96
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(
    controlPoints.map((p) => p.pos),
    false,
    'catmullrom',
    0.45
  );

  // Interpolate outward anatomical normal smoothly along the same spline
  const normalCurve = new THREE.CatmullRomCurve3(
    controlPoints.map((p) => p.outward),
    false,
    'catmullrom',
    0.45
  );

  // 6-point rounded flat strap cross-section in (binormal B, normal N)
  const hw = width * 0.5;
  const ht = thickness * 0.5;
  const profile: Array<[number, number]> = [
    [-hw, 0],
    [-hw * 0.88, ht],
    [hw * 0.88, ht],
    [hw, 0],
    [hw * 0.88, -ht],
    [-hw * 0.88, -ht],
  ];
  const pLen = profile.length;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const tangent = new THREE.Vector3();
  const nHint = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const vPos = new THREE.Vector3();

  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const center = curve.getPointAt(u);
    curve.getTangentAt(u, tangent).normalize();
    normalCurve.getPointAt(u, nHint).normalize();

    // Project nHint orthogonal to tangent so strap stays flush against torso contour
    normal.copy(nHint).addScaledVector(tangent, -nHint.dot(tangent));
    if (normal.lengthSq() < 1e-5) {
      normal.set(0, 1, 0);
    }
    normal.normalize();
    binormal.crossVectors(tangent, normal).normalize();

    for (let j = 0; j <= pLen; j++) {
      const [bOff, nOff] = profile[j % pLen];
      vPos.copy(center).addScaledVector(binormal, bOff).addScaledVector(normal, nOff);
      positions.push(vPos.x, vPos.y, vPos.z);
      uvs.push(j / pLen, u * 16);
    }
  }

  const cols = pLen + 1;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < pLen; j++) {
      const a = i * cols + j;
      const b = a + cols;
      const c = b + 1;
      const d = a + 1;
      indices.push(a, d, b, d, c, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createSideReleaseBuckle(
  polymerMat: THREE.Material,
  trackG: <T extends THREE.BufferGeometry>(g: T) => T
): { upperMale: THREE.Group; lowerFemale: THREE.Group } {
  const upperMale = new THREE.Group();
  const lowerFemale = new THREE.Group();

  // Lower female receiver housing (beveled matte polymer sleeve)
  const housingShape = new THREE.Shape();
  const w = 0.032;
  const h = 0.026;
  const r = 0.004;
  housingShape.moveTo(-w / 2 + r, -h / 2);
  housingShape.lineTo(w / 2 - r, -h / 2);
  housingShape.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  housingShape.lineTo(w / 2, h / 2 - r);
  housingShape.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  housingShape.lineTo(-w / 2 + r, h / 2);
  housingShape.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  housingShape.lineTo(-w / 2, -h / 2 + r);
  housingShape.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);

  const fGeo = trackG(
    new THREE.ExtrudeGeometry(housingShape, {
      depth: 0.009,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.0015,
      bevelThickness: 0.0015,
    })
  );
  fGeo.center();
  fGeo.rotateY(Math.PI / 2);
  const fMesh = new THREE.Mesh(fGeo, polymerMat);
  fMesh.castShadow = true;
  lowerFemale.add(fMesh);

  // Upper male latch + side-release tabs
  const maleShape = new THREE.Shape();
  const mw = 0.028;
  const mh = 0.017;
  maleShape.moveTo(-mw / 2 + 0.003, -mh / 2);
  maleShape.lineTo(mw / 2 - 0.003, -mh / 2);
  maleShape.quadraticCurveTo(mw / 2, -mh / 2, mw / 2, -mh / 2 + 0.003);
  maleShape.lineTo(mw / 2, mh / 2 - 0.003);
  maleShape.quadraticCurveTo(mw / 2, mh / 2, mw / 2 - 0.003, mh / 2);
  maleShape.lineTo(-mw / 2 + 0.003, mh / 2);
  maleShape.quadraticCurveTo(-mw / 2, mh / 2, -mw / 2, mh / 2 - 0.003);
  maleShape.lineTo(-mw / 2, -mh / 2 + 0.003);
  maleShape.quadraticCurveTo(-mw / 2, -mh / 2, -mw / 2 + 0.003, -mh / 2);

  const mGeo = trackG(
    new THREE.ExtrudeGeometry(maleShape, {
      depth: 0.0085,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.0012,
      bevelThickness: 0.0012,
    })
  );
  mGeo.center();
  mGeo.rotateY(Math.PI / 2);
  const mMesh = new THREE.Mesh(mGeo, polymerMat);
  mMesh.castShadow = true;
  upperMale.add(mMesh);

  return { upperMale, lowerFemale };
}

export interface CrossbodyBagRig {
  bagPivot: THREE.Group;
  flapPivot: THREE.Group;
  strapGroup: THREE.Group;
  bagBookSlot: THREE.Object3D;
  BagBody: THREE.Group;
  BagFlap: THREE.Group;
  BagStrap: THREE.Group;
  BagBuckles: THREE.Group;
  BagInterior: THREE.Group;
  updateSway: (
    dt: number,
    forwardAccel: number,
    turnRate: number,
    strideBounce: number,
    speed: number
  ) => void;
  setFlapOpenAmount: (open01: number) => void;
  dispose: () => void;
}

export function attachCrossbodyBag(
  hipsBone: THREE.Object3D,
  spine2Bone: THREE.Object3D,
  maxAnisotropy: number,
  variant: 'player' | 'companion' = 'player'
): CrossbodyBagRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  const nylonTex = createMessengerNylonTextures(maxAnisotropy);
  const webbingTex = createWebbingTexture(maxAnisotropy);
  disposables.push(nylonTex.map, nylonTex.bumpMap, nylonTex.roughnessMap, webbingTex);

  // Matte black ballistic nylon/canvas (zero plastic/metallic shine)
  const fabricMat = trackM(
    new THREE.MeshStandardMaterial({
      map: nylonTex.map,
      bumpMap: nylonTex.bumpMap,
      bumpScale: 0.0022,
      roughnessMap: nylonTex.roughnessMap,
      roughness: 0.91,
      metalness: 0.0,
      envMapIntensity: 0.25,
    })
  );

  const interiorMat = trackM(
    new THREE.MeshStandardMaterial({
      map: nylonTex.map,
      color: 0x242830,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.18,
    })
  );

  const webbingMat = trackM(
    new THREE.MeshStandardMaterial({
      map: webbingTex,
      bumpMap: nylonTex.bumpMap,
      bumpScale: 0.0014,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.24,
    })
  );

  const seamPipingMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0x1e2127,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 0.25,
    })
  );

  const polymerBuckleMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0x22252c,
      roughness: 0.54,
      metalness: 0.12,
      envMapIntensity: 0.35,
    })
  );

  const gunmetalHardwareMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0x2c313a,
      roughness: 0.44,
      metalness: 0.42,
      envMapIntensity: 0.45,
    })
  );

  // Anatomical dimensions: 32 cm wide (Z), 25 cm tall (Y), 10 cm deep (X)
  const BAG_W = 0.32;
  const BAG_H = 0.25;
  const BAG_D = 0.10;
  const WALL_T = 0.007;

  // Individual calibration per missionary on the RIGHT HIP (-X side)
  const isCompanion = variant === 'companion';
  const basePos = isCompanion
    ? new THREE.Vector3(-0.18, -0.026, -0.06)
    : new THREE.Vector3(-0.178, -0.022, -0.052);
  const restRot = isCompanion
    ? { x: -0.045, y: 0.075, z: -0.084 }
    : { x: -0.035, y: 0.055, z: -0.074 };

  // Pelvis anchor (Hips bone)
  const bagPivot = new THREE.Group();
  bagPivot.name = 'MessengerBagPivot';
  bagPivot.position.copy(basePos);
  bagPivot.rotation.set(restRot.x, restRot.y, restRot.z);
  hipsBone.add(bagPivot);

  // =========================================================================
  // 1. BagBody (sculpted hollow horizontal shell, piping seams, front pocket)
  // =========================================================================
  const BagBody = new THREE.Group();
  BagBody.name = 'BagBody';
  bagPivot.add(BagBody);

  const outerShellGeo = trackG(buildSculptedBagShellGeometry(BAG_W, BAG_H, BAG_D, WALL_T, false));
  const outerShell = new THREE.Mesh(outerShellGeo, fabricMat);
  outerShell.castShadow = true;
  outerShell.receiveShadow = true;
  BagBody.add(outerShell);

  // Raised perimeter piping along outer & inner rounded gusset edges
  for (const pipeX of [-BAG_D + 0.008, -0.008]) {
    const pts: THREE.Vector3[] = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      const z = THREE.MathUtils.lerp(-BAG_W * 0.48, BAG_W * 0.48, k);
      const cornerDrop = Math.pow(Math.abs(k * 2 - 1), 3.4);
      const y = -BAG_H * 0.94 + 0.042 * cornerDrop;
      pts.push(new THREE.Vector3(pipeX, y, z));
    }
    // Side risers up to top collar
    const seamCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(pipeX, -0.015, -BAG_W * 0.48),
      ...pts,
      new THREE.Vector3(pipeX, -0.015, BAG_W * 0.48),
    ]);
    const pipeMesh = new THREE.Mesh(
      trackG(new THREE.TubeGeometry(seamCurve, 44, 0.0028, 6, false)),
      seamPipingMat
    );
    BagBody.add(pipeMesh);
  }

  // Sculpted recessed outer zippered pocket beneath the flap
  const pocketShellGeo = trackG(buildSculptedBagShellGeometry(0.245, 0.135, 0.014, 0.003, false));
  const pocketMesh = new THREE.Mesh(pocketShellGeo, fabricMat);
  pocketMesh.position.set(-BAG_D + 0.003, -0.088, 0);
  pocketMesh.castShadow = true;
  pocketMesh.receiveShadow = true;
  BagBody.add(pocketMesh);

  // Horizontal matte zipper welt, teeth track, and cord pull tab
  const zipperCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-BAG_D - 0.007, -0.095, -0.11),
    new THREE.Vector3(-BAG_D - 0.01, -0.094, 0),
    new THREE.Vector3(-BAG_D - 0.007, -0.095, 0.11),
  ]);
  const zipperTrack = new THREE.Mesh(
    trackG(new THREE.TubeGeometry(zipperCurve, 18, 0.0026, 6, false)),
    gunmetalHardwareMat
  );
  BagBody.add(zipperTrack);

  const zipperSlider = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.006, 0.009, 0.011)),
    gunmetalHardwareMat
  );
  zipperSlider.position.set(-BAG_D - 0.01, -0.095, 0.072);
  BagBody.add(zipperSlider);

  const zipperPullCord = new THREE.Mesh(
    trackG(new THREE.CylinderGeometry(0.0018, 0.0022, 0.022, 6)),
    webbingMat
  );
  zipperPullCord.position.set(-BAG_D - 0.012, -0.107, 0.072);
  zipperPullCord.rotation.z = -0.14;
  BagBody.add(zipperPullCord);

  // Side nylon webbing strap-anchor loops on upper front/rear gussets
  for (const zSign of [-1, 1]) {
    const anchorTab = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.024, 0.042, 0.008)),
      webbingMat
    );
    anchorTab.position.set(-BAG_D * 0.5, -0.026, zSign * (BAG_W * 0.495));
    anchorTab.rotation.x = zSign * 0.06;
    BagBody.add(anchorTab);
  }

  // Lower anchor webbing straps for the front flap buckles
  for (const zSign of [-1, 1]) {
    const lowerStrap = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.006, 0.065, 0.024)),
      webbingMat
    );
    lowerStrap.position.set(-BAG_D - 0.007, -0.198, zSign * 0.088);
    BagBody.add(lowerStrap);
  }

  // =========================================================================
  // 2. BagInterior (hollow lined compartment + divider + Book of Mormon slot)
  // =========================================================================
  const BagInterior = new THREE.Group();
  BagInterior.name = 'BagInterior';
  bagPivot.add(BagInterior);

  const innerLiningGeo = trackG(buildSculptedBagShellGeometry(BAG_W, BAG_H, BAG_D, WALL_T, true));
  const innerLining = new THREE.Mesh(innerLiningGeo, interiorMat);
  innerLining.receiveShadow = true;
  BagInterior.add(innerLining);

  // Soft padded interior divider separating main compartment
  const dividerMesh = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.005, 0.185, 0.282)),
    interiorMat
  );
  dividerMesh.position.set(-0.032, -0.132, 0);
  BagInterior.add(dividerMesh);

  // Physical compartment space >= 0.285 x 0.225 x 0.075 (comfortably fits 20.5 x 14.2 x 2.8cm Book of Mormon)
  const bagBookSlot = new THREE.Object3D();
  bagBookSlot.name = 'BagBookSlot';
  bagBookSlot.position.set(-0.058, -0.125, 0);
  bagBookSlot.rotation.set(0, Math.PI / 2, Math.PI / 2);
  BagInterior.add(bagBookSlot);

  // =========================================================================
  // 3. BagFlap (independent sculpted flap with functional top hinge pivot)
  // =========================================================================
  const flapPivot = new THREE.Group();
  flapPivot.name = 'BagFlapPivot';
  flapPivot.position.set(-0.005, -0.004, 0); // Top-inner hinge edge
  bagPivot.add(flapPivot);

  const BagFlap = new THREE.Group();
  BagFlap.name = 'BagFlap';
  flapPivot.add(BagFlap);

  const flapGeo = trackG(buildSculptedFlapGeometry(BAG_W + 0.006, BAG_D + 0.002, 0.174, 0.006));
  const flapMesh = new THREE.Mesh(flapGeo, fabricMat);
  flapMesh.castShadow = true;
  flapMesh.receiveShadow = true;
  BagFlap.add(flapMesh);

  // Flap top-to-front vertical compression webbing straps
  for (const zSign of [-1, 1]) {
    const zPos = zSign * 0.088;
    const flapStrapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.012, 0.005, zPos),
      new THREE.Vector3(-BAG_D * 0.55, 0.014, zPos),
      new THREE.Vector3(-BAG_D - 0.006, 0.001, zPos),
      new THREE.Vector3(-BAG_D - 0.01, -0.085, zPos),
      new THREE.Vector3(-BAG_D - 0.006, -0.168, zPos),
    ]);
    const flapStrapGeo = trackG(
      buildFlatStrapRibbonGeometry(
        flapStrapCurve.getPoints(8).map((p, idx) => ({
          pos: p,
          outward: idx < 2 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(-1, 0, 0),
        })),
        0.023,
        0.0035,
        24
      )
    );
    const flapStrap = new THREE.Mesh(flapStrapGeo, webbingMat);
    flapStrap.castShadow = true;
    BagFlap.add(flapStrap);
  }

  // =========================================================================
  // 4. BagBuckles (matte side-release buckles, D-rings, strap adjuster)
  // =========================================================================
  const BagBuckles = new THREE.Group();
  BagBuckles.name = 'BagBuckles';
  bagPivot.add(BagBuckles);

  // Synced sub-group inside BagBuckles so upper buckle halves rotate cleanly with flapPivot
  const flapBuckleFollowPivot = new THREE.Group();
  flapBuckleFollowPivot.position.copy(flapPivot.position);
  BagBuckles.add(flapBuckleFollowPivot);

  for (const zSign of [-1, 1]) {
    const { upperMale, lowerFemale } = createSideReleaseBuckle(polymerBuckleMat, trackG);
    lowerFemale.position.set(-BAG_D - 0.009, -0.178, zSign * 0.088);
    BagBuckles.add(lowerFemale);

    upperMale.position.set(-BAG_D - 0.005, -0.162, zSign * 0.088);
    flapBuckleFollowPivot.add(upperMale);

    // Side gusset D-rings & swivel snap hooks connecting strap to bag corners
    const dRing = new THREE.Mesh(
      trackG(new THREE.TorusGeometry(0.013, 0.0028, 6, 14)),
      gunmetalHardwareMat
    );
    dRing.rotation.y = Math.PI / 2;
    dRing.position.set(-BAG_D * 0.5, -0.004, zSign * (BAG_W * 0.495));
    BagBuckles.add(dRing);

    const swivelClip = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.006, 0.007, 0.022, 8)),
      polymerBuckleMat
    );
    swivelClip.position.set(-BAG_D * 0.5, 0.015, zSign * (BAG_W * 0.495));
    BagBuckles.add(swivelClip);
  }

  // =========================================================================
  // 5. BagStrap (continuous flat ~4 cm wide ribbon attached to Spine2)
  //    Passes over LEFT shoulder (+X), diagonally across chest & back to RIGHT hip (-X)
  // =========================================================================
  const BagStrap = new THREE.Group();
  BagStrap.name = 'BagStrap';
  spine2Bone.add(BagStrap);

  // Subtle per-character wrap calibration matching each variant's hip anchor
  const sOff = isCompanion ? 0.003 : 0;
  const zBagShift = isCompanion ? -0.008 : 0;

  const strapControlPoints: RibbonControlPoint[] = [
    // Start directly inside RIGHT hip front swivel clip (-X, -Y, +Z)
    {
      pos: new THREE.Vector3(-0.219, -0.348, 0.109 + zBagShift),
      outward: new THREE.Vector3(-0.96, 0.04, 0.28),
    },
    // Right lower waist front
    {
      pos: new THREE.Vector3(-0.176, -0.258, 0.107 + zBagShift * 0.5),
      outward: new THREE.Vector3(-0.82, 0.02, 0.57),
    },
    // Right lower chest / ribcage
    {
      pos: new THREE.Vector3(-0.102, -0.142, 0.125),
      outward: new THREE.Vector3(-0.52, 0.0, 0.85),
    },
    // Mid sternum (passes cleanly on top of shirt/tie surface without clipping)
    {
      pos: new THREE.Vector3(-0.02, -0.03, 0.133),
      outward: new THREE.Vector3(-0.06, 0.02, 0.99),
    },
    // Upper chest center-left (clears collar & nametag at +0.088,-0.052,+0.123)
    {
      pos: new THREE.Vector3(0.036, 0.052, 0.118),
      outward: new THREE.Vector3(0.14, 0.16, 0.97),
    },
    // Left clavicle front
    {
      pos: new THREE.Vector3(0.094, 0.122, 0.078),
      outward: new THREE.Vector3(0.32, 0.4, 0.86),
    },
    // LEFT SHOULDER CREST (+X, well clear of neck and left arm)
    {
      pos: new THREE.Vector3(0.118 + sOff, 0.197, -0.025),
      outward: new THREE.Vector3(0.14, 0.98, -0.1),
    },
    // Left upper trap back
    {
      pos: new THREE.Vector3(0.098 + sOff, 0.142, -0.144),
      outward: new THREE.Vector3(0.24, 0.45, -0.86),
    },
    // Left scapula / shoulder blade (clears -0.150 mesh depth)
    {
      pos: new THREE.Vector3(0.044, 0.028, -0.165),
      outward: new THREE.Vector3(0.18, 0.08, -0.98),
    },
    // Mid back
    {
      pos: new THREE.Vector3(-0.056, -0.118, -0.145),
      outward: new THREE.Vector3(-0.25, 0.0, -0.97),
    },
    // Right lower back
    {
      pos: new THREE.Vector3(-0.162, -0.258, -0.142 + zBagShift * 0.5),
      outward: new THREE.Vector3(-0.78, 0.0, -0.62),
    },
    // End directly inside RIGHT hip rear swivel clip (-X, -Y, -Z)
    {
      pos: new THREE.Vector3(-0.236, -0.358, -0.207 + zBagShift),
      outward: new THREE.Vector3(-0.94, 0.04, -0.34),
    },
  ];

  // Continuous ~4 cm wide flat nylon crossbody strap
  const strapGeo = trackG(buildFlatStrapRibbonGeometry(strapControlPoints, 0.04, 0.0055, 96));
  const strapMesh = new THREE.Mesh(strapGeo, webbingMat);
  strapMesh.castShadow = true;
  strapMesh.receiveShadow = true;
  BagStrap.add(strapMesh);

  // Softly contoured shoulder pad sleeve resting cleanly over Left Shoulder (+X)
  const shoulderPadPts = strapControlPoints.slice(4, 9);
  const shoulderPadGeo = trackG(buildFlatStrapRibbonGeometry(shoulderPadPts, 0.048, 0.011, 28));
  const shoulderPad = new THREE.Mesh(shoulderPadGeo, fabricMat);
  shoulderPad.castShadow = true;
  shoulderPad.receiveShadow = true;
  BagStrap.add(shoulderPad);

  // Discreet matte triglide strap adjuster buckle mounted on chest segment of BagStrap
  const triglide = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.048, 0.022, 0.009)),
    polymerBuckleMat
  );
  triglide.position.set(-0.068, -0.095, 0.131);
  triglide.rotation.set(0.06, -0.42, 0.56);
  BagStrap.add(triglide);

  // Attach triglide inside BagBuckles visually? Keeping it inside BagStrap ensures it rides Spine2.
  // Both BagBuckles and BagStrap remain distinct organized components.

  let swayPitch = 0;
  let swayRoll = restRot.z;

  return {
    bagPivot,
    flapPivot,
    strapGroup: BagStrap,
    bagBookSlot,
    BagBody,
    BagFlap,
    BagStrap,
    BagBuckles,
    BagInterior,
    updateSway: (dt, forwardAccel, turnRate, strideBounce, speed) => {
      const moveWeight = Math.min(speed / 2.2, 1);
      // Subtle damped fore-aft swing & outward hip bounce (clamped safely so it never flips or clips thigh)
      const targetPitch = THREE.MathUtils.clamp(
        restRot.x - forwardAccel * 0.024 + Math.sin(strideBounce) * 0.022 * moveWeight,
        restRot.x - 0.09,
        restRot.x + 0.09
      );
      const targetRoll = THREE.MathUtils.clamp(
        restRot.z + turnRate * 0.026 - Math.abs(Math.cos(strideBounce * 0.5)) * 0.022 * moveWeight,
        restRot.z - 0.08,
        -0.025 // Never swings inward past -0.025 rad into the right thigh
      );
      swayPitch = THREE.MathUtils.damp(swayPitch, targetPitch, 8.5, dt);
      swayRoll = THREE.MathUtils.damp(swayRoll, targetRoll, 8.5, dt);
      bagPivot.rotation.set(swayPitch, restRot.y, swayRoll);
    },
    setFlapOpenAmount: (open01) => {
      // Hinge opens flap outward (-X) and upward (+Y) cleanly via negative Z rotation
      const angle = -THREE.MathUtils.clamp(open01, 0, 1) * 1.18;
      flapPivot.rotation.z = angle;
      flapBuckleFollowPivot.rotation.z = angle;
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

function createBookCoverTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(512, 700);
  ctx.fillStyle = '#0e2447';
  ctx.fillRect(0, 0, 512, 700);

  let seed = 42;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 6500; i++) {
    const x = rnd() * 512;
    const y = rnd() * 700;
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 2.5, 2.5);
  }

  ctx.strokeStyle = '#d9b555';
  ctx.lineWidth = 5;
  ctx.strokeRect(28, 28, 456, 644);
  ctx.lineWidth = 2;
  ctx.strokeRect(40, 40, 432, 620);

  ctx.fillStyle = '#e8c766';
  ctx.textAlign = 'center';
  ctx.font = 'bold 46px Georgia, serif';
  ctx.fillText('O LIVRO DE', 256, 158);
  ctx.font = 'bold 58px Georgia, serif';
  ctx.fillText('MÓRMON', 256, 226);

  ctx.fillStyle = '#d2ae4e';
  ctx.fillRect(145, 258, 222, 3);

  ctx.font = '600 22px Georgia, serif';
  ctx.fillText('OUTRO TESTAMENTO DE', 256, 560);
  ctx.fillText('JESUS CRISTO', 256, 592);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

function createPagesTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(128, 256);
  ctx.fillStyle = '#eee7d5';
  ctx.fillRect(0, 0, 128, 256);
  for (let x = 4; x < 128; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(135,122,102,0.28)' : 'rgba(165,152,132,0.16)';
    ctx.fillRect(x, 0, 1.5, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

export interface BookOfMormonRig {
  mesh: THREE.Group;
  handMount: THREE.Group;
  dispose: () => void;
}

export function createBookOfMormon(
  rightHandBone: THREE.Object3D,
  maxAnisotropy: number
): BookOfMormonRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  const coverTex = createBookCoverTexture(maxAnisotropy);
  const pagesTex = createPagesTexture(maxAnisotropy);
  disposables.push(coverTex, pagesTex);

  const frontCoverMat = trackM(
    new THREE.MeshStandardMaterial({
      map: coverTex,
      roughness: 0.58,
      metalness: 0.08,
    })
  );
  const navyMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0x0e2447,
      roughness: 0.62,
      metalness: 0.06,
    })
  );
  const pagesMat = trackM(
    new THREE.MeshStandardMaterial({
      map: pagesTex,
      roughness: 0.85,
      metalness: 0.0,
    })
  );

  // Realistic missionary Book of Mormon: 14.2cm wide x 20.5cm tall x 2.8cm thick
  const W = 0.142;
  const H = 0.205;
  const T = 0.028;

  const bookGroup = new THREE.Group();

  // Inner cream paper page block
  const pagesMesh = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(W - 0.008, H - 0.008, T - 0.006)),
    pagesMat
  );
  pagesMesh.castShadow = true;
  pagesMesh.receiveShadow = true;
  bookGroup.add(pagesMesh);

  // Front hardcover
  const frontBoard = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(W, H, 0.0035)),
    [navyMat, navyMat, navyMat, navyMat, frontCoverMat, navyMat]
  );
  frontBoard.position.z = T * 0.5 - 0.00175;
  frontBoard.castShadow = true;
  bookGroup.add(frontBoard);

  // Back hardcover
  const backBoard = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(W, H, 0.0035)),
    navyMat
  );
  backBoard.position.z = -T * 0.5 + 0.00175;
  backBoard.castShadow = true;
  bookGroup.add(backBoard);

  // Spine
  const spineBoard = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.0045, H, T)),
    navyMat
  );
  spineBoard.position.x = -W * 0.5 + 0.002;
  spineBoard.castShadow = true;
  bookGroup.add(spineBoard);

  // Gold spine title stripe
  const goldMat = trackM(
    new THREE.MeshStandardMaterial({ color: 0xe2c060, roughness: 0.35, metalness: 0.72 })
  );
  const spineAccent = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.005, 0.085, 0.008)),
    goldMat
  );
  spineAccent.position.set(-W * 0.5 + 0.0018, 0.015, 0);
  bookGroup.add(spineAccent);

  // Hand attachment mount inside RightHand bone
  const handMount = new THREE.Group();
  // Positioned cleanly against palm & curled fingers so fingers wrap around spine/edge
  handMount.position.set(0.018, 0.072, 0.025);
  handMount.rotation.set(0.15, Math.PI * 0.42, -0.22);
  rightHandBone.add(handMount);
  handMount.add(bookGroup);

  return {
    mesh: bookGroup,
    handMount,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

export function attachWristwatch(leftHandBone: THREE.Object3D): () => void {
  const bandGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.018, 12);
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.7 });
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.set(0, -0.014, 0);
  leftHandBone.add(band);

  const dialGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.008, 12);
  const dialMat = new THREE.MeshStandardMaterial({ color: 0xd0d6de, roughness: 0.25, metalness: 0.8 });
  const dial = new THREE.Mesh(dialGeo, dialMat);
  dial.rotation.z = Math.PI / 2;
  dial.position.set(-0.032, -0.014, 0.004);
  leftHandBone.add(dial);

  return () => {
    bandGeo.dispose();
    bandMat.dispose();
    dialGeo.dispose();
    dialMat.dispose();
  };
}

// ============================================================================
// AAA 3D Missionary Uniform Rig:
// 1. 3D Folded Dress Collar, Button Placket + 3D Buttons, Left Pocket, 3D Nametag
// 2. 3D Windsor Knot + Jacquard Tie with Damped Pendulum Physics
// 3. 3D Dual-Strap Black Canvas Backpack with Ergonomic Straps & Bounce Physics
// 4. 3D Leather-Bound Scriptures in Left Hand (auto-hidden when riding bike)
// ============================================================================

export interface MissionaryShirtAndTieOptions {
  surname: string;
  tieColor: string;
  tieStripeColor: string;
}

export interface MissionaryShirtAndTieRig {
  group: THREE.Group;
  tiePivot: THREE.Group;
  updateTieSway: (
    dt: number,
    forwardAccel: number,
    turnRate: number,
    strideBounce: number,
    speed: number
  ) => void;
  dispose: () => void;
}

function createTieFabricTextures(
  tieColor: string,
  stripeColor: string,
  maxAnisotropy: number
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const [c, ctx] = createCanvas(256, 512);
  ctx.fillStyle = tieColor;
  ctx.fillRect(0, 0, 256, 512);

  // Diagonal rep-silk stripes + subtle edge shading
  ctx.strokeStyle = stripeColor;
  ctx.lineWidth = 10;
  for (let y = -180; y < 700; y += 46) {
    ctx.beginPath();
    ctx.moveTo(-20, y);
    ctx.lineTo(276, y + 180);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 3;
  for (let y = -170; y < 700; y += 46) {
    ctx.beginPath();
    ctx.moveTo(-20, y);
    ctx.lineTo(276, y + 180);
    ctx.stroke();
  }

  // Woven micro-rib bump
  const [bc, bctx] = createCanvas(128, 128);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, 128, 128);
  for (let y = -128; y < 256; y += 4) {
    bctx.strokeStyle = '#9a9a9a';
    bctx.lineWidth = 1.6;
    bctx.beginPath();
    bctx.moveTo(0, y);
    bctx.lineTo(128, y + 80);
    bctx.stroke();
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = Math.min(maxAnisotropy || 1, 8);
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bc);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(3, 8);
  bumpMap.anisotropy = Math.min(maxAnisotropy || 1, 8);
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

function createNametagCanvasTexture(surname: string, maxAnisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = createCanvas(320, 140);
  ctx.fillStyle = '#111318';
  ctx.fillRect(0, 0, 320, 140);
  ctx.strokeStyle = '#edf1f7';
  ctx.lineWidth = 7;
  ctx.strokeRect(6, 6, 308, 128);

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = 'bold 37px sans-serif';
  ctx.fillText(`ÉLDER ${surname.toUpperCase()}`, 160, 56);

  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.fillRect(34, 70, 252, 3);

  ctx.font = 'bold 17px sans-serif';
  ctx.fillText('A IGREJA DE JESUS CRISTO', 160, 96);
  ctx.font = '14.5px sans-serif';
  ctx.fillText('DOS SANTOS DOS ÚLTIMOS DIAS', 160, 118);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(maxAnisotropy || 1, 8);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds sculpted 3D dress shirt collar, center button placket + 3D buttons,
 * 3D left pocket, beveled 3D nametag plaque, and 3D Windsor knot + tie with pendulum physics.
 * Anchored cleanly onto Spine2 bone.
 */
export function attachMissionaryShirtAndTie(
  spine2Bone: THREE.Object3D,
  options: MissionaryShirtAndTieOptions,
  maxAnisotropy: number,
  resourceTracker?: ResourceTracker
): MissionaryShirtAndTieRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  const uniformPbr = getSharedUniformPbrPack(resourceTracker, maxAnisotropy);
  const cottonBump = uniformPbr.cottonBump;
  if (!resourceTracker) {
    disposables.push(cottonBump);
  }
  const { map: tieMap, bumpMap: tieBump } = createTieFabricTextures(
    options.tieColor,
    options.tieStripeColor,
    maxAnisotropy
  );
  const badgeTex = createNametagCanvasTexture(options.surname, maxAnisotropy);
  disposables.push(tieMap, tieBump, badgeTex);

  const shirtCottonMat = trackM(
    new THREE.MeshPhysicalMaterial({
      color: 0xe3e6ec,
      bumpMap: cottonBump,
      bumpScale: 0.0014,
      roughness: 0.9,
      metalness: 0.0,
      sheen: 0.22,
      sheenRoughness: 0.75,
      sheenColor: new THREE.Color(0xdde3ec),
      envMapIntensity: 0.44,
    })
  );

  const buttonMat = trackM(
    new THREE.MeshPhysicalMaterial({
      color: 0xd4d8de,
      roughness: 0.32,
      metalness: 0.05,
      clearcoat: 0.55,
      clearcoatRoughness: 0.24,
      envMapIntensity: 0.65,
    })
  );

  const tieMat = trackM(
    new THREE.MeshPhysicalMaterial({
      map: tieMap,
      bumpMap: tieBump,
      bumpScale: 0.0016,
      roughness: 0.58,
      metalness: 0.02,
      sheen: 0.32,
      sheenRoughness: 0.55,
      sheenColor: new THREE.Color(options.tieStripeColor),
    })
  );

  const group = new THREE.Group();
  group.name = 'MissionaryShirt3DDetails';
  spine2Bone.add(group);

  // 1. Sculpted 3D Neck Collar Band + Left/Right Folded Collar Wings
  const collarBandGeo = trackG(
    new THREE.CylinderGeometry(0.059, 0.068, 0.026, 20, 1, true, Math.PI * 0.14, Math.PI * 1.72)
  );
  const collarBand = new THREE.Mesh(collarBandGeo, shirtCottonMat);
  collarBand.position.set(0, 0.162, -0.008);
  collarBand.rotation.x = 0.28;
  collarBand.castShadow = true;
  collarBand.receiveShadow = true;
  group.add(collarBand);

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.024);
  wingShape.lineTo(0.062, 0.018);
  wingShape.lineTo(0.052, -0.036);
  wingShape.quadraticCurveTo(0.022, -0.024, 0, -0.006);
  wingShape.closePath();

  const wingGeo = trackG(
    new THREE.ExtrudeGeometry(wingShape, {
      depth: 0.0045,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.0012,
      bevelThickness: 0.0012,
    })
  );

  for (const side of [-1, 1] as const) {
    const wing = new THREE.Mesh(wingGeo, shirtCottonMat);
    wing.position.set(side * 0.013, 0.146, 0.104);
    wing.scale.x = side;
    wing.rotation.set(-0.34, side * 0.56, side * -0.14);
    wing.castShadow = true;
    wing.receiveShadow = true;
    group.add(wing);
  }

  // 2. Sculpted 3D Button Placket + 5 Pearlescent 3D Buttons along front chest curve
  const placketPts = [
    new THREE.Vector3(0, 0.125, 0.114),
    new THREE.Vector3(0, 0.06, 0.141),
    new THREE.Vector3(0, 0.0, 0.153),
    new THREE.Vector3(0, -0.06, 0.156),
    new THREE.Vector3(0, -0.14, 0.148),
    new THREE.Vector3(0, -0.215, 0.136),
  ];
  const placketGeo = trackG(
    buildFlatStrapRibbonGeometry(
      placketPts.map((pos) => ({ pos, outward: new THREE.Vector3(0, 0, 1) })),
      0.025,
      0.0042,
      20
    )
  );
  const placketMesh = new THREE.Mesh(placketGeo, shirtCottonMat);
  placketMesh.castShadow = true;
  placketMesh.receiveShadow = true;
  group.add(placketMesh);

  const btnGeo = trackG(new THREE.CylinderGeometry(0.0052, 0.0052, 0.0032, 12));
  btnGeo.rotateX(Math.PI / 2);
  const buttonYPositions: Array<[number, number, number]> = [
    [0.055, 0.1435, -0.22],
    [-0.01, 0.155, -0.04],
    [-0.075, 0.1575, 0.06],
    [-0.14, 0.1505, 0.11],
    [-0.20, 0.140, 0.13],
  ];
  for (const [by, bz, rx] of buttonYPositions) {
    const btn = new THREE.Mesh(btnGeo, buttonMat);
    btn.position.set(0, by, bz);
    btn.rotation.x = rx;
    btn.castShadow = true;
    group.add(btn);
  }

  // 3. Sculpted 3D Left Chest Shirt Pocket (positioned at X = +0.074 so straps at +0.138 clear it)
  const pocketGroup = new THREE.Group();
  pocketGroup.position.set(0.074, -0.068, 0.137);
  pocketGroup.rotation.set(0.05, 0.25, -0.015);
  group.add(pocketGroup);

  const pocketShape = new THREE.Shape();
  pocketShape.moveTo(-0.036, 0.042);
  pocketShape.lineTo(0.036, 0.042);
  pocketShape.lineTo(0.036, -0.032);
  pocketShape.lineTo(0, -0.045);
  pocketShape.lineTo(-0.036, -0.032);
  pocketShape.closePath();

  const pocketGeo = trackG(
    new THREE.ExtrudeGeometry(pocketShape, {
      depth: 0.004,
      bevelEnabled: true,
      bevelSegments: 1,
      steps: 1,
      bevelSize: 0.001,
      bevelThickness: 0.001,
    })
  );
  const pocketMesh = new THREE.Mesh(pocketGeo, shirtCottonMat);
  pocketMesh.castShadow = true;
  pocketMesh.receiveShadow = true;
  pocketGroup.add(pocketMesh);

  const pocketHem = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.074, 0.012, 0.0055)),
    shirtCottonMat
  );
  pocketHem.position.set(0, 0.036, 0.003);
  pocketGroup.add(pocketHem);

  // 4. Sculpted 3D Beveled Official Nametag mounted above pocket
  const badgeShape = new THREE.Shape();
  const bw = 0.070;
  const bh = 0.031;
  const br = 0.0025;
  badgeShape.moveTo(-bw / 2 + br, -bh / 2);
  badgeShape.lineTo(bw / 2 - br, -bh / 2);
  badgeShape.quadraticCurveTo(bw / 2, -bh / 2, bw / 2, -bh / 2 + br);
  badgeShape.lineTo(bw / 2, bh / 2 - br);
  badgeShape.quadraticCurveTo(bw / 2, bh / 2, bw / 2 - br, bh / 2);
  badgeShape.lineTo(-bw / 2 + br, bh / 2);
  badgeShape.quadraticCurveTo(-bw / 2, bh / 2, -bw / 2, bh / 2 - br);
  badgeShape.lineTo(-bw / 2, -bh / 2 + br);
  badgeShape.quadraticCurveTo(-bw / 2, -bh / 2, -bw / 2 + br, -bh / 2);

  const badgeGeo = trackG(
    new THREE.ExtrudeGeometry(badgeShape, {
      depth: 0.0035,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.001,
      bevelThickness: 0.001,
    })
  );
  const badgeEdgeMat = trackM(
    new THREE.MeshStandardMaterial({ color: 0x181b22, roughness: 0.34, metalness: 0.25 })
  );
  const badgeFrontMat = trackM(
    new THREE.MeshStandardMaterial({ map: badgeTex, roughness: 0.26, metalness: 0.14 })
  );

  const badgeGroup = new THREE.Group();
  badgeGroup.position.set(0.074, -0.006, 0.143);
  badgeGroup.rotation.set(-0.07, 0.25, 0.015);
  group.add(badgeGroup);

  const badgeBacking = new THREE.Mesh(badgeGeo, badgeEdgeMat);
  badgeBacking.castShadow = true;
  badgeGroup.add(badgeBacking);

  const badgeFace = new THREE.Mesh(trackG(new THREE.PlaneGeometry(0.068, 0.0295)), badgeFrontMat);
  badgeFace.position.z = 0.0046;
  badgeGroup.add(badgeFace);

  // 5. 3D Windsor Knot + 3D Tie Blade with Damped Pendulum Physics
  const knotShape = new THREE.Shape();
  knotShape.moveTo(-0.016, 0.014);
  knotShape.lineTo(0.016, 0.014);
  knotShape.lineTo(0.011, -0.013);
  knotShape.lineTo(-0.011, -0.013);
  knotShape.closePath();
  const knotGeo = trackG(
    new THREE.ExtrudeGeometry(knotShape, {
      depth: 0.011,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.0025,
      bevelThickness: 0.0025,
    })
  );
  knotGeo.center();
  const knotMesh = new THREE.Mesh(knotGeo, tieMat);
  knotMesh.position.set(0, 0.142, 0.124);
  knotMesh.rotation.x = -0.27;
  knotMesh.castShadow = true;
  knotMesh.receiveShadow = true;
  group.add(knotMesh);

  const tiePivot = new THREE.Group();
  tiePivot.name = 'TiePendulumPivot';
  // Hinged right below Windsor knot, +0.018m forward to clear shirt chest and placket cleanly
  tiePivot.position.set(0, 0.130, 0.130);
  const restTiePitch = -0.235; // Angles forward (+Z) matching upper chest inclination (-Y)
  tiePivot.rotation.set(restTiePitch, 0, 0);
  group.add(tiePivot);

  // Tapered 3D tie blade geometry from (0,0,0) down to y = -0.285
  const tieShape = new THREE.Shape();
  tieShape.moveTo(-0.010, 0);
  tieShape.lineTo(0.010, 0);
  tieShape.lineTo(0.025, -0.245);
  tieShape.lineTo(0.0, -0.282);
  tieShape.lineTo(-0.025, -0.245);
  tieShape.closePath();

  const tieBladeGeo = trackG(
    new THREE.ExtrudeGeometry(tieShape, {
      depth: 0.0045,
      bevelEnabled: true,
      bevelSegments: 1,
      steps: 1,
      bevelSize: 0.0012,
      bevelThickness: 0.0012,
    })
  );
  // Subtle forward bow so mid-blade follows sternum curvature without clipping chest
  const tiePosAttr = tieBladeGeo.attributes.position;
  for (let i = 0; i < tiePosAttr.count; i++) {
    const ty = tiePosAttr.getY(i);
    const k = THREE.MathUtils.clamp(-ty / 0.282, 0, 1);
    const bow = Math.sin(k * Math.PI) * 0.018 - k * k * 0.012;
    tiePosAttr.setZ(i, tiePosAttr.getZ(i) + bow);
  }
  tieBladeGeo.computeVertexNormals();

  const tieBlade = new THREE.Mesh(tieBladeGeo, tieMat);
  tieBlade.castShadow = true;
  tieBlade.receiveShadow = true;
  tiePivot.add(tieBlade);

  let swayPitch = restTiePitch;
  let swayRoll = 0;

  return {
    group,
    tiePivot,
    updateTieSway: (dt, forwardAccel, turnRate, strideBounce, speed) => {
      const moveWeight = Math.min(speed / 2.2, 1);
      // Forward pitch swings outward (-X rotation lifts tip forward toward +Z); clamped so it NEVER clips inward
      const targetPitch = THREE.MathUtils.clamp(
        restTiePitch -
          Math.max(0, -forwardAccel) * 0.025 -
          Math.abs(Math.sin(strideBounce)) * 0.055 * moveWeight -
          moveWeight * 0.045,
        restTiePitch - 0.22,
        restTiePitch + 0.015
      );
      const targetRoll = THREE.MathUtils.clamp(
        turnRate * 0.032 + Math.sin(strideBounce * 0.5) * 0.048 * moveWeight,
        -0.16,
        0.16
      );
      swayPitch = THREE.MathUtils.damp(swayPitch, targetPitch, 11, dt);
      swayRoll = THREE.MathUtils.damp(swayRoll, targetRoll, 11, dt);
      tiePivot.rotation.set(swayPitch, 0, swayRoll);
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

export interface MissionaryBackpackRig {
  packPivot: THREE.Group;
  strapsGroup: THREE.Group;
  updateBackpackSway: (dt: number, speed: number, strideBounce: number, forwardAccel: number) => void;
  dispose: () => void;
}

/**
 * Builds an authentic dual-strap black canvas backpack ("Mochila de Lona Preta")
 * hugging Spine2 back & curving contoured padded straps over BOTH shoulders.
 */
export function attachMissionaryBackpack(
  spine2Bone: THREE.Object3D,
  maxAnisotropy: number,
  resourceTracker?: ResourceTracker
): MissionaryBackpackRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  const uniformPbr = getSharedUniformPbrPack(resourceTracker, maxAnisotropy);
  if (!resourceTracker) {
    disposables.push(
      uniformPbr.nylonMap,
      uniformPbr.nylonBump,
      uniformPbr.nylonRoughness,
      uniformPbr.webbingMap
    );
  }

  const canvasMat = trackM(
    new THREE.MeshPhysicalMaterial({
      map: uniformPbr.nylonMap,
      bumpMap: uniformPbr.nylonBump,
      bumpScale: 0.0024,
      roughnessMap: uniformPbr.nylonRoughness,
      roughness: 0.9,
      metalness: 0.0,
      sheen: 0.16,
      sheenRoughness: 0.85,
      sheenColor: new THREE.Color(0x3a3f4a),
      envMapIntensity: 0.28,
    })
  );

  const webbingMat = trackM(
    new THREE.MeshStandardMaterial({
      map: uniformPbr.webbingMap,
      bumpMap: uniformPbr.nylonBump,
      bumpScale: 0.0014,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.24,
    })
  );

  const pipingMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0x1e2228,
      roughness: 0.84,
      metalness: 0.0,
    })
  );

  const hardwareMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0x2d323b,
      roughness: 0.44,
      metalness: 0.45,
    })
  );

  // Pack pivot anchored at upper scapulae (Spine2 back surface is Z ~ -0.105)
  const packPivot = new THREE.Group();
  packPivot.name = 'MissionaryBackpackPivot';
  packPivot.position.set(0, 0.10, -0.114);
  const restPackPitch = 0.03; // Slight natural lower outward tilt along lower back
  packPivot.rotation.set(restPackPitch, 0, 0);
  spine2Bone.add(packPivot);

  // Sculpted main backpack shell (26cm wide X, 36cm tall Y, 12.5cm deep -Z)
  const PACK_W = 0.258;
  const PACK_H = 0.355;
  const PACK_D = 0.124;

  // Build rounded backpack silhouette (rotated so width is X, thickness is Z backward)
  const mainShape = new THREE.Shape();
  const hw = PACK_W * 0.5;
  const topY = 0.02;
  const botY = -PACK_H + 0.02;
  const rTop = 0.068;
  const rBot = 0.038;
  mainShape.moveTo(-hw + rBot, botY);
  mainShape.lineTo(hw - rBot, botY);
  mainShape.quadraticCurveTo(hw, botY, hw, botY + rBot);
  mainShape.lineTo(hw * 0.94, topY - rTop);
  mainShape.quadraticCurveTo(hw * 0.88, topY, 0, topY + 0.015);
  mainShape.quadraticCurveTo(-hw * 0.88, topY, -hw * 0.94, topY - rTop);
  mainShape.lineTo(-hw, botY + rBot);
  mainShape.quadraticCurveTo(-hw, botY, -hw + rBot, botY);

  const mainGeo = trackG(
    new THREE.ExtrudeGeometry(mainShape, {
      depth: PACK_D,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: 0.012,
      bevelThickness: 0.014,
    })
  );
  // Extrude goes +Z -> shift to -Z so front face hugs Z=0 (back against shirt)
  mainGeo.translate(0, 0, -PACK_D - 0.01);
  // Softly puff rear outer panel slightly for natural packed volume
  const mPos = mainGeo.attributes.position;
  for (let i = 0; i < mPos.count; i++) {
    const px = mPos.getX(i);
    const py = mPos.getY(i);
    const pz = mPos.getZ(i);
    if (pz < -PACK_D * 0.5) {
      const yNorm = THREE.MathUtils.clamp((topY - py) / PACK_H, 0, 1);
      const xNorm = Math.min(1, Math.abs(px) / hw);
      const belly = Math.sin(yNorm * Math.PI) * (1 - xNorm * xNorm * 0.65) * 0.022;
      mPos.setZ(i, pz - belly);
    }
  }
  mainGeo.computeVertexNormals();

  const mainMesh = new THREE.Mesh(mainGeo, canvasMat);
  mainMesh.castShadow = true;
  mainMesh.receiveShadow = true;
  packPivot.add(mainMesh);

  // Front lower organizer pocket (on rear outer side -Z)
  const pocketShape = new THREE.Shape();
  const pw = 0.104;
  const pTop = -0.135;
  const pBot = -0.322;
  pocketShape.moveTo(-pw + 0.022, pBot);
  pocketShape.lineTo(pw - 0.022, pBot);
  pocketShape.quadraticCurveTo(pw, pBot, pw, pBot + 0.022);
  pocketShape.lineTo(pw * 0.95, pTop - 0.025);
  pocketShape.quadraticCurveTo(pw * 0.9, pTop, 0, pTop + 0.008);
  pocketShape.quadraticCurveTo(-pw * 0.9, pTop, -pw * 0.95, pTop - 0.025);
  pocketShape.lineTo(-pw, pBot + 0.022);
  pocketShape.quadraticCurveTo(-pw, pBot, -pw + 0.022, pBot);

  const pocketGeo = trackG(
    new THREE.ExtrudeGeometry(pocketShape, {
      depth: 0.036,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.008,
      bevelThickness: 0.008,
    })
  );
  pocketGeo.translate(0, 0, -PACK_D - 0.052);
  const pocketMesh = new THREE.Mesh(pocketGeo, canvasMat);
  pocketMesh.castShadow = true;
  pocketMesh.receiveShadow = true;
  packPivot.add(pocketMesh);

  // Stitched storm-flap zipper ridges & dual gunmetal zipper pulls
  const mainZipCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.108, -0.055, -PACK_D - 0.018),
    new THREE.Vector3(-0.075, 0.012, -PACK_D - 0.026),
    new THREE.Vector3(0, 0.028, -PACK_D - 0.028),
    new THREE.Vector3(0.075, 0.012, -PACK_D - 0.026),
    new THREE.Vector3(0.108, -0.055, -PACK_D - 0.018),
  ]);
  const mainZip = new THREE.Mesh(
    trackG(new THREE.TubeGeometry(mainZipCurve, 22, 0.0038, 6, false)),
    pipingMat
  );
  packPivot.add(mainZip);

  for (const xOff of [-0.018, 0.022]) {
    const pull = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.008, 0.018, 0.007)),
      hardwareMat
    );
    pull.position.set(xOff, 0.024, -PACK_D - 0.031);
    pull.rotation.x = 0.25;
    packPivot.add(pull);
  }

  // Pocket zipper ridge & pull
  const pZipCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.088, -0.155, -PACK_D - 0.052),
    new THREE.Vector3(0, -0.132, -PACK_D - 0.058),
    new THREE.Vector3(0.088, -0.155, -PACK_D - 0.052),
  ]);
  packPivot.add(
    new THREE.Mesh(trackG(new THREE.TubeGeometry(pZipCurve, 16, 0.0034, 6, false)), pipingMat)
  );
  const pPull = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.007, 0.016, 0.006)),
    hardwareMat
  );
  pPull.position.set(0.036, -0.144, -PACK_D - 0.06);
  packPivot.add(pPull);

  // Top padded webbing grab loop
  const handleCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.042, 0.032, -0.042),
    new THREE.Vector3(-0.034, 0.072, -0.052),
    new THREE.Vector3(0.034, 0.072, -0.052),
    new THREE.Vector3(0.042, 0.032, -0.042),
  ]);
  const handleMesh = new THREE.Mesh(
    trackG(
      buildFlatStrapRibbonGeometry(
        handleCurve.getPoints(6).map((pos) => ({ pos, outward: new THREE.Vector3(0, 1, -0.25) })),
        0.022,
        0.006,
        18
      )
    ),
    webbingMat
  );
  handleMesh.castShadow = true;
  packPivot.add(handleMesh);

  // Side canvas slip pockets (left & right)
  for (const side of [-1, 1] as const) {
    const sidePocket = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.022, 0.145, 0.086)),
      canvasMat
    );
    sidePocket.position.set(side * (hw + 0.007), -0.245, -PACK_D * 0.56);
    sidePocket.castShadow = true;
    packPivot.add(sidePocket);
  }

  // =========================================================================
  // Dual Ergonomic Padded Shoulder Straps attached to Spine2 (Left + Right)
  // =========================================================================
  const strapsGroup = new THREE.Group();
  strapsGroup.name = 'BackpackShoulderStraps';
  spine2Bone.add(strapsGroup);

  for (const side of [-1, 1] as const) {
    // Upper padded strap curving snugly from upper pack -> over trapezius & clavicle -> down pectoral
    // X = +/-0.135 cleanly clears neck collar AND nametag/pocket (inner edge ~0.114 > 0.109)
    const paddedPts: RibbonControlPoint[] = [
      {
        pos: new THREE.Vector3(side * 0.078, 0.116, -0.115),
        outward: new THREE.Vector3(side * 0.15, 0.25, -0.95),
      },
      {
        pos: new THREE.Vector3(side * 0.108, 0.162, -0.088),
        outward: new THREE.Vector3(side * 0.18, 0.58, -0.80),
      },
      {
        pos: new THREE.Vector3(side * 0.120, 0.184, -0.022),
        outward: new THREE.Vector3(side * 0.12, 0.98, -0.05),
      },
      {
        pos: new THREE.Vector3(side * 0.128, 0.148, 0.052),
        outward: new THREE.Vector3(side * 0.24, 0.52, 0.82),
      },
      {
        pos: new THREE.Vector3(side * 0.135, 0.088, 0.108),
        outward: new THREE.Vector3(side * 0.34, 0.18, 0.92),
      },
      {
        pos: new THREE.Vector3(side * 0.140, 0.012, 0.124),
        outward: new THREE.Vector3(side * 0.42, 0.02, 0.91),
      },
      {
        pos: new THREE.Vector3(side * 0.145, -0.075, 0.110),
        outward: new THREE.Vector3(side * 0.58, -0.04, 0.81),
      },
    ];

    const paddedGeo = trackG(buildFlatStrapRibbonGeometry(paddedPts, 0.042, 0.010, 44));
    const paddedMesh = new THREE.Mesh(paddedGeo, canvasMat);
    paddedMesh.castShadow = true;
    paddedMesh.receiveShadow = true;
    strapsGroup.add(paddedMesh);

    // Lower nylon webbing tail from pectoral buckle around side ribs back into lower pack corner
    const lowerPts: RibbonControlPoint[] = [
      {
        pos: new THREE.Vector3(side * 0.145, -0.075, 0.110),
        outward: new THREE.Vector3(side * 0.58, -0.04, 0.81),
      },
      {
        pos: new THREE.Vector3(side * 0.158, -0.152, 0.048),
        outward: new THREE.Vector3(side * 0.92, 0, 0.38),
      },
      {
        pos: new THREE.Vector3(side * 0.152, -0.192, -0.052),
        outward: new THREE.Vector3(side * 0.88, 0, -0.46),
      },
      {
        pos: new THREE.Vector3(side * 0.122, -0.220, -0.122),
        outward: new THREE.Vector3(side * 0.45, 0, -0.89),
      },
    ];

    const lowerGeo = trackG(buildFlatStrapRibbonGeometry(lowerPts, 0.024, 0.0045, 28));
    const lowerMesh = new THREE.Mesh(lowerGeo, webbingMat);
    lowerMesh.castShadow = true;
    strapsGroup.add(lowerMesh);

    // Matte polymer strap adjuster ladder-lock buckle on front lower strap
    const buckle = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.032, 0.018, 0.009)),
      hardwareMat
    );
    buckle.position.set(side * 0.145, -0.076, 0.113);
    buckle.rotation.set(0.08, side * 0.48, side * -0.16);
    strapsGroup.add(buckle);
  }

  let packPitch = restPackPitch;
  const basePackY = packPivot.position.y;

  return {
    packPivot,
    strapsGroup,
    updateBackpackSway: (dt, speed, strideBounce, forwardAccel) => {
      const moveWeight = Math.min(speed / 2.2, 1);
      // Bounce upward/downward gently out-of-phase with hip impact (heavy pack inertia)
      const targetY =
        basePackY - Math.sin(strideBounce) * 0.0085 * moveWeight;
      // Tilt slightly away from back during sprints/braking; clamped >= restPackPitch - 0.015 so it NEVER clips shirt!
      const targetPitch = THREE.MathUtils.clamp(
        restPackPitch +
          moveWeight * 0.032 +
          Math.abs(Math.cos(strideBounce * 0.5)) * 0.024 * moveWeight -
          Math.max(-0.5, Math.min(0.5, forwardAccel)) * 0.012,
        restPackPitch - 0.012,
        restPackPitch + 0.085
      );
      packPivot.position.y = THREE.MathUtils.damp(packPivot.position.y, targetY, 13, dt);
      packPitch = THREE.MathUtils.damp(packPitch, targetPitch, 11, dt);
      packPivot.rotation.x = packPitch;
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

export interface LeftHandScripturesRig {
  handMount: THREE.Group;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

function createLeatherScripturesTextures(
  maxAnisotropy: number,
  leatherHex: string
): { coverMap: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture; pagesMap: THREE.CanvasTexture } {
  const [c, ctx] = createCanvas(512, 700);
  ctx.fillStyle = leatherHex;
  ctx.fillRect(0, 0, 512, 700);

  const [bc, bctx] = createCanvas(256, 256);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, 256, 256);

  let seed = 8801;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 8000; i++) {
    const x = rnd() * 512;
    const y = rnd() * 700;
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.09)';
    ctx.fillRect(x, y, 2.5, 2.5);
  }
  for (let i = 0; i < 5500; i++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    const v = 96 + Math.floor(rnd() * 68);
    bctx.fillStyle = `rgb(${v},${v},${v})`;
    bctx.fillRect(x, y, 2, 2);
  }

  // Gold-embossed border & lettering ("ESCRITURAS SAGRADAS")
  ctx.strokeStyle = '#d7b354';
  ctx.lineWidth = 6;
  ctx.strokeRect(28, 28, 456, 644);
  ctx.lineWidth = 2;
  ctx.strokeRect(42, 42, 428, 616);

  ctx.fillStyle = '#e7c666';
  ctx.textAlign = 'center';
  ctx.font = 'bold 42px Georgia, serif';
  ctx.fillText('ESCRITURAS', 256, 168);
  ctx.font = 'bold 48px Georgia, serif';
  ctx.fillText('SAGRADAS', 256, 226);

  ctx.fillStyle = '#cfa948';
  ctx.fillRect(145, 260, 222, 3);
  ctx.font = '600 22px Georgia, serif';
  ctx.fillText('O LIVRO DE MÓRMON', 256, 558);
  ctx.font = '18px Georgia, serif';
  ctx.fillText('OUTRO TESTAMENTO DE JESUS CRISTO', 256, 592);

  const pagesMap = createPagesTexture(maxAnisotropy);

  const coverMap = new THREE.CanvasTexture(c);
  coverMap.colorSpace = THREE.SRGBColorSpace;
  coverMap.anisotropy = Math.min(maxAnisotropy || 1, 8);
  coverMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bc);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 2);
  bumpMap.anisotropy = Math.min(maxAnisotropy || 1, 8);
  bumpMap.needsUpdate = true;

  return { coverMap, bumpMap, pagesMap };
}

/**
 * Attaches a leather-bound scripture volume cleanly inside the LeftHand palm
 * (+Y = fingers, +Z = inward palm, -X = thumb/forward) for walking & standing on foot.
 */
export function createLeftHandScriptures(
  leftHandBone: THREE.Object3D,
  maxAnisotropy: number,
  leatherHex = '#1c1816'
): LeftHandScripturesRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  const { coverMap, bumpMap, pagesMap } = createLeatherScripturesTextures(
    maxAnisotropy,
    leatherHex
  );
  disposables.push(coverMap, bumpMap, pagesMap);

  const frontCoverMat = trackM(
    new THREE.MeshPhysicalMaterial({
      map: coverMap,
      bumpMap,
      bumpScale: 0.0018,
      roughness: 0.56,
      metalness: 0.06,
      clearcoat: 0.14,
      clearcoatRoughness: 0.48,
    })
  );
  const leatherMat = trackM(
    new THREE.MeshPhysicalMaterial({
      color: leatherHex,
      bumpMap,
      bumpScale: 0.0018,
      roughness: 0.58,
      metalness: 0.05,
    })
  );
  const pagesMat = trackM(
    new THREE.MeshStandardMaterial({
      map: pagesMap,
      roughness: 0.84,
      metalness: 0.0,
    })
  );
  const goldMat = trackM(
    new THREE.MeshStandardMaterial({
      color: 0xdfb956,
      roughness: 0.34,
      metalness: 0.78,
    })
  );

  // Standard Book of Mormon / missionary edition scale: 13.0 cm x 19.0 cm x 2.8 cm
  const W = 0.13;
  const H = 0.19;
  const T = 0.028;
  const coverThick = 0.0036;
  const pageRecess = 0.004;

  const bookGroup = new THREE.Group();

  // White/cream paper block recessed 0.004m inside the navy cover boards (zero Z-fighting or poke-through)
  const pagesMesh = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(W - pageRecess * 1.5, H - pageRecess * 2, T - coverThick * 2 - 0.0012)),
    pagesMat
  );
  pagesMesh.position.x = pageRecess * 0.25;
  pagesMesh.castShadow = true;
  pagesMesh.receiveShadow = true;
  bookGroup.add(pagesMesh);

  const frontBoard = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(W, H, coverThick)),
    [leatherMat, leatherMat, leatherMat, leatherMat, frontCoverMat, leatherMat]
  );
  frontBoard.position.z = T * 0.5 - coverThick * 0.5;
  frontBoard.castShadow = true;
  bookGroup.add(frontBoard);

  const backBoard = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(W, H, coverThick)),
    [leatherMat, leatherMat, leatherMat, leatherMat, leatherMat, frontCoverMat]
  );
  backBoard.position.z = -T * 0.5 + coverThick * 0.5;
  backBoard.castShadow = true;
  bookGroup.add(backBoard);

  // Spine rounded rib + 4 embossed gold spine bands
  const spineBoard = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.0048, H, T)),
    leatherMat
  );
  spineBoard.position.x = -W * 0.5 + 0.0022;
  spineBoard.castShadow = true;
  bookGroup.add(spineBoard);

  for (const bandY of [-0.058, -0.024, 0.024, 0.058]) {
    const band = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.0052, 0.0038, T + 0.0006)),
      goldMat
    );
    band.position.set(-W * 0.5 + 0.002, bandY, 0);
    bookGroup.add(band);
  }

  // Mount inside LeftHand bone:
  // In LeftHand local space: +Y points toward fingertips, +Z points inward out of palm, -X points forward (thumb).
  // R_z(-PI/2) places the spine (-book.X) neatly inside the curled fingers (+Y_hand ≈ 0.12),
  // long axis (H = 0.19m) fore-aft, and book center cleanly offset into the cupped palm (+Z_hand = +0.029).
  const handMount = new THREE.Group();
  handMount.name = 'LeftHandScripturesMount';
  handMount.position.set(-0.008, 0.056, 0.029);
  handMount.rotation.set(0.08, -0.06, -Math.PI * 0.5 + 0.14);
  leftHandBone.add(handMount);
  handMount.add(bookGroup);

  return {
    handMount,
    setVisible: (visible: boolean) => {
      handMount.visible = visible;
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
