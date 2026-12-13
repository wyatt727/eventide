// Expression editing: an inline field with live checking, and a full editor window with insert menus.
import { app } from '../app.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from '../ui/dialogs.js';
import { showMenu } from '../ui/menu.js';
import { registry, expr } from '../../runtime/index.js';
import { LETTERS } from '../../runtime/util.js';
import { objectGroupList, groupOwner, groupLabel } from '../object-groups.js';
import { sheetOwner } from './sheet.js';

/** Problems with an expression: { error } (blocks saving) or { warning } or null. */
export function checkExpression(src, { kind = 'number' } = {}) {
  const s = String(src ?? '');
  if (!s.trim()) return { error: kind === 'text' ? 'Type a text in double quotes, e.g. "Hello" (or "" for empty).' : 'Type a value, e.g. 0.' };
  const bad = expr.checkSyntax(s);
  if (bad) return { error: `${bad.message}${bad.pos >= 0 ? ` (at character ${bad.pos + 1})` : ''}` };
  let names = [];
  try {
    names = expr.calledFunctions(s);
  } catch {
    names = [];
  }
  const unknown = names.filter((n) => !registry.expressions.has(String(n).toLowerCase()));
  if (unknown.length) return { warning: `Unknown function${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}` };
  if (kind === 'text' && /^[A-Za-z_][\w ]*$/.test(s.trim()) && !registry.expressions.has(s.trim().toLowerCase()) && !/^(true|false|pi)$/i.test(s.trim())) {
    return { warning: 'Text needs double quotes, e.g. "Hello".' };
  }
  return null;
}

function objectsForMenus() {
  const p = app.project;
  if (!p) return [];
  const frame = app.frame;
  const placed = new Set(frame ? frame.instances.map((i) => i.objectId) : []);
  return Object.values(p.objects)
    .filter((d) => {
      const t = app.objectType(d);
      return !t || t.inEvents !== false;
    })
    .sort((a, b) => (placed.has(b.id) - placed.has(a.id)) || a.name.localeCompare(b.name));
}

const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;

/** Which object expression functions make sense for an object definition. */
function objectFunctionsFor(def) {
  const out = [];
  const isPlatform = def.movement && def.movement.type === 'platform';
  for (const e of registry.expressions.values()) {
    if (e.category !== 'Objects') continue;
    const n = e.name;
    if (n === 'Value' || n === 'AltText' || n === 'Distance') continue;
    if (n === 'Counter' && def.type !== 'counter') continue;
    if (n === 'Text' && def.type !== 'text') continue;
    if (/^(AnimFrame|AnimName|ImageWidth)$/.test(n) && def.type !== 'active') continue;
    if (n === 'OnGround' && !isPlatform) continue;
    if (e.args !== '"Object"') continue;
    out.push({ label: n, hint: e.help || '', text: `${n}(${q(def.name)})` });
  }
  return out;
}

function valueLetters(def) {
  const used = new Set([...Object.keys(def.values || {}), ...Object.keys(def.valueNames || {})].filter((k) => /^[A-Z]$/.test(k)));
  if (!used.size) ['A', 'B', 'C'].forEach((l) => used.add(l));
  return LETTERS.filter((l) => used.has(l));
}

