// Scene backgrounds. One list drives the Scene tab dropdown and the photo mode strip.
//   shader: animated, a small fragment shader drawn behind the model (every scene except the plain ones)
//   color:  a plain colour
//   none:   transparent (the page shows a checkerboard, screenshots keep the alpha)
//   image:  a picture the user added (userbgs.js), e.g. a screenshot from the game's photo mode, shown
//           filling the screen (cropped, never stretched)
//   env:    a 360° photo from Poly Haven (environments.js), seen from the camera: it turns as the camera
//           orbits, can be blurred, turned and brightened, and can be projected onto the ground so the
//           character stands on it
//
// Animated scenes are cheap on phones: the shader is rendered into a low-resolution target (longest side at
// most BG_MAX_SIZE px) at most BG_FPS times a second, and that image is stretched over the screen behind the
// model. The scenes are soft (gradients, fog, glows), so the lower resolution is not visible. Screenshots
// render the background once more at full resolution.
import * as THREE from 'three';
import { ENVIRONMENTS, ENV_SITE } from './environments.js';

const BG_MAX_SIZE = 1280;
const BG_FPS = 30;

// ---------------------------------------------------------------- shared GLSL
const COMMON = /* glsl */`
precision highp float;
uniform float uTime;
uniform vec2 uRes;
varying vec2 vUv;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = rot(0.6) * p * 2.03 + 11.7; a *= 0.5; }
  return v;
}
float fbm5(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = rot(0.6) * p * 2.03 + 11.7; a *= 0.5; }
  return v;
}
// one layer of stars on a grid of cells, each cell holding at most one twinkling star
vec3 stars(vec2 p, float scale, float density, float t) {
  vec2 g = p * scale, id = floor(g), f = fract(g) - 0.5;
  float h = hash(id);
  if (h > density) return vec3(0.0);
  vec2 o = vec2(hash(id + 3.1), hash(id + 7.7)) - 0.5;
  float d = length(f - o * 0.7);
  float tw = 0.55 + 0.45 * sin(t * (1.0 + 2.0 * hash(id + 1.3)) + h * 40.0);
  float core = smoothstep(0.12, 0.0, d) + 0.3 * smoothstep(0.32, 0.0, d) * smoothstep(0.035, 0.0, min(abs(f.x - o.x * 0.7), abs(f.y - o.y * 0.7)));
  vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.9, 0.78), hash(id + 9.2));
  return tint * core * tw;
}
float vignette(vec2 uv, float k) { return 1.0 - k * pow(length((uv - 0.5) * vec2(1.1, 0.9)), 2.2); }

vec3 scene(vec2 uv, vec2 p, float aspect, float t);

void main() {
  float aspect = uRes.x / uRes.y;
  vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);
  vec3 col = scene(vUv, p, aspect, uTime);
  col += (hash(gl_FragCoord.xy + fract(uTime * 7.0)) - 0.5) / 255.0; // dither: no banding in dark gradients
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// Every scene is `vec3 scene(uv, p, aspect, t)`: uv is 0..1 (y up), p is centred and aspect-corrected
// (x in ±aspect/2, y in ±0.5), t is seconds. Colours are display (sRGB) values.
const SCENES = {};

// Studio: the classic slate gradient, alive: a slow soft key light and out-of-focus specks drifting up.
SCENES.studio = /* glsl */`
vec3 bokeh(vec2 p, float scale, float t, float seed, vec3 tint) {
  vec2 g = p * scale + vec2(sin(t * 0.03 + seed) * 0.5, -t * 0.035);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > 0.4) return vec3(0.0);
  vec2 o = (vec2(hash(id + seed + 1.3), hash(id + seed + 2.9)) - 0.5) * 0.3;
  float r = 0.12 + 0.12 * hash(id + seed + 5.1);
  float d = length(f - o);
  float disc = smoothstep(r, r - 0.03, d) * (0.65 + 0.35 * smoothstep(r * 0.4, r, d));
  float pulse = 0.6 + 0.4 * sin(t * 0.4 + h * 30.0);
  return tint * disc * pulse;
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.071, 0.078, 0.110), vec3(0.227, 0.255, 0.341), smoothstep(0.0, 1.0, uv.y));
  vec2 lp = vec2(0.28 * sin(t * 0.05), 0.22 + 0.06 * cos(t * 0.07));
  col += vec3(0.16, 0.19, 0.30) * exp(-dot(p - lp, p - lp) * 4.0) * 0.55;
  col += vec3(0.10, 0.08, 0.16) * exp(-dot(p + lp * 0.8, p + lp * 0.8) * 6.0) * 0.4;
  col += bokeh(p, 3.2, t, 1.0, vec3(0.55, 0.65, 0.95)) * 0.07;
  col += bokeh(p, 5.5, t * 1.3, 7.0, vec3(0.75, 0.65, 1.0)) * 0.05;
  vec2 dp = p * 26.0 + vec2(0.0, -t * 0.25);
  vec2 did = floor(dp), df = fract(dp) - 0.5;
  float dh = hash(did + 3.0);
  if (dh < 0.08) col += vec3(0.8, 0.85, 1.0) * smoothstep(0.12, 0.0, length(df)) * (0.5 + 0.5 * sin(t + dh * 70.0)) * 0.12;
  return col * vignette(uv, 0.35);
}`;

// Nebula: soft black space with slowly swirling blue and sea-green gas, dark dust and twinkling stars.
SCENES.nebula = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec2 q = p * 1.5 + vec2(0.0, 0.08);
  float s = t * 0.015;
  vec2 w = vec2(fbm(q + vec2(0.0, s)), fbm(q + vec2(5.2, 1.3) - s));
  vec2 w2 = vec2(fbm(q + 2.0 * w + vec2(1.7, 9.2) + s * 0.7), fbm(q + 2.0 * w + vec2(8.3, 2.8) - s * 0.5));
  float n = fbm5(q + 2.4 * w2);
  vec3 col = vec3(0.006, 0.010, 0.018);
  float dens = smoothstep(0.15, 0.8, n);
  float hue = smoothstep(0.4, 0.68, w2.y + 0.25 * p.y + 0.1 * sin(t * 0.05)); // blue clouds drifting into green ones
  vec3 gas = mix(vec3(0.04, 0.11, 0.27), vec3(0.09, 0.34, 0.26), hue);
  gas = mix(gas, vec3(0.05, 0.25, 0.30), smoothstep(0.3, 0.0, abs(hue - 0.5)) * 0.6); // teal where they meet
  col += gas * pow(dens, 1.1) * 2.2;
  col += mix(vec3(0.30, 0.55, 0.78), vec3(0.42, 0.80, 0.62), hue) * pow(smoothstep(0.5, 0.88, n), 2.5) * 0.9; // bright wisps
  float dust = fbm(q * 2.6 - w2 * 1.3 + 3.0 + s);
  col *= mix(0.45, 1.0, smoothstep(0.3, 0.6, dust));
  // a glowing heart behind the character
  col += vec3(0.08, 0.20, 0.24) * exp(-dot(p - vec2(0.05, 0.12), p - vec2(0.05, 0.12)) * 5.0) * smoothstep(0.3, 0.8, n) * 0.8;
  vec2 sp = uv * vec2(aspect, 1.0);
  col += stars(sp, 150.0, 0.25, t * 1.3) * 0.45;
  col += stars(sp + 3.7, 70.0, 0.15, t) * 0.7;
  col += stars(sp + 9.1, 24.0, 0.07, t * 0.8) * vec3(0.8, 1.0, 0.95) * 1.1;
  return col * vignette(uv, 0.5);
}`;

