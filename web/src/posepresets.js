// Ready-made poses (standing, sitting, kneeling, lying…) for the Bip001 skeleton of every character.
//
// A pose is written in the character's own frame: x = out to that limb's side (mirrored for the right
// side), y = up, z = forward; lengths in metres for a 1.6 m character (scaled to the real height).
// Each bone gets two directions, so it cannot end up twisted:
//   • where it points (towards its child bone), and
//   • where its local Y axis faces. In the Bip001 (3ds Max Biped) skeleton that axis is the side a joint
//     sticks out to: the kneecap for thighs and shins, the elbow tip for upper arms and forearms, the palm
//     for hands, the front for the spine and neck, the face for the head and the toes for the feet.
// Limbs that must reach a spot of the body (a hand on the hip, under the chin, on a knee) use two-bone
// IK: the elbow or knee goes where its pole says, the hand or foot is then turned on its own.
// All bones are turned from the bind pose, then the body is rotated (lying poses) and raised or lowered
// until the joints that should touch the floor do.
import * as THREE from 'three';

const B = (n) => 'Bip001' + n;
const FEET = 'feet'; // standing: the feet stay where they are in the bind pose
const both = (n, lift) => [[B('L' + n), lift], [B('R' + n), lift]];

// ---- building blocks (all values in the character frame, see above)
const relaxedArm = { upper: [0.16, -1, 0.02], fore: [0.1, -1, 0.14], elbow: [0.25, 0, -1], palm: [-1, 0, 0.15], fingers: [0.05, -1, 0.12] };
const standLeg = { thigh: [0.06, -1, 0], calf: [0.04, -1, -0.03], knee: [0.08, 0, 1], sole: [0, -1, 0], toes: [0.1, 0, 1] };
const STAND = { spine: [0, 1, 0.03], neck: [0, 1, 0.08] };

