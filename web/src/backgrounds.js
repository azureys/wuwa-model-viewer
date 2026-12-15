// Scene backgrounds. One list drives the Scene tab dropdown and the photo mode strip.
//   shader: animated, a small fragment shader drawn behind the model (every scene except the plain ones)
//   color:  a plain colour
//   none:   transparent (the page shows a checkerboard, screenshots keep the alpha)
//   image:  a picture the user added (userbgs.js), e.g. a screenshot from the game's photo mode, shown
//           filling the screen (cropped, never stretched)
//
// Animated scenes are cheap on phones: the shader is rendered into a low-resolution target (longest side at
// most BG_MAX_SIZE px) at most BG_FPS times a second, and that image is stretched over the screen behind the
// model. The scenes are soft (gradients, fog, glows), so the lower resolution is not visible. Screenshots
// render the background once more at full resolution.
import * as THREE from 'three';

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
SCENES.rain = /* glsl */`
vec3 city(vec2 p, float scale, float t, float seed, float density) {
  vec2 g = p * scale + vec2(t * 0.015 * scale, 0.0);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > density) return vec3(0.0);
  vec2 o = (vec2(hash(id + seed + 1.0), hash(id + seed + 2.0)) - 0.5) * 0.3;
  float r = 0.17 + 0.14 * hash(id + seed + 3.0);
  float d = length(f - o);
  float disc = smoothstep(r, r - 0.06, d) * (0.75 + 0.25 * smoothstep(0.0, r, d));
  float k = hash(id + seed + 4.0);
  vec3 c = k < 0.3 ? vec3(1.0, 0.30, 0.65) : k < 0.55 ? vec3(0.25, 0.85, 1.0) : k < 0.8 ? vec3(1.0, 0.70, 0.30) : vec3(0.60, 0.40, 1.0);
  return c * disc * (0.7 + 0.3 * sin(t * 0.6 + h * 40.0));
}
float rain(vec2 p, float scale, float speed, float t, float seed) {
  vec2 q = rot(0.12) * p;
  vec2 g = vec2(q.x * scale, q.y * scale * 0.08 + t * speed);
  float col = floor(g.x);
  float h = hash(vec2(col, seed));
  float y = fract(g.y + h * 10.0);
  float streak = smoothstep(0.0, 0.05, y) * smoothstep(0.35, 0.05, y);
  float x = abs(fract(g.x) - 0.5 - (h - 0.5) * 0.6);
  return streak * smoothstep(0.12, 0.0, x) * step(0.4, h);
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.10, 0.05, 0.14), vec3(0.02, 0.025, 0.07), smoothstep(0.0, 1.0, uv.y));
  float low = smoothstep(0.9, 0.2, uv.y);
  col += city(p, 4.0, t, 1.0, 0.5) * 0.30 * low;
  col += city(p + 3.0, 7.0, t * 1.3, 5.0, 0.45) * 0.22 * low;
  col += city(p + 7.0, 2.2, t * 0.7, 9.0, 0.35) * 0.18 * smoothstep(1.0, 0.3, uv.y);
  col += vec3(0.35, 0.15, 0.45) * smoothstep(0.5, 0.0, uv.y) * 0.25;
  float mist = fbm(vec2(p.x * 1.5 - t * 0.02, uv.y * 3.0));
  col += vec3(0.15, 0.12, 0.25) * mist * 0.25;
  float r = rain(p, 60.0, 2.6, t, 1.0) * 0.10 + rain(p + 0.3, 110.0, 3.6, t, 2.0) * 0.07 + rain(p + 0.7, 30.0, 1.9, t, 3.0) * 0.12;
  col += vec3(0.75, 0.80, 1.0) * r;
  return col * vignette(uv, 0.45);
}`;

