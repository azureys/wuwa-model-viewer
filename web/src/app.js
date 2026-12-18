// Main application: model library, viewer state and all the panels.
import * as THREE from 'three';
import { Viewer, LIGHT_PRESETS, LIGHT_TYPES, newLight } from './viewer.js';
import { Rig, textureSettings, clearTextureCache, computeIslands, setIslandHidden, setAllIslandsHidden } from './character.js';
import { loadAnim, buildClip, sampleCurve, describeAnims, ribbonFor, ribbonTrackFilter, removeTracksFor, isFightAnim } from './animation.js';
import { toonGlobals } from './toon.js';
import { setGameShading, updateGameShading } from './gameshade.js';
import { POSE_PRESETS, applyPosePreset } from './posepresets.js';
import { PoseTool, SpringBones, BODY_PARTS, FINGER_PARTS, WIND_DEFAULTS } from './pose.js';
import * as platform from './platform.js';
import { initMusic } from './music.js';
import { fetchRoster, fetchExtraRoster, isExtraId, extraBase, fetchCharacter, addExtraModels, downloadCharacter, downloadWeapon } from './encore.js';
import { icon, hydrateIcons } from './icons.js';
import { BACKGROUNDS, DEFAULT_BACKGROUND, backgroundThumb, findBackground, addImageBackground, removeImageBackground } from './backgrounds.js';
import { loadUserBackgrounds, addUserBackground, deleteUserBackground } from './userbgs.js';
import { Avatar } from './avatar.js';
import { FaceExpression, PRESETS } from './expressions.js';
import { FX_DEFAULTS, FILTERS } from './postfx.js';
import { beginCapture, captureFrame, captureToGLB, captureToUSDZ, quickLookSupported, openQuickLook } from './ar.js';
import { $, h, toast, status, slider, toggle, chips, popMenu, popover, dropdown } from './ui.js';
import * as DS from './dataset.js';

hydrateIcons();

// keep the playback bar above the bottom sheet (the sheet floats over the 3D view, which never moves)
function updateInset() {
  const sh = $('#sheet'), cl = document.body.classList;
  const land = matchMedia('(orientation: landscape) and (min-width: 700px)').matches;
  const open = !sh.hidden && !land && !cl.contains('photo') && !cl.contains('ui-hidden');
  document.body.style.setProperty('--sheet-h', `${open ? sh.offsetHeight : 0}px`);
}
new ResizeObserver(() => updateInset()).observe($('#sheet'));

// ---------------------------------------------------------------- state
const viewer = new Viewer($('#view'));
if (new URLSearchParams(location.search).has('dev')) window.__viewer = viewer; // for tools/ browser tests
// Desktop browsers (mouse, wide window; never iPhone / iPad / the Android app) get a docked layout: rail on the
// left, inspector on the right, the 3D view in between (styles.css, "desktop browsers").
const desktopMQ = matchMedia('(hover: hover) and (pointer: fine) and (min-width: 900px) and (min-height: 540px)');
const isDesktop = () => document.body.classList.contains('desktop');
function applyDesktop() {
  document.body.classList.toggle('desktop', !platform.isIOS && !platform.isAndroid && desktopMQ.matches);
  document.querySelectorAll('#tabs button').forEach((b, i) => { b.title = isDesktop() ? `${b.textContent.trim()} (${i + 1})` : ''; });
  updateInset();
}
desktopMQ.addEventListener?.('change', applyDesktop);
applyDesktop();
// the view's size follows the panels on desktop
{ let raf = 0; new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => viewer.resize()); }).observe(viewer.canvas); }
// ---- the cast: every character in the scene is an "actor" with its own model, animation and edits.
// One of them is the active one: the panels, the player bar, the weapon picker and the pose tool all
// work on it. S reads and writes the active actor's fields, so panel code can keep saying S.rig, S.animPath…
let actorSeq = 0;
// every character holds its own expression; intensity and blinking are one shared preference
function newFace() {
  const f = new FaceExpression(), saved = platform.store.get('face', null);
  if (saved) { f.intensity = saved.intensity ?? 1; f.autoBlink = saved.blink ?? true; }
  return f;
}
function newActor() {
  const root = new THREE.Group(); // placed in the world: position and turn of this character in the scene
  return {
    id: ++actorSeq, root, springs: new SpringBones(), loading: false, gen: 0, place: { x: 0, z: 0, turn: 0 }, box: null, flashT: 0,
    modelId: null, modelName: '', pkg: null, cat: null,
    rig: null, mixer: null, extras: [],   // weapons / props: { kind, entry, pieces: [{ path, name, bone, rig, mixer }], visible, loaded }
    hiddenProps: new Set(),               // names of props turned off in the Clothes tab
    weapon: null, usesWeapon: false,      // the weapon picked in the top bar; whether the current animation holds one
    animPath: null, clip: null, ribbonPath: null, time: 0, duration: 0, playing: true, loop: true, speed: 1,
    inPlace: false, animFace: true, autoRibbon: true, bindPose: false, posePreset: null,
    face: newFace(), faceMorphs: [], curves: [],
  };
}
const ACTOR_KEYS = Object.keys(newActor()).filter((k) => !['id', 'root', 'springs', 'loading', 'gen', 'place', 'box', 'flashT'].includes(k));
const actors = [];
const NO_ACTOR = newActor(); // stands in while the scene is empty
let active = null;
const cur = () => active ?? NO_ACTOR;
const MAX_ACTORS = platform.isMobile ? 4 : 6;
const S = { mode: 'menu', animFilter: '', tab: null, cutMode: false };
for (const k of ACTOR_KEYS) Object.defineProperty(S, k, { get: () => cur()[k], set: (v) => { cur()[k] = v; }, enumerable: true });

const pose = new PoseTool(viewer, (why) => { if (why === 'select' && S.tab === 'pose') renderTab(); });
// physics settings are shared by everyone; each actor runs its own simulation with them
const springs = new SpringBones();
const SPRING_DEFAULTS = { enabled: springs.enabled, stiffness: springs.stiffness, gravity: springs.gravity, damping: springs.damping, hairOnly: false };
// wind: one for the whole scene. `from` (degrees: 0 front, 90 her left, 180 behind, 270 her right) and
// `elev` (+ from above, − from below) are relative to the active character when they were set; `dir` is
// the resulting world direction the air moves in, so the wind stays put when a character turns.
const WIND_UI_DEFAULTS = { from: 0, elev: 0 };
const wind = Object.assign({ ...WIND_DEFAULTS, ...WIND_UI_DEFAULTS }, platform.store.get('wind', {}), { on: false });
const saveWind = () => platform.store.set('wind', { ...wind, on: false });
function facingOf(a) {
  const r = a?.rig, up = new THREE.Vector3(0, 1, 0);
  const L = r?.findBone('Bip001LThigh'), R = r?.findBone('Bip001RThigh');
  if (L && R) {
    const right = R.getWorldPosition(new THREE.Vector3()).sub(L.getWorldPosition(new THREE.Vector3()));
    right.y = 0;
    if (right.lengthSq() > 1e-8) return new THREE.Vector3().crossVectors(up, right.normalize()).normalize();
  }
  const f = viewer.camera.position.clone().sub(viewer.controls.target); f.y = 0; // no character: towards the camera
  return f.lengthSq() > 1e-8 ? f.normalize() : new THREE.Vector3(0, 0, 1);
}
function aimWind() {
  const F = facingOf(active), Lft = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), F);
  const th = THREE.MathUtils.degToRad(wind.from), el = THREE.MathUtils.degToRad(wind.elev);
  const src = F.multiplyScalar(Math.cos(th)).addScaledVector(Lft, Math.sin(th)).multiplyScalar(Math.cos(el));
  src.y = Math.sin(el);
  wind.dir = src.negate().normalize().toArray();
  saveWind();
}
viewer.headPosition = () => S.rig?.findBone('Bip001Head')?.getWorldPosition(new THREE.Vector3()) ?? null;
// the camera may follow a character wherever its animation takes it (flying skills, jumps)
viewer.trackPoints = () => actors.filter((a) => a.rig && !a.loading && a.root.visible).map((a) => (a.rig.findBone('Bip001Pelvis') ?? a.rig.findBone('Bip001'))?.getWorldPosition(new THREE.Vector3())).filter(Boolean);

// lights / background / look restored from the last session
viewer.setLights(platform.store.get('lights', null)?.map((l) => newLight(l.type, l)) ?? LIGHT_PRESETS['Studio']());
{ // older versions stored an object here; anything unknown falls back to the default
  const saved = platform.store.get('bg', DEFAULT_BACKGROUND);
  viewer.setBackground(typeof saved === 'string' ? saved : DEFAULT_BACKGROUND);
}
function pickBackground(name) { viewer.setBackground(name); platform.store.set('bg', viewer.bg); }
viewer.setEnvMatch(platform.store.get('envMatch', 0.5));
// pictures added as backgrounds load in the background; the saved choice may be one of them
loadUserBackgrounds().then((list) => {
  for (const b of list) addImageBackground(b);
  const saved = platform.store.get('bg', DEFAULT_BACKGROUND);
  if (list.some((b) => b.name === saved)) viewer.setBackground(saved);
  if (S.tab === 'scene') renderTab();
}).catch((e) => console.warn('background images', e));
async function addImage() {
  const f = await platform.pickFile('image/*'); if (!f) return;
  try {
    status('Adding the picture…');
    const b = await addUserBackground(f, BACKGROUNDS.map((x) => x.name));
    addImageBackground(b); pickBackground(b.name);
    toast(`${b.name} added as a background`);
  } catch (e) { console.error(e); toast('Could not open that picture'); } finally { status(null); }
  renderTab();
}
async function removeImage(bg) {
  if (!confirm(`Remove the background "${bg.name}" from this device?`)) return;
  try { await deleteUserBackground(bg.id); } catch (e) { console.warn(e); }
  removeImageBackground(bg.id);
  if (viewer.bg === bg.name) pickBackground(DEFAULT_BACKGROUND);
  renderTab();
}
viewer.setFloor(platform.store.get('floor', 'shadow'));
const LOOK_DEFAULTS = { outline: 1, outlineOn: true, rim: 0.6, soft: 1, shadow: 1, selfShadow: false, spec: 1, sat: 1, exposure: 1, game: false, renderScale: Math.min(devicePixelRatio, platform.isMobile ? 1.75 : 2), texSize: platform.isMobile ? 1024 : 2048, solid: false };
const look = Object.assign({ ...LOOK_DEFAULTS }, platform.store.get('look', {}));
function applyLook() {
  toonGlobals.uOutlineScale.value = look.outline; toonGlobals.uOutlineOn.value = look.outlineOn ? 1 : 0;
  toonGlobals.uRimStrength.value = look.rim; toonGlobals.uShadowSoft.value = look.soft; toonGlobals.uShadowDepth.value = look.shadow;
  toonGlobals.uSelfShadow.value = look.selfShadow ? 1 : 0; toonGlobals.uSpecStrength.value = look.spec;
  toonGlobals.uSaturation.value = look.sat; toonGlobals.uExposure.value = look.exposure;
  setGameShading(look.game);
  textureSettings.maxSize = look.texSize;
  textureSettings.jsDecode = platform.isSafari;
  document.body.classList.toggle('solid', !!look.solid);
  platform.store.set('look', look);
}
applyLook();
toonGlobals.uMarkShow.value = platform.store.get('tacetMark', true) ? 1 : 0;
viewer.setRenderScale(look.renderScale);
// photo effects (bloom, depth of field, filters…), all off by default
// soften edges starts a little on for computers; phones keep the direct (faster) path until it is turned on
const fx = Object.assign({ ...FX_DEFAULTS, smooth: platform.isMobile ? 0 : 0.35 }, platform.store.get('fx', {}));
if (!FILTERS[fx.filter]) fx.filter = 'None';
function applyFx() { viewer.fx.set(fx); platform.store.set('fx', fx); }
applyFx();
const saveLights = () => platform.store.set('lights', viewer.lights);

// ---------------------------------------------------------------- loading a model
// Opens a character from the library. add: as one more character in the scene; otherwise it takes the
// place (and the spot) of the active character, or starts the scene when it is empty.
// into: reload this character in its place (e.g. after its files changed).
async function openModel(id, name, { add = false, place = null, makeActive = true, into = null } = {}) {
  closeLibrary();
  if (add && actors.length >= MAX_ACTORS) { toast(`Up to ${MAX_ACTORS} characters at once on this device`, 4000); return null; }
  let a;
  if (into) {
    a = into;
    disposeActor(a);
    makeActive = a === active;
  } else if (add || !active) {
    a = newActor();
    setPlace(a, place ?? freeSpot());
    actors.push(a);
    viewer.world.add(a.root);
  } else {
    a = active;
    disposeActor(a);
  }
  const gen = ++a.gen;
  a.modelId = id; a.modelName = name; a.loading = true;
  if (makeActive || !active) setActive(a, { quiet: true });
  renderCast();
  saveScene();
  const stale = () => a.gen !== gen; // removed or replaced while it was loading
  try {
    status(`Loading ${name}…`);
    const pkg = await platform.openPackage(id);
    if (stale()) return null;
    a.pkg = pkg; a.cat = pkg.catalog();
    if (!a.cat.main) throw new Error('The package contains no character (.uemodel)');
    const rig = new Rig(name);
    a.rig = rig;
    a.root.add(rig.group);
    // Read every piece, its textures and the first animation all at once; then assemble in order.
    const first = defaultAnim(a);
    if (first) {
      loadAnim(pkg, first).catch(() => {});
      const rib = ribbonFor(first, a.cat.charAnims);
      if (rib) loadAnim(pkg, rib).catch(() => {});
    }
    const pieces = [a.cat.main, ...a.cat.parts].map((p) => Rig.prepare(pkg, p.path));
    await rig.addModel(pkg, a.cat.main.path, { onStatus: status, label: 'Character', prepared: pieces[0] });
    for (const [i, p] of a.cat.parts.entries()) { if (stale()) return null; await rig.addModel(pkg, p.path, { onStatus: status, label: p.name, prepared: pieces[i + 1] }); }
    if (stale()) return null;
    a.mixer = new THREE.AnimationMixer(rig.space);
    a.faceMorphs = rig.morphMeta.filter((m) => /(Face|Eye)$/i.test(m.group)).map((m) => m.name);
    a.springs.setRig(rig);
    if (a === active) pose.setRig(rig);
    // props sharing the body skeleton are skinned to it; others get their own rig
    for (const p of a.cat.props) a.extras.push({ kind: 'prop', entry: p, pieces: [{ path: p.path, name: p.name, bone: 'Root' }], visible: false, loaded: false });
    for (const w of a.cat.weapons) a.extras.push({ kind: 'weapon', entry: w, pieces: w.pieces.map((p, i) => ({ ...p, bone: weaponBone(w, i) })), visible: false, loaded: false });
    setupWeapon(a);
    restoreModelPrefs(a);
    // default animation: an idle from the menu set
    if (first) await playAnim(first, a);
    if (stale()) return null;
    // the character's size as it stands in its idle (the bind pose is often shorter), in its own space
    // (before the scene placement), for framing the scene
    setTime(a.time, a);
    const turn = a.root.rotation.y, pos = a.root.position.clone();
    a.root.position.set(0, 0, 0); a.root.rotation.y = 0;
    a.root.updateMatrixWorld(true);
    // the precise box reads the skinned vertices, which use the bone matrices of the last render
    rig.skeleton?.update();
    for (const x of a.extras) for (const p of x.pieces) p.rig?.skeleton?.update();
    a.box = new THREE.Box3().setFromObject(rig.group, true);
    a.root.position.copy(pos); a.root.rotation.y = turn;
    a.root.updateMatrixWorld(true);
    frameScene({ animate: actors.length > 1 });
    if (stale()) return null;
    a.loading = false;
    status(null);
    toast(`${name} loaded`);
    if (a === active) { renderTab(); if (actors.length > 1) flashActor(a); }
    renderCast();
    return a;
  } catch (e) {
    console.error(e);
    status(null);
    if (stale()) return null;
    a.loading = false;
    toast('Error: ' + e.message, 6000);
    renderCast();
    return null;
  }
}

// Frees everything one character loaded (the actor itself stays, empty, until it is removed or refilled).
function disposeActor(a) {
  a.gen++;
  if (a === active && avatar.active) { avatar.exit(); document.body.classList.remove('avatar'); $('#avatar').hidden = true; viewer.controls.enabled = true; showAllActors(); }
  a.mixer?.stopAllAction();
  for (const x of a.extras) for (const p of x.pieces) { p.mixer?.stopAllAction(); p.rig?.dispose(); }
  a.rig?.dispose();
  const base = a.pkg?.base;
  a.rig = null; a.mixer = null; a.extras = []; a.weapon = null; a.animPath = null; a.clip = null; a.curves = []; a.box = null;
  a.pkg = null; a.cat = null; a.loading = false;
  a.face.set(null); a.faceMorphs = []; a.springs.setRig(null);
  if (a === active) { pose.setRig(null); pose.setActive(false); $('#player').hidden = true; $('#weaponPill').hidden = true; }
  if (base && !actors.some((o) => o !== a && o.pkg?.base === base)) clearTextureCache(base);
}
// Takes a character out of the scene.
function removeActor(a) {
  disposeActor(a);
  a.root.removeFromParent();
  actors.splice(actors.indexOf(a), 1);
  if (a === active) setActive(actors[actors.length - 1] ?? null, { quiet: true });
  frameScene({ moveCamera: false });
  renderCast();
  saveScene();
  if (S.tab) renderTab();
}

function defaultAnim(a = cur()) {
  const all = a.cat.charAnims;
  // never a cloth-only clip (RibbonAnim): it leaves the body in its T-pose with only hair and cloth moving
  const body = all.filter((p) => !/RibbonAnim/i.test(p));
  const pick = (re) => body.find((p) => re.test(p));
  return pick(/\/CommonAnim\/Stand1\.ueanim$/i) ?? pick(/UiAnim\/Team_Stand1\.ueanim$/i) ?? pick(/\/Stand\d+\.ueanim$/i) ?? pick(/Stand/i) ?? body.find((p) => !/PoseDriver|PoseAsset/i.test(p)) ?? null;
}

