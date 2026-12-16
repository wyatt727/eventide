// The agent box server (server/agent-box/server.mjs) with a fake Claude CLI: the key check, the daily cap, the
// rate limit, the timeout that kills the CLI, the isolation flags, the model and effort allowlists, token use in
// the log and no bodies in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeService, hashKey, userMessage, dayOf, pickRun, choices, checkBody, addNoIndex, cleanName, isId, newId, DEFAULTS } from '../server/agent-box/server.mjs';

const KEY = 'test-key-1234567890';

function fakeCli(dir) {
  const path = join(dir, 'claude');
  writeFileSync(path, `#!/usr/bin/env node
const fs = require('fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const a = process.argv.slice(2);
  const flag = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : undefined; };
  if (input.includes('MODE:sleep')) {
    fs.writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid));
    setTimeout(() => {}, 60000);
    return;
  }
  if (input.includes('MODE:auth')) {
    process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Failed to authenticate: OAuth session expired', usage: {} }));
    return;
  }
  const seen = {
    print: a.includes('-p'), model: flag('--model'), effort: flag('--effort'), turns: flag('--max-turns'), format: flag('--output-format'),
    tools: flag('--tools'), safe: a.includes('--safe-mode'), sources: flag('--setting-sources'), strictMcp: a.includes('--strict-mcp-config'),
    noSession: a.includes('--no-session-persistence'), system: flag('--system-prompt-file'), cwd: process.cwd(),
    thinking: process.env.MAX_THINKING_TOKENS, envKeys: Object.keys(process.env).sort(), input,
  };
  process.stdout.write(JSON.stringify({
    type: 'result', is_error: false, result: JSON.stringify({ rows: [], note: 'fake' , seen }),
    usage: { input_tokens: 12, cache_creation_input_tokens: 9000, cache_read_input_tokens: 0, output_tokens: 80 },
    total_cost_usd: 0.0123, modelUsage: { 'claude-sonnet-test': {} },
  }));
});
`);
  chmodSync(path, 0o755);
  return path;
}