// Snowfall: a quiet winter night, snowy hills under a pale glow, flakes drifting down in three depths.
SCENES.snow = /* glsl */`
float flakes(vec2 sp, float scale, float speed, float t, float seed, float size, float blur, float density) {
  vec2 g = sp * scale + vec2(sin(t * 0.2 + seed) * 0.4, t * speed);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > density) return 0.0;
  vec2 o = (vec2(hash(id + seed + 1.0), hash(id + seed + 2.0)) - 0.5) * 0.45;
  o.x += sin(t * (0.6 + h) + h * 40.0) * 0.12;
  float d = length(f - o);
  float s = size * (0.6 + 0.4 * hash(id + seed + 3.0));
  return smoothstep(s, s * (1.0 - blur), d);
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.36, 0.46, 0.64), vec3(0.03, 0.06, 0.15), smoothstep(0.1, 0.95, uv.y));
  col += vec3(0.6, 0.65, 0.8) * exp(-dot(p - vec2(-0.1, 0.32), p - vec2(-0.1, 0.32)) * 6.0) * 0.18;
  vec2 sp = uv * vec2(aspect, 1.0);
  col += stars(sp, 100.0, 0.15, t) * 0.35 * smoothstep(0.55, 0.9, uv.y);
  float h1 = 0.27 + 0.06 * sin(p.x * 2.1 + 0.7) + 0.04 * fbm(vec2(p.x * 2.0, 1.0));
  col = mix(col, vec3(0.42, 0.50, 0.66), smoothstep(h1 + 0.004, h1 - 0.004, uv.y) * 0.85);
  float h2 = 0.15 + 0.05 * sin(p.x * 3.1 + 2.0) + 0.03 * fbm(vec2(p.x * 3.0, 4.0));
  col = mix(col, vec3(0.62, 0.70, 0.84) - vec3(0.15) * smoothstep(h2, 0.0, uv.y), smoothstep(h2 + 0.004, h2 - 0.004, uv.y));
  float mist = fbm(vec2(p.x * 1.3 + t * 0.015, uv.y * 3.0));
  col += vec3(0.5, 0.55, 0.7) * mist * smoothstep(0.5, 0.1, uv.y) * 0.12;
  float s = flakes(sp + 3.0, 22.0, 0.55, t, 1.0, 0.09, 0.4, 0.5) * 0.45
          + flakes(sp + 1.0, 11.0, 0.42, t, 5.0, 0.11, 0.45, 0.45) * 0.75
          + flakes(sp, 5.0, 0.3, t, 9.0, 0.09, 0.75, 0.3) * 0.7;
  col = mix(col, vec3(0.95, 0.97, 1.0), clamp(s, 0.0, 1.0));
  return col * vignette(uv, 0.35);
}`;

