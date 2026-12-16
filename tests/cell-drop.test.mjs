// Event grid cell drag and drop (1.7), the pure part: copy (a copy, never a move), retarget to another column,
// skip what the target can't take with a reason, refuse when nothing fits, clear with an empty cell, and the notes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry, newObjectDef, newEvent, newAction, SELF_REF } from '../src/runtime/index.js';
import { planCellDrop, dropNote } from '../src/editor/events/cell-drop.js';

// The same rule the editor uses (pickers.js defFitsTarget), for plain objects and system columns.
function setup() {
  const hero = newObjectDef('active', 'Hero');
  hero.movement = { type: 'platform' };
  const coin = newObjectDef('active', 'Coin');
  const score = newObjectDef('counter', 'Score');
  const objects = { [hero.id]: hero, [coin.id]: coin, [score.id]: score };
  const SYSTEM = new Set(['system', 'frame', 'timer', 'sound', 'create', 'gamepad', 'keyboard', 'mouse', 'storyboard']);
  let n = 0;
  const ctx = {
    fits: (def, col) => {
      if (SYSTEM.has(col)) return registry.appliesTo(def, col);
      const obj = objects[col === SELF_REF ? hero.id : col];
      if (!obj || !registry.appliesTo(def, obj.type)) return false;
      if (def.movement && !(obj.movement && obj.movement.type === def.movement)) return false;
      return true;
    },
    newId: () => `new${++n}`,
    name: (a) => registry.actions.get(a.code).name,
    colName: (c) => (objects[c] ? objects[c].name : c === SELF_REF ? 'Self' : c[0].toUpperCase() + c.slice(1)),
    isSystem: (c) => SYSTEM.has(c),
  };
  return { hero, coin, score, ctx };
}

test('cell drop: a checked cell replaces the target cell with a copy, the source keeps its own', () => {
  const { hero, ctx } = setup();
  const a1 = newAction(hero.id, 'set_x', { x: '10' });
  const a2 = newAction(hero.id, 'jump');
  const src = newEvent([], [a1, a2]);
  const old = newAction(hero.id, 'destroy');
  const other = newAction('sound', 'play_sound', { sound: 's1' });
  const dst = newEvent([], [other, old]);
  const plan = planCellDrop({ event: src, col: hero.id }, { event: dst, col: hero.id }, ctx);
  assert.equal(plan.op, 'replace');
  assert.equal(plan.copied, 2);
  assert.equal(plan.removed, 1);
  assert.deepEqual(plan.skipped, []);
  // The sound action stays first; the copies go where the old Hero action was.
  assert.deepEqual(plan.actions.map((a) => a.code), ['play_sound', 'set_x', 'jump']);
  assert.equal(plan.actions[0], other);
  assert.deepEqual(plan.actions.slice(1).map((a) => a.id), ['new1', 'new2']);
  assert.deepEqual(plan.actions[1].params, { x: '10' });
  // Copies, not the same objects: the source is untouched.
  assert.notEqual(plan.actions[1], a1);
  plan.actions[1].params.x = '99';
  assert.equal(a1.params.x, '10');
  assert.deepEqual(src.actions.map((a) => a.id), [a1.id, a2.id]);
  assert.deepEqual(dst.actions.map((a) => a.id), [other.id, old.id], 'the plan does not change the events itself');
});

test('cell drop: into an empty cell the copies go at the end', () => {
  const { hero, coin, ctx } = setup();
  const src = newEvent([], [newAction(coin.id, 'destroy')]);
  const dst = newEvent([], [newAction(hero.id, 'set_y', { y: '0' })]);
  const plan = planCellDrop({ event: src, col: coin.id }, { event: dst, col: coin.id }, ctx);
  assert.equal(plan.op, 'replace');
  assert.equal(plan.removed, 0);
  assert.deepEqual(plan.actions.map((a) => `${a.code}@${a.objectId}`), [`set_y@${hero.id}`, `destroy@${coin.id}`]);
});

test('cell drop: to another object the copies are retargeted, and what it cannot take is skipped with a reason', () => {
  const { hero, coin, ctx } = setup();
  const src = newEvent([], [newAction(hero.id, 'set_x', { x: '5' }), newAction(hero.id, 'jump'), newAction(hero.id, 'destroy')]);
  const plan = planCellDrop({ event: src, col: hero.id }, { event: src, col: coin.id }, ctx);
  assert.equal(plan.op, 'replace');
  assert.equal(plan.copied, 2);
  assert.ok(plan.actions.filter((a) => a.objectId === coin.id).every((a) => a.code !== 'jump'));
  assert.deepEqual(plan.actions.filter((a) => a.objectId === coin.id).map((a) => a.code), ['set_x', 'destroy']);
  assert.equal(plan.skipped.length, 1);
  assert.match(plan.skipped[0].reason, /needs the Platform movement/);
  // Same event: the Hero actions are still there.
  assert.equal(plan.actions.filter((a) => a.objectId === hero.id).length, 3);
  const note = dropNote(plan, { fromName: 'Hero', toName: 'Coin' });
  assert.match(note, /^Copied 2 actions from Hero to Coin\. Skipped 1: ".+" needs the Platform movement\.$/);
});

