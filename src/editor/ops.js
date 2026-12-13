// Object operations shared by the library, workspace, properties panel and menus:
// create, duplicate, rename (keeping expressions in step) and delete (cleaning up instances and events).
// Each one is also offered as an app service: app.call('createObject', 'active', { place: true }).
import { app } from './app.js';
import { promptDialog, confirmDialog } from './ui/dialogs.js';
import { registry, newObjectDef } from '../runtime/index.js';
import { uid, deepClone, walkEvents } from '../runtime/util.js';

// ---------------------------------------------------------------- pure helpers (no DOM; tested in Node)

function lineDef(kind, line) {
  return kind === 'condition' ? registry.conditions.get(line.code) : registry.actions.get(line.code);
}

/** Visit every condition and action of every frame: fn(line, kind, event, frame). */
export function forEachLine(project, fn) {
  for (const f of project.frames) {
    walkEvents(f.events, (item) => {
      if (item.type !== 'event') return;
      for (const c of item.conditions || []) fn(c, 'condition', item, f);
      for (const a of item.actions || []) fn(a, 'action', item, f);
    });
  }
}

/** Does a condition/action belong to, or point at, an object definition? */
export function lineReferences(line, defId) {
  if (line.objectId === defId) return true;
  return Object.values(line.params || {}).some((v) => v === defId);
}

/** How often an object is used: placed copies, frames with copies, condition/action lines that mention it. */
export function objectUsage(defId, project = app.project) {
  let instances = 0;
  let frames = 0;
  const perFrame = [];
  for (const [i, f] of project.frames.entries()) {
    const n = f.instances.filter((x) => x.objectId === defId).length;
    instances += n;
    if (n) {
      frames++;
      perFrame.push({ index: i, name: f.name, count: n });
    }
  }
  let events = 0;
  forEachLine(project, (line) => {
    if (lineReferences(line, defId)) events++;
  });
  return { instances, frames, events, perFrame };
}

/**
 * Remove an object definition from a project document (mutates it): its placed copies, and every condition or
 * action that belongs to it or names it as a parameter. Optional "relative to" style parameters are cleared
 * instead, so those actions keep working. Returns { instances, lines } removed.
 */
