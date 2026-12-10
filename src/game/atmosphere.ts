import * as THREE from 'three';
import type { ResourceTracker } from './core/ResourceTracker';

/**
 * Canonical 25° warm low-angle Golden Hour sun direction (~25° elevation, cinematic RDR2 side-angle azimuth).
 * Shared strictly between DirectionalLight, atmospheric sky shader, and outdoor IBL baking.
 */
export const SUN_DIRECTION = new THREE.Vector3(0.694, 0.4226, 0.582).normalize();
export const HORIZON_FOG_HEX = 0xd9c6ad;
export const SKY_ZENITH_HEX = 0x22518c;
export const SKY_MID_HEX = 0x6791be;
export const SKY_HORIZON_HEX = 0xe3cab0;

export type EnvironmentPresetKey = 'morning' | 'noon' | 'golden' | 'night';

export interface AtmosphericSkyHandle {
  mesh: THREE.Mesh;
  update: (elapsedTime: number, anchorX: number, anchorZ: number, anchorY?: number) => void;
  setTimeLighting: (
    sunDir: THREE.Vector3,
    zenithHex: number,
    midHex: number,
    horizonHex: number,
    fogHex: number,
    sunColorHex: number,
    nightFactor: number
  ) => void;
  dispose: () => void;
}

/**
 * Creates a procedural full-day atmospheric sky dome featuring:
 * - Dynamic zenith-to-horizon gradient aligned with scene.fog color from morning through night
 * - Soft solar disc, Mie forward-scattering corona, and warm twilight horizon glow
 * - Procedural twinkling starfield and soft moonlight disc/corona at dusk and night
 * - Layered perspective-projected FBM cumulus/cirrus clouds with dynamic sun/moon rim shading
 */
