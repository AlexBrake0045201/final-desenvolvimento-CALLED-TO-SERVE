import * as THREE from 'three';
import { ResourceTracker } from './core/ResourceTracker';
import { getCachedContactShadowMaterial, getSharedUniformPbrPack } from './materials/pbrCache';
import { dampAngle, GRAVITY, isPointBlocked, resolveHorizontalCollisions, sampleSteppableGroundY } from './physics';
import { WorldColliders } from './types';

export const BIKE_WHEEL_RADIUS = 0.345;
export const BIKE_WHEELBASE = 1.04;
export const BIKE_REAR_AXLE_Z = -0.54;
export const BIKE_FRONT_AXLE_Z = 0.50;
export const BIKE_BB_Y = 0.275;
export const BIKE_BB_Z = -0.09;
export const BIKE_CRANK_RADIUS = 0.16;
export const BIKE_COLLISION_RADIUS = 0.42;

export interface BicycleInput {
  throttle: number; // +1 forward (W), -1 brake/reverse (S)
  steer: number;    // +1 left (A), -1 right (D)
  sprint: boolean;  // Shift
  brake: boolean;   // Space
}

export interface CyclingTargetsWorld {
  saddlePos: THREE.Vector3;
  leftAnklePos: THREE.Vector3;
  rightAnklePos: THREE.Vector3;
  leftGripPos: THREE.Vector3;
  rightGripPos: THREE.Vector3;
  leftGripQuat: THREE.Quaternion;
  rightGripQuat: THREE.Quaternion;
  crankAngle: number;
  steerAngle: number;
  leanAngle: number;
  speed: number;
  isPedaling: boolean;
  isSprinting: boolean;
  isBraking: boolean;
}

function createTubeSegment(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  radialSegments: number,
  mat: THREE.Material,
  trackG: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = trackG(new THREE.CylinderGeometry(radius, radius, len, radialSegments));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function buildWheelAssembly(
  tireMat: THREE.Material,
  rimMat: THREE.Material,
  chromeMat: THREE.Material,
  spokeMat: THREE.Material,
  reflectorMat: THREE.Material,
  trackG: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.Group {
  const wheel = new THREE.Group();

  // Tire (torus in XY plane rotated to YZ plane so wheel rolls around local X axis)
  const tireRadius = BIKE_WHEEL_RADIUS - 0.024;
  const tireGeo = trackG(new THREE.TorusGeometry(tireRadius, 0.024, 14, 42));
  tireGeo.rotateY(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  wheel.add(tire);

  // Double-wall aluminum rim
  const rimGeo = trackG(new THREE.TorusGeometry(tireRadius - 0.022, 0.011, 10, 40));
  rimGeo.rotateY(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, rimMat);
  rim.castShadow = true;
  wheel.add(rim);

  // Hub barrel & axle nuts
  const hubGeo = trackG(new THREE.CylinderGeometry(0.022, 0.022, 0.088, 12));
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, chromeMat);
  wheel.add(hub);

  for (const xOff of [-0.032, 0.032]) {
    const flange = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.032, 0.032, 0.005, 14)),
      chromeMat
    );
    flange.rotation.z = Math.PI / 2;
    flange.position.x = xOff;
    wheel.add(flange);
  }

  // 24 Crossed stainless wire spokes
  const spokeCount = 24;
  const spokeLen = tireRadius - 0.03;
  const spokeGeo = trackG(new THREE.CylinderGeometry(0.0018, 0.0018, spokeLen, 5));
  for (let i = 0; i < spokeCount; i++) {
    const ang = (i / spokeCount) * Math.PI * 2;
    const flangeX = i % 2 === 0 ? 0.026 : -0.026;
    const hubPt = new THREE.Vector3(
      flangeX,
      Math.cos(ang) * 0.024,
      Math.sin(ang) * 0.024
    );
    const rimAng = ang + (i % 4 < 2 ? 0.22 : -0.22);
    const rimPt = new THREE.Vector3(
      0,
      Math.cos(rimAng) * (tireRadius - 0.024),
      Math.sin(rimAng) * (tireRadius - 0.024)
    );
    const dir = new THREE.Vector3().subVectors(rimPt, hubPt);
    const actualLen = dir.length();
    const spoke = new THREE.Mesh(spokeGeo, spokeMat);
    spoke.scale.y = actualLen / spokeLen;
    spoke.position.copy(hubPt).add(rimPt).multiplyScalar(0.5);
    spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    wheel.add(spoke);
  }

  // Wheel spoke reflector
  const refl = new THREE.Mesh(
    trackG(new THREE.BoxGeometry(0.008, 0.052, 0.024)),
    reflectorMat
  );
  refl.position.set(0, tireRadius * 0.56, 0);
  wheel.add(refl);

  return wheel;
}

function buildSaddleMesh(
  leatherMat: THREE.Material,
  chromeMat: THREE.Material,
  trackG: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.Group {
  const saddle = new THREE.Group();

  // Contoured teardrop ergonomic urban saddle profile extruded smoothly
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.135);
  shape.bezierCurveTo(0.03, 0.135, 0.034, 0.05, 0.056, -0.02);
  shape.bezierCurveTo(0.088, -0.065, 0.086, -0.125, 0.044, -0.135);
  shape.quadraticCurveTo(0, -0.142, -0.044, -0.135);
  shape.bezierCurveTo(-0.086, -0.125, -0.088, -0.065, -0.056, -0.02);
  shape.bezierCurveTo(-0.034, 0.05, -0.03, 0.135, 0, 0.135);

  const cushionGeo = trackG(
    new THREE.ExtrudeGeometry(shape, {
      depth: 0.026,
      bevelEnabled: true,
      bevelThickness: 0.012,
      bevelSize: 0.01,
      bevelSegments: 3,
      curveSegments: 16,
    })
  );
  cushionGeo.rotateX(Math.PI / 2);
  const cushion = new THREE.Mesh(cushionGeo, leatherMat);
  cushion.position.y = 0.012;
  cushion.castShadow = true;
  cushion.receiveShadow = true;
  saddle.add(cushion);

  // Steel saddle rails underneath
  for (const xSide of [-0.022, 0.022]) {
    const railCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(xSide, -0.038, -0.095),
      new THREE.Vector3(xSide, -0.042, -0.02),
      new THREE.Vector3(xSide * 0.6, -0.028, 0.065),
    ]);
    const rail = new THREE.Mesh(
      trackG(new THREE.TubeGeometry(railCurve, 12, 0.004, 6, false)),
      chromeMat
    );
    saddle.add(rail);
  }

  return saddle;
}

