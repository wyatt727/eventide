// Eventide 1.5 editor side: Clone object (deep copy, naming), Duplicate / Clone grids (counts, positions, one undo
// step), object event sheets in the editor (commit + tidy, paste Self), and project-wide edits that now reach
// objects' own events. No DOM: the editor's app object works headlessly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProject, addObject, place, run, steps, ev, C, A, newGroup, inst } from './helpers.mjs';
import { SELF_REF, normalizeProject, newObjectGroup } from '../src/runtime/index.js';
import { app } from '../src/editor/app.js';
import {
  nextCloneName, cloneDefinition, objectNameProblem, renameInExpressions, removeObjectFromProject, objectUsage, forEachLine,
} from '../src/editor/ops.js';
import {
  gridOffsets, gridExtra, gridStep, gridCount, duplicateGridCopies, cloneGrid, cloneNames, nameRange, GRID_MAX,
} from '../src/editor/grid-copies.js';
import { sheet, setSheet, commitSheet, sheetState } from '../src/editor/events/sheet.js';
import * as evops from '../src/editor/events/ops.js';
import { removeObjectGroupFromProject, objectGroupUsage, renameObjectGroupIn } from '../src/editor/object-groups.js';

const S = SELF_REF;
const byName = (p, n) => Object.values(p.objects).find((o) => o.name === n);
const names = (p) => Object.values(p.objects).map((o) => o.name);

/** An "Enemy" with art, values, texts, flags, names, a group, movement, collision settings and its own events. */
function enemyProject() {
  const p = makeProject();
  const g = newObjectGroup('Enemies');
  p.objectGroups = [g];
  const enemy = addObject(p, 'active', 'Enemy', { values: { A: 3, B: 7 }, movement: { type: 'bouncing', speed: 4 } });
  enemy.valueNames = { A: 'Health', B: 'Speed' };
  enemy.strings = { A: 'grr' };
  enemy.stringNames = { A: 'Mood' };
  enemy.flags = { 2: true };
  enemy.groups = [g.id];
  enemy.props.fineCollision = true;
  enemy.props.animations[0].directions[0][0].ax = 5;
  const grp = newGroup('Brain');
  grp.events = [ev([C('system', 'always')], [A(S, 'add_value', { letter: 'A', v: '1' })])];
  enemy.events = [
    ev([C(S, 'compare_x', { op: '>', v: 'X("Enemy") - 1' })], [A(S, 'set_value', { letter: 'B', v: 'Value("Enemy", "A") + Value("Self", "A")' })]),
    ev([C('system', 'every', { ms: '1000' })], [A('system', 'deactivate_group', { group: grp.id })]),
    ev([C(S, 'overlaps', { other: enemy.id })], [A(enemy.id, 'set_value', { letter: 'A', v: '0' })]),
    grp,
  ];
  return { p, enemy, g, grp };
}

// ---------------------------------------------------------------- naming
test('clone names: Enemy -> Enemy 2 -> Enemy 3, and cloning "Enemy 2" gives "Enemy 3"', () => {
  const { p, enemy } = enemyProject();
  assert.equal(nextCloneName(p, 'Enemy'), 'Enemy 2');
  const e2 = cloneDefinition(enemy, nextCloneName(p, enemy.name));
  p.objects[e2.id] = e2;
  assert.equal(e2.name, 'Enemy 2');
  assert.equal(nextCloneName(p, 'Enemy'), 'Enemy 3');
  assert.equal(nextCloneName(p, 'Enemy 2'), 'Enemy 3');
  // names are checked against object groups too, and the first free number is used
  p.objectGroups.push(newObjectGroup('Enemy 3'));
  assert.equal(nextCloneName(p, 'Enemy 2'), 'Enemy 4');
  assert.deepEqual(cloneNames(p, 'Enemy', 3), ['Enemy 4', 'Enemy 5', 'Enemy 6']);
  assert.equal(nameRange(['Enemy 2']), 'Enemy 2');
  assert.equal(nameRange(['Enemy 2', 'Enemy 3']), 'Enemy 2 and Enemy 3');
  assert.equal(nameRange(['A 2', 'A 3', 'A 4', 'A 5']), 'A 2 to A 5');
});

