// Export pieces (zip writer, page builder) and the example extension, run headlessly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { makeZip, crc32 } from '../src/editor/zip.js';
import { buildZipFiles, buildSingleHtml, scriptSafeJson, inlineSafe } from '../src/editor/export-html.js';
import { EXAMPLE_EXTENSION } from '../src/editor/extensions-example.js';
import { registry } from '../src/runtime/index.js';
import { makeExtensionApi, loadExtensions } from '../src/runtime/extensions.js';
import { makeProject, addObject, place, run, steps, newEvent, C, A } from './helpers.mjs';

const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'import zipfile']);
    return true;
  } catch {
    return false;
  }
})();

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('makeZip writes an archive that a real unzipper reads back', { skip: !hasPython }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'eventide-zip-'));
  try {
    const bytes = makeZip([
      { name: 'game/index.html', data: '<!doctype html><p>hi</p>' },
      { name: 'game/data.bin', data: new Uint8Array([0, 1, 2, 255]) },
      { name: 'game/ünïcode.txt', data: 'héllo' },
    ]);
    const file = join(dir, 'out.zip');
    writeFileSync(file, bytes);
    const out = execFileSync('python3', ['-c', `
import zipfile, sys, json
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps({n: list(z.read(n)) if n.endswith('.bin') else z.read(n).decode() for n in z.namelist()}))
`, file]).toString();
    const files = JSON.parse(out);
    assert.equal(files['game/index.html'], '<!doctype html><p>hi</p>');
    assert.deepEqual(files['game/data.bin'], [0, 1, 2, 255]);
    assert.equal(files['game/ünïcode.txt'], 'héllo');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('project JSON inside a script element cannot close the script', () => {
  const s = scriptSafeJson({ name: '</script><script>alert(1)</script>', t: 'a\u2028b' });
  assert.ok(!s.includes('</script'));
  assert.ok(!s.includes('<'));
  assert.deepEqual(JSON.parse(s), { name: '</script><script>alert(1)</script>', t: 'a\u2028b' });
  assert.equal(inlineSafe('var a = "</script>"'), false);
  assert.equal(inlineSafe('var a = 1 < 2'), true);
});

test('zip export files: page loads game.js then player.js, data round-trips', () => {
  const p = makeProject();
  p.name = 'My <Game> & "Co"';
  const files = buildZipFiles(p, 'window.PLAYER_LOADED = true;');
  const names = files.map((f) => f.name);
  assert.deepEqual(names, ['index.html', 'game.js', 'player.js', 'README.txt']);
  const html = files[0].data;
  assert.ok(html.indexOf('src="game.js"') < html.indexOf('src="player.js"'));
  assert.ok(html.includes('<title>My &lt;Game&gt; &amp; &quot;Co&quot;</title>'));
  assert.ok(html.includes('id="eventide-game"'));
  const ctx = { window: {} };
  vm.runInNewContext(files[1].data, ctx);
  assert.equal(ctx.window.EVENTIDE_PROJECT.name, p.name);
  assert.equal(ctx.window.EVENTIDE_PROJECT.frames.length, 1);
});

test('single-file export inlines safe players and falls back to a data URL otherwise', () => {
  const p = makeProject();
  const a = buildSingleHtml(p, 'window.OK = 1;');
  assert.ok(a.includes('window.OK = 1;'));
  const b = buildSingleHtml(p, 'var s = "</script>";');
  assert.ok(b.includes('src="data:text/javascript;base64,'));
  assert.equal((b.match(/<\/script>/g) || []).length, 2);
});

test('the example extension registers its parts and they run in a game', () => {
  const api = makeExtensionApi(registry);
  new Function('Eventide', EXAMPLE_EXTENSION)(api); // eslint-disable-line no-new-func
  assert.ok(registry.objectTypes.has('starfield'));
  assert.ok(registry.conditions.has('ext_left_of'));
  assert.ok(registry.actions.has('ext_wobble'));
  assert.ok(registry.expressions.has('wave'));

  const p = makeProject();
  const box = addObject(p, 'active', 'Box', { size: [8, 8] });
  const stars = addObject(p, 'starfield', 'Stars');
  place(p, stars, 0, 0, { w: 100, h: 50 });
  place(p, box, 100, 100);
  place(p, box, 300, 100);
  p.extensions.push({ name: 'Example', code: EXAMPLE_EXTENSION, enabled: true });
  // Boxes left of x = 200 wobble; the set "Wave" global proves the expression works.
  p.frames[0].events.push(newEvent([C(box.id, 'ext_left_of', { x: '200' })], [A(box.id, 'ext_wobble', { amount: '5' })]));
  p.frames[0].events.push(newEvent([C('system', 'always')], [A('system', 'set_global', { g: 'A', v: 'Wave(4) + 10' })]));
  const results = loadExtensions(p);
  assert.deepEqual(results.map((r) => r.ok), [true]);
  const rt = run(p);
  steps(rt, 30);
  const [left, right] = rt.instancesOf(box.id);
  assert.notDeepEqual([left.x, left.y], [100, 100], 'the box on the left wobbled');
  assert.deepEqual([right.x, right.y], [300, 100], 'the box on the right did not');
  const g = rt.getGlobal('A');
  assert.ok(g > 10 && g <= 11, `Wave(4) + 10 = ${g}`);
  const sf = rt.instancesOf(stars.id)[0];
  assert.equal(sf.w, 100);
  assert.deepEqual(rt.logs.filter(([l]) => l === 'error'), []);
});

test('a broken extension reports its error and the game still starts', () => {
  const p = makeProject();
  p.extensions.push({ name: 'Broken', code: 'Eventide.nope();', enabled: true });
  p.extensions.push({ name: 'Off', code: 'throw new Error("should not run")', enabled: false });
  const logs = [];
  const results = loadExtensions(p, (l, m) => logs.push([l, m]));
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.match(logs[0][1], /Broken/);
  const rt = run(p);
  steps(rt, 2);
  assert.equal(rt.frameIndex, 0);
});

test('the bundled sample still parses after export round-trip', () => {
  const sample = JSON.parse(readFileSync(new URL('../public/samples/lantern-hop.json', import.meta.url), 'utf8'));
  const files = buildZipFiles(sample, '');
  const ctx = { window: {} };
  vm.runInNewContext(files[1].data, ctx);
  assert.equal(ctx.window.EVENTIDE_PROJECT.frames.length, sample.frames.length);
  assert.equal(JSON.stringify(ctx.window.EVENTIDE_PROJECT.objects), JSON.stringify(sample.objects));
});