/** Menu items that insert something into an expression (shared by the inline field and the editor). */
export function insertMenuItems(insert) {
  const p = app.project;
  const cats = new Map();
  for (const e of registry.expressions.values()) {
    const c = e.category || 'Other';
    if (!cats.has(c)) cats.set(c, []);
    cats.get(c).push(e);
  }
  const fnItems = [...cats.entries()].map(([cat, list]) => ({
    label: cat,
    submenu: () => list.sort((a, b) => a.name.localeCompare(b.name)).map((e) => ({
      label: e.noArgs ? e.name : `${e.name}(${e.args || ''})`,
      shortcut: e.help ? (e.help.length > 34 ? `${e.help.slice(0, 33)}...` : e.help) : '',
      run: () => insert(e.noArgs ? e.name : `${e.name}(`, e.noArgs ? '' : ')'),
    })),
  }));
  const objs = objectsForMenus();
  const objectMenu = (def) => ({
      label: def.isGroup ? groupLabel(def) : def.name,
      submenu: () => [
        ...objectFunctionsFor(def).map((f) => ({ label: f.label, shortcut: f.hint, run: () => insert(f.text) })),
        '-',
        {
          label: 'Alterable value',
          submenu: () => valueLetters(def).map((l) => ({
            label: def.valueNames && def.valueNames[l] ? `${l} (${def.valueNames[l]})` : l,
            run: () => insert(`Value(${q(def.name)}, ${q(def.valueNames && def.valueNames[l] ? def.valueNames[l] : l)})`),
          })),
        },
        { label: 'Alterable text A', run: () => insert(`AltText(${q(def.name)}, "A")`) },
        { label: 'Number of them', run: () => insert(`Count(${q(def.name)})`) },
        { label: 'Distance to...', run: () => insert(`Distance(${q(def.name)}, `, '"")') },
      ],
    });
  // Object groups: Count("Enemies") counts every object in the group; X("Enemies") and the like read the
  // instance the action is working on (or the first picked one).
  const groups = p ? objectGroupList(p).map((g) => groupOwner(p, g.id)) : [];
  // In an object's own events, "Self" reads the copy the events are running for: X("Self"), Value("Self", "A").
  const owner = sheetOwner();
  const objItems = [
    ...(owner ? [{ header: `This ${owner.name}` }, { ...objectMenu({ ...owner, name: 'Self' }), label: `Self (this ${owner.name})` }, { header: 'Objects' }] : []),
    ...(objs.length ? objs.map(objectMenu) : [{ label: 'No objects yet', disabled: true }]),
    ...(groups.length ? [{ header: 'Object groups' }, ...groups.map(objectMenu)] : []),
  ];
  const gv = (p && p.globals.values) || [];
  const gs = (p && p.globals.strings) || [];
  const globalItems = [
    { header: 'Global values' },
    ...(gv.length ? gv.map((g) => ({ label: g.name, run: () => insert(`Global(${q(g.name)})`) })) : [{ label: 'None', disabled: true }]),
    { header: 'Global texts' },
    ...(gs.length ? gs.map((g) => ({ label: g.name, run: () => insert(`GlobalText(${q(g.name)})`) })) : [{ label: 'None', disabled: true }]),
  ];
  return { fnItems, objItems, globalItems };
}

/**
 * Inline expression field: a text input with an "..." button for the full editor and live checking.
 * Returns { el, input, get(), validate() -> error text or null }.
 */
export function exprField(value, { kind = 'number', label = 'Expression', onChange = null } = {}) {
  const input = h('input', { class: 'input mono ev-expr-input', type: 'text', value: value ?? '', spellcheck: false, 'aria-label': label });
  const msg = h('div', { class: 'ev-expr-msg' });
  const update = () => {
    const r = checkExpression(input.value, { kind });
    msg.textContent = r ? r.error || r.warning : '';
    msg.className = `ev-expr-msg${r && r.error ? ' error' : r && r.warning ? ' warn' : ''}`;
    input.classList.toggle('invalid', !!(r && r.error));
    if (onChange) onChange(input.value);
  };
  input.addEventListener('input', update);
  const insertAtCaret = (before, after = '') => {
    const s = input.selectionStart ?? input.value.length;
    const e = input.selectionEnd ?? s;
    input.setRangeText(before + after, s, e, 'end');
    const caret = s + before.length;
    input.setSelectionRange(caret, caret);
    input.focus();
    update();
  };
  const moreBtn = h('button', {
    class: 'btn small', type: 'button', title: 'Open the expression editor',
    onclick: async () => {
      const r = await openExpressionEditor(input.value, { title: label, kind });
      if (r !== null) {
        input.value = r;
        update();
      }
    },
  }, '...');
  const insBtn = h('button', {
    class: 'icon-btn', type: 'button', title: 'Insert a value or function', 'aria-label': 'Insert',
    onclick: (e) => {
      const m = insertMenuItems(insertAtCaret);
      showMenu([{ header: 'Insert' }, { label: 'Function', submenu: m.fnItems }, { label: 'Object value', submenu: m.objItems }, { label: 'Global', submenu: m.globalItems }], { anchor: e.currentTarget });
    },
  }, icon('plus', 14));
  const el = h('div', { class: 'ev-expr-field' }, h('div', { class: 'row' }, input, insBtn, moreBtn), msg);
  update();
  return {
    el,
    input,
    get: () => input.value,
    validate: () => {
      const r = checkExpression(input.value, { kind });
      return r && r.error ? r.error : null;
    },
  };
}

