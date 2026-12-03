// "View in your room": freezes the character exactly as it is on screen (pose, expression, outfit,
// hidden pieces, weapon) into a plain static model and hands it to the phone's AR viewer.
//   Android app → .glb, shown by the app's own ARCore screen (WuwaNative.openAR*)
//   iPhone      → .usdz, shown by AR Quick Look (Safari's built-in AR viewer)
//   elsewhere   → the .glb is downloaded
import * as THREE from 'three';

const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _m = new THREE.Matrix4(), _sm = new THREE.Matrix4();
const _nm = new THREE.Matrix3();

// toon body materials have uKind; their outline twins have uWidth (outlines are left out of AR)
const isToonBody = (m) => m?.uniforms?.uKind && !m.uniforms.uWidth;

// Skin matrix of vertex i of a skinned mesh (in the mesh's bind space), like SkinnedMesh.applyBoneTransform.
function skinMatrix(mesh, i, out) {
  const sk = mesh.skeleton, si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight;
  out.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const e = out.elements;
  for (let k = 0; k < 4; k++) {
    const w = sw.getComponent(i, k); if (w === 0) continue;
    const b = si.getComponent(i, k);
    _sm.multiplyMatrices(sk.bones[b].matrixWorld, sk.boneInverses[b]);
    const s = _sm.elements;
    for (let j = 0; j < 16; j++) e[j] += s[j] * w;
  }
  return out.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix);
}

