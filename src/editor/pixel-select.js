// Pixel editor selections: Box select and Lasso, moving the selected pixels, copy, cut and paste.
// No DOM access, so the Node tests import it directly (dialogs/pixel-editor.js is the window that uses it).
//
// A selection is a plain object that is never changed after it is made (every change makes a new one, so undo
// snapshots can keep them as they are):
//   { x, y, w, h, mask }   mask: Uint8Array(w * h), 1 = selected. x, y is its top-left in picture pixels and
//                          can go past the picture's edges while it is being moved.
//   pixels                 only while "floating": the lifted pixels (a Bitmap of w x h) that move with it.
//   before                 only while floating: whatever the editor stored when the pixels were lifted (Esc puts it back).
import { Bitmap, CLEAR, drawLine } from './pixel-ops.js';

const make = (x, y, w, h, mask) => ({ x, y, w, h, mask });

/** A selection from a mask, trimmed to the selected pixels. null when nothing is selected. */
export function trimSelection(x, y, w, h, mask) {
  let l = w;
  let r = -1;
  let t = h;
  let b = -1;
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      if (!mask[yy * w + xx]) continue;
      if (xx < l) l = xx;
      if (xx > r) r = xx;
      if (yy < t) t = yy;
      if (yy > b) b = yy;
    }
  }
  if (r < 0) return null;
  if (l === 0 && t === 0 && r === w - 1 && b === h - 1) return make(x, y, w, h, mask);
  const nw = r - l + 1;
  const nh = b - t + 1;
  const out = new Uint8Array(nw * nh);
  for (let yy = 0; yy < nh; yy++) for (let xx = 0; xx < nw; xx++) out[yy * nw + xx] = mask[(yy + t) * w + xx + l];
  return make(x + l, y + t, nw, nh, out);
}

/** Box select from corner (x0, y0) to corner (x1, y1), both included, kept inside a picW x picH picture. */
export function rectSelection(picW, picH, x0, y0, x1, y1) {
  const l = Math.max(0, Math.min(x0, x1));
  const r = Math.min(picW - 1, Math.max(x0, x1));
  const t = Math.max(0, Math.min(y0, y1));
  const b = Math.min(picH - 1, Math.max(y0, y1));
  if (l > r || t > b) return null;
  const w = r - l + 1;
  const h = b - t + 1;
  return make(l, t, w, h, new Uint8Array(w * h).fill(1));
}

export function selectAll(picW, picH) {
  return rectSelection(picW, picH, 0, 0, picW - 1, picH - 1);
}

/**
 * Lasso: the pixels inside the closed outline through points ([{x, y}] in picture pixels), plus the pixels the
 * outline itself runs over. Kept inside a picW x picH picture. null when it misses the picture.
 */
export function lassoSelection(picW, picH, points) {
  const pts = (points || []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  if (!pts.length) return null;
  const l = Math.max(0, Math.min(...pts.map((p) => p.x)));
  const r = Math.min(picW - 1, Math.max(...pts.map((p) => p.x)));
  const t = Math.max(0, Math.min(...pts.map((p) => p.y)));
  const b = Math.min(picH - 1, Math.max(...pts.map((p) => p.y)));
  if (l > r || t > b) return null;
  const w = r - l + 1;
  const h = b - t + 1;
  const mask = new Uint8Array(w * h);
  const put = (x, y) => {
    if (x >= l && x <= r && y >= t && y <= b) mask[(y - t) * w + (x - l)] = 1;
  };
  // inside: even-odd scanlines through the pixel centers
  const n = pts.length;
  for (let y = t; y <= b; y++) {
    const xs = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % n];
      if ((a.y > y) !== (c.y > y)) xs.push(a.x + ((y - a.y) * (c.x - a.x)) / (c.y - a.y));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(l, Math.ceil(xs[k])); x <= Math.min(r, Math.floor(xs[k + 1])); x++) put(x, y);
    }
  }
  // the outline itself, closing back to the start
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const c = pts[(i + 1) % n];
    drawLine(put, a.x, a.y, c.x, c.y, 1);
  }
  return trimSelection(l, t, w, h, mask);
}

/** Is picture pixel (px, py) selected? */
export function selContains(sel, px, py) {
  if (!sel) return false;
  const x = px - sel.x;
  const y = py - sel.y;
  return x >= 0 && y >= 0 && x < sel.w && y < sel.h && sel.mask[y * sel.w + x] === 1;
}

/** A clip test for the drawing tools: (x, y) => true where painting is allowed. null (no limit) without a selection. */
export function selectionClip(sel) {
  return sel ? (x, y) => selContains(sel, x, y) : null;
}

export const isFloating = (sel) => !!(sel && sel.pixels);

export function selectedCount(sel) {
  if (!sel) return 0;
  let n = 0;
  for (let i = 0; i < sel.mask.length; i++) n += sel.mask[i];
  return n;
}