// ---------------------------------------------------------------- placing characters in the scene
// place: { x, z } in metres on the floor, turn in degrees (0 = facing the front camera)
function setPlace(a, p) {
  a.place = { x: +p.x || 0, z: +p.z || 0, turn: +p.turn || 0 };
  a.root.position.set(a.place.x, 0, a.place.z);
  a.root.rotation.y = THREE.MathUtils.degToRad(a.place.turn);
  a.root.updateMatrixWorld(true);
}
// New characters stand next to the others: right, left, further right…
function freeSpot() {
  const taken = actors.map((o) => o.place);
  for (let i = 0; ; i++) {
    const x = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.8;
    if (!taken.some((p) => Math.abs(p.x - x) < 0.45 && Math.abs(p.z) < 0.45)) return { x, z: 0, turn: 0 };
  }
}
// Put everyone in one row facing the camera, centred.
function arrangeRow() {
  const n = actors.length, gap = 0.8;
  const order = [...actors].sort((p, q) => p.place.x - q.place.x);
  order.forEach((a, i) => setPlace(a, { x: (i - (n - 1) / 2) * gap, z: 0, turn: 0 }));
  frameScene({ animate: true });
  saveScene();
}
// The box around every character, in the world.
function sceneBox() {
  const box = new THREE.Box3();
  for (const a of actors) if (a.box && a.root.visible) box.union(a.box.clone().applyMatrix4(a.root.matrixWorld));
  return box;
}
// Point the camera (and the orbit pivot, the shadows and the floor) at the whole group.
function frameScene({ animate = false, moveCamera = true } = {}) {
  const box = sceneBox();
  if (box.isEmpty()) return;
  viewer.setFocusBox(box, { fitWidth: actors.filter((a) => a.box && a.root.visible).length > 1 });
  if (moveCamera) viewer.viewPreset('front', animate);
  viewer.setFloorHeight(box.min.y + 0.002);
}

// ---------------------------------------------------------------- who is being edited
let restoring = false;
function saveScene() {
  if (restoring) return;
  platform.store.set('scene', { cast: actors.map((a) => ({ id: a.modelId, name: a.modelName, place: a.place })), active: Math.max(0, actors.indexOf(active)) });
  if (active?.modelId) platform.store.set('lastModel', active.modelId);
}
// Makes `a` the character the panels, player bar, weapon picker and pose tool work on.
function setActive(a, { quiet = false } = {}) {
  if (a === active) { if (!quiet && a) flashActor(a); return; }
  if (avatar.active) return; // interact mode is with one character; leave it first
  if (pose.active) pose.setActive(false);
  if (S.cutMode) setCutMode(false);
  active = a;
  pose.setRig(a?.rig ?? null);
  $('#title').textContent = a ? a.modelName : '3D Viewer';
  setAvatar($('#titleAvatar'), a?.modelId ?? null, a?.modelName ?? '');
  $('#btnLoop').setAttribute('aria-pressed', String(S.loop));
  $('#speed').value = String(S.speed);
  $('#player').hidden = !S.clip;
  if (a?.rig) fillWeaponPicker(); else $('#weaponPill').hidden = true;
  updatePlayer();
  renderCast();
  if (!quiet && a) { flashActor(a); gestureHint(a.modelName); }
  if (S.tab) renderTab();
  saveScene();
}
// a short glow over the whole character, so you see who you just picked
function flashActor(a) { if (a?.rig) a.flashT = 0.9; }

// The cast bubbles (right side, under the top bar): one per character plus "add". The ringed one is
// the one being edited; tap another to switch, tap the ringed one for its menu.
function renderCast() {
  const bar = $('#cast');
  const many = actors.length > 1;
  bar.replaceChildren(
    ...(many ? actors.map((a) => {
      const b = h('button', { class: 'bubble' + (a === active ? ' on' : '') + (a.loading ? ' loading' : ''), title: a.modelName, onclick: () => {
        if (a !== active) setActive(a);
        else castMenu(b, a);
      } });
      setAvatar(b, a.modelId, a.modelName);
      return b;
    }) : []),
    actors.length ? h('button', { class: 'bubble add', title: 'Add a character to the scene', onclick: () => {
      if (actors.length >= MAX_ACTORS) { toast(`Up to ${MAX_ACTORS} characters at once on this device`, 4000); return; }
      openLibrary('add');
    } }, icon('plus')) : null,
  );
  bar.hidden = !actors.length;
  document.body.classList.toggle('multi', many);
}
function castMenu(anchor, a) {
  popMenu(anchor, [
    ['user', 'Position…', () => { S.tab = 'cast'; renderTab(); }],
    ['grid', 'Swap for another…', () => openLibrary()],
    ['trash', 'Remove from scene', () => removeActor(a), 'danger'],
  ]);
}

// A soft ring on the floor under the character being edited (only with more than one; never in photos).
const selRing = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.36, 48), new THREE.MeshBasicMaterial({ color: 0x8fe3d8, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
selRing.rotation.x = -Math.PI / 2;
selRing.renderOrder = 1;
viewer.overlays.add(selRing);
const _ringPos = new THREE.Vector3();
function updateSelRing() {
  const a = active;
  const show = actors.length > 1 && !!a?.rig && a.root.visible && !photo.on && !avatar.active && !document.body.classList.contains('ui-hidden');
  selRing.visible = show;
  if (!show) return;
  (a.rig.findBone('Bip001') ?? a.rig.group).getWorldPosition(_ringPos);
  selRing.position.set(_ringPos.x, viewer.floor.position.y + 0.004, _ringPos.z);
}

// Tap a character in the 3D view to edit it. Returns true when the tap picked someone else.
function pickActorAt(ray) {
  if (actors.length < 2) return false;
  const meshes = [];
  for (const a of actors) {
    if (!a.rig || !a.root.visible) continue;
    for (const { model, section } of a.rig.allSections()) if (model.visible && section.visible) meshes.push(section.mesh);
  }
  const hit = ray.intersectObjects(meshes, false)[0];
  const who = hit && actors.find((a) => a.rig === hit.object.userData.section?.rig);
  if (!who || who === active) return false;
  setActive(who);
  return true;
}

// Panels that change one character say which one, with a quick way to switch.
function editingHeader() {
  if (actors.length < 2) return null;
  return h('div', { class: 'editing' }, h('span', { class: 'sub' }, 'Editing'),
    h('div', { class: 'who' }, actors.map((a) => {
      const av = h('span', { class: 'av' });
      setAvatar(av, a.modelId, a.modelName);
      return h('button', { class: 'chip small' + (a === active ? ' on' : ''), 'aria-pressed': String(a === active), onclick: () => setActive(a) }, av, a.modelName);
    })));
}

// ---- "Characters" panel: everyone in the scene, and where the active one stands
function renderCastTab(body) {
  body.append(h('h3', {}, 'Characters in the scene'));
  for (const a of actors) {
    const av = h('span', { class: 'av' });
    setAvatar(av, a.modelId, a.modelName);
    body.append(h('div', { class: 'lrow' + (a === active ? ' sel' : ''), onclick: () => setActive(a) },
      av, h('span', { class: 'name' }, a.modelName, a === active ? h('span', { class: 'sub' }, ' · editing') : null, a.loading ? h('span', { class: 'sub' }, ' · loading…') : null),
      h('button', { class: 'ic', title: 'Remove from scene', onclick: (e) => { e.stopPropagation(); removeActor(a); } }, icon('trash'))));
  }
  body.append(h('div', { class: 'grid2', style: { margin: '8px 0' } },
    h('button', { class: 'btn', disabled: actors.length >= MAX_ACTORS, onclick: () => openLibrary('add') }, icon('plus'), 'Add character'),
    h('button', { class: 'btn', disabled: actors.length < 2, onclick: () => { arrangeRow(); renderTab(); } }, icon('recenter'), 'Line up')));
  if (!active) return;
  body.append(h('h3', {}, `Where ${S.modelName} stands`));
  const p = active.place;
  const move = (k) => (v) => { setPlace(active, { ...active.place, [k]: v }); frameScene({ moveCamera: false }); saveScene(); };
  body.append(slider('Left · right', { min: -4, max: 4, step: 0.01, value: p.x, onInput: move('x'), fmt: (v) => `${(+v).toFixed(2)} m` }));
  body.append(slider('Back · front', { min: -4, max: 4, step: 0.01, value: p.z, onInput: move('z'), fmt: (v) => `${(+v).toFixed(2)} m` }));
  body.append(slider('Turn', { min: -180, max: 180, step: 1, value: p.turn, onInput: move('turn'), fmt: (v) => `${Math.round(v)}°` }));
  body.append(h('div', { class: 'chips' },
    h('button', { class: 'chip small', onclick: () => { setPlace(active, { ...active.place, turn: 0 }); saveScene(); renderTab(); } }, 'Face front'),
    ...actors.filter((o) => o !== active).map((o) => h('button', { class: 'chip small', onclick: () => {
      const d = new THREE.Vector3(o.place.x - active.place.x, 0, o.place.z - active.place.z);
      setPlace(active, { ...active.place, turn: Math.round(THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z))) }); saveScene(); renderTab();
    } }, `Face ${o.modelName}`)),
    h('button', { class: 'chip small', onclick: () => { frameScene({ animate: true }); } }, 'Frame everyone')));
  body.append(h('p', { class: 'hint' }, 'Tap a character in the scene, or its bubble on the right, to edit it. Animation, pose, clothes and face changes go to that character only; lights, scene and look are shared.'));
}

// ---------------------------------------------------------------- animation
async function playAnim(path, a = cur()) {
  if (!a.rig) return;
  a.posePreset = null;
  const gen = a.gen;
  try {
    status('Loading animation…');
    a.bindPose = false;
    const anim = await loadAnim(a.pkg, path);
    if (a.gen !== gen) return;
    a.mixer.stopAllAction();
    a.mixer.uncacheRoot(a.rig.space);
    const clip = buildClip(a.rig, anim, { inPlace: a.inPlace });
    a.curves = clip.userData.curves;
    a.clip = clip; a.animPath = path; a.duration = clip.duration;
    a.ribbonPath = null;
    if (a.autoRibbon && !/RibbonAnim/i.test(path)) {
      const rib = ribbonFor(path, a.cat.charAnims);
      if (rib) {
        const ranim = await loadAnim(a.pkg, rib);
        if (a.gen !== gen) return;
        const rclip = buildClip(a.rig, ranim, { name: 'ribbon', filter: ribbonTrackFilter });
        removeTracksFor(clip, rclip);
        a.mixer.clipAction(rclip).play();
        a.curves = a.curves.concat(rclip.userData.curves);
        a.ribbonPath = rib;
      }
    }
    a.mixer.clipAction(clip).play();
    a.usesWeapon = holdsWeapon(path);
    a.time = 0;
    a.springs.reset();
    await syncExtras(a);
    a.playing = true;
    status(null);
    if (a !== active) return;
    pose.setActive(false);
    $('#player').hidden = false;
    updatePlayer();
    if (S.tab === 'anim') renderTab();
  } catch (e) { status(null); toast('Could not load the animation: ' + e.message, 5000); }
}

// Animations that use the weapon: combat, the battle stance (Stand2, StandChange) and the weapon menu poses.
function holdsWeapon(path) {
  const name = path.split('/').pop().replace(/\.ueanim$/i, '');
  return isFightAnim(path) || /weapon|^(AM_)?Stand(2|Change)/i.test(name);
}

// Props appear with their own animation (same name as the body's); the chosen weapon appears in
// every animation that uses a weapon, and follows its own animation when it has one.
async function syncExtras(a = cur()) {
  const base = a.animPath?.split('/').pop().toLowerCase();
  for (const x of a.extras) {
    const match = base ? x.entry.anims.find((p) => p.split('/').pop().toLowerCase() === base) : null;
    const want = x.kind === 'weapon' ? x === a.weapon && (a.usesWeapon || !!match) : !!match && !a.hiddenProps.has(x.entry.name);
    if (want && !x.loaded) await loadExtra(x, a);
    x.visible = want;
    const anim = match && want ? await loadAnim(a.pkg, match) : null;
    for (const p of x.pieces) {
      if (!p.rig) continue;
      p.rig.group.visible = want;
      p.mixer.stopAllAction();
      if (anim) p.mixer.clipAction(buildClip(p.rig, anim)).play();
      else p.rig.resetToBind();
    }
  }
}

// Socket of each weapon piece: two-piece weapons (gauntlets, pistols, sword + scabbard) use the right
// then the left hand socket; rectifiers float on WeaponProp07; anything else goes in the right hand.
function weaponBone(w, i) {
  if (w.pieces.length > 1) return ['WeaponProp02', 'WeaponProp01'][i] ?? 'WeaponProp01';
  return /^Device$/i.test(w.type) ? 'WeaponProp07' : 'WeaponProp02';
}

async function loadExtra(x, a = cur()) {
  status(`Loading ${x.entry.name}…`);
  for (const p of x.pieces) {
    const rig = new Rig(p.name);
    // attached rigs live in the parent bone's space: no unit conversion
    rig.space.rotation.set(0, 0, 0); rig.space.scale.setScalar(1);
    await rig.addModel(a.pkg, p.path, { label: p.name });
    p.rig = rig;
    p.mixer = new THREE.AnimationMixer(rig.space);
    const parent = a.rig.findBone(p.bone) ?? a.rig.findBone('WeaponProp01') ?? a.rig.bones[0];
    parent.add(rig.group);
    rig.finalizeSkeleton();
  }
  x.loaded = true;
  status(null);
}


// ---- Weapon picker (top bar, next to the character name)
// Lists the weapons in the package plus, when the character is known, every weapon of its type from
// encore.moe (cached for offline use). Picking one that isn't on the device downloads it into the model.
const WEAPON_TYPES = { Sword: 'Sword', Knife: 'Broadblade', Gun: 'Pistols', Knuckles: 'Gauntlets', Device: 'Rectifier' };
const weaponFolder = (url) => /\/Weapon\/[^/]+\/([^/]+)\//.exec(url)?.[1] ?? null; // ".../Weapon/Knuckles/R5Knuckles504/..." → "R5Knuckles504"
let weaponChoices = []; // [{ label, extra?, remote? }]
function weaponLabel(x) { // fallback when encore.moe's list isn't available: "Gauntlets 504"
  const num = /(\d+)$/.exec(x.entry.name)?.[1];
  return num ? `${WEAPON_TYPES[x.entry.type] ?? x.entry.type} ${num}` : x.entry.name;
}
function showWeaponName() {
  const c = weaponChoices.find((w) => w.extra && w.extra === S.weapon);
  $('#weaponName').textContent = c ? c.label : 'No weapon';
  $('#weaponPill').classList.toggle('off', !S.weapon);
}
function fillWeaponPicker() {
  const local = S.extras.filter((x) => x.kind === 'weapon');
  const remote = platform.store.get('weapons.' + libInfo[S.modelId]?.charId, null) ?? [];
  const names = new Map(remote.map((w) => [weaponFolder(w.model), w.name]));
  weaponChoices = [
    ...local.map((x) => ({ label: names.get(x.entry.name) ?? weaponLabel(x), extra: x })),
    ...(platform.canDownload ? remote.filter((w) => !local.some((x) => x.entry.name === weaponFolder(w.model))).map((w) => ({ label: w.name, remote: w })) : []),
  ];
  $('#weaponPill').hidden = !weaponChoices.length;
  const opt = (c, i) => h('option', { value: String(i), selected: !!c.extra && c.extra === S.weapon }, c.label);
  const groups = [h('option', { value: '' }, 'No weapon')];
  if (weaponChoices.some((c) => c.extra)) groups.push(h('optgroup', { label: 'On this device' }, weaponChoices.map((c, i) => c.extra ? opt(c, i) : null)));
  if (weaponChoices.some((c) => c.remote)) groups.push(h('optgroup', { label: 'Download (encore.moe)' }, weaponChoices.map((c, i) => c.remote ? opt(c, i) : null)));
  $('#weaponSelect').replaceChildren(...groups);
  $('#weaponSelect').value = String(weaponChoices.findIndex((c) => c.extra && c.extra === S.weapon));
  if (!S.weapon) $('#weaponSelect').value = '';
  showWeaponName();
}
// The weapon a character starts with: the one picked last time, else the first in its package.
function setupWeapon(a) {
  const local = a.extras.filter((x) => x.kind === 'weapon');
  const saved = platform.store.get(prefsKey(a), null)?.weapon;
  a.weapon = saved === null ? null : local.find((w) => w.entry.name === saved) ?? local[0] ?? null;
  if (a === active) fillWeaponPicker();
  refreshWeaponList(a.modelId);
}
// The character's weapon type list from encore.moe, refreshed in the background when online.
async function refreshWeaponList(modelId) {
  const charId = libInfo[modelId]?.charId;
  if (!charId || isExtraId(charId) || !platform.canDownload) return; // preview models have no weapon list
  try {
    const ch = await fetchCharacter(charId);
    const list = ch.equips.filter((e) => e.kind === 'weapon').map(({ id, name, model, parts, anims }) => ({ id, name, model, parts, anims }));
    platform.store.set('weapons.' + charId, list);
    if (S.modelId === modelId) fillWeaponPicker();
  } catch { /* offline: keep the cached list */ }
}
async function addWeaponExtra(w) {
  const a = cur(), gen = a.gen, modelId = a.modelId;
  const prev = a.weapon;
  try {
    status(`Downloading ${w.name}…`);
    await downloadWeapon(modelId, w, (pct) => status(`Downloading ${w.name}… ${pct}%`));
    if (a.gen !== gen) return null;
    const pkg = await platform.openPackage(modelId);
    a.pkg = pkg; a.cat = pkg.catalog();
    const entry = a.cat.weapons.find((x) => x.name === weaponFolder(w.model));
    if (!entry) throw new Error('the weapon files are missing');
    const x = { kind: 'weapon', entry, pieces: entry.pieces.map((p, i) => ({ ...p, bone: weaponBone(entry, i) })), visible: false, loaded: false };
    a.extras.push(x);
    toast(`${w.name} downloaded`);
    return x;
  } catch (e) {
    toast('Could not download the weapon: ' + e.message, 5000);
    a.weapon = prev;
    return null;
  } finally { status(null); }
}
$('#weaponSelect').onchange = async (e) => {
  // "No weapon" has the value '' (which +'' would turn into 0, the first weapon)
  const c = e.target.value === '' ? null : weaponChoices[+e.target.value], a = cur();
  a.weapon = c?.extra ?? (c?.remote ? await addWeaponExtra(c.remote) : null) ?? (c?.remote ? a.weapon : null);
  if (a === active) fillWeaponPicker();
  saveModelPrefs(a);
  await syncExtras(a);
  setTime(a.time, a);
};

