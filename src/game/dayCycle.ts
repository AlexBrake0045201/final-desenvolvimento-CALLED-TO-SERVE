import * as THREE from 'three';
import {
  AtmosphericSkyHandle,
  DayEnvironmentSet,
  EnvironmentPresetKey,
} from './atmosphere';
import {
  DayPeriod,
  getDayInfoFromISO,
  getGameCalendarState,
  setGameCalendarDateTime,
  addDaysISO,
} from './calendar';
import { ResourceTracker } from './core/ResourceTracker';
import { CineGradePass } from './postprocessing/CineGradePass';
import { DayClockSnapshot, DayPhaseId } from './types';
import { updateSharedVegetationSun } from './vegetation';

export interface LampPosition {
  x: number;
  y: number;
  z: number;
}

export interface NightWindowMaterialGroup {
  glassMats: THREE.MeshStandardMaterial[];
  curtainMats: THREE.MeshStandardMaterial[];
  sconceMats: THREE.MeshStandardMaterial[];
  streetLensMats: THREE.MeshStandardMaterial[];
}

interface DayKeyframe {
  hour: number;
  sunAzimuthDeg: number;
  sunElevationDeg: number;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  skyFillColor: number;
  skyFillIntensity: number;
  skyZenith: number;
  skyMid: number;
  skyHorizon: number;
  fogColor: number;
  fogDensity: number;
  envIntensity: number;
  exposure: number;
  bloom: number;
  tempShift: number;
  nightFactor: number;
}

const DAY_KEYFRAMES: readonly DayKeyframe[] = [
  // Crisp golden morning (08:00, low 25-deg warm sun)
  {
    hour: 8.0,
    sunAzimuthDeg: 224,
    sunElevationDeg: 25,
    sunColor: 0xffe4bd,
    sunIntensity: 2.55,
    hemiSky: 0x7695b8,
    hemiGround: 0x3b2f23,
    hemiIntensity: 0.44,
    skyFillColor: 0x7a9ec7,
    skyFillIntensity: 0.14,
    skyZenith: 0x22518c,
    skyMid: 0x6791be,
    skyHorizon: 0xe3cab0,
    fogColor: 0xd9c6ad,
    fogDensity: 0.0031,
    envIntensity: 0.65,
    exposure: 0.88,
    bloom: 0.16,
    tempShift: 0.18,
    nightFactor: 0.0,
  },
  // Sculpted midday sun (12:00 - angled enough for crisp long relief shadows)
  {
    hour: 12.0,
    sunAzimuthDeg: 325,
    sunElevationDeg: 44,
    sunColor: 0xfff1dc,
    sunIntensity: 2.65,
    hemiSky: 0x82a3c8,
    hemiGround: 0x42362a,
    hemiIntensity: 0.46,
    skyFillColor: 0x82a7d2,
    skyFillIntensity: 0.13,
    skyZenith: 0x1d5294,
    skyMid: 0x6295c9,
    skyHorizon: 0xd8ddd6,
    fogColor: 0xcbd3d2,
    fogDensity: 0.0027,
    envIntensity: 0.66,
    exposure: 0.88,
    bloom: 0.14,
    tempShift: 0.08,
    nightFactor: 0.0,
  },
  // Signature RDR2 late-afternoon warm 24-deg golden sunlight (16:45)
  {
    hour: 16.75,
    sunAzimuthDeg: 42,
    sunElevationDeg: 24,
    sunColor: 0xffe4bd,
    sunIntensity: 2.62,
    hemiSky: 0x7695b8,
    hemiGround: 0x3b2f23,
    hemiIntensity: 0.43,
    skyFillColor: 0x7a9cc4,
    skyFillIntensity: 0.14,
    skyZenith: 0x214f8a,
    skyMid: 0x658eb8,
    skyHorizon: 0xe6c8a8,
    fogColor: 0xd9bfa0,
    fogDensity: 0.0034,
    envIntensity: 0.64,
    exposure: 0.88,
    bloom: 0.18,
    tempShift: 0.44,
    nightFactor: 0.0,
  },
  // Warm sunset / twilight (18:15)
  {
    hour: 18.25,
    sunAzimuthDeg: 54,
    sunElevationDeg: 7,
    sunColor: 0xffa668,
    sunIntensity: 1.45,
    hemiSky: 0x7688b8,
    hemiGround: 0x3b312a,
    hemiIntensity: 0.38,
    skyFillColor: 0x5c75a8,
    skyFillIntensity: 0.12,
    skyZenith: 0x1d2b53,
    skyMid: 0x57587e,
    skyHorizon: 0xd99268,
    fogColor: 0x827078,
    fogDensity: 0.0038,
    envIntensity: 0.48,
    exposure: 0.94,
    bloom: 0.26,
    tempShift: 0.72,
    nightFactor: 0.45,
  },
  // Evening dusk into night (19:45 -> 23:00)
  {
    hour: 19.75,
    sunAzimuthDeg: 66,
    sunElevationDeg: -10,
    sunColor: 0x6b8ec6,
    sunIntensity: 0.56,
    hemiSky: 0x2b4170,
    hemiGround: 0x181c24,
    hemiIntensity: 0.36,
    skyFillColor: 0x344e82,
    skyFillIntensity: 0.12,
    skyZenith: 0x091326,
    skyMid: 0x13223e,
    skyHorizon: 0x223352,
    fogColor: 0x172338,
    fogDensity: 0.0042,
    envIntensity: 0.34,
    exposure: 1.02,
    bloom: 0.3,
    tempShift: -0.5,
    nightFactor: 1.0,
  },
  // Late evening (23:00)
  {
    hour: 23.0,
    sunAzimuthDeg: 75,
    sunElevationDeg: -18,
    sunColor: 0x6688c2,
    sunIntensity: 0.5,
    hemiSky: 0x263b68,
    hemiGround: 0x161922,
    hemiIntensity: 0.34,
    skyFillColor: 0x2e487a,
    skyFillIntensity: 0.11,
    skyZenith: 0x081020,
    skyMid: 0x101d36,
    skyHorizon: 0x1d2c48,
    fogColor: 0x142034,
    fogDensity: 0.0044,
    envIntensity: 0.32,
    exposure: 1.04,
    bloom: 0.32,
    tempShift: -0.56,
    nightFactor: 1.0,
  },
];

