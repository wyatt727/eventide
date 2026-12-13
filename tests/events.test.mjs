import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, place, run, steps, ev, C, A, newGroup, inst } from './helpers.mjs';
import { newFrame } from '../src/runtime/index.js';

test('start of frame runs once, always runs every tick', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'S', value: 0 }, { name: 'T', value: 0 }];
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('system', 'add_global', { g: 'S', v: '1' })]));
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'add_global', { g: 'T', v: '1' })]));
  const rt = steps(run(p), 30);
  assert.equal(rt.getGlobal('S'), 1);
  assert.equal(rt.getGlobal('T'), 30);
});

test('every N seconds and timer reaches', () => {
  const p = makeProject({ fps: 60 });
  p.globals.values = [{ name: 'E', value: 0 }, { name: 'R', value: 0 }, { name: 'G', value: 0 }];
  p.frames[0].events.push(ev([C('timer', 'every', { seconds: '0.5' })], [A('system', 'add_global', { g: 'E', v: '1' })]));
  p.frames[0].events.push(ev([C('timer', 'timer_reaches', { seconds: '1' })], [A('system', 'add_global', { g: 'R', v: '1' })]));
  p.frames[0].events.push(ev([C('timer', 'timer_greater', { seconds: '2' })], [A('system', 'add_global', { g: 'G', v: '1' })]));
  const rt = steps(run(p), 180); // 3 seconds
  assert.equal(rt.getGlobal('E'), 6);
  assert.equal(rt.getGlobal('R'), 1);
  assert.equal(rt.getGlobal('G'), 60); // ticks 121..180 are past 2.0 s
});

test('negated conditions and compare two values', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  p.frames[0].events.push(ev([C('system', 'compare_values', { a: '1', op: '=', b: '2' }, true)], [A('system', 'add_global', { g: 'N', v: '1' })]));
  p.frames[0].events.push(ev([C('system', 'compare_values', { a: '"x"', op: '=', b: '"x"' })], [A('system', 'add_global', { g: 'N', v: '10' })]));
  const rt = steps(run(p), 2);
  assert.equal(rt.getGlobal('N'), 22);
});

test('only once while true fires again after the condition turns false', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  p.frames[0].events.push(ev([C('input', 'key_down', { key: 'KeyZ' }), C('system', 'once')], [A('system', 'add_global', { g: 'N', v: '1' })]));
  const rt = run(p);
  rt.input.keyDown('KeyZ');
  steps(rt, 10);
  assert.equal(rt.getGlobal('N'), 1);
  rt.input.keyUp('KeyZ');
  steps(rt, 2);
  rt.input.keyDown('KeyZ');
  steps(rt, 5);
  assert.equal(rt.getGlobal('N'), 2);
});

test('key pressed is one tick, key held is every tick', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'P', value: 0 }, { name: 'H', value: 0 }, { name: 'R', value: 0 }];
  p.frames[0].events.push(ev([C('input', 'key_pressed', { key: 'Space' })], [A('system', 'add_global', { g: 'P', v: '1' })]));
  p.frames[0].events.push(ev([C('input', 'key_down', { key: 'Space' })], [A('system', 'add_global', { g: 'H', v: '1' })]));
  p.frames[0].events.push(ev([C('input', 'key_released', { key: 'Space' })], [A('system', 'add_global', { g: 'R', v: '1' })]));
  const rt = run(p);
  rt.input.keyDown('Space');
  steps(rt, 5);
  rt.input.keyUp('Space');
  steps(rt, 3);
  assert.deepEqual([rt.getGlobal('P'), rt.getGlobal('H'), rt.getGlobal('R')], [1, 5, 1]);
});

test('conditions select instances; actions only touch the selection', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy', { values: { A: 0 } });
  place(p, enemy, 100, 100);
  place(p, enemy, 200, 100);
  place(p, enemy, 300, 100);
  // Enemies right of x=150 get A = 5; actions on an unreferenced object hit every instance.
  p.frames[0].events.push(ev([C(enemy.id, 'compare_x', { op: '>', v: '150' })], [A(enemy.id, 'set_value', { letter: 'A', v: '5' })]));
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(enemy.id, 'add_value', { letter: 'B', v: '1' })]));
  const rt = steps(run(p), 1);
  const list = inst(rt, enemy).sort((a, b) => a.x - b.x);
  assert.deepEqual(list.map((i) => i.values.A), [0, 5, 5]);
  assert.deepEqual(list.map((i) => i.values.B), [1, 1, 1]);
});

