// Plays the second sample game "Brick Breaker" headlessly: the wall is built by loops, the ball launches,
// bricks break (the tough top row takes two hits), a lost ball costs a life, and clearing the wall ends the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Runtime, normalizeProject } from '../src/runtime/index.js';

const raw = JSON.parse(readFileSync(new URL('../public/samples/brick-breaker.json', import.meta.url), 'utf8'));

function boot(seed = 7) {
  const project = normalizeProject(JSON.parse(JSON.stringify(raw)));
  const logs = [];
  const sounds = [];
  const rt = new Runtime(project, { seed, hooks: { log: (l, m) => logs.push([l, m]), sound: (id) => sounds.push(project.assets.sounds[id].name) } });
  rt.logs = logs;
  rt.sounds = sounds;
  rt.start(0);
  return rt;
}
const steps = (rt, n) => { for (let i = 0; i < n; i++) rt.step(); };
const press = (rt, code) => { rt.input.keyDown(code); rt.step(); rt.input.keyUp(code); rt.step(); };
const all = (rt, name) => rt.instancesOf(rt.defByRef(name).id);
const one = (rt, name) => all(rt, name)[0];
const errors = (rt) => rt.logs.filter(([l]) => l === 'error');

function toPlay() {
  const rt = boot();
  steps(rt, 3);
  assert.equal(rt.frame.name, 'Title');
  press(rt, 'Space');
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Play');
  return rt;
}

test('breakout: the title fades in and the prompt blinks', () => {
  const rt = boot();
  steps(rt, 30);
  const t = one(rt, 'Title');
  assert.ok(t.alpha > 0.3 && t.alpha < 0.7, String(t.alpha));
  const seen = new Set();
  for (let i = 0; i < 90; i++) {
    rt.step();
    seen.add(!!one(rt, 'Prompt').flashHidden);
  }
  assert.deepEqual([...seen].sort(), [false, true]);
  assert.deepEqual(errors(rt), []);
});

test('breakout: loops build a 5 x 10 wall with colours, points and a tough top row', () => {
  const rt = toPlay();
  const bricks = all(rt, 'Brick');
  assert.equal(bricks.length, 50);
  const rows = [...new Set(bricks.map((b) => b.y))].sort((a, b) => a - b);
  assert.deepEqual(rows, [34, 46, 58, 70, 82]);
  for (const b of bricks) {
    const row = rows.indexOf(b.y);
    assert.equal(b.anim.frame, row);
    assert.equal(b.values.A, (5 - row) * 10);
    assert.equal(!!(b.flagBits & 1), row === 0);
  }
  assert.equal(rt.getGlobal('Lives'), 3);
  assert.deepEqual(errors(rt), []);
});

test('breakout: the ball rides the paddle until Space launches it', () => {
  const rt = toPlay();
  const paddle = one(rt, 'Paddle');
  const ball = one(rt, 'Ball');
  rt.input.keyDown('ArrowLeft');
  steps(rt, 20);
  rt.input.keyUp('ArrowLeft');
  steps(rt, 2);
  assert.ok(paddle.x < 140, `paddle moved left to ${paddle.x}`);
  assert.equal(paddle.y, 222, 'up/down keys are not used, so the paddle stays on its line');
  assert.equal(ball.x, paddle.x);
  assert.equal(ball.y, paddle.y - 7);
  press(rt, 'Space');
  steps(rt, 10);
  assert.ok(ball.y < paddle.y - 20, `ball flew up to ${ball.y}`);
  assert.equal(ball.values.A, 1);
});

