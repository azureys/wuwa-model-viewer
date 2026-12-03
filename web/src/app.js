// Main application: model library, viewer state and all the panels.
import * as THREE from 'three';
import { Viewer, LIGHT_PRESETS, LIGHT_TYPES, newLight } from './viewer.js';
import { Rig, textureSettings, clearTextureCache, computeIslands, setIslandHidden, setAllIslandsHidden } from './character.js';
import { loadAnim, buildClip, sampleCurve, describeAnims, ribbonFor, ribbonTrackFilter, removeTracksFor, isFightAnim } from './animation.js';
import { toonGlobals } from './toon.js';
import { PoseTool, SpringBones, BODY_PARTS, FINGER_PARTS } from './pose.js';
import * as platform from './platform.js';
import { initMusic } from './music.js';
import { fetchRoster, fetchExtraRoster, isExtraId, extraBase, fetchCharacter, addExtraModels, downloadCharacter, downloadWeapon } from './encore.js';
import { icon, hydrateIcons } from './icons.js';
import { BACKGROUNDS, DEFAULT_BACKGROUND, backgroundThumb } from './backgrounds.js';
import { Avatar } from './avatar.js';
import { FaceExpression, PRESETS } from './expressions.js';
import { FX_DEFAULTS, FILTERS } from './postfx.js';
import { exportGLB, exportUSDZ, quickLookSupported, openQuickLook } from './ar.js';
import { $, h, toast, status, slider, toggle, chips, popMenu, popover, dropdown } from './ui.js';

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
const S = {
  modelId: null, modelName: '', pkg: null, cat: null,
  rig: null, mixer: null, extras: [],   // weapons / props: { kind, entry, pieces: [{ path, name, bone, rig, mixer }], visible, loaded }
  weapon: null, usesWeapon: false,      // the weapon picked in the top bar; whether the current animation holds one
  animPath: null, clip: null, ribbonPath: null, time: 0, duration: 0, playing: true, loop: true, speed: 1,
  inPlace: false, animFace: true, autoRibbon: true, mode: 'menu', animFilter: '',
  face: new FaceExpression(), faceMorphs: [], curves: [],
  tab: null, cutMode: false, bindPose: false,
};
const pose = new PoseTool(viewer, (why) => { if (why === 'select' && S.tab === 'pose') renderTab(); });
const springs = new SpringBones();
const SPRING_DEFAULTS = { enabled: springs.enabled, stiffness: springs.stiffness, gravity: springs.gravity, damping: springs.damping };
viewer.headPosition = () => S.rig?.findBone('Bip001Head')?.getWorldPosition(new THREE.Vector3()) ?? null;

// lights / background / look restored from the last session
viewer.setLights(platform.store.get('lights', null)?.map((l) => newLight(l.type, l)) ?? LIGHT_PRESETS['Studio']());
{ // older versions stored an object here; anything unknown falls back to the default
  const saved = platform.store.get('bg', DEFAULT_BACKGROUND);
  viewer.setBackground(typeof saved === 'string' ? saved : DEFAULT_BACKGROUND);
}
function pickBackground(name) { viewer.setBackground(name); platform.store.set('bg', viewer.bg); }
viewer.setFloor(platform.store.get('floor', 'shadow'));
const LOOK_DEFAULTS = { outline: 1, outlineOn: true, rim: 0.6, soft: 1, selfShadow: false, spec: 1, sat: 1, exposure: 1, renderScale: Math.min(devicePixelRatio, platform.isMobile ? 1.75 : 2), texSize: platform.isMobile ? 1024 : 2048, solid: false };
const look = Object.assign({ ...LOOK_DEFAULTS }, platform.store.get('look', {}));
function applyLook() {
  toonGlobals.uOutlineScale.value = look.outline; toonGlobals.uOutlineOn.value = look.outlineOn ? 1 : 0;
  toonGlobals.uRimStrength.value = look.rim; toonGlobals.uShadowSoft.value = look.soft;
  toonGlobals.uSelfShadow.value = look.selfShadow ? 1 : 0; toonGlobals.uSpecStrength.value = look.spec;
  toonGlobals.uSaturation.value = look.sat; toonGlobals.uExposure.value = look.exposure;
  textureSettings.maxSize = look.texSize;
  textureSettings.jsDecode = platform.isSafari;
  document.body.classList.toggle('solid', !!look.solid);
  platform.store.set('look', look);
}
applyLook();
viewer.setRenderScale(look.renderScale);
// photo effects (bloom, depth of field, filters…), all off by default
const fx = Object.assign({ ...FX_DEFAULTS }, platform.store.get('fx', {}));
if (!FILTERS[fx.filter]) fx.filter = 'None';
function applyFx() { viewer.fx.set(fx); platform.store.set('fx', fx); }
applyFx();
const saveLights = () => platform.store.set('lights', viewer.lights);

