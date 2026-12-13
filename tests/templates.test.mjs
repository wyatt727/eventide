// Event templates: capture rows into roles, rename roles, plan and apply an insert, the library and its files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeProject, newGroup, newComment, newSoundAsset, newFrame,
} from '../src/runtime/index.js';
import { walkEvents } from '../src/runtime/util.js';
import {
  captureTemplate, renameRoles, planInsert, applyTemplate, visitExpression, exampleTemplate, normalizeTemplate,
  readTemplateFile, templateFile, incompatibleLines, roleUsage, EXAMPLE_ID, EXAMPLE_PAD_ID, examplePadTemplate,
} from '../src/editor/templates/core.js';
import { createLibrary, memoryStorage, STORAGE_KEY } from '../src/editor/templates/library.js';
import { app } from '../src/editor/app.js';
import { makeProject, addObject, place, run, steps, newEvent, C, A } from './helpers.mjs';

const allLines = (items) => {
  const out = [];
  walkEvents(items, (it) => {
    if (it.type === 'event') out.push(...it.conditions, ...it.actions);
  });
  return out;
};
const allIds = (items) => {
  const ids = [];
  walkEvents(items, (it) => {
    ids.push(it.id);
    for (const l of [...(it.conditions || []), ...(it.actions || [])]) ids.push(l.id);
  });
  return ids;
};

/** A project with a hand-made movement group that uses a bit of everything. */
function sourceProject() {
  const p = makeProject();
  const hero = addObject(p, 'active', 'Gloomling');
  hero.valueNames = { A: 'Speed', C: 'Hp' };
  hero.values = { A: 4, C: 10 };
  hero.stringNames = { B: 'Mood' };
  hero.strings = { B: 'calm' };
  const coin = addObject(p, 'active', 'Coin');
  const score = addObject(p, 'counter', 'Score display');
  p.globals.values.push({ name: 'Lives', value: 3 });
  p.globals.strings.push({ name: 'Message', value: 'hi' });
  const boss = newFrame('Boss room', p.settings);
  p.frames.push(boss);
  const snd = newSoundAsset('Ding', 'synth', { synth: { wave: 'sine', freq: 880, freqEnd: 440, duration: 0.2, volume: 0.5, noise: false } });
  p.assets.sounds[snd.id] = snd;
  const outside = newGroup('Pause stuff');
  const g = newGroup('Hero moves');
  const inner = newGroup('Inner');
  inner.events = [newEvent([C('system', 'always')], [A(hero.id, 'add_value', { letter: 'C', v: '1' })])];
  const off = newEvent([C('input', 'key_down', { key: 'Space' })], [A(hero.id, 'set_string', { letter: 'B', v: '"happy"' })]);
  off.enabled = false;
  g.events = [
    newComment('Moves the hero'),
    newEvent([C('input', 'key_down', { key: 'ArrowRight' })], [A(hero.id, 'set_x', { v: 'X("Gloomling") + Value("Gloomling", "Speed")' })]),
    newEvent([C(hero.id, 'compare_value', { letter: 'Speed', op: '>', v: '0' }), C(hero.id, 'collides', { other: coin.id })],
      [A(coin.id, 'destroy'), A('system', 'add_global', { g: 'Lives', v: '1' }), A('sound', 'play_sound', { sound: snd.id, volume: '100', loop: false }),
        A(score.id, 'set_counter', { v: 'Global("Lives") + Distance("Gloomling", "Coin")' })]),
    newEvent([C(hero.id, 'flag_is_on', { flag: '2' })], [A('frame', 'goto_frame', { frame: boss.id }), A('system', 'deactivate_group', { group: outside.id }), A('system', 'activate_group', { group: inner.id })]),
    newEvent([C('system', 'compare_global_string', { g: 'Message', op: '=', v: '"hi"' })], [A('system', 'set_global', { g: 'Lives', v: 'Lives + Flag("Gloomling", 5)' })]),
    off,
    inner,
  ];
  p.frames[0].events = [outside, g];
  place(p, hero, 100, 100);
  place(p, coin, 200, 100);
  return { p, hero, coin, score, g, inner, outside, boss, snd };
}