// Each pose: group (for the menu), label, body (spine / neck / head), arms and legs (both sides, the right
// one mirrored) or L / R for one side, ground (floor contacts) and lie ('back' | 'side').
export const POSE_PRESETS = [
  // ---------------- standing
  { id: 'stand', group: 'Standing', label: 'Standing', ...STAND, arms: relaxedArm, legs: standLeg, ground: FEET },
  { id: 'hips', group: 'Standing', label: 'Hands on hips', ...STAND,
    arms: { ik: ['Pelvis', [0.15, 0.07, -0.02]], elbow: [1, 0, -0.45], palm: [-1, 0, 0], fingers: [-0.15, -0.45, 1] },
    legs: { ...standLeg, thigh: [0.12, -1, 0], calf: [0.05, -1, -0.02] }, ground: FEET },
  { id: 'behind', group: 'Standing', label: 'Hands behind the back', spine: [0, 1, 0], neck: [0, 1, 0.1],
    arms: { ik: ['Pelvis', [0.05, 0.02, -0.15]], elbow: [0.6, 0, -1], palm: [0, 0.2, -1], fingers: [-1, -0.4, 0] },
    legs: standLeg, ground: FEET },
  { id: 'clasp', group: 'Standing', label: 'Hands clasped in front', spine: [0, 1, 0.05], neck: [0, 1, 0.15],
    arms: { ik: ['Pelvis', [0.035, -0.04, 0.15]], elbow: [1, 0, -0.5], palm: [-1, 0, 0.2], fingers: [-0.35, -1, 0.3] },
    legs: { ...standLeg, thigh: [0.03, -1, 0.02] }, ground: FEET },
  { id: 'chest', group: 'Standing', label: 'Hand on the chest', ...STAND, legs: standLeg, ground: FEET,
    L: relaxedArm,
    R: { ik: ['Spine2', [-0.05, -0.04, 0.13]], elbow: [1, -0.7, -0.2], palm: [0, 0, -1], fingers: [-1, 0.35, 0] } },
  { id: 'think', group: 'Standing', label: 'Thinking', spine: [0, 1, 0.05], neck: [0, 1, 0.12], legs: standLeg, ground: FEET,
    R: { ik: ['Head', [-0.025, 0.0, 0.11]], elbow: [0.35, -1, 0.1], palm: [0.1, 0.1, -1], fingers: [-0.25, 1, 0.2] },
    L: { ik: ['Spine', [-0.11, 0.06, 0.13]], elbow: [1, -0.3, -0.2], palm: [0, 0.3, -1], fingers: [-1, 0, 0] } },
  { id: 'wave', group: 'Standing', label: 'Waving', ...STAND, legs: standLeg, ground: FEET,
    L: relaxedArm,
    R: { upper: [1, 0.2, 0.15], fore: [0.2, 1, 0.12], elbow: [0, -1, -0.3], palm: [0, 0, 1], fingers: [0.1, 1, 0] } },
  { id: 'up', group: 'Standing', label: 'Arms up', spine: [0, 1, -0.03], neck: [0, 1, -0.05],
    arms: { upper: [0.25, 1, 0.05], fore: [0.08, 1, 0.02], elbow: [0.2, 0, -1], palm: [-1, 0, 0], fingers: [0, 1, 0] },
    legs: standLeg, ground: FEET },
  // ---------------- sitting and kneeling
  { id: 'sit', group: 'Sitting and kneeling', label: 'Sitting (chair)', spine: [0, 1, 0.05], neck: [0, 1, 0.1],
    arms: { ik: ['$Calf', [0.0, 0.07, -0.13]], elbow: [0.5, 0, -1], palm: [0, -1, 0], fingers: [0, -0.3, 1] },
    legs: { thigh: [0.12, -0.03, 1], knee: [0, 1, 0.05], calf: [0.03, -1, 0.04], calfKnee: [0, 0, 1], sole: [0, -1, 0], toes: [0.12, 0, 1] },
    ground: FEET, note: 'There is no chair: the character sits in the air at chair height.' },
  { id: 'floor', group: 'Sitting and kneeling', label: 'Sitting on the floor', spine: [0, 1, -0.2], neck: [0, 1, 0.2],
    arms: { ik: ['Pelvis', [0.17, -0.06, -0.16]], elbow: [0.4, 0, -1], palm: [0, -1, 0], fingers: [0.35, 0, -1] },
    legs: { thigh: [0.12, 0.08, 1], knee: [0, 1, 0], calf: [0.04, -0.12, 1], calfKnee: [0, 1, 0], sole: [0.05, -0.35, 1], toes: [0.12, 1, 0.3] },
    ground: [[B('Pelvis'), 0.11], ...both('Calf', 0.055), ...both('Foot', 0.05), ...both('Hand', 0.035)] },
  { id: 'hug', group: 'Sitting and kneeling', label: 'Hugging the knees', spine: [0, 1, 0.3], neck: [0, 1, 0.3],
    arms: { ik: ['$Calf', [-0.04, -0.07, 0.07]], elbow: [1, 0, -0.3], palm: [0, 0, -1], fingers: [-1, 0, 0] },
    legs: { thigh: [0.08, 0.8, 0.65], knee: [0, 0.6, 1], calf: [0.02, -1, 0.1], calfKnee: [0, 0.1, 1], sole: [0, -1, 0], toes: [0.1, 0, 1] },
    ground: [[B('Pelvis'), 0.11], ...both('Toe0', 0.015), ...both('Foot', 0.07)] },
  { id: 'seiza', group: 'Sitting and kneeling', label: 'Kneeling (seiza)', spine: [0, 1, 0.02], neck: [0, 1, 0.1],
    arms: { ik: ['$Calf', [-0.02, 0.07, -0.11]], elbow: [0.5, 0, -1], palm: [0, -1, 0], fingers: [-0.1, -0.2, 1] },
    legs: { thigh: [0.06, -0.12, 1], knee: [0, 1, 0], calf: [0.02, -0.12, -1], calfKnee: [0, -1, 0], sole: [0, 1, 0.1], toes: [0, -0.15, -1] },
    ground: [...both('Calf', 0.055), ...both('Foot', 0.05)] },
  { id: 'side', group: 'Sitting and kneeling', label: 'Sitting sideways', spine: [0.12, 1, 0], neck: [-0.1, 1, 0.1],
    L: { ik: ['Pelvis', [0.24, -0.06, -0.02]], elbow: [0.3, 0, -1], palm: [0, -1, 0], fingers: [0.6, 0, 0.6] },
    R: { ik: ['~Calf', [0.05, 0.08, -0.08]], elbow: [1, -0.2, -0.3], palm: [0, -1, 0], fingers: [-0.6, -0.2, 0.6] },
    legL: { thigh: [0.25, -0.1, 1], knee: [0, 1, 0], calf: [-0.95, -0.12, -0.3], calfKnee: [0, -0.2, 1], sole: [0, 0.2, -1], toes: [-1, 0, -0.1] },
    legR: { thigh: [0.35, -0.12, 0.85], knee: [0, 1, 0.1], calf: [-0.75, -0.1, -0.65], calfKnee: [0, -0.3, 1], sole: [0, 0.3, -1], toes: [-0.6, 0, -0.6] },
    ground: [[B('Pelvis'), 0.11], ...both('Calf', 0.055), ...both('Foot', 0.05), [B('LHand'), 0.035]] },
  { id: 'crouch', group: 'Sitting and kneeling', label: 'Crouching', spine: [0, 1, 0.5], neck: [0, 1, 0.05],
    arms: { ik: ['$Calf', [0.01, 0.04, 0.1]], elbow: [0.5, 0, -1], palm: [0, -1, 0], fingers: [0, -0.6, 1] },
    legs: { thigh: [0.35, 0.3, 1], knee: [0, 0.6, 1], calf: [0.06, -1, -0.45], calfKnee: [0, 0.35, 1], sole: [0, -1, 0], toes: [0.15, 0, 1] },
    ground: FEET },
  { id: 'kneel', group: 'Sitting and kneeling', label: 'Kneeling on one knee', spine: [0, 1, 0.08], neck: [0, 1, 0.08],
    legL: { thigh: [0.1, -0.05, 1], knee: [0, 1, 0], calf: [0.03, -1, 0.02], calfKnee: [0, 0, 1], sole: [0, -1, 0], toes: [0.1, 0, 1] },
    legR: { thigh: [0.08, -1, -0.2], knee: [0, 0, 1], calf: [0.02, -0.12, -1], calfKnee: [0, -1, 0], sole: [0, -0.6, -1], toes: [0, -1, -0.25] },
    L: { ik: ['$Calf', [-0.02, 0.06, -0.1]], elbow: [0.6, 0, -1], palm: [0, -1, 0], fingers: [-0.1, -0.4, 1] },
    R: relaxedArm,
    ground: [[B('LFoot'), 0.07], [B('LToe0'), 0.015], [B('RCalf'), 0.055], [B('RToe0'), 0.015]] },
  // ---------------- lying
  { id: 'lie', group: 'Lying', label: 'Lying on the back', lie: 'back', spine: [0, 1, 0], neck: [0, 1, 0.05],
    arms: { upper: [0.33, -1, 0], fore: [0.25, -1, 0.05], elbow: [0.2, 0, -1], palm: [-0.2, 0, -1], fingers: [0.15, -1, 0] },
    legs: { ...standLeg, thigh: [0.07, -1, 0], calf: [0.02, -1, 0], toes: [0.2, 0, 1] },
    ground: [[B('Pelvis'), 0.1], [B('Spine2'), 0.1], [B('Head'), 0.09], ...both('Calf', 0.06), ...both('Foot', 0.05)] },
  { id: 'lieside', group: 'Lying', label: 'Lying on the side', lie: 'side', spine: [0, 1, 0.08], neck: [0, 1, 0.15],
    legL: { thigh: [0.02, -1, 0.35], knee: [0, 0, 1], calf: [0, -1, -0.3], calfKnee: [0, 0, 1], sole: [0, -1, 0], toes: [0, -0.3, 1] },
    legR: { thigh: [-0.05, -1, 0.55], knee: [0, 0, 1], calf: [0, -1, -0.15], calfKnee: [0, 0, 1], sole: [0, -1, 0], toes: [0, -0.3, 1] },
    L: { upper: [0.1, 0.25, 1], fore: [-0.4, 0.9, 0.3], elbow: [0, -1, 0], palm: [-0.3, 0, -1], fingers: [-0.3, 1, 0] },
    R: { ik: ['Pelvis', [0.12, 0.1, 0.06]], elbow: [1, 0.5, -0.3], palm: [-1, 0, 0], fingers: [0, -0.4, 1] },
    ground: [[B('Pelvis'), 0.15], [B('Spine2'), 0.14], [B('Head'), 0.13], ...both('Calf', 0.06), ...both('Foot', 0.05)] },
  // "the pose": on the stomach, propped on the elbows, chin in the hands, lower legs up in the air.
  // Posed standing (the floor will be in front of her, +z) and then laid face down.
  { id: 'stomach', group: 'Lying', label: 'Lying on the stomach', lie: 'front',
    spine: [0, 1, -0.6], neck: [0, 0.75, -0.66], head: { up: [0, 0.35, -1], face: [0, 1, 0.3] },
    arms: { ik: ['Head', [0.045, 0.1, 0.07]], elbow: [0.45, 0, 1], palm: [-1, 0, 0.1], fingers: [-0.15, 0.35, -1] },
    legL: { thigh: [0.08, -1, 0.05], knee: [0, 0, 1], calf: [0.06, -0.3, -1], calfKnee: [0, -1, 0], sole: [0, -0.1, -1], toes: [0.05, -1, 0.15] },
    legR: { thigh: [0.06, -1, 0.05], knee: [0, 0, 1], calf: [-0.15, 0.25, -1], calfKnee: [0, -1, 0], sole: [0, 0.2, -1], toes: [-0.1, -1, -0.1] },
    ground: [[B('Pelvis'), 0.11], ...both('Forearm', 0.045), ...both('Calf', 0.055)] },
];

