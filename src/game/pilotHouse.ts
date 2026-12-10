import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ResourceTracker } from './core/ResourceTracker';
import { applyDirtGradientShader, getRoofTilePbr, getSharedArchitecturalTextures } from './materials/pbrCache';
import { DoorTarget } from './types';

export interface PilotHouseHandle {
  group: THREE.Group;
  doorTarget: DoorTarget;
  nightMaterials: {
    glassMats: THREE.MeshStandardMaterial[];
    curtainMats: THREE.MeshStandardMaterial[];
    sconceMats: THREE.MeshStandardMaterial[];
  };
  dispose: () => void;
}

const GROUND_Y = 0.4;

/**
 * Generates clean world-scaled box UVs so repeated masonry, stone, slats, and tile
 * textures maintain uniform physical scale on walls, pillars, and trim.
 */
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
    // BoxGeometry positions are already in world-scale meters (-sx/2..+sx/2, etc.)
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

/**
 * Builds a pitched roof slope prism oriented along X (ridge East-West) or Z (ridge North-South)
 * with clean aligned roof-tile UVs and wood-slat soffit underside.
 */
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

  // Compute outward slope normal in cross-section plane (u_perp, y)
  const dirH = sideSign * runHorizontal;
  const dirY = -riseVertical;
  const nLen = Math.hypot(dirH, dirY);
  // Exact perpendicular normal to (sideSign*run, -rise) pointing +Y
  let pH = riseVertical / nLen * sideSign;
  let pY = runHorizontal / nLen;
  if (pY < 0) {
    pH = -pH;
    pY = -pY;
  }
  const offH = pH * thickness;
  const offY = pY * thickness;

  // 4 cross-section corners in (H, Y): topRidge, topEave, botEave, botRidge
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
    if (!flipWinding) {
      pushQuad(p0, p1, p2, p3, uv0, uv1, uv2, uv3);
    } else {
      pushQuad(p0, p3, p2, p1, uv0, uv3, uv2, uv1);
    }
  };

  // Top roof tile surface
  emitOrientedQuad(pTR0, pTE0, pTE1, pTR1, [0, vSlope], [0, 0], [uLen, 0], [uLen, vSlope]);
  // Underside soffit surface
  emitOrientedQuad(pBR0, pBR1, pBE1, pBE0, [0, vSlope], [uLen, vSlope], [uLen, 0], [0, 0]);
  // Eave front edge
  emitOrientedQuad(pTE0, pBE0, pBE1, pTE1, [0, vThick], [0, 0], [uLen, 0], [uLen, vThick]);
  // Ridge seam edge
  emitOrientedQuad(pTR0, pTR1, pBR1, pBR0, [0, vThick], [uLen, vThick], [uLen, 0], [0, 0]);
  // Gable rake caps
  emitOrientedQuad(pTR0, pBR0, pBE0, pTE0, [0, vSlope], [0, vSlope - vThick], [vSlope, 0], [vSlope, vThick]);
  emitOrientedQuad(pTR1, pTE1, pBE1, pBR1, [0, vSlope], [vSlope, vThick], [vSlope, 0], [0, vSlope - vThick]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Triangular masonry gable tympanum wall sitting cleanly above the rectangular wall box.
 */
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
  if (alongZBase) {
    geo.rotateY(Math.PI * 0.5);
  }
  geo.computeVertexNormals();

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const inv = 1 / tileMeters;
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(norm.getX(i));
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    uv.setXY(i, (nx > 0.5 ? z : x) * inv, y * inv);
  }
  uv.needsUpdate = true;
  return geo;
}

