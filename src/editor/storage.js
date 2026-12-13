// Autosave (localStorage, falling back to IndexedDB for big projects) and project files.
import { app } from './app.js';
import { prefs } from './prefs.js';
import { debounce, downloadBlob, pickFiles, readFileAs } from './dom.js';
import { cloneProject } from '../runtime/index.js';

const AUTOSAVE_KEY = 'eventide.autosave.v1';
const DB_NAME = 'eventide';
const STORE = 'kv';

function idb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await idb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbGet(key) {
  const db = await idb();
  const v = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const r = tx.objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  db.close();
  return v;
}

async function idbDel(key) {
  try {
    const db = await idb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    db.close();
  } catch {
    // nothing stored there
  }
}

/** Save the open project to browser storage now. Returns where it went. */
export async function autosaveNow() {
  if (!app.project) return null;
  const record = JSON.stringify({ savedAt: Date.now(), fileName: app.fileName, frameIndex: app.frameIndex, project: app.project });
  try {
    localStorage.setItem(AUTOSAVE_KEY, record);
    await idbDel(AUTOSAVE_KEY);
    app.emit('autosaved', { where: 'localStorage', at: Date.now() });
    return 'localStorage';
  } catch {
    // Too big for localStorage (pictures and sounds add up): use IndexedDB instead.
    try {
      localStorage.removeItem(AUTOSAVE_KEY);
      localStorage.setItem(`${AUTOSAVE_KEY}.where`, 'idb');
      await idbSet(AUTOSAVE_KEY, record);
      app.emit('autosaved', { where: 'indexedDB', at: Date.now() });
      return 'indexedDB';
    } catch (e) {
      app.status(`Autosave failed: ${e.message}`, 'error');
      return null;
    }
  }
}

export async function readAutosave() {
  try {
    const ls = localStorage.getItem(AUTOSAVE_KEY);
    if (ls) return JSON.parse(ls);
    if (localStorage.getItem(`${AUTOSAVE_KEY}.where`) === 'idb') {
      const v = await idbGet(AUTOSAVE_KEY);
      return v ? JSON.parse(v) : null;
    }
  } catch {
    // unreadable autosave
  }
  return null;
}

export async function clearAutosave() {
  localStorage.removeItem(AUTOSAVE_KEY);
  localStorage.removeItem(`${AUTOSAVE_KEY}.where`);
  await idbDel(AUTOSAVE_KEY);
}

const scheduleAutosave = debounce(() => {
  if (prefs.autosave) autosaveNow();
}, 1200);

export function initAutosave() {
  app.on('project', scheduleAutosave);
  app.on('frame', scheduleAutosave);
  window.addEventListener('beforeunload', () => {
    if (prefs.autosave && app.project) {
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: Date.now(), fileName: app.fileName, frameIndex: app.frameIndex, project: app.project }));
      } catch {
        // the debounced IndexedDB copy is recent enough
      }
    }
  });
}

// ---------------------------------------------------------------- files
export function safeFileName(name, ext) {
  const base = String(name || 'project').trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').toLowerCase() || 'project';
  return `${base}${ext}`;
}

/** Download the project as a .eventide.json file. */
export function saveProjectFile() {
  if (!app.project) return;
  const p = cloneProject(app.project);
  const name = app.fileName || safeFileName(p.name, '.eventide.json');
  downloadBlob(JSON.stringify(p, null, 1), name, 'application/json');
  app.fileName = name;
  app.dirty = false;
  app.emit('dirty', false);
  app.status(`Saved ${name} to your downloads`);
}

export async function openProjectFile() {
  const [file] = await pickFiles({ accept: '.json,.eventide,application/json' });
  if (!file) return false;
  const text = await readFileAs(file, 'text');
  return openProjectText(text, file.name);
}

export function openProjectText(text, fileName = null) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    app.status('That file is not valid JSON', 'error');
    return false;
  }
  try {
    app.loadProject(data, { fileName });
    app.status(`Opened ${data.name || fileName || 'project'}`);
    return true;
  } catch (e) {
    app.status(`Could not open the project: ${e.message}`, 'error');
    return false;
  }
}

/** The bundled projects: two sample games and the starter template. */
export const SAMPLES = {
  lantern: { url: './samples/lantern-hop.json', name: 'Lantern Hop' },
  breakout: { url: './samples/brick-breaker.json', name: 'Brick Breaker' },
  starter: { url: './samples/starter.json', name: 'Starter template', template: true },
};

/** Load a bundled sample by key (see SAMPLES) or URL. The starter template opens as a new, unsaved game. */
export async function loadSample(which = 'lantern') {
  const entry = SAMPLES[which] || { url: which };
  const res = await fetch(entry.url);
  if (!res.ok) throw new Error(`Sample not found (${res.status})`);
  const data = await res.json();
  app.loadProject(data, { fileName: null });
  if (entry.template) {
    app.setView('frame');
    app.setFrame(Math.min(1, data.frames.length - 1));
    app.status('New game from the starter template: replace the pictures and grow the events');
  } else {
    app.status(`Loaded the sample "${data.name}"`);
  }
}

app.provide('autosaveNow', autosaveNow);
