// "View in your room": records the characters exactly as they are on screen (animation, physics, expression,
// outfit, hidden pieces, weapons, every character in the scene) as a skinned, animated model and hands it to the
// phone's AR viewer.
//   Android app → .glb with skeleton + morph animation, shown by the app's own ARCore screen (WuwaNative.openAR*)
//   iPhone      → .usdz with a UsdSkel animation, played in a loop by AR Quick Look
//   elsewhere   → the .glb is downloaded
//
// How: every frame of the loop is stepped by the app (its own animation, physics and expression code) and we
// record, for each bone that deforms something, its full transform relative to the model root. In the file all
// those bones are flat siblings, so weapons and props hanging off other skeletons, physics and several
// characters need no special cases. The meshes keep their original (bind pose) vertices and skin weights.
import * as THREE from 'three';

const _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const MAX_JOINTS = 240; // per mesh piece (Filament: 256 bones per renderable)

// toon body materials have uKind; their outline twins have uWidth
const isToonBody = (m) => m?.uniforms?.uKind && !m.uniforms.uWidth;
const isOutline = (m) => !!m?.uniforms?.uWidth;

// ---------------------------------------------------------------- capture

// Start a recording of everything visible under `root`. outline: width multiplier (0 = no outlines).
export function beginCapture(root, { outline = 1 } = {}) {
  root.updateMatrixWorld(true);
  const outlines = new Map(); // geometry → visible outline mesh
  root.traverseVisible((o) => { if (o.isMesh && isOutline(o.material)) outlines.set(o.geometry, o); });
  const items = [], joints = [], jointKey = new Map();
  const jointFor = (key, make) => { let j = jointKey.get(key); if (j === undefined) { j = joints.length; joints.push(make()); jointKey.set(key, j); } return j; };
  root.traverseVisible((o) => {
    if (!o.isMesh || !isToonBody(o.material)) return;
    if (o.material.blending === THREE.AdditiveBlending) return; // glow effects: no meaning without the toon shader
    const g = o.geometry, n = g.attributes.position.count;
    const hide = g.attributes.hide?.array;
    // triangles whose three corners are shown, and the vertices they use
    const src = g.index ? g.index.array : Uint32Array.from({ length: n }, (_, i) => i);
    const remap = new Int32Array(n).fill(-1), tri = [], verts = [];
    for (let t = 0; t < src.length; t += 3) {
      const a = src[t], b = src[t + 1], c = src[t + 2];
      if (hide && (hide[a] > 0.5 || hide[b] > 0.5 || hide[c] > 0.5)) continue;
      for (const v of [a, b, c]) { if (remap[v] < 0) { remap[v] = verts.length; verts.push(v); } tri.push(remap[v]); }
    }
    if (!tri.length) return;
    // which joint (recorded transform) each skin influence of this mesh uses
    const vj = new Uint16Array(verts.length * 4), vw = new Float32Array(verts.length * 4);
    const local = new Map(); // mesh bone index → joint
    if (o.isSkinnedMesh) {
      const si = g.attributes.skinIndex, sw = g.attributes.skinWeight, sk = o.skeleton;
      const group = sk.uuid + ':' + o.parent?.uuid;
      verts.forEach((v, i) => {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += sw.getComponent(v, k);
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(v, k); if (w <= 0) continue;
          const b = si.getComponent(v, k);
          let j = local.get(b);
          if (j === undefined) { j = jointFor(group + ':' + b, () => ({ bone: sk.bones[b], ref: o, inv: sk.boneInverses[b] })); local.set(b, j); }
          vj[i * 4 + k] = j; vw[i * 4 + k] = w / (sum || 1);
        }
      });
    } else {
      const j = jointFor('mesh:' + o.uuid, () => ({ bone: null, ref: o, inv: new THREE.Matrix4() }));
      for (let i = 0; i < verts.length; i++) { vj[i * 4] = j; vw[i * 4] = 1; }
    }
    // morph targets that ever move are decided at the end; keep the source arrays
    const ol = outline > 0 ? outlines.get(g) : null;
    items.push({
      mesh: o, mat: o.material, verts, tri, vj, vw, order: o.renderOrder,
      outline: ol ? { mat: ol.material, width: ol.material.uniforms.uWidth.value * outline } : null,
      morphs: [], // per frame: Float32Array of influences
    });
  });
  if (!items.length) throw new Error('Nothing to show');
  return { root, items, joints, frames: [], shift: null };
}

