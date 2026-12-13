// Event list editing shared by the grid and list views: tree helpers, undoable changes, clipboard and the
// "new condition / new action" flows (pick object -> pick condition/action -> parameters).
import { app } from '../app.js';
import { promptDialog, openDialog } from '../ui/dialogs.js';
import { h } from '../dom.js';
import { registry, newEvent, newCondition, newAction, newGroup, newComment } from '../../runtime/index.js';
import { uid, deepClone, walkEvents } from '../../runtime/util.js';
import { pickTarget, pickCondition, pickAction, defFitsTarget } from './pickers.js';
import { isGroupRef } from '../object-groups.js';
import { editParams } from './params.js';
import { targetName } from './describe.js';
import { sheet, commitSheet, sheetOwner, SELF_REF } from './sheet.js';

export { sheet, commitSheet, SELF_REF };

// ---------------------------------------------------------------- selection (shared by both views)
export const selection = { ids: new Set(), anchor: null };

export function setSelection(ids, anchor = null) {
  selection.ids = new Set(ids);
  selection.anchor = anchor ?? (ids.length ? ids[ids.length - 1] : null);
  app.emit('events-selection', selection);
}

export function pruneSelection() {
  const f = sheet();
  if (!f) return;
  const live = new Set();
  walkEvents(f.events, (it) => live.add(it.id));
  const keep = [...selection.ids].filter((id) => live.has(id));
  if (keep.length !== selection.ids.size) setSelection(keep, live.has(selection.anchor) ? selection.anchor : null);
}

// ---------------------------------------------------------------- tree helpers
/** Find an item by id: { item, list, index, parent } or null. */
export function locate(items, id, parent = null) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.id === id) return { item: it, list: items, index: i, parent };
    if (it.type === 'group') {
      const r = locate(it.events, id, it);
      if (r) return r;
    }
  }
  return null;
}

/** Rows in display order: [{ item, depth, parent, number (events only), hidden (inside a collapsed group) }]. */
export function flatten(items) {
  const rows = [];
  let n = 0;
  const walk = (list, depth, parent, hidden) => {
    for (const item of list) {
      const row = { item, depth, parent, hidden };
      if (item.type === 'event') row.number = ++n;
      rows.push(row);
      if (item.type === 'group') walk(item.events, depth + 1, item, hidden || !!item.collapsed);
    }
  };
  walk(items, 0, null, false);
  return rows;
}

function parentMap(items) {
  const m = new Map();
  walkEvents(items, (it, parent) => m.set(it.id, parent));
  return m;
}

/** True if item `id` sits (at any depth) inside a group listed in ancestorIds. */
function isInside(items, id, ancestorIds, parents = parentMap(items)) {
  let p = parents.get(id);
  while (p) {
    if (ancestorIds.has(p.id)) return true;
    p = parents.get(p.id);
  }
  return false;
}

/** Drop items whose group is also in the list (moving/copying the group already carries them). */
function topLevelOnly(items, list) {
  const ids = new Set(list.map((x) => x.id));
  const parents = parentMap(items);
  return list.filter((it) => !isInside(items, it.id, ids, parents));
}

/** Deep copy with fresh ids (references to copied groups follow the new ids). */
export function cloneWithNewIds(items) {
  const copy = deepClone(items);
  const groupIds = new Map();
  walkEvents(copy, (it) => {
    const old = it.id;
    it.id = uid(it.type === 'group' ? 'grp' : it.type === 'comment' ? 'cm' : 'ev');
    if (it.type === 'group') groupIds.set(old, it.id);
  });
  walkEvents(copy, (it) => {
    for (const c of it.conditions || []) {
      c.id = uid('c');
      if (c.params && groupIds.has(c.params.group)) c.params.group = groupIds.get(c.params.group);
    }
    for (const a of it.actions || []) {
      a.id = uid('a');
      if (a.params && groupIds.has(a.params.group)) a.params.group = groupIds.get(a.params.group);
    }
  });
  return copy;
}

/**
 * Commit a change to the event list the editor shows (the frame's events or an object's own events).
 * fn(holder, project): holder has .events and .extraObjects.
 */
export function commitFrame(label, fn) {
  return commitSheet(label, fn);
}

/** The selected items, in display order, dropping items whose group is also selected. */
export function selectedItems(frame = sheet()) {
  if (!frame) return [];
  const items = flatten(frame.events).filter((r) => selection.ids.has(r.item.id)).map((r) => r.item);
  return topLevelOnly(frame.events, items);
}

