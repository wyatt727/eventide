// Object library: every object definition in the project. Drag one onto the frame to place it,
// double-click to place it at the center of the view, right-click for more.
import '../styles/panels.css';
import { app } from '../app.js';
import { h, clear, rafThrottle } from '../dom.js';
import { icon } from '../icons.js';
import { contextMenu, showMenu } from '../ui/menu.js';
import { drawObjectIcon } from '../scene.js';
import { registry, frameObjectIds } from '../../runtime/index.js';
import { createObject, renameObject, deleteObject } from '../ops.js';
import { objectEventCount } from '../../runtime/index.js';

export const OBJECT_MIME = 'application/x-eventide-object';
const SCOPE_KEY = 'eventide.library.scope';

function placeObject(defId) {
  if (!app.services.placeObject) {
    app.status('Open the frame editor to place objects', 'warn');
    return;
  }
  app.call('placeObject', defId);
}

/** A small badge on objects that have their own events (click: open them). */
function eventsBadge(def) {
  const n = objectEventCount(def);
  if (!n) return null;
  return h('button', {
    class: 'obj-ev-badge', type: 'button', dataset: { action: 'object-events' },
    title: `${def.name} has ${n} event${n === 1 ? '' : 's'} of its own (run once for each copy). Click to edit them.`,
    'aria-label': `Edit ${def.name} events (${n})`,
    onclick: (e) => {
      e.stopPropagation();
      app.call('editObjectEvents', def.id);
    },
  }, icon('events', 12), String(n));
}

function itemMenu(defId) {
  const def = app.objectDef(defId);
  if (!def) return null;
  const type = app.objectType(def);
  return [
    { label: 'Place in this frame', icon: 'target', run: () => placeObject(defId) },
    type && type.hasAnimations ? { label: 'Edit animations...', icon: 'film', run: () => app.call('openSpriteEditor', defId) } : null,
    { label: 'Properties', icon: 'gear', run: () => app.select({ kind: 'object', objectId: defId }) },
    '-',
    { label: 'Rename...', icon: 'pencil', shortcut: 'F2', run: () => renameObject(defId) },
    { label: 'Clone object...', icon: 'clone', run: () => app.call('cloneObject', defId) },
    { label: 'Delete object', icon: 'trash', shortcut: 'Delete', danger: true, run: () => deleteObject(defId) },
    '-',
    { label: objectEventCount(def) ? `Edit object events (${objectEventCount(def)})` : 'Edit object events', icon: 'events', run: () => app.call('editObjectEvents', defId) },
  ];
}

export function newObjectMenuItems({ place = false } = {}) {
  return [...registry.objectTypes.values()].map((t) => ({
    label: t.name,
    icon: typeof t.glyph === 'string' ? t.glyph : 'puzzle',
    run: () => createObject(t.type, { place }),
  }));
}

