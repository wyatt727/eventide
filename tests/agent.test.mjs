// The agent box's engine side: the generated reference must match the registry, the worked examples must pass
// the same checks a real reply does, bad replies must be refused with readable reasons, and the project slice
// must stay small and carry no pictures or sounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  registry, newProject, newObjectDef, newFrame, newSoundAsset, newGroup, newEvent, newCondition, newAction, newImageAsset,
  SELF_REF, newObjectGroup,
} from '../src/runtime/index.js';
import { walkEvents } from '../src/runtime/util.js';
import { buildAgentReference, EXAMPLES, EXAMPLE_SLICE, PARAM_TYPES } from '../src/editor/agent/reference.js';
import {
  projectSlice, convertAgentRows, toAgentRows, parseAgentText, applyAdditions, describeAdditions, eventCount, LIMITS,
  isQuestion, answerFromReply, answerBlocks, explainRowsSlice, explainMovementSlice,
} from '../src/editor/agent/core.js';
import { migrateChoice } from '../src/editor/agent/client.js';

const root = new URL('../', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const version = pkg.version.split('.').slice(0, 2).join('.');

/** A real project shaped like the reference's example project (so the examples can be checked for real). */
function exampleProject(slice = EXAMPLE_SLICE) {
  const p = newProject('Example');
  p.frames = slice.frames.map((name) => newFrame(name));
  const level = p.frames.find((f) => f.name === slice.editing.name) || p.frames[1];
  p.objectGroups = slice.objectGroups.map((g) => newObjectGroup(g.name));
  for (const o of slice.objects) {
    const d = newObjectDef(o.type, o.name);
    if (o.movement) d.movement = { type: o.movement };
    if (o.values) d.valueNames = { ...o.values };
    if (o.texts) d.stringNames = { ...o.texts };
    if (o.animations) {
      const img = newImageAsset(`${o.name} 1`, 8, 8, 'data:image/png;base64,AAAA');
      p.assets.images[img.id] = img;
      d.props.animations = o.animations.map((name) => ({ name, speed: 10, loop: true, directions: { 0: [{ img: img.id, hx: 4, hy: 4 }] } }));
    }
    if (o.groups) d.groups = o.groups.map((n) => p.objectGroups.find((g) => g.name === n).id);
    p.objects[d.id] = d;
    if (o.inFrame) level.instances.push({ id: `ins_${d.id}`, objectId: d.id, x: 10, y: 10, layer: 0 });
  }
  p.globals.values = slice.globals.values.map((name) => ({ name, value: 0 }));
  p.globals.strings = slice.globals.texts.map((name) => ({ name, value: '' }));
  for (const name of slice.sounds) {
    const s = newSoundAsset(name);
    p.assets.sounds[s.id] = s;
  }
  for (const r of slice.rows) if (r.type === 'group') level.events.push(newGroup(r.name));
  return { p, level, byName: (n) => Object.values(p.objects).find((d) => d.name === n) };
}

const convert = (answer, ctx, opts = {}) => convertAgentRows(answer, ctx.p, { sheetEvents: ctx.level.events, ...opts });

// ---------------------------------------------------------------- the reference
test('the reference docs match the registry (run npm run agent-doc after changing conditions or actions)', () => {
  const doc = buildAgentReference(registry, { version });
  for (const rel of ['docs/AGENT-REFERENCE.md', 'public/agent-reference.md']) {
    assert.equal(readFileSync(new URL(rel, root), 'utf8'), doc, `${rel} is out of date: run npm run agent-doc`);
  }
});

test('the reference lists every condition, action, function and parameter type, and stays around 15k tokens', () => {
  const doc = buildAgentReference(registry, { version });
  for (const d of [...registry.conditions.values(), ...registry.actions.values()]) {
    if (d.hidden) continue;
    assert.ok(doc.includes(`- \`${d.code}\` ${d.name}`), `missing ${d.code}`);
    const line = doc.split('\n').find((l) => l.startsWith(`- \`${d.code}\` ${d.name}`));
    for (const p of d.params || []) {
      assert.ok(PARAM_TYPES.some(([t]) => t === p.type), `${d.code}.${p.key} has an undocumented type ${p.type}`);
      assert.ok(line.includes(`${p.key}: ${p.type}`), `${d.code} does not list ${p.key}`);
    }
  }
  for (const e of registry.expressions.values()) if (!e.hidden) assert.ok(doc.includes(`${e.name}(`), `missing ${e.name}()`);
  // About 2.45 characters per Claude token here, so 37000 characters is about 15k tokens.
  // 1.7 added the Modes, Answers and Movements sections (about 6.5k characters) for questions and Explain.
  assert.ok(doc.length < 37000 && doc.length > 15000, `reference is ${doc.length} characters`);
});

test('the worked examples pass the same checks a real reply does', () => {
  for (const ex of EXAMPLES) {
    const ctx = exampleProject();
    const owner = ex.editing.kind === 'object' ? ctx.byName(ex.editing.object) : null;
    const r = convert(ex.answer, ctx, owner ? { ownerId: owner.id, sheetEvents: [] } : {});
    assert.deepEqual(r.errors, [], ex.title);
    assert.ok(r.ok, ex.title);
  }
});

test('the example project in the reference is what projectSlice makes of that project', () => {
  const ctx = exampleProject();
  const slice = projectSlice(ctx.p, { frame: ctx.level });
  assert.deepEqual(slice, EXAMPLE_SLICE);
});

// ---------------------------------------------------------------- converting
test('the coin example becomes ordinary rows with ids, names turned into ids', () => {
  const ctx = exampleProject();
  const r = convert(EXAMPLES[0].answer, ctx);
  const [ev1, ev2] = r.items;
  const player = ctx.byName('Player');
  const coin = ctx.byName('Coin');
  assert.equal(ev1.type, 'event');
  assert.ok(ev1.id && ev1.conditions[0].id && ev1.actions[0].id);
  assert.equal(ev1.conditions[0].objectId, player.id);
  assert.equal(ev1.conditions[0].params.other, coin.id);
  assert.equal(ev1.actions[0].objectId, coin.id);
  assert.equal(ev1.actions[1].objectId, 'sound');
  const snd = Object.values(ctx.p.assets.sounds).find((s) => s.name === 'Coin');
  assert.equal(ev1.actions[1].params.sound, snd.id);
  assert.equal(ev1.actions[2].objectId, 'system');
  assert.deepEqual(ev1.actions[2].params, { g: 'Score', v: '1' });
  assert.equal(ev2.conditions[1].code, 'once');
  assert.equal(eventCount(r.items), 2);
  assert.deepEqual(r.added, { globals: [], texts: [], valueNames: [] });
});

test('Self rows and value names: Self is allowed in object events only', () => {
  const ctx = exampleProject();
  const enemy = ctx.byName('Enemy');
  const ok = convert(EXAMPLES[1].answer, ctx, { ownerId: enemy.id, sheetEvents: [] });
  assert.ok(ok.ok);
  const setSpeed = ok.items[1].actions[0];
  assert.equal(setSpeed.objectId, SELF_REF);
  assert.equal(setSpeed.params.letter, 'A'); // "Speed" is A on Enemy
  const inFrame = convert(EXAMPLES[1].answer, ctx);
  assert.equal(inFrame.ok, false);
  assert.match(inFrame.errors.join('\n'), /"Self" only works in an object's own events/);
});

test('For each with an object group, and event groups the reply makes', () => {
  const ctx = exampleProject();
  const r = convert(EXAMPLES[2].answer, ctx);
  assert.ok(r.ok, r.errors.join('\n'));
  const g = r.items[0];
  assert.equal(g.type, 'group');
  assert.equal(g.name, 'Enemies shoot');
  const ev = g.events[0];
  const enemies = ctx.p.objectGroups[0];
  assert.equal(ev.conditions[1].code, 'for_each');
  assert.equal(ev.conditions[1].params.object, enemies.id);
  assert.equal(ev.actions[0].objectId, enemies.id);
  assert.equal(ev.actions[0].params.object, ctx.byName('Bullet').id);
});

test('a group-active condition can name a group the same reply creates', () => {
  const ctx = exampleProject();
  const r = convert({
    rows: [
      { type: 'event', conditions: [{ code: 'key_pressed', params: { key: 'P' } }], actions: [{ code: 'deactivate_group', params: { group: 'Moving' } }] },
      { type: 'group', name: 'Moving', events: [{ type: 'event', conditions: [{ code: 'always' }], actions: [{ object: 'Player', code: 'move_by', params: { dx: '1', dy: '0' } }] }] },
      { type: 'event', conditions: [{ code: 'group_active', params: { group: 'player controls' } }], actions: [{ code: 'add_global', params: { g: 'Score' } }] },
    ],
  }, ctx);
  assert.ok(r.ok, r.errors.join('\n'));
  assert.equal(r.items[0].conditions[0].params.key, 'KeyP');
  assert.equal(r.items[0].actions[0].params.group, r.items[1].id);
  assert.equal(r.items[2].conditions[0].params.group, ctx.level.events[0].id);
});

test('unknown codes, bad parameters and missing objects are refused with readable reasons', () => {
  const ctx = exampleProject();
  const r = convert({
    rows: [
      { type: 'event', conditions: [{ object: 'Player', code: 'overlapz', params: { other: 'Coin' } }], actions: [{ object: 'Coin', code: 'destroy' }] },
      { type: 'event', conditions: [{ object: 'Playr', code: 'overlaps', params: { other: 'Coin' } }], actions: [{ object: 'Coin', code: 'destroy', params: { now: true } }] },
      { type: 'event', conditions: [{ code: 'always' }], actions: [{ object: 'Score display', code: 'set_counter', params: { v: 'Scor + 1' } }] },
      { type: 'event', conditions: [{ code: 'always' }], actions: [{ object: 'Coin', code: 'set_counter', params: { v: '1' } }] },
      { type: 'event', conditions: [{ code: 'always' }], actions: [{ object: 'Coin', code: 'set_x', params: { v: 'Sqrtt(4)' } }] },
      { type: 'event', conditions: [{ code: 'always' }], actions: [] },
      { type: 'event', conditions: [{ object: 'Coin', code: 'on_ground' }], actions: [{ code: 'play_sound', params: { sound: 'Boom' } }] },
      { type: 'event', conditions: [{ code: 'always' }], actions: [{ code: 'goto_frame', params: { frame: 'Level 9' } }] },
    ],
  }, ctx);
  assert.equal(r.ok, false);
  assert.deepEqual(r.items, []);
  const text = r.errors.join('\n');
  assert.match(text, /"overlapz" is not a known condition\. Did you mean "overlaps"\?/);
  assert.match(text, /there is no object called "Playr"\. Did you mean "Player"\?/);
  assert.match(text, /has no parameter "now"/);
  assert.match(text, /unknown name Scor/);
  assert.match(text, /only works on counter, and Coin is active/);
  assert.match(text, /unknown function Sqrtt\(\)/);
  assert.match(text, /needs at least one action/);
  assert.match(text, /only works on objects with platform movement/);
  assert.match(text, /there is no sound "Boom"/);
  assert.match(text, /there is no frame "Level 9"/);
});

test('create-style parameters need one real object, and count is not allowed on Self', () => {
  const ctx = exampleProject();
  const enemy = ctx.byName('Enemy');
  const r = convert({
    rows: [
      { type: 'event', conditions: [{ code: 'always' }], actions: [{ code: 'create_object', params: { object: 'Group: Enemies', x: '0', y: '0' } }] },
      { type: 'event', conditions: [{ object: 'Self', code: 'count', params: { op: '=', v: '0' } }], actions: [{ object: 'Self', code: 'destroy' }] },
    ],
  }, ctx, { ownerId: enemy.id, sheetEvents: [] });
  assert.equal(r.ok, false);
  const text = r.errors.join('\n');
  assert.match(text, /needs one real object, not the group "Enemies"/);
  assert.match(text, /does not work on Self/);
});

test('new global names and new value names are added on accept, in the same change', () => {
  const ctx = exampleProject();
  const player = ctx.byName('Player');
  const r = convert({
    rows: [{
      type: 'event',
      conditions: [{ object: 'Player', code: 'overlaps', params: { other: 'Group: Enemies' } }, { code: 'once' }],
      actions: [{ code: 'add_global', params: { g: 'Deaths', v: '1' } }, { object: 'Player', code: 'add_value', params: { letter: 'Health', v: '-1' } }, { object: 'Player', code: 'set_y', params: { v: 'Value("Player", "Health") * 10' } }],
    }],
  }, ctx);
  assert.ok(r.ok, r.errors.join('\n'));
  assert.deepEqual(r.added.globals, ['Deaths']);
  assert.deepEqual(r.added.valueNames, [{ objectId: player.id, letter: 'A', name: 'Health', text: false }]);
  assert.equal(r.items[0].actions[1].params.letter, 'A');
  assert.deepEqual(describeAdditions(ctx.p, r.added), ['New global value: Deaths (start at 0)', 'Player: value A gets the name Health']);
  applyAdditions(ctx.p, r.added);
  assert.equal(player.valueNames.A, 'Health');
  assert.ok(ctx.p.globals.values.some((g) => g.name === 'Deaths' && g.value === 0));
});

test('value names on object groups must already exist', () => {
  const ctx = exampleProject();
  const r = convert({ rows: [{ type: 'event', conditions: [{ code: 'always' }], actions: [{ object: 'Group: Enemies', code: 'set_value', params: { letter: 'Mana', v: '1' } }] }] }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /"Mana" is not a value name of the group Enemies/);
});

test('too many rows, nesting too deep and non-JSON replies are refused', () => {
  const ctx = exampleProject();
  const many = { rows: Array.from({ length: LIMITS.items + 1 }, () => ({ type: 'comment', text: 'x' })) };
  assert.match(convert(many, ctx).errors[0], /Too many rows/);
  let deep = { type: 'event', conditions: [{ code: 'always' }], actions: [{ code: 'add_global', params: { g: 'Score' } }] };
  for (let i = 0; i < LIMITS.depth + 1; i++) deep = { type: 'group', name: `G${i}`, events: [deep] };
  assert.match(convert({ rows: [deep] }, ctx).errors.join('\n'), /nested too deep/);
  assert.match(parseAgentText('Sure! Here you go.').error, /not JSON/);
  assert.deepEqual(parseAgentText('```json\n{"rows": []}\n```').answer, { rows: [] });
  assert.deepEqual(parseAgentText('Here: {"rows": [], "note": "Add a sound first."} ok').answer, { rows: [], note: 'Add a sound first.' });
  const empty = convert({ rows: [], note: 'Add a sound first.' }, ctx);
  assert.equal(empty.ok, false);
  assert.equal(empty.empty, true);
  assert.equal(empty.note, 'Add a sound first.');
});

// ---------------------------------------------------------------- the slice
test('the slice carries names and rows only: no pictures, sounds data or positions', () => {
  const ctx = exampleProject();
  const coin = ctx.byName('Coin');
  ctx.level.events.push(newEvent([newCondition(ctx.byName('Player').id, 'overlaps', { other: coin.id })], [newAction(coin.id, 'destroy', {})]));
  const slice = projectSlice(ctx.p, { frame: ctx.level });
  const json = JSON.stringify(slice);
  assert.ok(!json.includes('data:image'), 'no pictures');
  assert.ok(!/"x":\s*10/.test(json), 'no positions');
  assert.ok(!json.includes('obj_'), 'no ids');
  assert.deepEqual(slice.rows[1], { type: 'event', conditions: [{ code: 'overlaps', object: 'Player', params: { other: 'Coin' } }], actions: [{ code: 'destroy', object: 'Coin' }] });
  // The rows in the slice go back through the checker unchanged.
  const back = convert({ rows: slice.rows.slice(1) }, ctx);
  assert.ok(back.ok, back.errors.join('\n'));
  assert.deepEqual(toAgentRows(back.items, ctx.p), slice.rows.slice(1));
});

test('object sheets slice their own events and allow Self; a selected group is the focus', () => {
  const ctx = exampleProject();
  const enemy = ctx.byName('Enemy');
  enemy.events = [newEvent([newCondition('system', 'always', {})], [newAction(SELF_REF, 'move_by', { dx: '1', dy: '0' })])];
  const s = projectSlice(ctx.p, { frame: ctx.level, ownerId: enemy.id });
  assert.deepEqual(s.editing, { kind: 'object', object: 'Enemy' });
  assert.equal(s.rows[0].actions[0].object, 'Self');
  assert.equal(s.objects.find((o) => o.name === 'Enemy').events, 1);
  const g = ctx.level.events[0];
  g.events.push(newEvent([newCondition('system', 'always', {})], [newAction('system', 'add_global', { g: 'Score', v: '1' })]));
  ctx.level.events.push(newEvent([newCondition('system', 'always', {})], [newAction('system', 'add_global', { g: 'Lives', v: '1' })]));
  const f = projectSlice(ctx.p, { frame: ctx.level, focusGroupId: g.id });
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].name, 'Player controls');
  assert.match(f.focus, /Player controls/);
});

