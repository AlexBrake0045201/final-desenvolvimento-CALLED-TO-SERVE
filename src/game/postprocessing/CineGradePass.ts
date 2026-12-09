import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export interface CineGradePassOptions {
  exposure?: number;
  bloomIntensity?: number;
  vignetteStrength?: number;
}

const CINE_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uExposure: { value: 0.88 },
    uBloomIntensity: { value: 0.16 },
    uVignetteStrength: { value: 0.17 },
    uDofAmount: { value: 0.0 },
    uFocusCenter: { value: new THREE.Vector2(0.5, 0.52) },
    uTempShift: { value: 0.25 },
    uNightFactor: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexelSize;
    uniform float uExposure;
    uniform float uBloomIntensity;
    uniform float uVignetteStrength;
    uniform float uDofAmount;
    uniform vec2 uFocusCenter;
    uniform float uTempShift;
    uniform float uNightFactor;

    varying vec2 vUv;

    // Calibrated ACES Filmic Curve (rich highlight shoulder + shadow texture preservation)
    vec3 filmicACES(vec3 x) {
      vec3 v = max(x, vec3(0.0));
      vec3 mapped = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
      // Preserve dark asphalt & bark micro-contrast without crushing shadows to flat black
      return clamp(max(mapped, vec3(0.010) * (1.0 - exp(-v * 7.5))), 0.0, 1.0);
    }

    vec3 linearToSRGB(vec3 c) {
      vec3 lo = c * 12.92;
      vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), c));
    }

    vec3 sampleHighlight(vec2 uv) {
      vec3 s = max(texture2D(tDiffuse, clamp(uv, vec2(0.001), vec2(0.999))).rgb, vec3(0.0));
      float l = dot(s, vec3(0.2126, 0.7152, 0.0722));
      float weight = smoothstep(0.88, 1.65, l);
      return s * weight;
    }

    void main() {
      vec4 baseTex = texture2D(tDiffuse, vUv);
      vec3 hdrCol = max(baseTex.rgb, vec3(0.0));

      // 1. Contextual Soft Optical DOF (active only on 28 deg Focus Zoom or close dialogue)
      if (uDofAmount > 0.005) {
        vec2 delta = (vUv - uFocusCenter) * vec2(1.15, 1.0);
        float radial = smoothstep(0.14, 0.72, length(delta));
        float blurRadius = uDofAmount * radial * 2.6;
        if (blurRadius > 0.08) {
          vec2 stepUv = uTexelSize * blurRadius;
          vec3 bokeh = hdrCol * 0.24;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2( stepUv.x,  stepUv.y), 0.001, 0.999)).rgb, 0.0) * 0.12;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2(-stepUv.x,  stepUv.y), 0.001, 0.999)).rgb, 0.0) * 0.12;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2( stepUv.x, -stepUv.y), 0.001, 0.999)).rgb, 0.0) * 0.12;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2(-stepUv.x, -stepUv.y), 0.001, 0.999)).rgb, 0.0) * 0.12;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2( stepUv.x * 1.65, 0.0), 0.001, 0.999)).rgb, 0.0) * 0.07;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2(-stepUv.x * 1.65, 0.0), 0.001, 0.999)).rgb, 0.0) * 0.07;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2(0.0,  stepUv.y * 1.65), 0.001, 0.999)).rgb, 0.0) * 0.07;
          bokeh += max(texture2D(tDiffuse, clamp(vUv + vec2(0.0, -stepUv.y * 1.65), 0.001, 0.999)).rgb, 0.0) * 0.07;
          hdrCol = mix(hdrCol, bokeh, clamp(uDofAmount * radial, 0.0, 0.92));
        }
      }

      // 2. Single-Pass Discreet Bloom / Warm Halation (sky, sun glare, lit windows)
      if (uBloomIntensity > 0.001) {
        vec2 r1 = uTexelSize * 3.2;
        vec2 r2 = uTexelSize * 7.8;
        vec3 bloom = vec3(0.0);
        bloom += sampleHighlight(vUv + vec2( r1.x,  r1.y));
        bloom += sampleHighlight(vUv + vec2(-r1.x,  r1.y));
        bloom += sampleHighlight(vUv + vec2( r1.x, -r1.y));
        bloom += sampleHighlight(vUv + vec2(-r1.x, -r1.y));
        bloom += sampleHighlight(vUv + vec2( r2.x,  0.0)) * 0.72;
        bloom += sampleHighlight(vUv + vec2(-r2.x,  0.0)) * 0.72;
        bloom += sampleHighlight(vUv + vec2( 0.0,  r2.y)) * 0.72;
        bloom += sampleHighlight(vUv + vec2( 0.0, -r2.y)) * 0.72;
        bloom /= 6.88;
        // Subtle warm 35mm halation bias on bright sky & highlights
        vec3 halation = bloom * vec3(1.06, 1.0, 0.91);
        hdrCol += halation * uBloomIntensity;
      }

      // 3. ACES Filmic Tone Mapping
      vec3 col = filmicACES(hdrCol * uExposure);

      // 4. Calibrated Teal & Warm Amber Color Grading + Natural Filmic S-Curve
      vec3 sCurve = col * col * (3.0 - 2.0 * col);
      col = mix(col, sCurve, 0.18);

      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shadowMask = 1.0 - smoothstep(0.08, 0.48, lum);
      float highlightMask = smoothstep(0.42, 0.92, lum);
      // Subtle cool sky fill in deep recesses, warm sunlit highlights without color cast
      float nightBias = clamp(uNightFactor, 0.0, 1.0);
      float warmShift = uTempShift;
      col += mix(vec3(-0.007, 0.004, 0.013), vec3(-0.012, 0.004, 0.025), nightBias) * shadowMask;
      col += mix(vec3(0.014, 0.005, -0.011), vec3(0.020, 0.009, -0.007), clamp(warmShift, 0.0, 1.0)) * highlightMask;
      if (warmShift < 0.0) {
        col += vec3(-0.010, 0.002, 0.016) * (-warmShift) * (0.4 + 0.6 * highlightMask);
      }

      // Controlled vibrance keeping vegetation olive & skin natural
      float maxC = max(col.r, max(col.g, col.b));
      float minC = min(col.r, min(col.g, col.b));
      float sat = maxC - minC;
      col = mix(vec3(lum), col, 1.06 - sat * 0.07 - nightBias * 0.06);

      // 5. Linear HDR -> Display sRGB
      col = linearToSRGB(clamp(col, 0.0, 1.0));

      // 6. Subtle Optical Edge Vignette
      vec2 centered = vUv - 0.5;
      float dist = length(centered * vec2(1.0, 0.88));
      float vig = smoothstep(0.46, 0.96, dist);
      col *= mix(1.0, 1.0 - uVignetteStrength, vig);

      gl_FragColor = vec4(col, baseTex.a);
    }
  `,
};

/**
 * Single-pass lightweight cinematic post-processing pass combining:
 * - 35mm filmic tone mapping (soft shadow preservation + smooth highlight roll-off)
 * - Subtle Teal & Orange color grading
 * - Discreet single-pass Bloom / Halation (zero extra render targets)
 * - Optical edge vignette & contextual soft DOF (Focus/Zoom 28° or close dialogue)
 */
export class CineGradePass extends ShaderPass {
  private currentDof = 0;

  constructor(options: CineGradePassOptions = {}) {
    super(CINE_GRADE_SHADER);
    this.uniforms.uExposure.value = options.exposure ?? 0.88;
    this.uniforms.uBloomIntensity.value = options.bloomIntensity ?? 0.16;
    this.uniforms.uVignetteStrength.value = options.vignetteStrength ?? 0.17;
  }

  public override setSize(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    (this.uniforms.uTexelSize.value as THREE.Vector2).set(1 / safeW, 1 / safeH);
  }

  public setPixelSize(width: number, height: number, pixelRatio = 1): void {
    const safeW = Math.max(1, width * Math.max(0.5, pixelRatio));
    const safeH = Math.max(1, height * Math.max(0.5, pixelRatio));
    (this.uniforms.uTexelSize.value as THREE.Vector2).set(1 / safeW, 1 / safeH);
  }

  /**
   * Zero-allocation per-frame scalar update for contextual DOF.
   */
  public updateContextualDof(dt: number, isFocusZoom: boolean, isCloseDialogue: boolean): void {
    const targetDof = isFocusZoom ? 0.72 : isCloseDialogue ? 0.58 : 0.0;
    this.currentDof = THREE.MathUtils.damp(this.currentDof, targetDof, 7.5, dt);
    if (this.currentDof < 0.002 && targetDof === 0) {
      this.currentDof = 0;
    }
    this.uniforms.uDofAmount.value = this.currentDof;
  }

  public updateLightingGrade(
    exposure: number,
    bloomIntensity: number,
    tempShift: number,
    nightFactor: number
  ): void {
    this.uniforms.uExposure.value = exposure;
    this.uniforms.uBloomIntensity.value = bloomIntensity;
    this.uniforms.uTempShift.value = tempShift;
    this.uniforms.uNightFactor.value = nightFactor;
  }
}
