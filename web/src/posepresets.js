// Ready-made poses (standing, sitting, crouching, lying…) for the Bip001 skeleton of every character.
// A pose is a list of limb directions in the character's own frame (x = out to that limb's side,
// y = up, z = forward), not bone rotations: each bone is turned the least amount that points it at
// its child along that direction, starting from the bind pose. So the same pose fits every body size
// and doesn't depend on how the bones' axes happen to be set up. Afterwards the body is lowered or
// raised until the joints that should touch the floor do.
import * as THREE from 'three';

const B = (n) => 'Bip001' + n;
// [bone, child it points at, direction]; L/R entries are mirrored automatically
const chain = (o) => [
  o.spine && [B('Spine'), B('Neck'), o.spine],
  o.neck && [B('Neck'), B('Head'), o.neck],
  ...['L', 'R'].flatMap((s) => [
    o.arm && [B(s + 'UpperArm'), B(s + 'Forearm'), o.arm, s],
    o.fore && [B(s + 'Forearm'), B(s + 'Hand'), o.fore, s],
    o.hand && [B(s + 'Hand'), B(s + 'Finger2'), o.hand, s],
    o.thigh && [B(s + 'Thigh'), B(s + 'Calf'), o.thigh, s],
    o.calf && [B(s + 'Calf'), B(s + 'Foot'), o.calf, s],
    o.foot && [B(s + 'Foot'), B(s + 'Toe0'), o.foot, s],
  ]),
].filter(Boolean);
const both = (n, lift) => [[B('L' + n), lift], [B('R' + n), lift]];
const FEET = 'feet'; // keep the feet where they are in the bind pose

export const POSE_PRESETS = [
  { id: 'stand', label: 'Standing', ground: FEET, dirs: chain({
    spine: [0, 1, 0.02], neck: [0, 1, 0.06],
    arm: [0.2, -1, 0], fore: [0.12, -1, 0.12], hand: [0.08, -1, 0.15],
    thigh: [0.05, -1, 0], calf: [0.03, -1, -0.03], foot: [0.1, -0.35, 1],
  }) },
  { id: 'hips', label: 'Hands on hips', ground: FEET, dirs: chain({
    spine: [0, 1, 0], neck: [0, 1, 0.05],
    arm: [0.75, -0.6, -0.15], fore: [-0.73, -0.67, 0.14], hand: [-0.55, -0.55, 0.5],
    thigh: [0.12, -1, 0], calf: [0.02, -1, -0.02], foot: [0.15, -0.35, 1],
  }) },
  { id: 'sit', label: 'Sitting (chair)', ground: FEET, dirs: chain({
    spine: [0, 1, 0.05], neck: [0, 1, 0.08],
    arm: [0.15, -1, 0.3], fore: [-0.05, -0.35, 1], hand: [-0.1, -0.5, 1],
    thigh: [0.1, -0.05, 1], calf: [0.03, -1, 0.05], foot: [0.08, -0.35, 1],
  }), note: 'There is no chair: the character sits in the air at chair height.' },
  { id: 'floor', label: 'Sitting on the floor', dirs: chain({
    spine: [0, 1, -0.2], neck: [0, 1, 0.18],
    arm: [0.35, -1, -0.25], fore: [0.2, -1, -0.12], hand: [0.15, -0.35, -1],
    thigh: [0.12, 0, 1], calf: [0.05, -0.05, 1], foot: [0.05, 0.9, 0.4],
  }), ground: [[B('Pelvis'), 0.075], ...both('Calf', 0.03), ...both('Foot', 0.03), ...both('Hand', 0.02)] },
  { id: 'crouch', label: 'Crouching', ground: FEET, dirs: chain({
    spine: [0, 1, 0.5], neck: [0, 1, 0.1],
    arm: [0.25, -0.9, 0.45], fore: [-0.05, -0.25, 1], hand: [0, -0.6, 1],
    thigh: [0.4, 0.1, 1], calf: [0.05, -1, -0.6], foot: [0.1, -0.3, 1],
  }) },
  { id: 'lie', label: 'Lying down', lie: true, dirs: chain({
    spine: [0, 1, 0], neck: [0, 1, 0.05],
    arm: [0.35, -1, 0], fore: [0.25, -1, 0.05], hand: [0.2, -1, 0.05],
    thigh: [0.07, -1, 0], calf: [0.02, -1, 0], foot: [0.05, -0.2, 1],
  }), ground: [[B('Pelvis'), 0.07], [B('Spine2'), 0.07], [B('Head'), 0.07], ...both('Calf', 0.035), ...both('Foot', 0.04)] },
];

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