// Deep sea: sunbeams swaying down through teal water, rippling caustics, rising bubbles and drifting motes.
SCENES.deepsea = /* glsl */`
vec3 bubbles(vec2 sp, float scale, float speed, float t, float seed, float size, float density) {
  vec2 g = sp * scale + vec2(0.0, -t * speed);
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h > density) return vec3(0.0);
  vec2 o = (vec2(hash(id + seed + 1.0), hash(id + seed + 2.0)) - 0.5) * 0.4;
  o.x += sin(t * 2.0 + h * 40.0) * 0.06;
  float r = size * (0.5 + 0.5 * hash(id + seed + 3.0));
  vec2 q = f - o;
  float d = length(q);
  float ring = smoothstep(r, r - 0.02, d) * (0.25 + 0.75 * smoothstep(r * 0.55, r, d));
  float hi = smoothstep(r * 0.35, 0.0, length(q - vec2(-0.35, 0.35) * r));
  return vec3(0.75, 0.95, 1.0) * (ring * 0.5 + hi * 0.8);
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.005, 0.04, 0.10), vec3(0.06, 0.38, 0.50), smoothstep(0.0, 1.0, uv.y));
  col = mix(col, vec3(0.30, 0.75, 0.80), smoothstep(0.8, 1.0, uv.y) * 0.5);
  // sunbeams fanning out from above the screen
  vec2 src = vec2(0.1, 1.1);
  float ang = atan(p.x - src.x, src.y - p.y);
  float beams = pow(noise(vec2(ang * 9.0 + sin(t * 0.15) * 0.4, t * 0.1)), 2.5) * 0.7 + pow(noise(vec2(ang * 23.0 - t * 0.05, 4.0)), 3.0) * 0.5;
  col += vec3(0.45, 0.85, 0.85) * beams * smoothstep(-0.1, 0.9, uv.y) * 0.32;
  // caustics shimmering near the surface
  vec2 cp = p * 6.0;
  float c1 = noise(cp + vec2(t * 0.35, t * 0.2));
  float c2 = noise(cp * 1.7 - vec2(t * 0.25, -t * 0.3) + 5.0);
  float caus = pow(1.0 - abs(c1 - c2), 14.0);
  col += vec3(0.5, 0.95, 0.95) * caus * smoothstep(0.6, 1.0, uv.y) * 0.12;
  vec2 sp = uv * vec2(aspect, 1.0);
  // drifting motes
  vec2 mp = sp * 30.0 + vec2(t * 0.15, t * 0.08);
  vec2 mid = floor(mp), mf = fract(mp) - 0.5;
  float mh = hash(mid + 7.0);
  if (mh < 0.12) col += vec3(0.7, 0.95, 1.0) * smoothstep(0.15, 0.0, length(mf)) * 0.25 * (0.5 + 0.5 * sin(t + mh * 50.0));
  col += bubbles(sp + 2.0, 14.0, 0.9, t, 3.0, 0.16, 0.12) * 0.5;
  col += bubbles(sp, 7.0, 0.6, t, 8.0, 0.14, 0.1) * 0.7;
  return col * vignette(uv, 0.4);
}`;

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
SCENES.sunset = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float y = uv.y, hy = 0.3;
  vec3 sky = mix(vec3(1.0, 0.58, 0.26), vec3(0.93, 0.40, 0.45), smoothstep(hy, hy + 0.25, y));
  sky = mix(sky, vec3(0.27, 0.18, 0.42), smoothstep(hy + 0.2, 1.0, y));
  vec2 d = p - vec2(0.24, hy + 0.06 - 0.5);
  float r = length(d);
  sky += vec3(1.0, 0.72, 0.38) * exp(-r * r * 14.0) * 0.55;
  sky = mix(sky, vec3(1.0, 0.93, 0.72), smoothstep(0.072, 0.066, r));
  float c = fbm(vec2(p.x * 1.6 + t * 0.008, y * 7.0));
  float cm = smoothstep(0.55, 0.75, c) * smoothstep(hy + 0.06, hy + 0.25, y) * smoothstep(0.95, 0.6, y);
  vec3 cc = mix(vec3(0.50, 0.24, 0.36), vec3(1.0, 0.62, 0.45), smoothstep(0.55, 0.0, r));
  sky = mix(sky, cc, cm * 0.75);
  float h = hy + 0.035 * fbm(vec2(p.x * 3.0, 1.0)) + 0.025 * sin(p.x * 2.3) - 0.02;
  vec3 ground = mix(vec3(0.10, 0.06, 0.14), vec3(0.24, 0.13, 0.22), smoothstep(0.0, h, y));
  vec3 col = mix(ground, sky, smoothstep(h - 0.003, h + 0.003, y));
  return col * vignette(uv, 0.3);
}`;

// Clear day: blue sky, drifting fluffy clouds and the glow of the sun.
SCENES.clearsky = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.64, 0.81, 0.97), vec3(0.18, 0.45, 0.85), smoothstep(0.0, 1.0, uv.y));
  float sd = length(p - vec2(0.55, 0.38));
  col += vec3(1.0, 0.95, 0.80) * exp(-sd * sd * 10.0) * 0.35;
  vec2 q = vec2(p.x * 1.2 + t * 0.012, p.y * 2.1) * 2.0;
  float c = fbm5(q);
  float m = smoothstep(0.52, 0.72, c + 0.2 * (uv.y - 0.5));
  float shade = fbm(q + vec2(0.0, 0.35));
  vec3 cloud = mix(vec3(0.74, 0.80, 0.90), vec3(1.0), smoothstep(0.35, 0.7, c - shade * 0.35 + 0.25));
  return mix(col, cloud, m * 0.92);
}`;

