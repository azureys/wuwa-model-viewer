// Cel-shading materials for the characters: a toon body shader that reacts to every
// light in the scene (directional, point, spot, hemisphere, ambient) and an inverted-hull outline.
import * as THREE from 'three';

// Shared, scene-wide settings the UI can change live.
export const toonGlobals = {
  uOutlineScale: { value: 1.0 },
  uOutlineOn: { value: 1.0 },
  uRimStrength: { value: 0.6 },
  uShadowSoft: { value: 1.0 },
  uShadowDepth: { value: 1.0 }, // 1 = full shadows, 0 = none (lifts the shadow side towards the lit one)
  uSelfShadow: { value: 0.0 },
  uSpecStrength: { value: 1.0 },
  uSaturation: { value: 1.0 },
  uExposure: { value: 1.0 },
  uHighlight: { value: -1.0 }, // section/island highlight for the pick tool
  // Avatar mode: one soft "poke" that pushes the surface of one material kind (cheek pinch, head pat),
  // all in view space so it follows the skinned mesh. uPokeKind -1 = off.
  uPokeKind: { value: -1 },
  uPokeCenter: { value: new THREE.Vector3() },
  uPokeOffset: { value: new THREE.Vector3() },
  uPokeRadius: { value: 0.02 },
  // Avatar mode: blush on both cheeks of the face material (view-space centres)
  uBlush: { value: 0 },
  uBlushL: { value: new THREE.Vector3() },
  uBlushR: { value: new THREE.Vector3() },
  uBlushRadius: { value: 0.02 },
  // Game shading (gameshade.js): the in-game toon model, after the "Gathering Wives" Blender shader.
  uGame: { value: 0 },
  uMainLightV: { value: new THREE.Vector3(0, 0, 1) },   // main light, view space, towards the light
  uMainLightCol: { value: new THREE.Color(1, 1, 1) },
  uGameShadowColor: { value: new THREE.Color(0.4854, 0.4904, 0.5) },
  // Light from the background (viewer.js, analyzeBackground): a colour cast, the shadow colour from the sky
  // above and the ground below, a brightness level, and a rim of light from what is behind the character
  // (uEnvRimDir: the side of the screen it comes from, zero = all around). All neutral by default.
  uEnvTint: { value: new THREE.Color(1, 1, 1) },
  uEnvSky: { value: new THREE.Color(1, 1, 1) },
  uEnvGround: { value: new THREE.Color(1, 1, 1) },
  uEnvLevel: { value: 1 },
  uEnvRim: { value: new THREE.Color(0, 0, 0) },
  uEnvRimDir: { value: new THREE.Vector2(0, 0) },
  // Tacet mark on the forehead (face materials that have one): 1 shown, 0 hidden
  uMarkShow: { value: 1 },
};

const vertexCommon = /* glsl */`
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
attribute vec4 vcol;
attribute float hide;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewPos;
varying float vHide;
varying vec4 vCol;
uniform int uKind;
uniform int uPokeKind;
uniform vec3 uPokeCenter;
uniform vec3 uPokeOffset;
uniform float uPokeRadius;
void applyPoke(inout vec4 mvPos) {
  if (uPokeKind != uKind) return;
  vec3 d = mvPos.xyz - uPokeCenter;
  float w = exp(-dot(d, d) / (uPokeRadius * uPokeRadius));
  mvPos.xyz += uPokeOffset * w;
}
`;

const toonVertex = /* glsl */`
${vertexCommon}
void main() {
  vUv = uv;
  vHide = hide;
  vCol = vcol;
  #include <morphinstance_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  applyPoke(mvPosition);
  gl_Position = projectionMatrix * mvPosition;
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
  vNormalV = normalize(transformedNormal);
  vViewPos = -mvPosition.xyz;
}
`;

