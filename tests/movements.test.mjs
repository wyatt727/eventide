import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, place, run, steps, inst } from './helpers.mjs';

function hold(rt, key, n) {
  rt.input.keyDown(key);
  steps(rt, n);
  rt.input.keyUp(key);
}

test('bouncing ball: straight line speed and edge bounce', () => {
  const p = makeProject();
  const b = addObject(p, 'active', 'Ball', { size: [16, 16], movement: { type: 'bouncing', speed: 50, dirs: [0], bounceEdges: true, bounceObstacles: true } });
  place(p, b, 100, 100);
  const rt = run(p);
  steps(rt, 60); // 300 px/s
  assert.ok(Math.abs(inst(rt, b)[0].x - 400) < 1, `x ${inst(rt, b)[0].x}`);
  steps(rt, 60);
  const ball = inst(rt, b)[0];
  assert.equal(ball.dir, 16, 'bounced back from the right edge');
  assert.ok(ball.x <= 640 - 8 && ball.x > 500, `x ${ball.x}`);
});

test('bouncing ball reflects off obstacles on the right axis', () => {
  const p = makeProject();
  const b = addObject(p, 'active', 'Ball', { size: [10, 10], movement: { type: 'bouncing', speed: 40, dirs: [28], bounceObstacles: true } });
  const floor = addObject(p, 'quickbackdrop', 'Floor');
  place(p, b, 100, 100);
  place(p, floor, 0, 200, { w: 640, h: 20 });
  const rt = run(p);
  steps(rt, 120);
  const ball = inst(rt, b)[0];
  assert.equal(ball.dir, 4, 'down-right becomes up-right');
  assert.ok(ball.y < 200);
});

test('bouncing ball deceleration slows to a stop', () => {
  const p = makeProject();
  const b = addObject(p, 'active', 'Puck', { movement: { type: 'bouncing', speed: 30, dirs: [0], decel: 30 } });
  place(p, b, 100, 100);
  const rt = steps(run(p), 90);
  assert.equal(inst(rt, b)[0].speed, 0);
});

test('eight directions: keys move it, diagonals are normalized, obstacles block', () => {
  const p = makeProject();
  const s = addObject(p, 'active', 'Ship', { movement: { type: 'eightdir', speed: 50, accel: 100, decel: 100, dirs: 8, player: true } });
  const wall = addObject(p, 'quickbackdrop', 'Wall');
  place(p, s, 100, 100);
  place(p, wall, 300, 0, { w: 20, h: 480 });
  const rt = run(p);
  hold(rt, 'ArrowRight', 30);
  const ship = inst(rt, s)[0];
  assert.ok(ship.x > 220 && ship.x < 260, `x ${ship.x}`);
  assert.equal(ship.dir, 0);
  hold(rt, 'ArrowRight', 60);
  assert.equal(ship.x, 300 - 16, 'stops flush against the wall');
  steps(rt, 30);
  rt.input.keyDown('ArrowUp');
  rt.input.keyDown('ArrowLeft');
  const y0 = ship.y;
  const x0 = ship.x;
  steps(rt, 30);
  rt.input.keyUp('ArrowUp');
  rt.input.keyUp('ArrowLeft');
  assert.equal(ship.dir, 12, 'up-left');
  const moved = Math.hypot(ship.x - x0, ship.y - y0);
  assert.ok(moved < 155, `diagonal distance ${moved} should not exceed straight-line speed`);
});

test('eight directions: four-direction mode drops diagonals; keyboard can be turned off', () => {
  const p = makeProject();
  const s = addObject(p, 'active', 'Tank', { movement: { type: 'eightdir', speed: 50, accel: 100, decel: 100, dirs: 4, player: false } });
  place(p, s, 100, 100);
  const rt = run(p);
  hold(rt, 'ArrowRight', 20);
  assert.equal(inst(rt, s)[0].x, 100, 'not keyboard controlled');
  const p2 = makeProject();
  const s2 = addObject(p2, 'active', 'Tank', { movement: { type: 'eightdir', speed: 50, accel: 100, decel: 100, dirs: 4 } });
  place(p2, s2, 100, 100);
  const rt2 = run(p2);
  rt2.input.keyDown('ArrowRight');
  rt2.input.keyDown('ArrowDown');
  steps(rt2, 20);
  assert.equal(inst(rt2, s2)[0].y, 100);
  assert.ok(inst(rt2, s2)[0].x > 100);
});

function platformWorld() {
  const p = makeProject({ width: 800, height: 600 });
  const hero = addObject(p, 'active', 'Hero', { size: [20, 30], hot: [10, 30], movement: { type: 'platform', speed: 50, accel: 100, decel: 100, gravity: 20, jump: 50, maxFall: 80, player: true, jumpKey: 'Space', jumpWithUp: false, variableJump: false, stepUp: 4 } });
  const ground = addObject(p, 'quickbackdrop', 'Ground');
  const ledge = addObject(p, 'quickbackdrop', 'Ledge', { props: { obstacle: 'platform' } });
  const wall = addObject(p, 'quickbackdrop', 'Wall');
  const ladder = addObject(p, 'quickbackdrop', 'Ladder', { props: { obstacle: 'ladder' } });
  place(p, ground, 0, 500, { w: 800, h: 100 });
  place(p, wall, 700, 300, { w: 40, h: 200 });
  place(p, ledge, 100, 420, { w: 120, h: 10 });
  place(p, ladder, 400, 300, { w: 30, h: 200 });
  return { p, hero };
}

