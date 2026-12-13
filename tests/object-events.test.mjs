// Object events (1.5): each object's own event sheet, run once per live copy with "Self" meaning that copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, place, run, steps, ev, C, A, newGroup, inst } from './helpers.mjs';
import { SELF_REF, normalizeProject, eventHolders, newObjectGroup } from '../src/runtime/index.js';

const S = SELF_REF;

test('object events run once per copy with Self meaning that copy', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  for (let i = 0; i < 3; i++) place(p, enemy, 100 + i * 100, 100);
  // Each copy moves itself right by 1 every tick.
  enemy.events = [ev([C('system', 'always')], [A(S, 'move_by', { dx: '1', dy: '0' })])];
  const rt = steps(run(p), 10);
  assert.deepEqual(inst(rt, enemy).map((i) => i.x), [110, 210, 310]);
  assert.equal(rt.logs.length, 0, JSON.stringify(rt.logs));
});

test('Self conditions pick only the running copy, so copies act independently', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 50, 100);
  place(p, enemy, 400, 100);
  place(p, enemy, 500, 100);
  // A copy right of x=300 marks itself (value A = 1); the other one stays 0.
  enemy.events = [ev([C(S, 'compare_x', { op: '>', v: '300' })], [A(S, 'set_value', { letter: 'A', v: '1' })])];
  const rt = steps(run(p), 1);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A || 0), [0, 1, 1]);
});

test('alterable values, texts and flags are per copy', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy', { values: { A: 5 } });
  enemy.strings = { A: 'hi' };
  const a = place(p, enemy, 10, 10);
  place(p, enemy, 200, 10);
  enemy.events = [ev([C(S, 'compare_x', { op: '<', v: '100' })], [
    A(S, 'add_value', { letter: 'A', v: '10' }),
    A(S, 'set_string', { letter: 'A', v: '"left"' }),
    A(S, 'flag_on', { flag: '3' }),
  ])];
  const rt = steps(run(p), 1);
  const [left, right] = inst(rt, enemy);
  assert.equal(left.values.A, 15);
  assert.equal(right.values.A, 5);
  assert.equal(left.strings.A, 'left');
  assert.equal(right.strings.A, 'hi');
  assert.ok(left.flagBits & (1 << 3));
  assert.ok(!(right.flagBits & (1 << 3)));
  assert.ok(a);
});

test('expressions inside object events: X("Self"), Value("Self"), the object name means Self, Count("Self") is 1', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }, { name: 'C', value: 0 }];
  const enemy = addObject(p, 'active', 'Enemy', { values: { A: 0 } });
  place(p, enemy, 30, 10);
  place(p, enemy, 70, 10);
  enemy.events = [ev([C('system', 'always')], [
    A(S, 'set_value', { letter: 'A', v: 'X("Self") + Value("Self", "A")' }),
    A('system', 'add_global', { g: 'N', v: 'X("Enemy")' }),
    A('system', 'set_global', { g: 'C', v: 'Count("Self") * 100 + Count("Enemy")' }),
  ])];
  const rt = steps(run(p), 1);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A), [30, 70]);
  assert.equal(rt.getGlobal('C'), 102);
  // X("Enemy") outside a Self line is the first picked or first live copy (30), once per copy.
  assert.equal(rt.getGlobal('N'), 60);
});

test('Instance ID tells copies apart and stays the same for a copy', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  for (let i = 0; i < 4; i++) place(p, enemy, i * 50, 10);
  enemy.events = [ev([C('system', 'always')], [A(S, 'set_value', { letter: 'B', v: 'InstanceID("Self")' })])];
  const rt = steps(run(p), 2);
  const ids = inst(rt, enemy).map((i) => i.values.B);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(ids, inst(rt, enemy).map((i) => i.uid));
  assert.ok(ids.every((n) => n > 0));
  assert.equal(rt.num('InstanceID("Enemy")'), ids[0]);
});