function setTime(t, a = cur()) {
  a.time = t;
  a.mixer?.setTime(t);
  for (const x of a.extras) if (x.visible) for (const p of x.pieces) p.mixer?.setTime(t);
}

function applyMorphs(a = cur(), dt = 0) {
  if (!a.rig) return;
  // a preset expression owns every face/eye morph; body correctives (Mor_ curves) still follow the animation
  const preset = a.face.update(dt, a.faceMorphs);
  const fromCurves = new Map();
  if (a.animFace && !a.bindPose && a.curves.length) {
    const t = a.duration ? a.time % (a.duration + 1e-6) : 0;
    for (const c of a.curves) fromCurves.set(c.morph, sampleCurve(c, t));
  }
  for (const m of a.rig.morphMeta) {
    a.rig.setMorph(m.name, preset?.get(m.name) ?? fromCurves.get(m.name) ?? 0);
  }
}

// every character runs its own animation, expressions and physics, all with the shared physics settings
function stepSprings(a, dt) {
  const s = a.springs;
  s.enabled = springs.enabled; s.stiffness = springs.stiffness; s.gravity = springs.gravity; s.damping = springs.damping; s.hairOnly = springs.hairOnly; s.wind = wind;
  s.update(dt);
}
// game shading follows the main light and each head (gameshade.js); no-op while it is off
viewer.onBeforeRender.push(() => {
  const rigs = [];
  for (const a of actors) {
    if (!a.rig || a.loading) continue;
    rigs.push(a.rig);
    for (const x of a.extras ?? []) for (const p of x.pieces ?? []) if (p.rig) rigs.push(p.rig);
  }
  updateGameShading(viewer, rigs);
});
viewer.onBeforeRender.push((dt) => {
  for (const a of actors) {
    if (!a.rig || a.loading || !a.root.visible) continue;
    if (a.flashT > 0) { a.flashT = Math.max(0, a.flashT - dt); a.rig.flash.value = Math.sin((a.flashT / 0.9) * Math.PI) * 0.9; }
    if (avatar.active && a === active) { avatar.update(dt); stepSprings(a, dt); continue; }
    const frozen = a === active && pose.active;
    if (!frozen && !a.bindPose && a.clip && a.playing) {
      let t = a.time + dt * a.speed;
      if (t > a.duration) {
        if (a.loop) { t = t % Math.max(a.duration, 1e-3); a.springs.reset(); }
        else { t = a.duration; a.playing = false; }
      }
      setTime(t, a);
      if (a === active) updatePlayer();
    }
    applyMorphs(a, dt);
    a.root.updateMatrixWorld(true);
    stepSprings(a, dt);
  }
  pose.updateMarkers();
  updateSelRing();
});

// file names of screenshots: everyone in the picture
function sceneName() { return actors.map((a) => a.modelName).join(' + '); }
function setIcon(btn, name) { btn.replaceChildren(icon(name)); }
function updatePlayer() {
  const fps = S.clip?.userData.fps ?? 30;
  const want = S.playing && !pose.active ? 'pause' : 'play';
  if ($('#btnPlay').dataset.ic !== want) { setIcon($('#btnPlay'), want); $('#btnPlay').dataset.ic = want; }
  const nm = S.animPath ? S.animPath.split('/').pop().replace(/\.ueanim$/i, '') : '—';
  if ($('#animName').textContent !== nm) $('#animName').textContent = nm;
  if (!S.duration) return;
  $('#timeline').value = String(Math.round((S.time / S.duration) * 1000));
  $('#frameLabel').textContent = `${Math.round(S.time * fps)}/${Math.round(S.duration * fps)}`;
}
$('#btnPlay').onclick = () => {
  if (pose.active) { pose.setActive(false); if (S.tab === 'pose') renderTab(); }
  S.bindPose = false;
  if (!S.playing && S.time >= S.duration) S.time = 0;
  S.playing = !S.playing; updatePlayer();
};
$('#timeline').oninput = (e) => { S.playing = false; S.bindPose = false; pose.setActive(false); setTime((+e.target.value / 1000) * S.duration); updatePlayer(); };
$('#btnLoop').onclick = (e) => { S.loop = !S.loop; e.currentTarget.setAttribute('aria-pressed', String(S.loop)); };
$('#speed').onchange = (e) => { S.speed = +e.target.value; };

// previous / next animation (arrows, or swipe sideways on the animation name)
function animSequence() {
  if (!S.cat) return [];
  const groups = describeAnims(S.cat.charAnims.filter((p) => !/RibbonAnim/i.test(p)), S.cat.roleDir);
  const all = groups.flatMap((g) => g.items);
  const inMode = all.filter((it) => S.mode === 'all' || (S.mode === 'fight') === it.fight).map((it) => it.path);
  return inMode.includes(S.animPath) || !inMode.length ? (inMode.length ? inMode : all.map((it) => it.path)) : inMode;
}
async function stepAnim(dir) {
  const list = animSequence(); if (!list.length) return;
  const i = list.indexOf(S.animPath);
  const next = list[(i < 0 ? 0 : i + dir + list.length) % list.length];
  const lab = $('#animName');
  lab.classList.add(dir > 0 ? 'swipe-l' : 'swipe-r');
  await playAnim(next);
  lab.classList.remove('swipe-l', 'swipe-r');
}
$('#btnPrevAnim').onclick = () => stepAnim(-1);
$('#btnNextAnim').onclick = () => stepAnim(1);
{
  let sx = null;
  const bar = $('#animBar');
  bar.addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) sx = { x: e.clientX, y: e.clientY }; });
  bar.addEventListener('pointerup', (e) => {
    if (!sx) return;
    const dx = e.clientX - sx.x, dy = e.clientY - sx.y; sx = null;
    if (Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy)) stepAnim(dx < 0 ? 1 : -1);
  });
  bar.addEventListener('pointercancel', () => { sx = null; });
}
function gestureHint(text) {
  const g = $('#gestureHint'); g.textContent = text; g.hidden = false;
  g.style.animation = 'none'; void g.offsetWidth; g.style.animation = '';
  clearTimeout(gestureHint.t); gestureHint.t = setTimeout(() => (g.hidden = true), 1100);
}

// ---------------------------------------------------------------- picking (tap on the model)
const raycaster = new THREE.Raycaster();
let down = null;
viewer.canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
let lastTap = null, tapTimer = null;
viewer.canvas.addEventListener('pointerup', (e) => {
  if (!down || avatar.active) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t;
  down = null;
  if (moved > 8 || dt > 500) return;
  const now = performance.now();
  const dbl = lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
  lastTap = dbl ? null : { t: now, x: e.clientX, y: e.clientY };
  const r = viewer.canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, viewer.camera);
  if (pose.active && pose.pick(raycaster)) return;
  if (S.cutMode) { cutAt(raycaster); return; }
  // a tap on another character makes it the one being edited (a second tap then frames its face)
  if (!dbl && !photo.on && pickActorAt(raycaster)) return;
  if (dbl) {
    clearTimeout(tapTimer);
    if (S.rig) gestureHint(viewer.toggleFaceFrame() === 'face' ? 'Face' : 'Full body');
    return;
  }
  if (photo.on) { clearTimeout(tapTimer); tapTimer = setTimeout(() => document.body.classList.toggle('photo-bare'), 330); }
});

function visibleMeshes() {
  const out = [];
  const rigs = [S.rig, ...S.extras.flatMap((x) => x.pieces.map((p) => p.rig))].filter(Boolean);
  for (const rig of rigs) for (const { model, section } of rig.allSections()) if (section.mesh.visible && rig.group.visible !== false) out.push({ rig, model, section });
  return out;
}
const cutHistory = [];
function cutAt(ray) {
  const list = visibleMeshes();
  const hits = ray.intersectObjects(list.map((x) => x.section.mesh), false);
  for (const hit of hits) {
    const it = list.find((x) => x.section.mesh === hit.object);
    const isl = computeIslands(it.section.geometry);
    const v = hit.face.a;
    const island = isl.vertIsland[v];
    if (it.section.hidden.has(island)) continue; // already hidden: look behind it
    setIslandHidden(it.section, island, true);
    cutHistory.push({ section: it.section, island, actor: cur() });
    saveModelPrefs();
    toast(`Piece hidden (${it.section.label}). Tap “Undo” to bring it back.`);
    if (S.tab === 'parts') renderTab();
    return;
  }
}

// ---------------------------------------------------------------- per-model preferences
function prefsKey(a = cur()) { return 'model.' + a.modelId; }
function saveModelPrefs(a = cur()) {
  if (!a.rig) return;
  const sections = {};
  for (const { model, section } of a.rig.allSections()) {
    sections[model.file + '|' + section.name] = { v: section.visible, h: [...section.hidden] };
  }
  platform.store.set(prefsKey(a), { sections, models: a.rig.models.map((m) => m.visible), weapon: a.weapon ? a.weapon.entry.name : null, hiddenProps: [...a.hiddenProps] });
}
function restoreModelPrefs(a = cur()) {
  const p = platform.store.get(prefsKey(a), null); if (!p) return;
  for (const { model, section } of a.rig.allSections()) {
    const s = p.sections?.[model.file + '|' + section.name]; if (!s) continue;
    a.rig.setSectionVisible(model, section, s.v);
    for (const i of s.h ?? []) setIslandHidden(section, i, true);
  }
  p.models?.forEach((v, i) => a.rig.models[i] && a.rig.setModelVisible(a.rig.models[i], v));
  a.hiddenProps = new Set(p.hiddenProps ?? []);
}

// ---------------------------------------------------------------- bottom sheet size & live preview
const SHEET_SIZES = { peek: 30, half: 50, full: 80 };
let sheetSize = platform.store.get('sheetSize', 'peek');
function setSheetSize(sz, px) {
  if (sz) { sheetSize = sz; platform.store.set('sheetSize', sz); }
  document.body.style.setProperty('--sheet-max', px != null ? `${px}px` : `${SHEET_SIZES[sheetSize]}vh`);
  document.querySelectorAll('#grip .sz button').forEach((b) => b.classList.toggle('on', b.dataset.sz === sheetSize));
}
setSheetSize(sheetSize);
document.querySelectorAll('#grip .sz button').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); setSheetSize(b.dataset.sz); }));
{
  const grip = $('#grip');
  let drag = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    drag = { y: e.clientY, h: $('#sheet').offsetHeight, moved: false };
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) setSheetSize(null, Math.max(90, Math.min(innerHeight * 0.85, drag.h + dy)));
  });
  const end = () => {
    if (!drag) return;
    if (!drag.moved) setSheetSize(sheetSize === 'peek' ? 'half' : 'peek');
    else {
      const vh = ($('#sheet').offsetHeight / innerHeight) * 100;
      const best = Object.entries(SHEET_SIZES).sort((a, b) => Math.abs(a[1] - vh) - Math.abs(b[1] - vh))[0][0];
      if (vh < 18) { S.tab = null; renderTab(); } else setSheetSize(best);
    }
    drag = null;
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}
// While a slider is held, hide the rest of the panel so the change is visible on the model.
document.addEventListener('pointerdown', (e) => {
  const r = e.target.closest?.('#sheetBody input[type=range]');
  if (!r || isDesktop()) return;
  const row = r.closest('.row') ?? r.parentElement;
  row.classList.add('live-row');
  document.body.classList.add('live');
  const stop = () => { document.body.classList.remove('live'); row.classList.remove('live-row'); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); };
  addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
});

// ---------------------------------------------------------------- tabs
const tabs = {
  anim: renderAnimTab, pose: renderPoseTab, parts: renderPartsTab,
  face: renderFaceTab, lights: renderLightsTab, scene: renderSceneTab, look: renderLookTab, cast: renderCastTab,
};
const PER_CHARACTER_TABS = ['anim', 'pose', 'parts', 'face'];
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  const t = b.dataset.tab;
  S.tab = S.tab === t ? null : t;
  if (S.tab !== 'parts') setCutMode(false);
  if (S.tab !== 'pose' && pose.active && !pose.selected) { /* keep pose */ }
  renderTab();
}));
function renderTab() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
  const sheet = $('#sheet'), body = $('#sheetBody');
  document.body.classList.toggle('sheet-open', !!S.tab);
  if (!S.tab) { sheet.hidden = true; return; }
  sheet.hidden = false;
  $('#sheetTitle').textContent = document.querySelector(`#tabs button[data-tab=${S.tab}] b`)?.textContent ?? '';
  const scroll = body.scrollTop;
  body.replaceChildren();
  if (PER_CHARACTER_TABS.includes(S.tab)) body.append(editingHeader() ?? '');
  if ((!S.rig || cur().loading) && PER_CHARACTER_TABS.includes(S.tab)) {
    body.append(h('p', { class: 'hint' }, S.modelName ? `${S.modelName} is loading…` : 'Open a model from the library (☰) to start.'));
    return;
  }
  tabs[S.tab](body);
  body.scrollTop = scroll;
}

// ---- Animation
function renderAnimTab(body) {
  body.append(h('h3', {}, 'Animations'));
  body.append(chips([['menu', 'Menu & gestures'], ['fight', 'Combat'], ['all', 'All']], S.mode, (v) => { S.mode = v; renderTab(); }));
  const search = h('input', { type: 'search', placeholder: 'Search animations…', value: S.animFilter, oninput: (e) => { S.animFilter = e.target.value; fill(); } });
  body.append(search);
  const opts = h('div', { class: 'chips' },
    h('button', { class: 'chip', 'aria-pressed': String(S.inPlace), onclick: async () => { S.inPlace = !S.inPlace; if (S.animPath) await playAnim(S.animPath); renderTab(); } }, 'In place'),
    h('button', { class: 'chip', 'aria-pressed': String(S.autoRibbon), onclick: async () => { S.autoRibbon = !S.autoRibbon; if (S.animPath) await playAnim(S.animPath); renderTab(); } }, 'Auto ribbons'),
    h('button', { class: 'chip', 'aria-pressed': String(S.animFace), onclick: () => { S.animFace = !S.animFace; renderTab(); } }, 'Animated expressions'),
    h('button', { class: 'chip', 'aria-pressed': String(S.bindPose), onclick: () => { S.bindPose = !S.bindPose; if (S.bindPose) { S.rig.resetToBind(); S.playing = false; } else setTime(S.time); updatePlayer(); renderTab(); } }, 'Bind pose (T)'),
  );
  body.append(opts);
  const list = h('div');
  body.append(list);
  function fill() {
    list.replaceChildren();
    const f = S.animFilter.trim().toLowerCase();
    const paths = S.cat.charAnims.filter((p) => !/RibbonAnim/i.test(p) || S.mode === 'all');
    const groups = describeAnims(paths, S.cat.roleDir);
    let shown = 0;
    for (const g of groups) {
      const items = g.items.filter((it) => (S.mode === 'all' || (S.mode === 'fight') === it.fight) && (!f || it.label.toLowerCase().includes(f) || g.label.toLowerCase().includes(f)));
      if (!items.length) continue;
      shown += items.length;
      const det = h('details', { open: !!f || items.some((i) => i.path === S.animPath) || groups.length <= 2 },
        h('summary', {}, `${g.label} `, h('span', { class: 'sub' }, `(${items.length})`)),
        h('div', { class: 'inner' }, items.map((it) => h('button', {
          class: 'anim-item' + (it.path === S.animPath ? ' on' : ''), onclick: () => playAnim(it.path),
        }, it.label, ribbonFor(it.path, S.cat.charAnims) ? h('span', { class: 'tag' }, '+ribbons') : null,
        S.extras.some((x) => x.entry.anims.some((a) => a.split('/').pop() === it.path.split('/').pop())) ? h('span', { class: 'tag' }, '+prop') : null))));
      list.append(det);
    }
    if (!shown) list.append(h('p', { class: 'hint' }, 'No animations in this group.'));
  }
  fill();
}