// Beach: sky, a glittering sea and sand with waves washing up.
SCENES.beach = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float y = uv.y, horizon = 0.46;
  float shore = 0.24 + 0.015 * sin(p.x * 6.0 + t * 0.6) + 0.01 * sin(p.x * 13.0 - t * 0.9);
  vec3 sky = mix(vec3(0.76, 0.88, 0.98), vec3(0.30, 0.58, 0.92), smoothstep(horizon, 1.0, y));
  float c = fbm(vec2(p.x * 1.2 + t * 0.01, y * 4.0) * 1.8);
  sky = mix(sky, vec3(1.0), smoothstep(0.6, 0.8, c) * 0.5 * smoothstep(horizon + 0.05, 0.8, y));
  vec3 sea = mix(vec3(0.12, 0.62, 0.72), vec3(0.14, 0.38, 0.66), smoothstep(shore, horizon, y));
  sea += vec3(1.0) * pow(noise(vec2(p.x * 70.0, y * 220.0 + t * 2.0)), 14.0) * smoothstep(shore, horizon, y) * 0.9;
  vec3 sand = mix(vec3(0.85, 0.74, 0.56), vec3(0.94, 0.86, 0.69), smoothstep(0.0, 0.24, y));
  sand *= 0.95 + 0.05 * noise(uv * vec2(320.0, 220.0));
  sand = mix(sand, sand * 0.82, smoothstep(shore - 0.05, shore, y));
  vec3 col = mix(sand, sea, smoothstep(shore - 0.002, shore + 0.002, y));
  col = mix(col, sky, smoothstep(horizon - 0.0015, horizon + 0.0015, y));
  col = mix(col, vec3(0.97), smoothstep(0.012, 0.0, abs(y - shore)) * 0.85);
  return col;
}`;

// Forest: layers of trees fading into green mist, light shafts from the canopy.
SCENES.forest = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.58, 0.70, 0.56), vec3(0.85, 0.92, 0.78), smoothstep(0.15, 1.0, uv.y));
  for (int i = 0; i < 3; i++) {
    float d = float(i);
    float scale = 2.5 + d * 2.5;
    float x = p.x * scale + d * 3.1;
    float id = floor(x), fx = fract(x) - 0.5;
    float w = 0.06 + 0.05 * hash(vec2(id, d));
    float trunk = smoothstep(w, w * 0.6, abs(fx + (hash(vec2(id, d + 7.0)) - 0.5) * 0.5)) * step(0.25, hash(vec2(id, d + 3.0)));
    // clumps of leaves in the upper part, with gaps of misty sky between them
    float canopy = smoothstep(0.5, 0.64, fbm(vec2(x * 0.8, uv.y * 3.0 + d * 2.0) + d * 4.0)) * smoothstep(0.42, 0.85, uv.y);
    float m = clamp(max(trunk, canopy), 0.0, 1.0);
    vec3 lc = mix(vec3(0.42, 0.53, 0.42), vec3(0.06, 0.12, 0.07), (d + 1.0) / 3.0);
    col = mix(col, lc, m * (0.55 + 0.2 * d));
  }
  float ground = smoothstep(0.14, 0.0, uv.y);
  col = mix(col, vec3(0.08, 0.12, 0.06), ground * 0.8);
  vec2 rp = rot(0.35) * (p - vec2(-0.6, 0.6));
  float rays = pow(noise(vec2(rp.x * 9.0 + t * 0.05, 0.5)), 3.0) * smoothstep(-1.2, 0.0, rp.y) * smoothstep(0.2, 0.9, uv.y + 0.3);
  col += vec3(1.0, 0.95, 0.75) * rays * 0.35;
  return col * vignette(uv, 0.35);
}`;