test('expressions inside actions refer to the instance being processed', () => {
  const p = makeProject();
  const e = addObject(p, 'active', 'E');
  place(p, e, 10, 0);
  place(p, e, 20, 0);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(e.id, 'set_y', { v: 'X("E") * 2' })]));
  const rt = steps(run(p), 1);
  assert.deepEqual(inst(rt, e).map((i) => i.y).sort((a, b) => a - b), [20, 40]);
});

test('negated object condition selects the instances where it is false', () => {
  const p = makeProject();
  const e = addObject(p, 'active', 'E');
  place(p, e, 50, 50);
  place(p, e, 500, 50);
  p.frames[0].events.push(ev([C(e.id, 'compare_x', { op: '<', v: '100' }, true)], [A(e.id, 'destroy')]));
  const rt = steps(run(p), 2);
  assert.deepEqual(inst(rt, e).map((i) => i.x), [50]);
});

test('collides fires once per contact; overlaps fires every tick', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'Hit', value: 0 }, { name: 'Over', value: 0 }];
  const a = addObject(p, 'active', 'Mover', { movement: { type: 'bouncing', speed: 10, dirs: [0], bounceObstacles: false } });
  const b = addObject(p, 'active', 'Wall', { size: [40, 200] });
  place(p, a, 100, 100);
  place(p, b, 160, 100);
  p.frames[0].events.push(ev([C(a.id, 'collides', { other: b.id })], [A('system', 'add_global', { g: 'Hit', v: '1' })]));
  p.frames[0].events.push(ev([C(a.id, 'overlaps', { other: b.id })], [A('system', 'add_global', { g: 'Over', v: '1' })]));
  const rt = steps(run(p), 120); // 60 px/s for 2 s: enters the wall and keeps overlapping
  assert.equal(rt.getGlobal('Hit'), 1);
  assert.ok(rt.getGlobal('Over') > 20, `overlap ticks ${rt.getGlobal('Over')}`);
});

test('collision with another object selects both sides', () => {
  const p = makeProject();
  const bullet = addObject(p, 'active', 'Bullet', { size: [8, 8], movement: { type: 'bouncing', speed: 50, dirs: [0], bounceObstacles: false } });
  const target = addObject(p, 'active', 'Target', { values: { A: 0 } });
  place(p, bullet, 100, 100);
  place(p, target, 200, 100);
  place(p, target, 200, 300);
  p.frames[0].events.push(ev([C(bullet.id, 'collides', { other: target.id })], [A(bullet.id, 'destroy'), A(target.id, 'add_value', { letter: 'A', v: '1' })]));
  const rt = steps(run(p), 60);
  assert.equal(inst(rt, bullet).length, 0);
  const hits = inst(rt, target).map((t) => t.values.A).sort();
  assert.deepEqual(hits, [0, 1]);
});

test('collision with backdrop obstacles', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'B', value: 0 }];
  const ball = addObject(p, 'active', 'Ball', { size: [10, 10], movement: { type: 'bouncing', speed: 40, dirs: [24], bounceObstacles: false } });
  const floor = addObject(p, 'quickbackdrop', 'Floor');
  place(p, ball, 100, 100);
  place(p, floor, 0, 300, { w: 640, h: 40 });
  p.frames[0].events.push(ev([C(ball.id, 'collides', { other: '#backdrop' })], [A('system', 'add_global', { g: 'B', v: '1' }), A(ball.id, 'stop')]));
  const rt = steps(run(p), 120);
  assert.equal(rt.getGlobal('B'), 1);
  const b = inst(rt, ball)[0];
  assert.ok(b.y < 300 && b.y > 280, `ball y ${b.y}`);
});

test('groups: inactive groups are skipped until activated', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const g = newGroup('Scoring');
  g.active = false;
  g.events.push(ev([C('system', 'always')], [A('system', 'add_global', { g: 'N', v: '1' })]));
  p.frames[0].events.push(g);
  p.frames[0].events.push(ev([C('timer', 'timer_reaches', { seconds: '0.5' })], [A('system', 'activate_group', { group: g.id })]));
  const rt = steps(run(p, {}), 60); // activated at tick 30, so ticks 31..60 count
  assert.equal(rt.getGlobal('N'), 30);
});

