// Object groups ("qualifiers"): membership, picking through a group, collisions against a group,
// expressions by group name, and the project format staying optional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, place, run, steps, ev, C, A, inst } from './helpers.mjs';
import { normalizeProject, newObjectGroup, objectGroupMembers, findObjectGroup } from '../src/runtime/index.js';

/** Player + two enemy kinds in an "Enemies" group (and a Coin that is not in it). */
function arena() {
  const p = makeProject();
  const enemies = newObjectGroup('Enemies');
  p.objectGroups = [enemies];
  const player = addObject(p, 'active', 'Player');
  const bat = addObject(p, 'active', 'Bat', { values: { A: 3 } });
  const slime = addObject(p, 'active', 'Slime', { values: { A: 5 } });
  const coin = addObject(p, 'active', 'Coin');
  bat.groups = [enemies.id];
  slime.groups = [enemies.id];
  return { p, enemies, player, bat, slime, coin };
}

test('a group stands for every live instance of all its member objects', () => {
  const { p, enemies, bat, slime, coin } = arena();
  place(p, bat, 100, 100);
  place(p, bat, 200, 100);
  place(p, slime, 300, 100);
  place(p, coin, 400, 100);
  p.globals.values = [{ name: 'N', value: 0 }, { name: 'C', value: 0 }];
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'N', v: 'Count("Enemies")' }), A('system', 'set_global', { g: 'C', v: 'Count("group: enemies")' })]));
  const rt = steps(run(p), 1);
  assert.deepEqual(objectGroupMembers(p, enemies.id).sort(), [bat.id, slime.id].sort());
  assert.equal(rt.instancesOf(enemies.id).length, 3);
  assert.equal(rt.getGlobal('N'), 3);
  assert.equal(rt.getGlobal('C'), 3, '"Group: name" also works');
});

test('actions on a group reach every member; alterable values and flags work across the group', () => {
  const { p, enemies, bat, slime, coin } = arena();
  place(p, bat, 100, 100);
  place(p, slime, 300, 100);
  place(p, coin, 400, 100);
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [
    A(enemies.id, 'add_value', { letter: 'A', v: '10' }),
    A(enemies.id, 'flag_on', { flag: '2' }),
  ]));
  const rt = steps(run(p), 1);
  assert.equal(inst(rt, bat)[0].values.A, 13);
  assert.equal(inst(rt, slime)[0].values.A, 15);
  assert.equal(inst(rt, coin)[0].values.A || 0, 0, 'objects outside the group are left alone');
  assert.ok(inst(rt, bat)[0].flagBits & 4);
  assert.ok(inst(rt, slime)[0].flagBits & 4);
  assert.ok(!(inst(rt, coin)[0].flagBits & 4));
});

test('conditions on a group pick per instance, and later actions only touch the picked ones', () => {
  const { p, enemies, bat, slime } = arena();
  place(p, bat, 100, 100);
  place(p, bat, 500, 100);
  place(p, slime, 120, 100);
  place(p, slime, 520, 100);
  // X of Enemies < 300: picks the left bat and the left slime only.
  p.frames[0].events.push(ev([C(enemies.id, 'compare_x', { op: '<', v: '300' })], [
    A(enemies.id, 'set_value', { letter: 'B', v: '1' }),
    A(slime.id, 'set_value', { letter: 'C', v: '1' }),
  ]));
  const rt = steps(run(p), 1);
  const bats = inst(rt, bat).sort((a, b) => a.x - b.x);
  const slimes = inst(rt, slime).sort((a, b) => a.x - b.x);
  assert.deepEqual(bats.map((i) => i.values.B || 0), [1, 0]);
  assert.deepEqual(slimes.map((i) => i.values.B || 0), [1, 0]);
  assert.deepEqual(slimes.map((i) => i.values.C || 0), [1, 0], 'picking through the group also picks the member object');
});

