// The agent box's engine side: the project slice sent with a request, reading the agent's reply, checking every
// row against the registry (the same schema docs/AGENT-REFERENCE.md is generated from) and turning valid rows
// into ordinary event rows. Pure functions over the project document (no DOM, no app state), so Node tests
// cover them. The box itself is ui.js; the server is server/agent-box/.
import {
  registry as defaultRegistry, SYSTEM_TARGET_IDS, SELF_REF, isSelfName, newEvent, newCondition, newAction, newGroup,
  newComment, findObjectGroup,
} from '../../runtime/index.js';
import { checkSyntax, calledFunctions } from '../../runtime/expr.js';
import { walkEvents, LETTERS, COMPARE_OPS, closestName } from '../../runtime/util.js';
import { defFitsGroup, groupOwner, getObjectGroup, groupMemberDefs, objectGroupList } from '../object-groups.js';
import { visitExpression } from '../templates/core.js';
import { NOT_FOR_SELF } from './reference.js';

export const BACKDROP_REF = '#backdrop';
export const LIMITS = {
  request: 2000, // characters in the typed request
  sliceBytes: 24000, // the project slice, as JSON
  items: 60, // rows (events, groups and comments) in one reply
  depth: 4, // groups inside groups
  lines: 30, // conditions or actions in one event
  text: 2000, // one parameter or comment
  answer: 8000, // characters in a plain-text answer (questions and Explain)
  explainItems: 40, // selected rows sent with an Explain request
};

const OBJECT_PARAM_TYPES = new Set(['object', 'objectOptional', 'collider']);
const EXPR_TYPES = new Set(['expr', 'sexpr', 'dir']);
const BARE_WORDS = new Set(['pi', 'true', 'false', 'and', 'or', 'not', 'mod']);
const KEY_ALIASES = {
  ' ': 'Space', spacebar: 'Space', space: 'Space', enter: 'Enter', return: 'Enter', escape: 'Escape', esc: 'Escape',
  left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', shift: 'ShiftLeft', ctrl: 'ControlLeft',
  control: 'ControlLeft', alt: 'AltLeft', tab: 'Tab', backspace: 'Backspace',
};
const KEY_CODE = /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Numpad(Add|Subtract|Multiply|Divide|Decimal|Enter)|F([1-9]|1[0-2])|Arrow(Left|Right|Up|Down)|(Shift|Control|Alt|Meta)(Left|Right)|Space|Enter|Escape|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|CapsLock|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote)$/;

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const q = (s) => `"${s}"`;

// ---------------------------------------------------------------- reading the reply
/**
 * The agent replies with JSON; tolerate a Markdown fence or a sentence around it.
 * Returns { answer } or { error }.
 */
export function parseAgentText(text) {
  const s = String(text ?? '').trim();
  if (!s) return { error: 'The agent sent an empty reply.' };
  const tries = [s];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) tries.push(fence[1].trim());
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(s.slice(a, b + 1));
  for (const t of tries) {
    try {
      const v = JSON.parse(t);
      if (Array.isArray(v)) return { answer: { rows: v } };
      if (isPlainObject(v)) return { answer: v };
    } catch {}
  }
  return { error: 'The reply was not JSON.' };
}

// ---------------------------------------------------------------- names <-> ids
function inEvents(def, registry) {
  const t = registry.objectTypes.get(def.type);
  return !t || t.inEvents !== false;
}

/** Every event group in a list: [{ id, name }] (nested names stay plain). */
function eventGroupsIn(events) {
  const out = [];
  walkEvents(events || [], (it) => { if (it.type === 'group') out.push({ id: it.id, name: String(it.name || '') }); });
  return out;
}

/** Name of an event target for the agent: an object, "Group: Name", "Self", or null for a system column. */
function refName(project, id) {
  if (!id) return '';
  if (id === SELF_REF) return 'Self';
  if (id === BACKDROP_REF) return BACKDROP_REF;
  if (SYSTEM_TARGET_IDS.has(id)) return null;
  const def = project.objects[id];
  if (def) return def.name;
  const g = getObjectGroup(project, id);
  return g ? `Group: ${g.name}` : String(id);
}