export function createAtmosphericSky(
  sunDir: THREE.Vector3 = SUN_DIRECTION
): AtmosphericSkyHandle {
  const skyGeo = new THREE.SphereGeometry(840, 40, 24);
  const normalizedSun = sunDir.clone().normalize();
  const normalizedMoon = new THREE.Vector3(-0.55, 0.56, -0.62).normalize();

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: normalizedSun },
      uMoonDir: { value: normalizedMoon },
      uZenithColor: { value: new THREE.Color(SKY_ZENITH_HEX) },
      uMidColor: { value: new THREE.Color(SKY_MID_HEX) },
      uHorizonColor: { value: new THREE.Color(SKY_HORIZON_HEX) },
      uFogColor: { value: new THREE.Color(HORIZON_FOG_HEX) },
      uSunColor: { value: new THREE.Color(0xffdfa3) },
      uNightFactor: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalDir;
      void main() {
        vLocalDir = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uMoonDir;
      uniform vec3 uZenithColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uFogColor;
      uniform vec3 uSunColor;
      uniform float uNightFactor;

      varying vec3 vLocalDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbmClouds(vec2 p) {
        float sum = 0.0;
        float amp = 0.52;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          sum += amp * valueNoise(p);
          p = rot * p * 2.04 + vec2(11.3, 5.7);
          amp *= 0.48;
        }
        return sum;
      }

      void main() {
        vec3 dir = normalize(vLocalDir);
        float elev = max(dir.y, 0.0);

        // Rayleigh optical air-mass sky gradient (deep cobalt zenith -> humid warm horizon)
        float airMass = 1.0 - pow(1.0 - elev, 2.2);
        vec3 sky = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.24, elev));
        sky = mix(sky, uZenithColor, smoothstep(0.16, 0.86, airMass));

        // Warm Mie forward-scattering toward low sun azimuth near horizon (fades gently at night)
        float sunVis = smoothstep(-0.08, 0.14, uSunDir.y) * (1.0 - uNightFactor * 0.88);
        float sunDot = max(dot(dir, uSunDir), 0.0);
        float horizonWarmth = pow(1.0 - elev, 3.1) * (0.35 + 0.65 * pow(sunDot, 1.55));
        sky = mix(sky, uSunColor * vec3(1.04, 0.80, 0.56), horizonWarmth * 0.56 * sunVis);

        // Solar halo, Henyey-Greenstein-like Mie corona, and crisp sun disc
        float mieGlow = (pow(sunDot, 4.5) * 0.20 + pow(sunDot, 28.0) * 0.36) * sunVis;
        float sunDisc = smoothstep(0.9990, 0.99975, dot(dir, uSunDir)) * sunVis;
        sky += uSunColor * (mieGlow + sunDisc * 1.55);

        // Evening stars and soft moonlight when nightFactor rises
        if (uNightFactor > 0.10 && dir.y > 0.04) {
          vec2 starGrid = vec2(atan(dir.z, dir.x) * 48.0, asin(clamp(dir.y, -1.0, 1.0)) * 96.0);
          vec2 cell = floor(starGrid);
          vec2 local = fract(starGrid) - 0.5;
          float rnd = hash21(cell);
          if (rnd > 0.968) {
            float starDist = length(local);
            float twinkle = 0.72 + 0.28 * sin(uTime * 1.9 + rnd * 94.0);
            float starMask = smoothstep(0.24, 0.02, starDist) * twinkle * smoothstep(0.05, 0.30, dir.y);
            sky += vec3(0.86, 0.92, 1.0) * starMask * uNightFactor * 0.92;
          }

          float moonDot = max(dot(dir, uMoonDir), 0.0);
          float moonHalo = pow(moonDot, 14.0) * 0.14 + pow(moonDot, 64.0) * 0.28;
          float moonDisc = smoothstep(0.9991, 0.99965, dot(dir, uMoonDir));
          sky += vec3(0.78, 0.86, 1.0) * (moonHalo + moonDisc * 1.15) * smoothstep(0.18, 0.72, uNightFactor);
        }

        // Perspective-projected volumetric FBM clouds with silver lining & high cirrus wisps
        if (dir.y > 0.012) {
          float planeDist = 1.0 / (dir.y + 0.13);
          vec2 cloudUv = dir.xz * planeDist * 0.60;
          vec2 drift = vec2(uTime * 0.0042, uTime * 0.0020);

          float cBase = fbmClouds(cloudUv * 1.12 + drift);
          float cDetail = fbmClouds(cloudUv * 2.75 - drift * 1.35 + vec2(4.2, -7.1));
          float density = cBase * 0.76 + cDetail * 0.30;

          // High-altitude wispy cirrus layer
          float cirrus = fbmClouds(cloudUv * 2.15 * vec2(1.4, 0.7) + drift * 1.8 + vec2(17.3, 9.1));
          float cirrusMask = smoothstep(0.58, 0.84, cirrus) * smoothstep(0.06, 0.32, dir.y) * 0.28;

          float cloudMask = smoothstep(0.49, 0.75, density);
          float horizonFade = smoothstep(0.015, 0.22, dir.y);
          cloudMask = clamp(cloudMask + cirrusMask, 0.0, 1.0) * horizonFade * mix(0.84, 0.44, uNightFactor);

          float litShift = fbmClouds((cloudUv + uSunDir.xz * 0.048) * 1.12 + drift);
          float selfShade = clamp((density - litShift) * 3.1 + 0.56, 0.0, 1.0);

          // Silver lining: bright Mie forward-scattered rim on thin cloud edges facing the sun
          float edgeThinness = 1.0 - smoothstep(0.50, 0.72, density);
          float silverLining = pow(sunDot, 5.5) * edgeThinness * sunVis * 0.85;

          vec3 dayShadow = mix(vec3(0.54, 0.63, 0.78), uHorizonColor, 0.36);
          vec3 nightShadow = vec3(0.07, 0.10, 0.17);
          vec3 cloudShadowCol = mix(dayShadow, nightShadow, uNightFactor);

          vec3 dayLit = mix(vec3(0.96, 0.91, 0.84), uSunColor, 0.32 + pow(sunDot, 3.5) * 0.36);
          vec3 nightLit = vec3(0.18, 0.24, 0.36);
          vec3 cloudLitCol = mix(dayLit, nightLit, uNightFactor);

          vec3 cloudCol = mix(cloudShadowCol, cloudLitCol, selfShade) + uSunColor * silverLining;
          sky = mix(sky, cloudCol, cloudMask);
        }

        // Seamless bottom blend into scene.fog color around and below horizon
        float fogBand = 1.0 - smoothstep(-0.02, 0.11, dir.y);
        sky = mix(sky, uFogColor, fogBand);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.name = 'atmospheric-sky-dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  return {
    mesh,
    update: (elapsedTime: number, anchorX: number, anchorZ: number, anchorY = 0) => {
      skyMat.uniforms.uTime.value = elapsedTime;
      mesh.position.set(anchorX, anchorY, anchorZ);
    },
    setTimeLighting: (
      nextSunDir: THREE.Vector3,
      zenithHex: number,
      midHex: number,
      horizonHex: number,
      fogHex: number,
      sunColorHex: number,
      nightFactor: number
    ) => {
      (skyMat.uniforms.uSunDir.value as THREE.Vector3).copy(nextSunDir).normalize();
      (skyMat.uniforms.uZenithColor.value as THREE.Color).setHex(zenithHex);
      (skyMat.uniforms.uMidColor.value as THREE.Color).setHex(midHex);
      (skyMat.uniforms.uHorizonColor.value as THREE.Color).setHex(horizonHex);
      (skyMat.uniforms.uFogColor.value as THREE.Color).setHex(fogHex);
      (skyMat.uniforms.uSunColor.value as THREE.Color).setHex(sunColorHex);
      skyMat.uniforms.uNightFactor.value = nightFactor;
    },
    dispose: () => {
      skyGeo.dispose();
      skyMat.dispose();
    },
  };
}

