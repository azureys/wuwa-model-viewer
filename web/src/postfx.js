// Optional post-processing for photos: bloom (soft glow), depth of field, colour filters, vignette,
// chromatic aberration and film grain. When every effect is off the viewer renders straight to the
// screen exactly as before, so the effects cost nothing unless they are turned on.
//
// Pipeline (all in linear colour, the toon shaders write linear values into a render target):
//   scene → [MSAA colour + depth target]
//   bloom:  bright parts → ½ res → mip chain down (¼ … 1/32) → back up with a tent filter
//   DoF:    ½-res "scatter as gather" bokeh blur that never lets the background smear over a
//           sharp (nearer) character, then mixed with the full-res sharp image by circle of confusion
//   final:  [soften edges: FXAA] → DoF mix + bloom + chromatic aberration → sRGB → colour filter, contrast,
//           warmth → vignette, grain
import * as THREE from 'three';

export const FX_DEFAULTS = {
  bloom: false, bloomStrength: 0.6, bloomThreshold: 0.85, bloomRadius: 0.5,
  dof: false, dofBlur: 0.5, dofRange: 0.15,
  filter: 'None', filterAmount: 1, contrast: 1, warmth: 0,
  vignette: 0, aberration: 0, grain: 0,
  smooth: 1, // soften edges (FXAA), 0..1; always on in the app
};

// Colour filters, applied in display (sRGB) space after everything else.
// lift / gain: shadows / highlights tint, fade: raises the blacks (matte look), split: teal-orange split toning.
export const FILTERS = {
  None: { sw: 'linear-gradient(135deg,#d9d9d9,#7a7a7a)' },
  Vivid: { contrast: 1.12, sat: 1.3, sw: 'linear-gradient(135deg,#ff4f8b,#ffd23f 50%,#2ec4ff)' },
  Pastel: { contrast: 0.88, sat: 0.85, fade: 0.07, lift: [0.04, 0.0, 0.05], gain: [1.02, 0.99, 1.03], sw: 'linear-gradient(135deg,#ffd1e8,#c8e7ff)' },
  Dreamy: { contrast: 0.92, sat: 1.05, fade: 0.04, lift: [0.03, 0.0, 0.06], gain: [1.04, 0.98, 1.06], bloomBoost: 1, sw: 'linear-gradient(135deg,#f6c6ff,#b7b2ff 55%,#fff4fb)' },
  Golden: { warmth: 0.35, sat: 1.1, contrast: 1.05, gain: [1.05, 1.0, 0.9], sw: 'linear-gradient(135deg,#ffb347,#ffe29a)' },
  Cool: { warmth: -0.3, sat: 0.95, lift: [0.0, 0.01, 0.04], sw: 'linear-gradient(135deg,#8ecbff,#e3f3ff)' },
  Cinematic: { contrast: 1.15, sat: 0.9, split: 0.6, sw: 'linear-gradient(135deg,#0f5a6e,#e98b4b)' },
  Night: { warmth: -0.45, sat: 0.7, contrast: 1.1, gain: [0.85, 0.92, 1.1], lift: [0.0, 0.01, 0.05], sw: 'linear-gradient(135deg,#0b1640,#5a74c8)' },
  Vintage: { contrast: 0.95, sat: 0.6, fade: 0.08, warmth: 0.2, gain: [1.04, 0.98, 0.86], sw: 'linear-gradient(135deg,#a77b4f,#e9d6b0)' },
  Mono: { sat: 0, contrast: 1.15, sw: 'linear-gradient(135deg,#111,#eee)' },
};

const QUAD_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Bright parts of the image, with a soft knee so the glow fades in instead of switching on.
const PREFILTER_FRAG = /* glsl */`
uniform sampler2D tColor;
uniform vec2 uTexel;
uniform float uThreshold;
varying vec2 vUv;
vec3 tap(vec2 o) { return texture2D(tColor, vUv + o * uTexel).rgb; }
void main() {
  // 4 taps = a 2×2 box of the full-res image per ½-res pixel (stops shimmering on thin highlights)
  vec3 c = (tap(vec2(-0.5, -0.5)) + tap(vec2(0.5, -0.5)) + tap(vec2(-0.5, 0.5)) + tap(vec2(0.5, 0.5))) * 0.25;
  float br = max(c.r, max(c.g, c.b));
  float knee = uThreshold * 0.25 + 1e-4;
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee);
  float w = max(soft, br - uThreshold) / max(br, 1e-4);
  gl_FragColor = vec4(c * w, 1.0);
}`;

