import * as THREE from 'three';
import { CyclingTargetsWorld } from './bicycle';

export interface CyclingBoneRig {
  hips: THREE.Object3D | null;
  spine: THREE.Object3D | null;
  spine1: THREE.Object3D | null;
  spine2: THREE.Object3D | null;
  neck: THREE.Object3D | null;
  head: THREE.Object3D | null;

  leftShoulder: THREE.Object3D | null;
  leftShoulderBindQuat: THREE.Quaternion;
  leftArm: THREE.Object3D | null;
  leftForeArm: THREE.Object3D | null;
  leftHand: THREE.Object3D | null;
  leftFingers: THREE.Object3D[];
  leftThumb: THREE.Object3D[];

  rightShoulder: THREE.Object3D | null;
  rightShoulderBindQuat: THREE.Quaternion;
  rightArm: THREE.Object3D | null;
  rightForeArm: THREE.Object3D | null;
  rightHand: THREE.Object3D | null;
  rightFingers: THREE.Object3D[];
  rightThumb: THREE.Object3D[];

  leftUpLeg: THREE.Object3D | null;
  leftLeg: THREE.Object3D | null;
  leftFoot: THREE.Object3D | null;
  leftToe: THREE.Object3D | null;

  rightUpLeg: THREE.Object3D | null;
  rightLeg: THREE.Object3D | null;
  rightFoot: THREE.Object3D | null;
  rightToe: THREE.Object3D | null;

  thighLen: number;
  shinLen: number;
  upperArmLen: number;
  foreArmLen: number;
}

const FINGER_GROUPS = ['Index', 'Middle', 'Ring', 'Pinky'] as const;

export function collectCyclingBoneRig(modelRoot: THREE.Object3D): CyclingBoneRig {
  const byName = new Map<string, THREE.Object3D>();
  modelRoot.traverse((obj) => {
    if (obj.name && !byName.has(obj.name)) {
      byName.set(obj.name, obj);
    }
  });

  const collectFingers = (sidePrefix: 'LeftHand' | 'RightHand'): THREE.Object3D[] => {
    const out: THREE.Object3D[] = [];
    for (const fg of FINGER_GROUPS) {
      for (let seg = 1; seg <= 3; seg++) {
        const b = byName.get(`${sidePrefix}${fg}${seg}`);
        if (b) out.push(b);
      }
    }
    return out;
  };

  const collectThumb = (sidePrefix: 'LeftHand' | 'RightHand'): THREE.Object3D[] => {
    const out: THREE.Object3D[] = [];
    for (let seg = 1; seg <= 3; seg++) {
      const b = byName.get(`${sidePrefix}Thumb${seg}`);
      if (b) out.push(b);
    }
    return out;
  };

  const leftUpLeg = byName.get('LeftUpLeg') ?? null;
  const leftLeg = byName.get('LeftLeg') ?? null;
  const leftFoot = byName.get('LeftFoot') ?? null;
  const leftArm = byName.get('LeftArm') ?? null;
  const leftForeArm = byName.get('LeftForeArm') ?? null;
  const leftHand = byName.get('LeftHand') ?? null;

  const thighLen = leftLeg && leftLeg.position.length() > 0.1 ? leftLeg.position.length() : 0.4582;
  const shinLen = leftFoot && leftFoot.position.length() > 0.1 ? leftFoot.position.length() : 0.4439;
  const upperArmLen =
    leftForeArm && leftForeArm.position.length() > 0.08 ? leftForeArm.position.length() : 0.2851;
  const foreArmLen =
    leftHand && leftHand.position.length() > 0.08 ? leftHand.position.length() : 0.252;

  return {
    hips: byName.get('Hips') ?? null,
    spine: byName.get('Spine') ?? null,
    spine1: byName.get('Spine1') ?? null,
    spine2: byName.get('Spine2') ?? null,
    neck: byName.get('Neck') ?? null,
    head: byName.get('Head') ?? null,

    leftShoulder: byName.get('LeftShoulder') ?? null,
    leftShoulderBindQuat: byName.get('LeftShoulder')?.quaternion.clone() ?? new THREE.Quaternion(),
    leftArm,
    leftForeArm,
    leftHand,
    leftFingers: collectFingers('LeftHand'),
    leftThumb: collectThumb('LeftHand'),

    rightShoulder: byName.get('RightShoulder') ?? null,
    rightShoulderBindQuat: byName.get('RightShoulder')?.quaternion.clone() ?? new THREE.Quaternion(),
    rightArm: byName.get('RightArm') ?? null,
    rightForeArm: byName.get('RightForeArm') ?? null,
    rightHand: byName.get('RightHand') ?? null,
    rightFingers: collectFingers('RightHand'),
    rightThumb: collectThumb('RightHand'),

    leftUpLeg,
    leftLeg,
    leftFoot,
    leftToe: byName.get('LeftToeBase') ?? null,

    rightUpLeg: byName.get('RightUpLeg') ?? null,
    rightLeg: byName.get('RightLeg') ?? null,
    rightFoot: byName.get('RightFoot') ?? null,
    rightToe: byName.get('RightToeBase') ?? null,

    thighLen,
    shinLen,
    upperArmLen,
    foreArmLen,
  };
}