// ---------------------------------------------------------------- structural changes
/** Insert items next to an existing item, inside a group, or at the end. */
export function insertItems(items, { afterId = null, beforeId = null, intoGroupId = null, label = 'Add events' } = {}) {
  if (!items.length) return;
  commitFrame(label, (f) => {
    if (intoGroupId) {
      const g = locate(f.events, intoGroupId);
      if (g && g.item.type === 'group') {
        g.item.events.push(...items);
        g.item.collapsed = false;
        return;
      }
    }
    const ref = locate(f.events, afterId || beforeId);
    if (ref) ref.list.splice(ref.index + (afterId ? 1 : 0), 0, ...items);
    else f.events.push(...items);
  });
  setSelection(items.map((i) => i.id));
}

export function deleteItems(ids, label = 'Delete events') {
  const idSet = new Set(ids);
  if (!idSet.size) return;
  commitFrame(label, (f) => {
    const strip = (list) => {
      for (let i = list.length - 1; i >= 0; i--) {
        if (idSet.has(list[i].id)) list.splice(i, 1);
        else if (list[i].type === 'group') strip(list[i].events);
      }
    };
    strip(f.events);
  });
  setSelection([]);
}

/** Move items before/after a target item, or into a group ('into'). */
export function moveItems(ids, targetId, pos = 'before') {
  const f = sheet();
  const moving = new Set(ids);
  if (moving.has(targetId) || isInside(f.events, targetId, moving)) return false;
  commitFrame('Move events', (fr) => {
    const taken = [];
    const flat = topLevelOnly(fr.events, flatten(fr.events).filter((r) => moving.has(r.item.id)).map((r) => r.item));
    for (const it of flat) {
      const loc = locate(fr.events, it.id);
      if (loc) {
        loc.list.splice(loc.index, 1);
        taken.push(loc.item);
      }
    }
    const t = locate(fr.events, targetId);
    if (!t) {
      fr.events.push(...taken);
      return;
    }
    if (pos === 'into' && t.item.type === 'group') {
      t.item.events.push(...taken);
      t.item.collapsed = false;
    } else t.list.splice(t.index + (pos === 'after' ? 1 : 0), 0, ...taken);
  });
  return true;
}

export function setEnabled(ids, enabled) {
  commitFrame(enabled ? 'Enable events' : 'Disable events', (f) => {
    for (const id of ids) {
      const l = locate(f.events, id);
      if (l && l.item.type === 'event') l.item.enabled = enabled;
    }
  });
}

/** Wrap sibling items into a new group (siblings of the first selected item). */
export function wrapInGroup(ids, name = 'New group') {
  const f = sheet();
  const first = locate(f.events, ids[0]);
  if (!first) return null;
  const siblings = new Set(first.list.filter((it) => ids.includes(it.id)).map((it) => it.id));
  const g = newGroup(name);
  commitFrame('Group events', (fr) => {
    const loc = locate(fr.events, ids[0]);
    const list = loc.list;
    const at = list.findIndex((it) => siblings.has(it.id));
    g.events = list.filter((it) => siblings.has(it.id));
    for (let i = list.length - 1; i >= 0; i--) if (siblings.has(list[i].id)) list.splice(i, 1);
    list.splice(at, 0, g);
  });
  setSelection([g.id]);
  return g;
}

/** Move a group's events out of it and remove the group. */
export function ungroup(groupId) {
  commitFrame('Ungroup', (f) => {
    const loc = locate(f.events, groupId);
    if (!loc || loc.item.type !== 'group') return;
    loc.list.splice(loc.index, 1, ...loc.item.events);
  });
}

export function updateItem(id, patch, label = 'Edit event') {
  commitFrame(label, (f) => {
    const l = locate(f.events, id);
    if (l) Object.assign(l.item, patch);
  });
}

// ---------------------------------------------------------------- conditions and actions
function withEvent(f, eventId) {
  const l = locate(f.events, eventId);
  return l && l.item.type === 'event' ? l.item : null;
}

export function updateCondition(eventId, condId, patch, label = 'Edit condition') {
  commitFrame(label, (f) => {
    const ev = withEvent(f, eventId);
    const c = ev && ev.conditions.find((x) => x.id === condId);
    if (c) Object.assign(c, patch);
  });
}

export function removeCondition(eventId, condId) {
  commitFrame('Delete condition', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.conditions = ev.conditions.filter((c) => c.id !== condId);
  });
}