// The character's frame in the bind pose: forward from heels to toes, up, and which world side the
// left limbs are on (some exports are mirrored).
function frame(rig) {
  const pos = (n) => { const b = rig.findBone(n); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
  const U = new THREE.Vector3(0, 1, 0);
  const F = new THREE.Vector3();
  for (const s of ['L', 'R']) {
    const f = pos(B(s + 'Foot')), t = pos(B(s + 'Toe0'));
    if (f && t) F.add(t.sub(f));
  }
  F.y = 0;
  if (F.lengthSq() < 1e-10) F.set(0, 0, 1).applyQuaternion(rig.group.getWorldQuaternion(new THREE.Quaternion())).setY(0);
  F.normalize();
  const X = new THREE.Vector3().crossVectors(U, F).normalize();
  const center = pos(B('Pelvis')) ?? pos(B(''));
  const l = pos(B('LThigh')) ?? pos(B('LUpperArm'));
  const sideL = l && center && l.sub(center).dot(X) < 0 ? -1 : 1;
  return { U, F, X, sideL };
}

function aim(rig, name, childName, dir) {
  const b = rig.findBone(name), c = rig.findBone(childName);
  if (!b || !c || !b.parent) return;
  const d = c.getWorldPosition(_b).sub(b.getWorldPosition(_a));
  if (d.lengthSq() < 1e-12) return;
  d.normalize();
  const turn = new THREE.Quaternion().setFromUnitVectors(d, dir);
  const world = turn.multiply(b.getWorldQuaternion(_q));
  b.quaternion.copy(b.parent.getWorldQuaternion(_q2).invert().multiply(world));
  b.updateMatrixWorld(true);
}

// Poses the rig (call with the pose tool active so the animation doesn't overwrite it).
export function applyPosePreset(rig, preset) {
  rig.resetToBind();
  rig.group.updateMatrixWorld(true);
  const fr = frame(rig);
  const root = rig.findBone(B(''));
  const floorY = rig.group.getWorldPosition(new THREE.Vector3()).y;
  const head = rig.findBone(B('Head'));
  const height = head ? Math.max(0.5, (head.getWorldPosition(_a).y - floorY) / 0.88) : 1.6;
  // where the feet are in the bind pose (for standing poses)
  const ground = preset.ground === FEET
    ? ['Foot', 'Toe0'].flatMap((n) => both(n, 0)).map(([n]) => { const b = rig.findBone(n); return b ? [n, (b.getWorldPosition(_a).y - floorY) / height] : null; }).filter(Boolean)
    : preset.ground ?? [];

  for (const [name, child, v, side] of preset.dirs) {
    const s = side === 'L' ? fr.sideL : side === 'R' ? -fr.sideL : 1;
    const dir = new THREE.Vector3().addScaledVector(fr.X, v[0] * s).addScaledVector(fr.U, v[1]).addScaledVector(fr.F, v[2]).normalize();
    aim(rig, name, child, dir);
  }
  if (preset.lie && root?.parent) {
    // on the back, face up, lying across the default view
    const turn = new THREE.Quaternion().setFromAxisAngle(fr.U, Math.PI / 2).multiply(new THREE.Quaternion().setFromUnitVectors(fr.F, fr.U));
    root.quaternion.copy(root.parent.getWorldQuaternion(_q2).invert().multiply(turn.multiply(root.getWorldQuaternion(_q))));
    root.updateMatrixWorld(true);
  }
  // raise / lower the whole body until the lowest of its floor joints touches the floor
  if (root?.parent && ground.length) {
    let shift = -Infinity;
    for (const [n, lift] of ground) {
      const b = rig.findBone(n); if (!b) continue;
      shift = Math.max(shift, floorY + lift * height - b.getWorldPosition(_a).y);
    }
    if (Number.isFinite(shift) && Math.abs(shift) > 1e-5) {
      const p = root.getWorldPosition(_a);
      p.y += shift;
      root.position.copy(root.parent.worldToLocal(p));
    }
  }
  rig.group.updateMatrixWorld(true);
}