/** Engine rows -> the agent's format (names instead of ids, no ids). Used for the rows in the slice. */
export function toAgentRows(items, project, registry = defaultRegistry) {
  const frames = new Map(project.frames.map((f) => [f.id, f.name]));
  const sounds = new Map(Object.values(project.assets.sounds || {}).map((s) => [s.id, s.name]));
  const groups = new Map();
  walkEvents(items, (it) => { if (it.type === 'group') groups.set(it.id, it.name); });
  const line = (l, kind) => {
    const def = (kind === 'condition' ? registry.conditions : registry.actions).get(l.code);
    const out = { code: l.code };
    const obj = refName(project, l.objectId);
    if (obj) out.object = obj;
    const params = {};
    for (const [k, v] of Object.entries(l.params || {})) {
      const p = def && (def.params || []).find((x) => x.key === k);
      const t = p ? p.type : '';
      if (OBJECT_PARAM_TYPES.has(t)) params[k] = refName(project, v) ?? v;
      else if (t === 'frame') params[k] = frames.get(v) ?? v;
      else if (t === 'sound') params[k] = sounds.get(v) ?? v;
      else if (t === 'group') params[k] = groups.get(v) ?? v;
      else params[k] = v;
    }
    if (Object.keys(params).length) out.params = params;
    if (kind === 'condition' && l.negate) out.negate = true;
    return out;
  };
  const walk = (list) => (list || []).map((it) => {
    if (it.type === 'group') {
      const g = { type: 'group', name: it.name, events: walk(it.events) };
      if (it.active === false) g.active = false;
      return g;
    }
    if (it.type === 'comment') return { type: 'comment', text: it.text };
    const ev = { type: 'event', conditions: (it.conditions || []).map((c) => line(c, 'condition')), actions: (it.actions || []).map((a) => line(a, 'action')) };
    if (it.enabled === false) ev.enabled = false;
    return ev;
  });
  return walk(items);
}

// ---------------------------------------------------------------- the project slice
/**
 * What the agent sees: object names with their types, named values and groups, the other names lines can
 * use, and the rows being edited (the selected group, or the whole list) in the agent's format. No pictures,
 * sounds or positions. Kept under maxBytes by dropping rows first, then objects not used in the edited sheet.
 * opts: { frame, ownerId (object events), focusGroupId, maxBytes }
 */
export function projectSlice(project, { frame = null, ownerId = null, focusGroupId = null, maxBytes = LIMITS.sliceBytes, registry = defaultRegistry } = {}) {
  const owner = ownerId ? project.objects[ownerId] : null;
  const events = owner ? owner.events || [] : (frame && frame.events) || [];
  const placed = new Set(((frame && frame.instances) || []).map((i) => i.objectId));
  const groupNames = (def) => (def.groups || []).map((id) => getObjectGroup(project, id)).filter(Boolean).map((g) => g.name);
  const named = (map) => Object.fromEntries(Object.entries(map || {}).filter(([k, v]) => /^[A-Z]$/.test(k) && String(v || '').trim()).sort());
  const objects = Object.values(project.objects).filter((d) => inEvents(d, registry)).map((d) => {
    const o = { name: d.name, type: d.type };
    if (d.movement && d.movement.type && d.movement.type !== 'static') o.movement = d.movement.type;
    const values = named(d.valueNames);
    if (Object.keys(values).length) o.values = values;
    const texts = named(d.stringNames);
    if (Object.keys(texts).length) o.texts = texts;
    if (d.type === 'active') o.animations = ((d.props && d.props.animations) || []).map((a) => a && a.name).filter(Boolean);
    const gs = groupNames(d);
    if (gs.length) o.groups = gs;
    if (placed.has(d.id)) o.inFrame = true;
    const n = Array.isArray(d.events) ? d.events.length : 0;
    if (n) o.events = n;
    return o;
  });
  let focus = null;
  let rowsSource = events;
  if (focusGroupId) {
    let g = null;
    walkEvents(events, (it) => { if (!g && it.type === 'group' && it.id === focusGroupId) g = it; });
    if (g) {
      focus = g.name;
      rowsSource = [g];
    }
  }
  const slice = {
    editing: owner ? { kind: 'object', object: owner.name } : { kind: 'frame', name: frame ? frame.name : '' },
    objects,
    objectGroups: objectGroupList(project).map((g) => ({ name: g.name, members: groupMemberDefs(project, g.id).map((d) => d.name) })),
    globals: { values: (project.globals.values || []).map((g) => g.name), texts: (project.globals.strings || []).map((g) => g.name) },
    frames: project.frames.map((f) => f.name),
    sounds: Object.values(project.assets.sounds || {}).map((s) => s.name),
    eventGroups: eventGroupsIn(events).map((g) => g.name),
    rows: toAgentRows(rowsSource, project, registry),
  };
  if (focus) slice.focus = `the selected group "${focus}"`;
  const size = () => new TextEncoder().encode(JSON.stringify(slice)).length;
  if (size() > maxBytes) {
    // Too big: keep the first rows that fit, then only the objects this sheet uses, then cut the list short.
    const all = slice.rows;
    let lo = 0;
    let hi = all.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      slice.rows = all.slice(0, mid);
      slice.truncated = `showing ${mid} of ${all.length} rows`;
      if (size() <= maxBytes) lo = mid;
      else hi = mid - 1;
    }
    slice.rows = all.slice(0, lo);
    slice.truncated = `showing ${lo} of ${all.length} rows`;
    if (size() > maxBytes) {
      const keep = slice.objects.filter((o) => o.inFrame || (owner && o.name === owner.name) || o.events);
      slice.objects = keep;
      slice.truncated += `; only objects placed in the frame or with events (${keep.length} of ${objects.length})`;
    }
    while (size() > maxBytes && slice.objects.length > 1) slice.objects.pop();
  }
  return slice;
}