export interface OutdoorEnvironmentHandle {
  texture: THREE.Texture;
  renderTarget: THREE.WebGLRenderTarget;
  dispose: () => void;
}

export type DayEnvironmentSet = Record<EnvironmentPresetKey, OutdoorEnvironmentHandle>;

function bakeEnvironmentPreset(
  pmrem: THREE.PMREMGenerator,
  sunDir: THREE.Vector3,
  zenithHex: number,
  midHex: number,
  horizonHex: number,
  groundEarthHex: number,
  groundFoliageHex: number,
  sunHex: number,
  sunStrength: number
): OutdoorEnvironmentHandle {
  const envScene = new THREE.Scene();
  const normalizedSun = sunDir.clone().normalize();

  const domeGeo = new THREE.SphereGeometry(20, 24, 16);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uSunDir: { value: normalizedSun },
      uZenith: { value: new THREE.Color(zenithHex) },
      uSkyMid: { value: new THREE.Color(midHex) },
      uHorizon: { value: new THREE.Color(horizonHex) },
      uGroundEarth: { value: new THREE.Color(groundEarthHex) },
      uGroundFoliage: { value: new THREE.Color(groundFoliageHex) },
      uSun: { value: new THREE.Color(sunHex) },
      uSunStrength: { value: sunStrength },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uHorizon;
      uniform vec3 uGroundEarth;
      uniform vec3 uGroundFoliage;
      uniform vec3 uSun;
      uniform float uSunStrength;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col;
        float sunDot = max(dot(d, uSunDir), 0.0);
        if (d.y >= 0.0) {
          // Rayleigh sky dome with optical air-mass falloff
          float airMass = 1.0 - pow(1.0 - d.y, 2.2);
          vec3 skyBase = mix(uHorizon, uSkyMid, smoothstep(0.0, 0.24, d.y));
          col = mix(skyBase, uZenith, smoothstep(0.18, 0.86, airMass));
          // Subtle warm cloud-bounce band for realistic metallic/clearcoat reflections
          float cloudBand = smoothstep(0.06, 0.38, d.y) * (1.0 - smoothstep(0.38, 0.78, d.y));
          col = mix(col, mix(uHorizon, vec3(0.96, 0.90, 0.82), 0.36), cloudBand * 0.20);
        } else {
          // Earthy brown/olive ground bounce for natural under-car & trouser reflections
          float patchMix = 0.5 + 0.5 * sin(d.x * 3.1 + d.z * 2.4);
          vec3 groundBounce = mix(uGroundEarth, uGroundFoliage, patchMix * 0.44);
          col = mix(uHorizon * 0.62, groundBounce, smoothstep(0.0, 0.36, -d.y));
        }

        // Calibrated Mie forward-scatter & controlled solar lobe (prevents white clipping in IBL)
        float horizonGlow = pow(1.0 - abs(d.y), 3.1) * (0.3 + 0.7 * pow(sunDot, 1.8));
        col = mix(col, uSun, horizonGlow * 0.36 * uSunStrength);

        float wideScatter = pow(sunDot, 5.5) * 0.38 * uSunStrength;
        float sharpSun = pow(sunDot, 46.0) * 2.35 * uSunStrength;
        col += uSun * (wideScatter + sharpSun);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const dome = new THREE.Mesh(domeGeo, domeMat);
  envScene.add(dome);
  const envRT = pmrem.fromScene(envScene, 0.032);

  domeGeo.dispose();
  domeMat.dispose();

  return {
    texture: envRT.texture,
    renderTarget: envRT,
    dispose: () => {
      envRT.dispose();
    },
  };
}

