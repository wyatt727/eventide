// The parameter dialog for a condition or action: one field per parameter, plus "negate" for conditions.
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { openDialog } from '../ui/dialogs.js';
import { keyCapture, dirPicker, toHexColor } from '../ui/widgets.js';
import { walkEvents, LETTERS } from '../../runtime/util.js';
import { COMPARE_OPS } from '../../runtime/util.js';
import { exprField } from './expr-editor.js';
import { targetName, BACKDROP_REF, lineOwner } from './describe.js';
import { objectGroupList, groupLabel } from '../object-groups.js';
import { frameColumns } from './columns.js';
import { sheet, SELF_REF } from './sheet.js';

const OP_LABELS = { '=': '= equal to', '!=': '!= different from', '<': '< less than', '<=': '<= less or equal', '>': '> greater than', '>=': '>= greater or equal' };

function groupsOf(frame) {
  const out = [];
  walkEvents(frame ? frame.events : [], (item, parent) => {
    if (item.type === 'group') out.push({ id: item.id, name: parent ? `${parent.name} / ${item.name}` : item.name });
  });
  return out;
}

/** Objects for object pickers: this frame's columns first, then the rest of the project. */
function objectOptions(frame) {
  const p = app.project;
  const inFrame = frameColumns(p, frame).filter((c) => c.kind === 'object').map((c) => c.def);
  const ids = new Set(inFrame.map((d) => d.id));
  const rest = Object.values(p.objects).filter((d) => !ids.has(d.id) && (!app.objectType(d) || app.objectType(d).inEvents !== false)).sort((a, b) => a.name.localeCompare(b.name));
  return { inFrame, rest };
}

/** Sensible starting values for a new condition/action. */
export function defaultParams(def, { frame = sheet(), objectId = null } = {}) {
  const p = app.project;
  const out = {};
  for (const param of def.params || []) {
    let v = param.default;
    if (v === undefined) {
      switch (param.type) {
        case 'object':
        case 'collider': {
          const { inFrame, rest } = objectOptions(frame);
          const pick = inFrame.find((d) => d.id !== objectId) || inFrame[0] || rest[0];
          v = pick ? pick.id : '';
          break;
        }
        case 'objectOptional': v = ''; break;
        case 'frame': {
          const i = p.frames.indexOf(frame && frame.isObjectSheet ? app.frame : frame);
          const f = p.frames[i + 1] || p.frames[0];
          v = f ? f.id : '';
          break;
        }
        case 'group': {
          const g = groupsOf(frame)[0];
          v = g ? g.id : '';
          break;
        }
        case 'sound': {
          const s = Object.values(p.assets.sounds)[0];
          v = s ? s.id : '';
          break;
        }
        case 'bool': v = false; break;
        case 'color': v = '#ffffff'; break;
        case 'expr': v = '0'; break;
        case 'sexpr': v = '""'; break;
        case 'key': v = 'Space'; break;
        case 'op': v = '='; break;
        case 'choice': v = param.options && param.options.length ? (Array.isArray(param.options[0]) ? param.options[0][0] : param.options[0]) : ''; break;
        default: v = '';
      }
    }
    if ((param.type === 'global' || param.type === 'gstring') && v === 'A') {
      const list = param.type === 'global' ? p.globals.values : p.globals.strings;
      if (list.length && !list.some((g) => g.name === 'A')) v = list[0].name;
    }
    out[param.key] = v;
  }
  return out;
}

function select(options, value, onChange) {
  const el = h('select', { class: 'input', onchange: (e) => onChange(e.target.value) });
  let found = false;
  const add = (parent, [v, label]) => {
    const o = h('option', { value: v }, label);
    if (String(v) === String(value ?? '')) {
      o.selected = true;
      found = true;
    }
    parent.appendChild(o);
  };
  for (const opt of options) {
    if (opt.group) {
      const g = h('optgroup', { label: opt.group });
      for (const o of opt.options) add(g, o);
      if (opt.options.length) el.appendChild(g);
    } else add(el, opt);
  }
  if (!found && value !== undefined && value !== null && value !== '') {
    const o = h('option', { value }, `${value} (not found)`);
    o.selected = true;
    el.insertBefore(o, el.firstChild);
  }
  return el;
}