test('"Self" is kept for object events and cannot be an object name', () => {
  const p = makeProject();
  assert.match(objectNameProblem(p, 'Self'), /Self/);
  assert.match(objectNameProblem(p, ' self '), /Self/);
  assert.equal(objectNameProblem(p, 'Selfie'), null);
  app.loadProject(p);
  assert.equal(app.uniqueObjectName('Self'), 'Self 2');
});

// ---------------------------------------------------------------- deep copy
test('Clone object copies everything and the copy is independent', () => {
  const { p, enemy, g, grp } = enemyProject();
  const before = JSON.stringify(enemy);
  const c = cloneDefinition(enemy, 'Enemy 2');
  p.objects[c.id] = c;
  assert.notEqual(c.id, enemy.id);
  assert.equal(c.name, 'Enemy 2');
  assert.equal(c.type, 'active');
  // pictures and animations, hot spot and action point
  assert.deepEqual(c.props.animations, enemy.props.animations);
  assert.equal(c.props.animations[0].directions[0][0].ax, 5);
  assert.equal(c.props.fineCollision, true);
  // values, texts, flags with names and starting values
  assert.deepEqual(c.values, { A: 3, B: 7 });
  assert.deepEqual(c.valueNames, { A: 'Health', B: 'Speed' });
  assert.deepEqual(c.strings, { A: 'grr' });
  assert.deepEqual(c.stringNames, { A: 'Mood' });
  assert.deepEqual(c.flags, { 2: true });
  // groups and movement
  assert.deepEqual(c.groups, [g.id]);
  assert.deepEqual(c.movement, { type: 'bouncing', speed: 4 });
  // its own events came along
  assert.equal(c.events.length, 4);
  // nothing is shared: changing the clone leaves the original as it was
  c.values.A = 99;
  c.valueNames.A = 'Other';
  c.props.animations[0].name = 'Changed';
  c.movement.speed = 1;
  c.groups.push('og_x');
  c.events[0].actions[0].params.v = '0';
  c.events.pop();
  assert.equal(JSON.stringify(enemy), before);
  assert.ok(grp);
});

test('the cloned events get fresh ids, point at the clone, keep Self, and switch their own groups', () => {
  const { enemy, grp } = enemyProject();
  const c = cloneDefinition(enemy, 'Enemy 2');
  const ids = (list) => {
    const out = [];
    const walk = (items) => items.forEach((it) => {
      out.push(it.id);
      if (it.type === 'group') walk(it.events);
      else if (it.type === 'event') [...it.conditions, ...it.actions].forEach((l) => out.push(l.id));
    });
    walk(list);
    return out;
  };
  const a = new Set(ids(enemy.events));
  assert.ok(ids(c.events).every((id) => id && !a.has(id)), 'every row and line has a new id');
  // Self stays Self; the original's own id becomes the clone's
  assert.equal(c.events[0].conditions[0].objectId, S);
  assert.equal(c.events[2].conditions[0].params.other, c.id);
  assert.equal(c.events[2].actions[0].objectId, c.id);
  // expressions that named the original now name the clone; "Self" stays
  assert.equal(c.events[0].conditions[0].params.v, 'X("Enemy 2") - 1');
  assert.equal(c.events[0].actions[0].params.v, 'Value("Enemy 2", "A") + Value("Self", "A")');
  // "Deactivate group" points at the clone's own copy of the group
  const cg = c.events[3];
  assert.equal(cg.type, 'group');
  assert.notEqual(cg.id, grp.id);
  assert.equal(c.events[1].actions[0].params.group, cg.id);
  // the original is untouched
  assert.equal(enemy.events[1].actions[0].params.group, grp.id);
});

test('an object without events clones without an events list (the file stays the same shape)', () => {
  const p = makeProject();
  const box = addObject(p, 'active', 'Box');
  const c = cloneDefinition(box, 'Box 2');
  assert.equal('events' in c, false);
});