test('a big project is cut down to the size cap', () => {
  const ctx = exampleProject();
  for (let i = 0; i < 400; i++) {
    const d = newObjectDef('active', `Thing number ${i}`);
    d.valueNames = { A: 'Health', B: 'Speed', C: 'Power' };
    ctx.p.objects[d.id] = d;
    ctx.level.events.push(newEvent([newCondition(d.id, 'compare_x', { op: '>', v: `${i}` })], [newAction(d.id, 'set_x', { v: '0' })]));
  }
  const slice = projectSlice(ctx.p, { frame: ctx.level, maxBytes: 16000 });
  assert.ok(new TextEncoder().encode(JSON.stringify(slice)).length <= 16000);
  assert.match(slice.truncated, /showing \d+ of 401 rows/);
  assert.ok(slice.objects.some((o) => o.name === 'Player'));
  let n = 0;
  walkEvents(slice.rows, () => n++);
  assert.ok(n < 401);
});

// ---------------------------------------------------------------- accepted rows run like any rows
test('accepted rows run in the game: the coin example and the Self patrol example', async () => {
  const { Runtime } = await import('../src/runtime/index.js');
  const play = (withNextFrame) => {
    const ctx = exampleProject();
    const r = convert(EXAMPLES[0].answer, ctx);
    ctx.level.events.push(...(withNextFrame ? r.items : r.items.slice(0, 1)));
    const enemy = ctx.byName('Enemy');
    enemy.events = convert(EXAMPLES[1].answer, ctx, { ownerId: enemy.id, sheetEvents: [] }).items;
    const rt = new Runtime(ctx.p, { seed: 1, hooks: { log: () => {}, sound: () => {} } });
    rt.start(1);
    return { rt, enemy, coin: ctx.byName('Coin') };
  };
  const { rt, enemy, coin } = play(false);
  const x0 = rt.instancesOf(enemy.id)[0].x;
  for (let i = 0; i < 5; i++) rt.step();
  assert.equal(rt.getGlobal('Score'), 1);
  assert.equal(rt.instancesOf(coin.id).filter((i) => !i.dead).length, 0);
  assert.ok(rt.instancesOf(enemy.id)[0].x > x0, 'the enemy walks on its own');
  const full = play(true).rt;
  for (let i = 0; i < 5; i++) full.step();
  assert.equal(full.frameIndex, 2, 'no coins left: on to the next frame');
});