// Dual-filter (Kawase) down / up sampling: cheap and wide.
const DOWN_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
  s += texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel).rgb;
  s += texture2D(tSrc, vUv + vec2( 1.0, -1.0) * uTexel).rgb;
  s += texture2D(tSrc, vUv + vec2(-1.0,  1.0) * uTexel).rgb;
  s += texture2D(tSrc, vUv + vec2( 1.0,  1.0) * uTexel).rgb;
  gl_FragColor = vec4(s / 8.0, 1.0);
}`;
const UP_FRAG = /* glsl */`
uniform sampler2D tSrc;   // smaller level, upsampled
uniform sampler2D tBase;  // this level's own downsample
uniform vec2 uTexel;      // texel of tSrc
uniform float uRadius;
varying vec2 vUv;
void main() {
  vec2 d = uTexel;
  vec3 s = texture2D(tSrc, vUv + vec2(-2.0, 0.0) * d).rgb;
  s += texture2D(tSrc, vUv + vec2(2.0, 0.0) * d).rgb;
  s += texture2D(tSrc, vUv + vec2(0.0, -2.0) * d).rgb;
  s += texture2D(tSrc, vUv + vec2(0.0, 2.0) * d).rgb;
  s += texture2D(tSrc, vUv + vec2(-1.0, -1.0) * d).rgb * 2.0;
  s += texture2D(tSrc, vUv + vec2(1.0, -1.0) * d).rgb * 2.0;
  s += texture2D(tSrc, vUv + vec2(-1.0, 1.0) * d).rgb * 2.0;
  s += texture2D(tSrc, vUv + vec2(1.0, 1.0) * d).rgb * 2.0;
  gl_FragColor = vec4(texture2D(tBase, vUv).rgb + s / 12.0 * uRadius, 1.0);
}`;

const DEPTH_COMMON = /* glsl */`
uniform sampler2D tDepth;
uniform float uNear, uFar, uFocus, uRange, uAperture;
float viewZ(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  return (uNear * uFar) / ((uFar - uNear) * d - uFar); // negative, perspective camera
}
// circle of confusion, 0 = sharp … 1 = the largest blur
float coc(float z) {
  float dist = -z;
  float off = max(abs(dist - uFocus) - uRange * uFocus, 0.0);
  return clamp(off / max(dist, 1e-3) * uAperture, 0.0, 1.0);
}`;

// Golden-angle spiral gather at ½ res (after Dennis Gustafsson's single-pass bokeh). Samples that are
// farther than the pixel can only blur as much as the pixel itself, so a blurred background never
// smears over a sharp character in front of it.
const DOF_SAMPLES = 36;
const DOF_FRAG = /* glsl */`
uniform sampler2D tColor;
uniform vec2 uMaxRadius; // largest blur radius in UV units (x, y)
${DEPTH_COMMON}
varying vec2 vUv;
void main() {
  float z0 = viewZ(vUv);
  float c0 = coc(z0);
  vec4 col = texture2D(tColor, vUv);
  float tot = 1.0;
  for (int i = 1; i < ${DOF_SAMPLES}; i++) {
    float fi = float(i);
    float r = sqrt(fi / ${DOF_SAMPLES}.0);
    float a = fi * 2.39996323;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uMaxRadius;
    float z = viewZ(uv);
    float c = coc(z);
    if (z < z0) c = min(c, c0 * 2.0); // farther than the centre pixel
    float m = smoothstep(r - 0.06, r + 0.06, c);
    col += mix(col / tot, texture2D(tColor, uv), m);
    tot += 1.0;
  }
  gl_FragColor = col / tot;
}`;

const FINAL_FRAG = /* glsl */`
uniform sampler2D tColor;
uniform sampler2D tBlur;
uniform sampler2D tBloom;
uniform vec2 uRes;
uniform float uBloomStrength;
uniform float uAberration;
uniform float uFilterAmount, uContrast, uWarmth, uSat, uFade, uSplit;
uniform vec3 uLift, uGain;
uniform float uVignette, uGrain, uTime;
uniform float uSmooth;
${DEPTH_COMMON}
varying vec2 vUv;

