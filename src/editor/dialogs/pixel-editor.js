// Pixel editor: a small paint program for animation frames and pictures.
// Pictures are immutable project assets, so saving always produces a new picture (see the services at the
// bottom: importImages, editImage, newImage).
import '../styles/media.css';
import { h, loadImageEl, isTypingTarget, pickFiles, readFileAs } from '../dom.js';
import { icon } from '../icons.js';
import { app } from '../app.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';
import { prefs, setPref } from '../prefs.js';
import {
  MAX_SIZE, CLEAR, Bitmap, cropBitmap, isBlankBitmap, flipBitmap, rotateBitmap, hexToRgb, rgbToHex, clampSize, normalizeHex,
  makePlot, stamp, drawLine, drawRect, drawEllipse, constrainEnd, fillAt, ANCHORS, resizeCanvas as resizeBitmapCanvas,
  describeCanvasChange, PALETTES, normalizePalette, addToPalette, removeFromPalette, pictureColors,
} from '../pixel-ops.js';
import {
  rectSelection, lassoSelection, selectAll, selContains, selectionClip, isFloating, moveSelection, liftSelection,
  dropSelection, flatten, deleteSelection, clipboardFrom, pasteSelection, selectionOutline,
} from '../pixel-select.js';

// The drawing math lives in ../pixel-ops.js (no DOM, unit tested). These stay exported from here for older imports.
export { MAX_SIZE, Bitmap, cropBitmap, isBlankBitmap };
export const IMAGE_ACCEPT = 'image/png,image/gif,image/jpeg,image/webp,image/bmp,image/svg+xml,.png,.gif,.jpg,.jpeg,.webp,.bmp,.svg';

const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

// ---------------------------------------------------------------- bitmaps (DOM side)
/** Read the pixels of a loaded image element at w x h. */
export function imageToBitmap(img, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, w, h);
  return new Bitmap(w, h, new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data));
}

export function bitmapToCanvas(bm, canvas = null) {
  const c = canvas || document.createElement('canvas');
  if (c.width !== bm.w) c.width = bm.w;
  if (c.height !== bm.h) c.height = bm.h;
  c.getContext('2d').putImageData(new ImageData(bm.data, bm.w, bm.h), 0, 0);
  return c;
}

export function bitmapToDataUrl(bm) {
  return bitmapToCanvas(bm).toDataURL('image/png');
}

/** Decode a picture file into a bitmap. Resolves to { name, bm } or null. */
export async function decodeImageFile(file) {
  const url = await readFileAs(file, 'dataURL');
  const img = await loadImageEl(url);
  if (!img) return null;
  let w = img.naturalWidth || img.width || 64;
  let hh = img.naturalHeight || img.height || 64;
  if (w > 4096 || hh > 4096) {
    const s = 4096 / Math.max(w, hh);
    w = Math.max(1, Math.round(w * s));
    hh = Math.max(1, Math.round(hh * s));
  }
  return { name: file.name.replace(/\.[^.]+$/, '') || 'Picture', bm: imageToBitmap(img, w, hh) };
}

/** Add picture files to the project. Resolves to the new image ids, in file order. */
export async function importImageFiles(files) {
  const ids = [];
  for (const file of files || []) {
    if (file.type && !file.type.startsWith('image/')) continue;
    let dec = null;
    try {
      dec = await decodeImageFile(file);
    } catch {
      dec = null;
    }
    if (!dec) {
      app.status(`Could not read the picture ${file.name}`, 'error');
      continue;
    }
    ids.push(app.addImage(dec.name, dec.bm.w, dec.bm.h, bitmapToDataUrl(dec.bm)));
  }
  if (ids.length) app.status(`Imported ${ids.length} picture${ids.length === 1 ? '' : 's'}`);
  return ids;
}

// ---------------------------------------------------------------- canvas size dialog
const ANCHOR_ARROWS = { tl: '\u2196', tc: '\u2191', tr: '\u2197', ml: '\u2190', mc: '\u2022', mr: '\u2192', bl: '\u2199', bc: '\u2193', br: '\u2198' };
const ANCHOR_NAMES = {
  tl: 'top-left', tc: 'top', tr: 'top-right', ml: 'left', mc: 'middle', mr: 'right', bl: 'bottom-left', bc: 'bottom', br: 'bottom-right',
};

/** Ask for a new canvas size and where the existing picture stays. Resolves to { w, h, anchor } or null. */
function askCanvasSize(w, hh, startAnchor = 'mc') {
  let anchor = ANCHORS.includes(startAnchor) ? startAnchor : 'mc';
  const wi = h('input', { class: 'input num', type: 'number', min: 1, max: MAX_SIZE, value: w, 'aria-label': 'New width' });
  const hi = h('input', { class: 'input num', type: 'number', min: 1, max: MAX_SIZE, value: hh, 'aria-label': 'New height' });
  const hint = h('div', { class: 'hint pxe-size-hint' }, '');
  const cells = ANCHORS.map((a) => h('button', {
    type: 'button', class: 'pxe-anchor-cell', title: `Keep the picture at the ${ANCHOR_NAMES[a]}`, 'aria-label': `Anchor ${ANCHOR_NAMES[a]}`,
    dataset: { anchor: a }, onclick: () => { anchor = a; update(); },
  }));
  const grid = h('div', { class: 'pxe-anchor', role: 'group', 'aria-label': 'Where the picture stays' }, cells);
  function update() {
    // Arrows point away from the anchor, toward where space is added (Aseprite-style).
    const ai = ANCHORS.indexOf(anchor);
    const ar = Math.floor(ai / 3);
    const ac = ai % 3;
    cells.forEach((c, i) => {
      const r = Math.floor(i / 3);
      const col = i % 3;
      const on = i === ai;
      c.classList.toggle('on', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
      const dr = Math.sign(r - ar);
      const dc = Math.sign(col - ac);
      const key = on ? 'mc' : ANCHORS[(dr + 1) * 3 + (dc + 1)];
      c.textContent = Math.abs(r - ar) > 1 || Math.abs(col - ac) > 1 ? '' : ANCHOR_ARROWS[key];
    });
    hint.textContent = describeCanvasChange(w, hh, clampSize(wi.value), clampSize(hi.value), anchor);
  }
  wi.addEventListener('input', update);
  hi.addEventListener('input', update);
  update();
  return openDialog({
    title: 'Canvas size',
    width: 380,
    className: 'pxe-size-dlg',
    content: h('div', { class: 'form' },
      h('div', { class: 'muted small' }, `Now ${w} x ${hh}. The art keeps its size; only the canvas around it changes.`),
      h('div', { class: 'row' }, h('label', { class: 'field-label' }, 'Width'), wi, h('label', { class: 'field-label' }, 'Height'), hi),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, 'Keep the picture at'), grid),
      hint,
      h('div', { class: 'hint' }, `Up to ${MAX_SIZE} x ${MAX_SIZE}. You can undo this.`)),
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'Resize canvas', primary: true, onClick: () => ({ w: clampSize(wi.value), h: clampSize(hi.value), anchor }) },
    ],
  }).result.then((v) => v || null);
}

// ---------------------------------------------------------------- the editor window
// Copied pixels stay here while the page is open, so they can be pasted into another frame or picture.
let clipboard = null;