test('clone runs its own events, independent of the original', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy', { values: { A: 0 } });
  enemy.events = [ev([C('system', 'always')], [A(S, 'add_value', { letter: 'A', v: '1' })])];
  place(p, enemy, 50, 50);
  const c = cloneDefinition(enemy, 'Enemy 2');
  p.objects[c.id] = c;
  place(p, c, 150, 50);
  place(p, c, 250, 50);
  // change only the clone's events: it now adds 10
  c.events[0].actions[0].params.v = '10';
  const rt = steps(run(normalizeProject(JSON.parse(JSON.stringify(p)))), 3);
  const e = rt.instancesOf(enemy.id);
  const e2 = rt.instancesOf(c.id);
  assert.deepEqual(e.map((i) => i.values.A), [3]);
  assert.deepEqual(e2.map((i) => i.values.A), [30, 30]);
  assert.equal(rt.logs.length, 0, JSON.stringify(rt.logs));
});

test('frame events do not pick up a clone automatically; an object group covers both', () => {
  const p = makeProject();
  const g = newObjectGroup('Enemies');
  p.objectGroups = [g];
  const enemy = addObject(p, 'active', 'Enemy', { values: { A: 0 } });
  enemy.groups = [g.id];
  place(p, enemy, 50, 50);
  const c = cloneDefinition(enemy, 'Enemy 2');
  p.objects[c.id] = c;
  place(p, c, 150, 50);
  p.frames[0].events = [
    ev([C('system', 'always')], [A(enemy.id, 'add_value', { letter: 'A', v: '1' })]),
    ev([C('system', 'always')], [A(g.id, 'add_value', { letter: 'A', v: '100' })]),
  ];
  const rt = steps(run(p), 1);
  assert.equal(rt.instancesOf(enemy.id)[0].values.A, 101);
  assert.equal(rt.instancesOf(c.id)[0].values.A, 100);
});

// ---------------------------------------------------------------- grids
test('grid cells: counts include the original; offsets are size + gap apart, row by row', () => {
  assert.equal(gridExtra({ across: 3, down: 3 }), 8);
  assert.equal(gridExtra({ across: 1, down: 1 }), 0);
  assert.equal(gridExtra({ across: 2, down: 1 }), 1);
  const cells = gridOffsets({ across: 3, down: 2, stepX: 40, stepY: 30 });
  assert.deepEqual(cells.map((c) => [c.dx, c.dy]), [[40, 0], [80, 0], [0, 30], [40, 30], [80, 30]]);
  assert.equal(gridStep(32, 0), 32);
  assert.equal(gridStep(32, 8), 40);
  assert.equal(gridStep(32, -100), 1);
  assert.equal(gridCount(0), 1);
  assert.equal(gridCount(999), GRID_MAX);
  assert.equal(gridCount('x', 2), 2);
});

test('Duplicate 3 x 3 = the original + 8 placed copies of the same object, in a grid', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  const o = place(p, enemy, 100, 100, { layer: 0, scaleX: 2 });
  const copies = duplicateGridCopies([o], { across: 3, down: 3, stepX: 32, stepY: 32 });
  assert.equal(copies.length, 8);
  assert.ok(copies.every((c) => c.objectId === enemy.id && c.id !== o.id && c.scaleX === 2));
  assert.equal(new Set(copies.map((c) => c.id)).size, 8);
  const pos = copies.map((c) => `${c.x},${c.y}`);
  assert.deepEqual(pos, ['132,100', '164,100', '100,132', '132,132', '164,132', '100,164', '132,164', '164,164']);
  // several selected: the whole selection repeats per cell
  const o2 = place(p, enemy, 120, 100);
  assert.equal(duplicateGridCopies([o, o2], { across: 2, down: 2, stepX: 60, stepY: 40 }).length, 6);
});

test('Clone 3 x 3 = the original + 8 new objects (Enemy 2 to Enemy 9), one placed copy each', () => {
  const { p, enemy } = enemyProject();
  const frame = p.frames[0];
  const o = place(p, enemy, 64, 64);
  const before = Object.keys(p.objects).length;
  const made = cloneGrid(p, enemy.id, { across: 3, down: 3, stepX: 32, stepY: 32 }, { frame, instance: o });
  assert.equal(made.defs.length, 8);
  assert.equal(Object.keys(p.objects).length, before + 8);
  assert.deepEqual(made.defs.map((d) => d.name), ['Enemy 2', 'Enemy 3', 'Enemy 4', 'Enemy 5', 'Enemy 6', 'Enemy 7', 'Enemy 8', 'Enemy 9']);
  assert.equal(made.instances.length, 8);
  made.instances.forEach((fi, i) => assert.equal(fi.objectId, made.defs[i].id));
  assert.deepEqual(made.instances.map((fi) => `${fi.x},${fi.y}`), ['96,64', '128,64', '64,96', '96,96', '128,96', '64,128', '96,128', '128,128']);
  // the original keeps its one copy, each clone has exactly one
  assert.equal(frame.instances.filter((x) => x.objectId === enemy.id).length, 1);
  for (const d of made.defs) assert.equal(frame.instances.filter((x) => x.objectId === d.id).length, 1);
  // every clone has its own events
  for (const d of made.defs) assert.equal(d.events.length, 4);
});