export function buildPlot3PilotHouse(
  maxAnisotropy: number,
  castShadows: boolean,
  resourceTracker?: ResourceTracker,
  mobileLite = false
): PilotHouseHandle {
  const group = new THREE.Group();
  group.name = 'plot3-pilot-house-1';

  const trackedGeos: THREE.BufferGeometry[] = [];
  const trackedMats: THREE.Material[] = [];
  const trackedInstanced: THREE.InstancedMesh[] = [];
  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    trackedGeos.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    trackedMats.push(m);
    return m;
  };
  const getGeo = <T extends THREE.BufferGeometry>(key: string, factory: () => T): T =>
    resourceTracker ? resourceTracker.getOrCreateGeometry(key, factory) : trackG(factory());

  const tex = mobileLite ? null : getSharedArchitecturalTextures(resourceTracker, maxAnisotropy);

  // Calibrated PBR Material Library (Desktop/PC) vs lightweight solid MeshLambertMaterial (Mobile Lite)
  const stuccoMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xebe3d5 })
      : (() => {
          const m = new THREE.MeshStandardMaterial({
            map: tex!.stuccoMap,
            normalMap: tex!.stuccoNormal,
            normalScale: new THREE.Vector2(0.55, 0.55),
            roughnessMap: tex!.stuccoRoughness,
            roughness: 0.9,
            metalness: 0.0,
            envMapIntensity: 0.54,
          });
          applyDirtGradientShader(m, GROUND_Y, 0.9, 0.22);
          return m;
        })()
  );

  const stoneMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x8d887e })
      : new THREE.MeshStandardMaterial({
          map: tex!.stoneMap,
          normalMap: tex!.stoneNormal,
          normalScale: new THREE.Vector2(1.05, 1.05),
          roughness: 0.86,
          metalness: 0.0,
          envMapIntensity: 0.45,
        })
  );

  const woodSlatsMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x8f5e36 })
      : new THREE.MeshStandardMaterial({
          map: tex!.woodSlatsMap,
          normalMap: tex!.woodSlatsNormal,
          normalScale: new THREE.Vector2(0.9, 0.9),
          roughness: 0.68,
          metalness: 0.02,
          envMapIntensity: 0.55,
        })
  );

  const roofPbr = mobileLite
    ? null
    : getRoofTilePbr(resourceTracker, maxAnisotropy, maxAnisotropy <= 4 ? 512 : 1024);
  const roofTileMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x9c4d38 })
      : new THREE.MeshStandardMaterial({
          map: roofPbr!.map,
          normalMap: roofPbr!.normalMap,
          normalScale: new THREE.Vector2(1.2, 1.2),
          roughnessMap: roofPbr!.roughnessMap,
          aoMap: roofPbr!.aoMap,
          aoMapIntensity: 0.86,
          roughness: 0.82,
          metalness: 0.02,
          envMapIntensity: 0.48,
        })
  );

  const garageDoorMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x4b515a })
      : new THREE.MeshStandardMaterial({
          map: tex!.garageDoorMap,
          normalMap: tex!.garageDoorNormal,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughness: 0.42,
          metalness: 0.28,
          envMapIntensity: 0.78,
        })
  );

  const porchTileMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xc8c0b4 })
      : new THREE.MeshStandardMaterial({
          map: tex!.porchTileMap,
          normalMap: tex!.porchTileNormal,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughness: 0.74,
          metalness: 0.02,
          envMapIntensity: 0.5,
        })
  );

  const whiteTrimMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xf1ece3 })
      : new THREE.MeshStandardMaterial({
          color: 0xf1ece3,
          roughness: 0.48,
          metalness: 0.04,
          envMapIntensity: 0.62,
        })
  );

  const darkFrameMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x262c34 })
      : new THREE.MeshStandardMaterial({
          color: 0x262c34,
          roughness: 0.36,
          metalness: 0.52,
          envMapIntensity: 0.85,
        })
  );

  const brushedSteelMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xc2c8d0 })
      : new THREE.MeshStandardMaterial({
          color: 0xc2c8d0,
          roughness: 0.28,
          metalness: 0.82,
          envMapIntensity: 0.95,
        })
  );

  const glassMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0x456582,
          transparent: true,
          opacity: 0.68,
        })
      : new THREE.MeshPhysicalMaterial({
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
  );

  const curtainMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0xece6dc })
      : new THREE.MeshStandardMaterial({
          color: 0xece6dc,
          roughness: 0.92,
          metalness: 0.0,
          envMapIntensity: 0.24,
        })
  );

  const interiorShadowMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x1e2228 })
      : new THREE.MeshStandardMaterial({
          color: 0x1e2228,
          roughness: 0.95,
          metalness: 0.0,
          envMapIntensity: 0.12,
        })
  );

  const flatRoofMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x5c6066 })
      : new THREE.MeshStandardMaterial({
          color: 0x5c6066,
          roughness: 0.9,
          metalness: 0.02,
          envMapIntensity: 0.4,
        })
  );

  const sconceGlowMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0xfff3d8,
          emissive: 0xffb85c,
          emissiveIntensity: 1.5,
        })
      : new THREE.MeshStandardMaterial({
          color: 0xfff3d8,
          emissive: 0xffb85c,
          emissiveIntensity: 1.5,
          roughness: 0.22,
          metalness: 0.0,
        })
  );

  const soilMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({ color: 0x4b3b2c })
      : new THREE.MeshStandardMaterial({
          map: tex!.mulchMap,
          normalMap: tex!.mulchNormal,
          normalScale: new THREE.Vector2(1.25, 1.25),
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.22,
        })
  );

  // Batching collectors: untextured boxes -> InstancedMesh; textured UV-scaled boxes -> merged per material
  const instancedBuckets = new Map<
    string,
    { mat: THREE.Material; shadowCast: boolean; matrices: THREE.Matrix4[] }
  >();
  const mergedBuckets = new Map<
    string,
    { mat: THREE.Material; shadowCast: boolean; geos: THREE.BufferGeometry[] }
  >();
  const _boxPos = new THREE.Vector3();
  const _boxQuat = new THREE.Quaternion();
  const _boxScale = new THREE.Vector3();
  const _boxMat4 = new THREE.Matrix4();

  const addBox = (
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    x: number,
    yCenter: number,
    z: number,
    mat: THREE.Material,
    uvScaleMeters?: number,
    shadowCast = true
  ): void => {
    const sc = castShadows && shadowCast;
    const key = `${mat.uuid}:${sc ? '1' : '0'}`;

    if (parent !== group) {
      parent.updateMatrix();
    }

    if (uvScaleMeters) {
      const geo = new THREE.BoxGeometry(w, h, d);
      applyBoxWorldUvs(geo, w, h, d, uvScaleMeters);
      geo.translate(x, yCenter, z);
      if (parent !== group) {
        geo.applyMatrix4(parent.matrix);
      }
      let bucket = mergedBuckets.get(key);
      if (!bucket) {
        bucket = { mat, shadowCast: sc, geos: [] };
        mergedBuckets.set(key, bucket);
      }
      bucket.geos.push(geo);
      return;
    }

    _boxPos.set(x, yCenter, z);
    _boxQuat.identity();
    _boxScale.set(w, h, d);
    _boxMat4.compose(_boxPos, _boxQuat, _boxScale);
    if (parent !== group) {
      _boxMat4.premultiply(parent.matrix);
    }

    let bucket = instancedBuckets.get(key);
    if (!bucket) {
      bucket = { mat, shadowCast: sc, matrices: [] };
      instancedBuckets.set(key, bucket);
    }
    bucket.matrices.push(_boxMat4.clone());
  };

  // =========================================================================
  // 1. CORPO PRINCIPAL (2 PAVIMENTOS): X: -7.35 .. +3.65, Z: 30.25 .. 39.25
  // =========================================================================
  const mainX0 = -7.35;
  const mainX1 = 3.65;
  const mainZ0 = 30.25;
  const mainZ1 = 39.25;
  const mainW = mainX1 - mainX0; // 11.00
  const mainD = mainZ1 - mainZ0; // 9.00
  const mainCX = (mainX0 + mainX1) * 0.5; // -1.85
  const mainCZ = (mainZ0 + mainZ1) * 0.5; // 34.75

  // Stone plinth (0.68 m) + drip ledge (proportional 1.05 m linear world stone UV)
  addBox(group, mainW + 0.08, 0.68, mainD + 0.08, mainCX, GROUND_Y + 0.34, mainCZ, stoneMat, 1.05);
  addBox(
    group,
    mainW + 0.11,
    0.05,
    mainD + 0.11,
    mainCX,
    GROUND_Y + 0.695,
    mainCZ,
    whiteTrimMat,
    undefined,
    false
  );

  // Main textured stucco body (Y: 1.08 .. 6.60)
  addBox(
    group,
    mainW,
    5.52,
    mainD,
    mainCX,
    GROUND_Y + 0.68 + 5.52 * 0.5,
    mainCZ,
    stuccoMat,
    2.4
  );

  // White architectural belt dividing ground and 2nd story (0.22 m tall, uninterrupted across facade)
  addBox(
    group,
    mainW + 0.12,
    0.22,
    mainD + 0.12,
    mainCX,
    GROUND_Y + 3.23,
    mainCZ,
    whiteTrimMat
  );

  // Split vertical wood-slat architectural panels on the right column (ground & upper separated by white belt)
  const slatPanelX = 2.35;
  const slatPanelW = 1.28;
  // Ground-floor wood-slat panel (Y: 1.12 .. 3.52)
  addBox(
    group,
    slatPanelW,
    2.4,
    0.045,
    slatPanelX,
    GROUND_Y + 1.92,
    mainZ1 + 0.0225,
    woodSlatsMat,
    0.85
  );
  addBox(group, 0.045, 2.4, 0.055, slatPanelX - slatPanelW * 0.5 - 0.022, GROUND_Y + 1.92, mainZ1 + 0.025, darkFrameMat);
  addBox(group, 0.045, 2.4, 0.055, slatPanelX + slatPanelW * 0.5 + 0.022, GROUND_Y + 1.92, mainZ1 + 0.025, darkFrameMat);

  // Upper-floor wood-slat panel (Y: 3.74 .. 6.58)
  addBox(
    group,
    slatPanelW,
    2.84,
    0.045,
    slatPanelX,
    GROUND_Y + 4.76,
    mainZ1 + 0.0225,
    woodSlatsMat,
    0.85
  );
  addBox(group, 0.045, 2.84, 0.055, slatPanelX - slatPanelW * 0.5 - 0.022, GROUND_Y + 4.76, mainZ1 + 0.025, darkFrameMat);
  addBox(group, 0.045, 2.84, 0.055, slatPanelX + slatPanelW * 0.5 + 0.022, GROUND_Y + 4.76, mainZ1 + 0.025, darkFrameMat);

  // =========================================================================
  // 2. GARAGEM LATERAL TÉRREA (À ESQUERDA): X: -11.35 .. -7.35, Z: 31.10 .. 38.75
  // =========================================================================
  const garX0 = -11.35;
  const garX1 = -7.35;
  const garZ0 = 31.1;
  const garZ1 = 38.75;
  const garW = garX1 - garX0; // 4.00
  const garD = garZ1 - garZ0; // 7.65
  const garCX = (garX0 + garX1) * 0.5; // -9.35
  const garCZ = (garZ0 + garZ1) * 0.5; // 34.925

  // Stone base around garage
  addBox(group, garW + 0.08, 0.68, garD + 0.08, garCX, GROUND_Y + 0.34, garCZ, stoneMat, 1.05);
  addBox(
    group,
    garW + 0.11,
    0.05,
    garD + 0.11,
    garCX,
    GROUND_Y + 0.695,
    garCZ,
    whiteTrimMat,
    undefined,
    false
  );

  // Garage stucco volume (up to parapet base Y = 3.48)
  addBox(
    group,
    garW,
    2.4,
    garD,
    garCX,
    GROUND_Y + 0.68 + 1.2,
    garCZ,
    stuccoMat,
    2.4
  );

  // Garage parapet walls + white coping drip ledge (total height 3.35 m -> top Y = 3.75)
  addBox(group, garW + 0.12, 0.27, garD + 0.12, garCX, GROUND_Y + 3.215, garCZ, whiteTrimMat);
  addBox(
    group,
    garW - 0.36,
    0.06,
    garD - 0.36,
    garCX,
    GROUND_Y + 3.22,
    garCZ,
    flatRoofMat,
    undefined,
    false
  );

  // Recessed sectional garage door (2.85 m x 2.32 m) + white raised frame
  const gDoorW = 2.85;
  const gDoorH = 2.32;
  addBox(
    group,
    gDoorW + 0.06,
    gDoorH + 0.04,
    0.06,
    garCX,
    GROUND_Y + 0.02 + gDoorH * 0.5,
    garZ1 - 0.02,
    interiorShadowMat,
    undefined,
    false
  );
  addBox(
    group,
    gDoorW,
    gDoorH,
    0.06,
    garCX,
    GROUND_Y + 0.02 + gDoorH * 0.5,
    garZ1 - 0.01,
    garageDoorMat,
    1.5
  );
  // Left, right, and top raised white garage jambs
  addBox(group, 0.15, gDoorH + 0.14, 0.11, garCX - gDoorW * 0.5 - 0.075, GROUND_Y + (gDoorH + 0.14) * 0.5, garZ1 + 0.02, whiteTrimMat);
  addBox(group, 0.15, gDoorH + 0.14, 0.11, garCX + gDoorW * 0.5 + 0.075, GROUND_Y + (gDoorH + 0.14) * 0.5, garZ1 + 0.02, whiteTrimMat);
  addBox(group, gDoorW + 0.3, 0.16, 0.12, garCX, GROUND_Y + gDoorH + 0.1, garZ1 + 0.025, whiteTrimMat);
  // Subtle garage handle
  addBox(group, 0.22, 0.035, 0.04, garCX, GROUND_Y + 0.92, garZ1 + 0.035, brushedSteelMat, undefined, false);

  // =========================================================================
  // 3. TELHADO CERÂMICO EM CAMADAS (DUAS ÁGUAS LESTE-OESTE)
  // =========================================================================
  const eaveY = GROUND_Y + 6.2; // 6.60
  const roofRise = 2.65; // ridge at 9.25
  const overhang = 0.75;
  const roofLenX = mainW + overhang * 2; // 12.50
  const roofHalfRun = mainD * 0.5 + overhang; // 5.25

  // Masonry triangular gable walls at West & East ends
  const gableGeo = trackG(createTriangularGableGeometry(mainD, roofRise - 0.06, 0.28, true, 2.1));
  const westGable = new THREE.Mesh(gableGeo, stuccoMat);
  westGable.position.set(mainX0 + 0.14, eaveY, mainCZ);
  westGable.castShadow = castShadows;
  westGable.receiveShadow = true;
  group.add(westGable);

  const eastGable = new THREE.Mesh(gableGeo, stuccoMat);
  eastGable.position.set(mainX1 - 0.14, eaveY, mainCZ);
  eastGable.castShadow = castShadows;
  eastGable.receiveShadow = true;
  group.add(eastGable);

  // South & North ceramic roof slopes
  const southSlopeGeo = trackG(
    createGableRoofSlopeGeometry(roofLenX, roofHalfRun, roofRise, 0.13, 1, true, 1.35)
  );
  const southSlope = new THREE.Mesh(southSlopeGeo, roofTileMat);
  southSlope.position.set(mainCX, eaveY, mainCZ);
  southSlope.castShadow = castShadows;
  southSlope.receiveShadow = true;
  group.add(southSlope);

  const northSlopeGeo = trackG(
    createGableRoofSlopeGeometry(roofLenX, roofHalfRun, roofRise, 0.13, -1, true, 1.35)
  );
  const northSlope = new THREE.Mesh(northSlopeGeo, roofTileMat);
  northSlope.position.set(mainCX, eaveY, mainCZ);
  northSlope.castShadow = castShadows;
  northSlope.receiveShadow = true;
  group.add(northSlope);

  // Wood-slat soffit panels underneath the front, back, and gable eaves
  const soffitSlopeLen = Math.hypot(roofHalfRun, roofRise);
  const slopeAngle = Math.atan2(roofRise, roofHalfRun);
  const soffitOffset = 0.095;
  // Front & back horizontal eave soffits + angled rake soffits
  addBox(
    group,
    roofLenX - 0.08,
    0.04,
    overhang + 0.06,
    mainCX,
    eaveY - 0.04,
    mainZ1 + overhang * 0.5 - 0.02,
    woodSlatsMat,
    0.95,
    false
  );
  addBox(
    group,
    roofLenX - 0.08,
    0.04,
    overhang + 0.06,
    mainCX,
    eaveY - 0.04,
    mainZ0 - overhang * 0.5 + 0.02,
    woodSlatsMat,
    0.95,
    false
  );

  // Sloped underside wood-slat lining on West & East gable overhangs
  const addRakeSoffit = (xPos: number, sideSign: 1 | -1) => {
    const geo = trackG(new THREE.BoxGeometry(overhang + 0.04, 0.04, soffitSlopeLen - 0.08));
    applyBoxWorldUvs(geo, overhang + 0.04, 0.04, soffitSlopeLen - 0.08, 0.95);
    const mesh = new THREE.Mesh(geo, woodSlatsMat);
    mesh.position.set(
      xPos,
      eaveY + roofRise * 0.5 - soffitOffset,
      mainCZ + sideSign * (roofHalfRun * 0.5)
    );
    mesh.rotation.x = sideSign * slopeAngle;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  addRakeSoffit(mainX0 - overhang * 0.5 + 0.02, 1);
  addRakeSoffit(mainX0 - overhang * 0.5 + 0.02, -1);
  addRakeSoffit(mainX1 + overhang * 0.5 - 0.02, 1);
  addRakeSoffit(mainX1 + overhang * 0.5 - 0.02, -1);

  // White fascia boards (testeiras) along South & North eaves + East/West gable rakes
  addBox(
    group,
    roofLenX + 0.04,
    0.19,
    0.055,
    mainCX,
    eaveY - 0.02,
    mainZ1 + overhang + 0.015,
    whiteTrimMat
  );
  addBox(
    group,
    roofLenX + 0.04,
    0.19,
    0.055,
    mainCX,
    eaveY - 0.02,
    mainZ0 - overhang - 0.015,
    whiteTrimMat
  );

  const addGableFascia = (xEdge: number, sideSign: 1 | -1) => {
    const geo = trackG(new THREE.BoxGeometry(0.055, 0.19, soffitSlopeLen + 0.06));
    const mesh = new THREE.Mesh(geo, whiteTrimMat);
    mesh.position.set(
      xEdge,
      eaveY + roofRise * 0.5 + 0.01,
      mainCZ + sideSign * (roofHalfRun * 0.5)
    );
    mesh.rotation.x = sideSign * slopeAngle;
    mesh.castShadow = castShadows;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  addGableFascia(mainX0 - overhang - 0.02, 1);
  addGableFascia(mainX0 - overhang - 0.02, -1);
  addGableFascia(mainX1 + overhang + 0.02, 1);
  addGableFascia(mainX1 + overhang + 0.02, -1);

  // Ceramic ridge cap (cumeeira)
  const ridgeGeo = trackG(new THREE.CylinderGeometry(0.14, 0.14, roofLenX + 0.08, 8, 1, false, 0, Math.PI));
  ridgeGeo.rotateZ(Math.PI * 0.5);
  ridgeGeo.rotateX(Math.PI * 0.5);
  const ridgeMesh = new THREE.Mesh(ridgeGeo, roofTileMat);
  ridgeMesh.position.set(mainCX, eaveY + roofRise + 0.03, mainCZ);
  ridgeMesh.castShadow = castShadows;
  group.add(ridgeMesh);

  // Horizontal gutters (calhas) & vertical corner downspouts (condutores)
  addBox(group, roofLenX + 0.08, 0.09, 0.11, mainCX, eaveY - 0.11, mainZ1 + overhang + 0.065, whiteTrimMat);
  addBox(group, roofLenX + 0.08, 0.09, 0.11, mainCX, eaveY - 0.11, mainZ0 - overhang - 0.065, whiteTrimMat);

  const downspoutGeo = getGeo('pilot:downspout-geo', () =>
    new THREE.CylinderGeometry(0.042, 0.042, 6.08, 10)
  );
  const downspoutPositions: Array<[number, number]> = [
    [mainX0 - 0.04, mainZ1 + 0.05],
    [mainX1 + 0.04, mainZ1 + 0.05],
    [mainX0 - 0.04, mainZ0 - 0.05],
    [mainX1 + 0.04, mainZ0 - 0.05],
  ];
  const downspoutInst = new THREE.InstancedMesh(
    downspoutGeo,
    whiteTrimMat,
    downspoutPositions.length
  );
  downspoutInst.castShadow = castShadows;
  downspoutInst.receiveShadow = true;
  downspoutInst.name = 'pilot-downspouts-instanced';
  for (let i = 0; i < downspoutPositions.length; i++) {
    const [dx, dz] = downspoutPositions[i];
    _boxMat4.makeTranslation(dx, GROUND_Y + 3.04, dz);
    downspoutInst.setMatrixAt(i, _boxMat4);
  }
  downspoutInst.instanceMatrix.needsUpdate = true;
  downspoutInst.computeBoundingSphere();
  group.add(downspoutInst);
  trackedInstanced.push(downspoutInst);

  // =========================================================================
  // 4. VARANDA FRONTAL COBERTA (X: -6.40 .. -2.10, Z: 39.25 .. 40.90)
  // =========================================================================
  const porchX0 = -6.4;
  const porchX1 = -2.1;
  const porchZ0 = 39.25;
  const porchZ1 = 40.9;
  const porchW = porchX1 - porchX0; // 4.30
  const porchD = porchZ1 - porchZ0; // 1.65
  const porchCX = (porchX0 + porchX1) * 0.5; // -4.25
  const porchCZ = (porchZ0 + porchZ1) * 0.5; // 40.075
  const porchTopY = GROUND_Y + 0.26; // 0.66

  // Elevated stone plinth + anti-slip ceramic porch floor
  addBox(group, porchW, 0.21, porchD, porchCX, GROUND_Y + 0.105, porchCZ, stoneMat, 1.05);
  addBox(group, porchW + 0.06, 0.055, porchD + 0.05, porchCX, porchTopY - 0.025, porchCZ + 0.01, porchTileMat, 1.15);

  // Front access step aligned with open left side of the porch (X: -6.20 .. -4.35)
  addBox(group, 1.85, 0.09, 0.44, -5.275, GROUND_Y + 0.045, porchZ1 + 0.22, stoneMat, 1.05);
  addBox(group, 1.9, 0.045, 0.46, -5.275, GROUND_Y + 0.112, porchZ1 + 0.22, porchTileMat, 1.15);

  // Two masonry porch columns at front corners
  const colPositions = [porchX0 + 0.18, porchX1 - 0.18];
  for (const cx of colPositions) {
    addBox(group, 0.34, 0.42, 0.34, cx, porchTopY + 0.21, porchZ1 - 0.18, stoneMat, 1.05);
    addBox(group, 0.28, 2.26, 0.28, cx, porchTopY + 0.42 + 1.13, porchZ1 - 0.18, stuccoMat, 2.4);
    addBox(group, 0.34, 0.1, 0.34, cx, porchTopY + 2.68, porchZ1 - 0.18, whiteTrimMat);
  }

  // Porch entablature beam + side tie beams
  const porchEaveY = porchTopY + 2.78; // 3.44
  addBox(group, porchW + 0.08, 0.22, 0.28, porchCX, porchEaveY - 0.08, porchZ1 - 0.18, whiteTrimMat);
  addBox(group, 0.22, 0.2, porchD, porchX0 + 0.18, porchEaveY - 0.08, porchCZ, whiteTrimMat);
  addBox(group, 0.22, 0.2, porchD, porchX1 - 0.18, porchEaveY - 0.08, porchCZ, whiteTrimMat);

  // White slatted balustrade on the right half of the porch (X: -4.35 .. -2.40)
  const railX0 = -4.35;
  const railX1 = -2.42;
  const railW = railX1 - railX0;
  const railCX = (railX0 + railX1) * 0.5;
  addBox(group, railW, 0.065, 0.085, railCX, porchTopY + 0.88, porchZ1 - 0.18, whiteTrimMat);
  addBox(group, railW, 0.055, 0.075, railCX, porchTopY + 0.14, porchZ1 - 0.18, whiteTrimMat);
  const picketCount = 12;
  for (let i = 0; i < picketCount; i++) {
    const px = railX0 + 0.08 + (i / (picketCount - 1)) * (railW - 0.16);
    addBox(group, 0.045, 0.72, 0.045, px, porchTopY + 0.51, porchZ1 - 0.18, whiteTrimMat);
  }
  addBox(group, 0.12, 0.92, 0.12, railX0, porchTopY + 0.46, porchZ1 - 0.18, whiteTrimMat);

  // Porch triangular pediment gable roof (ridge North-South)
  const pRoofW = porchW + 0.62; // 4.92 -> halfRun 2.46
  const pRoofD = porchD + 0.44; // 2.09
  const pRoofRise = 1.18;
  const pRoofCZ = porchCZ + 0.12;

  const pTympanumGeo = trackG(createTriangularGableGeometry(porchW - 0.1, pRoofRise - 0.05, 0.22, false, 1.9));
  const pTympanum = new THREE.Mesh(pTympanumGeo, stuccoMat);
  pTympanum.position.set(porchCX, porchEaveY, porchZ1 - 0.16);
  pTympanum.castShadow = castShadows;
  pTympanum.receiveShadow = true;
  group.add(pTympanum);

  // Wood-slat horizontal ceiling under porch roof
  addBox(group, porchW - 0.12, 0.04, porchD + 0.08, porchCX, porchEaveY - 0.03, porchCZ + 0.02, woodSlatsMat, 0.9, false);

  const pSlopeLeftGeo = trackG(
    createGableRoofSlopeGeometry(pRoofD, pRoofW * 0.5, pRoofRise, 0.1, -1, false, 1.25)
  );
  const pSlopeLeft = new THREE.Mesh(pSlopeLeftGeo, roofTileMat);
  pSlopeLeft.position.set(porchCX, porchEaveY, pRoofCZ);
  pSlopeLeft.castShadow = castShadows;
  pSlopeLeft.receiveShadow = true;
  group.add(pSlopeLeft);

  const pSlopeRightGeo = trackG(
    createGableRoofSlopeGeometry(pRoofD, pRoofW * 0.5, pRoofRise, 0.1, 1, false, 1.25)
  );
  const pSlopeRight = new THREE.Mesh(pSlopeRightGeo, roofTileMat);
  pSlopeRight.position.set(porchCX, porchEaveY, pRoofCZ);
  pSlopeRight.castShadow = castShadows;
  pSlopeRight.receiveShadow = true;
  group.add(pSlopeRight);

  // White front gable fascia boards on the porch pediment
  const pSlopeLen = Math.hypot(pRoofW * 0.5, pRoofRise);
  const pSlopeAng = Math.atan2(pRoofRise, pRoofW * 0.5);
  const addPorchFascia = (sideSign: 1 | -1) => {
    const geo = trackG(new THREE.BoxGeometry(pSlopeLen + 0.06, 0.15, 0.055));
    const mesh = new THREE.Mesh(geo, whiteTrimMat);
    mesh.position.set(
      porchCX + sideSign * (pRoofW * 0.25),
      porchEaveY + pRoofRise * 0.5 + 0.01,
      pRoofCZ + pRoofD * 0.5 + 0.02
    );
    mesh.rotation.z = -sideSign * pSlopeAng;
    mesh.castShadow = castShadows;
    group.add(mesh);
  };
  addPorchFascia(-1);
  addPorchFascia(1);

  const pRidgeGeo = trackG(new THREE.CylinderGeometry(0.11, 0.11, pRoofD + 0.06, 8, 1, false, 0, Math.PI));
  pRidgeGeo.rotateY(Math.PI * 0.5);
  pRidgeGeo.rotateX(Math.PI * 0.5);
  const pRidge = new THREE.Mesh(pRidgeGeo, roofTileMat);
  pRidge.position.set(porchCX, porchEaveY + pRoofRise + 0.02, pRoofCZ);
  pRidge.castShadow = castShadows;
  group.add(pRidge);

  // =========================================================================
  // 5. ESQUADRIAS PROFUNDAS, PORTA E VIDROS REFLEXIVOS
  // =========================================================================
  type WallFace = 'south' | 'north' | 'east' | 'west';

  const buildDeepWindow = (
    face: WallFace,
    centerAlong: number,
    yBottom: number,
    wallPlane: number,
    width: number,
    height: number,
    mullionCols = 2,
    hasHorizontalBar = false
  ) => {
    const winGroup = new THREE.Group();
    const yMid = yBottom + height * 0.5;
    if (face === 'south') {
      winGroup.position.set(centerAlong, yMid, wallPlane);
    } else if (face === 'north') {
      winGroup.position.set(centerAlong, yMid, wallPlane);
      winGroup.rotation.y = Math.PI;
    } else if (face === 'east') {
      winGroup.position.set(wallPlane, yMid, centerAlong);
      winGroup.rotation.y = Math.PI * 0.5;
    } else {
      winGroup.position.set(wallPlane, yMid, centerAlong);
      winGroup.rotation.y = -Math.PI * 0.5;
    }

    // Matte light curtain/blind plane (#ece6dc) seated in front of solid wall surface
    addBox(winGroup, width - 0.08, height - 0.08, 0.012, 0, 0, 0.012, curtainMat, undefined, false);

    // 0.08 m deep shadow reveal cavity walls around the opening perimeter
    const revealDepth = 0.078;
    const revealZ = 0.052;
    addBox(winGroup, width - 0.04, 0.032, revealDepth, 0, height * 0.5 - 0.025, revealZ, interiorShadowMat, undefined, false);
    addBox(winGroup, width - 0.04, 0.032, revealDepth, 0, -height * 0.5 + 0.025, revealZ, interiorShadowMat, undefined, false);
    addBox(winGroup, 0.032, height - 0.04, revealDepth, -width * 0.5 + 0.025, 0, revealZ, interiorShadowMat, undefined, false);
    addBox(winGroup, 0.032, height - 0.04, revealDepth, width * 0.5 - 0.025, 0, revealZ, interiorShadowMat, undefined, false);

    // Semi-transparent reflective exterior glass pane positioned 0.08 m ahead of the curtain
    addBox(winGroup, width - 0.08, height - 0.08, 0.014, 0, 0, 0.092, glassMat, undefined, false);

    // Raised white masonry casing (guarnição) framing the full recessed depth
    const trimW = 0.095;
    const trimD = 0.125;
    addBox(winGroup, trimW, height + trimW * 2, trimD, -width * 0.5 - trimW * 0.5 + 0.01, 0, 0.062, whiteTrimMat);
    addBox(winGroup, trimW, height + trimW * 2, trimD, width * 0.5 + trimW * 0.5 - 0.01, 0, 0.062, whiteTrimMat);
    addBox(winGroup, width + trimW * 2, trimW, trimD, 0, height * 0.5 + trimW * 0.5 - 0.01, 0.062, whiteTrimMat);

    // Projecting windowsill (peitoril)
    addBox(winGroup, width + trimW * 2 + 0.08, 0.085, 0.17, 0, -height * 0.5 - 0.035, 0.085, whiteTrimMat);

    // Dark anodized aluminum sash frame + mullions flush with glass
    const frameT = 0.045;
    addBox(winGroup, width, frameT, 0.036, 0, height * 0.5 - frameT * 0.5, 0.096, darkFrameMat, undefined, false);
    addBox(winGroup, width, frameT, 0.036, 0, -height * 0.5 + frameT * 0.5, 0.096, darkFrameMat, undefined, false);
    addBox(winGroup, frameT, height, 0.036, -width * 0.5 + frameT * 0.5, 0, 0.096, darkFrameMat, undefined, false);
    addBox(winGroup, frameT, height, 0.036, width * 0.5 - frameT * 0.5, 0, 0.096, darkFrameMat, undefined, false);

    for (let c = 1; c < mullionCols; c++) {
      const mx = -width * 0.5 + (c / mullionCols) * width;
      addBox(winGroup, 0.036, height - frameT, 0.036, mx, 0, 0.096, darkFrameMat, undefined, false);
    }
    if (hasHorizontalBar) {
      addBox(winGroup, width - frameT, 0.032, 0.036, 0, 0.08, 0.096, darkFrameMat, undefined, false);
    }

    // NOTE: winGroup is not added to group because addBox bakes parent.matrix directly into instanced/merged batches.
  };

  // Main Front Door inside porch (X = -5.28, Z = 39.25) with recessed sheer curtain behind glass
  const doorW = 1.12;
  const doorH = 2.24;
  const doorX = -5.28;
  const doorGroup = new THREE.Group();
  doorGroup.position.set(doorX, porchTopY + doorH * 0.5, mainZ1);
  // White door casing (guarnição) projecting cleanly to hold glass & curtain depth
  addBox(doorGroup, 0.11, doorH + 0.1, 0.13, -doorW * 0.5 - 0.055, 0.04, 0.065, whiteTrimMat);
  addBox(doorGroup, 0.11, doorH + 0.1, 0.13, doorW * 0.5 + 0.055, 0.04, 0.065, whiteTrimMat);
  addBox(doorGroup, doorW + 0.22, 0.11, 0.135, 0, doorH * 0.5 + 0.055, 0.067, whiteTrimMat);
  // Matte light curtain 0.08 m behind door glass
  addBox(doorGroup, doorW - 0.22, doorH - 0.4, 0.012, 0, 0.11, 0.012, curtainMat, undefined, false);
  // Door leaf: wood outer stiles/rails + semi-transparent reflective glass insert + French grid + handle
  addBox(doorGroup, 0.12, doorH, 0.045, -doorW * 0.5 + 0.06, 0, 0.082, woodSlatsMat, 0.85);
  addBox(doorGroup, 0.12, doorH, 0.045, doorW * 0.5 - 0.06, 0, 0.082, woodSlatsMat, 0.85);
  addBox(doorGroup, doorW - 0.24, 0.34, 0.045, 0, -doorH * 0.5 + 0.17, 0.082, woodSlatsMat, 0.85);
  addBox(doorGroup, doorW - 0.24, 0.12, 0.045, 0, doorH * 0.5 - 0.06, 0.082, woodSlatsMat, 0.85);
  addBox(doorGroup, doorW - 0.24, doorH - 0.44, 0.014, 0, 0.11, 0.092, glassMat, undefined, false);
  addBox(doorGroup, 0.032, doorH - 0.44, 0.03, 0, 0.11, 0.094, whiteTrimMat, undefined, false);
  addBox(doorGroup, doorW - 0.24, 0.032, 0.03, 0, 0.45, 0.094, whiteTrimMat, undefined, false);
  addBox(doorGroup, doorW - 0.24, 0.032, 0.03, 0, -0.22, 0.094, whiteTrimMat, undefined, false);
  addBox(doorGroup, 0.03, 0.24, 0.04, doorW * 0.5 - 0.075, -0.04, 0.115, brushedSteelMat, undefined, false);
  // doorGroup transforms are baked directly by addBox into instanced/merged batches.

  // Warm exterior wall sconce (arandela) beside main entrance with glowing warm emitter
  addBox(group, 0.15, 0.04, 0.11, -4.32, porchTopY + 1.84, mainZ1 + 0.055, darkFrameMat, undefined, false);
  addBox(group, 0.15, 0.04, 0.11, -4.32, porchTopY + 1.6, mainZ1 + 0.055, darkFrameMat, undefined, false);
  addBox(group, 0.12, 0.2, 0.07, -4.32, porchTopY + 1.72, mainZ1 + 0.045, sconceGlowMat, undefined, false);

  // South (+Z) facade windows — living room window clearly shifted right of veranda gable eave (-1.79)
  buildDeepWindow('south', -3.18, 1.32, mainZ1, 1.24, 1.52, 2, false); // under porch
  buildDeepWindow('south', 0.05, 1.32, mainZ1, 1.88, 1.56, 3, false);  // living room centered in clear span
  buildDeepWindow('south', -5.75, 4.42, mainZ1, 1.48, 1.44, 2, true);  // upper left
  buildDeepWindow('south', 0.05, 4.42, mainZ1, 1.88, 1.44, 3, true);   // upper center-right aligned
  // Narrow architectural windows centered in the ground & upper wood-slat panels
  buildDeepWindow('south', slatPanelX, GROUND_Y + 1.25, mainZ1 + 0.045, 0.56, 1.38, 1, true);
  buildDeepWindow('south', slatPanelX, GROUND_Y + 4.02, mainZ1 + 0.045, 0.56, 1.44, 1, true);

  // East (+X) facade windows
  buildDeepWindow('east', 36.65, 1.35, mainX1, 1.55, 1.5, 2, false);
  buildDeepWindow('east', 32.85, 1.35, mainX1, 1.45, 1.5, 2, false);
  buildDeepWindow('east', 36.65, 4.42, mainX1, 1.55, 1.44, 2, true);
  buildDeepWindow('east', 32.85, 4.42, mainX1, 1.45, 1.44, 2, true);

  // West (-X) facade windows (2nd floor above garage + garage side window)
  buildDeepWindow('west', 36.65, 4.42, mainX0, 1.45, 1.44, 2, true);
  buildDeepWindow('west', 32.85, 4.42, mainX0, 1.45, 1.44, 2, true);
  buildDeepWindow('west', 34.85, 2.05, garX0, 1.45, 0.72, 2, false);

  // North (-Z) rear facade windows & service door (360-degree Drone Mode fidelity)
  buildDeepWindow('north', -0.65, 1.35, mainZ0, 1.95, 1.5, 3, false);
  buildDeepWindow('north', -0.65, 4.42, mainZ0, 1.95, 1.44, 3, true);
  buildDeepWindow('north', -5.35, 4.42, mainZ0, 1.45, 1.44, 2, true);
  addBox(group, 1.12, 2.24, 0.12, -5.35, GROUND_Y + 1.12, mainZ0 - 0.06, whiteTrimMat);
  addBox(group, 0.96, 2.15, 0.045, -5.35, GROUND_Y + 1.075, mainZ0 - 0.07, woodSlatsMat, 0.85);
  addBox(group, 0.56, 1.65, 0.012, -5.35, GROUND_Y + 1.2, mainZ0 - 0.015, curtainMat, undefined, false);
  addBox(group, 0.56, 1.65, 0.014, -5.35, GROUND_Y + 1.2, mainZ0 - 0.095, glassMat, undefined, false);

  // =========================================================================
  // 6. INTEGRAÇÃO COM O LOTE: MUROS DE ALVENARIA E PAISAGISMO TROPICAL
  // =========================================================================
  // Ceramic/stone stepping stones from front sidewalk (Z = 44.85) to porch step (Z = 41.35)
  const stepZCoords = [44.52, 43.78, 43.04, 42.3, 41.62];
  for (const sz of stepZCoords) {
    addBox(group, 1.42, 0.03, 0.52, -5.275, GROUND_Y + 0.015, sz, stoneMat, 0.95, false);
    addBox(group, 1.32, 0.025, 0.44, -5.275, GROUND_Y + 0.04, sz, porchTileMat, 1.15, false);
  }

  // Brazilian residential masonry perimeter walls replacing old wooden fence & green hedge
  const addBoundaryWallSegment = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    totalHeight: number
  ) => {
    const dx = Math.abs(x1 - x0);
    const dz = Math.abs(z1 - z0);
    const alongX = dx >= dz;
    const len = Math.max(dx, dz);
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const stoneH = 0.34;
    const capH = 0.075;
    const stuccoH = totalHeight - stoneH - capH;

    const wStone = alongX ? len : 0.26;
    const dStone = alongX ? 0.26 : len;
    const wStucco = alongX ? len : 0.21;
    const dStucco = alongX ? 0.21 : len;
    const wCap = alongX ? len + 0.08 : 0.29;
    const dCap = alongX ? 0.29 : len + 0.08;

    addBox(group, wStone, stoneH, dStone, cx, GROUND_Y + stoneH * 0.5, cz, stoneMat, 1.0);
    addBox(group, wStucco, stuccoH, dStucco, cx, GROUND_Y + stoneH + stuccoH * 0.5, cz, stuccoMat, 2.2);
    addBox(group, wCap, capH, dCap, cx, GROUND_Y + stoneH + stuccoH + capH * 0.5, cz, whiteTrimMat);
  };

  const addWallPillar = (x: number, z: number, totalHeight: number) => {
    const stoneH = 0.36;
    const capH = 0.07;
    const stuccoH = totalHeight - stoneH - capH;
    addBox(group, 0.34, stoneH, 0.34, x, GROUND_Y + stoneH * 0.5, z, stoneMat, 1.0);
    addBox(group, 0.3, stuccoH, 0.3, x, GROUND_Y + stoneH + stuccoH * 0.5, z, stuccoMat, 2.0);
    addBox(group, 0.38, capH, 0.38, x, GROUND_Y + stoneH + stuccoH + capH * 0.5, z, whiteTrimMat);
  };

  const leftWallX = -12.1;
  const rightWallX = 3.85;
  const rearWallZ = 22.2;
  const stepWallZ = 38.75;
  const frontWallZ = 44.25;

  // Left boundary wall (X = -12.10, from rear Z = 22.20 to sidewalk Z = 44.25)
  addBoundaryWallSegment(leftWallX, rearWallZ, leftWallX, stepWallZ, 1.75);
  addBoundaryWallSegment(leftWallX, stepWallZ, leftWallX, frontWallZ, 1.1);
  addWallPillar(leftWallX, rearWallZ, 1.82);
  addWallPillar(leftWallX, stepWallZ, 1.82);
  addWallPillar(leftWallX, frontWallZ + 0.14, 1.18);

  // Rear boundary wall (Z = 22.20, X = -12.10 .. 3.85)
  addBoundaryWallSegment(leftWallX, rearWallZ, rightWallX, rearWallZ, 1.75);

  // Right boundary wall (X = 3.85, from rear Z = 22.20 to sidewalk Z = 44.25)
  addBoundaryWallSegment(rightWallX, rearWallZ, rightWallX, stepWallZ, 1.75);
  addBoundaryWallSegment(rightWallX, stepWallZ, rightWallX, frontWallZ, 1.08);
  addWallPillar(rightWallX, rearWallZ, 1.82);
  addWallPillar(rightWallX, stepWallZ, 1.82);
  addWallPillar(rightWallX, frontWallZ + 0.14, 1.16);

  // Front stone-bordered planter bed (Z ≈ 39.88) covering X: -1.85 .. +3.60 cleanly over the old stoop
  const bedX0 = -1.85;
  const bedX1 = 3.6;
  const bedZ0 = 39.26;
  const bedZ1 = 40.52;
  const bedW = bedX1 - bedX0; // 5.45
  const bedD = bedZ1 - bedZ0; // 1.26
  const bedCX = (bedX0 + bedX1) * 0.5;
  const bedCZ = (bedZ0 + bedZ1) * 0.5;

  // Stone planter curbs (Y: 0.40 .. 0.65) + textured dark mulch/bark soil bed (Y: 0.60)
  addBox(group, bedW, 0.25, 0.14, bedCX, GROUND_Y + 0.125, bedZ1 - 0.07, stoneMat, 0.95);
  addBox(group, 0.14, 0.25, bedD, bedX0 + 0.07, GROUND_Y + 0.125, bedCZ, stoneMat, 0.95);
  addBox(group, 0.14, 0.25, bedD, bedX1 - 0.07, GROUND_Y + 0.125, bedCZ, stoneMat, 0.95);
  addBox(group, bedW - 0.26, 0.2, bedD - 0.16, bedCX, GROUND_Y + 0.1, bedCZ - 0.04, soilMat, 1.0, false);

  // Secondary small stone planter flanking the porch & driveway (X: -7.30 .. -6.45, Z: 39.26 .. 40.35)
  addBox(group, 0.92, 0.22, 0.12, -6.86, GROUND_Y + 0.11, 40.32, stoneMat, 0.95);
  addBox(group, 0.12, 0.22, 1.08, -7.26, GROUND_Y + 0.11, 39.8, stoneMat, 0.95);
  addBox(group, 0.72, 0.16, 0.92, -6.85, GROUND_Y + 0.08, 39.78, soilMat, 0.95, false);

  // =========================================================================
  // VEGETAÇÃO TROPICAL NATURAL: CAPIM ORNAMENTAL, FOLHAGENS LARGAS E 2 ARBUSTOS
  // =========================================================================
  // 1. Slender arching ornamental grass blade geometry
  const grassGeo = trackG(new THREE.PlaneGeometry(0.048, 0.46, 1, 4));
  const gPos = grassGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < gPos.count; i++) {
    const gx = gPos.getX(i);
    const gy = gPos.getY(i) + 0.23; // pivot at root
    const t = gy / 0.46;
    const taper = Math.max(0.06, 1.0 - t * 0.94);
    const archY = gy * (1.0 - t * 0.22);
    const archZ = t * t * 0.22;
    gPos.setX(i, gx * taper);
    gPos.setY(i, archY);
    gPos.setZ(i, archZ);
  }
  grassGeo.computeVertexNormals();

  // 2. Broad tropical foliage blade geometry (filodendro / alpínia style with V-fold midrib)
  const broadLeafGeo = trackG(new THREE.PlaneGeometry(0.28, 0.52, 2, 5));
  const bPos = broadLeafGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < bPos.count; i++) {
    const bx = bPos.getX(i);
    const by = bPos.getY(i) + 0.26; // pivot at petiole base
    const t = by / 0.52;
    // Narrow petiole base, broad midsection around t=0.45, pointed tip at t=1
    const widthCurve =
      t < 0.2
        ? 0.18 + (t / 0.2) * 0.62
        : t < 0.55
          ? 0.8 + ((t - 0.2) / 0.35) * 0.2
          : Math.max(0.05, 1.0 - ((t - 0.55) / 0.45) * 0.95);
    const foldZ = Math.abs(bx) * 0.16;
    const droopY = by * (1.0 - t * 0.18);
    const droopZ = Math.pow(t, 1.6) * 0.24 + foldZ;
    bPos.setX(i, bx * widthCurve);
    bPos.setY(i, droopY);
    bPos.setZ(i, droopZ);
  }
  broadLeafGeo.computeVertexNormals();

  const foliageMat = trackM(
    mobileLite
      ? new THREE.MeshLambertMaterial({
          color: 0xffffff,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.66,
          metalness: 0.0,
          side: THREE.DoubleSide,
          envMapIntensity: 0.48,
        })
  );

  // Asymmetric organic ornamental grass clumps (planter bed + front lawn sidewalk borders)
  interface GrassClumpSpec {
    x: number;
    y: number;
    z: number;
    scale: number;
    blades: number;
    hueShift: number;
  }

  const grassClumps: GrassClumpSpec[] = [
    // Inside main front planter (clustered organically, alternating with broad tropical plants)
    { x: -1.52, y: GROUND_Y + 0.19, z: 40.08, scale: 0.92, blades: 13, hueShift: 0.02 },
    { x: -1.04, y: GROUND_Y + 0.19, z: 39.72, scale: 1.08, blades: 14, hueShift: -0.01 },
    { x: -0.22, y: GROUND_Y + 0.19, z: 40.12, scale: 0.86, blades: 12, hueShift: 0.03 },
    { x: 0.74, y: GROUND_Y + 0.19, z: 39.74, scale: 1.04, blades: 14, hueShift: -0.02 },
    { x: 1.56, y: GROUND_Y + 0.19, z: 40.14, scale: 0.95, blades: 12, hueShift: 0.01 },
    { x: 2.38, y: GROUND_Y + 0.19, z: 39.76, scale: 1.12, blades: 15, hueShift: 0.0 },
    { x: 3.16, y: GROUND_Y + 0.19, z: 40.06, scale: 0.9, blades: 13, hueShift: 0.02 },
    // Small left porch planter
    { x: -6.92, y: GROUND_Y + 0.15, z: 40.04, scale: 0.88, blades: 12, hueShift: 0.02 },
    // Front sidewalk-edge organic grass border tufts (avoiding driveway X:-11.1..-8.05 and stepping path X:-6.1..-4.4)
    { x: -7.52, y: GROUND_Y, z: 44.36, scale: 1.05, blades: 14, hueShift: 0.01 },
    { x: -6.68, y: GROUND_Y, z: 44.48, scale: 0.88, blades: 11, hueShift: 0.03 },
    { x: -3.94, y: GROUND_Y, z: 44.44, scale: 0.96, blades: 13, hueShift: -0.01 },
    { x: -3.12, y: GROUND_Y, z: 44.32, scale: 1.12, blades: 15, hueShift: 0.02 },
    { x: -2.28, y: GROUND_Y, z: 44.5, scale: 0.84, blades: 11, hueShift: 0.0 },
    { x: -0.95, y: GROUND_Y, z: 44.42, scale: 1.02, blades: 14, hueShift: -0.02 },
    { x: 0.18, y: GROUND_Y, z: 44.52, scale: 0.9, blades: 12, hueShift: 0.03 },
    { x: 1.32, y: GROUND_Y, z: 44.38, scale: 1.08, blades: 14, hueShift: 0.01 },
    { x: 2.24, y: GROUND_Y, z: 44.48, scale: 0.94, blades: 12, hueShift: -0.01 },
  ];

  // Broad tropical leaf rosettes + 2 lush corner garden shrubs (X=-11.55, Z=43.25 and X=3.08, Z=43.30)
  interface RosetteSpec {
    x: number;
    y: number;
    z: number;
    scale: number;
    leaves: number;
    isShrub: boolean;
  }

  const rosettes: RosetteSpec[] = [
    // Tropical broad-leaf clusters inside planter (asymmetrically spaced)
    { x: -0.64, y: GROUND_Y + 0.19, z: 39.88, scale: 0.88, leaves: 14, isShrub: false },
    { x: 0.34, y: GROUND_Y + 0.19, z: 40.02, scale: 0.78, leaves: 12, isShrub: false },
    { x: 1.18, y: GROUND_Y + 0.19, z: 39.84, scale: 0.94, leaves: 15, isShrub: false },
    { x: 2.82, y: GROUND_Y + 0.19, z: 39.9, scale: 0.84, leaves: 13, isShrub: false },
    { x: -6.78, y: GROUND_Y + 0.15, z: 39.68, scale: 0.76, leaves: 11, isShrub: false },
    // 2 fuller corner shrubs framing the front garden corners
    { x: 3.08, y: GROUND_Y, z: 43.32, scale: 1.48, leaves: 42, isShrub: true },
    { x: -11.55, y: GROUND_Y, z: 43.28, scale: 1.32, leaves: 36, isShrub: true },
  ];

  const totalGrassBlades = grassClumps.reduce((s, c) => s + c.blades, 0);
  const totalBroadLeaves = rosettes.reduce((s, r) => s + r.leaves, 0);

  const grassInst = new THREE.InstancedMesh(grassGeo, foliageMat, totalGrassBlades);
  grassInst.castShadow = castShadows;
  grassInst.receiveShadow = !mobileLite;

  const broadLeafInst = new THREE.InstancedMesh(broadLeafGeo, foliageMat, totalBroadLeaves);
  broadLeafInst.castShadow = castShadows;
  broadLeafInst.receiveShadow = !mobileLite;

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  const cLeaf = new THREE.Color();
  let gIdx = 0;
  let bIdx = 0;

  grassClumps.forEach((clump, cIdx) => {
    for (let k = 0; k < clump.blades; k++) {
      const s1 = cIdx * 37 + k * 17 + 5;
      const f1 = ((Math.sin(s1 * 12.9898) * 43758.5453) % 1 + 1) % 1;
      const f2 = ((Math.sin(s1 * 78.233) * 29341.713) % 1 + 1) % 1;
      const ang = (k / clump.blades) * Math.PI * 2 + f1 * 0.55;
      const rad = (0.02 + f2 * 0.085) * clump.scale;
      dummy.position.set(clump.x + Math.cos(ang) * rad, clump.y, clump.z + Math.sin(ang) * rad);
      dummy.rotation.set(0.18 + f2 * 0.42, ang, (f1 - 0.5) * 0.28);
      const sx = clump.scale * (0.82 + f1 * 0.42);
      const sy = clump.scale * (0.76 + f2 * 0.52);
      dummy.scale.set(sx, sy, sx);
      dummy.updateMatrix();
      grassInst.setMatrixAt(gIdx, dummy.matrix);
      // Varied natural ornamental grass greens (olive, vibrant meadow, chartreuse tips)
      cLeaf.setHSL(0.24 + clump.hueShift + (f1 - 0.5) * 0.04, 0.44 + f2 * 0.14, 0.26 + f1 * 0.12);
      grassInst.setColorAt(gIdx, cLeaf);
      gIdx++;
    }
  });

  rosettes.forEach((ros, rIdx) => {
    for (let k = 0; k < ros.leaves; k++) {
      const s1 = rIdx * 53 + k * 23 + 11;
      const f1 = ((Math.sin(s1 * 19.193) * 41253.173) % 1 + 1) % 1;
      const f2 = ((Math.sin(s1 * 63.711) * 19843.627) % 1 + 1) % 1;
      // Layered golden-angle spiral so leaves fill organically without uniform spokes
      const tier = ros.isShrub ? Math.floor((k / ros.leaves) * 3) : Math.floor((k / ros.leaves) * 2);
      const ang = k * 2.39996 + f1 * 0.42;
      const rad = (ros.isShrub ? 0.06 + (2 - tier) * 0.11 + f2 * 0.12 : 0.03 + f2 * 0.1) * ros.scale;
      const yLift = ros.isShrub ? tier * 0.16 * ros.scale : tier * 0.05 * ros.scale;
      dummy.position.set(ros.x + Math.cos(ang) * rad, ros.y + yLift, ros.z + Math.sin(ang) * rad);
      const tiltOut = (ros.isShrub ? 0.34 + (2 - tier) * 0.22 : 0.42 + (1 - tier) * 0.24) + f2 * 0.2;
      dummy.rotation.set(tiltOut, ang, (f1 - 0.5) * 0.22);
      const ls = ros.scale * (0.76 + f1 * 0.46) * (tier === 0 ? 1.05 : 0.88);
      dummy.scale.set(ls, ls, ls);
      dummy.updateMatrix();
      broadLeafInst.setMatrixAt(bIdx, dummy.matrix);
      // Richer deeper tropical greens on lower/inner leaves, brighter fresh green on upper canopy
      cLeaf.setHSL(0.28 + (f1 - 0.5) * 0.035, 0.48 + f2 * 0.14, 0.2 + tier * 0.045 + f1 * 0.07);
      broadLeafInst.setColorAt(bIdx, cLeaf);
      bIdx++;
    }
  });

  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  grassInst.computeBoundingSphere();

  broadLeafInst.instanceMatrix.needsUpdate = true;
  if (broadLeafInst.instanceColor) broadLeafInst.instanceColor.needsUpdate = true;
  broadLeafInst.computeBoundingSphere();

  group.add(grassInst);
  group.add(broadLeafInst);
  trackedInstanced.push(grassInst, broadLeafInst);

  // Flush batched InstancedMesh boxes (untextured architectural trim, glass, frames, curtains)
  const unitBoxGeo = getGeo('pilot:unit-box-geo', () => new THREE.BoxGeometry(1, 1, 1));
  for (const bucket of instancedBuckets.values()) {
    if (bucket.matrices.length === 0) continue;
    const inst = new THREE.InstancedMesh(unitBoxGeo, bucket.mat, bucket.matrices.length);
    inst.castShadow = bucket.shadowCast;
    inst.receiveShadow = !mobileLite;
    for (let i = 0; i < bucket.matrices.length; i++) {
      inst.setMatrixAt(i, bucket.matrices[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    group.add(inst);
    trackedInstanced.push(inst);
  }

  // Flush merged UV-scaled boxes (masonry stone, stucco, wood slats, porch tiles, soil)
  for (const bucket of mergedBuckets.values()) {
    if (bucket.geos.length === 0) continue;
    const mergedGeo = trackG(mergeGeometries(bucket.geos, false));
    bucket.geos.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(mergedGeo, bucket.mat);
    mesh.castShadow = bucket.shadowCast;
    mesh.receiveShadow = !mobileLite;
    group.add(mesh);
  }

  return {
    group,
    doorTarget: {
      id: 'house_pilot',
      address: 'Rua Domingos de Morais, 100 · Casa da Dupla',
      x: doorX,
      y: porchTopY + doorH * 0.5,
      z: mainZ1 + 0.08,
      radius: 1.45,
      isMissionaryHome: true,
      facingYaw: 0,
    },
    nightMaterials: {
      glassMats: [glassMat as unknown as THREE.MeshStandardMaterial],
      curtainMats: [curtainMat as unknown as THREE.MeshStandardMaterial],
      sconceMats: [sconceGlowMat as unknown as THREE.MeshStandardMaterial],
    },
    dispose: () => {
      trackedInstanced.forEach((inst) => inst.dispose());
      trackedGeos.forEach((g) => g.dispose());
      trackedMats.forEach((m) => m.dispose());
      tex?.dispose();
    },
  };
}
