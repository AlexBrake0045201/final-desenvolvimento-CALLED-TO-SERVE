import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ResourceTracker } from '../core/ResourceTracker';
import { getSoilPbr } from '../materials/pbrCache';
import { acquireSharedVegetationAssets, createInstancedLayer } from '../vegetation';

export interface VistaGrassSlot {
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  tiltX: number;
  tiltZ: number;
  tint: THREE.Color;
}

export interface VistaRingHandle {
  group: THREE.Group;
  apronGrassSlots: VistaGrassSlot[];
  dispose: () => void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

function fbm2D(x: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(px, pz, seed + i * 31);
    norm += amp;
    // Slight domain rotation avoids grid axis alignment
    const rx = px * 1.62 - pz * 1.18 + 7.3;
    const rz = px * 1.18 + pz * 1.62 - 4.1;
    px = rx;
    pz = rz;
    amp *= 0.5;
  }
  return sum / norm;
}

function ridgedFbm2D(x: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(px, pz, seed + i * 43);
    const ridge = 1.0 - Math.abs(n * 2.0 - 1.0);
    sum += amp * ridge * ridge;
    norm += amp;
    const rx = px * 1.64 - pz * 1.16 + 11.7;
    const rz = px * 1.16 + pz * 1.64 - 6.4;
    px = rx;
    pz = rz;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Returns the distance from the world origin to the edge of the 360x360m playable square [-180..180]
 * along direction (cos theta, sin theta), guaranteeing zero clipping into map corners.
 */
function playableSquareEdgeRadius(theta: number): number {
  const c = Math.abs(Math.cos(theta));
  const s = Math.abs(Math.sin(theta));
  return 180 / Math.max(c, s, 0.0001);
}

/**
 * Computes radial position outside the 360x360m playable boundary, smoothly morphing
 * from the square perimeter into a circular horizon ring as outward offset increases.
 */
function computeRingPosition(
  theta: number,
  outwardOffset: number,
  outVec: { x: number; z: number }
): void {
  const sqEdge = playableSquareEdgeRadius(theta);
  const morph = THREE.MathUtils.clamp(outwardOffset / 240, 0, 1);
  const baseRadius = THREE.MathUtils.lerp(sqEdge, 212, morph * 0.55);
  const r = baseRadius + outwardOffset;
  outVec.x = Math.cos(theta) * r;
  outVec.z = Math.sin(theta) * r;
}

function sampleApronHeight(x: number, z: number, outwardOffset: number): number {
  if (outwardOffset <= 4) {
    // Tucked slightly beneath the playable map perimeter to prevent seam cracks or Z-fighting
    return THREE.MathUtils.lerp(-0.42, 0.05, THREE.MathUtils.clamp((outwardOffset + 4) / 8, 0, 1));
  }
  const edgeBlend = THREE.MathUtils.smoothstep(outwardOffset, 4, 34);
  const macroHills = (fbm2D(x * 0.009, z * 0.009, 4, 701) - 0.36) * 14.5;
  const rollingRibs = (ridgedFbm2D(x * 0.018 + 3.2, z * 0.018 - 1.7, 3, 739) - 0.32) * 5.8;
  const gullies = (fbm2D(x * 0.045, z * 0.045, 2, 773) - 0.5) * 1.4;
  const gentleClimb = THREE.MathUtils.smoothstep(outwardOffset, 16, 105) * 4.8;
  return 0.05 + gentleClimb + (macroHills + rollingRibs + gullies) * edgeBlend;
}

function sampleHillsHeight(x: number, z: number, t: number): number {
  const env = Math.pow(Math.sin(THREE.MathUtils.clamp(t, 0, 1) * Math.PI), 0.72);
  const macro = fbm2D(x * 0.0065 + 4.1, z * 0.0065 - 2.3, 4, 809);
  const ridges = ridgedFbm2D(x * 0.011 - 1.5, z * 0.011 + 5.2, 4, 839);
  const detail = fbm2D(x * 0.032, z * 0.032, 2, 877) - 0.5;
  const edgeBase = THREE.MathUtils.lerp(4.2, 11.5, t);
  const hillAmp = 10.0 + macro * 20.0 + ridges * 22.0 + detail * 4.0;
  return edgeBase + hillAmp * env;
}

function sampleMountainHeight(x: number, z: number, t: number): number {
  const ridgeProfile = Math.sin(Math.pow(THREE.MathUtils.clamp(t, 0, 1), 0.85) * Math.PI);
  const massif = ridgedFbm2D(x * 0.0042 + 8.4, z * 0.0042 - 3.6, 5, 911);
  const shoulders = fbm2D(x * 0.009 - 2.2, z * 0.009 + 6.7, 3, 947);
  const baseElevation = THREE.MathUtils.lerp(9.5, 4.0, t);
  const crest = 26.0 + massif * 74.0 + shoulders * 24.0;
  return baseElevation + crest * ridgeProfile;
}

function buildRadialBandGeometry(
  radialSegments: number,
  depthRings: number,
  startOffset: number,
  endOffset: number,
  heightFn: (x: number, z: number, t: number, outwardOffset: number) => number,
  colorFn: (
    x: number,
    z: number,
    t: number,
    height: number,
    normalY: number,
    target: THREE.Color
  ) => void
): THREE.BufferGeometry {
  const cols = radialSegments + 1;
  const rows = depthRings + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const tList = new Float32Array(vertCount);
  const indices: number[] = [];

  const tmpPos = { x: 0, z: 0 };
  const tmpCol = new THREE.Color();

  for (let r = 0; r < rows; r++) {
    const t = r / depthRings;
    const offset = THREE.MathUtils.lerp(startOffset, endOffset, t);
    for (let c = 0; c < cols; c++) {
      const theta = ((c % radialSegments) / radialSegments) * Math.PI * 2;
      computeRingPosition(theta, offset, tmpPos);
      const y = heightFn(tmpPos.x, tmpPos.z, t, offset);
      const vIdx = r * cols + c;
      const idx = vIdx * 3;
      positions[idx] = tmpPos.x;
      positions[idx + 1] = y;
      positions[idx + 2] = tmpPos.z;
      uvs[vIdx * 2] = tmpPos.x * 0.085;
      uvs[vIdx * 2 + 1] = tmpPos.z * 0.085;
      tList[vIdx] = t;
    }
  }

  for (let r = 0; r < depthRings; r++) {
    for (let c = 0; c < radialSegments; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d);
      indices.push(b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Compute organic slope/height/noise vertex colors using smooth sculpted vertex normals
  const normals = geo.attributes.normal as THREE.BufferAttribute;
  for (let vIdx = 0; vIdx < vertCount; vIdx++) {
    const idx = vIdx * 3;
    const x = positions[idx];
    const y = positions[idx + 1];
    const z = positions[idx + 2];
    const ny = normals.getY(vIdx);
    colorFn(x, z, tList[vIdx], y, ny, tmpCol);
    colors[idx] = tmpCol.r;
    colors[idx + 1] = tmpCol.g;
    colors[idx + 2] = tmpCol.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Low-poly distant neighborhood building archetype (terracotta roof + cream plaster body)
 * with per-vertex tint multipliers so instanced color variations preserve roof/wall contrast.
 */
function buildDistantHouseSilhouetteGeometry(): THREE.BufferGeometry {
  const wall = new THREE.BoxGeometry(1, 0.72, 1);
  wall.translate(0, 0.36, 0);
  const wallPos = wall.attributes.position as THREE.BufferAttribute;
  const wallCols = new Float32Array(wallPos.count * 3);
  for (let i = 0; i < wallPos.count; i++) {
    const shade = wallPos.getY(i) > 0.35 ? 1.0 : 0.84;
    wallCols[i * 3] = shade;
    wallCols[i * 3 + 1] = shade * 0.98;
    wallCols[i * 3 + 2] = shade * 0.95;
  }
  wall.setAttribute('color', new THREE.BufferAttribute(wallCols, 3));

  const roof = new THREE.ConeGeometry(0.76, 0.34, 4);
  roof.rotateY(Math.PI * 0.25);
  roof.translate(0, 0.89, 0);
  const roofPos = roof.attributes.position as THREE.BufferAttribute;
  const roofCols = new Float32Array(roofPos.count * 3);
  for (let i = 0; i < roofPos.count; i++) {
    roofCols[i * 3] = 0.82;
    roofCols[i * 3 + 1] = 0.56;
    roofCols[i * 3 + 2] = 0.44;
  }
  roof.setAttribute('color', new THREE.BufferAttribute(roofCols, 3));

  const merged = mergeGeometries([wall, roof], false);
  wall.dispose();
  roof.dispose();
  merged.computeBoundingSphere();
  return merged;
}

function buildDistantCanopyMassGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const main = new THREE.IcosahedronGeometry(1.0, 0);
  main.scale(1.1, 0.78, 1.1);
  main.translate(0, 0.7, 0);
  parts.push(main);

  const side = new THREE.IcosahedronGeometry(0.72, 0);
  side.scale(1.0, 0.72, 1.0);
  side.translate(0.65, 0.52, 0.35);
  parts.push(side);

  for (const p of parts) {
    const pos = p.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const t = THREE.MathUtils.clamp((pos.getY(i) - 0.1) / 1.35, 0, 1);
      const v = THREE.MathUtils.lerp(0.66, 1.06, t);
      cols[i * 3] = v * 0.95;
      cols[i * 3 + 1] = v * 1.02;
      cols[i * 3 + 2] = v * 0.9;
    }
    p.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Creates a sculpted 3-layer "False Infinity" terrain & horizon ring surrounding the 360x360m
 * playable neighborhood: subdivided multi-octave FBM hills, valleys, rock slopes, mud/earth trails,
 * distant silhouettes, and Serra mountain ridges synchronized with scene.fog.
 */
export function createVistaRing(
  resourceTracker?: ResourceTracker,
  maxAniso = 4
): VistaRingHandle {
  const group = new THREE.Group();
  group.name = 'vista-horizon-ring';
  const disposables: Array<() => void> = [];

  const getGeo = <T extends THREE.BufferGeometry>(key: string, factory: () => T): T =>
    resourceTracker ? resourceTracker.getOrCreateGeometry(key, factory) : factory();
  const getMat = <T extends THREE.Material>(key: string, factory: () => T): T =>
    resourceTracker ? resourceTracker.getOrCreateMaterial(key, factory) : factory();

  const soilPbr = getSoilPbr(resourceTracker, maxAniso, maxAniso <= 4 ? 512 : 1024);

  const terrainMat = getMat('vista:terrain-sculpted-mat', () => {
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      normalMap: soilPbr.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: soilPbr.roughnessMap,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.34,
      fog: true,
    });
    mat.customProgramCacheKey = () => 'vista-terrain-fbm-splat-v1';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vSplatWorldPos;
varying vec3 vSplatWorldNormal;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vec4 splatWp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  splatWp = instanceMatrix * splatWp;
#endif
splatWp = modelMatrix * splatWp;
vSplatWorldPos = splatWp.xyz;
vSplatWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vSplatWorldPos;
varying vec3 vSplatWorldNormal;

float splatHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float splatNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(splatHash(i), splatHash(i + vec2(1.0, 0.0)), u.x),
    mix(splatHash(i + vec2(0.0, 1.0)), splatHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float splatFbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    s += a * splatNoise(p);
    p = rot * p * 2.07 + vec2(5.2, -3.1);
    a *= 0.5;
  }
  return s;
}`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 wpXZ = vSplatWorldPos.xz;
  float nMacro = splatFbm(wpXZ * 0.035);
  float nDetail = splatFbm(wpXZ * 0.24);
  float nMicro = splatNoise(wpXZ * 1.45);
  float slope = 1.0 - clamp(vSplatWorldNormal.y, 0.0, 1.0);

  vec3 packedEarth = vec3(0.24, 0.17, 0.11);
  vec3 dampMud     = vec3(0.14, 0.095, 0.062);
  vec3 gravel      = vec3(0.26, 0.24, 0.21);
  vec3 oliveGrass  = vec3(0.11, 0.18, 0.065);
  vec3 dryGrass    = vec3(0.22, 0.23, 0.095);

  vec3 splatCol = mix(oliveGrass, dryGrass, smoothstep(0.32, 0.72, nMacro * 0.7 + nDetail * 0.3));
  float earthMask = smoothstep(0.54, 0.78, nMacro * 0.65 + nDetail * 0.35);
  splatCol = mix(splatCol, packedEarth, earthMask * 0.72);

  float lowHollow = 1.0 - smoothstep(0.1, 3.8, vSplatWorldPos.y);
  float mudMask = lowHollow * smoothstep(0.45, 0.75, nDetail);
  splatCol = mix(splatCol, dampMud, mudMask * 0.62);

  float gravelMask = smoothstep(0.12, 0.32, slope + (nDetail - 0.5) * 0.12);
  splatCol = mix(splatCol, gravel, clamp(gravelMask, 0.0, 0.9));

  splatCol *= 0.88 + nMicro * 0.24;
  diffuseColor.rgb = mix(diffuseColor.rgb, splatCol, 0.58);
}`
        );
    };
    return mat;
  });

  const layer1Mat = getMat('vista:layer1-mat', () =>
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 0.38,
      flatShading: true,
      fog: true,
    })
  );

  // Organic terrain biome palette (terra batida, barro úmido, pedra, grama oliva e pasto ensolarado)
  const packedEarthCol = new THREE.Color(0x7c6045);
  const dampMudCol = new THREE.Color(0x5e422e);
  const rockCol = new THREE.Color(0x6e6a64);
  const grassOliveCol = new THREE.Color(0x4b6834);
  const grassSunlitCol = new THREE.Color(0x6d7d42);

  const blendSculptedSurfaceColor = (
    x: number,
    z: number,
    height: number,
    normalY: number,
    out: THREE.Color
  ): number => {
    const moisture = fbm2D(x * 0.015 + 1.9, z * 0.015 - 3.4, 3, 1201);
    const soilPatch = fbm2D(x * 0.028 - 5.1, z * 0.028 + 2.7, 3, 1237);
    const slope = 1.0 - THREE.MathUtils.clamp(normalY, 0, 1);

    // Base pasture grass modulated by moisture
    out.copy(grassOliveCol).lerp(grassSunlitCol, THREE.MathUtils.clamp(moisture * 1.15, 0, 1));

    // Packed earth trails / dry soil patches
    const dirtMask = THREE.MathUtils.smoothstep(soilPatch, 0.52, 0.78);
    out.lerp(packedEarthCol, dirtMask * 0.68);

    // Damp clay / mud in low valley hollows
    const lowHollow = 1.0 - THREE.MathUtils.smoothstep(height, 0.2, 4.5);
    const mudMask = lowHollow * THREE.MathUtils.smoothstep(moisture, 0.44, 0.72);
    out.lerp(dampMudCol, mudMask * 0.58);

    // Exposed weathered rock on steeper slopes and higher outcrops
    const rockMask = THREE.MathUtils.smoothstep(slope, 0.11, 0.28);
    out.lerp(rockCol, THREE.MathUtils.clamp(rockMask, 0, 0.9));

    return soilPatch;
  };

  // Sculpted perimeter & rolling valley apron (-4m tuck -> 105m outside map edge)
  const apronGeo = getGeo('vista:apron-sculpted-geo', () =>
    buildRadialBandGeometry(
      180,
      26,
      -4,
      105,
      (x, z, _t, off) => sampleApronHeight(x, z, off),
      (x, z, _t, height, normalY, out) => {
        blendSculptedSurfaceColor(x, z, height, normalY, out);
      }
    )
  );
  const apronMesh = new THREE.Mesh(apronGeo, terrainMat);
  apronMesh.name = 'vista-valley-apron';
  apronMesh.castShadow = false;
  apronMesh.receiveShadow = false;
  apronMesh.frustumCulled = false;
  group.add(apronMesh);

  // Layer 1: Distant neighborhood blocks & tree canopy masses (InstancedMesh, zero collision impact)
  const rand = mulberry32(41827);
  const houseGeo = getGeo('vista:house-silhouette-geo', buildDistantHouseSilhouetteGeometry);
  const canopyGeo = getGeo('vista:canopy-mass-geo', buildDistantCanopyMassGeometry);

  const houseMatrices: THREE.Matrix4[] = [];
  const houseColors: THREE.Color[] = [];
  const canopyMatrices: THREE.Matrix4[] = [];
  const canopyColors: THREE.Color[] = [];
  const buildingClearanceCircles: Array<{ x: number; z: number; rSq: number }> = [];

  const dummy = new THREE.Object3D();
  const tmpPos = { x: 0, z: 0 };

  const blockWallPalette = [
    new THREE.Color(0xc8bba8),
    new THREE.Color(0xd2c2ac),
    new THREE.Color(0xb8aea0),
    new THREE.Color(0xc4b09a),
    new THREE.Color(0xb4bcc2),
  ];
  const treePalette = [
    new THREE.Color(0x4c6f3e),
    new THREE.Color(0x557a44),
    new THREE.Color(0x45673a),
    new THREE.Color(0x628149),
  ];

  // Distribute distant residential blocks + apartment silhouettes across 16m..92m outside map edge
  const buildingCount = 190;
  for (let i = 0; i < buildingCount; i++) {
    const theta = (i / buildingCount) * Math.PI * 2 + (rand() - 0.5) * 0.04;
    const outward = 16 + rand() * 76;
    computeRingPosition(theta, outward, tmpPos);
    const groundY = sampleApronHeight(tmpPos.x, tmpPos.z, outward) - 0.45;

    const isMidRise = rand() < 0.22;
    const w = isMidRise ? 7.5 + rand() * 5.5 : 5.5 + rand() * 5.0;
    const d = isMidRise ? 7.5 + rand() * 5.5 : 5.2 + rand() * 4.8;
    const h = isMidRise ? 10.5 + rand() * 11.0 : 4.2 + rand() * 4.5;

    dummy.position.set(tmpPos.x, groundY, tmpPos.z);
    dummy.rotation.set(0, theta + (rand() - 0.5) * 0.5, 0);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();

    houseMatrices.push(dummy.matrix.clone());
    const clearR = Math.hypot(w * 0.5, d * 0.5) + 1.8;
    buildingClearanceCircles.push({ x: tmpPos.x, z: tmpPos.z, rSq: clearR * clearR });

    const baseTint = blockWallPalette[Math.floor(rand() * blockWallPalette.length)].clone();
    baseTint.offsetHSL(0, 0, (rand() - 0.5) * 0.05);
    houseColors.push(baseTint);
  }

  // Distribute distant neighborhood canopy masses interspersed around blocks
  const canopyCount = 190;
  for (let i = 0; i < canopyCount; i++) {
    const theta = (i / canopyCount) * Math.PI * 2 + (rand() - 0.5) * 0.05;
    const outward = 10 + rand() * 88;
    computeRingPosition(theta, outward, tmpPos);
    const groundY = sampleApronHeight(tmpPos.x, tmpPos.z, outward) - 0.3;

    const sx = 4.2 + rand() * 4.8;
    const sy = 3.2 + rand() * 3.8;
    const sz = 4.2 + rand() * 4.8;

    dummy.position.set(tmpPos.x, groundY, tmpPos.z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();

    canopyMatrices.push(dummy.matrix.clone());
    const cTint = treePalette[Math.floor(rand() * treePalette.length)].clone();
    cTint.offsetHSL((rand() - 0.5) * 0.03, 0, (rand() - 0.5) * 0.06);
    canopyColors.push(cTint);
  }

  const houseInst = new THREE.InstancedMesh(houseGeo, layer1Mat, houseMatrices.length);
  houseInst.name = 'vista-layer1-blocks';
  houseInst.castShadow = false;
  houseInst.receiveShadow = false;
  houseInst.frustumCulled = false;
  for (let i = 0; i < houseMatrices.length; i++) {
    houseInst.setMatrixAt(i, houseMatrices[i]);
    houseInst.setColorAt(i, houseColors[i]);
  }
  houseInst.instanceMatrix.needsUpdate = true;
  if (houseInst.instanceColor) houseInst.instanceColor.needsUpdate = true;
  group.add(houseInst);

  const canopyInst = new THREE.InstancedMesh(canopyGeo, layer1Mat, canopyMatrices.length);
  canopyInst.name = 'vista-layer1-canopies';
  canopyInst.castShadow = false;
  canopyInst.receiveShadow = false;
  canopyInst.frustumCulled = false;
  for (let i = 0; i < canopyMatrices.length; i++) {
    canopyInst.setMatrixAt(i, canopyMatrices[i]);
    canopyInst.setColorAt(i, canopyColors[i]);
  }
  canopyInst.instanceMatrix.needsUpdate = true;
  if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
  group.add(canopyInst);

  disposables.push(
    () => houseInst.dispose(),
    () => canopyInst.dispose()
  );

  // Sample hillside & perimeter margin grass placements across sculpted apron (0.8m .. 78m)
  const apronGrassSlots: VistaGrassSlot[] = [];
  const grassRng = mulberry32(93179);
  const grassBaseA = new THREE.Color(0x527236);
  const grassBaseB = new THREE.Color(0x7c8644);
  for (let i = 0; i < 2400; i++) {
    const theta = grassRng() * Math.PI * 2;
    const outward = 0.8 + Math.pow(grassRng(), 1.35) * 76;
    computeRingPosition(theta, outward, tmpPos);

    // Keep clear of distant house blocks
    let insideBlock = false;
    for (let b = 0; b < buildingClearanceCircles.length; b++) {
      const bc = buildingClearanceCircles[b];
      const dx = tmpPos.x - bc.x;
      const dz = tmpPos.z - bc.z;
      if (dx * dx + dz * dz < bc.rSq) {
        insideBlock = true;
        break;
      }
    }
    if (insideBlock) continue;

    // Estimate local slope & avoid dense patches on bare rock/clay trails
    const hC = sampleApronHeight(tmpPos.x, tmpPos.z, outward);
    const hX = sampleApronHeight(tmpPos.x + 1.2, tmpPos.z, outward);
    const hZ = sampleApronHeight(tmpPos.x, tmpPos.z + 1.2, outward);
    const slope = Math.hypot((hX - hC) / 1.2, (hZ - hC) / 1.2);
    if (slope > 0.48) continue;

    const soilPatch = fbm2D(tmpPos.x * 0.028 - 5.1, tmpPos.z * 0.028 + 2.7, 3, 1237);
    if (soilPatch > 0.68 && grassRng() < 0.72) continue;

    const tiltX = THREE.MathUtils.clamp(-(hZ - hC) * 0.25, -0.22, 0.22);
    const tiltZ = THREE.MathUtils.clamp((hX - hC) * 0.25, -0.22, 0.22);
    const tint = grassBaseA
      .clone()
      .lerp(grassBaseB, grassRng())
      .offsetHSL((grassRng() - 0.5) * 0.03, (grassRng() - 0.5) * 0.06, (grassRng() - 0.5) * 0.08);

    apronGrassSlots.push({
      x: tmpPos.x,
      y: hC - 0.02,
      z: tmpPos.z,
      scale: 0.95 + grassRng() * 0.85,
      yaw: grassRng() * Math.PI * 2,
      tiltX,
      tiltZ,
      tint,
    });
  }

  // Instantiate hillside & valley margin translucent grass tufts (1 InstancedMesh)
  const sharedVeg = acquireSharedVegetationAssets(resourceTracker, maxAniso, false);
  disposables.push(() => sharedVeg.disposeIfStandalone());

  const vistaGrassCap = Math.min(apronGrassSlots.length, maxAniso <= 4 ? 1050 : 2200);
  if (vistaGrassCap > 0) {
    const grassMats: THREE.Matrix4[] = [];
    const grassCols: THREE.Color[] = [];
    for (let i = 0; i < vistaGrassCap; i++) {
      const slot = apronGrassSlots[i];
      dummy.position.set(slot.x, slot.y, slot.z);
      dummy.rotation.set(slot.tiltX, slot.yaw, slot.tiltZ);
      const sy = slot.scale * (0.9 + grassRng() * 0.35);
      dummy.scale.set(slot.scale, sy, slot.scale);
      dummy.updateMatrix();
      grassMats.push(dummy.matrix.clone());
      grassCols.push(slot.tint);
    }
    const grassInst = createInstancedLayer(
      sharedVeg.grassTuftGeo,
      sharedVeg.grassTuftMat,
      grassMats,
      grassCols,
      false,
      true
    );
    grassInst.name = 'vista-apron-grass-tufts';
    group.add(grassInst);
    disposables.push(() => grassInst.dispose());
  }

  // Layer 2: Continuous sculpted rolling mid-distance hills (92m -> 260m outside map perimeter)
  const hillsGeo = getGeo('vista:layer2-hills-sculpted-geo', () =>
    buildRadialBandGeometry(
      180,
      26,
      92,
      260,
      (x, z, t) => sampleHillsHeight(x, z, t),
      (x, z, _t, height, normalY, out) => {
        blendSculptedSurfaceColor(x, z, height, normalY, out);
      }
    )
  );
  const hillsMesh = new THREE.Mesh(hillsGeo, terrainMat);
  hillsMesh.name = 'vista-layer2-hills';
  hillsMesh.castShadow = false;
  hillsMesh.receiveShadow = false;
  hillsMesh.frustumCulled = false;
  group.add(hillsMesh);

  // Layer 3: Distant Serra mountain ridge silhouette (245m -> 470m outside map perimeter)
  const serraForestCol = new THREE.Color(0x4b6143);
  const serraRockCol = new THREE.Color(0x6d7076);
  const serraMistCol = new THREE.Color(0x8899ab);
  const mountainGeo = getGeo('vista:layer3-serra-sculpted-geo', () =>
    buildRadialBandGeometry(
      160,
      18,
      245,
      470,
      (x, z, t) => sampleMountainHeight(x, z, t),
      (x, z, _t, height, normalY, out) => {
        const heightNorm = THREE.MathUtils.clamp((height - 10) / 96, 0, 1);
        const slope = 1.0 - THREE.MathUtils.clamp(normalY, 0, 1);
        const rockMix = THREE.MathUtils.smoothstep(slope, 0.14, 0.36);
        const patch = fbm2D(x * 0.012, z * 0.012, 2, 1307);
        out.copy(serraForestCol).lerp(serraRockCol, rockMix * 0.82 + patch * 0.18);
        out.lerp(serraMistCol, heightNorm * 0.62);
      }
    )
  );
  const mountainMesh = new THREE.Mesh(mountainGeo, terrainMat);
  mountainMesh.name = 'vista-layer3-serra';
  mountainMesh.castShadow = false;
  mountainMesh.receiveShadow = false;
  mountainMesh.frustumCulled = false;
  group.add(mountainMesh);

  if (!resourceTracker) {
    disposables.push(
      () => apronGeo.dispose(),
      () => houseGeo.dispose(),
      () => canopyGeo.dispose(),
      () => hillsGeo.dispose(),
      () => mountainGeo.dispose(),
      () => terrainMat.dispose(),
      () => layer1Mat.dispose()
    );
  }

  return {
    group,
    apronGrassSlots,
    dispose: () => {
      disposables.forEach((fn) => fn());
    },
  };
}