// Galaxy: a tilted spiral galaxy in deep blue space: warm core, cyan-blue arms with violet dust, drifting
// nebula, twinkling stars and slow sparkles.
SCENES.galaxy = /* glsl */`
vec3 scene(vec2 uv, vec2 p0, float aspect, float t) {
  vec2 p = p0 - vec2(0.0, 0.06);
  vec3 col = mix(vec3(0.035, 0.05, 0.12), vec3(0.01, 0.012, 0.035), smoothstep(-0.6, 0.7, uv.y));
  col += vec3(0.05, 0.03, 0.10) * smoothstep(0.5, 0.0, uv.y);
  float neb = fbm5(p * 2.2 + vec2(t * 0.012, -t * 0.008));
  float neb2 = fbm(p * 4.0 - vec2(t * 0.01, 0.0) + 5.0);
  col += vec3(0.10, 0.06, 0.22) * pow(neb, 2.5) * 1.6;
  col += vec3(0.02, 0.12, 0.20) * pow(neb2, 3.0) * 1.2;
  vec2 q = rot(0.32) * p;
  q.y /= 0.38;
  float r = length(q);
  float a = atan(q.y, q.x) - t * 0.035;
  float logr = log(max(r, 1e-3));
  float spiral = a - logr * 3.2;
  float arms = pow(0.5 + 0.5 * cos(2.0 * spiral), 2.5);
  vec2 polar = vec2(spiral * 1.6, logr * 3.0);
  float dust = fbm5(polar * 1.7 + vec2(0.0, t * 0.02));
  float clump = fbm(q * 9.0 + vec2(t * 0.03, 0.0));
  float disc = exp(-r * 3.2);
  float body = disc * (0.35 + 1.4 * arms * (0.55 + 0.9 * dust));
  vec3 armCol = mix(vec3(0.25, 0.55, 1.0), vec3(0.55, 0.95, 1.0), arms);
  armCol = mix(armCol, vec3(0.75, 0.45, 1.0), smoothstep(0.25, 0.65, r) * 0.6);
  col += armCol * body * 0.7;
  col -= vec3(0.10, 0.08, 0.05) * disc * smoothstep(0.55, 0.85, dust) * (1.0 - arms) * 1.4;
  col += vec3(0.7, 0.9, 1.0) * disc * arms * pow(clump, 6.0) * 6.0;
  col += vec3(1.0, 0.93, 0.8) * exp(-r * r * 90.0) * 1.3;
  col += vec3(1.0, 0.85, 0.65) * exp(-r * r * 14.0) * 0.45;
  col += vec3(0.4, 0.6, 1.0) * exp(-r * 1.6) * 0.12;
  vec2 sp = uv * vec2(aspect, 1.0);
  col += stars(sp, 140.0, 0.30, t * 1.3) * 0.55;
  col += stars(sp + 3.7, 70.0, 0.18, t) * 0.8;
  col += stars(sp + 9.1, 26.0, 0.10, t * 0.8) * 1.2;
  vec2 dp = sp * 9.0 + vec2(0.0, -t * 0.12);
  vec2 did = floor(dp), df = fract(dp) - 0.5;
  float dh = hash(did + 17.0);
  if (dh < 0.12) {
    vec2 o = vec2(hash(did + 2.0), hash(did + 5.0)) - 0.5;
    col += vec3(0.6, 0.85, 1.0) * smoothstep(0.08, 0.0, length(df - o * 0.6)) * (0.5 + 0.5 * sin(t * 2.0 + dh * 60.0)) * 0.7;
  }
  return max(col, 0.0) * vignette(uv, 0.45);
}`;

// Sakura: a pale pink spring sky under blurred blossom canopies, petals tumbling down in three depths.
SCENES.sakura = /* glsl */`
vec4 petals(vec2 sp, float scale, float speed, float t, float seed, float size, float blur, float density) {
  vec2 g = sp * scale;
  g += vec2(-t * speed * 0.45 + sin(t * 0.15 + seed) * 0.6, t * speed);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > density) return vec4(0.0);
  float ph = h * 50.0;
  vec2 o = (vec2(hash(id + seed + 1.7), hash(id + seed + 4.1)) - 0.5) * 0.36;
  o.x += sin(t * (0.7 + h) + ph) * 0.07;
  vec2 q = rot(t * (0.5 + h) * (fract(h * 7.0) < 0.5 ? 1.0 : -1.0) + ph) * (f - o);
  float flip = 0.3 + 0.7 * abs(sin(t * (0.6 + h * 0.8) + ph)); // tumbling in 3D
  q.x /= flip;
  q /= size;
  // petal: rounded, narrowing to a point at the base, with a small notch at the tip
  float d = length(vec2(q.x * (1.0 + 0.9 * max(-q.y, 0.0)) * 1.35, q.y));
  float notch = smoothstep(0.12, 0.22 + blur * 0.5, length(q - vec2(0.0, 0.98)));
  float a = smoothstep(1.0, 1.0 - blur, d) * notch;
  vec3 c = mix(vec3(0.98, 0.66, 0.78), vec3(1.0, 0.95, 0.97), smoothstep(-0.9, 0.5, q.y)); // deeper pink at the base
  c *= 0.82 + 0.18 * flip;
  return vec4(c, a);
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.78, 0.64, 0.84), vec3(0.99, 0.80, 0.87), smoothstep(0.0, 0.6, uv.y));
  col = mix(col, vec3(1.0, 0.90, 0.93), smoothstep(0.65, 1.0, uv.y) * 0.6);
  col += vec3(1.0, 0.96, 0.93) * exp(-dot(p - vec2(0.0, 0.25), p - vec2(0.0, 0.25)) * 5.0) * 0.12; // soft sunlight
  // out-of-focus blossoms: pink discs, denser towards the top
  for (int i = 0; i < 2; i++) {
    float fi = float(i);
    vec2 bp = p * (3.0 + fi * 2.5) + vec2(t * 0.015 * (1.0 + fi) + fi * 4.0, sin(t * 0.1 + fi) * 0.1);
    vec2 bid = floor(bp), bf = fract(bp) - 0.5;
    float bh = hash(bid + 31.0 + fi * 7.0);
    float r = 0.18 + 0.12 * hash(bid + 9.0 + fi);
    float disc = smoothstep(r, r - 0.05, length(bf - (vec2(hash(bid + 2.0), hash(bid + 6.0)) - 0.5) * 0.3));
    vec3 bc = mix(vec3(0.96, 0.55, 0.72), vec3(1.0, 0.92, 0.95), hash(bid + 4.0 + fi));
    col = mix(col, bc, disc * step(bh, 0.45) * smoothstep(0.2, 0.9, uv.y) * (0.55 - fi * 0.2) * (0.75 + 0.25 * sin(t * 0.4 + bh * 40.0)));
  }
  vec2 sp = uv * vec2(aspect, 1.0);
  vec4 pf = petals(sp + 7.0, 13.0, 0.55, t, 3.0, 0.11, 0.35, 0.45);
  col = mix(col, mix(col, pf.rgb, 0.55), pf.a);
  vec4 pm = petals(sp + 1.3, 7.0, 0.42, t, 11.0, 0.15, 0.22, 0.5);
  col = mix(col, pm.rgb, pm.a * 0.92);
  vec4 pn = petals(sp, 3.6, 0.32, t, 23.0, 0.17, 0.5, 0.35);
  col = mix(col, pn.rgb * 1.02, pn.a * 0.8);
  return col * vignette(uv, 0.18);
}`;