// Record the current state as the next frame.
export function captureFrame(cap) {
  const { root, items, joints } = cap;
  root.updateMatrixWorld(true);
  for (const it of items) it.mesh.skeleton?.update();
  if (!cap.shift) cap.shift = standOnFloor(cap);
  const rootInv = _m2.copy(root.matrixWorld).invert().premultiply(new THREE.Matrix4().makeTranslation(cap.shift));
  const out = new Float32Array(joints.length * 16);
  joints.forEach((j, i) => {
    const m = _m.copy(rootInv).multiply(j.ref.matrixWorld);
    if (j.bone) m.multiply(j.ref.bindMatrixInverse).multiply(j.bone.matrixWorld);
    m.toArray(out, i * 16);
  });
  cap.frames.push(out);
  // where each mesh's own space sits in the model at the first frame: vertices are stored there, in metres,
  // so AR viewers that size and place the model from its raw vertices (Quick Look) see a person, not a
  // 170 m tall block of centimetres
  // and every joint's constant scale (the rig's centimetre → metre 0.01) moves into its inverse bind, so joint
  // transforms are plain rotations + translations (USD pads bounds by distances measured in joint space)
  if (cap.frames.length === 1) cap.jointScale = joints.map((_, i) => Math.cbrt(Math.abs(_m.fromArray(out, i * 16).determinant())) || 1);
  if (cap.frames.length === 1) for (const it of items) { it.M = new THREE.Matrix4().multiplyMatrices(rootInv, it.mesh.matrixWorld); it.Minv = it.M.clone().invert(); }
  for (const it of items) it.morphs.push(Float32Array.from(it.mesh.morphTargetInfluences ?? []));
}

// Offset that puts the lowest point of the first frame on y = 0, centred on x / z.
function standOnFloor(cap) {
  const box = new THREE.Box3(), inv = new THREE.Matrix4().copy(cap.root.matrixWorld).invert();
  for (const it of cap.items) {
    const step = Math.max(1, Math.floor(it.verts.length / 4000));
    for (let i = 0; i < it.verts.length; i += step) {
      it.mesh.getVertexPosition(it.verts[i], _v); // morphs + skinning
      box.expandByPoint(_v.applyMatrix4(it.mesh.matrixWorld).applyMatrix4(inv));
    }
  }
  return new THREE.Vector3(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
}

// ---------------------------------------------------------------- shared helpers

// Any texture (ImageBitmap or the raw RGBA DataTexture Safari decodes to) → a canvas no larger than maxSize.
function textureCanvas(tex, maxSize) {
  const img = tex?.image;
  if (!img || !img.width || !img.height || img.width < 2) return null;
  const s = Math.min(1, maxSize / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
  const ctx = c.getContext('2d');
  if (img.data) {
    const full = document.createElement('canvas'); full.width = img.width; full.height = img.height;
    full.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.width * img.height * 4), img.width, img.height), 0, 0);
    ctx.drawImage(full, 0, 0, c.width, c.height);
  } else ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// The look of a toon / outline material as plain settings shared by both file formats.
function materialInfo(src) {
  const u = src.uniforms;
  if (u.uWidth) { // outline: flat colour, or the texture times a tint
    const useMap = u.uUseMap.value > 0.5 && u.map.value;
    return { kind: 'outline', map: useMap ? u.map.value : null, color: (useMap ? u.uColorTint.value : u.uColor.value).clone(), alphaMode: 0 };
  }
  const color = u.uTint.value.clone().multiplyScalar(u.uKind.value === 3 ? 1.15 : 1); // eyes are self-lit in the viewer
  return { kind: 'body', map: u.map.value ?? null, color, alphaMode: u.uAlphaMode.value, alphaCut: Math.max(0.01, u.uAlphaCut.value), opacity: Math.min(1, u.uOpacity.value) };
}

