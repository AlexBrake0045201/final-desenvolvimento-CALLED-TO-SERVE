import * as THREE from 'three';
import { ResourceTracker } from './core/ResourceTracker';
import { isPointBlocked } from './physics';
import { DoorTarget, WorldColliders } from './types';

type ResidentActivity = 'garden' | 'plaza';

interface ResidentAgent {
  root: THREE.Group;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  activity: ResidentActivity;
  x: number;
  z: number;
  yaw: number;
  waypointA: { x: number; z: number };
  waypointB: { x: number; z: number };
  goingToB: boolean;
  speed: number;
  phase: number;
  homePos: { x: number; z: number };
}

const SKIN_TONES = [0xe8c19d, 0xd8a87e, 0xb87e52, 0x8a5838, 0xf0cfb0];
const SHIRT_COLORS = [0x3b6e8c, 0xc86d51, 0x4f7a5a, 0xd4a448, 0x7d4c68, 0xe8e2d5, 0x4b5c78];
const PANTS_COLORS = [0x2a3548, 0x4d433a, 0x262930, 0x5c5952];
const HAIR_COLORS = [0x1c1917, 0x3b281d, 0x6b4b34, 0x8c8780];

export class ResidentsSystem {
  public readonly group = new THREE.Group();
  private readonly agents: ResidentAgent[] = [];
  private readonly colliders: WorldColliders;

  constructor(
    colliders: WorldColliders,
    doors: readonly DoorTarget[],
    tracker: ResourceTracker,
    castShadows: boolean
  ) {
    this.group.name = 'living-neighborhood-residents';
    this.colliders = colliders;

    const headGeo = tracker.getOrCreateGeometry('res:head', () => new THREE.SphereGeometry(0.115, 10, 8));
    const hairGeo = tracker.getOrCreateGeometry('res:hair', () => new THREE.SphereGeometry(0.122, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.58));
    const torsoGeo = tracker.getOrCreateGeometry('res:torso', () => new THREE.BoxGeometry(0.36, 0.52, 0.2));
    const armGeo = tracker.getOrCreateGeometry('res:arm', () => {
      const g = new THREE.BoxGeometry(0.105, 0.46, 0.105);
      g.translate(0, -0.21, 0);
      return g;
    });
    const legGeo = tracker.getOrCreateGeometry('res:leg', () => {
      const g = new THREE.BoxGeometry(0.13, 0.68, 0.13);
      g.translate(0, -0.34, 0);
      return g;
    });

    const spawnAgent = (
      idx: number,
      activity: ResidentActivity,
      ax: number,
      az: number,
      bx: number,
      bz: number,
      hx: number,
      hz: number
    ) => {
      const skinMat = tracker.getOrCreateMaterial(`res:skin:${idx % SKIN_TONES.length}`, () =>
        new THREE.MeshStandardMaterial({ color: SKIN_TONES[idx % SKIN_TONES.length], roughness: 0.72 })
      );
      const shirtMat = tracker.getOrCreateMaterial(`res:shirt:${idx % SHIRT_COLORS.length}`, () =>
        new THREE.MeshStandardMaterial({ color: SHIRT_COLORS[idx % SHIRT_COLORS.length], roughness: 0.85 })
      );
      const pantsMat = tracker.getOrCreateMaterial(`res:pants:${idx % PANTS_COLORS.length}`, () =>
        new THREE.MeshStandardMaterial({ color: PANTS_COLORS[idx % PANTS_COLORS.length], roughness: 0.88 })
      );
      const hairMat = tracker.getOrCreateMaterial(`res:hair:${idx % HAIR_COLORS.length}`, () =>
        new THREE.MeshStandardMaterial({ color: HAIR_COLORS[idx % HAIR_COLORS.length], roughness: 0.82 })
      );

      const root = new THREE.Group();
      const gy = colliders.groundHeightAt(ax, az);
      root.position.set(ax, gy, az);

      const torso = new THREE.Mesh(torsoGeo, shirtMat);
      torso.position.y = 1.06;
      torso.castShadow = castShadows;
      root.add(torso);

      const head = new THREE.Mesh(headGeo, skinMat);
      head.position.y = 1.46;
      head.castShadow = castShadows;
      root.add(head);

      const hair = new THREE.Mesh(hairGeo, hairMat);
      hair.position.y = 1.475;
      root.add(hair);

      const leftArm = new THREE.Mesh(armGeo, shirtMat);
      leftArm.position.set(-0.24, 1.28, 0);
      root.add(leftArm);

      const rightArm = new THREE.Mesh(armGeo, shirtMat);
      rightArm.position.set(0.24, 1.28, 0);
      root.add(rightArm);

      const leftLeg = new THREE.Mesh(legGeo, pantsMat);
      leftLeg.position.set(-0.095, 0.78, 0);
      leftLeg.castShadow = castShadows;
      root.add(leftLeg);

      const rightLeg = new THREE.Mesh(legGeo, pantsMat);
      rightLeg.position.set(0.095, 0.78, 0);
      rightLeg.castShadow = castShadows;
      root.add(rightLeg);

      this.group.add(root);

      this.agents.push({
        root,
        leftArm,
        rightArm,
        leftLeg,
        rightLeg,
        activity,
        x: ax,
        z: az,
        yaw: Math.atan2(bx - ax, bz - az),
        waypointA: { x: ax, z: az },
        waypointB: { x: bx, z: bz },
        goingToB: true,
        speed: activity === 'plaza' ? 0.85 : 0,
        phase: idx * 1.17,
        homePos: { x: hx, z: hz },
      });
    };

    // Sidewalk pedestrians are managed exclusively by PedestrianSpawnerSystem via waypoints.
    let count = 0;

    // 2. Assign 4 front-yard gardeners near real detached neighborhood doors
    let gardeners = 0;
    for (let i = 0; i < doors.length && gardeners < 4; i += Math.max(1, Math.floor(doors.length / 5))) {
      const d = doors[i];
      if (d.isMissionaryHome) continue;
      const yaw = d.facingYaw ?? 0;
      const gx = d.x + Math.sin(yaw) * 2.15 + Math.cos(yaw) * 0.9;
      const gz = d.z + Math.cos(yaw) * 2.15 - Math.sin(yaw) * 0.9;
      if (!isPointBlocked(gx, gz, 0.42, colliders)) {
        spawnAgent(count++, 'garden', gx, gz, d.x, d.z, d.x, d.z);
        gardeners++;
      }
    }

    // 3. Assign 4 plaza visitors chatting & walking calmly around Plot_3 central plaza
    const plazaSpots: Array<[number, number, number, number]> = [
      [18.5, -24.5, 29.0, -24.5],
      [28.5, -18.5, 19.5, -18.5],
      [21.0, -29.2, 22.0, -29.2],
      [22.4, -29.2, 21.2, -29.2],
    ];
    for (let i = 0; i < plazaSpots.length; i++) {
      const [ax, az, bx, bz] = plazaSpots[i];
      if (!isPointBlocked(ax, az, 0.42, colliders)) {
        spawnAgent(count++, i >= 2 ? 'garden' : 'plaza', ax, az, bx, bz, 8, -32);
      }
    }

    tracker.trackObject(this.group);
    tracker.trackCleanup(() => this.group.removeFromParent());
  }