export function moveCondition(eventId, condId, delta) {
  commitFrame('Reorder conditions', (f) => {
    const ev = withEvent(f, eventId);
    if (!ev) return;
    const i = ev.conditions.findIndex((c) => c.id === condId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ev.conditions.length) return;
    [ev.conditions[i], ev.conditions[j]] = [ev.conditions[j], ev.conditions[i]];
  });
}

export function updateAction(eventId, actId, patch, label = 'Edit action') {
  commitFrame(label, (f) => {
    const ev = withEvent(f, eventId);
    const a = ev && ev.actions.find((x) => x.id === actId);
    if (a) Object.assign(a, patch);
  });
}

export function removeAction(eventId, actId) {
  commitFrame('Delete action', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.actions = ev.actions.filter((a) => a.id !== actId);
  });
}

export function removeActionsFor(eventId, objectId) {
  commitFrame('Delete actions', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.actions = ev.actions.filter((a) => a.objectId !== objectId);
  });
}

/** Move an action up/down in its event's action list (delta -1 / +1). */
export function moveAction(eventId, actId, delta) {
  commitFrame('Reorder actions', (f) => {
    const ev = withEvent(f, eventId);
    if (!ev) return;
    const i = ev.actions.findIndex((a) => a.id === actId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ev.actions.length) return;
    [ev.actions[i], ev.actions[j]] = [ev.actions[j], ev.actions[i]];
  });
}

// ---------------------------------------------------------------- clipboard
export function copyItems(ids, { cut = false } = {}) {
  const f = sheet();
  const items = ids ? flatten(f.events).filter((r) => ids.includes(r.item.id)).map((r) => r.item) : selectedItems(f);
  const top = topLevelOnly(f.events, items);
  if (!top.length) return false;
  app.clipboard = { kind: 'events', data: deepClone(top), selfOwner: clipOwner() };
  if (cut) deleteItems(top.map((i) => i.id), 'Cut events');
  app.status(`${cut ? 'Cut' : 'Copied'} ${top.length} item${top.length === 1 ? '' : 's'}`);
  return true;
}

export function canPaste() {
  return !!(app.clipboard && (app.clipboard.kind === 'events'));
}

export function pasteItems({ afterId = null, intoGroupId = null } = {}) {
  if (!canPaste()) return false;
  const items = fitSelf(cloneWithNewIds(app.clipboard.data), app.clipboard.selfOwner);
  insertItems(items, { afterId, intoGroupId, label: 'Paste events' });
  app.status(`Pasted ${items.length} item${items.length === 1 ? '' : 's'}`);
  return true;
}

/** Duplicate the given items (or the selection) right after the last one. */
export function duplicateItems(ids = null) {
  const f = sheet();
  const items = ids ? topLevelOnly(f.events, flatten(f.events).filter((r) => ids.includes(r.item.id)).map((r) => r.item)) : selectedItems(f);
  if (!items.length) return false;
  insertItems(cloneWithNewIds(items), { afterId: items[items.length - 1].id, label: 'Duplicate events' });
  return true;
}

/** Show an object as an event column in this frame even if nothing uses it yet. */
export function addObjectColumn(objectId) {
  commitFrame('Add object column', (f) => {
    if (!Array.isArray(f.extraObjects)) f.extraObjects = [];
    if (!f.extraObjects.includes(objectId)) f.extraObjects.push(objectId);
  });
}

export function removeObjectColumn(objectId) {
  commitFrame('Remove object column', (f) => {
    if (Array.isArray(f.extraObjects)) f.extraObjects = f.extraObjects.filter((id) => id !== objectId);
  });
}

export function copyCondition(cond) {
  app.clipboard = { kind: 'condition', data: deepClone(cond), selfOwner: clipOwner() };
  app.status('Copied the condition');
}

export function pasteCondition(eventId) {
  if (!app.clipboard || app.clipboard.kind !== 'condition') return false;
  const c = fitSelf([{ type: 'event', conditions: [{ ...deepClone(app.clipboard.data), id: uid('c') }], actions: [] }], app.clipboard.selfOwner)[0].conditions[0];
  commitFrame('Paste condition', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.conditions.push(c);
  });
  return true;
}

export function copyAction(act) {
  app.clipboard = { kind: 'action', data: deepClone(act), selfOwner: clipOwner() };
  app.status('Copied the action');
}

