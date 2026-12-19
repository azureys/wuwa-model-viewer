// Renderer, orbit camera, configurable multi-light rig, backgrounds, floor and screenshots.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { findBackground, createBackdrop, setThumbRenderer, DEFAULT_BACKGROUND, analyzeBackground, prepareEnvironment } from './backgrounds.js';
import { toonGlobals } from './toon.js';
import { PostFX } from './postfx.js';

export const LIGHT_TYPES = {
  directional: 'Directional', point: 'Point', spot: 'Spot', hemisphere: 'Hemisphere', ambient: 'Ambient (shadows)',
};

let lightSeq = 0;
export function newLight(type, over = {}) {
  const base = {
    id: ++lightSeq, type, name: LIGHT_TYPES[type], enabled: true, color: '#ffffff', intensity: 1,
    azimuth: 30, elevation: 35, distance: 2.5, castShadow: false, followCamera: false,
    groundColor: '#6b6f80', angle: 30, penumbra: 0.4, height: 1,
  };
  if (type === 'point' || type === 'spot') base.intensity = 3;
  if (type === 'ambient') base.intensity = 1;
  return { ...base, ...over };
}

export const LIGHT_PRESETS = {
  'Studio': () => [
    newLight('ambient', { intensity: 1 }),
    newLight('directional', { name: 'Key', azimuth: 35, elevation: 40, intensity: 1, castShadow: true }),
    newLight('directional', { name: 'Back', azimuth: 200, elevation: 25, intensity: 0.7, color: '#bfe3ff' }),
  ],
  // Daylight like the game's open world in the sun: a bright warm sky all around (light shadows), a warm
  // sun from above the camera that turns the hair golden, and a hint of rim. Picking it also lowers the
  // shadow strength and lifts saturation (app.js), as the game's sunlit scenes are vivid.
  'Daylight': () => [
    newLight('hemisphere', { color: '#fff1dc', groundColor: '#e6d0ac', intensity: 0.45 }),
    newLight('ambient', { intensity: 0.7, color: '#fff2e4' }),
    newLight('directional', { name: 'Sun', azimuth: 15, elevation: 45, intensity: 1.15, color: '#ffe4bc', castShadow: true, followCamera: true }),
    newLight('directional', { name: 'Sky rim', azimuth: 190, elevation: 30, intensity: 0.3, color: '#fff0d4', followCamera: true }),
  ],
  // Sunset: lit like Daylight (sky all around, soft sun above the camera, light shadows) with the colours
  // of the game's sunsets: a warm sky, a pale warm sun, a violet fill and a warm rim.
  'Soft sunset': () => [
    newLight('hemisphere', { color: '#ffcfa0', groundColor: '#4d4458', intensity: 0.45 }),
    newLight('ambient', { intensity: 0.8, color: '#e2d6ee' }),
    newLight('directional', { name: 'Sun', azimuth: 15, elevation: 45, intensity: 1, color: '#ffdcc0', castShadow: true, followCamera: true }),
    newLight('directional', { name: 'Warm rim', azimuth: 190, elevation: 30, intensity: 0.25, color: '#ffc59a', followCamera: true }),
  ],
  // Night like the game's open world: a cool blue-violet sky light all around, a soft moon from above the
  // camera and no hard rim; the character stays readable, only a little darker and cooler.
  'Night': () => [
    newLight('hemisphere', { color: '#a9b4ee', groundColor: '#4b4866', intensity: 0.5 }),
    newLight('ambient', { intensity: 0.7, color: '#b9c0e6' }),
    newLight('directional', { name: 'Moon', azimuth: 20, elevation: 45, intensity: 0.85, color: '#d5ddff', castShadow: true, followCamera: true }),
    newLight('directional', { name: 'Sky rim', azimuth: 190, elevation: 30, intensity: 0.15, color: '#aebdff', followCamera: true }),
  ],
  'Game menu': () => [
    newLight('ambient', { intensity: 1.05 }),
    newLight('directional', { name: 'Key', azimuth: 20, elevation: 30, intensity: 1, castShadow: true, followCamera: true }),
    newLight('directional', { name: 'Rim', azimuth: 160, elevation: 10, intensity: 0.9, color: '#dff4ff', followCamera: true }),
  ],
  'Sunset': () => [
    newLight('hemisphere', { color: '#ffb27a', groundColor: '#3a2d55', intensity: 0.6 }),
    newLight('ambient', { intensity: 0.7, color: '#d9c6ff' }),
    newLight('directional', { name: 'Sun', azimuth: 70, elevation: 12, intensity: 1.3, color: '#ff9d5c', castShadow: true }),
    newLight('directional', { name: 'Sky', azimuth: 230, elevation: 40, intensity: 0.5, color: '#7d8cff' }),
  ],
  'Flat': () => [newLight('ambient', { intensity: 1.4 })],
};