test('visitExpression finds object names, letters, flags and globals; rewrites keep quotes and escapes', () => {
  const seen = [];
  visitExpression('X("A") + Distance("A", \'B\') + Value("A", "Speed") + AltText("B", "c") + Flag("A", 3) + Global("Lives") + GlobalText("Msg") + Score + Str("X(\\"A\\")")', (r) => {
    seen.push(r);
    return undefined;
  });
  const kinds = seen.map((r) => `${r.kind}:${r.name || r.object || ''}:${r.letter || r.n || ''}`);
  assert.ok(kinds.includes('object:A:'));
  assert.ok(kinds.includes('object:B:'));
  assert.ok(kinds.includes('letter:A:Speed'));
  assert.ok(kinds.includes('letter:B:c'));
  assert.ok(kinds.includes('flag:A:3'));
  assert.ok(kinds.includes('global:Lives:'));
  assert.ok(kinds.includes('global:Msg:'));
  assert.ok(kinds.includes('bare:Score:'));
  // swapping two names in one pass does not mix them up; text that only looks like a call is left alone
  const out = visitExpression('Distance("A", \'B\') + X("a") + Str("X(\\"A\\")")', (r) => (r.kind === 'object' ? { a: 'B', b: 'A' }[r.name.toLowerCase()] : undefined));
  assert.equal(out, 'Distance("B", \'A\') + X("B") + Str("X(\\"A\\")")');
  // broken expressions come back unchanged
  assert.equal(visitExpression('X("A" +', () => 'Z'), 'X("A" +');
});

test('captureTemplate turns objects into roles and lists values, texts, flags, globals, frames, sounds and outside groups', () => {
  const { p, g } = sourceProject();
  const t = captureTemplate(p, g, { description: 'test' });
  assert.equal(t.name, 'Hero moves');
  assert.equal(t.format, 'eventide-template');
  const names = t.roles.map((r) => r.name).sort();
  assert.deepEqual(names, ['Coin', 'Gloomling', 'Score display']);
  const hero = t.roles.find((r) => r.name === 'Gloomling');
  assert.equal(hero.type, 'active');
  assert.deepEqual(hero.values.map((v) => [v.letter, v.name, v.value]), [['A', 'Speed', 4], ['C', 'Hp', 10]]);
  assert.deepEqual(hero.strings, [{ letter: 'B', name: 'Mood', value: 'calm' }]);
  assert.deepEqual(hero.flags, [2, 5]);
  assert.deepEqual(t.globals.values, [{ name: 'Lives', value: 3 }]);
  assert.deepEqual(t.globals.strings, [{ name: 'Message', value: 'hi' }]);
  assert.deepEqual(t.frames.map((f) => f.name), ['Boss room']);
  assert.equal(t.sounds[0].name, 'Ding');
  assert.equal(t.sounds[0].synth.freq, 880);
  assert.deepEqual(t.groupRefs.map((x) => x.name), ['Pause stuff']);
  // no project ids survive in the rows except the inner group's own id
  const json = JSON.stringify(t.events);
  for (const id of Object.keys(p.objects)) assert.ok(!json.includes(id), 'object id left in template');
  assert.ok(!json.includes(p.frames[1].id));
  assert.ok(json.includes('@role:'));
  // rows keep comments, groups, enable states and expressions as typed
  const root = t.events[0];
  assert.equal(root.events[0].type, 'comment');
  assert.equal(root.events[5].enabled, false);
  assert.equal(root.events[6].type, 'group');
  const setX = root.events[1].actions[0];
  assert.match(setX.objectId, /^@role:r\d$/);
  assert.equal(setX.params.v, 'X("Gloomling") + Value("Gloomling", "Speed")');
  // the source project is untouched
  assert.equal(p.frames[0].events[1].events[1].actions[0].objectId, Object.values(p.objects).find((o) => o.name === 'Gloomling').id);
});