/** Paste a copied action into an event; when a column is given the action moves to that object if it fits. */
export function pasteAction(eventId, objectId = null) {
  if (!app.clipboard || app.clipboard.kind !== 'action') return false;
  const a = fitSelf([{ type: 'event', conditions: [], actions: [{ ...deepClone(app.clipboard.data), id: uid('a') }] }], app.clipboard.selfOwner)[0].actions[0];
  if (objectId && objectId !== a.objectId) {
    const def = registry.actions.get(a.code);
    const objOf = (id) => (id === SELF_REF ? sheetOwner() : app.project.objects[id]);
    const src = objOf(a.objectId);
    const dst = objOf(objectId);
    // Moving to or from an object group: the action must fit every object of the group.
    const viaGroup = isGroupRef(app.project, objectId) || isGroupRef(app.project, a.objectId);
    const fits = viaGroup ? !!def && defFitsTarget(def, objectId) : !!def && !!dst && !(src && src.type !== dst.type && !registry.appliesTo(def, dst.type));
    if (!fits) {
      app.status('That action does not fit this object', 'warn');
      return false;
    }
    a.objectId = objectId;
  }
  commitFrame('Paste action', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.actions.push(a);
  });
  return true;
}

/** The object whose own events are shown (its id), for remembering where copied lines came from. */
function clipOwner() {
  const def = sheetOwner();
  return def ? def.id : null;
}

/**
 * Lines copied from an object's own events say "Self". Pasted into frame events (where there is no Self),
 * Self becomes that object. Pasted into another object's events, Self stays Self (that object's copy).
 */
function fitSelf(items, ownerId) {
  if (sheetOwner() || !ownerId || !app.project.objects[ownerId]) return items;
  const name = app.project.objects[ownerId].name;
  const swap = (v) => (v === SELF_REF ? ownerId : typeof v === 'string' ? selfToName(v, name) : v);
  walkEvents(items, (it) => {
    for (const line of [...(it.conditions || []), ...(it.actions || [])]) {
      line.objectId = swap(line.objectId);
      for (const k of Object.keys(line.params || {})) line.params[k] = swap(line.params[k]);
    }
  });
  return items;
}

/** "Self" written as an object in an expression (X("Self"), Distance("Player", "Self")) becomes the object's name. */
export function selfToName(text, name) {
  if (typeof text !== 'string' || !/"self"/i.test(text)) return text;
  return text.replace(/([(,]\s*)"self"(?=\s*[,)])/gi, (m, pre) => `${pre}${JSON.stringify(name)}`);
}

// ---------------------------------------------------------------- flows with dialogs
/** Ask for the parts of a new condition. Resolves to a condition or null. */
async function buildCondition(target = null) {
  const objectId = target || (await pickTarget('condition'));
  if (!objectId) return null;
  const code = await pickCondition(objectId);
  if (!code) return null;
  const def = registry.conditions.get(code);
  const r = await editParams(def, { objectId, code, params: {}, negate: false }, { kind: 'condition', isNew: true });
  if (!r) return null;
  return newCondition(objectId, code, r.params, r.negate);
}

/** New event: pick the first condition, then insert it. opts: { afterId, beforeId, intoGroupId, target } */
export async function flowNewEvent(opts = {}) {
  if (!sheet()) return null;
  const cond = await buildCondition(opts.target || null);
  if (!cond) return null;
  const ev = newEvent([cond], []);
  let place = opts;
  if (opts.atEnd) place = {};
  else if (!opts.afterId && !opts.beforeId && !opts.intoGroupId && selection.anchor) {
    const loc = locate(sheet().events, selection.anchor);
    if (loc) place = loc.item.type === 'group' && !loc.item.collapsed ? { intoGroupId: loc.item.id } : { afterId: loc.item.id };
  }
  insertItems([ev], { ...place, label: 'New event' });
  app.status(`New event: ${targetName(app.project, cond.objectId)}`);
  return ev;
}

export async function flowAddCondition(eventId, { target = null } = {}) {
  const cond = await buildCondition(target);
  if (!cond) return null;
  commitFrame('Add condition', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.conditions.push(cond);
  });
  return cond;
}

/** Add a condition right after another one. */
export async function flowInsertCondition(eventId, afterCondId) {
  const cond = await buildCondition(null);
  if (!cond) return null;
  commitFrame('Insert condition', (f) => {
    const ev = withEvent(f, eventId);
    if (!ev) return;
    const i = ev.conditions.findIndex((c) => c.id === afterCondId);
    ev.conditions.splice(i < 0 ? ev.conditions.length : i + 1, 0, cond);
  });
  return cond;
}

export async function flowEditCondition(eventId, condId) {
  const ev = withEvent(sheet(), eventId);
  const c = ev && ev.conditions.find((x) => x.id === condId);
  if (!c) return;
  const def = registry.conditions.get(c.code);
  if (!def) {
    app.status(`Unknown condition "${c.code}": its extension is missing`, 'error');
    return;
  }
  const r = await editParams(def, c, { kind: 'condition' });
  if (!r) return;
  updateCondition(eventId, condId, { params: r.params, negate: r.negate });
}

