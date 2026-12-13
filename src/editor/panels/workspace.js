// Workspace panel: the application, its frames (drag to reorder) and the objects placed in each frame.
import '../styles/panels.css';
import { app } from '../app.js';
import { h, clear, rafThrottle } from '../dom.js';
import { icon } from '../icons.js';
import { contextMenu } from '../ui/menu.js';
import { drawObjectIcon } from '../scene.js';
import { renameFrame, duplicateFrame, deleteFrame, moveFrame, newFrameAt } from '../frame-ops.js';
import { renameObject, deleteObject } from '../ops.js';
import { objectEventCount } from '../../runtime/index.js';

const FRAME_MIME = 'application/x-eventide-frame';

// Rows are rebuilt when the selection changes, so a native dblclick can land on a fresh element.
// Track double clicks by row key instead.
let lastClick = { key: null, t: 0 };
function clickOrDouble(key, single, double) {
  const now = performance.now();
  if (lastClick.key === key && now - lastClick.t < 450) {
    lastClick = { key: null, t: 0 };
    double();
    return;
  }
  lastClick = { key, t: now };
  single();
}

function frameMenu(index) {
  const p = app.project;
  const last = p.frames.length - 1;
  return [
    { label: 'Open in the frame editor', icon: 'frame', run: () => { app.setFrame(index); app.setView('frame'); } },
    { label: 'Open the events', icon: 'events', run: () => { app.setFrame(index); app.setView('events'); } },
    { label: 'Frame properties', icon: 'gear', run: () => { app.setFrame(index); app.select({ kind: 'frame', instances: [], objectId: null }); } },
    '-',
    { label: 'Rename...', icon: 'pencil', run: () => renameFrame(index) },
    { label: 'Duplicate', icon: 'copy', run: () => duplicateFrame(index) },
    { label: 'Move up', icon: 'up', disabled: index === 0, run: () => moveFrame(index, index - 1) },
    { label: 'Move down', icon: 'down', disabled: index === last, run: () => moveFrame(index, index + 1) },
    '-',
    { label: 'New frame after this one', icon: 'plus', run: () => newFrameAt(index + 1) },
    { label: 'Delete frame', icon: 'trash', danger: true, disabled: p.frames.length <= 1, run: () => deleteFrame(index) },
  ];
}

function objectMenu(defId) {
  const def = app.objectDef(defId);
  if (!def) return null;
  const type = app.objectType(def);
  return [
    { label: 'Properties', icon: 'gear', run: () => app.select({ kind: 'object', objectId: defId }) },
    type && type.hasAnimations ? { label: 'Edit animations...', icon: 'film', run: () => app.call('openSpriteEditor', defId) } : null,
    '-',
    { label: 'Rename...', icon: 'pencil', run: () => renameObject(defId) },
    { label: 'Clone object...', icon: 'clone', run: () => app.call('cloneObject', defId) },
    { label: 'Delete object', icon: 'trash', danger: true, run: () => deleteObject(defId) },
    '-',
    { label: objectEventCount(def) ? `Edit object events (${objectEventCount(def)})` : 'Edit object events', icon: 'events', run: () => app.call('editObjectEvents', defId) },
  ];
}

