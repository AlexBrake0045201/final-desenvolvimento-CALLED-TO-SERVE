import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ResourceTracker } from './core/ResourceTracker';
import { ParkedCarShadowSlot } from './externalMap';
import { getCachedContactShadowMaterial } from './materials/pbrCache';
import { dampAngle } from './physics';
import { SpatialWorldGrid, WorldColliders } from './types';

interface LaneSegment {
  axis: 'x' | 'z';
  dir: 1 | -1;
  fixedCoord: number; // z if axis==='x', x if axis==='z'
  minRange: number;
  maxRange: number;
}

interface LaneTurnTarget {
  crossPos: number; // along current lane where turn initiates
  nextLaneIdx: number;
  nextAlong: number;
  ctrlX: number;
  ctrlZ: number;
  toX: number;
  toZ: number;
  toYaw: number;
}

interface TurnState {
  fromX: number;
  fromZ: number;
  fromYaw: number;
  ctrlX: number;
  ctrlZ: number;
  toX: number;
  toZ: number;
  toYaw: number;
  nextLaneIdx: number;
  nextAlong: number;
  progress: number;
  length: number;
}

interface TrafficCar {
  laneIdx: number;
  along: number;
  wx: number;
  wz: number;
  yaw: number;
  speed: number;
  maxSpeed: number;
  y: number;
  widthHalf: number;
  lenHalf: number;
  turnCooldown: number;
  turnState: TurnState | null;
}

const CAR_BODY_COLORS: ReadonlyArray<number> = [
  0xc8ced6, // Prata Metálico
  0xf2efe6, // Branco Pérola
  0x1b1e24, // Preto Ônix
  0x464c56, // Cinza Chumbo
  0x182f54, // Azul Marinho
  0x6e151e, // Vermelho Escuro
];

const CAR_TARGET_LENGTH = 5.25; // +22% larger than old 4.3m (~1.62m SUV/sedan height)
const _carDummy = new THREE.Object3D();

function isRoadCellClear(grid: SpatialWorldGrid, wx: number, wz: number): boolean {
  const gx = Math.floor((wx - grid.minX) / grid.cellSize);
  const gz = Math.floor((wz - grid.minZ) / grid.cellSize);
  if (gx < 2 || gx >= grid.cols - 2 || gz < 2 || gz >= grid.rows - 2) return false;
  const cid = gz * grid.cols + gx;
  if (grid.curbGrid?.[cid] !== 1) return false;
  if (grid.blocked[cid] !== 0) return false;
  if (grid.carGrid?.[cid] === 1) return false;
  return true;
}

function isLaneFootprintClear(
  grid: SpatialWorldGrid,
  cx: number,
  cz: number,
  axis: 'x' | 'z'
): boolean {
  if (!isRoadCellClear(grid, cx, cz)) return false;
  if (axis === 'x') {
    return isRoadCellClear(grid, cx, cz - 1.25) && isRoadCellClear(grid, cx, cz + 1.25);
  }
  return isRoadCellClear(grid, cx - 1.25, cz) && isRoadCellClear(grid, cx + 1.25, cz);
}

/**
 * Extracts strictly right-hand traffic lanes relative to each street band & yellow centerline:
 * - Forward +X (East): right = +Z -> south half of horizontal street
 * - Forward -X (West): right = -Z -> north half of horizontal street
 * - Forward +Z (South): right = -X -> west half of vertical street
 * - Forward -Z (North): right = +X -> east half of vertical street
 */