// ---- Pose
// Undo every manual bone edit: back to the animation's pose at the current frame.
function resetPose() {
  if (!S.rig) return;
  if (pose.active) pose.pushUndo();
  S.bindPose = false;
  S.rig.resetToBind();
  S.mixer?.setTime(S.time);
  for (const x of S.extras) if (x.visible) for (const p of x.pieces) p.mixer?.setTime(S.time);
  cur().springs.reset();
  cur().root.updateMatrixWorld(true);
  updatePlayer();
  toast('Pose reset');
}
const resetBtn = (label, onclick) => h('button', { class: 'btn reset-btn', onclick }, icon('reset'), label);
// Ready-made poses (posepresets.js): applied from the bind pose, editable afterwards with the pose tool.
function applyPresetPose(p) {
  if (!S.rig) return;
  pose.setActive(true); S.playing = false;
  pose.pushUndo();
  S.bindPose = false;
  applyPosePreset(S.rig, p);
  S.posePreset = p.id;
  // objects that came with the animation (a doll, flowers…) would float where the animation left them
  for (const x of cur().extras) if (x.kind === 'prop' && x.visible) { x.visible = false; for (const q of x.pieces) if (q.rig) q.rig.group.visible = false; }
  cur().springs.reset();
  cur().root.updateMatrixWorld(true);
  updatePlayer();
  toast(p.note ? `${p.label}: ${p.note}` : p.label);
  renderTab();
}
function renderPoseTab(body) {
  body.append(h('h3', {}, 'Pose tool'));
  body.append(toggle('Edit pose (freezes the animation)', pose.active, (v) => {
    pose.setActive(v);
    if (v) { S.playing = false; updatePlayer(); toast('Tap a joint (dots) or pick a bone below'); }
    renderTab();
  }));
  if (!pose.active) {
    body.append(h('p', { class: 'hint' }, 'Turn on editing to rotate bones with the gizmo, move hands and feet with IK, or save poses. Press ▶ to resume the animation.'));
  } else {
    body.append(h('div', { class: 'grid3' },
      h('button', { class: 'btn' + (pose.mode === 'rotate' ? ' on' : ''), onclick: () => { pose.setMode('rotate'); renderTab(); } }, '↻ Rotate'),
      h('button', { class: 'btn' + (pose.mode === 'move' ? ' on' : ''), onclick: () => { pose.setMode('move'); renderTab(); } }, '✥ Move / IK'),
      h('button', { class: 'btn', onclick: () => { pose.setSpace(pose.space === 'local' ? 'world' : 'local'); renderTab(); } }, pose.space === 'local' ? 'Axes: local' : 'Axes: world'),
    ));
    const sel = pose.selected;
    body.append(h('p', { class: 'hint' }, sel ? `Selected: ${sel.part?.label ?? sel.bone.userData.name}${pose.mode === 'move' && !sel.ik && !sel.move ? ' — “Move” works on hands, feet and center' : ''}` : 'Nothing selected'));
    body.append(h('div', { class: 'grid3' },
      h('button', { class: 'btn', onclick: () => pose.popUndo() }, '↶ Undo'),
      h('button', { class: 'btn', onclick: () => pose.resetBone() }, 'Reset bone'),
      h('button', { class: 'btn', onclick: () => pose.mirror() }, 'Mirror to other side'),
    ));
    body.append(h('h3', {}, 'Body'));
    body.append(h('div', { class: 'chips' }, BODY_PARTS.filter((p) => S.rig.findBone(p.bone)).map((p) =>
      h('button', { class: 'chip small' + (sel?.bone === S.rig.findBone(p.bone) ? ' on' : ''), onclick: () => { pose.select(S.rig.findBone(p.bone), p); renderTab(); } }, p.label))));
    const fingers = h('details', {}, h('summary', {}, 'Fingers'), h('div', { class: 'inner chips' }, FINGER_PARTS.filter((p) => S.rig.findBone(p.bone)).map((p) =>
      h('button', { class: 'chip small', onclick: () => { pose.select(S.rig.findBone(p.bone), p); renderTab(); } }, p.label))));
    body.append(fingers);
    const rawSearch = h('input', { type: 'search', placeholder: 'Search bones (hair, skirt, ribbons…)' });
    const rawList = h('ul', { class: 'list' });
    const fillRaw = () => {
      const f = rawSearch.value.toLowerCase();
      rawList.replaceChildren(...S.rig.bones.filter((b) => !f || b.userData.name.toLowerCase().includes(f)).slice(0, 80).map((b) =>
        h('li', { class: sel?.bone === b ? 'sel' : '', onclick: () => { pose.select(b, null); renderTab(); } }, h('span', { class: 'grow' }, b.userData.name))));
    };
    rawSearch.oninput = fillRaw; fillRaw();
    body.append(h('details', {}, h('summary', {}, `All bones (${S.rig.bones.length})`), h('div', { class: 'inner' }, rawSearch, rawList)));
  }
  body.append(resetBtn('Reset pose', () => { resetPose(); renderTab(); }));
  body.append(h('h3', {}, 'Poses'));
  body.append(dropdown(POSE_PRESETS.map((p) => ({ value: p.id, label: p.label, group: p.group })), S.posePreset ?? null,
    (id) => applyPresetPose(POSE_PRESETS.find((p) => p.id === id)), { placeholder: 'Ready-made pose…' }));
  body.append(h('p', { class: 'hint' }, 'You can adjust a ready-made pose afterwards with the pose tool.'));
  body.append(h('div', { class: 'grid3' },
    h('button', { class: 'btn', onclick: () => {
      const data = JSON.stringify(pose.capture(), null, 1);
      platform.saveFile(`${S.modelName.replace(/[\\/:*?"<>|]/g, '_')}-pose.json`, data, 'application/json');
      toast('Pose exported');
    } }, 'Export'),
    h('button', { class: 'btn', onclick: async () => {
      const f = await platform.pickFile('application/json,.json'); if (!f) return;
      try {
        const p = JSON.parse(await f.text());
        pose.setActive(true); S.playing = false;
        const unknown = pose.apply(p);
        toast(unknown.length ? `Pose applied (${unknown.length} bones don’t exist on this model)` : (p.character && p.character !== S.modelName ? `Pose applied (made for ${p.character})` : 'Pose applied'));
        renderTab();
      } catch (e) { toast('Invalid pose file'); }
    } }, 'Import'),
    h('button', { class: 'btn', onclick: () => { savedPoses(); } }, 'Saved'),
  ));
  body.append(h('h3', {}, 'Physics'));
  body.append(toggle('Hair, skirt and ribbons follow the motion', springs.enabled, (v) => { springs.enabled = v; for (const a of actors) a.springs.reset(); }));
  {
    const n = cur().springs.chains.length, hair = cur().springs.hairCount;
    body.append(h('div', { class: 'row' }, h('label', {}, 'Moves'),
      chips([[false, 'Hair and clothes'], [true, 'Hair only']], !!springs.hairOnly, (v) => { springs.hairOnly = v; for (const a of actors) a.springs.reset(); renderTab(); })));
    body.append(h('p', { class: 'hint' }, n ? `This character: ${hair} hair bones, ${n - hair} for skirts, ribbons and other loose parts.` : 'This character has no bones the physics can move.'));
  }
  body.append(slider('Stiffness', { min: 0.02, max: 0.6, value: springs.stiffness, onInput: (v) => (springs.stiffness = v) }));
  body.append(slider('Gravity', { min: 0, max: 1.5, value: springs.gravity, onInput: (v) => (springs.gravity = v) }));
  body.append(slider('Damping', { min: 0.02, max: 0.6, value: springs.damping, onInput: (v) => (springs.damping = v) }));
  body.append(resetBtn('Reset physics', () => { Object.assign(springs, SPRING_DEFAULTS); for (const a of actors) a.springs.reset(); renderTab(); }));
  renderWind(body);
}
function renderWind(body) {
  body.append(h('h3', {}, 'Wind'));
  body.append(toggle('Wind', wind.on, (v) => {
    wind.on = v;
    if (v) { aimWind(); if (!springs.enabled) { springs.enabled = true; for (const a of actors) a.springs.reset(); toast('Hair and clothes physics turned on'); } }
    renderTab();
  }));
  const set = (k, v) => { wind[k] = v; aimWind(); };
  const wrap = h('div', { class: 'wind' + (wind.on ? '' : ' off') });
  wrap.append(h('div', { class: 'row' }, h('label', {}, 'Pushes'),
    chips([[true, 'Hair only'], [false, 'Hair and clothes']], wind.hairOnly !== false, (v) => { wind.hairOnly = v; saveWind(); renderTab(); })));
  // top view: the character in the middle facing you; drag the dot to say where the wind comes from
  const NS = 'http://www.w3.org/2000/svg', R = 40;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-64 -64 128 128'); svg.setAttribute('class', 'wind-dial');
  const el = (tag, at) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); svg.append(e); return e; };
  el('circle', { r: R, class: 'ring' });
  el('circle', { r: 9, class: 'me' });
  el('path', { d: 'M -5 6 L 0 13 L 5 6 Z', class: 'me' });
  for (const [t, x, y] of [['Front', 0, 60], ['Back', 0, -53], ['L', 54, 3.5], ['R', -54, 3.5]]) { const tx = el('text', { x, y, class: 'lbl' }); tx.textContent = t; }
  const arrow = el('line', { class: 'arrow', 'marker-end': 'url(#windHead)' });
  const defs = document.createElementNS(NS, 'defs');
  defs.innerHTML = '<marker id="windHead" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 Z" class="arrowhead"/></marker>';
  svg.prepend(defs);
  const knob = el('circle', { r: 7, class: 'knob' });
  const draw = () => {
    const t = THREE.MathUtils.degToRad(wind.from), x = Math.sin(t) * R, y = Math.cos(t) * R;
    knob.setAttribute('cx', x); knob.setAttribute('cy', y);
    arrow.setAttribute('x1', x * 0.8); arrow.setAttribute('y1', y * 0.8); arrow.setAttribute('x2', x * 0.32); arrow.setAttribute('y2', y * 0.32);
  };
  draw();
  const fromPointer = (e) => {
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
    wind.from = (Math.round(THREE.MathUtils.radToDeg(Math.atan2(x, y)) / 5) * 5 + 360) % 360;
    draw(); aimWind(); readout.textContent = windLabel();
  };
  svg.addEventListener('pointerdown', (e) => { svg.setPointerCapture(e.pointerId); fromPointer(e); });
  svg.addEventListener('pointermove', (e) => { if (svg.hasPointerCapture(e.pointerId)) fromPointer(e); });
  const windLabel = () => {
    const a = wind.from, names = [[0, 'In front of her'], [45, 'Front left'], [90, 'Her left'], [135, 'Back left'], [180, 'Behind her'], [225, 'Back right'], [270, 'Her right'], [315, 'Front right'], [360, 'In front of her']];
    return 'From: ' + names.reduce((b, n) => (Math.abs(n[0] - a) < Math.abs(b[0] - a) ? n : b))[1] + (wind.elev > 10 ? ', above' : wind.elev < -10 ? ', below' : '');
  };
  const readout = h('div', { class: 'sub' }, windLabel());
  const quick = h('div', { class: 'chips' }, [[0, 'Front'], [180, 'Back'], [90, 'Left'], [270, 'Right']].map(([v, l]) =>
    h('button', { class: 'chip small', onclick: () => { wind.from = v; draw(); aimWind(); readout.textContent = windLabel(); } }, l)));
  wrap.append(h('div', { class: 'wind-top' }, svg, h('div', { class: 'wind-side' }, readout, quick)));
  wrap.append(slider('Up / down', { min: -60, max: 60, step: 5, value: wind.elev, fmt: (v) => (+v > 0 ? `${+v}° ↓` : +v < 0 ? `${-v}° ↑` : 'level'), onInput: (v) => { set('elev', v); readout.textContent = windLabel(); } }));
  wrap.append(slider('Strength', { min: 0, max: 2, value: wind.strength, onInput: (v) => set('strength', v) }));
  wrap.append(slider('Gusts', { min: 0, max: 1, value: wind.gusts, onInput: (v) => set('gusts', v) }));
  wrap.append(slider('Flutter', { min: 0, max: 1, value: wind.flutter, onInput: (v) => set('flutter', v) }));
  wrap.append(slider('Changing direction', { min: 0, max: 1, value: wind.swirl, onInput: (v) => set('swirl', v) }));
  body.append(wrap);
  body.append(h('p', { class: 'hint' }, 'The direction is relative to the character you are editing when you set it; after that the wind stays put while she turns. "Changing direction" at the top lets it come from anywhere. Moves hair, skirts and ribbons (the parts the physics moves).'));
  body.append(resetBtn('Reset wind', () => { Object.assign(wind, WIND_DEFAULTS, WIND_UI_DEFAULTS, { on: wind.on }); aimWind(); renderTab(); }));
}
function savedPoses() {
  const key = 'poses.' + S.modelId;
  const list = platform.store.get(key, []);
  const body = $('#sheetBody');
  body.replaceChildren(h('h3', {}, 'Saved poses'),
    h('button', { class: 'primary', onclick: () => {
      const name = prompt('Pose name', `Pose ${list.length + 1}`); if (!name) return;
      list.push({ name, pose: pose.capture() }); platform.store.set(key, list); savedPoses();
    } }, 'Save current pose'),
    h('ul', { class: 'list' }, list.map((p, i) => h('li', {},
      h('span', { class: 'grow' }, p.name),
      h('button', { class: 'btn', onclick: () => { pose.setActive(true); S.playing = false; pose.apply(p.pose); updatePlayer(); toast('Pose applied'); } }, 'Apply'),
      h('button', { class: 'btn danger', onclick: () => { list.splice(i, 1); platform.store.set(key, list); savedPoses(); } }, '✕')))),
    h('button', { class: 'btn', style: { marginTop: '8px' }, onclick: () => renderTab() }, '← Back'));
}

// ---- Parts / clothing
function setCutMode(v) {
  S.cutMode = v;
  $('#pickHint').hidden = !v;
  $('#pickHint').textContent = 'Scissors mode: tap a piece of the model to hide it';
}
function sw(checked, onChange) {
  return h('label', { class: 'switch sm', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) }), h('span'));
}
function renderPartsTab(body) {
  // objects that come with some of the character's animations (a doll, flowers, a sword…)
  const props = S.extras.filter((x) => x.kind === 'prop');
  if (props.length) {
    body.append(h('h3', {}, 'Props'));
    body.append(h('p', { class: 'hint' }, 'Objects that appear with some animations. Turn one off to keep it hidden.'));
    const a = cur();
    // EKatixiyaQishiMd10011 → Qishi (the character's code name and the model number dropped)
    const label = (x) => x.entry.name.replace(/Md\d+$/i, '').replace(/^E?[A-Za-z][a-z]+(?=[A-Z])/, '') || x.entry.name;
    for (const x of props) {
      body.append(toggle(label(x) + (x.visible ? ' (in this animation)' : ''), !a.hiddenProps.has(x.entry.name), async (v) => {
        if (v) a.hiddenProps.delete(x.entry.name); else a.hiddenProps.add(x.entry.name);
        saveModelPrefs(a); await syncExtras(a); setTime(a.time, a); renderTab();
      }));
    }
    body.append(h('h3', {}, 'Clothes'));
  }
  body.append(h('div', { class: 'grid3' },
    h('button', { class: 'btn' + (S.cutMode ? ' on' : ''), onclick: () => { setCutMode(!S.cutMode); renderTab(); } }, S.cutMode ? '✂ On' : '✂ Scissors'),
    h('button', { class: 'btn', onclick: () => { const c = cutHistory.pop(); if (c) { setIslandHidden(c.section, c.island, false); saveModelPrefs(c.actor); renderTab(); } } }, '↶ Undo'),
    h('button', { class: 'btn', onclick: () => {
      for (const { model, section } of S.rig.allSections()) { for (const i of [...section.hidden]) setIslandHidden(section, i, false); S.rig.setSectionVisible(model, section, true); }
      S.rig.models.forEach((m) => S.rig.setModelVisible(m, true)); cutHistory.length = 0; saveModelPrefs(); renderTab();
    } }, '⟲ All'),
  ));
  if (S.cutMode) body.append(h('p', { class: 'hint' }, 'Tap a piece of the model to hide it. You can lower this panel to see better.'));
  for (const model of S.rig.models) {
    body.append(h('div', { class: 'lrow' }, h('span', { class: 'name' }, h('b', {}, model.name)), sw(model.visible, (v) => { S.rig.setModelVisible(model, v); saveModelPrefs(); })));
    for (const s of model.meshes) {
      body.append(h('div', { class: 'lrow', style: { paddingLeft: '12px' } },
        h('span', { class: 'name' }, s.label, s.hidden.size ? h('span', { class: 'sub' }, ` · ${s.hidden.size} hidden`) : null),
        h('button', { class: 'ic', title: 'Highlight', onclick: () => { toonGlobals.uHighlight.value = s.sectionId; setTimeout(() => { if (toonGlobals.uHighlight.value === s.sectionId) toonGlobals.uHighlight.value = -1; }, 1500); } }, '👁'),
        h('button', { class: 'ic', title: 'Pieces', onclick: () => renderIslands(model, s) }, '⋯'),
        sw(s.visible, (v) => { S.rig.setSectionVisible(model, s, v); saveModelPrefs(); })));
    }
  }
}
function renderIslands(model, s) {
  const body = $('#sheetBody');
  const isl = computeIslands(s.geometry);
  const order = isl.sizes.map((n, i) => i).sort((a, b) => isl.sizes[b] - isl.sizes[a]);
  const all = (hidden) => { setAllIslandsHidden(s, hidden); if (!hidden) S.rig.setSectionVisible(model, s, true); saveModelPrefs(); renderIslands(model, s); };
  body.replaceChildren(
    h('button', { class: 'btn', onclick: () => renderTab() }, '← Back'),
    h('h3', {}, `${s.label}: ${isl.count} pieces`, s.hidden.size ? h('span', { class: 'sub' }, ` · ${s.hidden.size} hidden`) : null),
    h('div', { class: 'grid2', style: { margin: '6px 0' } },
      h('button', { class: 'btn', disabled: s.hidden.size === isl.count, onclick: () => all(true) }, 'Hide all'),
      h('button', { class: 'btn', disabled: !s.hidden.size, onclick: () => all(false) }, 'Show all')),
    h('p', { class: 'hint' }, 'Largest first. Tap “Show” to flash a piece for a moment. Hide all, then turn on just the pieces you want.'),
    h('ul', { class: 'list' }, order.slice(0, 150).map((i, k) => h('li', {},
      h('span', { class: 'grow' }, `Piece ${k + 1}`, h('span', { class: 'sub' }, ` · ${isl.sizes[i]} vertices`)),
      h('button', { class: 'chip small', onclick: () => flashIsland(s, i) }, 'Show'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: !s.hidden.has(i), onchange: (e) => { setIslandHidden(s, i, !e.target.checked); saveModelPrefs(); } }), h('span'))))),
  );
}
function flashIsland(s, i) {
  const was = s.hidden.has(i);
  let n = 0;
  const iv = setInterval(() => { setIslandHidden(s, i, n % 2 === 0 ? !was : was); if (++n >= 6) { clearInterval(iv); setIslandHidden(s, i, was); } }, 220);
}

// ---- Face: preset expressions
function renderFaceTab(body) {
  // characters whose face material paints the Tacet mark (resonator mark) on the forehead
  if (S.rig?.hasMark) body.append(toggle('Tacet mark', toonGlobals.uMarkShow.value > 0.5, (v) => { toonGlobals.uMarkShow.value = v ? 1 : 0; platform.store.set('tacetMark', v); }));
  if (!S.faceMorphs.length) { body.append(h('p', { class: 'hint' }, 'This model has no facial expressions.')); return; }
  const pick = (id) => {
    S.face.set(id);
    if (id == null) S.animFace = true;
    renderTab();
  };
  body.append(h('div', { class: 'row' }, h('h3', { style: { flex: '1', margin: '0' } }, 'Expression'),
    h('button', { class: 'chip small', onclick: () => gestureHint(viewer.toggleFaceFrame() === 'face' ? 'Face' : 'Full body') }, 'Zoom to face')));
  const tile = (id, ic, label) => h('button', { class: 'chip expr', 'aria-pressed': String(S.face.id === id), onclick: () => pick(id) },
    h('span', { class: 'emo' }, ic), h('span', {}, label));
  body.append(h('div', { class: 'expr-grid' },
    tile(null, '🎬', 'Animated'),
    PRESETS.map((p) => tile(p.id, p.icon, p.label))));
  if (S.face.active) {
    body.append(slider('Intensity', { min: 0.2, max: 1.3, step: 0.05, value: S.face.intensity, fmt: (v) => Math.round(v * 100) + '%', onInput: (v) => { S.face.intensity = v; savePrefsFace(); } }));
    body.append(toggle('Blink', S.face.autoBlink, (v) => { S.face.autoBlink = v; savePrefsFace(); }));
  } else body.append(h('p', { class: 'hint' }, 'The face follows the playing animation. Pick an expression to hold it.'));
}
// intensity and blinking are shared by every character in the scene
function savePrefsFace() {
  for (const a of actors) { a.face.intensity = S.face.intensity; a.face.autoBlink = S.face.autoBlink; }
  platform.store.set('face', { intensity: S.face.intensity, blink: S.face.autoBlink });
}