test('disabled events and disabled actions do not run', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  const e1 = ev([C('system', 'always')], [A('system', 'add_global', { g: 'N', v: '1' })]);
  e1.enabled = false;
  const a2 = A('system', 'add_global', { g: 'N', v: '100' });
  a2.disabled = true;
  p.frames[0].events.push(e1, ev([C('system', 'always')], [a2, A('system', 'add_global', { g: 'N', v: '10' })]));
  const rt = steps(run(p), 3);
  assert.equal(rt.getGlobal('N'), 30);
});

test('create object: later actions in the event apply to the new object only', () => {
  const p = makeProject();
  const coin = addObject(p, 'active', 'Coin', { values: { A: 0 } });
  place(p, coin, 10, 10);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [
    A('create', 'create_object', { object: coin.id, x: '300', y: '200', layer: '0' }),
    A(coin.id, 'set_value', { letter: 'A', v: '9' }),
  ]));
  const rt = steps(run(p), 1);
  const coins = inst(rt, coin).sort((a, b) => a.x - b.x);
  assert.equal(coins.length, 2);
  assert.deepEqual(coins.map((c) => c.values.A), [0, 9]);
  assert.deepEqual([coins[1].x, coins[1].y], [300, 200]);
});

test('create relative to an object and launch (shoot)', () => {
  const p = makeProject();
  const gun = addObject(p, 'active', 'Gun');
  const shot = addObject(p, 'active', 'Shot', { size: [4, 4] });
  place(p, gun, 100, 100);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [
    A('create', 'create_object', { object: shot.id, x: '0', y: '-20', relativeTo: gun.id }),
    A(gun.id, 'shoot', { object: shot.id, speed: '50' }),
  ]));
  const rt = steps(run(p), 31);
  const shots = inst(rt, shot).sort((a, b) => a.x - b.x);
  assert.equal(shots.length, 2);
  assert.deepEqual([shots[0].x, shots[0].y], [100, 80]);
  assert.ok(Math.abs(shots[1].x - (100 + 300 * 0.5)) < 6, `launched shot x ${shots[1].x}`);
});

test('destroy, count condition and number of objects', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'Done', value: 0 }];
  const coin = addObject(p, 'active', 'Coin');
  for (let i = 0; i < 3; i++) place(p, coin, 50 + i * 50, 50);
  p.frames[0].events.push(ev([C('timer', 'every', { seconds: '0.1' }), C(coin.id, 'pick_random')], [A(coin.id, 'destroy')]));
  p.frames[0].events.push(ev([C(coin.id, 'count', { op: '=', v: '0' }), C('system', 'once')], [A('system', 'add_global', { g: 'Done', v: '1' })]));
  const rt = run(p);
  steps(rt, 6);
  assert.equal(inst(rt, coin).length, 2);
  steps(rt, 30);
  assert.equal(inst(rt, coin).length, 0);
  assert.equal(rt.getGlobal('Done'), 1);
});

test('frames: next, restart, jump; globals and kept counters survive', () => {
  const p = makeProject();
  p.frames.push(newFrame('Second', p.settings));
  p.globals.values = [{ name: 'Visits', value: 0 }];
  const score = addObject(p, 'counter', 'Score', { props: { keepValue: true, value: 0, min: 0, max: 99 } });
  const lives = addObject(p, 'counter', 'Lives', { props: { keepValue: false, value: 3, min: 0, max: 9 } });
  place(p, score, 0, 0);
  place(p, lives, 0, 40);
  place(p, score, 0, 0, {}, 1);
  place(p, lives, 0, 40, {}, 1);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [
    A('system', 'add_global', { g: 'Visits', v: '1' }), A(score.id, 'add_counter', { v: '150' }), A(lives.id, 'sub_counter', { v: '1' }),
  ]));
  p.frames[0].events.push(ev([C('timer', 'timer_reaches', { seconds: '0.1' })], [A('frame', 'next_frame')]));
  p.frames[1].events.push(ev([C('timer', 'timer_reaches', { seconds: '0.1' })], [A('frame', 'goto_frame', { frame: p.frames[0].id })]));
  const rt = run(p);
  steps(rt, 2);
  assert.equal(inst(rt, score)[0].value, 99); // clamped to max
  assert.equal(inst(rt, lives)[0].value, 2);
  steps(rt, 6);
  assert.equal(rt.frame.name, 'Second');
  assert.equal(inst(rt, score)[0].value, 99); // kept between frames
  assert.equal(inst(rt, lives)[0].value, 3); // not kept
  steps(rt, 7);
  assert.equal(rt.frame.name, 'Frame 1');
  assert.equal(rt.getGlobal('Visits'), 2);
});