// Aurora: green and violet curtains rippling over dark mountains under a starry sky.
SCENES.aurora = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.03, 0.10, 0.13), vec3(0.008, 0.015, 0.045), smoothstep(0.15, 0.95, uv.y));
  vec2 sp = uv * vec2(aspect, 1.0);
  col += stars(sp, 120.0, 0.25, t * 1.2) * 0.55 * smoothstep(0.2, 0.5, uv.y);
  col += stars(sp + 5.0, 45.0, 0.12, t) * 0.9 * smoothstep(0.2, 0.5, uv.y);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float x = p.x * (1.3 + fi * 0.35) + fi * 3.7;
    float c = 0.50 + fi * 0.11 + 0.07 * sin(x * 1.6 + t * 0.09 + fi * 2.0) + 0.12 * (fbm(vec2(x * 0.8, t * 0.04 + fi * 5.0)) - 0.5);
    float d = uv.y - c;
    float edge = smoothstep(-0.02, 0.012, d);
    float fall = exp(-max(d, 0.0) * (4.5 + fi * 2.0));
    float rays = 0.35 + 0.65 * noise(vec2(x * 13.0 + sin(t * 0.25 + fi) * 1.5, t * 0.22 + fi * 9.0));
    rays *= 0.55 + 0.45 * noise(vec2(x * 38.0 - t * 0.3, fi));
    float wave = 0.65 + 0.35 * sin(x * 3.0 - t * 0.5 + fi);
    vec3 a = mix(vec3(0.12, 0.95, 0.58), vec3(0.50, 0.32, 1.0), smoothstep(0.03, 0.32, d));
    a = mix(a, vec3(0.2, 0.75, 1.0), fi * 0.25);
    col += a * edge * fall * rays * wave * (0.62 - fi * 0.15);
    col += vec3(0.15, 0.8, 0.5) * exp(-abs(d) * 30.0) * 0.18 * rays * wave;
  }
  // mountains, a far misty ridge and a dark near one
  float r1 = 0.24 + 0.09 * fbm(vec2(p.x * 1.4, 2.0)) + 0.035 * sin(p.x * 2.2 + 1.0);
  col = mix(col, vec3(0.03, 0.07, 0.09), smoothstep(r1 + 0.004, r1 - 0.004, uv.y) * 0.9);
  float r2 = 0.13 + 0.08 * fbm(vec2(p.x * 2.6, 7.0));
  col = mix(col, vec3(0.006, 0.014, 0.022), smoothstep(r2 + 0.004, r2 - 0.004, uv.y));
  col += vec3(0.04, 0.12, 0.10) * smoothstep(0.1, 0.0, abs(uv.y - r1)) * 0.35; // glow on the far ridge
  return col * vignette(uv, 0.4);
}`;

// Moonlit sea: a big moon over a calm night sea, thin clouds drifting and its light glittering on the waves.
SCENES.moonsea = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float hz = 0.34;
  vec2 mp = vec2(0.22 * min(aspect, 1.4), 0.30);
  float md = length(p - mp);
  vec3 col = mix(vec3(0.16, 0.16, 0.32), vec3(0.015, 0.025, 0.08), smoothstep(hz, 1.0, uv.y));
  col += vec3(0.25, 0.28, 0.45) * exp(-md * 5.0) * 0.45;
  vec2 sp = uv * vec2(aspect, 1.0);
  col += stars(sp, 110.0, 0.22, t * 1.1) * 0.5 * smoothstep(hz + 0.05, hz + 0.3, uv.y) * smoothstep(0.08, 0.3, md);
  // moon
  float m = smoothstep(0.062, 0.058, md);
  float mare = fbm((p - mp) * 30.0 + 4.0);
  col = mix(col, vec3(0.98, 0.96, 0.88) - vec3(0.12, 0.12, 0.08) * smoothstep(0.45, 0.7, mare), m);
  col += vec3(0.9, 0.9, 1.0) * exp(-max(md - 0.06, 0.0) * 28.0) * 0.35 * (1.0 - m);
  // clouds
  float cl = fbm(vec2(p.x * 2.2 + t * 0.012, uv.y * 7.0) + 2.0);
  float band = smoothstep(0.45, 0.75, cl) * smoothstep(hz + 0.05, hz + 0.22, uv.y) * smoothstep(0.95, 0.6, uv.y);
  col = mix(col, vec3(0.30, 0.30, 0.48) + vec3(0.5) * exp(-md * 6.0), band * 0.55);
  // sea
  if (uv.y < hz) {
    float depth = hz - uv.y;
    float z = 1.0 / (depth + 0.02);
    vec2 wp = vec2(p.x * z * 0.9, z * 0.9 + t * 0.35);
    float wv = noise(wp * vec2(2.0, 0.6)) * 0.6 + noise(wp * vec2(5.0, 1.4) + 3.0) * 0.4;
    vec3 sea = mix(vec3(0.07, 0.09, 0.20), vec3(0.008, 0.015, 0.045), smoothstep(0.0, hz, depth));
    sea += vec3(0.10, 0.12, 0.22) * wv * (1.0 - smoothstep(0.0, hz, depth)) * 0.6;
    float width = 0.025 + depth * 0.55;
    float path = exp(-pow((p.x - mp.x) / width, 2.0));
    float glint = smoothstep(0.62, 0.9, noise(vec2(p.x * 90.0 / (depth * 5.0 + 0.3), uv.y * 260.0 / (depth * 6.0 + 0.4) + t * 1.2)));
    glint *= 0.5 + 0.5 * sin(t * 3.0 + p.x * 40.0 + uv.y * 300.0);
    sea += vec3(0.85, 0.88, 1.0) * path * (0.12 + glint * 0.9);
    sea += vec3(0.45, 0.5, 0.75) * exp(-depth * 60.0) * 0.4; // haze at the horizon
    col = mix(col, sea, smoothstep(0.0, 0.003, depth));
  }
  return col * vignette(uv, 0.4);
}`;