const toonFragment = /* glsl */`
#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
uniform sampler2D map;
uniform sampler2D maskMap;
uniform vec3 uTint;
uniform vec3 uShadowTint;
uniform float uThreshold;
uniform float uSoftness;
uniform int uAlphaMode;     // 0 opaque, 1 masked, 2 blended
uniform float uAlphaCut;
uniform float uOpacity;
uniform int uKind;          // 0 common, 1 hair, 2 face, 3 eye, 4 effect
uniform float uHasMask;
uniform float uSpecPower;
uniform float uSectionId;
uniform float uOutlineScale;
uniform float uRimStrength;
uniform float uShadowSoft;
uniform float uShadowDepth;
uniform float uSelfShadow;
uniform float uSpecStrength;
uniform float uSaturation;
uniform float uExposure;
uniform float uHighlight;
uniform float uFlash;
uniform float uBlush;
uniform vec3 uBlushL;
uniform vec3 uBlushR;
uniform float uBlushRadius;
uniform float uGame;
uniform vec3 uMainLightV;
uniform vec3 uMainLightCol;
uniform vec3 uGameShadowColor;
uniform vec3 uEnvTint;
uniform vec3 uEnvSky;
uniform vec3 uEnvGround;
uniform float uEnvLevel;
uniform vec3 uEnvRim;
uniform vec2 uEnvRimDir;
uniform sampler2D uMarkMap;
uniform float uHasMark;
uniform vec4 uMarkXf;
uniform float uMarkShow;
uniform sampler2D uIdMap;
uniform sampler2D uHmMap;
uniform sampler2D uFtmMap;
uniform sampler2D uSdfMap;
uniform sampler2D uRampMap;
uniform sampler2D uEmMap;
uniform float uHasEm;
uniform float uHasId;
uniform float uHasHm;
uniform float uHasFtm;
uniform float uHasSdf;
uniform float uHasRamp;
uniform float uFaceFlip;
uniform float uFaceRange;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewPos;
varying float vHide;
varying vec4 vCol;

// ---- game shading helpers (node groups of the Blender shader) ----
float gwSmooth(float e0, float e1, float x) { float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float gwSmoother(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * (x * (x * 6.0 - 15.0) + 10.0); }
// The ramp map is sampled in Blender's UV space (origin bottom-left); our textures are not flipped.
vec3 gwRamp(float x, float yBlender) {
  return uHasRamp > 0.5 ? texture2D(uRampMap, vec2(clamp(x, 0.002, 0.998), clamp(1.0 - yBlender, 0.002, 0.998))).rgb : uShadowTint;
}
vec3 gwRgb2Hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 gwHsv2Rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
vec3 gwScreen(vec3 a, vec3 b) { return 1.0 - (1.0 - a) * (1.0 - b); }

float toonStep(float ndl) {
  float h = ndl * 0.5 + 0.5;
  float w = max(uSoftness * uShadowSoft, 0.001);
  return smoothstep(uThreshold - w, uThreshold + w, h);
}

void main() {
  if (vHide > 0.5) discard;
  // game shading, eyes: parallax iris depth from the eye mask (EM map: G = sclera, R = iris glow)
  vec2 uvM = vUv;
  vec4 em = vec4(0.0, 1.0, 0.0, 1.0);
  if (uGame > 0.5 && uKind == 3 && uHasEm > 0.5) {
    em = texture2D(uEmMap, vUv);
    vec3 p = -vViewPos, n = normalize(vNormalV), I = normalize(vViewPos);
    vec3 dp1 = dFdx(p), dp2 = dFdy(p);
    vec2 duv1 = dFdx(vUv), duv2 = dFdy(vUv);
    vec3 dp2perp = cross(dp2, n), dp1perp = cross(n, dp1);
    vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
    vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
    T = normalize(T + 1e-8); B = normalize(B + 1e-8);
    uvM = mix(vUv - 0.175 * vec2(dot(I, T), dot(I, B)), vUv, em.g);
  }
  vec4 tex = texture2D(map, uvM);
  vec3 albedo = tex.rgb * uTint;
  // Tacet mark: the game paints it over the face texture (UseXingHen). Its placement is in bottom-up UV
  // space: scaled around the centre, then shifted. The texture's own colours are a mask; in the game the
  // mark shows as a dark red scar, darker along its spine.
  if (uHasMark > 0.5 && uMarkShow > 0.5) {
    vec2 mu = (vec2(vUv.x, 1.0 - vUv.y) - 0.5) * uMarkXf.xy + 0.5 + uMarkXf.zw;
    if (mu.x > 0.0 && mu.x < 1.0 && mu.y > 0.0 && mu.y < 1.0) {
      vec4 mk = texture2D(uMarkMap, vec2(mu.x, 1.0 - mu.y));
      float core = clamp(mk.b - mk.r * 0.5, 0.0, 1.0);
      albedo = mix(albedo, mix(vec3(0.20, 0.018, 0.014), vec3(0.09, 0.008, 0.006), core), mk.a);
    }
  }
  float alpha = 1.0;
  if (uAlphaMode == 1) { if (tex.a < uAlphaCut) discard; }
  else if (uAlphaMode == 2) { alpha = clamp(tex.a * uOpacity, 0.0, 1.0); }

  vec3 N = normalize(vNormalV);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(vViewPos);
  vec3 geometryPosition = -vViewPos;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 4.0);

  vec3 tint = mix(vec3(1.0), uShadowTint, uShadowDepth);
  vec3 envShade = mix(uEnvGround, uEnvSky, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 lightSum = ambientLightColor * tint * envShade;
  vec3 spec = vec3(0.0);
  vec3 rim = vec3(0.0);
  // game shading: the ambient / hemisphere lights colour the shadows, every light but the main one adds
  // its own soft light and rim on top
  vec3 gAmb = ambientLightColor;
  vec3 gExtra = vec3(0.0);
  vec3 gRim = vec3(0.0);
  vec3 gMainDir = normalize(uMainLightV);
  vec4 mask = uHasMask > 0.5 ? texture2D(maskMap, vUv) : vec4(0.0);
  IncidentLight directLight;

  #if NUM_HEMI_LIGHTS > 0
  for (int i = 0; i < NUM_HEMI_LIGHTS; i++) {
    vec3 hemiIrr = getHemisphereLightIrradiance(hemisphereLights[i], N);
    lightSum += hemiIrr * tint;
    gAmb += hemiIrr;
  }
  #endif

  #define TOON_ACCUM(L, C) { \\
    float ndl = dot(N, L); \\
    float s = toonStep(ndl); \\
    if (uKind == 2) s = smoothstep(-0.55 * uShadowSoft, 0.35 * uShadowSoft, ndl) * 0.85 + 0.15; \\
    lightSum += C * s * (vec3(1.0) - tint); \\
    vec3 H = normalize(L + V); \\
    float nh = max(dot(N, H), 0.0); \\
    if (uKind == 1) spec += C * s * mask.r * smoothstep(0.55, 0.9, nh) * 0.6 * uSpecStrength; \\
    else if (uKind == 0) spec += C * s * pow(nh, uSpecPower) * 0.12 * uSpecStrength; \\
    /* rim: the silhouette lights up on the light's side; strongest for a light behind (back light) */ \\
    vec3 rimL = C * pow(1.0 - ndv, 3.0) * smoothstep(-0.3, 0.35, ndl) * mix(0.35, 1.6, smoothstep(-0.2, 0.7, -dot(L, V))); \\
    rim += rimL; \\
    if (!(dot(L, gMainDir) > 0.995 && all(lessThan(abs(C - uMainLightCol), vec3(0.003))))) { \\
      gExtra += C * smoothstep(-0.15, 0.35, ndl); \\
      gRim += rimL; \\
    } \\
  }

  #if NUM_DIR_LIGHTS > 0
  DirectionalLight directionalLight;
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  DirectionalLightShadow directionalLightShadow;
  #endif
  #pragma unroll_loop_start
  for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
    directionalLight = directionalLights[ i ];
    getDirectionalLightInfo(directionalLight, directLight);
    #if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
    directionalLightShadow = directionalLightShadows[ i ];
    if (uSelfShadow > 0.5) directLight.color *= getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );
    #endif
    TOON_ACCUM(directLight.direction, directLight.color)
  }
  #pragma unroll_loop_end
  #endif

  #if NUM_POINT_LIGHTS > 0
  PointLight pointLight;
  #pragma unroll_loop_start
  for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
    pointLight = pointLights[ i ];
    getPointLightInfo(pointLight, geometryPosition, directLight);
    TOON_ACCUM(directLight.direction, directLight.color)
  }
  #pragma unroll_loop_end
  #endif

  #if NUM_SPOT_LIGHTS > 0
  SpotLight spotLight;
  #pragma unroll_loop_start
  for (int i = 0; i < NUM_SPOT_LIGHTS; i++) {
    spotLight = spotLights[ i ];
    getSpotLightInfo(spotLight, geometryPosition, directLight);
    TOON_ACCUM(directLight.direction, directLight.color)
  }
  #pragma unroll_loop_end
  #endif

  vec3 color;
  bool gameBody = uGame > 0.5 && (uKind == 0 || uKind == 1);
  bool gameFace = uGame > 0.5 && uKind == 2 && uHasSdf > 0.5;
  if (gameFace) {
    // Face: the game's signed-distance face shadow map (R, weighted by A) against the light's angle
    // to the head (uFaceRange / uFaceFlip come from gameshade.js), plus the soft cheek gradient in B.
    vec2 fuv = vUv;
    if (uFaceFlip > 0.5) fuv.x = 1.0 - fuv.x;
    vec4 sdf = texture2D(uSdfMap, fuv);
    float val = sdf.r * (sdf.a + 0.5);
    float h = min((1.0 - 0.075) / 2.0, 0.5);
    float base = (1.0 - uFaceRange) * 2.0 - 0.5;
    float lo = h + base, hi = max(1.0 - h, 0.5) + base;
    float litF = gwSmoother((val - lo) / (hi - lo));
    float fs = clamp(clamp(1.0 - litF, 0.0, 1.0) - 0.01, 0.0, 1.0);
    float s = clamp(fs + clamp(clamp(1.0 - sdf.b, 0.0, 1.0) - 0.5, 0.0, 1.0) * 0.5, 0.0, 1.0);
    vec3 rampC = gwRamp(litF - clamp(0.55 - sdf.b, 0.0, 1.0), 0.9);
    vec3 sh = mix(rampC, uGameShadowColor * vec3(1.0, 0.7084, 0.686), 0.888) * envShade * gAmb;
    vec3 hsv = gwRgb2Hsv(mix(vec3(1.0), sh, s));
    hsv.y *= 0.8; hsv.z *= 1.075;
    vec3 tone = mix(vec3(1.0), gwHsv2Rgb(hsv) * 0.75, s * uShadowDepth) + 0.1 * rampC;
    color = albedo * tone * uMainLightCol;
  } else if (gameBody) {
    // Body and hair: half-lambert step from the main light, the diffuse alpha as baked occlusion,
    // shadow colour from the ramp map (row picked by the FTM / ID maps), skin tinted warmer.
    vec3 Lm = normalize(uMainLightV);
    float ndl = dot(N, Lm);
    float a2 = gwSmoother(uAlphaMode == 0 ? tex.a : 1.0);
    float den = 1.0 - ndl;
    float dodge = a2 <= 0.0 ? 0.0 : (den <= 0.0 ? 1.0 : min(a2 / den, 1.0));
    float msk = gwSmoother(gwSmooth(-0.25, 0.25, dodge));
    vec4 hm = uHasHm > 0.5 ? texture2D(uHmMap, vUv) : vec4(0.0, 0.0, 1.0, 1.0);
    if (uKind == 1 && uHasHm > 0.5) msk = gwSmooth(0.0, 0.005, hm.g);
    float lit = ndl * 0.5 + 1.0;
    float s = clamp((1.1 - lit * msk) / (0.1 * max(uShadowSoft, 0.1)), 0.0, 1.0);
    s = pow(s, uKind == 1 ? 1.0 : 1.25);
    vec4 idc = uHasId > 0.5 ? texture2D(uIdMap, vUv) : vec4(0.0, 0.0882, 0.0, 1.0);
    float skin = gwSmooth(0.01, 0.4, idc.r);
    vec4 ftm = uHasFtm > 0.5 ? texture2D(uFtmMap, vUv) : vec4(1.0, 0.0, 0.5, 0.0);
    vec3 rampC = gwRamp((lit - 0.0314) * 0.5 * msk, mix((1.0 - ftm.g) * 0.5, 0.9, skin));
    vec3 sh = mix(rampC, uGameShadowColor * mix(vec3(1.0), vec3(1.0, 0.7084, 0.686), skin), 0.888) * 0.75 * envShade * gAmb;
    vec3 tone = mix(vec3(1.0), sh, s * uShadowDepth) + 0.1 * rampC;
    // hair: the HM map's highlight band, a little stronger facing the camera
    float hl = mix(0.5, 1.0, ndv) * hm.r * 0.63 * step(0.5, hm.b);
    vec3 diff = albedo + albedo * 0.634 * hl;
    color = diff * tone * uMainLightCol;
    // weak rim: brightens the silhouette on the lit side
    float rimM = smoothstep(0.55, 0.85, 1.0 - ndv) * smoothstep(-0.2, 0.4, ndl) * uRimStrength;
    color = mix(color, mix(color, gwScreen(color, color), 0.4), clamp(rimM, 0.0, 1.0));
  } else if (uGame > 0.5 && uKind == 3) {
    // Eyes: self-lit, a touch of the main light, and the iris glow of the eye mask
    float ndlE = clamp(dot(N, normalize(uMainLightV)), 0.0, 1.0);
    color = (albedo * (0.9 + 0.1 * ndlE) + albedo * em.r * 0.5 * uHasEm) * uMainLightCol;
  } else if (uKind == 3 || uKind == 4) {
    // Eyes and effects: mostly self-lit
    float l = dot(lightSum, vec3(0.333));
    color = albedo * mix(1.0, clamp(l, 0.0, 1.6), 0.35);
  } else {
    // lit areas reach the full albedo, unlit areas fall to albedo * shadow tint
    color = albedo * lightSum;
  }
  if (!gameBody && !gameFace && !(uGame > 0.5 && uKind == 3)) {
    color += spec * mix(albedo, vec3(1.0), 0.5);
    color += rim * uRimStrength * mix(albedo, vec3(1.0), 0.35) * 0.5;
  }
  if (gameBody || gameFace) {
    // the other lights (back light, fill, lamps): soft light where they reach, and their rim
    color += albedo * gExtra * 0.45;
    color += gRim * uRimStrength * mix(albedo, vec3(1.0), 0.35) * 0.5;
  }

  if (uKind == 2 && uBlush > 0.001) {
    vec3 p = -vViewPos;
    float r2 = uBlushRadius * uBlushRadius;
    float b = exp(-dot(p - uBlushL, p - uBlushL) / r2) + exp(-dot(p - uBlushR, p - uBlushR) / r2);
    color = mix(color, color * vec3(1.0, 0.62, 0.62) + vec3(0.06, 0.0, 0.012), clamp(b * uBlush, 0.0, 1.0) * 0.75);
  }
  if (uKind != 4) {
    // light from the background: colour cast and level, and a rim from what is behind
    color *= uEnvTint * uEnvLevel;
    float rimW = dot(uEnvRimDir, uEnvRimDir) > 1e-4 ? smoothstep(-0.35, 0.75, dot(normalize(N.xy + 1e-5), normalize(uEnvRimDir))) : 1.0;
    color += uEnvRim * pow(1.0 - ndv, 3.0) * rimW * mix(albedo, vec3(1.0), 0.5);
  }
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  color = mix(vec3(luma), color, uSaturation) * uExposure;
  if (uHighlight >= 0.0 && abs(uHighlight - uSectionId) < 0.5) color = mix(color, vec3(1.0, 0.35, 0.6), 0.45);
  color = mix(color, vec3(0.56, 0.89, 0.85), uFlash * 0.5);
  gl_FragColor = vec4(color, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const outlineVertex = /* glsl */`