// ---- Lights
// Light presets that also set how strong and soft the shadows are; every other preset puts them back.
const PRESET_LOOK = { 'Soft daylight': { shadow: 0.45, soft: 2.2, rim: 0.3 }, 'Soft night': { shadow: 0.45, soft: 2.2, rim: 0.2 }, 'Soft sunset': { shadow: 0.6, soft: 2, rim: 0.35 } };
function pickLightPreset(n) {
  viewer.setLights(LIGHT_PRESETS[n]());
  const was = look.presetLook;
  if (PRESET_LOOK[n]) { Object.assign(look, PRESET_LOOK[n]); look.presetLook = n; }
  else if (was) { for (const k of Object.keys(PRESET_LOOK[was] ?? {})) look[k] = LOOK_DEFAULTS[k]; look.presetLook = null; }
  applyLook();
  S.openLight = null; saveLights(); renderTab();
  if (PRESET_LOOK[n]) toast(`${n}: softer, lighter shadows (Look tab)`);
}
function renderLightsTab(body) {
  body.append(resetBtn('Reset lights', () => { pickLightPreset('Studio'); viewer.markers.visible = false; toast('Lights reset'); }));
  body.append(h('div', { class: 'chips', style: { flexWrap: 'nowrap', overflowX: 'auto' } }, Object.keys(LIGHT_PRESETS).map((n) => h('button', { class: 'chip', style: { flex: 'none' }, onclick: () => pickLightPreset(n) }, n))));
  body.append(h('div', { class: 'row' },
    h('select', { class: 'full', style: { flex: '1' }, onchange: (e) => {
      const t = e.target.value; if (!t) return;
      const L = newLight(t, { name: `${LIGHT_TYPES[t]} ${viewer.lights.filter((x) => x.type === t).length + 1}`, azimuth: Math.round(Math.random() * 360) });
      viewer.lights.push(L); S.openLight = L.id; viewer.rebuildLights(); saveLights(); renderTab();
    } }, h('option', { value: '' }, '＋ Add light…'), Object.entries(LIGHT_TYPES).map(([t, l]) => h('option', { value: t }, l))),
    h('button', { class: 'ic' + (viewer.markers.visible ? ' on' : ''), title: 'Show light positions', style: { height: '38px' }, onclick: () => { viewer.markers.visible = !viewer.markers.visible; renderTab(); } }, icon('sparkle'))));
  viewer.lights.forEach((L, i) => {
    const upd = () => { viewer.updateLights(); saveLights(); };
    const open = S.openLight === L.id;
    body.append(h('div', { class: 'lrow', onclick: () => { S.openLight = open ? null : L.id; renderTab(); } },
      h('span', { class: 'dot', style: { background: L.color } }),
      h('span', { class: 'name' }, L.name, h('span', { class: 'sub' }, ` · ${L.name === LIGHT_TYPES[L.type] ? '' : LIGHT_TYPES[L.type] + ' · '}${(+L.intensity).toFixed(1)}`)),
      sw(L.enabled, (v) => { L.enabled = v; upd(); }),
      h('span', { class: 'sub' }, open ? '▾' : '▸')));
    if (!open) return;
    const inner = h('div', { class: 'lpanel' });
    requestAnimationFrame(() => inner.scrollIntoView({ block: 'nearest' }));
    inner.append(h('div', { class: 'row' }, h('label', {}, 'Color'), h('input', { type: 'color', value: L.color, oninput: (e) => { L.color = e.target.value; upd(); } }),
      L.type === 'hemisphere' ? h('label', {}, 'Ground') : null,
      L.type === 'hemisphere' ? h('input', { type: 'color', value: L.groundColor, oninput: (e) => { L.groundColor = e.target.value; upd(); } }) : null));
    inner.append(slider('Intensity', { min: 0, max: L.type === 'point' || L.type === 'spot' ? 20 : 4, value: L.intensity, onInput: (v) => { L.intensity = v; upd(); } }));
    if (L.type !== 'ambient' && L.type !== 'hemisphere') {
      inner.append(slider('Horizontal', { min: -180, max: 180, step: 1, value: ((L.azimuth + 180) % 360 + 360) % 360 - 180, onInput: (v) => { L.azimuth = v; upd(); }, fmt: (v) => `${Math.round(v)}°` }));
      inner.append(slider('Height', { min: -89, max: 89, step: 1, value: L.elevation, onInput: (v) => { L.elevation = v; upd(); }, fmt: (v) => `${Math.round(v)}°` }));
    }
    if (L.type === 'point' || L.type === 'spot') inner.append(slider('Distance', { min: 0.3, max: 8, value: L.distance, onInput: (v) => { L.distance = v; upd(); } }));
    if (L.type === 'spot') {
      inner.append(slider('Cone angle', { min: 3, max: 80, step: 1, value: L.angle, onInput: (v) => { L.angle = v; upd(); }, fmt: (v) => `${Math.round(v)}°` }));
      inner.append(slider('Soft edge', { min: 0, max: 1, value: L.penumbra, onInput: (v) => { L.penumbra = v; upd(); } }));
    }
    const opts = h('div', { class: 'chips' });
    if (L.type !== 'ambient' && L.type !== 'hemisphere') opts.append(h('button', { class: 'chip small', 'aria-pressed': String(L.followCamera), onclick: () => { L.followCamera = !L.followCamera; upd(); renderTab(); } }, 'Follows camera'));
    if (L.type === 'directional' || L.type === 'spot') opts.append(h('button', { class: 'chip small', 'aria-pressed': String(L.castShadow), onclick: () => { L.castShadow = !L.castShadow; upd(); renderTab(); } }, 'Shadow'));
    opts.append(
      h('button', { class: 'chip small', onclick: () => { const n = prompt('Light name', L.name); if (n) { L.name = n; saveLights(); renderTab(); } } }, '✎ Rename'),
      h('button', { class: 'chip small', onclick: () => { const c = newLight(L.type, { ...L, id: undefined, name: L.name + ' (copy)' }); viewer.lights.splice(i + 1, 0, c); S.openLight = c.id; viewer.rebuildLights(); saveLights(); renderTab(); } }, '⧉ Duplicate'),
      h('button', { class: 'chip small danger', onclick: () => { viewer.lights.splice(i, 1); viewer.rebuildLights(); saveLights(); renderTab(); } }, '🗑 Delete'));
    inner.append(opts);
    if (L.type === 'ambient') inner.append(h('p', { class: 'hint' }, 'Sets how dark the toon shadows are.'));
    body.append(inner);
  });
}

// ---- Scene
function renderSceneTab(body) {
  body.append(h('h3', {}, 'Background'));
  body.append(dropdown(BACKGROUNDS.map(({ name }) => ({ value: name, label: name, swatch: swatch(name) })), viewer.bg, (name) => { pickBackground(name); renderTab(); }));
  const curBg = findBackground(viewer.bg);
  body.append(h('div', { class: 'grid2', style: { marginTop: '8px' } },
    h('button', { class: 'btn', onclick: addImage }, icon('plus'), 'Add picture…'),
    curBg.kind === 'image' ? h('button', { class: 'btn danger', onclick: () => removeImage(curBg) }, icon('trash'), 'Remove picture') : null));
  body.append(h('p', { class: 'hint' }, 'For real game scenery: in the game\'s photo mode hide the character, take the screenshot and add it here. Set the camera at about the same height and angle as the picture.'));
  body.append(slider('Background light', { min: 0, max: 1, value: viewer.envMatch, fmt: (v) => `${Math.round(v * 100)}%`, onInput: (v) => { viewer.setEnvMatch(v); platform.store.set('envMatch', v); } }));
  body.append(h('p', { class: 'hint' }, 'The background colours the character: its tint, the colour of the shadows (sky above, ground below), how bright she looks, and a rim of light from its brightest spot (the moon, a lantern…). Works with game shading too. 0% leaves your lights exactly as set.'));
  body.append(h('h3', {}, 'Floor'));
  body.append(chips([['shadow', 'Shadow only'], ['disc', 'Platform'], ['grid', 'Grid'], ['none', 'None']], viewer.floorMode, (v) => { viewer.setFloor(v); platform.store.set('floor', v); renderTab(); }));
  if (viewer.floorMode === 'disc') body.append(h('div', { class: 'row' }, h('label', {}, 'Platform color'), h('input', { type: 'color', value: viewer.floorColor, oninput: (e) => viewer.setFloor('disc', e.target.value) })));
  body.append(h('h3', {}, 'Screenshot'));
  body.append(h('button', { class: 'btn wide', style: { marginBottom: '6px' }, onclick: () => enterPhoto() }, icon('camera'), 'Photo mode (framing, timer, backgrounds)'));
  body.append(h('div', { class: 'grid3' },
    h('button', { class: 'btn', onclick: () => shot({}) }, '📷 Normal'),
    h('button', { class: 'btn', onclick: () => shot({ scale: 2 }) }, '📷 High (2×)'),
    h('button', { class: 'btn', onclick: () => shot({ transparent: true, scale: 2 }) }, '📷 Transparent')));
}
const swatch = (name) => h('i', { class: 'swatch', style: { background: backgroundThumb(name) } });
function shot(opts) {
  pose.markers.visible && (pose.markers.visible = false);
  const helperVis = pose.gizmoHelper.visible; pose.gizmoHelper.visible = false;
  const url = viewer.screenshot(opts);
  pose.gizmoHelper.visible = helperVis; pose.markers.visible = pose.active;
  platform.saveFile(`${(sceneName() || 'screenshot').replace(/[\\/:*?"<>|]/g, '_')}-${Date.now()}.png`, url, 'image/png');
}
$('#btnResetView').onclick = () => { if (!avatar.active && !pose.gizmo.dragging) viewer.controls.enabled = true; viewer.viewPreset('front', true); };
$('#btnHideUi').onclick = () => {
  const on = document.body.classList.toggle('ui-hidden');
  setIcon($('#btnHideUi'), on ? 'eyeOff' : 'eye');
  viewer.resetGesture(); // a finger that was on a panel never lifts on the canvas
  updateInset();
};
$('#btnPhoto').onclick = () => enterPhoto();
// ---- AR: put the character, as it is right now, in the room through the camera
let arBusy = false, arCard = null;
function closeArCard() { if (!arCard) return; URL.revokeObjectURL(arCard.url); arCard.el.remove(); arCard = null; }
// Record what is on screen for AR: one loop of the animation that is playing (every character steps through
// its own animation, expression, blinking and physics exactly as in the viewer), or a single frame when
// nothing plays (paused, pose tool, bind pose).
const AR_FPS = 30, AR_MAX_SECONDS = 20;
function captureForAR() {
  const playing = actors.filter((a) => a.rig && !a.loading && a.root.visible && a.clip && a.playing && !a.bindPose && !(a === active && pose.active) && !(avatar.active && a === active));
  const loop = playing.length ? Math.min(AR_MAX_SECONDS, Math.max(...playing.map((a) => a.duration / (a.speed || 1)))) : 0;
  const frames = Math.max(1, Math.round(loop * AR_FPS) + (loop ? 1 : 0));
  const saved = actors.map((a) => ({ a, time: a.time }));
  const cap = beginCapture(viewer.world, { outline: look.outlineOn ? look.outline : 0 });
  viewer.renderer.setAnimationLoop(null); // the viewer stands still while we step the scene ourselves
  try {
    if (frames > 1) for (const a of playing) { setTime(0, a); a.springs.reset(); }
    for (let f = 0; f < frames; f++) {
      if (frames > 1) for (const cb of viewer.onBeforeRender) cb(f === 0 ? 0 : 1 / AR_FPS);
      captureFrame(cap);
    }
  } finally {
    for (const { a, time } of saved) setTime(time, a);
    viewer.clock.getDelta();
    viewer.renderer.setAnimationLoop(() => viewer.frame());
  }
  return cap;
}
async function viewInAR() {
  if (!S.rig) { toast('Open a character first'); return; }
  if (arBusy) return;
  closeArCard();
  const mode = platform.arMode(quickLookSupported());
  const fileBase = (sceneName() || 'character').replace(/[\\/:*?"<>|]/g, '_');
  arBusy = true;
  status('Recording for AR…');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const cap = captureForAR();
    status('Preparing AR…');
    await new Promise((r) => setTimeout(r, 0));
    if (mode === 'quicklook' || mode === 'share') {
      const data = await captureToUSDZ(cap, { fps: AR_FPS, maxTex: 2048 });
      status(null);
      showArCard(new Blob([data], { type: 'model/vnd.usdz+zip' }), `${fileBase}.usdz`, mode, cap.frames.length > 1);
    } else {
      const data = await captureToGLB(cap, { fps: AR_FPS, maxTex: 2048 });
      if (mode === 'native') { status('Opening AR…'); await platform.openNativeAR(data, sceneName() || 'Character'); }
      else platform.saveFile(`${fileBase}.glb`, data, 'model/gltf-binary');
      status(null);
    }
  } catch (e) {
    console.error(e);
    status(null);
    toast('AR failed: ' + (e.message ?? e), 4000);
  } finally { arBusy = false; }
}
// iPhone: AR Quick Look only opens from a fresh tap, so the export ends with a "ready" card.
// The still version (three's plain exporter, no skeleton): a fallback if the animated one doesn't show.
async function stillForQuickLook(name, mode) {
  if (arBusy) return;
  arBusy = true;
  closeArCard();
  status('Preparing AR…');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const { exportUSDZ } = await import('./arstill.js');
    const { data } = await exportUSDZ(viewer.world, { maxTex: 2048 });
    status(null);
    showArCard(new Blob([data], { type: 'model/vnd.usdz+zip' }), name, mode, false);
  } catch (e) {
    console.error(e); status(null); toast('AR failed: ' + (e.message ?? e), 4000);
  } finally { arBusy = false; }
}
function showArCard(blob, name, mode, animated = false) {
  const url = URL.createObjectURL(blob);
  const mb = (blob.size / 1048576).toFixed(1);
  const el = h('div', { class: 'ar-card glass', id: 'arCard' },
    h('div', { class: 'ar-head' }, h('b', {}, 'Ready for AR'), h('button', { class: 'icon ghost', title: 'Close', onclick: closeArCard }, icon('close'))),
    h('p', { class: 'sub' }, mode === 'quicklook'
      ? `Point the camera at the floor, then tap to place. Pinch to resize, drag to move.${animated ? ' The animation plays in a loop.' : ''} (${mb} MB)`
      : `Open it from the share sheet: the preview has an AR tab, or "Save to Files" to open it later. (${mb} MB)`),
    h('div', { class: 'ar-actions' },
      mode === 'quicklook' ? h('button', { class: 'primary', onclick: () => openQuickLook(url) }, icon('cube'), 'View in your room') : null,
      h('button', { class: mode === 'quicklook' ? 'btn glass' : 'primary', onclick: () => platform.shareFile(name, blob, 'model/vnd.usdz+zip') }, icon('download'), mode === 'quicklook' ? 'Save .usdz' : 'Open / save .usdz'),
      animated ? h('button', { class: 'btn glass', onclick: () => stillForQuickLook(name, mode) }, icon('pose'), 'Still pose instead') : null));
  document.body.append(el);
  arCard = { el, url };
}
$('#btnAR').onclick = viewInAR;

$('#titlePill').onclick = () => openLibrary();

// ---- Look
function renderLookTab(body) {
  body.append(h('h3', {}, 'Interface'));
  body.append(toggle('Reduce transparency (faster on older phones)', !!look.solid, (v) => { look.solid = v; applyLook(); }));
  body.append(h('h3', {}, 'Outline'));
  body.append(toggle('Show outline', look.outlineOn, (v) => { look.outlineOn = v; applyLook(); }));
  body.append(slider('Outline width', { min: 0, max: 4, value: look.outline, onInput: (v) => { look.outline = v; applyLook(); } }));
  body.append(h('h3', {}, 'Shading'));
  body.append(toggle('Game shading (beta)', !!look.game, (v) => { look.game = v; applyLook(); }));
  body.append(h('p', { class: 'hint' }, "Closer to the game: shadow colours from the character's ramp map and face shadows from its SDF map. The first directional light is the main light (its direction, colour and intensity shape the shading); ambient lights colour the shadows; every other light adds its own light and rim. The specular slider doesn't apply."));
  body.append(resetBtn('Reset shading and color', () => {
    for (const k of ['outline', 'outlineOn', 'rim', 'soft', 'shadow', 'selfShadow', 'spec', 'sat', 'exposure']) look[k] = LOOK_DEFAULTS[k];
    applyLook(); renderTab(); toast('Shading and color back to default');
  }));
  body.append(slider('Shadow strength', { min: 0, max: 1, value: look.shadow, fmt: (v) => `${Math.round(v * 100)}%`, onInput: (v) => { look.shadow = v; applyLook(); } }));
  body.append(slider('Shadow softness', { min: 0.1, max: 5, value: look.soft, onInput: (v) => { look.soft = v; applyLook(); } }));
  body.append(slider('Rim light', { min: 0, max: 3, value: look.rim, onInput: (v) => { look.rim = v; applyLook(); } }));
  body.append(slider('Specular highlights', { min: 0, max: 3, value: look.spec, onInput: (v) => { look.spec = v; applyLook(); } }));
  body.append(toggle('Cast shadows on the character', look.selfShadow, (v) => { look.selfShadow = v; applyLook(); }));
  body.append(h('h3', {}, 'Color'));
  body.append(slider('Exposure', { min: 0.3, max: 2, value: look.exposure, onInput: (v) => { look.exposure = v; applyLook(); } }));
  body.append(slider('Saturation', { min: 0, max: 2, value: look.sat, onInput: (v) => { look.sat = v; applyLook(); } }));
  renderEffects(body);
  body.append(h('h3', {}, 'Performance'));
  body.append(slider('Soften edges', { min: 0, max: 1, value: fx.smooth, fmt: (v) => (+v ? `${Math.round(v * 100)}%` : 'off'), onInput: (v) => { fx.smooth = v; applyFx(); } }));
  body.append(h('p', { class: 'hint' }, 'Smooths jagged edges (see-through hair, thin outlines, the character seen from far away) without blurring the textures. For the cleanest result raise the render scale instead (heavier).'));
  body.append(slider('Render scale', { min: 0.5, max: 3, step: 0.25, value: look.renderScale, onInput: (v) => { look.renderScale = v; viewer.setRenderScale(v); applyLook(); }, fmt: (v) => `${(+v).toFixed(2)}×` }));
  body.append(h('div', { class: 'row' }, h('label', {}, 'Texture quality'), h('select', { class: 'full', style: { flex: '1' }, onchange: (e) => { look.texSize = +e.target.value; applyLook(); toast('Applies next time you open the model'); } },
    [[512, 'Low (512)'], [1024, 'Medium (1024)'], [2048, 'High (2048)'], [4096, 'Maximum']].map(([v, l]) => h('option', { value: String(v), selected: v === look.texSize }, l)))));
  body.append(resetBtn('Reset look', () => { const keep = { renderScale: look.renderScale, texSize: look.texSize, solid: look.solid }; Object.assign(look, LOOK_DEFAULTS, keep); applyLook(); renderTab(); }));
}

