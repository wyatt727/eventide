// Tests for the 1.1 additions: flags, spread value, restrict actions, loops, fades, flash, timed destroy,
// particle sprays, display shake, Race Car movement, new expression functions and friendlier error messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, place, run, steps, ev, C, A, newGroup, inst } from './helpers.mjs';
import { closestName, editDistance } from '../src/runtime/util.js';

const G = (p) => (name, value = 0) => p.globals.values.push({ name, value });
const group = (name, events) => Object.assign(newGroup(name), { events });

test('flags: turn on, off, toggle, test and read with Flag()', () => {
  const p = makeProject();
  G(p)('F3');
  G(p)('Hit');
  const box = addObject(p, 'active', 'Box');
  place(p, box, 100, 100);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(box.id, 'flag_on', { flag: '3' }), A(box.id, 'flag_toggle', { flag: '31' })]));
  p.frames[0].events.push(ev([C(box.id, 'flag_is_on', { flag: '3' })], [A('system', 'add_global', { g: 'Hit', v: '1' })]));
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'F3', v: 'Flag("Box", 3) * 10 + Flag("Box", 31)' })]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('F3'), 11);
  assert.equal(rt.getGlobal('Hit'), 1);
  const b = inst(rt, box)[0];
  // Flag 31 is the sign bit of the mask: toggling it back must clear it.
  p.frames[0].events.push(ev([C('system', 'always')], [A(box.id, 'flag_off', { flag: '3' })]));
  rt.registry.actions.get('flag_toggle').apply(rt, b, { flag: '31' }, null);
  rt.registry.actions.get('flag_off').apply(rt, b, { flag: '3' }, null);
  assert.equal(b.flagBits, 0);
});

test('negated flag condition picks the copies whose flag is off', () => {
  const p = makeProject();
  const box = addObject(p, 'active', 'Box', { values: { A: 0 } });
  place(p, box, 100, 100);
  place(p, box, 200, 100);
  p.frames[0].events.push(ev([C('system', 'start_of_frame'), C(box.id, 'compare_x', { op: '>', v: '150' })], [A(box.id, 'flag_on', { flag: '0' })]));
  p.frames[0].events.push(ev([C(box.id, 'flag_is_on', { flag: '0' }, true)], [A(box.id, 'set_value', { letter: 'A', v: '7' })]));
  const rt = steps(run(p), 1);
  const list = inst(rt, box).sort((a, b) => a.x - b.x);
  assert.deepEqual(list.map((i) => i.values.A), [7, 0]);
});

test('spread a value numbers the selected copies in order', () => {
  const p = makeProject();
  const box = addObject(p, 'active', 'Box');
  for (const x of [10, 20, 30, 40]) place(p, box, x, 10);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(box.id, 'spread_value', { letter: 'B', start: '5', step: '10' })]));
  const rt = steps(run(p), 1);
  assert.deepEqual(inst(rt, box).map((i) => i.values.B), [5, 15, 25, 35]);
});

test('restrict actions waits the given time between runs', () => {
  const p = makeProject({ fps: 60 });
  G(p)('N');
  p.frames[0].events.push(ev([C('system', 'always'), C('system', 'restrict', { seconds: '0.5' })], [A('system', 'add_global', { g: 'N', v: '1' })]));
  const rt = steps(run(p), 120); // 2 seconds: ticks 1, 31, 61, 91
  assert.equal(rt.getGlobal('N'), 4);
});

test('restrict actions only starts its wait when the other conditions are true', () => {
  const p = makeProject({ fps: 60 });
  G(p)('N');
  p.frames[0].events.push(ev([C('input', 'key_down', { key: 'KeyX' }), C('system', 'restrict', { seconds: '1' })], [A('system', 'add_global', { g: 'N', v: '1' })]));
  const rt = steps(run(p), 30);
  assert.equal(rt.getGlobal('N'), 0);
  rt.input.keyDown('KeyX');
  steps(rt, 1);
  assert.equal(rt.getGlobal('N'), 1);
});

test('loops: start a loop runs its On loop events N times with LoopIndex', () => {
  const p = makeProject();
  G(p)('Sum');
  G(p)('Turns');
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'start_loop', { name: '"add"', times: '5' })]));
  p.frames[0].events.push(ev([C('system', 'on_loop', { name: '"add"' })], [
    A('system', 'add_global', { g: 'Sum', v: 'LoopIndex("add")' }),
    A('system', 'add_global', { g: 'Turns', v: '1' }),
  ]));
  const rt = steps(run(p), 3);
  assert.equal(rt.getGlobal('Turns'), 5); // only during the loop, never on normal ticks
  assert.equal(rt.getGlobal('Sum'), 0 + 1 + 2 + 3 + 4);
});

