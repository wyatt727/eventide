// The small "how many across, how many down" dialog behind Duplicate... and Clone object..., with a live preview
// outline in the frame editor, and the flows that apply the result as one undo step.
// The pure planning (cells, names, the clone itself) is in ../grid-copies.js.
import '../styles/views.css';
import { app } from '../app.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from '../ui/dialogs.js';
import { makeEditorInstance, instanceBounds } from '../scene.js';
import {
  GRID_MAX, DUPLICATE_MAX, CLONE_MAX, gridCount, gridStep, gridOffsets, gridExtra, duplicateGridCopies, cloneGrid, cloneNames, nameRange,
} from '../grid-copies.js';

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** Bounding box (frame coordinates) around frame instances: { x1, y1, x2, y2 }. */
function boxOf(list) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const fi of list) {
    const def = app.project.objects[fi.objectId];
    const b = def ? instanceBounds(makeEditorInstance(def, fi)) : { x1: fi.x - 16, y1: fi.y - 16, x2: fi.x + 16, y2: fi.y + 16 };
    x1 = Math.min(x1, b.x1);
    y1 = Math.min(y1, b.y1);
    x2 = Math.max(x2, b.x2);
    y2 = Math.max(y2, b.y2);
  }
  if (!Number.isFinite(x1)) return { x1: 0, y1: 0, x2: 32, y2: 32 };
  return { x1, y1, x2, y2 };
}

/** A touch-friendly number stepper: [-] [ n ] [+]. Returns { el, input, get(), set(n) }. */
function stepper({ value, min, max, label, id, onChange }) {
  const input = h('input', {
    class: 'input num grid-num', type: 'number', inputMode: 'numeric', value, min, max, step: 1, 'aria-label': label, dataset: { id },
  });
  const clampV = (v) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  };
  const set = (v) => {
    input.value = String(clampV(v));
    onChange();
  };
  const btn = (delta, name, text) => h('button', {
    class: 'btn grid-step', type: 'button', title: text, 'aria-label': text, dataset: { step: `${id}${delta > 0 ? '+' : '-'}` },
    onclick: () => set(clampV(input.value) + delta),
  }, icon(name, 16));
  input.addEventListener('input', onChange);
  input.addEventListener('change', () => set(input.value));
  const el = h('div', { class: 'grid-stepper' }, btn(-1, 'minus', `Fewer (${label})`), input, btn(1, 'plus', `More (${label})`));
  return { el, input, get: () => clampV(input.value), set };
}

/**
 * Ask how many across and down. opts: { title, okLabel, intro, unit: { w, h }, max (new things), summary(grid) -> text,
 * preview(grid | null) }. Resolves to { across, down, gapX, gapY, stepX, stepY } or null when cancelled.
 */
export function gridDialog({ title, okLabel, intro, unit, max, summary, preview = null, note = null }) {
  let api = null;
  const out = h('div', { class: 'grid-summary', role: 'status', 'aria-live': 'polite' });
  const spacing = h('div', { class: 'hint grid-spacing' });
  const read = () => {
    const across = A.get();
    const down = D.get();
    const gapX = GX.get();
    const gapY = GY.get();
    return { across, down, gapX, gapY, stepX: gridStep(unit.w, gapX), stepY: gridStep(unit.h, gapY) };
  };
  const update = () => {
    const g = read();
    const extra = gridExtra(g);
    spacing.textContent = `Spacing: ${g.stepX} x ${g.stepY} px (the size, ${Math.round(unit.w)} x ${Math.round(unit.h)}, plus the gap).`;
    let text = summary(g, extra);
    let ok = extra >= 1 && extra <= max;
    if (extra < 1) text = 'Make the grid bigger than 1 x 1 (the counts include the original).';
    else if (extra > max) text = `That is ${extra} more; the most in one go is ${max}.`;
    out.textContent = text;
    out.classList.toggle('error', !ok);
    if (api) {
      const okBtn = api.foot.querySelector('[data-id="ok"]');
      if (okBtn) okBtn.disabled = !ok;
    }
    if (preview) preview(ok ? g : null);
  };
  const A = stepper({ value: 2, min: 1, max: GRID_MAX, label: 'Across', id: 'across', onChange: update });
  const D = stepper({ value: 1, min: 1, max: GRID_MAX, label: 'Down', id: 'down', onChange: update });
  const GX = stepper({ value: 0, min: -4096, max: 4096, label: 'Gap across', id: 'gapX', onChange: update });
  const GY = stepper({ value: 0, min: -4096, max: 4096, label: 'Gap down', id: 'gapY', onChange: update });

  const field = (label, s, hint) => h('div', { class: 'grid-field', role: 'group', 'aria-label': label }, h('span', { class: 'grid-label' }, label), s.el, hint ? h('span', { class: 'hint' }, hint) : null);
  const content = h('div', { class: 'grid-dlg-body' },
    intro ? h('p', { class: 'hint grid-intro' }, intro) : null,
    h('div', { class: 'grid-fields' },
      field('Across', A, 'columns'),
      field('Down', D, 'rows'),
      field('Gap across', GX, 'px'),
      field('Gap down', GY, 'px')),
    spacing,
    note ? h('p', { class: 'hint grid-note' }, note) : null,
    out);
  api = openDialog({
    title,
    className: 'grid-dlg',
    width: 420,
    content,
    onClose: () => {
      if (preview) preview(null);
    },
    buttons: [
      { label: 'Cancel', value: null },
      { label: okLabel, primary: true, id: 'ok', onClick: () => read() },
    ],
  });
  update();
  return api.result.then((r) => r || null);
}

