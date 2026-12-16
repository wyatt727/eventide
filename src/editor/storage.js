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
  const record = JSON.stringify({ savedAt: Date.now(), fileName: app.fileName, frameIndex: app.frameIndex, origin: app.origin || {}, project: app.project });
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
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: Date.now(), fileName: app.fileName, frameIndex: app.frameIndex, origin: app.origin || {}, project: app.project }));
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

/** The project as the text of a .eventide.json file. */
export function projectFileText(project = app.project) {
  return JSON.stringify(cloneProject(project), null, 1);
}

function markSaved() {
  app.dirty = false;
  app.emit('dirty', false);
}

/** Download the project as a .eventide.json file (Save where the browser can't write to files, and Save as). */
export function saveProjectFile({ asCopy = false } = {}) {
  if (!app.project) return false;
  const name = (!asCopy && app.fileName) || safeFileName(app.project.name, '.eventide.json');
  downloadBlob(projectFileText(), name, 'application/json');
  // A download is a new file: Save keeps writing to the file it already knows (if any).
  if (!app.fileName || !(app.origin && app.origin.file)) app.fileName = name;
  markSaved();
  app.status(`Saved ${name} to your downloads`);
  return true;
}

// ---------------------------------------------------------------- Save to the same file (1.7)
// Where the browser lets a page write to a file the user picked (the File System Access API: Chrome and Edge on a
// computer), Save writes back to the .eventide.json that was opened, or the one the first Save created. That file's
// handle is kept in IndexedDB, so Save still knows the file after a reload (the browser may ask again whether
// Eventide may save to it). Elsewhere (Firefox, Safari, phones) Save downloads, as before. Save as always downloads.
const HANDLE_KEY = 'eventide.fileHandle';
const FILE_TYPES = [{ description: 'Eventide project', accept: { 'application/json': ['.json', '.eventide'] } }];
let memHandle = null; // { token, handle } (also when IndexedDB can't keep it)

/** Can Save write straight to a file here? */
export function canSaveInPlace() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function' && typeof window.showOpenFilePicker === 'function' && window.isSecureContext !== false;
}

/** The handle of the file Save writes to, or null. */
async function currentHandle() {
  const token = app.origin && app.origin.file;
  if (!token) return null;
  if (memHandle && memHandle.token === token) return memHandle.handle;
  try {
    const rec = await idbGet(HANDLE_KEY);
    if (rec && rec.token === token && rec.handle && typeof rec.handle.createWritable === 'function') {
      memHandle = { token, handle: rec.handle };
      return rec.handle;
    }
  } catch {
    // no IndexedDB: only this session's handle
  }
  return null;
}

/** Remember a file for Save (one at a time: the open project's). */
async function rememberHandle(handle) {
  const token = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  memHandle = { token, handle };
  app.origin = { ...(app.origin || {}), file: token };
  try {
    await idbSet(HANDLE_KEY, { token, handle, name: handle.name });
  } catch {
    // kept for this session only
  }
}

/** May we write to this file? Asks the browser again when the permission has lapsed (after a reload). */
async function mayWrite(handle) {
  const opts = { mode: 'readwrite' };
  try {
    if (typeof handle.queryPermission !== 'function') return true;
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    return (await handle.requestPermission(opts)) === 'granted';
  } catch {
    return false;
  }
}

/** Save: write over the open file where the browser allows it, otherwise download. Returns true when saved. */
export async function saveProject() {
  if (!app.project) return false;
  if (!canSaveInPlace()) return saveProjectFile();
  let handle = await currentHandle();
  if (handle && !(await mayWrite(handle))) {
    app.status(`The browser did not allow saving to ${handle.name}. Pick where to save it.`, 'warn');
    handle = null;
  }
  if (!handle) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: app.fileName || safeFileName(app.project.name, '.eventide.json'), types: FILE_TYPES });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        app.status('Not saved');
        return false;
      }
      return saveProjectFile();
    }
    await rememberHandle(handle);
  }
  try {
    const w = await handle.createWritable();
    await w.write(projectFileText());
    await w.close();
  } catch (e) {
    app.status(`Could not save to ${handle.name}: ${e.message || e}. File > Save as downloads a copy.`, 'error');
    return false;
  }
  app.fileName = handle.name;
  markSaved();
  app.status(`Saved ${handle.name}`);
  if (prefs.autosave) autosaveNow(); // the autosave keeps which file this is (and stays as a copy)
  return true;
}

/** Save as: always downloads a new .eventide.json file. */
export function saveProjectAs() {
  return saveProjectFile({ asCopy: true });
}

/** Mark the project saved somewhere else (the server). */
export { markSaved };

export async function openProjectFile() {
  if (canSaveInPlace()) {
    let handle = null;
    try {
      [handle] = await window.showOpenFilePicker({ types: FILE_TYPES, multiple: false });
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      handle = null; // fall back to the plain file picker
    }
    if (handle) {
      const file = await handle.getFile();
      const text = await file.text();
      if (!openProjectText(text, file.name)) return false;
      await rememberHandle(handle);
      return true;
    }
  }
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