export class BicycleActor {
  public readonly root: THREE.Group;
  public readonly leanGroup: THREE.Group;

  public x: number;
  public y = 0;
  public z: number;
  public yaw: number;
  public speed = 0;
  public steerAngle = 0;
  public leanAngle = 0;
  public pitchAngle = 0;
  public wheelAngle = 0;
  public crankAngle = 0.35;
  public isRiding = false;
  public isPedaling = false;
  public isBraking = false;
  public vy = 0;
  public isGrounded = true;

  private steeringPivot: THREE.Group;
  private frontWheel: THREE.Group;
  private rearWheel: THREE.Group;
  private crankPivot: THREE.Group;
  private leftPedalPivot: THREE.Group;
  private rightPedalPivot: THREE.Group;
  private kickstandPivot: THREE.Group;

  private saddleMarker: THREE.Object3D;
  private leftAnkleMarker: THREE.Object3D;
  private rightAnkleMarker: THREE.Object3D;
  private leftGripMarker: THREE.Object3D;
  private rightGripMarker: THREE.Object3D;
  private frameShadowMesh: THREE.Mesh;
  private rearWheelShadowMesh: THREE.Mesh;
  private frontWheelShadowMesh: THREE.Mesh;
  private rearGroundDeltaY = 0;
  private frontGroundDeltaY = 0;

  private kickstandBlend = 1;
  private brakeDive = 0;
  private hopCooldown = 0;
  private airPitch = 0;
  private headlightLensMat!: THREE.MeshStandardMaterial;
  private headlightSpot: THREE.SpotLight | null = null;
  private readonly collisionScratch = { x: 0, z: 0 };
  private disposables: Array<{ dispose: () => void }> = [];

  constructor(
    initialX: number,
    initialZ: number,
    initialYaw: number,
    contactShadowTex: THREE.Texture,
    maxAnisotropy: number,
    resourceTracker?: ResourceTracker,
    mobileLite = false,
    frameColorHex = 0x1e436e
  ) {
    void contactShadowTex;
    this.x = initialX;
    this.z = initialZ;
    this.yaw = initialYaw;

    this.root = new THREE.Group();
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.y = this.yaw;

    // leanGroup banks laterally around Z and pitches with road slope around X
    this.leanGroup = new THREE.Group();
    this.leanGroup.rotation.order = 'ZYX';
    this.root.add(this.leanGroup);

    const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
      this.disposables.push(g);
      return g;
    };
    const trackM = <T extends THREE.Material>(m: T): T => {
      this.disposables.push(m);
      return m;
    };

    const uniformPbr = mobileLite ? null : getSharedUniformPbrPack(resourceTracker, maxAnisotropy);
    if (!resourceTracker && uniformPbr) {
      this.disposables.push(
        uniformPbr.leatherMap,
        uniformPbr.leatherNormal,
        uniformPbr.leatherRoughness,
        uniformPbr.tireTreadMap
      );
    }

