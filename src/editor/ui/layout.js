// The editor window: menu bar, toolbar, two dock columns of panels, the center view with tabs, status bar.
// Panels can be dragged by their title between columns and reordered, collapsed, hidden and the columns resized.
// The layout is saved in prefs.
// On narrow screens (phones, small tablets) the menu bar and toolbar fold into a compact bar with a menu button,
// and the two dock columns become slide-out drawers opened from that bar.
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { app } from '../app.js';
import { prefs, savePrefs, shortcutFor, displayCombo, comboFromEvent, commandForCombo } from '../prefs.js';
import { showMenu } from './menu.js';
import { isDialogOpen } from './dialogs.js';
import { isTypingTarget } from '../dom.js';

let shell;
const mountedPanels = new Map(); // id -> { el, handle }
let viewHost;
let tabsEl;
let currentView = null;
const COMPACT_QUERY = '(max-width: 900px)';
const compactMQ = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(COMPACT_QUERY) : null;
export const isCompactLayout = () => !!(compactMQ && compactMQ.matches);

// ---------------------------------------------------------------- menu bar
/** menus: [{ label, items: () => menu items }] */
export function buildMenuBar(menus) {
  const bar = h('nav', { class: 'menubar', role: 'menubar' });
  let openIndex = -1;
  const buttons = menus.map((m, i) => {
    const btn = h('button', { class: 'menubar-item', role: 'menuitem', dataset: { menu: m.label.toLowerCase() } }, m.label);
    const open = () => {
      openIndex = i;
      btn.classList.add('open');
      showMenu(m.items(), {
        anchor: btn,
        onClose: () => {
          btn.classList.remove('open');
          if (openIndex === i) openIndex = -1;
        },
      });
    };
    btn.addEventListener('click', () => {
      if (openIndex === i) return;
      open();
    });
    btn.addEventListener('mouseenter', () => {
      if (openIndex !== -1 && openIndex !== i) open();
    });
    return btn;
  });
  buttons.forEach((b) => bar.appendChild(b));
  return bar;
}

/** Menu item for a registered command (label, shortcut and enabled state come from the command). */
export function cmd(id, extra = {}) {
  const c = app.commands.get(id);
  if (!c) return null;
  return {
    id,
    label: extra.label || c.label,
    icon: extra.icon || c.icon,
    shortcut: displayCombo(shortcutFor(id)),
    disabled: c.enabled ? !c.enabled() : false,
    checked: c.checked ? c.checked() : false,
    run: () => app.run(id),
  };
}

// ---------------------------------------------------------------- toolbar
export function toolButton(id, { label, iconName } = {}) {
  const c = app.commands.get(id);
  const btn = h('button', {
    class: 'tool-btn',
    title: `${label || c.label}${shortcutFor(id) ? ` (${displayCombo(shortcutFor(id))})` : ''}`,
    'aria-label': label || c.label,
    dataset: { cmd: id },
    onclick: () => app.run(id),
  }, icon(iconName || c.icon || 'dots', 18));
  return btn;
}

export function refreshToolbar() {
  if (!shell) return;
  for (const b of shell.querySelectorAll('[data-cmd]')) {
    const c = app.commands.get(b.dataset.cmd);
    if (!c) continue;
    b.disabled = c.enabled ? !c.enabled() : false;
    b.classList.toggle('on', c.checked ? !!c.checked() : false);
  }
}