// City night: two layers of skyline with lit windows, a violet sky and street-light bokeh.
SCENES.citynight = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.22, 0.11, 0.30), vec3(0.04, 0.04, 0.12), smoothstep(0.2, 1.0, uv.y));
  col += stars(uv * vec2(aspect, 1.0), 90.0, 0.12, t) * 0.35 * smoothstep(0.5, 0.9, uv.y);
  for (int k = 0; k < 2; k++) {
    float fk = float(k);
    float x = uv.x * aspect * (7.0 + fk * 5.0) + fk * 13.0;
    float id = floor(x), fx = fract(x);
    float hgt = (0.32 + 0.38 * hash(vec2(id, fk))) * (1.0 - fk * 0.35);
    float inB = step(uv.y, hgt) * step(0.05, fx) * step(fx, 0.95);
    float cx = floor(fx * 4.0), cy = floor(uv.y * (46.0 - fk * 12.0));
    vec2 wf = vec2(fract(fx * 4.0), fract(uv.y * (46.0 - fk * 12.0)));
    float lit = step(0.55, hash(vec2(id * 7.0 + cx, cy + fk * 31.0)));
    lit *= 0.75 + 0.25 * sin(t * 0.5 + hash(vec2(cx, cy)) * 40.0);
    float win = step(0.25, wf.x) * step(wf.x, 0.75) * step(0.3, wf.y) * step(wf.y, 0.8) * lit * step(uv.y, hgt - 0.01);
    vec3 bcol = mix(vec3(0.12, 0.10, 0.22), vec3(0.04, 0.04, 0.08), fk);
    col = mix(col, bcol + win * vec3(1.0, 0.78, 0.42) * (0.45 + 0.35 * fk), inB);
  }
  vec2 g = p * 5.0 + vec2(t * 0.03, 0.0);
  vec2 id2 = floor(g), f2 = fract(g) - 0.5;
  float h2 = hash(id2);
  vec3 bc = mix(vec3(1.0, 0.55, 0.25), vec3(0.4, 0.6, 1.0), step(0.5, hash(id2 + 3.3)));
  col += bc * smoothstep(0.32, 0.25, length(f2)) * step(h2, 0.18) * smoothstep(0.35, 0.0, uv.y) * 0.35;
  return col;
}`;

// Synthwave: a striped retro sun over a scrolling neon grid.
SCENES.synthwave = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float hz = 0.42;
  vec3 col = mix(vec3(0.95, 0.35, 0.55), vec3(0.12, 0.04, 0.28), smoothstep(hz, 1.0, uv.y));
  col += stars(uv * vec2(aspect, 1.0), 80.0, 0.12, t) * 0.5 * smoothstep(0.6, 1.0, uv.y);
  vec2 sc = p - vec2(0.0, 0.13);
  float r = length(sc);
  vec3 sun = mix(vec3(1.0, 0.25, 0.55), vec3(1.0, 0.88, 0.35), smoothstep(-0.2, 0.2, sc.y));
  float stripes = step(0.0, sc.y) + step(0.35, fract(sc.y * 22.0 + t * 0.3)) * step(sc.y, 0.0);
  col = mix(col, sun, smoothstep(0.235, 0.23, r) * clamp(stripes, 0.0, 1.0) * step(hz, uv.y));
  col += vec3(1.0, 0.4, 0.6) * exp(-r * r * 6.0) * 0.25;
  if (uv.y < hz) {
    float z = 0.25 / max(hz - uv.y, 0.002);
    vec2 gp = vec2(p.x * z, z + t * 0.8);
    vec2 gl = abs(fract(gp) - 0.5);
    float line = max(smoothstep(0.03 * z, 0.0, gl.x * 1.0), smoothstep(0.04 * z, 0.0, gl.y));
    vec3 floorC = vec3(0.08, 0.02, 0.16);
    col = floorC + vec3(1.0, 0.25, 0.85) * line * smoothstep(40.0, 2.0, z);
    col += vec3(0.9, 0.3, 0.7) * smoothstep(hz - 0.08, hz, uv.y) * 0.35;
  }
  return col;
}`;