// ---------------------------------------------------------------- questions and Explain (1.7)
test('isQuestion tells questions from requests for rows', () => {
  for (const q of [
    'how do I add a double jump?',
    'What does Restrict actions do',
    'please explain how gravity works',
    'ok so why does my player fall through the floor',
    'can you explain the jump settings',
    'is there a way to make a timer',
    'the coin does not disappear, any idea?',
  ]) assert.ok(isQuestion(q), q);
  for (const r of [
    'when the player touches a coin, add 1 to score',
    'can you add a double jump',
    'make the hero jump higher',
    'please add a lives counter',
    '',
    '   ',
  ]) assert.equal(isQuestion(r), false, r);
});

test('answerFromReply takes the answer, else the note, else plain prose', () => {
  assert.equal(answerFromReply(JSON.stringify({ answer: '  Raise Jump strength.  ', rows: [] })), 'Raise Jump strength.');
  assert.equal(answerFromReply(JSON.stringify({ rows: [], note: 'Add a sound first.' })), 'Add a sound first.');
  assert.equal(answerFromReply(JSON.stringify({ rows: [] })), '');
  assert.equal(answerFromReply('```\nJust lower Gravity.\n```'), 'Just lower Gravity.');
  assert.equal(answerFromReply('Lower Gravity to 12.'), 'Lower Gravity to 12.');
  assert.equal(answerFromReply(JSON.stringify({ answer: 'x'.repeat(LIMITS.answer + 50) })).length, LIMITS.answer);
});

