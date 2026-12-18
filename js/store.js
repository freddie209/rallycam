// Everything is kept on the phone in IndexedDB. Nothing is uploaded.
const DB = 'rallycam', VER = 1;
let dbp;

function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('sessions', { keyPath: 'id' });
      d.createObjectStore('videos');
      d.createObjectStore('chunks', { autoIncrement: true }).createIndex('sid', 'sid');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function req(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

async function tx(store, mode, fn) {
  const d = await db();
  const t = d.transaction(store, mode);
  const out = await fn(t.objectStore(store));
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return out;
}

export const store = {
  saveSession: (s) => tx('sessions', 'readwrite', o => req(o.put(s))),
  getSession: (id) => tx('sessions', 'readonly', o => req(o.get(id))),
  async listSessions() {
    const all = await tx('sessions', 'readonly', o => req(o.getAll()));
    return all.sort((a, b) => b.created - a.created);
  },
  saveVideo: (id, blob) => tx('videos', 'readwrite', o => req(o.put(blob, id))),
  getVideo: (id) => tx('videos', 'readonly', o => req(o.get(id))),
  async deleteSession(id) {
    await tx('sessions', 'readwrite', o => req(o.delete(id)));
    await tx('videos', 'readwrite', o => req(o.delete(id)));
    await this.clearChunks(id);
  },

  // While recording, each second of video is saved straight away so a crash doesn't lose the match.
  addChunk: (sid, blob) => tx('chunks', 'readwrite', o => req(o.add({ sid, blob }))),
  async chunkBlob(sid, type) {
    const rows = await tx('chunks', 'readonly', o => req(o.index('sid').getAll(sid)));
    if (!rows.length) return null;
    return new Blob(rows.map(r => r.blob), { type: type || rows[0].blob.type });
  },
  clearChunks: (sid) => tx('chunks', 'readwrite', async o => {
    const keys = await req(o.index('sid').getAllKeys(sid));
    for (const k of keys) o.delete(k);
  }),
  async orphanChunkIds() {
    const ids = new Set();
    await tx('chunks', 'readonly', o => new Promise(res => {
      const c = o.index('sid').openKeyCursor(null, 'nextunique');
      c.onsuccess = () => { const cur = c.result; if (!cur) return res(); ids.add(cur.key); cur.continue(); };
    }));
    return [...ids];
  },

  async usage() {
    try { const e = await navigator.storage.estimate(); return e; } catch { return null; }
  },
  async persist() {
    try { return await navigator.storage.persist(); } catch { return false; }
  },
};

const SKEY = 'rallycam.settings';
export const defaults = {
  names: ['Player 1', 'Player 2'],
  pointsToWin: 11, bestOf: 5,
  record: true, sound: true, voice: true, voiceRate: 1, voiceURI: '',
  tracking: true, autoPoints: 'suggest', ballColor: 'auto',
  units: 'kmh', quality: '720', showTrail: true, showSpeed: true,
  voiceMode: 'full', autoDelay: 3, remote: false, endsPrompt: true, sens: 'normal', guideSeen: false,
};

export function loadSettings() {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(SKEY) || '{}') }; } catch { return { ...defaults }; }
}
export function saveSettings(s) {
  try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch {}
}
export function lastCorners(w, h) {
  try {
    const c = JSON.parse(localStorage.getItem('rallycam.corners') || 'null');
    return c && c.w === w && c.h === h ? c.pts : null;
  } catch { return null; }
}
export function rememberCorners(w, h, pts) {
  try { localStorage.setItem('rallycam.corners', JSON.stringify({ w, h, pts })); } catch {}
}
