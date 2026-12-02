// Download a character straight from encore.moe (same files as its "Download .zip").
import { parseUEModel, parseMaterialJson, gamePath } from './ueformat.js';
import * as platform from './platform.js';

const API = 'https://api-v2.encore.moe/api';
const STORAGE = 'https://s3-storage-api.encore.moe/resource/Data/Game/';
const lang = () => 'en';

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
export async function fetchRoster() {
  const d = await getJson(`${API}/${lang()}/character`);
  return (d.roleList ?? []).map((r) => ({ id: r.Id, name: r.Name, quality: r.QualityId, element: r.Element?.Name ?? '', icon: r.RoleHeadIcon, weapon: r.WeaponType?.Name ?? '' }));
}
// encore.moe's 3D Viewer page (/viewer) also lists models that are not on the character list yet:
// upcoming characters (e.g. Anna, Lucielle), alternate outfits and second forms.
// They are picked up automatically: any viewer entry whose model sits in the game's Character/Role folder.
// Outfits and forms of a released character (Phrolova's formal dress, Denia: Illusory Descent…) are not
// listed on their own: they show up as extra models on that character's page.
const EXTRA_NAMES = { Luxier: 'Lucielle', Fuluoluo_Lifu: 'Phrolova · Formal dress', Daniya: 'Denia', Fuludelisi: 'Fleurdelys' };
// Game folder (Character/Role/<body type>/<folder>/) → encore.moe character id, for released characters.
const FOLDER_CHAR = {
  aimisi: 1210, aimisigd: 1210, anke: 1203, aogusita: 1306, baer: 1204, bailian: 1103, bulante: 1206, buling: 1307,
  changli: 1205, chun: 1603, daniya: 1211, dengdeng: 1504, feibi: 1506, fuludelisi: 1409, fuluoluo: 1608, jiabeilina: 1208,
  jianxin: 1405, jingran: 1212, jinxi: 1304, jiyan: 1404, jueyuan: 1503, kakaluo: 1301, kanteleila: 1607, katixiya: 1409,
  kmola: 1107, lili: 1512, linnai: 1509, lingyang: 1104, lucy: 1511, luhesi: 1510, luokeke: 1606, luosela: 1109, lupa: 1207,
  maxiaofang: 1202, micai: 1602, mone: 1209, nanzhu: 1309, nvzhu: 1310, qianxia: 1508, qingxiao: 1413, qiushui: 1403,
  qiuyuan: 1411, rebecca: 1308, sanhua: 1102, shouanren: 1505, suisui: 1110, suoming: 1312, taidaonv: 1108, taohua: 1601,
  xiakong: 1407, xiangliyao: 1305, xigelika: 1412, xinyuehu: 1311, xinyuehushen: 1311, xuanling: 1610, yangyang: 1402,
  yinlin: 1302, youhu: 1106, younuo: 1410, yuanwu: 1303, zanni: 1507, zhezhi: 1105,
};
// Head icons of characters that are not on encore.moe's character list yet (same image set as the list uses).
const ICON = (n) => `https://api-v2.encore.moe/resource/Data/Game/Aki/UI/UIResources/Common/Image/IconRoleHead256/T_IconRoleHead256_${n}_UI.webp`;
const EXTRA_ICONS = { Luxier: ICON(79), Anna: ICON(78) };
export const isExtraId = (id) => typeof id === 'string' && id.startsWith('x');
let viewerData = null;
function viewerList() {
  viewerData ??= getJson(`${API}/${lang()}/viewer`).catch((e) => { viewerData = null; throw e; });
  return viewerData;
}
const viewerRoles = (d) => [...(d.Npc ?? []), ...(d.Monster ?? [])].filter((e) => {
  const model = e.Model3D?.Model ?? '';
  return /\/Character\/Role\//.test(model) && !/\/TestModel\//.test(model);
});
const roleFolder = (e) => /\/Character\/Role\/[^/]+\/([^/]+)\//.exec(e.Model3D.Model)?.[1] ?? '';
const codeLike = (n) => !n || !/\s/.test(n) && /\d|^[A-Z0-9]+[a-z]+[A-Z]/.test(n);
function extraName(e) {
  if (!codeLike(e.Name)) return e.Name;
  const m = /\/Character\/Role\/[^/]+\/([^/]+)\/([^/]+)\//.exec(e.Model3D.Model);
  const folder = m?.[1] ?? e.Name;
  if (EXTRA_NAMES[folder]) return EXTRA_NAMES[folder];
  const base = folder.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  // R2T1YangyangwumaoMd10011 → leftover "wumao" after the folder name marks an alternate model
  const code = (m?.[2] ?? '').replace(/^[A-Z]+\d+[A-Z]\d+/, '').replace(/Md\d+$/i, '');
  const rest = code.toLowerCase().startsWith(folder.toLowerCase()) ? code.slice(folder.length) : '';
  return rest ? `${base} · ${rest[0].toUpperCase()}${rest.slice(1)}` : base;
}
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
// The released character an extra model belongs to (an outfit or form of it), or null for a new character.
function baseCharacter(e, roster) {
  const name = extraName(e);
  const byName = (n) => roster.find((r) => norm(r.name) === norm(n))?.id;
  const folder = roleFolder(e).toLowerCase();
  return byName(name.split(/\s*[:·]\s*/)[0]) ?? FOLDER_CHAR[folder] ?? FOLDER_CHAR[folder.split('_')[0]] ?? byName(folder.split('_')[0]) ?? null;
}
// Name of an outfit / form on its character's page: "Phrolova · Formal dress" → "Formal dress".
function formName(e) {
  const parts = extraName(e).split(/\s*[:·]\s*/);
  return parts.length > 1 ? parts.slice(1).join(' · ') : 'Alternate model';
}
// extra id → released character id, for outfits / forms (also used for models downloaded by older versions)
export const extraBase = new Map();
export async function fetchExtraRoster(roster = []) {
  const d = await viewerList();
  const out = [];
  for (const e of viewerRoles(d)) {
    const base = baseCharacter(e, roster);
    if (base != null) { extraBase.set('x' + e.Id, base); continue; } // shown on its character's page
    out.push({ id: 'x' + e.Id, name: extraName(e), quality: 5, element: '', icon: EXTRA_ICONS[roleFolder(e)] ?? null, weapon: '', extra: true });
  }
  return out;
}

