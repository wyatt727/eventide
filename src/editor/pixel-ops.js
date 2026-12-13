// Pixel editor drawing operations, canvas sizing and palettes. No DOM access, so the Node tests import it directly
// (dialogs/pixel-editor.js is the window that uses it).

export const MAX_SIZE = 1024;
export const CLEAR = [0, 0, 0, 0];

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

export function flipBitmap(bm, horizontal) {
  const out = new Bitmap(bm.w, bm.h);
  for (let y = 0; y < bm.h; y++) {
    for (let x = 0; x < bm.w; x++) {
      out.set(horizontal ? bm.w - 1 - x : x, horizontal ? y : bm.h - 1 - y, bm.get(x, y));
    }
  }
  return out;
}

export function rotateBitmap(bm) {
  // 90 degrees clockwise: width and height swap.
  const out = new Bitmap(bm.h, bm.w);
  for (let y = 0; y < bm.h; y++) for (let x = 0; x < bm.w; x++) out.set(bm.h - 1 - y, x, bm.get(x, y));
  return out;
}

// ---------------------------------------------------------------- colors
export const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
export const rgbToHex = (c) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
export const sameColor = (a, b) => (a[3] === 0 && b[3] === 0) || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);
export const clampSize = (v) => Math.max(1, Math.min(MAX_SIZE, Math.round(Number(v) || 1)));

/** '#ABC', 'abc', '#aabbcc' -> '#aabbcc'; anything else -> null. */
export function normalizeHex(v) {
  let s = String(v ?? '').trim().toLowerCase();
  if (s.startsWith('#')) s = s.slice(1);
  if (/^[0-9a-f]{3}$/.test(s)) s = s.split('').map((ch) => ch + ch).join('');
  return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : null;
}

// ---------------------------------------------------------------- drawing
// Every shape draws through a "plot" function, so mirror drawing works the same for all tools.

/**
 * A function that paints one pixel, plus its mirror images when mirror.x (left-right) or mirror.y (up-down) is on.
 * clip(x, y) (optional, from a selection) says where painting is allowed.
 */
export function makePlot(bm, c, mirror = null, clip = null) {
  const mx = !!(mirror && mirror.x);
  const my = !!(mirror && mirror.y);
  const set = clip ? (x, y) => { if (clip(x, y)) bm.set(x, y, c); } : (x, y) => bm.set(x, y, c);
  return (x, y) => {
    set(x, y);
    if (mx) set(bm.w - 1 - x, y);
    if (my) set(x, bm.h - 1 - y);
    if (mx && my) set(bm.w - 1 - x, bm.h - 1 - y);
  };
}

/** A size x size square brush centered on (x, y) (even sizes lean up and left). */
export function stamp(plot, x, y, size = 1) {
  const o = Math.floor((size - 1) / 2);
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) plot(x - o + dx, y - o + dy);
}

/** Bresenham line, stamping the brush at every step. */
export function drawLine(plot, x0, y0, x1, y1, size = 1) {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    stamp(plot, x, y, size);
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

export function drawRect(plot, x0, y0, x1, y1, size = 1, filled = false) {
  const l = Math.min(x0, x1);
  const r = Math.max(x0, x1);
  const t = Math.min(y0, y1);
  const b = Math.max(y0, y1);
  if (filled) {
    for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) plot(x, y);
    return;
  }
  drawLine(plot, l, t, r, t, size);
  drawLine(plot, l, b, r, b, size);
  drawLine(plot, l, t, l, b, size);
  drawLine(plot, r, t, r, b, size);
}

/**
 * Outline pixels of the ellipse that fits the box from (x0, y0) to (x1, y1), corners included.
 * Works for any box, even or odd sized, down to a single pixel (A. Zingl's rectangle ellipse algorithm).
 */
export function ellipsePoints(x0, y0, x1, y1) {
  const pts = [];
  const put = (x, y) => pts.push([x, y]);
  let a = Math.abs(x1 - x0);
  const b = Math.abs(y1 - y0);
  let b1 = b & 1;
  let dx = 4 * (1 - a) * b * b;
  let dy = 4 * (b1 + 1) * a * a;
  let err = dx + dy + b1 * a * a;
  if (x0 > x1) {
    x0 = x1;
    x1 += a;
  }
  if (y0 > y1) y0 = y1;
  y0 += Math.floor((b + 1) / 2);
  y1 = y0 - b1;
  a = 8 * a * a;
  b1 = 8 * b * b;
  do {
    put(x1, y0);
    put(x0, y0);
    put(x0, y1);
    put(x1, y1);
    const e2 = 2 * err;
    if (e2 <= dy) {
      y0++;
      y1--;
      dy += a;
      err += dy;
    }
    if (e2 >= dx || 2 * err > dy) {
      x0++;
      x1--;
      dx += b1;
      err += dx;
    }
  } while (x0 <= x1);
  // very flat ellipses stop early: finish the tips
  while (y0 - y1 <= b) {
    put(x0 - 1, y0);
    put(x1 + 1, y0++);
    put(x0 - 1, y1);
    put(x1 + 1, y1--);
  }
  return pts;
}