// Autumn: a warm blurred woodland with leaves tumbling down.
SCENES.autumn = /* glsl */`
vec3 leafLayer(vec2 p, float scale, float t, float seed, out float a) {
  vec2 g = p * scale;
  g.y += t * (0.22 + 0.1 * seed);
  g.x += sin(t * 0.6 + g.y * 0.8 + seed) * 0.4;
  vec2 id = floor(g), f = fract(g) - 0.5;
  float h = hash(id + seed);
  f -= (vec2(hash(id + seed + 1.3), hash(id + seed + 2.7)) - 0.5) * 0.5;
  f = rot(t * (0.6 + h) * 2.0 + h * 20.0) * f;
  float d = length(f * vec2(1.0 / 0.13, 1.0 / 0.065));
  a = smoothstep(1.1, 0.85, d) * step(h, 0.35);
  return mix(vec3(0.80, 0.22, 0.07), vec3(0.96, 0.66, 0.16), hash(id + seed + 4.4)) * (0.8 + 0.2 * f.y * 8.0);
}
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.35, 0.16, 0.07), vec3(0.85, 0.52, 0.22), smoothstep(0.0, 1.0, uv.y));
  float n = fbm(p * 2.0 + vec2(0.0, t * 0.01));
  col = mix(col, vec3(0.95, 0.70, 0.30), smoothstep(0.45, 0.75, n) * 0.5);
  col = mix(col, vec3(0.55, 0.12, 0.06), smoothstep(0.55, 0.3, fbm(p * 3.0 + 5.0)) * 0.35);
  float a;
  vec3 l = leafLayer(p, 3.0, t, 1.0, a); col = mix(col, l, a * 0.75);
  l = leafLayer(p, 1.8, t * 1.2, 7.0, a); col = mix(col, l, a);
  return col * vignette(uv, 0.4);
}`;

// Thunderstorm: heavy clouds, rain and lightning every few seconds.
SCENES.storm = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float period = 5.3, k = floor(t / period), tt = fract(t / period) * period;
  float fl = exp(-tt * 18.0) + 0.7 * exp(-max(tt - 0.12, 0.0) * 22.0) * step(0.12, tt);
  float n = fbm5(p * 1.7 + vec2(t * 0.03, 0.0));
  vec3 col = mix(vec3(0.14, 0.15, 0.19), vec3(0.46, 0.48, 0.55), smoothstep(0.25, 0.8, n));
  col *= mix(0.75, 1.0, smoothstep(0.0, 0.9, uv.y));
  col = mix(col, vec3(0.13, 0.14, 0.17), smoothstep(0.3, 0.0, uv.y));
  col += vec3(0.55, 0.60, 0.78) * fl * n * 0.8;
  float bx = (hash(vec2(k, 1.0)) - 0.5) * aspect * 0.8;
  float path = bx + 0.09 * (fbm(vec2(uv.y * 7.0, k)) - 0.5) + 0.03 * (noise(vec2(uv.y * 40.0, k)) - 0.5);
  float bolt = smoothstep(0.006, 0.0, abs(p.x - path)) * step(0.3, uv.y) * fl;
  col += vec3(0.85, 0.9, 1.0) * (bolt + smoothstep(0.08, 0.0, abs(p.x - path)) * step(0.3, uv.y) * fl * 0.25);
  // rain: thin slanted streaks, every column falling at its own speed and phase
  float rx = uv.x * aspect * 110.0 + uv.y * 14.0, cx = floor(rx), fx = fract(rx);
  float ry = uv.y * 1.6 + t * (5.0 + 3.0 * hash(vec2(cx, 7.0))) + hash(vec2(cx, 3.0)) * 10.0;
  float fy = fract(ry);
  float streak = step(0.82, hash(vec2(cx, floor(ry)))) * smoothstep(0.18, 0.0, abs(fx - 0.5)) * smoothstep(0.0, 0.25, fy) * smoothstep(0.55, 0.25, fy);
  col += vec3(0.65, 0.70, 0.80) * streak * 0.2;
  return col * vignette(uv, 0.45);
}`;

// Bokeh: big out-of-focus lights in gold, pink and teal drifting over a dark warm background.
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
SCENES.mountains = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(1.0, 0.80, 0.62), vec3(0.42, 0.58, 0.86), smoothstep(0.35, 1.0, uv.y));
  col += vec3(1.0, 0.75, 0.5) * exp(-dot(p - vec2(-0.5, -0.05), p - vec2(-0.5, -0.05)) * 6.0) * 0.35;
  vec3 haze = vec3(0.80, 0.82, 0.92);
  for (int i = 0; i < 4; i++) {
    float d = float(i);
    float base = 0.58 - 0.11 * d;
    float x = p.x * (1.3 + d * 0.6) + d * 5.0 + t * 0.003 * d;
    float ridge = base + (0.16 - d * 0.02) * (fbm(vec2(x, d)) - 0.5) + 0.06 * (1.0 - abs(2.0 * noise(vec2(x * 2.5, d + 3.0)) - 1.0));
    vec3 rc = mix(mix(haze, vec3(0.38, 0.46, 0.62), 0.5), vec3(0.08, 0.14, 0.18), d / 3.0);
    col = mix(col, rc, smoothstep(ridge + 0.002, ridge - 0.002, uv.y));
    col = mix(col, haze, smoothstep(ridge - 0.09, ridge, uv.y) * step(uv.y, ridge) * 0.25 * (1.0 - d / 4.0));
  }
  return col;
}`;

