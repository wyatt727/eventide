// Object operations (no DOM): usage counts, renaming inside expressions, deleting with cleanup, name checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeProject } from '../src/runtime/index.js';
import { objectUsage, forEachLine, renameInExpressions, removeObjectFromProject, objectNameProblem, copyDefinition } from '../src/editor/ops.js';

const raw = JSON.parse(readFileSync(new URL('../public/samples/lantern-hop.json', import.meta.url), 'utf8'));
const load = () => normalizeProject(JSON.parse(JSON.stringify(raw)));
const byName = (p, n) => Object.values(p.objects).find((o) => o.name === n);
const countQuoted = (p, name) => {
  let n = 0;
  const re = new RegExp(`\\(\\s*"${name}"`);
  forEachLine(p, (l) => {
    for (const v of Object.values(l.params || {})) if (typeof v === 'string' && re.test(v)) n++;
  });
  return n;
};

test('objectUsage counts placed copies, frames and event lines', () => {
  const p = load();
  const u = objectUsage(byName(p, 'Gloomling').id, p);
  assert.ok(u.instances >= 3);
  assert.equal(u.frames, u.perFrame.length);
  assert.ok(u.events > 0);
});

test('renameInExpressions follows the object name and leaves other text alone', () => {
  const p = load();
  const before = countQuoted(p, 'Hero');
  assert.ok(before > 0);
  assert.equal(renameInExpressions(p, 'Hero', 'Knight'), before);
  assert.equal(countQuoted(p, 'Hero'), 0);
  assert.equal(countQuoted(p, 'Knight'), before);
  const tiny = { frames: [{ events: [{ type: 'event', conditions: [], actions: [{ objectId: 'x', code: 'set_text', params: { v: '"Hero" + X("hero") + Value( "Hero" , "A")' } }] }] }] };
  assert.equal(renameInExpressions(tiny, 'Hero', 'K'), 1);
  assert.equal(tiny.frames[0].events[0].actions[0].params.v, '"Hero" + X("K") + Value( "K" , "A")');
});

test('removeObjectFromProject drops the definition, its copies and the lines that use it', () => {
  const p = load();
  const id = byName(p, 'Gloomling').id;
  const u = objectUsage(id, p);
  const r = removeObjectFromProject(p, id);
  assert.ok(!p.objects[id]);
  assert.equal(r.instances, u.instances);
  assert.equal(r.lines, u.events);
  assert.equal(objectUsage(id, p).instances, 0);
  assert.equal(objectUsage(id, p).events, 0);
});

test('objectNameProblem rejects empty, quoted and duplicate names', () => {
  const p = load();
  const hero = byName(p, 'Hero');
  assert.ok(objectNameProblem(p, '  '));
  assert.ok(objectNameProblem(p, 'Say "hi"'));
  assert.ok(objectNameProblem(p, 'hero'));
  assert.equal(objectNameProblem(p, 'hero', hero.id), null);
  assert.equal(objectNameProblem(p, 'Brand new thing'), null);
});

test('copyDefinition is a deep copy with a fresh id', () => {
  const p = load();
  const hero = byName(p, 'Hero');
  const c = copyDefinition(hero, 'Hero 2');
  assert.notEqual(c.id, hero.id);
  assert.equal(c.name, 'Hero 2');
  c.props.animations = [];
  assert.notDeepEqual(hero.props.animations, []);
});
