import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bitmap, makePlot, drawLine, fillAt } from '../src/editor/pixel-ops.js';
import {
  rectSelection, lassoSelection, selectAll, selContains, selectionClip, isFloating, selectedCount, moveSelection,
  copyPixels, clearPixels, liftSelection, dropSelection, flatten, deleteSelection, clipboardFrom, pasteSelection,
  selectionOutline, trimSelection, plain,
} from '../src/editor/pixel-select.js';

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const CLEAR = [0, 0, 0, 0];

/** The selection as rows of '#' (selected) and '.' over a w x h picture. */
function maskRows(sel, w, h) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    let r = '';
    for (let x = 0; x < w; x++) r += selContains(sel, x, y) ? '#' : '.';
    rows.push(r);
  }
  return rows;
}
/** The picture as rows: R red, B blue, . transparent, ? anything else. */
function pic(bm) {
  const rows = [];
  for (let y = 0; y < bm.h; y++) {
    let r = '';
    for (let x = 0; x < bm.w; x++) {
      const c = bm.get(x, y);
      r += !c[3] ? '.' : c[0] === 255 && !c[2] ? 'R' : c[2] === 255 && !c[0] ? 'B' : '?';
    }
    rows.push(r);
  }
  return rows;
}
function paint(bm, color, ...pts) {
  for (const [x, y] of pts) bm.set(x, y, color);
  return bm;
}

// ------------------------------------------------------------------ masks
test('box select covers both corners and stays inside the picture', () => {
  const s = rectSelection(8, 6, 5, 4, 2, 1);
  assert.deepEqual({ x: s.x, y: s.y, w: s.w, h: s.h }, { x: 2, y: 1, w: 4, h: 4 });
  assert.equal(selectedCount(s), 16);
  assert.ok(selContains(s, 2, 1) && selContains(s, 5, 4));
  assert.ok(!selContains(s, 1, 1) && !selContains(s, 6, 4) && !selContains(s, 2, 5));
  // dragged past the edges: cut to the picture
  const c = rectSelection(8, 6, -3, -2, 20, 2);
  assert.deepEqual({ x: c.x, y: c.y, w: c.w, h: c.h }, { x: 0, y: 0, w: 8, h: 3 });
  // completely outside: nothing
  assert.equal(rectSelection(8, 6, 10, 10, 12, 12), null);
  const all = selectAll(5, 3);
  assert.equal(selectedCount(all), 15);
  assert.equal(selContains(null, 0, 0), false);
});

test('lasso fills the inside of the outline, including the outline pixels', () => {
  // a right triangle with its corner at the top-left
  const tri = lassoSelection(8, 8, [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 0, y: 6 }]);
  assert.deepEqual(maskRows(tri, 8, 8), [
    '#######.',
    '######..',
    '#####...',
    '####....',
    '###.....',
    '##......',
    '#.......',
    '........',
  ]);
  // an L shape keeps its notch empty (concave outlines work)
  const ell = lassoSelection(8, 8, [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 5 }, { x: 0, y: 5 }]);
  assert.deepEqual(maskRows(ell, 6, 6), [
    '#####.',
    '#####.',
    '#####.',
    '###...',
    '###...',
    '###...',
  ]);
  assert.ok(!selContains(ell, 3, 3));
  // freehand outlines with many points, going off the picture, are cut to it
  const pts = [];
  for (let i = 0; i < 64; i++) pts.push({ x: 4 + 6 * Math.cos((i / 64) * Math.PI * 2), y: 4 + 6 * Math.sin((i / 64) * Math.PI * 2) });
  const blob = lassoSelection(8, 8, pts);
  assert.equal(selectedCount(blob), 64);
  assert.deepEqual({ x: blob.x, y: blob.y, w: blob.w, h: blob.h }, { x: 0, y: 0, w: 8, h: 8 });
  assert.equal(lassoSelection(8, 8, [{ x: 20, y: 20 }, { x: 30, y: 25 }]), null);
  assert.equal(lassoSelection(8, 8, []), null);
  // a single point picks that pixel
  assert.equal(selectedCount(lassoSelection(8, 8, [{ x: 3, y: 3 }])), 1);
});

test('selections are trimmed to the selected pixels', () => {
  const mask = new Uint8Array(16);
  mask[5] = 1; // (1, 1) in a 4 x 4 box
  mask[10] = 1; // (2, 2)
  const t = trimSelection(10, 20, 4, 4, mask);
  assert.deepEqual({ x: t.x, y: t.y, w: t.w, h: t.h }, { x: 11, y: 21, w: 2, h: 2 });
  assert.deepEqual([...t.mask], [1, 0, 0, 1]);
  assert.equal(trimSelection(0, 0, 4, 4, new Uint8Array(16)), null);
});

