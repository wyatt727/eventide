// Project document helpers: creating, validating and migrating Eventide projects.
import { uid, deepClone, walkEvents } from './util.js';
import { registry } from './registry.js';

export const PROJECT_FORMAT = 'eventide-project';
export const PROJECT_VERSION = 1;

export const DEFAULT_ANIMS = ['Stopped', 'Walking', 'Running', 'Jumping', 'Falling', 'Climbing', 'Appearing', 'Disappearing'];

export function newProject(name = 'Untitled') {
  const p = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name,
    settings: { width: 640, height: 480, fps: 60, background: '#1d2330', pixelArt: true, fullscreenScale: 'fit' },
    globals: { values: [{ name: 'A', value: 0 }], strings: [{ name: 'A', value: '' }] },
    objects: {},
    frames: [],
    assets: { images: {}, sounds: {} },
    extensions: [],
  };
  p.frames.push(newFrame('Frame 1', p.settings));
  return p;
}

export function newFrame(name, settings = { width: 640, height: 480, background: '#1d2330' }) {
  return {
    id: uid('frm'),
    name,
    width: settings.width,
    height: settings.height,
    background: settings.background || '#1d2330',
    layers: [{ id: uid('lay'), name: 'Layer 1', visible: true, locked: false, scrollX: 1, scrollY: 1 }],
    instances: [],
    events: [],
  };
}

export function newObjectDef(type, name) {
  const t = registry.objectTypes.get(type);
  if (!t) throw new Error(`Unknown object type ${type}`);
  const def = {
    id: uid('obj'),
    name: name || t.name,
    type,
    props: t.defaults ? t.defaults() : {},
    values: {},
    valueNames: {},
    strings: {},
    movement: { type: 'static' },
    visible: true,
  };
  return def;
}

export function newImageAsset(name, w, h, data) {
  return { id: uid('img'), name, w, h, data };
}

export function newSoundAsset(name, kind = 'synth', extra = {}) {
  return {
    id: uid('snd'),
    name,
    kind,
    synth: { wave: 'square', freq: 440, freqEnd: 880, duration: 0.15, volume: 0.4, noise: false },
    data: null,
    ...extra,
  };
}

export function newEvent(conditions = [], actions = []) {
  return { type: 'event', id: uid('ev'), enabled: true, conditions, actions };
}
export function newCondition(objectId, code, params = {}, negate = false) {
  return { id: uid('c'), objectId, code, params, negate };
}
export function newAction(objectId, code, params = {}) {
  return { id: uid('a'), objectId, code, params };
}
export function newGroup(name = 'New group') {
  return { type: 'group', id: uid('grp'), name, active: true, collapsed: false, events: [] };
}
export function newComment(text = 'Comment') {
  return { type: 'comment', id: uid('cm'), text, color: '#e8d56a' };
}

// ---------------------------------------------------------------- object events
// def.events (optional): an object's own event sheet, run once per live copy with "Self" meaning that copy.
// Lines there use SELF_REF where they would use an object id. def.extraObjects (optional) lists objects added
// as columns to that sheet. A project without object events has neither (absent means empty).

export const SELF_REF = '#self';
export const SELF_NAME = 'Self';

/** True for the name "Self" (any case), which means the running copy inside an object's own events. */
export function isSelfName(ref) {
  return typeof ref === 'string' && ref.trim().toLowerCase() === 'self';
}

/** True when the object definition has its own events. */
export function hasObjectEvents(def) {
  return !!(def && Array.isArray(def.events) && def.events.length);
}

/** How many events (not groups or comments) an object's own sheet holds. */
export function objectEventCount(def) {
  let n = 0;
  if (def && Array.isArray(def.events)) walkEvents(def.events, (it) => { if (it.type === 'event') n++; });
  return n;
}

/**
 * Every event list in the project: each frame's events, then each object's own events.
 * Returns [{ kind: 'frame' | 'object', holder, events, extraObjects }] where holder is the frame or the object
 * definition. Code that walks "every line in the project" uses this so object events are never missed.
 */
export function eventHolders(project) {
  const out = [];
  for (const f of project.frames || []) out.push({ kind: 'frame', holder: f, events: f.events || [] });
  for (const def of Object.values(project.objects || {})) {
    if (Array.isArray(def.events) && def.events.length) out.push({ kind: 'object', holder: def, events: def.events });
  }
  return out;
}

// ---------------------------------------------------------------- object groups
// project.objectGroups (optional): [{ id: 'og_...', name, color?, icon? }]. An object joins groups through
// def.groups (optional): a list of group ids. Event lines use the group id where they would use an object id.

