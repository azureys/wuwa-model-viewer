// Pose tool (FK rotation gizmo, two-bone IK for hands/feet, hip move), pose import/export,
// and simple spring physics so hair, skirts and ribbons trail the movement.
import * as THREE from 'three';
import { TransformControls } from 'three/addons/TransformControls.js';

export const BODY_PARTS = [
  { label: 'Head', bone: 'Bip001Head' }, { label: 'Neck', bone: 'Bip001Neck' },
  { label: 'Chest', bone: 'Bip001Spine2' }, { label: 'Torso', bone: 'Bip001Spine1' }, { label: 'Waist', bone: 'Bip001Spine' },
  { label: 'Hips', bone: 'Bip001Pelvis' }, { label: 'Center (move)', bone: 'Bip001', move: true },
  { label: 'Shoulder L', bone: 'Bip001LClavicle' }, { label: 'Shoulder R', bone: 'Bip001RClavicle' },
  { label: 'Arm L', bone: 'Bip001LUpperArm' }, { label: 'Arm R', bone: 'Bip001RUpperArm' },
  { label: 'Elbow L', bone: 'Bip001LForearm' }, { label: 'Elbow R', bone: 'Bip001RForearm' },
  { label: 'Hand L', bone: 'Bip001LHand', ik: ['Bip001LUpperArm', 'Bip001LForearm'] },
  { label: 'Hand R', bone: 'Bip001RHand', ik: ['Bip001RUpperArm', 'Bip001RForearm'] },
  { label: 'Thigh L', bone: 'Bip001LThigh' }, { label: 'Thigh R', bone: 'Bip001RThigh' },
  { label: 'Knee L', bone: 'Bip001LCalf' }, { label: 'Knee R', bone: 'Bip001RCalf' },
  { label: 'Foot L', bone: 'Bip001LFoot', ik: ['Bip001LThigh', 'Bip001LCalf'] },
  { label: 'Foot R', bone: 'Bip001RFoot', ik: ['Bip001RThigh', 'Bip001RCalf'] },
  { label: 'Toes L', bone: 'Bip001LToe0' }, { label: 'Toes R', bone: 'Bip001RToe0' },
];
export const FINGER_PARTS = ['L', 'R'].flatMap((s) => [0, 1, 2, 3, 4].flatMap((f) => [
  { label: `${['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'][f]} ${s === 'L' ? 'L' : 'R'} ${1}`, bone: `Bip001${s}Finger${f}` },
  { label: `${['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'][f]} ${s === 'L' ? 'L' : 'R'} ${2}`, bone: `Bip001${s}Finger${f}1` },
  { label: `${['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'][f]} ${s === 'L' ? 'L' : 'R'} ${3}`, bone: `Bip001${s}Finger${f}2` },
]));

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

export class PoseTool {
  constructor(viewer, onChange) {
    this.viewer = viewer;
    this.onChange = onChange;
    this.active = false;
    this.rig = null;
    this.selected = null; // { bone, part }
    this.mode = 'rotate';
    this.space = 'local';
    this.gizmo = new TransformControls(viewer.camera, viewer.canvas);
    this.gizmo.setSize(0.8);
    this.gizmoHelper = this.gizmo.getHelper ? this.gizmo.getHelper() : this.gizmo;
    viewer.scene.add(this.gizmoHelper);
    this.gizmo.enabled = false;
    this.gizmoHelper.visible = false;
    this.ikTarget = new THREE.Object3D();
    viewer.scene.add(this.ikTarget);
    this.undo = [];
    this.gizmo.addEventListener('dragging-changed', (e) => {
      viewer.controls.enabled = !e.value;
      if (e.value) this.pushUndo();
    });
    this.gizmo.addEventListener('objectChange', () => {
      if (this.selected?.ik && this.mode === 'move') this.solveIK();
      this.onChange?.();
    });
    this.markers = new THREE.Group();
    this.markers.visible = false;
    viewer.scene.add(this.markers);
    this.markerMat = new THREE.MeshBasicMaterial({ color: 0x7fd1c7, depthTest: false, transparent: true, opacity: 0.85 });
    this.markerSelMat = new THREE.MeshBasicMaterial({ color: 0xf0b860, depthTest: false, transparent: true, opacity: 0.95 });
  }