test('cell drop: object-type actions are skipped on an object of another type', () => {
  const { hero, score, ctx } = setup();
  const src = newEvent([], [newAction(hero.id, 'set_anim', { anim: 'Run' }), newAction(hero.id, 'set_value', { value: 'A', expr: '1' })]);
  const dst = newEvent();
  const plan = planCellDrop({ event: src, col: hero.id }, { event: dst, col: score.id }, ctx);
  assert.equal(plan.op, 'replace');
  assert.deepEqual(plan.actions.map((a) => a.code), ['set_value']);
  assert.match(plan.skipped[0].reason, /does not work on Score/);
});

test('cell drop: Self and other columns in object events', () => {
  const { hero, coin, ctx } = setup();
  const src = newEvent([], [newAction(SELF_REF, 'jump'), newAction(SELF_REF, 'set_x', { x: '1' })]);
  const toCoin = planCellDrop({ event: src, col: SELF_REF }, { event: newEvent(), col: coin.id }, ctx);
  assert.deepEqual(toCoin.actions.map((a) => `${a.code}@${a.objectId}`), [`set_x@${coin.id}`]);
  const back = newEvent([], [newAction(hero.id, 'jump')]);
  const toSelf = planCellDrop({ event: back, col: hero.id }, { event: newEvent(), col: SELF_REF }, ctx);
  assert.equal(toSelf.op, 'replace');
  assert.deepEqual(toSelf.actions.map((a) => `${a.code}@${a.objectId}`), [`jump@${SELF_REF}`]);
});

test('cell drop: a different system column takes nothing, so the drop is refused with a reason', () => {
  const { ctx } = setup();
  const src = newEvent([], [newAction('sound', 'play_sound', { sound: 's1' }), newAction('sound', 'stop_sounds')]);
  const dst = newEvent([], [newAction('storyboard', 'next_frame')]);
  const plan = planCellDrop({ event: src, col: 'sound' }, { event: dst, col: 'storyboard' }, ctx);
  assert.equal(plan.op, 'refuse');
  assert.match(plan.reason, /^None of these 2 actions work on Storyboard: ".+" only works in the Sound column; ".+" only works in the Sound column\.$/);
  assert.equal(dropNote(plan), plan.reason);
  // A sound action on an object column, and an object action on a system column, are refused too.
  const one = planCellDrop({ event: src, col: 'sound' }, { event: dst, col: setup().coin.id }, ctx);
  assert.equal(one.op, 'refuse');
  const { hero } = setup();
  const objToSys = planCellDrop({ event: newEvent([], [newAction(hero.id, 'destroy')]), col: hero.id }, { event: dst, col: 'sound' }, ctx);
  assert.equal(objToSys.op, 'refuse');
  assert.match(objToSys.reason, /^Can't copy that to Sound: ".+" does not belong in the Sound column\.$/);
});

test('cell drop: the same system column on another row copies everything', () => {
  const { ctx } = setup();
  const src = newEvent([], [newAction('sound', 'play_sound', { sound: 's1' })]);
  const dst = newEvent([], [newAction('sound', 'stop_sounds')]);
  const plan = planCellDrop({ event: src, col: 'sound' }, { event: dst, col: 'sound' }, ctx);
  assert.equal(plan.op, 'replace');
  assert.deepEqual(plan.actions.map((a) => a.code), ['play_sound']);
  assert.equal(dropNote(plan, { fromName: 'Sound', toName: 'Sound' }), 'Copied 1 action (replacing 1).');
});

test('cell drop: an empty cell clears the cell it is dropped on; two empty cells do nothing', () => {
  const { hero, coin, ctx } = setup();
  const keep = newAction(coin.id, 'destroy');
  const dst = newEvent([], [newAction(hero.id, 'set_x', { x: '1' }), keep, newAction(hero.id, 'jump')]);
  const src = newEvent([], [newAction(coin.id, 'destroy')]);
  const plan = planCellDrop({ event: src, col: hero.id }, { event: dst, col: hero.id }, ctx);
  assert.equal(plan.op, 'clear');
  assert.equal(plan.removed, 2);
  assert.deepEqual(plan.actions, [keep]);
  assert.equal(dropNote(plan, { toName: 'Hero' }), 'Cleared 2 actions from Hero.');
  const none = planCellDrop({ event: src, col: hero.id }, { event: newEvent(), col: hero.id }, ctx);
  assert.equal(none.op, 'none');
});

test('cell drop: dropping on itself does nothing; missing-object cells are refused', () => {
  const { hero, ctx } = setup();
  const ev = newEvent([], [newAction(hero.id, 'destroy')]);
  assert.equal(planCellDrop({ event: ev, col: hero.id }, { event: ev, col: hero.id }, ctx).op, 'none');
  assert.equal(planCellDrop({ event: ev, col: '#missing' }, { event: ev, col: hero.id }, ctx).op, 'refuse');
  assert.equal(planCellDrop({ event: ev, col: hero.id }, { event: ev, col: '#missing' }, ctx).op, 'refuse');
});

test('cell drop: disabled actions and their parameters are copied as they are', () => {
  const { hero, coin, ctx } = setup();
  const a = newAction(hero.id, 'set_position', { x: '1', y: '2' });
  a.disabled = true;
  const plan = planCellDrop({ event: newEvent([], [a]), col: hero.id }, { event: newEvent(), col: coin.id }, ctx);
  assert.equal(plan.actions[0].disabled, true);
  assert.deepEqual(plan.actions[0].params, { x: '1', y: '2' });
  assert.equal(plan.actions[0].objectId, coin.id);
});
