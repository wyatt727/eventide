import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resizeBox, unscaledBase, activeFromBox, setInstanceScale, sizableFromBox } from '../src/editor/frame-resize.js';
import { normalizeProject, activeScale } from '../src/runtime/index.js';
import { makeProject, addObject, place, run, steps, inst, ev, C, A } from './helpers.mjs';

const BOX = { x1: 100, y1: 100, x2: 140, y2: 120 }; // 40 x 20
const size = (b) => [b.x2 - b.x1, b.y2 - b.y1];
// handles: 0 nw, 1 n, 2 ne, 3 e, 4 se, 5 s, 6 sw, 7 w

test('freeform: an edge moves only that side', () => {
  assert.deepEqual(resizeBox(BOX, 3, 10, 50), { x1: 100, y1: 100, x2: 150, y2: 120 });
  assert.deepEqual(resizeBox(BOX, 1, 99, -5), { x1: 100, y1: 95, x2: 140, y2: 120 });
  assert.deepEqual(resizeBox(BOX, 7, -8, 0), { x1: 92, y1: 100, x2: 140, y2: 120 });
});

test('freeform: a corner moves two sides and the opposite corner stays put', () => {
  assert.deepEqual(resizeBox(BOX, 4, 10, 30), { x1: 100, y1: 100, x2: 150, y2: 150 });
  assert.deepEqual(resizeBox(BOX, 0, -5, -6), { x1: 95, y1: 94, x2: 140, y2: 120 });
});

test('a box can never turn inside out or shrink below one pixel', () => {
  const b = resizeBox(BOX, 4, -500, -500);
  assert.deepEqual(size(b), [1, 1]);
  assert.equal(b.x1, 100);
  const c = resizeBox(BOX, 0, 500, 500, { keepAspect: true });
  assert.ok(size(c)[0] >= 1 && size(c)[1] >= 1);
  assert.equal(c.x2, 140, 'opposite corner still pinned');
  assert.equal(c.y2, 120);
});

test('keep proportions: corners scale both sides together', () => {
  const b = resizeBox(BOX, 4, 40, 0, { keepAspect: true });
  assert.deepEqual(size(b), [80, 40]);
  assert.deepEqual([b.x1, b.y1], [100, 100], 'top-left stays');
  const c = resizeBox(BOX, 0, 20, 2, { keepAspect: true }); // shrink from the top-left
  assert.deepEqual(size(c), [20, 10]);
  assert.deepEqual([c.x2, c.y2], [140, 120], 'bottom-right stays');
});

test('keep proportions: the side that moved further wins', () => {
  const b = resizeBox(BOX, 4, 4, 20, { keepAspect: true }); // height doubles, width barely moves
  assert.deepEqual(size(b), [80, 40]);
});

test('keep proportions: an edge grows the other way evenly around the middle', () => {
  const b = resizeBox(BOX, 3, 40, 0, { keepAspect: true });
  assert.deepEqual(size(b), [80, 40]);
  assert.equal(b.x1, 100);
  assert.equal((b.y1 + b.y2) / 2, 110, 'still centered vertically');
});

test('snapping places moving edges on the grid', () => {
  const snap = (v) => Math.round(v / 16) * 16;
  assert.deepEqual(resizeBox({ x1: 0, y1: 0, x2: 32, y2: 32 }, 4, 9, 30, { snap }), { x1: 0, y1: 0, x2: 48, y2: 64 });
});

test('Actives: stretching keeps the hot spot in the same place on the picture', () => {
  // a 20x30 picture with the hot spot at its bottom middle, placed at (100, 100)
  const fi = { x: 100, y: 100 };
  const bounds = { x1: 90, y1: 70, x2: 110, y2: 100 };
  const base = unscaledBase(bounds, fi);
  assert.deepEqual(base, { left: -10, top: -30, w: 20, h: 30 });
  // drag the bottom-right corner so the box doubles
  const r = activeFromBox({ x1: 90, y1: 70, x2: 130, y2: 130 }, base);
  assert.deepEqual(r, { x: 110, y: 130, scaleX: 2, scaleY: 2 });
  // and it reads back the same from already-stretched bounds
  const again = unscaledBase({ x1: 90, y1: 70, x2: 130, y2: 130 }, { x: 110, y: 130, scaleX: 2, scaleY: 2 });
  assert.deepEqual(again, base);
});

test('Actives: keeping proportions keeps the exact stretch ratio despite rounding', () => {
  // a 12 x 14 picture, hot spot at its bottom middle, placed at (50, 50)
  const fi = { x: 50, y: 50 };
  const bounds = { x1: 44, y1: 36, x2: 56, y2: 50 };
  const base = unscaledBase(bounds, fi);
  const box = resizeBox(bounds, 4, 4, 0, { keepAspect: true }); // width 12 -> 16, height 14 -> 18.67 rounds to 19
  const loose = activeFromBox(box, base);
  assert.notEqual(loose.scaleX, loose.scaleY, 'separate rounding drifts');
  const kept = activeFromBox(box, base, { ratio: { sx: 1, sy: 1 } });
  assert.equal(kept.scaleX, kept.scaleY);
  // an object already stretched 2:1 stays 2:1
  const wide = activeFromBox({ x1: 0, y1: 0, x2: 50, y2: 21 }, { left: 0, top: 0, w: 12, h: 14 }, { ratio: { sx: 2, sy: 1 } });
  assert.ok(Math.abs(wide.scaleX / wide.scaleY - 2) < 1e-3, `${wide.scaleX} / ${wide.scaleY}`);
});

