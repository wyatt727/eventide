// Gamepad input: a mocked navigator.getGamepads() drives the runtime, one poll per tick.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, run, steps, ev, C, A } from './helpers.mjs';
import {
  registry, GamepadInput, applyDeadZone, stickSector, buttonIndex, buttonName, DEFAULT_DEAD_ZONE, SYSTEM_TARGETS, projectUsesGamepad, newGroup,
} from '../src/runtime/index.js';

/** A fake Gamepad object in the "standard" layout. */
function pad(index, { id = `Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 02fd)`, down = [], values = {}, axes = [0, 0, 0, 0], actuator = null } = {}) {
  const buttons = Array.from({ length: 17 }, (_, i) => {
    const v = values[i] ?? (down.includes(i) ? 1 : 0);
    return { pressed: down.includes(i) || v > 0.5, touched: v > 0, value: v };
  });
  return { index, id, mapping: 'standard', connected: true, timestamp: 0, buttons, axes, vibrationActuator: actuator };
}

/** The pad list the mock navigator.getGamepads() returns; change `world.pads` between ticks. */
function world(...pads) {
  const w = { pads, calls: 0 };
  w.source = () => {
    w.calls++;
    return w.pads;
  };
  return w;
}

const g = (rt, name) => rt.getGlobal(name);

test('gamepad events are in the Gamepad column of the event editor', () => {
  assert.ok(SYSTEM_TARGETS.some((t) => t.id === 'gamepad' && t.name === 'Gamepad'));
  const conds = registry.conditionsFor('gamepad').map((d) => d.code);
  for (const c of ['pad_pressed', 'pad_held', 'pad_released', 'pad_any_pressed', 'pad_stick', 'pad_trigger', 'pad_connected', 'pad_just_connected', 'pad_just_disconnected']) assert.ok(conds.includes(c), c);
  assert.deepEqual(registry.actionsFor('gamepad').map((d) => d.code), ['pad_rumble']);
  for (const f of ['StickX', 'StickY', 'Trigger', 'PadButton', 'PadCount', 'PadName']) assert.ok(registry.expressions.get(f.toLowerCase()), f);
  // Objects don't get gamepad lines, and the gamepad column doesn't get object lines.
  assert.ok(!registry.conditionsFor('active').some((d) => d.code.startsWith('pad_')));
  assert.ok(!registry.conditionsFor('gamepad').some((d) => d.code === 'collision'));
  const button = registry.conditions.get('pad_pressed').params.find((p) => p.key === 'button');
  const labels = button.options.map((o) => o[1]);
  for (const l of ['A (0)', 'B (1)', 'X (2)', 'Y (3)', 'LB (4)', 'RB (5)', 'LT (6)', 'RT (7)', 'Back (8)', 'Start (9)', 'L3 (10)', 'R3 (11)', 'D-pad up (12)', 'D-pad down (13)', 'D-pad left (14)', 'D-pad right (15)']) assert.ok(labels.includes(l), l);
  assert.ok(labels.includes('Button 20'), 'raw button numbers are there too');
  const padParam = registry.conditions.get('pad_pressed').params.find((p) => p.key === 'pad');
  assert.deepEqual(padParam.options.map((o) => o[1]), ['Any pad', 'Pad 1', 'Pad 2', 'Pad 3', 'Pad 4']);
  assert.equal(registry.conditions.get('pad_stick').params.find((p) => p.key === 'dead').default, '0.25');
});