  setRig(rig) {
    this.rig = rig; this.deselect(); this.undo = [];
    this.markers.clear();
    if (!rig) return;
    const geo = new THREE.SphereGeometry(0.011, 10, 8);
    for (const p of BODY_PARTS) {
      const b = rig.findBone(p.bone); if (!b) continue;
      const m = new THREE.Mesh(geo, this.markerMat);
      m.renderOrder = 10; m.userData.part = p; m.userData.bone = b;
      this.markers.add(m);
    }
  }

  setActive(on) {
    this.active = on;
    this.markers.visible = on;
    if (!on) { this.deselect(); this.gizmo.dragging = false; this.viewer.controls.enabled = true; }
  }

  updateMarkers() {
    if (!this.markers.visible) return;
    for (const m of this.markers.children) {
      m.userData.bone.getWorldPosition(m.position);
      m.material = this.selected?.bone === m.userData.bone ? this.markerSelMat : this.markerMat;
    }
    if (this.selected?.ik && this.mode !== 'move') this.selected.bone.getWorldPosition(this.ikTarget.position);
  }

  pick(raycaster) {
    if (!this.markers.visible) return false;
    const hits = raycaster.intersectObjects(this.markers.children, false);
    if (!hits.length) return false;
    this.select(hits[0].object.userData.bone, hits[0].object.userData.part);
    return true;
  }

  select(bone, part = null) {
    if (!bone) return;
    this.selected = { bone, part, ik: part?.ik ?? null, move: !!part?.move };
    this.attach();
    this.onChange?.('select');
  }
  deselect() { this.selected = null; this.gizmo.detach(); this.gizmo.enabled = false; this.gizmoHelper.visible = false; }

  setMode(mode) { this.mode = mode; this.attach(); }
  setSpace(space) { this.space = space; this.gizmo.setSpace(space); }

  attach() {
    const s = this.selected; if (!s) return;
    this.gizmo.enabled = true; this.gizmoHelper.visible = true;
    if (this.mode === 'move' && s.ik) {
      s.bone.getWorldPosition(this.ikTarget.position);
      this.gizmo.attach(this.ikTarget); this.gizmo.setMode('translate'); this.gizmo.setSpace('world');
    } else if (this.mode === 'move' && s.move) {
      this.gizmo.attach(s.bone); this.gizmo.setMode('translate'); this.gizmo.setSpace('world');
    } else {
      this.gizmo.attach(s.bone); this.gizmo.setMode('rotate'); this.gizmo.setSpace(this.space);
    }
  }