// Reusable scratch math objects (zero allocations per frame)
const _rootInvQuat = new THREE.Quaternion();
const _parentWorldQuat = new THREE.Quaternion();
const _parentActorQuat = new THREE.Quaternion();
const _targetActorQuat = new THREE.Quaternion();
const _basisMat = new THREE.Matrix4();

const _localSaddle = new THREE.Vector3();
const _localLeftAnkle = new THREE.Vector3();
const _localRightAnkle = new THREE.Vector3();
const _localLeftGrip = new THREE.Vector3();
const _localRightGrip = new THREE.Vector3();
const _localLeftGripQuat = new THREE.Quaternion();
const _localRightGripQuat = new THREE.Quaternion();

const _jointOrigin = new THREE.Vector3();
const _midJoint = new THREE.Vector3();
const _poleVec = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _bendNormal = new THREE.Vector3();
const _perpDir = new THREE.Vector3();

const _axX = new THREE.Vector3();
const _axY = new THREE.Vector3();
const _axZ = new THREE.Vector3();

/**
 * Exact 2-bone analytical IK joint position in actorRoot local coordinates.
 * Never alters bone lengths or scales — only computes the hinge position (knee / elbow).
 */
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
  const maxDist = len1 + len2 - 0.012;
  const d = THREE.MathUtils.clamp(rawDist, minDist, maxDist);

  if (rawDist > 1e-5) {
    _toTarget.multiplyScalar(1 / rawDist);
  } else {
    _toTarget.set(0, -1, 0);
  }

  // Orthogonalize pole direction against origin->target ray
  _perpDir.copy(poleDir).addScaledVector(_toTarget, -poleDir.dot(_toTarget));
  if (_perpDir.lengthSq() < 1e-6) {
    _perpDir.set(0, 0, 1).addScaledVector(_toTarget, -_toTarget.z);
  }
  _perpDir.normalize();

  // Law of cosines: distance along origin->target & perpendicular height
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

/**
 * Sets a bone's local quaternion so its actorRoot-space basis matches (xAxis, yAxis, zAxis).
 */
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
 * Applies a biomechanically accurate cycling pose to the missionary skeleton,
 * preserving 100% of original bone lengths, scales, and anatomical proportions.
 */