// Lanterns: violet dusk over a warm horizon, glowing paper lanterns rising slowly.
SCENES.lanterns = /* glsl */`
vec3 lanterns(vec2 sp, float scale, float speed, float t, float seed, float size, float density) {
  vec2 g = sp * scale + vec2(sin(t * 0.1 + seed) * 0.3, -t * speed);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > density) return vec3(0.0);
  vec2 o = (vec2(hash(id + seed + 1.1), hash(id + seed + 2.2)) - 0.5) * 0.3;
  o.x += sin(t * 0.6 + h * 30.0) * 0.04;
  vec2 q = rot(sin(t * 0.8 + h * 20.0) * 0.12) * (f - o) / size;
  float box = length(max(abs(q) - vec2(0.42, 0.62) * (1.0 - 0.15 * q.y), 0.0)) - 0.22;
  float body = smoothstep(0.06, -0.04, box);
  float flick = 0.85 + 0.15 * sin(t * 9.0 + h * 50.0) * sin(t * 5.3 + h * 20.0);
  vec3 c = mix(vec3(1.0, 0.82, 0.48), vec3(0.95, 0.38, 0.12), smoothstep(-0.8, 0.9, q.y));
  vec3 lamp = c * body * (0.75 + 0.35 * smoothstep(0.6, -0.8, q.y)) * flick;
  lamp += vec3(1.0, 0.55, 0.2) * exp(-length(q * vec2(1.0, 0.8)) * 2.6) * 0.55 * flick;
  return lamp;
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.95, 0.52, 0.32), vec3(0.42, 0.16, 0.36), smoothstep(0.0, 0.38, uv.y));
  col = mix(col, vec3(0.07, 0.05, 0.18), smoothstep(0.3, 1.0, uv.y));
  col += vec3(1.0, 0.6, 0.3) * exp(-dot(p - vec2(0.0, -0.55), p - vec2(0.0, -0.55)) * 4.0) * 0.35;
  float cl = fbm(vec2(p.x * 1.6 + t * 0.01, uv.y * 6.0));
  col += vec3(0.55, 0.25, 0.35) * smoothstep(0.5, 0.8, cl) * smoothstep(0.75, 0.25, uv.y) * 0.35;
  vec2 sp = uv * vec2(aspect, 1.0);
  col += stars(sp, 90.0, 0.2, t) * 0.5 * smoothstep(0.55, 0.9, uv.y);
  col += lanterns(sp + 5.0, 16.0, 0.30, t, 1.0, 0.09, 0.3) * 0.55;
  col += lanterns(sp + 2.0, 9.0, 0.22, t, 7.0, 0.11, 0.3) * 0.8;
  col += lanterns(sp, 4.5, 0.12, t, 13.0, 0.12, 0.22);
  // distant city glow along the bottom
  col += vec3(1.0, 0.7, 0.4) * smoothstep(0.08, 0.0, uv.y) * 0.25;
  return col * vignette(uv, 0.35);
}`;

// Fireflies: a misty night forest, moonbeams through the trees and fireflies wandering and blinking.
SCENES.fireflies = /* glsl */`
vec3 flies(vec2 sp, float scale, float t, float seed, float size, float density) {
  vec2 g = sp * scale + vec2(t * 0.02, sin(t * 0.05 + seed) * 0.2);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > density) return vec3(0.0);
  float ph = h * 60.0;
  vec2 o = 0.18 * vec2(sin(t * (0.25 + 0.3 * h) + ph), cos(t * (0.2 + 0.25 * fract(h * 7.0)) + ph * 1.3));
  float d = length(f - o);
  float blink = smoothstep(0.25, 0.95, 0.5 + 0.5 * sin(t * (0.7 + h) + ph));
  return vec3(0.85, 1.0, 0.45) * (smoothstep(0.045 * size, 0.0, d) + exp(-d * d * 60.0) * 0.5) * blink;
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.02, 0.08, 0.07), vec3(0.005, 0.02, 0.03), smoothstep(0.0, 1.0, uv.y));
  // moonbeams slanting down from the top left
  vec2 bd = normalize(vec2(0.45, -1.0));
  float across = dot(p, vec2(-bd.y, bd.x));
  float beams = pow(noise(vec2(across * 7.0 + t * 0.03, 1.0)), 3.0) * 0.6 + pow(noise(vec2(across * 17.0 - t * 0.02, 5.0)), 4.0) * 0.4;
  col += vec3(0.25, 0.45, 0.45) * beams * smoothstep(-0.2, 0.6, uv.y) * 0.35;
  // dark foliage along the bottom
  float bush = 0.12 + 0.07 * fbm(vec2(p.x * 3.0, 2.0)) + 0.03 * noise(vec2(p.x * 14.0, 1.0));
  col = mix(col, vec3(0.004, 0.016, 0.016), smoothstep(bush + 0.01, bush - 0.01, uv.y));
  // ground mist
  float fog = fbm(vec2(p.x * 2.0 + t * 0.03, uv.y * 4.0 - t * 0.01));
  col += vec3(0.12, 0.25, 0.24) * fog * smoothstep(0.55, 0.0, uv.y) * 0.55;
  col = mix(col, vec3(0.01, 0.03, 0.03), smoothstep(0.1, 0.0, uv.y) * 0.8);
  vec2 sp = uv * vec2(aspect, 1.0);
  col += flies(sp + 4.0, 12.0, t, 2.0, 0.8, 0.55) * 0.6;
  col += flies(sp, 6.5, t * 0.9, 9.0, 0.9, 0.5) * 0.9;
  col += flies(sp + 1.7, 3.4, t * 0.8, 21.0, 1.0, 0.4) * 1.1;
  return col * vignette(uv, 0.45);
}`;

// Rainy night: a blurred neon city through the rain, lights breathing and thin streaks falling.
// ---------------------------------------------------------------- more scenes
// Soft sky: a clean blue gradient with faint drifting wisps (good plain background for datasets).
SCENES.softsky = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.80, 0.89, 0.98), vec3(0.33, 0.57, 0.89), pow(clamp(uv.y, 0.0, 1.0), 0.8));
  float c = fbm(vec2(p.x * 1.4 + t * 0.01, p.y * 3.5) * 1.6);
  col = mix(col, vec3(0.98), smoothstep(0.58, 0.82, c) * 0.3 * smoothstep(0.25, 0.75, uv.y));
  return col;
}`;

// Pastel: a slow diagonal pink, lavender and mint gradient with a few faint soft circles.
SCENES.pastel = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float k = clamp(uv.x * 0.55 + uv.y * 0.45 + 0.06 * sin(t * 0.12), 0.0, 1.0);
  vec3 a = vec3(1.0, 0.82, 0.88), b = vec3(0.86, 0.83, 1.0), c = vec3(0.80, 0.95, 0.91);
  vec3 col = mix(mix(a, b, smoothstep(0.0, 0.5, k)), c, smoothstep(0.5, 1.0, k));
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    vec2 o = vec2(sin(t * 0.05 + fi * 2.1) * 0.6, cos(t * 0.04 + fi * 1.7) * 0.35);
    col += vec3(1.0) * smoothstep(0.22, 0.0, length(p - o) - 0.05) * 0.05;
  }
  return col;
}`;