const TOOLS = [
  { id: 'pencil', icon: 'pencil', label: 'Pencil', key: 'b', tip: 'Shift-click draws a straight line from the last point.' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser', key: 'e' },
  { id: 'line', icon: 'line', label: 'Line', key: 'l', tip: 'Hold Shift for straight or 45-degree lines.' },
  { id: 'rect', icon: 'rect', label: 'Rectangle', key: 'r', tip: 'Hold Shift for a square.' },
  { id: 'ellipse', icon: 'ellipse', label: 'Circle / oval', key: 'o', tip: 'Hold Shift for a perfect circle.' },
  { id: 'fill', icon: 'bucket', label: 'Fill', key: 'g', tip: 'Shift-click replaces that color everywhere.' },
  { id: 'picker', icon: 'picker', label: 'Pick a color', key: 'i', tip: 'Alt-click picks with any tool.' },
  { id: 'select', icon: 'boxSelect', label: 'Box select', key: 'm', tip: 'Drag a box around pixels, then drag inside it to move them. Enter drops them, Esc puts them back.' },
  { id: 'lasso', icon: 'lasso', label: 'Lasso select', key: 'q', tip: 'Draw around the pixels you want, then drag inside to move them. Enter drops them, Esc puts them back.' },
  { id: 'hotspot', icon: 'target', label: 'Hotspot', key: 'h', needsHotspot: true },
];
const SHAPES = ['line', 'rect', 'ellipse'];
const BRUSH_TOOLS = ['pencil', 'eraser', 'line', 'rect', 'ellipse'];
const SELECT_TOOLS = ['select', 'lasso'];
const CUSTOM = 'custom';
const PICTURE = 'picture';

function runEditor(bitmap, { title, hotspot }) {
  const hasHot = !!hotspot;
  const S = {
    bm: bitmap,
    tool: 'pencil',
    toolBeforePick: 'pencil',
    size: 1,
    color: [0, 0, 0, 255],
    filled: false,
    perfect: false,
    mirrorX: false,
    mirrorY: false,
    grid: prefs.pixelGrid !== false,
    z: 8,
    ox: 0,
    oy: 0,
    hx: hasHot ? Math.round(hotspot.x ?? hotspot.hx ?? bitmap.w / 2) : 0,
    hy: hasHot ? Math.round(hotspot.y ?? hotspot.hy ?? bitmap.h / 2) : 0,
    hover: null,
    undo: [],
    redo: [],
    dirty: false,
    space: false,
    fitted: false,
    recent: [],
    lastPaint: null, // last pencil/eraser point, for Shift-click lines
    anchor: 'mc',
    sel: null, // the selection (see ../pixel-select.js); while it is "floating" its pixels are lifted off S.bm
  };
  let drag = null;
  let antPhase = 0;
  let antTimer = 0;
  const mirror = () => ({ x: S.mirrorX, y: S.mirrorY });

  // ---- elements
  const canvas = h('canvas', { class: 'pxe-canvas', tabIndex: 0, 'aria-label': 'Picture canvas' });
  canvas.setAttribute('autofocus', '');
  const ctx = canvas.getContext('2d');
  const src = document.createElement('canvas');
  const floatSrc = document.createElement('canvas');
  // Selection buttons in a strip above the picture: touch screens have no Enter, Esc or Delete keys.
  const selBtn = (action, ic, label, title, fn) => h('button', {
    class: 'btn small pxe-sel-btn', type: 'button', title, dataset: { action }, onclick: () => { fn(); canvas.focus({ preventScroll: true }); },
  }, icon(ic, 14), label);
  const selButtons = {
    drop: selBtn('drop', 'check', 'Drop', 'Put the moved pixels down here (Enter)', () => dropFloat()),
    cancel: selBtn('cancel', 'x', 'Put back', 'Cancel the move: the pixels go back where they were (Esc)', () => cancelFloat()),
    delete: selBtn('delete', 'trash', 'Delete', 'Make the selected pixels transparent (Delete)', () => deleteSel()),
    copy: selBtn('copy', 'copy', 'Copy', 'Copy the selected pixels (Ctrl+C)', () => copySel()),
    cut: selBtn('cut', 'cut', 'Cut', 'Copy the selected pixels and delete them (Ctrl+X)', () => cutSel()),
    paste: selBtn('paste', 'paste', 'Paste', 'Paste the copied pixels, here or in another frame (Ctrl+V)', () => pasteSel()),
    all: selBtn('all', 'boxSelect', 'All', 'Select the whole picture (Ctrl+A)', () => selectAllSel()),
    none: selBtn('deselect', 'x', 'Deselect', 'Drop the pixels and remove the selection (Ctrl+D)', () => deselect()),
  };
  const selBar = h('div', { class: 'pxe-selbar', role: 'toolbar', 'aria-label': 'Selection', hidden: true }, Object.values(selButtons));
  const view = h('div', { class: 'pxe-view' }, canvas);
  const stage = h('div', { class: 'pxe-stage' }, selBar, view);
  const statusPos = h('span', { class: 'pxe-pos' }, '');
  const statusInfo = h('span', { class: 'pxe-info' }, '');
  const zoomLabel = h('span', { class: 'pxe-zoom-label' }, '');

  const checker = (() => {
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 16;
    const x = c.getContext('2d');
    x.fillStyle = cssVar('--checker-a', '#2a2f3a');
    x.fillRect(0, 0, 16, 16);
    x.fillStyle = cssVar('--checker-b', '#232833');
    x.fillRect(0, 0, 8, 8);
    x.fillRect(8, 8, 8, 8);
    return ctx.createPattern(c, 'repeat');
  })();
  const stageBg = cssVar('--canvas-bg', '#0f1116');
  const accent = cssVar('--accent', '#e7a23c');

  const toolButtons = new Map();
  const toolBar = h('div', { class: 'pxe-tools', role: 'toolbar', 'aria-label': 'Drawing tools' });
  for (const t of TOOLS) {
    if (t.needsHotspot && !hasHot) continue;
    const tip = `${t.label} (${t.key.toUpperCase()})${t.tip ? `. ${t.tip}` : ''}`;
    const b = h('button', { class: 'icon-btn pxe-tool', title: tip, 'aria-label': t.label, dataset: { tool: t.id }, onclick: () => setTool(t.id) }, icon(t.icon, 18));
    toolButtons.set(t.id, b);
    toolBar.appendChild(b);
  }
  toolBar.appendChild(h('div', { class: 'pxe-sep' }));
  const sizeButtons = [1, 2, 3, 4].map((n) => h('button', { class: 'icon-btn pxe-size', title: `Brush size ${n} ([ and ] change it)`, 'aria-label': `Brush size ${n}`, dataset: { size: n }, onclick: () => setSize(n) }, h('span', { class: 'pxe-dot', style: { width: `${2 + n * 2}px`, height: `${2 + n * 2}px` } })));
  sizeButtons.forEach((b) => toolBar.appendChild(b));
  toolBar.appendChild(h('div', { class: 'pxe-sep' }));
  const undoBtn = h('button', { class: 'icon-btn', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => undo() }, icon('undo', 18));
  const redoBtn = h('button', { class: 'icon-btn', title: 'Redo (Ctrl+Y)', 'aria-label': 'Redo', onclick: () => redo() }, icon('redo', 18));
  toolBar.append(
    undoBtn, redoBtn, h('div', { class: 'pxe-sep' }),
    h('button', { class: 'icon-btn', title: 'Flip left-right', 'aria-label': 'Flip horizontally', onclick: () => transform((bm) => flipBitmap(bm, true), (x, y, bm) => [bm.w - x, y]) }, icon('flipH', 18)),
    h('button', { class: 'icon-btn', title: 'Flip upside down', 'aria-label': 'Flip vertically', onclick: () => transform((bm) => flipBitmap(bm, false), (x, y, bm) => [x, bm.h - y]) }, icon('flipV', 18)),
    h('button', { class: 'icon-btn', title: 'Rotate 90 degrees clockwise', 'aria-label': 'Rotate', onclick: () => transform(rotateBitmap, (x, y, bm) => [bm.h - y, x]) }, icon('rotate', 18)),
    h('button', { class: 'icon-btn pxe-canvas-size', title: 'Canvas size: add or cut space around the picture without stretching it', 'aria-label': 'Canvas size', onclick: () => resizeCanvas() }, icon('frame', 18)),
    h('button', { class: 'icon-btn pxe-clear', title: 'Clear the picture (you can undo it)', 'aria-label': 'Clear picture', onclick: () => clearPicture() }, icon('trash', 18)),
  );

  // color side panel
  const colorInput = h('input', { type: 'color', class: 'pxe-color', value: '#000000', title: 'Drawing color (any color)' });
  const alphaInput = h('input', { type: 'range', min: 0, max: 255, value: 255, class: 'pxe-alpha', title: 'Opacity' });
  const alphaNum = h('span', { class: 'muted small pxe-alpha-num' }, '100%');
  const hexInput = h('input', { class: 'input mono pxe-hex', type: 'text', value: '#000000', spellcheck: 'false', 'aria-label': 'Color code' });
  const swatch = h('div', { class: 'pxe-current checker' }, h('div', { class: 'pxe-current-fill' }));

  // palettes: the classic presets, the project's own custom palette, and the colors already in this picture
  const knownPalette = (id) => id === CUSTOM || id === PICTURE || PALETTES.some((p) => p.id === id);
  let paletteId = knownPalette(prefs.pixelPalette) ? prefs.pixelPalette : PALETTES[0].id;
  const paletteSelect = h('select', { class: 'input pxe-pal-select', 'aria-label': 'Palette', title: 'Which palette to show' },
    PALETTES.map((p) => h('option', { value: p.id }, `${p.name} (${p.colors.length})`)),
    h('option', { value: CUSTOM }, 'My palette (saved with the project)'),
    h('option', { value: PICTURE }, 'Colors in this picture'));
  paletteSelect.value = paletteId;
  const palette = h('div', { class: 'pxe-palette pxe-pal-main', role: 'listbox', 'aria-label': 'Palette colors' });
  const palAdd = h('button', { class: 'btn small pxe-pal-add', title: 'Add the drawing color to your palette', onclick: () => editCustom('add') }, icon('plus', 14), 'Add color');
  const palRemove = h('button', { class: 'btn small pxe-pal-remove', title: 'Take the drawing color out of your palette', onclick: () => editCustom('remove') }, icon('minus', 14), 'Remove');
  const palTools = h('div', { class: 'row pxe-pal-tools' }, palAdd, palRemove);
  const palNote = h('div', { class: 'hint pxe-pal-note' }, '');
  paletteSelect.addEventListener('change', () => {
    paletteId = paletteSelect.value;
    setPref('pixelPalette', paletteId);
    renderPalette();
  });

  const recentEl = h('div', { class: 'pxe-palette pxe-recent' });
  const check = (label, checked, onchange, title = '') => {
    const box = h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) });
    return [box, h('label', { class: 'field field-bool', title }, box, h('span', null, label))];
  };
  const [, filledRow] = check('Filled shapes', false, (v) => { S.filled = v; }, 'Rectangles and circles are filled in.');
  const [, perfectRow] = check('Perfect square / circle', false, (v) => { S.perfect = v; draw(); }, 'Same as holding Shift: rectangles become squares, ovals become circles.');
  const [mirrorXBox, mirrorXRow] = check('Mirror left-right', false, (v) => { S.mirrorX = v; draw(); }, 'Everything you draw is copied onto the other side.');
  const [mirrorYBox, mirrorYRow] = check('Mirror up-down', false, (v) => { S.mirrorY = v; draw(); }, 'Everything you draw is copied onto the top or bottom half.');
  const [gridBox, gridRow] = check('Pixel grid', S.grid, (v) => setGrid(v), "Lines between pixels when zoomed in (Ctrl+')");
  const hotX = h('input', { class: 'input num', type: 'number', step: 1, value: S.hx, 'aria-label': 'Hotspot X' });
  const hotY = h('input', { class: 'input num', type: 'number', step: 1, value: S.hy, 'aria-label': 'Hotspot Y' });
  const sizeInfo = h('div', { class: 'muted small' }, '');
  hotX.addEventListener('change', () => { pushUndo(); S.hx = Math.round(Number(hotX.value) || 0); changed(); });
  hotY.addEventListener('change', () => { pushUndo(); S.hy = Math.round(Number(hotY.value) || 0); changed(); });

  const side = h('div', { class: 'pxe-side' },
    h('div', { class: 'pxe-block' },
      h('div', { class: 'pxe-label' }, 'Color'),
      h('div', { class: 'row' }, swatch, colorInput, hexInput),
      h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Opacity'), alphaInput, alphaNum),
      paletteSelect,
      palette,
      palTools,
      palNote,
      h('div', { class: 'pxe-label' }, 'Recent'),
      recentEl,
      h('div', { class: 'hint' }, 'Right-click draws with transparency. Alt-click picks a color.')),
    h('div', { class: 'pxe-block pxe-options' }, filledRow, perfectRow, mirrorXRow, mirrorYRow, gridRow),
    h('div', { class: 'pxe-block' },
      h('div', { class: 'pxe-label' }, 'Zoom'),
      h('div', { class: 'row' },
        h('button', { class: 'icon-btn', title: 'Zoom out (-)', 'aria-label': 'Zoom out', onclick: () => zoomBy(-1) }, icon('zoomOut', 16)),
        zoomLabel,
        h('button', { class: 'icon-btn', title: 'Zoom in (+)', 'aria-label': 'Zoom in', onclick: () => zoomBy(1) }, icon('zoomIn', 16)),
        h('button', { class: 'btn small', title: 'Fit the picture (0)', onclick: () => fit() }, 'Fit')),
      h('div', { class: 'hint' }, 'Mouse wheel zooms. Drag with the middle button or hold Space to move around. Two fingers pinch and pan.')),
    hasHot ? h('div', { class: 'pxe-block' },
      h('div', { class: 'pxe-label' }, 'Hotspot'),
      h('div', { class: 'row' }, 'x', hotX, 'y', hotY),
      h('div', { class: 'hint' }, 'The point that sits at the object\'s position. Use the hotspot tool (H) to click it in place.')) : null,
    sizeInfo);

  const root = h('div', { class: 'pxe no-enter' },
    h('div', { class: 'pxe-main' }, toolBar, stage, side),
    h('div', { class: 'pxe-status' }, statusPos, statusInfo));

  // ---- state helpers
  function setTool(id) {
    if (id === 'hotspot' && !hasHot) return;
    if (id === 'picker' && S.tool !== 'picker') S.toolBeforePick = S.tool;
    // switching tools puts moved pixels down
    if (id !== S.tool) dropFloat();
    S.tool = id;
    for (const [tid, b] of toolButtons) {
      b.classList.toggle('on', tid === id);
      b.setAttribute('aria-pressed', tid === id ? 'true' : 'false');
    }
    canvas.dataset.tool = id;
    draw();
  }

  function setSize(n) {
    S.size = Math.max(1, Math.min(4, n));
    sizeButtons.forEach((b) => b.classList.toggle('on', Number(b.dataset.size) === S.size));
    draw();
  }

  function setGrid(on) {
    S.grid = !!on;
    gridBox.checked = S.grid;
    setPref('pixelGrid', S.grid);
    draw();
  }

  function setColor(c, { fromInputs = false } = {}) {
    S.color = [c[0], c[1], c[2], c[3] ?? 255];
    const hex = rgbToHex(S.color);
    if (!fromInputs) {
      colorInput.value = hex;
      hexInput.value = hex;
      alphaInput.value = S.color[3];
    }
    alphaNum.textContent = `${Math.round((S.color[3] / 255) * 100)}%`;
    swatch.firstChild.style.background = `rgba(${S.color[0]},${S.color[1]},${S.color[2]},${S.color[3] / 255})`;
    markPaletteColor();
  }

  function noteRecent() {
    if (S.color[3] === 0) return;
    const hex = rgbToHex(S.color) + S.color[3].toString(16).padStart(2, '0');
    S.recent = [hex, ...S.recent.filter((x) => x !== hex)].slice(0, 8);
    recentEl.replaceChildren(...S.recent.map((hx) => {
      const rgb = hexToRgb(hx.slice(0, 7));
      const a = parseInt(hx.slice(7), 16);
      return h('button', { class: 'pxe-swatch', title: hx, style: { background: `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a / 255})` }, onclick: () => setColor([...rgb, a]) });
    }));
  }

  // ---- palettes
  const customColors = () => normalizePalette((app.project && app.project.palette) || []);
  function paletteColors() {
    if (paletteId === CUSTOM) return customColors();
    if (paletteId === PICTURE) return pictureColors(S.bm);
    return (PALETTES.find((p) => p.id === paletteId) || PALETTES[0]).colors;
  }

  function renderPalette() {
    const colors = paletteColors();
    palette.replaceChildren(...colors.map((hex) => h('button', {
      class: 'pxe-swatch', title: hex, role: 'option', 'aria-label': hex, dataset: { hex }, style: { background: hex },
      onclick: () => setColor([...hexToRgb(hex), 255]),
    })));
    palette.dataset.palette = paletteId;
    const custom = paletteId === CUSTOM;
    palTools.hidden = !custom;
    palNote.hidden = !(custom || paletteId === PICTURE) || colors.length > 0;
    palNote.textContent = custom
      ? 'Your palette is empty. Pick a color, then Add color. It is saved with the project.'
      : 'No colors in the picture yet.';
    markPaletteColor();
  }

  function markPaletteColor() {
    const hex = rgbToHex(S.color);
    let found = false;
    for (const b of palette.children) {
      const on = S.color[3] === 255 && b.dataset.hex === hex;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) found = true;
    }
    if (paletteId === CUSTOM) {
      palAdd.disabled = found || customColors().length >= 256;
      palRemove.disabled = !found;
    }
  }

  function editCustom(kind) {
    if (!app.project) return;
    const hex = rgbToHex(S.color);
    const cur = customColors();
    const next = kind === 'add' ? addToPalette(cur, hex) : removeFromPalette(cur, hex);
    if (next.length === cur.length) return;
    app.commit(kind === 'add' ? 'Add a palette color' : 'Remove a palette color', (p) => {
      if (next.length) p.palette = next;
      else delete p.palette;
    });
    renderPalette();
  }

  let pictureTimer = 0;
  function refreshPicturePalette() {
    if (paletteId !== PICTURE) return;
    clearTimeout(pictureTimer);
    pictureTimer = setTimeout(renderPalette, 200);
  }

  colorInput.addEventListener('input', () => {
    hexInput.value = colorInput.value;
    setColor([...hexToRgb(colorInput.value), Number(alphaInput.value)], { fromInputs: true });
  });
  hexInput.addEventListener('change', () => {
    const v = normalizeHex(hexInput.value);
    if (!v) {
      hexInput.value = rgbToHex(S.color);
      return;
    }
    hexInput.value = v;
    colorInput.value = v;
    setColor([...hexToRgb(v), Number(alphaInput.value)], { fromInputs: true });
  });
  alphaInput.addEventListener('input', () => setColor([S.color[0], S.color[1], S.color[2], Number(alphaInput.value)], { fromInputs: true }));

  // ---- undo
  // Selections are never changed in place (see ../pixel-select.js), so a snapshot can keep S.sel as it is.
  function snapshot() {
    return { bm: S.bm.clone(), hx: S.hx, hy: S.hy, sel: S.sel };
  }

  function pushUndo() {
    const entry = snapshot();
    S.undo.push(entry);
    if (S.undo.length > 80) S.undo.shift();
    S.redo = [];
    updateButtons();
    return entry;
  }

  function restore(entry) {
    S.bm = entry.bm;
    S.hx = entry.hx;
    S.hy = entry.hy;
    S.sel = entry.sel && entry.sel.w ? entry.sel : null;
    changed();
  }

  // ---- selection
  // Moving: the first move lifts the selected pixels off the picture (leaving it transparent there) and they float
  // until dropped (Enter, a click outside, another tool, Save). Every move is one undo step. Esc puts them back.
  function liftForMove({ copy = false } = {}) {
    const entry = pushUndo();
    if (isFloating(S.sel)) {
      // Ctrl-drag on pixels that are already floating leaves a copy where they are
      if (copy) dropSelection(S.bm, S.sel);
    } else S.sel = liftSelection(S.bm, S.sel, { copy, before: entry });
    return entry;
  }

  /** Put floating pixels down. Part of the move before it, so not an undo step of its own. */
  function dropFloat() {
    if (!isFloating(S.sel)) return false;
    S.sel = dropSelection(S.bm, S.sel);
    S.redo = [];
    changed();
    refreshPicturePalette();
    return true;
  }

  /** Esc: undo every move since the pixels were lifted (or pasted), as if they never moved. */
  function cancelFloat() {
    const sel = S.sel;
    if (!isFloating(sel) || !sel.before) return false;
    drag = null;
    const i = S.undo.indexOf(sel.before);
    if (i >= 0) S.undo.length = i;
    restore({ ...sel.before, bm: sel.before.bm.clone() });
    S.redo = [];
    S.lastPaint = null;
    updateButtons();
    refreshPicturePalette();
    app.status('Moved pixels put back');
    return true;
  }

  function nudge(dx, dy) {
    if (!S.sel) return;
    liftForMove();
    S.sel = moveSelection(S.sel, dx, dy);
    changed();
  }

  function deleteSel() {
    if (!S.sel) return false;
    pushUndo();
    const r = deleteSelection(S.bm, S.sel);
    if (!r.changed) {
      S.undo.pop();
      updateButtons();
      app.status('The selected pixels are already empty');
      return false;
    }
    S.sel = r.sel;
    changed();
    refreshPicturePalette();
    return true;
  }

  function copySel() {
    if (!S.sel) return false;
    clipboard = clipboardFrom(S.bm, S.sel);
    app.status(`Copied ${clipboard.w} x ${clipboard.h} pixels`);
    updateSelBar();
    return true;
  }

  function cutSel() {
    if (!copySel()) return false;
    deleteSel();
    return true;
  }

  function pasteSel() {
    if (!clipboard) {
      app.status('Nothing copied yet: select some pixels and Copy first');
      return false;
    }
    dropFloat();
    if (!SELECT_TOOLS.includes(S.tool)) setTool('select');
    const entry = pushUndo();
    S.sel = pasteSelection(clipboard, S.bm.w, S.bm.h, { before: entry });
    changed();
    app.status('Pasted: drag it into place, then Drop (Enter)');
    return true;
  }

  function selectAllSel() {
    dropFloat();
    S.sel = selectAll(S.bm.w, S.bm.h);
    draw();
  }

  function deselect() {
    dropFloat();
    S.sel = null;
    draw();
  }

  /** Esc: cancel a selection being drawn, put moved pixels back, or remove the selection. */
  function escapeSelection() {
    if (drag && (drag.kind === 'select-box' || drag.kind === 'select-lasso')) {
      drag = null;
      draw();
      return true;
    }
    if (cancelFloat()) return true;
    if (S.sel && !drag) {
      S.sel = null;
      draw();
      return true;
    }
    return false;
  }

  function updateSelBar() {
    const sel = S.sel;
    const floating = isFloating(sel);
    selBar.hidden = !(sel || SELECT_TOOLS.includes(S.tool));
    selButtons.drop.hidden = !floating;
    selButtons.cancel.hidden = !floating;
    selButtons.delete.disabled = !sel;
    selButtons.copy.disabled = !sel;
    selButtons.cut.disabled = !sel;
    selButtons.paste.disabled = !clipboard;
    selButtons.none.disabled = !sel;
    selBar.dataset.state = floating ? 'floating' : sel ? 'selected' : 'none';
  }

  /** The color shown at (x, y): floating pixels on top of the picture. */
  function colorAt(x, y) {
    if (isFloating(S.sel) && selContains(S.sel, x, y)) {
      const c = S.sel.pixels.get(x - S.sel.x, y - S.sel.y);
      if (c && c[3]) return c;
    }
    return S.bm.get(x, y);
  }

  function undo() {
    if (!S.undo.length) return;
    S.redo.push(snapshot());
    restore(S.undo.pop());
    S.lastPaint = null;
    refreshPicturePalette();
  }

  function redo() {
    if (!S.redo.length) return;
    S.undo.push(snapshot());
    restore(S.redo.pop());
    S.lastPaint = null;
    refreshPicturePalette();
  }

  function updateButtons() {
    undoBtn.disabled = !S.undo.length;
    redoBtn.disabled = !S.redo.length;
  }

  function changed() {
    S.dirty = true;
    if (hasHot) {
      if (document.activeElement !== hotX) hotX.value = S.hx;
      if (document.activeElement !== hotY) hotY.value = S.hy;
    }
    sizeInfo.textContent = `Picture size: ${S.bm.w} x ${S.bm.h} pixels`;
    updateButtons();
    draw();
  }

  function transform(fnBitmap, fnPoint) {
    deselect();
    pushUndo();
    const old = S.bm;
    S.bm = fnBitmap(old);
    if (hasHot) [S.hx, S.hy] = fnPoint(S.hx, S.hy, old);
    S.lastPaint = null;
    changed();
    fit();
  }

  async function resizeCanvas() {
    const r = await askCanvasSize(S.bm.w, S.bm.h, S.anchor);
    if (!r) return;
    S.anchor = r.anchor;
    if (r.w === S.bm.w && r.h === S.bm.h) return;
    deselect();
    pushUndo();
    const out = resizeBitmapCanvas(S.bm, r.w, r.h, r.anchor);
    S.bm = out.bm;
    S.hx += out.dx;
    S.hy += out.dy;
    S.lastPaint = null;
    changed();
    fit();
    refreshPicturePalette();
  }

  async function clearPicture() {
    dropFloat();
    if (isBlankBitmap(S.bm)) {
      app.status('The picture is already empty');
      return;
    }
    const ok = await confirmDialog('Clear the whole picture? Undo (Ctrl+Z) brings it back.', { title: 'Clear picture', okLabel: 'Clear', danger: true });
    if (!ok) return;
    deselect();
    pushUndo();
    S.bm.data.fill(0);
    S.lastPaint = null;
    changed();
    refreshPicturePalette();
  }

  // ---- view
  function fit() {
    const cw = canvas.width;
    const ch = canvas.height;
    if (!cw || !ch) return;
    S.z = Math.max(1, Math.min(48, Math.floor(Math.min((cw - 32) / S.bm.w, (ch - 32) / S.bm.h)) || 1));
    S.ox = Math.round((cw - S.bm.w * S.z) / 2);
    S.oy = Math.round((ch - S.bm.h * S.z) / 2);
    S.autoFit = true; // still fitted: when the view changes size (the selection strip comes or goes) fit again
    draw();
  }

  function zoomAt(nz, sx, sy) {
    nz = Math.max(1, Math.min(64, Math.round(nz)));
    if (nz === S.z) return;
    S.ox = Math.round(sx - ((sx - S.ox) * nz) / S.z);
    S.oy = Math.round(sy - ((sy - S.oy) * nz) / S.z);
    S.z = nz;
    S.autoFit = false;
    draw();
  }

  const ZOOM_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
  function nextZoom(dir) {
    let i = ZOOM_STEPS.findIndex((s) => s >= S.z);
    if (i < 0) i = ZOOM_STEPS.length - 1;
    return dir > 0 ? ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS[i] > S.z ? i : i + 1)] : ZOOM_STEPS[Math.max(0, i - 1)];
  }

  function zoomBy(dir) {
    zoomAt(nextZoom(dir), canvas.width / 2, canvas.height / 2);
  }

  function toPixel(e) {
    const r = canvas.getBoundingClientRect();
    const sx = (e.clientX - r.left) * (canvas.width / (r.width || 1));
    const sy = (e.clientY - r.top) * (canvas.height / (r.height || 1));
    return { x: Math.floor((sx - S.ox) / S.z), y: Math.floor((sy - S.oy) / S.z), sx, sy };
  }

  function draw() {
    const cw = canvas.width;
    const ch = canvas.height;
    if (!cw || !ch) return;
    const { bm, z, ox, oy } = S;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = stageBg;
    ctx.fillRect(0, 0, cw, ch);
    const iw = bm.w * z;
    const ih = bm.h * z;
    ctx.fillStyle = checker;
    ctx.fillRect(ox, oy, iw, ih);
    bitmapToCanvas(bm, src);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, ox, oy, iw, ih);
    const sel = S.sel;
    if (isFloating(sel)) {
      // the lifted pixels, cut off at the picture's edges like they will be when dropped
      bitmapToCanvas(sel.pixels, floatSrc);
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, iw, ih);
      ctx.clip();
      ctx.drawImage(floatSrc, ox + sel.x * z, oy + sel.y * z, sel.w * z, sel.h * z);
      ctx.restore();
    }
    if (S.grid && z >= 6) {
      ctx.beginPath();
      for (let x = 1; x < bm.w; x++) {
        const X = ox + x * z + 0.5;
        ctx.moveTo(X, oy);
        ctx.lineTo(X, oy + ih);
      }
      for (let y = 1; y < bm.h; y++) {
        const Y = oy + y * z + 0.5;
        ctx.moveTo(ox, Y);
        ctx.lineTo(ox + iw, Y);
      }
      ctx.strokeStyle = 'rgba(140,150,170,0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(140,150,170,0.7)';
    ctx.strokeRect(ox - 0.5, oy - 0.5, iw + 1, ih + 1);
    if (S.mirrorX || S.mirrorY) {
      // the mirror lines run through the middle of the picture
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(86,168,224,0.85)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (S.mirrorX) {
        const X = Math.round(ox + iw / 2) + 0.5;
        ctx.moveTo(X, oy - 6);
        ctx.lineTo(X, oy + ih + 6);
      }
      if (S.mirrorY) {
        const Y = Math.round(oy + ih / 2) + 0.5;
        ctx.moveTo(ox - 6, Y);
        ctx.lineTo(ox + iw + 6, Y);
      }
      ctx.stroke();
      ctx.restore();
    }
    if (hasHot) {
      const X = ox + S.hx * z;
      const Y = oy + S.hy * z;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(X - 10, Y);
      ctx.lineTo(X + 10, Y);
      ctx.moveTo(X, Y - 10);
      ctx.lineTo(X, Y + 10);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X, Y, 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
    }
    if (sel) {
      const segs = selectionOutline(sel);
      antPath(() => {
        for (const [x1, y1, x2, y2] of segs) {
          ctx.moveTo(ox + (sel.x + x1) * z + 0.5, oy + (sel.y + y1) * z + 0.5);
          ctx.lineTo(ox + (sel.x + x2) * z + 0.5, oy + (sel.y + y2) * z + 0.5);
        }
      });
    }
    if (drag && drag.kind === 'select-box') {
      const l = Math.min(drag.start.x, drag.end.x);
      const t = Math.min(drag.start.y, drag.end.y);
      const r = Math.max(drag.start.x, drag.end.x) + 1;
      const b = Math.max(drag.start.y, drag.end.y) + 1;
      antPath(() => ctx.rect(ox + l * z + 0.5, oy + t * z + 0.5, (r - l) * z, (b - t) * z));
    } else if (drag && drag.kind === 'select-lasso') {
      const pts = drag.points;
      antPath(() => {
        pts.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](ox + (q.x + 0.5) * z, oy + (q.y + 0.5) * z));
        ctx.closePath();
      });
    }
    updateSelBar();
    const p = S.hover;
    if (p && bm.inside(p.x, p.y) && BRUSH_TOOLS.includes(S.tool) && !drag) {
      const o = Math.floor((S.size - 1) / 2);
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(ox + (p.x - o) * z + 0.5, oy + (p.y - o) * z + 0.5, S.size * z - 1, S.size * z - 1);
      ctx.strokeStyle = '#000000';
      ctx.strokeRect(ox + (p.x - o) * z + 1.5, oy + (p.y - o) * z + 1.5, Math.max(0, S.size * z - 3), Math.max(0, S.size * z - 3));
    }
    zoomLabel.textContent = `${z * 100}%`;
  }

  /** Stroke a path as "marching ants": black under white dashes that crawl along (antPhase). */
  function antPath(build) {
    ctx.save();
    ctx.beginPath();
    build();
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeStyle = '#000000';
    ctx.stroke();
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -antPhase;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  function updateStatus(p) {
    if (drag && drag.kind === 'select-box' && drag.end) {
      statusPos.textContent = `x ${drag.end.x}, y ${drag.end.y}`;
      statusInfo.textContent = `select ${Math.abs(drag.end.x - drag.start.x) + 1} x ${Math.abs(drag.end.y - drag.start.y) + 1}`;
      return;
    }
    if (drag && drag.kind === 'move' && S.sel) {
      statusPos.textContent = `x ${S.sel.x}, y ${S.sel.y}`;
      statusInfo.textContent = `moved ${S.sel.x - drag.x0}, ${S.sel.y - drag.y0}`;
      return;
    }
    if (drag && SHAPES.includes(drag.kind) && drag.end) {
      const a = drag.start;
      const b = drag.end;
      statusPos.textContent = `x ${b.x}, y ${b.y}`;
      statusInfo.textContent = `${Math.abs(b.x - a.x) + 1} x ${Math.abs(b.y - a.y) + 1}`;
      return;
    }
    if (!p || !S.bm.inside(p.x, p.y)) {
      statusPos.textContent = `${S.bm.w} x ${S.bm.h}`;
      statusInfo.textContent = '';
      return;
    }
    const c = colorAt(p.x, p.y);
    statusPos.textContent = `x ${p.x}, y ${p.y}`;
    statusInfo.textContent = c[3] === 0 ? 'transparent' : `${rgbToHex(c)}${c[3] < 255 ? ` at ${Math.round((c[3] / 255) * 100)}%` : ''}`;
  }

  function pickAt(p) {
    const c = colorAt(p.x, p.y);
    if (c) setColor(c[3] === 0 ? [S.color[0], S.color[1], S.color[2], 0] : c);
  }

  // ---- pointer input
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.dataset.noLongpress = '';
  // Touch: one finger draws with the current tool; a second finger turns it into pinch zoom and pan and takes
  // back whatever the first finger had just drawn.
  const fingers = new Map(); // pointerId -> { sx, sy } in canvas pixels
  let strokeUndoLen = -1; // undo depth before the current one-finger stroke
  const fingerMid = () => {
    const [a, b] = [...fingers.values()];
    return { sx: (a.sx + b.sx) / 2, sy: (a.sy + b.sy) / 2, d: Math.max(10, Math.hypot(a.sx - b.sx, a.sy - b.sy)) };
  };
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    const p = toPixel(e);
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // synthetic pointers cannot be captured
    }
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, { sx: p.sx, sy: p.sy });
      if (fingers.size === 2) {
        if (strokeUndoLen >= 0 && S.undo.length > strokeUndoLen) {
          const before = S.undo[strokeUndoLen];
          S.undo.length = strokeUndoLen;
          restore(before);
        }
        strokeUndoLen = -1;
        const m = fingerMid();
        drag = { kind: 'pinch', d0: m.d, z0: S.z, ix: (m.sx - S.ox) / S.z, iy: (m.sy - S.oy) / S.z };
        draw();
        return;
      }
      if (fingers.size > 2 || (drag && drag.kind === 'pinch')) return;
      strokeUndoLen = S.undo.length;
    }
    if (e.button === 1 || S.space || (e.button === 0 && S.tool === 'hand')) {
      drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: S.ox, oy: S.oy };
      return;
    }
    if (e.button !== 0 && e.button !== 2) return;
    const tool = e.altKey ? 'picker' : S.tool;
    const erase = e.button === 2 || tool === 'eraser';
    const color = erase ? CLEAR : S.color;
    if (tool === 'picker') {
      pickAt(p);
      drag = { kind: 'picker', returnTool: e.altKey ? null : S.toolBeforePick };
      return;
    }
    if (SELECT_TOOLS.includes(tool)) {
      if (e.button !== 0) return;
      if (S.sel && selContains(S.sel, p.x, p.y)) {
        // drag inside the selection: move the pixels (Ctrl-drag moves a copy)
        const wasDirty = S.dirty;
        const entry = liftForMove({ copy: e.ctrlKey || e.metaKey });
        drag = { kind: 'move', start: p, x0: S.sel.x, y0: S.sel.y, entry, wasDirty };
        changed();
        return;
      }
      // outside it: put moved pixels down and start a new selection (a plain click just deselects)
      dropFloat();
      drag = tool === 'select' ? { kind: 'select-box', start: p, end: p } : { kind: 'select-lasso', points: [p] };
      updateStatus(p);
      draw();
      return;
    }
    dropFloat();
    const clip = selectionClip(S.sel);
    if (tool === 'hotspot') {
      pushUndo();
      S.hx = Math.max(0, Math.min(S.bm.w, p.x));
      S.hy = Math.max(0, Math.min(S.bm.h, p.y));
      drag = { kind: 'hotspot' };
      changed();
      return;
    }
    if (!erase) noteRecent();
    pushUndo();
    if (tool === 'fill') {
      // Shift-click swaps that color everywhere in the picture instead of just the touching area.
      if (fillAt(S.bm, p.x, p.y, color, { mirror: mirror(), everywhere: e.shiftKey, clip })) {
        changed();
        refreshPicturePalette();
      } else S.undo.pop();
      updateButtons();
      return;
    }
    if (tool === 'pencil' || tool === 'eraser') {
      const plot = makePlot(S.bm, color, mirror(), clip);
      if (e.shiftKey && S.lastPaint) drawLine(plot, S.lastPaint.x, S.lastPaint.y, p.x, p.y, S.size);
      else stamp(plot, p.x, p.y, S.size);
      drag = { kind: 'paint', last: p, plot };
      S.lastPaint = p;
      changed();
    } else if (SHAPES.includes(tool)) {
      drag = { kind: tool, start: p, end: p, base: S.bm.clone(), color, clip };
      shapePreview(p, e.shiftKey);
    }
  });

  function shapePreview(p, shift) {
    // Shift (or the "Perfect square / circle" box for touch) keeps shapes even and lines at 45-degree steps.
    const constrain = shift || (S.perfect && drag.kind !== 'line');
    const end = constrain ? constrainEnd(drag.start, p, drag.kind) : p;
    drag.end = end;
    S.bm.data.set(drag.base.data);
    const plot = makePlot(S.bm, drag.color, mirror(), drag.clip);
    const { x: x0, y: y0 } = drag.start;
    if (drag.kind === 'line') drawLine(plot, x0, y0, end.x, end.y, S.size);
    else if (drag.kind === 'rect') drawRect(plot, x0, y0, end.x, end.y, S.size, S.filled);
    else drawEllipse(plot, x0, y0, end.x, end.y, S.size, S.filled);
    changed();
    updateStatus(end);
  }

  canvas.addEventListener('pointermove', (e) => {
    const p = toPixel(e);
    if (e.pointerType === 'touch' && fingers.has(e.pointerId)) fingers.set(e.pointerId, { sx: p.sx, sy: p.sy });
    S.hover = e.pointerType === 'touch' ? null : p;
    canvas.classList.toggle('over-sel', SELECT_TOOLS.includes(S.tool) && (drag ? drag.kind === 'move' : selContains(S.sel, p.x, p.y)));
    if (drag && drag.kind === 'move') {
      const nx = drag.x0 + p.x - drag.start.x;
      const ny = drag.y0 + p.y - drag.start.y;
      if (S.sel && (nx !== S.sel.x || ny !== S.sel.y)) {
        S.sel = moveSelection(S.sel, nx - S.sel.x, ny - S.sel.y);
        changed();
      }
      updateStatus(p);
      return;
    }
    if (drag && drag.kind === 'select-box') {
      drag.end = p;
      updateStatus(p);
      draw();
      return;
    }
    if (drag && drag.kind === 'select-lasso') {
      const last = drag.points[drag.points.length - 1];
      if (p.x !== last.x || p.y !== last.y) drag.points.push(p);
      updateStatus(p);
      draw();
      return;
    }
    updateStatus(p);
    if (!drag) {
      draw();
      return;
    }
    if (drag.kind === 'pinch') {
      if (fingers.size < 2) return;
      const m = fingerMid();
      S.z = Math.max(1, Math.min(64, Math.round((drag.z0 * m.d) / drag.d0)));
      S.ox = Math.round(m.sx - drag.ix * S.z);
      S.oy = Math.round(m.sy - drag.iy * S.z);
      S.autoFit = false;
      draw();
    } else if (drag.kind === 'pan') {
      S.ox = Math.round(drag.ox + (e.clientX - drag.sx) * (canvas.width / (canvas.getBoundingClientRect().width || 1)));
      S.oy = Math.round(drag.oy + (e.clientY - drag.sy) * (canvas.height / (canvas.getBoundingClientRect().height || 1)));
      S.autoFit = false;
      draw();
    } else if (drag.kind === 'picker') {
      pickAt(p);
    } else if (drag.kind === 'hotspot') {
      S.hx = Math.max(0, Math.min(S.bm.w, p.x));
      S.hy = Math.max(0, Math.min(S.bm.h, p.y));
      changed();
    } else if (drag.kind === 'paint') {
      if (p.x !== drag.last.x || p.y !== drag.last.y) {
        drawLine(drag.plot, drag.last.x, drag.last.y, p.x, p.y, S.size);
        drag.last = p;
        S.lastPaint = p;
        changed();
      }
    } else if (SHAPES.includes(drag.kind)) {
      shapePreview(p, e.shiftKey);
    }
  });

  const endDrag = (e) => {
    if (e && e.pointerType === 'touch') {
      fingers.delete(e.pointerId);
      // Lifting one finger of a pinch keeps the pinch "drag" so the other finger cannot start drawing.
      if (drag && drag.kind === 'pinch' && fingers.size) return;
      if (!fingers.size) strokeUndoLen = -1;
    }
    if (drag && drag.kind === 'select-box') {
      const { start, end } = drag;
      drag = null;
      S.sel = start.x === end.x && start.y === end.y ? null : rectSelection(S.bm.w, S.bm.h, start.x, start.y, end.x, end.y);
    } else if (drag && drag.kind === 'select-lasso') {
      const pts = drag.points;
      drag = null;
      S.sel = pts.length < 2 ? null : lassoSelection(S.bm.w, S.bm.h, pts);
    } else if (drag && drag.kind === 'move') {
      const d = drag;
      drag = null;
      if (S.sel && S.sel.x === d.x0 && S.sel.y === d.y0 && S.undo[S.undo.length - 1] === d.entry) {
        // a click inside without moving changes nothing
        S.undo.pop();
        restore({ ...d.entry, bm: d.entry.bm.clone() });
        S.dirty = d.wasDirty;
      }
    }
    if (drag && drag.kind === 'picker' && drag.returnTool) setTool(drag.returnTool);
    if (drag && (drag.kind === 'paint' || SHAPES.includes(drag.kind))) refreshPicturePalette();
    if (drag && SHAPES.includes(drag.kind) && drag.end) S.lastPaint = drag.end;
    drag = null;
    draw();
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => {
    S.hover = null;
    updateStatus(null);
    if (!drag) draw();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = toPixel(e);
    zoomAt(nextZoom(e.deltaY < 0 ? 1 : -1), p.sx, p.sy);
  }, { passive: false });

  let viewTop = null;
  const ro = new ResizeObserver(() => {
    const w = Math.max(1, Math.floor(view.clientWidth));
    const hh = Math.max(1, Math.floor(view.clientHeight));
    const top = view.getBoundingClientRect().top;
    const changed = canvas.width !== w || canvas.height !== hh;
    if (changed) {
      canvas.width = w;
      canvas.height = hh;
    }
    if (!S.fitted) {
      S.fitted = true;
      fit();
    } else if (changed && S.autoFit) fit();
    else {
      // zoomed or panned by hand: keep the picture where it is on screen when the strip above it comes or goes
      if (viewTop !== null && top !== viewTop) S.oy -= Math.round((top - viewTop) * (canvas.height / (view.getBoundingClientRect().height || 1)));
      draw();
    }
    viewTop = top;
  });

  // ---- keyboard (only while this dialog is the top one)
  let api = null;
  const isTop = () => {
    const backs = document.querySelectorAll('.dlg-backdrop');
    return api && !api.closed && backs.length && backs[backs.length - 1].contains(api.el);
  };
  const onKey = (e) => {
    if (!isTop()) return;
    if (e.code === 'Space' && !isTypingTarget(e.target) && e.target.tagName !== 'BUTTON') {
      S.space = true;
      canvas.classList.add('panning');
      e.preventDefault();
      return;
    }
    if (isTypingTarget(e.target)) return;
    const k = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    if (selectionKey(e, k, mod)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (mod && k === 'z' && !e.shiftKey) undo();
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) redo();
    else if (mod && (e.key === "'" || e.code === 'Quote')) setGrid(!S.grid);
    else if (mod) return;
    else if (k === '+' || k === '=') zoomBy(1);
    else if (k === '-' || k === '_') zoomBy(-1);
    else if (k === '0') fit();
    else if (k === '[') setSize(S.size - 1);
    else if (k === ']') setSize(S.size + 1);
    else if (!e.altKey && TOOLS.some((t) => t.key === k && (!t.needsHotspot || hasHot))) setTool(TOOLS.find((t) => t.key === k).id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Selection keys. Returns true when the key was used.
  const ARROWS = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
  function selectionKey(e, k, mod) {
    if (drag && drag.kind !== 'pan') return false;
    if (mod && !e.altKey && !e.shiftKey) {
      if (k === 'a') selectAllSel();
      else if (k === 'd') deselect();
      else if (k === 'c' && S.sel) copySel();
      else if (k === 'x' && S.sel) cutSel();
      else if (k === 'v' && clipboard) pasteSel();
      else return false;
      return true;
    }
    if (mod || e.altKey) return false;
    if (e.key === 'Enter') return dropFloat();
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel) {
      deleteSel();
      return true;
    }
    if (ARROWS[k] && S.sel) {
      const n = e.shiftKey ? 10 : 1;
      nudge(ARROWS[k][0] * n, ARROWS[k][1] * n);
      return true;
    }
    return false;
  }

  const onKeyUp = (e) => {
    if (e.code === 'Space') {
      S.space = false;
      canvas.classList.remove('panning');
    }
  };

  let asking = false;
  async function confirmDiscard() {
    if (!S.dirty) return true;
    if (asking) return false;
    asking = true;
    try {
      return await confirmDialog('Throw away the changes to this picture?', { title: 'Discard changes', okLabel: 'Discard', danger: true });
    } finally {
      asking = false;
    }
  }

  return new Promise((resolve) => {
    api = openDialog({
      title,
      width: 960,
      height: 660,
      resizable: true,
      className: 'pxe-dlg',
      closeOnBackdrop: false,
      content: root,
      // Escape with unsaved changes asks first instead of silently throwing the drawing away.
      ignoreEscape: () => {
        if (escapeSelection()) return true;
        if (!S.dirty) return false;
        confirmDiscard().then((ok) => ok && api.close(null));
        return true;
      },
      buttons: [
        { label: 'Cancel', onClick: async () => ((await confirmDiscard()) ? null : false) },
        {
          label: 'Save picture',
          primary: true,
          id: 'save',
          onClick: () => ({ data: bitmapToDataUrl(flatten(S.bm, S.sel)), w: S.bm.w, h: S.bm.h, ...(hasHot ? { hx: S.hx, hy: S.hy } : {}) }),
        },
      ],
      onClose: (v) => {
        ro.disconnect();
        clearTimeout(pictureTimer);
        clearInterval(antTimer);
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('keyup', onKeyUp, true);
        resolve(v && v.data ? v : null);
      },
    });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKeyUp, true);
    // the marching ants crawl only while there is a selection on screen
    antTimer = setInterval(() => {
      if (!S.sel && !(drag && drag.kind && drag.kind.startsWith('select'))) return;
      antPhase = (antPhase + 1) % 8;
      draw();
    }, 150);
    ro.observe(view);
    setTool('pencil');
    setSize(1);
    renderPalette();
    setColor([0, 0, 0, 255]);
    mirrorXBox.checked = false;
    mirrorYBox.checked = false;
    sizeInfo.textContent = `Picture size: ${S.bm.w} x ${S.bm.h} pixels`;
    updateButtons();
    updateStatus(null);
    S.dirty = false;
  });
}