#ifdef USE_SMOOTH
// Soften edges: FXAA. Finds edges by the contrast of the 4 diagonal neighbours and blurs only along them,
// so jagged edges of see-through hair, thin outlines and far-away silhouettes get smooth while flat areas
// and texture detail stay as they are. uSmooth blends it in (0 = off, 1 = full FXAA).
float fxLuma(vec4 c) { return sqrt(max(dot(c.rgb, vec3(0.299, 0.587, 0.114)), 0.0)) + c.a * 0.25; }
vec4 softened(vec2 uv) {
  vec2 px = 1.0 / uRes;
  vec4 cM = texture2D(tColor, uv);
  float lM = fxLuma(cM);
  float lNW = fxLuma(texture2D(tColor, uv + vec2(-1.0, -1.0) * px)), lNE = fxLuma(texture2D(tColor, uv + vec2(1.0, -1.0) * px));
  float lSW = fxLuma(texture2D(tColor, uv + vec2(-1.0, 1.0) * px)), lSE = fxLuma(texture2D(tColor, uv + vec2(1.0, 1.0) * px));
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE))), lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(0.04, lMax * 0.15)) return cM; // no edge here
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -8.0, 8.0) * px;
  vec4 a = 0.5 * (texture2D(tColor, uv + dir * (1.0 / 3.0 - 0.5)) + texture2D(tColor, uv + dir * (2.0 / 3.0 - 0.5)));
  vec4 b = a * 0.5 + 0.25 * (texture2D(tColor, uv - dir * 0.5) + texture2D(tColor, uv + dir * 0.5));
  float lB = fxLuma(b);
  return mix(cM, (lB < lMin || lB > lMax) ? a : b, uSmooth);
}
#endif