const _tmp = new THREE.Vector3(), _tmp2 = new THREE.Vector3();

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderScale = Math.min(window.devicePixelRatio || 1, 2);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 200);
    this.camera.position.set(0, 1.0, 4.2);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.9, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 0.15;
    this.controls.maxDistance = 30;
    // pinch / wheel zooms toward the point under the fingers, not toward the middle of the body
    this.controls.zoomToCursor = true;
    this.controls.minPolarAngle = 0.03;
    this.controls.update();
    this.controls.addEventListener('start', () => { this.tween = null; });
    // A touch that never got its "up" (app sent to background mid-gesture, system swipe, a panel opening on top…)
    // used to stay in OrbitControls' list, so every later touch counted as a second finger and the camera
    // stopped rotating until the app was restarted. A new first finger always starts a clean gesture now.
    canvas.addEventListener('pointerdown', (e) => { if (e.isPrimary && this.controls._pointers.length) this.resetGesture(); }, { capture: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.resetGesture(); });
    window.addEventListener('blur', () => this.resetGesture());
    window.addEventListener('pagehide', () => this.resetGesture());
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.lightGroup = new THREE.Group();
    this.scene.add(this.lightGroup);
    this.lightTarget = new THREE.Object3D();
    this.lightTarget.position.set(0, 0.9, 0);
    this.scene.add(this.lightTarget);
    this.lights = [];
    this.lightObjects = new Map();
    this.markers = new THREE.Group();
    this.markers.visible = false;
    this.scene.add(this.markers);
    this.overlays = new THREE.Group(); // on-screen helpers that never go into a screenshot
    this.scene.add(this.overlays);
    this.shadowExtent = 2.2;
    this.focus = new THREE.Vector3(0, 0.9, 0);
    this.focusRadius = 1;
    this.bg = DEFAULT_BACKGROUND;
    setThumbRenderer(this.renderer);
    this.envMatch = 0; this.envAge = 0; this.env = null;
    this.backdrop = createBackdrop();
    this.scene.add(this.backdrop);
    this.floorMode = 'shadow';
    this.floorColor = '#2a2f40';
    this.buildFloor();
    this.onBeforeRender = [];
    this.fx = new PostFX(this.renderer);
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.clock = new THREE.Clock();
    // at most 60 frames a second, whatever the screen's refresh rate (AR runs at the headset's own rate)
    this.maxFps = 60; this.lastFrame = -Infinity;
    this.renderer.setAnimationLoop((t) => {
      if (!this.renderer.xr.isPresenting && this.maxFps) {
        const step = 1000 / this.maxFps;
        if (t - this.lastFrame < step - 1) return;
        this.lastFrame = Math.max(this.lastFrame + step, t - step);
      }
      this.frame();
    });
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this.renderScale);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.applyInset();
    this.applyBackground();
  }
  setRenderScale(s) { this.renderScale = s; this.resize(); }
  // The 3D view always uses the whole screen and the panels float over it. On a computer the rail and the
  // inspector cover its sides, so the picture is shifted (not resized) to centre the scene in the space
  // left between them: insetL / insetR are the pixels they cover.
  setInsets(left, right) {
    if (left === this.insetL && right === this.insetR) return;
    this.insetL = left; this.insetR = right; this.applyInset();
  }
  applyInset() {
    const c = this.camera, w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const d = ((this.insetL ?? 0) - (this.insetR ?? 0)) / 2;
    if (Math.abs(d) < 0.5 || !w || !h) c.clearViewOffset(); else c.setViewOffset(w, h, -d, 0, w, h);
    c.updateProjectionMatrix();
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this.tween) this.stepTween(dt);
    if (this.backdrop.visible) this.backdrop.tick(this.renderer, dt);
    this.envAge += dt;
    if (this.envAge > 1 && this.envMatch > 0 && this.env?.kind === 'shader') this.updateEnv(); // animated scenes change colour slowly
    if (this.envAge > 0.1 && this.envMatch > 0 && this.env?.kind === 'env') this.updateEnv(); // the sun moves round as the camera orbits
    for (const f of this.onBeforeRender) f(dt);
    this.controls.update();
    this.limitCamera();
    this.updateFollowLights();
    this.draw(dt);
  }
  // One frame to the canvas, through the photo effects when any is on.
  draw(dt = 0) {
    const fx = this.fx.active && !this.renderer.xr.isPresenting;
    this.backdrop.setLinear(fx);
    if (!fx) { this.renderer.render(this.scene, this.camera); return; }
    // keep the orbit pivot (the character, or the face in face framing) in focus
    this.fx.render(this.scene, this.camera, { focus: this.camera.position.distanceTo(this.controls.target), dt });
  }

  // ---------- camera ----------
  // Forget any half-finished touch / mouse gesture and any leftover glide from it.
  resetGesture() {
    const c = this.controls;
    for (const id of c._pointers) { try { c.domElement.releasePointerCapture(id); } catch { /* already released */ } }
    c._pointers.length = 0;
    c._pointerPositions = {};
    c.domElement.removeEventListener('pointermove', c._onPointerMove);
    c.domElement.removeEventListener('pointerup', c._onPointerUp);
    c.state = -1; // NONE
    this.stopMotion();
  }
  stopMotion() {
    const c = this.controls;
    c._sphericalDelta.set(0, 0, 0);
    c._panOffset.set(0, 0, 0);
    c._scale = 1;
    c._performCursorZoom = false;
  }
  // Keep the orbit pivot on the character (the camera itself may go anywhere, also below the floor).
  limitCamera() {
    const c = this.controls, cam = this.camera.position, t = c.target;
    if (!c.enabled || this.tween) return;
    // pan / zoom-to-finger can drag the pivot away; pull it back (and the camera with it) so rotating
    // always turns around the character instead of empty space
    // The allowed zone is around where the character stands and also around where it is right now
    // (trackPoints: its hips), so a jump or a flying skill can still be framed.
    const lim = this.focusRadius * 1.1;
    let best = _tmp.subVectors(t, this.focus), bestLen = best.length();
    for (const p of this.trackPoints?.() ?? []) {
      const o = _tmp2.subVectors(t, p), l = o.length();
      if (l < bestLen) { best.copy(o); bestLen = l; }
    }
    if (bestLen > lim) {
      const d = best.setLength(bestLen - lim);
      t.sub(d); cam.sub(d);
    }
  }
  frameObject(box, animate = false) {
    if (!this.setFocusBox(box)) return;
    this.viewPreset('front', animate);
  }
  // What the camera orbits and the lights aim at (one character, or the whole group), without moving the camera.
  // fitWidth: the front view also fits the box's width (a group of characters standing side by side)
  setFocusBox(box, { fitWidth = false } = {}) {
    if (!box || box.isEmpty()) return false;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this.focus.copy(center);
    this.focusRadius = Math.max(size.y, size.x, size.z) / 2;
    this.focusHalfW = fitWidth ? Math.max(size.x, size.z) / 2 : 0;
    this.controls.maxDistance = Math.max(4, this.focusRadius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 3);
    this.lightTarget.position.copy(center);
    // shadows cover everyone, however far apart they stand
    const ext = Math.max(2.2, Math.ceil((Math.max(size.x, size.z) / 2 + 1) * 2) / 2); // half-metre steps: rarely rebuilt
    if (Math.abs(ext - this.shadowExtent) > 0.05) { this.shadowExtent = ext; this.rebuildLights(); }
    this.updateLights();
    return true;
  }
  // name: 'front' (whole body) or 'face' (head and shoulders). animate: glide there instead of jumping.
  viewPreset(name, animate = false) {
    const c = this.focus, r = this.focusRadius;
    // tall enough for the height; on a narrow (portrait) screen also wide enough for a whole group
    const tanH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect;
    const dist = Math.max((r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.08, (this.focusHalfW ?? 0) * 1.12 / tanH + (this.focusHalfW ?? 0) * 0.3);
    const target = new THREE.Vector3(), pos = new THREE.Vector3();
    if (name === 'face') {
      const head = this.headPosition?.() ?? new THREE.Vector3(c.x, c.y + r * 0.82, c.z);
      // keep looking from the current side, just closer
      const side = new THREE.Vector3().subVectors(this.camera.position, this.controls.target).setY(0);
      if (side.lengthSq() < 1e-6) side.set(0, 0, 1);
      side.normalize();
      target.copy(head);
      // head and shoulders fit both ways, also on a narrow portrait screen
      const tv = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      const fd = Math.max(0.22 / tv, 0.16 / (tv * this.camera.aspect));
      pos.copy(head).addScaledVector(side, fd).add(new THREE.Vector3(0, 0.02, 0));
    } else {
      target.copy(c);
      pos.copy(c).addScaledVector(new THREE.Vector3(0, 0.05, 1).normalize(), dist);
    }
    this.resetGesture();
    if (animate) {
      this.tween = { t: 0, p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos, t1: target };
      return;
    }
    this.tween = null;
    this.controls.target.copy(target);
    this.camera.position.copy(pos);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }
  stepTween(dt) {
    const tw = this.tween;
    tw.t = Math.min(1, tw.t + dt / 0.45);
    const e = 1 - Math.pow(1 - tw.t, 3);
    this.camera.position.lerpVectors(tw.p0, tw.p1, e);
    this.controls.target.lerpVectors(tw.t0, tw.t1, e);
    if (tw.t >= 1) this.tween = null;
  }
  // Frame the head when far, the whole body when already close.
  toggleFaceFrame() {
    const full = (this.focusRadius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.08;
    const close = (this.tween?.p1 ?? this.camera.position).distanceTo(this.tween?.t1 ?? this.controls.target) < full * 0.6;
    this.viewPreset(close ? 'front' : 'face', true);
    return close ? 'body' : 'face';
  }

  // ---------- lights ----------
  setLights(list) { this.lights = list; this.rebuildLights(); }
  rebuildLights() {
    for (const o of this.lightObjects.values()) { o.light.removeFromParent(); o.light.dispose?.(); o.marker?.removeFromParent(); }
    this.lightObjects.clear();
    for (const spec of this.lights) {
      let light;
      switch (spec.type) {
        case 'directional': light = new THREE.DirectionalLight(); light.target = this.lightTarget; break;
        case 'point': light = new THREE.PointLight(); break;
        case 'spot': light = new THREE.SpotLight(); light.target = this.lightTarget; break;
        case 'hemisphere': light = new THREE.HemisphereLight(); break;
        default: light = new THREE.AmbientLight();
      }
      if (light.shadow) {
        light.shadow.mapSize.set(2048, 2048);
        light.shadow.bias = -0.0004;
        light.shadow.normalBias = 0.02;
        if (light.isDirectionalLight) { const c = light.shadow.camera, e = this.shadowExtent; c.left = c.bottom = -e; c.right = c.top = e; c.near = 0.1; c.far = 20; }
      }
      this.lightGroup.add(light);
      let marker = null;
      if (spec.type !== 'ambient' && spec.type !== 'hemisphere') {
        marker = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 8), new THREE.MeshBasicMaterial({ color: spec.color }));
        this.markers.add(marker);
      }
      this.lightObjects.set(spec.id, { light, marker });
    }
    this.updateLights();
  }
  lightPosition(spec, camRelative) {
    let az = THREE.MathUtils.degToRad(spec.azimuth), el = THREE.MathUtils.degToRad(spec.elevation);
    const d = spec.type === 'directional' ? 6 : spec.distance;
    if (camRelative) {
      const off = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
      az += Math.atan2(off.x, off.z);
    }
    return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(d).add(this.lightTarget.position);
  }
  updateLights() {
    for (const spec of this.lights) {
      const o = this.lightObjects.get(spec.id); if (!o) continue;
      const { light, marker } = o;
      light.visible = spec.enabled;
      light.color.set(spec.color);
      light.intensity = spec.intensity;
      if (spec.type === 'hemisphere') { light.groundColor.set(spec.groundColor); light.position.set(0, 10, 0); }
      if (spec.type === 'point' || spec.type === 'spot') { light.distance = 0; light.decay = 1.2; }
      if (spec.type === 'spot') { light.angle = THREE.MathUtils.degToRad(spec.angle); light.penumbra = spec.penumbra; }
      if (light.shadow) light.castShadow = !!spec.castShadow && spec.enabled;
      if (spec.type !== 'ambient' && spec.type !== 'hemisphere') light.position.copy(this.lightPosition(spec, spec.followCamera));
      if (marker) { marker.position.copy(spec.type === 'directional' ? this.lightPosition({ ...spec, type: 'point', distance: 1.4 }, spec.followCamera) : light.position); marker.material.color.set(spec.color); marker.visible = spec.enabled; }
    }
  }
  updateFollowLights() { if (this.lights.some((l) => l.followCamera)) this.updateLights(); }

  // ---------- background ----------
  // name: one of BACKGROUNDS in backgrounds.js
  // A 360° environment shows once its picture has loaded (the previous background stays until then);
  // the promise resolves when the background is on screen.
  setBackground(name) { this.bg = findBackground(name).name; return this.applyBackground(); }
  // how 360° environments are shown: { rot (degrees), blur 0..1, bright, ground }
  get envView() { return this.backdrop.envView; }
  // (a change of style may need the painted picture first: the promise resolves when it is on screen)
  setEnvView(v) {
    const style = this.backdrop.envView.style;
    this.backdrop.setEnvView(v);
    if (findBackground(this.bg).kind !== 'env') return Promise.resolve();
    if (this.backdrop.envView.style !== style) return this.applyBackground();
    this.updateEnv();
    return Promise.resolve();
  }
  // ---------- light from the background ----------
  // envMatch 0..1: how much the background colours the character (tint, shadow colour from sky and
  // ground, brightness, and a rim from its brightest spot). 0 leaves the lights exactly as set.
  setEnvMatch(k) { this.envMatch = k; this.updateEnv(); }
  updateEnv() {
    this.envAge = 0;
    const g = toonGlobals, k = this.envMatch ?? 0;
    const hue = (c) => { // the colour with its brightness taken out (luma 1), kept within a sane range
      const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      if (l < 1e-4) return new THREE.Color(1, 1, 1);
      const h = new THREE.Color(Math.min(2.2, Math.max(0.3, c.r / l)), Math.min(2.2, Math.max(0.3, c.g / l)), Math.min(2.2, Math.max(0.3, c.b / l)));
      const l2 = 0.2126 * h.r + 0.7152 * h.g + 0.0722 * h.b;
      h.multiplyScalar(1 / l2);
      return h.setRGB(Math.pow(h.r, 0.6), Math.pow(h.g, 0.6), Math.pow(h.b, 0.6)); // softened: a cast, not a filter
    };
    const white = new THREE.Color(1, 1, 1);
    let a = null;
    if (k > 0 && !this.transparentBackground) { try { a = analyzeBackground(this.renderer, this.bg, this.backdrop.now(), { camera: this.camera, ...this.backdrop.envView }); } catch (e) { console.warn('background light', e); } }
    this.env = a;
    if (!a) {
      g.uEnvTint.value.set(1, 1, 1); g.uEnvSky.value.set(1, 1, 1); g.uEnvGround.value.set(1, 1, 1);
      g.uEnvLevel.value = 1; g.uEnvRim.value.set(0, 0, 0); g.uEnvRimDir.value.set(0, 0);
      return;
    }
    g.uEnvTint.value.copy(white).lerp(hue(a.avg), 0.3 * k);
    g.uEnvSky.value.copy(white).lerp(hue(a.top), 0.6 * k);
    g.uEnvGround.value.copy(white).lerp(hue(a.bottom), 0.6 * k);
    const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    // dark scenes dim the character a little, bright ones lift it; plain colours keep the level
    g.uEnvLevel.value = a.kind !== 'color' ? 1 + k * (0.8 + 0.25 * sm(0.03, 0.45, a.display) - 1) : 1;
    const spot = a.spot, st = spot?.strength ?? 0;
    const rimCol = hue(a.center).lerp(spot ? hue(spot.color) : white, st);
    g.uEnvRim.value.copy(rimCol).multiplyScalar(k * (a.kind !== 'color' ? (0.1 + 0.4 * st) * (0.45 + 0.55 * sm(0.02, 0.35, a.display)) : 0.08 * a.display));
    if (spot && st > 0.3 && Math.hypot(spot.x, spot.y) > 0.05) g.uEnvRimDir.value.set(spot.x, spot.y).normalize(); else g.uEnvRimDir.value.set(0, 0);
  }
  get transparentBackground() { return this.bg === 'Transparent'; }
  applyBackground() {
    const bg = findBackground(this.bg);
    const painted = this.backdrop.envView.style === 'painted';
    if (bg.kind === 'env' && (!bg.texture || (painted && !bg.painted))) {
      this.bgLoading = bg.name;
      return prepareEnvironment(bg, this.renderer, painted).then(() => { if (this.bg === bg.name) return this.applyBackground(); }, (e) => {
        console.warn('environment', bg.id, e);
        if (this.bg === bg.name) this.onBackgroundError?.(bg, e);
      }).finally(() => { if (this.bgLoading === bg.name) this.bgLoading = null; });
    }
    this.scene.background = null;
    this.backdrop.set(bg);
    const clear = bg.kind === 'none';
    this.renderer.setClearColor(0x000000, clear ? 0 : 1);
    document.body.style.background = clear ? 'repeating-conic-gradient(#2a2f3d 0% 25%, #1b1f2a 0% 50%) 0 0 / 24px 24px' : '';
    if (bg.kind === 'color') this.scene.background = new THREE.Color(bg.color);
    this.updateEnv();
    return Promise.resolve();
  }

  // ---------- floor ----------
  buildFloor() {
    this.floor = new THREE.Group();
    this.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.ShadowMaterial({ opacity: 0.25 }));
    this.shadowPlane.rotation.x = -Math.PI / 2; this.shadowPlane.receiveShadow = true;
    this.grid = new THREE.GridHelper(10, 40, 0x6a7390, 0x3a4157);
    this.grid.material.transparent = true; this.grid.material.opacity = 0.5;
    this.disc = new THREE.Mesh(new THREE.CircleGeometry(1.1, 64), new THREE.MeshBasicMaterial({ color: this.floorColor }));
    this.disc.rotation.x = -Math.PI / 2; this.disc.position.y = -0.002;
    this.floor.add(this.shadowPlane, this.grid, this.disc);
    this.scene.add(this.floor);
    this.setFloor(this.floorMode);
  }
  setFloor(mode, color) {
    this.floorMode = mode;
    if (color) { this.floorColor = color; this.disc.material.color.set(color); }
    this.floor.visible = mode !== 'none';
    this.shadowPlane.visible = mode !== 'none';
    this.grid.visible = mode === 'grid';
    this.disc.visible = mode === 'disc';
  }
  setFloorHeight(y) { this.floor.position.y = y; }

  // ---------- screenshot ----------
  // aspect: crop the centre of the view to this width/height ratio (photo mode framing).
  // A photo of what the photo frame shows (`aspect` = width / height of the frame, null = the whole view),
  // `long` pixels on its longer side.
  photo({ aspect = null, long = 3072, transparent = false } = {}) {
    const vw = this.canvas.clientWidth, vh = this.canvas.clientHeight, a = aspect ?? vw / vh;
    const visibleH = vw / vh > a ? vh : vw / a; // the frame is a band of the view when it is wider than the view
    const fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * visibleH / vh));
    const width = Math.round(a >= 1 ? long : long * a), height = Math.round(a >= 1 ? long / a : long);
    return this.renderShot({ width, height, fov, transparent });
  }
  // One image of exactly width × height pixels with the given vertical field of view, whatever the window
  // size (dataset shots). Drawn `supersample` times larger and scaled down, for smooth edges.
  renderShot({ width, height, fov, supersample = 1.5, transparent = false, type = 'image/png', quality = 0.85 }) {
    const r = this.renderer, cam = this.camera;
    const prev = { ratio: r.getPixelRatio(), w: this.canvas.clientWidth, h: this.canvas.clientHeight, aspect: cam.aspect, fov: cam.fov,
      bg: this.scene.background, floor: this.floor.visible, markers: this.markers.visible, backdrop: this.backdrop.visible, overlays: this.overlays.visible };
    this.markers.visible = false; this.overlays.visible = false;
    if (transparent) { this.scene.background = null; this.backdrop.visible = false; r.setClearColor(0, 0); this.floor.visible = false; }
    const gl = r.getContext(), max = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), r.capabilities.maxTextureSize, ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
    const ss = Math.min(supersample, max / Math.max(width, height)); // below 1 only for sizes the GPU cannot draw
    let W = Math.round(width * ss), H = Math.round(height * ss);
    r.setPixelRatio(1); r.setSize(W, H, false);
    // the browser may give a smaller drawing buffer than asked for (it would draw only a corner of the
    // scene, zoomed in): draw at the size it really has
    if (gl.drawingBufferWidth < W || gl.drawingBufferHeight < H) {
      const k = Math.min(gl.drawingBufferWidth / W, gl.drawingBufferHeight / H);
      W = Math.floor(W * k); H = Math.floor(H * k); r.setSize(W, H, false);
    }
    cam.aspect = W / H; cam.fov = fov; cam.clearViewOffset(); cam.updateProjectionMatrix();
    if (this.backdrop.visible) this.backdrop.renderFull(r);
    this.draw();
    const c = document.createElement('canvas'); c.width = width; c.height = height;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(this.canvas, 0, 0, W, H, 0, 0, width, height);
    const url = c.toDataURL(type, quality);
    this.backdrop.endFull();
    this.scene.background = prev.bg; this.floor.visible = prev.floor; this.markers.visible = prev.markers; this.backdrop.visible = prev.backdrop; this.overlays.visible = prev.overlays;
    r.setPixelRatio(prev.ratio); r.setSize(prev.w, prev.h, false);
    cam.aspect = prev.aspect; cam.fov = prev.fov; this.applyInset();
    this.applyBackground();
    return url;
  }
}