test('Every N seconds keeps a timer per copy', () => {
  const p = makeProject({ fps: 60 });
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  place(p, enemy, 60, 10);
  enemy.events = [ev([C('timer', 'every', { seconds: '0.5' })], [A(S, 'add_value', { letter: 'A', v: '1' })])];
  const rt = steps(run(p), 60);
  // With one shared timer only the first copy would count; each copy counts twice in one second.
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A), [2, 2]);
});

test('Only once while true is per copy', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  place(p, enemy, 400, 10);
  enemy.events = [ev([C(S, 'compare_x', { op: '<', v: '600' }), C('system', 'once')], [
    A(S, 'add_value', { letter: 'A', v: '1' }),
    A(S, 'move_by', { dx: '100', dy: '0' }),
  ])];
  const rt = steps(run(p), 10);
  // Each copy fires once (it stays left of 600 after one move only for the first copy, which keeps waiting).
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A), [1, 1]);
});

test('Restrict actions is per copy', () => {
  const p = makeProject({ fps: 10 });
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  place(p, enemy, 60, 10);
  enemy.events = [ev([C('system', 'always'), C('system', 'restrict', { seconds: '1' })], [A(S, 'add_value', { letter: 'A', v: '1' })])];
  const rt = steps(run(p), 10); // one second: each copy runs on tick 1 only
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A), [1, 1]);
});

test('Self collides with another object picks only that pair', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy', { size: [20, 20] });
  const wall = addObject(p, 'active', 'Wall', { size: [20, 20] });
  place(p, enemy, 100, 100);
  place(p, enemy, 300, 100);
  place(p, wall, 140, 100);
  enemy.events = [
    ev([C('system', 'always')], [A(S, 'move_by', { dx: '5', dy: '0' })]),
    ev([C(S, 'collides', { other: wall.id })], [A(S, 'set_value', { letter: 'A', v: '1' }), A(wall.id, 'set_value', { letter: 'A', v: '7' })]),
  ];
  const rt = steps(run(p), 10);
  const [near, far] = inst(rt, enemy);
  assert.equal(near.values.A, 1);
  assert.equal(far.values.A || 0, 0);
  assert.equal(inst(rt, wall)[0].values.A, 7);
});

test('Self collides with its own object: enemies bumping into other enemies', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy', { size: [20, 20] });
  place(p, enemy, 100, 100);
  place(p, enemy, 110, 100); // overlapping from the start
  place(p, enemy, 400, 100);
  enemy.events = [ev([C(S, 'overlaps', { other: enemy.id })], [A(S, 'add_value', { letter: 'A', v: '1' })])];
  const rt = steps(run(p), 1);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A || 0), [1, 1, 0]);
});

test('a copy that destroys itself skips the rest of its events; new copies wait a tick', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const enemy = addObject(p, 'active', 'Enemy');
  const spark = addObject(p, 'active', 'Spark');
  place(p, enemy, 10, 10);
  place(p, enemy, 300, 10);
  enemy.events = [
    ev([C(S, 'compare_x', { op: '<', v: '100' })], [A(S, 'destroy')]),
    ev([C('system', 'always')], [A('system', 'add_global', { g: 'N', v: '1' })]),
  ];
  spark.events = [ev([C('system', 'always')], [A(S, 'add_value', { letter: 'A', v: '1' })])];
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('create', 'create_object', { object: spark.id, x: '0', y: '0' })]));
  const rt = steps(run(p), 3);
  assert.equal(rt.getGlobal('N'), 3); // only the right-hand copy counted
  assert.equal(inst(rt, enemy).length, 1);
  // Created by frame events on tick 1, the spark runs its own events on ticks 1..3.
  assert.equal(inst(rt, spark)[0].values.A, 3);
});