export const OBJECT_GROUP_COLORS = ['#e8705a', '#e8b04a', '#7cc46a', '#4ab8c8', '#6a8ce8', '#b47ce8', '#e87cb4', '#9aa3b2'];

export function newObjectGroup(name = 'Group', color = OBJECT_GROUP_COLORS[0]) {
  return { id: uid('og'), name, color };
}

/** True for an id that names an object group of the project. */
export function isObjectGroup(project, id) {
  return !!(id && typeof id === 'string' && project.objectGroups && project.objectGroups.some((g) => g.id === id));
}

/** Find an object group by id or (case-insensitive) name. */
export function findObjectGroup(project, ref) {
  if (!ref || !project.objectGroups) return null;
  const byId = project.objectGroups.find((g) => g.id === ref);
  if (byId) return byId;
  const low = String(ref).toLowerCase();
  return project.objectGroups.find((g) => String(g.name).toLowerCase() === low) || null;
}

/** Ids of the objects that belong to an object group. */
export function objectGroupMembers(project, groupId) {
  return Object.values(project.objects).filter((o) => Array.isArray(o.groups) && o.groups.includes(groupId)).map((o) => o.id);
}

/** Find an object definition by id or (case-insensitive) name. */
export function findObject(project, ref) {
  if (!ref) return null;
  if (project.objects[ref]) return project.objects[ref];
  const low = String(ref).toLowerCase();
  for (const o of Object.values(project.objects)) if (o.name.toLowerCase() === low) return o;
  return null;
}

/** Object definitions used by a frame: placed instances plus objects referenced by its events. */
export function frameObjectIds(project, frame) {
  const ids = new Set();
  for (const inst of frame.instances) ids.add(inst.objectId);
  walkEvents(frame.events, (item) => {
    if (item.type !== 'event') return;
    for (const c of item.conditions) {
      if (project.objects[c.objectId]) ids.add(c.objectId);
      for (const v of Object.values(c.params || {})) if (typeof v === 'string' && project.objects[v]) ids.add(v);
    }
    for (const a of item.actions) {
      if (project.objects[a.objectId]) ids.add(a.objectId);
      for (const v of Object.values(a.params || {})) if (typeof v === 'string' && project.objects[v]) ids.add(v);
    }
  });
  if (frame.extraObjects) for (const id of frame.extraObjects) if (project.objects[id]) ids.add(id);
  return [...ids].filter((id) => project.objects[id]);
}