function setup(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eventide-agent-'));
  mkdirSync(join(dir, 'empty'));
  writeFileSync(join(dir, 'ref.md'), '# reference');
  const config = {
    keyHashes: [hashKey(KEY)], claudeBin: fakeCli(dir), referencePath: join(dir, 'ref.md'), workDir: join(dir, 'empty'),
    statePath: join(dir, 'state.json'), logPath: join(dir, 'logs', 'agent.log'), dataDir: join(dir, 'data'), dailyCap: 5, perMinute: 3, timeoutSeconds: 5, port: 0, ...over,
  };
  const svc = makeService({ config, env: { HOME: dir, SECRET_THING: 'nope' } });
  const server = svc.listen();
  const base = () => `http://127.0.0.1:${server.address().port}`;
  const ask = async (body, { key = KEY, path = '/agent', method = 'POST' } = {}) => {
    const res = await fetch(base() + path, {
      method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Eventide-Key': key } : {}) },
      body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  // Any method and path, with the key unless key: null; returns the status, the headers and the body (JSON when it is JSON).
  const call = async (method, path, payload, { key = KEY } = {}) => {
    const res = await fetch(base() + path, {
      method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Eventide-Key': key } : {}) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, text, body: json };
  };
  const logLines = () => (existsSync(config.logPath) ? readFileSync(config.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, svc, server, ask, call, logLines, config, close: () => new Promise((r) => server.close(r)) };
}

const body = (request = 'add 1 to score', extra = {}) => ({ request, project: { editing: { kind: 'frame', name: 'L1' }, objects: [] }, ...extra });

test('requests without the key, or with a wrong one, get 401 and never reach the CLI', async () => {
  const s = setup();
  await new Promise((r) => s.server.once('listening', r));
  try {
    const none = await s.ask(body(), { key: null });
    assert.equal(none.status, 401);
    assert.match(none.body.error, /access key is needed/);
    const wrong = await s.ask(body(), { key: 'nope' });
    assert.equal(wrong.status, 401);
    const status = await s.ask(null, { key: null, path: '/agent/status', method: 'GET' });
    assert.equal(status.status, 401);
    assert.equal(s.svc.state().count, 0);
    const ok = await s.ask(null, { path: '/eventide/api/agent/status', method: 'GET' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.dailyCap, 5);
    assert.equal(ok.body.usedToday, 0);
  } finally {
    await s.close();
  }
});

test('a call runs the CLI isolated (no tools, one turn, safe mode, empty dir, clean env) and returns its text and token use', async () => {
  const s = setup();
  await new Promise((r) => s.server.once('listening', r));
  try {
    const r = await s.ask(body('when the player touches a coin'));
    assert.equal(r.status, 200);
    const seen = JSON.parse(r.body.text).seen;
    assert.equal(seen.print, true);
    assert.equal(seen.model, 'sonnet');
    assert.equal(seen.turns, '1');
    assert.equal(seen.format, 'json');
    assert.equal(seen.tools, '');
    assert.equal(seen.safe, true);
    assert.equal(seen.sources, '');
    assert.equal(seen.strictMcp, true);
    assert.equal(seen.noSession, true);
    assert.equal(seen.system, s.config.referencePath);
    assert.equal(seen.cwd, s.config.workDir);
    assert.equal(seen.thinking, '0');
    assert.ok(!seen.envKeys.includes('SECRET_THING'), 'the CLI gets a clean environment');
    assert.match(seen.input, /^Request: when the player touches a coin\n\nProject \(JSON\):\n\{"editing"/);
    assert.deepEqual(r.body.usage, { input_tokens: 12, cache_creation_input_tokens: 9000, cache_read_input_tokens: 0, output_tokens: 80 });
    assert.equal(r.body.remaining, 4);
    const log = s.logLines().find((l) => l.event === 'ask' && l.status === 200);
    assert.equal(log.usage.cache_creation_input_tokens, 9000);
    assert.equal(log.cost_usd, 0.0123);
    assert.equal(log.model, 'sonnet');
    assert.equal(log.effort, 'none');
    assert.equal(log.modelUsed, 'claude-sonnet-test');
    const raw = readFileSync(s.config.logPath, 'utf8');
    assert.ok(!raw.includes('player touches'), 'no request text in the log');
    assert.ok(!raw.includes(KEY), 'no key in the log');
  } finally {
    await s.close();
  }
});

test('the rate limit, the one-at-a-time rule and the daily cap', async () => {
  const s = setup({ perMinute: 3, dailyCap: 4 });
  await new Promise((r) => s.server.once('listening', r));
  try {
    for (let i = 0; i < 3; i++) assert.equal((await s.ask(body())).status, 200);
    const fourth = await s.ask(body());
    assert.equal(fourth.status, 429);
    assert.match(fourth.body.error, /at most 3 requests a minute/);
  } finally {
    await s.close();
  }
  const c = setup({ perMinute: 100, dailyCap: 2 });
  await new Promise((r) => c.server.once('listening', r));
  try {
    assert.equal((await c.ask(body())).status, 200);
    assert.equal((await c.ask(body())).status, 200);
    const over = await c.ask(body());
    assert.equal(over.status, 429);
    assert.match(over.body.error, /daily limit of 2/);
    assert.equal(JSON.parse(readFileSync(c.config.statePath, 'utf8')).count, 2, 'the count survives a restart');
  } finally {
    await c.close();
  }
});

test('a CLI that runs too long is killed and the request gets 504', async () => {
  const s = setup({ timeoutSeconds: 1 });
  await new Promise((r) => s.server.once('listening', r));
  try {
    const r = await s.ask(body('MODE:sleep'));
    assert.equal(r.status, 504);
    const pid = Number(readFileSync(join(s.dir, 'pid'), 'utf8'));
    await new Promise((res) => setTimeout(res, 200));
    assert.throws(() => process.kill(pid, 0), 'the CLI process is gone');
  } finally {
    await s.close();
  }
});

test('a logged-out CLI gives a clear 503 and the request is not counted', async () => {
  const s = setup();
  await new Promise((r) => s.server.once('listening', r));
  try {
    const r = await s.ask(body('MODE:auth'));
    assert.equal(r.status, 503);
    assert.match(r.body.error, /not logged in to Claude/);
    assert.equal(s.svc.state().count, 0);
  } finally {
    await s.close();
  }
});

test('size limits, bad bodies, turned off', async () => {
  const s = setup({ maxRequestBytes: 2000 });
  await new Promise((r) => s.server.once('listening', r));
  try {
    assert.equal((await s.ask(body('x'.repeat(3000)))).status, 413);
    assert.equal((await s.ask('not json')).status, 400);
    assert.equal((await s.ask({ request: '', project: {} })).status, 400);
    assert.equal((await s.ask({ request: 'hi' })).status, 400);
    assert.equal((await s.ask(body(), { method: 'GET' })).status, 405);
  } finally {
    await s.close();
  }
  const off = setup({ enabled: false });
  await new Promise((r) => off.server.once('listening', r));
  try {
    const r = await off.ask(body());
    assert.equal(r.status, 503);
    assert.match(r.body.error, /turned off/);
  } finally {
    await off.close();
  }
});

test('the retry message lists the problems; days are counted in New York time', () => {
  const m = userMessage({ request: 'r', project: { a: 1 }, retry: { previous: '{"rows":[]}', errors: ['row 1: bad'] } });
  assert.match(m, /Your previous reply:\n\{"rows":\[\]\}/);
  assert.match(m, /- row 1: bad/);
  assert.equal(dayOf(new Date('2026-12-14T03:00:00Z'), 'America/New_York'), '2026-12-13');
});

const PICK_CFG = {
  model: 'claude-opus-5-5', effort: 'high',
  allowedModels: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }],
  allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
};

test('a request may pick a model and effort from the allowlists; anything else falls back to the defaults', () => {
  assert.deepEqual(pickRun({ model: 'claude-sonnet-5-5', effort: 'low' }, PICK_CFG), { model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', effort: 'low' });
  assert.deepEqual(pickRun({}, PICK_CFG), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'high' });
  assert.deepEqual(pickRun({ model: 'claude-fable-5-2', effort: 'ultra' }, PICK_CFG), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'high' }, 'values not in the lists are ignored');
  assert.deepEqual(pickRun({ model: 'opus', effort: 'none' }, PICK_CFG), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'none' });
  assert.deepEqual(pickRun({ model: ['claude-sonnet-5-5'], effort: { x: 1 } }, PICK_CFG), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'high' }, 'only strings count');
  assert.deepEqual(pickRun({ model: '--dangerously-skip-permissions', effort: '--tools' }, PICK_CFG).model, 'claude-opus-5-5');
  assert.equal(pickRun({ effort: 'max' }, { ...PICK_CFG, allowedEfforts: ['none', 'low'] }).effort, 'high', 'an effort the list leaves out falls back');
  assert.equal(pickRun({ effort: 'high' }, { ...PICK_CFG, allowedEfforts: ['none', 'low'] }).effort, 'high', 'the default effort is always allowed');
  // No allowlist: only the default model; the default is always offered even when the list leaves it out.
  const bare = choices({ model: 'sonnet', effort: '', allowedModels: [], allowedEfforts: ['none', 'low'] });
  assert.deepEqual(bare.models, [{ id: 'sonnet', label: 'sonnet' }]);
  assert.equal(bare.defaultEffort, 'none');
  const c = choices({ ...PICK_CFG, allowedModels: ['claude-sonnet-5-5', 'claude-sonnet-5-5', { id: 'x' }] });
  assert.deepEqual(c.models, [{ id: 'claude-opus-5-5', label: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' }, { id: 'x', label: 'x' }]);
});

test('status lists the choices; an ask runs the picked model and effort, says which answered, logs it and counts once', async () => {
  const s = setup(PICK_CFG);
  await new Promise((r) => s.server.once('listening', r));
  try {
    const st = await s.ask(null, { path: '/agent/status', method: 'GET' });
    assert.equal(st.status, 200);
    assert.deepEqual(st.body.models, PICK_CFG.allowedModels);
    assert.deepEqual(st.body.efforts, PICK_CFG.allowedEfforts);
    assert.equal(st.body.defaultModel, 'claude-opus-5-5');
    assert.equal(st.body.defaultEffort, 'high');
    assert.equal(st.body.model, 'claude-opus-5-5', 'the old field stays');

    const picked = await s.ask(body('pick sonnet', { model: 'claude-sonnet-5-5', effort: 'low' }));
    assert.equal(picked.status, 200);
    let seen = JSON.parse(picked.body.text).seen;
    assert.equal(seen.model, 'claude-sonnet-5-5');
    assert.equal(seen.effort, 'low');
    assert.equal(seen.thinking, undefined, 'thinking is on when an effort is picked');
    assert.equal(picked.body.model, 'claude-sonnet-5-5');
    assert.equal(picked.body.modelLabel, 'Sonnet 5.5');
    assert.equal(picked.body.effort, 'low');
    assert.equal(typeof picked.body.seconds, 'number');
    assert.equal(picked.body.remaining, 4, 'one ask counts one, whatever the model');

    const none = await s.ask(body('no thinking', { model: 'claude-opus-5-5', effort: 'none' }));
    seen = JSON.parse(none.body.text).seen;
    assert.equal(seen.model, 'claude-opus-5-5');
    assert.equal(seen.effort, undefined);
    assert.equal(seen.thinking, '0');
    assert.equal(none.body.effort, 'none');

    const bad = await s.ask(body('not allowed', { model: 'claude-fable-5-2', effort: 'ultra' }));
    assert.equal(bad.status, 200);
    seen = JSON.parse(bad.body.text).seen;
    assert.equal(seen.model, 'claude-opus-5-5');
    assert.equal(seen.effort, 'high');
    assert.equal(bad.body.modelLabel, 'Opus 5.5');
    assert.equal(bad.body.remaining, 2);

    const asks = s.logLines().filter((l) => l.event === 'ask' && l.status === 200);
    assert.deepEqual(asks.map((l) => [l.model, l.effort]), [['claude-sonnet-5-5', 'low'], ['claude-opus-5-5', 'none'], ['claude-opus-5-5', 'high']]);
    assert.ok(asks.every((l) => typeof l.ms === 'number'));
    assert.equal(s.svc.state().count, 3);
  } finally {
    await s.close();
  }
});


// ---------------------------------------------------------------- 1.7: questions, Explain, saved projects, shares
const FAST_CFG = { ...PICK_CFG, fastModel: 'claude-sonnet-5-5', fastEffort: 'medium' };

test('questions and Explain use the fast model and effort; rows keep the default; a picked model still wins', () => {
  assert.deepEqual(pickRun({}, FAST_CFG, 'rows'), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'high' });
  assert.deepEqual(pickRun({}, FAST_CFG, 'question'), { model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', effort: 'medium' });
  assert.deepEqual(pickRun({}, FAST_CFG, 'explain'), { model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', effort: 'medium' });
  assert.deepEqual(pickRun({ model: 'claude-opus-5-5', effort: 'xhigh' }, FAST_CFG, 'question'), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'xhigh' }, 'the picker overrides');
  assert.deepEqual(pickRun({ model: 'claude-opus-5-5' }, FAST_CFG, 'explain'), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'medium' }, 'an Auto effort follows the mode');
  // No fast model set: every mode uses the defaults (how 1.6 behaved).
  assert.deepEqual(pickRun({}, PICK_CFG, 'question'), { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'high' });
  const c = choices(FAST_CFG);
  assert.equal(c.fastModel, 'claude-sonnet-5-5');
  assert.equal(c.fastEffort, 'medium');
  assert.equal(c.defaultModel, 'claude-opus-5-5', 'the default model stays');
  // The default effort is never max unless the config says so.
  assert.notEqual(choices({ ...DEFAULTS, ...FAST_CFG }).defaultEffort, 'max');
  // Modes: rows when left out; anything unknown is refused.
  const project = { objects: [] };
  assert.equal(checkBody({ request: 'x', project }, DEFAULTS).value.mode, 'rows');
  assert.equal(checkBody({ request: 'x', project, mode: 'explain' }, DEFAULTS).value.mode, 'explain');
  assert.match(checkBody({ request: 'x', project, mode: 'shell' }, DEFAULTS).error, /Unknown mode/);
  assert.match(userMessage({ request: 'how do I jump?', project, mode: 'question' }), /^Mode: question\nRequest: how do I jump\?/);
  assert.match(userMessage({ request: 'add 1', project }), /^Request: add 1/, 'rows requests look as before');
});

test('an Explain request runs the fast model, says its mode and counts one toward the daily limit', async () => {
  const s = setup(FAST_CFG);
  await new Promise((r) => s.server.once('listening', r));
  try {
    const st = await s.call('GET', '/agent/status');
    assert.equal(st.body.fastModel, 'claude-sonnet-5-5');
    assert.deepEqual(st.body.modes, ['rows', 'question', 'explain']);
    assert.equal(st.body.storage.maxProjects, DEFAULTS.maxProjects);
    const ex = await s.ask(body('Explain the selected rows.', { mode: 'explain' }));
    assert.equal(ex.status, 200);
    const seen = JSON.parse(ex.body.text).seen;
    assert.equal(seen.model, 'claude-sonnet-5-5');
    assert.equal(seen.effort, 'medium');
    assert.match(seen.input, /^Mode: explain\n/);
    assert.equal(ex.body.mode, 'explain');
    assert.equal(ex.body.remaining, 4);
    const rows = await s.ask(body('add 1 to score'));
    assert.equal(JSON.parse(rows.body.text).seen.model, 'claude-opus-5-5');
    assert.equal(rows.body.mode, 'rows');
    assert.deepEqual(s.logLines().filter((l) => l.event === 'ask' && l.status === 200).map((l) => l.mode), ['explain', 'rows']);
  } finally {
    await s.close();
  }
});

const PROJ = (name = 'Lantern', extra = {}) => ({ format: 'eventide-project', version: 1, name, objects: {}, frames: [], ...extra });

test('saved projects: per key, list, open, save over, versions, conflicts, delete; no key, no access', async () => {
  const OTHER = 'other-key-0987654321';
  const s = setup({ keyHashes: [hashKey(KEY), hashKey(OTHER)], keepVersions: 2 });
  await new Promise((r) => s.server.once('listening', r));
  try {
    assert.equal((await s.call('GET', '/projects', undefined, { key: null })).status, 401);
    assert.equal((await s.call('POST', '/projects', { project: PROJ() }, { key: 'wrong' })).status, 401);
    assert.equal((await s.call('PATCH', '/projects')).status, 405);
    const made = await s.call('POST', '/projects', { project: PROJ('My game') });
    assert.equal(made.status, 200);
    assert.ok(isId(made.body.id), 'an unguessable id');
    assert.equal(made.body.name, 'My game', 'the name comes from the project when none is sent');
    const id = made.body.id;
    const list = await s.call('GET', '/projects');
    assert.deepEqual(list.body.projects.map((p) => p.id), [id]);
    assert.ok(list.body.used > 0 && list.body.quota === DEFAULTS.keyQuotaBytes);
    assert.deepEqual((await s.call('GET', '/projects', undefined, { key: OTHER })).body.projects, [], 'keys do not see each other');
    assert.equal((await s.call('GET', `/projects/${id}`, undefined, { key: OTHER })).status, 404);
    assert.equal((await s.call('DELETE', `/projects/${id}`, undefined, { key: OTHER })).status, 404);

    const open = await s.call('GET', `/projects/${id}`);
    assert.equal(open.body.project.name, 'My game');
    let base = open.body.updated;
    for (let i = 1; i <= 3; i++) {
      const saved = await s.call('PUT', `/projects/${id}`, { project: PROJ(`v${i}`), base });
      assert.equal(saved.status, 200, `save ${i}`);
      assert.ok(saved.body.updated > base);
      base = saved.body.updated;
    }
    const opened = await s.call('GET', `/projects/${id}`);
    assert.equal(opened.body.project.name, 'v3');
    assert.equal(opened.body.name, 'My game', 'the server name stays unless a new one is sent');
    const vers = await s.call('GET', `/projects/${id}/versions`);
    assert.deepEqual(vers.body.versions.length, 2, 'only the last keepVersions older copies stay');
    const older = await s.call('GET', `/projects/${id}/versions/${vers.body.versions[0].v}`);
    assert.equal(older.body.project.name, 'v2');
    assert.equal(older.body.version, vers.body.versions[0].v);
    const files = readdirSync(join(s.config.dataDir, 'projects', hashKey(KEY).slice(0, 12), id)).sort();
    assert.deepEqual(files.filter((f) => f.startsWith('v-')).length, 2, 'older version files are pruned');
    assert.ok(!files.some((f) => f.endsWith('.tmp')), 'no temp files are left behind');
    assert.equal(statSync(join(s.config.dataDir, 'projects', hashKey(KEY).slice(0, 12), id, 'current.json')).mode & 0o077, 0, 'files are private to the server user');

    // Saving over a copy someone else saved since: a conflict, unless forced.
    const stale = await s.call('PUT', `/projects/${id}`, { project: PROJ('stale'), base: base - 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.conflict, true);
    const forced = await s.call('PUT', `/projects/${id}`, { project: PROJ('forced'), base: base - 1, force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.body.name, 'My game');
    const renamed = await s.call('PUT', `/projects/${id}`, { project: PROJ('x'), name: '  New\nname  ' });
    assert.equal(renamed.body.name, 'New name');

    // Not a project, unknown ids, bad ids.
    assert.equal((await s.call('POST', '/projects', { project: { hello: 1 } })).status, 400);
    assert.equal((await s.call('GET', '/projects/..%2F..%2Fstate')).status, 404);
    assert.equal((await s.call('GET', `/projects/${newId()}`)).status, 404);

    const del = await s.call('DELETE', `/projects/${id}`);
    assert.equal(del.status, 200);
    assert.deepEqual((await s.call('GET', '/projects')).body.projects, []);
    assert.ok(!s.logLines().some((l) => JSON.stringify(l).includes('My game')), 'no names or bodies in the log');
  } finally {
    await s.close();
  }
});

test('saved projects: size cap, project count and space quota, write rate', async () => {
  const s = setup({ maxProjectBytes: 2000, maxProjects: 2, keyQuotaBytes: 5000, keepVersions: 5, writesPerMinute: 50 });
  await new Promise((r) => s.server.once('listening', r));
  try {
    const big = await s.call('POST', '/projects', { project: PROJ('big', { pad: 'x'.repeat(3000) }) });
    assert.equal(big.status, 413);
    assert.match(big.body.error, /too big/);
    const a = await s.call('POST', '/projects', { project: PROJ('a', { pad: 'x'.repeat(1500) }) });
    const b = await s.call('POST', '/projects', { project: PROJ('b', { pad: 'x'.repeat(1500) }) });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const c = await s.call('POST', '/projects', { project: PROJ('c') });
    assert.equal(c.status, 409);
    assert.match(c.body.error, /Delete one first/);
    // Saving over a: older versions give way (oldest first) instead of refusing, until even that is not enough.
    for (let i = 0; i < 3; i++) assert.equal((await s.call('PUT', `/projects/${a.body.id}`, { project: PROJ(`a${i}`, { pad: 'y'.repeat(1500) }) })).status, 200);
    const list = await s.call('GET', '/projects');
    assert.ok(list.body.used <= 5000, `stays inside the quota (${list.body.used})`);
    assert.equal(list.body.projects.find((p) => p.id === a.body.id).versions, 1, 'only as many older versions as there is room for');
  } finally {
    await s.close();
  }
  const r = setup({ writesPerMinute: 2 });
  await new Promise((res) => r.server.once('listening', res));
  try {
    assert.equal((await r.call('POST', '/projects', { project: PROJ() })).status, 200);
    assert.equal((await r.call('POST', '/projects', { project: PROJ() })).status, 200);
    const slow = await r.call('POST', '/projects', { project: PROJ() });
    assert.equal(slow.status, 429);
    assert.equal((await r.call('GET', '/projects')).status, 200, 'reading is not limited');
  } finally {
    await r.close();
  }
});

const GAME = (title = 'Hop') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body><script>document.title='ok'</script></body></html>`;

test('shares: a link anyone can open, served sandboxed and noindex; replace keeps the link; unshare; caps', async () => {
  const OTHER = 'other-key-0987654321';
  const s = setup({ keyHashes: [hashKey(KEY), hashKey(OTHER)], maxShares: 2, maxShareBytes: 4000 });
  await new Promise((r) => s.server.once('listening', r));
  try {
    assert.equal((await s.call('POST', '/shares', { html: GAME() }, { key: null })).status, 401);
    assert.equal((await s.call('POST', '/shares', { html: 'just text' })).status, 400);
    const big = await s.call('POST', '/shares', { html: GAME('x'.repeat(5000)) });
    assert.equal(big.status, 413);
    const sh = await s.call('POST', '/shares', { name: 'Hop', html: GAME() });
    assert.equal(sh.status, 200);
    assert.ok(isId(sh.body.id));
    assert.equal(sh.body.url, `play/${sh.body.id}`);

    // Public: no key needed; both the path nginx forwards and the full path work.
    for (const path of [`/play/${sh.body.id}`, `/eventide/play/${sh.body.id}`, `/play/${sh.body.id}/`]) {
      const page = await s.call('GET', path, undefined, { key: null });
      assert.equal(page.status, 200, path);
      assert.equal(page.headers.get('content-security-policy'), 'sandbox allow-scripts allow-pointer-lock');
      assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
      assert.match(page.headers.get('content-type'), /^text\/html/);
      assert.match(page.text, /<head><meta name="robots" content="noindex, nofollow"><meta charset/);
    }
    const missing = await s.call('GET', `/play/${newId()}`, undefined, { key: null });
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-security-policy'), /^sandbox/);
    assert.equal((await s.call('GET', '/play/../../state.json', undefined, { key: null })).status, 404);
    assert.equal((await s.call('POST', `/play/${sh.body.id}`, {}, { key: null })).status, 405);

    // Replace keeps the link; another key cannot replace or unshare it.
    const again = await s.call('POST', '/shares', { name: 'Hop 2', html: GAME('Hop 2'), id: sh.body.id });
    assert.equal(again.body.id, sh.body.id);
    assert.match((await s.call('GET', `/play/${sh.body.id}`, undefined, { key: null })).text, /Hop 2/);
    assert.equal((await s.call('POST', '/shares', { html: GAME(), id: sh.body.id }, { key: OTHER })).status, 404);
    assert.equal((await s.call('DELETE', `/shares/${sh.body.id}`, undefined, { key: OTHER })).status, 404);
    assert.deepEqual((await s.call('GET', '/shares', undefined, { key: OTHER })).body.shares, []);

    assert.equal((await s.call('POST', '/shares', { html: GAME() })).status, 200);
    const third = await s.call('POST', '/shares', { html: GAME() });
    assert.equal(third.status, 409, 'per-key count cap');
    assert.match(third.body.error, /Unshare one first/);
    assert.equal((await s.call('GET', '/shares')).body.shares.length, 2);

    assert.equal((await s.call('DELETE', `/shares/${sh.body.id}`)).status, 200);
    assert.equal((await s.call('GET', `/play/${sh.body.id}`, undefined, { key: null })).status, 404, 'unshared links stop working');
  } finally {
    await s.close();
  }
});

test('share and name helpers', () => {
  assert.equal(addNoIndex('<!DOCTYPE html><html><HEAD lang="x"><title>t</title>'), '<!DOCTYPE html><html><HEAD lang="x"><meta name="robots" content="noindex, nofollow"><title>t</title>');
  assert.equal(cleanName('  a\u0000b\tc  '), 'a b c');
  assert.equal(cleanName(''), 'Untitled');
  assert.equal(cleanName('x'.repeat(200)).length, 80);
  assert.ok(isId(newId()));
  assert.ok(!isId('short'));
  assert.ok(!isId('../../../../etc/passwd!!'));
});
