// Object groups in the editor (Clickteam calls them qualifiers): lookups, which conditions and actions fit a
// group, how much the events use one, and the create / rename / delete edits. Pure functions over the project
// document (no DOM), so they also run in Node tests. The UI lives in dialogs/object-groups.js.
import { registry, newObjectGroup, OBJECT_GROUP_COLORS, eventHolders } from '../runtime/index.js';
import { walkEvents } from '../runtime/util.js';

/** The "kind" event editors use for a group target (objects use their type, system targets their id). */
export const GROUP_KIND = '#group';

export function objectGroupList(project) {
  return (project && Array.isArray(project.objectGroups) && project.objectGroups) || [];
}

export function getObjectGroup(project, id) {
  if (!id || typeof id !== 'string') return null;
  return objectGroupList(project).find((g) => g.id === id) || null;
}

export function isGroupRef(project, id) {
  return !!getObjectGroup(project, id);
}

/** Object definitions that belong to a group, in project order. */
export function groupMemberDefs(project, groupId) {
  return Object.values(project.objects).filter((o) => Array.isArray(o.groups) && o.groups.includes(groupId));
}

/** Groups an object belongs to (in the project's group order). */
export function groupsOfObject(project, def) {
  const ids = new Set((def && def.groups) || []);
  return objectGroupList(project).filter((g) => ids.has(g.id));
}

export function groupLabel(g) {
  return `Group: ${g.name}`;
}

/** A color for a new group: the first palette color no group uses yet. */
export function nextGroupColor(project) {
  const used = new Set(objectGroupList(project).map((g) => String(g.color || '').toLowerCase()));
  return OBJECT_GROUP_COLORS.find((c) => !used.has(c)) || OBJECT_GROUP_COLORS[objectGroupList(project).length % OBJECT_GROUP_COLORS.length];
}

/**
 * Does a condition or action fit an object group? Anything for "any object" does. Type-specific ones (such as
 * "Play an animation" for Actives) fit when every member is of that type, and movement-specific ones when
 * every member has that movement.
 */
export function defFitsGroup(project, def, groupId) {
  const t = def.target;
  if (typeof t === 'string' && t !== 'object' && t !== 'movement') return false;
  const members = groupMemberDefs(project, groupId);
  if (Array.isArray(t) && !(members.length && members.every((m) => t.includes(m.type)))) return false;
  if (def.movement && !(members.length && members.every((m) => m.movement && m.movement.type === def.movement))) return false;
  return true;
}

/** Alterable value / text names a group's members share, for the letter pickers ({ A: 'Health' }). */
export function groupValueNames(project, groupId, field = 'valueNames') {
  const out = {};
  const members = groupMemberDefs(project, groupId);
  for (const m of members) {
    for (const [k, v] of Object.entries(m[field] || {})) {
      if (!v) continue;
      if (out[k] === undefined) out[k] = v;
      else if (String(out[k]).toLowerCase() !== String(v).toLowerCase() && !String(out[k]).split(' / ').includes(v)) out[k] = `${out[k]} / ${v}`;
    }
  }
  return out;
}

/** A stand-in "owner" for describe/param code: the group's name plus the value names of its members. */
export function groupOwner(project, groupId) {
  const g = getObjectGroup(project, groupId);
  if (!g) return null;
  const anims = [];
  for (const m of groupMemberDefs(project, groupId)) {
    for (const a of (m.props && m.props.animations) || []) if (a && a.name && !anims.some((x) => x.name.toLowerCase() === String(a.name).toLowerCase())) anims.push({ name: a.name });
  }
  return { id: g.id, name: g.name, isGroup: true, type: GROUP_KIND, valueNames: groupValueNames(project, groupId), stringNames: groupValueNames(project, groupId, 'stringNames'), props: { animations: anims }, values: {}, strings: {} };
}

/** Why a name can't be used for an object group (or null if it can). Group and object names must differ. */
export function objectGroupNameProblem(project, name, exceptId = null) {
  const n = String(name || '').trim();
  if (!n) return 'Please type a name.';
  if (n.includes('"')) return 'Names can\'t contain double quotes.';
  const low = n.toLowerCase();
  if (objectGroupList(project).some((g) => g.id !== exceptId && String(g.name).toLowerCase() === low)) return 'Another object group already has that name.';
  if (Object.values(project.objects).some((o) => o.name.toLowerCase() === low)) return 'An object already has that name.';
  return null;
}