// Photo studio: a grey seamless paper backdrop, brighter behind the character, darker at the edges.
SCENES.photostudio = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float l = 0.66 - 0.3 * length((uv - vec2(0.5, 0.56)) * vec2(0.9, 1.15));
  l += 0.04 * smoothstep(0.3, 0.0, uv.y); // the paper curving onto the floor catches a little light
  return vec3(l) * vec3(1.0, 0.99, 0.975);
}`;

// Sunset: low sun over dark hills, warm sky into violet, clouds lit from below.
SCENES.bokeh = /* glsl */`
vec3 discs(vec2 p, float scale, float t, float seed) {
  vec2 g = p * scale + vec2(t * 0.02 * (1.0 + seed * 0.1), sin(t * 0.05 + seed) * 0.3);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > 0.45) return vec3(0.0);
  vec2 o = (vec2(hash(id + seed + 1.1), hash(id + seed + 2.3)) - 0.5) * 0.4;
  float r = 0.18 + 0.15 * hash(id + seed + 3.7);
  float d = length(f - o);
  float disc = smoothstep(r, r - 0.025, d) * (0.6 + 0.4 * smoothstep(r * 0.3, r, d));
  float c = hash(id + seed + 5.9);
  vec3 tint = c < 0.4 ? vec3(1.0, 0.72, 0.32) : (c < 0.7 ? vec3(1.0, 0.45, 0.62) : vec3(0.35, 0.85, 0.85));
  return tint * disc * (0.7 + 0.3 * sin(t * 0.5 + h * 30.0));
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.05, 0.03, 0.05), vec3(0.16, 0.09, 0.12), smoothstep(0.0, 1.0, uv.y));
  col += discs(p, 2.2, t, 1.0) * 0.30;
  col += discs(p, 3.6, t * 1.2, 5.0) * 0.22;
  col += discs(p, 6.0, t * 1.4, 9.0) * 0.15;
  return col * vignette(uv, 0.3);
}`;

// Mountains: dawn sky, ridge after ridge fading into the haze, mist in the valleys.
// ---------------------------------------------------------------- the list
const shader = (name, id, thumb) => ({ name, kind: 'shader', scene: id, thumb });
export const BACKGROUNDS = [
  shader('Studio', 'studio'),
  shader('Nebula', 'nebula'),
  shader('Galaxy', 'galaxy'),
  shader('Sakura', 'sakura'),
  shader('Aurora', 'aurora'),
  shader('Moonlit sea', 'moonsea'),
  shader('Lanterns', 'lanterns'),
  shader('Fireflies', 'fireflies'),
  shader('Bokeh', 'bokeh'),
  shader('Soft sky', 'softsky'),
  shader('Pastel', 'pastel'),
  shader('Photo studio', 'photostudio'),
  ...ENVIRONMENTS.map((e) => ({ name: e.name, kind: 'env', id: e.id, group: e.group, ground: e.ground, get thumb() { return `url(${envBase}${e.id}_t.jpg) center / cover, #2a2f3d`; } })),
  // user images are inserted here (addImageBackground)
  { name: 'Black', kind: 'color', color: '#000000' },
  { name: 'White', kind: 'color', color: '#ffffff' },
  { name: 'Light grey', kind: 'color', color: '#d4d4d4' },
  { name: 'Grey', kind: 'color', color: '#808080' },
  { name: 'Cream', kind: 'color', color: '#efe7d8' },
  { name: 'Green screen', kind: 'color', color: '#00b140' },
  { name: 'Custom color', kind: 'color', color: '#8a97b8', custom: true }, // its colour is picked in the Scene tab
  { name: 'Transparent', kind: 'none', thumb: 'repeating-conic-gradient(#888 0% 25%, #ddd 0% 50%) 0 0 / 10px 10px' },
];
export const DEFAULT_BACKGROUND = 'Studio';
// names saved by older versions
const RENAMED = { 'Starry night': 'Galaxy', 'Dusk': 'Lanterns',
  // the drawn landscapes were replaced by real 360° photos
  'Forest': 'Pine forest', 'Mountains': 'Alps field', 'Clear day': 'Blue sky', 'Sunset': 'Sunset field', 'Autumn': 'Autumn park',
  'City night': 'Shanghai Bund', 'Rainy night': 'Old street', 'Snowfall': 'Snowy forest', 'Thunderstorm': 'Approaching storm',
  'Deep sea': 'Galaxy', 'Ice cave': 'Snowy field', 'Synthwave': 'Nebula', 'Comic': 'Pastel' };
export const findBackground = (name) => BACKGROUNDS.find((b) => b.name === (RENAMED[name] ?? name)) ?? BACKGROUNDS[0];

// A picture as a background: { id, name, thumb (data URL), image (an ImageBitmap / HTMLImageElement / canvas) }.
export function addImageBackground(b) {
  removeImageBackground(b.id);
  const at = BACKGROUNDS.findIndex((x) => x.kind === 'color');
  const tex = new THREE.Texture(b.image);
  tex.colorSpace = THREE.NoColorSpace; // shown as stored, like the animated scenes
  tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  tex.needsUpdate = true;
  const bg = { name: b.name, kind: 'image', id: b.id, image: b.image, texture: tex, thumb: `url(${b.thumb}) center / cover` };
  BACKGROUNDS.splice(at < 0 ? BACKGROUNDS.length : at, 0, bg);
  return bg;
}
export function removeImageBackground(id) {
  const i = BACKGROUNDS.findIndex((x) => x.kind === 'image' && x.id === id);
  if (i >= 0) { BACKGROUNDS[i].texture?.dispose(); BACKGROUNDS.splice(i, 1); }
}

