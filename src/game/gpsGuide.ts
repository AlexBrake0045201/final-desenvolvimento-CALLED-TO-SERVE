import * as THREE from 'three';
import { ActiveGpsTarget } from './housePool';
import { NavGrid2D } from './pathfinding';
import { WorldColliders } from './types';

const MAX_GPS_DOTS = 240;
const DOT_SPACING_METERS = 1.45;
const START_OFFSET_METERS = 1.35;
const END_OFFSET_METERS = 1.05;
const GROUND_Y_OFFSET = 0.08;
const REPATH_MOVE_THRESHOLD_SQ = 1.35 * 1.35;
const REPATH_INTERVAL_SEC = 0.45;

// Pre-allocated scratch object for zero-allocation per-frame InstancedMesh updates
const _dotDummy = new THREE.Object3D();

/**
 * 3D Dotted Ground GPS Path + Glowing Destination Door Ring.
 * Zero per-frame heap allocations; uses MeshBasicMaterial + polygonOffset so it renders
 * crisply on both Desktop and Mobile Lite without clipping into roads or sidewalks.
 */
export class GpsGuide3D {
  public readonly group: THREE.Group;

  private readonly dotGeo: THREE.CircleGeometry;
  private readonly dotMat: THREE.MeshBasicMaterial;
  private readonly dotInstanced: THREE.InstancedMesh;

  private readonly ringGroup: THREE.Group;
  private readonly outerRingGeo: THREE.RingGeometry;
  private readonly innerRingGeo: THREE.RingGeometry;
  private readonly outerRingMat: THREE.MeshBasicMaterial;
  private readonly innerRingMat: THREE.MeshBasicMaterial;
  private readonly outerRingMesh: THREE.Mesh;
  private readonly innerRingMesh: THREE.Mesh;

  private navGrid: NavGrid2D | null = null;
  private lastWorldRef: WorldColliders | null = null;

  private lastTargetKey = '';
  private lastPathStartX = 0;
  private lastPathStartZ = 0;
  private repathTimer = 0;
  private animTime = 0;

  // Pre-allocated dot buffers (no per-frame arrays)
  private dotCount = 0;
  private readonly dotX = new Float32Array(MAX_GPS_DOTS);
  private readonly dotY = new Float32Array(MAX_GPS_DOTS);
  private readonly dotZ = new Float32Array(MAX_GPS_DOTS);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'gps-guide-3d';
    this.group.visible = false;

    this.dotGeo = new THREE.CircleGeometry(0.16, 12);
    this.dotGeo.rotateX(-Math.PI / 2);