// ---------------------------------------------------------------- docks
function panelEl(def) {
  const collapsed = prefs.layout.collapsed.includes(def.id);
  const body = h('div', { class: 'panel-body' });
  const head = h('div', { class: 'panel-head', draggable: true, title: 'Drag to move this panel' },
    h('button', {
      class: 'icon-btn panel-caret', title: 'Collapse or expand', 'aria-label': `Collapse ${def.title}`,
      onclick: () => togglePanel(def.id),
    }, icon('chevronDown', 12)),
    def.icon ? icon(def.icon, 14) : null,
    h('span', { class: 'panel-title' }, def.title),
    h('span', { class: 'panel-tools' }),
    h('button', { class: 'icon-btn', title: 'Hide this panel (View menu shows it again)', 'aria-label': `Hide ${def.title}`, onclick: () => hidePanel(def.id, true) }, icon('x', 12)));
  const el = h('section', { class: ['panel', collapsed && 'collapsed'], dataset: { panel: def.id } }, head, body);
  head.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/x-eventide-panel', def.id);
    e.dataTransfer.effectAllowed = 'move';
    el.classList.add('dragging');
    shell.classList.add('dragging-panel');
  });
  head.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    shell.classList.remove('dragging-panel');
    for (const d of shell.querySelectorAll('.drop-before,.drop-after')) d.classList.remove('drop-before', 'drop-after');
  });
  return { el, body, tools: head.querySelector('.panel-tools') };
}

function setupDock(dock, column) {
  dock.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('application/x-eventide-panel')) return;
    e.preventDefault();
    for (const d of shell.querySelectorAll('.drop-before,.drop-after')) d.classList.remove('drop-before', 'drop-after');
    const target = e.target.closest('.panel');
    if (target && dock.contains(target)) {
      const r = target.getBoundingClientRect();
      target.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    } else dock.classList.add('drop-after');
  });
  dock.addEventListener('dragleave', (e) => {
    if (!dock.contains(e.relatedTarget)) dock.classList.remove('drop-after');
  });
  dock.addEventListener('drop', (e) => {
    const id = e.dataTransfer.getData('application/x-eventide-panel');
    if (!id) return;
    e.preventDefault();
    const target = e.target.closest('.panel');
    let index = prefs.layout[column].length;
    if (target && dock.contains(target)) {
      const r = target.getBoundingClientRect();
      index = prefs.layout[column].indexOf(target.dataset.panel) + (e.clientY < r.top + r.height / 2 ? 0 : 1);
    }
    movePanel(id, column, index);
  });
}

export function movePanel(id, column, index) {
  const L = prefs.layout;
  for (const col of ['left', 'right']) {
    const i = L[col].indexOf(id);
    if (i >= 0) {
      L[col].splice(i, 1);
      if (col === column && i < index) index--;
    }
  }
  L[column].splice(Math.max(0, Math.min(index, L[column].length)), 0, id);
  L.hidden = L.hidden.filter((x) => x !== id);
  savePrefs();
  renderDocks();
}

export function togglePanel(id) {
  const L = prefs.layout;
  if (L.collapsed.includes(id)) L.collapsed = L.collapsed.filter((x) => x !== id);
  else L.collapsed.push(id);
  savePrefs();
  const m = mountedPanels.get(id);
  if (m) m.el.classList.toggle('collapsed', L.collapsed.includes(id));
}

export function hidePanel(id, hidden) {
  const L = prefs.layout;
  L.hidden = L.hidden.filter((x) => x !== id);
  if (hidden) L.hidden.push(id);
  else if (!L.left.includes(id) && !L.right.includes(id)) {
    const def = app.panels.get(id);
    L[def ? def.column : 'right'].push(id);
  }
  savePrefs();
  renderDocks();
}

export function renderDocks() {
  if (!shell) return;
  const L = prefs.layout;
  // Panels registered after the layout was saved go to their default column.
  for (const def of [...app.panels.values()].sort((a, b) => a.order - b.order)) {
    if (!L.left.includes(def.id) && !L.right.includes(def.id)) L[def.column === 'left' ? 'left' : 'right'].push(def.id);
  }
  for (const col of ['left', 'right']) L[col] = L[col].filter((id) => app.panels.has(id));
  for (const [id, m] of mountedPanels) {
    if (L.hidden.includes(id)) {
      if (m.handle && m.handle.unmount) m.handle.unmount();
      m.el.remove();
      mountedPanels.delete(id);
    }
  }
  for (const col of ['left', 'right']) {
    const dock = shell.querySelector(`.dock-${col}`);
    const ids = L[col].filter((id) => !L.hidden.includes(id));
    for (const id of ids) {
      let m = mountedPanels.get(id);
      if (!m) {
        const def = app.panels.get(id);
        const p = panelEl(def);
        m = { el: p.el, handle: null };
        mountedPanels.set(id, m);
        dock.appendChild(p.el);
        try {
          m.handle = def.mount(p.body, { tools: p.tools }) || null;
        } catch (e) {
          console.error(e);
          p.body.appendChild(h('div', { class: 'error pad' }, `This panel failed to load: ${e.message}`));
        }
      }
      dock.appendChild(m.el); // moves it into order
    }
    dock.classList.toggle('empty', ids.length === 0);
  }
  shell.style.setProperty('--left-w', `${L.leftWidth}px`);
  shell.style.setProperty('--right-w', `${L.rightWidth}px`);
}