function scanRightHandLanes(grid: SpatialWorldGrid | undefined): LaneSegment[] {
  if (!grid || !grid.curbGrid) return [];
  const candidates: LaneSegment[] = [];

  const extractRun = (axis: 'x' | 'z', fixedCoord: number, dir: 1 | -1) => {
    let runStart: number | null = null;
    for (let along = -152; along <= 152; along += 2.0) {
      const wx = axis === 'x' ? along : fixedCoord;
      const wz = axis === 'x' ? fixedCoord : along;
      const ok = isLaneFootprintClear(grid, wx, wz, axis);
      if (ok && runStart === null) {
        runStart = along;
      } else if (!ok && runStart !== null) {
        if (along - 2.0 - runStart >= 30) {
          candidates.push({
            axis,
            dir,
            fixedCoord,
            minRange: runStart + 2.5,
            maxRange: along - 4.5,
          });
        }
        runStart = null;
      }
    }
    if (runStart !== null && 152 - runStart >= 30) {
      candidates.push({
        axis,
        dir,
        fixedCoord,
        minRange: runStart + 2.5,
        maxRange: 148,
      });
    }
  };

  // Helper: find continuous street bands along orthogonal axis using curbGrid === 1 & surfaceGrid === 3
  const scanStreetBands = (axis: 'x' | 'z') => {
    const bandCounts: Array<{ coord: number; roadHits: number; yellowHits: number }> = [];
    for (let c = -148; c <= 148; c += 1.0) {
      let roadHits = 0;
      let yellowHits = 0;
      for (let along = -140; along <= 140; along += 4.0) {
        const wx = axis === 'x' ? along : c;
        const wz = axis === 'x' ? c : along;
        const gx = Math.floor((wx - grid.minX) / grid.cellSize);
        const gz = Math.floor((wz - grid.minZ) / grid.cellSize);
        if (gx < 0 || gx >= grid.cols || gz < 0 || gz >= grid.rows) continue;
        const cid = gz * grid.cols + gx;
        if (grid.curbGrid![cid] === 1) {
          roadHits++;
          if (grid.surfaceGrid?.[cid] === 3) yellowHits++;
        }
      }
      bandCounts.push({ coord: c, roadHits, yellowHits });
    }

    // Group contiguous coordinates with sustained road hits (road width ~6m-11m, not cross-streets)
    let i = 0;
    while (i < bandCounts.length) {
      if (bandCounts[i].roadHits < 26) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < bandCounts.length && bandCounts[j + 1].roadHits >= 26) {
        j++;
      }
      const width = bandCounts[j].coord - bandCounts[i].coord + 1;
      if (width >= 5 && width <= 16) {
        // Compute yellow centerline center within band (fallback to geometric center)
        let ySum = 0;
        let yW = 0;
        for (let k = i; k <= j; k++) {
          if (bandCounts[k].yellowHits > 0) {
            ySum += bandCounts[k].coord * bandCounts[k].yellowHits;
            yW += bandCounts[k].yellowHits;
          }
        }
        const centerCoord =
          yW > 0 ? ySum / yW : (bandCounts[i].coord + bandCounts[j].coord) * 0.5;
        const laneOffset = Math.min(2.15, Math.max(1.55, width * 0.23));

        if (axis === 'x') {
          // Eastbound (+X): right = +Z; Westbound (-X): right = -Z
          extractRun('x', centerCoord + laneOffset, 1);
          extractRun('x', centerCoord - laneOffset, -1);
        } else {
          // Southbound (+Z): right = -X; Northbound (-Z): right = +X
          extractRun('z', centerCoord - laneOffset, 1);
          extractRun('z', centerCoord + laneOffset, -1);
        }
      }
      i = j + 1;
    }
  };

  scanStreetBands('x');
  scanStreetBands('z');

  // Deduplicate same-direction lanes closer than 4.2m
  const picked: LaneSegment[] = [];
  candidates.sort((a, b) => (b.maxRange - b.minRange) - (a.maxRange - a.minRange));
  for (let i = 0; i < candidates.length; i++) {
    const seg = candidates[i];
    let tooClose = false;
    for (let j = 0; j < picked.length; j++) {
      const ex = picked[j];
      if (ex.axis === seg.axis && ex.dir === seg.dir && Math.abs(ex.fixedCoord - seg.fixedCoord) < 4.2) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) {
      picked.push(seg);
      if (picked.length >= 20) break;
    }
  }

  return picked;
}