// Reusable color/vector temporaries (zero per-frame allocations)
const tmpColorA = new THREE.Color();
const tmpColorB = new THREE.Color();
const tmpSunDir = new THREE.Vector3();
const NIGHT_GLASS_EMISSIVE = new THREE.Color(0xffbe66);
const NIGHT_CURTAIN_EMISSIVE = new THREE.Color(0xffb55c);
const NIGHT_LAMP_EMISSIVE = new THREE.Color(0xffd284);
const NIGHT_SCONCE_EMISSIVE = new THREE.Color(0xffc970);

function lerpHex(hexA: number, hexB: number, t: number): number {
  tmpColorA.setHex(hexA);
  tmpColorB.setHex(hexB);
  tmpColorA.lerp(tmpColorB, t);
  return tmpColorA.getHex();
}

export interface DayCycleDeps {
  scene: THREE.Scene;
  sunLight: THREE.DirectionalLight;
  ambientLight?: THREE.AmbientLight | null;
  hemiLight: THREE.HemisphereLight | null;
  skyFillLight: THREE.DirectionalLight | null;
  sky: AtmosphericSkyHandle | null;
  envSet: DayEnvironmentSet | null;
  cineGradePass: CineGradePass | null;
  tracker: ResourceTracker;
  isMobile: boolean;
}

const DAY_CLOCK_STORAGE_KEY = 'cts_day_clock_hours_v1';

function loadSavedClockHours(): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(DAY_CLOCK_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 7.5 && n <= 23.0) {
      return n;
    }
  } catch {
    // Ignore storage error
  }
  return null;
}

function saveClockHours(hours: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DAY_CLOCK_STORAGE_KEY, hours.toFixed(3));
    }
  } catch {
    // Ignore storage quota error
  }
}

