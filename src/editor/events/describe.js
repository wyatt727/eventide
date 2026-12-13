// Human-readable text for conditions and actions. Pure functions (no DOM): they take the project and return
// strings, so they also run in Node tests.
import { registry, SYSTEM_TARGETS, SELF_REF, SELF_NAME, eventHolders } from '../../runtime/index.js';
import { walkEvents } from '../../runtime/util.js';
import { keyLabel } from '../ui/widgets.js';
import { GROUP_KIND, getObjectGroup, groupLabel, groupOwner } from '../object-groups.js';

const SYSTEM_BY_ID = new Map(SYSTEM_TARGETS.map((t) => [t.id, t]));
export const BACKDROP_REF = '#backdrop';

// "Self" in an object's own events: the object whose events are being shown or described. The event editor
// sets it when it switches sheets; code describing another object's lines passes that object to withSelfOwner.
let selfOwner = null;

/** Set the object "Self" stands for (an object definition, or null in frame events). */
export function setSelfOwner(def) {
  selfOwner = def || null;
}

/** The object "Self" stands for right now (or null). */
export function getSelfOwner() {
  return selfOwner;
}

/** Run fn with "Self" standing for `def`, then put the old owner back. */
export function withSelfOwner(def, fn) {
  const outer = selfOwner;
  selfOwner = def || null;
  try {
    return fn();
  } finally {
    selfOwner = outer;
  }
}

/** The object "Self" means, taken fresh from `project` (the owner may be from an older copy of the project). */
function selfDef(project) {
  if (!selfOwner) return null;
  return (project && project.objects[selfOwner.id]) || selfOwner;
}

const DIR_NAMES = { 0: 'right', 4: 'up-right', 8: 'up', 12: 'up-left', 16: 'left', 20: 'down-left', 24: 'down', 28: 'down-right' };
const OP_TEXT = { '=': '=', '==': '=', '!=': '≠', '<>': '≠', '<': '<', '<=': '≤', '>': '>', '>=': '≥' };

/** Name of an event target: a system target ("Timer"), an object ("Hero") or an object group ("Group: Enemies"). */
export function targetName(project, objectId) {
  if (objectId === SELF_REF) return SELF_NAME;
  const sys = SYSTEM_BY_ID.get(objectId);
  if (sys) return sys.name;
  const def = project && project.objects[objectId];
  if (def) return def.name;
  const g = project && getObjectGroup(project, objectId);
  return g ? groupLabel(g) : '(missing object)';
}

/** The registry "type or target" a condition/action list is filtered by (GROUP_KIND for an object group). */
export function targetKind(project, objectId) {
  if (SYSTEM_BY_ID.has(objectId)) return objectId;
  if (objectId === SELF_REF) {
    const owner = selfDef(project);
    return owner ? owner.type : null;
  }
  const def = project && project.objects[objectId];
  if (def) return def.type;
  return project && getObjectGroup(project, objectId) ? GROUP_KIND : null;
}

/** The object a condition/action belongs to, for value names and the like (a stand-in for a group). */
export function lineOwner(project, objectId) {
  if (objectId === SELF_REF) return selfDef(project);
  return (project && project.objects[objectId]) || (project && groupOwner(project, objectId)) || null;
}

export function isSystemTarget(id) {
  return SYSTEM_BY_ID.has(id);
}

/** Find a group by id anywhere in the project (groups are referenced by id). */
export function findGroup(project, id) {
  let found = null;
  for (const { events } of project ? eventHolders(project) : []) {
    walkEvents(events, (item) => {
      if (!found && item.type === 'group' && item.id === id) found = item;
    });
    if (found) break;
  }
  return found;
}

function objectRefName(project, ref) {
  if (!ref) return '';
  if (ref === BACKDROP_REF) return 'backdrop obstacles';
  if (ref === SELF_REF) return SELF_NAME;
  const def = project.objects[ref];
  if (def) return def.name;
  const g = getObjectGroup(project, ref);
  if (g) return groupLabel(g);
  // Old or hand-written projects may name the object instead of using its id.
  const low = String(ref).toLowerCase();
  const byName = Object.values(project.objects).find((o) => o.name.toLowerCase() === low);
  return byName ? byName.name : `${ref} (missing)`;
}

export function dirText(v) {
  const s = String(v ?? '').trim();
  if (/^-?\d+$/.test(s)) {
    const n = ((Number(s) % 32) + 32) % 32;
    return DIR_NAMES[n] ? `${n} (${DIR_NAMES[n]})` : String(n);
  }
  return s || '0';
}