test('breakout: hitting bricks scores and sprays sparks; tough bricks crack first', () => {
  const rt = toPlay();
  press(rt, 'Space');
  const ball = one(rt, 'Ball');
  // Aim straight up under a column and keep the paddle under the ball.
  let sparks = 0;
  for (let i = 0; i < 1200 && all(rt, 'Brick').length > 44; i++) {
    one(rt, 'Paddle').x = ball.x;
    rt.step();
    sparks = Math.max(sparks, all(rt, 'Spark').length);
  }
  assert.ok(all(rt, 'Brick').length <= 44, `bricks left ${all(rt, 'Brick').length}`);
  assert.ok(rt.getGlobal('Score') > 0);
  assert.equal(one(rt, 'Score').value, rt.getGlobal('Score'));
  assert.ok(sparks >= 10, `saw ${sparks} sparks`);
  assert.ok(rt.sounds.includes('Brick'));
  assert.ok(rt.sounds.includes('Paddle'));
  assert.deepEqual(errors(rt), []);
});

test('breakout: a tough brick cracks on the first hit and breaks on the second', () => {
  const rt = toPlay();
  const target = all(rt, 'Brick').filter((b) => b.y === 34)[4];
  for (const b of all(rt, 'Brick')) if (b.y !== 34) rt.destroyInstance(b);
  rt.step();
  const ball = one(rt, 'Ball');
  press(rt, 'Space');
  const aim = () => { ball.x = target.x; ball.y = 120; ball.dir = 8; };
  aim();
  for (let i = 0; i < 200 && !rt.sounds.includes('Clink'); i++) rt.step();
  assert.ok(rt.sounds.includes('Clink'), 'first hit clinks');
  assert.equal(target.anim.frame, 5, 'shows the cracked picture');
  assert.ok(!target.dead && !(target.flagBits & 1), 'still there, flag 0 now off');
  assert.ok(ball.dir > 16, 'ball bounced back down');
  aim();
  for (let i = 0; i < 200 && !target.dead; i++) rt.step();
  assert.ok(target.dead, 'second hit breaks it');
  assert.deepEqual(errors(rt), []);
});

test('breakout: a dead-center paddle hit never sends the ball straight up', () => {
  const rt = toPlay();
  press(rt, 'Space');
  const ball = one(rt, 'Ball');
  const paddle = one(rt, 'Paddle');
  const dirs = new Set();
  for (let k = 0; k < 12; k++) {
    ball.x = paddle.x;
    ball.y = paddle.y - 20;
    ball.dir = 24;
    steps(rt, 12);
    dirs.add(ball.dir);
  }
  assert.ok(!dirs.has(8), [...dirs].join(','));
  assert.ok([...dirs].every((d) => d === 7 || d === 9), [...dirs].join(','));
});

test('breakout: losing the ball costs a life and flashes the paddle; no lives ends the game', () => {
  const rt = toPlay();
  press(rt, 'Space');
  const ball = one(rt, 'Ball');
  ball.dir = 24;
  ball.y = 230;
  steps(rt, 10);
  assert.equal(rt.getGlobal('Lives'), 2);
  assert.equal(one(rt, 'Lives').value, 2);
  assert.equal(ball.values.A, 0);
  assert.ok(one(rt, 'Paddle').fx && one(rt, 'Paddle').fx.flash, 'paddle flashes');
  assert.ok(rt.sounds.includes('Ball lost'));
  rt.setGlobal('Lives', 1);
  press(rt, 'Space');
  ball.dir = 24;
  ball.y = 230;
  steps(rt, 10);
  assert.equal(rt.frame.name, 'End');
  steps(rt, 2);
  assert.equal(one(rt, 'End text').text, 'Game over');
});

test('breakout: clearing the wall says so on the end screen', () => {
  const rt = toPlay();
  for (const b of all(rt, 'Brick')) rt.destroyInstance(b);
  steps(rt, 30);
  assert.equal(rt.frame.name, 'Play', 'waits a moment first');
  assert.ok(rt.sounds.includes('Cleared'));
  steps(rt, 100);
  assert.equal(rt.frame.name, 'End');
  steps(rt, 2);
  assert.equal(one(rt, 'End text').text, 'Wall cleared!');
  assert.match(one(rt, 'Score line').text, /^Final score: \d+$/);
  press(rt, 'Space');
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Title');
  assert.deepEqual(errors(rt), []);
});