test('renameRoles renames roles and the expressions that name them', () => {
  const { p, g } = sourceProject();
  const t = captureTemplate(p, g);
  const hero = t.roles.find((r) => r.name === 'Gloomling');
  const coin = t.roles.find((r) => r.name === 'Coin');
  const r = renameRoles(t, { [hero.key]: 'Player', [coin.key]: 'Gloomling' });
  assert.equal(r.roles.find((x) => x.key === hero.key).name, 'Player');
  assert.equal(r.roles.find((x) => x.key === coin.key).name, 'Gloomling');
  const lines = allLines(r.events);
  const setX = lines.find((l) => l.code === 'set_x');
  assert.equal(setX.params.v, 'X("Player") + Value("Player", "Speed")');
  const counter = lines.find((l) => l.code === 'set_counter');
  assert.equal(counter.params.v, 'Global("Lives") + Distance("Player", "Gloomling")');
  // the original is not changed
  assert.equal(allLines(t.events).find((l) => l.code === 'set_x').params.v, 'X("Gloomling") + Value("Gloomling", "Speed")');
});

test('the example inserts a static Active that the arrow keys move by its Speed value', () => {
  const p = makeProject();
  const t = exampleTemplate();
  const plan = planInsert(t, p);
  assert.deepEqual(plan.roles.r1, { create: true, name: 'Player' });
  const r = applyTemplate(p, p.frames[0], t, plan, { place: { x: 100, y: 100, layer: 0 } });
  assert.equal(r.created.length, 1);
  const player = r.created[0];
  assert.equal(player.name, 'Player');
  assert.equal(player.type, 'active');
  assert.equal(player.movement.type, 'static');
  assert.deepEqual(player.valueNames, { A: 'Speed' });
  assert.equal(player.values.A, 3);
  assert.equal(p.frames[0].instances.length, 1);
  assert.equal(p.frames[0].events.length, 1);
  assert.equal(p.frames[0].events[0].type, 'group');
  // every row is a plain row pointing at the real object
  for (const l of allLines(p.frames[0].events)) assert.ok(l.objectId === 'input' || l.objectId === player.id, l.objectId);
  // run it: hold right then right+up
  const rt = run(normalizeProject(p));
  const inst = () => rt.instancesOf(player.id)[0];
  const x0 = inst().x;
  rt.input.keyDown('ArrowRight');
  steps(rt, 10);
  assert.equal(inst().x, x0 + 30);
  assert.equal(inst().dir, 0);
  rt.input.keyDown('ArrowUp');
  const y0 = inst().y;
  steps(rt, 5);
  assert.equal(inst().y, y0 - 15);
  assert.equal(inst().dir, 4);
  rt.input.keyUp('ArrowRight');
  rt.input.keyUp('ArrowUp');
  rt.input.keyDown('ArrowLeft');
  steps(rt, 1);
  assert.equal(inst().dir, 16);
});

test('inserting maps roles to existing objects and moves named values to the letters they use there', () => {
  const src = sourceProject();
  const t = captureTemplate(src.p, src.g);
  const p = makeProject();
  const player = addObject(p, 'active', 'Gloomling');
  player.valueNames = { B: 'Speed' };
  player.values = { B: 7, A: 99 };
  const plan = planInsert(t, p);
  const heroKey = t.roles.find((r) => r.name === 'Gloomling').key;
  assert.deepEqual(plan.roles[heroKey], { objectId: player.id });
  const r = applyTemplate(p, p.frames[0], t, plan);
  // Speed already lived at B; Hp was missing and its letter C was free
  assert.equal(player.valueNames.B, 'Speed');
  assert.equal(player.valueNames.C, 'Hp');
  assert.equal(player.values.C, 10);
  assert.equal(player.values.A, 99, 'an existing value is not overwritten');
  const lines = allLines(r.group.events);
  assert.equal(lines.find((l) => l.code === 'add_value').params.letter, 'C');
  assert.equal(lines.find((l) => l.code === 'compare_value').params.letter, 'Speed');
  assert.equal(lines.find((l) => l.code === 'set_string').params.letter, 'B');
  assert.equal(player.stringNames.B, 'Mood');
  // Coin and Score display were made; Lives and Message globals were added once
  assert.deepEqual(r.created.map((d) => d.name).sort(), ['Coin', 'Score display']);
  assert.equal(r.created.find((d) => d.name === 'Score display').type, 'counter');
  assert.deepEqual(p.globals.values.map((g) => g.name), ['A', 'Lives']);
  assert.equal(p.globals.values[1].value, 3);
  assert.deepEqual(p.globals.strings.map((g) => g.name), ['A', 'Message']);
  // frame, sound and outside group
  assert.equal(r.createdFrames.length, 1);
  assert.equal(lines.find((l) => l.code === 'goto_frame').params.frame, r.createdFrames[0].id);
  assert.equal(r.createdSounds.length, 1);
  assert.equal(r.createdSounds[0].synth.freq, 880);
  assert.equal(lines.find((l) => l.code === 'play_sound').params.sound, r.createdSounds[0].id);
  assert.equal(lines.find((l) => l.code === 'deactivate_group').params.group, '');
  assert.ok(r.notes.some((n) => n.includes('Pause stuff')));
  // the inner group reference follows the inserted inner group's new id
  const inner = r.group.events.find((it) => it.type === 'group');
  assert.equal(lines.find((l) => l.code === 'activate_group').params.group, inner.id);
  assert.notEqual(inner.id, src.inner.id);
  // the project still loads and runs
  const rt = run(normalizeProject(p));
  steps(rt, 3);
  assert.deepEqual(rt.logs.filter((l) => l[0] === 'error'), []);
});

