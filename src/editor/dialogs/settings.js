// Preferences: theme, editing (grid, snap, autosave), keyboard shortcuts.
import '../styles/views.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';
import { prefs, setPref, savePrefs, shortcutFor, setShortcut, resetShortcuts, displayCombo, normalizeCombo, resetLayout } from '../prefs.js';
import { clearAutosave, autosaveNow } from '../storage.js';
import { remountDocks } from '../ui/layout.js';

/** Turn a key event into a shortcut combo (ignores lone modifier keys). */
function comboFromKey(e) {
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  let key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  return normalizeCombo([...mods, key].join('+'));
}

function shortcutButton(id, onChange) {
  const btn = h('button', { class: 'btn small key-capture', type: 'button', title: 'Click, then press the new shortcut. Escape cancels, Backspace clears.' }, displayCombo(shortcutFor(id)) || 'none');
  const stop = () => {
    btn.classList.remove('listening');
    window.removeEventListener('keydown', onKey, true);
    btn.textContent = displayCombo(shortcutFor(id)) || 'none';
  };
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      stop();
      return;
    }
    if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      setShortcut(id, '');
      stop();
      onChange();
      return;
    }
    const combo = comboFromKey(e);
    if (!combo) return;
    setShortcut(id, combo);
    stop();
    onChange();
  };
  btn.addEventListener('click', () => {
    if (btn.classList.contains('listening')) {
      stop();
      return;
    }
    btn.classList.add('listening');
    btn.textContent = 'Press keys...';
    window.addEventListener('keydown', onKey, true);
  });
  return btn;
}

function shortcutsPane() {
  const filter = h('input', { class: 'input shortcut-filter', type: 'search', placeholder: 'Find a command' });
  const tbody = h('tbody');
  const render = () => {
    clear(tbody);
    const q = filter.value.trim().toLowerCase();
    const counts = new Map();
    for (const id of app.commands.keys()) {
      const c = shortcutFor(id);
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    }
    const cmds = [...app.commands.values()].filter((c) => !q || `${c.label} ${shortcutFor(c.id)}`.toLowerCase().includes(q))
      .sort((a, b) => a.label.localeCompare(b.label));
    for (const c of cmds) {
      const combo = shortcutFor(c.id);
      const conflict = combo && counts.get(combo) > 1;
      const custom = Object.prototype.hasOwnProperty.call(prefs.shortcuts, c.id);
      tbody.appendChild(h('tr', { class: conflict && 'conflict', dataset: { command: c.id } },
        h('td', null, c.icon ? icon(c.icon, 14) : null, ' ', c.label, conflict ? h('span', { class: 'error small' }, '  (same keys as another command)') : null),
        h('td', null, shortcutButton(c.id, render)),
        h('td', null, custom ? h('button', { class: 'icon-btn', title: `Back to the default (${displayCombo(normalizeCombo(c.keys || '')) || 'none'})`, onclick: () => {
          delete prefs.shortcuts[c.id];
          savePrefs();
          render();
        } }, icon('restart', 14)) : null)));
    }
  };
  filter.addEventListener('input', render);
  render();
  return h('div', { class: 'settings-pane' },
    h('p', { class: 'muted small' }, 'Click a shortcut and press the keys you want. "Ctrl" means Cmd on a Mac. Shortcuts without Ctrl or Alt only work when you are not typing in a field.'),
    filter,
    h('table', { class: 'table shortcut-table' }, h('thead', null, h('tr', null, h('th', null, 'Command'), h('th', null, 'Shortcut'), h('th', null, ''))), tbody),
    h('div', null, h('button', { class: 'btn small', onclick: async () => {
      if (await confirmDialog('Put every keyboard shortcut back to its default?', { okLabel: 'Reset shortcuts' })) {
        resetShortcuts();
        render();
      }
    } }, 'Reset all shortcuts')));
}

function generalPane() {
  const themeCard = (value, label) => h('button', {
    class: ['theme-card', prefs.theme === value && 'on'],
    dataset: { theme: value },
    onclick: (e) => {
      setPref('theme', value);
      e.currentTarget.parentNode.querySelectorAll('.theme-card').forEach((c) => c.classList.toggle('on', c.dataset.theme === value));
    },
  }, h('div', { class: `theme-swatch ${value}` }), label);
  const check = (key, label, hint) => h('label', { class: 'field field-bool' },
    h('input', { type: 'checkbox', checked: !!prefs[key], onchange: (e) => setPref(key, e.target.checked) }),
    h('span', null, label), hint ? h('span', { class: 'hint' }, hint) : null);
  return h('div', { class: 'settings-pane form' },
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Theme'), h('div', { class: 'theme-choice' }, themeCard('dark', 'Dark'), themeCard('light', 'Light'))),
    h('div', { class: 'field' }, h('label', { class: 'field-label' }, 'Grid size (pixels)'),
      h('input', { class: 'input num', type: 'number', min: 2, max: 256, value: prefs.gridSize, onchange: (e) => setPref('gridSize', Math.max(2, Math.min(256, Math.round(Number(e.target.value) || 16)))) })),
    check('showGrid', 'Show the grid in the frame editor'),
    check('snap', 'Snap objects to the grid'),
    check('autosave', 'Autosave in this browser', 'Keeps a copy of the open project in browser storage, so nothing is lost if the tab closes. Use File > Save to keep a file.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: async () => {
        const where = await autosaveNow();
        app.status(where ? 'Saved a copy in the browser' : 'Could not save a copy in the browser', where ? 'info' : 'error');
      } }, 'Autosave now'),
      h('button', { class: 'btn small', onclick: async () => {
        if (await confirmDialog('Delete the autosaved copy from this browser? The open project stays open.', { okLabel: 'Delete copy', danger: true })) {
          await clearAutosave();
          app.status('Autosaved copy deleted');
        }
      } }, 'Delete autosaved copy'),
      h('button', { class: 'btn small', onclick: () => {
        resetLayout();
        remountDocks();
        app.status('Panels are back in their default places');
      } }, 'Reset panel layout')));
}

function openSettings(tab = 'general') {
  const panes = { general: ['General', generalPane], shortcuts: ['Keyboard shortcuts', shortcutsPane] };
  const body = h('div');
  const tabs = h('div', { class: 'dlg-tabs', role: 'tablist' });
  const show = (id) => {
    clear(body);
    body.appendChild(panes[id][1]());
    tabs.querySelectorAll('.dlg-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === id));
  };
  for (const [id, [label]] of Object.entries(panes)) tabs.appendChild(h('button', { class: 'dlg-tab', role: 'tab', dataset: { tab: id }, onclick: () => show(id) }, label));
  show(panes[tab] ? tab : 'general');
  openDialog({ title: 'Preferences', width: 620, height: Math.min(window.innerHeight - 40, 640), className: 'settings-dlg', content: h('div', null, tabs, body), buttons: [{ label: 'Done', primary: true }] });
}

app.provide('openSettings', openSettings);