// Morph slots of an item that are non-zero in any frame.
function liveMorphs(it) {
  const n = it.morphs[0]?.length ?? 0, live = [];
  for (let k = 0; k < n; k++) if (it.morphs.some((f) => Math.abs(f[k]) > 1e-4)) live.push(k);
  return live;
}

// Bring mesh-space data into model space: points (full transform), directions (normalized), offsets (linear part).
function toModel(arr, M, kind) {
  const e = M.elements, nm = new THREE.Matrix3().getNormalMatrix(M).elements;
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i], y = arr[i + 1], z = arr[i + 2];
    if (kind === 'normal') {
      let a = nm[0] * x + nm[3] * y + nm[6] * z, b = nm[1] * x + nm[4] * y + nm[7] * z, c = nm[2] * x + nm[5] * y + nm[8] * z;
      const l = Math.hypot(a, b, c) || 1; arr[i] = a / l; arr[i + 1] = b / l; arr[i + 2] = c / l;
    } else {
      const t = kind === 'point' ? 1 : 0;
      arr[i] = e[0] * x + e[4] * y + e[8] * z + e[12] * t; arr[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13] * t; arr[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14] * t;
    }
  }
  return arr;
}

// Inverted hull: the surface pushed out along the outline normal, triangles flipped (only its back shows).
function hullPositions(it) {
  const g = it.mesh.geometry, pos = g.attributes.position, oln = g.attributes.olNormal ?? g.attributes.normal, vcol = g.attributes.vcol;
  // the viewer's outline is ~1.1 mm per unit of width at 1 m; the mesh is in centimetres
  const base = 0.11 * it.outline.width;
  const out = new Float32Array(it.verts.length * 3);
  it.verts.forEach((v, i) => {
    const w = base * (vcol ? vcol.getY(v) : 1);
    _v.fromBufferAttribute(oln, v); if (_v.lengthSq() > 0) _v.normalize();
    out[i * 3] = pos.getX(v) + _v.x * w; out[i * 3 + 1] = pos.getY(v) + _v.y * w; out[i * 3 + 2] = pos.getZ(v) + _v.z * w;
  });
  return out;
}
const flipTris = (tri) => { const t = tri.slice(); for (let i = 0; i < t.length; i += 3) { const x = t[i + 1]; t[i + 1] = t[i + 2]; t[i + 2] = x; } return t; };

// Split a mesh's triangles into pieces that each use at most MAX_JOINTS joints.
function splitByJoints(tri, vj, vw) {
  const pieces = [];
  for (let t = 0; t < tri.length; t += 3) {
    const need = new Set();
    for (let c = 0; c < 3; c++) for (let k = 0; k < 4; k++) { const i = tri[t + c] * 4 + k; if (vw[i] > 0) need.add(vj[i]); }
    let p = pieces.find((q) => { let extra = 0; for (const j of need) if (!q.joints.has(j)) extra++; return q.joints.size + extra <= MAX_JOINTS; });
    if (!p) { p = { joints: new Set(), tri: [] }; pieces.push(p); }
    for (const j of need) p.joints.add(j);
    p.tri.push(tri[t], tri[t + 1], tri[t + 2]);
  }
  return pieces;
}

// Per-joint TRS of every frame, with quaternions kept on one hemisphere so interpolation never spins.
function jointTracks(cap) {
  const J = cap.joints.length, F = cap.frames.length;
  const T = new Float32Array(F * J * 3), R = new Float32Array(F * J * 4), S = new Float32Array(F * J * 3);
  for (let f = 0; f < F; f++) for (let j = 0; j < J; j++) {
    _m.fromArray(cap.frames[f], j * 16).decompose(_p, _q, _s);
    _s.divideScalar(cap.jointScale[j]);
    if (f > 0) { const o = ((f - 1) * J + j) * 4; if (_q.x * R[o] + _q.y * R[o + 1] + _q.z * R[o + 2] + _q.w * R[o + 3] < 0) { _q.x = -_q.x; _q.y = -_q.y; _q.z = -_q.z; _q.w = -_q.w; } }
    _p.toArray(T, (f * J + j) * 3); _q.toArray(R, (f * J + j) * 4); _s.toArray(S, (f * J + j) * 3);
  }
  return { T, R, S, J, F };
}