test('Actives: scale 1 is not saved, so untouched objects stay as they were', () => {
  const fi = { x: 0, y: 0, scaleX: 2, scaleY: 3 };
  setInstanceScale(fi, 1, 1.5);
  assert.equal('scaleX' in fi, false);
  assert.equal(fi.scaleY, 1.5);
  setInstanceScale(fi, 1, 1);
  assert.deepEqual(fi, { x: 0, y: 0 });
  setInstanceScale(fi, 1 / 3, 0.00001);
  assert.equal(fi.scaleX, 0.3333);
  assert.ok(fi.scaleY > 0, 'never zero');
});

test('sizable objects get a rounded position and size', () => {
  assert.deepEqual(sizableFromBox({ x1: 10.4, y1: 5, x2: 50.6, y2: 5.2 }), { x: 10, y: 5, w: 40, h: 1 });
  assert.deepEqual(sizableFromBox({ x1: 10, y1: 10, x2: 20, y2: 30 }, { x: -5, y: 0 }), { x: 15, y: 10, w: 10, h: 20 });
});

// ------------------------------------------------------------------ runtime side
test('a stretched Active is bigger in the game and collides with its new size', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A', { size: [20, 30], hot: [10, 30] });
  const b = addObject(p, 'active', 'B', { size: [4, 4], hot: [0, 0] });
  place(p, a, 100, 100, { scaleX: 2, scaleY: 0.5 });
  place(p, b, 125, 90); // right of the unstretched box, inside the stretched one
  const rt = run(p);
  const [ia] = inst(rt, a);
  const [ib] = inst(rt, b);
  const box = rt.bounds(ia);
  assert.deepEqual([box.x1, box.y1, box.x2, box.y2], [80, 85, 120 + 0, 100]);
  assert.equal(rt.overlaps(ia, ib), false, 'just outside on the right');
  ib.x = 115;
  assert.equal(rt.overlaps(ia, ib), true);
  assert.deepEqual(activeScale(ia), [2, 0.5]);
});

test('the Scale action multiplies the size set in the frame editor', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A', { size: [10, 10], hot: [0, 0] });
  place(p, a, 0, 0, { scaleX: 2 });
  p.frames[0].events.push(ev([C('system', 'always')], [A(a.id, 'set_scale', { v: '3' })]));
  const rt = run(p);
  steps(rt, 1);
  const [ia] = inst(rt, a);
  assert.deepEqual(activeScale(ia), [6, 3]);
  const box = rt.bounds(ia);
  assert.deepEqual([box.x2 - box.x1, box.y2 - box.y1], [60, 30]);
});

test('objects without a stretch behave exactly as before', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A', { size: [20, 30], hot: [10, 30] });
  place(p, a, 100, 100);
  const rt = run(p);
  const [ia] = inst(rt, a);
  assert.deepEqual(activeScale(ia), [1, 1]);
  const box = rt.bounds(ia);
  assert.deepEqual([box.x1, box.y1, box.x2, box.y2], [90, 70, 110, 100]);
});

test('a zero-size Active does not collide', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A', { size: [10, 10], hot: [0, 0] });
  const b = addObject(p, 'active', 'B', { size: [40, 40], hot: [0, 0] });
  place(p, a, 10, 10);
  place(p, b, 0, 0);
  const rt = run(p);
  const [ia] = inst(rt, a);
  const [ib] = inst(rt, b);
  assert.equal(rt.overlaps(ia, ib), true);
  ia.scale = 0;
  assert.equal(rt.overlaps(ia, ib), false);
});

test('loading a project tidies stretch values and the custom palette', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A');
  const i1 = place(p, a, 0, 0, { scaleX: '2', scaleY: 1 });
  const i2 = place(p, a, 0, 0, { scaleX: -1, scaleY: 'x' });
  const i3 = place(p, a, 0, 0);
  p.palette = ['#FF0000', 'oops', '#ff0000', '#00ff00'];
  normalizeProject(p);
  assert.deepEqual([i1.scaleX, 'scaleY' in i1], [2, false]);
  assert.deepEqual(['scaleX' in i2, 'scaleY' in i2], [false, false]);
  assert.deepEqual(['scaleX' in i3, 'scaleY' in i3], [false, false]);
  assert.deepEqual(p.palette, ['#ff0000', '#00ff00']);
  const q = makeProject();
  q.palette = 'not a list';
  normalizeProject(q);
  assert.equal('palette' in q, false);
  const old = makeProject();
  normalizeProject(old);
  assert.equal('palette' in old, false, 'older projects are not changed');
});