// Photo effects: shown in the Look tab. Each effect redraws the panel so its sliders appear / hide.
function renderEffects(body) {
  const set = (k, redraw) => (v) => { fx[k] = v; applyFx(); if (redraw) renderTab(); };
  body.append(h('h3', {}, 'Effects'));
  body.append(h('p', { class: 'hint' }, 'Applied to the view and to photos. Each one costs some speed on older phones.'));
  body.append(toggle('Bloom (soft glow)', fx.bloom, set('bloom', true)));
  if (fx.bloom) {
    body.append(slider('Glow strength', { min: 0, max: 2, value: fx.bloomStrength, onInput: set('bloomStrength') }));
    body.append(slider('Glow threshold', { min: 0, max: 1.5, value: fx.bloomThreshold, onInput: set('bloomThreshold') }));
    body.append(slider('Glow size', { min: 0, max: 1, value: fx.bloomRadius, onInput: set('bloomRadius') }));
  }
  body.append(toggle('Depth of field (blur background)', fx.dof, set('dof', true)));
  if (fx.dof) {
    body.append(slider('Blur', { min: 0, max: 1, value: fx.dofBlur, onInput: set('dofBlur') }));
    body.append(slider('Sharp zone', { min: 0, max: 1, value: fx.dofRange, onInput: set('dofRange') }));
    body.append(h('p', { class: 'hint' }, 'Focus follows the point the camera turns around: the body, or the face after tapping the face button.'));
  }
  body.append(h('h3', {}, 'Filter'));
  body.append(dropdown(Object.entries(FILTERS).map(([name, f]) => ({ value: name, label: name, swatch: h('i', { class: 'swatch', style: { background: f.sw } }) })), fx.filter, set('filter', true)));
  if (fx.filter !== 'None') body.append(slider('Filter strength', { min: 0, max: 1, value: fx.filterAmount, onInput: set('filterAmount') }));
  body.append(slider('Contrast', { min: 0.6, max: 1.5, value: fx.contrast, onInput: set('contrast') }));
  body.append(slider('Warmth', { min: -1, max: 1, value: fx.warmth, onInput: set('warmth') }));
  body.append(h('h3', {}, 'Lens'));
  body.append(slider('Vignette', { min: 0, max: 1, value: fx.vignette, onInput: set('vignette') }));
  body.append(slider('Chromatic aberration', { min: 0, max: 1, value: fx.aberration, onInput: set('aberration') }));
  body.append(slider('Film grain', { min: 0, max: 1, value: fx.grain, onInput: set('grain') }));
  body.append(resetBtn('Turn off all effects', () => { Object.assign(fx, FX_DEFAULTS); applyFx(); renderTab(); }));
}