function mount(body, { tools } = {}) {
  const tree = h('div', { class: 'ws-tree', role: 'tree', 'aria-label': 'Workspace' });
  body.appendChild(tree);
  const expanded = new Set();
  const collapsed = new Set(); // frames the user closed by hand (the current one stays closed if they did)
  let dragFrom = -1;

  if (tools) {
    tools.appendChild(h('button', {
      class: 'icon-btn', title: 'New frame', 'aria-label': 'New frame',
      onclick: () => {
        if (!app.project) return;
        newFrameAt(app.frameIndex + 1);
      },
    }, icon('plus', 14)));
  }

  const render = () => {
    clear(tree);
    const p = app.project;
    if (!p) return;
    const sel = app.selection;
    const appRow = h('div', {
      class: ['ws-row', 'ws-app', (sel.kind === 'app' || !sel.kind) && 'selected'],
      role: 'treeitem',
      title: 'Application properties',
      onclick: () => clickOrDouble('app', () => app.select({ kind: 'app', instances: [], objectId: null }), () => app.setView('storyboard')),
    }, h('span', { class: 'ws-caret none' }), icon('storyboard', 15), h('span', { class: 'ws-name' }, p.name),
    h('span', { class: 'ws-meta' }, `${p.frames.length} frame${p.frames.length === 1 ? '' : 's'}`));
    contextMenu(appRow, () => [
      { label: 'Application properties', icon: 'gear', run: () => app.select({ kind: 'app', instances: [], objectId: null }) },
      { label: 'Storyboard', icon: 'storyboard', run: () => app.setView('storyboard') },
      '-',
      { label: 'New frame', icon: 'plus', run: () => newFrameAt(p.frames.length) },
      { label: 'Global values and texts...', icon: 'globe', run: () => app.call('openGlobals') },
      { label: 'Object groups...', icon: 'group', run: () => app.call('manageObjectGroups') },
    ]);
    tree.appendChild(appRow);

    p.frames.forEach((f, i) => {
      const isCurrent = i === app.frameIndex;
      if (isCurrent && !collapsed.has(f.id)) expanded.add(f.id);
      const open = expanded.has(f.id);
      const defIds = [];
      const counts = new Map();
      for (const inst of f.instances) {
        if (!p.objects[inst.objectId]) continue;
        if (!counts.has(inst.objectId)) {
          counts.set(inst.objectId, 0);
          defIds.push(inst.objectId);
        }
        counts.set(inst.objectId, counts.get(inst.objectId) + 1);
      }
      const caret = h('button', {
        class: ['ws-caret', !open && 'closed', !defIds.length && 'none'],
        title: open ? 'Hide objects' : 'Show objects',
        'aria-label': open ? `Hide objects in ${f.name}` : `Show objects in ${f.name}`,
        onclick: (e) => {
          e.stopPropagation();
          if (open) {
            expanded.delete(f.id);
            collapsed.add(f.id);
          } else {
            expanded.add(f.id);
            collapsed.delete(f.id);
          }
          render();
        },
      }, icon('chevronDown', 12));
      const row = h('div', {
        class: ['ws-row', 'ws-frame', isCurrent && 'current', isCurrent && sel.kind === 'frame' && 'selected'],
        role: 'treeitem',
        'aria-expanded': open ? 'true' : 'false',
        draggable: true,
        dataset: { frameIndex: String(i) },
        title: `${f.name}: ${f.width}x${f.height}. Double-click to edit; drag to reorder.`,
        onclick: () => clickOrDouble(`f:${f.id}`, () => {
          app.setFrame(i);
          app.select({ kind: 'frame', instances: [], objectId: null });
        }, () => {
          app.setFrame(i);
          app.setView('frame');
        }),
      }, caret, icon('frame', 15), h('span', { class: 'ws-name' }, f.name), h('span', { class: 'ws-meta' }, String(i + 1)));
      row.addEventListener('dragstart', (e) => {
        dragFrom = i;
        e.dataTransfer.setData(FRAME_MIME, String(i));
        e.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => {
        dragFrom = -1;
        tree.querySelectorAll('.drop-before,.drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
      });
      row.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes(FRAME_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        tree.querySelectorAll('.drop-before,.drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
        const r = row.getBoundingClientRect();
        row.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
      });
      row.addEventListener('drop', (e) => {
        if (!e.dataTransfer.types.includes(FRAME_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        const from = dragFrom >= 0 ? dragFrom : Number(e.dataTransfer.getData(FRAME_MIME));
        const r = row.getBoundingClientRect();
        let to = i + (e.clientY < r.top + r.height / 2 ? 0 : 1);
        if (from < to) to--;
        if (Number.isInteger(from) && from >= 0 && from !== to) moveFrame(from, to);
      });
      contextMenu(row, () => frameMenu(i));
      tree.appendChild(row);

      if (!open) return;
      if (!defIds.length) {
        tree.appendChild(h('div', { class: 'ws-empty' }, 'No objects yet'));
        return;
      }
      for (const id of defIds) {
        const def = p.objects[id];
        const canvas = h('canvas', { width: 16, height: 16, dataset: { iconFor: id } });
        drawObjectIcon(canvas, def);
        const objRow = h('div', {
          class: ['ws-row', 'ws-obj', sel.kind === 'object' && sel.objectId === id && isCurrent && 'selected'],
          role: 'treeitem',
          dataset: { objectId: id },
          title: `${def.name} (${(app.objectType(def) || {}).name || def.type}), placed ${counts.get(id)} time${counts.get(id) === 1 ? '' : 's'}`,
          onclick: () => clickOrDouble(`o:${f.id}:${id}`, () => {
            app.setFrame(i);
            app.select({ kind: 'object', objectId: id, instances: [] });
          }, () => {
            app.setFrame(i);
            const ids = app.frame.instances.filter((x) => x.objectId === id).map((x) => x.id);
            app.setView('frame');
            app.select({ kind: 'instances', instances: ids, objectId: id });
          }),
        }, canvas, h('span', { class: 'ws-name' }, def.name), counts.get(id) > 1 ? h('span', { class: 'ws-meta' }, `x${counts.get(id)}`) : null,
        objectEventCount(def) ? h('span', { class: 'ws-meta ws-evcount', title: `${objectEventCount(def)} object event${objectEventCount(def) === 1 ? '' : 's'} (run once for each copy)` }, icon('events', 11), String(objectEventCount(def))) : null);
        contextMenu(objRow, () => objectMenu(id));
        tree.appendChild(objRow);
      }
    });
  };

  const schedule = rafThrottle(render);
  const redrawIcons = rafThrottle(() => {
    if (!app.project) return;
    for (const c of tree.querySelectorAll('canvas[data-icon-for]')) {
      const def = app.project.objects[c.dataset.iconFor];
      if (def) drawObjectIcon(c, def);
    }
  });
  const offs = ['load', 'project', 'frame', 'selection'].map((evt) => app.on(evt, schedule));
  offs.push(app.on('images', redrawIcons));
  render();
  return {
    unmount() {
      offs.forEach((off) => off());
    },
  };
}

app.registerPanel({ id: 'workspace', title: 'Workspace', icon: 'folder', column: 'left', order: 10, mount });