// Meadow: blue sky, rolling green hills, swaying grass and little flowers.
SCENES.meadow = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec3 col = mix(vec3(0.70, 0.86, 0.98), vec3(0.28, 0.55, 0.90), smoothstep(0.35, 1.0, uv.y));
  float c = fbm(vec2(p.x * 1.3 + t * 0.01, p.y * 3.0) * 1.7);
  col = mix(col, vec3(1.0), smoothstep(0.58, 0.78, c) * 0.7 * smoothstep(0.5, 0.8, uv.y));
  float far = 0.44 + 0.05 * sin(p.x * 1.7 + 1.0) + 0.02 * sin(p.x * 4.1);
  col = mix(col, vec3(0.45, 0.66, 0.50), smoothstep(far + 0.002, far - 0.002, uv.y));
  float near = 0.30 + 0.06 * sin(p.x * 1.1 - 0.5);
  float inNear = smoothstep(near + 0.002, near - 0.002, uv.y);
  vec3 grass = mix(vec3(0.22, 0.50, 0.18), vec3(0.45, 0.72, 0.28), smoothstep(0.0, near, uv.y));
  float sway = sin(t * 1.3 + p.x * 3.0) * 0.015;
  grass *= 0.85 + 0.25 * noise(vec2((p.x + sway * (near - uv.y) * 4.0) * 140.0, uv.y * 9.0));
  vec2 fg = vec2(p.x * 40.0, uv.y * 60.0);
  vec2 fid = floor(fg), ff = fract(fg) - 0.5;
  float fh = hash(fid);
  vec3 fc = fh < 0.02 ? vec3(1.0, 0.95, 0.4) : (fh < 0.035 ? vec3(1.0) : vec3(1.0, 0.55, 0.75));
  grass = mix(grass, fc, smoothstep(0.25, 0.1, length(ff)) * step(fh, 0.05) * step(uv.y, near - 0.03));
  col = mix(col, grass, inNear);
  return col;
}`;

// Ice cave: glowing blue ice walls, light from an opening above and sparkling crystals.
SCENES.icecave = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  float n = fbm5(p * 2.6 + vec2(0.0, t * 0.004));
  float open = smoothstep(0.6, 0.15, length((uv - vec2(0.5, 0.82)) * vec2(0.9, 1.7)));
  vec3 col = mix(vec3(0.02, 0.06, 0.14), vec3(0.24, 0.55, 0.76), n * 0.75 + open * 0.55);
  vec2 rp = rot(0.08) * (p - vec2(0.0, 0.45));
  col += vec3(0.75, 0.92, 1.0) * pow(noise(vec2(rp.x * 7.0 + t * 0.04, 0.0)), 3.0) * smoothstep(-1.0, 0.0, rp.y) * open * 0.6;
  col = mix(col, vec3(0.70, 0.86, 0.95), smoothstep(0.22, 0.0, uv.y) * 0.45);
  col += stars(uv * vec2(aspect, 1.0), 60.0, 0.12, t * 1.5) * vec3(0.7, 0.95, 1.0) * 0.7;
  return col * vignette(uv, 0.4);
}`;