test('player overlapping a group: actions after it apply only to the enemies that matched', () => {
  const { p, enemies, player, bat, slime } = arena();
  place(p, player, 100, 100);
  place(p, bat, 110, 100); // touching
  place(p, bat, 400, 100); // far away
  place(p, slime, 90, 100); // touching
  place(p, slime, 400, 300); // far away
  p.globals.values = [{ name: 'Hits', value: 0 }];
  p.frames[0].events.push(ev([C(player.id, 'overlaps', { other: enemies.id })], [
    A(enemies.id, 'destroy'),
    A('system', 'add_global', { g: 'Hits', v: '1' }),
  ]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('Hits'), 1);
  assert.deepEqual(inst(rt, bat).map((i) => i.x), [400]);
  assert.deepEqual(inst(rt, slime).map((i) => i.y), [300]);
  assert.equal(inst(rt, player).length, 1);
});

test('a member object as the action target after a group collision is scoped too', () => {
  const { p, enemies, player, bat, slime } = arena();
  place(p, player, 100, 100);
  place(p, bat, 110, 100);
  place(p, bat, 400, 100);
  place(p, slime, 600, 100);
  p.frames[0].events.push(ev([C(player.id, 'overlaps', { other: enemies.id })], [A(bat.id, 'set_value', { letter: 'B', v: '7' }), A(slime.id, 'set_value', { letter: 'B', v: '9' })]));
  const rt = steps(run(p), 1);
  assert.deepEqual(inst(rt, bat).sort((a, b) => a.x - b.x).map((i) => i.values.B || 0), [7, 0]);
  assert.deepEqual(inst(rt, slime).map((i) => i.values.B || 0), [0], 'no slime touched the player, so none is picked');
});

test('collides with a group fires once per contact, for each member', () => {
  const { p, enemies, player, bat, slime } = arena();
  place(p, player, 100, 100);
  place(p, bat, 300, 100, {}); // will be moved into the player
  place(p, slime, 500, 100);
  p.globals.values = [{ name: 'Hit', value: 0 }];
  p.frames[0].events.push(ev([C(player.id, 'collides', { other: enemies.id })], [A('system', 'add_global', { g: 'Hit', v: '1' })]));
  const rt = run(p);
  steps(rt, 2);
  assert.equal(rt.getGlobal('Hit'), 0);
  inst(rt, bat)[0].x = 110;
  steps(rt, 3);
  assert.equal(rt.getGlobal('Hit'), 1, 'once while they keep touching');
  inst(rt, slime)[0].x = 95;
  steps(rt, 3);
  assert.equal(rt.getGlobal('Hit'), 2, 'a second member starting to touch fires again');
});

test('the group collides with itself and with another group', () => {
  const { p, enemies, player, bat, slime, coin } = arena();
  const pickups = newObjectGroup('Pickups');
  p.objectGroups.push(pickups);
  coin.groups = [pickups.id];
  place(p, player, 900, 900);
  place(p, bat, 100, 100);
  place(p, slime, 110, 100); // bat and slime overlap each other
  place(p, bat, 400, 400);
  place(p, coin, 405, 400); // the second bat sits on a coin
  place(p, slime, 700, 100);
  p.frames[0].events.push(ev([C(enemies.id, 'overlaps', { other: enemies.id })], [A(enemies.id, 'set_value', { letter: 'B', v: '1' })]));
  p.frames[0].events.push(ev([C(enemies.id, 'overlaps', { other: pickups.id })], [A(pickups.id, 'destroy'), A(enemies.id, 'set_value', { letter: 'C', v: '1' })]));
  const rt = steps(run(p), 1);
  const all = rt.instancesOf(enemies.id);
  const touching = all.filter((i) => i.values.B === 1).map((i) => `${i.def.name}@${i.x}`).sort();
  assert.deepEqual(touching, ['Bat@100', 'Slime@110']);
  assert.equal(inst(rt, coin).length, 0);
  assert.deepEqual(all.filter((i) => i.values.C === 1).map((i) => `${i.def.name}@${i.x}`), ['Bat@400']);
});

test('an object that is also in the other side\'s group keeps both picks', () => {
  const { p, enemies, bat, slime } = arena();
  place(p, bat, 100, 100);
  place(p, slime, 110, 100);
  place(p, bat, 600, 100);
  // Bat overlaps Enemies: the bat that touches the slime, and the slime, are both picked.
  p.frames[0].events.push(ev([C(bat.id, 'overlaps', { other: enemies.id })], [A(enemies.id, 'set_value', { letter: 'B', v: '1' })]));
  const rt = steps(run(p), 1);
  assert.deepEqual(rt.instancesOf(enemies.id).filter((i) => i.values.B === 1).map((i) => `${i.def.name}@${i.x}`).sort(), ['Bat@100', 'Slime@110']);
});

test('not overlapping a group, number of objects in a group, pick one at random', () => {
  const { p, enemies, player, bat, slime } = arena();
  place(p, player, 100, 100);
  place(p, bat, 110, 100);
  place(p, bat, 400, 100);
  place(p, slime, 600, 100);
  p.globals.values = [{ name: 'Many', value: 0 }, { name: 'Away', value: 0 }];
  p.frames[0].events.push(ev([C(enemies.id, 'count', { op: '=', v: '3' })], [A('system', 'set_global', { g: 'Many', v: '1' })]));
  // Negated overlap from the group's side: the enemies NOT touching the player.
  p.frames[0].events.push(ev([C(enemies.id, 'overlaps', { other: player.id }, true)], [A(enemies.id, 'set_value', { letter: 'D', v: '1' })]));
  p.frames[0].events.push(ev([C('system', 'start_of_frame'), C(enemies.id, 'pick_random')], [A(enemies.id, 'add_value', { letter: 'E', v: '1' })]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('Many'), 1);
  const all = rt.instancesOf(enemies.id);
  assert.deepEqual(all.filter((i) => i.values.D === 1).map((i) => i.x).sort((a, b) => a - b), [400, 600]);
  assert.equal(all.filter((i) => i.values.E === 1).length, 1, 'exactly one enemy picked');
});

test('expressions inside a group action mean the instance being worked on', () => {
  const { p, enemies, bat, slime } = arena();
  place(p, bat, 100, 100);
  place(p, slime, 200, 100);
  // Copy each enemy's X into its own value B, by group name and by its own name.
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [
    A(enemies.id, 'set_value', { letter: 'B', v: 'X("Enemies") + Value("Enemies", "A")' }),
  ]));
  const rt = steps(run(p), 1);
  assert.equal(inst(rt, bat)[0].values.B, 103);
  assert.equal(inst(rt, slime)[0].values.B, 205);
});