function splitter(side) {
  const el = h('div', { class: `splitter splitter-${side}`, title: 'Drag to resize' });
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const start = e.clientX;
    const key = side === 'left' ? 'leftWidth' : 'rightWidth';
    const w0 = prefs.layout[key];
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - start;
      prefs.layout[key] = Math.max(160, Math.min(560, w0 + (side === 'left' ? dx : -dx)));
      shell.style.setProperty(`--${side}-w`, `${prefs.layout[key]}px`);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      savePrefs();
      app.emit('resize');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
  return el;
}

// ---------------------------------------------------------------- center views
function renderTabs() {
  clear(tabsEl);
  const views = [...app.views.values()].sort((a, b) => a.order - b.order);
  for (const v of views) {
    tabsEl.appendChild(h('button', {
      class: ['tab', app.view === v.id && 'active'],
      role: 'tab',
      'aria-selected': app.view === v.id ? 'true' : 'false',
      dataset: { view: v.id },
      title: `${v.title}${v.command && shortcutFor(v.command) ? ` (${displayCombo(shortcutFor(v.command))})` : ''}`,
      onclick: () => app.setView(v.id),
    }, v.icon ? icon(v.icon, 15) : null, h('span', null, v.title)));
  }
  const f = app.frame;
  tabsEl.appendChild(h('div', { class: 'tab-spacer' }));
  if (f) tabsEl.appendChild(h('div', { class: 'tab-frame', title: 'Current frame' }, icon('frame', 14), f.name));
}

function showView(id) {
  if (currentView && currentView.handle && currentView.handle.unmount) currentView.handle.unmount();
  clear(viewHost);
  app.activeView = null;
  const def = app.views.get(id);
  if (!def) return;
  const container = h('div', { class: `view view-${id}` });
  viewHost.appendChild(container);
  let handle = null;
  try {
    handle = def.mount(container) || null;
  } catch (e) {
    console.error(e);
    container.appendChild(h('div', { class: 'error pad' }, `This view failed to load: ${e.message}`));
  }
  currentView = { id, handle };
  app.activeView = handle;
  renderTabs();
}

// ---------------------------------------------------------------- keyboard
function onKeyDown(e) {
  if (isDialogOpen()) return;
  if (document.querySelector('.menu')) return;
  if (e.key === 'Escape' && shell && shell.dataset.drawer) {
    e.preventDefault();
    closeDrawer();
    return;
  }
  if (document.body.classList.contains('previewing') && !e.target.closest('.preview-tools')) return;
  const combo = comboFromEvent(e);
  if (!combo) return;
  const typing = isTypingTarget(e.target);
  // While typing, only commands with a modifier (Ctrl+S, Ctrl+Z...) apply, and text editing keeps its own
  // undo/copy/paste/select-all.
  if (typing && (!/^(Ctrl|Alt)\+/.test(combo) || /^Ctrl\+(Z|Y|C|V|X|A|Shift\+Z)$/.test(combo))) return;
  const id = commandForCombo(combo);
  if (!id) return;
  e.preventDefault();
  app.run(id);
}