test('answerBlocks turns plain text into paragraphs and lists, and markdown into plain words', () => {
  const blocks = answerBlocks('First **line**\ncontinues here.\n\n- one\n- `two`\n  more of two\n1. step\n2) next\n\n## Heading\n<b>not html</b>');
  assert.deepEqual(blocks, [
    { type: 'p', text: 'First line continues here.' },
    { type: 'ul', items: ['one', 'two more of two'] },
    { type: 'ol', items: ['step', 'next'] },
    { type: 'p', text: 'Heading', heading: true },
    { type: 'p', text: '<b>not html</b>' },
  ]);
  assert.deepEqual(answerBlocks(''), []);
});

test('a question reply with an answer and no rows is an answer, not a mistake', () => {
  const ctx = exampleProject();
  const r = convert({ answer: 'Lower Gravity in Properties > Movement.' }, ctx);
  assert.equal(r.ok, false);
  assert.ok(r.empty);
  assert.deepEqual(r.errors, []);
  assert.equal(r.answer, 'Lower Gravity in Properties > Movement.');
  const withRows = convert({ ...EXAMPLES[0].answer, answer: 'These rows do it.' }, ctx);
  assert.ok(withRows.ok);
  assert.equal(withRows.answer, 'These rows do it.');
  assert.ok(withRows.items.length > 0);
  // Without an answer, missing rows are still an error.
  assert.ok(convert({ note: 'hm' }, ctx).errors.length > 0);
});