  public update(
    dt: number,
    elapsedTime: number,
    nightFactor: number,
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number
  ): void {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    const headHome = nightFactor > 0.58;
    const indoorsCutoff = nightFactor > 0.88;

    for (let i = 0; i < this.agents.length; i++) {
      const ag = this.agents[i];
      if (indoorsCutoff) {
        ag.root.visible = false;
        continue;
      }

      const target = headHome ? ag.homePos : ag.goingToB ? ag.waypointB : ag.waypointA;
      const dx = target.x - ag.x;
      const dz = target.z - ag.z;
      const dist = Math.hypot(dx, dz);

      if (headHome && dist < 1.1) {
        ag.root.visible = false;
        continue;
      }
      ag.root.visible = true;

      let moving = false;
      const moveSpeed = headHome ? 1.4 : ag.speed;

      if (moveSpeed > 0.05 && dist > 0.25) {
        // Yield politely if close to player or companion
        const pd = Math.hypot(playerX - ag.x, playerZ - ag.z);
        const cd = Math.hypot(companionX - ag.x, companionZ - ag.z);
        if (pd > 1.35 && cd > 1.35) {
          const step = Math.min(dist, moveSpeed * clampedDt);
          const nx = ag.x + (dx / dist) * step;
          const nz = ag.z + (dz / dist) * step;
          if (!isPointBlocked(nx, nz, 0.36, this.colliders)) {
            ag.x = nx;
            ag.z = nz;
            moving = true;
          } else if (!headHome) {
            ag.goingToB = !ag.goingToB;
          }
          ag.yaw = Math.atan2(dx, dz);
        }
      } else if (!headHome && moveSpeed > 0.05) {
        ag.goingToB = !ag.goingToB;
      }

      const gy = this.colliders.groundHeightAt(ag.x, ag.z);
      ag.root.position.set(ag.x, gy, ag.z);
      ag.root.rotation.y = ag.yaw;

      if (moving) {
        const swing = Math.sin(elapsedTime * 5.2 + ag.phase) * 0.48;
        ag.leftLeg.rotation.x = swing;
        ag.rightLeg.rotation.x = -swing;
        ag.leftArm.rotation.x = -swing * 0.72;
        ag.rightArm.rotation.x = swing * 0.72;
      } else {
        // Gentle conversation or gardening gesture
        const idleGest = Math.sin(elapsedTime * 2.1 + ag.phase) * 0.16;
        ag.leftLeg.rotation.x = 0;
        ag.rightLeg.rotation.x = 0;
        ag.leftArm.rotation.x = -0.18 + idleGest * 0.4;
        ag.rightArm.rotation.x = -0.26 - idleGest;
      }
    }
  }
}