test('creating and destroying members updates the group right away', () => {
  const { p, enemies, bat, slime } = arena();
  place(p, bat, 100, 100);
  p.globals.values = [{ name: 'N', value: 0 }];
  p.frames[0].events.push(ev([C('system', 'start_of_frame')], [A('create', 'create_object', { object: slime.id, x: '10', y: '10' })]));
  p.frames[0].events.push(ev([C('system', 'always')], [A('system', 'set_global', { g: 'N', v: 'Count("Enemies")' })]));
  const rt = steps(run(p), 1);
  assert.equal(rt.getGlobal('N'), 2);
});

test('a project without object groups, and broken group data, load safely', () => {
  const old = normalizeProject(JSON.parse(JSON.stringify(makeProject())));
  assert.equal(old.objectGroups, undefined, 'the new field stays optional');
  const p = makeProject();
  const bat = addObject(p, 'active', 'Bat');
  const g = newObjectGroup('Enemies', '#123456');
  p.objectGroups = [g, { id: g.id, name: 'enemies' }, { name: '' }, null, { id: 'og_x', name: 'Boss', color: 'red', icon: '  ' }];
  bat.groups = [g.id, 'og_gone', g.id];
  normalizeProject(p);
  assert.equal(p.objectGroups.length, 3);
  assert.notEqual(p.objectGroups[1].id, g.id, 'duplicate ids get a new one');
  assert.equal(p.objectGroups[1].name, 'enemies 2', 'names stay unique');
  assert.equal(p.objectGroups[2].color, undefined);
  assert.equal(p.objectGroups[2].icon, undefined);
  assert.deepEqual(bat.groups, [g.id], 'memberships of missing groups are dropped');
  assert.equal(findObjectGroup(p, 'ENEMIES').id, g.id);
  delete p.objectGroups;
  normalizeProject(p);
  assert.equal(bat.groups, undefined);
});

test('an empty group and a missing group are harmless at run time', () => {
  const { p, player } = arena();
  const empty = newObjectGroup('Nobody');
  p.objectGroups.push(empty);
  place(p, player, 100, 100);
  p.globals.values = [{ name: 'N', value: 0 }];
  p.frames[0].events.push(ev([C(player.id, 'overlaps', { other: empty.id })], [A('system', 'set_global', { g: 'N', v: '1' })]));
  p.frames[0].events.push(ev([C(player.id, 'overlaps', { other: 'og_deleted' })], [A('system', 'set_global', { g: 'N', v: '2' })]));
  p.frames[0].events.push(ev([C('system', 'always')], [A(empty.id, 'destroy')]));
  const rt = steps(run(p), 2);
  assert.equal(rt.getGlobal('N'), 0);
  assert.equal(inst(rt, player).length, 1);
  assert.deepEqual(rt.logs.filter(([l]) => l === 'error'), []);
});