// Body animations of a character live in its own folder (Role/<type>/<Name>/CommonAnim/…) and every one of them
// has a baked cloth twin (<model>/RibbonAnim/Rib_<name>). encore.moe's 3D Viewer only lists the cloth twins for
// models that are not on its character list yet, so on their own they stand in a T-pose with only hair and
// cloth swinging. Add the body animations the character list has for released characters (menu idles, battle
// stance, attacks…) and keep only their cloth twins; the hundreds of other cloth-only clips are left out.
const BODY_ANIMS = {
  CommonAnim: ['Stand1', 'Stand1_Action01', 'Stand1_Action02', 'Stand1_Action03', 'Stand2', 'StandChange', 'Attack01', 'Attack02', 'Attack03', 'Attack04',
    'AirAttack_Start', 'AirAttack_Loop', 'AirAttack_End', 'Skill01', 'Skill02', 'SkillQte', 'Burst01', 'Execute01'],
  'CommonAnim/UiAnim': ['Team_Stand1', 'Team_Stand2', 'Team_Stand3', ...['Chip', 'Nature', 'Resonant', 'Weapon'].flatMap((k) => ['Start', 'Loop', 'End'].map((s) => `Ui_${k}_${s}`))],
};
const BODY_DIR = new Map(Object.entries(BODY_ANIMS).flatMap(([dir, names]) => names.map((n) => [n.toLowerCase(), dir])));
export function withBodyAnims(model, anims) {
  const m = /^(.*\/Character\/Role\/[^/]+\/[^/]+\/)([^/]+)\//.exec(model);
  if (!m) return anims;
  const [, charDir, md] = m;
  const ribDir = `${charDir}${md}/RibbonAnim/`;
  if (anims.some((a) => a.startsWith(charDir) && /\/(Team_)?Stand1\.ueanim$/i.test(a))) return anims; // already has its own idle
  const out = [], have = new Set(anims);
  for (const a of anims) {
    if (!/\/RibbonAnim\d*\//i.test(a)) { out.push(a); continue; }
    if (!a.startsWith(ribDir)) continue;
    const name = a.slice(ribDir.length).replace(/\.ueanim$/i, '').replace(/^Rib_/i, '');
    const dir = BODY_DIR.get(name.toLowerCase());
    if (!dir) continue;
    out.push(a);
    const body = `${charDir}${dir}/${name}.ueanim`;
    if (!have.has(body)) { out.push(body); have.add(body); }
  }
  return out;
}
const viewerEquips = (e) => (e.Equips ?? []).map((q, i) => ({ id: q.Id ?? i, name: q.Name, kind: q.Kind, model: q.Model, parts: q.Parts ?? [], anims: q.Animations ?? [] }));
const extraVariant = (e, name, index = 0) => {
  const m = e.Model3D;
  return { index, name, kind: 'skin', model: m.Model, parts: m.Parts ?? [], anims: withBodyAnims(m.Model, m.Animations ?? []), props: viewerEquips(e).filter((q) => q.kind === 'prop'), viewer: true };
};
async function fetchExtraCharacter(id) {
  const d = await viewerList();
  const e = viewerRoles(d).find((x) => 'x' + x.Id === id);
  if (!e) throw new Error('This model is no longer on encore.moe');
  return {
    id, name: extraName(e),
    variants: [extraVariant(e, 'Default')],
    equips: viewerEquips(e),
    initWeapon: null,
  };
}
// Adds the outfits / forms from the 3D Viewer page to a released character (skipping ones it already has).
export async function addExtraModels(ch, roster = []) {
  let d;
  try { d = await viewerList(); } catch { return ch; }
  const models = new Set(ch.variants.map((v) => v.model));
  for (const e of viewerRoles(d)) {
    if (baseCharacter(e, roster) !== ch.id || models.has(e.Model3D.Model)) continue;
    models.add(e.Model3D.Model);
    ch.variants.push(extraVariant(e, formName(e), ch.variants.length));
  }
  return ch;
}
export async function fetchCharacter(id) {
  if (isExtraId(id)) return fetchExtraCharacter(id);
  const d = await getJson(`${API}/${lang()}/character/${id}`);
  const name = d.Name?.Content ?? d.Name ?? String(id);
  return {
    id, name,
    variants: (d.Model3D ?? []).map((m, i) => ({ index: i, name: m.Name, kind: m.Kind, model: m.Model, parts: m.Parts ?? [], anims: m.Animations ?? [] })),
    equips: (d.Model3DEquips ?? []).map((e) => ({ id: e.Id, name: e.Name, kind: e.Kind, model: e.Model, parts: e.Parts ?? [], anims: e.Animations ?? [] })),
    initWeapon: d.InitWeaponItemId,
  };
}

const rel = (u) => u.replace(/^.*?\/Game\//, '');

// Returns { id, name } of the new library entry.
export async function downloadCharacter(ch, variantIndex, weaponId, onProgress) {
  const v = ch.variants[variantIndex];
  if (!v) throw new Error('This character has no 3D model');
  // outfits from the 3D Viewer page bring their own props; the weapon still comes from the character
  const equips = [...(v.props ?? ch.equips.filter((e) => e.kind === 'prop')), ...ch.equips.filter((e) => e.kind === 'weapon' && weaponId != null && e.id === weaponId)];
  const title = ch.variants.length > 1 ? `${ch.name} · ${v.name}` : ch.name;
  const id = await platform.newModelId(title);
  try {
    await fetchAll(id, [v.model, ...v.parts, ...equips.flatMap((e) => [e.model, ...e.parts])], [...v.anims, ...equips.flatMap((e) => e.anims)], onProgress);
    await platform.finalizeModel(id, title);
  } catch (e) {
    await platform.abortDownload(id);
    throw e;
  }
  return { id, name: title };
}

// Adds one weapon (all its pieces, materials, textures, animations) to a model already in the library.
export async function downloadWeapon(id, weapon, onProgress) {
  await platform.beginUpdate(id);
  try { await fetchAll(id, [weapon.model, ...weapon.parts], weapon.anims, onProgress); }
  finally { await platform.endUpdate(id); }
}

async function fetchAll(id, modelUrls, animUrls, onProgress) {
  let stage = '', bytesBefore = 0;
  const mb = (b) => (b / 1048576).toFixed(0);
  const batch = async (label, paths, weight0, weight1) => {
    stage = label;
    const uniq = [...new Set(paths)];
    if (!uniq.length) return [];
    let last = 0;
    const failed = await platform.downloadBatch(id, STORAGE, uniq, (done, total, bytes) => {
      last = bytes;
      onProgress?.(Math.round(weight0 + (weight1 - weight0) * (done / total)), `${stage} ${done}/${total} · ${mb(bytesBefore + bytes)} MB`);
    });
    bytesBefore += last;
    return failed;
  };
  const read = (p) => platform.readDownloaded(id, p);

  const models = modelUrls.map(rel);
  const anims = animUrls.map(rel);
  const failedModels = await batch('Models', models, 0, 15);
  if (failedModels.includes(models[0])) throw new Error('could not download ' + models[0].split('/').pop());
  // material tables referenced by each model
  const matJobs = [];
  for (const m of models) {
    try {
      const buf = await read(m); if (!buf) continue;
      const model = parseUEModel(buf);
      const dir = m.slice(0, m.lastIndexOf('/'));
      for (const mat of model.lods[0]?.materials ?? []) {
        const p = gamePath(mat.path || mat.name);
        matJobs.push({ path: p + '.json', dir }, { path: p + '_OL.json', dir });
      }
    } catch (e) { console.warn('could not read model', m, e); }
  }
  await batch('Materials', matJobs.map((j) => j.path), 15, 22);
  // textures referenced by the materials (fallback: next to the model)
  const texJobs = [];
  for (const j of matJobs) {
    try {
      const buf = await read(j.path); if (!buf) continue;
      const mat = parseMaterialJson(JSON.parse(new TextDecoder().decode(buf)));
      for (const t of Object.values(mat.textures)) {
        if (!t?.ObjectPath) continue;
        const p = gamePath(t.ObjectPath);
        texJobs.push({ path: p + '.png', alt: `${j.dir}/${p.split('/').pop()}.png` });
      }
    } catch { /* missing outline tables are normal */ }
  }
  const texMap = new Map(texJobs.map((t) => [t.path, t]));
  const failedTex = await batch('Textures', [...texMap.keys()], 22, 55);
  const alts = failedTex.map((p) => texMap.get(p)?.alt).filter(Boolean);
  if (alts.length) await batch('Textures', alts, 55, 58);
  await batch('Animations', anims, 58, 100);
}