/** Add an action for an object column (asks for the column when none is given). */
export async function flowAddAction(eventId, objectId = null) {
  const target = objectId || (await pickTarget('action'));
  if (!target) return null;
  const code = await pickAction(target);
  if (!code) return null;
  const def = registry.actions.get(code);
  const r = await editParams(def, { objectId: target, code, params: {} }, { kind: 'action', isNew: true });
  if (!r) return null;
  const act = newAction(target, code, r.params);
  commitFrame('Add action', (f) => {
    const ev = withEvent(f, eventId);
    if (ev) ev.actions.push(act);
  });
  return act;
}

export async function flowEditAction(eventId, actId) {
  const ev = withEvent(sheet(), eventId);
  const a = ev && ev.actions.find((x) => x.id === actId);
  if (!a) return;
  const def = registry.actions.get(a.code);
  if (!def) {
    app.status(`Unknown action "${a.code}": its extension is missing`, 'error');
    return;
  }
  if (!(def.params || []).length) {
    app.status('This action has nothing to set');
    return;
  }
  const r = await editParams(def, a, { kind: 'action' });
  if (!r) return;
  updateAction(eventId, actId, { params: r.params });
}

export async function flowNewGroup({ wrapIds = null, afterId = null } = {}) {
  const name = await promptDialog('New group', { label: 'Group name', value: 'New group', validate: (v) => (v.trim() ? null : 'Please type a name.') });
  if (name === null) return null;
  const ids = wrapIds && wrapIds.length ? wrapIds : null;
  if (ids) return wrapInGroup(ids, name.trim());
  const g = newGroup(name.trim());
  insertItems([g], { afterId: afterId || selection.anchor, label: 'New group' });
  return g;
}

export async function flowRenameGroup(id) {
  const l = locate(sheet().events, id);
  if (!l) return;
  const name = await promptDialog('Rename group', { label: 'Group name', value: l.item.name, validate: (v) => (v.trim() ? null : 'Please type a name.') });
  if (name === null) return;
  updateItem(id, { name: name.trim() }, 'Rename group');
}

export const COMMENT_COLORS = ['#e8d56a', '#9fd3ff', '#a8e6a1', '#f5a3a3', '#d3b4f5', '#f7c08a', '#c9ced8'];

function commentDialog(title, text, color) {
  const ta = h('textarea', { class: 'input', rows: 4, value: text });
  ta.style.fontFamily = 'inherit';
  let chosen = color;
  const swatches = h('div', { class: 'ev-swatches' });
  const pick = h('input', { type: 'color', value: color, title: 'Any color' });
  const draw = () => {
    for (const s of swatches.querySelectorAll('.ev-swatch')) s.classList.toggle('on', s.dataset.c === chosen);
  };
  for (const c of COMMENT_COLORS) {
    swatches.appendChild(h('button', {
      class: 'ev-swatch', type: 'button', dataset: { c }, style: { background: c }, title: c,
      onclick: () => {
        chosen = c;
        pick.value = c;
        draw();
      },
    }));
  }
  pick.addEventListener('input', () => {
    chosen = pick.value;
    draw();
  });
  swatches.appendChild(pick);
  draw();
  return openDialog({
    title,
    width: 440,
    content: h('div', { class: 'form' }, h('label', { class: 'field-label' }, 'Comment'), ta, h('label', { class: 'field-label' }, 'Color'), swatches),
    buttons: [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, onClick: () => ({ text: ta.value, color: chosen }) }],
  }).result.then((v) => (v && typeof v.text === 'string' ? v : null));
}

export async function flowNewComment({ beforeId = null, afterId = null, intoGroupId = null } = {}) {
  const r = await commentDialog('New comment', '', COMMENT_COLORS[0]);
  if (!r) return null;
  const c = newComment(r.text.trim() || 'Comment');
  c.color = r.color;
  insertItems([c], { beforeId, afterId: afterId || (!beforeId && !intoGroupId ? selection.anchor : null), intoGroupId, label: 'New comment' });
  return c;
}

export async function flowEditComment(id) {
  const l = locate(sheet().events, id);
  if (!l) return;
  const r = await commentDialog('Edit comment', l.item.text, l.item.color || COMMENT_COLORS[0]);
  if (!r) return;
  updateItem(id, { text: r.text, color: r.color }, 'Edit comment');
}