test('Clone with no placed copy makes the new objects without placing them', () => {
  const { p, enemy } = enemyProject();
  const made = cloneGrid(p, enemy.id, { across: 2, down: 1, stepX: 32, stepY: 32 }, { frame: p.frames[0], instance: null });
  assert.equal(made.defs.length, 1);
  assert.equal(made.instances.length, 0);
  assert.equal(made.defs[0].name, 'Enemy 2');
  assert.equal(p.frames[0].instances.length, 0);
});

test('a Duplicate or Clone grid is one undo step', () => {
  const { p, enemy } = enemyProject();
  const o = place(p, enemy, 64, 64);
  app.loadProject(p);
  const count = () => app.project.frames[0].instances.length;
  const objs = () => Object.keys(app.project.objects).length;
  const n0 = count();
  const d0 = objs();
  const copies = duplicateGridCopies([app.project.frames[0].instances[0]], { across: 3, down: 3, stepX: 32, stepY: 32 });
  app.commit('Duplicate 3 x 3', (pp) => { pp.frames[0].instances.push(...copies); });
  assert.equal(count(), n0 + 8);
  app.commit('Clone "Enemy" 3 x 3', (pp) => {
    const fr = pp.frames[0];
    cloneGrid(pp, enemy.id, { across: 3, down: 3, stepX: 32, stepY: 32 }, { frame: fr, instance: fr.instances.find((x) => x.id === o.id) });
  });
  assert.equal(objs(), d0 + 8);
  assert.equal(count(), n0 + 16);
  app.undo();
  assert.equal(objs(), d0);
  assert.equal(count(), n0 + 8);
  app.undo();
  assert.equal(count(), n0);
  app.redo();
  app.redo();
  assert.equal(objs(), d0 + 8);
  assert.deepEqual(names(app.project).slice(-2), ['Enemy 8', 'Enemy 9']);
});

test('a cloned project round-trips through the file format', () => {
  const { p, enemy } = enemyProject();
  const o = place(p, enemy, 64, 64);
  cloneGrid(p, enemy.id, { across: 2, down: 2, stepX: 32, stepY: 32 }, { frame: p.frames[0], instance: o });
  const text = JSON.stringify(p);
  const back = normalizeProject(JSON.parse(text));
  assert.equal(JSON.stringify(back.objects), JSON.stringify(normalizeProject(JSON.parse(text)).objects));
  const e4 = byName(back, 'Enemy 4');
  assert.ok(e4 && e4.events.length === 4);
  const rt = steps(run(back), 2);
  assert.equal(rt.logs.filter((l) => l[0] === 'error').length, 0, JSON.stringify(rt.logs));
  assert.equal(inst(rt, e4).length, 1);
});

// ---------------------------------------------------------------- the event editor on an object's events
test('editing an object\'s events: commitSheet edits that object, and an emptied sheet is removed again', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  app.loadProject(p);
  assert.equal(sheet().isObjectSheet, undefined);
  setSheet(enemy.id);
  assert.equal(sheetState.objectId, enemy.id);
  const v = sheet();
  assert.equal(v.isObjectSheet, true);
  assert.equal(v.name, 'Enemy events');
  assert.deepEqual(v.events, []);
  commitSheet('New event', (holder) => { holder.events.push(ev([C(S, 'compare_x', { op: '>', v: '1' })], [])); });
  assert.equal(app.project.objects[enemy.id].events.length, 1);
  assert.equal(app.project.frames[0].events.length, 0);
  commitSheet('Delete event', (holder) => { holder.events.length = 0; });
  assert.equal('events' in app.project.objects[enemy.id], false, 'an empty sheet leaves no trace in the file');
  // undo brings it back, still on the object
  app.undo();
  assert.equal(app.project.objects[enemy.id].events.length, 1);
  // deleting the object (or undoing its creation) falls back to frame events
  app.commit('Delete', (pp) => { delete pp.objects[enemy.id]; });
  assert.equal(sheet(), app.frame);
  assert.equal(sheetState.objectId, null);
});

