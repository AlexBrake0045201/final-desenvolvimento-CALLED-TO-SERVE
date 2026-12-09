import * as THREE from 'three';
import { CyclingBoneRig } from './cyclingPose';
import { WorldColliders } from './types';

export type FootSide = 'left' | 'right';

export interface FootContactEvent {
  foot: FootSide;
  worldX: number;
  worldZ: number;
}

// Module-scoped reusable math helpers (zero per-frame allocations)
const _rootInvQuat = new THREE.Quaternion();
const _parentWorldQuat = new THREE.Quaternion();
const _parentActorQuat = new THREE.Quaternion();
const _targetActorQuat = new THREE.Quaternion();
const _basisMat = new THREE.Matrix4();

const _hipLocal = new THREE.Vector3();
const _kneeLocal = new THREE.Vector3();
const _ankleLocal = new THREE.Vector3();
const _footWorld = new THREE.Vector3();
const _toeWorld = new THREE.Vector3();
const _midJoint = new THREE.Vector3();
const _poleDir = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _perpDir = new THREE.Vector3();
const _axX = new THREE.Vector3();
const _axY = new THREE.Vector3();
const _axZ = new THREE.Vector3();
const _fwdLocal = new THREE.Vector3(0, 0, 1);

function computeTwoBoneJoint(
  origin: THREE.Vector3,
  target: THREE.Vector3,
  poleDir: THREE.Vector3,
  len1: number,
  len2: number,
  outMid: THREE.Vector3
): void {
  _toTarget.subVectors(target, origin);
  const rawDist = _toTarget.length();
  const minDist = Math.abs(len1 - len2) + 0.015;
  const maxDist = len1 + len2 - 0.008;
  const d = THREE.MathUtils.clamp(rawDist, minDist, maxDist);

  if (rawDist > 1e-5) {
    _toTarget.multiplyScalar(1 / rawDist);
  } else {
    _toTarget.set(0, -1, 0);
  }

  _perpDir.copy(poleDir).addScaledVector(_toTarget, -poleDir.dot(_toTarget));
  if (_perpDir.lengthSq() < 1e-6) {
    _perpDir.set(0, 0, 1).addScaledVector(_toTarget, -_toTarget.z);
  }
  _perpDir.normalize();

  const cosA = THREE.MathUtils.clamp(
    (len1 * len1 + d * d - len2 * len2) / (2 * len1 * d),
    -1,
    1
  );
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  outMid
    .copy(origin)
    .addScaledVector(_toTarget, len1 * cosA)
    .addScaledVector(_perpDir, len1 * sinA);
}

function setBoneRotationFromActorBasis(
  bone: THREE.Object3D,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  zAxis: THREE.Vector3
): void {
  if (!bone.parent) return;
  bone.parent.getWorldQuaternion(_parentWorldQuat);
  _parentActorQuat.copy(_rootInvQuat).multiply(_parentWorldQuat);
  _basisMat.makeBasis(xAxis, yAxis, zAxis);
  _targetActorQuat.setFromRotationMatrix(_basisMat);
  bone.quaternion.copy(_parentActorQuat).invert().multiply(_targetActorQuat);
  bone.updateMatrixWorld(true);
}

/**
 * Smooth 5-tap ground height sample to prevent abrupt 0.5m spatialGrid curb popping.
 */
function sampleSmoothFloorY(x: number, z: number, world: WorldColliders): number {
  const c = world.groundHeightAt(x, z);
  const n = world.groundHeightAt(x, z + 0.14);
  const s = world.groundHeightAt(x, z - 0.14);
  const e = world.groundHeightAt(x + 0.14, z);
  const w = world.groundHeightAt(x - 0.14, z);
  return c * 0.44 + (n + s + e + w) * 0.14;
}

/**
 * Grounded Two-Bone Foot IK, pelvis curb compensation, and physical foot-strike
 * contact detector (zero fixed timers, zero per-frame allocations).
 */
export class FootIKSolver {
  public leftFootWorldX = 0;
  public leftFootWorldZ = 0;
  public leftFloorY = 0;
  public leftClearance = 0;
  public rightFootWorldX = 0;
  public rightFootWorldZ = 0;
  public rightFloorY = 0;
  public rightClearance = 0;
  public hasValidFootCoords = false;