/** Display text for one parameter value. `owner` is the object the condition/action belongs to (or null). */
export function paramText(project, param, value, owner = null) {
  const v = value === undefined ? param.default : value;
  switch (param.type) {
    case 'op':
      return OP_TEXT[v] || String(v ?? '=');
    case 'choice': {
      const opt = (param.options || []).find((o) => (Array.isArray(o) ? o[0] : o) === v);
      if (!opt) return String(v ?? '');
      const label = Array.isArray(opt) ? opt[1] : opt;
      return (param.options || []).every((o) => Array.isArray(o) && /^[=!<>]+$/.test(o[0])) ? OP_TEXT[v] || label : label;
    }
    case 'bool':
      return v ? ` (${String(param.label || param.key).toLowerCase()})` : '';
    case 'key':
      return keyLabel(v);
    case 'dir':
      return dirText(v);
    case 'letter': {
      const s = String(v ?? 'A');
      const name = owner && owner.valueNames && owner.valueNames[s.toUpperCase()];
      if (/^[A-Za-z]$/.test(s)) return name ? `${s.toUpperCase()} (${name})` : s.toUpperCase();
      return s;
    }
    case 'sletter': {
      const s = String(v ?? 'A');
      const name = owner && owner.stringNames && owner.stringNames[s.toUpperCase()];
      return name ? `${s.toUpperCase()} (${name})` : s.toUpperCase();
    }
    case 'object':
    case 'collider':
      return v ? objectRefName(project, v) : '(choose an object)';
    case 'objectOptional':
      return v ? ` relative to ${objectRefName(project, v)}` : '';
    case 'frame': {
      if (v === undefined || v === null || v === '') return '(choose a frame)';
      const byId = project.frames.find((f) => f.id === v);
      if (byId) return byId.name;
      const low = String(v).toLowerCase();
      const byName = project.frames.find((f) => f.name.toLowerCase() === low);
      if (byName) return byName.name;
      if (/^\d+$/.test(String(v))) {
        const f = project.frames[Number(v) - 1];
        return f ? f.name : `frame ${v} (missing)`;
      }
      return `${v} (missing)`;
    }
    case 'group': {
      if (!v) return '(choose a group)';
      const g = findGroup(project, v);
      return g ? g.name : `${v} (missing)`;
    }
    case 'sound': {
      if (!v) return '(choose a sound)';
      const snd = project.assets && project.assets.sounds && project.assets.sounds[v];
      return snd ? snd.name : `${v} (missing)`;
    }
    case 'global':
    case 'gstring':
    case 'anim':
    case 'color':
      return String(v ?? '');
    default:
      return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

function fillTemplate(project, def, item) {
  const owner = lineOwner(project, item.objectId);
  const params = item.params || {};
  const byKey = new Map((def.params || []).map((p) => [p.key, p]));
  const tpl = def.text || def.name || def.code;
  return tpl.replace(/\{(\w+)\}/g, (m, key) => {
    if (key === 'obj') return targetName(project, item.objectId);
    const p = byKey.get(key);
    if (!p) return params[key] !== undefined ? String(params[key]) : m;
    return paramText(project, p, params[key], owner);
  });
}

/** Text of a condition without the NOT / disabled markers. */
export function conditionText(project, cond) {
  const def = registry.conditions.get(cond.code);
  if (!def) return `Unknown condition "${cond.code}" (is an extension missing?)`;
  return fillTemplate(project, def, cond);
}

export function actionText(project, act) {
  const def = registry.actions.get(act.code);
  if (!def) return `Unknown action "${act.code}" (is an extension missing?)`;
  return fillTemplate(project, def, act);
}

/** Full one-line description: "NOT Hero is on the ground", "(off) Every 1 seconds". */
export function describeCondition(project, cond) {
  return `${cond.disabled ? '(off) ' : ''}${cond.negate ? 'NOT ' : ''}${conditionText(project, cond)}`;
}

export function describeAction(project, act, { withTarget = false } = {}) {
  const text = actionText(project, act);
  return `${act.disabled ? '(off) ' : ''}${withTarget ? `${targetName(project, act.objectId)}: ` : ''}${text}`;
}

/** A whole event as plain text (used for tooltips, the list view and copy-as-text). */
export function describeEvent(project, ev) {
  const conds = ev.conditions.map((c) => describeCondition(project, c));
  const acts = ev.actions.map((a) => describeAction(project, a, { withTarget: true }));
  return `If ${conds.join(' and ') || '(no conditions)'}\nThen ${acts.join('; ') || '(no actions)'}`;
}

/** Plain-text dump of an event tree, one line per item. */
export function describeTree(project, items, depth = 0) {
  const out = [];
  const pad = '  '.repeat(depth);
  for (const it of items) {
    if (it.type === 'comment') out.push(`${pad}// ${it.text}`);
    else if (it.type === 'group') {
      out.push(`${pad}Group "${it.name}"${it.active === false ? ' (inactive at start)' : ''}`);
      out.push(...describeTree(project, it.events, depth + 1));
    } else {
      out.push(`${pad}${it.enabled === false ? '(off) ' : ''}If ${it.conditions.map((c) => describeCondition(project, c)).join(' and ') || '(no conditions)'}`);
      for (const a of it.actions) out.push(`${pad}  -> ${describeAction(project, a, { withTarget: true })}`);
    }
  }
  return out;
}