// ---------------------------------------------------------------- checking and converting
/**
 * Check the agent's answer against the registry and the project, and build ordinary event rows from it.
 * opts: { ownerId (object events: Self allowed), sheetEvents (the edited list, for event group names) }
 * Returns { ok, items, errors: [text], added: { globals: [names], texts: [names], valueNames: [{ objectId, letter, name, text }] }, note }.
 */
export function convertAgentRows(answer, project, { ownerId = null, sheetEvents = [], registry = defaultRegistry } = {}) {
  const errors = [];
  const added = { globals: [], texts: [], valueNames: [] };
  const fail = (where, msg) => { if (errors.length < 30) errors.push(where ? `${where}: ${msg}` : msg); };
  if (!isPlainObject(answer)) return { ok: false, items: [], errors: ['The reply must be a JSON object with "rows".'], added, note: '', answer: '' };
  const note = typeof answer.note === 'string' ? answer.note.trim().slice(0, 600) : '';
  // A question gets a plain-text answer; rows are optional then.
  const text = typeof answer.answer === 'string' ? answer.answer.trim().slice(0, LIMITS.answer) : '';
  const rows = answer.rows === undefined || answer.rows === null ? (text ? [] : answer.rows) : answer.rows;
  if (!Array.isArray(rows)) return { ok: false, items: [], errors: ['"rows" must be a list.'], added, note, answer: text };

  const owner = ownerId ? project.objects[ownerId] || null : null;
  const objects = Object.values(project.objects).filter((d) => inEvents(d, registry));
  const objByName = new Map(objects.map((d) => [d.name.toLowerCase(), d]));
  const globalsByName = new Map((project.globals.values || []).map((g) => [g.name.toLowerCase(), g.name]));
  const textsByName = new Map((project.globals.strings || []).map((g) => [g.name.toLowerCase(), g.name]));
  const framesByName = new Map(project.frames.map((f) => [String(f.name).toLowerCase(), f]));
  const soundsByName = new Map(Object.values(project.assets.sounds || {}).map((s) => [String(s.name).toLowerCase(), s]));
  const eventGroups = new Map(eventGroupsIn(sheetEvents).map((g) => [g.name.toLowerCase(), g.id]));
  const newNames = new Map(); // `${objectId}|v|name` -> letter, for value names this answer adds

  // First pass: groups this answer creates, so lines can name them before or after they appear.
  let count = 0;
  const groupIds = new Map();
  const scan = (list, depth) => {
    if (!Array.isArray(list)) return;
    for (const it of list) {
      count++;
      if (isPlainObject(it) && it.type === 'group' && depth < LIMITS.depth) {
        const name = String(it.name ?? '').trim();
        if (name && !eventGroups.has(name.toLowerCase())) {
          const g = newGroup(name);
          groupIds.set(name.toLowerCase(), g);
        }
        scan(it.events, depth + 1);
      }
    }
  };
  scan(rows, 0);
  if (count > LIMITS.items) return { ok: false, items: [], errors: [`Too many rows (${count}); the most is ${LIMITS.items}. Make fewer rows.`], added, note, answer: text };

  const objectNames = () => [...objects.map((d) => d.name), ...objectGroupList(project).map((g) => `Group: ${g.name}`), ...(owner ? ['Self'] : [])];

  /** An object reference -> { id, kind, def? } or { error }. */
  const resolveRef = (ref, { allowGroup = true, allowSelf = true, allowBackdrop = false, allowNone = false } = {}) => {
    if (typeof ref !== 'string') return { error: 'needs an object name (text)' };
    const s = ref.trim();
    if (!s) return allowNone ? { id: '', kind: 'none' } : { error: 'needs an object' };
    if (isSelfName(s)) {
      if (!owner) return { error: '"Self" only works in an object\'s own events; use the object\'s name here' };
      if (!allowSelf) return { error: `needs one real object, not Self (use "${owner.name}")` };
      return { id: SELF_REF, kind: 'self', def: owner };
    }
    if (s === BACKDROP_REF || /^backdrop obstacles?$/i.test(s)) {
      if (allowBackdrop) return { id: BACKDROP_REF, kind: 'backdrop' };
      return { error: '"#backdrop" only works as the other object of a collision' };
    }
    const m = /^group:\s*(.+)$/i.exec(s);
    const byName = !m && (objByName.get(s.toLowerCase()) || (project.objects[s] && inEvents(project.objects[s], registry) ? project.objects[s] : null));
    if (byName) return { id: byName.id, kind: 'object', def: byName };
    const g = findObjectGroup(project, m ? m[1].trim() : s);
    if (g) {
      if (!allowGroup) return { error: `needs one real object, not the group "${g.name}"` };
      return { id: g.id, kind: 'group', group: g };
    }
    const near = closestName(s, objectNames());
    return { error: `there is no object called ${q(s)}${near ? `. Did you mean ${q(near)}?` : ''}` };
  };

  /** The object a line's letters, animations and so on belong to. */
  const ownerOf = (target) => {
    if (!target) return null;
    if (target.kind === 'self' || target.kind === 'object') return target.def;
    if (target.kind === 'group') return groupOwner(project, target.id);
    return null;
  };

  /** A value or text letter from a letter or a name; an unknown name on one object gets a free letter. */
  const letterFor = (who, value, text, where) => {
    const v = String(value ?? '').trim();
    if (/^[A-Za-z]$/.test(v)) return v.toUpperCase();
    if (!who) {
      fail(where, `${q(v)} is not a letter A to Z`);
      return null;
    }
    const names = (text ? who.stringNames : who.valueNames) || {};
    const hit = Object.entries(names).find(([, n]) => String(n).toLowerCase() === v.toLowerCase());
    if (hit) return hit[0];
    if (!v || v.length > 40 || who.isGroup) {
      fail(where, `${q(v)} is not a${text ? 'n alterable text' : ' value'} name of ${who.isGroup ? `the group ${who.name}` : who.name}. Use a letter A to Z${Object.keys(names).length ? ` or one of: ${Object.entries(names).map(([k, n]) => `${k} ${n}`).join(', ')}` : ''}`);
      return null;
    }
    const key = `${who.id}|${text ? 't' : 'v'}|${v.toLowerCase()}`;
    if (newNames.has(key)) return newNames.get(key);
    const taken = new Set([...Object.keys(names), ...[...newNames.entries()].filter(([k]) => k.startsWith(`${who.id}|${text ? 't' : 'v'}|`)).map(([, l]) => l)]);
    const letter = LETTERS.find((l) => !taken.has(l));
    if (!letter) {
      fail(where, `${who.name} has no free letter for ${q(v)}`);
      return null;
    }
    newNames.set(key, letter);
    added.valueNames.push({ objectId: who.id, letter, name: v, text });
    return letter;
  };

  /** Check an expression: syntax, functions, object names, value names, bare names. */
  const checkExpression = (src, where, { text = false } = {}) => {
    const s = String(src);
    if (s.length > LIMITS.text) return fail(where, 'expression is too long');
    if (!s.trim()) return fail(where, text ? 'is empty: write "\\"\\"" for empty text' : 'is empty');
    const bad = checkSyntax(s);
    if (bad) return fail(where, `bad expression ${q(s)}: ${bad.message}`);
    for (const name of calledFunctions(s)) {
      if (!registry.expressions.has(name.toLowerCase())) {
        const near = closestName(name, [...registry.expressions.values()].map((e) => e.name));
        fail(where, `unknown function ${name}()${near ? `. Did you mean ${near}()?` : ''}`);
      }
    }
    visitExpression(s, (ref) => {
      if (ref.kind === 'object') {
        const r = resolveRef(ref.name);
        if (r.error) fail(where, `in ${q(s)}: ${r.error}`);
      } else if (ref.kind === 'letter') {
        const r = resolveRef(ref.object);
        if (!r.error) letterFor(ownerOf(r), ref.letter, ref.text, where);
      } else if (ref.kind === 'flag') {
        if (!(Number.isInteger(ref.n) && ref.n >= 0 && ref.n <= 31)) fail(where, `flag ${ref.n} does not exist (flags are 0 to 31)`);
      } else if (ref.kind === 'bare') {
        const low = ref.name.toLowerCase();
        const fn = registry.expressions.get(low);
        if (BARE_WORDS.has(low) || globalsByName.has(low) || (fn && fn.noArgs)) return undefined;
        if (objByName.has(low)) fail(where, `in ${q(s)}: ${ref.name} is an object; write X(${q(ref.name)}) or Value(${q(ref.name)}, "A")`);
        else fail(where, `unknown name ${ref.name} in ${q(s)}. Write Global(${q(ref.name)}) for a global value${text ? ', or put text in double quotes' : ''}`);
      }
      return undefined;
    });
    return undefined;
  };

  const paramValue = (p, value, target, where) => {
    const w = `${where} ${p.key}`;
    const t = p.type;
    if (typeof value === 'string' && value.length > LIMITS.text) return fail(w, 'is too long');
    if (EXPR_TYPES.has(t)) {
      if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
      if (typeof value !== 'string') return fail(w, `must be an expression in a string, such as "${t === 'sexpr' ? '\\"Hello\\"' : '1'}"`);
      if (t === 'dir' && /^-?\d+$/.test(value.trim())) return value.trim();
      checkExpression(value, w, { text: t === 'sexpr' });
      return value;
    }
    switch (t) {
      case 'op': {
        const v = value === '==' ? '=' : value === '<>' ? '!=' : value;
        if (!COMPARE_OPS.includes(v)) return fail(w, `must be one of ${COMPARE_OPS.join(' ')}`);
        return v;
      }
      case 'choice': {
        const opts = (p.options || []).map((o) => (Array.isArray(o) ? o[0] : o));
        const hit = opts.find((o) => String(o) === String(value));
        if (hit === undefined) return fail(w, `must be one of ${opts.map((o) => JSON.stringify(o)).join(', ')}`);
        return hit;
      }
      case 'bool':
        if (value === true || value === 'true') return true;
        if (value === false || value === 'false') return false;
        return fail(w, 'must be true or false');
      case 'color': {
        const s = String(value ?? '').trim();
        if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
        if (/^#[0-9a-f]{3}$/i.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
        return fail(w, 'must be a color like "#ff8800"');
      }
      case 'key': {
        const s = String(value ?? '');
        const alias = KEY_ALIASES[s.toLowerCase()] || (/^[a-z]$/i.test(s) ? `Key${s.toUpperCase()}` : /^[0-9]$/.test(s) ? `Digit${s}` : s);
        if (!KEY_CODE.test(alias)) return fail(w, `${q(s)} is not a key code (use "Space", "ArrowLeft", "KeyA", "Digit1"...)`);
        return alias;
      }
      case 'letter':
      case 'sletter':
        return letterFor(ownerOf(target), value, t === 'sletter', w) ?? undefined;
      case 'global':
      case 'gstring': {
        const s = String(value ?? '').trim();
        if (!s || s.length > 40 || /["\\]/.test(s)) return fail(w, 'needs the name of a global (no quotes)');
        const map = t === 'global' ? globalsByName : textsByName;
        if (map.has(s.toLowerCase())) return map.get(s.toLowerCase());
        map.set(s.toLowerCase(), s);
        (t === 'global' ? added.globals : added.texts).push(s);
        return s;
      }
      case 'object':
      case 'objectOptional':
      case 'collider': {
        const r = resolveRef(value, { allowGroup: !p.create, allowSelf: !p.create, allowBackdrop: t === 'collider', allowNone: t === 'objectOptional' });
        if (r.error) return fail(w, r.error);
        return r.id;
      }
      case 'anim': {
        const s = String(value ?? '').trim();
        const who = ownerOf(target);
        const list = ((who && who.props && who.props.animations) || []).map((a) => a && a.name).filter(Boolean);
        if (!s) return fail(w, 'needs an animation name');
        const hit = list.find((n) => n.toLowerCase() === s.toLowerCase());
        if (list.length && !hit) return fail(w, `${who.name} has no animation ${q(s)} (it has ${list.join(', ')})`);
        return hit || s;
      }
      case 'frame': {
        const s = String(value ?? '').trim();
        const f = framesByName.get(s.toLowerCase()) || (/^\d+$/.test(s) ? project.frames[Number(s) - 1] : null) || project.frames.find((x) => x.id === s);
        if (!f) return fail(w, `there is no frame ${q(s)} (frames: ${project.frames.map((x) => x.name).join(', ')})`);
        return f.id;
      }
      case 'sound': {
        const s = String(value ?? '').trim();
        const snd = soundsByName.get(s.toLowerCase()) || (project.assets.sounds || {})[s];
        if (!snd) {
          const names = Object.values(project.assets.sounds || {}).map((x) => x.name);
          return fail(w, names.length ? `there is no sound ${q(s)} (sounds: ${names.join(', ')})` : 'the project has no sounds yet');
        }
        return snd.id;
      }
      case 'group': {
        const s = String(value ?? '').trim();
        const id = eventGroups.get(s.toLowerCase()) || (groupIds.get(s.toLowerCase()) || {}).id;
        if (!id) return fail(w, `there is no event group ${q(s)} here`);
        return id;
      }
      default:
        if (value === null || typeof value === 'object') return fail(w, 'must be text, a number or true/false');
        return value;
    }
  };

  const convertLine = (line, kind, where) => {
    if (!isPlainObject(line)) return fail(where, `each ${kind} must be an object like {"code": ..., "object": ..., "params": {...}}`);
    const code = typeof line.code === 'string' ? line.code.trim() : '';
    const list = kind === 'condition' ? registry.conditions : registry.actions;
    const other = kind === 'condition' ? registry.actions : registry.conditions;
    const def = list.get(code);
    const w = `${where} ${q(code || '?')}`;
    if (!def || def.hidden) {
      if (!code) return fail(where, 'needs a "code"');
      if (other.has(code)) return fail(where, `${q(code)} is ${kind === 'condition' ? 'an action, not a condition' : 'a condition, not an action'}`);
      const near = closestName(code, [...list.values()].filter((d) => !d.hidden).map((d) => d.code));
      return fail(where, `${q(code)} is not a known ${kind}${near ? `. Did you mean ${q(near)}?` : ''}`);
    }
    let objectId;
    let target = null;
    if (typeof def.target === 'string' && SYSTEM_TARGET_IDS.has(def.target)) objectId = def.target;
    else {
      if (line.object === undefined || line.object === null || line.object === '') return fail(w, 'needs an "object"');
      target = resolveRef(line.object);
      if (target.error) return fail(w, target.error);
      if (target.kind === 'backdrop' || target.kind === 'none') return fail(w, 'needs an object');
      const fits = (d) => registry.appliesTo(def, d.type) && (!def.movement || (d.movement && d.movement.type === def.movement));
      if (target.kind === 'self' && NOT_FOR_SELF.has(code)) return fail(w, 'does not work on Self (Self is always one copy)');
      if (target.kind === 'group' && !defFitsGroup(project, def, target.id)) return fail(w, `does not work on every object in ${line.object}`);
      if (target.kind !== 'group' && !fits(target.def)) {
        const why = def.movement ? `objects with ${def.movement} movement` : Array.isArray(def.target) ? def.target.join(' or ') : 'objects';
        return fail(w, `only works on ${why}, and ${target.def.name} is ${target.def.type}${target.def.movement ? ` with ${target.def.movement.type} movement` : ''}`);
      }
      objectId = target.id;
    }
    if (line.params !== undefined && !isPlainObject(line.params)) return fail(w, '"params" must be an object');
    const given = line.params || {};
    const keys = (def.params || []).map((p) => p.key);
    for (const k of Object.keys(given)) if (!keys.includes(k)) fail(w, `has no parameter ${q(k)}${keys.length ? ` (it has ${keys.join(', ')})` : ' (it takes none)'}`);
    const params = {};
    for (const p of def.params || []) {
      const has = Object.prototype.hasOwnProperty.call(given, p.key) && given[p.key] !== null;
      let v = has ? given[p.key] : p.default;
      if (v === undefined) {
        if (p.type === 'objectOptional') v = '';
        else if (p.type === 'bool') v = false;
        else return fail(w, `needs ${q(p.key)} (${p.label || p.type})`);
      }
      const out = paramValue(p, v, target, w);
      if (out === undefined) continue;
      params[p.key] = out;
    }
    if (kind === 'condition') {
      const negate = line.negate === true || line.negate === 'true';
      if (negate && def.noNegate) return fail(w, 'cannot be negated');
      return newCondition(objectId, code, params, negate);
    }
    return newAction(objectId, code, params);
  };

  const convertList = (list, depth, where) => {
    const out = [];
    if (!Array.isArray(list)) {
      fail(where, 'must be a list');
      return out;
    }
    list.forEach((it, i) => {
      const w = `${where}${where ? ' > ' : ''}row ${i + 1}`;
      if (!isPlainObject(it)) return fail(w, 'must be an object');
      const type = it.type || (it.conditions ? 'event' : it.events ? 'group' : it.text !== undefined ? 'comment' : '');
      if (type === 'comment') {
        const text = String(it.text ?? '').trim();
        if (!text) return fail(w, 'comment needs "text"');
        out.push(newComment(text.slice(0, LIMITS.text)));
      } else if (type === 'group') {
        const name = String(it.name ?? '').trim();
        if (!name) return fail(w, 'group needs a "name"');
        if (depth + 1 >= LIMITS.depth) return fail(w, 'groups are nested too deep');
        const g = groupIds.get(name.toLowerCase()) || newGroup(name);
        if (out.includes(g)) return fail(w, `two groups are called ${q(name)}`);
        g.name = name.slice(0, 80);
        g.active = it.active !== false;
        g.events = convertList(it.events || [], depth + 1, `${w} (group ${q(name)})`);
        out.push(g);
      } else if (type === 'event') {
        const conds = Array.isArray(it.conditions) ? it.conditions : [];
        const acts = Array.isArray(it.actions) ? it.actions : [];
        if (!conds.length) return fail(w, 'needs at least one condition (use "always" for all the time)');
        if (!acts.length) return fail(w, 'needs at least one action');
        if (conds.length > LIMITS.lines || acts.length > LIMITS.lines) return fail(w, 'has too many lines');
        const c = conds.map((x, j) => convertLine(x, 'condition', `${w} condition ${j + 1}`));
        const a = acts.map((x, j) => convertLine(x, 'action', `${w} action ${j + 1}`));
        if (c.some((x) => !x) || a.some((x) => !x)) return undefined;
        const ev = newEvent(c, a);
        if (it.enabled === false) ev.enabled = false;
        out.push(ev);
      } else fail(w, '"type" must be "event", "group" or "comment"');
      return undefined;
    });
    return out;
  };

  const items = convertList(rows, 0, '');
  if (!items.length && !errors.length && rows.length) fail('', 'no rows were made');
  return { ok: errors.length === 0 && items.length > 0, items: errors.length ? [] : items, errors, added, note, answer: text, empty: rows.length === 0 };
}

/**
 * Apply an accepted answer to a project (inside one commit): globals and value names the rows need. The rows
 * themselves are inserted by the caller.
 */
export function applyAdditions(project, added) {
  for (const name of added.globals || []) {
    if (!project.globals.values.some((g) => g.name.toLowerCase() === name.toLowerCase())) project.globals.values.push({ name, value: 0 });
  }
  for (const name of added.texts || []) {
    if (!project.globals.strings.some((g) => g.name.toLowerCase() === name.toLowerCase())) project.globals.strings.push({ name, value: '' });
  }
  for (const { objectId, letter, name, text } of added.valueNames || []) {
    const def = project.objects[objectId];
    if (!def) continue;
    const field = text ? 'stringNames' : 'valueNames';
    def[field] = def[field] || {};
    if (!def[field][letter]) def[field][letter] = name;
  }
}

/** Plain-words summary of what an answer adds besides rows (shown with the preview). */
export function describeAdditions(project, added) {
  const out = [];
  if (added.globals.length) out.push(`New global value${added.globals.length > 1 ? 's' : ''}: ${added.globals.join(', ')} (start at 0)`);
  if (added.texts.length) out.push(`New global text${added.texts.length > 1 ? 's' : ''}: ${added.texts.join(', ')}`);
  for (const v of added.valueNames) {
    const def = project.objects[v.objectId];
    out.push(`${def ? def.name : 'Object'}: ${v.text ? 'text' : 'value'} ${v.letter} gets the name ${v.name}`);
  }
  return out;
}

/** Count events (not groups or comments) in a list. */
export function eventCount(items) {
  let n = 0;
  walkEvents(items, (it) => { if (it.type === 'event') n++; });
  return n;
}

// ---------------------------------------------------------------- questions and Explain
const LEAD_IN = /^(please|pls|hey|ok|okay|so|um)[,\s]+/i;
const QUESTION_START = /^(how|what|what's|whats|why|which|where|who|explain|describe|tell me|is there|are there|is it|is this|does|do i|do you|should|can i|could i|am i|why's|how's)\b/i;
const ASK_TO_DO = /^(can you|could you|would you|will you|can u|could u)\b/i;
const ASK_TO_TELL = /^(explain|describe|tell me|show me how|help me understand)\b/i;

/**
 * Is the request a question ("how do I add a double jump?", "what does Restrict do") rather than a request for
 * rows ("when the player touches a coin, add 1 to score", "can you add a double jump?")? Questions go to the server
 * in question mode, which answers in plain words (and may still offer rows).
 */
export function isQuestion(text) {
  let s = String(text ?? '').trim();
  for (let i = 0; i < 3 && LEAD_IN.test(s); i++) s = s.replace(LEAD_IN, '');
  if (!s) return false;
  if (ASK_TO_DO.test(s)) return ASK_TO_TELL.test(s.replace(ASK_TO_DO, '').trim());
  if (QUESTION_START.test(s)) return true;
  return /\?\s*$/.test(s);
}

/** The plain-text part of a question or Explain reply: its "answer" (or "note"), else the reply text itself. */
export function answerFromReply(text) {
  const parsed = parseAgentText(text);
  if (!parsed.error) {
    const a = parsed.answer;
    const t = typeof a.answer === 'string' && a.answer.trim() ? a.answer : typeof a.note === 'string' ? a.note : '';
    if (t.trim()) return t.trim().slice(0, LIMITS.answer);
  }
  const raw = String(text ?? '').trim();
  if (!parsed.error) return '';
  return raw.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim().slice(0, LIMITS.answer);
}

/**
 * A plain-text answer as blocks to show: paragraphs and lists ([{ type: 'p', text }, { type: 'ul'|'ol', items }]).
 * Markdown the model slips in anyway (headings, bold, code marks) is reduced to plain text; nothing becomes HTML.
 */
export function answerBlocks(text) {
  const clean = (t) => t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^#{1,6}\s+/, '').trim();
  const blocks = [];
  let para = [];
  let list = null;
  const endPara = () => {
    if (para.length) blocks.push({ type: 'p', text: clean(para.join(' ')) });
    para = [];
  };
  const endList = () => {
    if (list) blocks.push(list);
    list = null;
  };
  for (const raw of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line || /^```/.test(line)) {
      endPara();
      endList();
      continue;
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const num = /^\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || num) {
      endPara();
      const type = bullet ? 'ul' : 'ol';
      if (list && list.type !== type) endList();
      if (!list) list = { type, items: [] };
      list.items.push(clean((bullet || num)[1]));
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      endPara();
      endList();
      blocks.push({ type: 'p', text: clean(line), heading: true });
      continue;
    }
    if (list) {
      // A line under a list item without its own bullet continues that item.
      list.items[list.items.length - 1] += ` ${clean(line)}`;
      continue;
    }
    para.push(line);
  }
  endPara();
  endList();
  return blocks.filter((b) => (b.type === 'p' ? b.text : b.items.length));
}

/** The slice for explaining selected rows: the usual project slice (smaller) plus the rows themselves. */
export function explainRowsSlice(project, items, { frame = null, ownerId = null, registry = defaultRegistry } = {}) {
  const chosen = items.slice(0, LIMITS.explainItems);
  const rows = toAgentRows(chosen, project, registry);
  const rowsBytes = JSON.stringify(rows).length;
  const slice = projectSlice(project, { frame, ownerId, maxBytes: Math.max(4000, LIMITS.sliceBytes - rowsBytes), registry });
  slice.explain = { rows, ...(items.length > chosen.length ? { truncated: true } : {}) };
  return slice;
}

/** The slice for explaining an object's movement: the object list (names, types) plus every setting with its value. */
export function explainMovementSlice(project, def, { frame = null, registry = defaultRegistry } = {}) {
  const type = (def.movement && def.movement.type) || 'static';
  const mv = registry.movements.get(type);
  const defaults = mv && mv.defaults ? mv.defaults() : {};
  const conf = { ...defaults, ...(def.movement || {}) };
  const settings = [];
  for (const f of (mv && mv.schema) || []) {
    const key = String(f.key);
    const value = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), conf);
    const dflt = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), defaults);
    const s = { label: f.label, key, type: f.type };
    if (f.type === 'path') s.value = `${Array.isArray(value) ? value.length : 0} points`;
    else if (f.type === 'select' && Array.isArray(f.options)) {
      const o = f.options.find((x) => (Array.isArray(x) ? x[0] : x) === value);
      s.value = o ? (Array.isArray(o) ? o[1] : o) : value;
    } else s.value = value;
    if (typeof f.min === 'number') s.min = f.min;
    if (typeof f.max === 'number') s.max = f.max;
    if (dflt !== undefined && f.type !== 'path') s.default = dflt;
    if (f.hint) s.hint = f.hint;
    settings.push(s);
  }
  const slice = projectSlice(project, { frame, maxBytes: 12000, registry });
  delete slice.rows;
  slice.editing = { kind: 'movement', object: def.name };
  slice.explain = { movement: { object: def.name, type, name: mv ? mv.name : type, description: mv ? mv.description || '' : '', settings } };
  return slice;
}