// ---------------------------------------------------------------- status bar
function statusBar() {
  const text = h('span', { class: 'status-text' }, 'Ready');
  const right = h('span', { class: 'status-right' });
  const el = h('footer', { class: 'statusbar', role: 'status' }, text, right);
  let t;
  app.on('status', ({ text: msg, kind }) => {
    text.textContent = msg;
    el.dataset.kind = kind;
    clearTimeout(t);
    t = setTimeout(() => {
      text.textContent = 'Ready';
      el.dataset.kind = 'info';
    }, kind === 'error' ? 9000 : 5000);
  });
  const updateRight = () => {
    if (!app.project) {
      right.textContent = '';
      return;
    }
    const s = app.project.settings;
    right.textContent = `${app.project.name}${app.dirty ? ' *' : ''}  |  ${s.width}x${s.height} @ ${s.fps} fps  |  ${app.project.frames.length} frame${app.project.frames.length === 1 ? '' : 's'}`;
  };
  app.on('project', updateRight);
  app.on('load', updateRight);
  app.on('dirty', updateRight);
  app.on('autosaved', ({ where }) => {
    right.title = `Autosaved to ${where === 'indexedDB' ? 'browser database' : 'browser storage'} at ${new Date().toLocaleTimeString()}`;
  });
  return el;
}

// ---------------------------------------------------------------- compact layout: drawers and menu button
/** Open the left or right panel drawer (compact layout). Same side again, or null, closes it. */
export function toggleDrawer(side) {
  if (!shell) return;
  openDrawer(shell.dataset.drawer === side ? null : side);
}

export function openDrawer(side) {
  if (!shell) return;
  const next = side === 'left' || side === 'right' ? side : '';
  if ((shell.dataset.drawer || '') === next) return;
  if (next) shell.dataset.drawer = next;
  else delete shell.dataset.drawer;
  for (const b of shell.querySelectorAll('[data-drawer-toggle]')) {
    const on = b.dataset.drawerToggle === next;
    b.classList.toggle('on', on);
    b.setAttribute('aria-expanded', on ? 'true' : 'false');
  }
  for (const col of ['left', 'right']) {
    const dock = shell.querySelector(`.dock-${col}`);
    if (dock && isCompactLayout()) dock.setAttribute('aria-hidden', next === col ? 'false' : 'true');
    else if (dock) dock.removeAttribute('aria-hidden');
  }
  if (next) {
    const dock = shell.querySelector(`.dock-${next}`);
    const close = dock && dock.querySelector('.drawer-close');
    if (close) close.focus({ preventScroll: true });
  }
}

export function closeDrawer() {
  openDrawer(null);
}

function drawerHead(side) {
  return h('div', { class: 'drawer-head' },
    icon(side === 'left' ? 'panelLeft' : 'panelRight', 16),
    h('span', { class: 'drawer-title' }, side === 'left' ? 'Project and objects' : 'Properties and layers'),
    h('button', { class: 'icon-btn drawer-close', title: 'Close', 'aria-label': 'Close the panels', onclick: () => closeDrawer() }, icon('x', 18)));
}

/** The phone menu: one list of the menu bar's menus; picking one opens that menu in place. */
function openCompactMenu(btn, menus) {
  btn.classList.add('open');
  const done = () => btn.classList.remove('open');
  showMenu(menus.map((m) => ({
    label: m.label,
    id: `menu-${m.label.toLowerCase()}`,
    run: () => {
      btn.classList.add('open');
      showMenu(m.items(), { anchor: btn, onClose: done });
    },
  })), { anchor: btn, onClose: done });
}

function compactBar(menus) {
  const toggle = (side, label, iconName, title) => h('button', {
    class: 'tool-btn cb-drawer',
    title,
    'aria-label': title,
    'aria-expanded': 'false',
    dataset: { drawerToggle: side },
    onclick: () => toggleDrawer(side),
  }, icon(iconName, 20), h('span', { class: 'cb-label' }, label));
  const menuBtn = h('button', { class: 'tool-btn cb-menu', title: 'Menu', 'aria-label': 'Menu', 'aria-haspopup': 'menu' }, icon('menu', 20));
  menuBtn.addEventListener('click', () => openCompactMenu(menuBtn, menus));
  return h('div', { class: 'compactbar', role: 'toolbar', 'aria-label': 'Main' },
    menuBtn,
    toggle('left', 'Project', 'panelLeft', 'Show the project tree and object library'),
    h('span', { class: 'cb-sep' }),
    app.commands.has('undo') ? toolButton('undo') : null,
    app.commands.has('redo') ? toolButton('redo') : null,
    h('span', { class: 'spacer' }),
    app.commands.has('runApp') ? toolButton('runApp') : null,
    toggle('right', 'Properties', 'panelRight', 'Show the properties and layers of the selection'));
}