export function resetDayClockStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(DAY_CLOCK_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

export class DayCycleController {
  private readonly deps: DayCycleDeps;
  private hours = 8.5; // Starts at 08:30 Manhã
  private speedMultiplier = 1; // 1 = ~10 min from 08:30 to 21:00
  private activeEnvPreset: EnvironmentPresetKey | null = null;
  private lastPeriodSync: DayPeriod = getGameCalendarState().currentPeriod;
  private lastFormattedMinute = -1;
  private lastPersistedQuarterHour = -1;

  private readonly nightMaterials: NightWindowMaterialGroup = {
    glassMats: [],
    curtainMats: [],
    sconceMats: [],
    streetLensMats: [],
  };

  private readonly lampPositions: LampPosition[] = [];
  private readonly pooledLights: THREE.PointLight[] = [];
  private readonly maxPooledLights: number;
  private readonly bestLampIdx: number[];
  private readonly bestLampDistSq: number[];

  private readonly clockSnapshot: DayClockSnapshot = {
    hours: 8.5,
    formattedTime: '08:30',
    phase: 'manha',
    phaseLabel: 'Manhã',
    nightFactor: 0,
    speedMultiplier: 1,
    dateISO: getGameCalendarState().currentDateISO,
    weekdayLabel: getDayInfoFromISO(getGameCalendarState().currentDateISO).weekdayName,
  };

  constructor(deps: DayCycleDeps) {
    this.deps = deps;
    this.maxPooledLights = deps.isMobile ? 0 : 4;
    this.bestLampIdx = new Array(this.maxPooledLights).fill(-1);
    this.bestLampDistSq = new Array(this.maxPooledLights).fill(Infinity);

    for (let i = 0; i < this.maxPooledLights; i++) {
      const pt = new THREE.PointLight(0xffcb7c, 0, 24, 1.75);
      pt.castShadow = false;
      pt.visible = false;
      deps.scene.add(pt);
      this.pooledLights.push(pt);
      deps.tracker.trackCleanup(() => {
        pt.removeFromParent();
        pt.dispose();
      });
    }

    // Sync initial time from saved clock hours or calendar period
    const savedHours = loadSavedClockHours();
    if (savedHours !== null) {
      this.hours = savedHours;
    } else if (this.lastPeriodSync === 'tarde') {
      this.hours = 15.75;
    } else {
      this.hours = 8.5;
    }
    this.applyLighting(0, 0);
  }

  public registerNightMaterials(partial: Partial<NightWindowMaterialGroup>): void {
    if (partial.glassMats) {
      for (const m of partial.glassMats) {
        if (!this.nightMaterials.glassMats.includes(m)) {
          this.nightMaterials.glassMats.push(m);
        }
      }
    }
    if (partial.curtainMats) {
      for (const m of partial.curtainMats) {
        if (!this.nightMaterials.curtainMats.includes(m)) {
          this.nightMaterials.curtainMats.push(m);
        }
      }
    }
    if (partial.sconceMats) {
      for (const m of partial.sconceMats) {
        if (!this.nightMaterials.sconceMats.includes(m)) {
          this.nightMaterials.sconceMats.push(m);
        }
      }
    }
    if (partial.streetLensMats) {
      for (const m of partial.streetLensMats) {
        if (!this.nightMaterials.streetLensMats.includes(m)) {
          this.nightMaterials.streetLensMats.push(m);
        }
      }
    }
  }

  public registerLampPositions(lamps: readonly LampPosition[]): void {
    for (let i = 0; i < lamps.length; i++) {
      const lp = lamps[i];
      let duplicate = false;
      for (let j = 0; j < this.lampPositions.length; j++) {
        const ex = this.lampPositions[j];
        const dx = ex.x - lp.x;
        const dz = ex.z - lp.z;
        if (dx * dx + dz * dz < 1.2) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) {
        this.lampPositions.push({ x: lp.x, y: lp.y, z: lp.z });
      }
    }
  }

  public setSpeedMultiplier(mult: number): void {
    this.speedMultiplier = Math.max(0, Math.min(12, mult));
    this.clockSnapshot.speedMultiplier = this.speedMultiplier;
  }

  public getSpeedMultiplier(): number {
    return this.speedMultiplier;
  }

  public jumpToPhase(phase: DayPhaseId): void {
    if (phase === 'manha') this.hours = 8.5;
    else if (phase === 'tarde') this.hours = 16.5;
    else if (phase === 'entardecer') this.hours = 18.15;
    else this.hours = 20.25;
    saveClockHours(this.hours);
    this.syncCalendarIfNeeded();
    this.applyLighting(0, 0);
  }

  public advanceToNextMorning(): void {
    const cal = getGameCalendarState();
    const nextDate = addDaysISO(cal.currentDateISO, 1);
    setGameCalendarDateTime(nextDate, 'manha');
    this.lastPeriodSync = 'manha';
    this.hours = 8.5;
    saveClockHours(this.hours);
    this.applyLighting(0, 0);
  }

  public resetToInitialMorning(): void {
    this.lastPeriodSync = 'manha';
    this.hours = 8.5;
    saveClockHours(this.hours);
    this.syncCalendarIfNeeded();
    this.applyLighting(0, 0);
  }

  public getHours(): number {
    return this.hours;
  }

  public getNightFactor(): number {
    return this.clockSnapshot.nightFactor;
  }

  public getSunDirection(out: THREE.Vector3 = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(tmpSunDir);
  }

  public getSunColorHex(): number {
    return this.deps.sunLight.color.getHex();
  }

  public getSnapshot(): DayClockSnapshot {
    return this.clockSnapshot;
  }

  public update(
    dt: number,
    focusX: number,
    focusZ: number,
    pauseClock: boolean,
    skipLightingUpdate = false
  ): DayClockSnapshot {
    if (!pauseClock && this.speedMultiplier > 0) {
      // Base rate: 1.0x advances 1 in-game hour every 46 real seconds (12.5h = ~9.5 min full day)
      const rateHoursPerSec = (1 / 46) * this.speedMultiplier;
      // Gently slow progression late at night (after 21:30) so player has calm time to bike home
      const nightDamp = this.hours >= 21.5 ? 0.35 : 1.0;
      this.hours = Math.min(22.75, this.hours + dt * rateHoursPerSec * nightDamp);

      const quarterIdx = Math.floor(this.hours * 4);
      if (quarterIdx !== this.lastPersistedQuarterHour) {
        this.lastPersistedQuarterHour = quarterIdx;
        saveClockHours(this.hours);
      }
    }

    this.syncCalendarIfNeeded();
    if (!skipLightingUpdate) {
      this.applyLighting(focusX, focusZ);
    }
    return this.clockSnapshot;
  }

  private syncCalendarIfNeeded(): void {
    const targetPeriod: DayPeriod = this.hours < 12.25 ? 'manha' : 'tarde';
    const cal = getGameCalendarState();
    if (targetPeriod !== cal.currentPeriod) {
      setGameCalendarDateTime(cal.currentDateISO, targetPeriod);
      this.lastPeriodSync = targetPeriod;
    } else if (this.lastPeriodSync !== cal.currentPeriod) {
      this.lastPeriodSync = cal.currentPeriod;
    }

    this.clockSnapshot.dateISO = cal.currentDateISO;
    this.clockSnapshot.weekdayLabel = getDayInfoFromISO(cal.currentDateISO).weekdayName;
  }

  private applyLighting(focusX: number, focusZ: number): void {
    const h = this.hours;
    let k0 = DAY_KEYFRAMES[0];
    let k1 = DAY_KEYFRAMES[DAY_KEYFRAMES.length - 1];
    let t = 0;

    for (let i = 0; i < DAY_KEYFRAMES.length - 1; i++) {
      const a = DAY_KEYFRAMES[i];
      const b = DAY_KEYFRAMES[i + 1];
      if (h >= a.hour && h <= b.hour) {
        k0 = a;
        k1 = b;
        t = (h - a.hour) / Math.max(0.001, b.hour - a.hour);
        break;
      }
    }
    if (h >= k1.hour) {
      k0 = k1;
      t = 0;
    }

    // Sun direction from azimuth + elevation
    const azDeg = THREE.MathUtils.lerp(k0.sunAzimuthDeg, k1.sunAzimuthDeg, t);
    const elDeg = THREE.MathUtils.lerp(k0.sunElevationDeg, k1.sunElevationDeg, t);
    const azRad = THREE.MathUtils.degToRad(azDeg);
    const elRad = THREE.MathUtils.degToRad(elDeg);
    const cosEl = Math.cos(elRad);
    tmpSunDir.set(Math.sin(azRad) * cosEl, Math.sin(elRad), Math.cos(azRad) * cosEl).normalize();

    const sunColorHex = lerpHex(k0.sunColor, k1.sunColor, t);
    const sunIntensity = THREE.MathUtils.lerp(k0.sunIntensity, k1.sunIntensity, t);
    const hemiSkyHex = lerpHex(k0.hemiSky, k1.hemiSky, t);
    const hemiGroundHex = lerpHex(k0.hemiGround, k1.hemiGround, t);
    const hemiIntensity = THREE.MathUtils.lerp(k0.hemiIntensity, k1.hemiIntensity, t);
    const fillHex = lerpHex(k0.skyFillColor, k1.skyFillColor, t);
    const fillIntensity = THREE.MathUtils.lerp(k0.skyFillIntensity, k1.skyFillIntensity, t);
    const zenithHex = lerpHex(k0.skyZenith, k1.skyZenith, t);
    const midHex = lerpHex(k0.skyMid, k1.skyMid, t);
    const horizonHex = lerpHex(k0.skyHorizon, k1.skyHorizon, t);
    const fogHex = lerpHex(k0.fogColor, k1.fogColor, t);
    const fogDensity = THREE.MathUtils.lerp(k0.fogDensity, k1.fogDensity, t);
    const envIntensity = THREE.MathUtils.lerp(k0.envIntensity, k1.envIntensity, t);
    const exposure = THREE.MathUtils.lerp(k0.exposure, k1.exposure, t);
    const bloom = THREE.MathUtils.lerp(k0.bloom, k1.bloom, t);
    const tempShift = THREE.MathUtils.lerp(k0.tempShift, k1.tempShift, t);
    const nightFactor = THREE.MathUtils.lerp(k0.nightFactor, k1.nightFactor, t);

    const {
      scene,
      sunLight,
      ambientLight,
      hemiLight,
      skyFillLight,
      sky,
      envSet,
      cineGradePass,
      isMobile,
    } = this.deps;

    // Directional sun (or moonlight direction once sun sets below 3 deg)
    if (elDeg >= 2) {
      sunLight.position.set(
        focusX + tmpSunDir.x * 95,
        Math.max(12, tmpSunDir.y * 105),
        focusZ + tmpSunDir.z * 95
      );
    } else {
      // Soft moonlight from high northwest
      sunLight.position.set(focusX - 48, 56, focusZ - 54);
    }
    sunLight.target.position.set(focusX, 0, focusZ);
    sunLight.target.updateMatrixWorld();
    sunLight.color.setHex(sunColorHex);
    sunLight.intensity = isMobile ? sunIntensity * 0.78 : sunIntensity;

    if (ambientLight) {
      ambientLight.color.setHex(lerpHex(hemiSkyHex, sunColorHex, 0.35));
      ambientLight.intensity = Math.max(0.42, hemiIntensity * 1.65);
    }

    if (hemiLight) {
      hemiLight.color.setHex(hemiSkyHex);
      hemiLight.groundColor.setHex(hemiGroundHex);
      hemiLight.intensity = hemiIntensity;
    }

    if (skyFillLight) {
      skyFillLight.color.setHex(fillHex);
      skyFillLight.intensity = fillIntensity;
    }

    if (scene.background instanceof THREE.Color) {
      scene.background.setHex(fogHex);
    } else {
      scene.background = new THREE.Color(fogHex);
    }
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.setHex(fogHex);
      scene.fog.density = fogDensity;
    } else if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.setHex(fogHex);
    }

    sky?.setTimeLighting(tmpSunDir, zenithHex, midHex, horizonHex, fogHex, sunColorHex, nightFactor);
    updateSharedVegetationSun(this.deps.tracker, tmpSunDir, sunColorHex);

    if (envSet) {
      // Swap pre-baked PMREM preset cleanly across broad phases (PC / high tier)
      let nextEnvPreset: EnvironmentPresetKey = 'golden';
      if (nightFactor >= 0.55) nextEnvPreset = 'night';
      else if (h < 10.75) nextEnvPreset = 'morning';
      else if (h < 14.75) nextEnvPreset = 'noon';
      else nextEnvPreset = 'golden';

      if (this.activeEnvPreset !== nextEnvPreset) {
        this.activeEnvPreset = nextEnvPreset;
        scene.environment = envSet[nextEnvPreset].texture;
      }
      scene.environmentIntensity = envIntensity;
    } else {
      scene.environment = null;
    }

    if (cineGradePass) {
      cineGradePass.updateLightingGrade(exposure, bloom, tempShift, nightFactor);
    }

    // Update warm window & streetlamp emissive glow as dusk falls
    const lampGlow = THREE.MathUtils.smoothstep(nightFactor, 0.12, 0.65);
    const windowGlow = THREE.MathUtils.smoothstep(nightFactor, 0.20, 0.72);

    for (let i = 0; i < this.nightMaterials.streetLensMats.length; i++) {
      const m = this.nightMaterials.streetLensMats[i];
      m.emissive.copy(NIGHT_LAMP_EMISSIVE);
      m.emissiveIntensity = 0.08 + lampGlow * 1.45;
    }
    for (let i = 0; i < this.nightMaterials.sconceMats.length; i++) {
      const m = this.nightMaterials.sconceMats[i];
      m.emissive.copy(NIGHT_SCONCE_EMISSIVE);
      m.emissiveIntensity = 0.14 + lampGlow * 1.15;
    }
    for (let i = 0; i < this.nightMaterials.glassMats.length; i++) {
      const m = this.nightMaterials.glassMats[i];
      m.emissive.copy(NIGHT_GLASS_EMISSIVE);
      m.emissiveIntensity = windowGlow * 0.62;
    }
    for (let i = 0; i < this.nightMaterials.curtainMats.length; i++) {
      const m = this.nightMaterials.curtainMats[i];
      m.emissive.copy(NIGHT_CURTAIN_EMISSIVE);
      m.emissiveIntensity = windowGlow * 0.42;
    }

    // Update capped pooled dynamic streetlamp PointLights (zero allocations)
    this.updatePooledStreetLights(focusX, focusZ, lampGlow);

    // Update clock snapshot fields
    const totalMins = Math.floor(h * 60 + 0.001);
    if (totalMins !== this.lastFormattedMinute) {
      this.lastFormattedMinute = totalMins;
      const hh = Math.floor(totalMins / 60) % 24;
      const mm = totalMins % 60;
      this.clockSnapshot.formattedTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }

    let phase: DayPhaseId = 'manha';
    let phaseLabel = 'Manhã';
    if (h >= 19.0) {
      phase = 'noite';
      phaseLabel = 'Noite';
    } else if (h >= 17.35) {
      phase = 'entardecer';
      phaseLabel = 'Anoitecer';
    } else if (h >= 12.25) {
      phase = 'tarde';
      phaseLabel = h >= 15.5 ? 'Tarde Dourada' : 'Tarde';
    }

    this.clockSnapshot.hours = h;
    this.clockSnapshot.phase = phase;
    this.clockSnapshot.phaseLabel = phaseLabel;
    this.clockSnapshot.nightFactor = nightFactor;
    this.clockSnapshot.speedMultiplier = this.speedMultiplier;
  }

  private updatePooledStreetLights(focusX: number, focusZ: number, lampGlow: number): void {
    const count = this.pooledLights.length;
    if (lampGlow <= 0.03 || this.lampPositions.length === 0) {
      for (let i = 0; i < count; i++) {
        this.pooledLights[i].visible = false;
        this.pooledLights[i].intensity = 0;
      }
      return;
    }

    for (let i = 0; i < count; i++) {
      this.bestLampIdx[i] = -1;
      this.bestLampDistSq[i] = 2600; // max 51m radius
    }

    for (let li = 0; li < this.lampPositions.length; li++) {
      const lp = this.lampPositions[li];
      const dx = lp.x - focusX;
      const dz = lp.z - focusZ;
      const dSq = dx * dx + dz * dz;
      if (dSq >= this.bestLampDistSq[count - 1]) continue;

      for (let slot = 0; slot < count; slot++) {
        if (dSq < this.bestLampDistSq[slot]) {
          for (let shift = count - 1; shift > slot; shift--) {
            this.bestLampIdx[shift] = this.bestLampIdx[shift - 1];
            this.bestLampDistSq[shift] = this.bestLampDistSq[shift - 1];
          }
          this.bestLampIdx[slot] = li;
          this.bestLampDistSq[slot] = dSq;
          break;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const pt = this.pooledLights[i];
      const idx = this.bestLampIdx[i];
      if (idx < 0) {
        pt.visible = false;
        pt.intensity = 0;
        continue;
      }
      const lp = this.lampPositions[idx];
      pt.position.set(lp.x, Math.max(3.6, lp.y - 0.15), lp.z);
      pt.intensity = lampGlow * 3.8;
      pt.distance = 22;
      pt.visible = true;
    }
  }
}