/**
 * Open the pixel editor on an existing picture (imageId) or a blank w x h one.
 * Resolves to { data, w, h, hx?, hy? } (hx/hy when a hotspot was given) or null when cancelled.
 */
export async function openPixelEditor({ imageId = null, w = 32, h: hh = 32, title = null, hotspot = null } = {}) {
  let bm;
  let name = 'Picture';
  if (imageId) {
    const meta = app.project && app.project.assets.images[imageId];
    if (!meta) {
      app.status('That picture is not in the project any more', 'error');
      return null;
    }
    name = meta.name;
    const img = app.images.get(imageId) || (await loadImageEl(meta.data));
    bm = img ? imageToBitmap(img, meta.w, meta.h) : new Bitmap(meta.w, meta.h);
  } else {
    bm = new Bitmap(clampSize(w), clampSize(hh));
  }
  return runEditor(bm, { title: title || (imageId ? `Edit picture: ${name}` : 'New picture'), hotspot });
}

// ---------------------------------------------------------------- services
async function importImages({ multiple = true } = {}) {
  if (!app.project) return [];
  const files = await pickFiles({ accept: IMAGE_ACCEPT, multiple });
  return importImageFiles(files);
}

async function editImage(imageId, { title = null, hotspot = null } = {}) {
  const meta = app.project && app.project.assets.images[imageId];
  if (!meta) {
    app.status('That picture is not in the project any more', 'error');
    return null;
  }
  const r = await openPixelEditor({ imageId, title, hotspot });
  if (!r) return null;
  const id = app.addImage(meta.name, r.w, r.h, r.data);
  return { id, ...(r.hx !== undefined ? { hx: r.hx, hy: r.hy } : {}) };
}

async function newImage({ w = 32, h: hh = 32, name = 'Picture', title = null, hotspot = null } = {}) {
  if (!app.project) return null;
  const r = await openPixelEditor({ w, h: hh, title: title || 'New picture', hotspot });
  if (!r) return null;
  const id = app.addImage(name, r.w, r.h, r.data);
  return id;
}

app.provide('importImages', importImages);
app.provide('editImage', editImage);
app.provide('newImage', newImage);
app.provide('openPixelEditor', openPixelEditor);

export { importImages, editImage, newImage };
