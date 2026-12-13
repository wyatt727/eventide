// Duplicate and Clone in a grid ("how many across, how many down"). These are the pure planning helpers both
// use (no DOM; tested in Node). The dialog and the flows that apply them as one undo step live in
// dialogs/grid-copies.js.
//
// Counts are the TOTAL grid including the original: 3 across x 3 down = the original + 8 more.
//   Duplicate: 8 more placed copies of the same object (they share the object's events, as copies do).
//   Clone:     8 new objects (Enemy 2 ... Enemy 9), each a full independent copy, with one placed copy each.
import { uid, deepClone } from '../runtime/util.js';
import { cloneDefinition, nextCloneName } from './ops.js';

/** Most cells per side, and most new things in one go (placed copies / new objects). */
export const GRID_MAX = 50;
export const DUPLICATE_MAX = 500;
export const CLONE_MAX = 100;

/** A whole count between 1 and GRID_MAX (anything else becomes `fallback`). */
export function gridCount(v, fallback = 1) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(GRID_MAX, n));
}

/** Distance from one cell to the next: the size of the thing plus the gap (at least 1 pixel). */
export function gridStep(size, gap = 0) {
  const s = Math.round((Number(size) || 0) + (Number(gap) || 0));
  return Math.max(1, s);
}

/**
 * Every cell of the grid except the original's (top-left), row by row:
 * [{ col, row, dx, dy }] where dx/dy is how far that cell is from the original.
 */
export function gridOffsets({ across = 1, down = 1, stepX = 0, stepY = 0 } = {}) {
  const a = gridCount(across);
  const d = gridCount(down);
  const out = [];
  for (let row = 0; row < d; row++) {
    for (let col = 0; col < a; col++) {
      if (!row && !col) continue;
      out.push({ col, row, dx: col * stepX, dy: row * stepY });
    }
  }
  return out;
}

/** How many new things a grid makes (the total minus the original). */
export function gridExtra({ across = 1, down = 1 } = {}) {
  return gridCount(across) * gridCount(down) - 1;
}

/**
 * Placed copies for a Duplicate grid: one copy of every instance in `list` for each cell but the original's.
 * Returns the new frame instance records (fresh ids, same object, layer and settings); the caller adds them.
 */
export function duplicateGridCopies(list, grid) {
  const out = [];
  for (const o of gridOffsets(grid)) {
    for (const fi of list) {
      out.push({ ...deepClone(fi), id: uid('ins'), x: Math.round(fi.x + o.dx), y: Math.round(fi.y + o.dy) });
    }
  }
  return out;
}

/**
 * The names a Clone grid will give its new objects, in order ("Enemy 2", "Enemy 3", ...), without changing anything.
 */
export function cloneNames(project, name, count) {
  const taken = new Set();
  const out = [];
  for (let i = 0; i < count; i++) {
    const n = nextCloneName(project, name, taken);
    taken.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

/**
 * Clone an object into a grid (mutates `project` and `frame`). Makes one new object per cell except the
 * original's; when `instance` (a placed copy of the original in `frame`) is given, each new object gets one copy
 * placed at its cell, otherwise the new objects are made without placing them.
 * Returns { defs, instances } (the new object definitions and placed copies, in grid order).
 */
export function cloneGrid(project, defId, grid, { frame = null, instance = null } = {}) {
  const src = project.objects[defId];
  if (!src) return { defs: [], instances: [] };
  const offsets = gridOffsets(grid);
  const defs = [];
  const instances = [];
  for (const o of offsets) {
    const copy = cloneDefinition(src, nextCloneName(project, src.name));
    project.objects[copy.id] = copy;
    defs.push(copy);
    if (frame && instance) {
      const fi = { ...deepClone(instance), id: uid('ins'), objectId: copy.id, x: Math.round(instance.x + o.dx), y: Math.round(instance.y + o.dy) };
      frame.instances.push(fi);
      instances.push(fi);
    }
  }
  return { defs, instances };
}

/** "Enemy 2", "Enemy 2 and Enemy 3", "Enemy 2, Enemy 3 and Enemy 4", "Enemy 2 to Enemy 9". */
export function nameRange(names) {
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names[0]} to ${names[names.length - 1]}`;
}