export function applyCyclingPose(
  rig: CyclingBoneRig,
  actorRoot: THREE.Object3D,
  targets: CyclingTargetsWorld,
  elapsed: number
): void {
  actorRoot.updateMatrixWorld(true);
  actorRoot.getWorldQuaternion(_rootInvQuat).invert();

  // Transform all bicycle contact targets into actorRoot local frame:
  // In actorRoot local space: +Z = bicycle forward, +Y = up, +X = left
  _localSaddle.copy(targets.saddlePos);
  actorRoot.worldToLocal(_localSaddle);

  _localLeftAnkle.copy(targets.leftAnklePos);
  actorRoot.worldToLocal(_localLeftAnkle);

  _localRightAnkle.copy(targets.rightAnklePos);
  actorRoot.worldToLocal(_localRightAnkle);

  _localLeftGrip.copy(targets.leftGripPos);
  actorRoot.worldToLocal(_localLeftGrip);

  _localRightGrip.copy(targets.rightGripPos);
  actorRoot.worldToLocal(_localRightGrip);

  _localLeftGripQuat.copy(_rootInvQuat).multiply(targets.leftGripQuat);
  _localRightGripQuat.copy(_rootInvQuat).multiply(targets.rightGripQuat);

  const absSpeed = Math.abs(targets.speed);
  const sprintFactor = targets.isSprinting ? 1 : 0;
  const pedalPhase = targets.crankAngle;

  // 1. Pelvis (Hips) seated on saddle without deforming limbs
  if (rig.hips) {
    const cadenceRock = targets.isPedaling ? Math.sin(pedalPhase) : 0;
    const cadenceBob = targets.isPedaling ? Math.cos(pedalPhase * 2) * 0.004 : 0;
    rig.hips.position.set(
      _localSaddle.x + cadenceRock * (0.006 + sprintFactor * 0.006),
      _localSaddle.y + cadenceBob,
      _localSaddle.z
    );
    rig.hips.rotation.set(
      0.24 + sprintFactor * 0.05,
      cadenceRock * 0.025,
      -cadenceRock * 0.028
    );
  }

  // 2. Torso forward commuter lean + gentle upper-body balance + looking ahead
  const steerRoll = -targets.steerAngle * 0.08;
  const breathe = Math.sin(elapsed * 2.1) * 0.007;
  if (rig.spine) rig.spine.rotation.set(0.11 + breathe, 0, steerRoll * 0.35);
  if (rig.spine1) rig.spine1.rotation.set(0.115 + sprintFactor * 0.03, 0, steerRoll * 0.35);
  if (rig.spine2) rig.spine2.rotation.set(0.105 + sprintFactor * 0.03, 0, steerRoll * 0.3);

  // Counter-pitch neck & head so rider looks straight down the street & turns head into corners
  const headSteerLook = THREE.MathUtils.clamp(targets.steerAngle * 0.42, -0.25, 0.25);
  if (rig.neck) rig.neck.rotation.set(-0.26, headSteerLook * 0.45, 0);
  if (rig.head) rig.head.rotation.set(-0.19, headSteerLook * 0.55, 0);

  // Preserve bind shoulder frame + subtle forward scapular protraction
  if (rig.leftShoulder) {
    rig.leftShoulder.quaternion.copy(rig.leftShoulderBindQuat);
    rig.leftShoulder.rotateZ(0.12);
    rig.leftShoulder.rotateX(-0.08);
  }
  if (rig.rightShoulder) {
    rig.rightShoulder.quaternion.copy(rig.rightShoulderBindQuat);
    rig.rightShoulder.rotateZ(-0.12);
    rig.rightShoulder.rotateX(-0.08);
  }

  actorRoot.updateMatrixWorld(true);

  // 3. Legs (2-bone IK to left & right ankle pedal targets)
  const solveLeg = (
    side: 1 | -1,
    upLeg: THREE.Object3D | null,
    leg: THREE.Object3D | null,
    foot: THREE.Object3D | null,
    toe: THREE.Object3D | null,
    ankleTarget: THREE.Vector3
  ) => {
    if (!upLeg || !leg) return;
    upLeg.getWorldPosition(_jointOrigin);
    actorRoot.worldToLocal(_jointOrigin);

    // Knees point forward & slightly outward to clear top tube naturally
    _poleVec.set(side * 0.11, 0.24, 1.0).normalize();
    computeTwoBoneJoint(_jointOrigin, ankleTarget, _poleVec, rig.thighLen, rig.shinLen, _midJoint);

    // Thigh basis: +Y = hip->knee, +Z = kneecap forward, +X = Y × Z
    _axY.subVectors(_midJoint, _jointOrigin).normalize();
    _axX.crossVectors(_axY, _poleVec);
    if (_axX.lengthSq() < 1e-6) _axX.set(-1, 0, 0);
    _axX.normalize();
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(upLeg, _axX, _axY, _axZ);

    // Shin basis: +Y = knee->ankle, +Z = shin front, +X = Y × Z
    _axY.subVectors(ankleTarget, _midJoint).normalize();
    _axX.crossVectors(_axY, _poleVec);
    if (_axX.lengthSq() < 1e-6) _axX.set(-1, 0, 0);
    _axX.normalize();
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(leg, _axX, _axY, _axZ);

    // Foot & ToeBase leveled cleanly onto horizontal pedal surface
    if (foot) {
      const sidePhase = side === 1 ? pedalPhase : pedalPhase + Math.PI;
      const feather = targets.isPedaling
        ? 0.42 + Math.sin(sidePhase) * 0.11
        : 0.41;
      _axY.set(0, -Math.sin(feather), Math.cos(feather)).normalize();
      _axX.set(-1, 0, 0);
      _axZ.crossVectors(_axX, _axY).normalize();
      setBoneRotationFromActorBasis(foot, _axX, _axY, _axZ);
    }
    if (toe) {
      toe.rotation.set(0.36, 0, 0);
    }
  };

  solveLeg(1, rig.leftUpLeg, rig.leftLeg, rig.leftFoot, rig.leftToe, _localLeftAnkle);
  solveLeg(-1, rig.rightUpLeg, rig.rightLeg, rig.rightFoot, rig.rightToe, _localRightAnkle);

  // 4. Arms (2-bone IK to left & right handlebar grips)
  const solveArm = (
    side: 1 | -1,
    arm: THREE.Object3D | null,
    foreArm: THREE.Object3D | null,
    hand: THREE.Object3D | null,
    fingers: THREE.Object3D[],
    thumb: THREE.Object3D[],
    gripTarget: THREE.Vector3,
    gripLocalQuat: THREE.Quaternion
  ) => {
    if (!arm || !foreArm) return;
    arm.getWorldPosition(_jointOrigin);
    actorRoot.worldToLocal(_jointOrigin);

    // Elbows point backward, slightly downward, and slightly outward
    _poleVec.set(side * 0.56, -0.46, -1.0).normalize();
    computeTwoBoneJoint(_jointOrigin, gripTarget, _poleVec, rig.upperArmLen, rig.foreArmLen, _midJoint);

    // Compute exact elbow outward direction perpendicular to shoulder->elbow segment
    // LeftArm bind pose: +X = elbow-tip back/down, +Y = along arm, +Z = X × Y
    // RightArm bind pose: -X = elbow-tip back/down, +Y = along arm, +Z = X × Y
    _axY.subVectors(_midJoint, _jointOrigin).normalize();
    _bendNormal.copy(_poleVec).addScaledVector(_axY, -_poleVec.dot(_axY));
    if (_bendNormal.lengthSq() < 1e-6) _bendNormal.set(0, -0.5, -0.86);
    _bendNormal.normalize();
    _axX.copy(_bendNormal).multiplyScalar(side === 1 ? 1 : -1);
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(arm, _axX, _axY, _axZ);

    // ForeArm: +Y = elbow->wrist, +/-X = elbow pole orthogonal to forearm
    _axY.subVectors(gripTarget, _midJoint).normalize();
    _bendNormal.copy(_poleVec).addScaledVector(_axY, -_poleVec.dot(_axY));
    if (_bendNormal.lengthSq() < 1e-6) _bendNormal.set(0, -0.5, -0.86);
    _bendNormal.normalize();
    _axX.copy(_bendNormal).multiplyScalar(side === 1 ? 1 : -1);
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(foreArm, _axX, _axY, _axZ);

    // Hand matches grip orientation cleanly
    if (hand && hand.parent) {
      hand.parent.getWorldQuaternion(_parentWorldQuat);
      _parentActorQuat.copy(_rootInvQuat).multiply(_parentWorldQuat);
      hand.quaternion.copy(_parentActorQuat).invert().multiply(gripLocalQuat);
      hand.updateMatrixWorld(true);
    }

    // Fingers curl naturally around rubber grip (+X moves +Y fingers toward +Z palm)
    const gripTightness = targets.isBraking ? 0.88 : absSpeed > 5 ? 0.78 : 0.7;
    for (let i = 0; i < fingers.length; i++) {
      const seg = i % 3;
      const angle = seg === 0 ? gripTightness * 0.85 : seg === 1 ? gripTightness * 1.15 : gripTightness * 0.75;
      fingers[i].rotation.set(angle, 0, 0);
    }
    for (let i = 0; i < thumb.length; i++) {
      if (i === 0) {
        thumb[i].rotation.set(0.32, side * 0.18, -side * 0.25);
      } else {
        thumb[i].rotation.set(0.48, 0, 0);
      }
    }
  };

  solveArm(
    1,
    rig.leftArm,
    rig.leftForeArm,
    rig.leftHand,
    rig.leftFingers,
    rig.leftThumb,
    _localLeftGrip,
    _localLeftGripQuat
  );
  solveArm(
    -1,
    rig.rightArm,
    rig.rightForeArm,
    rig.rightHand,
    rig.rightFingers,
    rig.rightThumb,
    _localRightGrip,
    _localRightGripQuat
  );

  actorRoot.updateMatrixWorld(true);
}

