// The starter template is a complete little game: title, a level with pickups, a pit and a goal, and an end screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Runtime, normalizeProject } from '../src/runtime/index.js';

const raw = JSON.parse(readFileSync(new URL('../public/samples/starter.json', import.meta.url), 'utf8'));

function boot() {
  const project = normalizeProject(JSON.parse(JSON.stringify(raw)));
  const logs = [];
  const sounds = [];
  const rt = new Runtime(project, { seed: 3, hooks: { log: (l, m) => logs.push([l, m]), sound: (id) => sounds.push(project.assets.sounds[id].name) } });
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

function toLevel() {
  const rt = boot();
  steps(rt, 3);
  press(rt, 'Space');
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Level 1');
  return rt;
}

test('starter: has the expected frames, layers and globals', () => {
  assert.deepEqual(raw.frames.map((f) => f.name), ['Title', 'Level 1', 'End']);
  assert.deepEqual(raw.frames[1].layers.map((l) => l.name), ['Background', 'Main', 'HUD']);
  assert.deepEqual(raw.globals.values.map((g) => g.name), ['Score', 'Lives']);
});

test('starter: the player runs, collects a coin and the score shows it', () => {
  const rt = toLevel();
  const pl = one(rt, 'Player');
  steps(rt, 10);
  assert.equal(pl.y, 208);
  const coin = all(rt, 'Coin').find((c) => c.x === 156);
  pl.x = coin.x;
  pl.y = coin.y + 6;
  steps(rt, 2);
  assert.equal(rt.getGlobal('Score'), 10);
  assert.equal(one(rt, 'Score').value, 10);
  assert.ok(rt.sounds.includes('Coin'));
  assert.deepEqual(errors(rt), []);
});

test('starter: falling into the pit costs a life; the goal ends the level', () => {
  const rt = toLevel();
  const pl = one(rt, 'Player');
  pl.x = 384;
  steps(rt, 90);
  assert.equal(rt.getGlobal('Lives'), 2);
  assert.equal(rt.frame.name, 'Level 1');
  const goal = one(rt, 'Goal');
  one(rt, 'Player').x = goal.x;
  steps(rt, 3);
  assert.equal(rt.frame.name, 'End');
  steps(rt, 2);
  assert.equal(one(rt, 'End text').text, 'Level complete!');
  press(rt, 'Space');
  steps(rt, 2);
  assert.equal(rt.frame.name, 'Title');
  assert.deepEqual(errors(rt), []);
});
