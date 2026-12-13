// Global values and global texts: named, shared by every frame, kept when the frame changes.
import '../styles/views.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from '../ui/dialogs.js';
import { registry, eventHolders } from '../../runtime/index.js';
import { walkEvents } from '../../runtime/util.js';

const NAME_RE = /^[A-Za-z_][\w ]{0,31}$/;

/** Rename a global everywhere it is used: condition/action params and expressions. */
export function renameGlobalRefs(project, kind, oldName, newName) {
  const paramType = kind === 'values' ? 'global' : 'gstring';
  const fnName = kind === 'values' ? 'Global' : 'GlobalText';
  const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${fnName}\\(\\s*"${esc}"\\s*\\)`, 'gi');
  const fix = (item, defs) => {
    const def = defs.get(item.code);
    if (!def || !item.params) return;
    for (const p of def.params || []) {
      const v = item.params[p.key];
      if (p.type === paramType && v === oldName) item.params[p.key] = newName;
      else if ((p.type === 'expr' || p.type === 'sexpr') && typeof v === 'string') item.params[p.key] = v.replace(re, `${fnName}("${newName}")`);
    }
  };
  for (const f of eventHolders(project)) {
    walkEvents(f.events, (item) => {
      for (const c of item.conditions || []) fix(c, registry.conditions);
      for (const a of item.actions || []) fix(a, registry.actions);
    });
  }
}

function openGlobals() {
  if (!app.project) return;
  const body = h('div', { class: 'settings-pane' });
  const err = h('div', { class: 'field-error' });

  const table = (kind) => {
    const list = app.project.globals[kind];
    const isText = kind === 'strings';
    const tbody = h('tbody');
    list.forEach((g, i) => {
      const nameInput = h('input', {
        class: 'input', value: g.name, spellcheck: false, 'aria-label': 'Name',
        onchange: (e) => {
          const v = e.target.value.trim();
          if (!NAME_RE.test(v)) {
            err.textContent = 'Names start with a letter and use letters, digits, spaces or _ (up to 32).';
            e.target.value = g.name;
            return;
          }
          if (list.some((o, j) => j !== i && o.name.toLowerCase() === v.toLowerCase())) {
            err.textContent = `There is already a global ${isText ? 'text' : 'value'} called "${v}".`;
            e.target.value = g.name;
            return;
          }
          err.textContent = '';
          const old = g.name;
          app.commit('Rename global', (p) => {
            p.globals[kind][i].name = v;
            renameGlobalRefs(p, kind, old, v);
          });
          render();
        },
      });
      const valueInput = h('input', {
        class: ['input', !isText && 'num'], type: isText ? 'text' : 'number', step: 'any', value: g.value, 'aria-label': 'Starting value',
        onchange: (e) => {
          const v = isText ? e.target.value : Number(e.target.value) || 0;
          app.commit('Change global', (p) => {
            p.globals[kind][i].value = v;
          }, { merge: `global-${kind}-${i}` });
        },
      });
      tbody.appendChild(h('tr', null,
        h('td', null, nameInput),
        h('td', null, valueInput),
        h('td', null, h('button', { class: 'icon-btn', title: 'Remove', 'aria-label': `Remove ${g.name}`, onclick: () => {
          app.commit('Remove global', (p) => {
            p.globals[kind].splice(i, 1);
          });
          render();
        } }, icon('trash', 14)))));
    });
    const add = () => {
      const used = new Set(list.map((g) => g.name.toLowerCase()));
      const base = isText ? 'Text' : 'Value';
      let n = list.length + 1;
      while (used.has(`${base} ${n}`.toLowerCase())) n++;
      const name = `${base} ${n}`;
      app.commit('Add global', (p) => {
        p.globals[kind].push({ name, value: isText ? '' : 0 });
      });
      render();
    };
    return h('div', null,
      h('h3', { class: 'row', style: { margin: '6px 0' } }, icon(isText ? 'text' : 'counter', 15), isText ? 'Global texts' : 'Global values'),
      list.length
        ? h('table', { class: 'table globals-table', dataset: { kind } }, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Starting value'), h('th', null, ''))), tbody)
        : h('div', { class: 'muted small' }, 'None yet.'),
      h('button', { class: 'btn small', style: { marginTop: '6px' }, onclick: add }, icon('plus', 14), isText ? 'Add a global text' : 'Add a global value'));
  };

  const render = () => {
    clear(body);
    body.appendChild(h('p', { class: 'muted small' }, 'Globals are shared by every frame and keep their value when the frame changes. In expressions use Global("Name") and GlobalText("Name").'));
    body.appendChild(table('values'));
    body.appendChild(table('strings'));
    body.appendChild(err);
  };
  render();
  openDialog({ title: 'Global values and texts', width: 560, content: body, buttons: [{ label: 'Done', primary: true }] });
}

app.provide('openGlobals', openGlobals);