  private smoothDeltaL = 0;
  private smoothDeltaR = 0;
  private smoothPelvisShift = 0;
  private smoothSlopePitchL = 0;
  private smoothSlopePitchR = 0;

  private prevClearanceL = 0.08;
  private prevClearanceR = 0.08;
  private prevDescentL = false;
  private prevDescentR = false;
  private armedL = true;
  private armedR = true;
  private cooldownL = 0;
  private cooldownR = 0;
  private globalCooldown = 0;

  public reset(): void {
    this.hasValidFootCoords = false;
    this.leftClearance = 0;
    this.rightClearance = 0;
    this.smoothDeltaL = 0;
    this.smoothDeltaR = 0;
    this.smoothPelvisShift = 0;
    this.smoothSlopePitchL = 0;
    this.smoothSlopePitchR = 0;
    this.prevClearanceL = 0.08;
    this.prevClearanceR = 0.08;
    this.prevDescentL = false;
    this.prevDescentR = false;
    this.armedL = true;
    this.armedR = true;
    this.cooldownL = 0;
    this.cooldownR = 0;
    this.globalCooldown = 0;
  }

  public solve(
    rig: CyclingBoneRig,
    actorRoot: THREE.Object3D,
    actorY: number,
    horizontalSpeed: number,
    isGrounded: boolean,
    isRunning: boolean,
    idleWeight: number,
    dt: number,
    world?: WorldColliders,
    onFootStrike?: (foot: FootSide, worldX: number, worldZ: number) => void
  ): void {
    const leftFoot = rig.leftFoot;
    const rightFoot = rig.rightFoot;
    if (!leftFoot || !rightFoot) return;

    this.cooldownL = Math.max(0, this.cooldownL - dt);
    this.cooldownR = Math.max(0, this.cooldownR - dt);
    this.globalCooldown = Math.max(0, this.globalCooldown - dt);

    actorRoot.updateMatrixWorld(true);
    actorRoot.getWorldQuaternion(_rootInvQuat).invert();

    leftFoot.getWorldPosition(_footWorld);
    const leftWorldX = _footWorld.x;
    const leftWorldY = _footWorld.y;
    const leftWorldZ = _footWorld.z;

    let leftFloorY = actorY;
    let leftToeFloorY = actorY;
    if (world) {
      leftFloorY = sampleSmoothFloorY(leftWorldX, leftWorldZ, world);
      if (rig.leftToe) {
        rig.leftToe.getWorldPosition(_toeWorld);
        leftToeFloorY = sampleSmoothFloorY(_toeWorld.x, _toeWorld.z, world);
      } else {
        leftToeFloorY = leftFloorY;
      }
    }

    rightFoot.getWorldPosition(_footWorld);
    const rightWorldX = _footWorld.x;
    const rightWorldY = _footWorld.y;
    const rightWorldZ = _footWorld.z;

    let rightFloorY = actorY;
    let rightToeFloorY = actorY;
    if (world) {
      rightFloorY = sampleSmoothFloorY(rightWorldX, rightWorldZ, world);
      if (rig.rightToe) {
        rig.rightToe.getWorldPosition(_toeWorld);
        rightToeFloorY = sampleSmoothFloorY(_toeWorld.x, _toeWorld.z, world);
      } else {
        rightToeFloorY = rightFloorY;
      }
    }

    // 1. Exact physical foot-ground contact detection from animated ankle height above local floor
    const clearanceL = leftWorldY - leftFloorY;
    const clearanceR = rightWorldY - rightFloorY;

    this.leftFootWorldX = leftWorldX;
    this.leftFootWorldZ = leftWorldZ;
    this.leftFloorY = leftFloorY;
    this.leftClearance = clearanceL;
    this.rightFootWorldX = rightWorldX;
    this.rightFootWorldZ = rightWorldZ;
    this.rightFloorY = rightFloorY;
    this.rightClearance = clearanceR;
    this.hasValidFootCoords = true;

    // Hysteresis + global/per-foot cooldowns prevent double-triggers on stance micro-bobbing
    const minGlobalCooldown = isRunning ? 0.185 : 0.33;
    const minSameFootCooldown = isRunning ? 0.36 : 0.62;
    const strikeThresh = isRunning ? 0.132 : 0.115;
    const rearmThresh = strikeThresh + (isRunning ? 0.044 : 0.036);

    if (clearanceL >= rearmThresh) {
      this.armedL = true;
    }
    if (clearanceR >= rearmThresh) {
      this.armedR = true;
    }

    const descendingL = clearanceL < this.prevClearanceL - 0.0012;
    const descendingR = clearanceR < this.prevClearanceR - 0.0012;

    if (horizontalSpeed > 0.28 && isGrounded && idleWeight < 0.85 && onFootStrike) {
      const crossedDownL = clearanceL <= strikeThresh && this.prevClearanceL > strikeThresh;
      const bottomedOutL =
        this.prevDescentL && !descendingL && clearanceL <= strikeThresh + 0.018;

      if (
        this.armedL &&
        (crossedDownL || bottomedOutL) &&
        this.cooldownL <= 0 &&
        this.globalCooldown <= 0
      ) {
        this.armedL = false;
        this.cooldownL = minSameFootCooldown;
        this.globalCooldown = minGlobalCooldown;
        onFootStrike('left', leftWorldX, leftWorldZ);
      }

      const crossedDownR = clearanceR <= strikeThresh && this.prevClearanceR > strikeThresh;
      const bottomedOutR =
        this.prevDescentR && !descendingR && clearanceR <= strikeThresh + 0.018;

      if (
        this.armedR &&
        (crossedDownR || bottomedOutR) &&
        this.cooldownR <= 0 &&
        this.globalCooldown <= 0
      ) {
        this.armedR = false;
        this.cooldownR = minSameFootCooldown;
        this.globalCooldown = minGlobalCooldown;
        onFootStrike('right', rightWorldX, rightWorldZ);
      }
    } else {
      this.armedL = clearanceL >= strikeThresh;
      this.armedR = clearanceR >= strikeThresh;
      this.cooldownL = Math.min(this.cooldownL, 0.12);
      this.cooldownR = Math.min(this.cooldownR, 0.12);
      this.globalCooldown = Math.min(this.globalCooldown, 0.10);
    }

    this.prevClearanceL = clearanceL;
    this.prevClearanceR = clearanceR;
    this.prevDescentL = descendingL;
    this.prevDescentR = descendingR;

    if (!world || !isGrounded) {
      this.smoothDeltaL = THREE.MathUtils.damp(this.smoothDeltaL, 0, 12, dt);
      this.smoothDeltaR = THREE.MathUtils.damp(this.smoothDeltaR, 0, 12, dt);
      this.smoothPelvisShift = THREE.MathUtils.damp(this.smoothPelvisShift, 0, 12, dt);
      return;
    }

    // 2. Smooth Foot & Pelvis Curb/Ramp Elevation Compensation
    const rawDeltaL = THREE.MathUtils.clamp(leftFloorY - actorY, -0.22, 0.22);
    const rawDeltaR = THREE.MathUtils.clamp(rightFloorY - actorY, -0.22, 0.22);
    this.smoothDeltaL = THREE.MathUtils.damp(this.smoothDeltaL, rawDeltaL, 18, dt);
    this.smoothDeltaR = THREE.MathUtils.damp(this.smoothDeltaR, rawDeltaR, 18, dt);

    // Lower hips toward the lower foot so neither leg hyper-extends when straddling a curb
    const targetPelvisShift = Math.min(0, Math.min(this.smoothDeltaL, this.smoothDeltaR));
    this.smoothPelvisShift = THREE.MathUtils.damp(this.smoothPelvisShift, targetPelvisShift, 16, dt);

    if (rig.hips && Math.abs(this.smoothPelvisShift) > 0.002) {
      rig.hips.position.y += this.smoothPelvisShift;
      actorRoot.updateMatrixWorld(true);
    }

    // Compute per-foot slope pitch from heel->toe floor delta
    const targetPitchL = THREE.MathUtils.clamp(
      Math.atan2(leftFloorY - leftToeFloorY, 0.16),
      -0.28,
      0.28
    );
    const targetPitchR = THREE.MathUtils.clamp(
      Math.atan2(rightFloorY - rightToeFloorY, 0.16),
      -0.28,
      0.28
    );
    this.smoothSlopePitchL = THREE.MathUtils.damp(this.smoothSlopePitchL, targetPitchL, 14, dt);
    this.smoothSlopePitchR = THREE.MathUtils.damp(this.smoothSlopePitchR, targetPitchR, 14, dt);

    const solveSingleLeg = (
      upLeg: THREE.Object3D | null,
      leg: THREE.Object3D | null,
      foot: THREE.Object3D | null,
      footLift: number,
      footClearance: number,
      slopePitch: number
    ) => {
      if (!upLeg || !leg || !foot) return;

      // Apply slope pitch subtly when foot is planted on ramp/curb
      const plantWeight =
        1 - THREE.MathUtils.smoothstep(footClearance, 0.095, 0.22);
      if (Math.abs(slopePitch * plantWeight) > 0.006) {
        foot.rotateX(slopePitch * plantWeight * 0.65);
      }

      const effectiveShift = footLift * plantWeight;
      if (Math.abs(effectiveShift) < 0.004) return;

      upLeg.getWorldPosition(_hipLocal);
      actorRoot.worldToLocal(_hipLocal);

      leg.getWorldPosition(_kneeLocal);
      actorRoot.worldToLocal(_kneeLocal);

      foot.getWorldPosition(_ankleLocal);
      actorRoot.worldToLocal(_ankleLocal);

      // Compute knee hinge pole from current animated leg plane (+ forward bias)
      _toTarget.subVectors(_ankleLocal, _hipLocal);
      const lenSq = _toTarget.lengthSq();
      if (lenSq < 1e-5) return;

      _perpDir.subVectors(_kneeLocal, _hipLocal);
      const proj = _perpDir.dot(_toTarget) / lenSq;
      _poleDir.copy(_perpDir).addScaledVector(_toTarget, -proj);
      if (_poleDir.lengthSq() < 1e-5) {
        _poleDir.copy(_fwdLocal);
      } else {
        _poleDir.addScaledVector(_fwdLocal, 0.08).normalize();
      }

      // Shift ankle target vertically by the curb/step delta
      _ankleLocal.y += effectiveShift;

      computeTwoBoneJoint(
        _hipLocal,
        _ankleLocal,
        _poleDir,
        rig.thighLen,
        rig.shinLen,
        _midJoint
      );

      // Re-orient thigh (+Y = hip->knee, +Z = knee forward, +X = Y × Z)
      _axY.subVectors(_midJoint, _hipLocal).normalize();
      _axX.crossVectors(_axY, _poleDir);
      if (_axX.lengthSq() < 1e-6) _axX.set(-1, 0, 0);
      _axX.normalize();
      _axZ.crossVectors(_axX, _axY).normalize();
      setBoneRotationFromActorBasis(upLeg, _axX, _axY, _axZ);

      // Re-orient shin (+Y = knee->ankle, +Z = shin front, +X = Y × Z)
      _axY.subVectors(_ankleLocal, _midJoint).normalize();
      _axX.crossVectors(_axY, _poleDir);
      if (_axX.lengthSq() < 1e-6) _axX.set(-1, 0, 0);
      _axX.normalize();
      _axZ.crossVectors(_axX, _axY).normalize();
      setBoneRotationFromActorBasis(leg, _axX, _axY, _axZ);
    };

    const liftL = this.smoothDeltaL - this.smoothPelvisShift;
    const liftR = this.smoothDeltaR - this.smoothPelvisShift;

    solveSingleLeg(
      rig.leftUpLeg,
      rig.leftLeg,
      rig.leftFoot,
      liftL,
      clearanceL,
      this.smoothSlopePitchL
    );
    solveSingleLeg(
      rig.rightUpLeg,
      rig.rightLeg,
      rig.rightFoot,
      liftR,
      clearanceR,
      this.smoothSlopePitchR
    );
  }
}