test('loops: nested loops build a grid of objects; names ignore case', () => {
  const p = makeProject();
  const brick = addObject(p, 'active', 'Brick');
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'start_loop', { name: '"Row"', times: '3' })]));
  p.frames[0].events.push(ev([C('system', 'on_loop', { name: '"row"' })], [A('system', 'start_loop', { name: '"col"', times: '4' })]));
  p.frames[0].events.push(ev([C('system', 'on_loop', { name: '"col"' })], [
    A('create', 'create_object', { object: brick.id, x: '100 + LoopIndex("col") * 40', y: '50 + LoopIndex("row") * 20', layer: '0' }),
  ]));
  const rt = steps(run(p), 1);
  const list = inst(rt, brick);
  assert.equal(list.length, 12);
  assert.deepEqual([...new Set(list.map((b) => b.y))].sort((a, b) => a - b), [50, 70, 90]);
  assert.deepEqual([...new Set(list.map((b) => b.x))].sort((a, b) => a - b), [100, 140, 180, 220]);
});

test('loops: stop a loop ends it early; loops inside an inactive group are skipped', () => {
  const p = makeProject();
  G(p)('Turns');
  G(p)('Off');
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'start_loop', { name: '"find"', times: '100' })]));
  p.frames[0].events.push(ev([C('system', 'on_loop', { name: '"find"' })], [A('system', 'add_global', { g: 'Turns', v: '1' })]));
  p.frames[0].events.push(ev([C('system', 'on_loop', { name: '"find"' }), C('system', 'compare_values', { a: 'LoopIndex()', op: '=', b: '6' })], [A('system', 'stop_loop', { name: '"find"' })]));
  const g = group('Sleeping', [ev([C('system', 'on_loop', { name: '"find"' })], [A('system', 'add_global', { g: 'Off', v: '1' })])]);
  g.active = false;
  p.frames[0].events.push(g);
  const rt = steps(run(p), 2);
  assert.equal(rt.getGlobal('Turns'), 7);
  assert.equal(rt.getGlobal('Off'), 0);
});

test('loops: a huge count is capped and reported, not frozen', () => {
  const p = makeProject();
  G(p)('Turns');
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'start_loop', { name: '"big"', times: '1e9' })]));
  p.frames[0].events.push(ev([C('system', 'on_loop', { name: '"big"' })], [A('system', 'add_global', { g: 'Turns', v: '1' })]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('Turns'), 100000);
  assert.ok(rt.logs.some(([l, m]) => l === 'error' && /at most 100000/.test(m)), JSON.stringify(rt.logs));
});

test('fade out lowers the opacity and destroys at the end; fade in goes the other way', () => {
  const p = makeProject({ fps: 60 });
  const ghost = addObject(p, 'active', 'Ghost');
  const lamp = addObject(p, 'active', 'Lamp');
  place(p, ghost, 50, 50);
  place(p, lamp, 90, 50);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(ghost.id, 'fade_out', { seconds: '1', destroy: true }), A(lamp.id, 'fade_in', { seconds: '0.5' })]));
  const rt = steps(run(p), 31);
  const g = inst(rt, ghost)[0];
  assert.ok(g.alpha > 0.4 && g.alpha < 0.6, String(g.alpha));
  assert.equal(inst(rt, lamp)[0].alpha, 1);
  steps(rt, 31);
  assert.equal(inst(rt, ghost).length, 0);
});

test('fade to an opacity stops there and keeps the object', () => {
  const p = makeProject({ fps: 60 });
  const box = addObject(p, 'active', 'Box');
  place(p, box, 50, 50);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(box.id, 'fade_to', { v: '25', seconds: '0.25' })]));
  const rt = steps(run(p), 40);
  const b = inst(rt, box)[0];
  assert.equal(b.alpha, 0.25);
  assert.ok(!b.dead);
});

