// The template library: templates saved in this browser, shared by every project you open here.
// Stored in localStorage (small JSON); tests pass their own storage.
import { uid, deepClone } from '../../runtime/util.js';
import { normalizeTemplate, readTemplateFile, libraryFile, templateFile, EXAMPLES } from './core.js';

export const STORAGE_KEY = 'eventide.templates.v1';

function browserStorage() {
  try {
    if (typeof localStorage !== 'undefined') {
      const k = '__eventide_probe';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return { get: (key) => localStorage.getItem(key), set: (key, v) => localStorage.setItem(key, v) };
    }
  } catch {
    // private mode or storage turned off: keep templates in memory for this visit
  }
  return memoryStorage();
}

export function memoryStorage() {
  const m = new Map();
  return { get: (key) => (m.has(key) ? m.get(key) : null), set: (key, v) => m.set(key, v) };
}

/** Make a library over a storage ({ get(key), set(key, text) }). */
export function createLibrary(storage = browserStorage()) {
  let state = null;
  const listeners = new Set();

  const load = () => {
    if (state) return state;
    let data = null;
    try {
      data = JSON.parse(storage.get(STORAGE_KEY) || 'null');
    } catch {
      data = null;
    }
    // `seededExamples` lists the built-in examples this library has been given once (1.3 libraries only had the
    // first). A deleted example stays deleted; an example added in a later version arrives once.
    const seededExamples = data && Array.isArray(data.seededExamples)
      ? data.seededExamples.filter((id) => typeof id === 'string')
      : data && data.seeded ? [EXAMPLES[0][0]] : [];
    state = { seeded: !!(data && data.seeded), seededExamples, templates: [] };
    for (const t of (data && Array.isArray(data.templates)) ? data.templates : []) {
      try {
        state.templates.push(normalizeTemplate(t));
      } catch {
        // drop a broken entry rather than lose the whole library
      }
    }
    const missing = EXAMPLES.filter(([id]) => !state.seededExamples.includes(id));
    if (!state.seeded || missing.length) {
      state.seeded = true;
      for (const [id, make] of missing) {
        state.seededExamples.push(id);
        if (!state.templates.some((t) => t.example === id)) state.templates.push(make());
      }
      save();
    }
    return state;
  };

  const save = () => {
    try {
      storage.set(STORAGE_KEY, JSON.stringify({ version: 1, seeded: state.seeded, seededExamples: state.seededExamples, templates: state.templates }));
    } catch (e) {
      throw new Error(`The template could not be saved in this browser (${e && e.message ? e.message : 'storage is full or turned off'}).`);
    }
    for (const fn of [...listeners]) fn();
  };

  const uniqueName = (base, exceptId = null) => {
    const names = new Set(load().templates.filter((t) => t.id !== exceptId).map((t) => t.name.toLowerCase()));
    if (!names.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) if (!names.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
  };

  const api = {
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Copies, sorted by name. */
    list() {
      return load().templates.map((t) => deepClone(t)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    },
    get(id) {
      const t = load().templates.find((x) => x.id === id);
      return t ? deepClone(t) : null;
    },
    findByName(name) {
      const low = String(name).trim().toLowerCase();
      const t = load().templates.find((x) => x.name.toLowerCase() === low);
      return t ? deepClone(t) : null;
    },
    /** Add a template. opts.replaceId swaps it in for an existing one (keeping that one's id and created date). */
    add(template, { replaceId = null } = {}) {
      const t = normalizeTemplate(deepClone(template));
      const s = load();
      const now = new Date().toISOString();
      t.updatedAt = now;
      const old = replaceId ? s.templates.findIndex((x) => x.id === replaceId) : -1;
      if (old >= 0) {
        t.id = s.templates[old].id;
        t.createdAt = s.templates[old].createdAt;
        s.templates[old] = t;
      } else {
        if (s.templates.some((x) => x.id === t.id)) t.id = uid('tpl');
        t.name = uniqueName(t.name);
        s.templates.push(t);
      }
      save();
      return deepClone(t);
    },
    /** Change name and/or description. */
    update(id, patch) {
      const s = load();
      const t = s.templates.find((x) => x.id === id);
      if (!t) return null;
      if (patch.name !== undefined) {
        const n = String(patch.name).trim();
        if (n) t.name = uniqueName(n, id);
      }
      if (patch.description !== undefined) t.description = String(patch.description);
      t.updatedAt = new Date().toISOString();
      save();
      return deepClone(t);
    },
    remove(id) {
      const s = load();
      const i = s.templates.findIndex((x) => x.id === id);
      if (i < 0) return false;
      s.templates.splice(i, 1);
      save();
      return true;
    },
    /** True when every built-in example is in the library. */
    hasExample() {
      const s = load();
      return EXAMPLES.every(([id]) => s.templates.some((t) => t.example === id));
    },
    /** Put back the built-in examples that were deleted. Returns the first one added (or null). */
    restoreExample() {
      const s = load();
      let first = null;
      for (const [id, make] of EXAMPLES) {
        if (s.templates.some((t) => t.example === id)) continue;
        const t = make();
        t.name = uniqueName(t.name);
        s.templates.push(t);
        first = first || t;
      }
      if (!first) return null;
      save();
      return deepClone(first);
    },
    /** Import a template or library file's text. Returns { added: [template], skipped: n }. */
    importText(text) {
      const incoming = readTemplateFile(text);
      const s = load();
      const added = [];
      let skipped = 0;
      for (const t of incoming) {
        const same = s.templates.find((x) => x.id === t.id);
        if (same && same.updatedAt === t.updatedAt && JSON.stringify(same.events) === JSON.stringify(t.events)) {
          skipped++;
          continue;
        }
        if (same || s.templates.some((x) => x.id === t.id)) t.id = uid('tpl');
        t.name = uniqueName(t.name);
        s.templates.push(t);
        added.push(deepClone(t));
      }
      if (added.length) save();
      return { added, skipped };
    },
    exportText(id) {
      const t = load().templates.find((x) => x.id === id);
      return t ? templateFile(t) : null;
    },
    exportAllText() {
      return libraryFile(load().templates);
    },
    /** Forget the cached copy (another tab may have changed storage). */
    reload() {
      state = null;
      load();
      for (const fn of [...listeners]) fn();
    },
  };
  return api;
}

let shared = null;
/** The browser's library (made on first use). */
export function templateLibrary() {
  if (!shared) shared = createLibrary();
  return shared;
}
