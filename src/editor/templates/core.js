// Event templates: save a group of events once, insert it into any project later.
// Pure functions (no DOM, no app state) so the Node tests can check capture, remapping and insertion.
//
// A template is a copy of the rows with every object they mention turned into a named ROLE
// ("@role:r1" in objectId and object parameters; expressions keep the role's name, as in X("Player")).
// Object groups the rows use become group roles the same way ("@ogroup:og1"; expressions keep the group's
// name, as in Count("Enemies")). Alterable values and texts, flags, globals, frames, sounds and outside event
// groups the rows use are listed next to the rows so inserting can match them by name (or create them).
import {
  registry, SYSTEM_TARGET_IDS, newObjectDef, newFrame, newSoundAsset, newGroup, newComment, newEvent, newCondition, newAction,
  newObjectGroup, OBJECT_GROUP_COLORS, eventHolders,
} from '../../runtime/index.js';
import { tokenize } from '../../runtime/expr.js';
import { uid, deepClone, walkEvents, closestName, LETTERS } from '../../runtime/util.js';

export const TEMPLATE_FORMAT = 'eventide-template';
export const LIBRARY_FORMAT = 'eventide-template-library';
export const TEMPLATE_VERSION = 1;
export const TEMPLATE_EXT = '.eventide-template.json';

const ROLE = '@role:';
const FRAME = '@frame:';
const SOUND = '@sound:';
const GROUP = '@group:';
const OGROUP = '@ogroup:';
const BACKDROP_REF = '#backdrop';

const OBJECT_PARAMS = new Set(['object', 'collider', 'objectOptional']);
const EXPR_PARAMS = new Set(['expr', 'sexpr', 'dir']);
const FLAG_CODES = new Set(['flag_is_on', 'flag_on', 'flag_off', 'flag_toggle']);

export const roleRef = (key) => `${ROLE}${key}`;
export const isRoleRef = (v) => typeof v === 'string' && v.startsWith(ROLE);
const roleKeyOf = (v) => (isRoleRef(v) ? v.slice(ROLE.length) : null);
export const objectGroupRef = (key) => `${OGROUP}${key}`;
export const isObjectGroupRef = (v) => typeof v === 'string' && v.startsWith(OGROUP);
const ogKeyOf = (v) => (isObjectGroupRef(v) ? v.slice(OGROUP.length) : null);
const GROUP_PREFIX = /^group:\s*/i;

// ---------------------------------------------------------------- expressions
/** Where a quoted text token ends (one past its closing quote). */
function strEnd(src, pos) {
  const q = src[pos];
  let j = pos + 1;
  while (j < src.length && src[j] !== q) j += src[j] === '\\' ? 2 : 1;
  return j + 1;
}

function quote(text, q = '"') {
  return q + String(text).replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), `\\${q}`) + q;
}