test('flash blinks the object for the given time, then shows it again', () => {
  const p = makeProject({ fps: 60 });
  G(p)('Flashing');
  const hero = addObject(p, 'active', 'Hero');
  place(p, hero, 50, 50);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(hero.id, 'flash', { seconds: '1', interval: '0.1' })]));
  p.frames[0].events.push(ev([C(hero.id, 'is_flashing')], [A('system', 'set_global', { g: 'Flashing', v: 'Ticks' })]));
  const rt = run(p);
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    rt.step();
    seen.add(!!inst(rt, hero)[0].flashHidden);
  }
  assert.deepEqual([...seen].sort(), [false, true]);
  steps(rt, 20);
  const h = inst(rt, hero)[0];
  assert.equal(h.flashHidden, false);
  assert.ok(h.visible);
  assert.ok(rt.getGlobal('Flashing') >= 59 && rt.getGlobal('Flashing') <= 61, String(rt.getGlobal('Flashing')));
});

test('destroy after a delay', () => {
  const p = makeProject({ fps: 60 });
  const box = addObject(p, 'active', 'Box');
  place(p, box, 50, 50);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(box.id, 'destroy_after', { seconds: '0.5' })]));
  const rt = steps(run(p), 29);
  assert.equal(inst(rt, box).length, 1);
  steps(rt, 3);
  assert.equal(inst(rt, box).length, 0);
});

test('spray creates moving copies that fade out and disappear', () => {
  const p = makeProject({ fps: 60 });
  const pot = addObject(p, 'active', 'Pot');
  const spark = addObject(p, 'active', 'Spark', { size: [4, 4] });
  place(p, pot, 200, 200);
  p.frames[0].events.push(ev([C('input', 'key_pressed', { key: 'Space' })], [
    A(pot.id, 'spray', { object: spark.id, count: '10', speed: '50', life: '0.5' }),
    A(spark.id, 'set_value', { letter: 'A', v: '1' }), // created copies become the selection
  ]));
  const rt = run(p);
  rt.input.keyDown('Space');
  steps(rt, 1);
  let list = inst(rt, spark);
  assert.equal(list.length, 10);
  assert.ok(list.every((s) => s.values.A === 1));
  steps(rt, 12);
  list = inst(rt, spark);
  assert.ok(list.some((s) => Math.hypot(s.x - 200, s.y - 200) > 5), 'sparks move away');
  assert.ok(list.every((s) => s.alpha < 1));
  steps(rt, 30);
  assert.equal(inst(rt, spark).length, 0);
});

test('shake moves the view for a while, then settles at zero', () => {
  const p = makeProject({ fps: 60 });
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('frame', 'shake', { seconds: '0.3', strength: '5' })]));
  const rt = run(p);
  let moved = false;
  for (let i = 0; i < 15; i++) {
    rt.step();
    assert.ok(Math.abs(rt.shakeX) <= 5 && Math.abs(rt.shakeY) <= 5);
    if (rt.shakeX || rt.shakeY) moved = true;
  }
  assert.ok(moved);
  steps(rt, 10);
  assert.deepEqual([rt.shakeX, rt.shakeY, rt.shake], [0, 0, null]);
});

test('race car: Up drives forward, Left steers, Down brakes, walls stop it', () => {
  const p = makeProject({ fps: 60 });
  const car = addObject(p, 'active', 'Car', { movement: { type: 'racecar', speed: 50, accel: 60, decel: 20, brake: 80, turn: 60, reverse: true, rotate: true, player: true, blocked: true } });
  const wall = addObject(p, 'quickbackdrop', 'Wall', { props: { obstacle: 'obstacle' } });
  place(p, car, 100, 240);
  place(p, wall, 400, 0, { w: 20, h: 480 });
  const rt = run(p);
  const c = inst(rt, car)[0];
  rt.input.keyDown('ArrowUp');
  steps(rt, 30);
  assert.ok(c.x > 110, `moved right to ${c.x}`);
  assert.ok(Math.abs(c.y - 240) < 0.5);
  assert.ok(c.speed > 0);
  rt.input.keyDown('ArrowLeft');
  steps(rt, 20);
  rt.input.keyUp('ArrowLeft');
  assert.ok(c.y < 239, `steering left turns it upward (y ${c.y})`);
  assert.ok(c.angle > 5 && c.dir > 0, `picture turned (angle ${c.angle}, dir ${c.dir})`);
  // Straighten out toward the wall, then hold Up until it hits.
  rt.registry.actions.get('set_direction').apply(rt, c, { dir: '0' }, null);
  steps(rt, 200);
  const b = rt.bounds(c);
  assert.ok(b.x2 <= 400.001, `stopped by the wall (right edge ${b.x2})`);
  rt.input.keyUp('ArrowUp');
  rt.input.keyDown('ArrowDown');
  steps(rt, 90);
  assert.ok(c.mv.v < 0, 'brakes, then reverses');
});