/** The full expression editor window. Resolves to the new text, or null when cancelled. */
export function openExpressionEditor(initial, { title = 'Expression', kind = 'number' } = {}) {
  const ta = h('textarea', { class: 'input mono ev-expr-area', rows: 4, spellcheck: false, value: initial ?? '' });
  const status = h('div', { class: 'ev-expr-status' });
  const update = () => {
    const r = checkExpression(ta.value, { kind });
    status.textContent = r ? r.error || r.warning : 'Looks good.';
    status.className = `ev-expr-status ${r && r.error ? 'error' : r && r.warning ? 'warn' : 'ok'}`;
  };
  const insert = (before, after = '') => {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    const selected = ta.value.slice(s, e);
    ta.setRangeText(before + selected + after, s, e, 'end');
    const caret = s + before.length + selected.length;
    ta.setSelectionRange(caret, caret);
    ta.focus();
    update();
  };
  ta.addEventListener('input', update);
  const menuBtn = (label, items) => h('button', {
    class: 'btn small', type: 'button',
    onclick: (e) => showMenu(items(), { anchor: e.currentTarget }),
  }, label, icon('chevronDown', 12));
  const opBtn = (text, ins = text) => h('button', { class: 'btn small mono', type: 'button', onclick: () => insert(ins) }, text);
  const tools = h('div', { class: 'ev-expr-tools' },
    menuBtn('Functions', () => insertMenuItems(insert).fnItems),
    menuBtn('Object values', () => insertMenuItems(insert).objItems),
    menuBtn('Globals', () => insertMenuItems(insert).globalItems),
    h('span', { class: 'sep' }),
    opBtn('+', ' + '), opBtn('-', ' - '), opBtn('*', ' * '), opBtn('/', ' / '), opBtn('( )', '('),
    opBtn('=', ' = '), opBtn('<>', ' <> '), opBtn('<', ' < '), opBtn('>', ' > '), opBtn('and', ' and '), opBtn('or', ' or '),
    opBtn('"text"', '"'));
  const help = h('div', { class: 'hint ev-expr-help' },
    kind === 'text'
      ? 'Text goes in double quotes. Join pieces with +, e.g. "Score: " + Str(Global("Score")).'
      : 'Numbers and math: 2 * (X("Hero") + 8). Random(10) gives 0-9. Comparisons give 1 or 0.');
  let api;
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const ok = api.foot.querySelector('.btn.primary');
      if (ok) ok.click();
    }
  });
  update();
  api = openDialog({
    title,
    width: 620,
    className: 'ev-expr-dlg',
    content: h('div', { class: 'col' }, tools, ta, status, help),
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: 'OK',
        primary: true,
        onClick: () => {
          const r = checkExpression(ta.value, { kind });
          if (r && r.error) {
            status.textContent = r.error;
            status.className = 'ev-expr-status error';
            return false;
          }
          return ta.value;
        },
      },
    ],
  });
  setTimeout(() => {
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, 0);
  return api.result.then((v) => (v === undefined ? null : v));
}