/** Show (or with null, hide) dashed outlines in the frame editor for the cells a grid would fill. */
function previewer(box) {
  return (g) => {
    if (!app.services.framePreview) return;
    if (!g) {
      app.call('framePreview', null);
      return;
    }
    const w = box.x2 - box.x1;
    const hh = box.y2 - box.y1;
    app.call('framePreview', gridOffsets(g).map((o) => ({ x1: box.x1 + o.dx, y1: box.y1 + o.dy, x2: box.x1 + o.dx + w, y2: box.y1 + o.dy + hh })));
  };
}

/**
 * Duplicate the given placed copies (frame instance ids) in a grid. The counts include the originals; the new
 * copies are placed one size (plus the gap) apart. One undo step. Resolves to the new instance ids or null.
 */
export async function duplicateGridFlow(ids) {
  const f = app.frame;
  if (!app.project || !f) return null;
  const want = new Set(ids || []);
  const list = f.instances.filter((i) => want.has(i.id) && app.project.objects[i.objectId]);
  if (!list.length) {
    app.status('Select an object in the frame first, then Duplicate.');
    return null;
  }
  const box = boxOf(list);
  const unit = { w: box.x2 - box.x1, h: box.y2 - box.y1 };
  const one = list.length === 1 ? app.project.objects[list[0].objectId].name : null;
  const grid = await gridDialog({
    title: 'Duplicate',
    okLabel: 'Duplicate',
    intro: `Place more copies of ${one ? `"${one}"` : `the ${list.length} selected objects`} in a grid. The counts include the original, so 3 across and 3 down makes the original + 8 copies. Copies of one object share its events.`,
    unit,
    max: DUPLICATE_MAX,
    summary: (g, extra) => `${g.across} x ${g.down}: the original + ${plural(extra * list.length, 'copy', 'copies')}.`,
    preview: previewer(box),
  });
  if (!grid) return null;
  const fid = f.id;
  const copies = duplicateGridCopies(list, grid);
  app.commit(`Duplicate ${grid.across} x ${grid.down}`, (p) => {
    const fr = p.frames.find((x) => x.id === fid);
    if (fr) fr.instances.push(...copies);
  });
  const newIds = copies.map((c) => c.id);
  app.select({ kind: 'instances', instances: [...list.map((i) => i.id), ...newIds] });
  app.status(`Duplicated: the original + ${plural(copies.length, 'copy', 'copies')} (${grid.across} x ${grid.down}). Undo puts it back in one step.`);
  return newIds;
}

/**
 * Clone an object: one or more NEW objects that copy everything about it (pictures, values, movement, groups,
 * events...), named "Enemy 2", "Enemy 3"... and placed in a grid from one of its placed copies (instanceId, the
 * selected copy, or its first copy in this frame). With no copy in this frame they are made without placing them.
 * One undo step. Resolves to the new object ids or null.
 */
export async function cloneObjectFlow(defId, { instanceId = null } = {}) {
  const p = app.project;
  const src = p && p.objects[defId];
  if (!src) return null;
  const f = app.frame;
  const sel = app.selection && app.selection.kind === 'instances' ? app.selection.instances : [];
  const inst = f
    ? f.instances.find((i) => i.id === instanceId && i.objectId === defId)
      || f.instances.find((i) => sel.includes(i.id) && i.objectId === defId)
      || f.instances.find((i) => i.objectId === defId)
    : null;
  const box = inst ? boxOf([inst]) : { x1: 0, y1: 0, x2: 32, y2: 32 };
  const unit = { w: box.x2 - box.x1, h: box.y2 - box.y1 };
  const grid = await gridDialog({
    title: `Clone "${src.name}"`,
    okLabel: 'Clone',
    intro: `Make new objects that copy everything about "${src.name}": pictures and animations, values, texts and flags, movement, groups and its own events. Each clone is its own object, so changing one never changes the others. The counts include the original: 3 x 3 makes 8 new objects.`,
    note: inst ? null : `"${src.name}" is not placed in this frame, so the clones are made without placing them (drag them in from the Objects list).`,
    unit,
    max: CLONE_MAX,
    summary: (g, extra) => {
      const names = cloneNames(app.project, src.name, extra);
      return `The original + ${plural(extra, 'new object')}: ${nameRange(names)}${inst ? ', one placed copy each' : ''}.`;
    },
    preview: inst ? previewer(box) : null,
  });
  if (!grid) return null;
  const fid = f ? f.id : null;
  const instId = inst ? inst.id : null;
  let made = { defs: [], instances: [] };
  app.commit(grid.across * grid.down === 2 ? `Clone "${src.name}"` : `Clone "${src.name}" ${grid.across} x ${grid.down}`, (pp) => {
    const fr = fid ? pp.frames.find((x) => x.id === fid) : null;
    const fi = fr && instId ? fr.instances.find((x) => x.id === instId) : null;
    made = cloneGrid(pp, defId, grid, { frame: fr, instance: fi });
  });
  const names = made.defs.map((d) => d.name);
  if (made.instances.length) app.select({ kind: 'instances', instances: made.instances.map((i) => i.id) });
  else if (made.defs.length) app.select({ kind: 'object', objectId: made.defs[0].id, instances: [] });
  app.status(`Cloned "${src.name}": made ${nameRange(names)}${made.instances.length ? ', placed in the frame' : ''}. Each is its own object with its own events.`);
  return made.defs.map((d) => d.id);
}

app.provide('duplicateGrid', (ids) => duplicateGridFlow(ids));
app.provide('cloneObject', (defId, opts) => cloneObjectFlow(defId, opts));

export { GRID_MAX, gridCount };