/** Ellipse (or circle) inside the box; filled draws the inside too. Outlines use the brush size. */
export function drawEllipse(plot, x0, y0, x1, y1, size = 1, filled = false) {
  const pts = ellipsePoints(x0, y0, x1, y1);
  if (!filled) {
    const seen = new Set();
    for (const [x, y] of pts) {
      const k = `${x},${y}`;
      if (seen.has(k)) continue;
      seen.add(k);
      stamp(plot, x, y, size);
    }
    return;
  }
  // the outline is convex, so each row is one span from its leftmost to its rightmost pixel
  const rows = new Map();
  for (const [x, y] of pts) {
    const r = rows.get(y);
    if (!r) rows.set(y, [x, x]);
    else {
      if (x < r[0]) r[0] = x;
      if (x > r[1]) r[1] = x;
    }
  }
  for (const [y, [l, r]] of rows) for (let x = l; x <= r; x++) plot(x, y);
}

/**
 * Shift-constrained end point for a shape dragged from start: lines snap to flat, upright or 45 degrees;
 * rectangles and ellipses become squares and circles.
 */
export function constrainEnd(start, end, kind) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (kind === 'line') {
    const TAN_22_5 = 0.41421356;
    if (ady <= adx * TAN_22_5) return { x: end.x, y: start.y };
    if (adx <= ady * TAN_22_5) return { x: start.x, y: end.y };
  }
  const d = Math.max(adx, ady);
  return { x: start.x + (dx < 0 ? -d : d), y: start.y + (dy < 0 ? -d : d) };
}

/**
 * Contiguous fill (4-way) of every pixel matching the clicked color exactly. Returns true when anything changed.
 * clip(x, y) (optional, from a selection) keeps the fill inside the selected pixels.
 */
export function floodFill(bm, x, y, c, clip = null) {
  const target = bm.get(x, y);
  if (!target || sameColor(target, c) || (clip && !clip(x, y))) return false;
  const seen = new Uint8Array(bm.w * bm.h);
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop();
    const px = stack.pop();
    if (!bm.inside(px, py)) continue;
    const k = py * bm.w + px;
    if (seen[k]) continue;
    seen[k] = 1;
    if (clip && !clip(px, py)) continue;
    if (!sameColor(bm.get(px, py), target)) continue;
    bm.set(px, py, c);
    stack.push(px + 1, py, px - 1, py, px, py + 1, px, py - 1);
  }
  return true;
}

/** Repaint every pixel of the color at (x, y), connected or not. Returns true when anything changed. */
export function replaceColor(bm, x, y, c, clip = null) {
  const target = bm.get(x, y);
  if (!target || sameColor(target, c) || (clip && !clip(x, y))) return false;
  for (let py = 0; py < bm.h; py++) {
    for (let px = 0; px < bm.w; px++) if ((!clip || clip(px, py)) && sameColor(bm.get(px, py), target)) bm.set(px, py, c);
  }
  return true;
}

/**
 * Fill at (x, y) and at its mirror points. everywhere: replace the color in the whole picture (or the whole
 * selection). clip(x, y) (optional) keeps it inside the selected pixels.
 */
export function fillAt(bm, x, y, c, { mirror = null, everywhere = false, clip = null } = {}) {
  const seeds = [[x, y]];
  if (mirror && mirror.x) seeds.push([bm.w - 1 - x, y]);
  if (mirror && mirror.y) seeds.push([x, bm.h - 1 - y]);
  if (mirror && mirror.x && mirror.y) seeds.push([bm.w - 1 - x, bm.h - 1 - y]);
  let changed = false;
  for (const [sx, sy] of seeds) if ((everywhere ? replaceColor : floodFill)(bm, sx, sy, c, clip)) changed = true;
  return changed;
}

// ---------------------------------------------------------------- canvas size
// Anchors: the 3 x 3 grid of where the existing picture stays (t/m/b row, l/c/r column).
export const ANCHORS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
const ANCHOR_ALIASES = { center: 'mc' };

export function normalizeAnchor(a) {
  const v = ANCHOR_ALIASES[a] || a;
  return ANCHORS.includes(v) ? v : 'tl';
}

/** Where the old picture's top-left lands in the new canvas. */
export function anchorOffset(oldW, oldH, newW, newH, anchor) {
  const a = normalizeAnchor(anchor);
  const col = a[1];
  const row = a[0];
  const dx = col === 'l' ? 0 : col === 'r' ? newW - oldW : Math.floor((newW - oldW) / 2);
  const dy = row === 't' ? 0 : row === 'b' ? newH - oldH : Math.floor((newH - oldH) / 2);
  return { dx, dy };
}

/** A new canvas of w x h with the old pixels kept at their size (never scaled). Returns { bm, dx, dy }. */
export function resizeCanvas(bm, w, h, anchor = 'tl') {
  const nw = clampSize(w);
  const nh = clampSize(h);
  const { dx, dy } = anchorOffset(bm.w, bm.h, nw, nh, anchor);
  return { bm: cropBitmap(bm, -dx, -dy, nw, nh), dx, dy };
}

