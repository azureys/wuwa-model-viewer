// Game shading: a closer copy of Wuthering Waves' own toon look, ported from the free "Gathering Wives"
// Blender shader (Wuwa Setup Wizard by Akatsuki, GPL-3.0, https://github.com/akatsuki-cg/Wuwa_Setup_Wizard).
// The GLSL is in toon.js (uGame branch); this file loads the extra game maps each material points to
// (ID, HM, FTM, face SDF, ramp, eye EM) and, every frame, aims the shading at the scene's main light:
//   body / hair: half-lambert step from the main light, shadow colour from the ramp map;
//   face: the game's face SDF compared with the light's angle to the head (no blotchy normals);
//   eyes: parallax iris depth and iris glow from the eye mask (EM map).
// Off by default; the Look tab turns it on.
import * as THREE from 'three';
import { toonGlobals } from './toon.js';
import { loadTexture } from './character.js';

const MAPS = { // key → [texture uniform, flag uniform, sRGB]
  id: ['uIdMap', 'uHasId', true],
  hm: ['uHmMap', 'uHasHm', true],
  ftm: ['uFtmMap', 'uHasFtm', false],
  sdf: ['uSdfMap', 'uHasSdf', false],
  ramp: ['uRampMap', 'uHasRamp', true],
  em: ['uEmMap', 'uHasEm', false],
};

export function setGameShading(on) { toonGlobals.uGame.value = on ? 1 : 0; }
export const gameShadingOn = () => toonGlobals.uGame.value > 0.5;

// Loads the maps of every material of the rig that has not had them yet.
function loadGameTextures(rig) {
  const jobs = [];
  for (const { section } of rig.allSections()) {
    const m = section.mesh.material, g = m?.userData?.game;
    if (!g || g.state) continue;
    g.state = 'loading';
    for (const [k, [u, flag, srgb]] of Object.entries(MAPS)) {
      const p = g.paths[k];
      if (!p || !m.uniforms[u]) continue;
      jobs.push(loadTexture(g.src, p, srgb).then((t) => {
        if (!t) return;
        if (k === 'ramp') { // a lookup table: one colour per texel, no wrapping into the next row
          t.magFilter = t.minFilter = THREE.NearestFilter;
          t.generateMipmaps = false;
          t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
          t.needsUpdate = true;
        }
        m.uniforms[u].value = t;
        m.uniforms[flag].value = 1;
      }).catch(() => {}));
    }
    g.state = 'done';
  }
  return Promise.all(jobs);
}

// The head's frame, measured once in the bind pose like the avatar does: forward and "screen right as
// seen from the front" in the head bone's space, and which way the face UVs run (u grows towards that
// right, or the other way: the face SDF is lit from its high-u side, so this decides when to mirror it).
const _p = new THREE.Vector3(), _q = new THREE.Quaternion();
function headFrame(rig) {
  if (rig.gameHead !== undefined) return rig.gameHead;
  const head = rig.findBone('Bip001Head');
  const faces = rig.allSections().filter(({ section }) => section.mesh.material?.userData?.kind === 2);
  if (!head || !faces.length) return (rig.gameHead = null);
  const saved = rig.bones.map((b) => [b.position.clone(), b.quaternion.clone(), b.scale.clone()]);
  rig.resetToBind();
  rig.group.updateMatrixWorld(true);
  const gq = rig.group.getWorldQuaternion(new THREE.Quaternion());
  const Rw = new THREE.Vector3(1, 0, 0).applyQuaternion(gq), Fw = new THREE.Vector3(0, 0, 1).applyQuaternion(gq);
  const hp = head.getWorldPosition(new THREE.Vector3());
  const inv = head.getWorldQuaternion(new THREE.Quaternion()).invert();
  // correlation between the sideways position of the face's vertices and their u
  let sx = 0, su = 0, sxu = 0, n = 0;
  for (const { section } of faces) {
    const pos = section.geometry.attributes.position, uv = section.geometry.attributes.uv, mw = section.mesh.matrixWorld;
    if (!pos || !uv) continue;
    const step = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += step) {
      const x = _p.fromBufferAttribute(pos, i).applyMatrix4(mw).sub(hp).dot(Rw);
      const u = uv.getX(i);
      sx += x; su += u; sxu += x * u; n++;
    }
  }
  for (let i = 0; i < saved.length; i++) { const b = rig.bones[i]; b.position.copy(saved[i][0]); b.quaternion.copy(saved[i][1]); b.scale.copy(saved[i][2]); }
  rig.group.updateMatrixWorld(true);
  const cov = n ? sxu / n - (sx / n) * (su / n) : 1;
  rig.gameHead = { head, R: Rw.applyQuaternion(inv), F: Fw.applyQuaternion(inv), sign: cov >= 0 ? 1 : -1 };
  return rig.gameHead;
}

// The light the game shading follows: the first enabled directional light, else the first point / spot,
// else a light from the camera.
const _L = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _lf = new THREE.Vector3();
function mainLight(viewer) {
  let pick = null;
  for (const pass of ['directional', 'other']) {
    for (const spec of viewer.lights) {
      if (!spec.enabled || spec.type === 'ambient' || spec.type === 'hemisphere') continue;
      if ((pass === 'directional') !== (spec.type === 'directional')) continue;
      const o = viewer.lightObjects.get(spec.id);
      if (o) { pick = o.light; break; }
    }
    if (pick) break;
  }
  if (pick) {
    _L.copy(pick.position).sub(viewer.lightTarget.position);
    // colour × intensity, the same value three.js hands the shader for this light (the shader matches it
    // to leave the main light out of the "other lights")
    toonGlobals.uMainLightCol.value.copy(pick.color).multiplyScalar(pick.intensity);
  } else {
    _L.copy(viewer.camera.position).sub(viewer.controls.target);
    toonGlobals.uMainLightCol.value.setRGB(1, 1, 1);
  }
  if (_L.lengthSq() < 1e-8) _L.set(0, 1, 1);
  return _L.normalize();
}

// Every frame while game shading is on.
export function updateGameShading(viewer, rigs) {
  if (!gameShadingOn()) return;
  const L = mainLight(viewer);
  toonGlobals.uMainLightV.value.copy(L).transformDirection(viewer.camera.matrixWorldInverse);
  _lf.set(L.x, 0, L.z);
  const flatOk = _lf.lengthSq() > 1e-6;
  _lf.normalize();
  for (const rig of rigs) {
    if (!rig) continue;
    const count = rig.allSections().length;
    if (rig.gameTexCount !== count) { rig.gameTexCount = count; loadGameTextures(rig); }
    const hf = headFrame(rig);
    if (!hf) continue;
    hf.head.getWorldQuaternion(_q);
    _f.copy(hf.F).applyQuaternion(_q).setY(0);
    _r.copy(hf.R).applyQuaternion(_q).setY(0);
    if (_f.lengthSq() < 1e-8 || _r.lengthSq() < 1e-8) continue;
    _f.normalize(); _r.normalize();
    const lf = flatOk ? _lf : _f; // light straight above: treat it as frontal
    // lit from the face's high-u side → the SDF as is; from the other side → mirrored
    rig.gameU.uFaceFlip.value = lf.dot(_r) * hf.sign >= 0 ? 0 : 1;
    rig.gameU.uFaceRange.value = Math.pow(Math.min((lf.dot(_f) + 1) / 2, 0.999), 0.421875);
  }
}