test('marching ants outline: joined straight runs along the edges', () => {
  const box = rectSelection(10, 10, 2, 2, 4, 3);
  const segs = selectionOutline(box);
  assert.equal(segs.length, 4);
  assert.deepEqual(segs.sort(), [[0, 0, 0, 2], [0, 0, 3, 0], [0, 2, 3, 2], [3, 0, 3, 2]].sort());
  const ell = lassoSelection(8, 8, [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 5 }, { x: 0, y: 5 }]);
  assert.equal(selectionOutline(ell).length, 6);
  // the outline follows the selection when it moves (same mask)
  assert.equal(selectionOutline(moveSelection(ell, 3, 1)), selectionOutline(ell));
  assert.deepEqual(selectionOutline(null), []);
});

// ------------------------------------------------------------------ moving pixels
test('lift, move and drop: pixels move, transparent left behind', () => {
  const bm = paint(new Bitmap(8, 6), RED, [1, 1], [2, 1], [1, 2], [2, 2]);
  paint(bm, BLUE, [6, 4]);
  const sel = rectSelection(8, 6, 1, 1, 2, 2);
  const before = { tag: 'undo entry' };
  const lifted = liftSelection(bm, sel, { before });
  assert.ok(isFloating(lifted) && !isFloating(sel), 'only the new selection floats');
  assert.equal(lifted.before, before);
  assert.deepEqual(pic(bm).slice(0, 3), ['........', '........', '........'], 'the old spot is transparent while lifted');
  // what you see while it floats
  const moved = moveSelection(lifted, 4, 2);
  assert.deepEqual({ x: moved.x, y: moved.y }, { x: 5, y: 3 });
  assert.deepEqual({ x: lifted.x, y: lifted.y }, { x: 1, y: 1 }, 'moving makes a new selection');
  assert.deepEqual(pic(flatten(bm, moved)), ['........', '........', '........', '.....RR.', '.....RR.', '........']);
  assert.deepEqual(pic(bm)[4], '......B.', 'flatten leaves the picture alone');
  // drop
  const dropped = dropSelection(bm, moved);
  assert.ok(!isFloating(dropped));
  assert.deepEqual({ x: dropped.x, y: dropped.y, w: dropped.w, h: dropped.h }, { x: 5, y: 3, w: 2, h: 2 });
  assert.deepEqual(pic(bm), ['........', '........', '........', '.....RR.', '.....RR.', '........']);
  assert.equal(dropSelection(bm, dropped), dropped, 'dropping a selection that is not floating does nothing');
});

test('transparent pixels of a moved piece do not paint over the picture', () => {
  const bm = paint(new Bitmap(6, 6), RED, [1, 1]);
  paint(bm, BLUE, [3, 2], [4, 4]);
  const sel = liftSelection(bm, rectSelection(6, 6, 0, 0, 2, 2));
  dropSelection(bm, moveSelection(sel, 3, 3));
  // (0..2, 0..2) moved to (3..5, 3..5): red lands on (4, 4); blue at (3, 2) is outside, untouched
  assert.deepEqual(pic(bm), ['......', '......', '...B..', '......', '....R.', '......']);
});

test('moved past the edge: the part outside is cut off when dropped', () => {
  const bm = paint(new Bitmap(4, 4), RED, [0, 0], [1, 0], [0, 1], [1, 1]);
  const sel = liftSelection(bm, rectSelection(4, 4, 0, 0, 1, 1));
  const out = dropSelection(bm, moveSelection(sel, 3, 3));
  assert.deepEqual(pic(bm), ['....', '....', '....', '...R']);
  assert.ok(selContains(out, 4, 4), 'the selection itself can hang off the picture');
});

test('lasso lift moves only the pixels inside the outline', () => {
  const bm = new Bitmap(6, 6);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) bm.set(x, y, RED);
  const tri = lassoSelection(6, 6, [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 0, y: 3 }]);
  const f = liftSelection(bm, tri);
  assert.deepEqual(pic(bm).slice(0, 4), ['....', '...R', '..RR', '.RRR'].map((r) => `${r}..`));
  dropSelection(bm, moveSelection(f, 2, 2));
  assert.equal(pic(bm).join('|'), ['......', '...R..', '..RRRR', '.RRRR.', '..RR..', '..R...'].join('|'));
});

test('Ctrl-drag lift copies: the original stays', () => {
  const bm = paint(new Bitmap(5, 2), RED, [0, 0]);
  const f = liftSelection(bm, rectSelection(5, 2, 0, 0, 0, 0), { copy: true });
  dropSelection(bm, moveSelection(f, 3, 1));
  assert.deepEqual(pic(bm), ['R....', '...R.']);
});

