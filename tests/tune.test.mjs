// Tune while it runs (1.7), the pure part: which numbers can be tuned, the Platform presets, live apply to a running
// game (project copy and live copies, including cached top speeds) and the change list Keep commits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry, newProject, newObjectDef, newFrame } from '../src/runtime/index.js';
import { Runtime } from '../src/runtime/runtime.js';
import { deepClone } from '../src/runtime/util.js';
import {
  PLATFORM_PRESETS, PRESET_KEYS, presetValues, matchingPreset, tunableFields, tunableObjects, movementConf, clampField,
  applyLive, tuneChanges, applyToProject, jumpHeight,
} from '../src/editor/tune-core.js';

test('tune: fields are the number settings with a range, for every movement that has some', () => {
  const keys = tunableFields('platform').map((f) => f.key);
  for (const k of ['speed', 'accel', 'decel', 'gravity', 'jump', 'maxFall']) assert.ok(keys.includes(k), k);
  assert.deepEqual(tunableFields('static'), []);
  assert.deepEqual(tunableFields('nope'), []);
  for (const f of tunableFields('racecar')) assert.ok(f.max > f.min && f.label);
  assert.ok(tunableFields('bouncing').some((f) => f.key === 'speed'));
});

test('tune: Platform presets cover the same keys and stay inside the ranges', () => {
  const fields = Object.fromEntries(tunableFields('platform').map((f) => [f.key, f]));
  assert.deepEqual(PLATFORM_PRESETS.map((p) => p.name), ['Default', 'Floaty', 'Snappy', 'Heavy']);
  for (const p of PLATFORM_PRESETS) {
    const v = presetValues('platform', p.id);
    assert.deepEqual(Object.keys(v).sort(), [...PRESET_KEYS].sort(), p.id);
    for (const [k, x] of Object.entries(v)) assert.ok(x >= fields[k].min && x <= fields[k].max, `${p.id}.${k}`);
    assert.equal(matchingPreset('platform', { ...movementConf({ movement: { type: 'platform' } }), ...v }), p.id);
  }
  const d = registry.movements.get('platform').defaults();
  assert.deepEqual(presetValues('platform', 'default'), Object.fromEntries(PRESET_KEYS.map((k) => [k, d[k]])));
  assert.equal(presetValues('eightdir', 'floaty'), null);
  assert.equal(matchingPreset('platform', { ...d, jump: 51 }), '');
  // The feel is what the names say: Floaty hangs longer, Heavy jumps lower than the default.
  const fl = presetValues('platform', 'floaty');
  const hv = presetValues('platform', 'heavy');
  assert.ok(fl.gravity < d.gravity && jumpHeight(hv) < jumpHeight(d));
});

test('tune: jump height follows the Platform units', () => {
  assert.equal(jumpHeight({ jump: 50, gravity: 20 }), Math.round((600 * 600) / (2 * 1500)));
  assert.equal(jumpHeight({ jump: 50, gravity: 0 }), null);
});

test('tune: tunable objects, clamping and change lists', () => {
  const p = newProject('T');
  const a = newObjectDef('active', 'Hero');
  a.movement = { type: 'platform', jump: 70 };
  const b = newObjectDef('active', 'Wall');
  const c = newObjectDef('active', 'Ball');
  c.movement = { type: 'bouncing' };
  for (const d of [a, b, c]) p.objects[d.id] = d;
  assert.deepEqual(tunableObjects(p).map((o) => o.name), ['Ball', 'Hero']);
  assert.equal(tunableObjects(p).find((o) => o.name === 'Hero').movementName, registry.movements.get('platform').name);
  const conf = movementConf(a);
  assert.equal(conf.jump, 70);
  assert.equal(conf.gravity, registry.movements.get('platform').defaults().gravity);
  const f = tunableFields('platform').find((x) => x.key === 'jump');
  assert.equal(clampField(f, 140), f.max);
  assert.equal(clampField(f, -3), f.min);
  assert.equal(clampField(f, '41.6'), 42);
  assert.equal(clampField(f, 'abc'), f.min);
  assert.deepEqual(tuneChanges({ jump: 70, gravity: 20 }, { jump: 70, gravity: 25 }), { gravity: 25 });
  assert.deepEqual(tuneChanges({ jump: 70 }, { jump: 70 }), {});
  assert.ok(applyToProject(p, a.id, { gravity: 25 }));
  assert.deepEqual(a.movement, { type: 'platform', jump: 70, gravity: 25 });
  assert.equal(applyToProject(p, 'missing', { gravity: 1 }), false);
});

test('tune: live apply changes the running copies (and their cached top speed), not the editor project', () => {
  const p = newProject('T');
  const hero = newObjectDef('active', 'Hero');
  hero.movement = { type: 'platform' };
  const ball = newObjectDef('active', 'Ball');
  ball.movement = { type: 'bouncing', speed: 20 };
  p.objects[hero.id] = hero;
  p.objects[ball.id] = ball;
  const f = p.frames[0] || newFrame('One');
  if (!p.frames.length) p.frames.push(f);
  f.instances = [
    { id: 'i1', objectId: hero.id, x: 10, y: 10, layer: 0 },
    { id: 'i2', objectId: hero.id, x: 50, y: 10, layer: 0 },
    { id: 'i3', objectId: ball.id, x: 90, y: 10, layer: 0 },
  ];
  const editorCopy = deepClone(p);
  const rt = new Runtime(deepClone(p), { headless: true });
  rt.start(0);
  const heroes = rt.instances.filter((i) => i.def.id === hero.id);
  assert.equal(heroes.length, 2);
  const n = applyLive(rt, hero.id, { jump: 80, speed: 70 });
  assert.equal(n, 2);
  for (const i of heroes) {
    assert.equal(i.mvConf.jump, 80);
    assert.equal(i.mvConf.speed, 70);
    if (i.mv && 'max' in i.mv) assert.equal(i.mv.max, 70);
  }
  assert.equal(rt.project.objects[hero.id].movement.jump, 80);
  assert.equal(p.objects[hero.id].movement.jump, undefined, 'the editor project is untouched');
  assert.deepEqual(p, editorCopy);
  const b = rt.instances.find((i) => i.def.id === ball.id);
  applyLive(rt, ball.id, { speed: 40 });
  assert.equal(b.speed, 40);
  assert.equal(applyLive(rt, 'missing', { speed: 1 }), 0);
  // A restart keeps the tuned numbers (they live in the running project).
  rt.instances = null;
  rt.start(0);
  assert.ok(rt.instances.filter((i) => i.def.id === hero.id).every((i) => i.mvConf.jump === 80));
});