/** Expression functions whose first argument (and for Distance, every argument) is an object name. */
function objectFunction(name) {
  const def = registry.expressions.get(String(name).toLowerCase());
  if (!def || typeof def.args !== 'string') return null;
  const args = def.args.split(',').map((s) => s.trim());
  if (!/^"Object/.test(args[0] || '')) return null;
  return {
    objectArgs: args.map((a, i) => (/^"Object/.test(a) ? i : -1)).filter((i) => i >= 0),
    letterArg: ['value', 'alttext'].includes(def.name.toLowerCase()) ? 1 : -1,
    textLetters: def.name.toLowerCase() === 'alttext',
    flagArg: def.name.toLowerCase() === 'flag' ? 1 : -1,
  };
}

/** Argument token ranges of the call whose "(" is toks[open]: [[from, to), ...] and the index of ")". */
function callArgs(toks, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'eof') break;
    if (t.k === 'op' && t.v === '(') depth++;
    else if (t.k === 'op' && t.v === ')') {
      if (depth === 0) {
        if (i > start || args.length) args.push([start, i]);
        return { args, close: i };
      }
      depth--;
    } else if (t.k === 'op' && t.v === ',' && depth === 0) {
      args.push([start, i]);
      start = i + 1;
    }
  }
  return { args, close: toks.length - 1 };
}

/**
 * Visit every object name, alterable letter, flag number and global an expression refers to.
 * visit(ref) may return a replacement text (written back with the same quotes); returns the new source.
 * ref: { kind: 'object', name } | { kind: 'letter', object, letter, text } | { kind: 'flag', object, n }
 *    | { kind: 'global', name, text } | { kind: 'bare', name }
 */
export function visitExpression(src, visit) {
  const s = String(src ?? '');
  let toks;
  try {
    toks = tokenize(s);
  } catch {
    return s;
  }
  const edits = [];
  const literal = (range) => (range && range[1] - range[0] === 1 ? toks[range[0]] : null);
  const replaceStr = (tok, text) => {
    if (text === undefined || text === null || text === tok.v) return;
    edits.push({ from: tok.pos, to: strEnd(s, tok.pos), text: quote(text, s[tok.pos]) });
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== 'id') continue;
    const next = toks[i + 1];
    const isCall = next && next.k === 'op' && next.v === '(';
    const low = t.v.toLowerCase();
    if (!isCall) {
      const prev = toks[i - 1];
      if (prev && prev.k === 'op' && prev.v === '.') continue;
      if (['and', 'or', 'not', 'mod', 'pi', 'true', 'false'].includes(low)) continue;
      const r = visit({ kind: 'bare', name: t.v });
      if (r !== undefined && r !== null && r !== t.v) edits.push({ from: t.pos, to: t.pos + t.v.length, text: r });
      continue;
    }
    const { args } = callArgs(toks, i + 1);
    if (low === 'global' || low === 'globaltext') {
      const a = literal(args[0]);
      if (a && a.k === 'str') replaceStr(a, visit({ kind: 'global', name: a.v, text: low === 'globaltext' }));
      continue;
    }
    const of = objectFunction(t.v);
    if (!of) continue;
    const first = literal(args[0]);
    const objectName = first && first.k === 'str' ? first.v : null;
    for (const ai of of.objectArgs) {
      const a = literal(args[ai]);
      if (a && a.k === 'str') replaceStr(a, visit({ kind: 'object', name: a.v }));
    }
    if (of.letterArg >= 0 && objectName !== null) {
      const a = literal(args[of.letterArg]);
      if (a && a.k === 'str') replaceStr(a, visit({ kind: 'letter', object: objectName, letter: a.v, text: of.textLetters }));
    }
    if (of.flagArg >= 0 && objectName !== null) {
      const a = literal(args[of.flagArg]);
      if (a && a.k === 'num') visit({ kind: 'flag', object: objectName, n: a.v });
    }
  }
  if (!edits.length) return s;
  let out = s;
  for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

// ---------------------------------------------------------------- walking conditions and actions
/** Every condition and action in a tree: fn(line, kind, def) with kind 'condition' | 'action'. */
function forEachLine(items, fn) {
  walkEvents(items, (item) => {
    if (item.type !== 'event') return;
    for (const c of item.conditions || []) fn(c, 'condition', registry.conditions.get(c.code));
    for (const a of item.actions || []) fn(a, 'action', registry.actions.get(a.code));
  });
}

/** The parameter definition list of a line, plus guesses for parameters an unknown (extension) line has. */
function paramDefs(line, def) {
  const known = new Map(((def && def.params) || []).map((p) => [p.key, p]));
  const out = [];
  for (const key of Object.keys(line.params || {})) out.push({ key, def: known.get(key) || null });
  return out;
}

function letterOf(def, ref) {
  const s = String(ref ?? 'A');
  if (/^[A-Za-z]$/.test(s)) return s.toUpperCase();
  const low = s.toLowerCase();
  for (const [k, v] of Object.entries((def && def.valueNames) || {})) if (String(v).toLowerCase() === low) return k;
  return null;
}

function byName(list, name) {
  const low = String(name).toLowerCase();
  return (list || []).find((x) => String(x.name).toLowerCase() === low) || null;
}

function findObjectByName(project, name) {
  const low = String(name).toLowerCase();
  return Object.values(project.objects).find((o) => String(o.name).toLowerCase() === low) || null;
}

function objectGroupsOf(project) {
  return (project && Array.isArray(project.objectGroups) && project.objectGroups) || [];
}

/** An object group by name ("Enemies" or "Group: Enemies"); objects with that name win, as at runtime. */
function findObjectGroupByName(project, name) {
  const n = String(name ?? '').trim();
  if (!n || findObjectByName(project, n)) return null;
  const low = n.toLowerCase();
  const plain = n.replace(GROUP_PREFIX, '').toLowerCase();
  return objectGroupsOf(project).find((g) => String(g.name).toLowerCase() === low) || objectGroupsOf(project).find((g) => String(g.name).toLowerCase() === plain) || null;
}

function findGroupAnywhere(project, id) {
  for (const f of eventHolders(project)) {
    let found = null;
    walkEvents(f.events, (it) => {
      if (!found && it.type === 'group' && it.id === id) found = it;
    });
    if (found) return found;
  }
  return null;
}

// ---------------------------------------------------------------- capture
/**
 * Make a template from event items (normally one group). opts: { name, description }.
 * Every object the rows refer to becomes a role named after the object.
 */
export function captureTemplate(project, items, { name = '', description = '' } = {}) {
  const list = deepClone(Array.isArray(items) ? items : [items]);
  const roles = new Map(); // object id -> role
  const roleOf = (objectId) => {
    if (!roles.has(objectId)) {
      const def = project.objects[objectId];
      roles.set(objectId, { key: `r${roles.size + 1}`, name: def.name, type: def.type, values: [], strings: [], flags: [] });
    }
    return roles.get(objectId);
  };
  const isObject = (v) => typeof v === 'string' && !!project.objects[v];
  const ogroups = new Map(); // object group id -> group role
  const groupById = (v) => (typeof v === 'string' && objectGroupsOf(project).find((g) => g.id === v)) || null;
  const ogOf = (g) => {
    if (!ogroups.has(g.id)) {
      const entry = { key: `og${ogroups.size + 1}`, name: g.name, members: [] };
      if (g.color) entry.color = g.color;
      if (g.icon) entry.icon = g.icon;
      ogroups.set(g.id, entry);
    }
    return ogroups.get(g.id);
  };
  const addValue = (objectId, ref, text) => {
    const def = project.objects[objectId];
    if (!def) return;
    const role = roleOf(objectId);
    if (text) {
      const letter = String(ref ?? 'A').toUpperCase();
      if (!/^[A-Z]$/.test(letter) || role.strings.some((v) => v.letter === letter)) return;
      role.strings.push({ letter, name: (def.stringNames && def.stringNames[letter]) || '', value: def.strings[letter] ?? '' });
      return;
    }
    const letter = letterOf(def, ref);
    if (!letter) {
      // A name the object doesn't have yet: keep it so inserting creates it.
      if (!role.values.some((v) => v.name.toLowerCase() === String(ref).toLowerCase())) role.values.push({ letter: null, name: String(ref), value: 0 });
      return;
    }
    if (role.values.some((v) => v.letter === letter)) return;
    role.values.push({ letter, name: (def.valueNames && def.valueNames[letter]) || '', value: def.values[letter] ?? 0 });
  };
  const addFlag = (objectId, n) => {
    const v = Number(n);
    if (!project.objects[objectId] || !Number.isInteger(v)) return;
    const role = roleOf(objectId);
    if (!role.flags.includes(v)) role.flags.push(v);
  };
  const globals = { values: [], strings: [] };
  const addGlobal = (gname, text) => {
    const bucket = text ? globals.strings : globals.values;
    if (byName(bucket, gname)) return;
    const src = byName(text ? project.globals.strings : project.globals.values, gname);
    bucket.push({ name: src ? src.name : String(gname), value: src ? src.value : text ? '' : 0 });
  };
  const frames = [];
  const sounds = [];
  const groupRefs = [];
  const inside = new Set();
  walkEvents(list, (it) => inside.add(it.id));

  const scanExpr = (src) => {
    visitExpression(src, (ref) => {
      if (ref.kind === 'object') {
        const def = findObjectByName(project, ref.name);
        if (def) roleOf(def.id);
        else {
          const g = findObjectGroupByName(project, ref.name);
          if (g) ogOf(g);
        }
      } else if (ref.kind === 'letter') {
        const def = findObjectByName(project, ref.object);
        if (def) addValue(def.id, ref.letter, ref.text);
      } else if (ref.kind === 'flag') {
        const def = findObjectByName(project, ref.object);
        if (def) addFlag(def.id, ref.n);
      } else if (ref.kind === 'global') {
        addGlobal(ref.name, ref.text);
      } else if (ref.kind === 'bare') {
        if (byName(project.globals.values, ref.name)) addGlobal(ref.name, false);
      }
      return undefined;
    });
  };

  // Pass 1: find roles and everything they use; swap ids for placeholders.
  forEachLine(list, (line, kind, def) => {
    const owner = project.objects[line.objectId] ? line.objectId : null;
    if (owner) line.objectId = roleRef(roleOf(owner).key);
    else if (groupById(line.objectId)) line.objectId = objectGroupRef(ogOf(groupById(line.objectId)).key);
    for (const { key, def: pdef } of paramDefs(line, def)) {
      const v = line.params[key];
      const type = pdef ? pdef.type : null;
      if (OBJECT_PARAMS.has(type) || (!type && isObject(v))) {
        if (isObject(v)) line.params[key] = roleRef(roleOf(v).key);
        else if (groupById(v)) line.params[key] = objectGroupRef(ogOf(groupById(v)).key);
        else if (typeof v === 'string' && v && v !== BACKDROP_REF) {
          const d = findObjectByName(project, v);
          const g = d ? null : findObjectGroupByName(project, v);
          if (d) line.params[key] = roleRef(roleOf(d.id).key);
          else if (g) line.params[key] = objectGroupRef(ogOf(g).key);
        }
      } else if (type === 'letter' || type === 'sletter') {
        if (owner) addValue(owner, v ?? pdef.default, type === 'sletter');
      } else if (type === 'global' || type === 'gstring') {
        addGlobal(v ?? pdef.default ?? 'A', type === 'gstring');
      } else if (type === 'frame') {
        const f = project.frames.find((x) => x.id === v);
        if (f) {
          let entry = frames.find((x) => x.name === f.name);
          if (!entry) frames.push((entry = { key: `f${frames.length + 1}`, name: f.name }));
          line.params[key] = `${FRAME}${entry.key}`;
        }
      } else if (type === 'sound') {
        const snd = project.assets && project.assets.sounds && project.assets.sounds[v];
        if (snd) {
          let entry = sounds.find((x) => x.name === snd.name);
          if (!entry) {
            entry = { key: `s${sounds.length + 1}`, name: snd.name, kind: snd.kind || 'synth' };
            if (entry.kind === 'synth' && snd.synth) entry.synth = deepClone(snd.synth);
            sounds.push(entry);
          }
          line.params[key] = `${SOUND}${entry.key}`;
        }
      } else if (type === 'group') {
        if (v && !inside.has(v)) {
          const g = findGroupAnywhere(project, v);
          let entry = groupRefs.find((x) => x.name === (g ? g.name : String(v)));
          if (!entry) groupRefs.push((entry = { key: `g${groupRefs.length + 1}`, name: g ? g.name : String(v) }));
          line.params[key] = `${GROUP}${entry.key}`;
        }
      } else if (EXPR_PARAMS.has(type) || (!type && typeof v === 'string' && v.includes('('))) {
        if (typeof v === 'string') scanExpr(v);
      }
      if (FLAG_CODES.has(line.code) && key === 'flag' && owner && /^\s*\d+\s*$/.test(String(v))) addFlag(owner, Number(v));
    }
  });

  // Which roles were in each group, so inserting can put the objects it makes into the group too.
  for (const [gid, entry] of ogroups) {
    for (const [objectId, role] of roles) {
      const def = project.objects[objectId];
      if (def && Array.isArray(def.groups) && def.groups.includes(gid)) entry.members.push(role.key);
    }
  }
  const now = new Date().toISOString();
  const roleList = [...roles.values()];
  for (const r of roleList) {
    r.values.sort((a, b) => String(a.letter || '~').localeCompare(String(b.letter || '~')));
    r.strings.sort((a, b) => a.letter.localeCompare(b.letter));
    r.flags.sort((a, b) => a - b);
  }
  return {
    format: TEMPLATE_FORMAT,
    version: TEMPLATE_VERSION,
    id: uid('tpl'),
    name: String(name || (list.length === 1 && list[0].type === 'group' ? list[0].name : 'Template')).trim(),
    description: String(description || ''),
    createdAt: now,
    updatedAt: now,
    roles: roleList,
    globals,
    frames,
    sounds,
    groupRefs,
    objectGroups: [...ogroups.values()],
    events: list,
  };
}

/** Rename roles: { r1: 'Hero' }. Expressions that use the old names follow. Returns a new template. */
export function renameRoles(template, names) {
  const t = deepClone(template);
  const map = new Map();
  for (const r of t.roles) {
    const n = names && names[r.key] !== undefined ? String(names[r.key]).trim() : r.name;
    if (n && n !== r.name) map.set(r.name.toLowerCase(), n);
    if (n) r.name = n;
  }
  if (!map.size) return t;
  rewriteExpressions(t.events, (ref) => {
    if (ref.kind === 'object') return map.get(ref.name.toLowerCase());
    return undefined;
  });
  return t;
}

/** Rewrite every expression parameter in a tree with visitExpression. */
function rewriteExpressions(items, visit) {
  forEachLine(items, (line, kind, def) => {
    for (const { key, def: pdef } of paramDefs(line, def)) {
      const v = line.params[key];
      if (typeof v !== 'string') continue;
      const type = pdef ? pdef.type : null;
      if (EXPR_PARAMS.has(type) || (!type && v.includes('('))) line.params[key] = visitExpression(v, (ref) => visit(ref, line));
    }
  });
}

// ---------------------------------------------------------------- what a template uses
/** Lines (condition/action names) that use a role, for the mapping step and type checks. */
export function roleUsage(template, key) {
  const ref = roleRef(key);
  const lines = [];
  forEachLine(template.events, (line, kind, def) => {
    if (line.objectId === ref) lines.push({ kind, code: line.code, name: def ? def.name : line.code, def });
  });
  return lines;
}

/** How many lines use an object group role (as their object, a parameter or by name in an expression). */
export function objectGroupRoleUsage(template, key) {
  const ref = objectGroupRef(key);
  const og = (template.objectGroups || []).find((g) => g.key === key);
  const names = og ? [og.name.toLowerCase(), `group: ${og.name.toLowerCase()}`] : [];
  let n = 0;
  forEachLine(template.events, (line, kind, def) => {
    let uses = line.objectId === ref || Object.values(line.params || {}).some((v) => v === ref);
    if (!uses && names.length) {
      for (const { key: k, def: pdef } of paramDefs(line, def)) {
        const v = line.params[k];
        const type = pdef ? pdef.type : null;
        if (typeof v !== 'string' || !(EXPR_PARAMS.has(type) || (!type && v.includes('(')))) continue;
        visitExpression(v, (r) => {
          if (r.kind === 'object' && names.includes(String(r.name).trim().toLowerCase())) uses = true;
          return undefined;
        });
      }
    }
    if (uses) n++;
  });
  return n;
}

/** Names of lines that don't work on an object of `type` (empty when everything fits). */
export function incompatibleLines(template, key, type) {
  const bad = new Set();
  for (const u of roleUsage(template, key)) if (u.def && !registry.appliesTo(u.def, type)) bad.add(u.name);
  return [...bad];
}

/** A one-line summary: "4 events, 2 comments; roles: Player". */
export function templateStats(template) {
  let events = 0;
  let groups = 0;
  let comments = 0;
  walkEvents(template.events, (it) => {
    if (it.type === 'event') events++;
    else if (it.type === 'group') groups++;
    else if (it.type === 'comment') comments++;
  });
  return { events, groups, comments, roles: template.roles.length, objectGroups: (template.objectGroups || []).length };
}

// ---------------------------------------------------------------- validation and files
function str(v, fallback = '') {
  return typeof v === 'string' ? v : v === undefined || v === null ? fallback : String(v);
}

/** Check and tidy a template read from storage or a file. Throws with a plain message when it is not one. */
export function normalizeTemplate(t) {
  if (!t || typeof t !== 'object') throw new Error('This is not an Eventide template.');
  if (t.format && t.format !== TEMPLATE_FORMAT) throw new Error('This file is not an Eventide template.');
  if (!Array.isArray(t.events)) throw new Error('This template has no events in it.');
  const out = {
    format: TEMPLATE_FORMAT,
    version: TEMPLATE_VERSION,
    id: str(t.id) || uid('tpl'),
    name: str(t.name, 'Template').trim() || 'Template',
    description: str(t.description),
    createdAt: str(t.createdAt) || new Date().toISOString(),
    updatedAt: str(t.updatedAt) || str(t.createdAt) || new Date().toISOString(),
    roles: [],
    globals: { values: [], strings: [] },
    frames: [],
    sounds: [],
    groupRefs: [],
    objectGroups: [],
    events: t.events,
  };
  if (t.example) out.example = str(t.example);
  for (const r of Array.isArray(t.roles) ? t.roles : []) {
    if (!r || !r.key) continue;
    out.roles.push({
      key: str(r.key),
      name: str(r.name, r.key).trim() || str(r.key),
      type: str(r.type, 'active'),
      values: (Array.isArray(r.values) ? r.values : []).filter(Boolean).map((v) => ({ letter: v.letter ? str(v.letter).toUpperCase() : null, name: str(v.name), value: Number(v.value) || 0 })),
      strings: (Array.isArray(r.strings) ? r.strings : []).filter((v) => v && v.letter).map((v) => ({ letter: str(v.letter).toUpperCase(), name: str(v.name), value: str(v.value) })),
      flags: (Array.isArray(r.flags) ? r.flags : []).map(Number).filter(Number.isInteger),
    });
  }
  const g = t.globals || {};
  out.globals.values = (Array.isArray(g.values) ? g.values : []).filter((x) => x && x.name).map((x) => ({ name: str(x.name), value: Number(x.value) || 0 }));
  out.globals.strings = (Array.isArray(g.strings) ? g.strings : []).filter((x) => x && x.name).map((x) => ({ name: str(x.name), value: str(x.value) }));
  out.frames = (Array.isArray(t.frames) ? t.frames : []).filter((x) => x && x.key).map((x) => ({ key: str(x.key), name: str(x.name, x.key) }));
  out.sounds = (Array.isArray(t.sounds) ? t.sounds : []).filter((x) => x && x.key).map((x) => {
    const s = { key: str(x.key), name: str(x.name, x.key), kind: str(x.kind, 'synth') };
    if (x.synth && typeof x.synth === 'object') s.synth = x.synth;
    return s;
  });
  out.groupRefs = (Array.isArray(t.groupRefs) ? t.groupRefs : []).filter((x) => x && x.key).map((x) => ({ key: str(x.key), name: str(x.name, x.key) }));
  const roleKeys = new Set(out.roles.map((r) => r.key));
  out.objectGroups = (Array.isArray(t.objectGroups) ? t.objectGroups : []).filter((x) => x && x.key).map((x) => {
    const g = { key: str(x.key), name: str(x.name, x.key).replace(/"/g, '').trim() || str(x.key), members: (Array.isArray(x.members) ? x.members : []).map((m) => str(m)).filter((m) => roleKeys.has(m)) };
    if (typeof x.color === 'string' && /^#[0-9a-f]{6}$/i.test(x.color)) g.color = x.color;
    if (typeof x.icon === 'string' && x.icon.trim()) g.icon = Array.from(x.icon.trim()).slice(0, 2).join('');
    return g;
  });
  // Rows: fill in anything missing the same way project loading does.
  walkEvents(out.events, (item) => {
    item.id = item.id || uid('ev');
    if (item.type === 'event') {
      item.conditions = Array.isArray(item.conditions) ? item.conditions : [];
      item.actions = Array.isArray(item.actions) ? item.actions : [];
      if (item.enabled === undefined) item.enabled = true;
      for (const c of item.conditions) { c.id = c.id || uid('c'); c.params = c.params || {}; }
      for (const a of item.actions) { a.id = a.id || uid('a'); a.params = a.params || {}; }
    } else if (item.type === 'group') {
      item.events = Array.isArray(item.events) ? item.events : [];
      if (item.active === undefined) item.active = true;
      item.name = str(item.name, 'Group');
    } else if (item.type === 'comment') {
      item.text = str(item.text);
    }
  });
  out.events = out.events.filter((it) => it && ['event', 'group', 'comment'].includes(it.type));
  if (!out.events.length) throw new Error('This template has no events in it.');
  return out;
}

/** The text of a single-template file. */
export function templateFile(template) {
  return JSON.stringify(template, null, 2);
}

/** The text of a whole-library file. */
export function libraryFile(templates) {
  return JSON.stringify({ format: LIBRARY_FORMAT, version: TEMPLATE_VERSION, exportedAt: new Date().toISOString(), templates }, null, 2);
}

/** Read a file's text: one template or a whole library. Returns a list of normalized templates. */
export function readTemplateFile(text) {
  let data;
  try {
    data = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('This file is not valid JSON, so it is not an Eventide template.');
  }
  if (data && data.format === LIBRARY_FORMAT) {
    const list = Array.isArray(data.templates) ? data.templates : [];
    const out = [];
    for (const t of list) {
      try {
        out.push(normalizeTemplate(t));
      } catch {
        // skip broken entries; the rest still import
      }
    }
    if (!out.length) throw new Error('This library file has no templates in it.');
    return out;
  }
  if (data && data.format === 'eventide-project') throw new Error('This is an Eventide project, not a template. Open it with File > Open.');
  return [normalizeTemplate(data)];
}

// ---------------------------------------------------------------- planning an insert
/**
 * Default choices for inserting `template` into `project`:
 * { roles: { r1: { objectId } | { create: true, name } }, frames: { f1: frameId | '' (new) },
 *   sounds: { s1: soundId | '' }, groups: { g1: groupId | '' },
 *   objectGroups: { og1: { groupId } | { create: true, name } } }
 */
export function planInsert(template, project) {
  const plan = { roles: {}, frames: {}, sounds: {}, groups: {}, objectGroups: {} };
  const takenGroups = new Set();
  for (const og of template.objectGroups || []) {
    const low = og.name.toLowerCase();
    const m = objectGroupsOf(project).find((g) => !takenGroups.has(g.id) && String(g.name).toLowerCase() === low);
    if (m) {
      takenGroups.add(m.id);
      plan.objectGroups[og.key] = { groupId: m.id };
    } else plan.objectGroups[og.key] = { create: true, name: og.name };
  }
  const objects = Object.values(project.objects);
  const taken = new Set();
  const fits = (role, def) => !incompatibleLines(template, role.key, def.type).length;
  for (const role of template.roles) {
    const low = role.name.toLowerCase();
    let match = objects.find((o) => !taken.has(o.id) && o.name.toLowerCase() === low && o.type === role.type)
      || objects.find((o) => !taken.has(o.id) && o.name.toLowerCase() === low && fits(role, o));
    if (!match) {
      const same = objects.filter((o) => !taken.has(o.id) && o.type === role.type);
      const near = closestName(role.name, same.map((o) => o.name));
      if (near) match = same.find((o) => o.name === near);
    }
    if (match) {
      taken.add(match.id);
      plan.roles[role.key] = { objectId: match.id };
    } else {
      plan.roles[role.key] = { create: true, name: role.name };
    }
  }
  for (const f of template.frames) {
    const m = byName(project.frames, f.name);
    plan.frames[f.key] = m ? m.id : '';
  }
  for (const s of template.sounds) {
    const m = byName(Object.values((project.assets && project.assets.sounds) || {}), s.name);
    plan.sounds[s.key] = m ? m.id : '';
  }
  for (const g of template.groupRefs) {
    let m = null;
    for (const f of eventHolders(project)) {
      walkEvents(f.events, (it) => {
        if (!m && it.type === 'group' && it.name.toLowerCase() === g.name.toLowerCase()) m = it;
      });
      if (m) break;
    }
    plan.groups[g.key] = m ? m.id : '';
  }
  return plan;
}

function uniqueName(taken, base) {
  const low = new Set([...taken].map((n) => n.toLowerCase()));
  if (!low.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!low.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

/** First letter the object has no value (or name) on, preferring `want`. */
function freeLetter(def, want, kind) {
  const names = (kind === 'strings' ? def.stringNames : def.valueNames) || {};
  const vals = def[kind] || {};
  const free = (l) => l && names[l] === undefined && vals[l] === undefined;
  if (free(want)) return want;
  return LETTERS.find(free) || want || 'A';
}

/** Fresh ids for every row, condition and action; references between copied groups follow. */
function freshIds(items) {
  const copy = deepClone(items);
  const groupIds = new Map();
  walkEvents(copy, (it) => {
    const old = it.id;
    it.id = uid(it.type === 'group' ? 'grp' : it.type === 'comment' ? 'cm' : 'ev');
    if (it.type === 'group') groupIds.set(old, it.id);
  });
  walkEvents(copy, (it) => {
    for (const line of [...(it.conditions || []), ...(it.actions || [])]) {
      line.id = uid(it.conditions && it.conditions.includes(line) ? 'c' : 'a');
      if (line.params && groupIds.has(line.params.group)) line.params.group = groupIds.get(line.params.group);
    }
  });
  return copy;
}

function locate(items, id, parent = null) {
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

/**
 * Insert a template into `frame` of `project` (mutates both; call inside one app.commit for one undo step).
 * plan: from planInsert, edited by the user. opts:
 *   afterId      put the new group right after this row (else at the end of the frame's events)
 *   place        { x, y, layer } to place one copy of each newly made object there (else nothing is placed)
 *   onCreate(def) called for each new object definition before it is added (to give it a picture)
 * Returns { group, created: [def], createdGlobals: [name], createdFrames: [frame], createdSounds: [sound],
 *   createdObjectGroups: [group], notes: [text] }
 */
export function applyTemplate(project, frame, template, plan = planInsert(template, project), opts = {}) {
  const t = normalizeTemplate(deepClone(template));
  const notes = [];
  const created = [];
  // Roles -> objects.
  const roleObj = new Map();
  // Objects and object groups share one name space.
  const names = new Set([...Object.values(project.objects).map((o) => o.name), ...objectGroupsOf(project).map((g) => g.name)]);
  for (const role of t.roles) {
    const choice = (plan.roles && plan.roles[role.key]) || { create: true, name: role.name };
    let def = choice.objectId ? project.objects[choice.objectId] : null;
    if (!def) {
      const type = registry.objectTypes.has(role.type) ? role.type : 'active';
      const want = String(choice.name || role.name).trim() || role.name;
      def = newObjectDef(type, uniqueName(names, want));
      if (opts.onCreate) opts.onCreate(def);
      project.objects[def.id] = def;
      names.add(def.name);
      created.push(def);
    }
    roleObj.set(role.key, def);
  }
  // Object group roles -> groups: the chosen one, else a new group. Objects this insert made join the groups
  // their role was in; when the group is new, the chosen existing objects join it too.
  const createdObjectGroups = [];
  const ogMap = new Map(); // key -> group
  for (const og of t.objectGroups) {
    const choice = (plan.objectGroups && plan.objectGroups[og.key]) || { create: true, name: og.name };
    let g = choice.groupId ? objectGroupsOf(project).find((x) => x.id === choice.groupId) : null;
    const isNew = !g;
    if (!g) {
      const want = String(choice.name || og.name).replace(/"/g, '').trim() || og.name;
      const used = new Set(objectGroupsOf(project).map((x) => String(x.color || '').toLowerCase()));
      g = newObjectGroup(uniqueName(names, want), og.color || OBJECT_GROUP_COLORS.find((c) => !used.has(c)) || OBJECT_GROUP_COLORS[0]);
      if (og.icon) g.icon = og.icon;
      if (!Array.isArray(project.objectGroups)) project.objectGroups = [];
      project.objectGroups.push(g);
      names.add(g.name);
      createdObjectGroups.push(g);
    }
    ogMap.set(og.key, g);
    let joined = 0;
    for (const rk of og.members) {
      const def = roleObj.get(rk);
      if (!def || !(isNew || created.includes(def))) continue;
      const list = Array.isArray(def.groups) ? def.groups : [];
      if (!list.includes(g.id)) {
        def.groups = [...list, g.id];
        joined++;
      }
    }
    if (isNew && !joined && !Object.values(project.objects).some((o) => Array.isArray(o.groups) && o.groups.includes(g.id))) {
      notes.push(`The new object group "${g.name}" has no objects yet. Select an object and add it under "Object groups" in Properties.`);
    }
  }

  // Alterable values and texts: find by name on the target, else make them.
  const letterMaps = new Map(); // role key -> { values: Map(tplRef(lower) -> letter), strings: Map(letter -> letter) }
  for (const role of t.roles) {
    const def = roleObj.get(role.key);
    const isNew = created.includes(def);
    def.values = def.values || {};
    def.valueNames = def.valueNames || {};
    def.strings = def.strings || {};
    const maps = { values: new Map(), strings: new Map() };
    for (const v of role.values) {
      let letter = null;
      if (v.name) letter = letterOf(def, v.name);
      if (!letter && v.name) {
        letter = freeLetter(def, v.letter, 'values');
        def.valueNames[letter] = v.name;
        def.values[letter] = v.value;
      } else if (!letter) {
        letter = v.letter || 'A';
        if (isNew && v.value) def.values[letter] = v.value;
      }
      if (v.letter) maps.values.set(v.letter.toLowerCase(), letter);
      if (v.name) maps.values.set(v.name.toLowerCase(), v.name);
    }
    for (const s of role.strings) {
      let letter = null;
      if (s.name) {
        const sn = def.stringNames || {};
        letter = Object.keys(sn).find((k) => String(sn[k]).toLowerCase() === s.name.toLowerCase()) || null;
        if (!letter) {
          letter = freeLetter(def, s.letter, 'strings');
          def.stringNames = { ...(def.stringNames || {}), [letter]: s.name };
          def.strings[letter] = s.value;
        }
      } else {
        letter = s.letter;
        if (isNew && s.value) def.strings[letter] = s.value;
      }
      maps.strings.set(s.letter, letter);
    }
    letterMaps.set(role.key, maps);
  }
  // Globals: match by name, add the missing ones with the template's starting value.
  const createdGlobals = [];
  for (const [kind, list] of [['values', t.globals.values], ['strings', t.globals.strings]]) {
    for (const g of list) {
      if (byName(project.globals[kind], g.name)) continue;
      project.globals[kind].push({ name: g.name, value: g.value });
      createdGlobals.push(g.name);
    }
  }
  // Frames.
  const createdFrames = [];
  const frameIds = new Map();
  for (const f of t.frames) {
    let id = plan.frames && plan.frames[f.key];
    if (!id || !project.frames.some((x) => x.id === id)) {
      const nf = newFrame(uniqueName(new Set(project.frames.map((x) => x.name)), f.name), project.settings);
      project.frames.push(nf);
      createdFrames.push(nf);
      id = nf.id;
    }
    frameIds.set(f.key, id);
  }
  // Sounds.
  const createdSounds = [];
  const soundIds = new Map();
  project.assets = project.assets || {};
  project.assets.sounds = project.assets.sounds || {};
  for (const s of t.sounds) {
    let id = plan.sounds && plan.sounds[s.key];
    if (!id || !project.assets.sounds[id]) {
      if (s.kind === 'synth' && s.synth) {
        const snd = newSoundAsset(s.name, 'synth', { synth: deepClone(s.synth) });
        project.assets.sounds[snd.id] = snd;
        createdSounds.push(snd);
        id = snd.id;
      } else {
        id = '';
        notes.push(`The sound "${s.name}" isn't in this project yet. Choose a sound in the "Play sound" action.`);
      }
    }
    soundIds.set(s.key, id);
  }
  // Groups outside the template.
  const groupIds = new Map();
  for (const g of t.groupRefs) {
    const id = plan.groups && plan.groups[g.key];
    if (id && findGroupAnywhere(project, id)) groupIds.set(g.key, id);
    else {
      groupIds.set(g.key, '');
      notes.push(`The group "${g.name}" isn't in this project. Choose a group in the lines that use it.`);
    }
  }

  // Rewrite the rows.
  const events = freshIds(t.events);
  const nameOf = new Map(t.roles.map((r) => [r.name.toLowerCase(), r]));
  const ogByName = new Map(t.objectGroups.map((g) => [g.name.toLowerCase(), g]));
  const objectRef = (v) => {
    const k = roleKeyOf(v);
    if (k && roleObj.has(k)) return roleObj.get(k).id;
    const gk = ogKeyOf(v);
    if (gk && ogMap.has(gk)) return ogMap.get(gk).id;
    return v;
  };
  forEachLine(events, (line, kind, def) => {
    const ownerKey = roleKeyOf(line.objectId);
    if (ownerKey || ogKeyOf(line.objectId)) line.objectId = objectRef(line.objectId);
    for (const { key, def: pdef } of paramDefs(line, def)) {
      const v = line.params[key];
      if (typeof v !== 'string') continue;
      const type = pdef ? pdef.type : null;
      if (isRoleRef(v) || isObjectGroupRef(v)) line.params[key] = objectRef(v);
      else if (v.startsWith(FRAME)) line.params[key] = frameIds.get(v.slice(FRAME.length)) || '';
      else if (v.startsWith(SOUND)) line.params[key] = soundIds.get(v.slice(SOUND.length)) || '';
      else if (v.startsWith(GROUP)) line.params[key] = groupIds.get(v.slice(GROUP.length)) || '';
      else if ((type === 'letter' || type === 'sletter') && ownerKey) {
        const maps = letterMaps.get(ownerKey);
        const m = type === 'letter' ? maps.values.get(v.toLowerCase()) : maps.strings.get(v.toUpperCase());
        if (m) line.params[key] = m;
      }
    }
  });
  rewriteExpressions(events, (ref) => {
    if (ref.kind === 'object') {
      const role = nameOf.get(ref.name.toLowerCase());
      if (role) return roleObj.get(role.key).name;
      const prefix = GROUP_PREFIX.exec(ref.name);
      const og = ogByName.get(ref.name.toLowerCase()) || (prefix ? ogByName.get(ref.name.slice(prefix[0].length).toLowerCase()) : null);
      return og && ogMap.has(og.key) ? `${prefix ? prefix[0] : ''}${ogMap.get(og.key).name}` : undefined;
    }
    if (ref.kind === 'letter') {
      const role = nameOf.get(ref.object.toLowerCase());
      if (!role) return undefined;
      const maps = letterMaps.get(role.key);
      return ref.text ? maps.strings.get(String(ref.letter).toUpperCase()) : maps.values.get(String(ref.letter).toLowerCase());
    }
    return undefined;
  });

  // One group holding the rows (a template saved from a single group inserts as that group).
  let group;
  if (events.length === 1 && events[0].type === 'group') group = events[0];
  else {
    group = newGroup(t.name);
    group.events = events;
  }
  group.collapsed = false;
  // opts.into: the event list holder to insert into (an object definition for its own events); default the frame.
  const into = opts.into || frame;
  if (!Array.isArray(into.events)) into.events = [];
  const at = opts.afterId ? locate(into.events, opts.afterId) : null;
  if (at) at.list.splice(at.index + 1, 0, group);
  else into.events.push(group);

  if (opts.place && created.length) {
    const layer = Math.max(0, Math.min((frame.layers || []).length - 1, opts.place.layer | 0));
    created.forEach((def, i) => {
      const type = registry.objectTypes.get(def.type);
      const inst = { id: uid('ins'), objectId: def.id, x: Math.round(opts.place.x + i * 40), y: Math.round(opts.place.y), layer };
      if (type && type.sizable) {
        inst.w = 64;
        inst.h = 64;
        inst.x -= 32;
        inst.y -= 32;
      }
      frame.instances.push(inst);
    });
  }
  return { group, created, createdGlobals, createdFrames, createdSounds, createdObjectGroups, notes };
}

// ---------------------------------------------------------------- the built-in examples
export const EXAMPLE_ID = 'example-8dir';
export const EXAMPLE_PAD_ID = 'example-8dir-pad';

const EXAMPLE_ROLE = () => [{ key: 'r1', name: 'Player', type: 'active', values: [{ letter: 'A', name: 'Speed', value: 3 }], strings: [], flags: [] }];

function exampleShell(id, name, description, root) {
  const now = '2026-12-12T00:00:00.000Z';
  return {
    format: TEMPLATE_FORMAT,
    version: TEMPLATE_VERSION,
    id,
    example: id,
    name,
    description,
    createdAt: now,
    updatedAt: now,
    roles: EXAMPLE_ROLE(),
    globals: { values: [], strings: [] },
    frames: [],
    sounds: [],
    groupRefs: [],
    objectGroups: [],
    events: [root],
  };
}

/** The arrow-key rows both examples share. */
function arrowKeyRows() {
  const P = roleRef('r1');
  const key = (k) => newCondition('input', 'key_down', { key: k });
  const moveX = (sign) => newAction(P, 'set_x', { v: `X("Player") ${sign} Value("Player", "Speed")` });
  const moveY = (sign) => newAction(P, 'set_y', { v: `Y("Player") ${sign} Value("Player", "Speed")` });
  const dir = (d) => newAction(P, 'set_direction', { dir: String(d) });
  return [
    newEvent([key('ArrowRight')], [moveX('+'), dir(0)]),
    newEvent([key('ArrowLeft')], [moveX('-'), dir(16)]),
    newEvent([key('ArrowUp')], [moveY('-'), dir(8)]),
    newEvent([key('ArrowDown')], [moveY('+'), dir(24)]),
    Object.assign(newComment('Diagonals: both arrow keys are held, so the two lines above already move it. These only turn it to face the diagonal.'), { color: '#9fd3ff' }),
    newEvent([key('ArrowRight'), key('ArrowUp')], [dir(4)]),
    newEvent([key('ArrowLeft'), key('ArrowUp')], [dir(12)]),
    newEvent([key('ArrowLeft'), key('ArrowDown')], [dir(20)]),
    newEvent([key('ArrowRight'), key('ArrowDown')], [dir(28)]),
  ];
}

/** "Custom 8-direction movement (static object)": arrow keys change X/Y of a static Active by its Speed value. */
export function exampleTemplate() {
  const root = newGroup('Custom 8-direction movement');
  root.events = [
    Object.assign(newComment('Player is a static object (no built-in movement). Holding an arrow key adds or takes away Speed from its X or Y every frame. Change Speed (alterable value A) to go faster or slower.'), { color: '#9fd3ff' }),
    ...arrowKeyRows(),
  ];
  return exampleShell(EXAMPLE_ID, 'Custom 8-direction movement (static object)',
    'Moves a static Active with the arrow keys by changing its X and Y. Speed is alterable value A (starts at 3). Diagonals work by holding two keys.', root);
}

/**
 * "Custom 8-direction movement (keys + gamepad)": the same arrow-key rows, plus the left stick or D-pad of any
 * gamepad. The stick moves by StickX/StickY times Speed, so a gentle push goes slower and diagonals aren't faster.
 */
export function examplePadTemplate() {
  const P = roleRef('r1');
  const stick = (d) => newCondition('gamepad', 'pad_stick', { pad: '0', stick: 'move', dir: d, dead: '0.25' });
  const dir = (d) => newAction(P, 'set_direction', { dir: String(d) });
  const root = newGroup('Custom 8-direction movement (keys + gamepad)');
  root.events = [
    Object.assign(newComment('Player is a static object (no built-in movement). The arrow keys, or the left stick or D-pad of any gamepad, move it by Speed (alterable value A) every frame.'), { color: '#9fd3ff' }),
    ...arrowKeyRows(),
    Object.assign(newComment('Gamepad: StickX and StickY go from -1 to 1, so a gentle push moves slower. The D-pad counts as a full push. Browsers only see a pad after one of its buttons is pressed.'), { color: '#9fd3ff' }),
    newEvent([stick('any')], [
      newAction(P, 'set_x', { v: 'X("Player") + StickX(0, "move") * Value("Player", "Speed")' }),
      newAction(P, 'set_y', { v: 'Y("Player") + StickY(0, "move") * Value("Player", "Speed")' }),
    ]),
    Object.assign(newComment('Facing: "right" also counts up-right and down-right, so the straight directions come first and the diagonals after them win.'), { color: '#9fd3ff' }),
    newEvent([stick('right')], [dir(0)]),
    newEvent([stick('left')], [dir(16)]),
    newEvent([stick('up')], [dir(8)]),
    newEvent([stick('down')], [dir(24)]),
    newEvent([stick('upright')], [dir(4)]),
    newEvent([stick('upleft')], [dir(12)]),
    newEvent([stick('downleft')], [dir(20)]),
    newEvent([stick('downright')], [dir(28)]),
  ];
  return exampleShell(EXAMPLE_PAD_ID, 'Custom 8-direction movement (keys + gamepad)',
    'Moves a static Active with the arrow keys, or the left stick or D-pad of any gamepad. Speed is alterable value A (starts at 3). A gentle push on the stick moves slower.', root);
}

/** Every built-in example, in the order a new library lists them: [id, make()]. */
export const EXAMPLES = [[EXAMPLE_ID, exampleTemplate], [EXAMPLE_PAD_ID, examplePadTemplate]];

/** True when a role id or system target names something the event editor can show as a column. */
export function isSystemRef(id) {
  return SYSTEM_TARGET_IDS.has(id);
}