const _seatAnkleL = new THREE.Vector3();
const _seatAnkleR = new THREE.Vector3();
const _seatLapL = new THREE.Vector3();
const _seatLapR = new THREE.Vector3();

/**
 * Applies a calm seated pose (legs bent 90 deg at knees, feet planted flat, hands resting on lap)
 * using the exact bone lengths and coordinate conventions of the missionary/companion rig.
 */
export function applySeatedPose(
  rig: CyclingBoneRig,
  actorRoot: THREE.Object3D,
  seatHeight = 0.46,
  elapsed = 0
): void {
  actorRoot.updateMatrixWorld(true);
  actorRoot.getWorldQuaternion(_rootInvQuat).invert();

  const breathe = Math.sin(elapsed * 1.45) * 0.008;

  if (rig.hips) {
    rig.hips.position.set(0, seatHeight + 0.04, -0.02);
    rig.hips.rotation.set(-0.08, 0, 0);
  }

  if (rig.spine) rig.spine.rotation.set(0.03 + breathe * 0.5, 0, 0);
  if (rig.spine1) rig.spine1.rotation.set(0.02 + breathe * 0.8, 0, 0);
  if (rig.spine2) rig.spine2.rotation.set(-0.01 + breathe, 0, 0);

  if (rig.leftShoulder) {
    rig.leftShoulder.quaternion.copy(rig.leftShoulderBindQuat);
    rig.leftShoulder.rotateZ(0.06);
  }
  if (rig.rightShoulder) {
    rig.rightShoulder.quaternion.copy(rig.rightShoulderBindQuat);
    rig.rightShoulder.rotateZ(-0.06);
  }

  actorRoot.updateMatrixWorld(true);

  const solveSeatedLeg = (
    side: 1 | -1,
    upLeg: THREE.Object3D | null,
    leg: THREE.Object3D | null,
    foot: THREE.Object3D | null,
    toe: THREE.Object3D | null,
    ankleTarget: THREE.Vector3
  ) => {
    if (!upLeg || !leg) return;
    upLeg.getWorldPosition(_jointOrigin);
    actorRoot.worldToLocal(_jointOrigin);

    _poleVec.set(side * 0.08, 0.25, 1.0).normalize();
    computeTwoBoneJoint(_jointOrigin, ankleTarget, _poleVec, rig.thighLen, rig.shinLen, _midJoint);

    _axY.subVectors(_midJoint, _jointOrigin).normalize();
    _axX.crossVectors(_axY, _poleVec);
    if (_axX.lengthSq() < 1e-6) _axX.set(-1, 0, 0);
    _axX.normalize();
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(upLeg, _axX, _axY, _axZ);

    _axY.subVectors(ankleTarget, _midJoint).normalize();
    _axX.crossVectors(_axY, _poleVec);
    if (_axX.lengthSq() < 1e-6) _axX.set(-1, 0, 0);
    _axX.normalize();
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(leg, _axX, _axY, _axZ);

    if (foot) {
      _axY.set(0, -0.35, 0.93).normalize();
      _axX.set(-1, 0, 0);
      _axZ.crossVectors(_axX, _axY).normalize();
      setBoneRotationFromActorBasis(foot, _axX, _axY, _axZ);
    }
    if (toe) {
      toe.rotation.set(0.28, 0, 0);
    }
  };

  _seatAnkleL.set(0.115, 0.065, 0.42);
  _seatAnkleR.set(-0.115, 0.065, 0.42);
  solveSeatedLeg(1, rig.leftUpLeg, rig.leftLeg, rig.leftFoot, rig.leftToe, _seatAnkleL);
  solveSeatedLeg(-1, rig.rightUpLeg, rig.rightLeg, rig.rightFoot, rig.rightToe, _seatAnkleR);

  const solveSeatedArm = (
    side: 1 | -1,
    arm: THREE.Object3D | null,
    foreArm: THREE.Object3D | null,
    hand: THREE.Object3D | null,
    fingers: THREE.Object3D[],
    lapTarget: THREE.Vector3
  ) => {
    if (!arm || !foreArm) return;
    arm.getWorldPosition(_jointOrigin);
    actorRoot.worldToLocal(_jointOrigin);

    _poleVec.set(side * 0.48, -0.52, -1.0).normalize();
    computeTwoBoneJoint(_jointOrigin, lapTarget, _poleVec, rig.upperArmLen, rig.foreArmLen, _midJoint);

    _axY.subVectors(_midJoint, _jointOrigin).normalize();
    _bendNormal.copy(_poleVec).addScaledVector(_axY, -_poleVec.dot(_axY));
    if (_bendNormal.lengthSq() < 1e-6) _bendNormal.set(0, -0.5, -0.86);
    _bendNormal.normalize();
    _axX.copy(_bendNormal).multiplyScalar(side === 1 ? 1 : -1);
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(arm, _axX, _axY, _axZ);

    _axY.subVectors(lapTarget, _midJoint).normalize();
    _bendNormal.copy(_poleVec).addScaledVector(_axY, -_poleVec.dot(_axY));
    if (_bendNormal.lengthSq() < 1e-6) _bendNormal.set(0, -0.5, -0.86);
    _bendNormal.normalize();
    _axX.copy(_bendNormal).multiplyScalar(side === 1 ? 1 : -1);
    _axZ.crossVectors(_axX, _axY).normalize();
    setBoneRotationFromActorBasis(foreArm, _axX, _axY, _axZ);

    if (hand) {
      hand.rotation.set(0, 0, side * -0.15);
    }
    for (let i = 0; i < fingers.length; i++) {
      fingers[i].rotation.set(0.32, 0, 0);
    }
  };

  _seatLapL.set(0.11, seatHeight + 0.08, 0.25);
  _seatLapR.set(-0.11, seatHeight + 0.08, 0.25);
  solveSeatedArm(1, rig.leftArm, rig.leftForeArm, rig.leftHand, rig.leftFingers, _seatLapL);
  solveSeatedArm(-1, rig.rightArm, rig.rightForeArm, rig.rightHand, rig.rightFingers, _seatLapR);

  actorRoot.updateMatrixWorld(true);
}

