// Layers panel: the current frame's layers, top layer first. The eye hides a layer in the editor only;
// lock stops its objects being selected. Click a layer to make it current (new objects go there) and to
// show its properties (visible at start, scroll factors) in the Properties panel.
import '../styles/frame-editor.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from '../ui/dialogs.js';
import { contextMenu } from '../ui/menu.js';
import { util } from '../../runtime/index.js';
import { isLayerHiddenInEditor, setLayerHiddenInEditor } from '../views/frame-editor.js';

const { uid, clamp } = util;

function frameById(p, id) {
  return p.frames.find((f) => f.id === id);
}

function currentLayer(f = app.frame) {
  return f ? clamp(Number(app.selection.layer) || 0, 0, f.layers.length - 1) : 0;
}

function selectLayer(li) {
  app.select({ kind: 'layer', layer: li, instances: [] });
}

function uniqueLayerName(f) {
  const names = new Set(f.layers.map((l) => l.name.toLowerCase()));
  for (let n = f.layers.length + 1; ; n++) if (!names.has(`layer ${n}`)) return `Layer ${n}`;
}

export function addLayer() {
  const f = app.frame;
  if (!f) return;
  const at = currentLayer(f) + 1;
  const name = uniqueLayerName(f);
  app.commit('Add layer', (p) => {
    const fr = frameById(p, f.id);
    fr.layers.splice(at, 0, { id: uid('lay'), name, visible: true, locked: false, scrollX: 1, scrollY: 1 });
    for (const i of fr.instances) if ((i.layer || 0) >= at) i.layer = (i.layer || 0) + 1;
  });
  selectLayer(at);
  app.status(`Added "${name}"`);
}

/** Move a layer from one index to another, keeping every object on its layer. */
export function moveLayer(from, to) {
  const f = app.frame;
  if (!f || to < 0 || to >= f.layers.length || from === to) return;
  app.commit('Reorder layers', (p) => {
    const fr = frameById(p, f.id);
    const order = fr.layers.map((_, i) => i);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    const newIndexOf = new Map(order.map((old, ni) => [old, ni]));
    fr.layers = order.map((old) => fr.layers[old]);
    for (const i of fr.instances) i.layer = newIndexOf.get(clamp(i.layer || 0, 0, order.length - 1));
  });
  selectLayer(to);
}

export async function deleteLayer(li) {
  const f = app.frame;
  if (!f) return;
  if (f.layers.length <= 1) {
    app.status('A frame needs at least one layer', 'warn');
    return;
  }
  const layer = f.layers[li];
  const count = f.instances.filter((i) => clamp(i.layer || 0, 0, f.layers.length - 1) === li).length;
  const targetOld = li > 0 ? li - 1 : 1; // the layer below, or the one above for the bottom layer
  let mode = 'move';
  if (count > 0) {
    const targetName = f.layers[targetOld].name;
    mode = await openDialog({
      title: 'Delete layer',
      width: 440,
      content: h('p', { class: 'dlg-msg' }, `"${layer.name}" holds ${count} object${count === 1 ? '' : 's'}. Move ${count === 1 ? 'it' : 'them'} to "${targetName}", or delete ${count === 1 ? 'it' : 'them'} with the layer? You can undo either way.`),
      buttons: [
        { label: 'Cancel', value: null },
        { label: `Delete ${count === 1 ? 'it' : 'them'} too`, danger: true, value: 'delete' },
        { label: `Move to "${targetName}"`, primary: true, value: 'move' },
      ],
    }).result;
    if (!mode) return;
  }
  const target = li > 0 ? li - 1 : 0; // index after removal
  app.commit('Delete layer', (p) => {
    const fr = frameById(p, f.id);
    const n = fr.layers.length;
    fr.layers.splice(li, 1);
    if (mode === 'delete') fr.instances = fr.instances.filter((i) => clamp(i.layer || 0, 0, n - 1) !== li);
    for (const i of fr.instances) {
      const cur = clamp(i.layer || 0, 0, n - 1);
      if (cur === li) i.layer = target;
      else if (cur > li) i.layer = cur - 1;
      else i.layer = cur;
    }
  });
  selectLayer(Math.min(target, app.frame.layers.length - 1));
  app.status(`Deleted "${layer.name}"`);
}

function renameInline(row, nameEl, li) {
  const f = app.frame;
  const layer = f.layers[li];
  const input = h('input', { class: 'input layer-rename', type: 'text', value: layer.name, spellcheck: false, 'aria-label': 'Layer name' });
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== layer.name) {
      app.commit('Rename layer', (p) => {
        frameById(p, f.id).layers[li].name = v;
      });
    } else {
      input.replaceWith(nameEl);
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  nameEl.replaceWith(input);
  input.focus();
  input.select();
}