test('copying a Self line into frame events turns Self into the object; into another object it stays Self', () => {
  const p = makeProject();
  const enemy = addObject(p, 'active', 'Enemy');
  const bat = addObject(p, 'active', 'Bat');
  enemy.events = [ev([C(S, 'compare_x', { op: '>', v: 'X("Self") + 1' })], [A(S, 'set_value', { letter: 'A', v: 'Value("Self", "A")' })])];
  app.loadProject(p);
  setSheet(enemy.id);
  const id = app.project.objects[enemy.id].events[0].id;
  assert.ok(evops.copyItems([id]));
  // into another object's events: stays Self
  setSheet(bat.id);
  evops.pasteItems();
  const b = app.project.objects[bat.id].events[0];
  assert.equal(b.conditions[0].objectId, S);
  assert.equal(b.conditions[0].params.v, 'X("Self") + 1');
  // into frame events: becomes Enemy
  setSheet(null);
  evops.pasteItems();
  const f = app.project.frames[0].events[0];
  assert.equal(f.conditions[0].objectId, enemy.id);
  assert.equal(f.conditions[0].params.v, 'X("Enemy") + 1');
  assert.equal(f.actions[0].objectId, enemy.id);
  assert.equal(f.actions[0].params.v, 'Value("Enemy", "A")');
  assert.equal(evops.selfToName('Distance("Player", "self")', 'Bat'), 'Distance("Player", "Bat")');
  assert.equal(evops.selfToName('"Self" text', 'Bat'), '"Self" text');
});

// ---------------------------------------------------------------- project-wide edits reach object events
test('rename, usage and delete reach objects\' own events', () => {
  const p = makeProject();
  const hero = addObject(p, 'active', 'Hero');
  const enemy = addObject(p, 'active', 'Enemy');
  enemy.events = [
    ev([C(S, 'overlaps', { other: hero.id })], [A(S, 'set_x', { v: 'X("Hero") + 4' })]),
    ev([C('system', 'always')], [A(hero.id, 'set_value', { letter: 'A', v: '1' })]),
  ];
  enemy.extraObjects = [hero.id];
  let lines = 0;
  forEachLine(p, (line, kind, e, holder, hk) => { if (hk === 'object' && holder === enemy) lines++; });
  assert.equal(lines, 4);
  assert.equal(objectUsage(hero.id, p).events, 2);
  assert.equal(renameInExpressions(p, 'Hero', 'Knight'), 1);
  assert.equal(enemy.events[0].actions[0].params.v, 'X("Knight") + 4');
  const r = removeObjectFromProject(p, hero.id);
  assert.equal(r.lines, 2);
  assert.equal(enemy.events[0].conditions.length, 0);
  assert.equal(enemy.events[1].actions.length, 0);
  assert.equal('extraObjects' in enemy, false);
});

test('object groups: usage, rename and delete reach objects\' own events', () => {
  const p = makeProject();
  const g = newObjectGroup('Foes');
  p.objectGroups = [g];
  const enemy = addObject(p, 'active', 'Enemy');
  enemy.events = [ev([C(S, 'overlaps', { other: g.id })], [A(S, 'set_x', { v: 'Count("Foes")' })])];
  const u = objectGroupUsage(p, g.id);
  assert.equal(u.lines, 1);
  assert.equal(u.expressions, 1);
  assert.equal(u.frames, 0);
  assert.equal(renameObjectGroupIn(p, g.id, 'Baddies'), 1);
  assert.equal(enemy.events[0].actions[0].params.v, 'Count("Baddies")');
  assert.equal(removeObjectGroupFromProject(p, g.id).lines, 1);
  assert.equal(enemy.events[0].conditions.length, 0);
});