test('platform: falls under gravity and lands on solid ground', () => {
  const { p, hero } = platformWorld();
  place(p, hero, 300, 300);
  const rt = run(p);
  steps(rt, 120);
  const h = inst(rt, hero)[0];
  assert.equal(h.y, 500, 'feet on the ground (hot spot at the feet)');
  assert.equal(h.mv.onGround, true);
});

test('platform: running, wall stop and jump arc', () => {
  const { p, hero } = platformWorld();
  place(p, hero, 300, 500);
  const rt = run(p);
  steps(rt, 2);
  const h = inst(rt, hero)[0];
  hold(rt, 'ArrowRight', 120);
  assert.equal(h.x, 700 - 10, 'stopped by the wall');
  assert.equal(h.dir, 0);
  hold(rt, 'ArrowLeft', 30);
  assert.equal(h.dir, 16, 'faces left');
  steps(rt, 30);
  let minY = h.y;
  rt.input.keyDown('Space');
  for (let i = 0; i < 90; i++) {
    rt.step();
    minY = Math.min(minY, h.y);
  }
  rt.input.keyUp('Space');
  // v = 600 px/s, g = 1500 px/s^2 -> peak 120 px
  assert.ok(500 - minY > 110 && 500 - minY < 125, `jump height ${500 - minY}`);
  assert.equal(h.y, 500, 'landed again');
});

test('platform: jump through a platform from below and stand on it', () => {
  const { p, hero } = platformWorld();
  place(p, hero, 160, 500);
  const rt = run(p);
  steps(rt, 2);
  const h = inst(rt, hero)[0];
  rt.input.keyDown('Space');
  steps(rt, 1);
  rt.input.keyUp('Space');
  steps(rt, 90);
  assert.equal(h.y, 420, 'standing on the jump-through ledge');
  assert.equal(h.mv.onGround, true);
});

test('platform: climbs ladders with up/down', () => {
  const { p, hero } = platformWorld();
  place(p, hero, 415, 500);
  const rt = run(p);
  steps(rt, 2);
  const h = inst(rt, hero)[0];
  hold(rt, 'ArrowUp', 30);
  assert.ok(h.y < 450, `climbed to ${h.y}`);
  assert.equal(h.mv.climbing, true);
  const y = h.y;
  steps(rt, 20);
  assert.equal(h.y, y, 'holds on to the ladder when no key is pressed');
});

test('platform: jump action works without the keyboard', () => {
  const { p, hero } = platformWorld();
  hero.movement.player = false;
  place(p, hero, 300, 500);
  const rt = run(p);
  steps(rt, 2);
  const h = inst(rt, hero)[0];
  h.mv.jumpRequest = true;
  steps(rt, 10);
  assert.ok(h.y < 450);
});

test('mouse movement follows the pointer inside its box', () => {
  const p = makeProject();
  const m = addObject(p, 'active', 'Cursor', { movement: { type: 'mouse', constrain: true, x1: -50, x2: 50, y1: 0, y2: 0 } });
  place(p, m, 300, 300);
  const rt = run(p);
  rt.input.mouseMove(320, 100);
  steps(rt, 1);
  const c = inst(rt, m)[0];
  assert.deepEqual([c.x, c.y], [320, 300]);
  rt.input.mouseMove(10, 10);
  steps(rt, 1);
  assert.deepEqual([c.x, c.y], [250, 300]);
});

test('path: follows points, flags the end, reverses', () => {
  const p = makeProject();
  const e = addObject(p, 'active', 'Guard', { movement: { type: 'path', speed: 50, nodes: [{ x: 100, y: 0 }, { x: 100, y: 60 }], loop: true, reverse: true } });
  place(p, e, 100, 100);
  const rt = run(p);
  const g = inst(rt, e)[0];
  steps(rt, 20); // 100 px
  assert.ok(Math.abs(g.x - 200) < 0.01 && Math.abs(g.y - 100) < 0.01, `${g.x},${g.y}`);
  let ended = 0;
  for (let i = 0; i < 20; i++) {
    rt.step();
    if (g.flags.pathEnd) ended++;
  }
  assert.equal(ended, 1, 'end of path flagged once');
  // 60 px down takes 12 ticks, then it turns around for the last 8 ticks (40 px).
  assert.ok(Math.abs(g.y - 120) < 0.01, `y ${g.y}`);
  assert.equal(g.dir, 8, 'heading back up');
});

test('path: no loop stops at the end', () => {
  const p = makeProject();
  const e = addObject(p, 'active', 'Lift', { movement: { type: 'path', speed: 50, nodes: [{ x: 0, y: -90 }], loop: false, reverse: false } });
  place(p, e, 100, 300);
  const rt = steps(run(p), 120);
  const g = inst(rt, e)[0];
  assert.equal(g.y, 210);
  assert.equal(g.mv.done, true);
});