// ---------------------------------------------------------------- .glb (Android)

export async function captureToGLB(cap, { fps = 30, maxTex = 2048 } = {}) {
  const { GLTFExporter } = await import('three/addons/GLTFExporter.js');
  const scene = new THREE.Scene(), texCache = new Map(), matCache = new Map(), disposables = [];
  const tr = jointTracks(cap);
  const bones = cap.joints.map((_, j) => {
    const b = new THREE.Bone(); b.name = 'j' + j;
    b.position.fromArray(tr.T, j * 3); b.quaternion.fromArray(tr.R, j * 4); b.scale.fromArray(tr.S, j * 3);
    scene.add(b);
    return b;
  });
  const tex = (t) => {
    if (!t) return null;
    let c = texCache.get(t);
    if (c === undefined) {
      const cv = textureCanvas(t, maxTex);
      c = cv ? new THREE.CanvasTexture(cv) : null;
      if (c) { c.flipY = false; c.colorSpace = THREE.SRGBColorSpace; c.wrapS = t.wrapS; c.wrapT = t.wrapT; disposables.push(c); }
      texCache.set(t, c);
    }
    return c;
  };
  const material = (src) => {
    let m = matCache.get(src);
    if (m) return m;
    const info = materialInfo(src);
    if (info.kind === 'outline') m = new THREE.MeshBasicMaterial({ name: src.name, color: info.color, map: tex(info.map), side: THREE.FrontSide });
    else {
      m = new THREE.MeshStandardMaterial({ name: src.name, color: info.color, map: tex(info.map), roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
      if (info.alphaMode === 1) m.alphaTest = info.alphaCut;
      else if (info.alphaMode === 2) { m.transparent = true; m.depthWrite = false; m.opacity = info.opacity; }
    }
    matCache.set(src, m); disposables.push(m);
    return m;
  };
  const tracks = [];
  for (let j = 0; j < tr.J; j++) {
    const moves = (arr, n) => { for (let f = 1; f < tr.F; f++) for (let k = 0; k < n; k++) if (Math.abs(arr[(f * tr.J + j) * n + k] - arr[j * n + k]) > 1e-6) return true; return false; };
    if (tr.F < 2) break;
    const times = Float32Array.from({ length: tr.F }, (_, f) => f / fps);
    const pick = (arr, n) => { const o = new Float32Array(tr.F * n); for (let f = 0; f < tr.F; f++) for (let k = 0; k < n; k++) o[f * n + k] = arr[(f * tr.J + j) * n + k]; return o; };
    if (moves(tr.T, 3)) tracks.push(new THREE.VectorKeyframeTrack(`j${j}.position`, times, pick(tr.T, 3)));
    if (moves(tr.R, 4)) tracks.push(new THREE.QuaternionKeyframeTrack(`j${j}.quaternion`, times, pick(tr.R, 4)));
    if (moves(tr.S, 3)) tracks.push(new THREE.VectorKeyframeTrack(`j${j}.scale`, times, pick(tr.S, 3)));
  }
  let meshSeq = 0;
  for (const it of cap.items) {
    const g = it.mesh.geometry, V = it.verts.length;
    const take = (attr, n) => { const o = new Float32Array(V * n); it.verts.forEach((v, i) => { for (let k = 0; k < n; k++) o[i * n + k] = attr.getComponent(v, k); }); return new THREE.BufferAttribute(o, n); };
    const position = take(g.attributes.position, 3), normal = take(g.attributes.normal, 3), uv = take(g.attributes.uv, 2);
    toModel(position.array, it.M, 'point'); toModel(normal.array, it.M, 'normal');
    const live = liveMorphs(it);
    const morphs = live.map((k) => { const a = take(g.morphAttributes.position[k], 3); toModel(a.array, it.M, 'offset'); return a; });
    const hull = it.outline ? new THREE.BufferAttribute(toModel(hullPositions(it), it.M, 'point'), 3) : null;
    for (const piece of splitByJoints(it.tri, it.vj, it.vw)) {
      const list = [...piece.joints], idx = new Map(list.map((j, i) => [j, i]));
      const si = new Uint16Array(V * 4);
      for (let i = 0; i < V * 4; i++) si[i] = it.vw[i] > 0 ? (idx.get(it.vj[i]) ?? 0) : 0;
      const skinIndex = new THREE.Uint16BufferAttribute(si, 4), skinWeight = new THREE.BufferAttribute(it.vw, 4);
      const inverses = list.map((j) => {
        const jt = cap.joints[j];
        const c = cap.jointScale[j];
        return (jt.bone ? new THREE.Matrix4().multiplyMatrices(jt.inv, it.mesh.bindMatrix) : new THREE.Matrix4()).multiply(it.Minv).premultiply(new THREE.Matrix4().makeScale(c, c, c));
      });
      const build = (pos, tri, mat, suffix, order) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', pos); geo.setAttribute('normal', normal); geo.setAttribute('uv', uv);
        geo.setAttribute('skinIndex', skinIndex); geo.setAttribute('skinWeight', skinWeight);
        geo.setIndex(V > 65535 ? new THREE.Uint32BufferAttribute(tri, 1) : new THREE.Uint16BufferAttribute(tri, 1));
        if (morphs.length) { geo.morphAttributes.position = morphs; geo.morphTargetsRelative = true; }
        disposables.push(geo);
        const m = new THREE.SkinnedMesh(geo, mat);
        m.name = 'm' + meshSeq++ + suffix; m.renderOrder = order; m.frustumCulled = false;
        if (morphs.length) {
          m.morphTargetInfluences = live.map((k) => it.morphs[0][k]);
          if (tr.F > 1) {
            const vals = new Float32Array(tr.F * live.length);
            for (let f = 0; f < tr.F; f++) live.forEach((k, i) => { vals[f * live.length + i] = it.morphs[f][k]; });
            tracks.push(new THREE.NumberKeyframeTrack(`${m.name}.morphTargetInfluences`, Float32Array.from({ length: tr.F }, (_, f) => f / fps), vals));
          }
        }
        scene.add(m);
        m.bind(new THREE.Skeleton(list.map((j) => bones[j]), inverses), new THREE.Matrix4());
      };
      build(position, piece.tri, material(it.mat), '', it.order);
      if (hull) build(hull, flipTris(piece.tri), material(it.outline.mat), '_outline', it.order - 1);
    }
  }
  const animations = tracks.length ? [new THREE.AnimationClip('Loop', (tr.F - 1) / fps, tracks)] : [];
  try {
    const buf = await new GLTFExporter().parseAsync(scene, { binary: true, animations });
    return new Uint8Array(buf);
  } finally { for (const d of disposables) d.dispose(); }
}

// ---------------------------------------------------------------- .usdz (iPhone, AR Quick Look)

const num = (x) => { const s = (Math.abs(x) < 1e-9 ? 0 : x).toPrecision(6); return s.includes('e') ? (+s).toString() : s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''); };
const mat4 = (e) => `( (${num(e[0])}, ${num(e[1])}, ${num(e[2])}, ${num(e[3])}), (${num(e[4])}, ${num(e[5])}, ${num(e[6])}, ${num(e[7])}), (${num(e[8])}, ${num(e[9])}, ${num(e[10])}, ${num(e[11])}), (${num(e[12])}, ${num(e[13])}, ${num(e[14])}, ${num(e[15])}) )`;
const extent = (p) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.length; i++) { const k = i % 3; if (p[i] < lo[k]) lo[k] = p[i]; if (p[i] > hi[k]) hi[k] = p[i]; } return `(${lo.map(num).join(', ')}), (${hi.map(num).join(', ')})`; };
// shorter text where full precision buys nothing: unit normals / weights to 3 decimals, positions to 5 digits
const fix3 = (x) => { const s = x.toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
const num5 = (x) => { const s = (Math.abs(x) < 1e-9 ? 0 : x).toPrecision(5); return s.includes('e') ? (+s).toString() : s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''); };
function tuples(arr, n, map = num) { const out = new Array(arr.length / n); for (let i = 0; i < out.length; i++) { let s = '('; for (let k = 0; k < n; k++) s += (k ? ', ' : '') + map(arr[i * n + k]); out[i] = s + ')'; } return out.join(', '); }