/** Build the editor for one parameter. Returns { el, get(), validate() }. */
function paramEditor(param, value, ctx) {
  const p = app.project;
  const { owner, frame } = ctx;
  let current = value;
  const set = (v) => {
    current = v;
  };
  const simple = (el) => ({ el, get: () => current, validate: () => null });
  switch (param.type) {
    case 'expr':
    case 'sexpr': {
      const f = exprField(value, { kind: param.type === 'sexpr' ? 'text' : 'number', label: param.label });
      return { el: f.el, get: f.get, validate: f.validate };
    }
    case 'op':
      return simple(select(COMPARE_OPS.map((o) => [o, OP_LABELS[o] || o]), value || '=', set));
    case 'choice':
      return simple(select((param.options || []).map((o) => (Array.isArray(o) ? o : [o, o])), value, set));
    case 'bool': {
      const cb = h('input', { type: 'checkbox', checked: !!value, onchange: (e) => set(e.target.checked) });
      current = !!value;
      return simple(h('label', { class: 'field-bool' }, cb, h('span', null, 'Yes')));
    }
    case 'color': {
      const text = h('input', { class: 'input mono', type: 'text', value: value || '#ffffff', spellcheck: false });
      const pick = h('input', { type: 'color', value: toHexColor(value || '#ffffff') });
      pick.addEventListener('input', () => {
        text.value = pick.value;
        set(pick.value);
      });
      text.addEventListener('input', () => set(text.value));
      return { el: h('div', { class: 'color-field' }, pick, text), get: () => current, validate: () => (String(current || '').trim() ? null : 'Pick a color.') };
    }
    case 'dir': {
      const input = h('input', { class: 'input mono', type: 'text', value: String(value ?? '0'), spellcheck: false, 'aria-label': param.label });
      const num = /^-?\d+$/.test(String(value ?? '0').trim()) ? ((Number(value) % 32) + 32) % 32 : 0;
      const picker = dirPicker({
        value: num,
        size: 120,
        onChange: (d) => {
          input.value = String(d);
          set(String(d));
        },
      });
      input.addEventListener('input', () => {
        set(input.value);
        if (/^-?\d+$/.test(input.value.trim())) picker.update(((Number(input.value) % 32) + 32) % 32);
      });
      current = String(value ?? '0');
      return {
        el: h('div', { class: 'ev-dir-field' }, picker, h('div', { class: 'col' }, h('span', { class: 'hint' }, 'Click a direction or type a number (0 right, 8 up, 16 left, 24 down) or an expression.'), input)),
        get: () => current,
        validate: () => (String(current).trim() ? null : 'Pick a direction.'),
      };
    }
    case 'key': {
      current = value || 'Space';
      return simple(h('div', { class: 'row' }, keyCapture(current, set), h('span', { class: 'hint' }, 'Click, then press the key.')));
    }
    case 'letter':
    case 'sletter': {
      const names = owner ? (param.type === 'letter' ? owner.valueNames : owner.stringNames) || {} : {};
      let v = String(value ?? 'A');
      if (!/^[A-Za-z]$/.test(v)) {
        const hit = Object.entries(names).find(([, n]) => String(n).toLowerCase() === v.toLowerCase());
        if (hit) v = hit[0];
      }
      current = v.toUpperCase();
      return simple(select(LETTERS.map((l) => [l, names[l] ? `${l} - ${names[l]}` : l]), current, set));
    }
    case 'global':
    case 'gstring': {
      const list = param.type === 'global' ? p.globals.values : p.globals.strings;
      const input = h('input', { class: 'input', type: 'text', value: value ?? '', spellcheck: false, list: `ev-glist-${param.type}` });
      const dl = h('datalist', { id: `ev-glist-${param.type}` }, list.map((g) => h('option', { value: g.name })));
      input.addEventListener('input', () => set(input.value.trim()));
      current = value ?? '';
      const known = () => list.some((g) => g.name.toLowerCase() === String(current).toLowerCase());
      const note = h('div', { class: 'hint' });
      const upd = () => {
        note.textContent = known() ? '' : `"${current}" is not a global yet; it starts at ${param.type === 'global' ? '0' : 'empty'} when first used.`;
      };
      input.addEventListener('input', upd);
      upd();
      return {
        el: h('div', null, input, dl, note, list.length ? null : h('div', { class: 'hint' }, 'Add globals in Project > Global values.')),
        get: () => current,
        validate: () => (String(current).trim() ? null : 'Type the name of a global.'),
      };
    }
    case 'group': {
      const groups = groupsOf(frame);
      if (!groups.length) {
        current = value || '';
        return { el: h('div', { class: 'hint' }, `${frame && frame.isObjectSheet ? 'These object events have' : 'This frame has'} no groups yet. Make one with "New group" first.`), get: () => current, validate: () => (current ? null : 'There is no group to choose.') };
      }
      if (!value) current = groups[0].id;
      return simple(select(groups.map((g) => [g.id, g.name]), current, set));
    }
    case 'frame': {
      let v = value;
      const byName = p.frames.find((f) => f.id !== v && String(f.name).toLowerCase() === String(v ?? '').toLowerCase());
      if (byName) v = byName.id;
      if (!v && p.frames[0]) v = p.frames[0].id;
      current = v;
      return simple(select(p.frames.map((f, i) => [f.id, `${i + 1}. ${f.name}`]), v, set));
    }
    case 'anim': {
      const anims = owner && owner.props && Array.isArray(owner.props.animations) ? owner.props.animations.map((a) => a.name) : [];
      const id = `ev-anims-${Math.random().toString(36).slice(2, 7)}`;
      const input = h('input', { class: 'input', type: 'text', value: value ?? '', list: id, spellcheck: false });
      input.addEventListener('input', () => set(input.value));
      current = value ?? '';
      return {
        el: h('div', null, input, h('datalist', { id }, anims.map((n) => h('option', { value: n }))), anims.length ? h('div', { class: 'hint' }, `Animations: ${anims.join(', ')}`) : null),
        get: () => current,
        validate: () => (String(current).trim() ? null : 'Type or pick an animation name.'),
      };
    }
    case 'object':
    case 'objectOptional':
    case 'collider': {
      const { inFrame, rest } = objectOptions(frame);
      const opts = [];
      if (param.type === 'objectOptional') opts.push(['', '(none)']);
      if (param.type === 'collider') opts.push([BACKDROP_REF, 'Backdrop obstacles (any)']);
      // In an object's own events, "Self" is the copy running them. It can't be created (it already exists).
      const objectSheet = frame && frame.isObjectSheet;
      if (objectSheet && !param.create) opts.push({ group: 'This object', options: [[SELF_REF, `Self (this ${frame.ownerName})`]] });
      opts.push({ group: objectSheet ? 'Used here' : 'In this frame', options: inFrame.map((d) => [d.id, d.name]) });
      opts.push({ group: 'Other objects', options: rest.map((d) => [d.id, d.name]) });
      // An object group can be tested or acted on, but not created: "Create" and "Launch" need one object.
      if (!param.create) opts.push({ group: 'Object groups', options: objectGroupList(p).map((g) => [g.id, groupLabel(g)]) });
      if (value === undefined || value === null) current = param.type === 'objectOptional' ? '' : (inFrame[0] || rest[0] || {}).id || '';
      const el = select(opts, current, set);
      return { el, get: () => current, validate: () => (param.type === 'objectOptional' || current ? null : 'Choose an object.') };
    }
    case 'sound': {
      const wrap = h('div', { class: 'row' });
      const build = () => {
        clear(wrap);
        const sounds = Object.values(p.assets.sounds);
        if (!current && sounds[0]) current = sounds[0].id;
        wrap.appendChild(sounds.length ? select(sounds.map((s) => [s.id, s.name]), current, set) : h('span', { class: 'hint grow' }, 'No sounds yet.'));
        if (app.services.pickSound || app.services.openSoundLibrary) {
          wrap.appendChild(h('button', {
            class: 'btn small', type: 'button',
            onclick: async () => {
              if (app.services.pickSound) {
                const id = await app.call('pickSound', current);
                if (id) current = id;
              } else await app.call('openSoundLibrary');
              build();
            },
          }, 'Sounds...'));
        }
      };
      build();
      return { el: wrap, get: () => current, validate: () => (current ? null : 'Choose a sound (add one with Sounds...).') };
    }
    default: {
      const input = h('input', { class: 'input', type: 'text', value: value ?? '', spellcheck: false });
      input.addEventListener('input', () => set(input.value));
      return simple(input);
    }
  }
}

