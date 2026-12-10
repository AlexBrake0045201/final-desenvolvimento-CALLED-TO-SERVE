import * as THREE from 'three';
import { MissionaryActor } from './character';
import { NavGrid2D, Waypoint } from './pathfinding';
import {
  ACTOR_RADIUS,
  applyVerticalPhysics,
  dampAngle,
  isPointBlocked,
  resolveHorizontalCollisions,
} from './physics';
import { WorldColliders } from './types';

function probeClearance(
  ox: number,
  oz: number,
  dirX: number,
  dirZ: number,
  maxDist: number,
  world: WorldColliders,
  actorY?: number
): number {
  const steps = 6;
  const pad = ACTOR_RADIUS + 0.14;
  for (let s = 1; s <= steps; s++) {
    const t = (s / steps) * maxDist;
    if (isPointBlocked(ox + dirX * t, oz + dirZ * t, pad, world, actorY)) {
      return (s - 1) / steps;
    }
  }
  return 1.0;
}

const WHISKER_ANGLES = [0, 0.38, -0.38, 0.78, -0.78, 1.25, -1.25, 1.85, -1.85];

export interface DialogueCompanionPose {
  slotX: number;
  slotZ: number;
  faceYaw: number;
  lookTarget: THREE.Vector3;
}

export class CompanionController {
  private currentHeadingX = 0;
  private currentHeadingZ = 1;
  private sidePreference = 1;
  private navGrid: NavGrid2D | null = null;
  private waypoints: Waypoint[] = [];
  private repathCooldown = 0;
  private lastGoalX = 0;
  private lastGoalZ = 0;
  private laggedPlayerX = 0;
  private laggedPlayerZ = 0;
  private laggedPlayerYaw = 0;
  private laggedPlayerSpeed = 0;
  private lagInitialized = false;
  private pendingJumpTimer = -1;
  private readonly collisionScratch = { x: 0, z: 0 };
  private readonly playerPosScratch = new THREE.Vector3();

  public scheduleJump(delaySec = 0.15 + Math.random() * 0.1): void {
    if (this.pendingJumpTimer < 0) {
      this.pendingJumpTimer = delaySec;
    }
  }

  public initWorld(world: WorldColliders): void {
    this.navGrid = new NavGrid2D(world, ACTOR_RADIUS + 0.14);
    this.waypoints = [];
    this.lagInitialized = false;
    this.pendingJumpTimer = -1;
  }