// ---------------------------------------------------------------- loading a model
async function openModel(id, name) {
  closeLibrary();
  disposeModel();
  S.modelId = id; S.modelName = name;
  platform.store.set('lastModel', id);
  $('#title').textContent = name;
  setAvatar($('#titleAvatar'), id, name);
  try {
    status('Reading package…');
    const pkg = await platform.openPackage(id);
    S.pkg = pkg; S.cat = pkg.catalog();
    if (!S.cat.main) throw new Error('The package contains no character (.uemodel)');
    const rig = new Rig(name);
    S.rig = rig;
    viewer.world.add(rig.group);
    // Read every piece, its textures and the first animation all at once; then assemble in order.
    const first = defaultAnim();
    if (first) {
      loadAnim(pkg, first).catch(() => {});
      const rib = ribbonFor(first, S.cat.charAnims);
      if (rib) loadAnim(pkg, rib).catch(() => {});
    }
    const pieces = [S.cat.main, ...S.cat.parts].map((p) => Rig.prepare(pkg, p.path));
    await rig.addModel(pkg, S.cat.main.path, { onStatus: status, label: 'Character', prepared: pieces[0] });
    for (const [i, p] of S.cat.parts.entries()) await rig.addModel(pkg, p.path, { onStatus: status, label: p.name, prepared: pieces[i + 1] });
    S.mixer = new THREE.AnimationMixer(rig.space);
    S.faceMorphs = rig.morphMeta.filter((m) => /(Face|Eye)$/i.test(m.group)).map((m) => m.name);
    pose.setRig(rig); springs.setRig(rig);
    // props sharing the body skeleton are skinned to it; others get their own rig
    for (const p of S.cat.props) S.extras.push({ kind: 'prop', entry: p, pieces: [{ path: p.path, name: p.name, bone: 'Root' }], visible: false, loaded: false });
    for (const w of S.cat.weapons) S.extras.push({ kind: 'weapon', entry: w, pieces: w.pieces.map((p, i) => ({ ...p, bone: weaponBone(w, i) })), visible: false, loaded: false });
    setupWeaponPicker();
    rig.group.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const s of rig.models[0].meshes) { s.geometry.computeBoundingBox(); }
    box.setFromObject(rig.group, true);
    viewer.frameObject(box);
    viewer.setFloorHeight(box.min.y + 0.002);
    restoreModelPrefs();
    // default animation: an idle from the menu set
    if (first) await playAnim(first);
    status(null);
    toast(`${name} loaded`);
    renderTab();
  } catch (e) {
    console.error(e);
    status(null);
    toast('Error: ' + e.message, 6000);
  }
}

function disposeModel() {
  if (avatar.active) { avatar.exit(); document.body.classList.remove('avatar'); $('#avatar').hidden = true; viewer.controls.enabled = true; }
  S.mixer?.stopAllAction();
  for (const x of S.extras) for (const p of x.pieces) { p.mixer?.stopAllAction(); p.rig?.dispose(); }
  S.rig?.dispose();
  S.rig = null; S.mixer = null; S.extras = []; S.weapon = null; S.animPath = null; S.clip = null; S.curves = [];
  S.face.set(null); S.faceMorphs = []; pose.setRig(null); pose.setActive(false); springs.setRig(null);
  clearTextureCache();
  $('#player').hidden = true;
  $('#weaponPill').hidden = true;
}

function defaultAnim() {
  const all = S.cat.charAnims;
  // never a cloth-only clip (RibbonAnim): it leaves the body in its T-pose with only hair and cloth moving
  const body = all.filter((p) => !/RibbonAnim/i.test(p));
  const pick = (re) => body.find((p) => re.test(p));
  return pick(/\/CommonAnim\/Stand1\.ueanim$/i) ?? pick(/UiAnim\/Team_Stand1\.ueanim$/i) ?? pick(/\/Stand\d+\.ueanim$/i) ?? pick(/Stand/i) ?? body.find((p) => !/PoseDriver|PoseAsset/i.test(p)) ?? null;
}