vec4 sceneAt(vec2 uv) {
#ifdef USE_SMOOTH
  vec4 c = softened(uv);
#else
  vec4 c = texture2D(tColor, uv);
#endif
#ifdef USE_DOF
  float k = smoothstep(0.02, 0.12, coc(viewZ(uv)));
  c = mix(c, texture2D(tBlur, uv), k);
#endif
#ifdef USE_BLOOM
  vec3 b = texture2D(tBloom, uv).rgb * uBloomStrength;
  c.rgb += b;
  c.a = max(c.a, clamp(max(b.r, max(b.g, b.b)), 0.0, 1.0));
#endif
  return c;
}
vec3 toSRGB(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec4 c;
#ifdef USE_ABERRATION
  vec2 d = (vUv - 0.5) * uAberration * 0.012;
  c = sceneAt(vUv);
  c.r = sceneAt(vUv + d).r;
  c.b = sceneAt(vUv - d).b;
#else
  c = sceneAt(vUv);
#endif
  float a = c.a;
  // premultiplied (transparent background): grade the straight colour
  vec3 col = toSRGB(a > 1e-4 ? c.rgb / max(a, 1e-4) : c.rgb);
#ifdef USE_GRADE
  vec3 g = col;
  g = mix(vec3(0.5), g, uContrast);
  g += vec3(uWarmth, uWarmth * 0.2, -uWarmth) * 0.12;
  float l = dot(clamp(g, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
  g = mix(vec3(l), g, uSat);
  g = g * uGain + uLift * (1.0 - g);
  if (uSplit > 0.0) {
    vec3 shadowTone = vec3(-0.06, 0.03, 0.08), highTone = vec3(0.08, 0.02, -0.07);
    g += mix(shadowTone, highTone, smoothstep(0.2, 0.8, l)) * uSplit;
  }
  g = uFade + g * (1.0 - uFade);
  col = mix(col, clamp(g, 0.0, 1.0), uFilterAmount);
#endif
#ifdef USE_VIGNETTE
  vec2 v = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float vig = smoothstep(0.35, 1.15, length(v) * 1.25);
  col *= 1.0 - vig * uVignette;
#endif
#ifdef USE_GRAIN
  float n = hash(vUv * uRes + fract(uTime) * 61.0) - 0.5;
  col += n * uGrain * 0.12 * (1.0 - 0.6 * col);
#endif
  col = clamp(col, 0.0, 1.0);
  gl_FragColor = vec4(col * a, a); // the canvas expects premultiplied alpha
}`;

function passMaterial(frag, uniforms, defines = {}) {
  return new THREE.ShaderMaterial({ uniforms, defines, vertexShader: QUAD_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
}

export class PostFX {
  constructor(renderer) {
    this.renderer = renderer;
    this.settings = { ...FX_DEFAULTS };
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene().add(this.quad);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const ext = renderer.extensions;
    // Half float keeps highlights above 1 for the glow and avoids banding in dark gradients.
    // Very old GPUs without float render targets fall back to 8 bits.
    this.type = renderer.capabilities.isWebGL2 && (ext.has('EXT_color_buffer_half_float') || ext.has('EXT_color_buffer_float')) ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.size = new THREE.Vector2();
    this.targets = null;
    this.time = 0;
    const depthU = () => ({ tDepth: { value: null }, uNear: { value: 0.05 }, uFar: { value: 200 }, uFocus: { value: 4 }, uRange: { value: 0.15 }, uAperture: { value: 1 } });
    this.prefilter = passMaterial(PREFILTER_FRAG, { tColor: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0.7 } });
    this.down = passMaterial(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.up = passMaterial(UP_FRAG, { tSrc: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: 1 } });
    this.dofMat = passMaterial(DOF_FRAG, { tColor: { value: null }, uMaxRadius: { value: new THREE.Vector2() }, ...depthU() });
    this.final = passMaterial(FINAL_FRAG, {
      tColor: { value: null }, tBlur: { value: null }, tBloom: { value: null }, uRes: { value: new THREE.Vector2() },
      uBloomStrength: { value: 0.6 }, uAberration: { value: 0 },
      uFilterAmount: { value: 1 }, uContrast: { value: 1 }, uWarmth: { value: 0 }, uSat: { value: 1 }, uFade: { value: 0 }, uSplit: { value: 0 },
      uLift: { value: new THREE.Vector3() }, uGain: { value: new THREE.Vector3(1, 1, 1) },
      uVignette: { value: 0 }, uGrain: { value: 0 }, uTime: { value: 0 }, uSmooth: { value: 0 },
      ...depthU(),
    });
    // the DoF pass and the final mix share the depth settings
    for (const k of ['tDepth', 'uNear', 'uFar', 'uFocus', 'uRange', 'uAperture']) this.final.uniforms[k] = this.dofMat.uniforms[k];
    this.defineKey = '';
  }

  set(settings) { Object.assign(this.settings, settings); }
  get grading() {
    const s = this.settings;
    return s.filter !== 'None' || s.contrast !== 1 || s.warmth !== 0;
  }
  // true when at least one effect changes the image
  get active() {
    const s = this.settings;
    return s.bloom || s.dof || this.grading || s.vignette > 0 || s.aberration > 0 || s.grain > 0 || s.smooth > 0;
  }

  ensureTargets(w, h) {
    if (this.targets && this.size.x === w && this.size.y === h) return;
    this.disposeTargets();
    this.size.set(w, h);
    const rt = (tw, th, extra = {}) => new THREE.WebGLRenderTarget(Math.max(1, tw), Math.max(1, th), {
      type: this.type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...extra,
    });
    // MSAA keeps the toon outline as smooth as the direct render; skipped for huge screenshots (they are
    // supersampled anyway and 4× samples of an 8K image would not fit in a phone's memory)
    const samples = this.renderer.capabilities.isWebGL2 && w * h < 2.5e6 ? 4 : 0;
    const scene = rt(w, h, { depthBuffer: true, samples });
    scene.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    const mips = [];
    for (let i = 0, mw = hw, mh = hh; i < 5 && mw >= 4 && mh >= 4; i++, mw = Math.ceil(mw / 2), mh = Math.ceil(mh / 2)) {
      mips.push({ down: rt(mw, mh), up: rt(mw, mh) });
    }
    this.targets = { scene, bright: rt(hw, hh), mips, dof: rt(hw, hh) };
  }
  disposeTargets() {
    if (!this.targets) return;
    const t = this.targets;
    t.scene.depthTexture?.dispose(); t.scene.dispose(); t.bright.dispose(); t.dof.dispose();
    for (const m of t.mips) { m.down.dispose(); m.up.dispose(); }
    this.targets = null;
  }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  updateDefines() {
    const s = this.settings, d = {};
    if (s.bloom) d.USE_BLOOM = '';
    if (s.dof) d.USE_DOF = '';
    if (this.grading) d.USE_GRADE = '';
    if (s.vignette > 0) d.USE_VIGNETTE = '';
    if (s.aberration > 0) d.USE_ABERRATION = '';
    if (s.grain > 0) d.USE_GRAIN = '';
    if (s.smooth > 0) d.USE_SMOOTH = '';
    const key = Object.keys(d).join();
    if (key !== this.defineKey) { this.defineKey = key; this.final.defines = d; this.final.needsUpdate = true; }
  }

  // Renders scene through the effects into the current canvas. focus: distance from the camera to keep sharp.
  render(scene, camera, { focus = 4, dt = 0 } = {}) {
    const r = this.renderer, s = this.settings;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    this.ensureTargets(size.x, size.y);
    const t = this.targets;
    this.time += dt;
    this.updateDefines();

    r.setRenderTarget(t.scene);
    r.render(scene, camera);

    const fl = FILTERS[s.filter] ?? FILTERS.None;
    if (s.bloom) {
      this.prefilter.uniforms.tColor.value = t.scene.texture;
      this.prefilter.uniforms.uTexel.value.set(1 / t.scene.width, 1 / t.scene.height);
      this.prefilter.uniforms.uThreshold.value = s.bloomThreshold * (fl.bloomBoost ? 0.8 : 1);
      this.pass(this.prefilter, t.bright);
      let src = t.bright;
      for (const m of t.mips) {
        this.down.uniforms.tSrc.value = src.texture;
        this.down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        this.pass(this.down, m.down);
        src = m.down;
      }
      // back up: each level = its own downsample + the blurred smaller level
      let up = t.mips[t.mips.length - 1].down;
      for (let i = t.mips.length - 2; i >= 0; i--) {
        const m = t.mips[i];
        this.up.uniforms.tSrc.value = up.texture;
        this.up.uniforms.tBase.value = m.down.texture;
        this.up.uniforms.uTexel.value.set(1 / up.width, 1 / up.height);
        this.up.uniforms.uRadius.value = 0.5 + s.bloomRadius;
        this.pass(this.up, m.up);
        up = m.up;
      }
      this.final.uniforms.tBloom.value = up.texture;
      // every level adds its own light: divide by the total weight so "Glow size" changes the spread, not the brightness
      const R = this.up.uniforms.uRadius.value;
      let norm = 0;
      for (let i = 0; i < t.mips.length; i++) norm += R ** i;
      this.final.uniforms.uBloomStrength.value = s.bloomStrength * (fl.bloomBoost ? 1.4 : 1) / norm;
    }

    const du = this.dofMat.uniforms;
    du.tDepth.value = t.scene.depthTexture;
    du.uNear.value = camera.near; du.uFar.value = camera.far;
    du.uFocus.value = focus;
    du.uRange.value = s.dofRange;
    du.uAperture.value = 0.6 + s.dofBlur * 5;
    if (s.dof) {
      du.tColor.value = t.scene.texture;
      // radius scales with the screen height so a photo looks the same at any resolution
      const rad = 0.008 + s.dofBlur * 0.03;
      du.uMaxRadius.value.set(rad * size.y / size.x, rad);
      this.pass(this.dofMat, t.dof);
      this.final.uniforms.tBlur.value = t.dof.texture;
    }

    const u = this.final.uniforms;
    u.tColor.value = t.scene.texture;
    u.uRes.value.copy(size);
    u.uAberration.value = s.aberration;
    u.uFilterAmount.value = s.filterAmount;
    u.uContrast.value = (fl.contrast ?? 1) * s.contrast;
    u.uWarmth.value = (fl.warmth ?? 0) + s.warmth;
    u.uSat.value = fl.sat ?? 1;
    u.uFade.value = fl.fade ?? 0;
    u.uSplit.value = fl.split ?? 0;
    u.uLift.value.fromArray(fl.lift ?? [0, 0, 0]);
    u.uGain.value.fromArray(fl.gain ?? [1, 1, 1]);
    u.uVignette.value = s.vignette;
    u.uGrain.value = s.grain;
    u.uSmooth.value = Math.min(1, s.smooth);
    u.uTime.value = this.time;
    this.pass(this.final, null);
  }

  dispose() { this.disposeTargets(); }
}