test('expressions follow the chosen object names and letters', () => {
  const p0 = makeProject();
  const hero = addObject(p0, 'active', 'Hero');
  hero.valueNames = { A: 'Speed' };
  const g = newGroup('Mv');
  g.events = [newEvent([C('system', 'always')], [A(hero.id, 'set_x', { v: 'X("Hero") + Value("Hero", "A") + AltText("Hero", "A")' }), A(hero.id, 'set_string', { letter: 'A', v: '"x"' })])];
  p0.frames[0].events = [g];
  hero.stringNames = { A: 'Name' };
  const t = captureTemplate(p0, g);
  const p = makeProject();
  const knight = addObject(p, 'active', 'Knight');
  knight.valueNames = { D: 'Speed' };
  knight.stringNames = { C: 'Name' };
  const plan = planInsert(t, p);
  plan.roles.r1 = { objectId: knight.id };
  const r = applyTemplate(p, p.frames[0], t, plan);
  const [setX, setS] = r.group.events[0].actions;
  assert.equal(setX.params.v, 'X("Knight") + Value("Knight", "D") + AltText("Knight", "C")');
  assert.equal(setS.params.letter, 'C');
});

test('planInsert matches by name and type, falls back to a close name, and never gives two roles one object', () => {
  const src = makeProject();
  const a = addObject(src, 'active', 'Player');
  const b = addObject(src, 'active', 'Enemy');
  const g = newGroup('x');
  g.events = [newEvent([C(a.id, 'collides', { other: b.id })], [A(b.id, 'destroy'), A(a.id, 'set_x', { v: '0' }), A(a.id, 'set_angle', { v: '90' })])];
  const t = captureTemplate(src, g);
  const p = makeProject();
  const player = addObject(p, 'active', 'player');
  const enemies = addObject(p, 'active', 'Enemys');
  const plan = planInsert(t, p);
  assert.deepEqual(plan.roles.r1, { objectId: player.id });
  assert.deepEqual(plan.roles.r2, { objectId: enemies.id });
  // a same-named object of a type the lines don't fit is not picked
  const p2 = makeProject();
  addObject(p2, 'text', 'Player');
  const plan2 = planInsert(t, p2);
  assert.equal(plan2.roles.r1.create, true);
  assert.deepEqual(incompatibleLines(t, 'r1', 'text'), ['Rotate']);
  assert.deepEqual(incompatibleLines(t, 'r1', 'active'), []);
  assert.equal(roleUsage(t, 'r1').length, 3);
  // creating gives a unique name when the name is taken
  const r = applyTemplate(p2, p2.frames[0], t, plan2);
  assert.ok(r.created.some((d) => d.name === 'Player 2'));
});

