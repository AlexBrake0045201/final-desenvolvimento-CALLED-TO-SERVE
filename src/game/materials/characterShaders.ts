import * as THREE from 'three';

export interface SkinSssShaderOptions {
  /**
   * True for the single-atlas player mesh (`missionary_base.glb`), isolating SSS/wrap
   * strictly to face/neck `[u < 0.5, v < 0.5]` and hand skin `[u >= 0.5, v >= 0.75]`
   * while leaving cotton dress shirt, twill trousers, and leather shoes untouched.
   */
  isPlayerAtlas: boolean;
}

/**
 * Injects natural wrapped diffuse lighting + warm dermal Subsurface Scattering (SSS)
 * and subtle anatomical chin/neck micro-occlusion into MeshPhysicalMaterial/MeshStandardMaterial
 * via `onBeforeCompile`, preventing harsh plastic shadow terminators on Élderes' skin.
 */
export function applySkinSssAndAoShader(
  material: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial,
  options: SkinSssShaderOptions
): void {
  const modeKey = options.isPlayerAtlas ? 'atlas' : 'skin';
  if (material.userData._hasSkinSssShader === modeKey) return;
  material.userData._hasSkinSssShader = modeKey;

  const prevCacheKey = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () =>
    `${prevCacheKey ? prevCacheKey() : ''}:skin_sss_${modeKey}`;

  const prevCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vSkinLocalNy;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
vSkinLocalNy = objectNormal.y;`
      );

    const maskBlock = options.isPlayerAtlas
      ? `
float sssSkinMask = 0.0;
#ifdef USE_MAP
  bool inFaceZone = ( vMapUv.x < 0.5 && vMapUv.y < 0.5 );
  bool inHandZone = ( vMapUv.x >= 0.5 && vMapUv.y >= 0.75 && diffuseColor.r > diffuseColor.b + 0.035 );
  sssSkinMask = ( inFaceZone || inHandZone ) ? 1.0 : 0.0;
#endif`
      : `
float sssSkinMask = 1.0;`;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vSkinLocalNy;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
{
  ${maskBlock}
  if ( sssSkinMask > 0.01 ) {
    vec3 sssSunDir = normalize( vec3( 0.52, 0.44, 0.73 ) );
    #if ( NUM_DIR_LIGHTS > 0 )
      sssSunDir = normalize( directionalLights[ 0 ].direction );
    #endif
    float dotNL_raw = dot( geometryNormal, sssSunDir );
    float dotNV_skin = saturate( dot( geometryNormal, geometryViewDir ) );

    // Warm dermal wrap diffuse softens harsh brow, cheek, nose, and finger shadow terminators
    float wrappedNL = clamp( ( dotNL_raw + 0.48 ) / 1.48, 0.0, 1.0 );
    float wrapFill = max( 0.0, wrappedNL - saturate( dotNL_raw ) );

    // Subtle ear/cheek/finger forward-scatter glow when backlit by Golden Hour sun
    float backScatter = pow( saturate( dot( geometryViewDir, -sssSunDir ) ), 2.2 ) * pow( 1.0 - dotNV_skin, 1.35 );
    vec3 dermalTint = vec3( 0.96, 0.34, 0.14 );

    reflectedLight.directDiffuse += diffuseColor.rgb * dermalTint * ( wrapFill * 0.28 + backScatter * 0.26 ) * sssSkinMask;

    // Gentle anatomical under-chin / jawline cavity AO based on downward rest normal
    float chinCrease = smoothstep( -0.18, -0.82, vSkinLocalNy );
    reflectedLight.indirectDiffuse *= mix( 1.0, 0.82, chinCrease * 0.65 * sssSkinMask );
  }
}`
      );
  };

  material.needsUpdate = true;
}