${vertexCommon}
attribute vec3 olNormal;
uniform float uWidth;
uniform float uOutlineScale;
uniform float uOutlineOn;
void main() {
  vUv = uv;
  vHide = hide;
  vCol = vcol;
  #include <morphinstance_vertex>
  vec3 objectNormal = olNormal;
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  applyPoke(mvPosition);
  vec3 nV = normalize(normalMatrix * objectNormal);
  float w = uWidth * uOutlineScale * uOutlineOn * vcol.g * 0.0011 * clamp(-mvPosition.z, 0.4, 5.0);
  mvPosition.xyz += nV * w;
  gl_Position = projectionMatrix * mvPosition;
  // Push the outline's depth back (screen position unchanged) by more than the extrusion, so an
  // inner surface's hull (mouth interior, teeth, layered cloth) can't poke through the skin in
  // front of it when the camera is far and the outline is wide. Silhouettes are unaffected.
  vec4 back = projectionMatrix * vec4(mvPosition.xy, mvPosition.z - (w + 0.0003), 1.0);
  gl_Position.z = back.z / back.w * gl_Position.w;
  vViewPos = -mvPosition.xyz;
  vNormalV = nV;
}
`;

const outlineFragment = /* glsl */`
#include <common>
uniform sampler2D map;
uniform float uUseMap;
uniform vec3 uColor;
uniform vec3 uColorTint;
uniform float uExposure;
varying vec2 vUv;
varying float vHide;
varying vec3 vNormalV;
varying vec3 vViewPos;
varying vec4 vCol;
uniform float uOutlineOn;
void main() {
  if (vHide > 0.5 || uOutlineOn < 0.5) discard;
  vec3 c = uUseMap > 0.5 ? texture2D(map, vUv).rgb * uColorTint : uColor;
  gl_FragColor = vec4(c * uExposure, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const toLinear = (c) => (c ? new THREE.Color().setRGB(c.R, c.G, c.B, THREE.LinearSRGBColorSpace) : null);
const clampColor = (c, max = 1) => new THREE.Color(Math.min(c.r, max), Math.min(c.g, max), Math.min(c.b, max));

function classifyMaterial(name, mat) {
  const model = mat?.raw?.Properties?.BasePropertyOverrides?.ShadingModel ?? '';
  if (/ToonHair/i.test(model) || /hair|bangs/i.test(name)) return 1;
  if (/eye/i.test(name)) return 3;
  if (/ToonFace/i.test(model) || /face/i.test(name)) return 2;
  if (!/Toon/i.test(model) && mat && (mat.blendMode === 2 || mat.blendMode === 3)) return 4;
  return 0;
}

export function makeToonMaterial({ name, mat, map, maskMap, sectionId, flash = { value: 0 }, game = null, rigU = null, mark = null }) {
  const kind = classifyMaterial(name, mat);
  const scal = mat?.scalars ?? {};
  const cols = mat?.colors ?? {};
  const blendStr = mat?.raw?.Properties?.BasePropertyOverrides?.BlendMode ?? '';
  let alphaMode = 0;
  if (mat?.blendMode === 1 || /Masked/i.test(blendStr)) alphaMode = 1;
  if (mat?.blendMode === 2 || mat?.blendMode === 3 || /Translucent|Additive/i.test(blendStr)) alphaMode = 2;
  const sub = toLinear(kind === 2 ? (cols.SkinSubsurfaceColor ?? cols.SubsurfaceColor) : cols.SubsurfaceColor);
  const shadowTint = sub ? clampColor(sub).lerp(new THREE.Color(1, 1, 1), 0.15) : new THREE.Color(0.72, 0.72, 0.8);
  const tintC = toLinear(cols.BaseColorTint);
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.lights, {
    map: { value: map },
    maskMap: { value: maskMap ?? null },
    uHasMask: { value: maskMap ? 1 : 0 },
    uTint: { value: tintC ? clampColor(tintC, 1.5) : new THREE.Color(1, 1, 1) },
    uShadowTint: { value: shadowTint },
    uThreshold: { value: Math.min(Math.max((scal.ShadowProcess ?? 0.55) * 0.9, 0.2), 0.8) },
    uSoftness: { value: Math.min(Math.max(scal.ShadowWidth ?? 0.08, 0.02), 0.25) },
    uAlphaMode: { value: alphaMode },
    uAlphaCut: { value: mat?.raw?.Properties?.BasePropertyOverrides?.OpacityMaskClipValue ?? 0.33 },
    uOpacity: { value: scal.OpacityIntensity ?? 1 },
    uKind: { value: kind },
    uSpecPower: { value: Math.max(scal.SpecularPower ?? 12, 2) * 3 },
    uSectionId: { value: sectionId },
  }]);
  // UniformsUtils.merge clones textures; put the shared originals back.
  uniforms.map.value = map;
  uniforms.maskMap.value = maskMap ?? null;
  Object.assign(uniforms, toonGlobals);
  uniforms.uFlash = flash;
  // game shading: extra maps, loaded on demand by gameshade.js (paths in userData.game)
  for (const u of ['uIdMap', 'uHmMap', 'uFtmMap', 'uSdfMap', 'uRampMap', 'uEmMap']) uniforms[u] = { value: null };
  for (const u of ['uHasId', 'uHasHm', 'uHasFtm', 'uHasSdf', 'uHasRamp', 'uHasEm']) uniforms[u] = { value: 0 };
  Object.assign(uniforms, rigU ?? { uFaceFlip: { value: 0 }, uFaceRange: { value: 1 } });
  uniforms.uMarkMap = { value: mark?.map ?? null };
  uniforms.uHasMark = { value: mark ? 1 : 0 };
  uniforms.uMarkXf = { value: new THREE.Vector4(...(mark?.xf ?? [1, 1, 0, 0])) };
  const m = new THREE.ShaderMaterial({
    name, uniforms, vertexShader: toonVertex, fragmentShader: toonFragment, lights: true,
    side: THREE.DoubleSide, transparent: alphaMode === 2, depthWrite: alphaMode !== 2,
  });
  if (alphaMode === 2 && /Additive/i.test(blendStr)) m.blending = THREE.AdditiveBlending;
  m.userData.kind = kind;
  if (game && Object.keys(game.paths).length) m.userData.game = game;
  return m;
}