    // Classic São Paulo metallic enamel frame (navy for Élder 1, burgundy/custom for companion)
    const framePaintMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: frameColorHex })
        : new THREE.MeshPhysicalMaterial({
            color: frameColorHex,
            roughness: 0.28,
            metalness: 0.55,
            clearcoat: 0.85,
            clearcoatRoughness: 0.14,
            envMapIntensity: 0.9,
          })
    );
    const chromeMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0xd9dfe6 })
        : new THREE.MeshStandardMaterial({
            color: 0xd9dfe6,
            roughness: 0.18,
            metalness: 0.9,
            envMapIntensity: 1.0,
          })
    );
    const rimMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0xbac2cc })
        : new THREE.MeshStandardMaterial({
            color: 0xbac2cc,
            roughness: 0.28,
            metalness: 0.82,
          })
    );
    const spokeMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0xcfd6de })
        : new THREE.MeshStandardMaterial({
            color: 0xcfd6de,
            roughness: 0.32,
            metalness: 0.85,
          })
    );
    const tireMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0x202328 })
        : new THREE.MeshStandardMaterial({
            map: uniformPbr!.tireTreadMap,
            color: 0x202328,
            roughness: 0.88,
            metalness: 0.04,
          })
    );
    const matteBlackMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0x191c22 })
        : new THREE.MeshStandardMaterial({
            color: 0x191c22,
            roughness: 0.68,
            metalness: 0.18,
          })
    );
    const leatherMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0x5c361e })
        : new THREE.MeshStandardMaterial({
            map: uniformPbr!.leatherMap,
            normalMap: uniformPbr!.leatherNormal,
            normalScale: new THREE.Vector2(0.55, 0.55),
            roughnessMap: uniformPbr!.leatherRoughness,
            roughness: 1.0,
            metalness: 0.04,
          })
    );
    const chainMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0x3b4048 })
        : new THREE.MeshStandardMaterial({
            color: 0x3b4048,
            roughness: 0.42,
            metalness: 0.72,
          })
    );
    const amberReflectorMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0xe68a1c, emissive: 0x452200 })
        : new THREE.MeshStandardMaterial({
            color: 0xe68a1c,
            emissive: 0x452200,
            roughness: 0.25,
            metalness: 0.1,
          })
    );
    const tailRedMat = trackM(
      mobileLite
        ? new THREE.MeshLambertMaterial({ color: 0xcc2020, emissive: 0x450505 })
        : new THREE.MeshStandardMaterial({
            color: 0xcc2020,
            emissive: 0x450505,
            roughness: 0.24,
            metalness: 0.1,
          })
    );
    this.headlightLensMat = trackM(
      mobileLite
        ? (new THREE.MeshLambertMaterial({
            color: 0xfef9e6,
            emissive: 0xffdf9a,
            emissiveIntensity: 0.15,
          }) as unknown as THREE.MeshStandardMaterial)
        : new THREE.MeshStandardMaterial({
            color: 0xfef9e6,
            emissive: 0xffdf9a,
            emissiveIntensity: 0.15,
            roughness: 0.15,
            metalness: 0.08,
          })
    );

    // =========================================================================
    // 1. Main Steel Frame & Rear Triangle
    // =========================================================================
    const bbPt = new THREE.Vector3(0, BIKE_BB_Y, BIKE_BB_Z);
    const seatTopPt = new THREE.Vector3(0, 0.71, -0.27);
    const seatMidPt = new THREE.Vector3(0, 0.67, -0.255);
    const headBotPt = new THREE.Vector3(0, 0.665, 0.385);
    const headTopPt = new THREE.Vector3(0, 0.825, 0.34);

    this.leanGroup.add(createTubeSegment(bbPt, seatTopPt, 0.017, 12, framePaintMat, trackG));
    this.leanGroup.add(createTubeSegment(bbPt, headBotPt, 0.019, 12, framePaintMat, trackG));
    this.leanGroup.add(createTubeSegment(seatMidPt, headTopPt, 0.016, 12, framePaintMat, trackG));

    // Head tube
    const headTube = createTubeSegment(
      new THREE.Vector3(0, 0.65, 0.39),
      new THREE.Vector3(0, 0.84, 0.335),
      0.022,
      14,
      framePaintMat,
      trackG
    );
    this.leanGroup.add(headTube);

    // Bottom bracket shell
    const bbShell = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.025, 0.025, 0.072, 14)),
      framePaintMat
    );
    bbShell.rotation.z = Math.PI / 2;
    bbShell.position.copy(bbPt);
    bbShell.castShadow = true;
    this.leanGroup.add(bbShell);

    // Rear stays (chainstays & seatstays to rear dropouts at x = ±0.062)
    for (const sideX of [-0.062, 0.062]) {
      const rearDrop = new THREE.Vector3(sideX, BIKE_WHEEL_RADIUS, BIKE_REAR_AXLE_Z);
      const bbSide = new THREE.Vector3(sideX * 0.45, BIKE_BB_Y, BIKE_BB_Z);
      const seatAttach = new THREE.Vector3(sideX * 0.25, 0.65, -0.25);
      this.leanGroup.add(createTubeSegment(bbSide, rearDrop, 0.01, 8, framePaintMat, trackG));
      this.leanGroup.add(createTubeSegment(seatAttach, rearDrop, 0.0085, 8, framePaintMat, trackG));
    }

    // Rear wheel & sprocket
    this.rearWheel = buildWheelAssembly(
      tireMat,
      rimMat,
      chromeMat,
      spokeMat,
      amberReflectorMat,
      trackG
    );
    this.rearWheel.position.set(0, BIKE_WHEEL_RADIUS, BIKE_REAR_AXLE_Z);
    this.leanGroup.add(this.rearWheel);

    const rearCog = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 16)),
      chromeMat
    );
    rearCog.rotation.z = Math.PI / 2;
    rearCog.position.set(-0.048, BIKE_WHEEL_RADIUS, BIKE_REAR_AXLE_Z);
    this.leanGroup.add(rearCog);

    // Rear fender (curved partial torus around rear tire)
    const rearFenderGeo = trackG(
      new THREE.TorusGeometry(BIKE_WHEEL_RADIUS + 0.018, 0.018, 8, 26, Math.PI * 0.85)
    );
    rearFenderGeo.rotateY(Math.PI / 2);
    const rearFender = new THREE.Mesh(rearFenderGeo, matteBlackMat);
    rearFender.position.set(0, BIKE_WHEEL_RADIUS, BIKE_REAR_AXLE_Z);
    rearFender.rotation.x = Math.PI * 0.08;
    rearFender.scale.x = 1.6;
    rearFender.castShadow = true;
    this.leanGroup.add(rearFender);

    // Rear luggage rack (bagageiro urbano) & taillight
    const rackRear = new THREE.Vector3(0, 0.75, -0.68);
    const rackFront = new THREE.Vector3(0, 0.75, -0.34);
    for (const sx of [-0.068, 0.068]) {
      this.leanGroup.add(
        createTubeSegment(
          new THREE.Vector3(sx, 0.75, rackRear.z),
          new THREE.Vector3(sx, 0.75, rackFront.z),
          0.0065,
          6,
          matteBlackMat,
          trackG
        )
      );
      this.leanGroup.add(
        createTubeSegment(
          new THREE.Vector3(sx * 0.9, BIKE_WHEEL_RADIUS + 0.015, BIKE_REAR_AXLE_Z - 0.01),
          new THREE.Vector3(sx, 0.75, -0.64),
          0.0055,
          6,
          matteBlackMat,
          trackG
        )
      );
      this.leanGroup.add(
        createTubeSegment(
          new THREE.Vector3(sx * 0.55, 0.65, -0.25),
          new THREE.Vector3(sx, 0.75, rackFront.z),
          0.0055,
          6,
          matteBlackMat,
          trackG
        )
      );
    }
    for (const rz of [-0.67, -0.56, -0.45, -0.35]) {
      this.leanGroup.add(
        createTubeSegment(
          new THREE.Vector3(-0.068, 0.75, rz),
          new THREE.Vector3(0.068, 0.75, rz),
          0.005,
          6,
          matteBlackMat,
          trackG
        )
      );
    }
    const taillight = new THREE.Mesh(
      trackG(new THREE.BoxGeometry(0.044, 0.022, 0.016)),
      tailRedMat
    );
    taillight.position.set(0, 0.742, -0.688);
    this.leanGroup.add(taillight);

    // =========================================================================
    // 2. Seatpost & Leather Saddle
    // =========================================================================
    const seatPostTop = new THREE.Vector3(0, 0.815, -0.312);
    this.leanGroup.add(createTubeSegment(seatTopPt, seatPostTop, 0.0125, 10, chromeMat, trackG));

    const seatClamp = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.021, 0.021, 0.022, 12)),
      matteBlackMat
    );
    seatClamp.position.copy(seatTopPt);
    seatClamp.rotation.x = -0.32;
    this.leanGroup.add(seatClamp);

    const saddleGroup = buildSaddleMesh(leatherMat, chromeMat, trackG);
    saddleGroup.position.set(0, 0.842, -0.322);
    this.leanGroup.add(saddleGroup);

    // Exact pelvis placement reference above saddle leather top (y = 0.855)
    this.saddleMarker = new THREE.Object3D();
    this.saddleMarker.position.set(0, 0.992, -0.332);
    this.leanGroup.add(this.saddleMarker);

    // =========================================================================
    // 3. Crankset, Chainring, Continuous Chain & Horizontal Pedals
    // =========================================================================
    this.crankPivot = new THREE.Group();
    this.crankPivot.position.set(0, BIKE_BB_Y, BIKE_BB_Z);
    this.leanGroup.add(this.crankPivot);

    // 44T Chainring on right (-X) side
    const chainring = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.095, 0.095, 0.006, 24)),
      chromeMat
    );
    chainring.rotation.z = Math.PI / 2;
    chainring.position.x = -0.048;
    chainring.castShadow = true;
    this.crankPivot.add(chainring);

    const chainringSpider = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.042, 0.042, 0.012, 12)),
      matteBlackMat
    );
    chainringSpider.rotation.z = Math.PI / 2;
    chainringSpider.position.x = -0.052;
    this.crankPivot.add(chainringSpider);

    // Continuous chain loop wrapping chainring (y=0.275, z=-0.09, r=0.092) & rear cog (y=0.345, z=-0.54, r=0.036)
    const chainCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-0.048, BIKE_BB_Y + 0.092, BIKE_BB_Z),
        new THREE.Vector3(-0.048, (BIKE_BB_Y + 0.092 + BIKE_WHEEL_RADIUS + 0.036) * 0.5, -0.31),
        new THREE.Vector3(-0.048, BIKE_WHEEL_RADIUS + 0.036, BIKE_REAR_AXLE_Z),
        new THREE.Vector3(-0.048, BIKE_WHEEL_RADIUS, BIKE_REAR_AXLE_Z - 0.038),
        new THREE.Vector3(-0.048, BIKE_WHEEL_RADIUS - 0.036, BIKE_REAR_AXLE_Z),
        new THREE.Vector3(-0.048, (BIKE_BB_Y - 0.092 + BIKE_WHEEL_RADIUS - 0.036) * 0.5, -0.31),
        new THREE.Vector3(-0.048, BIKE_BB_Y - 0.092, BIKE_BB_Z),
        new THREE.Vector3(-0.048, BIKE_BB_Y, BIKE_BB_Z + 0.094),
      ],
      true
    );
    const chainMesh = new THREE.Mesh(
      trackG(new THREE.TubeGeometry(chainCurve, 44, 0.0055, 6, true)),
      chainMat
    );
    this.leanGroup.add(chainMesh);

    // Left (+X) and Right (-X) Crank Arms + Counter-Rotating Pedals
    const buildPedal = (side: 1 | -1): { pivot: THREE.Group; ankleMarker: THREE.Object3D } => {
      const crankX = side * 0.082;
      const pedalSign = side; // Left = +1 -> crank down at angle 0? Let's make left & right 180 deg apart
      const armDir = side === 1 ? 1 : -1;

      const arm = createTubeSegment(
        new THREE.Vector3(crankX, 0, 0),
        new THREE.Vector3(crankX, -BIKE_CRANK_RADIUS * armDir, 0),
        0.011,
        8,
        chromeMat,
        trackG
      );
      this.crankPivot.add(arm);

      const pedalPivot = new THREE.Group();
      pedalPivot.position.set(side * 0.142, -BIKE_CRANK_RADIUS * armDir, 0);
      this.crankPivot.add(pedalPivot);

      const spindle = new THREE.Mesh(
        trackG(new THREE.CylinderGeometry(0.006, 0.006, 0.068, 8)),
        chromeMat
      );
      spindle.rotation.z = Math.PI / 2;
      spindle.position.x = -side * 0.03;
      pedalPivot.add(spindle);

      const body = new THREE.Mesh(
        trackG(new THREE.BoxGeometry(0.094, 0.018, 0.082)),
        matteBlackMat
      );
      body.castShadow = true;
      pedalPivot.add(body);

      const reflF = new THREE.Mesh(
        trackG(new THREE.BoxGeometry(0.056, 0.008, 0.006)),
        amberReflectorMat
      );
      reflF.position.set(0, 0, 0.042);
      pedalPivot.add(reflF);
      const reflB = reflF.clone();
      reflB.position.set(0, 0, -0.042);
      pedalPivot.add(reflB);

      // Ankle target positioned cleanly above & behind the horizontal pedal platform
      // so the ball of the missionary's dress shoe rests squarely on top of the pedal!
      const ankleMarker = new THREE.Object3D();
      ankleMarker.position.set(side * 0.002, 0.106, -0.104);
      pedalPivot.add(ankleMarker);

      void pedalSign;
      return { pivot: pedalPivot, ankleMarker };
    };

    const leftP = buildPedal(1);
    const rightP = buildPedal(-1);
    this.leftPedalPivot = leftP.pivot;
    this.rightPedalPivot = rightP.pivot;
    this.leftAnkleMarker = leftP.ankleMarker;
    this.rightAnkleMarker = rightP.ankleMarker;

    // =========================================================================
    // 4. Steerable Fork, Front Wheel & Swept-Back Urban Handlebars
    // =========================================================================
    this.steeringPivot = new THREE.Group();
    // Centered at head tube midpoint aligned to real ~16 deg head angle
    this.steeringPivot.position.set(0, 0.745, 0.362);
    const steerAxis = new THREE.Vector3(0, 0.19, -0.055).normalize();
    const steerBaseQuat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      steerAxis
    );
    this.steeringPivot.quaternion.copy(steerBaseQuat);
    this.leanGroup.add(this.steeringPivot);

    // Steering local frame (aligned along steerAxis; transform bike coords cleanly into steeringPivot)
    const bikeSub = new THREE.Group();
    bikeSub.quaternion.copy(steerBaseQuat).invert();
    bikeSub.position.set(0, -0.745, -0.362).applyQuaternion(bikeSub.quaternion);
    this.steeringPivot.add(bikeSub);

    // Fork crown & twin fork blades to front axle
    const forkCrown = new THREE.Vector3(0, 0.65, 0.392);
    for (const sx of [-0.054, 0.054]) {
      const crownSide = new THREE.Vector3(sx * 0.85, 0.64, 0.395);
      const axleSide = new THREE.Vector3(sx, BIKE_WHEEL_RADIUS, BIKE_FRONT_AXLE_Z);
      bikeSub.add(createTubeSegment(crownSide, axleSide, 0.011, 8, framePaintMat, trackG));
    }

    // Front wheel
    this.frontWheel = buildWheelAssembly(
      tireMat,
      rimMat,
      chromeMat,
      spokeMat,
      amberReflectorMat,
      trackG
    );
    this.frontWheel.position.set(0, BIKE_WHEEL_RADIUS, BIKE_FRONT_AXLE_Z);
    bikeSub.add(this.frontWheel);

    // Front fender
    const frontFenderGeo = trackG(
      new THREE.TorusGeometry(BIKE_WHEEL_RADIUS + 0.018, 0.018, 8, 22, Math.PI * 0.65)
    );
    frontFenderGeo.rotateY(Math.PI / 2);
    const frontFender = new THREE.Mesh(frontFenderGeo, matteBlackMat);
    frontFender.position.set(0, BIKE_WHEEL_RADIUS, BIKE_FRONT_AXLE_Z);
    frontFender.rotation.x = -Math.PI * 0.82;
    frontFender.scale.x = 1.6;
    frontFender.castShadow = true;
    bikeSub.add(frontFender);

    // Front headlight mounted ahead of fork crown
    const headlightBody = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.026, 0.022, 0.048, 12)),
      chromeMat
    );
    headlightBody.rotation.x = Math.PI / 2;
    headlightBody.position.set(0, 0.69, 0.445);
    bikeSub.add(headlightBody);

    const headlightLens = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.023, 0.023, 0.008, 12)),
      this.headlightLensMat
    );
    headlightLens.rotation.x = Math.PI / 2;
    headlightLens.position.set(0, 0.69, 0.469);
    bikeSub.add(headlightLens);

    // Night beam SpotLight mounted on steering sub-frame so light follows handlebars (Desktop only)
    if (!mobileLite) {
      this.headlightSpot = new THREE.SpotLight(0xffe6b0, 0, 22, Math.PI * 0.24, 0.52, 1.5);
      this.headlightSpot.castShadow = false;
      this.headlightSpot.position.set(0, 0.69, 0.49);
      const headlightTarget = new THREE.Object3D();
      headlightTarget.position.set(0, 0.14, 7.5);
      bikeSub.add(headlightTarget);
      bikeSub.add(this.headlightSpot);
      this.headlightSpot.target = headlightTarget;
      this.headlightSpot.visible = false;
      this.disposables.push(this.headlightSpot);
    }

    // Chrome quill stem rising to handlebar clamp
    const stemBase = new THREE.Vector3(0, 0.835, 0.335);
    const stemElbow = new THREE.Vector3(0, 1.035, 0.285);
    const stemClamp = new THREE.Vector3(0, 1.045, 0.335);
    bikeSub.add(createTubeSegment(stemBase, stemElbow, 0.012, 10, chromeMat, trackG));
    bikeSub.add(createTubeSegment(stemElbow, stemClamp, 0.012, 10, chromeMat, trackG));

    // Swept-back urban cruiser/commuter handlebars:
    // Grips at x = ±0.25, y = 1.068, z = +0.195 (comfortable ~88% arm reach with bent elbows)
    const hbCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.272, 1.066, 0.185),
      new THREE.Vector3(0.236, 1.068, 0.232),
      new THREE.Vector3(0.14, 1.055, 0.322),
      new THREE.Vector3(0, 1.045, 0.335),
      new THREE.Vector3(-0.14, 1.055, 0.322),
      new THREE.Vector3(-0.236, 1.068, 0.232),
      new THREE.Vector3(-0.272, 1.066, 0.185),
    ]);
    const hbMesh = new THREE.Mesh(
      trackG(new THREE.TubeGeometry(hbCurve, 36, 0.011, 10, false)),
      chromeMat
    );
    hbMesh.castShadow = true;
    bikeSub.add(hbMesh);

    // Ribbed black rubber handlebar grips + brake levers + brass bell
    const buildGrip = (side: 1 | -1): THREE.Object3D => {
      const pOuter = new THREE.Vector3(side * 0.272, 1.066, 0.185);
      const pInner = new THREE.Vector3(side * 0.218, 1.068, 0.246);
      const gripMesh = createTubeSegment(pOuter, pInner, 0.0155, 12, matteBlackMat, trackG);
      bikeSub.add(gripMesh);

      // Brake lever forward of grip
      const lever = new THREE.Mesh(
        trackG(new THREE.BoxGeometry(0.012, 0.01, 0.078)),
        chromeMat
      );
      lever.position.set(side * 0.205, 1.05, 0.285);
      lever.rotation.y = side * 0.42;
      bikeSub.add(lever);

      // Exact hand bone target centered slightly above & back of grip bar
      const gripMarker = new THREE.Object3D();
      gripMarker.position.set(side * 0.248, 1.084, 0.202);
      // Orient marker axes so:
      // +X = side-dependent grip axis (LeftHand -X = thumb inward; RightHand +X = thumb inward)
      // +Z = palm normal pointing down-and-forward into the grip bar
      // +Y = fingers wrapping over the front of the grip bar
      const barInward = new THREE.Vector3().subVectors(pInner, pOuter).normalize();
      const palmDown = new THREE.Vector3(0, -0.86, 0.51).normalize();
      const xAxis = side === 1 ? barInward.clone().negate() : barInward.clone();
      const yAxis = new THREE.Vector3().crossVectors(palmDown, xAxis).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
      const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
      gripMarker.quaternion.setFromRotationMatrix(basis);
      bikeSub.add(gripMarker);
      return gripMarker;
    };

    this.leftGripMarker = buildGrip(1);
    this.rightGripMarker = buildGrip(-1);

    // Classic brass bicycle bell on right handlebar curve
    const bell = new THREE.Mesh(
      trackG(new THREE.SphereGeometry(0.019, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55)),
      chromeMat
    );
    bell.position.set(-0.145, 1.064, 0.326);
    bikeSub.add(bell);

    // Preserve head-tube angle when applying steer rotation around steeringPivot.Y
    this.steeringPivot.userData.baseQuat = steerBaseQuat;
    this.steeringPivot.userData.steerQuat = new THREE.Quaternion();
    this.steeringPivot.userData.yAxis = new THREE.Vector3(0, 1, 0);

    // =========================================================================
    // 5. Articulated Kickstand (folds down when parked, up when riding)
    // =========================================================================
    this.kickstandPivot = new THREE.Group();
    this.kickstandPivot.position.set(0.055, 0.26, -0.22);
    this.leanGroup.add(this.kickstandPivot);

    const standLeg = createTubeSegment(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.095, -0.255, -0.02),
      0.007,
      8,
      matteBlackMat,
      trackG
    );
    this.kickstandPivot.add(standLeg);

    // =========================================================================
    // 6. Grounded Multiplicative Contact Shadows (Frame + Front/Rear Tires)
    // =========================================================================
    const buildShadowQuad = (key: string, width: number, length: number): THREE.BufferGeometry => {
      if (resourceTracker) {
        return resourceTracker.getOrCreateGeometry(key, () => {
          const g = new THREE.PlaneGeometry(width, length);
          g.rotateX(-Math.PI / 2);
          return g;
        });
      }
      const g = new THREE.PlaneGeometry(width, length);
      g.rotateX(-Math.PI / 2);
      return trackG(g);
    };

    const frameShadowMat = getCachedContactShadowMaterial(
      resourceTracker,
      'shadow:bike-frame',
      0.38,
      0x1a202b
    );
    const wheelShadowMat = getCachedContactShadowMaterial(
      resourceTracker,
      'shadow:bike-wheel',
      0.58,
      0x161b24
    );
    if (!resourceTracker) {
      this.disposables.push(frameShadowMat, wheelShadowMat);
    }

    const frameShadowGeo = buildShadowQuad('shadow:geo:bike-frame', 0.68, 1.72);
    const wheelShadowGeo = buildShadowQuad('shadow:geo:bike-wheel', 0.24, 0.54);

    this.frameShadowMesh = new THREE.Mesh(frameShadowGeo, frameShadowMat);
    this.frameShadowMesh.position.set(0, 0.012, -0.02);
    this.root.add(this.frameShadowMesh);

    this.rearWheelShadowMesh = new THREE.Mesh(wheelShadowGeo, wheelShadowMat);
    this.rearWheelShadowMesh.position.set(0, 0.013, BIKE_REAR_AXLE_Z);
    this.root.add(this.rearWheelShadowMesh);

    this.frontWheelShadowMesh = new THREE.Mesh(wheelShadowGeo, wheelShadowMat);
    this.frontWheelShadowMesh.position.set(0, 0.013, BIKE_FRONT_AXLE_Z);
    this.root.add(this.frontWheelShadowMesh);

    void forkCrown;
  }

  public snapToGround(world: WorldColliders): void {
    const rX = this.x + Math.sin(this.yaw) * BIKE_REAR_AXLE_Z;
    const rZ = this.z + Math.cos(this.yaw) * BIKE_REAR_AXLE_Z;
    const fX = this.x + Math.sin(this.yaw) * BIKE_FRONT_AXLE_Z;
    const fZ = this.z + Math.cos(this.yaw) * BIKE_FRONT_AXLE_Z;
    const rearY = world.groundHeightAt(rX, rZ);
    const frontY = world.groundHeightAt(fX, fZ);
    this.y = (rearY + frontY) * 0.5;
    this.rearGroundDeltaY = rearY - this.y;
    this.frontGroundDeltaY = frontY - this.y;
    this.pitchAngle = -Math.atan2(frontY - rearY, BIKE_WHEELBASE);
    this.syncVisualTransforms();
  }

  public triggerBunnyHop(): boolean {
    if (!this.isRiding || !this.isGrounded || this.hopCooldown > 0) {
      return false;
    }
    this.vy = 4.35;
    this.isGrounded = false;
    this.hopCooldown = 0.60;
    this.airPitch = -0.15;
    return true;
  }

  public update(dt: number, input: BicycleInput, world: WorldColliders, isOccupied: boolean): void {
    this.isRiding = isOccupied;
    this.hopCooldown = Math.max(0, this.hopCooldown - dt);

    if (isOccupied) {
      // Sample terrain surface: grass/soil (5, 7) has noticeably higher rolling resistance than asphalt/sidewalk
      let isOffroad = false;
      const grid = world.spatialGrid;
      if (grid?.surfaceGrid) {
        const gx = Math.max(0, Math.min(grid.cols - 1, Math.floor((this.x - grid.minX) / grid.cellSize)));
        const gz = Math.max(0, Math.min(grid.rows - 1, Math.floor((this.z - grid.minZ) / grid.cellSize)));
        const surf = grid.surfaceGrid[gz * grid.cols + gx];
        isOffroad = surf === 5 || surf === 7;
      }

      const absSpeed = Math.abs(this.speed);
      const surfaceTopScale = isOffroad ? 0.76 : 1.0;
      const maxSpeed = (input.sprint ? 12.6 : 8.4) * surfaceTopScale;
      this.isPedaling = input.throttle > 0.1 && !input.brake;
      this.isBraking = input.brake || (this.speed > 0.4 && input.throttle < -0.1);

      // Initial startup torque inertia: launching from zero speed takes real pedal effort before building cadence
      const startupFactor = THREE.MathUtils.lerp(0.56, 1.0, THREE.MathUtils.clamp(absSpeed / 2.8, 0, 1));
      const surfaceAccelScale = isOffroad ? 0.78 : 1.0;

      if (input.brake) {
        // Progressive smooth braking (firm deceleration at speed, gentle roll-to-stop without locking abruptly)
        const brakeDecel = isOffroad ? 8.8 : 7.4;
        if (absSpeed > 1.65) {
          const sign = Math.sign(this.speed);
          this.speed -= sign * brakeDecel * dt;
          if (Math.sign(this.speed) !== sign) this.speed = 0;
        } else {
          this.speed = THREE.MathUtils.damp(this.speed, 0, isOffroad ? 5.2 : 4.2, dt);
          if (Math.abs(this.speed) < 0.03) this.speed = 0;
        }
      } else if (input.throttle > 0.1) {
        const baseAccel = input.sprint ? 2.45 : 2.05;
        const accelLambda = baseAccel * startupFactor * surfaceAccelScale;
        this.speed = THREE.MathUtils.damp(this.speed, maxSpeed, accelLambda, dt);
      } else if (input.throttle < -0.1) {
        if (this.speed > 0.25) {
          const brakeDecel = isOffroad ? 9.0 : 7.8;
          this.speed = Math.max(0, this.speed - brakeDecel * dt);
        } else {
          this.speed = THREE.MathUtils.damp(this.speed, -1.9 * surfaceTopScale, 2.8, dt);
        }
      } else {
        // Real coasting momentum: glides smoothly on asphalt/sidewalk, rolls down faster on grass
        const coastLambda = isOffroad ? 1.45 : 0.36;
        this.speed = THREE.MathUtils.damp(this.speed, 0, coastLambda, dt);
        if (Math.abs(this.speed) < 0.03) this.speed = 0;
      }

      const targetBrakeDive = this.isBraking && absSpeed > 0.5 ? -0.028 * Math.min(1, absSpeed / 6.0) : 0;
      this.brakeDive = THREE.MathUtils.damp(this.brakeDive, targetBrakeDive, 10.0, dt);

      // Responsive steering (tighter at walking speed, smooth carving at sprint speed)
      const speedFactor = THREE.MathUtils.clamp(absSpeed / 12.0, 0, 1);
      const maxSteer = THREE.MathUtils.lerp(0.50, 0.22, speedFactor);
      const targetSteer = input.steer * maxSteer;
      this.steerAngle = THREE.MathUtils.damp(this.steerAngle, targetSteer, 9.0, dt);

      // Bicycle kinematics: turn rate = (speed / wheelbase) * tan(steerAngle)
      if (absSpeed > 0.06) {
        const omega = (this.speed / BIKE_WHEELBASE) * Math.tan(this.steerAngle);
        this.yaw += omega * dt;
        // Negative Z rotation leans top of bike LEFT (+X) when turning LEFT (omega > 0)
        const targetLean = THREE.MathUtils.clamp(-omega * absSpeed * 0.046, -0.34, 0.34);
        this.leanAngle = THREE.MathUtils.damp(this.leanAngle, targetLean, 6.8, dt);
      } else {
        this.leanAngle = THREE.MathUtils.damp(this.leanAngle, 0, 7.5, dt);
      }

      this.kickstandBlend = THREE.MathUtils.damp(this.kickstandBlend, 0, 14, dt);
    } else {
      // Parked bike coasts gently to stop and deploys kickstand
      this.isPedaling = false;
      this.isBraking = false;
      this.brakeDive = THREE.MathUtils.damp(this.brakeDive, 0, 8, dt);
      this.speed = THREE.MathUtils.damp(this.speed, 0, 4.5, dt);
      if (Math.abs(this.speed) < 0.03) this.speed = 0;
      this.steerAngle = THREE.MathUtils.damp(this.steerAngle, 0.18, 5, dt);
      this.kickstandBlend = THREE.MathUtils.damp(this.kickstandBlend, 1, 10, dt);
      this.leanAngle = THREE.MathUtils.damp(this.leanAngle, -0.075 * this.kickstandBlend, 6, dt);
    }

    // Horizontal motion + step-up-aware multi-point collision resolution with smooth wall sliding
    if (Math.abs(this.speed) > 0.001) {
      const fwdX = Math.sin(this.yaw);
      const fwdZ = Math.cos(this.yaw);
      const nextX = this.x + fwdX * this.speed * dt;
      const nextZ = this.z + fwdZ * this.speed * dt;

      const cRes = resolveHorizontalCollisions(
        nextX,
        nextZ,
        BIKE_COLLISION_RADIUS,
        world,
        this.collisionScratch,
        this.y
      );
      let rx = cRes.x;
      let rz = cRes.z;

      const frontTipX = rx + fwdX * 0.42;
      const frontTipZ = rz + fwdZ * 0.42;
      const fRes = resolveHorizontalCollisions(
        frontTipX,
        frontTipZ,
        0.26,
        world,
        this.collisionScratch,
        this.y
      );
      rx += fRes.x - frontTipX;
      rz += fRes.z - frontTipZ;

      const rearTipX = rx - fwdX * 0.42;
      const rearTipZ = rz - fwdZ * 0.42;
      const bRes = resolveHorizontalCollisions(
        rearTipX,
        rearTipZ,
        0.26,
        world,
        this.collisionScratch,
        this.y
      );
      rx += bRes.x - rearTipX;
      rz += bRes.z - rearTipZ;

      const dxMoved = rx - this.x;
      const dzMoved = rz - this.z;
      const movedDist = Math.hypot(dxMoved, dzMoved);
      const expectedDist = Math.abs(this.speed * dt);
      if (expectedDist > 0.002 && movedDist < expectedDist * 0.88) {
        if (movedDist > 0.001 && this.speed > 0.4) {
          // Gently deflect bicycle heading along wall slide tangent instead of dead-stopping
          const slideYaw = Math.atan2(dxMoved, dzMoved);
          this.yaw = dampAngle(this.yaw, slideYaw, 9.0, dt);
        }
        if (movedDist < expectedDist * 0.35) {
          this.speed *= 0.78;
        } else {
          this.speed *= 0.96;
        }
      }

      this.x = rx;
      this.z = rz;
    }

    // Terrain step-up elevation, Bunny Hop gravity, & front-rear pitch slope tracking
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const rearY = sampleSteppableGroundY(
      this.x + fwdX * BIKE_REAR_AXLE_Z,
      this.z + fwdZ * BIKE_REAR_AXLE_Z,
      this.y,
      world
    );
    const frontY = sampleSteppableGroundY(
      this.x + fwdX * BIKE_FRONT_AXLE_Z,
      this.z + fwdZ * BIKE_FRONT_AXLE_Z,
      this.y,
      world
    );
    const targetY = (rearY + frontY) * 0.5;

    if (this.y > targetY + 0.03 || this.vy > 0.01) {
      this.isGrounded = false;
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= targetY) {
        this.y = targetY;
        this.vy = 0;
        this.isGrounded = true;
      }
    } else {
      this.isGrounded = true;
      this.vy = 0;
      this.y = THREE.MathUtils.lerp(this.y, targetY, Math.min(1, 18 * dt));
    }

    const airHeight = Math.max(0, this.y - targetY);
    this.rearGroundDeltaY = THREE.MathUtils.clamp(rearY - this.y, -0.85, 0.25);
    this.frontGroundDeltaY = THREE.MathUtils.clamp(frontY - this.y, -0.85, 0.25);

    const shadowScale = Math.max(0.45, 1 - airHeight * 0.45);
    this.frameShadowMesh.scale.setScalar(shadowScale);
    this.rearWheelShadowMesh.scale.setScalar(shadowScale);
    this.frontWheelShadowMesh.scale.setScalar(shadowScale);

    const targetAirPitch = this.isGrounded
      ? 0
      : -0.16 * THREE.MathUtils.clamp(this.vy / 4.35, -0.45, 1.0);
    this.airPitch = THREE.MathUtils.damp(this.airPitch, targetAirPitch, 14, dt);

    const targetPitch = -Math.atan2(frontY - rearY, BIKE_WHEELBASE) + this.brakeDive + this.airPitch;
    this.pitchAngle = THREE.MathUtils.damp(this.pitchAngle, targetPitch, 14, dt);

    // Synchronized wheel spin & crankset pedaling
    this.wheelAngle += (this.speed * dt) / BIKE_WHEEL_RADIUS;
    if (this.isPedaling && this.speed > 0.15) {
      this.crankAngle += (this.speed * dt) / 0.48;
    } else if (isOccupied && Math.abs(this.speed) <= 0.15) {
      // Ready-to-launch pedal stance (right foot slightly forward/up)
      this.crankAngle = dampAngle(this.crankAngle, 0.42, 4, dt);
    }

    this.syncVisualTransforms();
  }

  public syncVisualTransforms(): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.y = this.yaw;
    this.leanGroup.rotation.z = this.leanAngle;
    this.leanGroup.rotation.x = this.pitchAngle;

    this.frontWheel.rotation.x = this.wheelAngle;
    this.rearWheel.rotation.x = this.wheelAngle;

    this.crankPivot.rotation.x = this.crankAngle;
    this.leftPedalPivot.rotation.x = -this.crankAngle;
    this.rightPedalPivot.rotation.x = -this.crankAngle;

    const baseQuat = this.steeringPivot.userData.baseQuat as THREE.Quaternion;
    const steerQuat = this.steeringPivot.userData.steerQuat as THREE.Quaternion;
    const yAxis = this.steeringPivot.userData.yAxis as THREE.Vector3;
    steerQuat.setFromAxisAngle(yAxis, this.steerAngle);
    this.steeringPivot.quaternion.copy(baseQuat).multiply(steerQuat);

    // Kickstand folds backward/inward cleanly when riding
    this.kickstandPivot.rotation.x = -1.18 * (1 - this.kickstandBlend);
    this.kickstandPivot.rotation.z = -0.35 * (1 - this.kickstandBlend);

    // Project front & rear tire shadows onto actual curb/ground elevation
    this.rearWheelShadowMesh.position.y = this.rearGroundDeltaY + 0.013;
    this.frontWheelShadowMesh.position.y = this.frontGroundDeltaY + 0.013;
    this.frontWheelShadowMesh.rotation.y = this.steerAngle * 0.65;
    this.frameShadowMesh.position.x = -this.leanAngle * 0.24;

    this.root.updateMatrixWorld(true);
  }

  public fillCyclingTargets(out: CyclingTargetsWorld): void {
    this.root.updateMatrixWorld(true);
    this.saddleMarker.getWorldPosition(out.saddlePos);
    this.leftAnkleMarker.getWorldPosition(out.leftAnklePos);
    this.rightAnkleMarker.getWorldPosition(out.rightAnklePos);
    this.leftGripMarker.getWorldPosition(out.leftGripPos);
    this.rightGripMarker.getWorldPosition(out.rightGripPos);
    this.leftGripMarker.getWorldQuaternion(out.leftGripQuat);
    this.rightGripMarker.getWorldQuaternion(out.rightGripQuat);
    out.crankAngle = this.crankAngle;
    out.steerAngle = this.steerAngle;
    out.leanAngle = this.leanAngle;
    out.speed = this.speed;
    out.isPedaling = this.isPedaling;
    out.isSprinting = this.speed > 9.4;
    out.isBraking = this.isBraking;
  }

  public findSafeDismountPoint(world: WorldColliders): { x: number; z: number; yaw: number } {
    const leftX = -Math.cos(this.yaw);
    const leftZ = Math.sin(this.yaw);
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);

    const offsets: Array<[number, number]> = [
      [leftX * 0.92, leftZ * 0.92],
      [-leftX * 0.92, -leftZ * 0.92],
      [leftX * 0.85 - fwdX * 0.65, leftZ * 0.85 - fwdZ * 0.65],
      [-leftX * 0.85 - fwdX * 0.65, -leftZ * 0.85 - fwdZ * 0.65],
      [-fwdX * 1.15, -fwdZ * 1.15],
      [fwdX * 1.15, fwdZ * 1.15],
    ];

    for (const [ox, oz] of offsets) {
      const cx = this.x + ox;
      const cz = this.z + oz;
      if (!isPointBlocked(cx, cz, 0.42, world)) {
        return { x: cx, z: cz, yaw: this.yaw };
      }
    }
    return { x: this.x + leftX * 0.9, z: this.z + leftZ * 0.9, yaw: this.yaw };
  }

  public setHeadlightIntensity(nightFactor: number): void {
    const activeGlow = this.isRiding ? Math.max(nightFactor, 0.05) : nightFactor * 0.35;
    this.headlightLensMat.emissiveIntensity = 0.12 + activeGlow * 1.9;
    const beamOn = this.isRiding && nightFactor > 0.18;
    if (this.headlightSpot) {
      this.headlightSpot.visible = beamOn;
      this.headlightSpot.intensity = beamOn ? Math.min(1, (nightFactor - 0.18) / 0.55) * 6.5 : 0;
    }
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.disposables = [];
  }
}
