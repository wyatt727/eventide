// Pixel editor: a small paint program for animation frames and pictures.
// Pictures are immutable project assets, so saving always produces a new picture (see the services at the
// bottom: importImages, editImage, newImage).
import '../styles/media.css';
import { h, loadImageEl, isTypingTarget, pickFiles, readFileAs } from '../dom.js';
import { icon } from '../icons.js';
import { app } from '../app.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';

export const MAX_SIZE = 1024;
export const IMAGE_ACCEPT = 'image/png,image/gif,image/jpeg,image/webp,image/bmp,image/svg+xml,.png,.gif,.jpg,.jpeg,.webp,.bmp,.svg';

// An original 16-color palette (dark to light, then warm and cool accents).
const PALETTE = [
  '#000000', '#1c1f2b', '#3d4257', '#727a93', '#b7bfd1', '#ffffff', '#5b2a1e', '#a8492f',
  '#e3793c', '#f4c95d', '#fff1b8', '#3f7d3a', '#86c25a', '#2b5f8f', '#56a8e0', '#9a5fc4',
];

const CLEAR = [0, 0, 0, 0];

// ---------------------------------------------------------------- bitmaps
export class Bitmap {
  constructor(w, h, data = null) {
    this.w = w;
    this.h = h;
    this.data = data || new Uint8ClampedArray(w * h * 4);
  }

  clone() {
    return new Bitmap(this.w, this.h, new Uint8ClampedArray(this.data));
  }

  inside(x, y) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }

  get(x, y) {
    if (!this.inside(x, y)) return null;
    const i = (y * this.w + x) * 4;
    const d = this.data;
    return [d[i], d[i + 1], d[i + 2], d[i + 3]];
  }

  set(x, y, c) {
    if (!this.inside(x, y)) return;
    const i = (y * this.w + x) * 4;
    const d = this.data;
    d[i] = c[0];
    d[i + 1] = c[1];
    d[i + 2] = c[2];
    d[i + 3] = c[3];
  }
}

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

/** Copy a rectangle out of a bitmap (parts outside stay transparent). */
export function cropBitmap(bm, x, y, w, h) {
  const out = new Bitmap(w, h);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const c = bm.get(x + xx, y + yy);
      if (c) out.set(xx, yy, c);
    }
  }
  return out;
}

export function isBlankBitmap(bm) {
  const d = bm.data;
  for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
  return true;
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

// ---------------------------------------------------------------- color helpers
const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgbToHex = (c) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const sameColor = (a, b) => (a[3] === 0 && b[3] === 0) || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);
const clampSize = (v) => Math.max(1, Math.min(MAX_SIZE, Math.round(Number(v) || 1)));
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

// ---------------------------------------------------------------- drawing operations
function stamp(bm, x, y, size, c) {
  const o = Math.floor((size - 1) / 2);
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) bm.set(x - o + dx, y - o + dy, c);
}

function drawLine(bm, x0, y0, x1, y1, size, c) {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    stamp(bm, x, y, size, c);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

function drawRect(bm, x0, y0, x1, y1, size, c, filled) {
  const l = Math.min(x0, x1);
  const r = Math.max(x0, x1);
  const t = Math.min(y0, y1);
  const b = Math.max(y0, y1);
  if (filled) {
    for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) bm.set(x, y, c);
    return;
  }
  drawLine(bm, l, t, r, t, size, c);
  drawLine(bm, l, b, r, b, size, c);
  drawLine(bm, l, t, l, b, size, c);
  drawLine(bm, r, t, r, b, size, c);
}

/** Contiguous fill (4-way) of every pixel matching the clicked color exactly. */
function floodFill(bm, x, y, c) {
  const target = bm.get(x, y);
  if (!target || sameColor(target, c)) return false;
  const seen = new Uint8Array(bm.w * bm.h);
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop();
    const px = stack.pop();
    if (!bm.inside(px, py)) continue;
    const k = py * bm.w + px;
    if (seen[k]) continue;
    seen[k] = 1;
    if (!sameColor(bm.get(px, py), target)) continue;
    bm.set(px, py, c);
    stack.push(px + 1, py, px - 1, py, px, py + 1, px, py - 1);
  }
  return true;
}

function flipBitmap(bm, horizontal) {
  const out = new Bitmap(bm.w, bm.h);
  for (let y = 0; y < bm.h; y++) {
    for (let x = 0; x < bm.w; x++) {
      out.set(horizontal ? bm.w - 1 - x : x, horizontal ? y : bm.h - 1 - y, bm.get(x, y));
    }
  }
  return out;
}