    this.dotMat = new THREE.MeshBasicMaterial({
      color: 0xffcf5c,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.dotInstanced = new THREE.InstancedMesh(this.dotGeo, this.dotMat, MAX_GPS_DOTS);
    this.dotInstanced.name = 'gps-ground-dots';
    this.dotInstanced.count = 0;
    this.dotInstanced.castShadow = false;
    this.dotInstanced.receiveShadow = false;
    this.dotInstanced.frustumCulled = false;
    this.group.add(this.dotInstanced);

    // Glowing Door Threshold Ring
    this.ringGroup = new THREE.Group();
    this.ringGroup.name = 'gps-destination-ring';
    this.outerRingGeo = new THREE.RingGeometry(0.68, 0.86, 36);
    this.outerRingGeo.rotateX(-Math.PI / 2);
    this.innerRingGeo = new THREE.RingGeometry(0.36, 0.48, 32);
    this.innerRingGeo.rotateX(-Math.PI / 2);

    this.outerRingMat = new THREE.MeshBasicMaterial({
      color: 0xffc64b,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.innerRingMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.outerRingMesh = new THREE.Mesh(this.outerRingGeo, this.outerRingMat);
    this.outerRingMesh.castShadow = false;
    this.outerRingMesh.receiveShadow = false;

    this.innerRingMesh = new THREE.Mesh(this.innerRingGeo, this.innerRingMat);
    this.innerRingMesh.position.y = 0.005;
    this.innerRingMesh.castShadow = false;
    this.innerRingMesh.receiveShadow = false;

    this.ringGroup.add(this.outerRingMesh);
    this.ringGroup.add(this.innerRingMesh);
    this.group.add(this.ringGroup);
  }

  private ensureNavGrid(world: WorldColliders): NavGrid2D {
    if (!this.navGrid || this.lastWorldRef !== world) {
      this.lastWorldRef = world;
      this.navGrid = new NavGrid2D(world, 0.42);
    }
    return this.navGrid;
  }

  private rebuildDots(
    startX: number,
    startZ: number,
    target: ActiveGpsTarget,
    world: WorldColliders
  ): void {
    const nav = this.ensureNavGrid(world);
    const waypoints = nav.findPath(startX, startZ, target.x, target.z);

    // Measure total polyline length from player -> waypoints
    let prevX = startX;
    let prevZ = startZ;
    let totalLen = 0;
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      totalLen += Math.hypot(wp.x - prevX, wp.z - prevZ);
      prevX = wp.x;
      prevZ = wp.z;
    }

    let count = 0;
    if (totalLen > START_OFFSET_METERS + END_OFFSET_METERS) {
      const usableEnd = totalLen - END_OFFSET_METERS;
      let nextSampleDist = START_OFFSET_METERS;
      let accumDist = 0;
      prevX = startX;
      prevZ = startZ;

      for (let i = 0; i < waypoints.length && count < MAX_GPS_DOTS; i++) {
        const wp = waypoints[i];
        const segDx = wp.x - prevX;
        const segDz = wp.z - prevZ;
        const segLen = Math.hypot(segDx, segDz);

        if (segLen > 0.001) {
          const segStartDist = accumDist;
          const segEndDist = accumDist + segLen;

          while (nextSampleDist <= segEndDist && nextSampleDist <= usableEnd && count < MAX_GPS_DOTS) {
            const t = (nextSampleDist - segStartDist) / segLen;
            const px = prevX + segDx * t;
            const pz = prevZ + segDz * t;
            this.dotX[count] = px;
            this.dotY[count] = world.groundHeightAt(px, pz) + GROUND_Y_OFFSET;
            this.dotZ[count] = pz;
            count++;
            nextSampleDist += DOT_SPACING_METERS;
          }

          accumDist = segEndDist;
        }

        prevX = wp.x;
        prevZ = wp.z;
      }
    }

    this.dotCount = count;
    this.dotInstanced.count = count;
  }

  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    world: WorldColliders | null,
    target: ActiveGpsTarget | null
  ): void {
    if (!target || !world) {
      this.group.visible = false;
      this.dotInstanced.count = 0;
      this.lastTargetKey = '';
      return;
    }

    this.group.visible = true;
    const safeDt = Math.min(0.05, Math.max(0, dt));
    this.animTime += safeDt;
    this.repathTimer += safeDt;

    const targetKey = `${target.houseId}:${target.x.toFixed(2)}:${target.z.toFixed(2)}`;
    const movedDistSq =
      (playerX - this.lastPathStartX) * (playerX - this.lastPathStartX) +
      (playerZ - this.lastPathStartZ) * (playerZ - this.lastPathStartZ);

    if (
      targetKey !== this.lastTargetKey ||
      movedDistSq >= REPATH_MOVE_THRESHOLD_SQ ||
      this.repathTimer >= REPATH_INTERVAL_SEC
    ) {
      this.lastTargetKey = targetKey;
      this.lastPathStartX = playerX;
      this.lastPathStartZ = playerZ;
      this.repathTimer = 0;
      this.rebuildDots(playerX, playerZ, target, world);
    }

    // Animate dotted ground trail subtly flowing toward destination
    for (let i = 0; i < this.dotCount; i++) {
      const wave = 0.85 + 0.24 * Math.sin(this.animTime * 4.8 - i * 0.55);
      _dotDummy.position.set(this.dotX[i], this.dotY[i], this.dotZ[i]);
      _dotDummy.rotation.set(0, 0, 0);
      _dotDummy.scale.set(wave, 1, wave);
      _dotDummy.updateMatrix();
      this.dotInstanced.setMatrixAt(i, _dotDummy.matrix);
    }
    this.dotInstanced.instanceMatrix.needsUpdate = true;
    this.dotMat.opacity = 0.78 + 0.14 * Math.sin(this.animTime * 2.6);

    // Position and pulse destination glowing ring on the porch threshold
    const ringY = world.groundHeightAt(target.x, target.z) + GROUND_Y_OFFSET;
    this.ringGroup.position.set(target.x, ringY, target.z);
    const pulse = 1 + 0.08 * Math.sin(this.animTime * 3.2);
    this.outerRingMesh.scale.set(pulse, 1, pulse);
    const innerPulse = 1 + 0.11 * Math.cos(this.animTime * 3.8);
    this.innerRingMesh.scale.set(innerPulse, 1, innerPulse);
    this.outerRingMat.opacity = 0.72 + 0.22 * Math.sin(this.animTime * 3.2);
    this.innerRingMat.opacity = 0.65 + 0.2 * Math.cos(this.animTime * 3.8);
  }

  public dispose(): void {
    this.dotGeo.dispose();
    this.dotMat.dispose();
    this.outerRingGeo.dispose();
    this.innerRingGeo.dispose();
    this.outerRingMat.dispose();
    this.innerRingMat.dispose();
    this.dotInstanced.dispose();
    this.group.clear();
    this.group.removeFromParent();
    this.navGrid = null;
    this.lastWorldRef = null;
  }
}
