// Resize math for the frame editor's handles (no DOM, tested in tests/frame-resize.test.mjs).
// Handle indexes go round the box: 0 nw, 1 n, 2 ne, 3 e, 4 se, 5 s, 6 sw, 7 w.

const SIDES = [
  { l: 1, t: 1 }, { t: 1 }, { r: 1, t: 1 }, { r: 1 }, { r: 1, b: 1 }, { b: 1 }, { l: 1, b: 1 }, { l: 1 },
];

/**
 * The box after dragging handle `index` by (dx, dy) frame pixels. box: { x1, y1, x2, y2 } when the drag began.
 * Freeform: the dragged edges follow the pointer and the others stay put.
 * keepAspect: the width:height ratio stays the same. A corner pins the opposite corner and follows whichever side
 * moved further; an edge pins the opposite edge and grows the other way evenly around the middle.
 * snap(v) places a moving edge (rounding, or the grid). Sizes never go below `min`.
 */
export function resizeBox(box, index, dx, dy, { keepAspect = false, snap = Math.round, min = 1 } = {}) {
  const s = SIDES[index];
  if (!s) return { ...box };
  const w0 = box.x2 - box.x1;
  const h0 = box.y2 - box.y1;
  let { x1, y1, x2, y2 } = box;
  if (s.l) x1 = Math.min(snap(box.x1 + dx), box.x2 - min);
  if (s.r) x2 = Math.max(snap(box.x2 + dx), box.x1 + min);
  if (s.t) y1 = Math.min(snap(box.y1 + dy), box.y2 - min);
  if (s.b) y2 = Math.max(snap(box.y2 + dy), box.y1 + min);
  if (!keepAspect || !(w0 > 0) || !(h0 > 0)) return { x1, y1, x2, y2 };

  const horiz = !!(s.l || s.r);
  const vert = !!(s.t || s.b);
  let k;
  if (horiz && vert) {
    const kx = (x2 - x1) / w0;
    const ky = (y2 - y1) / h0;
    k = Math.abs(kx - 1) >= Math.abs(ky - 1) ? kx : ky;
  } else if (horiz) k = (x2 - x1) / w0;
  else k = (y2 - y1) / h0;
  k = Math.max(k, min / w0, min / h0);
  const w = Math.max(min, Math.round(w0 * k));
  const h = Math.max(min, Math.round(h0 * k));

  if (s.l) [x1, x2] = [box.x2 - w, box.x2];
  else if (s.r) [x1, x2] = [box.x1, box.x1 + w];
  else {
    x1 = Math.round((box.x1 + box.x2) / 2 - w / 2);
    x2 = x1 + w;
  }
  if (s.t) [y1, y2] = [box.y2 - h, box.y2];
  else if (s.b) [y1, y2] = [box.y1, box.y1 + h];
  else {
    y1 = Math.round((box.y1 + box.y2) / 2 - h / 2);
    y2 = y1 + h;
  }
  return { x1, y1, x2, y2 };
}

const tidyScale = (v) => Math.max(0.0001, Math.round(v * 10000) / 10000);

/**
 * An Active's picture box at scale 1 relative to its hot spot, from its current (stretched) bounds.
 * Returns { left, top, w, h } where left/top are offsets from the hot spot.
 */
export function unscaledBase(bounds, fi) {
  const sx = Number(fi.scaleX) > 0 ? Number(fi.scaleX) : 1;
  const sy = Number(fi.scaleY) > 0 ? Number(fi.scaleY) : 1;
  return {
    left: (bounds.x1 - fi.x) / sx,
    top: (bounds.y1 - fi.y) / sy,
    w: (bounds.x2 - bounds.x1) / sx,
    h: (bounds.y2 - bounds.y1) / sy,
  };
}

/**
 * Hot spot position and stretch that make an Active fill `box`. base: from unscaledBase.
 * ratio: { sx, sy } (the stretch when the drag began) keeps exactly that width:height ratio. The box's width and
 * height are rounded separately, so without it a "keep proportions" drag could drift by a few percent.
 */
export function activeFromBox(box, base, { ratio = null } = {}) {
  const bw = box.x2 - box.x1;
  const bh = box.y2 - box.y1;
  let sx = bw / (base.w || 1);
  let sy = bh / (base.h || 1);
  if (ratio && ratio.sx > 0 && ratio.sy > 0) {
    // follow the longer side (its rounding error is the smallest part of it)
    const k = (base.w || 1) * ratio.sx >= (base.h || 1) * ratio.sy ? sx / ratio.sx : sy / ratio.sy;
    sx = ratio.sx * k;
    sy = ratio.sy * k;
  }
  const scaleX = tidyScale(sx);
  const scaleY = tidyScale(sy);
  return { x: Math.round(box.x1 - base.left * scaleX), y: Math.round(box.y1 - base.top * scaleY), scaleX, scaleY };
}

/** Write a stretch onto a placed copy; a scale of 1 is left out so unstretched copies look like they always did. */
export function setInstanceScale(fi, scaleX, scaleY) {
  if (Math.abs(scaleX - 1) < 1e-6) delete fi.scaleX;
  else fi.scaleX = tidyScale(scaleX);
  if (Math.abs(scaleY - 1) < 1e-6) delete fi.scaleY;
  else fi.scaleY = tidyScale(scaleY);
}

/** Position and size for a sizable object (Backdrop, Quick Backdrop, Text, Counter) that fills `box`. */
export function sizableFromBox(box, off = { x: 0, y: 0 }) {
  return {
    x: Math.round(box.x1 - off.x),
    y: Math.round(box.y1 - off.y),
    w: Math.max(1, Math.round(box.x2 - box.x1)),
    h: Math.max(1, Math.round(box.y2 - box.y1)),
  };
}