function laneYaw(axis: 'x' | 'z', dir: 1 | -1): number {
  return axis === 'x' ? (dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5) : dir > 0 ? 0 : Math.PI;
}

export class TrafficSystem {
  public readonly group = new THREE.Group();
  private readonly lanes: LaneSegment[];
  private readonly laneTurns: LaneTurnTarget[][];
  private readonly cars: TrafficCar[] = [];
  private readonly parkedSlots: ParkedCarShadowSlot[];
  private readonly colliders: WorldColliders;

  private readonly carModels: THREE.Object3D[] = [];
  private readonly parkedModels: THREE.Object3D[] = [];
  private shadowInst: THREE.InstancedMesh | null = null;
  private parkedShadowInst: THREE.InstancedMesh | null = null;
  private disposed = false;

  constructor(
    colliders: WorldColliders,
    tracker: ResourceTracker,
    castShadows: boolean,
    mobileLite = false,
    parkedCarSlots: ParkedCarShadowSlot[] = []
  ) {
    this.group.name = 'living-neighborhood-traffic';
    this.colliders = colliders;
    this.parkedSlots = parkedCarSlots;
    this.lanes = scanRightHandLanes(colliders.spatialGrid);

    // Precompute valid 90-degree intersection turns between orthogonal right-hand lanes
    this.laneTurns = this.lanes.map(() => []);
    for (let i = 0; i < this.lanes.length; i++) {
      const src = this.lanes[i];
      for (let j = 0; j < this.lanes.length; j++) {
        if (i === j) continue;
        const dst = this.lanes[j];
        if (src.axis === dst.axis) continue;

        // src cross coord is dst.fixedCoord; dst cross coord is src.fixedCoord
        const crossAlongSrc = dst.fixedCoord;
        const crossAlongDst = src.fixedCoord;
        const turnStartAlong = crossAlongSrc - src.dir * 3.6;
        const turnEndAlong = crossAlongDst + dst.dir * 3.6;

        if (
          turnStartAlong > src.minRange + 4 &&
          turnStartAlong < src.maxRange - 4 &&
          turnEndAlong > dst.minRange + 6 &&
          turnEndAlong < dst.maxRange - 6
        ) {
          const ctrlX = src.axis === 'x' ? dst.fixedCoord : src.fixedCoord;
          const ctrlZ = src.axis === 'x' ? src.fixedCoord : dst.fixedCoord;
          const toX = dst.axis === 'x' ? turnEndAlong : dst.fixedCoord;
          const toZ = dst.axis === 'x' ? dst.fixedCoord : turnEndAlong;
          this.laneTurns[i].push({
            crossPos: turnStartAlong,
            nextLaneIdx: j,
            nextAlong: turnEndAlong,
            ctrlX,
            ctrlZ,
            toX,
            toZ,
            toYaw: laneYaw(dst.axis, dst.dir),
          });
        }
      }
    }

    const maxCars = Math.min(mobileLite ? 3 : 10, this.lanes.length);
    for (let i = 0; i < maxCars; i++) {
      const laneIdx = i % this.lanes.length;
      const lane = this.lanes[laneIdx];
      const span = Math.max(10, lane.maxRange - lane.minRange);
      const frac = ((i * 0.37) % 0.72) + 0.14;
      const along = lane.minRange + span * frac;
      const wx = lane.axis === 'x' ? along : lane.fixedCoord;
      const wz = lane.axis === 'x' ? lane.fixedCoord : along;

      this.cars.push({
        laneIdx,
        along,
        wx,
        wz,
        yaw: laneYaw(lane.axis, lane.dir),
        speed: 4.8,
        maxSpeed: 5.0 + (i % 3) * 0.65,
        y: colliders.groundHeightAt(wx, wz),
        widthHalf: 1.12,
        lenHalf: 2.65,
        turnCooldown: 1.5 + (i % 4),
        turnState: null,
      });
    }

    const shadowGeo = tracker.getOrCreateGeometry('traffic:car-contact-shadow-geo-v2', () => {
      const g = new THREE.PlaneGeometry(2.68, 5.45);
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0.018, 0);
      return g;
    });
    const shadowMat = getCachedContactShadowMaterial(
      tracker,
      'shadow:traffic-car',
      0.64,
      0x141922
    );