test('a template inserts as one undo step, and twice gives fresh ids', () => {
  const p = makeProject();
  app.loadProject(p);
  const before = app.serialize();
  const t = exampleTemplate();
  app.commit('Insert template', (proj) => applyTemplate(proj, proj.frames[0], t, planInsert(t, proj), { place: { x: 50, y: 50, layer: 0 } }));
  assert.notEqual(app.serialize(), before);
  assert.equal(Object.keys(app.project.objects).length, 1);
  app.undo();
  assert.equal(app.serialize(), before);
  app.redo();
  app.commit('Insert again', (proj) => applyTemplate(proj, proj.frames[0], t, planInsert(t, proj)));
  const [g1, g2] = app.project.frames[0].events;
  const ids1 = new Set(allIds([g1]));
  for (const id of allIds([g2])) assert.ok(!ids1.has(id), 'ids repeat');
  // the second insert reused the Player made by the first one
  assert.equal(Object.keys(app.project.objects).length, 1);
});

test('insert lands after the chosen row, inside its group if it is in one', () => {
  const p = makeProject();
  const g = newGroup('Outer');
  const e1 = newEvent([C('system', 'always')], []);
  const e2 = newEvent([C('system', 'always')], []);
  g.events = [e1, e2];
  p.frames[0].events = [g];
  const r = applyTemplate(p, p.frames[0], exampleTemplate(), undefined, { afterId: e1.id });
  assert.equal(g.events[1], r.group);
  assert.equal(g.events[2], e2);
});

test('template files round-trip, and bad files get plain messages', () => {
  const { p, g } = sourceProject();
  const t = captureTemplate(p, g, { name: 'Round trip' });
  const back = readTemplateFile(templateFile(t));
  assert.equal(back.length, 1);
  assert.deepEqual(back[0].roles, t.roles);
  assert.deepEqual(back[0].events, t.events);
  assert.throws(() => readTemplateFile('{nope'), /not valid JSON/);
  assert.throws(() => readTemplateFile(JSON.stringify({ format: 'eventide-project' })), /project, not a template/);
  assert.throws(() => readTemplateFile(JSON.stringify({ format: 'eventide-template', events: [] })), /no events/);
  // normalizeTemplate fills in what a hand-written file leaves out
  const n = normalizeTemplate({ name: 'Bare', events: [{ type: 'event', conditions: [{ objectId: 'system', code: 'always' }] }] });
  assert.equal(n.events[0].enabled, true);
  assert.ok(n.events[0].conditions[0].id);
  assert.deepEqual(n.roles, []);
});

test('the library seeds the example once, saves, renames, replaces, deletes, exports and imports', () => {
  const store = memoryStorage();
  const lib = createLibrary(store);
  let list = lib.list();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((t) => t.example).sort(), [EXAMPLE_ID, EXAMPLE_PAD_ID].sort());
  // deleting the examples sticks, even in a fresh library over the same storage
  for (const t of list) lib.remove(t.id);
  assert.equal(createLibrary(store).list().length, 0);
  assert.ok(!lib.hasExample());
  lib.restoreExample();
  assert.ok(lib.hasExample());
  assert.equal(lib.list().length, 2);
  for (const t of lib.list().filter((x) => x.example === EXAMPLE_PAD_ID)) lib.remove(t.id);

  const { p, g } = sourceProject();
  const saved = lib.add(captureTemplate(p, g, { name: 'Moves' }));
  assert.equal(lib.list().length, 2);
  const twin = lib.add(captureTemplate(p, g, { name: 'Moves' }));
  assert.equal(twin.name, 'Moves (2)', 'keep both gets a new name');
  const replaced = lib.add({ ...captureTemplate(p, g, { name: 'Moves' }), description: 'new' }, { replaceId: saved.id });
  assert.equal(replaced.id, saved.id);
  assert.equal(lib.get(saved.id).description, 'new');
  lib.update(saved.id, { name: 'Walk', description: 'walks' });
  assert.equal(lib.get(saved.id).name, 'Walk');
  assert.equal(lib.findByName('walk').id, saved.id);
  assert.ok(lib.remove(twin.id));

  // stored as JSON under one key
  assert.ok(JSON.parse(store.get(STORAGE_KEY)).templates.length === 2);

  // export all -> import into a new browser
  const other = createLibrary(memoryStorage());
  for (const t of other.list()) other.remove(t.id);
  const res = other.importText(lib.exportAllText());
  assert.equal(res.added.length, 2);
  assert.deepEqual(other.list().map((t) => t.name).sort(), lib.list().map((t) => t.name).sort());
  // importing the same file again skips what is already there
  assert.equal(other.importText(lib.exportAllText()).skipped, 2);
  // a single template file imports too
  const one = other.importText(lib.exportText(saved.id));
  assert.equal(one.added.length + one.skipped, 1);
});