// ---------------------------------------------------------------- the solver
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _m0 = new THREE.Matrix4(), _m1 = new THREE.Matrix4();
const wpos = (b) => b.getWorldPosition(new THREE.Vector3());

// The character's frame in the bind pose: forward from heels to toes, up, and which world side the
// left limbs are on (some exports are mirrored).
function frame(rig) {
  const pos = (n) => { const b = rig.findBone(n); return b ? wpos(b) : null; };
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

// Turns a bone so that the direction to its child (or its local X when it has none) points along `dir`
// and its local Y faces `hint` as closely as it can.
function orient(rig, name, childName, dir, hint) {
  const b = rig.findBone(name);
  if (!b?.parent || !dir) return;
  b.updateWorldMatrix(true, false);
  const qw = b.getWorldQuaternion(_q);
  const c = childName ? rig.findBone(childName) : null;
  const d0 = c ? wpos(c).sub(wpos(b)) : new THREE.Vector3(1, 0, 0).applyQuaternion(qw);
  if (d0.lengthSq() < 1e-14) return;
  d0.normalize();
  const d1 = dir.clone().normalize();
  const y0 = new THREE.Vector3(0, 1, 0).applyQuaternion(qw);
  y0.addScaledVector(d0, -y0.dot(d0));
  const y1 = hint ? hint.clone().addScaledVector(d1, -hint.dot(d1)) : null;
  let turn;
  if (y0.lengthSq() > 1e-8 && y1 && y1.lengthSq() > 1e-8) {
    y0.normalize(); y1.normalize();
    _m0.makeBasis(d0, y0, new THREE.Vector3().crossVectors(d0, y0));
    _m1.makeBasis(d1, y1, new THREE.Vector3().crossVectors(d1, y1));
    turn = new THREE.Quaternion().setFromRotationMatrix(_m1.multiply(_m0.transpose()));
  } else {
    turn = new THREE.Quaternion().setFromUnitVectors(d0, d1);
  }
  const world = turn.multiply(qw);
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
  const height = head ? Math.max(0.5, (wpos(head).y - floorY) / 0.88) : 1.6;
  const k = height / 1.6;
  // a direction of the character frame; side 'L' / 'R' mirrors x
  const vec = (v, side) => {
    if (!v) return null;
    const s = side === 'L' ? fr.sideL : side === 'R' ? -fr.sideL : 1;
    return new THREE.Vector3().addScaledVector(fr.X, v[0] * s).addScaledVector(fr.U, v[1]).addScaledVector(fr.F, v[2]);
  };
  // where the feet are in the bind pose (for standing poses)
  const ground = preset.ground === FEET
    ? ['Foot', 'Toe0'].flatMap((n) => both(n, 0)).map(([n]) => { const b = rig.findBone(n); return b ? [n, (wpos(b).y - floorY) / height] : null; }).filter(Boolean)
    : preset.ground ?? [];

  // torso and head
  if (preset.spine) orient(rig, B('Spine'), B('Neck'), vec(preset.spine), fr.F);
  if (preset.neck) orient(rig, B('Neck'), B('Head'), vec(preset.neck), fr.F);
  if (preset.head) orient(rig, B('Head'), null, vec(preset.head.up), vec(preset.head.face));

  // a point next to a joint of the body: ['Pelvis', offset], '$Calf' = same side, '~Calf' = other side
  const spot = ([bone, off], side) => {
    const other = side === 'L' ? 'R' : 'L';
    const n = B(bone.replace(/^\$/, side).replace(/^~/, other));
    const b = rig.findBone(n); if (!b) return null;
    return wpos(b).add(vec(off.map((x) => x * k), side));
  };
  // two-bone IK: upper → mid → end reaches `target`, the middle joint sticks out towards `pole`
  const reach = (upper, mid, end, target, pole, side) => {
    const a = rig.findBone(upper), m = rig.findBone(mid), e = rig.findBone(end);
    if (!a || !m || !e || !target) return;
    const A = wpos(a), l1 = A.distanceTo(wpos(m)), l2 = wpos(m).distanceTo(wpos(e));
    const toT = target.clone().sub(A);
    const d = THREE.MathUtils.clamp(toT.length(), Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
    const n = toT.normalize();
    const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), hgt = Math.sqrt(Math.max(l1 * l1 - x * x, 0));
    const p = vec(pole, side); p.addScaledVector(n, -p.dot(n));
    if (p.lengthSq() < 1e-8) p.copy(fr.F).negate().addScaledVector(n, fr.F.dot(n)); // pole along the limb: elbow / knee back
    p.normalize();
    const M = A.clone().addScaledVector(n, x).addScaledVector(p, hgt);
    const T = A.clone().addScaledVector(n, d);
    orient(rig, upper, mid, M.clone().sub(A), p);
    orient(rig, mid, end, T.clone().sub(wpos(m)), p);
  };

  // legs first (arm targets can be on the knees)
  for (const side of ['L', 'R']) {
    const g = preset['leg' + side] ?? preset.legs;
    if (!g) continue;
    const S = (n) => B(side + n);
    if (g.ik) reach(S('Thigh'), S('Calf'), S('Foot'), spot(g.ik, side), g.knee, side);
    else {
      orient(rig, S('Thigh'), S('Calf'), vec(g.thigh, side), vec(g.knee, side));
      orient(rig, S('Calf'), S('Foot'), vec(g.calf, side), vec(g.calfKnee ?? g.knee, side));
    }
    orient(rig, S('Foot'), null, vec(g.sole, side), vec(g.toes, side));
  }
  for (const side of ['L', 'R']) {
    const g = preset[side] ?? preset.arms;
    if (!g) continue;
    const S = (n) => B(side + n);
    if (g.ik) reach(S('UpperArm'), S('Forearm'), S('Hand'), spot(g.ik, side), g.elbow, side);
    else {
      orient(rig, S('UpperArm'), S('Forearm'), vec(g.upper, side), vec(g.elbow, side));
      orient(rig, S('Forearm'), S('Hand'), vec(g.fore, side), vec(g.elbow, side));
    }
    orient(rig, S('Hand'), S('Finger2'), vec(g.fingers, side), vec(g.palm, side));
  }

  if (preset.lie && root?.parent) {
    // lying across the default view: on the back face up, face down ('front'), or on the left side
    const turn = preset.lie === 'side'
      ? new THREE.Quaternion().setFromAxisAngle(fr.F, (Math.PI / 2) * fr.sideL)
      : new THREE.Quaternion().setFromAxisAngle(fr.U, Math.PI / 2).multiply(new THREE.Quaternion().setFromUnitVectors(fr.F, preset.lie === 'front' ? fr.U.clone().negate() : fr.U));
    root.quaternion.copy(root.parent.getWorldQuaternion(_q2).invert().multiply(turn.multiply(root.getWorldQuaternion(_q))));
    root.updateMatrixWorld(true);
  }
  // raise / lower the whole body until the lowest of its floor joints touches the floor
  if (root?.parent && ground.length) {
    let shift = -Infinity;
    for (const [n, lift] of ground) {
      const b = rig.findBone(n); if (!b) continue;
      shift = Math.max(shift, floorY + lift * (preset.ground === FEET ? height : k) - wpos(b).y);
    }
    if (Number.isFinite(shift) && Math.abs(shift) > 1e-5) {
      const p = root.getWorldPosition(_a);
      p.y += shift;
      root.position.copy(root.parent.worldToLocal(p));
    }
  }
  rig.group.updateMatrixWorld(true);
}
