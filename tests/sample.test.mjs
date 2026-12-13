// Plays the bundled sample game headlessly: title -> level -> pickups, stomps, hurts, pits, goal, game over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Runtime, normalizeProject } from '../src/runtime/index.js';

const raw = JSON.parse(readFileSync(new URL('../public/samples/lantern-hop.json', import.meta.url), 'utf8'));

function boot() {
  const project = normalizeProject(JSON.parse(JSON.stringify(raw)));
  const logs = [];
  const sounds = [];
  const rt = new Runtime(project, { seed: 7, hooks: { log: (l, m) => logs.push([l, m]), sound: (id) => sounds.push(project.assets.sounds[id].name) } });
  rt.logs = logs;
  rt.sounds = sounds;
  rt.start(0);
  return rt;
}
const steps = (rt, n) => { for (let i = 0; i < n; i++) rt.step(); };
const press = (rt, code) => { rt.input.keyDown(code); rt.step(); rt.input.keyUp(code); rt.step(); };
const one = (rt, name) => rt.instancesOf(rt.defByRef(name).id)[0];
const count = (rt, name) => rt.instancesOf(rt.defByRef(name).id).length;

function toLevel() {
  const rt = boot();
  steps(rt, 3);
  assert.equal(rt.frame.name, 'Title');
  press(rt, 'Space');
  steps(rt, 20);
  assert.equal(rt.frame.name, 'Meadow');
  return rt;
}

test('sample: title resets globals and Space starts the level', () => {
  const rt = toLevel();
  assert.equal(rt.getGlobal('Score'), 0);
  assert.equal(rt.getGlobal('Lives'), 3);
  assert.equal(one(rt, 'Lives').value, 3);
  assert.deepEqual(rt.logs.filter(([l]) => l === 'error'), []);
});

test('sample: title prompt blinks every half second', () => {
  const rt = boot();
  steps(rt, 31);
  assert.equal(one(rt, 'Prompt').alpha, 0.25);
  steps(rt, 30);
  assert.equal(one(rt, 'Prompt').alpha, 1);
});

test('sample: hero stands on the ground, runs right and the camera follows', () => {
  const rt = toLevel();
  for (const g of rt.instancesOf(rt.defByRef('Gloomling').id)) rt.destroyInstance(g);
  rt.step();
  const hero = one(rt, 'Hero');
  assert.equal(hero.y, 208);
  assert.ok(hero.mv.onGround);
  rt.input.keyDown('ArrowRight');
  steps(rt, 90);
  rt.input.keyUp('ArrowRight');
  assert.ok(hero.x > 150, `hero x ${hero.x}`);
  assert.equal(hero.anim.name, 'Walking');
  assert.ok(rt.camera.x > 0, 'camera scrolled');
  steps(rt, 30);
  assert.equal(hero.anim.name, 'Stopped');
});

test('sample: jumping plays the jump sound once and lands again', () => {
  const rt = toLevel();
  const hero = one(rt, 'Hero');
  rt.input.keyDown('Space');
  steps(rt, 10);
  assert.ok(hero.y < 190, `hero rose to ${hero.y}`);
  assert.equal(rt.sounds.filter((s) => s === 'Jump').length, 1);
  rt.input.keyUp('Space');
  steps(rt, 80);
  assert.equal(hero.y, 208);
  assert.ok(hero.mv.onGround);
});

test('sample: touching a spark scores 10 and removes it', () => {
  const rt = toLevel();
  const hero = one(rt, 'Hero');
  const before = count(rt, 'Spark');
  hero.x = 724;
  hero.y = 208;
  rt.step();
  assert.equal(count(rt, 'Spark'), before - 1);
  assert.equal(rt.getGlobal('Score'), 10);
  assert.equal(one(rt, 'Score').value, 10);
  assert.ok(rt.sounds.includes('Spark'));
});

test('sample: landing on a gloomling squashes it and bounces the hero', () => {
  const rt = toLevel();
  const hero = one(rt, 'Hero');
  const g = rt.instancesOf(rt.defByRef('Gloomling').id).find((i) => i.x > 800);
  hero.x = g.x;
  hero.y = g.y - 13;
  hero.mv.onGround = false;
  hero.mv.vy = 120;
  steps(rt, 2);
  assert.ok(g.dead, 'gloomling destroyed');
  assert.equal(rt.getGlobal('Score'), 50);
  assert.equal(hero.values.A, 1);
  assert.ok(hero.mv.vy < 0, 'hero bounced up');
  assert.equal(rt.getGlobal('Lives'), 3);
});

test('sample: walking into a gloomling costs a life and restarts the level', () => {
  const rt = toLevel();
  const hero = one(rt, 'Hero');
  const g = rt.instancesOf(rt.defByRef('Gloomling').id).find((i) => i.x < 300);
  hero.x = g.x - 20;
  rt.input.keyDown('ArrowRight');
  for (let i = 0; i < 60 && rt.getGlobal('Lives') === 3; i++) rt.step();
  rt.input.keyUp('ArrowRight');
  assert.equal(rt.getGlobal('Lives'), 2);
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Meadow');
  assert.equal(one(rt, 'Hero').x, 40, 'level restarted');
  assert.equal(one(rt, 'Lives').value, 2);
});

test('sample: falling into a pit costs a life; no lives left means game over', () => {
  const rt = toLevel();
  for (let life = 3; life >= 1; life--) {
    const hero = one(rt, 'Hero');
    hero.x = 344;
    hero.y = 200;
    steps(rt, 60);
    assert.equal(rt.getGlobal('Lives'), life - 1);
  }
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Game Over');
  press(rt, 'Space');
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Title');
  steps(rt, 2);
  assert.equal(rt.getGlobal('Lives'), 3);
});

test('sample: climbing the ladder reaches the high plank', () => {
  const rt = toLevel();
  const hero = one(rt, 'Hero');
  hero.x = 568;
  rt.input.keyDown('ArrowUp');
  steps(rt, 120);
  rt.input.keyUp('ArrowUp');
  steps(rt, 30);
  assert.equal(hero.y, 112, `hero stands on the high plank (y ${hero.y})`);
  assert.ok(hero.mv.onGround);
});

test('sample: reaching the lantern lights it and moves on to the win screen', () => {
  const rt = toLevel();
  const hero = one(rt, 'Hero');
  hero.x = 916;
  rt.input.keyDown('ArrowRight');
  steps(rt, 20);
  rt.input.keyUp('ArrowRight');
  assert.equal(one(rt, 'Lantern').anim.name, 'Lit');
  assert.ok(rt.sounds.includes('Lantern lit'));
  steps(rt, 80);
  assert.equal(rt.frame.name, 'Lantern Lit');
  steps(rt, 1);
  assert.equal(one(rt, 'Score line').text, 'Final score: 0');
});

test('sample: no runtime errors over a long idle run of every frame', () => {
  const rt = boot();
  for (let f = 0; f < rt.project.frames.length; f++) {
    rt.start(f);
    steps(rt, 300);
  }
  assert.deepEqual(rt.logs.filter(([l]) => l === 'error'), []);
});