  public update(
    companion: MissionaryActor,
    player: MissionaryActor,
    world: WorldColliders,
    dt: number,
    elapsed = 0,
    lookTarget?: THREE.Vector3,
    dialoguePose?: DialogueCompanionPose | null
  ): void {
    if (!this.navGrid) {
      this.initWorld(world);
    }

    if (dialoguePose) {
      this.laggedPlayerX = player.x;
      this.laggedPlayerZ = player.z;
      this.laggedPlayerYaw = player.yaw;
      this.laggedPlayerSpeed = 0;

      const toSlotX = dialoguePose.slotX - companion.x;
      const toSlotZ = dialoguePose.slotZ - companion.z;
      const distToSlot = Math.hypot(toSlotX, toSlotZ);

      if (distToSlot > 0.12) {
        const dirX = toSlotX / distToSlot;
        const dirZ = toSlotZ / distToSlot;
        const walkSpd = THREE.MathUtils.clamp(distToSlot * 2.4, 0.9, 2.25);
        companion.vx = THREE.MathUtils.damp(companion.vx, dirX * walkSpd, 8.5, dt);
        companion.vz = THREE.MathUtils.damp(companion.vz, dirZ * walkSpd, 8.5, dt);
      } else {
        companion.vx = THREE.MathUtils.damp(companion.vx, 0, 12.0, dt);
        companion.vz = THREE.MathUtils.damp(companion.vz, 0, 12.0, dt);
      }

      const prevX = companion.x;
      const prevZ = companion.z;
      const nextPos = resolveHorizontalCollisions(
        companion.x + companion.vx * dt,
        companion.z + companion.vz * dt,
        ACTOR_RADIUS,
        world,
        this.collisionScratch,
        companion.y
      );
      companion.x = nextPos.x;
      companion.z = nextPos.z;
      applyVerticalPhysics(companion, world, dt);

      const actualVx = (companion.x - prevX) / Math.max(dt, 0.0001);
      const actualVz = (companion.z - prevZ) / Math.max(dt, 0.0001);
      const actualSpeed = Math.hypot(actualVx, actualVz);

      if (actualSpeed > 0.25) {
        const moveYaw = Math.atan2(actualVx, actualVz);
        companion.yaw = dampAngle(companion.yaw, moveYaw, 8.0, dt);
      } else {
        companion.yaw = dampAngle(companion.yaw, dialoguePose.faceYaw, 8.8, dt);
      }

      companion.updateAnimation(
        dt,
        actualSpeed,
        false,
        elapsed,
        dialoguePose.lookTarget,
        world,
        undefined,
        true
      );
      companion.syncTransform();
      return;
    }

    if (!this.lagInitialized) {
      this.laggedPlayerX = player.x;
      this.laggedPlayerZ = player.z;
      this.laggedPlayerYaw = player.yaw;
      this.laggedPlayerSpeed = player.speed;
      this.lagInitialized = true;
    } else {
      // Crisp ~0.19s human reaction delay so companion matches 5.6 m/s sprint launches cleanly
      const reactionLambda = 5.2;
      this.laggedPlayerX = THREE.MathUtils.damp(this.laggedPlayerX, player.x, reactionLambda, dt);
      this.laggedPlayerZ = THREE.MathUtils.damp(this.laggedPlayerZ, player.z, reactionLambda, dt);
      this.laggedPlayerYaw = dampAngle(this.laggedPlayerYaw, player.yaw, reactionLambda, dt);
      this.laggedPlayerSpeed = THREE.MathUtils.damp(this.laggedPlayerSpeed, player.speed, reactionLambda, dt);
    }

    const fwdX = Math.sin(this.laggedPlayerYaw);
    const fwdZ = Math.cos(this.laggedPlayerYaw);
    const rightX = -Math.cos(this.laggedPlayerYaw);
    const rightZ = Math.sin(this.laggedPlayerYaw);

    // Prefer walking slightly right-rear of player, flipping if near a wall
    const rightSlotX = this.laggedPlayerX + rightX * 1.15 - fwdX * 0.85;
    const rightSlotZ = this.laggedPlayerZ + rightZ * 1.15 - fwdZ * 0.85;
    const leftSlotX = this.laggedPlayerX - rightX * 1.15 - fwdX * 0.85;
    const leftSlotZ = this.laggedPlayerZ - rightZ * 1.15 - fwdZ * 0.85;

    const rightBlocked = isPointBlocked(rightSlotX, rightSlotZ, ACTOR_RADIUS + 0.16, world, companion.y);
    const leftBlocked = isPointBlocked(leftSlotX, leftSlotZ, ACTOR_RADIUS + 0.16, world, companion.y);

    if (this.sidePreference === 1 && rightBlocked && !leftBlocked) {
      this.sidePreference = -1;
    } else if (this.sidePreference === -1 && leftBlocked && !rightBlocked) {
      this.sidePreference = 1;
    }

    let finalTargetX = this.sidePreference === 1 ? rightSlotX : leftSlotX;
    let finalTargetZ = this.sidePreference === 1 ? rightSlotZ : leftSlotZ;

    if (rightBlocked && leftBlocked) {
      finalTargetX = this.laggedPlayerX - fwdX * 1.45;
      finalTargetZ = this.laggedPlayerZ - fwdZ * 1.45;
    }

    const distToFinal = Math.hypot(finalTargetX - companion.x, finalTargetZ - companion.z);
    const distToPlayer = Math.hypot(player.x - companion.x, player.z - companion.z);

    // Hybrid A* Pathfinding when line-of-sight is blocked by buildings/walls
    this.repathCooldown = Math.max(0, this.repathCooldown - dt);
    const goalMoved = Math.hypot(finalTargetX - this.lastGoalX, finalTargetZ - this.lastGoalZ);
    const directLOS = this.navGrid!.hasLineOfSight(
      companion.x,
      companion.z,
      finalTargetX,
      finalTargetZ
    );

    if (directLOS) {
      this.waypoints = [{ x: finalTargetX, z: finalTargetZ }];
    } else if (
      this.waypoints.length === 0 ||
      (this.repathCooldown <= 0 && (goalMoved > 1.25 || this.waypoints.length > 1))
    ) {
      this.waypoints = this.navGrid!.findPath(
        companion.x,
        companion.z,
        finalTargetX,
        finalTargetZ
      );
      this.lastGoalX = finalTargetX;
      this.lastGoalZ = finalTargetZ;
      this.repathCooldown = 0.35;
    }

    // Advance reached intermediate waypoints
    while (this.waypoints.length > 1) {
      const wp = this.waypoints[0];
      if (Math.hypot(wp.x - companion.x, wp.z - companion.z) < 0.95) {
        this.waypoints.shift();
      } else {
        break;
      }
    }

    const steerTarget = this.waypoints[0] ?? { x: finalTargetX, z: finalTargetZ };
    const toTargetX = steerTarget.x - companion.x;
    const toTargetZ = steerTarget.z - companion.z;
    const distToSteer = Math.hypot(toTargetX, toTargetZ);

    // Pace matching aligned with 1.55 m/s natural walk & 5.6 m/s sprint (+catch-up)
    let desiredSpeed = 0;
    let shouldSprint = false;

    if (distToFinal > 0.35 || !directLOS || (this.laggedPlayerSpeed > 0.35 && distToPlayer > 1.35)) {
      if (distToFinal > 3.2 || (this.laggedPlayerSpeed > 2.15 && distToFinal > 1.15) || !directLOS) {
        shouldSprint = distToFinal > 3.2 || this.laggedPlayerSpeed > 2.15;
        desiredSpeed = shouldSprint
          ? 5.60 + THREE.MathUtils.clamp((distToFinal - 1.8) * 0.25, 0, 0.85)
          : 1.55;
      } else if (distToFinal > 1.25 || this.laggedPlayerSpeed > 0.3) {
        desiredSpeed = THREE.MathUtils.clamp(
          Math.max(1.45, distToFinal * 1.25),
          1.15,
          2.15
        );
      } else {
        desiredSpeed = THREE.MathUtils.clamp(distToFinal * 1.85, 0.55, 1.55);
      }
    }

    if (desiredSpeed > 0.05 && distToSteer > 0.05) {
      const goalDirX = toTargetX / distToSteer;
      const goalDirZ = toTargetZ / distToSteer;
      const goalAngle = Math.atan2(goalDirX, goalDirZ);

      const probeDist = shouldSprint ? 3.2 : 1.9;
      let bestScore = -Infinity;
      let bestDirX = goalDirX;
      let bestDirZ = goalDirZ;

      for (let i = 0; i < WHISKER_ANGLES.length; i++) {
        const ang = goalAngle + WHISKER_ANGLES[i];
        const dx = Math.sin(ang);
        const dz = Math.cos(ang);
        const clearance = probeClearance(companion.x, companion.z, dx, dz, probeDist, world, companion.y);
        const goalAlign = dx * goalDirX + dz * goalDirZ;
        const momentumAlign = dx * this.currentHeadingX + dz * this.currentHeadingZ;

        const score = clearance * 2.3 + goalAlign * 1.3 + momentumAlign * 0.35;
        if (score > bestScore) {
          bestScore = score;
          bestDirX = dx;
          bestDirZ = dz;
        }
      }

      if (distToPlayer < 1.1 && distToPlayer > 0.001) {
        const awayX = (companion.x - player.x) / distToPlayer;
        const awayZ = (companion.z - player.z) / distToPlayer;
        const rep = (1.1 - distToPlayer) * 1.4;
        bestDirX += awayX * rep;
        bestDirZ += awayZ * rep;
      }

      const len = Math.hypot(bestDirX, bestDirZ) || 1;
      bestDirX /= len;
      bestDirZ /= len;

      this.currentHeadingX = THREE.MathUtils.damp(this.currentHeadingX, bestDirX, 6.2, dt);
      this.currentHeadingZ = THREE.MathUtils.damp(this.currentHeadingZ, bestDirZ, 6.2, dt);
      const hLen = Math.hypot(this.currentHeadingX, this.currentHeadingZ) || 1;
      this.currentHeadingX /= hLen;
      this.currentHeadingZ /= hLen;

      // Mass/inertia acceleration (~0.35s snappy sprint ramp, ~0.44s walk ramp)
      const curCompSpeed = Math.hypot(companion.vx, companion.vz);
      const accelLambda = desiredSpeed > curCompSpeed ? (shouldSprint ? 7.8 : 5.2) : 5.8;
      companion.vx = THREE.MathUtils.damp(companion.vx, this.currentHeadingX * desiredSpeed, accelLambda, dt);
      companion.vz = THREE.MathUtils.damp(companion.vz, this.currentHeadingZ * desiredSpeed, accelLambda, dt);
    } else {
      // Inertial braking settling (~0.40s)
      companion.vx = THREE.MathUtils.damp(companion.vx, 0, 5.6, dt);
      companion.vz = THREE.MathUtils.damp(companion.vz, 0, 5.6, dt);
    }

    const prevX = companion.x;
    const prevZ = companion.z;

    if (this.pendingJumpTimer >= 0) {
      this.pendingJumpTimer -= dt;
      if (this.pendingJumpTimer <= 0) {
        this.pendingJumpTimer = -1;
        companion.triggerJump(5.1);
      }
    }

    const nextPos = resolveHorizontalCollisions(
      companion.x + companion.vx * dt,
      companion.z + companion.vz * dt,
      ACTOR_RADIUS,
      world,
      this.collisionScratch,
      companion.y
    );
    companion.x = nextPos.x;
    companion.z = nextPos.z;

    applyVerticalPhysics(companion, world, dt);

    const actualVx = (companion.x - prevX) / Math.max(dt, 0.0001);
    const actualVz = (companion.z - prevZ) / Math.max(dt, 0.0001);
    const actualSpeed = Math.hypot(actualVx, actualVz);

    // Speed-proportional turning radius (prevents instant spin)
    if (actualSpeed > 0.20) {
      const targetYaw = Math.atan2(actualVx, actualVz);
      const turnLambda = THREE.MathUtils.lerp(9.0, 4.2, THREE.MathUtils.clamp(actualSpeed / 5.6, 0, 1));
      companion.yaw = dampAngle(companion.yaw, targetYaw, turnLambda, dt);
    } else if (distToFinal < 0.75 && player.speed < 0.25) {
      companion.yaw = dampAngle(companion.yaw, player.yaw, 3.8, dt);
    }

    this.playerPosScratch.set(player.x, player.y, player.z);
    companion.updateAnimation(
      dt,
      actualSpeed,
      shouldSprint && actualSpeed > 2.15,
      elapsed,
      lookTarget,
      world,
      undefined,
      false,
      this.playerPosScratch
    );
    companion.syncTransform();
  }
}
