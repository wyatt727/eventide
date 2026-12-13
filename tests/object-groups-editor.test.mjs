// Object groups in the editor: usage counts, rename and delete safety, the shared name space, which
// conditions/actions fit a group, and object groups as template roles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProject, newObjectGroup, registry } from '../src/runtime/index.js';
import { walkEvents } from '../src/runtime/util.js';
import {
  objectGroupUsage, renameObjectGroupIn, removeObjectGroupFromProject, objectGroupNameProblem, addObjectGroup,
  setMembership, defFitsGroup, frameGroupIds, groupOwner,
} from '../src/editor/object-groups.js';
import { objectNameProblem, removeObjectFromProject } from '../src/editor/ops.js';
import { describeEvent } from '../src/editor/events/describe.js';
import { captureTemplate, planInsert, applyTemplate, normalizeTemplate, readTemplateFile, templateFile } from '../src/editor/templates/core.js';
import { makeProject, addObject, place, run, steps, ev, C, A, inst } from './helpers.mjs';

const lines = (p) => {
  const out = [];
  for (const f of p.frames) walkEvents(f.events, (it) => { if (it.type === 'event') out.push(...it.conditions, ...it.actions); });
  return out;
};

function arena() {
  const p = makeProject();
  const enemies = newObjectGroup('Enemies');
  p.objectGroups = [enemies];
  const player = addObject(p, 'active', 'Player');
  const bat = addObject(p, 'active', 'Bat', { values: { A: 3 } });
  bat.valueNames = { A: 'Health' };
  const slime = addObject(p, 'active', 'Slime', { values: { A: 5 } });
  slime.valueNames = { A: 'Health' };
  const coin = addObject(p, 'active', 'Coin');
  bat.groups = [enemies.id];
  slime.groups = [enemies.id];
  p.globals.values = [{ name: 'N', value: 0 }];
  // Player overlaps an enemy -> destroy that enemy; also count enemies by name.
  p.frames[0].events.push(
    ev([C(player.id, 'overlaps', { other: enemies.id })], [A(enemies.id, 'destroy')]),
    ev([C('system', 'always')], [A('system', 'set_global', { g: 'N', v: 'Count("Enemies") + Count("Group: Enemies") * 0' })]),
    ev([C(enemies.id, 'compare_value', { letter: 'A', op: '<', v: '1' })], [A(enemies.id, 'flag_on', { flag: '1' })]),
  );
  return { p, enemies, player, bat, slime, coin };
}

test('usage counts events, lines and expressions that use a group', () => {
  const { p, enemies } = arena();
  const u = objectGroupUsage(p, enemies.id);
  assert.equal(u.events, 3);
  assert.equal(u.lines, 4, 'the overlap condition, destroy, compare and flag lines');
  assert.equal(u.expressions, 1);
  assert.equal(u.members, 2);
  assert.equal(u.frames, 1);
});

test('renaming a group keeps events working and updates expressions that name it', () => {
  const { p, enemies, player, bat, slime } = arena();
  place(p, player, 100, 100);
  place(p, bat, 100, 100);
  place(p, slime, 400, 100);
  const changed = renameObjectGroupIn(p, enemies.id, 'Baddies');
  assert.equal(changed, 1);
  assert.equal(p.objectGroups[0].name, 'Baddies');
  const setN = lines(p).find((l) => l.code === 'set_global');
  assert.equal(setN.params.v, 'Count("Baddies") + Count("Group: Baddies") * 0');
  assert.match(describeEvent(p, p.frames[0].events[0]), /Group: Baddies/);
  const rt = steps(run(normalizeProject(p)), 2);
  assert.equal(inst(rt, bat).length, 0, 'the overlap still destroys the touched enemy');
  assert.equal(inst(rt, slime).length, 1);
  assert.equal(rt.getGlobal('N'), 1);
});

test('renaming an object member does not touch group events', () => {
  const { p, enemies, bat } = arena();
  bat.name = 'Vampire';
  assert.equal(objectGroupUsage(p, enemies.id).events, 3);
  assert.equal(lines(p).filter((l) => l.objectId === enemies.id).length, 3);
});