    if (this.cars.length > 0) {
      this.shadowInst = new THREE.InstancedMesh(shadowGeo, shadowMat, this.cars.length);
      this.shadowInst.castShadow = false;
      this.shadowInst.receiveShadow = false;
      this.shadowInst.name = 'traffic-cars-contact-shadows';
      this.group.add(this.shadowInst);
    }

    if (this.parkedSlots.length > 0) {
      this.parkedShadowInst = new THREE.InstancedMesh(shadowGeo, shadowMat, this.parkedSlots.length);
      this.parkedShadowInst.castShadow = false;
      this.parkedShadowInst.receiveShadow = false;
      this.parkedShadowInst.name = 'parked-cars-contact-shadows';
      for (let i = 0; i < this.parkedSlots.length; i++) {
        const s = this.parkedSlots[i];
        const gy = colliders.groundHeightAt(s.x, s.z);
        _carDummy.position.set(s.x, gy, s.z);
        _carDummy.rotation.set(0, s.yaw, 0);
        _carDummy.scale.set(1, 1, 1);
        _carDummy.updateMatrix();
        this.parkedShadowInst.setMatrixAt(i, _carDummy.matrix);
      }
      this.parkedShadowInst.instanceMatrix.needsUpdate = true;
      this.group.add(this.parkedShadowInst);
    }

    tracker.trackObject(this.group);
    tracker.trackCleanup(() => {
      this.disposed = true;
    });