// ---------------------------------------------------------------- animation
async function playAnim(path) {
  if (!S.rig) return;
  try {
    status('Loading animation…');
    S.bindPose = false;
    const anim = await loadAnim(S.pkg, path);
    S.mixer.stopAllAction();
    S.mixer.uncacheRoot(S.rig.space);
    const clip = buildClip(S.rig, anim, { inPlace: S.inPlace });
    S.curves = clip.userData.curves;
    S.clip = clip; S.animPath = path; S.duration = clip.duration;
    S.ribbonPath = null;
    if (S.autoRibbon && !/RibbonAnim/i.test(path)) {
      const rib = ribbonFor(path, S.cat.charAnims);
      if (rib) {
        const ranim = await loadAnim(S.pkg, rib);
        const rclip = buildClip(S.rig, ranim, { name: 'ribbon', filter: ribbonTrackFilter });
        removeTracksFor(clip, rclip);
        S.mixer.clipAction(rclip).play();
        S.curves = S.curves.concat(rclip.userData.curves);
        S.ribbonPath = rib;
      }
    }
    S.mixer.clipAction(clip).play();
    S.usesWeapon = holdsWeapon(path);
    S.time = 0;
    springs.reset();
    await syncExtras();
    S.playing = true;
    pose.setActive(false);
    $('#player').hidden = false;
    updatePlayer();
    status(null);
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
async function syncExtras() {
  const base = S.animPath?.split('/').pop().toLowerCase();
  for (const x of S.extras) {
    const match = base ? x.entry.anims.find((a) => a.split('/').pop().toLowerCase() === base) : null;
    const want = x.kind === 'weapon' ? x === S.weapon && (S.usesWeapon || !!match) : !!match;
    if (want && !x.loaded) await loadExtra(x);
    x.visible = want;
    const anim = match && want ? await loadAnim(S.pkg, match) : null;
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

async function loadExtra(x) {
  status(`Loading ${x.entry.name}…`);
  for (const p of x.pieces) {
    const rig = new Rig(p.name);
    // attached rigs live in the parent bone's space: no unit conversion
    rig.space.rotation.set(0, 0, 0); rig.space.scale.setScalar(1);
    await rig.addModel(S.pkg, p.path, { label: p.name });
    p.rig = rig;
    p.mixer = new THREE.AnimationMixer(rig.space);
    const parent = S.rig.findBone(p.bone) ?? S.rig.findBone('WeaponProp01') ?? S.rig.bones[0];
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
function setupWeaponPicker() {
  const local = S.extras.filter((x) => x.kind === 'weapon');
  const saved = platform.store.get(prefsKey(), null)?.weapon;
  S.weapon = saved === null ? null : local.find((w) => w.entry.name === saved) ?? local[0] ?? null;
  fillWeaponPicker();
  refreshWeaponList(S.modelId);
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
  const modelId = S.modelId;
  const prev = S.weapon;
  try {
    status(`Downloading ${w.name}…`);
    await downloadWeapon(modelId, w, (pct) => status(`Downloading ${w.name}… ${pct}%`));
    if (S.modelId !== modelId) return null;
    const pkg = await platform.openPackage(modelId);
    S.pkg = pkg; S.cat = pkg.catalog();
    const entry = S.cat.weapons.find((x) => x.name === weaponFolder(w.model));
    if (!entry) throw new Error('the weapon files are missing');
    const x = { kind: 'weapon', entry, pieces: entry.pieces.map((p, i) => ({ ...p, bone: weaponBone(entry, i) })), visible: false, loaded: false };
    S.extras.push(x);
    toast(`${w.name} downloaded`);
    return x;
  } catch (e) {
    toast('Could not download the weapon: ' + e.message, 5000);
    S.weapon = prev;
    return null;
  } finally { status(null); }
}
$('#weaponSelect').onchange = async (e) => {
  const c = weaponChoices[+e.target.value];
  S.weapon = c?.extra ?? (c?.remote ? await addWeaponExtra(c.remote) : null) ?? (c?.remote ? S.weapon : null);
  fillWeaponPicker();
  saveModelPrefs();
  await syncExtras();
  setTime(S.time);
};

function setTime(t) {
  S.time = t;
  S.mixer?.setTime(t);
  for (const x of S.extras) if (x.visible) for (const p of x.pieces) p.mixer?.setTime(t);
}

function applyMorphs(dt) {
  if (!S.rig) return;
  // a preset expression owns every face/eye morph; body correctives (Mor_ curves) still follow the animation
  const preset = S.face.update(dt, S.faceMorphs);
  const fromCurves = new Map();
  if (S.animFace && !S.bindPose && S.curves.length) {
    const t = S.duration ? S.time % (S.duration + 1e-6) : 0;
    for (const c of S.curves) fromCurves.set(c.morph, sampleCurve(c, t));
  }
  for (const m of S.rig.morphMeta) {
    S.rig.setMorph(m.name, preset?.get(m.name) ?? fromCurves.get(m.name) ?? 0);
  }
}

viewer.onBeforeRender.push((dt) => {
  if (!S.rig) return;
  if (avatar.active) { avatar.update(dt); springs.update(dt); return; }
  if (!pose.active && !S.bindPose && S.clip) {
    if (S.playing) {
      let t = S.time + dt * S.speed;
      if (t > S.duration) {
        if (S.loop) { t = t % Math.max(S.duration, 1e-3); springs.reset(); }
        else { t = S.duration; S.playing = false; }
      }
      setTime(t);
      updatePlayer();
    }
  }
  applyMorphs(dt);
  S.rig.group.updateMatrixWorld(true);
  springs.update(dt);
  pose.updateMarkers();
});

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
    cutHistory.push({ section: it.section, island });
    saveModelPrefs();
    toast(`Piece hidden (${it.section.label}). Tap “Undo” to bring it back.`);
    if (S.tab === 'parts') renderTab();
    return;
  }
}

// ---------------------------------------------------------------- per-model preferences
function prefsKey() { return 'model.' + S.modelId; }
function saveModelPrefs() {
  if (!S.rig) return;
  const sections = {};
  for (const { model, section } of S.rig.allSections()) {
    sections[model.file + '|' + section.name] = { v: section.visible, h: [...section.hidden] };
  }
  platform.store.set(prefsKey(), { sections, models: S.rig.models.map((m) => m.visible), weapon: S.weapon ? S.weapon.entry.name : null });
}
function restoreModelPrefs() {
  const p = platform.store.get(prefsKey(), null); if (!p) return;
  for (const { model, section } of S.rig.allSections()) {
    const s = p.sections?.[model.file + '|' + section.name]; if (!s) continue;
    S.rig.setSectionVisible(model, section, s.v);
    for (const i of s.h ?? []) setIslandHidden(section, i, true);
  }
  p.models?.forEach((v, i) => S.rig.models[i] && S.rig.setModelVisible(S.rig.models[i], v));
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
  if (!r) return;
  const row = r.closest('.row') ?? r.parentElement;
  row.classList.add('live-row');
  document.body.classList.add('live');
  const stop = () => { document.body.classList.remove('live'); row.classList.remove('live-row'); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); };
  addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
});

// ---------------------------------------------------------------- tabs
const tabs = {
  anim: renderAnimTab, pose: renderPoseTab, parts: renderPartsTab,
  face: renderFaceTab, lights: renderLightsTab, scene: renderSceneTab, look: renderLookTab,
};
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
  const scroll = body.scrollTop;
  body.replaceChildren();
  if (!S.rig && !['lights', 'scene', 'look'].includes(S.tab)) {
    body.append(h('p', { class: 'hint' }, 'Open a model from the library (☰) to start.'));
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
  springs.reset();
  S.rig.group.updateMatrixWorld(true);
  updatePlayer();
  toast('Pose reset');
}
const resetBtn = (label, onclick) => h('button', { class: 'btn reset-btn', onclick }, icon('reset'), label);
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
  body.append(toggle('Hair, skirt and ribbons follow the motion', springs.enabled, (v) => { springs.enabled = v; springs.reset(); }));
  body.append(slider('Stiffness', { min: 0.02, max: 0.6, value: springs.stiffness, onInput: (v) => (springs.stiffness = v) }));
  body.append(slider('Gravity', { min: 0, max: 1.5, value: springs.gravity, onInput: (v) => (springs.gravity = v) }));
  body.append(slider('Damping', { min: 0.02, max: 0.6, value: springs.damping, onInput: (v) => (springs.damping = v) }));
  body.append(resetBtn('Reset physics', () => { Object.assign(springs, SPRING_DEFAULTS); springs.reset(); renderTab(); }));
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
  body.append(h('div', { class: 'grid3' },
    h('button', { class: 'btn' + (S.cutMode ? ' on' : ''), onclick: () => { setCutMode(!S.cutMode); renderTab(); } }, S.cutMode ? '✂ On' : '✂ Scissors'),
    h('button', { class: 'btn', onclick: () => { const c = cutHistory.pop(); if (c) { setIslandHidden(c.section, c.island, false); saveModelPrefs(); renderTab(); } } }, '↶ Undo'),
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
function savePrefsFace() { platform.store.set('face', { intensity: S.face.intensity, blink: S.face.autoBlink }); }
{ const f = platform.store.get('face', null); if (f) { S.face.intensity = f.intensity ?? 1; S.face.autoBlink = f.blink ?? true; } }

// ---- Lights
function renderLightsTab(body) {
  body.append(resetBtn('Reset lights', () => { viewer.setLights(LIGHT_PRESETS['Studio']()); viewer.markers.visible = false; S.openLight = null; saveLights(); renderTab(); toast('Lights reset'); }));
  body.append(h('div', { class: 'chips', style: { flexWrap: 'nowrap', overflowX: 'auto' } }, Object.keys(LIGHT_PRESETS).map((n) => h('button', { class: 'chip', style: { flex: 'none' }, onclick: () => { viewer.setLights(LIGHT_PRESETS[n]()); S.openLight = null; saveLights(); renderTab(); } }, n))));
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
  platform.saveFile(`${(S.modelName || 'screenshot').replace(/[\\/:*?"<>|]/g, '_')}-${Date.now()}.png`, url, 'image/png');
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
async function viewInAR() {
  if (!S.rig) { toast('Open a character first'); return; }
  if (arBusy) return;
  closeArCard();
  const mode = platform.arMode(quickLookSupported());
  const fileBase = (S.modelName || 'character').replace(/[\\/:*?"<>|]/g, '_');
  arBusy = true;
  status('Preparing AR…');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    if (mode === 'quicklook' || mode === 'share') {
      const { data } = await exportUSDZ(viewer.world, { maxTex: 2048 });
      status(null);
      showArCard(new Blob([data], { type: 'model/vnd.usdz+zip' }), `${fileBase}.usdz`, mode);
    } else {
      const { data } = await exportGLB(viewer.world, { maxTex: 2048 });
      if (mode === 'native') { status('Opening AR…'); await platform.openNativeAR(data, S.modelName || 'Character'); }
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
function showArCard(blob, name, mode) {
  const url = URL.createObjectURL(blob);
  const mb = (blob.size / 1048576).toFixed(1);
  const el = h('div', { class: 'ar-card glass', id: 'arCard' },
    h('div', { class: 'ar-head' }, h('b', {}, 'Ready for AR'), h('button', { class: 'icon ghost', title: 'Close', onclick: closeArCard }, icon('close'))),
    h('p', { class: 'sub' }, mode === 'quicklook'
      ? `Point the camera at the floor, then tap to place. Pinch to resize, drag to move. (${mb} MB)`
      : `Open it from the share sheet: the preview has an AR tab, or "Save to Files" to open it later. (${mb} MB)`),
    h('div', { class: 'ar-actions' },
      mode === 'quicklook' ? h('button', { class: 'primary', onclick: () => openQuickLook(url) }, icon('cube'), 'View in your room') : null,
      h('button', { class: mode === 'quicklook' ? 'btn glass' : 'primary', onclick: () => platform.shareFile(name, blob, 'model/vnd.usdz+zip') }, icon('download'), mode === 'quicklook' ? 'Save .usdz' : 'Open / save .usdz')));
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
  body.append(slider('Shadow softness', { min: 0.1, max: 5, value: look.soft, onInput: (v) => { look.soft = v; applyLook(); } }));
  body.append(slider('Rim light', { min: 0, max: 3, value: look.rim, onInput: (v) => { look.rim = v; applyLook(); } }));
  body.append(slider('Specular highlights', { min: 0, max: 3, value: look.spec, onInput: (v) => { look.spec = v; applyLook(); } }));
  body.append(toggle('Cast shadows on the character', look.selfShadow, (v) => { look.selfShadow = v; applyLook(); }));
  body.append(h('h3', {}, 'Color'));
  body.append(slider('Exposure', { min: 0.3, max: 2, value: look.exposure, onInput: (v) => { look.exposure = v; applyLook(); } }));
  body.append(slider('Saturation', { min: 0, max: 2, value: look.sat, onInput: (v) => { look.sat = v; applyLook(); } }));
  renderEffects(body);
  body.append(h('h3', {}, 'Performance'));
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
let libModels = [];
async function openLibrary() {
  $('#library').hidden = false;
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
    const card = h('div', { class: 'mcard' + (m.id === S.modelId ? ' current' : ''), style: { '--el': EL_COLORS[info?.element] ?? '#5d6890' }, onclick: () => openModel(m.id, m.name) },
      h('div', { class: 'bgglow' }),
      portrait(m),
      h('div', { class: 'info glass' }, h('b', {}, m.name), h('span', { class: 'sub' }, `${info?.element ? info.element + ' · ' : ''}${mb(m.size)}`)));
    if (platform.canManage) {
      const more = h('button', { class: 'icon glass menu', title: 'More', onclick: (e) => {
        e.stopPropagation();
        popMenu(more, [
          ['edit', 'Rename', async () => { const n = prompt('New name', m.name); if (n) { await platform.renameModel(m.id, n); if (m.id === S.modelId) { S.modelName = n; $('#title').textContent = n; } openLibrary(); } }],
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
  if (m.id === S.modelId) { disposeModel(); S.modelId = null; S.modelName = ''; $('#title').textContent = '3D Viewer'; setAvatar($('#titleAvatar'), null, ''); }
  await openLibrary();
  return true;
}
async function updateStorageSummary() {
  const total = libModels.reduce((n, m) => n + (m.size ?? 0), 0);
  const info = await platform.storageInfo();
  $('#storageSummary').textContent = `${libModels.length} character${libModels.length === 1 ? '' : 's'} · ${mb(total)} used${info.free != null ? ` · ${mb(info.free)} free` : ''}`;
}
function closeLibrary() { $('#library').hidden = true; }
$('#btnLibrary').onclick = openLibrary;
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
            if (m.id === S.modelId) await openModel(m.id, m.name).then(() => { $('#store').hidden = false; });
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
  try {
    status('Getting ready…');
    document.body.classList.add('avatar');
    updateInset();
    viewer.controls.enabled = false;
    await avatar.enter({ rig: S.rig, mixer: S.mixer, pkg: S.pkg, cat: S.cat });
    springs.reset();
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
const RATIOS = [['full', 'Full'], ['9:16', '9:16'], ['4:5', '4:5'], ['1:1', '1:1']];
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
  document.body.classList.remove('photo', 'photo-bare');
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
  platform.saveFile(`${(S.modelName || 'photo').replace(/[\\/:*?"<>|]/g, '_')}-${Date.now()}.png`, url, 'image/png');
  photo.busy = false;
}
$('#btnShutter').onclick = takePhoto;
$('#btnPhotoExit').onclick = exitPhoto;
$('#btnTimer').onclick = () => { photo.timer = photo.timer === 0 ? 3 : photo.timer === 3 ? 10 : 0; platform.store.set('photoTimer', photo.timer); drawPhotoControls(); };
$('#btnPhotoHide').onclick = () => { document.body.classList.add('photo-bare'); gestureHint('Tap the screen to show the controls'); };
$('#btnPhotoFace').onclick = () => { if (S.rig) gestureHint(viewer.toggleFaceFrame() === 'face' ? 'Face' : 'Full body'); };
addEventListener('resize', () => { if (photo.on) layoutFrame(); });

// start
if (!platform.canDownload) $('#btnStore').hidden = true;
if (platform.isIOS && !platform.isStandalone) {
  $('.lib-actions').after(h('p', { class: 'hint install' }, '📲 To install: tap ', h('b', {}, 'Share'), ' (the square with the arrow), then ', h('b', {}, 'Add to Home Screen'), '. Always open the app from that icon so your models are kept.'));
}
(async () => {
  const list = await platform.listModels();
  const last = platform.store.get('lastModel', null);
  const m = list.find((x) => x.id === last) ?? (list.length === 1 ? list[0] : null);
  if (m) openModel(m.id, m.name); else openLibrary();
})();
document.addEventListener('visibilitychange', () => { if (S.modelId) platform.store.set('lastModel', S.modelId); });
initMusic();
window.__dbg = { S, viewer, viewInAR, fx, applyFx, pose, springs, avatar, enterAvatar, leaveAvatar, THREE, playAnim, renderTab, setCutMode, enterPhoto, exitPhoto, openStorage, openLibrary };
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