export async function captureToUSDZ(cap, { fps = 30, maxTex = 2048 } = {}) {
  const { zipSync, strToU8 } = await import('../vendor/fflate.js');
  const tr = jointTracks(cap);
  const files = { 'model.usda': null };
  const SK = '/Root/Character/Skel';
  // bind transform of each joint: the inverse of its inverse-bind (relative to the first mesh that uses it)
  // bind transforms are taken in model space through the first mesh using each joint (its M), so a mesh's
  // geomBindTransform is the identity (USD and RealityKit pad bounds with distances measured through it)
  const itemOf = new Map(cap.items.map((it) => [it.mesh, it]));
  const refInv = (mesh) => itemOf.get(mesh)?.Minv ?? new THREE.Matrix4();
  const bind = cap.joints.map((j, i) => {
    const c = cap.jointScale[i], m = j.bone ? new THREE.Matrix4().multiplyMatrices(j.inv, j.ref.bindMatrix) : new THREE.Matrix4();
    return m.multiply(refInv(j.ref)).premultiply(new THREE.Matrix4().makeScale(c, c, c)).invert();
  });
  const jointNames = cap.joints.map((_, j) => `"j${j}"`).join(', ');
  let usda = `#usda 1.0
(
    customLayerData = { string creator = "WuWa 3D Viewer" }
    defaultPrim = "Root"
    metersPerUnit = 1
    upAxis = "Y"
    startTimeCode = 0
    endTimeCode = ${Math.max(0, tr.F - 1)}
    timeCodesPerSecond = ${fps}
)

def Xform "Root"
{
    def SkelRoot "Character"
    {
        def Skeleton "Skel" (
            prepend apiSchemas = ["SkelBindingAPI"]
        )
        {
            uniform token[] joints = [${jointNames}]
            uniform matrix4d[] bindTransforms = [${bind.map((m) => mat4(m.elements)).join(', ')}]
            uniform matrix4d[] restTransforms = [${cap.joints.map((_, j) => mat4(new THREE.Matrix4().compose(_p.fromArray(tr.T, j * 3), _q.fromArray(tr.R, j * 4), _s.fromArray(tr.S, j * 3)).elements)).join(', ')}]
            rel skel:animationSource = <${SK}/Anim>

            def SkelAnimation "Anim"
            {
                uniform token[] joints = [${jointNames}]
`;
  const sampled = (type, name, arr, n, map) => {
    if (tr.F === 1) return `                ${type} ${name} = [${tuples(arr.subarray(0, tr.J * n), n, map)}]\n`;
    let s = `                ${type} ${name}.timeSamples = {\n`;
    for (let f = 0; f < tr.F; f++) s += `                    ${f}: [${tuples(arr.subarray(f * tr.J * n, (f + 1) * tr.J * n), n, map)}],\n`;
    return s + '                }\n';
  };
  usda += sampled('float3[]', 'translations', tr.T, 3);
  // USD quaternions are written (real, i, j, k)
  const Rw = new Float32Array(tr.R.length);
  for (let i = 0; i < tr.R.length; i += 4) { Rw[i] = tr.R[i + 3]; Rw[i + 1] = tr.R[i]; Rw[i + 2] = tr.R[i + 1]; Rw[i + 3] = tr.R[i + 2]; }
  usda += sampled('quatf[]', 'rotations', Rw, 4);
  const scalesMove = tr.F > 1 && tr.S.some((x, i) => Math.abs(x - tr.S[i % (tr.J * 3)]) > 1e-6);
  usda += scalesMove ? sampled('half3[]', 'scales', tr.S, 3) : `                half3[] scales = [${tuples(tr.S.subarray(0, tr.J * 3), 3)}]\n`;
  usda += `            }
        }
`;
  // materials and textures
  const mats = new Map(), texIds = new Map(), texJobs = [];
  const texFile = (t) => {
    let id = texIds.get(t);
    if (id === undefined) { id = texIds.size; texIds.set(t, id); texJobs.push([t, id]); }
    return `textures/T${id}.png`;
  };
  const matPath = (src) => {
    let m = mats.get(src);
    if (!m) { m = { name: `M${mats.size}`, info: materialInfo(src) }; mats.set(src, m); }
    return `/Root/Materials/${m.name}`;
  };
  let meshSeq = 0;
  const writeMesh = (it, pos, nor, tri, mat) => {
    const V = pos.length / 3;
    const uvA = it.mesh.geometry.attributes.uv;
    const st = new Float32Array(V * 2);
    for (let i = 0; i < V; i++) { const v = it.verts[i % it.verts.length]; st[i * 2] = uvA.getX(v); st[i * 2 + 1] = 1 - uvA.getY(v); }
    const ji = new Int32Array(V * 4), jw = new Float32Array(V * 4);
    for (let i = 0; i < V * 4; i++) { const s = i % (it.verts.length * 4); ji[i] = it.vj[s]; jw[i] = it.vw[s]; }
    // geomBind: this mesh's bind space relative to the one the joints' bind transforms were taken from
    const ref = cap.joints[it.vj[0]]?.ref;
    const gb = it.mesh.isSkinnedMesh && ref?.isSkinnedMesh ? new THREE.Matrix4().copy(ref.bindMatrix).invert().multiply(it.mesh.bindMatrix) : new THREE.Matrix4();
    gb.multiply(it.Minv).premultiply(ref ? itemOf.get(ref)?.M ?? new THREE.Matrix4() : new THREE.Matrix4()); // points are stored in model space (see captureFrame)
    usda += `
        def Mesh "m${meshSeq++}" (
            prepend apiSchemas = ["SkelBindingAPI", "MaterialBindingAPI"]
        )
        {
            uniform bool doubleSided = 0
            int[] faceVertexCounts = [${new Array(tri.length / 3).fill(3).join(', ')}]
            int[] faceVertexIndices = [${tri.join(', ')}]
            float3[] extent = [${extent(pos)}]
            point3f[] points = [${tuples(pos, 3, num5)}]
            normal3f[] normals = [${tuples(nor, 3, fix3)}] (
                interpolation = "vertex"
            )
            texCoord2f[] primvars:st = [${tuples(st, 2, num5)}] (
                interpolation = "vertex"
            )
            int[] primvars:skel:jointIndices = [${ji.join(', ')}] (
                elementSize = 4
                interpolation = "vertex"
            )
            float[] primvars:skel:jointWeights = [${Array.from(jw, fix3).join(', ')}] (
                elementSize = 4
                interpolation = "vertex"
            )
            matrix4d primvars:skel:geomBindTransform = ${mat4(gb.elements)}
            uniform token subdivisionScheme = "none"
            rel skel:skeleton = <${SK}>
            rel material:binding = <${matPath(mat)}>
        }
`;
  };
  for (const it of cap.items) {
    const g = it.mesh.geometry, V = it.verts.length;
    // the expression of the first frame is baked into the shape (Quick Look plays bones only)
    const pos = new Float32Array(V * 3), nor = new Float32Array(V * 3);
    const mp = g.morphAttributes.position ?? [], inf = it.morphs[0] ?? [];
    it.verts.forEach((v, i) => {
      for (let k = 0; k < 3; k++) {
        let x = g.attributes.position.getComponent(v, k);
        for (let m = 0; m < inf.length; m++) if (inf[m]) x += inf[m] * mp[m].getComponent(v, k);
        pos[i * 3 + k] = x; nor[i * 3 + k] = g.attributes.normal.getComponent(v, k);
      }
    });
    toModel(pos, it.M, 'point'); toModel(nor, it.M, 'normal');
    // double-sided: a second copy facing the other way
    const pos2 = new Float32Array(V * 6); pos2.set(pos); pos2.set(pos, V * 3);
    const nor2 = new Float32Array(V * 6); nor2.set(nor); for (let i = 0; i < V * 3; i++) nor2[V * 3 + i] = -nor[i];
    const tri2 = it.tri.concat(flipTris(it.tri).map((x) => x + V));
    writeMesh(it, pos2, nor2, tri2, it.mat);
    if (it.outline) {
      const hull = hullPositions(it);
      if (inf.length) it.verts.forEach((v, i) => { for (let k = 0; k < 3; k++) for (let m = 0; m < inf.length; m++) if (inf[m]) hull[i * 3 + k] += inf[m] * mp[m].getComponent(v, k); });
      toModel(hull, it.M, 'point');
      writeMesh(it, hull, nor.map((x) => -x), flipTris(it.tri), it.outline.mat);
    }
  }
  usda += `    }

    def Scope "Materials"
    {
`;
  for (const { name, info } of mats.values()) {
    const P = `/Root/Materials/${name}`, c = info.color;
    const inputs = [];
    if (info.map) {
      inputs.push(`color3f inputs:diffuseColor.connect = <${P}/Tex.outputs:rgb>`);
      if (info.alphaMode === 1) inputs.push(`float inputs:opacity.connect = <${P}/Tex.outputs:a>`, `float inputs:opacityThreshold = ${num(info.alphaCut)}`);
      if (info.alphaMode === 2) inputs.push(`float inputs:opacity.connect = <${P}/Tex.outputs:a>`);
    } else inputs.push(`color3f inputs:diffuseColor = (${num(c.r)}, ${num(c.g)}, ${num(c.b)})`);
    if (info.kind === 'outline') inputs.push('color3f inputs:emissiveColor = (0, 0, 0)', 'float inputs:roughness = 1');
    else inputs.push('float inputs:roughness = 0.85');
    inputs.push('float inputs:metallic = 0');
    usda += `        def Material "${name}"
        {
            token outputs:surface.connect = <${P}/Surface.outputs:surface>

            def Shader "Surface"
            {
                uniform token info:id = "UsdPreviewSurface"
                ${inputs.join('\n                ')}
                int inputs:useSpecularWorkflow = 0
                token outputs:surface
            }
${info.map ? `
            def Shader "St"
            {
                uniform token info:id = "UsdPrimvarReader_float2"
                float2 inputs:fallback = (0.0, 0.0)
                token inputs:varname = "st"
                float2 outputs:result
            }

            def Shader "Tex"
            {
                uniform token info:id = "UsdUVTexture"
                asset inputs:file = @${texFile(info.map)}@
                float2 inputs:st.connect = <${P}/St.outputs:result>
                float4 inputs:scale = (${num(c.r)}, ${num(c.g)}, ${num(c.b)}, ${num(info.alphaMode === 2 ? info.opacity : 1)})
                token inputs:sourceColorSpace = "sRGB"
                token inputs:wrapS = "repeat"
                token inputs:wrapT = "repeat"
                float3 outputs:rgb
                float outputs:a
            }
` : ''}        }
`;
  }
  usda += `    }
}
`;
  files['model.usda'] = strToU8(usda);
  usda = null;
  for (const [t, id] of texJobs) {
    const c = textureCanvas(t, maxTex);
    if (!c) continue;
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    files[`textures/T${id}.png`] = new Uint8Array(await blob.arrayBuffer());
  }
  // USDZ: uncompressed, every file's data 64-byte aligned (as in three's USDZExporter)
  let offset = 0;
  for (const name in files) {
    const file = files[name];
    offset += 34 + name.length;
    const mod = offset & 63;
    if (mod !== 4) files[name] = [file, { extra: { 12345: new Uint8Array(64 - mod) } }];
    offset = file.length;
  }
  return zipSync(files, { level: 0 });
}

// AR Quick Look opens from a tap on <a rel="ar"> holding an <img>.
export function quickLookSupported() {
  const a = document.createElement('a');
  return !!a.relList?.supports?.('ar');
}
export function openQuickLook(blobUrl) {
  const a = document.createElement('a');
  a.rel = 'ar';
  a.href = blobUrl + '#allowsContentScaling=1';
  a.append(document.createElement('img'));
  document.body.append(a);
  a.click();
  a.remove();
}