export function uniqueGroupName(project, base = 'Group') {
  let name = base;
  for (let n = 2; objectGroupNameProblem(project, name); n++) name = `${base} ${n}`;
  return name;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function exprKeysOf(kind, line) {
  const def = kind === 'condition' ? registry.conditions.get(line.code) : registry.actions.get(line.code);
  const params = line.params || {};
  return def ? (def.params || []).filter((p) => p.type === 'expr' || p.type === 'sexpr').map((p) => p.key) : Object.keys(params);
}

/** Every condition and action in the project (frames, then objects' own events): fn(line, kind, event, holder, holderKind). */
function eachLine(project, fn) {
  for (const { kind: hk, holder, events } of eventHolders(project)) {
    walkEvents(events, (item) => {
      if (item.type !== 'event') return;
      for (const c of item.conditions || []) fn(c, 'condition', item, holder, hk);
      for (const a of item.actions || []) fn(a, 'action', item, holder, hk);
    });
  }
}

/**
 * How much the events use a group: { events, lines, expressions, members, frames }. `lines` counts conditions
 * and actions that belong to the group or name it as a parameter; `expressions` counts lines whose
 * expressions name it, such as Count("Enemies"); `events` counts the events that do either.
 */
export function objectGroupUsage(project, groupId) {
  const g = getObjectGroup(project, groupId);
  const re = g ? new RegExp(`\\(\\s*"(?:group:\\s*)?${escapeRe(g.name)}"\\s*[,)]`, 'i') : null;
  const events = new Set();
  const frames = new Set();
  let lines = 0;
  let expressions = 0;
  eachLine(project, (line, kind, ev, f, hk) => {
    const direct = line.objectId === groupId || Object.values(line.params || {}).some((v) => v === groupId);
    const params = line.params || {};
    const named = !!re && exprKeysOf(kind, line).some((k) => typeof params[k] === 'string' && re.test(params[k]));
    if (direct) lines++;
    if (named) expressions++;
    if (direct || named) {
      events.add(ev.id);
      if (hk === 'frame') frames.add(f.id);
    }
  });
  return { events: events.size, lines, expressions, frames: frames.size, members: groupMemberDefs(project, groupId).length };
}

/** Add a group to the project (mutates it) and return it. */
export function addObjectGroup(project, { name, color, icon } = {}) {
  const g = newObjectGroup(uniqueGroupName(project, String(name || '').trim() || 'Group'), color || nextGroupColor(project));
  if (icon) g.icon = Array.from(String(icon).trim()).slice(0, 2).join('');
  if (!g.icon) delete g.icon;
  if (!Array.isArray(project.objectGroups)) project.objectGroups = [];
  project.objectGroups.push(g);
  return g;
}

/**
 * Rename a group (mutates the project). Events refer to groups by id, so they keep working; expressions that
 * use the name, such as Count("Old") or "Group: Old", are updated. Returns how many parameters changed.
 */
export function renameObjectGroupIn(project, groupId, newName) {
  const g = getObjectGroup(project, groupId);
  if (!g) return 0;
  const old = g.name;
  const name = String(newName).trim();
  g.name = name;
  if (old === name) return 0;
  const re = new RegExp(`(\\(\\s*)"(group:\\s*)?${escapeRe(old)}"(?=\\s*[,)])`, 'gi');
  const safe = name.replace(/"/g, '');
  let changed = 0;
  eachLine(project, (line, kind) => {
    const params = line.params || {};
    for (const k of exprKeysOf(kind, line)) {
      const v = params[k];
      if (typeof v !== 'string' || !v.includes('"')) continue;
      const next = v.replace(re, (m, open, prefix) => `${open}"${prefix || ''}${safe}"`);
      if (next !== v) {
        params[k] = next;
        changed++;
      }
    }
  });
  return changed;
}

/**
 * Remove an id from every event: lines that belong to it or need it as a parameter go, optional parameters
 * such as "relative to" are cleared, and it leaves the frames' extra columns. Returns how many lines went.
 */
export function removeRefsFromEvents(project, id) {
  let lines = 0;
  // Extra columns of frames and of objects' own event lists.
  for (const holder of [...project.frames, ...Object.values(project.objects)]) {
    if (!Array.isArray(holder.extraObjects)) continue;
    holder.extraObjects = holder.extraObjects.filter((x) => x !== id);
    if (!project.frames.includes(holder) && !holder.extraObjects.length) delete holder.extraObjects;
  }
  for (const { events } of eventHolders(project)) {
    walkEvents(events, (item) => {
      if (item.type !== 'event') return;
      const keep = (kind) => (line) => {
        if (line.objectId === id) {
          lines++;
          return false;
        }
        const def = kind === 'condition' ? registry.conditions.get(line.code) : registry.actions.get(line.code);
        for (const [k, v] of Object.entries(line.params || {})) {
          if (v !== id) continue;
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
  return lines;
}

/** Delete a group (mutates the project): memberships, and the event lines that use it. Returns { lines }. */
export function removeObjectGroupFromProject(project, groupId) {
  project.objectGroups = objectGroupList(project).filter((g) => g.id !== groupId);
  if (!project.objectGroups.length) delete project.objectGroups;
  for (const o of Object.values(project.objects)) {
    if (!Array.isArray(o.groups)) continue;
    o.groups = o.groups.filter((id) => id !== groupId);
    if (!o.groups.length) delete o.groups;
  }
  return { lines: removeRefsFromEvents(project, groupId) };
}

/** Put an object in a group, or take it out (mutates the project). */
export function setMembership(project, defId, groupId, member) {
  const def = project.objects[defId];
  if (!def || !getObjectGroup(project, groupId)) return false;
  const list = Array.isArray(def.groups) ? def.groups.filter((id) => id !== groupId) : [];
  if (member) list.push(groupId);
  if (list.length) def.groups = list;
  else delete def.groups;
  return true;
}

/** Object groups the events of a frame use (as a line's object or as a parameter), in first-use order. */
export function frameGroupIds(project, frame) {
  const ids = [];
  const add = (v) => {
    if (typeof v === 'string' && !ids.includes(v) && isGroupRef(project, v)) ids.push(v);
  };
  walkEvents(frame.events, (item) => {
    if (item.type !== 'event') return;
    for (const line of [...item.conditions, ...item.actions]) {
      add(line.objectId);
      for (const v of Object.values(line.params || {})) add(v);
    }
  });
  for (const id of frame.extraObjects || []) add(id);
  return ids;
}