test('explainRowsSlice sends the selected rows (at most explainItems) with the usual project slice', () => {
  const ctx = exampleProject();
  ctx.level.events.push(...convert(EXAMPLES[0].answer, ctx).items);
  const items = ctx.level.events.filter((e) => e.type === 'event');
  const slice = explainRowsSlice(ctx.p, items, { frame: ctx.level });
  assert.ok(Array.isArray(slice.objects) && slice.objects.length);
  assert.equal(slice.explain.rows.length, items.length);
  assert.equal(slice.explain.truncated, undefined);
  assert.ok(JSON.stringify(slice.explain.rows).includes('Coin'));
  const many = Array.from({ length: LIMITS.explainItems + 5 }, () => items[0]);
  const big = explainRowsSlice(ctx.p, many, { frame: ctx.level });
  assert.equal(big.explain.rows.length, LIMITS.explainItems);
  assert.equal(big.explain.truncated, true);
});

test('explainMovementSlice lists every movement setting with its value, range and default', () => {
  const ctx = exampleProject();
  const hero = newObjectDef('active', 'Hero');
  hero.movement = { type: 'platform', jump: 65 };
  ctx.p.objects[hero.id] = hero;
  const slice = explainMovementSlice(ctx.p, hero, { frame: ctx.level });
  assert.deepEqual(slice.editing, { kind: 'movement', object: 'Hero' });
  assert.equal(slice.rows, undefined);
  const mv = slice.explain.movement;
  assert.equal(mv.type, 'platform');
  assert.equal(mv.object, 'Hero');
  const jump = mv.settings.find((s) => s.key === 'jump');
  assert.equal(jump.value, 65);
  assert.equal(jump.min, 0);
  assert.equal(jump.max, 100);
  assert.equal(jump.default, 50);
  assert.equal(mv.settings.find((s) => s.key === 'gravity').value, 20);
  assert.ok(mv.settings.some((s) => s.key === 'keys.left' && s.value === 'ArrowLeft'));
  assert.ok(JSON.stringify(slice).length < 14000);
});

test('migrateChoice turns a 1.6 saved default into Auto and keeps real picks', () => {
  const opts = { defaultModel: 'claude-opus-5-5', defaultEffort: 'high' };
  assert.deepEqual(migrateChoice({ model: 'claude-opus-5-5', effort: 'xhigh', v: 1 }, opts), { model: '', effort: 'xhigh' });
  assert.deepEqual(migrateChoice({ model: 'claude-sonnet-5-5', effort: 'high', v: 1 }, opts), { model: 'claude-sonnet-5-5', effort: '' });
  assert.deepEqual(migrateChoice({ model: 'claude-opus-5-5', effort: 'high', v: 2 }, opts), { model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(migrateChoice(null, opts), { model: '', effort: '' });
});