function rotateBitmap(bm) {
  // 90 degrees clockwise: width and height swap.
  const out = new Bitmap(bm.h, bm.w);
  for (let y = 0; y < bm.h; y++) for (let x = 0; x < bm.w; x++) out.set(bm.h - 1 - y, x, bm.get(x, y));
  return out;
}

function askCanvasSize(w, hh) {
  const wi = h('input', { class: 'input num', type: 'number', min: 1, max: MAX_SIZE, value: w });
  const hi = h('input', { class: 'input num', type: 'number', min: 1, max: MAX_SIZE, value: hh });
  const anchor = h('select', { class: 'input' }, h('option', { value: 'tl' }, 'Keep the picture at the top-left'), h('option', { value: 'center' }, 'Keep the picture centered'), h('option', { value: 'bc' }, 'Keep the picture at the bottom center'));
  return openDialog({
    title: 'Canvas size',
    width: 360,
    content: h('div', { class: 'form' },
      h('div', { class: 'row' }, h('label', { class: 'field-label' }, 'Width'), wi, h('label', { class: 'field-label' }, 'Height'), hi),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, 'Existing pixels'), anchor),
      h('div', { class: 'hint' }, `Pixels outside the new size are cut off. Up to ${MAX_SIZE} x ${MAX_SIZE}.`)),
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'Resize', primary: true, onClick: () => ({ w: clampSize(wi.value), h: clampSize(hi.value), anchor: anchor.value }) },
    ],
  }).result.then((v) => v || null);
}

