// Dataset templates: a list of shots (pose, camera, framing, expression, lights, background) captured in
// photo mode, which can then be rendered for any character as a set of training images (captions are
// left to a tagging tool).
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

// ---- templates in local storage
export function emptyTemplate(name) {
  return { format: 'wuwa-viewer-dataset', version: 1, name, size: 'photo', shots: [] };
}

// ---- zip
export async function zipFiles(files) {
  const { zipSync } = await import('../vendor/fflate.js');
  const obj = {};
  for (const [name, data] of files) obj[name] = [data, { level: 0 }]; // PNGs are compressed already
  return zipSync(obj);
}
export function dataUrlBytes(url) {
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b;
}
