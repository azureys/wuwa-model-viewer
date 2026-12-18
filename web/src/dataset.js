// Dataset templates: a list of shots (pose, camera, framing, expression, lights, background) captured in
// photo mode, which can then be rendered for any character as a LoRA training set (PNG + .txt captions).
//
// The camera is stored relative to the character, not the world: positions are measured from the hips
// along the character's facing / left / up directions and divided by the character's height. Applied to a
// taller or shorter character, the same shot frames the same part of the body.

import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

// ---- character frame
// P: the hips, F: where the character faces (horizontal), L: its left, U: up, H: its height (bind box).
export function charFrame(rig, box, facing) {
  const pelvis = rig.findBone('Bip001Pelvis') ?? rig.findBone('Bip001');
  const P = pelvis ? pelvis.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
  const F = facing.clone().setY(0).normalize();
  const L = new THREE.Vector3().crossVectors(UP, F).normalize();
  const H = Math.max(0.3, box.max.y - box.min.y);
  return { P, F, L, U: UP.clone(), H };
}
const toRel = (fr, v) => { const d = v.clone().sub(fr.P); return [d.dot(fr.F) / fr.H, d.dot(fr.L) / fr.H, d.dot(fr.U) / fr.H].map((x) => +x.toFixed(4)); };
const toWorld = (fr, r) => fr.P.clone().addScaledVector(fr.F, r[0] * fr.H).addScaledVector(fr.L, r[1] * fr.H).addScaledVector(fr.U, r[2] * fr.H);

// The vertical field of view of what the photo frame shows: the whole height of the window when the frame
// is narrower than the window, a band of it when the frame is wider.
export function cropFov(fov, aspect, viewW, viewH) {
  if (!aspect) return fov;
  const visibleH = viewW / viewH > aspect ? viewH : viewW / aspect;
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * visibleH / viewH));
}

export function captureCamera(fr, camera, target, aspect, viewW, viewH) {
  return { pos: toRel(fr, camera.position), target: toRel(fr, target), fov: +cropFov(camera.fov, aspect, viewW, viewH).toFixed(3) };
}
export function placeCamera(fr, cam) {
  return { pos: toWorld(fr, cam.pos), target: toWorld(fr, cam.target), fov: cam.fov };
}

// ---- image size: about `mp` megapixels at the shot's aspect, both sides multiples of 64 (training buckets)
export function shotSize(aspect, mp = 1) {
  const area = mp * 1024 * 1024, a = aspect || 1;
  const w = Math.max(64, Math.round(Math.sqrt(area * a) / 64) * 64), h = Math.max(64, Math.round(Math.sqrt(area / a) / 64) * 64);
  return { w, h };
}
export const ratioToAspect = (r) => (!r || r === 'full' ? null : (([a, b]) => a / b)(r.split(':').map(Number)));