/** Plain words for what a canvas size change does on each side, e.g. "Adds 8 pixels on the right". */
export function describeCanvasChange(oldW, oldH, newW, newH, anchor) {
  const { dx, dy } = anchorOffset(oldW, oldH, newW, newH, anchor);
  const sides = [['left', dx], ['right', newW - oldW - dx], ['top', dy], ['bottom', newH - oldH - dy]];
  const add = sides.filter(([, n]) => n > 0).map(([s, n]) => `${n} on the ${s}`);
  const cut = sides.filter(([, n]) => n < 0).map(([s, n]) => `${-n} on the ${s}`);
  const parts = [];
  if (add.length) parts.push(`Adds empty space: ${add.join(', ')}.`);
  if (cut.length) parts.push(`Cuts off pixels: ${cut.join(', ')}.`);
  return parts.length ? parts.join(' ') : 'No change.';
}

// ---------------------------------------------------------------- palettes
// Classic palettes. Colors are listed the way their authors or the hardware order them.
export const PALETTES = [
  {
    id: 'eventide',
    name: 'Eventide 16',
    colors: ['#000000', '#1c1f2b', '#3d4257', '#727a93', '#b7bfd1', '#ffffff', '#5b2a1e', '#a8492f', '#e3793c', '#f4c95d', '#fff1b8', '#3f7d3a', '#86c25a', '#2b5f8f', '#56a8e0', '#9a5fc4'],
  },
  {
    id: 'pico8',
    name: 'PICO-8',
    colors: ['#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8', '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa'],
  },
  {
    id: 'db16',
    name: 'DawnBringer 16',
    colors: ['#140c1c', '#442434', '#30346d', '#4e4a4e', '#854c30', '#346524', '#d04648', '#757161', '#597dce', '#d27d2c', '#8595a1', '#6daa2c', '#d2aa99', '#6dc2ca', '#dad45e', '#deeed6'],
  },
  {
    id: 'db32',
    name: 'DawnBringer 32',
    colors: [
      '#000000', '#222034', '#45283c', '#663931', '#8f563b', '#df7126', '#d9a066', '#eec39a',
      '#fbf236', '#99e550', '#6abe30', '#37946e', '#4b692f', '#524b24', '#323c39', '#3f3f74',
      '#306082', '#5b6ee1', '#639bff', '#5fcde4', '#cbdbfc', '#ffffff', '#9badb7', '#847e87',
      '#696a6a', '#595652', '#76428a', '#ac3232', '#d95763', '#d77bba', '#8f974a', '#8a6f30',
    ],
  },
  {
    id: 'nes',
    name: 'NES',
    colors: [
      '#7c7c7c', '#0000fc', '#0000bc', '#4428bc', '#940084', '#a80020', '#a81000', '#881400', '#503000', '#007800', '#006800', '#005800', '#004058', '#000000',
      '#bcbcbc', '#0078f8', '#0058f8', '#6844fc', '#d800cc', '#e40058', '#f83800', '#e45c10', '#ac7c00', '#00b800', '#00a800', '#00a844', '#008888',
      '#f8f8f8', '#3cbcfc', '#6888fc', '#9878f8', '#f878f8', '#f85898', '#f87858', '#fca044', '#f8b800', '#b8f818', '#58d854', '#58f898', '#00e8d8', '#787878',
      '#fcfcfc', '#a4e4fc', '#b8b8f8', '#d8b8f8', '#f8b8f8', '#f8a4c0', '#f0d0b0', '#fce0a8', '#f8d878', '#d8f878', '#b8f8b8', '#b8f8d8', '#00fcfc', '#f8d8f8',
    ],
  },
  {
    id: 'gameboy',
    name: 'Game Boy',
    colors: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
  },
];

export const CUSTOM_PALETTE_MAX = 256;

/** A clean custom palette: valid colors as '#rrggbb', no repeats, at most CUSTOM_PALETTE_MAX. */
export function normalizePalette(list) {
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const hex = normalizeHex(v);
    if (hex && !out.includes(hex)) out.push(hex);
    if (out.length >= CUSTOM_PALETTE_MAX) break;
  }
  return out;
}

export function addToPalette(list, hex) {
  const h = normalizeHex(hex);
  const cur = normalizePalette(list);
  if (!h || cur.includes(h) || cur.length >= CUSTOM_PALETTE_MAX) return cur;
  return [...cur, h];
}

export function removeFromPalette(list, hex) {
  const h = normalizeHex(hex);
  return normalizePalette(list).filter((x) => x !== h);
}

/** The colors a picture uses (ignoring transparency), most used first. */
export function pictureColors(bm, limit = 64) {
  const counts = new Map();
  const d = bm.data;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const hex = rgbToHex([d[i], d[i + 1], d[i + 2]]);
    counts.set(hex, (counts.get(hex) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit).map(([hex]) => hex);
}
