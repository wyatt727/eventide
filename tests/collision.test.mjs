import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runtime } from '../src/runtime/index.js';
import { makeProject, addObject, place, run, steps, inst } from './helpers.mjs';

test('boxes touching at an edge do not overlap; one pixel in does', () => {
  const a = { x1: 0, y1: 0, x2: 10, y2: 10 };
  assert.equal(Runtime.boxesOverlap(a, { x1: 10, y1: 0, x2: 20, y2: 10 }), false);
  assert.equal(Runtime.boxesOverlap(a, { x1: 9, y1: 9, x2: 20, y2: 20 }), true);
});

test('hot spot sets the collision box', () => {
  const p = makeProject();
  const h = addObject(p, 'active', 'H', { size: [20, 30], hot: [10, 30] });
  place(p, h, 100, 100);
  const rt = run(p);
  const b = rt.bounds(inst(rt, h)[0]);
  assert.deepEqual([b.x1, b.y1, b.x2, b.y2], [90, 70, 110, 100]);
});

test('pixel masks: boxes overlap but transparent corners do not collide', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A', { size: [4, 4], hot: [0, 0] });
  const b = addObject(p, 'active', 'B', { size: [4, 4], hot: [0, 0] });
  a.props.fineCollision = true;
  b.props.fineCollision = true;
  place(p, a, 0, 0);
  place(p, b, 3, 3);
  const rt = run(p);
  const imgA = a.props.animations[0].directions[0][0].img;
  const imgB = b.props.animations[0].directions[0][0].img;
  // A is solid only in its top-left pixel, B is a full square.
  rt.masks.set(imgA, { w: 4, h: 4, data: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) });
  rt.masks.set(imgB, { w: 4, h: 4, data: new Uint8Array(16).fill(1) });
  const [ia] = inst(rt, a);
  const [ib] = inst(rt, b);
  assert.equal(rt.overlaps(ia, ib), false, 'only box corners touch, pixels do not');
  ib.x = 0;
  ib.y = 0;
  assert.equal(rt.overlaps(ia, ib), true);
  // Full masks on both: the corner pixel overlap counts.
  rt.masks.set(imgA, { w: 4, h: 4, data: new Uint8Array(16).fill(1) });
  ib.x = 3;
  ib.y = 3;
  assert.equal(rt.overlaps(ia, ib), true);
});

test('mirrored frames flip the mask', () => {
  const p = makeProject();
  const a = addObject(p, 'active', 'A', { size: [4, 1], hot: [0, 0] });
  const dot = addObject(p, 'active', 'Dot', { size: [1, 1], hot: [0, 0] });
  a.props.fineCollision = true;
  dot.props.fineCollision = true;
  place(p, a, 10, 10);
  place(p, dot, 10, 10);
  const rt = run(p);
  const imgA = a.props.animations[0].directions[0][0].img;
  rt.masks.set(imgA, { w: 4, h: 1, data: Uint8Array.from([1, 0, 0, 0]) });
  const [ia] = inst(rt, a);
  const [id] = inst(rt, dot);
  assert.equal(rt.overlaps(ia, id), true);
  ia.dir = 16; // facing left: auto-mirrored, box now spans x 6..10, solid pixel at the right end
  id.x = 9;
  assert.equal(rt.overlaps(ia, id), true);
  id.x = 6;
  assert.equal(rt.overlaps(ia, id), false);
});

test('obstacle kinds: obstacle, platform, ladder, none', () => {
  const p = makeProject();
  const box = addObject(p, 'active', 'Box', { size: [10, 10], hot: [0, 0] });
  const solid = addObject(p, 'quickbackdrop', 'Solid', { props: { obstacle: 'obstacle' } });
  const plat = addObject(p, 'quickbackdrop', 'Plat', { props: { obstacle: 'platform' } });
  const deco = addObject(p, 'quickbackdrop', 'Deco', { props: { obstacle: 'none' } });
  place(p, box, 0, 0);
  place(p, solid, 100, 0, { w: 10, h: 10 });
  place(p, plat, 200, 0, { w: 10, h: 10 });
  place(p, deco, 300, 0, { w: 10, h: 10 });
  const rt = run(p);
  const [b] = inst(rt, box);
  assert.ok(rt.obstacleAt(b, 100, 0));
  assert.equal(rt.obstacleAt(b, 200, 0), null, 'platforms are not solid');
  assert.ok(rt.obstacleAt(b, 200, 0, new Set(['platform'])));
  assert.equal(rt.obstacleAt(b, 300, 0, new Set(['obstacle', 'platform', 'ladder'])), null, 'decoration is never an obstacle');
  assert.equal(rt.obstacles().length, 2);
});

test('obstacle list updates when backdrops are created at runtime', () => {
  const p = makeProject();
  const wall = addObject(p, 'quickbackdrop', 'Wall');
  const rt = run(p);
  assert.equal(rt.obstacles().length, 0);
  rt.createInstance(wall, 10, 10, 0, { w: 50, h: 50 });
  assert.equal(rt.obstacles().length, 1);
  steps(rt, 1);
  assert.equal(rt.obstacles().length, 1);
});

test('bounce action reflects off the object it hit', () => {
  const p = makeProject();
  const ball = addObject(p, 'active', 'Ball', { size: [10, 10], movement: { type: 'bouncing', speed: 40, dirs: [28], bounceObstacles: false } });
  const paddle = addObject(p, 'active', 'Paddle', { size: [200, 10] });
  place(p, ball, 300, 100);
  place(p, paddle, 320, 200);
  p.frames[0].events.push({ type: 'event', id: 'e1', enabled: true, conditions: [{ id: 'c1', objectId: ball.id, code: 'collides', params: { other: paddle.id } }], actions: [{ id: 'a1', objectId: ball.id, code: 'bounce', params: {} }] });
  const rt = steps(run(p), 90);
  const b = inst(rt, ball)[0];
  assert.equal(b.dir, 4, 'down-right off a paddle below becomes up-right');
  assert.ok(b.y < 190);
});