/** The same selection (and its lifted pixels) moved by dx, dy. */
export function moveSelection(sel, dx, dy) {
  return sel ? { ...sel, x: sel.x + dx, y: sel.y + dy } : sel;
}

/** The selected pixels of bm as a w x h bitmap (everything else transparent). */
export function copyPixels(bm, sel) {
  const out = new Bitmap(sel.w, sel.h);
  for (let y = 0; y < sel.h; y++) {
    for (let x = 0; x < sel.w; x++) {
      if (!sel.mask[y * sel.w + x]) continue;
      const c = bm.get(sel.x + x, sel.y + y);
      if (c) out.set(x, y, c);
    }
  }
  return out;
}

/** Make the selected pixels transparent. Returns true when anything changed. */
export function clearPixels(bm, sel) {
  let changed = false;
  for (let y = 0; y < sel.h; y++) {
    for (let x = 0; x < sel.w; x++) {
      if (!sel.mask[y * sel.w + x]) continue;
      const c = bm.get(sel.x + x, sel.y + y);
      if (c && c[3]) {
        bm.set(sel.x + x, sel.y + y, CLEAR);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Lift the selected pixels off the picture so they can move: bm keeps a transparent hole (copy: true leaves the
 * picture as it was). Returns the floating selection. Already floating: returned as it is.
 */
export function liftSelection(bm, sel, { copy = false, before = null } = {}) {
  if (!sel || sel.pixels) return sel;
  const pixels = copyPixels(bm, sel);
  if (!copy) clearPixels(bm, sel);
  return { ...sel, pixels, before };
}

/**
 * Put floating pixels down where they are now. Transparent pixels of the piece leave the picture under them as it
 * is; parts past the picture's edges are cut off. Returns the selection, no longer floating.
 */
export function dropSelection(bm, sel) {
  if (!sel || !sel.pixels) return sel;
  const { pixels } = sel;
  for (let y = 0; y < sel.h; y++) {
    for (let x = 0; x < sel.w; x++) {
      if (!sel.mask[y * sel.w + x]) continue;
      const c = pixels.get(x, y);
      if (c && c[3]) bm.set(sel.x + x, sel.y + y, c);
    }
  }
  return plain(sel);
}

/** The selection without lifted pixels. */
export function plain(sel) {
  if (!sel) return sel;
  return make(sel.x, sel.y, sel.w, sel.h, sel.mask);
}

/** A copy of bm with the floating pixels drawn where they are now (what the picture looks like). */
export function flatten(bm, sel) {
  if (!isFloating(sel)) return bm;
  const out = bm.clone();
  dropSelection(out, sel);
  return out;
}

/**
 * Delete: floating pixels are thrown away (their old spot is already empty); otherwise the selected pixels become
 * transparent. Returns { sel, changed }; the selection stays where it is.
 */
export function deleteSelection(bm, sel) {
  if (!sel) return { sel, changed: false };
  if (sel.pixels) return { sel: plain(sel), changed: true };
  return { sel, changed: clearPixels(bm, sel) };
}

/** What Ctrl+C keeps: the selected pixels (floating or not) and where they were. */
export function clipboardFrom(bm, sel) {
  if (!sel) return null;
  const pixels = sel.pixels ? sel.pixels.clone() : copyPixels(bm, sel);
  return { x: sel.x, y: sel.y, w: sel.w, h: sel.h, mask: sel.mask, pixels };
}

/**
 * A floating selection from the clipboard for a picW x picH picture: at the spot it was copied from when it fits,
 * otherwise moved in to fit (top-left first when it is bigger than the picture).
 */
export function pasteSelection(clip, picW, picH, { before = null } = {}) {
  if (!clip) return null;
  const fit = (v, size, pic) => (size >= pic ? 0 : Math.max(0, Math.min(v, pic - size)));
  return { x: fit(clip.x, clip.w, picW), y: fit(clip.y, clip.h, picH), w: clip.w, h: clip.h, mask: clip.mask, pixels: clip.pixels.clone(), before };
}

const outlineCache = new WeakMap();
/**
 * The edges between selected and unselected pixels, as [x1, y1, x2, y2] line segments in selection pixels
 * (add sel.x, sel.y for picture pixels). Straight runs are joined, so a box is 4 segments.
 */
export function selectionOutline(sel) {
  if (!sel) return [];
  const cached = outlineCache.get(sel.mask);
  if (cached && cached.w === sel.w) return cached.segs;
  const { w, h, mask } = sel;
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  const segs = [];
  for (let y = 0; y <= h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const edge = x < w && at(x, y - 1) !== at(x, y);
      if (edge && start < 0) start = x;
      if (!edge && start >= 0) {
        segs.push([start, y, x, y]);
        start = -1;
      }
    }
  }
  for (let x = 0; x <= w; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const edge = y < h && at(x - 1, y) !== at(x, y);
      if (edge && start < 0) start = y;
      if (!edge && start >= 0) {
        segs.push([x, start, x, y]);
        start = -1;
      }
    }
  }
  outlineCache.set(mask, { w, segs });
  return segs;
}