test('run order: frame events first, then objects in project order, copies in creation order', () => {
  const p = makeProject();
  p.globals.strings = [{ name: 'L', value: '' }];
  const a = addObject(p, 'active', 'Alpha');
  const b = addObject(p, 'active', 'Beta');
  place(p, b, 1, 0);
  place(p, a, 2, 0);
  place(p, b, 3, 0);
  const log = (who) => A('system', 'set_global_string', { g: 'L', v: `GlobalText("L") + "${who}"` });
  p.frames[0].events.push(ev([C('system', 'always')], [log('F')]));
  a.events = [ev([C('system', 'always')], [A('system', 'set_global_string', { g: 'L', v: 'GlobalText("L") + "a" + Str(X("Self"))' })])];
  b.events = [ev([C('system', 'always')], [A('system', 'set_global_string', { g: 'L', v: 'GlobalText("L") + "b" + Str(X("Self"))' })])];
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobalString('L'), 'Fa2b1b3');
});

test('object events keep working when the object has no copies, and groups in a sheet can be turned off', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const enemy = addObject(p, 'active', 'Enemy');
  const ghost = addObject(p, 'active', 'Ghost');
  place(p, enemy, 10, 10);
  const g = newGroup('Moving');
  g.events = [ev([C('system', 'always')], [A('system', 'add_global', { g: 'N', v: '1' })])];
  enemy.events = [g, ev([C('system', 'always')], [A('system', 'deactivate_group', { group: g.id })])];
  ghost.events = [ev([C('system', 'always')], [A('system', 'add_global', { g: 'N', v: '100' })])];
  const rt = steps(run(p), 5);
  assert.equal(rt.getGlobal('N'), 1); // ran once, then the group went off; Ghost has no copies so never runs
});

test('errors in object events name the object and its event number', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  enemy.events = [
    ev([C('system', 'always')], []),
    ev([C('system', 'always')], [A(S, 'set_x', { v: 'Nope(' })]),
  ];
  const rt = steps(run(p), 1);
  assert.ok(rt.logs.some(([, m]) => m.startsWith('Enemy events, event 2:')), JSON.stringify(rt.logs));
});

test('"Self" outside an object\'s own events reports a plain error', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'N', v: 'X("Self")' })]));
  const rt = steps(run(p), 1);
  assert.ok(rt.logs.some(([, m]) => /Self" only works in an object's own events/.test(m)), JSON.stringify(rt.logs));
});

test('On loop in object events: started by the copy itself, it runs for that copy; started elsewhere, for every copy', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  place(p, enemy, 20, 10);
  enemy.events = [
    ev([C('system', 'start_of_frame')], [A('system', 'start_loop', { name: '"own"', times: '3' })]),
    ev([C('system', 'on_loop', { name: '"own"' })], [A(S, 'add_value', { letter: 'A', v: '1' })]),
    ev([C('system', 'on_loop', { name: '"all"' })], [A(S, 'add_value', { letter: 'B', v: '1' })]),
  ];
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'start_loop', { name: '"all"', times: '2' })]));
  const rt = steps(run(p), 2);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A), [3, 3]);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.B), [2, 2]);
  assert.equal(rt.logs.length, 0, JSON.stringify(rt.logs));
});

// ---------------------------------------------------------------- For each and frame-level independence

test('For each runs the rest of the event once per copy, with only that copy picked', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const enemy = addObject(p, 'active', 'Enemy');
  for (let i = 0; i < 4; i++) place(p, enemy, 10 + i * 100, 10);
  // Each turn: the copy gets the running count as its value, so every copy ends up different.
  p.frames[0].events.push(ev([C('system', 'start_of_frame'), C('system', 'for_each', { object: enemy.id })], [
    A('system', 'add_global', { g: 'N', v: '1' }),
    A(enemy.id, 'set_value', { letter: 'A', v: 'N' }),
  ]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('N'), 4);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A), [1, 2, 3, 4]);
});

