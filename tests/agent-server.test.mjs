// The agent box server (server/agent-box/server.mjs) with a fake Claude CLI: the key check, the daily cap, the
// rate limit, the timeout that kills the CLI, the isolation flags, token use in the log and no bodies in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeService, hashKey, userMessage, dayOf } from '../server/agent-box/server.mjs';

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
    print: a.includes('-p'), model: flag('--model'), turns: flag('--max-turns'), format: flag('--output-format'),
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
    statePath: join(dir, 'state.json'), logPath: join(dir, 'logs', 'agent.log'), dailyCap: 5, perMinute: 3, timeoutSeconds: 5, port: 0, ...over,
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
  const logLines = () => (existsSync(config.logPath) ? readFileSync(config.logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, svc, server, ask, logLines, config, close: () => new Promise((r) => server.close(r)) };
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
    assert.equal(log.model, 'claude-sonnet-test');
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