test('restart frame resets instances; end app stops stepping', () => {
  const p = makeProject();
  const box = addObject(p, 'active', 'Box', { movement: { type: 'bouncing', speed: 20, dirs: [0] } });
  place(p, box, 100, 100);
  p.frames[0].events.push(ev([C('input', 'key_pressed', { key: 'KeyR' })], [A('frame', 'restart_frame')]));
  p.frames[0].events.push(ev([C('input', 'key_pressed', { key: 'Escape' })], [A('frame', 'end_app')]));
  const rt = run(p);
  steps(rt, 30);
  assert.ok(inst(rt, box)[0].x > 100);
  rt.input.keyDown('KeyR');
  steps(rt, 2);
  assert.ok(Math.abs(inst(rt, box)[0].x - 102) < 0.01, `after restart ${inst(rt, box)[0].x}`);
  rt.input.keyDown('Escape');
  steps(rt, 1);
  assert.equal(rt.ended, true);
  const t = rt.tick;
  steps(rt, 5);
  assert.equal(rt.tick, t);
});

test('click on object uses the click position and layer scroll', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'C', value: 0 }];
  const btn = addObject(p, 'active', 'Button', { size: [40, 20] });
  place(p, btn, 100, 100);
  p.frames[0].events.push(ev([C('input', 'click_object', { button: 'left', object: btn.id })], [A('system', 'add_global', { g: 'C', v: '1' }), A(btn.id, 'hide')]));
  const rt = run(p);
  rt.input.mouseMove(300, 300);
  rt.input.mouseDown('left');
  steps(rt, 1);
  assert.equal(rt.getGlobal('C'), 0);
  rt.input.mouseUp('left');
  rt.input.mouseMove(110, 95);
  rt.input.mouseDown('left');
  steps(rt, 1);
  assert.equal(rt.getGlobal('C'), 1);
  assert.equal(inst(rt, btn)[0].visible, false);
});

test('leaves the frame fires once, is outside keeps firing', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'L', value: 0 }, { name: 'O', value: 0 }];
  const b = addObject(p, 'active', 'B', { size: [10, 10], movement: { type: 'bouncing', speed: 50, dirs: [0], bounceObstacles: false } });
  place(p, b, 600, 100);
  p.frames[0].events.push(ev([C(b.id, 'leaves_frame', { side: 'right' })], [A('system', 'add_global', { g: 'L', v: '1' })]));
  p.frames[0].events.push(ev([C(b.id, 'outside_frame')], [A('system', 'add_global', { g: 'O', v: '1' })]));
  const rt = steps(run(p), 60);
  assert.equal(rt.getGlobal('L'), 1);
  assert.ok(rt.getGlobal('O') > 40);
});

test('animations: play, finish once, restore', () => {
  const p = makeProject();
  const hero = addObject(p, 'active', 'Hero');
  const anims = hero.props.animations;
  const frames = [0, 1, 2].map((n) => ({ img: anims[0].directions[0][0].img, hx: 16, hy: 16, n }));
  anims.push({ name: 'Wave', speed: 30, loop: false, directions: { 0: frames } });
  p.globals.values = [{ name: 'Done', value: 0 }];
  place(p, hero, 100, 100);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A(hero.id, 'set_anim', { anim: 'Wave' })]));
  p.frames[0].events.push(ev([C(hero.id, 'anim_finished', { anim: 'Wave' })], [A('system', 'add_global', { g: 'Done', v: '1' }), A(hero.id, 'restore_anim')]));
  const rt = run(p);
  steps(rt, 2);
  assert.equal(inst(rt, hero)[0].anim.name, 'Wave');
  steps(rt, 10);
  assert.equal(rt.getGlobal('Done'), 1);
  steps(rt, 2);
  assert.equal(inst(rt, hero)[0].anim.name, 'Stopped');
});

test('a broken action is reported once and does not stop other actions', () => {
  const p = makeProject();
  p.globals.values = [{ name: 'N', value: 0 }];
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'unknown_thing'), A('system', 'add_global', { g: 'N', v: '1' })]));
  const rt = steps(run(p), 5);
  assert.equal(rt.getGlobal('N'), 5);
  assert.equal(rt.logs.filter(([l]) => l === 'error').length, 1);
});
