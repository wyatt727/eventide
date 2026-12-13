// Storyboard: every frame of the application as a numbered card with a live thumbnail.
// Add, rename, duplicate, delete and drag to reorder frames; the application settings sit alongside.
import '../styles/views.css';
import { app } from '../app.js';
import { h, clear, rafThrottle } from '../dom.js';
import { icon } from '../icons.js';
import { contextMenu } from '../ui/menu.js';
import { drawFrameThumb } from '../scene.js';
import { renameFrame, duplicateFrame, deleteFrame, moveFrame, newFrameAt } from '../frame-ops.js';
import { buildForm } from '../ui/widgets.js';

const THUMB_W = 224;
const THUMB_H = 140;

function countEvents(items) {
  let n = 0;
  for (const it of items || []) {
    if (it.type === 'group') n += countEvents(it.events);
    else if (it.type !== 'comment') n++;
  }
  return n;
}

const APP_SCHEMA = [
  { key: 'name', label: 'Application name', type: 'text', root: true },
  { key: 'width', label: 'Window width', type: 'number', min: 16, max: 4096, step: 1 },
  { key: 'height', label: 'Window height', type: 'number', min: 16, max: 4096, step: 1 },
  { key: 'fps', label: 'Frames per second', type: 'number', min: 10, max: 240, step: 1 },
  { key: 'background', label: 'Default frame color', type: 'color' },
  { key: 'pixelArt', label: 'Pixel art (sharp scaling)', type: 'bool' },
  {
    key: 'fullscreenScale', label: 'Scale the game to the browser window', type: 'select',
    options: [['fit', 'Fit (keep proportions)'], ['integer', 'Whole-number zoom only'], ['none', 'Never enlarge']],
  },
];

