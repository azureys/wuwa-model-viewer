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
// upcoming characters (e.g. Anna, Lucielle), alternate outfits and playable-looking bosses.
// They are picked up automatically: any viewer entry whose model sits in the game's Character/Role folder.
const EXTRA_NAMES = { Luxier: 'Lucielle', Fuluoluo_Lifu: 'Phrolova · Formal dress', Daniya: 'Denia', Fuludelisi: 'Fleurdelys' };
export const isExtraId = (id) => typeof id === 'string' && id.startsWith('x');
let viewerData = null;
function viewerList() {
  viewerData ??= getJson(`${API}/${lang()}/viewer`).catch((e) => { viewerData = null; throw e; });
  return viewerData;
}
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
export async function fetchExtraRoster(knownNames = []) {
  const d = await viewerList();
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const known = new Set(knownNames.map(norm));
  const out = [];
  for (const e of [...(d.Npc ?? []), ...(d.Monster ?? [])]) {
    const model = e.Model3D?.Model ?? '';
    if (!/\/Character\/Role\//.test(model) || /\/TestModel\//.test(model)) continue;
    const name = extraName(e);
    if (known.has(norm(name))) continue; // it made it onto the real character list
    out.push({ id: 'x' + e.Id, name, quality: 5, element: '', icon: e.Icon || null, weapon: '', extra: true });
  }
  return out;
}
async function fetchExtraCharacter(id) {
  const d = await viewerList();
  const e = [...(d.Npc ?? []), ...(d.Monster ?? [])].find((x) => 'x' + x.Id === id);
  if (!e) throw new Error('This model is no longer on encore.moe');
  const m = e.Model3D;
  return {
    id, name: extraName(e),
    variants: [{ index: 0, name: 'Default', kind: 'skin', model: m.Model, parts: m.Parts ?? [], anims: m.Animations ?? [] }],
    equips: (e.Equips ?? []).map((q, i) => ({ id: q.Id ?? i, name: q.Name, kind: q.Kind, model: q.Model, parts: q.Parts ?? [], anims: q.Animations ?? [] })),
    initWeapon: null,
  };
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
  const equips = ch.equips.filter((e) => e.kind === 'prop' || (weaponId != null && e.id === weaponId));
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