/**
 * Edit the parameters of a condition or action.
 * item: { objectId, code, params, negate }; opts: { kind: 'condition'|'action', frame, isNew }
 * Resolves to { params, negate } or null when cancelled. Skips the dialog when there is nothing to ask.
 */
export function editParams(def, item, { kind = 'condition', frame = sheet(), isNew = false } = {}) {
  const params = { ...defaultParams(def, { frame, objectId: item.objectId }), ...(item.params || {}) };
  const list = def.params || [];
  if (!list.length && (kind === 'action' || isNew)) return Promise.resolve({ params: {}, negate: !!item.negate });
  const owner = lineOwner(app.project, item.objectId);
  const editors = [];
  const form = h('div', { class: 'form ev-params' });
  if (def.help) form.appendChild(h('div', { class: 'hint ev-def-help' }, def.help));
  for (const param of list) {
    const ed = paramEditor(param, params[param.key], { owner, frame });
    const err = h('div', { class: 'field-error' });
    editors.push({ param, ed, err });
    form.appendChild(h('div', { class: ['field', `field-${param.type}`] }, h('label', { class: 'field-label' }, param.label || param.key), ed.el, err));
  }
  let negateBox = null;
  if (kind === 'condition' && !def.noNegate) {
    negateBox = h('input', { type: 'checkbox', checked: !!item.negate });
    form.appendChild(h('label', { class: 'field field-bool ev-negate' }, negateBox, h('span', null, 'Negate (true when this is NOT the case)')));
  }
  const title = `${targetName(app.project, item.objectId)}: ${def.name}`;
  return openDialog({
    title,
    width: 480,
    className: 'ev-param-dlg',
    content: form,
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: isNew ? (kind === 'condition' ? 'Add condition' : 'Add action') : 'OK',
        primary: true,
        onClick: () => {
          let ok = true;
          const out = {};
          for (const { param, ed, err } of editors) {
            const problem = ed.validate();
            err.textContent = problem || '';
            if (problem) ok = false;
            out[param.key] = ed.get();
          }
          if (!ok) return false;
          return { params: out, negate: negateBox ? negateBox.checked : false };
        },
      },
    ],
  }).result.then((v) => (v && v.params ? v : null));
}