// ---------------------------------------------------------------- the editor window
const TOOLS = [
  { id: 'pencil', icon: 'pencil', label: 'Pencil', key: 'b' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser', key: 'e' },
  { id: 'line', icon: 'line', label: 'Line', key: 'l' },
  { id: 'rect', icon: 'rect', label: 'Rectangle', key: 'r' },
  { id: 'fill', icon: 'bucket', label: 'Fill', key: 'g' },
  { id: 'picker', icon: 'picker', label: 'Pick a color', key: 'i' },
  { id: 'hotspot', icon: 'target', label: 'Hotspot', key: 'h', needsHotspot: true },
];

function runEditor(bitmap, { title, hotspot }) {
  const hasHot = !!hotspot;
  const S = {
    bm: bitmap,
    tool: 'pencil',
    toolBeforePick: 'pencil',
    size: 1,
    color: [0, 0, 0, 255],
    filled: false,
    grid: true,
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
  };
  let drag = null;

  // ---- elements
  const canvas = h('canvas', { class: 'pxe-canvas', tabIndex: 0, 'aria-label': 'Picture canvas' });
  canvas.setAttribute('autofocus', '');
  const ctx = canvas.getContext('2d');
  const src = document.createElement('canvas');
  const stage = h('div', { class: 'pxe-stage' }, canvas);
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
    const b = h('button', { class: 'icon-btn pxe-tool', title: `${t.label} (${t.key.toUpperCase()})`, 'aria-label': t.label, dataset: { tool: t.id }, onclick: () => setTool(t.id) }, icon(t.icon, 18));
    toolButtons.set(t.id, b);
    toolBar.appendChild(b);
  }
  toolBar.appendChild(h('div', { class: 'pxe-sep' }));
  const sizeButtons = [1, 2, 3, 4].map((n) => h('button', { class: 'icon-btn pxe-size', title: `Brush size ${n} ([ and ] change it)`, dataset: { size: n }, onclick: () => setSize(n) }, h('span', { class: 'pxe-dot', style: { width: `${2 + n * 2}px`, height: `${2 + n * 2}px` } })));
  sizeButtons.forEach((b) => toolBar.appendChild(b));
  toolBar.appendChild(h('div', { class: 'pxe-sep' }));
  const undoBtn = h('button', { class: 'icon-btn', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => undo() }, icon('undo', 18));
  const redoBtn = h('button', { class: 'icon-btn', title: 'Redo (Ctrl+Y)', 'aria-label': 'Redo', onclick: () => redo() }, icon('redo', 18));
  toolBar.append(
    undoBtn, redoBtn, h('div', { class: 'pxe-sep' }),
    h('button', { class: 'icon-btn', title: 'Flip left-right', 'aria-label': 'Flip horizontally', onclick: () => transform((bm) => flipBitmap(bm, true), (x, y, bm) => [bm.w - x, y]) }, icon('flipH', 18)),
    h('button', { class: 'icon-btn', title: 'Flip upside down', 'aria-label': 'Flip vertically', onclick: () => transform((bm) => flipBitmap(bm, false), (x, y, bm) => [x, bm.h - y]) }, icon('flipV', 18)),
    h('button', { class: 'icon-btn', title: 'Rotate 90 degrees clockwise', 'aria-label': 'Rotate', onclick: () => transform(rotateBitmap, (x, y, bm) => [bm.h - y, x]) }, icon('rotate', 18)),
    h('button', { class: 'icon-btn', title: 'Canvas size...', 'aria-label': 'Canvas size', onclick: () => resizeCanvas() }, icon('frame', 18)),
    h('button', { class: 'icon-btn', title: 'Clear the picture', 'aria-label': 'Clear', onclick: () => { pushUndo(); S.bm.data.fill(0); changed(); } }, icon('trash', 18)),
  );

  // color side panel
  const colorInput = h('input', { type: 'color', class: 'pxe-color', value: '#000000', title: 'Drawing color' });
  const alphaInput = h('input', { type: 'range', min: 0, max: 255, value: 255, class: 'pxe-alpha', title: 'Opacity' });
  const alphaNum = h('span', { class: 'muted small pxe-alpha-num' }, '100%');
  const hexInput = h('input', { class: 'input mono pxe-hex', type: 'text', value: '#000000', spellcheck: 'false', 'aria-label': 'Color code' });
  const swatch = h('div', { class: 'pxe-current checker' }, h('div', { class: 'pxe-current-fill' }));
  const palette = h('div', { class: 'pxe-palette' }, PALETTE.map((hex) => h('button', {
    class: 'pxe-swatch', title: hex, style: { background: hex }, onclick: () => setColor([...hexToRgb(hex), 255]),
  })));
  const recentEl = h('div', { class: 'pxe-palette pxe-recent' });
  const filledBox = h('input', { type: 'checkbox', onchange: (e) => { S.filled = e.target.checked; } });
  const gridBox = h('input', { type: 'checkbox', checked: true, onchange: (e) => { S.grid = e.target.checked; draw(); } });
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
      palette,
      h('div', { class: 'pxe-label' }, 'Recent'),
      recentEl,
      h('div', { class: 'hint' }, 'Right-click draws with transparency. Alt-click picks a color.')),
    h('div', { class: 'pxe-block' },
      h('label', { class: 'field field-bool' }, filledBox, h('span', null, 'Filled rectangles')),
      h('label', { class: 'field field-bool' }, gridBox, h('span', null, 'Pixel grid'))),
    h('div', { class: 'pxe-block' },
      h('div', { class: 'pxe-label' }, 'Zoom'),
      h('div', { class: 'row' },
        h('button', { class: 'icon-btn', title: 'Zoom out (-)', 'aria-label': 'Zoom out', onclick: () => zoomBy(-1) }, icon('zoomOut', 16)),
        zoomLabel,
        h('button', { class: 'icon-btn', title: 'Zoom in (+)', 'aria-label': 'Zoom in', onclick: () => zoomBy(1) }, icon('zoomIn', 16)),
        h('button', { class: 'btn small', title: 'Fit the picture (0)', onclick: () => fit() }, 'Fit')),
      h('div', { class: 'hint' }, 'Mouse wheel zooms. Drag with the middle button or hold Space to move around.')),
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
    S.tool = id;
    for (const [tid, b] of toolButtons) b.classList.toggle('on', tid === id);
    canvas.dataset.tool = id;
    draw();
  }

  function setSize(n) {
    S.size = Math.max(1, Math.min(4, n));
    sizeButtons.forEach((b) => b.classList.toggle('on', Number(b.dataset.size) === S.size));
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

  colorInput.addEventListener('input', () => {
    hexInput.value = colorInput.value;
    setColor([...hexToRgb(colorInput.value), Number(alphaInput.value)], { fromInputs: true });
  });
  hexInput.addEventListener('change', () => {
    const v = hexInput.value.trim().startsWith('#') ? hexInput.value.trim() : `#${hexInput.value.trim()}`;
    if (!/^#[0-9a-f]{6}$/i.test(v)) {
      hexInput.value = rgbToHex(S.color);
      return;
    }
    colorInput.value = v.toLowerCase();
    setColor([...hexToRgb(v), Number(alphaInput.value)], { fromInputs: true });
  });
  alphaInput.addEventListener('input', () => setColor([S.color[0], S.color[1], S.color[2], Number(alphaInput.value)], { fromInputs: true }));

  function snapshot() {
    return { bm: S.bm.clone(), hx: S.hx, hy: S.hy };
  }

  function pushUndo() {
    S.undo.push(snapshot());
    if (S.undo.length > 80) S.undo.shift();
    S.redo = [];
    updateButtons();
  }

  function restore(entry) {
    S.bm = entry.bm;
    S.hx = entry.hx;
    S.hy = entry.hy;
    changed();
  }

  function undo() {
    if (!S.undo.length) return;
    S.redo.push(snapshot());
    restore(S.undo.pop());
  }

  function redo() {
    if (!S.redo.length) return;
    S.undo.push(snapshot());
    restore(S.redo.pop());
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
    pushUndo();
    const old = S.bm;
    S.bm = fnBitmap(old);
    if (hasHot) [S.hx, S.hy] = fnPoint(S.hx, S.hy, old);
    changed();
    fit();
  }

  async function resizeCanvas() {
    const r = await askCanvasSize(S.bm.w, S.bm.h);
    if (!r || (r.w === S.bm.w && r.h === S.bm.h)) return;
    pushUndo();
    let dx = 0;
    let dy = 0;
    if (r.anchor === 'center') {
      dx = Math.floor((r.w - S.bm.w) / 2);
      dy = Math.floor((r.h - S.bm.h) / 2);
    } else if (r.anchor === 'bc') {
      dx = Math.floor((r.w - S.bm.w) / 2);
      dy = r.h - S.bm.h;
    }
    S.bm = cropBitmap(S.bm, -dx, -dy, r.w, r.h);
    S.hx += dx;
    S.hy += dy;
    changed();
    fit();
  }

  // ---- view
  function fit() {
    const cw = canvas.width;
    const ch = canvas.height;
    if (!cw || !ch) return;
    S.z = Math.max(1, Math.min(48, Math.floor(Math.min((cw - 32) / S.bm.w, (ch - 32) / S.bm.h)) || 1));
    S.ox = Math.round((cw - S.bm.w * S.z) / 2);
    S.oy = Math.round((ch - S.bm.h * S.z) / 2);
    draw();
  }

  function zoomAt(nz, sx, sy) {
    nz = Math.max(1, Math.min(64, Math.round(nz)));
    if (nz === S.z) return;
    S.ox = Math.round(sx - ((sx - S.ox) * nz) / S.z);
    S.oy = Math.round(sy - ((sy - S.oy) * nz) / S.z);
    S.z = nz;
    draw();
  }

  function zoomBy(dir) {
    const steps = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
    let i = steps.findIndex((s) => s >= S.z);
    if (i < 0) i = steps.length - 1;
    const next = dir > 0 ? steps[Math.min(steps.length - 1, steps[i] > S.z ? i : i + 1)] : steps[Math.max(0, i - 1)];
    zoomAt(next, canvas.width / 2, canvas.height / 2);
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
    const p = S.hover;
    if (p && bm.inside(p.x, p.y) && ['pencil', 'eraser', 'line', 'rect'].includes(S.tool) && !drag) {
      const o = Math.floor((S.size - 1) / 2);
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(ox + (p.x - o) * z + 0.5, oy + (p.y - o) * z + 0.5, S.size * z - 1, S.size * z - 1);
      ctx.strokeStyle = '#000000';
      ctx.strokeRect(ox + (p.x - o) * z + 1.5, oy + (p.y - o) * z + 1.5, Math.max(0, S.size * z - 3), Math.max(0, S.size * z - 3));
    }
    zoomLabel.textContent = `${z * 100}%`;
  }

  function updateStatus(p) {
    if (!p || !S.bm.inside(p.x, p.y)) {
      statusPos.textContent = `${S.bm.w} x ${S.bm.h}`;
      statusInfo.textContent = '';
      return;
    }
    const c = S.bm.get(p.x, p.y);
    statusPos.textContent = `x ${p.x}, y ${p.y}`;
    statusInfo.textContent = c[3] === 0 ? 'transparent' : `${rgbToHex(c)}${c[3] < 255 ? ` at ${Math.round((c[3] / 255) * 100)}%` : ''}`;
  }

  function pickAt(p) {
    const c = S.bm.get(p.x, p.y);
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
      if (floodFill(S.bm, p.x, p.y, color)) changed();
      else S.undo.pop();
      updateButtons();
      return;
    }
    if (tool === 'pencil' || tool === 'eraser') {
      stamp(S.bm, p.x, p.y, S.size, color);
      drag = { kind: 'paint', last: p, color };
      changed();
    } else if (tool === 'line' || tool === 'rect') {
      drag = { kind: tool, start: p, base: S.bm.clone(), color };
      shapePreview(p);
    }
  });

  function shapePreview(p) {
    S.bm.data.set(drag.base.data);
    if (drag.kind === 'line') drawLine(S.bm, drag.start.x, drag.start.y, p.x, p.y, S.size, drag.color);
    else drawRect(S.bm, drag.start.x, drag.start.y, p.x, p.y, S.size, drag.color, S.filled);
    changed();
  }

  canvas.addEventListener('pointermove', (e) => {
    const p = toPixel(e);
    if (e.pointerType === 'touch' && fingers.has(e.pointerId)) fingers.set(e.pointerId, { sx: p.sx, sy: p.sy });
    S.hover = e.pointerType === 'touch' ? null : p;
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
      draw();
    } else if (drag.kind === 'pan') {
      S.ox = Math.round(drag.ox + (e.clientX - drag.sx) * (canvas.width / (canvas.getBoundingClientRect().width || 1)));
      S.oy = Math.round(drag.oy + (e.clientY - drag.sy) * (canvas.height / (canvas.getBoundingClientRect().height || 1)));
      draw();
    } else if (drag.kind === 'picker') {
      pickAt(p);
    } else if (drag.kind === 'hotspot') {
      S.hx = Math.max(0, Math.min(S.bm.w, p.x));
      S.hy = Math.max(0, Math.min(S.bm.h, p.y));
      changed();
    } else if (drag.kind === 'paint') {
      if (p.x !== drag.last.x || p.y !== drag.last.y) {
        drawLine(S.bm, drag.last.x, drag.last.y, p.x, p.y, S.size, drag.color);
        drag.last = p;
        changed();
      }
    } else if (drag.kind === 'line' || drag.kind === 'rect') {
      shapePreview(p);
    }
  });

  const endDrag = (e) => {
    if (e && e.pointerType === 'touch') {
      fingers.delete(e.pointerId);
      // Lifting one finger of a pinch keeps the pinch "drag" so the other finger cannot start drawing.
      if (drag && drag.kind === 'pinch' && fingers.size) return;
      if (!fingers.size) strokeUndoLen = -1;
    }
    if (drag && drag.kind === 'picker' && drag.returnTool) setTool(drag.returnTool);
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
    const steps = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
    let i = steps.findIndex((s) => s >= S.z);
    if (i < 0) i = steps.length - 1;
    const next = e.deltaY < 0 ? steps[Math.min(steps.length - 1, steps[i] > S.z ? i : i + 1)] : steps[Math.max(0, i - 1)];
    zoomAt(next, p.sx, p.sy);
  }, { passive: false });

  const ro = new ResizeObserver(() => {
    const w = Math.max(1, Math.floor(stage.clientWidth));
    const hh = Math.max(1, Math.floor(stage.clientHeight));
    if (canvas.width !== w || canvas.height !== hh) {
      canvas.width = w;
      canvas.height = hh;
    }
    if (!S.fitted) {
      S.fitted = true;
      fit();
    } else draw();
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
    if (mod && k === 'z' && !e.shiftKey) undo();
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) redo();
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
      width: 940,
      height: 640,
      resizable: true,
      className: 'pxe-dlg',
      closeOnBackdrop: false,
      content: root,
      // Escape with unsaved changes asks first instead of silently throwing the drawing away.
      ignoreEscape: () => {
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
          onClick: () => ({ data: bitmapToDataUrl(S.bm), w: S.bm.w, h: S.bm.h, ...(hasHot ? { hx: S.hx, hy: S.hy } : {}) }),
        },
      ],
      onClose: (v) => {
        ro.disconnect();
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('keyup', onKeyUp, true);
        resolve(v && v.data ? v : null);
      },
    });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKeyUp, true);
    ro.observe(stage);
    setTool('pencil');
    setSize(1);
    setColor([0, 0, 0, 255]);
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