test('projects stay the same shape: nothing about templates is stored in them', () => {
  const p = makeProject();
  applyTemplate(p, p.frames[0], exampleTemplate(), undefined, { place: { x: 10, y: 10, layer: 0 } });
  const json = JSON.stringify(p);
  assert.ok(!json.includes('@role:'));
  assert.ok(!json.includes('eventide-template'));
  const copy = normalizeProject(JSON.parse(json));
  assert.equal(copy.frames[0].events.length, 1);
});

test('a 1.3 library gets the keys + gamepad example once, and a deleted one stays deleted', () => {
  const store = memoryStorage();
  // what 1.3 saved: seeded, the first example only, no seededExamples list
  store.set(STORAGE_KEY, JSON.stringify({ version: 1, seeded: true, templates: [exampleTemplate()] }));
  const lib = createLibrary(store);
  assert.deepEqual(lib.list().map((t) => t.example).sort(), [EXAMPLE_ID, EXAMPLE_PAD_ID].sort());
  assert.deepEqual(JSON.parse(store.get(STORAGE_KEY)).seededExamples.sort(), [EXAMPLE_ID, EXAMPLE_PAD_ID].sort());
  lib.remove(lib.list().find((t) => t.example === EXAMPLE_PAD_ID).id);
  assert.deepEqual(createLibrary(store).list().map((t) => t.example), [EXAMPLE_ID]);
  // a 1.3 user who had deleted the first example only gets the new one
  const store2 = memoryStorage();
  store2.set(STORAGE_KEY, JSON.stringify({ version: 1, seeded: true, templates: [] }));
  assert.deepEqual(createLibrary(store2).list().map((t) => t.example), [EXAMPLE_PAD_ID]);
});

test('the keys + gamepad example inserts and moves the Player with the stick, the D-pad and the keys', () => {
  const t = examplePadTemplate();
  assert.equal(normalizeTemplate(JSON.parse(JSON.stringify(t))).events.length, 1);
  assert.deepEqual(incompatibleLines(t, 'r1', 'active'), []);
  const p = makeProject();
  const r = applyTemplate(p, p.frames[0], t);
  const player = Object.values(p.objects).find((o) => o.name === 'Player');
  assert.ok(player && player.type === 'active');
  assert.equal(r.group.name, 'Custom 8-direction movement (keys + gamepad)');
  place(p, player, 100, 100);
  let pads = [];
  const rt = run(p, { gamepads: () => pads });
  const me = () => rt.instances.find((i) => i.def.id === player.id);
  steps(rt, 5);
  assert.deepEqual([me().x, me().y], [100, 100], 'no pad, no keys: it stays put');
  const pad = (axes, down = []) => ({ index: 0, id: 'Test pad', mapping: 'standard', connected: true, axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), value: down.includes(i) ? 1 : 0 })) });
  pads = [pad([1, 0, 0, 0])];
  steps(rt, 10);
  assert.equal(me().x, 130, 'full push right: Speed 3 per tick');
  assert.equal(me().dir, 0);
  pads = [pad([0, 0.625, 0, 0])];
  steps(rt, 10);
  assert.ok(Math.abs(me().y - 115) < 1e-6, `a half push moves half as fast (y=${me().y})`);
  assert.equal(me().dir, 24);
  pads = [pad([0, 0, 0, 0], [12, 14])];
  const y0 = me().y;
  steps(rt, 1);
  assert.equal(me().dir, 12, 'D-pad up + left faces up-left');
  assert.ok(Math.abs((y0 - me().y) - 3 / Math.SQRT2) < 1e-6, 'diagonals are not faster');
  pads = [pad([0, 0, 0, 0])];
  const x0 = me().x;
  rt.input.keyDown('ArrowLeft');
  steps(rt, 2);
  assert.equal(me().x, x0 - 6, 'the arrow keys still work');
  assert.equal(me().dir, 16);
  assert.deepEqual(rt.logs.filter(([l]) => l === 'error'), []);
});