function mountLayers(body, { tools } = {}) {
  const list = h('div', { class: 'list layers-list', role: 'listbox', 'aria-label': 'Layers' });
  const note = h('div', { class: 'hint layers-note' }, 'Top layer first. New objects go on the highlighted layer.');
  body.appendChild(list);
  body.appendChild(note);

  const btnAdd = h('button', { class: 'icon-btn', title: 'Add a layer above the current one', 'aria-label': 'Add layer', onclick: () => addLayer() }, icon('plus', 14));
  const btnUp = h('button', { class: 'icon-btn', title: 'Move the current layer up', 'aria-label': 'Move layer up', onclick: () => moveLayer(currentLayer(), currentLayer() + 1) }, icon('up', 14));
  const btnDown = h('button', { class: 'icon-btn', title: 'Move the current layer down', 'aria-label': 'Move layer down', onclick: () => moveLayer(currentLayer(), currentLayer() - 1) }, icon('down', 14));
  const btnDel = h('button', { class: 'icon-btn', title: 'Delete the current layer', 'aria-label': 'Delete layer', onclick: () => deleteLayer(currentLayer()) }, icon('trash', 14));
  if (tools) {
    clear(tools);
    tools.append(btnAdd, btnUp, btnDown, btnDel);
  }

  function render() {
    clear(list);
    const f = app.frame;
    if (!f) {
      list.appendChild(h('div', { class: 'empty-note' }, 'No frame open.'));
      return;
    }
    const cur = currentLayer(f);
    const counts = f.layers.map(() => 0);
    for (const i of f.instances) counts[clamp(i.layer || 0, 0, f.layers.length - 1)]++;
    for (let li = f.layers.length - 1; li >= 0; li--) {
      const layer = f.layers[li];
      const hiddenHere = isLayerHiddenInEditor(f.id, layer.id);
      const nameEl = h('span', { class: 'name layer-name', title: 'Double-click to rename' }, layer.name);      const badges = [];
      if (layer.visible === false) badges.push(h('span', { class: 'badge', title: 'This layer starts hidden when the game runs' }, 'hidden in game'));
      if ((layer.scrollX ?? 1) !== 1 || (layer.scrollY ?? 1) !== 1) {
        badges.push(h('span', { class: 'badge', title: 'Scroll speed compared to the camera (parallax)' }, `scroll ${layer.scrollX ?? 1}x${layer.scrollY ?? 1}`));
      }
      const row = h('div', {
        class: ['list-item', 'layer-row', li === cur && 'selected', hiddenHere && 'layer-off'],
        role: 'option',
        'aria-selected': li === cur ? 'true' : 'false',
        dataset: { layer: String(li) },
        onclick: () => selectLayer(li),
      },
      h('button', {
        class: ['icon-btn', hiddenHere && 'dim'],
        title: hiddenHere ? 'Show in the editor' : 'Hide in the editor (the game is not affected)',
        'aria-label': hiddenHere ? `Show ${layer.name}` : `Hide ${layer.name}`,
        onclick: (e) => {
          e.stopPropagation();
          setLayerHiddenInEditor(f.id, layer.id, !hiddenHere);
        },
      }, icon(hiddenHere ? 'eyeOff' : 'eye', 14)),
      h('button', {
        class: ['icon-btn', layer.locked && 'on'],
        title: layer.locked ? 'Unlock: objects on this layer can be selected again' : 'Lock: objects on this layer cannot be selected or moved',
        'aria-label': layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`,
        onclick: (e) => {
          e.stopPropagation();
          const locking = !layer.locked;
          app.commit(locking ? 'Lock layer' : 'Unlock layer', (p) => {
            frameById(p, f.id).layers[li].locked = locking;
          });
          if (locking) {
            // locking: drop any selected objects on this layer
            const ids = app.selection.instances.filter((id) => {
              const fi = app.frame.instances.find((i) => i.id === id);
              return fi && clamp(fi.layer || 0, 0, app.frame.layers.length - 1) !== li;
            });
            if (ids.length !== app.selection.instances.length) app.select({ instances: ids });
          }
        },
      }, icon(layer.locked ? 'lock' : 'unlock', 14)),
      nameEl,
      ...badges,
      h('span', { class: 'meta', title: `${counts[li]} object${counts[li] === 1 ? '' : 's'} on this layer` }, String(counts[li])));
      list.appendChild(row);
    }
    btnUp.disabled = cur >= f.layers.length - 1;
    btnDown.disabled = cur <= 0;
    btnDel.disabled = f.layers.length <= 1;
  }

  // Double-click renames. Each click selects the layer and re-renders the list, and the browser
  // does not fire dblclick across replaced elements, so watch the click count on the list instead.
  list.addEventListener('click', (e) => {
    if (e.detail !== 2 || e.target.closest('button, input')) return;
    const old = e.target.closest('.layer-row');
    if (!old || !app.frame) return;
    const li = Number(old.dataset.layer);
    const row = list.querySelector(`.layer-row[data-layer="${li}"]`);
    const nameEl = row && row.querySelector('.layer-name');
    if (nameEl) renameInline(row, nameEl, li);
  });

  contextMenu(list, (e) => {
    const row = e.target.closest('.layer-row');
    const f = app.frame;
    if (!f) return null;
    if (!row) return [{ label: 'Add layer', icon: 'plus', run: addLayer }];
    const li = Number(row.dataset.layer);
    selectLayer(li);
    return [
      { header: f.layers[li].name },
      { label: 'Rename', run: () => {
        const r = list.querySelector(`.layer-row[data-layer="${li}"] .layer-name`);
        if (r) renameInline(r.parentElement, r, li);
      } },
      { label: 'Layer properties', icon: 'gear', run: () => selectLayer(li) },
      '-',
      { label: 'Add layer above', icon: 'plus', run: addLayer },
      { label: 'Move up', icon: 'up', disabled: li >= f.layers.length - 1, run: () => moveLayer(li, li + 1) },
      { label: 'Move down', icon: 'down', disabled: li <= 0, run: () => moveLayer(li, li - 1) },
      '-',
      { label: 'Delete layer', icon: 'trash', danger: true, disabled: f.layers.length <= 1, run: () => deleteLayer(li) },
    ];
  });

  const offs = ['project', 'frame', 'selection', 'load', 'layersView'].map((evt) => app.on(evt, render));
  render();
  return {
    unmount() {
      for (const off of offs) off();
    },
  };
}

app.registerPanel({ id: 'layers', title: 'Layers', icon: 'layers', column: 'right', order: 20, mount: mountLayers });