test('delete: selected pixels become transparent, floating pixels are thrown away', () => {
  const bm = paint(new Bitmap(4, 2), RED, [0, 0], [1, 0], [2, 0]);
  const sel = rectSelection(4, 2, 1, 0, 2, 1);
  const r = deleteSelection(bm, sel);
  assert.ok(r.changed);
  assert.equal(r.sel, sel, 'the selection stays');
  assert.deepEqual(pic(bm), ['R...', '....']);
  assert.equal(deleteSelection(bm, sel).changed, false, 'nothing left to delete');
  const bm2 = paint(new Bitmap(4, 2), RED, [0, 0]);
  const f = moveSelection(liftSelection(bm2, rectSelection(4, 2, 0, 0, 0, 0)), 2, 0);
  const r2 = deleteSelection(bm2, f);
  assert.ok(r2.changed && !isFloating(r2.sel));
  assert.deepEqual({ x: r2.sel.x, y: r2.sel.y }, { x: 2, y: 0 });
  assert.deepEqual(pic(bm2), ['....', '....']);
  assert.equal(clearPixels(new Bitmap(2, 2), selectAll(2, 2)), false);
});

// ------------------------------------------------------------------ copy, cut, paste
test('copy and paste within a picture and into a different-size frame', () => {
  const bm = paint(new Bitmap(32, 32), RED, [20, 20], [23, 23]);
  const sel = rectSelection(32, 32, 20, 20, 23, 23);
  const clip = clipboardFrom(bm, sel);
  assert.deepEqual({ x: clip.x, y: clip.y, w: clip.w, h: clip.h }, { x: 20, y: 20, w: 4, h: 4 });
  assert.deepEqual(clip.pixels.get(0, 0), RED);
  assert.deepEqual(clip.pixels.get(1, 1), CLEAR);
  // same picture: lands where it was copied from, floating
  const same = pasteSelection(clip, 32, 32);
  assert.ok(isFloating(same));
  assert.deepEqual({ x: same.x, y: same.y }, { x: 20, y: 20 });
  // a 16 x 16 frame: pushed in so it fits
  const small = pasteSelection(clip, 16, 16, { before: 'x' });
  assert.deepEqual({ x: small.x, y: small.y, before: small.before }, { x: 12, y: 12, before: 'x' });
  const frame2 = new Bitmap(16, 16);
  dropSelection(frame2, small);
  assert.deepEqual(frame2.get(12, 12), RED);
  assert.deepEqual(frame2.get(15, 15), RED);
  // bigger than the picture: top-left corner
  const tiny = pasteSelection(clip, 3, 3);
  assert.deepEqual({ x: tiny.x, y: tiny.y }, { x: 0, y: 0 });
  // pasting twice gives separate pixels (changing one paste cannot change the clipboard)
  assert.notEqual(pasteSelection(clip, 32, 32).pixels, pasteSelection(clip, 32, 32).pixels);
  assert.equal(pasteSelection(null, 8, 8), null);
  assert.equal(clipboardFrom(bm, null), null);
});

test('copying floating pixels copies what moved, not the hole under it', () => {
  const bm = paint(new Bitmap(6, 2), BLUE, [0, 0]);
  const f = moveSelection(liftSelection(bm, rectSelection(6, 2, 0, 0, 0, 0)), 4, 0);
  const clip = clipboardFrom(bm, f);
  assert.deepEqual(clip.pixels.get(0, 0), BLUE);
  assert.deepEqual({ x: clip.x, y: clip.y }, { x: 4, y: 0 });
  assert.deepEqual(copyPixels(bm, plain(f)).get(0, 0), CLEAR);
});

// ------------------------------------------------------------------ drawing inside a selection
test('the selection clips the pencil, shapes and fill', () => {
  const sel = rectSelection(8, 8, 2, 2, 5, 5);
  const clip = selectionClip(sel);
  const bm = new Bitmap(8, 8);
  drawLine(makePlot(bm, RED, null, clip), 0, 3, 7, 3);
  assert.equal(pic(bm)[3], '..RRRR..');
  // mirrored drawing is clipped too
  const bm2 = new Bitmap(8, 8);
  makePlot(bm2, RED, { x: true }, clip)(1, 2);
  assert.equal(pic(bm2)[2], '........', '(1, 2) is outside; its mirror (6, 2) is outside too');
  makePlot(bm2, RED, { x: true }, clip)(2, 2);
  assert.equal(pic(bm2)[2], '..R..R..', 'its mirror point (5, 2) is inside, so both are painted');
  // flood fill stays inside the selection
  const bm3 = new Bitmap(8, 8);
  assert.ok(fillAt(bm3, 3, 3, BLUE, { clip }));
  assert.equal(pic(bm3).join('').split('').filter((c) => c === 'B').length, 16);
  assert.equal(fillAt(new Bitmap(8, 8), 0, 0, BLUE, { clip }), false, 'clicking outside the selection fills nothing');
  // replace-everywhere stays inside too
  const bm4 = new Bitmap(8, 8);
  assert.ok(fillAt(bm4, 4, 4, BLUE, { clip, everywhere: true }));
  assert.equal(pic(bm4).join('').split('').filter((c) => c === 'B').length, 16);
  // no selection: no limit
  assert.equal(selectionClip(null), null);
  const bm5 = new Bitmap(4, 4);
  assert.ok(fillAt(bm5, 0, 0, BLUE));
  assert.equal(pic(bm5).join(''), 'B'.repeat(16));
});