/**
 * Generates a realistic outdoor Image-Based Lighting (IBL) environment map via PMREMGenerator
 * (< 15ms on startup) matching Golden Hour Brazilian sky, warm Mie solar lobe, high-altitude
 * cloud bounce, and natural earthy asphalt/foliage ground bounce.
 */
export function buildOutdoorEnvironmentTexture(
  renderer: THREE.WebGLRenderer,
  sunDir: THREE.Vector3 = SUN_DIRECTION
): OutdoorEnvironmentHandle {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const out = bakeEnvironmentPreset(
    pmrem,
    sunDir,
    0x366cb3,
    0x7ba4cf,
    0xd9dee3,
    0x63594a,
    0x4b5c42,
    0xffe2a8,
    1.0
  );
  pmrem.dispose();
  return out;
}

/**
 * Pre-bakes 4 lightweight PMREM cubemaps once on startup (morning, noon, golden, night)
 * so continuous time-of-day transitions remain zero-cost per frame.
 */
export function buildDayCycleEnvironmentSet(
  renderer: THREE.WebGLRenderer,
  tracker: ResourceTracker,
  isMobile = false
): DayEnvironmentSet {
  const pmrem = new THREE.PMREMGenerator(renderer);

  const golden = bakeEnvironmentPreset(
    pmrem,
    SUN_DIRECTION,
    0x2b5f9e,
    0x789fc8,
    0xe5ccb0,
    0x584636,
    0x435638,
    0xfff0d8,
    1.0
  );
  const night = bakeEnvironmentPreset(
    pmrem,
    new THREE.Vector3(-0.55, 0.56, -0.62),
    0x0b1528,
    0x162644,
    0x283a58,
    0x1a1e28,
    0x14201c,
    0x88a8dc,
    0.34
  );

  const morning = isMobile
    ? golden
    : bakeEnvironmentPreset(
        pmrem,
        new THREE.Vector3(-0.60, 0.47, 0.65),
        0x2962ad,
        0x78addf,
        0xe4d5be,
        0x5d4c3b,
        0x485d3c,
        0xfff0d8,
        0.92
      );
  const noon = isMobile
    ? golden
    : bakeEnvironmentPreset(
        pmrem,
        new THREE.Vector3(0.32, 0.72, 0.61),
        0x2058a4,
        0x6b9fd6,
        0xdce2ea,
        0x5c4b3a,
        0x475c3b,
        0xfff4e2,
        0.96
      );

  pmrem.dispose();

  tracker.trackRenderTarget(golden.renderTarget);
  tracker.trackRenderTarget(night.renderTarget);
  if (!isMobile) {
    tracker.trackRenderTarget(morning.renderTarget);
    tracker.trackRenderTarget(noon.renderTarget);
  }

  return { morning, noon, golden, night };
}

export interface DustMotesHandle {
  points: THREE.Points;
  update: (
    elapsedTime: number,
    anchorX: number,
    anchorY: number,
    anchorZ: number,
    sunDir: THREE.Vector3,
    sunColorHex: number,
    nightFactor: number
  ) => void;
  dispose: () => void;
}

/**
 * Lightweight GPU-animated atmospheric dust & pollen motes drifting around the camera,
 * catching warm backlit Golden Hour sunbeams without per-frame CPU buffer uploads.
 */