/**
 * Build the whole editor window into `root`.
 * opts: { menus, toolbar: [command ids | '|' separators] }
 */
export function buildShell(root, { menus, toolbar }) {
  const toolbarEl = h('div', { class: 'toolbar', role: 'toolbar' });
  for (const t of toolbar) {
    if (t === '|') toolbarEl.appendChild(h('span', { class: 'tool-sep' }));
    else if (app.commands.has(t)) toolbarEl.appendChild(toolButton(t));
  }
  tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  viewHost = h('div', { class: 'view-host' });
  shell = h('div', { class: 'shell' },
    h('header', { class: 'topbar' }, h('div', { class: 'brand', title: 'Eventide' }, h('span', { class: 'brand-mark' }), h('span', { class: 'brand-name' }, 'Eventide')), buildMenuBar(menus), toolbarEl, compactBar(menus)),
    h('div', { class: 'main' },
      h('aside', { class: 'dock dock-left', 'aria-label': 'Left panels' }, drawerHead('left')),
      splitter('left'),
      h('main', { class: 'center' }, tabsEl, viewHost),
      splitter('right'),
      h('aside', { class: 'dock dock-right', 'aria-label': 'Right panels' }, drawerHead('right')),
      h('div', { class: 'drawer-scrim', 'aria-hidden': 'true', onclick: () => closeDrawer() })),
    statusBar());
  clear(root);
  root.appendChild(shell);
  setupDock(shell.querySelector('.dock-left'), 'left');
  setupDock(shell.querySelector('.dock-right'), 'right');
  renderDocks();

  app.on('view', ({ id }) => showView(id));
  app.on('frame', () => {
    if (currentView && currentView.handle && currentView.handle.frameChanged) currentView.handle.frameChanged();
    renderTabs();
  });
  app.on('load', () => showView(app.view));
  app.on('project', renderTabs);
  app.on('prefs', () => {
    renderTabs();
    refreshToolbar();
  });
  for (const evt of ['history', 'project', 'selection', 'view', 'load', 'frame']) app.on(evt, refreshToolbar);
  // In the compact layout a drawer gets out of the way once its job is done.
  app.on('placed', () => {
    if (isCompactLayout()) closeDrawer();
  });
  app.on('frame', () => {
    if (isCompactLayout() && shell.dataset.drawer === 'left') closeDrawer();
  });
  app.on('load', () => closeDrawer());
  if (compactMQ) {
    const onChange = () => {
      closeDrawer();
      shell.classList.toggle('compact', isCompactLayout());
      for (const col of ['left', 'right']) shell.querySelector(`.dock-${col}`).removeAttribute('aria-hidden');
      if (isCompactLayout()) for (const col of ['left', 'right']) shell.querySelector(`.dock-${col}`).setAttribute('aria-hidden', 'true');
      app.emit('resize');
    };
    if (compactMQ.addEventListener) compactMQ.addEventListener('change', onChange);
    else if (compactMQ.addListener) compactMQ.addListener(onChange);
    shell.classList.toggle('compact', isCompactLayout());
    if (isCompactLayout()) for (const col of ['left', 'right']) shell.querySelector(`.dock-${col}`).setAttribute('aria-hidden', 'true');
  }
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', () => app.emit('resize'));
  showView(app.view);
  refreshToolbar();
  return shell;
}

/** Unmount every panel and lay them out again from prefs (used by "Reset panel layout"). */
export function remountDocks() {
  for (const [, m] of mountedPanels) {
    if (m.handle && m.handle.unmount) m.handle.unmount();
    m.el.remove();
  }
  mountedPanels.clear();
  renderDocks();
}

export function panelVisible(id) {
  return mountedPanels.has(id);
}