  // Analytic two-bone IK: rotates upper and mid bones so the end bone reaches the target.
  solveIK() {
    const s = this.selected; if (!s?.ik || !this.rig) return;
    const upper = this.rig.findBone(s.ik[0]), mid = this.rig.findBone(s.ik[1]), end = s.bone;
    if (!upper || !mid) return;
    upper.updateWorldMatrix(true, true);
    const a = upper.getWorldPosition(new THREE.Vector3());
    const b = mid.getWorldPosition(new THREE.Vector3());
    const c = end.getWorldPosition(new THREE.Vector3());
    const t = this.ikTarget.position.clone();
    const lab = a.distanceTo(b), lcb = b.distanceTo(c);
    const lat = THREE.MathUtils.clamp(a.distanceTo(t), 0.001, lab + lcb - 0.0001);
    // bend plane normal from current pose
    const bend = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, b));
    if (bend.lengthSq() < 1e-10) bend.set(1, 0, 0);
    bend.normalize();
    // current and desired angles
    const ac = new THREE.Vector3().subVectors(c, a);
    const ab = new THREE.Vector3().subVectors(b, a);
    const ba = ab.clone().negate(), bc = new THREE.Vector3().subVectors(c, b);
    const ac_ab_0 = Math.acos(THREE.MathUtils.clamp(ac.clone().normalize().dot(ab.clone().normalize()), -1, 1));
    const ba_bc_0 = Math.acos(THREE.MathUtils.clamp(ba.clone().normalize().dot(bc.clone().normalize()), -1, 1));
    const ac_ab_1 = Math.acos(THREE.MathUtils.clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
    const ba_bc_1 = Math.acos(THREE.MathUtils.clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb), -1, 1));
    const at = new THREE.Vector3().subVectors(t, a);
    const axis0 = ac.clone().cross(ab).normalize();
    if (axis0.lengthSq() < 1e-8) axis0.copy(bend);
    const axis1 = ac.clone().cross(at).normalize();
    const rot = (bone, axisWorld, angle) => {
      if (!isFinite(angle) || Math.abs(angle) < 1e-6) return;
      const pw = bone.parent.getWorldQuaternion(_q1);
      const bw = bone.getWorldQuaternion(_q2);
      const dq = new THREE.Quaternion().setFromAxisAngle(axisWorld, angle);
      const nw = dq.multiply(bw);
      bone.quaternion.copy(pw.invert().multiply(nw));
      bone.updateWorldMatrix(false, true);
    };
    rot(upper, axis0, ac_ab_1 - ac_ab_0);
    rot(mid, axis0, ba_bc_1 - ba_bc_0);
    if (axis1.lengthSq() > 1e-8) {
      const ac2 = new THREE.Vector3().subVectors(end.getWorldPosition(_v1), upper.getWorldPosition(_v2));
      const ang = ac2.angleTo(at);
      const ax = ac2.clone().cross(at).normalize();
      if (ax.lengthSq() > 1e-8) rot(upper, ax, ang);
    }
  }

  pushUndo() {
    if (!this.rig) return;
    this.undo.push(this.capture());
    if (this.undo.length > 40) this.undo.shift();
  }
  popUndo() { const p = this.undo.pop(); if (p) this.apply(p); }

  capture() {
    const bones = {};
    for (const b of this.rig.bones) {
      const n = b.userData.name;
      bones[n] = { q: b.quaternion.toArray().map((x) => +x.toFixed(6)), p: b.position.toArray().map((x) => +x.toFixed(4)) };
    }
    return { format: 'wuwa-viewer-pose', version: 1, character: this.rig.label, bones };
  }
  apply(pose) {
    const unknown = [];
    for (const [n, v] of Object.entries(pose.bones ?? {})) {
      const b = this.rig.findBone(n);
      if (!b) { unknown.push(n); continue; }
      if (v.q) b.quaternion.fromArray(v.q);
      if (v.p) b.position.fromArray(v.p);
    }
    this.rig.group.updateMatrixWorld(true);
    this.onChange?.();
    return unknown;
  }
  resetBone() {
    const b = this.selected?.bone; if (!b) return;
    this.pushUndo();
    const d = b.userData.bind; b.quaternion.copy(d.q); b.position.copy(d.p);
    this.onChange?.();
  }
  mirror() {
    // copy the selected side's rotation to the other side (mirrored across the character's sagittal plane)
    const b = this.selected?.bone; if (!b) return;
    const n = b.userData.name;
    const other = n.includes('L') && /Bip001L|_L_|_L$/.test(n) ? n.replace(/Bip001L/, 'Bip001R').replace(/_L_/, '_R_').replace(/_L$/, '_R')
      : n.replace(/Bip001R/, 'Bip001L').replace(/_R_/, '_L_').replace(/_R$/, '_L');
    const o = this.rig.findBone(other); if (!o || o === b) return;
    this.pushUndo();
    // Bip skeletons mirror local rotations by negating x/y in the bone's local frame
    const bd = b.userData.bind.q, od = o.userData.bind.q;
    const delta = bd.clone().invert().multiply(b.quaternion);
    const md = new THREE.Quaternion(-delta.x, -delta.y, delta.z, delta.w);
    o.quaternion.copy(od).multiply(md);
    this.onChange?.();
  }
}

// ---------- spring bones ----------
// Wind: a steady push in one world direction, with gusts, flutter (each strand a little out of step) and
// optionally a direction that wanders all around. Shared by every character (app.js passes one object).
export const WIND_DEFAULTS = { on: false, strength: 0.6, gusts: 0.5, flutter: 0.4, swirl: 0, dir: [0, 0, -1], hairOnly: true };
const WIND_ACC = 20; // m/s² at strength 1 (scaled per bone length, see REF_LEN)
export function windAt(w, t, out = new THREE.Vector3()) {
  out.fromArray(w.dir).normalize();
  if (w.swirl > 0) {
    // the direction wanders around the vertical axis; at swirl 1 it can come from anywhere
    const a = w.swirl * Math.PI * (Math.sin(0.21 * t) + 0.6 * Math.sin(0.53 * t + 1.3) + 0.3 * Math.sin(1.1 * t + 0.4)) / 1.3;
    out.applyAxisAngle(_up, a);
    out.y += w.swirl * 0.25 * Math.sin(0.37 * t + 2.1); out.normalize();
  }
  const gust = Math.max(0.08, 1 + w.gusts * (0.55 * Math.sin(1.13 * t) + 0.3 * Math.sin(2.71 * t + 0.8) + 0.2 * Math.sin(5.93 * t + 2.1)));
  return out.multiplyScalar(w.strength * WIND_ACC * gust);
}
const _up = new THREE.Vector3(0, 1, 0), _w = new THREE.Vector3(), _side = new THREE.Vector3(), _f = new THREE.Vector3();