// ---------------------------------------------------------------- 360° environments
// Pictures come from envs/ next to the page; a copy of the app without that folder (an APK built
// locally without running tools/fetch-envs.mjs) takes them from the published site instead.
let envBase = 'envs/';
export async function probeEnvironments() {
  try { if ((await fetch(`envs/${ENVIRONMENTS[0].id}_t.jpg`)).ok) return; } catch { /* not here */ }
  envBase = ENV_SITE + 'envs/';
}
const envLoaded = []; // environments whose picture is on the GPU, most recent last (at most 2 are kept)
// Loads an environment's picture (8192×4096 on computers, 4096×2048 on phones and tablets) into bg.texture
// and measures its light (bg.stats). Resolves with bg.
export function loadEnvironment(bg) {
  if (bg.texture) { envLoaded.splice(envLoaded.indexOf(bg), 1); envLoaded.push(bg); return Promise.resolve(bg); }
  bg.loading ??= (async () => {
    const maxTex = thumbRenderer?.capabilities.maxTextureSize ?? 4096;
    const big = maxTex >= 8192 && !matchMedia('(pointer: coarse)').matches;
    const res = await fetch(`${envBase}${bg.id}${big ? '' : '_4k'}.jpg`, { mode: 'cors' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const img = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.NoColorSpace; // shown as stored, like the other backgrounds
    tex.flipY = false; // (ImageBitmaps can't be flipped on upload) the shader reads the top row at v = 0
    tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = true;
    tex.needsUpdate = true;
    bg.stats = envStats(img);
    bg.texture = tex;
    envLoaded.push(bg);
    while (envLoaded.length > 2) {
      const old = envLoaded.shift();
      old.texture.dispose(); old.texture.image.close?.(); old.texture = null;
      old.painted?.dispose(); old.painted = null;
    }
    return bg;
  })().finally(() => { bg.loading = null; });
  return bg.loading;
}

// ---- painted style
// The photo repainted once on the GPU so it sits behind a toon character like an anime background: a
// generalized Kuwahara filter (8 sectors around each pixel; the calmest ones win) turns detail into flat
// strokes with clean edges, then colour is lifted a little. The brush is the same angular size at any
// picture size (6 px at 4096 wide). Rendered in strips with a pause between them, so a phone's GPU never
// gets one huge job.
const PAINT_FRAG = /* glsl */`
uniform sampler2D map;
uniform vec2 uTexel;
uniform float uR, uSat;
varying vec2 vUv;
const float PI = 3.141592653589793;
void main() {
  vec3 m[8]; vec3 s[8]; float n[8];
  for (int k = 0; k < 8; k++) { m[k] = vec3(0.0); s[k] = vec3(0.0); n[k] = 0.0; }
  int R = int(uR);
  float r2 = uR * uR + 0.5;
  for (int y = -R; y <= R; y++) for (int x = -R; x <= R; x++) {
    float fx = float(x), fy = float(y);
    if (fx * fx + fy * fy > r2) continue;
    vec3 c = textureLod(map, vUv + vec2(fx, fy) * uTexel, 0.0).rgb;
    int k = int(mod(floor(atan(fy, fx + 1e-4) / (PI / 4.0)) + 8.0, 8.0));
    m[k] += c; s[k] += c * c; n[k] += 1.0;
  }
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int k = 0; k < 8; k++) {
    if (n[k] < 1.0) continue;
    vec3 mu = m[k] / n[k], v = abs(s[k] / n[k] - mu * mu);
    float w = 1.0 / (1.0 + pow(255.0 * (v.r + v.g + v.b), 4.0));
    acc += mu * w; ws += w;
  }
  vec3 c = acc / max(ws, 1e-6);
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, uSat);
  c = mix(c, smoothstep(0.0, 1.0, c), 0.25); // a little more contrast, without crushing
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
let paintMat = null, paintScene = null;
async function paintEnvironment(renderer, bg) {
  const src = bg.texture, W = src.image.width, H = src.image.height;
  paintMat ??= new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, uTexel: { value: new THREE.Vector2() }, uR: { value: 6 }, uSat: { value: 1.18 } },
    vertexShader: VERT, fragmentShader: PAINT_FRAG, depthTest: false, depthWrite: false,
  });
  paintMat.uniforms.map.value = src;
  paintMat.uniforms.uTexel.value.set(1 / W, 1 / H);
  paintMat.uniforms.uR.value = Math.max(2, Math.round(6 * W / 4096));
  const rt = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true });
  rt.texture.colorSpace = THREE.NoColorSpace;
  renderer.initRenderTarget(rt); // storage with its mip levels; mipmaps are made once, after the last strip
  rt.texture.generateMipmaps = false;
  // its own quad: the animated backdrops keep drawing into theirs between the strips
  paintScene ??= new THREE.Scene().add(Object.assign(new THREE.Mesh(quad, paintMat), { frustumCulled: false }));
  const strip = Math.max(64, Math.round(256 * 4096 / W));
  for (let y = 0; y < H; y += strip) {
    const last = y + strip >= H;
    rt.texture.generateMipmaps = last;
    rt.scissorTest = true; rt.scissor.set(0, y, W, Math.min(strip, H - y));
    const prev = renderer.getRenderTarget(), prevXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(rt);
    renderer.render(paintScene, orthoCam);
    renderer.setRenderTarget(prev);
    renderer.xr.enabled = prevXr;
    if (!last) await new Promise((r) => setTimeout(r, 0));
  }
  rt.scissorTest = false;
  return rt;
}
// Makes sure the picture an environment needs is ready: the photo, and its painted version when `painted`.
export async function prepareEnvironment(bg, renderer, painted) {
  await loadEnvironment(bg);
  if (!painted || bg.painted) return bg;
  bg.painting ??= paintEnvironment(renderer, bg).then((rt) => {
    if (bg.texture) bg.painted = rt; else rt.dispose(); // dropped meanwhile
  }).finally(() => { bg.painting = null; });
  await bg.painting;
  return bg;
}
// Rotation about the vertical axis that turns the picture by `a` radians (the shader samples with -a).
const turn = (v, a) => new THREE.Vector3(Math.cos(a) * v.x + Math.sin(a) * v.z, v.y, -Math.sin(a) * v.x + Math.cos(a) * v.z);
// The light of a 360° picture: average colours (linear) of the whole sphere, the sky half, the ground half
// and the band around the horizon, how bright it looks, and its brightest spot (the sun, a lamp) as a
// direction in the picture.
function envStats(img) {
  const W = 128, H = 64;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const acc = () => ({ r: 0, g: 0, b: 0, w: 0 });
  const all = acc(), top = acc(), bot = acc(), mid = acc();
  const cells = [];
  let disp = 0;
  for (let y = 0; y < H; y++) {
    const lat = (0.5 - (y + 0.5) / H) * Math.PI, w = Math.cos(lat);
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, r = lin(px[i]), gg = lin(px[i + 1]), b = lin(px[i + 2]);
      const add = (s) => { s.r += r * w; s.g += gg * w; s.b += b * w; s.w += w; };
      add(all);
      if (lat > 0.05) add(top); else if (lat < -0.05) add(bot);
      if (Math.abs(lat) < 0.4) add(mid);
      disp += w * (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
      const lon = ((x + 0.5) / W - 0.5) * 2 * Math.PI;
      cells.push({ l: 0.2126 * r + 0.7152 * gg + 0.0722 * b, r, g: gg, b, w, d: new THREE.Vector3(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)) });
    }
  }
  const avg = (s) => new THREE.Color(s.r / s.w, s.g / s.w, s.b / s.w);
  // the brightest 1 % of the sphere
  cells.sort((a, b) => b.l - a.l);
  const sp = { r: 0, g: 0, b: 0, l: 0, w: 0, d: new THREE.Vector3() };
  for (const k of cells) {
    if (sp.w > all.w * 0.01) break;
    sp.r += k.r * k.w; sp.g += k.g * k.w; sp.b += k.b * k.w; sp.l += k.l * k.w; sp.w += k.w; sp.d.addScaledVector(k.d, k.w * k.l);
  }
  const A = avg(all), la = 0.2126 * A.r + 0.7152 * A.g + 0.0722 * A.b, ls = sp.l / sp.w;
  return {
    avg: A, top: avg(top), bottom: avg(bot), center: avg(mid), display: disp / all.w,
    spot: { color: new THREE.Color(sp.r / sp.w, sp.g / sp.w, sp.b / sp.w), dir: sp.d.normalize(), strength: Math.min(1, Math.max(0, (ls - la) / Math.max(ls, 1e-4))) },
  };
}
// How an environment is shown: style ('painted' or 'photo'), rot (degrees), blur 0..1, bright (multiplier),
// ground (stand on it).
export const ENV_VIEW_DEFAULTS = { style: 'painted', rot: 0, blur: 0, bright: 1, ground: true };
// Camera height of the 360° photos and how far away their surroundings are taken to be, in metres
// (the characters are at real size), for the ground projection.
const ENV_EYE = 1.7, ENV_RADIUS = 30;
const ENV_VERT = /* glsl */`
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
varying vec3 vDir;
void main() {
  vec4 p = uProjInv * vec4(position.xy, 1.0, 1.0);
  vDir = mat3(uCamWorld) * (p.xyz / p.w);
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}`;
const ENV_FRAG = /* glsl */`
uniform sampler2D map;
uniform float uLinear, uLod, uTexH, uBlur, uRot, uBright, uGround, uEye, uRadius;
uniform vec3 uCamPos;
varying vec3 vDir;
const float PI = 3.141592653589793;
vec3 at(vec3 d, float lod) {
  vec2 uv = vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI);
  return textureLod(map, uv, lod).rgb;
}
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec3 d = normalize(vDir), s = d;
  if (uGround > 0.5) {
    // the photo's surroundings as a sphere around the character whose bottom is the floor: the ray leaves
    // it on the ground (below the horizon, close by) or on the sphere; seen from where the photo was taken
    vec3 o = uCamPos;
    float b = dot(o, d), c = dot(o, o) - uRadius * uRadius;
    float t = -b + sqrt(max(b * b - c, 0.0));
    if (d.y < 0.0 && o.y > 0.0) t = min(t, -o.y / d.y);
    s = o + t * d - vec3(0.0, uEye, 0.0);
  }
  float cr = cos(uRot), sr = sin(uRot);
  s = normalize(vec3(cr * s.x - sr * s.z, s.y, sr * s.x + cr * s.z));
  vec3 col; // linear
  if (uBlur <= 0.0) col = toLinear(at(s, uLod));
  else {
    // a lens-like blur: 16 taps spread over a disc, each read from the mip level that matches their spacing
    vec3 t1 = normalize(cross(s, abs(s.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), t2 = cross(s, t1);
    float lod = max(uLod, log2(max(0.44 * uBlur * uTexH / PI, 1e-4)));
    col = vec3(0.0);
    for (int i = 0; i < 16; i++) {
      float f = float(i) + 0.5, r = sqrt(f / 16.0) * uBlur, a = f * 2.39996323;
      col += toLinear(at(normalize(s + t1 * (r * cos(a)) + t2 * (r * sin(a))), lod));
    }
    col /= 16.0;
  }
  vec3 l = col * uBright;
  gl_FragColor = vec4(uLinear > 0.5 ? l : toSrgb(l), 1.0);
}`;

// ---------------------------------------------------------------- animated backdrop
const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const SHOW_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;
// shows the low-res image as is (no colour conversion: it already holds display values), or converted
// to linear when the frame goes through the post-processing effects (they work in linear colour)
const SHOW_FRAG = /* glsl */`
uniform sampler2D map;
uniform float uLinear;
uniform vec4 uUv;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(map, vUv * uUv.xy + uUv.zw);
  if (uLinear > 0.5) c.rgb = mix(c.rgb / 12.92, pow((c.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, c.rgb));
  gl_FragColor = c;
}`;

const quad = new THREE.PlaneGeometry(2, 2);
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const materials = new Map();
function sceneMaterial(id) {
  if (!materials.has(id)) {
    materials.set(id, new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) } },
      vertexShader: VERT, fragmentShader: COMMON + SCENES[id], depthTest: false, depthWrite: false,
    }));
  }
  return materials.get(id);
}

// Renders `id` at time `time` into `target` (w×h pixels).
const drawMesh = new THREE.Mesh(quad);
const drawScene = new THREE.Scene().add(drawMesh);
drawMesh.frustumCulled = false;
function drawInto(renderer, target, id, time) {
  const m = sceneMaterial(id);
  m.uniforms.uTime.value = time;
  m.uniforms.uRes.value.set(target.width, target.height);
  drawMesh.material = m;
  const prev = renderer.getRenderTarget(), prevXr = renderer.xr.enabled;
  renderer.xr.enabled = false;
  renderer.setRenderTarget(target);
  renderer.render(drawScene, orthoCam);
  renderer.setRenderTarget(prev);
  renderer.xr.enabled = prevXr;
}

// A full-screen quad in the main scene that shows the current animated background.
// backdrop.set(bg) picks the scene, backdrop.tick(renderer, dt) advances it, backdrop.renderFull(renderer)
// redraws it at the full drawing-buffer resolution (for screenshots).
export function createBackdrop() {
  const target = new THREE.WebGLRenderTarget(2, 2, { depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter });
  let full = null;
  const show = new THREE.ShaderMaterial({ uniforms: { map: { value: target.texture }, uLinear: { value: 0 }, uUv: { value: new THREE.Vector4(1, 1, 0, 0) } }, vertexShader: SHOW_VERT, fragmentShader: SHOW_FRAG, depthTest: false, depthWrite: false });
  const envMat = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: null }, uLinear: { value: 0 }, uLod: { value: 0 }, uTexH: { value: 1 }, uBlur: { value: 0 }, uRot: { value: 0 }, uBright: { value: 1 },
      uGround: { value: 1 }, uEye: { value: ENV_EYE }, uRadius: { value: ENV_RADIUS },
      uCamPos: { value: new THREE.Vector3() }, uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
    },
    vertexShader: ENV_VERT, fragmentShader: ENV_FRAG, depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(quad, show);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.visible = false;
  let id = null, time = 0, since = Infinity;
  const size = new THREE.Vector2();
  function fit(renderer, t, maxSize) {
    renderer.getDrawingBufferSize(size);
    const k = Math.min(1, maxSize / Math.max(size.x, size.y, 1));
    const w = Math.max(2, Math.round(size.x * k)), h = Math.max(2, Math.round(size.y * k));
    if (t.width !== w || t.height !== h) { t.setSize(w, h); return true; }
    return false;
  }
  mesh.setLinear = (on) => { show.uniforms.uLinear.value = envMat.uniforms.uLinear.value = on ? 1 : 0; };
  // how environments are shown (ENV_VIEW_DEFAULTS)
  mesh.envView = { ...ENV_VIEW_DEFAULTS };
  mesh.setEnvView = (v) => {
    Object.assign(mesh.envView, v);
    const u = envMat.uniforms, e = mesh.envView;
    u.uRot.value = e.rot * Math.PI / 180; u.uBlur.value = 0.3 * Math.pow(Math.max(0, e.blur), 1.5); u.uBright.value = e.bright; u.uGround.value = e.ground ? 1 : 0;
  };
  // the camera's rays, and the mip level whose texels match the screen's pixels
  mesh.onBeforeRender = (renderer, scene, camera) => {
    if (mesh.material !== envMat) return;
    const u = envMat.uniforms, rt = renderer.getRenderTarget();
    u.uProjInv.value.copy(camera.projectionMatrixInverse); u.uCamWorld.value.copy(camera.matrixWorld);
    u.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    const hpx = rt ? rt.height : renderer.getDrawingBufferSize(size).y;
    const fovY = 2 * Math.atan(1 / camera.projectionMatrix.elements[5]);
    u.uLod.value = Math.max(0, Math.log2((u.uTexH.value / Math.PI) / Math.max(hpx / fovY, 1)));
  };
  mesh.now = () => time;
  let image = null;
  let env = null;
  // (an environment's picture must be loaded first: loadEnvironment)
  mesh.set = (bg) => {
    id = bg.kind === 'shader' ? bg.scene : null;
    image = bg.kind === 'image' ? bg : null;
    env = bg.kind === 'env' && bg.texture ? bg : null;
    const envTex = env && (mesh.envView.style === 'painted' && env.painted ? env.painted.texture : env.texture);
    show.uniforms.map.value = image ? image.texture : target.texture;
    show.uniforms.uUv.value.set(1, 1, 0, 0);
    mesh.material = env ? envMat : show;
    if (env) { envMat.uniforms.map.value = envTex; envMat.uniforms.uTexH.value = envTex.image.height; }
    mesh.visible = !!id || !!image || !!env;
    since = Infinity;
  };
  // the picture covers the screen: crop the sides or the top and bottom, keep its proportions
  const cover = (renderer) => {
    renderer.getDrawingBufferSize(size);
    const sa = size.x / Math.max(size.y, 1), ia = image.image.width / Math.max(image.image.height, 1);
    const sx = sa < ia ? sa / ia : 1, sy = sa < ia ? 1 : ia / sa;
    show.uniforms.uUv.value.set(sx, sy, (1 - sx) / 2, (1 - sy) / 2);
  };
  mesh.tick = (renderer, dt) => {
    if (env) return;
    if (image) { cover(renderer); return; }
    if (!id) return;
    time += dt; since += dt;
    const resized = fit(renderer, target, BG_MAX_SIZE);
    if (since < 1 / BG_FPS && !resized) return;
    since = 0;
    drawInto(renderer, target, id, time);
  };
  mesh.renderFull = (renderer) => {
    if (env) return;
    if (image) { cover(renderer); return; }
    if (!id) return;
    full ??= new THREE.WebGLRenderTarget(2, 2, { depthBuffer: false });
    fit(renderer, full, 8192);
    drawInto(renderer, full, id, time);
    show.uniforms.map.value = full.texture;
  };
  mesh.endFull = () => {
    if (image || env) return;
    show.uniforms.map.value = target.texture;
    if (full) { full.dispose(); full = null; }
  };
  return mesh;
}

// ---------------------------------------------------------------- preview swatches
let thumbRenderer = null;
export function setThumbRenderer(r) { thumbRenderer = r; }
const thumbCache = new Map();
// CSS background for a small preview swatch. Animated scenes are rendered once into a tiny image.
export function backgroundThumb(name) {
  const bg = findBackground(name);
  if (bg.thumb) return bg.thumb;
  if (bg.kind === 'color') return bg.color;
  if (!thumbCache.has(bg.name)) {
    if (!thumbRenderer) return '#333';
    const S = 96;
    const t = new THREE.WebGLRenderTarget(S, S, { depthBuffer: false });
    drawInto(thumbRenderer, t, bg.scene, 14);
    const px = new Uint8Array(S * S * 4);
    thumbRenderer.readRenderTargetPixels(t, 0, 0, S, S, px);
    t.dispose();
    const c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d'), img = g.createImageData(S, S);
    for (let y = 0; y < S; y++) img.data.set(px.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), y * S * 4); // flip rows
    g.putImageData(img, 0, 0);
    thumbCache.set(bg.name, `url(${c.toDataURL()}) center / cover`);
  }
  return thumbCache.get(bg.name);
}

// ---------------------------------------------------------------- light from the background
// What the background tells about the light around the character: colours (linear) of the whole picture,
// of the top (sky) and of the bottom (ground), how bright it looks, and its brightest spot (a moon, a lamp,
// a glow) with where it is on screen (x right, y up, -0.5..0.5) and how much it stands out (0..1).
const AW = 48, AH = 27;
let atarget = null;
// For an environment, `view` holds the camera and how the picture is shown (rot, bright): the spot is then
// where its brightest light (the sun) appears from the camera, which changes as the camera orbits.
export function analyzeBackground(renderer, name, time = 14, view = null) {
  const bg = findBackground(name);
  if (bg.kind === 'env') {
    const st = bg.stats;
    if (!st) return null;
    const k = view?.bright ?? 1, mul = (c) => c.clone().multiplyScalar(k);
    let x = 0, y = 0;
    if (view?.camera) {
      const d = turn(st.spot.dir, (view.rot ?? 0) * Math.PI / 180), m = view.camera.matrixWorld.elements;
      x = 0.5 * (d.x * m[0] + d.y * m[1] + d.z * m[2]); y = 0.5 * (d.x * m[4] + d.y * m[5] + d.z * m[6]); // on the camera's right / up
    }
    return {
      kind: 'env', avg: mul(st.avg), top: mul(st.top), bottom: mul(st.bottom), center: mul(st.center), display: Math.min(1, st.display * Math.sqrt(k)),
      spot: { color: mul(st.spot.color), x, y, strength: st.spot.strength },
    };
  }
  if (bg.kind !== 'shader' && bg.kind !== 'image') {
    const c = bg.kind === 'color' ? new THREE.Color(bg.color) : new THREE.Color(1, 1, 1);
    const lin = c.clone(); // THREE.Color stores linear
    return { kind: bg.kind, avg: lin, top: lin, bottom: lin, center: lin, display: c.getHSL({}).l, spot: null };
  }
  let px;
  if (bg.kind === 'image') {
    // the part of the picture a 16:9 screen shows, drawn small; rows flipped to match the GL read below
    const c = document.createElement('canvas'); c.width = AW; c.height = AH;
    const g = c.getContext('2d', { willReadFrequently: true }), im = bg.image;
    const ia = im.width / im.height, sa = AW / AH;
    const sw = ia > sa ? im.height * sa : im.width, sh = ia > sa ? im.height : im.width / sa;
    g.translate(0, AH); g.scale(1, -1);
    g.drawImage(im, (im.width - sw) / 2, (im.height - sh) / 2, sw, sh, 0, 0, AW, AH);
    px = g.getImageData(0, 0, AW, AH).data;
  } else {
    atarget ??= new THREE.WebGLRenderTarget(AW, AH, { depthBuffer: false });
    drawInto(renderer, atarget, bg.scene, time);
    px = new Uint8Array(AW * AH * 4);
    renderer.readRenderTargetPixels(atarget, 0, 0, AW, AH, px);
  }
  const sum = () => ({ r: 0, g: 0, b: 0, n: 0 });
  const all = sum(), top = sum(), bot = sum(), mid = sum();
  const lum = new Float32Array(AW * AH), cols = new Float32Array(AW * AH * 3);
  let disp = 0;
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
    const i = y * AW + x, r = lin(px[i * 4]), g = lin(px[i * 4 + 1]), b = lin(px[i * 4 + 2]);
    cols[i * 3] = r; cols[i * 3 + 1] = g; cols[i * 3 + 2] = b;
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    disp += (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
    const add = (s) => { s.r += r; s.g += g; s.b += b; s.n++; };
    add(all);
    const fy = y / (AH - 1), fx = x / (AW - 1); // rows come bottom-up
    if (fy > 0.6) add(top);
    if (fy < 0.3) add(bot);
    if (fx > 0.25 && fx < 0.75 && fy > 0.15 && fy < 0.85) add(mid);
  }
  const avg = (s) => new THREE.Color(s.r / s.n, s.g / s.n, s.b / s.n);
  // brightest 4 % of the picture
  const idx = [...lum.keys()].sort((a, b) => lum[b] - lum[a]).slice(0, Math.max(4, Math.round(AW * AH * 0.04)));
  const sp = { r: 0, g: 0, b: 0, x: 0, y: 0, l: 0 };
  for (const i of idx) { sp.r += cols[i * 3]; sp.g += cols[i * 3 + 1]; sp.b += cols[i * 3 + 2]; sp.x += (i % AW) / (AW - 1) - 0.5; sp.y += Math.floor(i / AW) / (AH - 1) - 0.5; sp.l += lum[i]; }
  const n = idx.length, A = avg(all), la = 0.2126 * A.r + 0.7152 * A.g + 0.0722 * A.b;
  const ls = sp.l / n;
  return {
    kind: bg.kind, avg: A, top: avg(top), bottom: avg(bot), center: avg(mid), display: disp / (AW * AH),
    spot: { color: new THREE.Color(sp.r / n, sp.g / n, sp.b / n), x: sp.x / n, y: sp.y / n, strength: Math.min(1, Math.max(0, (ls - la) / Math.max(ls, 1e-4))) },
  };
}
