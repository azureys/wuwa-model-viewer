// Pictures the user adds as backgrounds (for example screenshots from the game's photo mode with the
// character hidden). Kept on this device in IndexedDB, scaled down to at most 2560 px, with a small thumbnail.
const DB = 'wuwa-backgrounds', STORE = 'images', MAX = 2560;
let dbp = null;
function db() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error ?? new Error('IndexedDB')); });

async function decode(blob) {
  if (self.createImageBitmap) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* fall back */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } finally { URL.revokeObjectURL(url); }
}
function scaled(img, max) {
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the image'))), type, q));

// [{ id, name, thumb, image }] (image decoded and ready for a texture), oldest first
export async function loadUserBackgrounds() {
  const d = await db();
  const all = await req(d.transaction(STORE).objectStore(STORE).getAll());
  all.sort((a, b) => a.date - b.date);
  const out = [];
  for (const r of all) {
    // as a canvas: textures flip it the right way up (an ImageBitmap would stay upside down)
    try { out.push({ id: r.id, name: r.name, thumb: r.thumb, image: scaled(await decode(r.blob), MAX) }); } catch (e) { console.warn('background image', r.name, e); }
  }
  return out;
}

// Saves a picked image file. Returns { id, name, thumb, image }.
export async function addUserBackground(file, takenNames = []) {
  const src = await decode(file);
  const big = scaled(src, MAX);
  const blob = await toBlob(big, 'image/jpeg', 0.92);
  const thumb = scaled(big, 120).toDataURL('image/jpeg', 0.8);
  const base = (file.name || 'Image').replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || 'Image';
  let name = base;
  for (let i = 2; takenNames.includes(name); i++) name = `${base} (${i})`;
  const rec = { id: `bg${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, thumb, blob, date: Date.now() };
  const d = await db();
  const t = d.transaction(STORE, 'readwrite');
  t.objectStore(STORE).put(rec);
  await done(t);
  return { id: rec.id, name, thumb, image: big };
}

export async function deleteUserBackground(id) {
  const d = await db();
  const t = d.transaction(STORE, 'readwrite');
  t.objectStore(STORE).delete(id);
  await done(t);
}