test('For each re-tests later conditions for every copy and keeps the earlier picking', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const enemy = addObject(p, 'active', 'Enemy');
  for (let i = 0; i < 5; i++) place(p, enemy, i * 100, 10); // x = 0, 100, 200, 300, 400
  p.frames[0].events.push(ev([
    C(enemy.id, 'compare_x', { op: '>', v: '50' }), // picks four
    C('system', 'for_each', { object: enemy.id }),
    C('system', 'compare_values', { a: 'X("Enemy")', op: '<', b: '350' }), // per copy
  ], [A(enemy.id, 'set_value', { letter: 'A', v: '1' }), A('system', 'add_global', { g: 'N', v: '1' })]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('N'), 3);
  assert.deepEqual(inst(rt, enemy).map((i) => i.values.A || 0), [0, 1, 1, 1, 0]);
});

test('For each works through an object group', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const g = newObjectGroup('Enemies');
  p.objectGroups = [g];
  const a = addObject(p, 'active', 'Bat');
  const b = addObject(p, 'active', 'Rat');
  a.groups = [g.id];
  b.groups = [g.id];
  place(p, a, 0, 0);
  place(p, b, 10, 0);
  place(p, b, 20, 0);
  p.frames[0].events.push(ev([C('system', 'start_of_frame'), C('system', 'for_each', { object: g.id })], [
    A('system', 'add_global', { g: 'N', v: '1' }),
    A(g.id, 'set_value', { letter: 'A', v: 'N' }),
  ]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('N'), 3);
  assert.deepEqual([...inst(rt, a), ...inst(rt, b)].map((i) => i.values.A), [1, 2, 3]);
});

test('frame events: a condition that picks copies makes the actions touch only those copies', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  const player = addObject(p, 'active', 'Player', { size: [20, 20] });
  for (let i = 0; i < 4; i++) place(p, enemy, 50 + i * 100, 50);
  place(p, player, 150, 50);
  p.frames[0].events.push(ev([C(enemy.id, 'compare_x', { op: '>=', v: '250' })], [A(enemy.id, 'set_value', { letter: 'A', v: '1' })]));
  p.frames[0].events.push(ev([C(enemy.id, 'overlaps', { other: player.id })], [A(enemy.id, 'set_value', { letter: 'B', v: '1' })]));
  p.frames[0].events.push(ev([C(enemy.id, 'pick_random')], [A(enemy.id, 'add_value', { letter: 'C', v: '1' })]));
  const rt = steps(run(p), 1);
  const list = inst(rt, enemy);
  assert.deepEqual(list.map((i) => i.values.A || 0), [0, 0, 1, 1]);
  assert.deepEqual(list.map((i) => i.values.B || 0), [0, 1, 0, 0]);
  assert.equal(list.reduce((n, i) => n + (i.values.C || 0), 0), 1);
});

// ---------------------------------------------------------------- the file

test('backward compatible: projects without object events load and run unchanged; empty sheets are dropped', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  const before = JSON.stringify(p);
  normalizeProject(p);
  assert.equal(JSON.stringify(p), before);
  assert.equal('events' in enemy, false);
  enemy.events = [];
  normalizeProject(p);
  assert.equal('events' in enemy, false);
  const rt = steps(run(p), 3);
  assert.equal(rt.logs.length, 0);
});

test('object events survive a save and load and get missing ids filled in', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  place(p, enemy, 10, 10);
  enemy.events = [{ type: 'event', conditions: [{ objectId: 'system', code: 'always' }], actions: [{ objectId: S, code: 'move_by', params: { dx: '2', dy: '0' } }] }];
  const loaded = normalizeProject(JSON.parse(JSON.stringify(p)));
  const sheet = loaded.objects[enemy.id].events;
  assert.equal(sheet.length, 1);
  assert.ok(sheet[0].id && sheet[0].conditions[0].id && sheet[0].actions[0].id);
  assert.equal(sheet[0].enabled, true);
  const rt = steps(run(loaded), 5);
  assert.equal(rt.instancesOf(enemy.id)[0].x, 20);
  const holders = eventHolders(loaded);
  assert.deepEqual(holders.map((h) => h.kind), ['frame', 'object']);
});