test('deleting a group removes its lines and memberships, clears optional params and keeps the objects', () => {
  const { p, enemies, player, bat, slime } = arena();
  p.frames[0].extraObjects = [enemies.id];
  p.frames[0].events.push(ev([C('system', 'always')], [A(player.id, 'set_position', { x: '0', y: '0', relativeTo: enemies.id })]));
  const before = Object.keys(p.objects).length;
  const r = removeObjectGroupFromProject(p, enemies.id);
  assert.equal(r.lines, 4);
  assert.equal(p.objectGroups, undefined, 'the optional field goes away when empty');
  assert.equal(bat.groups, undefined);
  assert.equal(slime.groups, undefined);
  assert.equal(Object.keys(p.objects).length, before);
  assert.deepEqual(p.frames[0].extraObjects, []);
  const pos = lines(p).find((l) => l.code === 'set_position');
  assert.ok(pos, 'a "relative to" parameter is cleared, not the whole action');
  assert.equal(pos.params.relativeTo, '');
  assert.ok(!lines(p).some((l) => l.objectId === enemies.id || Object.values(l.params || {}).includes(enemies.id)));
  // the project still loads and runs
  steps(run(normalizeProject(p)), 2);
});

test('deleting a member object strips only that object', () => {
  const { p, enemies, bat } = arena();
  removeObjectFromProject(p, bat.id);
  assert.equal(objectGroupUsage(p, enemies.id).events, 3);
  assert.equal(objectGroupUsage(p, enemies.id).members, 1);
});