// Every visible body section, posed and in world space, without the triangles of hidden pieces.
function bakeMeshes(root) {
  root.updateMatrixWorld(true);
  const out = [];
  root.traverseVisible((o) => {
    if (!o.isMesh || !isToonBody(o.material)) return;
    const mat = o.material;
    if (mat.blending === THREE.AdditiveBlending) return; // glow effects: no meaning without the toon shader
    o.skeleton?.update();
    const g = o.geometry, pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    const hide = g.attributes.hide?.array;
    const n = pos.count;
    const P = new Float32Array(n * 3), N = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      o.getVertexPosition(i, _v); // morphs + skinning
      _v.applyMatrix4(o.matrixWorld);
      P[i * 3] = _v.x; P[i * 3 + 1] = _v.y; P[i * 3 + 2] = _v.z;
      if (nor) {
        _n.fromBufferAttribute(nor, i);
        if (o.isSkinnedMesh) _n.applyMatrix3(_nm.setFromMatrix4(skinMatrix(o, i, _m)));
        _n.applyMatrix3(_nm.getNormalMatrix(o.matrixWorld)).normalize();
        N[i * 3] = _n.x; N[i * 3 + 1] = _n.y; N[i * 3 + 2] = _n.z;
      }
    }
    // keep only the triangles whose three corners are shown, then drop the unused vertices
    const src = g.index ? g.index.array : Array.from({ length: n }, (_, i) => i);
    const remap = new Int32Array(n).fill(-1), tri = [];
    let next = 0;
    for (let t = 0; t < src.length; t += 3) {
      const a = src[t], b = src[t + 1], c = src[t + 2];
      if (hide && (hide[a] > 0.5 || hide[b] > 0.5 || hide[c] > 0.5)) continue;
      for (const v of [a, b, c]) { if (remap[v] < 0) remap[v] = next++; tri.push(remap[v]); }
    }
    if (!tri.length) return;
    const P2 = new Float32Array(next * 3), N2 = new Float32Array(next * 3), U2 = new Float32Array(next * 2);
    for (let v = 0; v < n; v++) {
      const r = remap[v]; if (r < 0) continue;
      P2.set(P.subarray(v * 3, v * 3 + 3), r * 3);
      N2.set(N.subarray(v * 3, v * 3 + 3), r * 3);
      if (uv) { U2[r * 2] = uv.getX(v); U2[r * 2 + 1] = uv.getY(v); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P2, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(N2, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(U2, 2));
    geo.setIndex(next > 65535 ? new THREE.Uint32BufferAttribute(tri, 1) : new THREE.Uint16BufferAttribute(tri, 1));
    out.push({ name: o.name || mat.name, geo, mat, order: o.renderOrder });
  });
  return out;
}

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

// The toon material's look as a plain PBR material (base colour texture × tint, its cut-out / see-through mode).
function plainMaterial(src, texCache, maxTex) {
  const u = src.uniforms;
  const m = new THREE.MeshStandardMaterial({ name: src.name, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  m.color.copy(u.uTint.value).multiplyScalar(u.uKind.value === 3 ? 1.15 : 1); // eyes are self-lit in the viewer
  const map = u.map.value;
  if (map) {
    let t = texCache.get(map);
    if (t === undefined) {
      const c = textureCanvas(map, maxTex);
      t = c ? new THREE.CanvasTexture(c) : null;
      if (t) { t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = map.wrapS; t.wrapT = map.wrapT; }
      texCache.set(map, t);
    }
    if (t) m.map = t;
  }
  const mode = u.uAlphaMode.value;
  if (mode === 1) m.alphaTest = Math.max(0.01, u.uAlphaCut.value);
  else if (mode === 2) { m.transparent = true; m.depthWrite = false; m.opacity = Math.min(1, u.uOpacity.value); }
  return m;
}

// The same triangles facing the other way, for formats without double-sided materials (USDZ).
function flipped(geo) {
  const g = geo.clone();
  const idx = g.index.array;
  for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  const nr = g.attributes.normal.array;
  for (let i = 0; i < nr.length; i++) nr[i] = -nr[i];
  return g;
}

// A scene holding the frozen character standing on y = 0, centred, facing +Z, in metres.
export function buildARScene(root, { maxTex = 2048, doubleSideCopies = false } = {}) {
  const parts = bakeMeshes(root);
  if (!parts.length) throw new Error('Nothing to show');
  const box = new THREE.Box3();
  for (const p of parts) { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); }
  const shift = new THREE.Vector3(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
  const scene = new THREE.Scene(), texCache = new Map(), matCache = new Map();
  const group = new THREE.Group(); group.name = 'Character';
  scene.add(group);
  for (const p of parts) {
    p.geo.translate(shift.x, shift.y, shift.z);
    let m = matCache.get(p.mat);
    if (!m) { m = plainMaterial(p.mat, texCache, maxTex); matCache.set(p.mat, m); }
    const mesh = new THREE.Mesh(p.geo, m);
    mesh.name = p.name; mesh.renderOrder = p.order;
    group.add(mesh);
    if (doubleSideCopies) {
      const back = new THREE.Mesh(flipped(p.geo), m);
      back.name = p.name + '_back'; back.renderOrder = p.order;
      group.add(back);
    }
  }
  if (doubleSideCopies) for (const m of matCache.values()) m.side = THREE.FrontSide;
  const size = box.getSize(new THREE.Vector3());
  const dispose = () => {
    group.traverse((o) => o.geometry?.dispose());
    for (const m of matCache.values()) m.dispose();
    for (const t of texCache.values()) t?.dispose();
  };
  return { scene, size, dispose };
}

export async function exportGLB(root, opts) {
  const { GLTFExporter } = await import('three/addons/GLTFExporter.js');
  const { scene, size, dispose } = buildARScene(root, opts);
  try {
    const buf = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: true });
    return { data: new Uint8Array(buf), size };
  } finally { dispose(); }
}

export async function exportUSDZ(root, opts) {
  const { USDZExporter } = await import('three/addons/USDZExporter.js');
  const { scene, size, dispose } = buildARScene(root, { ...opts, doubleSideCopies: true });
  try {
    const data = await new USDZExporter().parseAsync(scene, { quickLookCompatible: true, maxTextureSize: opts?.maxTex ?? 2048 });
    return { data, size };
  } finally { dispose(); }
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
