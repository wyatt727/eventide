// Extensions manager: plain-JS extensions stored in the project. They add object types, conditions, actions
// and expression functions to both the editor and the exported game. See docs/EXTENSIONS.md.
import '../styles/views.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog, promptDialog, confirmDialog } from '../ui/dialogs.js';
import { registry, Registry } from '../../runtime/index.js';
import { makeExtensionApi } from '../../runtime/extensions.js';
import { EXAMPLE_EXTENSION, EXAMPLE_EXTENSION_NAME } from '../extensions-example.js';

/** Run one extension's code against a registry. Returns { ok, error, added: { types, conditions, actions, expressions } }. */
export function tryExtension(code, reg) {
  const before = { types: reg.objectTypes.size, conditions: reg.conditions.size, actions: reg.actions.size, expressions: reg.expressions.size };
  try {
    // eslint-disable-next-line no-new-func
    new Function('Eventide', `"use strict";\n${code}`)(makeExtensionApi(reg));
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return {
    ok: true,
    added: {
      types: reg.objectTypes.size - before.types,
      conditions: reg.conditions.size - before.conditions,
      actions: reg.actions.size - before.actions,
      expressions: reg.expressions.size - before.expressions,
    },
  };
}

function describeResult(r) {
  if (!r.ok) return `Error: ${r.error}`;
  const parts = Object.entries(r.added).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${n === 1 ? k.replace(/s$/, '') : k}`);
  return `Works. ${parts.length ? `Adds ${parts.join(', ')}.` : 'It ran without adding anything new.'}`;
}

function openExtensions() {
  if (!app.project) return;
  let selected = app.project.extensions.length ? 0 : -1;
  const list = h('div', { class: 'ext-list' });
  const editor = h('div', { class: 'form' });
  const result = h('div', { class: 'ext-result' });

  const apply = (i) => {
    const ext = app.project.extensions[i];
    if (!ext) return;
    // Check it on a scratch registry first so a broken extension can't leave half its parts behind.
    const scratch = new Registry();
    const test = tryExtension(ext.code, scratch);
    if (!test.ok) {
      result.textContent = describeResult(test);
      result.className = 'ext-result bad';
      return;
    }
    const r = tryExtension(ext.code, registry);
    result.textContent = `${describeResult(test)} ${r.ok ? 'Now active in the editor.' : ''}`;
    result.className = `ext-result ${r.ok ? 'ok' : 'bad'}`;
    app.emit('project', { label: 'extensions' });
  };

  const renderList = () => {
    clear(list);
    const exts = app.project.extensions;
    if (!exts.length) list.appendChild(h('div', { class: 'muted small' }, 'This project has no extensions yet. Start from the example to see how they work.'));
    exts.forEach((ext, i) => {
      list.appendChild(h('div', { class: ['ext-row', i === selected && 'active'], dataset: { index: i } },
        h('input', { type: 'checkbox', checked: ext.enabled !== false, title: 'Enabled', 'aria-label': `Enable ${ext.name}`, onchange: (e) => {
          app.commit('Toggle extension', (p) => {
            p.extensions[i].enabled = e.target.checked;
          });
          if (e.target.checked) apply(i);
          else app.status('Disabled. Reload the project for the editor to forget what it added; the game will not load it.');
        } }),
        h('span', { class: 'name', onclick: () => { selected = i; render(); } }, ext.name),
        h('button', { class: 'icon-btn', title: 'Rename', onclick: async () => {
          const name = await promptDialog('Rename extension', { value: ext.name, validate: (v) => (v.trim() ? null : 'Please type a name.') });
          if (name) {
            app.commit('Rename extension', (p) => { p.extensions[i].name = name.trim(); });
            render();
          }
        } }, icon('pencil', 14)),
        h('button', { class: 'icon-btn', title: 'Delete', onclick: async () => {
          if (!(await confirmDialog(`Delete the extension "${ext.name}"? Objects, conditions and actions that use it will stop working.`, { danger: true, okLabel: 'Delete' }))) return;
          app.commit('Delete extension', (p) => { p.extensions.splice(i, 1); });
          selected = Math.min(selected, app.project.extensions.length - 1);
          render();
        } }, icon('trash', 14))));
    });
  };

  const renderEditor = () => {
    clear(editor);
    result.textContent = '';
    const ext = app.project.extensions[selected];
    if (!ext) return;
    const ta = h('textarea', {
      class: 'input ext-code no-enter', spellcheck: false, value: ext.code, rows: 18, 'aria-label': 'Extension code',
      oninput: (e) => {
        const i = selected;
        app.commit('Edit extension', (p) => { p.extensions[i].code = e.target.value; }, { merge: `ext-${ext.name}`, silent: true });
      },
      onkeydown: (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = e.target.selectionStart;
          e.target.setRangeText('  ', s, e.target.selectionEnd, 'end');
          e.target.dispatchEvent(new Event('input'));
        }
      },
    });
    editor.appendChild(ta);
    editor.appendChild(h('div', { class: 'row' },
      h('button', { class: 'btn small primary', onclick: () => apply(selected) }, icon('check', 14), 'Check and apply'),
      h('span', { class: 'muted small' }, 'Runs the code now so the editor knows the new parts. Exported games run it at start.')));
    editor.appendChild(result);
  };

  const render = () => {
    renderList();
    renderEditor();
  };

  const add = (name, code) => {
    app.commit('Add extension', (p) => { p.extensions.push({ name, code, enabled: true }); });
    selected = app.project.extensions.length - 1;
    render();
    apply(selected);
  };

  render();
  openDialog({
    title: 'Extensions',
    className: 'ext-dlg',
    width: 760,
    height: Math.min(window.innerHeight - 40, 680),
    resizable: true,
    content: h('div', { class: 'settings-pane' },
      h('p', { class: 'muted small' }, 'Extensions are JavaScript that add new objects, conditions, actions and expression functions. They are saved inside the project and exported with the game. Only use code you trust.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: async () => {
          const name = await promptDialog('New extension', { label: 'Name', value: 'My extension', validate: (v) => (v.trim() ? null : 'Please type a name.') });
          if (name) add(name.trim(), '// Eventide.registerAction({ ... });\n');
        } }, icon('plus', 14), 'New extension'),
        h('button', { class: 'btn small', onclick: () => add(EXAMPLE_EXTENSION_NAME, EXAMPLE_EXTENSION) }, icon('sparkle', 14), 'Add the example'),
        h('button', { class: 'btn small', onclick: () => app.call('openHelp', 'extensions') }, icon('help', 14), 'API reference')),
      list,
      editor),
    buttons: [{ label: 'Done', primary: true }],
  });
}

app.provide('openExtensions', openExtensions);