test('objects and object groups share one name space', () => {
  const { p, enemies, bat } = arena();
  assert.equal(objectNameProblem(p, 'enemies'), 'An object group already has that name.');
  assert.equal(objectGroupNameProblem(p, 'Bat'), 'An object already has that name.');
  assert.equal(objectGroupNameProblem(p, 'ENEMIES'), 'Another object group already has that name.');
  assert.equal(objectGroupNameProblem(p, 'Enemies', enemies.id), null, 'its own name is fine');
  assert.ok(objectGroupNameProblem(p, 'Bad "name"'));
  assert.ok(objectGroupNameProblem(p, '  '));
  const g = addObjectGroup(p, { name: 'Pickups', icon: '⭐️x' });
  assert.equal(g.name, 'Pickups');
  assert.ok(/^#[0-9a-f]{6}$/i.test(g.color));
  assert.ok(setMembership(p, bat.id, g.id, true));
  assert.deepEqual(bat.groups, [enemies.id, g.id]);
  setMembership(p, bat.id, g.id, true);
  assert.deepEqual(bat.groups, [enemies.id, g.id], 'joining twice does nothing');
  setMembership(p, bat.id, enemies.id, false);
  assert.deepEqual(bat.groups, [g.id]);
});

test('type-specific lines fit a group only when every member fits', () => {
  const { p, enemies } = arena();
  const anyObject = [...registry.actions.values()].find((d) => d.target === 'object');
  const activeOnly = [...registry.actions.values()].find((d) => Array.isArray(d.target) && d.target.includes('active') && !d.target.includes('counter'));
  assert.ok(defFitsGroup(p, anyObject, enemies.id));
  if (activeOnly) {
    assert.ok(defFitsGroup(p, activeOnly, enemies.id));
    const text = addObject(p, 'counter', 'Score');
    text.groups = [enemies.id];
    assert.ok(!defFitsGroup(p, activeOnly, enemies.id), 'a counter in the group rules out Active-only lines');
  }
  assert.ok(!defFitsGroup(p, { target: 'system' }, enemies.id));
  assert.deepEqual(groupOwner(p, enemies.id).valueNames, { A: 'Health' });
  assert.deepEqual(frameGroupIds(p, p.frames[0]), [enemies.id]);
});

test('templates turn object groups into group roles and map them on insert', () => {
  const { p, enemies, player, bat } = arena();
  const tpl = captureTemplate(p, p.frames[0].events, { name: 'Stomp' });
  assert.equal(tpl.objectGroups.length, 1);
  const og = tpl.objectGroups[0];
  assert.equal(og.name, 'Enemies');
  assert.equal(og.color, enemies.color);
  const batRole = tpl.roles.find((r) => r.name === 'Bat');
  assert.equal(batRole, undefined, 'members the rows never mention are not roles');
  const all = [];
  walkEvents(tpl.events, (it) => { if (it.type === 'event') all.push(...it.conditions, ...it.actions); });
  assert.ok(all.some((l) => l.objectId === `@ogroup:${og.key}`));
  assert.ok(all.some((l) => l.params.other === `@ogroup:${og.key}`));
  assert.ok(!JSON.stringify(tpl.events).includes(enemies.id), 'no project ids leak into the template');
  // survives a file round trip
  const back = readTemplateFile(templateFile(tpl))[0];
  assert.deepEqual(back.objectGroups, normalizeTemplate(tpl).objectGroups);

  // 1) into a project that has an "enemies" group: matched by name
  const q = makeProject();
  const foes = newObjectGroup('enemies');
  q.objectGroups = [foes];
  const hero = addObject(q, 'active', 'Player');
  const ghost = addObject(q, 'active', 'Ghost');
  ghost.groups = [foes.id];
  const plan = planInsert(tpl, q);
  assert.deepEqual(plan.objectGroups[og.key], { groupId: foes.id });
  assert.deepEqual(plan.roles[tpl.roles.find((r) => r.name === 'Player').key], { objectId: hero.id });
  const r = applyTemplate(q, q.frames[0], tpl, plan);
  assert.equal(r.createdObjectGroups.length, 0);
  const qLines = lines(q);
  assert.ok(qLines.some((l) => l.code === 'overlaps' && l.objectId === hero.id && l.params.other === foes.id));
  assert.ok(qLines.some((l) => l.code === 'destroy' && l.objectId === foes.id));
  assert.equal(qLines.find((l) => l.code === 'set_global').params.v, 'Count("enemies") + Count("Group: enemies") * 0');
  place(q, hero, 100, 100);
  place(q, ghost, 100, 100);
  q.globals.values = q.globals.values.length ? q.globals.values : [{ name: 'N', value: 0 }];
  const rt = steps(run(normalizeProject(q)), 2);
  assert.equal(inst(rt, ghost).length, 0, 'the inserted rows work on the mapped group');

  // 2) into an empty project: a new group is made, with a fresh id
  const e = makeProject();
  const r2 = applyTemplate(e, e.frames[0], tpl, planInsert(tpl, e));
  assert.equal(r2.createdObjectGroups.length, 1);
  assert.equal(e.objectGroups[0].name, 'Enemies');
  assert.notEqual(e.objectGroups[0].id, enemies.id);
  assert.ok(lines(e).some((l) => l.objectId === e.objectGroups[0].id));
  assert.ok(r2.notes.some((n) => n.includes('no objects yet')));

  // 3) a chosen new name that clashes with an object gets a free name
  const c = makeProject();
  addObject(c, 'active', 'Enemies');
  const plan3 = planInsert(tpl, c);
  const r3 = applyTemplate(c, c.frames[0], tpl, plan3);
  assert.equal(r3.createdObjectGroups[0].name, 'Enemies 2');
  assert.match(lines(c).find((l) => l.code === 'set_global').params.v, /Count\("Enemies 2"\)/);
  void bat;
  void player;
});

test('template group roles remember members: objects the insert makes join the group', () => {
  const { p, enemies, bat } = arena();
  const rows = [ev([C(bat.id, 'overlaps', { other: enemies.id })], [A(enemies.id, 'destroy')])];
  const tpl = captureTemplate(p, rows);
  assert.deepEqual(tpl.objectGroups[0].members, [tpl.roles[0].key]);
  const e = makeProject();
  const r = applyTemplate(e, e.frames[0], tpl, planInsert(tpl, e));
  const madeBat = r.created[0];
  assert.deepEqual(madeBat.groups, [r.createdObjectGroups[0].id]);
  assert.ok(!r.notes.some((n) => n.includes('no objects yet')));
  // normalizeTemplate drops member keys that are not roles
  const t2 = normalizeTemplate({ ...tpl, objectGroups: [{ key: 'og1', name: 'X"Y', members: ['nope', tpl.roles[0].key], color: 'red' }] });
  assert.deepEqual(t2.objectGroups, [{ key: 'og1', name: 'XY', members: [tpl.roles[0].key] }]);
});

test('old templates without object groups still insert', () => {
  const p = makeProject();
  const t = normalizeTemplate({ name: 'Old', roles: [], events: [{ type: 'event', conditions: [{ objectId: 'system', code: 'always', params: {} }], actions: [] }] });
  assert.deepEqual(t.objectGroups, []);
  const r = applyTemplate(p, p.frames[0], t, planInsert(t, p));
  assert.deepEqual(r.createdObjectGroups, []);
  assert.equal(p.objectGroups, undefined);
});