export function makeOutlineMaterial({ name, ol, map, albedoMap, kind = 0 }) {
  const cols = ol?.colors ?? {};
  const scal = ol?.scalars ?? {};
  const useMap = !!(ol?.switches?.UseMainTex && map);
  const base = toLinear(cols.OutlineColor) ?? new THREE.Color(0.08, 0.06, 0.07);
  const tint = toLinear(cols.OutlineColorTint) ?? new THREE.Color(0.75, 0.75, 0.75);
  const width = ol ? (scal.OutlineClipWidth ?? 1) : 0.8;
  const m = new THREE.ShaderMaterial({
    name: name + '_outline',
    uniforms: {
      map: { value: useMap ? map : albedoMap },
      uUseMap: { value: useMap || (!ol && albedoMap) ? 1 : 0 },
      uColor: { value: base },
      uColorTint: { value: useMap ? tint : new THREE.Color(0.35, 0.3, 0.32) },
      uWidth: { value: width },
      uOutlineScale: toonGlobals.uOutlineScale,
      uOutlineOn: toonGlobals.uOutlineOn,
      uExposure: toonGlobals.uExposure,
      uKind: { value: kind },
      uPokeKind: toonGlobals.uPokeKind,
      uPokeCenter: toonGlobals.uPokeCenter,
      uPokeOffset: toonGlobals.uPokeOffset,
      uPokeRadius: toonGlobals.uPokeRadius,
    },
    vertexShader: outlineVertex, fragmentShader: outlineFragment, side: THREE.BackSide,
  });
  m.userData.baseWidth = width;
  return m;
}