app.registerView({
  id: 'storyboard',
  title: 'Storyboard',
  icon: 'storyboard',
  order: 10,
  command: 'viewStoryboard',
  mount(container) {
    const offs = [];
    const toolbar = h('div', { class: 'view-toolbar' },
      h('button', { class: 'btn small', dataset: { action: 'add-frame' }, onclick: () => newFrameAt(app.project.frames.length) }, icon('plus', 14), 'New frame'),
      h('span', { class: 'sep' }),
      h('button', { class: 'btn small', onclick: () => app.run('runApp') }, icon('play', 14), 'Run application'),
      h('span', { class: 'spacer' }),
      h('span', { class: 'label' }, 'Drag frames to change their order. Double-click a frame to edit it.'));
    const grid = h('div', { class: 'sb-grid', role: 'list' });
    const side = h('aside', { class: 'sb-side' });
    container.appendChild(toolbar);
    container.appendChild(h('div', { class: 'sb-body' }, h('div', { class: 'sb-scroll' }, grid), side));

    let dragFrom = -1;
    const thumbs = [];

    const card = (f, i) => {
      const canvas = h('canvas', { class: 'sb-thumb checker', width: THUMB_W, height: THUMB_H });
      thumbs.push([canvas, f]);
      const el = h('div', {
        class: ['sb-card', i === app.frameIndex && 'current'],
        role: 'listitem',
        draggable: true,
        tabIndex: 0,
        dataset: { frameIndex: i, frameId: f.id },
        title: `${f.name}: ${f.width}x${f.height}`,
        onclick: () => {
          app.setFrame(i);
          app.select({ kind: 'frame', instances: [] });
        },
        ondblclick: () => {
          app.setFrame(i);
          app.setView('frame');
        },
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            app.setFrame(i);
            app.setView('frame');
          } else if (e.key === 'F2') {
            e.preventDefault();
            renameFrame(i);
          } else if (e.altKey && e.key === 'ArrowLeft') moveFrame(i, i - 1);
          else if (e.altKey && e.key === 'ArrowRight') moveFrame(i, i + 1);
        },
      },
      h('div', { class: 'sb-num' }, String(i + 1)),
      canvas,
      h('div', { class: 'sb-meta' },
        h('div', { class: 'sb-name' }, f.name),
        h('div', { class: 'sb-info' }, `${f.width}x${f.height}  ·  ${f.instances.length} object${f.instances.length === 1 ? '' : 's'}  ·  ${countEvents(f.events)} event${countEvents(f.events) === 1 ? '' : 's'}`)),
      h('div', { class: 'sb-actions' },
        h('button', { class: 'icon-btn', title: 'Edit the frame', 'aria-label': `Edit ${f.name}`, onclick: (e) => { e.stopPropagation(); app.setFrame(i); app.setView('frame'); } }, icon('frame', 14)),
        h('button', { class: 'icon-btn', title: 'Edit the events', 'aria-label': `Events of ${f.name}`, onclick: (e) => { e.stopPropagation(); app.setFrame(i); app.setView('events'); } }, icon('events', 14)),
        h('button', { class: 'icon-btn', title: 'Run from this frame', 'aria-label': `Run ${f.name}`, onclick: (e) => { e.stopPropagation(); app.call('preview', i); } }, icon('playFrame', 14)),
        h('button', { class: 'icon-btn', title: 'More', 'aria-label': `More for ${f.name}`, onclick: (e) => { e.stopPropagation(); el.dispatchEvent(new MouseEvent('contextmenu', { clientX: e.clientX, clientY: e.clientY, bubbles: true })); } }, icon('dots', 14))));
      el.addEventListener('dragstart', (e) => {
        dragFrom = i;
        e.dataTransfer.setData('application/x-eventide-frame', String(i));
        e.dataTransfer.effectAllowed = 'move';
        el.classList.add('dragging');
      });
      el.addEventListener('dragend', () => {
        el.classList.remove('dragging');
        dragFrom = -1;
        grid.querySelectorAll('.drop-left,.drop-right').forEach((x) => x.classList.remove('drop-left', 'drop-right'));
      });
      el.addEventListener('dragover', (e) => {
        if (dragFrom < 0) return;
        e.preventDefault();
        const r = el.getBoundingClientRect();
        grid.querySelectorAll('.drop-left,.drop-right').forEach((x) => x.classList.remove('drop-left', 'drop-right'));
        el.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-left' : 'drop-right');
      });
      el.addEventListener('drop', (e) => {
        if (dragFrom < 0) return;
        e.preventDefault();
        const r = el.getBoundingClientRect();
        let to = e.clientX < r.left + r.width / 2 ? i : i + 1;
        if (dragFrom < to) to--;
        if (to !== dragFrom) moveFrame(dragFrom, to);
      });
      contextMenu(el, () => [
        { label: 'Edit frame', icon: 'frame', run: () => { app.setFrame(i); app.setView('frame'); } },
        { label: 'Edit events', icon: 'events', run: () => { app.setFrame(i); app.setView('events'); } },
        { label: 'Run from this frame', icon: 'playFrame', run: () => app.call('preview', i) },
        '-',
        { label: 'Rename...', icon: 'pencil', shortcut: 'F2', run: () => renameFrame(i) },
        { label: 'Duplicate', icon: 'copy', run: () => duplicateFrame(i) },
        { label: 'Insert a new frame before', icon: 'plus', run: () => newFrameAt(i) },
        { label: 'Insert a new frame after', icon: 'plus', run: () => newFrameAt(i + 1) },
        '-',
        { label: 'Move earlier', icon: 'left', disabled: i === 0, run: () => moveFrame(i, i - 1) },
        { label: 'Move later', icon: 'right', disabled: i === app.project.frames.length - 1, run: () => moveFrame(i, i + 1) },
        '-',
        { label: 'Delete...', icon: 'trash', danger: true, disabled: app.project.frames.length <= 1, run: () => deleteFrame(i) },
      ]);
      return el;
    };

    const drawThumbs = rafThrottle(() => {
      for (const [canvas, f] of thumbs) {
        try {
          drawFrameThumb(canvas, f);
        } catch (e) {
          console.warn(e);
        }
      }
    });

    const renderGrid = () => {
      clear(grid);
      thumbs.length = 0;
      if (!app.project) return;
      app.project.frames.forEach((f, i) => grid.appendChild(card(f, i)));
      grid.appendChild(h('button', { class: 'sb-card sb-add', title: 'Add a frame at the end', onclick: () => newFrameAt(app.project.frames.length) },
        icon('plus', 28), h('span', null, 'New frame')));
      drawThumbs();
      container.dataset.ready = '1';
    };

    let editingSide = false;
    const renderSide = () => {
      clear(side);
      if (!app.project) return;
      const p = app.project;
      side.appendChild(h('h3', { class: 'sb-side-title' }, icon('gear', 15), 'Application'));
      const target = { ...p.settings, name: p.name };
      side.appendChild(buildForm(APP_SCHEMA, target, (key, value) => {
        editingSide = true;
        app.commit(`Change application ${key}`, (proj) => {
          if (key === 'name') proj.name = String(value).trim() || 'Untitled';
          else if (['width', 'height', 'fps'].includes(key)) {
            const lim = APP_SCHEMA.find((s) => s.key === key);
            const v = Math.round(Number(value));
            if (Number.isFinite(v)) proj.settings[key] = Math.max(lim.min, Math.min(lim.max, v));
          } else proj.settings[key] = value;
        }, { merge: `app-${key}` });
        editingSide = false;
      }, { compact: true }));
      side.appendChild(h('div', { class: 'sb-side-buttons' },
        h('button', { class: 'btn small', onclick: () => app.call('openGlobals') }, icon('globe', 14), 'Global values'),
        h('button', { class: 'btn small', onclick: () => app.call('openSoundLibrary') }, icon('sound', 14), 'Sounds'),
        h('button', { class: 'btn small', onclick: () => app.call('openExtensions') }, icon('puzzle', 14), 'Extensions')));
      const objects = Object.keys(p.objects).length;
      const images = Object.keys(p.assets.images).length;
      const sounds = Object.keys(p.assets.sounds).length;
      side.appendChild(h('p', { class: 'muted small sb-stats' },
        `${p.frames.length} frame${p.frames.length === 1 ? '' : 's'}, ${objects} object${objects === 1 ? '' : 's'}, ${images} picture${images === 1 ? '' : 's'}, ${sounds} sound${sounds === 1 ? '' : 's'}.`));
    };

    const render = () => {
      renderGrid();
      if (!editingSide) renderSide();
    };
    render();
    offs.push(app.on('project', render));
    offs.push(app.on('load', render));
    offs.push(app.on('frame', () => {
      grid.querySelectorAll('.sb-card[data-frame-index]').forEach((el) => el.classList.toggle('current', Number(el.dataset.frameIndex) === app.frameIndex));
    }));
    offs.push(app.on('images', drawThumbs));

    return {
      unmount() {
        offs.forEach((off) => off());
      },
      command(id) {
        const i = app.frameIndex;
        if (id === 'delete') {
          deleteFrame(i);
          return true;
        }
        if (id === 'duplicate' || id === 'copy') {
          if (id === 'duplicate') duplicateFrame(i);
          else return false;
          return true;
        }
        if (id === 'rename') {
          renameFrame(i);
          return true;
        }
        return false;
      },
    };
  },
});