export class SpringBones {
  constructor() {
    this.enabled = false;
    this.stiffness = 0.12;
    this.damping = 0.35;
    this.gravity = 0.4;
    this.hairOnly = false; // physics only on hair (clothes keep their animated shape)
    this.wind = null; // a WIND_DEFAULTS-like object, or null; wind.hairOnly: the wind pushes only hair
    this.chains = [];
    this.rig = null;
    this.time = 0;
    this.applied = false;
  }
  setRig(rig) {
    this.rig = rig;
    this.chains = [];
    if (!rig) return;
    const dyn = (b) => /^(Bone_(Hair|Piao|Skirt|Other|Chest|Tail|Prop)|Hair|Skirt|Ribbon)/i.test(b.userData.name ?? '');
    const seen = new Set();
    let i = 0;
    for (const b of rig.bones) {
      if (seen.has(b) || !dyn(b) || !(b.parent?.isBone)) continue;
      seen.add(b); // a bone listed twice would be simulated twice per step and drift
      const child = b.children.find((c) => c.isBone);
      // the end of a strand: carry on in the direction from the parent to it, in the bone's own frame
      let tailLocal;
      if (child && child.position.lengthSq() > 1e-8) tailLocal = child.position.clone();
      else if (b.position.lengthSq() > 1e-8) tailLocal = b.position.clone().applyQuaternion(b.quaternion.clone().invert()).normalize().multiplyScalar(Math.max(b.position.length() * 0.8, 2));
      else tailLocal = new THREE.Vector3(3, 0, 0);
      const hair = /hair/i.test(b.userData.name ?? '');
      this.chains.push({ bone: b, tailLocal, hair, u: null, up: null, head: new THREE.Vector3(), depth: depthOf(b), base: new THREE.Quaternion(), written: null, phase: (i++ * 2.399) % (Math.PI * 2) });
    }
    this.chains.sort((a, b) => a.depth - b.depth);
  }
  get hairCount() { return this.chains.filter((c) => c.hair).length; }
  reset() { for (const c of this.chains) c.u = null; }
  // The rotation the animation or the pose put on a bone. When nobody touched it since our last write,
  // it is still the one we stored, so a paused pose keeps a fixed rest shape (instead of drifting).
  restBase(c) {
    const b = c.bone;
    if (c.written && b.quaternion.equals(c.written)) b.quaternion.copy(c.base);
    else c.base.copy(b.quaternion);
  }
  releaseChain(c) {
    if (c.written && c.bone.quaternion.equals(c.written)) c.bone.quaternion.copy(c.base);
    c.written = null; c.u = null;
  }
  // physics turned off: put every bone back where the animation or pose had it
  release() {
    for (const c of this.chains) this.releaseChain(c);
    this.applied = false;
  }
  update(dt) {
    if (!this.enabled || !this.rig || !dt) { if (this.applied) this.release(); return; }
    this.applied = true;
    // steps of at most 1/60 s (slow frames are split), so the hair looks the same at any frame rate
    const n = Math.min(4, Math.max(1, Math.ceil(dt * 60 - 1e-3)));
    for (let i = 0; i < n; i++) this.step(dt / n);
  }
  step(dt) {
    this.time += dt;
    const g = _g.set(0, -this.gravity * 9.8, 0);
    const w = this.wind?.on && this.wind.strength > 0 ? windAt(this.wind, this.time, _w) : null;
    if (w) { _side.crossVectors(w, _up); if (_side.lengthSq() < 1e-8) _side.set(1, 0, 0); _side.normalize(); }
    const flutter = w ? this.wind.flutter * w.length() * 0.6 : 0;
    const windHairOnly = !!this.wind?.hairOnly;
    // stiffness and damping are tuned per 1/60 s; scale them to this step's length so the pull back to the
    // rest shape (and so how far wind and gravity can push) is the same on 60, 120 or 240 Hz screens
    const r = dt * 60, pull = Math.min(1, this.stiffness * r * r), keep = Math.pow(1 - this.damping, r);
    for (const c of this.chains) {
      const b = c.bone;
      if (this.hairOnly && !c.hair) { if (c.written || c.u) this.releaseChain(c); continue; }
      this.restBase(c);
      b.updateWorldMatrix(true, false);
      const pm = b.parent.matrixWorld;
      // hidden pieces are often bones scaled to zero: nothing to simulate (and no valid rotation to compute)
      if (Math.abs(pm.determinant()) < 1e-18) { c.u = null; continue; }
      const head = b.getWorldPosition(_v1);
      const target = _v2.copy(c.tailLocal).applyMatrix4(b.matrixWorld);
      const uT = _v4.subVectors(target, head), len = uT.length();
      // The tail is simulated relative to the bone's head (u = tail − head): the strand swings when its
      // parent turns, and only a little (INERTIA) when the whole character moves, so it never shakes.
      // First frame, or the character jumped (moved, placed elsewhere, animation restarted): start at rest.
      if (!c.u || len < 1e-6 || head.distanceToSquared(c.head) > 0.09) {
        c.head.copy(head);
        if (!c.u) { c.u = new THREE.Vector3(); c.up = new THREE.Vector3(); }
        c.u.copy(uT); c.up.copy(uT); c.written = null;
        continue;
      }
      const dh = _v3.subVectors(head, c.head);
      c.head.copy(head);
      c.u.addScaledVector(dh, -INERTIA); c.up.addScaledVector(dh, -INERTIA);
      const vel = _d3.subVectors(c.u, c.up).multiplyScalar(keep);
      c.up.copy(c.u);
      // forces bend each bone by an angle that does not depend on its length (short bones of hair would
      // otherwise fold over: the pull back is proportional to the length, so the push is too)
      const k = (dt * dt * len) / REF_LEN;
      c.u.add(vel).addScaledVector(g, k);
      if (w && (!windHairOnly || c.hair)) {
        // strands further along a chain move more freely and a little out of step with each other
        const t = this.time, ph = c.phase + c.depth * 0.7;
        _f.copy(w).addScaledVector(_side, flutter * Math.sin(8.3 * t + ph)).addScaledVector(_up, flutter * 0.5 * Math.cos(6.1 * t + ph * 1.3));
        c.u.addScaledVector(_f, k);
      }
      c.u.lerp(uT, pull);
      if (!(c.u.lengthSq() > 1e-16) || !Number.isFinite(c.u.x + c.u.y + c.u.z)) { c.u.copy(uT); c.up.copy(uT); continue; }
      c.u.setLength(len);
      // rotate the bone from its animated direction to the simulated one, worked out in the parent's own
      // space so mirrored (negative-scale) and stretched parents come out right
      const inv = _m1.copy(pm).invert();
      const h = _d3.copy(head).applyMatrix4(inv);
      const fP = _d1.copy(target).applyMatrix4(inv).sub(h);
      const tP = _d2.copy(head).add(c.u).applyMatrix4(inv).sub(h);
      if (fP.lengthSq() < 1e-16 || tP.lengthSq() < 1e-16) continue;
      const dq = _q2.setFromUnitVectors(fP.normalize(), tP.normalize());
      if (!Number.isFinite(dq.x + dq.y + dq.z + dq.w)) continue;
      b.quaternion.premultiply(dq);
      b.updateWorldMatrix(false, false);
      (c.written ??= new THREE.Quaternion()).copy(b.quaternion);
    }
  }
}
// how much of a move of the whole character the hair lags behind (0 = none, 1 = all of it)
const INERTIA = 0.2;
// forces are scaled as if every bone were this long (metres): gravity 0.4 bends a bone about 2°
const REF_LEN = 0.25;
const _g = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3(), _d3 = new THREE.Vector3(), _m1 = new THREE.Matrix4();
function depthOf(o) { let d = 0; while (o.parent) { d++; o = o.parent; } return d; }