/** Fill in anything missing so older or hand-written projects load safely. Mutates and returns the project. */
export function normalizeProject(p) {
  if (!p || typeof p !== 'object') throw new Error('Not a project');
  if (p.format && p.format !== PROJECT_FORMAT) throw new Error('This file is not an Eventide project');
  p.format = PROJECT_FORMAT;
  p.version = p.version || PROJECT_VERSION;
  p.name = p.name || 'Untitled';
  p.settings = { width: 640, height: 480, fps: 60, background: '#1d2330', pixelArt: true, fullscreenScale: 'fit', ...(p.settings || {}) };
  p.globals = p.globals || {};
  p.globals.values = Array.isArray(p.globals.values) ? p.globals.values : [];
  p.globals.strings = Array.isArray(p.globals.strings) ? p.globals.strings : [];
  p.objects = p.objects || {};
  p.assets = p.assets || {};
  p.assets.images = p.assets.images || {};
  p.assets.sounds = p.assets.sounds || {};
  p.extensions = Array.isArray(p.extensions) ? p.extensions : [];
  // palette (optional): the pixel editor's custom palette, a list of '#rrggbb' colors saved with the project.
  if (p.palette !== undefined) {
    if (Array.isArray(p.palette)) p.palette = [...new Set(p.palette.map((c) => String(c).toLowerCase()).filter((c) => /^#[0-9a-f]{6}$/.test(c)))];
    else delete p.palette;
  }
  p.frames = Array.isArray(p.frames) && p.frames.length ? p.frames : [newFrame('Frame 1', p.settings)];
  normalizeObjectGroups(p);
  for (const o of Object.values(p.objects)) {
    o.values = o.values || {};
    o.valueNames = o.valueNames || {};
    o.strings = o.strings || {};
    o.movement = o.movement || { type: 'static' };
    if (o.visible === undefined) o.visible = true;
    const t = registry.objectTypes.get(o.type);
    if (t && t.defaults) o.props = { ...t.defaults(), ...(o.props || {}) };
    else o.props = o.props || {};
    // Object events are optional: an empty or broken sheet is dropped so the file stays as it was.
    if (o.events !== undefined) {
      if (Array.isArray(o.events) && o.events.length) normalizeEventList(o.events);
      else delete o.events;
    }
    if (o.extraObjects !== undefined && !Array.isArray(o.extraObjects)) delete o.extraObjects;
  }
  for (const f of p.frames) {
    f.id = f.id || uid('frm');
    f.width = f.width || p.settings.width;
    f.height = f.height || p.settings.height;
    f.background = f.background || p.settings.background;
    f.layers = Array.isArray(f.layers) && f.layers.length ? f.layers : [{ id: uid('lay'), name: 'Layer 1', visible: true, locked: false, scrollX: 1, scrollY: 1 }];
    for (const l of f.layers) {
      if (l.scrollX === undefined) l.scrollX = 1;
      if (l.scrollY === undefined) l.scrollY = 1;
      if (l.visible === undefined) l.visible = true;
    }
    f.instances = (f.instances || []).filter((i) => p.objects[i.objectId]);
    for (const i of f.instances) {
      i.id = i.id || uid('ins');
      i.layer = Math.min(Math.max(0, i.layer | 0), f.layers.length - 1);
      // scaleX/scaleY (optional, Actives): how far the placed copy is stretched; missing means 1 (picture size).
      for (const k of ['scaleX', 'scaleY']) {
        if (i[k] === undefined) continue;
        const v = Number(i[k]);
        if (!Number.isFinite(v) || v <= 0 || v === 1) delete i[k];
        else i[k] = v;
      }
    }
    f.events = Array.isArray(f.events) ? f.events : [];
    normalizeEventList(f.events);
  }
  return p;
}

/** Fill in missing ids and lists in an event list (a frame's or an object's). */
function normalizeEventList(events) {
  walkEvents(events, (item) => {
    item.id = item.id || uid('ev');
    if (item.type === 'event') {
      item.conditions = item.conditions || [];
      item.actions = item.actions || [];
      if (item.enabled === undefined) item.enabled = true;
      for (const c of item.conditions) { c.id = c.id || uid('c'); c.params = c.params || {}; }
      for (const a of item.actions) { a.id = a.id || uid('a'); a.params = a.params || {}; }
    }
    if (item.type === 'group') { item.events = item.events || []; if (item.active === undefined) item.active = true; }
  });
}

/**
 * Object groups are optional: a project without them has no `objectGroups` and no `def.groups`. Drops broken
 * entries, gives every group a unique id and name, and removes memberships of groups that no longer exist.
 */
function normalizeObjectGroups(p) {
  if (p.objectGroups !== undefined && !Array.isArray(p.objectGroups)) delete p.objectGroups;
  if (p.objectGroups) {
    const ids = new Set();
    const names = new Set();
    p.objectGroups = p.objectGroups.filter((g) => g && typeof g === 'object' && String(g.name ?? '').trim());
    for (const g of p.objectGroups) {
      if (typeof g.id !== 'string' || !g.id || ids.has(g.id)) g.id = uid('og');
      ids.add(g.id);
      let name = String(g.name).trim();
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${String(g.name).trim()} ${n}`;
      g.name = name;
      names.add(name.toLowerCase());
      if (g.color !== undefined && !/^#[0-9a-f]{6}$/i.test(String(g.color))) delete g.color;
      if (g.icon !== undefined) {
        const icon = Array.from(String(g.icon).trim()).slice(0, 2).join('');
        if (icon) g.icon = icon;
        else delete g.icon;
      }
    }
  }
  const known = new Set((p.objectGroups || []).map((g) => g.id));
  for (const o of Object.values(p.objects)) {
    if (o.groups === undefined) continue;
    const list = Array.isArray(o.groups) ? [...new Set(o.groups.filter((id) => known.has(id)))] : [];
    if (list.length) o.groups = list;
    else delete o.groups;
  }
}

/**
 * Remove images nothing uses (pixel edits leave old copies behind). Sounds live in the sound library and are
 * kept even when no event plays them yet. Returns how many images were removed.
 */
export function pruneAssets(p) {
  const used = new Set();
  const scan = (v) => {
    if (!v) return;
    if (typeof v === 'string') {
      if (p.assets.images[v]) used.add(v);
    } else if (Array.isArray(v)) v.forEach(scan);
    else if (typeof v === 'object') Object.values(v).forEach(scan);
  };
  scan(p.objects);
  for (const f of p.frames) scan(f.events);
  let n = 0;
  for (const id of Object.keys(p.assets.images)) if (!used.has(id)) { delete p.assets.images[id]; n++; }
  return n;
}

export function cloneProject(p) {
  return deepClone(p);
}