    this.syncInstances(0);
    void this.loadSedanModel(tracker, castShadows, mobileLite);
  }

  private async loadSedanModel(
    tracker: ResourceTracker,
    castShadows: boolean,
    mobileLite = false
  ): Promise<void> {
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    try {
      const gltf = await gltfLoader.loadAsync('/models/car_sedan.glb');
      if (this.disposed) return;

      const rawModel = gltf.scene;
      rawModel.updateMatrixWorld(true);

      const rawBox = new THREE.Box3().setFromObject(rawModel);
      const rawSize = rawBox.getSize(new THREE.Vector3());
      const wrapper = new THREE.Group();
      wrapper.add(rawModel);

      if (rawSize.x > rawSize.z * 1.08) {
        rawModel.rotation.y = Math.PI * 0.5;
      }
      wrapper.updateMatrixWorld(true);

      const orientedBox = new THREE.Box3().setFromObject(wrapper);
      const orientedSize = orientedBox.getSize(new THREE.Vector3());
      const scale = orientedSize.z > 0.01 ? CAR_TARGET_LENGTH / orientedSize.z : 1.0;
      wrapper.scale.setScalar(scale);
      wrapper.updateMatrixWorld(true);

      const scaledBox = new THREE.Box3().setFromObject(wrapper);
      const center = scaledBox.getCenter(new THREE.Vector3());
      // Anchor tire base flush at y = 0 and center footprint in XZ
      wrapper.position.set(-center.x, -scaledBox.min.y, -center.z);

      const normalizedRoot = new THREE.Group();
      normalizedRoot.add(wrapper);

      let sourceBodyMat: THREE.Material | null = null;

      normalizedRoot.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = castShadows;
        mesh.receiveShadow = !mobileLite;
        mesh.frustumCulled = true;

        const processMat = (m: THREE.Material): THREE.Material => {
          const std = m as THREE.MeshStandardMaterial;
          const mName = std.name || '';
          if (mobileLite) {
            std.normalMap?.dispose();
            std.roughnessMap?.dispose();
            std.aoMap?.dispose();
            std.metalnessMap?.dispose();
            const lambert = new THREE.MeshLambertMaterial({
              name: mName,
              color: std.color ? std.color.clone() : 0xcccccc,
              map: std.map ?? null,
              transparent: std.transparent,
              opacity: std.opacity,
            });
            std.dispose();
            if (mName === 'body' && !sourceBodyMat) sourceBodyMat = lambert;
            return lambert;
          }
          if (std.isMeshStandardMaterial) {
            std.envMapIntensity = Math.max(std.envMapIntensity ?? 1.0, 1.2);
            std.needsUpdate = true;
          }
          if (mName === 'body' && !sourceBodyMat) sourceBodyMat = std;
          return std;
        };

        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map(processMat)
          : processMat(mesh.material);
      });

      // Build 6 shared paint materials exclusively for the "body" shell (glass/trim/wheels/interior untouched)
      const bodyPaletteMats: THREE.Material[] = CAR_BODY_COLORS.map((hex, idx) => {
        if (sourceBodyMat) {
          const cloned = sourceBodyMat.clone();
          cloned.name = `body-variant-${idx}`;
          if ('color' in cloned && cloned.color instanceof THREE.Color) {
            cloned.color.setHex(hex);
          }
          if ((cloned as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            const std = cloned as THREE.MeshStandardMaterial;
            std.roughness = idx === 1 ? 0.22 : 0.24;
            std.metalness = idx === 1 ? 0.28 : 0.62;
            std.envMapIntensity = 1.35;
            std.needsUpdate = true;
          }
          return cloned;
        }
        return new THREE.MeshStandardMaterial({ color: hex, roughness: 0.25, metalness: 0.6 });
      });

      const applyBodyColor = (root: THREE.Object3D, variantIdx: number) => {
        const targetMat = bodyPaletteMats[variantIdx % bodyPaletteMats.length];
        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((m) => (m?.name === 'body' ? targetMat : m));
          } else if (mesh.material?.name === 'body') {
            mesh.material = targetMat;
          }
        });
      };

      // Spawn moving traffic SUVs/sedans
      for (let i = 0; i < this.cars.length; i++) {
        const clone = normalizedRoot.clone(true);
        clone.name = `traffic-car-sedan-${i}`;
        applyBodyColor(clone, i);
        this.carModels.push(clone);
        this.group.add(clone);
      }

      // Spawn detailed parked SUVs/sedans replacing old baked low-poly map cars
      for (let i = 0; i < this.parkedSlots.length; i++) {
        const slot = this.parkedSlots[i];
        const clone = i === 0 && this.cars.length === 0 ? normalizedRoot : normalizedRoot.clone(true);
        clone.name = `parked-car-sedan-${i}`;
        const colorIdx = Math.abs(i * 5 + Math.round(slot.x + slot.z)) % bodyPaletteMats.length;
        applyBodyColor(clone, colorIdx);
        const gy = this.colliders.groundHeightAt(slot.x, slot.z);
        clone.position.set(slot.x, gy, slot.z);
        clone.rotation.set(0, slot.yaw, 0);
        this.parkedModels.push(clone);
        this.group.add(clone);
      }

      tracker.trackObject(this.group);
      this.syncInstances(0);
    } catch (err) {
      console.warn('[TrafficSystem] Falha ao carregar /models/car_sedan.glb:', err);
    } finally {
      dracoLoader.dispose();
    }
  }

  private isHazardAhead(
    wx: number,
    wz: number,
    fx: number,
    fz: number,
    hx: number,
    hz: number,
    minAhead: number,
    halfWidth: number
  ): boolean {
    const dx = hx - wx;
    const dz = hz - wz;
    const projFwd = dx * fx + dz * fz;
    if (projFwd > 0.5 && projFwd < minAhead) {
      return Math.abs(dx * -fz + dz * fx) < halfWidth;
    }
    return false;
  }

  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number,
    bikeX: number,
    bikeZ: number,
    nightFactor: number
  ): void {
    if (this.cars.length === 0) return;

    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      car.turnCooldown = Math.max(0, car.turnCooldown - clampedDt);

      const fx = Math.sin(car.yaw);
      const fz = Math.cos(car.yaw);

      // Check yield clearance ahead: player, companion, bicycle, or another car
      let mustYield =
        this.isHazardAhead(car.wx, car.wz, fx, fz, playerX, playerZ, 7.6, 2.35) ||
        this.isHazardAhead(car.wx, car.wz, fx, fz, companionX, companionZ, 7.6, 2.35) ||
        this.isHazardAhead(car.wx, car.wz, fx, fz, bikeX, bikeZ, 7.6, 2.35);

      if (!mustYield) {
        for (let j = 0; j < this.cars.length; j++) {
          if (i === j) continue;
          const other = this.cars[j];
          if (this.isHazardAhead(car.wx, car.wz, fx, fz, other.wx, other.wz, 9.4, 2.95)) {
            mustYield = true;
            break;
          }
        }
      }

      const targetSpeed = mustYield ? 0 : car.turnState ? Math.min(car.maxSpeed, 4.1) : car.maxSpeed;
      const rate = mustYield ? 5.6 : 2.1;
      car.speed = THREE.MathUtils.damp(car.speed, targetSpeed, rate, clampedDt);

      if (car.turnState) {
        const ts = car.turnState;
        ts.progress += (car.speed * clampedDt) / Math.max(1.0, ts.length);
        if (ts.progress >= 1) {
          car.laneIdx = ts.nextLaneIdx;
          car.along = ts.nextAlong;
          car.yaw = ts.toYaw;
          car.wx = ts.toX;
          car.wz = ts.toZ;
          car.turnState = null;
          car.turnCooldown = 2.4;
        } else {
          const t = ts.progress;
          const omt = 1 - t;
          const nx = omt * omt * ts.fromX + 2 * omt * t * ts.ctrlX + t * t * ts.toX;
          const nz = omt * omt * ts.fromZ + 2 * omt * t * ts.ctrlZ + t * t * ts.toZ;
          const tangX = 2 * omt * (ts.ctrlX - ts.fromX) + 2 * t * (ts.toX - ts.ctrlX);
          const tangZ = 2 * omt * (ts.ctrlZ - ts.fromZ) + 2 * t * (ts.toZ - ts.ctrlZ);
          car.wx = nx;
          car.wz = nz;
          if (Math.hypot(tangX, tangZ) > 0.01) {
            car.yaw = dampAngle(car.yaw, Math.atan2(tangX, tangZ), 14, clampedDt);
          }
        }
      } else {
        const lane = this.lanes[car.laneIdx];
        const prevAlong = car.along;
        car.along += lane.dir * car.speed * clampedDt;

        // Check for smooth intersection turn trigger
        if (car.turnCooldown <= 0) {
          const turns = this.laneTurns[car.laneIdx];
          for (let k = 0; k < turns.length; k++) {
            const tr = turns[k];
            const crossed =
              (lane.dir > 0 && prevAlong <= tr.crossPos && car.along >= tr.crossPos) ||
              (lane.dir < 0 && prevAlong >= tr.crossPos && car.along <= tr.crossPos);
            if (crossed && Math.random() < 0.42) {
              const fromX = lane.axis === 'x' ? tr.crossPos : lane.fixedCoord;
              const fromZ = lane.axis === 'x' ? lane.fixedCoord : tr.crossPos;
              const arcLen = Math.hypot(tr.ctrlX - fromX, tr.ctrlZ - fromZ) + Math.hypot(tr.toX - tr.ctrlX, tr.toZ - tr.ctrlZ);
              car.turnState = {
                fromX,
                fromZ,
                fromYaw: laneYaw(lane.axis, lane.dir),
                ctrlX: tr.ctrlX,
                ctrlZ: tr.ctrlZ,
                toX: tr.toX,
                toZ: tr.toZ,
                toYaw: tr.toYaw,
                nextLaneIdx: tr.nextLaneIdx,
                nextAlong: tr.nextAlong,
                progress: 0,
                length: Math.max(4.5, arcLen * 0.92),
              };
              car.turnCooldown = 2.5;
              break;
            }
          }
        }

        if (!car.turnState) {
          if (lane.dir > 0 && car.along > lane.maxRange) {
            car.along = lane.minRange;
          } else if (lane.dir < 0 && car.along < lane.minRange) {
            car.along = lane.maxRange;
          }
          car.wx = lane.axis === 'x' ? car.along : lane.fixedCoord;
          car.wz = lane.axis === 'x' ? lane.fixedCoord : car.along;
          car.yaw = dampAngle(car.yaw, laneYaw(lane.axis, lane.dir), 12, clampedDt);
        }
      }

      car.y = this.colliders.groundHeightAt(car.wx, car.wz);
    }

    this.syncInstances(nightFactor);
  }

  public resolveActorVehicleSeparation(pos: { x: number; z: number }, actorRadius: number): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const cosY = Math.cos(car.yaw);
      const sinY = Math.sin(car.yaw);
      const dx = pos.x - car.wx;
      const dz = pos.z - car.wz;
      // Local space along car orientation
      const localX = dx * cosY - dz * sinY;
      const localZ = dx * sinY + dz * cosY;
      const hx = car.widthHalf + actorRadius;
      const hz = car.lenHalf + actorRadius;
      if (Math.abs(localX) < hx && Math.abs(localZ) < hz) {
        const penX = hx - Math.abs(localX);
        const penZ = hz - Math.abs(localZ);
        let pushLX = 0;
        let pushLZ = 0;
        if (penX < penZ) pushLX = localX >= 0 ? penX : -penX;
        else pushLZ = localZ >= 0 ? penZ : -penZ;
        pos.x += pushLX * cosY + pushLZ * sinY;
        pos.z += -pushLX * sinY + pushLZ * cosY;
      }
    }
  }

  public isPointNearVehicle(px: number, pz: number, pad: number): boolean {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const dx = px - car.wx;
      const dz = pz - car.wz;
      if (dx * dx + dz * dz < (car.lenHalf + pad + 0.5) * (car.lenHalf + pad + 0.5)) {
        const cosY = Math.cos(car.yaw);
        const sinY = Math.sin(car.yaw);
        const lx = Math.abs(dx * cosY - dz * sinY);
        const lz = Math.abs(dx * sinY + dz * cosY);
        if (lx <= car.widthHalf + pad && lz <= car.lenHalf + pad) return true;
      }
    }
    for (let i = 0; i < this.parkedSlots.length; i++) {
      const s = this.parkedSlots[i];
      const dx = px - s.x;
      const dz = pz - s.z;
      const hw = Math.max(s.width * 0.5, 1.12) + pad;
      const hl = Math.max(s.length * 0.5, 2.62) + pad;
      if (dx * dx + dz * dz < (hl + 0.5) * (hl + 0.5)) {
        const cosY = Math.cos(s.yaw);
        const sinY = Math.sin(s.yaw);
        const lx = Math.abs(dx * cosY - dz * sinY);
        const lz = Math.abs(dx * sinY + dz * cosY);
        if (lx <= hw && lz <= hl) return true;
      }
    }
    return false;
  }

  private syncInstances(_nightFactor: number): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (i < this.carModels.length) {
        const model = this.carModels[i];
        model.position.set(car.wx, car.y, car.wz);
        model.rotation.set(0, car.yaw, 0);
      }

      if (this.shadowInst) {
        _carDummy.position.set(car.wx, car.y, car.wz);
        _carDummy.rotation.set(0, car.yaw, 0);
        _carDummy.scale.set(1, 1, 1);
        _carDummy.updateMatrix();
        this.shadowInst.setMatrixAt(i, _carDummy.matrix);
      }
    }

    if (this.shadowInst) {
      this.shadowInst.instanceMatrix.needsUpdate = true;
    }
  }
}