export function removeObjectFromProject(project, defId) {
  delete project.objects[defId];
  let instances = 0;
  let lines = 0;
  for (const f of project.frames) {
    const before = f.instances.length;
    f.instances = f.instances.filter((i) => i.objectId !== defId);
    instances += before - f.instances.length;
    if (Array.isArray(f.extraObjects)) f.extraObjects = f.extraObjects.filter((id) => id !== defId);
    walkEvents(f.events, (item) => {
      if (item.type !== 'event') return;
      const keep = (kind) => (line) => {
        if (line.objectId === defId) {
          lines++;
          return false;
        }
        const def = lineDef(kind, line);
        for (const [k, v] of Object.entries(line.params || {})) {
          if (v !== defId) continue;
          const pd = def && (def.params || []).find((p) => p.key === k);
          if (pd && pd.type === 'objectOptional') {
            line.params[k] = '';
            continue;
          }
          lines++;
          return false;
        }
        return true;
      };
      item.conditions = (item.conditions || []).filter(keep('condition'));
      item.actions = (item.actions || []).filter(keep('action'));
    });
  }
  return { instances, lines };
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Point expressions at a renamed object: X("Old") -> X("New"), Value("Old", "A") -> Value("New", "A").
 * Only quoted names used as the first argument of a function call are changed, so ordinary text such as
 * "Old friend" stays as it is. Returns how many parameters changed.
 */
export function renameInExpressions(project, oldName, newName) {
  if (!oldName || oldName === newName) return 0;
  const re = new RegExp(`(\\(\\s*)"${escapeRe(oldName)}"(?=\\s*[,)])`, 'gi');
  const safe = String(newName).replace(/"/g, '');
  let changed = 0;
  forEachLine(project, (line, kind) => {
    const def = lineDef(kind, line);
    const params = line.params || {};
    const exprKeys = def
      ? (def.params || []).filter((p) => p.type === 'expr' || p.type === 'sexpr').map((p) => p.key)
      : Object.keys(params);
    for (const k of exprKeys) {
      const v = params[k];
      if (typeof v !== 'string' || !v.includes('"')) continue;
      const next = v.replace(re, `$1"${safe}"`);
      if (next !== v) {
        params[k] = next;
        changed++;
      }
    }
  });
  return changed;
}

/** Why a name can't be used for an object (or null if it can). */
export function objectNameProblem(project, name, exceptId = null) {
  const n = String(name || '').trim();
  if (!n) return 'Please type a name.';
  if (n.includes('"')) return 'Names can\'t contain double quotes.';
  const low = n.toLowerCase();
  if (Object.values(project.objects).some((o) => o.id !== exceptId && o.name.toLowerCase() === low)) return 'Another object already has that name.';
  return null;
}

/** Deep copy of a definition with a fresh id and the given name. */
export function copyDefinition(def, name) {
  const copy = deepClone(def);
  copy.id = uid('obj');
  copy.name = name;
  return copy;
}

// ---------------------------------------------------------------- placeholder picture for new Actives

/** An original 32x32 starter picture (a lantern-ish blob with eyes) so a new Active is visible right away. */
export function placeholderPicture() {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  const hue = Math.floor(Math.random() * 360);
  ctx.fillStyle = `hsl(${hue} 55% 32%)`;
  ctx.beginPath();
  ctx.moveTo(6, 30);
  ctx.lineTo(6, 14);
  ctx.quadraticCurveTo(6, 3, 16, 3);
  ctx.quadraticCurveTo(26, 3, 26, 14);
  ctx.lineTo(26, 30);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = `hsl(${hue} 60% 55%)`;
  ctx.beginPath();
  ctx.moveTo(8, 28);
  ctx.lineTo(8, 14);
  ctx.quadraticCurveTo(8, 5, 16, 5);
  ctx.quadraticCurveTo(24, 5, 24, 14);
  ctx.lineTo(24, 28);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(11, 12, 4, 5);
  ctx.fillRect(18, 12, 4, 5);
  ctx.fillStyle = '#16131f';
  ctx.fillRect(13, 14, 2, 3);
  ctx.fillRect(20, 14, 2, 3);
  ctx.fillStyle = `hsl(${hue} 55% 25%)`;
  ctx.fillRect(13, 21, 6, 2);
  return app.addImage('Starter picture', 32, 32, c.toDataURL('image/png'));
}

// ---------------------------------------------------------------- operations (editor)

/** Create a new object definition. Returns its id. opts: { name, place } */
export function createObject(type, { name = null, place = false } = {}) {
  if (!app.project) return null;
  const t = registry.objectTypes.get(type);
  if (!t) {
    app.status(`Unknown object type "${type}"`, 'error');
    return null;
  }
  const def = newObjectDef(type, app.uniqueObjectName(name || t.name));
  if (type === 'active' && def.props.animations && def.props.animations[0]) {
    const img = placeholderPicture();
    if (img) def.props.animations[0].directions = { 0: [{ img, hx: 16, hy: 16 }] };
  }
  app.commit(`New ${t.name.toLowerCase()} "${def.name}"`, (p) => {
    p.objects[def.id] = def;
  });
  app.select({ kind: 'object', objectId: def.id, instances: [] });
  if (place && app.services.placeObject) app.call('placeObject', def.id);
  app.status(`Created "${def.name}"${place && app.services.placeObject ? ' and placed it in the frame' : ''}`);
  return def.id;
}

export function duplicateObject(defId) {
  const src = app.objectDef(defId);
  if (!src) return null;
  const base = src.name.replace(/\s+\d+$/, '');
  const copy = copyDefinition(src, app.uniqueObjectName(base));
  app.commit(`Duplicate "${src.name}"`, (p) => {
    p.objects[copy.id] = copy;
  });
  app.select({ kind: 'object', objectId: copy.id, instances: [] });
  app.status(`Made "${copy.name}", a copy of "${src.name}"`);
  return copy.id;
}

/** Rename to `newName` (or ask). Expressions that used the old name follow along. Returns true when renamed. */
export async function renameObject(defId, newName = null) {
  const def = app.objectDef(defId);
  if (!def) return false;
  let name = newName;
  if (name === null) {
    name = await promptDialog(`Rename "${def.name}"`, {
      label: 'Object name (expressions such as X("Name") that use the old name are updated too)',
      value: def.name,
      validate: (v) => objectNameProblem(app.project, v, defId),
    });
    if (name === null) return false;
  }
  name = String(name).trim();
  const problem = objectNameProblem(app.project, name, defId);
  if (problem) {
    app.status(problem, 'error');
    return false;
  }
  if (name === def.name) return false;
  const old = def.name;
  let changed = 0;
  app.commit(`Rename "${old}" to "${name}"`, (p) => {
    p.objects[defId].name = name;
    changed = renameInExpressions(p, old, name);
  });
  app.status(`Renamed "${old}" to "${name}"${changed ? `; updated ${changed} expression${changed === 1 ? '' : 's'}` : ''}`);
  return true;
}

export async function deleteObject(defId, { confirm = true } = {}) {
  const def = app.objectDef(defId);
  if (!def) return false;
  const u = objectUsage(defId);
  if (confirm) {
    const parts = [];
    if (u.instances) parts.push(`${u.instances} placed cop${u.instances === 1 ? 'y' : 'ies'} in ${u.frames} frame${u.frames === 1 ? '' : 's'}`);
    if (u.events) parts.push(`${u.events} condition${u.events === 1 ? '' : 's'}/action${u.events === 1 ? '' : 's'} that use it`);
    const msg = `Delete the object "${def.name}"${parts.length ? ` with ${parts.join(' and ')}` : ''}? Expressions that mention it by name will read 0. You can undo this.`;
    const ok = await confirmDialog(msg, { title: 'Delete object', okLabel: 'Delete', danger: true });
    if (!ok) return false;
  }
  let removed = { instances: 0, lines: 0 };
  app.commit(`Delete "${def.name}"`, (p) => {
    removed = removeObjectFromProject(p, defId);
  });
  const sel = app.selection;
  const live = new Set(app.frame ? app.frame.instances.map((i) => i.id) : []);
  if (sel.objectId === defId || sel.instances.some((id) => !live.has(id))) {
    app.select({ kind: 'frame', objectId: null, instances: sel.instances.filter((id) => live.has(id)) });
  }
  app.status(`Deleted "${def.name}"${removed.instances || removed.lines ? ` (${removed.instances} placed, ${removed.lines} event lines)` : ''}`);
  return true;
}

export function editObject(defId) {
  if (!app.objectDef(defId)) return;
  app.select({ kind: 'object', objectId: defId });
}

app.provide('createObject', createObject);
app.provide('duplicateObject', duplicateObject);
app.provide('renameObject', renameObject);
app.provide('deleteObject', deleteObject);
app.provide('objectUsage', (defId) => objectUsage(defId));
app.provide('editObject', editObject);
