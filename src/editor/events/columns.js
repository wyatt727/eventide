// Event editor columns: the system targets, then the objects a frame uses. Also small target icons.
import { app } from '../app.js';
import { h } from '../dom.js';
import { icon, ICON_NAMES } from '../icons.js';
import { SYSTEM_TARGETS, frameObjectIds } from '../../runtime/index.js';
import { drawObjectIcon } from '../scene.js';

// SYSTEM_TARGETS use generic glyph words; map them to the editor's icon set.
const GLYPH_TO_ICON = { gear: 'system', film: 'storyboardTarget', clock: 'timer', keys: 'input', note: 'sound', plus: 'create' };
const ID_TO_ICON = { system: 'system', frame: 'storyboardTarget', timer: 'timer', input: 'input', sound: 'sound', create: 'create' };

export function systemIconName(t) {
  const byId = ID_TO_ICON[t.id];
  if (byId && ICON_NAMES.includes(byId)) return byId;
  const byGlyph = GLYPH_TO_ICON[t.glyph];
  if (byGlyph && ICON_NAMES.includes(byGlyph)) return byGlyph;
  return ICON_NAMES.includes(t.glyph) ? t.glyph : 'gear';
}

function inEvents(def) {
  const t = app.objectType(def);
  return !t || t.inEvents !== false;
}

/**
 * Columns for a frame: [{ id, name, kind: 'system'|'object'|'missing', def, hint }].
 * Objects come in the order they are first placed in the frame, then objects only the events use.
 */
export function frameColumns(project, frame) {
  const cols = SYSTEM_TARGETS.filter((t) => !t.hidden).map((t) => ({ id: t.id, name: t.name, kind: 'system', hint: t.hint, target: t }));
  if (!project || !frame) return cols;
  const seen = new Set();
  const order = [];
  for (const inst of frame.instances) {
    if (!seen.has(inst.objectId) && project.objects[inst.objectId]) {
      seen.add(inst.objectId);
      order.push(inst.objectId);
    }
  }
  for (const id of frameObjectIds(project, frame)) {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }
  for (const id of order) {
    const def = project.objects[id];
    if (def && inEvents(def)) cols.push({ id, name: def.name, kind: 'object', def, hint: app.objectType(def) ? app.objectType(def).name : def.type });
  }
  return cols;
}

/** Objects that can be event targets but are not columns of this frame yet. */
export function otherEventObjects(project, frame) {
  const shown = new Set(frameColumns(project, frame).map((c) => c.id));
  return Object.values(project.objects).filter((d) => !shown.has(d.id) && inEvents(d)).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- icons
const iconCache = new Map(); // def id -> data URL
let cacheKey = null;

export function clearIconCache() {
  iconCache.clear();
}

function objectIconUrl(def, size) {
  const key = `${def.id}@${size}`;
  if (cacheKey !== app.project) {
    iconCache.clear();
    cacheKey = app.project;
  }
  if (iconCache.has(key)) return iconCache.get(key);
  let url = '';
  try {
    const c = document.createElement('canvas');
    c.width = size * 2;
    c.height = size * 2;
    drawObjectIcon(c, def);
    url = c.toDataURL();
  } catch {
    url = '';
  }
  iconCache.set(key, url);
  return url;
}

/** A small icon element for an event target (system target id or object id). */
export function targetIcon(objectId, size = 16) {
  const sys = SYSTEM_TARGETS.find((t) => t.id === objectId);
  if (sys) return h('span', { class: 'ev-ticon sys', style: { width: `${size}px`, height: `${size}px` } }, icon(systemIconName(sys), size));
  const def = app.project && app.project.objects[objectId];
  if (!def) return h('span', { class: 'ev-ticon missing', style: { width: `${size}px`, height: `${size}px` }, title: 'Missing object' }, icon('x', size));
  const url = objectIconUrl(def, size);
  if (!url) return h('span', { class: 'ev-ticon', style: { width: `${size}px`, height: `${size}px` } }, icon(app.objectType(def) && app.objectType(def).glyph ? app.objectType(def).glyph : 'puzzle', size));
  return h('img', { class: 'ev-ticon', src: url, width: size, height: size, alt: '', draggable: false });
}