// ---------------------------------------------------------------- library (portrait cards)
// Per-model extras kept on the device: { [modelId]: { charId, icon (data: URL), element } }
const libInfo = platform.store.get('libInfo', {});
const saveLibInfo = () => platform.store.set('libInfo', libInfo);
const EL_COLORS = { Glacio: '#5aa9e6', Fusion: '#e5603f', Electro: '#9b6ad8', Aero: '#3fc59a', Spectro: '#d9b545', Havoc: '#b2457d' };
const mb = (b) => b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(0, Math.round((b ?? 0) / 1048576))} MB`;
const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
// The roster entry a library model belongs to (downloads are named "Name" or "Name · Variant"; imports after the zip)
function rosterMatch(m) {
  const info = libInfo[m.id];
  // outfits / forms from encore.moe's 3D Viewer page belong to their character
  if (info?.charId && roster) { const id = extraBase.get(info.charId) ?? info.charId; return roster.find((r) => r.id === id) ?? null; }
  if (!roster) return null;
  const n = norm(m.name);
  return roster.filter((r) => norm(r.name) && n.startsWith(norm(r.name))).sort((a, b) => b.name.length - a.name.length)[0] ?? null;
}
// Keep a small copy of the portrait so the library looks right offline.
async function portraitData(url) {
  try {
    const r = await fetch(url); if (!r.ok) throw new Error();
    const bmp = await createImageBitmap(await r.blob());
    const c = document.createElement('canvas'); c.width = c.height = 160;
    c.getContext('2d').drawImage(bmp, 0, 0, 160, 160);
    return c.toDataURL('image/png');
  } catch { return url; }
}
async function rememberCharacter(modelId, r) {
  if (!r) return;
  libInfo[modelId] = { charId: r.id, element: r.element, icon: r.icon ? await portraitData(r.icon) : null };
  saveLibInfo();
}
function setAvatar(el, id, name) {
  const icon = libInfo[id]?.icon;
  el.style.backgroundImage = icon ? `url("${icon}")` : '';
  el.textContent = icon ? '' : (name || '?').trim().charAt(0).toUpperCase();
}
function portrait(m, cls = '') {
  const info = libInfo[m.id];
  return info?.icon ? h('img', { src: info.icon, alt: '', class: cls, loading: 'lazy' }) : h('div', { class: 'initial ' + cls }, (m.name || '?').trim().charAt(0).toUpperCase());
}
let libModels = [], libMode = 'open';
// mode 'add': the picked character joins the scene; 'open': it takes the place of the active character
async function openLibrary(mode = 'open') {
  libMode = mode === 'add' && actors.length ? 'add' : 'open';
  $('#library').hidden = false;
  $('#library h1').textContent = libMode === 'add' ? 'Add to scene' : 'Library';
  $('#libHint').textContent = libMode === 'add' ? `Pick who joins ${actors.map((a) => a.modelName).join(' and ')}.`
    : actors.length > 1 ? `Tap a character to put it in place of ${S.modelName}, or ＋ to add it to the scene.`
    : 'Your characters are stored on this device and work offline.';
  libModels = await platform.listModels();
  renderLibrary();
  updateStorageSummary();
  // older downloads/imports have no portrait yet: look them up once the character list is reachable
  if (libModels.some((m) => !libInfo[m.id]) && !roster) {
    try { roster = await fetchRoster(); } catch { return; }
    let changed = false;
    for (const m of libModels) if (!libInfo[m.id]) { const r = rosterMatch(m); if (r) { await rememberCharacter(m.id, r); changed = true; } }
    if (changed && !$('#library').hidden) renderLibrary();
    if (changed && S.modelId) setAvatar($('#titleAvatar'), S.modelId, S.modelName);
  }
}
function renderLibrary() {
  const grid = $('#modelGrid');
  grid.replaceChildren();
  if (!libModels.length) {
    grid.append(h('div', { class: 'empty-card glass' }, h('b', {}, 'No characters yet'), h('p', { class: 'hint' }, platform.canDownload ? 'Tap “Download characters” and pick one.' : 'Import a .zip from encore.moe’s 3D viewer (“Download .zip”).')));
    return;
  }
  for (const m of libModels) {
    const info = libInfo[m.id];
    const inScene = actors.some((a) => a.modelId === m.id);
    const card = h('div', { class: 'mcard' + (inScene ? ' current' : ''), style: { '--el': EL_COLORS[info?.element] ?? '#5d6890' }, onclick: () => openModel(m.id, m.name, { add: libMode === 'add' }) },
      h('div', { class: 'bgglow' }),
      libMode === 'open' && actors.length ? h('button', { class: 'icon glass add', title: 'Add to scene', onclick: (e) => { e.stopPropagation(); openModel(m.id, m.name, { add: true }); } }, icon('plus')) : null,
      portrait(m),
      h('div', { class: 'info glass' }, h('b', {}, m.name), h('span', { class: 'sub' }, `${info?.element ? info.element + ' · ' : ''}${mb(m.size)}`)));
    if (platform.canManage) {
      const more = h('button', { class: 'icon glass menu', title: 'More', onclick: (e) => {
        e.stopPropagation();
        popMenu(more, [
          ['edit', 'Rename', async () => { const n = prompt('New name', m.name); if (n) { await platform.renameModel(m.id, n); for (const a of actors) if (a.modelId === m.id) a.modelName = n; if (active) $('#title').textContent = S.modelName; renderCast(); openLibrary(libMode); } }],
          ['storage', 'Storage', () => openStorage()],
          ['trash', 'Delete', () => deleteModelAsk(m), 'danger'],
        ]);
      } }, icon('more'));
      card.append(more);
    }
    grid.append(card);
  }
}
async function deleteModelAsk(m) {
  if (!confirm(`Delete ${m.name}? This frees ${mb(m.size)}.`)) return false;
  await platform.deleteModel(m.id);
  platform.store.set('model.' + m.id, null);
  delete libInfo[m.id]; saveLibInfo();
  for (const a of actors.filter((x) => x.modelId === m.id)) removeActor(a);
  await openLibrary(libMode);
  return true;
}
async function updateStorageSummary() {
  const total = libModels.reduce((n, m) => n + (m.size ?? 0), 0);
  const info = await platform.storageInfo();
  $('#storageSummary').textContent = `${libModels.length} character${libModels.length === 1 ? '' : 's'} · ${mb(total)} used${info.free != null ? ` · ${mb(info.free)} free` : ''}`;
}
function closeLibrary() { $('#library').hidden = true; }
$('#btnLibrary').onclick = () => openLibrary();
$('#btnCloseLibrary').onclick = closeLibrary;
$('#btnImport').onclick = () => platform.importZip();
$('#btnStore').onclick = () => openStore();
$('#btnStorage').onclick = () => openStorage();

// ---------------------------------------------------------------- storage view
async function openStorage() {
  $('#store').hidden = false;
  storeView = 'storage';
  $('#storeTitle').textContent = 'Storage';
  const body = $('#storeBody');
  const models = await platform.listModels();
  const info = await platform.storageInfo();
  const used = models.reduce((n, m) => n + (m.size ?? 0), 0);
  const cap = info.free != null ? used + info.free : null;
  body.replaceChildren(
    h('div', { class: 'store-total glass' },
      h('div', { class: 'sub' }, 'Characters on this device'),
      h('div', { class: 'big' }, mb(used)),
      cap ? h('div', { class: 'meter', style: { margin: '10px 0 6px' } }, h('div', { style: { width: `${Math.max(2, Math.min(100, used * 100 / cap))}%` } })) : null,
      h('div', { class: 'sub' }, info.free != null ? `${mb(info.free)} free for the app` : '')),
    h('p', { class: 'hint' }, 'Combat animations (attacks, skills, movement) are usually the biggest part of a character. Deleting them keeps menu poses, idles and gestures.'));
  if (!models.length) body.append(h('p', { class: 'hint' }, 'No characters stored yet.'));
  const CATS = [['fight', 'Combat animations', '#ff8a92'], ['anim', 'Other animations', '#ffd08a'], ['tex', 'Textures', '#8fe3d8'], ['mesh', 'Models', '#9bb0ff'], ['other', 'Other', '#9aa2b8']];
  for (const m of models) {
    const row = h('div', { class: 'store-row glass' },
      h('div', { class: 'top' }, portrait(m), h('div', { class: 'grow' }, h('b', {}, m.name), h('div', { class: 'sub' }, `${mb(m.size)} · ${m.files ?? '?'} files`))),
      h('p', { class: 'hint' }, 'Calculating…'));
    body.append(row);
    platform.fileSizes(m.id).then((sizes) => {
      const by = Object.fromEntries(CATS.map(([k]) => [k, { n: 0, paths: [] }]));
      for (const [p, n] of Object.entries(sizes)) {
        const k = isFightAnim(p) ? 'fight' : /\.ueanim$/i.test(p) ? 'anim' : /\.png$/i.test(p) ? 'tex' : /\.uemodel$/i.test(p) ? 'mesh' : 'other';
        by[k].n += n; by[k].paths.push(p);
      }
      const tot = Object.values(by).reduce((a, b) => a + b.n, 0) || 1;
      row.lastChild.replaceWith(
        h('div', { class: 'split' }, CATS.map(([k, , c]) => h('i', { style: { width: `${by[k].n * 100 / tot}%`, background: c } }))),
        h('div', { class: 'legend' }, CATS.filter(([k]) => by[k].n > 0).map(([k, l, c]) => h('span', { style: { '--c': c } }, `${l} ${mb(by[k].n)}`))),
        h('div', { class: 'acts' },
          by.fight.paths.length ? h('button', { class: 'btn', onclick: async (e) => {
            if (!confirm(`Delete ${by.fight.paths.length} combat animations of ${m.name}? This frees ${mb(by.fight.n)}. Menu poses and idles stay.`)) return;
            e.currentTarget.disabled = true; e.currentTarget.textContent = 'Deleting…';
            await platform.deleteFiles(m.id, by.fight.paths);
            toast(`Freed ${mb(by.fight.n)}`);
            for (const a of actors.filter((x) => x.modelId === m.id)) await openModel(m.id, m.name, { into: a }).then(() => { $('#store').hidden = false; });
            openStorage();
          } }, icon('trash'), `Combat animations (${mb(by.fight.n)})`) : h('span', { class: 'hint' }, 'No combat animations stored'),
          h('button', { class: 'btn danger', onclick: async () => { if (await deleteModelAsk(m)) openStorage(); } }, icon('trash'), 'Delete')));
    }).catch((e) => { row.lastChild.textContent = 'Could not read sizes: ' + e.message; });
  }
}

// ---------------------------------------------------------------- encore.moe downloads
let roster = null, extrasLoaded = false, storeView = 'list', storeFilter = '', storeEl = '', downloading = false;
const rosterIcon = (r, cls) => r.icon ? h('img', { src: r.icon, loading: 'lazy', alt: '', class: cls }) : h('div', { class: 'initial ' + (cls ?? '') }, r.name.charAt(0).toUpperCase());
const rosterSub = (r) => r.extra ? 'Preview · not released yet' : `${r.element}${r.weapon ? ' · ' + r.weapon : ''}`;
async function openStore() {
  $('#store').hidden = false;
  storeView = 'list';
  if (platform.needsRelay()) renderRelaySetup(); else renderStoreList();
}
function closeStore() { if (!downloading) $('#store').hidden = true; }
$('#btnStoreClose').onclick = closeStore;
$('#btnStoreBack').onclick = () => { if (downloading) return; if (storeView === 'detail') { storeView = 'list'; renderStoreList(); } else closeStore(); };
// Browser / iPhone only: encore.moe's file storage needs the download relay (see worker/README.md)
function renderRelaySetup(err) {
  storeView = 'setup';
  $('#storeTitle').textContent = 'Download setup';
  const input = h('input', { type: 'url', placeholder: 'https://wuwa-download-relay.<name>.workers.dev', value: platform.relayUrl(), autocapitalize: 'off', autocorrect: 'off', spellcheck: false });
  const msg = h('p', { class: 'hint' }, err ?? '');
  $('#storeBody').replaceChildren(
    h('p', { class: 'hint' }, 'encore.moe only lets its own website download model files, so this version of the app downloads them through a small relay. Paste the relay address once and downloads work from then on.'),
    input,
    h('button', { class: 'primary', style: { marginTop: '10px' }, onclick: async () => {
      const url = input.value.trim().replace(/\/+$/, '');
      if (!/^https:\/\/\S+$/.test(url)) { msg.textContent = 'Enter an address starting with https://'; return; }
      msg.textContent = 'Checking…';
      try {
        const r = await fetch(url + '/');
        if (!r.ok || !/relay/i.test(await r.text())) throw new Error(`HTTP ${r.status}`);
      } catch (e) { msg.textContent = 'That address did not answer like a relay (' + e.message + ').'; return; }
      platform.setRelay(url);
      renderStoreList();
    } }, 'Save'),
    msg);
}
async function renderStoreList() {
  storeView = 'list';
  const body = $('#storeBody');
  $('#storeTitle').textContent = 'Characters';
  if (!roster) {
    body.replaceChildren(h('p', { class: 'hint' }, 'Loading the character list…'));
    try { roster = await fetchRoster(); } catch (e) { body.replaceChildren(h('p', { class: 'hint' }, 'Could not reach encore.moe: ' + e.message), h('button', { class: 'btn', onclick: () => renderStoreList() }, 'Retry')); return; }
  }
  libModels = await platform.listModels();
  const have = new Set(libModels.map((m) => rosterMatch(m)?.id).filter((x) => x != null));
  const grid = h('div', { class: 'roster' });
  const fill = () => {
    const f = storeFilter.trim().toLowerCase();
    grid.replaceChildren(...roster.filter((r) => (!f || r.name.toLowerCase().includes(f)) && (!storeEl || (storeEl === 'have' ? have.has(r.id) : storeEl === 'extra' ? r.extra : r.element === storeEl))).map((r) =>
      h('button', { class: 'q' + r.quality, onclick: () => renderStoreDetail(r) },
        have.has(r.id) ? h('span', { class: 'badge', title: 'Downloaded' }, icon('check')) : null,
        rosterIcon(r), h('span', {}, r.name), h('span', { class: 'el' }, rosterSub(r)))));
  };
  const search = h('input', { type: 'search', placeholder: 'Search by name…', value: storeFilter, oninput: (e) => { storeFilter = e.target.value; fill(); } });
  const els = [...new Set(roster.map((r) => r.element).filter(Boolean))];
  const hasExtra = () => roster.some((r) => r.extra);
  const filters = h('div', { class: 'chips', style: { flexWrap: 'nowrap', overflowX: 'auto' } });
  const drawFilters = () => filters.replaceChildren(...[['', 'All'], ['have', `Downloaded (${have.size})`], ...(hasExtra() ? [['extra', 'Preview']] : []), ...els.map((e) => [e, e])].map(([v, l]) =>
    h('button', { class: 'chip small', style: { flex: 'none' }, 'aria-pressed': String(storeEl === v), onclick: () => { storeEl = v; drawFilters(); fill(); } }, l)));
  drawFilters(); fill();
  body.replaceChildren(search, filters, grid);
  // Models on encore.moe's 3D Viewer page that are not on the character list yet (big file, so after the list shows)
  if (!extrasLoaded) {
    extrasLoaded = true;
    fetchExtraRoster(roster.filter((r) => !r.extra)).then((extra) => {
      roster = [...extra, ...roster.filter((r) => !r.extra)];
      have.clear(); for (const m of libModels) { const id = rosterMatch(m)?.id; if (id != null) have.add(id); }
      if (storeView === 'list' && !$('#store').hidden && body.contains(grid)) { drawFilters(); fill(); }
    }).catch(() => { extrasLoaded = false; });
  }
}
async function renderStoreDetail(r) {
  storeView = 'detail';
  const body = $('#storeBody');
  $('#storeTitle').textContent = r.name;
  body.replaceChildren(h('p', { class: 'hint' }, 'Loading character data…'));
  let ch;
  try {
    ch = await fetchCharacter(r.id);
    if (!r.extra) await addExtraModels(ch, roster.filter((x) => !x.extra)); // outfits / forms from the 3D Viewer page
  } catch (e) { body.replaceChildren(h('p', { class: 'hint' }, 'Error: ' + e.message)); return; }
  if (storeView !== 'detail' || $('#storeTitle').textContent !== r.name) return; // the user moved on while it loaded
  if (!ch.variants.length) { body.replaceChildren(h('p', { class: 'hint' }, 'This character has no 3D model on encore.moe yet.')); return; }
  const weapons = ch.equips.filter((e) => e.kind === 'weapon');
  const props = ch.equips.filter((e) => e.kind === 'prop');
  const owned = libModels.filter((m) => rosterMatch(m)?.id === r.id);
  // same default as encore.moe's viewer: the character's signature weapon
  let variant = 0, weapon = weapons.some((w) => w.id === ch.initWeapon) ? ch.initWeapon : null;
  const draw = () => {
    const v = ch.variants[variant];
    body.replaceChildren(...[
      h('div', { class: 'detail-head' }, rosterIcon(r), h('div', {}, h('h2', {}, ch.name), h('div', { class: 'hint' }, rosterSub(r)),
        owned.length ? h('span', { class: 'tagline' }, icon('check'), `Downloaded: ${owned.map((m) => m.name).join(', ')}`) : null)),
      owned.length ? h('button', { class: 'btn wide', style: { marginBottom: '8px' }, onclick: () => { $('#store').hidden = true; openModel(owned[0].id, owned[0].name); } }, 'Open ' + owned[0].name) : null,
      h('button', { class: 'primary', onclick: () => startDownload(ch, variant, weapon, r) }, icon('download'), owned.length ? 'Download again' : 'Download'),
      h('h3', {}, 'Model'),
      chips(ch.variants.map((x, i) => [i, `${x.name}${x.kind === 'morph' ? ' (form)' : ''}`]), variant, (i) => { variant = i; draw(); }),
      h('p', { class: 'hint' }, `${v.anims.length} animations${v.parts.length ? ` · ${v.parts.length} extra part(s)` : ''} · ${props.length} animation prop(s)`),
      weapons.length ? h('h3', {}, 'Weapon') : null,
      weapons.length ? h('select', { class: 'full', onchange: (e) => { weapon = e.target.value === '' ? null : +e.target.value; } },
        h('option', { value: '' }, 'No weapon'), weapons.map((w) => h('option', { value: String(w.id), selected: w.id === weapon }, `${w.name}${w.anims.length ? ` (${w.anims.length} anim.)` : ''}`))) : null,
      v.viewer && !r.extra ? h('p', { class: 'hint' }, 'This model is from encore.moe’s 3D Viewer page, not its character list, so its name and pieces may change.') : null,
      r.extra ? h('p', { class: 'hint' }, 'This model is from encore.moe’s 3D Viewer and is not on its character list yet, so names and pieces may change when the character is released.') : null,
      h('p', { class: 'hint' }, 'A character is usually 100–300 MB. Use Wi‑Fi if you can. Once downloaded it works offline. You can delete its combat animations later in Library › Storage.'),
    ].filter(Boolean));
  };
  draw();
}
async function startDownload(ch, variant, weapon, r) {
  downloading = true;
  const body = $('#storeBody');
  const bar = h('div', { class: 'bar' }, h('div'));
  const label = h('span', {}, 'Preparing…');
  body.replaceChildren(h('h3', {}, 'Downloading ' + ch.name), h('div', { id: 'importProgress' }, bar, label), h('p', { class: 'hint' }, 'Keep the app open until it finishes.'));
  let wake = null;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  try {
    const res = await downloadCharacter(ch, variant, weapon, (pct, msg) => { bar.firstChild.style.width = pct + '%'; label.textContent = `${pct}% · ${msg}`; });
    await rememberCharacter(res.id, r);
    downloading = false;
    $('#store').hidden = true;
    toast(`${res.name} downloaded`);
    openModel(res.id, res.name);
  } catch (e) {
    downloading = false;
    body.replaceChildren(h('p', { class: 'hint' }, 'The download failed: ' + e.message), h('button', { class: 'btn', onclick: () => renderStoreDetail(r) }, 'Back'));
  } finally { wake?.release?.().catch(() => {}); }
}
platform.onImportProgress((pct, msg) => {
  const p = $('#importProgress'); p.hidden = false;
  p.querySelector('.bar div').style.width = `${pct}%`; p.querySelector('span').textContent = msg ?? `${pct}%`;
});
platform.onImportDone((r) => {
  $('#importProgress').hidden = true;
  if (r.error) { toast('Could not import: ' + r.error, 6000); return; }
  toast(`Imported: ${r.name}`);
  openLibrary();
});
platform.onFileSaved((msg) => toast(msg));

// ---------------------------------------------------------------- avatar mode
const avatar = new Avatar({ viewer });
function showAllActors() { for (const a of actors) { a.root.visible = true; setPlace(a, a.place); } updateSelRing(); }
avatar.emoteLayer = $('#emotes');
const avatarSaved = {};
async function enterAvatar() {
  if (!S.rig || avatar.active || avatarSaved.busy) { if (!S.rig) toast('Open a character first'); return; }
  avatarSaved.busy = true;
  exitPhoto();
  setCutMode(false);
  if (pose.active) pose.setActive(false);
  S.tab = null; renderTab();
  Object.assign(avatarSaved, { pos: viewer.camera.position.clone(), target: viewer.controls.target.clone(), playing: S.playing });
  for (const x of S.extras) for (const p of x.pieces) if (p.rig) p.rig.group.visible = false;
  // just the two of you: the other characters step out while interacting
  for (const a of actors) a.root.visible = a === active;
  // interact mode works in the character's own front view: face the camera side while in it
  if (active) { active.root.rotation.y = 0; active.root.updateMatrixWorld(true); }
  updateSelRing();
  try {
    status('Getting ready…');
    document.body.classList.add('avatar');
    updateInset();
    viewer.controls.enabled = false;
    await avatar.enter({ rig: S.rig, mixer: S.mixer, pkg: S.pkg, cat: S.cat });
    cur().springs.reset();
    $('#avatar').hidden = false;
    const hint = $('#avatarHint');
    hint.classList.remove('gone');
    clearTimeout(enterAvatar.t); enterAvatar.t = setTimeout(() => hint.classList.add('gone'), 5000);
  } catch (e) {
    console.error(e);
    toast('Interact mode is not available for this model: ' + e.message, 5000);
    leaveAvatar();
  } finally { status(null); avatarSaved.busy = false; }
}
async function leaveAvatar() {
  avatar.exit();
  document.body.classList.remove('avatar');
  $('#avatar').hidden = true;
  $('#emotes').replaceChildren();
  viewer.controls.enabled = true;
  showAllActors();
  if (avatarSaved.pos) viewer.tween = { t: 0, p0: viewer.camera.position.clone(), t0: viewer.controls.target.clone(), p1: avatarSaved.pos, t1: avatarSaved.target };
  updateInset();
  if (S.rig && S.animPath) { await playAnim(S.animPath); S.playing = avatarSaved.playing ?? true; updatePlayer(); }
}
$('#btnAvatar').onclick = () => enterAvatar();
$('#btnAvatarExit').onclick = () => leaveAvatar();
$('#btnAvatarFrame').onclick = () => gestureHint(avatar.toggleFraming() === 'face' ? 'Face' : 'Upper body');
viewer.canvas.addEventListener('pointerdown', (e) => { if (avatar.active) { viewer.canvas.setPointerCapture?.(e.pointerId); avatar.pointerDown(e); } });
viewer.canvas.addEventListener('pointermove', (e) => { if (avatar.active) avatar.pointerMove(e); });
viewer.canvas.addEventListener('pointerup', (e) => { if (avatar.active) avatar.pointerUp(e); });
viewer.canvas.addEventListener('pointercancel', (e) => { if (avatar.active) avatar.pointerUp(e); });
viewer.canvas.addEventListener('pointerleave', (e) => { if (avatar.active && e.pointerType === 'mouse') avatar.hover = null; });
addEventListener('resize', () => { if (avatar.active) avatar.frame(true); });

// ---------------------------------------------------------------- photo mode
const photo = { on: false, strip: 'bg', ratio: platform.store.get('photoRatio', '9:16'), timer: platform.store.get('photoTimer', 0) };
const RATIOS = [['full', 'Full'], ['9:16', '9:16'], ['4:5', '4:5'], ['1:1', '1:1'], ['4:3', '4:3'], ['3:2', '3:2'], ['16:9', '16:9']];
const ratioValue = () => (photo.ratio === 'full' ? null : (([a, b]) => a / b)(photo.ratio.split(':').map(Number)));
function layoutFrame() {
  const a = ratioValue(), W = innerWidth, H = innerHeight;
  $('#frameMask').classList.toggle('full', !a);
  const hole = $('#frameHole');
  if (!a) { hole.style.width = W + 'px'; hole.style.height = H + 'px'; return; }
  const w = W / H > a ? H * a : W, hh = W / H > a ? H : W / a;
  hole.style.width = `${w}px`; hole.style.height = `${hh}px`;
}
function drawPhotoControls() {
  $('#ratioSeg').replaceChildren(...RATIOS.map(([v, l]) => h('button', { class: photo.ratio === v ? 'on' : '', onclick: () => { photo.ratio = v; platform.store.set('photoRatio', v); layoutFrame(); drawPhotoControls(); } }, l)));
  $('#timerLabel').textContent = photo.timer ? `${photo.timer}s` : '';
  $('#btnTimer').classList.toggle('on', !!photo.timer);
  $('#stripSeg').replaceChildren(...[['bg', 'Background'], ['filter', 'Filter'], ['fx', 'Effects']].map(([v, l]) =>
    h('button', { class: photo.strip === v ? 'on' : '', onclick: () => { photo.strip = v; drawPhotoControls(); } }, l)));
  const strip = $('#bgStrip');
  if (photo.strip === 'filter') {
    strip.replaceChildren(...Object.entries(FILTERS).map(([name, f]) =>
      h('button', { class: name === fx.filter ? 'on' : '', onclick: () => { fx.filter = name; applyFx(); drawPhotoControls(); } }, h('i', { style: { background: f.sw } }), name)));
  } else if (photo.strip === 'fx') {
    // quick switches with sensible strengths; the Look tab has the fine controls
    const quick = [
      ['Glow', () => fx.bloom, (on) => { fx.bloom = on; }, 'radial-gradient(circle,#fff 0 18%,#ffe7a8 32%,#7a5a2a 75%)'],
      ['Blur', () => fx.dof, (on) => { fx.dof = on; }, 'radial-gradient(circle,#e8d7ff 0 22%,#6b6f9a 60%,#2b2f4a)'],
      ['Vignette', () => fx.vignette > 0, (on) => { fx.vignette = on ? 0.5 : 0; }, 'radial-gradient(circle,#c9d3ff 0 35%,#111 90%)'],
      ['Grain', () => fx.grain > 0, (on) => { fx.grain = on ? 0.35 : 0; }, 'repeating-conic-gradient(#777 0 10%,#999 0 20%) 0 0/6px 6px'],
      ['Prism', () => fx.aberration > 0, (on) => { fx.aberration = on ? 0.4 : 0; }, 'linear-gradient(90deg,#ff4d6d,#59ff8f 50%,#4d7bff)'],
    ];
    strip.replaceChildren(...quick.map(([name, get, put, sw]) =>
      h('button', { class: get() ? 'on' : '', onclick: () => { put(!get()); applyFx(); drawPhotoControls(); } }, h('i', { style: { background: sw } }), name)));
  } else {
    strip.replaceChildren(...BACKGROUNDS.map(({ name }) =>
      h('button', { class: name === viewer.bg ? 'on' : '', onclick: () => { pickBackground(name); drawPhotoControls(); } }, swatch(name), name)));
  }
}
function enterPhoto() {
  if (photo.on) return;
  photo.on = true;
  photo.markers = pose.markers.visible; pose.markers.visible = false;
  photo.gizmo = pose.gizmoHelper.visible; pose.gizmoHelper.visible = false;
  setCutMode(false);
  S.tab = null; renderTab();
  document.body.classList.add('photo'); document.body.classList.remove('photo-bare', 'ui-hidden');
  $('#photo').hidden = false;
  updateInset();
  layoutFrame(); drawPhotoControls();
}
function exitPhoto() {
  if (!photo.on) return;
  photo.on = false;
  pose.markers.visible = photo.markers && pose.active; pose.gizmoHelper.visible = photo.gizmo && pose.active;
  document.body.classList.remove('photo', 'photo-bare', 'ds-open');
  $('#photo').hidden = true;
  updateInset();
}
async function takePhoto() {
  if (photo.busy) return;
  photo.busy = true;
  if (photo.timer) {
    document.body.classList.add('photo-bare');
    const cd = $('#countdown'); cd.hidden = false;
    for (let n = photo.timer; n > 0; n--) { cd.textContent = n; await new Promise((r) => setTimeout(r, 1000)); }
    cd.hidden = true;
  }
  const url = viewer.screenshot({ scale: 2, aspect: ratioValue(), transparent: viewer.transparentBackground });
  const f = $('#flash'); f.hidden = false; f.style.animation = 'none'; void f.offsetWidth; f.style.animation = ''; setTimeout(() => (f.hidden = true), 380);
  if (photo.timer) document.body.classList.remove('photo-bare');
  platform.saveFile(`${(sceneName() || 'photo').replace(/[\\/:*?"<>|]/g, '_')}-${Date.now()}.png`, url, 'image/png');
  photo.busy = false;
}
$('#btnShutter').onclick = takePhoto;
$('#btnPhotoExit').onclick = exitPhoto;
$('#btnTimer').onclick = () => { photo.timer = photo.timer === 0 ? 3 : photo.timer === 3 ? 10 : 0; platform.store.set('photoTimer', photo.timer); drawPhotoControls(); };
$('#btnPhotoHide').onclick = () => { document.body.classList.add('photo-bare'); gestureHint('Tap the screen to show the controls'); };
$('#btnPhotoFace').onclick = () => { if (S.rig) gestureHint(viewer.toggleFaceFrame() === 'face' ? 'Face' : 'Full body'); };
addEventListener('resize', () => { if (photo.on) layoutFrame(); });


// ---------------------------------------------------------------- dataset templates (photo mode)
// A template is a list of shots composed in photo mode. "Generate" renders every shot for the open
// character and saves a zip of PNG images with their .txt captions (LoRA training).
const LOOK_SHOT_KEYS = ['outline', 'outlineOn', 'rim', 'soft', 'shadow', 'selfShadow', 'spec', 'sat', 'exposure', 'game'];
const ds = {
  open: false, busy: false, cancel: false,
  all: platform.store.get('datasets', null) ?? [DS.emptyTemplate('My dataset')],
  cur: platform.store.get('datasetCur', 0),
};
const dsTpl = () => ds.all[Math.min(ds.cur, ds.all.length - 1)];
function dsSave() {
  try { localStorage.setItem('wuwa.datasets', JSON.stringify(ds.all)); } catch { toast('Not enough space to keep the template on this device: export it'); }
  platform.store.set('datasetCur', ds.cur);
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const animBase = (p) => (p ?? '').split('/').pop().replace(/\.ueanim$/i, '');
function dsFrame(a) { return DS.charFrame(a.rig, a.box, facingOf(a)); }
function dsPoseState(a) {
  if (a.posePreset) return { kind: 'preset', id: a.posePreset };
  if (a === active && pose.active) {
    const bones = {};
    for (const [n, v] of Object.entries(pose.capture().bones)) bones[n] = /^Bip001$/.test(n) ? v : { q: v.q };
    return { kind: 'custom', bones, height: +(a.box.max.y - a.box.min.y).toFixed(4) };
  }
  if (a.bindPose || !a.animPath) return { kind: 'bind' };
  return { kind: 'anim', name: animBase(a.animPath), path: a.animPath, time: +a.time.toFixed(3) };
}
function dsSummary(sh) {
  const p = sh.pose;
  const pn = p.kind === 'preset' ? (POSE_PRESETS.find((x) => x.id === p.id)?.label ?? p.id) : p.kind === 'anim' ? `${p.name} @ ${p.time.toFixed(1)}s` : p.kind === 'custom' ? 'Custom pose' : 'Bind pose';
  const ex = sh.face?.id ? (PRESETS.find((x) => x.id === sh.face.id)?.label ?? sh.face.id) : 'Animated face';
  return `${pn} · ${ex} · ${sh.ratio} · ${sh.bg}`;
}
// the current view as a shot
function dsCapture() {
  const a = cur();
  const aspect = ratioValue() ?? viewer.canvas.clientWidth / viewer.canvas.clientHeight;
  const fr = dsFrame(a);
  const cam = DS.captureCamera(fr, viewer.camera, viewer.controls.target, ratioValue(), viewer.canvas.clientWidth, viewer.canvas.clientHeight);
  const p = dsPoseState(a);
  const tcam = viewer.camera.clone(); tcam.fov = cam.fov;
  const auto = DS.joinTags(p.kind === 'preset' ? DS.POSE_TAGS[p.id] : '', a.face.id ? DS.EXPRESSION_TAGS[a.face.id] : '',
    DS.framingTags(a.rig, tcam, aspect).join(', '), DS.angleTags(fr, cam).join(', '), DS.backgroundTags(viewer.bg));
  const th = DS.shotSize(aspect, 0.03);
  const thumb = viewer.renderShot({ width: th.w, height: th.h, fov: cam.fov, supersample: 2, type: 'image/jpeg', quality: 0.7 });
  return {
    id: Math.random().toString(36).slice(2, 9), thumb, tags: auto,
    pose: p, cam, ratio: photo.ratio, aspect: +aspect.toFixed(4),
    face: { id: a.face.id, intensity: a.face.intensity },
    lights: clone(viewer.lights), look: Object.fromEntries(LOOK_SHOT_KEYS.map((k) => [k, look[k]])), fx: clone(fx),
    bg: viewer.bg, env: viewer.envMatch, floor: viewer.floorMode, floorColor: viewer.floorColor,
  };
}
// Puts the scene in a shot's state for character `a` (pose, face, lights, look, background). Returns a
// warning when something could not be reproduced exactly.
async function dsApply(sh, a = cur()) {
  let warn = null;
  viewer.setLights(clone(sh.lights));
  for (const k of LOOK_SHOT_KEYS) if (k in (sh.look ?? {})) look[k] = sh.look[k];
  applyLook();
  Object.assign(fx, sh.fx ?? {}); applyFx();
  if (findBackground(sh.bg).name === sh.bg) viewer.setBackground(sh.bg); else warn = `Background "${sh.bg}" is not on this device`;
  viewer.setEnvMatch(sh.env ?? 0); viewer.setFloor(sh.floor ?? viewer.floorMode, sh.floorColor);
  a.face.set(sh.face?.id ?? null); if (sh.face?.intensity) a.face.intensity = sh.face.intensity;
  const p = sh.pose;
  if (p.kind === 'preset') {
    const pr = POSE_PRESETS.find((x) => x.id === p.id);
    pose.setActive(true); a.playing = false; a.bindPose = false;
    applyPosePreset(a.rig, pr); a.posePreset = pr.id;
    for (const x of a.extras) if (x.kind === 'prop' && x.visible) { x.visible = false; for (const q of x.pieces) if (q.rig) q.rig.group.visible = false; }
  } else if (p.kind === 'anim') {
    pose.setActive(false); a.posePreset = null; a.bindPose = false;
    const list = a.cat.charAnims;
    const path = list.includes(p.path) ? p.path : list.find((x) => animBase(x).toLowerCase() === p.name.toLowerCase());
    if (!path) { warn = `No animation "${p.name}" for this character`; }
    else {
      if (a.animPath !== path) await playAnim(path, a);
      a.playing = false; setTime(Math.min(p.time, a.duration), a);
    }
  } else if (p.kind === 'custom') {
    pose.setActive(true); a.playing = false; a.bindPose = false; a.posePreset = null;
    a.rig.resetToBind();
    const k = (a.box.max.y - a.box.min.y) / (p.height || 1);
    const bones = clone(p.bones);
    for (const v of Object.values(bones)) if (v.p) v.p = v.p.map((x) => x * k);
    pose.apply({ bones });
  } else { pose.setActive(false); a.posePreset = null; a.rig.resetToBind(); a.bindPose = true; a.playing = false; }
  pose.markers.visible = false; pose.gizmoHelper.visible = false;
  a.springs.reset();
  a.root.updateMatrixWorld(true);
  updatePlayer();
  return warn;
}
function dsPlaceCamera(sh, a = cur()) {
  const c = DS.placeCamera(dsFrame(a), sh.cam);
  viewer.tween = null; viewer.stopMotion();
  viewer.controls.target.copy(c.target); viewer.camera.position.copy(c.pos);
  viewer.controls.update();
}
const frames = (n) => new Promise((r) => { const f = () => (n-- <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// what the user had before a preview or a run, to put back afterwards
function dsSnapshot() {
  const a = cur();
  return { lights: clone(viewer.lights), look: { ...look }, fx: { ...fx }, bg: viewer.bg, env: viewer.envMatch, floor: viewer.floorMode, floorColor: viewer.floorColor,
    camPos: viewer.camera.position.clone(), camTarget: viewer.controls.target.clone(),
    face: a.face.id, intensity: a.face.intensity, blink: a.face.autoBlink, pose: dsPoseState(a), playing: a.playing };
}
async function dsRestore(sv) {
  const a = cur();
  await dsApply({ pose: sv.pose, lights: sv.lights, look: sv.look, fx: sv.fx, bg: sv.bg, env: sv.env, floor: sv.floor, floorColor: sv.floorColor, face: { id: sv.face, intensity: sv.intensity } }, a);
  Object.assign(look, sv.look); applyLook(); Object.assign(fx, sv.fx); applyFx(); saveLights();
  a.face.autoBlink = sv.blink;
  if (sv.pose.kind === 'anim') a.playing = sv.playing;
  pose.markers.visible = false;
  viewer.tween = null; viewer.controls.target.copy(sv.camTarget); viewer.camera.position.copy(sv.camPos); viewer.controls.update();
  updatePlayer();
}
async function dsGenerate() {
  const tpl = dsTpl();
  if (!S.rig || ds.busy) return;
  if (!tpl.shots.length) { toast('Add some shots first'); return; }
  const a = cur();
  ds.busy = true; ds.cancel = false; drawDataset();
  const sv = dsSnapshot();
  a.face.autoBlink = false;
  const files = [], warns = [];
  const base = ((tpl.trigger || S.modelName || 'dataset').replace(/[^\w.-]+/g, '_'));
  try {
    for (const [i, sh] of tpl.shots.entries()) {
      if (ds.cancel) break;
      ds.progress = `Shot ${i + 1} of ${tpl.shots.length}…`; drawDatasetProgress();
      const w = await dsApply(sh, a); if (w) warns.push(`#${i + 1}: ${w}`);
      await wait(1300);                 // hair and clothes settle, the expression eases in
      dsPlaceCamera(sh, a); await frames(3); // lights that follow the camera and game shading catch up
      const { w: W, h: H } = DS.shotSize(sh.aspect, tpl.mp || 1);
      const url = viewer.renderShot({ width: W, height: H, fov: sh.cam.fov });
      const n = `${base}_${String(i + 1).padStart(2, '0')}`;
      files.push([`${n}.png`, DS.dataUrlBytes(url)]);
      files.push([`${n}.txt`, new TextEncoder().encode(DS.joinTags(tpl.trigger, tpl.base, sh.tags))]);
    }
  } finally {
    await dsRestore(sv);
    ds.busy = false;
  }
  if (files.length) {
    ds.progress = 'Packing the zip…'; drawDatasetProgress();
    const zip = await DS.zipFiles(files);
    const name = `${base}_dataset.zip`;
    if (platform.isAndroid) {
      let bin = ''; for (let i = 0; i < zip.length; i += 0x8000) bin += String.fromCharCode(...zip.subarray(i, i + 0x8000));
      platform.saveFile(name, 'data:application/zip;base64,' + btoa(bin), 'application/zip');
    } else platform.saveFile(name, zip, 'application/zip');
  }
  ds.progress = ds.cancel ? 'Stopped.' : `Done: ${files.length / 2} images.` + (warns.length ? ` ${warns.length} warning(s): ${warns.join('; ')}` : '');
  drawDataset();
}
function drawDatasetProgress() { const el = $('#dsPanel .ds-progress'); if (el) el.textContent = ds.progress ?? ''; }
function dsRename(t) { const n = prompt('Template name', t.name); if (n) { t.name = n.trim() || t.name; dsSave(); drawDataset(); } }
async function dsImport() {
  const f = await platform.pickFile('.json,application/json'); if (!f) return;
  try {
    const t = JSON.parse(await f.text());
    if (t.format !== 'wuwa-viewer-dataset' || !Array.isArray(t.shots)) throw new Error('not a dataset template');
    ds.all.push(t); ds.cur = ds.all.length - 1; dsSave(); drawDataset(); toast(`Imported "${t.name}" (${t.shots.length} shots)`);
  } catch (e) { toast('Could not read that file: ' + e.message); }
}
function drawDataset() {
  const panel = $('#dsPanel');
  panel.hidden = !ds.open; document.body.classList.toggle('ds-open', ds.open);
  if (!ds.open) return;
  const t = dsTpl();
  const field = (label, value, set, ph = '') => h('label', { class: 'ds-field' }, label, h('input', { type: 'text', value, placeholder: ph, oninput: (e) => { set(e.target.value); dsSave(); } }));
  const moreBtn = h('button', { class: 'icon ghost', title: 'Template', onclick: () => popMenu(moreBtn, [
    ['plus', 'New template', () => { ds.all.push(DS.emptyTemplate(`Dataset ${ds.all.length + 1}`)); ds.cur = ds.all.length - 1; dsSave(); drawDataset(); }],
    ['edit', 'Rename', () => dsRename(t)],
    ['download', 'Export (.json)', () => platform.saveFile(`${t.name.replace(/[\\/:*?"<>|]/g, '_')}.json`, JSON.stringify(t), 'application/json')],
    ['image', 'Import…', dsImport],
    ['trash', 'Delete template', () => { if (!confirm(`Delete "${t.name}"?`)) return; ds.all.splice(ds.cur, 1); if (!ds.all.length) ds.all.push(DS.emptyTemplate('My dataset')); ds.cur = 0; dsSave(); drawDataset(); }, 'danger'],
  ]) }, icon('more'));
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= t.shots.length) return; [t.shots[i], t.shots[j]] = [t.shots[j], t.shots[i]]; dsSave(); drawDataset(); };
  const busy = ds.busy;
  panel.replaceChildren(
    h('div', { class: 'ds-row' }, h('h3', {}, 'Dataset'), moreBtn, h('button', { class: 'icon ghost', title: 'Close', onclick: () => { ds.open = false; drawDataset(); } }, icon('close'))),
    ds.all.length > 1 ? dropdown(ds.all.map((x, i) => ({ value: i, label: `${x.name} (${x.shots.length})` })), ds.cur, (i) => { ds.cur = i; dsSave(); drawDataset(); }) : h('div', { class: 'hint' }, `${t.name} · ${t.shots.length} shot(s)`),
    field('Trigger word (first tag of every caption)', t.trigger, (v) => { t.trigger = v.trim(); }, 'e.g. azcartethyia'),
    field('Tags for every image', t.base, (v) => { t.base = v; }, 'e.g. 3d, solo'),
    h('div', { class: 'ds-row' }, h('span', { class: 'hint', style: { flex: '1' } }, 'Image size'),
      chips([[1, '1 MP'], [1.5, '1.5 MP'], [2, '2 MP']], t.mp || 1, (v) => { t.mp = v; dsSave(); drawDataset(); })),
    h('button', { class: 'primary', disabled: busy || !S.rig, onclick: () => { t.shots.push(dsCapture()); dsSave(); drawDataset(); } }, icon('plus'), 'Add this shot'),
    h('p', { class: 'hint' }, 'Compose a photo (pose or animation frame, camera, frame ratio, expression, lights, background) and add it. Tap a thumbnail to go back to that shot.'),
    h('div', { class: 'ds-list' }, t.shots.map((sh, i) => h('div', { class: 'ds-shot' },
      h('img', { src: sh.thumb, title: 'Go to this shot', onclick: async () => { if (busy || !S.rig) return; const w = await dsApply(sh); photo.ratio = sh.ratio; layoutFrame(); drawPhotoControls(); await frames(2); dsPlaceCamera(sh); if (w) toast(w); } }),
      h('div', { class: 'ds-meta' },
        h('div', { class: 'ds-sum', title: dsSummary(sh) }, `#${i + 1} · ${dsSummary(sh)}`),
        h('textarea', { rows: 2, oninput: (e) => { sh.tags = e.target.value; dsSave(); } }, sh.tags),
        h('div', { class: 'ds-btns' },
          h('button', { class: 'chip small', disabled: busy, title: 'Replace with the current view', onclick: () => { const n = dsCapture(); n.tags = sh.tags; t.shots[i] = n; dsSave(); drawDataset(); } }, 'Update'),
          h('button', { class: 'chip small', disabled: busy || i === 0, onclick: () => move(i, -1) }, '↑'),
          h('button', { class: 'chip small', disabled: busy || i === t.shots.length - 1, onclick: () => move(i, 1) }, '↓'),
          h('button', { class: 'chip small', disabled: busy, onclick: () => { t.shots.splice(i + 1, 0, { ...clone(sh), id: Math.random().toString(36).slice(2, 9) }); dsSave(); drawDataset(); } }, '⧉'),
          h('button', { class: 'chip small danger', disabled: busy, onclick: () => { t.shots.splice(i, 1); dsSave(); drawDataset(); } }, '✕')))))),
    busy ? h('button', { class: 'btn wide', onclick: () => { ds.cancel = true; } }, 'Stop')
      : h('button', { class: 'primary', disabled: !S.rig || !t.shots.length, onclick: dsGenerate }, icon('download'), `Generate ${t.shots.length} image${t.shots.length === 1 ? '' : 's'}${S.modelName ? ' for ' + S.modelName : ''}`),
    h('div', { class: 'ds-progress' }, ds.progress ?? ''));
}
$('#btnDataset').onclick = () => { ds.open = !ds.open; drawDataset(); };

// start
if (!platform.canDownload) $('#btnStore').hidden = true;
if (platform.isIOS && !platform.isStandalone) {
  $('.lib-actions').after(h('p', { class: 'hint install' }, '📲 To install: tap ', h('b', {}, 'Share'), ' (the square with the arrow), then ', h('b', {}, 'Add to Home Screen'), '. Always open the app from that icon so your models are kept.'));
}
(async () => {
  const list = await platform.listModels();
  // the scene of last time (every character where it stood), else the last character opened
  const scene = (platform.store.get('scene', null)?.cast ?? []).filter((c) => list.some((x) => x.id === c.id)).slice(0, MAX_ACTORS);
  if (scene.length > 1) {
    restoring = true;
    const want = platform.store.get('scene', null)?.active ?? 0;
    const loaded = [];
    for (const [i, c] of scene.entries()) loaded.push(await openModel(c.id, c.name, { add: true, place: c.place, makeActive: i === 0 }));
    restoring = false;
    const pick = loaded[want] ?? loaded.find(Boolean);
    if (pick) setActive(pick, { quiet: true });
    frameScene();
    saveScene();
    return;
  }
  const last = platform.store.get('lastModel', null);
  const m = list.find((x) => x.id === last) ?? (list.length === 1 ? list[0] : null);
  if (m) openModel(m.id, m.name); else openLibrary();
})();
document.addEventListener('visibilitychange', () => { if (S.modelId) platform.store.set('lastModel', S.modelId); });
initMusic();
window.__dbg = { ds, dsCapture, dsApply, dsGenerate, dsPlaceCamera, S, actors, setActive, openModel, removeActor, arrangeRow, viewer, viewInAR, captureForAR, fx, applyFx, pose, springs, avatar, enterAvatar, leaveAvatar, THREE, playAnim, renderTab, setCutMode, enterPhoto, exitPhoto, openStorage, openLibrary };
$('#btnSheetClose').onclick = () => { S.tab = null; renderTab(); };
// keyboard (desktop): Space play / pause, 1–7 panels, Esc close, H hide interface, F reset camera, P photo mode
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat && e.key !== ' ') return;
  if (e.target.closest?.('input:not([type=range]):not([type=checkbox]), select, textarea, [contenteditable]')) return;
  if (e.key === 'Escape') { if (window.__wuwaBack()) e.preventDefault(); return; }
  if (!$('#library').hidden || !$('#store').hidden || avatar.active) return;
  const k = e.key.toLowerCase();
  if (e.key === ' ') { if (!$('#player').hidden && !photo.on) { e.preventDefault(); document.activeElement?.blur?.(); $('#btnPlay').click(); } return; }
  if (/^[1-7]$/.test(k) && !photo.on) { document.querySelectorAll('#tabs button')[+k - 1]?.click(); return; }
  if (k === 'h' && !photo.on) $('#btnHideUi').click();
  else if (k === 'f') $('#btnResetView').click();
  else if (k === 'p' && !photo.on) enterPhoto();
});
// Android back button: close the open layer first
window.__wuwaBack = () => {
  if (popover.close) { popover.close(); return true; }
  if (!$('#store').hidden) { $('#btnStoreBack').click(); return true; }
  if (!$('#library').hidden && S.rig) { closeLibrary(); return true; }
  if (avatar.active) { leaveAvatar(); return true; }
  if (photo.on) { if (document.body.classList.contains('photo-bare')) document.body.classList.remove('photo-bare'); else exitPhoto(); return true; }
  if (S.cutMode) { setCutMode(false); renderTab(); return true; }
  if (S.tab) { S.tab = null; renderTab(); return true; }
  if (document.body.classList.contains('ui-hidden')) { $('#btnHideUi').click(); return true; }
  return false;
};

// iPhone home-screen app: size the layout to the real screen
if (platform.isIOS && platform.isStandalone) {
  const fit = () => {
    const land = matchMedia('(orientation: landscape)').matches;
    const H = land ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    document.documentElement.classList.add('ios-full');
    document.documentElement.style.setProperty('--app-h', H + 'px');
    viewer.resize();
  };
  fit();
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', () => setTimeout(fit, 300));
}
// iPhone: no page zoom from pinch (the canvas handles its own gestures)
if (platform.isIOS) {
  for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
}
// offline app shell for the browser / iPhone version
if (!platform.isAndroid && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller; // first install is silent
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'activated' && hadController) toast('New version installed: it will be used next time you open the app', 5000); });
    });
  }).catch((e) => console.warn('Service worker', e));
}