// Comic: a slowly turning burst of rays with halftone dots, like a manga panel.
SCENES.comic = /* glsl */`
vec3 scene(vec2 uv, vec2 p, float aspect, float t) {
  vec2 c = p - vec2(0.0, 0.05);
  float a = atan(c.y, c.x) + t * 0.03, r = length(c);
  float wedge = step(0.5, fract(a * 16.0 / 6.2831853));
  vec3 col = mix(vec3(1.0, 0.97, 0.88), vec3(1.0, 0.86, 0.35), wedge);
  float sp = fract(a * 70.0 / 6.2831853 + hash(vec2(floor(a * 70.0 / 6.2831853), 0.0)));
  col = mix(col, vec3(0.15, 0.1, 0.1), smoothstep(0.96, 1.0, sp) * smoothstep(0.35, 0.9, r) * 0.6);
  vec2 g = uv * vec2(aspect, 1.0) * 55.0;
  float dotR = 0.45 * smoothstep(0.25, 0.95, r);
  col = mix(col, vec3(0.95, 0.55, 0.25), smoothstep(dotR, dotR - 0.08, length(fract(g) - 0.5)) * 0.55);
  return col;
}`;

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
  shader('Rainy night', 'rain'),
  shader('Snowfall', 'snow'),
  shader('Deep sea', 'deepsea'),
  shader('Sunset', 'sunset'),
  shader('Clear day', 'clearsky'),
  shader('Beach', 'beach'),
  shader('Forest', 'forest'),
  shader('Mountains', 'mountains'),
  shader('Meadow', 'meadow'),
  shader('City night', 'citynight'),
  shader('Thunderstorm', 'storm'),
  shader('Autumn', 'autumn'),
  shader('Ice cave', 'icecave'),
  shader('Bokeh', 'bokeh'),
  shader('Synthwave', 'synthwave'),
  shader('Comic', 'comic'),
  shader('Soft sky', 'softsky'),
  shader('Pastel', 'pastel'),
  shader('Photo studio', 'photostudio'),
  // user images are inserted here (addImageBackground)
  { name: 'Black', kind: 'color', color: '#000000' },
  { name: 'White', kind: 'color', color: '#ffffff' },
  { name: 'Light grey', kind: 'color', color: '#d4d4d4' },
  { name: 'Grey', kind: 'color', color: '#808080' },
  { name: 'Cream', kind: 'color', color: '#efe7d8' },
  { name: 'Green screen', kind: 'color', color: '#00b140' },
  { name: 'Transparent', kind: 'none', thumb: 'repeating-conic-gradient(#888 0% 25%, #ddd 0% 50%) 0 0 / 10px 10px' },
];
export const DEFAULT_BACKGROUND = 'Studio';
// names saved by older versions
const RENAMED = { 'Starry night': 'Galaxy', 'Dusk': 'Lanterns' };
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
  mesh.setLinear = (on) => { show.uniforms.uLinear.value = on ? 1 : 0; };
  mesh.now = () => time;
  let image = null;
  mesh.set = (bg) => {
    id = bg.kind === 'shader' ? bg.scene : null;
    image = bg.kind === 'image' ? bg : null;
    show.uniforms.map.value = image ? image.texture : target.texture;
    show.uniforms.uUv.value.set(1, 1, 0, 0);
    mesh.visible = !!id || !!image;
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
    if (image) { cover(renderer); return; }
    if (!id) return;
    time += dt; since += dt;
    const resized = fit(renderer, target, BG_MAX_SIZE);
    if (since < 1 / BG_FPS && !resized) return;
    since = 0;
    drawInto(renderer, target, id, time);
  };
  mesh.renderFull = (renderer) => {
    if (image) { cover(renderer); return; }
    if (!id) return;
    full ??= new THREE.WebGLRenderTarget(2, 2, { depthBuffer: false });
    fit(renderer, full, 8192);
    drawInto(renderer, full, id, time);
    show.uniforms.map.value = full.texture;
  };
  mesh.endFull = () => {
    if (image) return;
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
export function analyzeBackground(renderer, name, time = 14) {
  const bg = findBackground(name);
  const C = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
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