test('button pressed / held down / released give clean edges, one poll per tick', () => {
  const w = world(pad(0));
  const p = makeProject();
  const evs = p.frames[0].events;
  evs.push(ev([C('gamepad', 'pad_pressed', { pad: '0', button: '0' })], [A('system', 'add_global', { g: 'P', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_held', { pad: '0', button: '0' })], [A('system', 'add_global', { g: 'H', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_released', { pad: '0', button: '0' })], [A('system', 'add_global', { g: 'R', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_pressed', { pad: '1', button: '1' })], [A('system', 'add_global', { g: 'B', v: '1' })]));
  const rt = run(p, { gamepads: w.source });
  steps(rt, 2);
  assert.equal(w.calls, 2, 'polled exactly once per tick');
  assert.deepEqual([g(rt, 'P'), g(rt, 'H'), g(rt, 'R')], [0, 0, 0]);
  w.pads = [pad(0, { down: [0] })];
  steps(rt, 1);
  assert.deepEqual([g(rt, 'P'), g(rt, 'H'), g(rt, 'R')], [1, 1, 0], 'pressed and held on the first tick down');
  steps(rt, 3);
  assert.deepEqual([g(rt, 'P'), g(rt, 'H'), g(rt, 'R')], [1, 4, 0], 'held keeps going, pressed does not repeat');
  w.pads = [pad(0)];
  steps(rt, 1);
  assert.deepEqual([g(rt, 'P'), g(rt, 'H'), g(rt, 'R')], [1, 4, 1], 'released once');
  steps(rt, 2);
  assert.deepEqual([g(rt, 'P'), g(rt, 'H'), g(rt, 'R')], [1, 4, 1]);
  w.pads = [pad(0, { down: [0] })];
  steps(rt, 1);
  assert.equal(g(rt, 'P'), 2, 'a second press is a new edge');
  assert.equal(g(rt, 'B'), 0, 'other buttons stay quiet');
});

test('a pad plugged in before the page loaded shows up on its first press, and that press counts', () => {
  const w = world();
  const p = makeProject();
  const evs = p.frames[0].events;
  evs.push(ev([C('gamepad', 'pad_pressed', { pad: '1', button: '9' })], [A('system', 'add_global', { g: 'S', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_just_connected', { pad: '0' })], [A('system', 'add_global', { g: 'J', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_connected', { pad: '1' })], [A('system', 'set_global', { g: 'C', v: 'PadCount()' })]));
  const rt = run(p, { gamepads: w.source });
  // The browser hides the pad (null entries) until a button is pressed.
  w.pads = [null, null, null, null];
  steps(rt, 10);
  assert.deepEqual([g(rt, 'S'), g(rt, 'J'), g(rt, 'C')], [0, 0, 0]);
  w.pads = [pad(0, { down: [9] }), null, null, null];
  steps(rt, 1);
  assert.deepEqual([g(rt, 'S'), g(rt, 'J'), g(rt, 'C')], [1, 1, 1], 'Start counted on the tick the pad appeared');
  steps(rt, 5);
  assert.deepEqual([g(rt, 'S'), g(rt, 'J')], [1, 1], '"connected" fires once');
});

test('dead zone: small pushes read 0, the rest is stretched back to 0..1', () => {
  assert.equal(DEFAULT_DEAD_ZONE, 0.25);
  assert.deepEqual(applyDeadZone(0.2, 0), [0, 0]);
  assert.deepEqual(applyDeadZone(0.15, -0.15), [0, 0], 'radial, not per axis');
  const [x] = applyDeadZone(0.625, 0, 0.25);
  assert.ok(Math.abs(x - 0.5) < 1e-9, `half way out of the dead zone reads 0.5 (got ${x})`);
  assert.deepEqual(applyDeadZone(1, 0), [1, 0]);
  assert.deepEqual(applyDeadZone(-1, 0), [-1, 0]);
  const [dx, dy] = applyDeadZone(1, 1);
  assert.ok(Math.abs(Math.hypot(dx, dy) - 1) < 1e-9, 'never longer than 1');
  assert.deepEqual(applyDeadZone(0.2, 0, 0), [0.2, 0], 'dead zone 0 keeps every push');

  const w = world(pad(0, { axes: [0.2, 0.1, 0, 0] }));
  const p = makeProject();
  const evs = p.frames[0].events;
  evs.push(ev([C('system', 'always')], [
    A('system', 'set_global', { g: 'X', v: 'StickX(1, "left")' }),
    A('system', 'set_global', { g: 'Y', v: 'StickY(0, "left", 0)' }),
    A('system', 'set_global', { g: 'RX', v: 'StickX(1, "right")' }),
  ]));
  evs.push(ev([C('gamepad', 'pad_stick', { pad: '0', stick: 'left', dir: 'any', dead: '0.25' })], [A('system', 'add_global', { g: 'D', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_stick', { pad: '0', stick: 'left', dir: 'any', dead: '0.1' })], [A('system', 'add_global', { g: 'E', v: '1' })]));
  const rt = run(p, { gamepads: w.source });
  steps(rt, 1);
  assert.equal(g(rt, 'X'), 0, 'resting drift is ignored');
  assert.ok(Math.abs(g(rt, 'Y') - 0.1) < 1e-9, 'dead zone 0 reads the raw value');
  assert.equal(g(rt, 'D'), 0, 'not pushed past 0.25');
  assert.equal(g(rt, 'E'), 1, 'a smaller dead zone param counts it');
  w.pads = [pad(0, { axes: [0, 0, 0.625, 0] })];
  steps(rt, 1);
  assert.ok(Math.abs(g(rt, 'RX') - 0.5) < 1e-9);
  assert.equal(g(rt, 'X'), 0);
});

test('stick directions: 8 ways, and up/down/left/right include their diagonals', () => {
  assert.equal(stickSector(1, 0), 0);
  assert.equal(stickSector(0.7, -0.7), 1);
  assert.equal(stickSector(0, -1), 2, 'stick Y is -1 at the top');
  assert.equal(stickSector(-0.7, -0.7), 3);
  assert.equal(stickSector(-1, 0), 4);
  assert.equal(stickSector(-0.7, 0.7), 5);
  assert.equal(stickSector(0, 1), 6);
  assert.equal(stickSector(0.7, 0.7), 7);
  assert.equal(stickSector(0.1, 0.1), -1, 'centred');
  assert.equal(stickSector(0.9, -0.3), 0, 'mostly right is right');

  const gp = new GamepadInput(() => [pad(0, { axes: [0.7, -0.7, 0, 0] })]);
  gp.poll();
  assert.ok(gp.stickPushed(1, 'left', 'upright'));
  assert.ok(gp.stickPushed(1, 'left', 'up'), 'up-right also counts as up');
  assert.ok(gp.stickPushed(1, 'left', 'right'), 'up-right also counts as right');
  assert.ok(!gp.stickPushed(1, 'left', 'down'));
  assert.ok(!gp.stickPushed(1, 'left', 'left'));
  assert.ok(!gp.stickPushed(1, 'left', 'upleft'));
  assert.ok(gp.stickPushed(1, 'left', 'any'));
  assert.ok(!gp.stickPushed(1, 'right', 'any'), 'the right stick is at rest');

  const straight = new GamepadInput(() => [pad(0, { axes: [0, -1, 0, 0] })]);
  straight.poll();
  assert.ok(straight.stickPushed(0, 'left', 'up'));
  assert.ok(!straight.stickPushed(0, 'left', 'upright'), 'straight up is not a diagonal');
  assert.ok(!straight.stickPushed(0, 'left', 'right'));

  // The D-pad reads like a stick, and "Left stick or D-pad" prefers the D-pad.
  const dp = new GamepadInput(() => [pad(0, { down: [13, 14], axes: [1, 0, 0, 0] })]);
  dp.poll();
  assert.ok(dp.stickPushed(1, 'dpad', 'downleft'));
  assert.ok(dp.stickPushed(1, 'dpad', 'down'));
  assert.ok(dp.stickPushed(1, 'move', 'downleft'));
  assert.ok(!dp.stickPushed(1, 'move', 'right'), 'D-pad wins over the stick');
  assert.ok(dp.stickPushed(1, 'left', 'right'));
  const stickOnly = new GamepadInput(() => [pad(0, { axes: [0, 1, 0, 0] })]);
  stickOnly.poll();
  assert.ok(stickOnly.stickPushed(1, 'move', 'down'), 'falls back to the left stick');
  assert.deepEqual(stickOnly.stick(1, 'move'), [0, 1]);

  // Through events, with a direction per event.
  const w = world(pad(0, { axes: [-1, 0, 0, 0] }));
  const p = makeProject();
  for (const dir of ['left', 'right', 'up', 'down', 'upleft', 'downleft']) {
    p.frames[0].events.push(ev([C('gamepad', 'pad_stick', { pad: '0', stick: 'left', dir, dead: '0.25' })], [A('system', 'add_global', { g: dir.toUpperCase(), v: '1' })]));
  }
  const rt = run(p, { gamepads: w.source });
  steps(rt, 2);
  assert.deepEqual(['LEFT', 'RIGHT', 'UP', 'DOWN', 'UPLEFT', 'DOWNLEFT'].map((k) => g(rt, k)), [2, 0, 0, 0, 0, 0]);
  w.pads = [pad(0, { axes: [-0.7, -0.7, 0, 0] })];
  steps(rt, 1);
  assert.deepEqual(['LEFT', 'RIGHT', 'UP', 'DOWN', 'UPLEFT', 'DOWNLEFT'].map((k) => g(rt, k)), [3, 0, 1, 0, 1, 0]);
});

test('several pads: numbers 1-4 stay put, "Any pad" listens to all of them', () => {
  const w = world(pad(0, { id: 'Pad A' }), pad(1, { id: 'Pad B' }));
  const p = makeProject();
  const evs = p.frames[0].events;
  evs.push(ev([C('gamepad', 'pad_pressed', { pad: '1', button: '0' })], [A('system', 'add_global', { g: 'P1', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_pressed', { pad: '2', button: '0' })], [A('system', 'add_global', { g: 'P2', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_pressed', { pad: '0', button: '0' })], [A('system', 'add_global', { g: 'ANY', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_just_disconnected', { pad: '1' })], [A('system', 'add_global', { g: 'GONE', v: '1' })]));
  evs.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'N', v: 'PadCount()' })]));
  const rt = run(p, { gamepads: w.source });
  steps(rt, 1);
  assert.equal(g(rt, 'N'), 2);
  w.pads = [pad(0, { id: 'Pad A' }), pad(1, { id: 'Pad B', down: [0] })];
  steps(rt, 1);
  assert.deepEqual([g(rt, 'P1'), g(rt, 'P2'), g(rt, 'ANY')], [0, 1, 1]);
  w.pads = [pad(0, { id: 'Pad A', down: [0] }), pad(1, { id: 'Pad B', down: [0] })];
  steps(rt, 1);
  assert.deepEqual([g(rt, 'P1'), g(rt, 'P2'), g(rt, 'ANY')], [1, 1, 2], 'pad 2 is still held, so only pad 1 is a new press');

  // Pad A is unplugged: Pad B keeps number 2, and the next pad takes the free number 1.
  const gp = rt.input.gamepads;
  w.pads = [null, pad(1, { id: 'Pad B' })];
  steps(rt, 1);
  assert.equal(g(rt, 'GONE'), 1);
  assert.equal(g(rt, 'N'), 1);
  assert.equal(gp.name(2), 'Pad B');
  assert.equal(gp.name(1), '');
  w.pads = [pad(2, { id: 'Pad C' }), pad(1, { id: 'Pad B' })];
  steps(rt, 1);
  assert.equal(gp.name(1), 'Pad C');
  assert.equal(gp.name(2), 'Pad B');
  assert.equal(g(rt, 'N'), 2);
  // Pads 3 and 4 don't exist, so they never fire.
  assert.ok(!gp.connected(3) && !gp.held(4, 0));
});

test('triggers, button values and pad names', () => {
  const w = world(pad(0, { values: { 6: 0.3, 7: 0.8 } }));
  const p = makeProject();
  const evs = p.frames[0].events;
  evs.push(ev([C('gamepad', 'pad_trigger', { pad: '0', trigger: 'right', n: '0.5' })], [A('system', 'add_global', { g: 'RT', v: '1' })]));
  evs.push(ev([C('gamepad', 'pad_trigger', { pad: '0', trigger: 'left', n: '0.5' })], [A('system', 'add_global', { g: 'LT', v: '1' })]));
  evs.push(ev([C('system', 'always')], [
    A('system', 'set_global', { g: 'TL', v: 'Trigger(1, "left")' }),
    A('system', 'set_global', { g: 'BV', v: 'PadButton(1, "RT")' }),
    A('system', 'set_global', { g: 'B7', v: 'PadButton(0, 7)' }),
    A('system', 'set_global_string', { g: 'NAME', v: 'PadName(1)' }),
    A('system', 'set_global_string', { g: 'NONE', v: 'PadName(3)' }),
  ]));
  const rt = run(p, { gamepads: w.source });
  steps(rt, 1);
  assert.deepEqual([g(rt, 'RT'), g(rt, 'LT')], [1, 0]);
  assert.equal(g(rt, 'TL'), 0.3);
  assert.equal(g(rt, 'BV'), 0.8);
  assert.equal(g(rt, 'B7'), 0.8);
  assert.equal(rt.getGlobalString('NAME'), 'Xbox Wireless Controller', 'vendor numbers are trimmed');
  assert.equal(rt.getGlobalString('NONE'), '');
  assert.equal(buttonIndex('LB'), 4);
  assert.equal(buttonIndex('D-pad up'), 12);
  assert.equal(buttonIndex('start'), 9);
  assert.equal(buttonIndex('nope'), -1);
  assert.equal(buttonName(3), 'Y');
  assert.equal(buttonName(20), 'Button 20');
});

test('rumble shakes pads that can, and is a quiet no-op on the rest', () => {
  const calls = [];
  const actuator = { playEffect: (type, opts) => { calls.push([type, opts]); return Promise.resolve('complete'); } };
  const w = world(pad(0, { actuator }), pad(1));
  const p = makeProject();
  p.frames[0].events.push(ev([C('gamepad', 'pad_pressed', { pad: '0', button: '0' })], [A('gamepad', 'pad_rumble', { pad: '0', strength: '0.8', seconds: '0.25' })]));
  const rt = run(p, { gamepads: w.source });
  steps(rt, 1);
  assert.equal(calls.length, 0);
  w.pads = [pad(0, { actuator, down: [0] }), pad(1)];
  steps(rt, 1);
  assert.equal(calls.length, 1, 'only the pad with a rumble motor');
  assert.equal(calls[0][0], 'dual-rumble');
  assert.equal(calls[0][1].duration, 250);
  assert.equal(calls[0][1].strongMagnitude, 0.8);
  // A pad without rumble, or no pads at all: nothing happens, nothing throws.
  const gp = rt.input.gamepads;
  assert.equal(gp.rumble(2, 1, 1), 0);
  assert.equal(gp.rumble(4, 1, 1), 0);
  const broken = new GamepadInput(() => [pad(0, { actuator: { playEffect: () => { throw new Error('not allowed'); } } })]);
  broken.poll();
  assert.equal(broken.rumble(1, 1, 1), 0);
  // Strength and length are kept in range.
  gp.rumble(1, 7, 99);
  assert.equal(calls.at(-1)[1].strongMagnitude, 1);
  assert.equal(calls.at(-1)[1].duration, 5000);
});

test('no gamepad support (Node, old browsers, a throwing getGamepads) is harmless', () => {
  const p = makeProject();
  p.frames[0].events.push(ev([C('gamepad', 'pad_any_pressed', { pad: '0' })], [A('system', 'add_global', { g: 'X', v: '1' })]));
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'N', v: 'PadCount() + StickX(0, "left") + Trigger(0, "right")' })]));
  const rt = run(p);
  steps(rt, 3);
  assert.equal(g(rt, 'X'), 0);
  assert.equal(g(rt, 'N'), 0);
  const rt2 = run(p, { gamepads: () => { throw new Error('SecurityError'); } });
  steps(rt2, 3);
  assert.equal(g(rt2, 'X'), 0);
  assert.deepEqual(rt2.logs.filter(([l]) => l === 'error'), []);
});

test('the player knows which games read gamepads (for the "Press any button" hint)', () => {
  const p = makeProject();
  assert.equal(projectUsesGamepad(p), false);
  p.frames[0].events.push(ev([C('input', 'key_down', { key: 'Space' })], [A('system', 'set_global', { g: 'X', v: '1' })]));
  assert.equal(projectUsesGamepad(p), false);
  const grp = newGroup('Pad');
  grp.events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'X', v: 'StickX(0, "left") * 3' })]));
  p.frames[0].events.push(grp);
  assert.equal(projectUsesGamepad(p), true, 'a gamepad function inside a group counts');
  const q = makeProject();
  q.frames[0].events.push(ev([C('gamepad', 'pad_pressed', { pad: '0', button: '0' })], []));
  assert.equal(projectUsesGamepad(q), true);
  // Gamepad events kept in an object's own events count too.
  const o = makeProject();
  const hero = addObject(o, 'active', 'Hero');
  assert.equal(projectUsesGamepad(o), false);
  hero.events = [ev([C('gamepad', 'pad_held', { pad: '0', button: '0' })], [A('#self', 'set_x', { v: 'X("Self") + 1' })])];
  assert.equal(projectUsesGamepad(o), true, 'an object\'s own gamepad events count');
});