// ---- automatic captions (only a starting point: every shot's tags can be edited)
export const POSE_TAGS = {
  stand: 'standing', hips: 'standing, hands on own hips', behind: 'standing, arms behind back', clasp: 'standing, own hands clasped',
  chest: 'standing, hand on own chest', think: 'standing, thinking, hand on own chin', wave: 'standing, waving', up: 'standing, arms up',
  sit: 'sitting', floor: 'sitting, on floor', hug: 'sitting, hugging own legs', seiza: 'seiza', side: 'sitting, yokozuwari',
  crouch: 'squatting', kneel: 'kneeling', lie: 'lying, on back', lieside: 'lying, on side', stomach: 'lying, on stomach',
};
export const EXPRESSION_TAGS = {
  smile: 'smile', happy: 'smile, happy', laugh: 'laughing, closed eyes, open mouth', grin: 'grin', excited: 'excited, open mouth, smile',
  winkL: 'one eye closed, smile', winkR: 'one eye closed, smile', cheeky: 'one eye closed, grin', smug: 'smug', shy: 'shy, light smile',
  calm: 'closed eyes, light smile', sleepy: 'sleepy, half-closed eyes', bored: 'bored, half-closed eyes', thinking: 'thinking',
  serious: 'serious', angry: 'angry', furious: 'angry, clenched teeth', pout: 'pout', sad: 'sad', upset: 'sad, closed eyes',
  surprised: 'surprised, open mouth', shocked: 'shocked, open mouth', scared: 'scared', disgust: 'disgust',
};
const BG_TAGS = {
  Black: 'simple background, black background', White: 'simple background, white background', 'Light grey': 'simple background, grey background',
  Grey: 'simple background, grey background', Cream: 'simple background', 'Green screen': 'simple background, green background',
  Transparent: 'transparent background', Studio: 'simple background', 'Photo studio': 'simple background', 'Soft sky': 'sky',
  Nebula: 'space', Galaxy: 'starry sky, night', Sakura: 'cherry blossoms', Aurora: 'aurora, night sky', 'Moonlit sea': 'night, ocean, moon',
  Lanterns: 'night, lantern', Fireflies: 'night, fireflies', 'Rainy night': 'night, rain', Snowfall: 'snow', 'Deep sea': 'underwater',
  Sunset: 'sunset', 'Clear day': 'blue sky, day', Beach: 'beach', Forest: 'forest', Mountains: 'mountain', Meadow: 'grass, field',
  'City night': 'city, night', Thunderstorm: 'storm, lightning', Autumn: 'autumn leaves', 'Ice cave': 'ice, cave', Bokeh: 'bokeh',
};

export function angleTags(fr, cam) {
  const d = cam.pos.map((x, i) => x - cam.target[i]);
  const len = Math.hypot(...d) || 1;
  const el = THREE.MathUtils.radToDeg(Math.asin(d[2] / len));
  const az = Math.abs(THREE.MathUtils.radToDeg(Math.atan2(d[1], d[0])));
  const t = [];
  if (el > 25) t.push('from above'); else if (el < -15) t.push('from below');
  if (az > 125) t.push('from behind'); else if (az > 60) t.push('from side');
  return t;
}

// What part of the body the frame shows, from where the bones land inside it.
export function framingTags(rig, camera, aspect) {
  const cam = camera.clone(); cam.aspect = aspect || camera.aspect; cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
  const inside = (name) => {
    const b = rig.findBone(name); if (!b) return null;
    const p = b.getWorldPosition(new THREE.Vector3()).project(cam);
    return Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z < 1 ? p : null;
  };
  const head = inside('Bip001Head'), pelvis = inside('Bip001Pelvis');
  const feet = inside('Bip001LFoot') && inside('Bip001RFoot'), knee = inside('Bip001LCalf') || inside('Bip001RCalf');
  const chest = inside('Bip001Spine2') ?? inside('Bip001Spine1');
  if (!head) return feet ? ['lower body'] : [];
  if (feet) return ['full body'];
  if (knee || (pelvis && pelvis.y > -0.75)) return ['cowboy shot'];
  if (chest && chest.y > -0.9) return ['upper body'];
  return ['portrait', 'close-up'];
}

export function backgroundTags(name) { return BG_TAGS[name] ?? ''; }

export const joinTags = (...parts) => {
  const seen = new Set(), out = [];
  for (const p of parts) for (const t of String(p ?? '').split(',').map((s) => s.trim()).filter(Boolean)) if (!seen.has(t)) { seen.add(t); out.push(t); }
  return out.join(', ');
};

// ---- templates in local storage
export function emptyTemplate(name) {
  return { format: 'wuwa-viewer-dataset', version: 1, name, trigger: '', base: '3d, solo', mp: 1, shots: [] };
}

// ---- zip
export async function zipFiles(files) {
  const { zipSync } = await import('../vendor/fflate.js');
  const obj = {};
  for (const [name, data] of files) obj[name] = [data, { level: name.endsWith('.png') ? 0 : 6 }];
  return zipSync(obj);
}
export function dataUrlBytes(url) {
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b;
}