export function createDustMotesSystem(
  count: number,
  tracker?: ResourceTracker
): DustMotesHandle | null {
  if (count <= 0) return null;

  const boxWidth = 28;
  const boxHeight = 9;
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 3);

  let s = 49157;
  const rng = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rng() - 0.5) * boxWidth;
    positions[i * 3 + 1] = rng() * boxHeight;
    positions[i * 3 + 2] = (rng() - 0.5) * boxWidth;

    seeds[i * 3] = rng() * Math.PI * 2;
    seeds[i * 3 + 1] = 0.55 + rng() * 0.9;
    seeds[i * 3 + 2] = 0.7 + rng() * 0.85;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, boxHeight * 0.5, 0), boxWidth);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uAnchor: { value: new THREE.Vector3() },
      uSunDir: { value: SUN_DIRECTION.clone() },
      uSunColor: { value: new THREE.Color(0xffe4bd) },
      uOpacity: { value: 0.38 },
      uBoxSize: { value: new THREE.Vector2(boxWidth, boxHeight) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform vec3 uAnchor;
      uniform vec2 uBoxSize;
      varying float vAlpha;
      varying vec3 vWorldPos;

      void main() {
        vec3 p = position;
        float t = uTime * aSeed.y;
        p.x += sin(t * 0.45 + aSeed.x) * 1.4 + uTime * 0.22;
        p.y += sin(t * 0.62 + aSeed.x * 1.7) * 0.45 + uTime * 0.06;
        p.z += cos(t * 0.41 + aSeed.x * 1.3) * 1.4 + uTime * 0.14;

        // Wrap relative to camera anchor so motes stay seamlessly around the player
        vec3 rel = p - uAnchor;
        rel.x = mod(rel.x + uBoxSize.x * 0.5, uBoxSize.x) - uBoxSize.x * 0.5;
        rel.z = mod(rel.z + uBoxSize.x * 0.5, uBoxSize.x) - uBoxSize.x * 0.5;
        rel.y = mod(rel.y, uBoxSize.y);

        vec3 worldPos = vec3(uAnchor.x + rel.x, max(0.25, uAnchor.y - 1.2 + rel.y), uAnchor.z + rel.z);
        vWorldPos = worldPos;

        float edgeFade = 1.0 - smoothstep(uBoxSize.x * 0.28, uBoxSize.x * 0.49, length(rel.xz));
        float heightFade = smoothstep(0.0, 1.0, rel.y) * (1.0 - smoothstep(uBoxSize.y * 0.65, uBoxSize.y, rel.y));
        float shimmer = 0.55 + 0.45 * sin(uTime * 1.6 + aSeed.x * 3.1);
        vAlpha = edgeFade * heightFade * shimmer;

        vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = clamp((16.0 * aSeed.z) / max(1.0, -mvPos.z), 1.4, 4.2);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uOpacity;
      varying float vAlpha;
      varying vec3 vWorldPos;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        float soft = smoothstep(0.25, 0.02, r2);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float forwardScatter = 0.45 + 0.75 * pow(max(dot(viewDir, uSunDir), 0.0), 3.0);
        vec3 col = mix(vec3(0.95, 0.90, 0.80), uSunColor, 0.65);
        gl_FragColor = vec4(col, soft * vAlpha * uOpacity * forwardScatter);
      }
    `,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'atmospheric-dust-motes';
  points.frustumCulled = false;
  points.renderOrder = 2;

  const dispose = () => {
    geo.dispose();
    mat.dispose();
  };
  tracker?.trackCleanup(dispose);

  return {
    points,
    update: (elapsedTime, anchorX, anchorY, anchorZ, sunDir, sunColorHex, nightFactor) => {
      mat.uniforms.uTime.value = elapsedTime;
      (mat.uniforms.uAnchor.value as THREE.Vector3).set(anchorX, anchorY, anchorZ);
      (mat.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir).normalize();
      (mat.uniforms.uSunColor.value as THREE.Color).setHex(sunColorHex);
      mat.uniforms.uOpacity.value = THREE.MathUtils.lerp(0.36, 0.06, nightFactor);
    },
    dispose,
  };
}