function mount(body, { tools } = {}) {
  let scope = localStorage.getItem(SCOPE_KEY) === 'frame' ? 'frame' : 'all';
  const filter = h('input', { class: 'input', type: 'search', placeholder: 'Find an object', spellcheck: 'false', 'aria-label': 'Find an object' });
  const segAll = h('button', { type: 'button', title: 'Every object in the project' }, 'All objects');
  const segFrame = h('button', { type: 'button', title: 'Objects used by the current frame' }, 'This frame');
  const list = h('div', { class: 'lib-list', role: 'listbox', tabIndex: 0, 'aria-label': 'Objects' });
  const root = h('div', { class: 'lib' }, h('div', { class: 'lib-head' }, filter, h('div', { class: 'lib-seg' }, segAll, segFrame)), list);
  body.appendChild(root);

  const setScope = (s) => {
    scope = s;
    localStorage.setItem(SCOPE_KEY, s);
    segAll.classList.toggle('on', s === 'all');
    segFrame.classList.toggle('on', s === 'frame');
    render();
  };
  segAll.addEventListener('click', () => setScope('all'));
  segFrame.addEventListener('click', () => setScope('frame'));
  segAll.classList.toggle('on', scope === 'all');
  segFrame.classList.toggle('on', scope === 'frame');

  if (tools) {
    const add = h('button', { class: 'icon-btn', title: 'New object', 'aria-label': 'New object' }, icon('plus', 14));
    add.addEventListener('click', () => showMenu([{ header: 'New object' }, ...newObjectMenuItems({ place: false })], { anchor: add }));
    tools.appendChild(add);
  }

  // A native dblclick can miss when rows are rebuilt; track double clicks per object instead.
  let last = { id: null, t: 0 };

  const highlight = () => {
    const sel = app.selection;
    let selected = null;
    if (sel.kind === 'object') selected = sel.objectId;
    else if (sel.kind === 'instances' && sel.instances.length && app.frame) {
      const defs = new Set(app.selectedInstances().map((i) => i.objectId));
      if (defs.size === 1) selected = [...defs][0];
    }
    for (const row of list.querySelectorAll('.lib-item')) {
      const on = row.dataset.objectId === selected;
      row.classList.toggle('selected', on);
      row.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  };

  const render = () => {
    clear(list);
    const p = app.project;
    if (!p) return;
    const q = filter.value.trim().toLowerCase();
    const inFrame = app.frame ? new Set(frameObjectIds(p, app.frame)) : new Set();
    const typeOrder = [...registry.objectTypes.keys()];
    const defs = Object.values(p.objects)
      .filter((d) => scope === 'all' || inFrame.has(d.id))
      .filter((d) => {
        if (!q) return true;
        const t = registry.objectTypes.get(d.type);
        return `${d.name} ${t ? t.name : d.type}`.toLowerCase().includes(q);
      });
    // Group by type in registry order, keep creation order inside a type.
    defs.sort((a, b) => {
      const ta = typeOrder.indexOf(a.type);
      const tb = typeOrder.indexOf(b.type);
      return (ta < 0 ? 999 : ta) - (tb < 0 ? 999 : tb);
    });
    if (!defs.length) {
      list.appendChild(h('div', { class: 'empty-note' },
        q ? 'No objects match.' : scope === 'frame' ? 'Nothing in this frame yet. Switch to "All objects" or create one with +.' : 'No objects yet. Use + above (or Insert > New object) to make one.'));
      return;
    }
    const counts = new Map();
    if (app.frame) for (const i of app.frame.instances) counts.set(i.objectId, (counts.get(i.objectId) || 0) + 1);
    for (const def of defs) {
      const t = registry.objectTypes.get(def.type);
      const canvas = h('canvas', { class: 'lib-icon', width: 32, height: 32, dataset: { iconFor: def.id } });
      drawObjectIcon(canvas, def);
      const n = counts.get(def.id) || 0;
      const row = h('div', {
        class: 'lib-item',
        role: 'option',
        draggable: true,
        dataset: { objectId: def.id },
        title: `${def.name}: ${t ? t.description || t.name : def.type}\nDrag onto the frame to place it, double-click to place it in the middle of the view.`,
      }, canvas,
      h('div', { class: 'lib-text' }, h('span', { class: 'lib-name' }, def.name), h('span', { class: 'lib-type' }, t ? t.name : `${def.type} (missing extension)`)),
      n ? h('span', { class: 'lib-count', title: `Placed ${n} time${n === 1 ? '' : 's'} in this frame` }, `x${n}`) : null,
      eventsBadge(def),
      // Touch screens cannot drag from the library or double-click reliably: a visible button places it.
      h('button', {
        class: 'icon-btn lib-place', title: `Place ${def.name} in this frame`, 'aria-label': `Place ${def.name} in this frame`,
        onclick: (e) => {
          e.stopPropagation();
          placeObject(def.id);
        },
      }, icon('target', 18)));
      row.addEventListener('click', () => {
        const now = performance.now();
        if (last.id === def.id && now - last.t < 450) {
          last = { id: null, t: 0 };
          placeObject(def.id);
          return;
        }
        last = { id: def.id, t: now };
        app.select({ kind: 'object', objectId: def.id, instances: [] });
        list.focus({ preventScroll: true });
      });
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData(OBJECT_MIME, def.id);
        e.dataTransfer.setData('text/plain', def.name);
        e.dataTransfer.effectAllowed = 'copy';
        // Use the icon as the drag picture.
        try {
          e.dataTransfer.setDragImage(canvas, 16, 16);
        } catch {
          // not supported: the browser draws the row
        }
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      contextMenu(row, () => {
        app.select({ kind: 'object', objectId: def.id, instances: [] });
        return itemMenu(def.id);
      });
      list.appendChild(row);
    }
    highlight();
  };

  // Keyboard on the list: arrows move, Enter places, F2 renames, Delete deletes. Stop propagation so the
  // window-wide shortcuts (which act on the center view) don't also fire.
  list.addEventListener('keydown', (e) => {
    const rows = [...list.querySelectorAll('.lib-item')];
    if (!rows.length) return;
    const cur = rows.findIndex((r) => r.classList.contains('selected'));
    const id = cur >= 0 ? rows[cur].dataset.objectId : null;
    const go = (i) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      app.select({ kind: 'object', objectId: r.dataset.objectId, instances: [] });
      r.scrollIntoView({ block: 'nearest' });
    };
    let handled = true;
    if (e.key === 'ArrowDown') go(cur + 1);
    else if (e.key === 'ArrowUp') go(cur < 0 ? 0 : cur - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'Enter' && id) placeObject(id);
    else if (e.key === 'F2' && id) renameObject(id);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && id) deleteObject(id);
    else if (e.key === 'ContextMenu' && id) {
      const r = rows[cur].getBoundingClientRect();
      showMenu(itemMenu(id), { x: r.left + 20, y: r.bottom });
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  filter.addEventListener('input', render);
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list.focus();
      const first = list.querySelector('.lib-item');
      if (first) app.select({ kind: 'object', objectId: first.dataset.objectId, instances: [] });
    } else if (e.key === 'Escape' && filter.value) {
      e.stopPropagation();
      filter.value = '';
      render();
    }
  });

  const schedule = rafThrottle(render);
  const redrawIcons = rafThrottle(() => {
    if (!app.project) return;
    for (const c of list.querySelectorAll('canvas[data-icon-for]')) {
      const def = app.project.objects[c.dataset.iconFor];
      if (def) drawObjectIcon(c, def);
    }
  });
  const offs = [
    app.on('load', schedule),
    app.on('project', schedule),
    app.on('frame', schedule), // instance counts and the "This frame" filter follow the current frame
    app.on('selection', highlight),
    app.on('images', redrawIcons),
  ];
  const offReg = registry.onChange(schedule);
  render();
  return {
    unmount() {
      offs.forEach((off) => off());
      offReg();
    },
  };
}

app.registerPanel({ id: 'library', title: 'Objects', icon: 'active', column: 'left', order: 20, mount });