test('race car: Stop action and speed', () => {
  const p = makeProject({ fps: 60 });
  const car = addObject(p, 'active', 'Car', { movement: { type: 'racecar', speed: 40, accel: 80, player: true } });
  place(p, car, 100, 100);
  p.frames[0].events.push(ev([C('input', 'key_pressed', { key: 'KeyS' })], [A(car.id, 'stop')]));
  const rt = run(p);
  rt.input.keyDown('ArrowUp');
  steps(rt, 20);
  rt.input.keyUp('ArrowUp');
  const c = inst(rt, car)[0];
  assert.ok(c.speed > 1);
  rt.input.keyDown('KeyS');
  steps(rt, 2);
  assert.ok(c.speed < 0.01, String(c.speed));
});

test('new expression functions: text and math', () => {
  const p = makeProject();
  p.globals.strings = [{ name: 'S', value: '' }];
  const rt = steps(run(p), 1);
  const s = (e) => rt.str(e);
  const n = (e) => rt.num(e);
  assert.equal(s('Replace("a-b-c", "-", "+")'), 'a+b+c');
  assert.equal(s('Trim("  hi  ")'), 'hi');
  assert.equal(s('Repeat("ab", 3)'), 'ababab');
  assert.equal(s('Chr(65) + Chr(66)'), 'AB');
  assert.equal(n('Asc("a")'), 97);
  assert.equal(n('Lerp(10, 20, 0.25)'), 12.5);
  assert.equal(n('Approach(5, 10, 2)'), 7);
  assert.equal(n('Approach(5, 1, 10)'), 1);
  assert.equal(n('Wrap(370, 0, 360)'), 10);
  assert.equal(n('Wrap(-10, 0, 360)'), 350);
  for (let i = 0; i < 50; i++) {
    const v = n('RandomFloat(2, 3)');
    assert.ok(v >= 2 && v < 3, String(v));
  }
});

test('errors name the event number and suggest the likely name', () => {
  const p = makeProject();
  G(p)('Score');
  const hero = addObject(p, 'active', 'Hero');
  place(p, hero, 10, 10);
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'Score', v: '1' })]));
  const grp = group('Stuff', [
    ev([C('system', 'always')], [A('system', 'set_global', { g: 'Score', v: 'Randon(5)' })]),
    ev([C('system', 'always')], [A('system', 'set_global', { g: 'Score', v: 'X("Hreo")' })]),
    ev([C('system', 'always')], [A('system', 'set_global', { g: 'Score', v: 'Scroe + 1' })]),
    ev([C('system', 'always')], [A('system', 'set_global', { g: 'Score', v: 'Hero' })]),
  ]);
  p.frames[0].events.push(grp);
  const rt = steps(run(p), 3);
  const errs = rt.logs.filter(([l]) => l === 'error').map(([, m]) => m);
  assert.equal(errs.length, 4, JSON.stringify(errs));
  assert.match(errs[0], /^Frame 1, event 2: .*Unknown function Randon\(\)\. Did you mean Random\(\)\?/);
  assert.match(errs[1], /event 3: There is no object called "Hreo"\. Did you mean "Hero"\?/);
  assert.match(errs[2], /event 4: .*Unknown name Scroe\. Did you mean Score\?/);
  assert.match(errs[3], /event 5: .*X\("Hero"\)/);
});

test('closestName finds typos and ignores unrelated words', () => {
  assert.equal(editDistance('kitten', 'sitting'), 3);
  assert.equal(closestName('Scroe', ['Score', 'Lives']), 'Score');
  assert.equal(closestName('xyz', ['Score', 'Lives']), null);
  assert.equal(closestName('lives', ['Score', 'Lives']), 'Lives');
});

test('setting the timer to 0 does not run "Start of frame" events again', () => {
  const p = makeProject();
  G(p)('Starts');
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'add_global', { g: 'Starts', v: '1' })]));
  p.frames[0].events.push(ev([C('timer', 'every', { seconds: '0.1' })], [A('timer', 'set_timer', { seconds: '0' })]));
  const rt = steps(run(p), 60);
  assert.equal(rt.getGlobal('Starts'), 1);
});

test('"Only once while true" stays once even when its own actions reset the timer', () => {
  const p = makeProject();
  G(p)('Runs');
  p.frames[0].events.push(ev([C('system', 'always'), C('system', 'once')], [A('system', 'add_global', { g: 'Runs', v: '1' }), A('timer', 'set_timer', { seconds: '0' })]));
  const rt = steps(run(p), 30);
  assert.equal(rt.getGlobal('Runs'), 1);
});
