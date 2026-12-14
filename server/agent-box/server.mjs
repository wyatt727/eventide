#!/usr/bin/env node
// Eventide agent box server: one small HTTP service (Node 18+, no dependencies) bound to 127.0.0.1 behind the
// web server's /eventide/api/ path. It checks the access key, the daily cap and the rate limit, then runs the
// Claude CLI once per request (print mode, no tools, one turn, JSON out) with the generated reference as the
// system prompt, in an empty directory, and returns the model's text. The editor checks the rows itself.
// A request may pick its model and effort, but only from the config's allowlists (else the defaults apply).
// Logs carry no request bodies: time, key id, status, duration, model, effort and token use only. See docs/AGENT-BOX.md.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, statSync, appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULTS = {
  enabled: true,
  port: 8476,
  host: '127.0.0.1',
  keyHashes: [], // sha256 hex of each access key
  dailyCap: 50, // model calls per day (America/New_York days), all keys together
  perMinute: 6, // model calls per key per minute
  maxRequestBytes: 65536,
  maxRequestChars: 2000,
  timeoutSeconds: 60,
  model: 'sonnet', // the default model
  effort: '', // the default effort: '' or 'none' = no thinking; low|medium|high|xhigh|max turns thinking on at that effort
  // What a request may pick instead of the defaults. Models: ids or { id, label }; the default model is always allowed.
  allowedModels: [],
  allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  claudeBin: '/home/debian/.npm-global/bin/claude',
  referencePath: '/var/www/html/eventide/agent-reference.md',
  workDir: '/home/debian/eventide-agent/empty',
  statePath: '/home/debian/eventide-agent/state.json',
  logPath: '/home/debian/eventide-agent/logs/agent.log',
  timeZone: 'America/New_York',
};

const AUTH_FAIL = /authenticat|not logged in|oauth|\/login|credential|invalid api key/i;

export const hashKey = (key) => createHash('sha256').update(String(key), 'utf8').digest('hex');

function sameHex(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The day a request counts against, as YYYY-MM-DD in the configured time zone. */
export function dayOf(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** The text the model gets as the user message: the request, the project slice and, on a retry, the problems. */
export function userMessage({ request, project, retry }) {
  let s = `Request: ${request}\n\nProject (JSON):\n${JSON.stringify(project)}\n`;
  if (retry) {
    s += `\nYour previous reply:\n${retry.previous}\n\nEventide could not use it because of these problems. Reply again with the whole corrected JSON object:\n`;
    s += retry.errors.map((e) => `- ${e}`).join('\n');
    s += '\n';
  }
  return s;
}

const normEffort = (e) => (!e || e === 'none' ? 'none' : String(e));

/** The models and efforts a request may pick, and the defaults (what GET /agent/status sends the editor). */
export function choices(cfg) {
  const models = [];
  const add = (m) => {
    const id = typeof m === 'string' ? m : m && typeof m.id === 'string' ? m.id : '';
    if (!id || models.some((x) => x.id === id)) return;
    const label = m && typeof m.label === 'string' && m.label.trim() ? m.label.trim() : id;
    models.push({ id, label });
  };
  (Array.isArray(cfg.allowedModels) ? cfg.allowedModels : []).forEach(add);
  if (!models.some((x) => x.id === cfg.model)) models.unshift({ id: cfg.model, label: cfg.model });
  const efforts = [];
  for (const e of [...(Array.isArray(cfg.allowedEfforts) ? cfg.allowedEfforts : []), cfg.effort]) {
    if (typeof e !== 'string' && e) continue;
    const v = normEffort(e);
    if (!efforts.includes(v)) efforts.push(v);
  }
  return { models, efforts, defaultModel: cfg.model, defaultEffort: normEffort(cfg.effort) };
}

/** The model and effort for one request: the asked-for value when the config allows it, else the default. */
export function pickRun(body, cfg) {
  const c = choices(cfg);
  const askedModel = body && typeof body.model === 'string' ? body.model : '';
  const askedEffort = body && typeof body.effort === 'string' ? body.effort : '';
  const model = c.models.find((m) => m.id === askedModel) || c.models.find((m) => m.id === c.defaultModel);
  const effort = askedEffort && c.efforts.includes(normEffort(askedEffort)) ? normEffort(askedEffort) : c.defaultEffort;
  return { model: model.id, label: model.label, effort };
}

/** Check the posted body. Returns { value } or { error }. */
export function checkBody(body, cfg) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Send a JSON object.' };
  const request = typeof body.request === 'string' ? body.request.trim() : '';
  if (!request) return { error: 'The request is empty.' };
  if (request.length > cfg.maxRequestChars) return { error: `The request is too long (the most is ${cfg.maxRequestChars} characters).` };
  const project = body.project;
  if (!project || typeof project !== 'object' || Array.isArray(project)) return { error: 'The project slice is missing.' };
  let retry = null;
  if (body.retry !== undefined && body.retry !== null) {
    const r = body.retry;
    if (typeof r !== 'object' || typeof r.previous !== 'string' || !Array.isArray(r.errors)) return { error: 'Bad retry.' };
    retry = { previous: r.previous.slice(0, 12000), errors: r.errors.slice(0, 20).map((e) => String(e).slice(0, 500)) };
  }
  return { value: { request, project, retry } };
}

/** Run the CLI once. Resolves { ok, text, usage, cost, error, status }. */
export function runClaude(cfg, message, { env = process.env } = {}) {
  return new Promise((resolve) => {
    const args = [
      '-p', '--model', cfg.model, '--max-turns', '1', '--output-format', 'json',
      '--tools', '', '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
      '--system-prompt-file', cfg.referencePath,
    ];
    const effort = normEffort(cfg.effort);
    if (effort !== 'none') args.push('--effort', effort);
    const childEnv = {
      HOME: env.HOME || '/home/debian',
      PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    if (effort === 'none') childEnv.MAX_THINKING_TOKENS = '0';
    if (env.CLAUDE_CODE_OAUTH_TOKEN) childEnv.CLAUDE_CODE_OAUTH_TOKEN = env.CLAUDE_CODE_OAUTH_TOKEN;
    let child;
    try {
      child = spawn(cfg.claudeBin, args, { cwd: cfg.workDir, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      resolve({ ok: false, status: 500, error: 'The agent could not start.', detail: e.code || 'spawn' });
      return;
    }
    let out = '';
    let errText = '';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL'); // the whole process group: the CLI and anything it started
      } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
      finish({ ok: false, status: 504, error: `The agent took longer than ${cfg.timeoutSeconds} seconds and was stopped.`, detail: 'timeout' });
    }, cfg.timeoutSeconds * 1000);
    child.stdout.on('data', (d) => { if (out.length < 2_000_000) out += d; });
    child.stderr.on('data', (d) => { if (errText.length < 4000) errText += d; });
    child.on('error', (e) => finish({ ok: false, status: 500, error: 'The agent could not start.', detail: e.code || 'spawn' }));
    child.on('close', (code) => {
      let data = null;
      try {
        data = JSON.parse(out);
      } catch {}
      if (!data || typeof data !== 'object') {
        const auth = AUTH_FAIL.test(errText);
        finish({ ok: false, status: auth ? 503 : 502, error: auth ? notLoggedIn() : 'The agent gave no answer.', detail: `exit ${code}` });
        return;
      }
      const u = data.usage || {};
      const usage = {
        input_tokens: u.input_tokens || 0,
        cache_creation_input_tokens: u.cache_creation_input_tokens || 0,
        cache_read_input_tokens: u.cache_read_input_tokens || 0,
        output_tokens: u.output_tokens || 0,
      };
      const cost = typeof data.total_cost_usd === 'number' ? data.total_cost_usd : null;
      if (data.is_error) {
        const text = String(data.result || '');
        const auth = AUTH_FAIL.test(text);
        finish({ ok: false, status: auth ? 503 : 502, error: auth ? notLoggedIn() : 'The agent could not answer. Try again in a minute.', detail: auth ? 'auth' : String(data.subtype || 'error'), usage, cost });
        return;
      }
      finish({ ok: true, text: String(data.result || ''), usage, cost, model: Object.keys(data.modelUsage || {})[0] || cfg.model });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(message);
  });
}

function notLoggedIn() {
  return 'The agent box server is not logged in to Claude. Whoever runs the server needs to log it in again (see docs/AGENT-BOX.md).';
}

// ---------------------------------------------------------------- the service
export function makeService({ configPath = null, config = null, env = process.env, now = () => new Date() } = {}) {
  let cfg = { ...DEFAULTS, ...(config || {}) };
  let cfgMtime = 0;
  const loadConfig = () => {
    if (!configPath) return cfg;
    try {
      const m = statSync(configPath).mtimeMs;
      if (m !== cfgMtime) {
        cfg = { ...DEFAULTS, ...JSON.parse(readFileSync(configPath, 'utf8')) };
        cfgMtime = m;
      }
    } catch (e) {
      log({ event: 'config-error', detail: e.code || e.message });
    }
    return cfg;
  };

  // Daily counts survive restarts (state file); the per-minute windows and busy flags live in memory.
  let state = { day: '', count: 0, perKey: {} };
  const loadState = () => {
    try {
      state = { day: '', count: 0, perKey: {}, ...JSON.parse(readFileSync(cfg.statePath, 'utf8')) };
    } catch {}
  };
  const saveState = () => {
    try {
      mkdirSync(dirname(cfg.statePath), { recursive: true });
      const tmp = `${cfg.statePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(state));
      renameSync(tmp, cfg.statePath);
    } catch {}
  };
  const today = () => {
    const d = dayOf(now(), cfg.timeZone);
    if (state.day !== d) state = { day: d, count: 0, perKey: {} };
    return d;
  };
  const windows = new Map(); // key id -> [timestamps]
  const busy = new Set();
  const badAuth = new Map(); // client -> [timestamps]

  function log(entry) {
    try {
      mkdirSync(dirname(cfg.logPath), { recursive: true });
      appendFileSync(cfg.logPath, `${JSON.stringify({ t: now().toISOString(), ...entry })}\n`);
    } catch {}
  }

  const send = (res, status, body) => {
    const s = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(s) });
    res.end(s);
  };

  /** The key id (first 12 hex of its hash) when the header holds an accepted key, else null. */
  const keyId = (req) => {
    const key = req.headers['x-eventide-key'];
    if (typeof key !== 'string' || !key || key.length > 200) return null;
    const hash = hashKey(key);
    return (cfg.keyHashes || []).some((h) => sameHex(String(h).toLowerCase(), hash)) ? hash.slice(0, 12) : null;
  };

  const client = (req) => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '?');
  const tooManyBadKeys = (who) => {
    const t = Date.now();
    const list = (badAuth.get(who) || []).filter((x) => t - x < 10 * 60_000);
    badAuth.set(who, list);
    return list.length >= 20;
  };

  const readBody = (req, limit) => new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    let over = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) over = true;
      else chunks.push(c);
    });
    req.on('end', () => resolve(over ? { tooBig: true, size } : { text: Buffer.concat(chunks).toString('utf8'), size }));
    req.on('error', () => resolve({ tooBig: false, text: '', size }));
  });

  async function handle(req, res) {
    loadConfig();
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/eventide\/api/, '').replace(/\/+$/, '');
    const isStatus = path === '/agent/status';
    if (path !== '/agent' && !isStatus) return send(res, 404, { error: 'Not found.' });
    if (isStatus ? req.method !== 'GET' : req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });

    const who = client(req);
    if (tooManyBadKeys(who)) return send(res, 429, { error: 'Too many wrong keys. Wait ten minutes.' });
    const id = keyId(req);
    if (!id) {
      badAuth.get(who).push(Date.now());
      log({ event: isStatus ? 'status' : 'ask', status: 401 });
      return send(res, 401, { error: req.headers['x-eventide-key'] ? 'The access key was not accepted.' : 'An access key is needed. Enter it under Key.' });
    }
    today();
    const remaining = () => Math.max(0, cfg.dailyCap - state.count);
    if (isStatus) {
      return send(res, 200, { ok: true, enabled: cfg.enabled !== false, model: cfg.model, effort: normEffort(cfg.effort), ...choices(cfg), dailyCap: cfg.dailyCap, usedToday: state.count, remaining: remaining(), perMinute: cfg.perMinute, timeoutSeconds: cfg.timeoutSeconds });
    }
    if (cfg.enabled === false) return send(res, 503, { error: 'The agent box is turned off on the server.' });

    const body = await readBody(req, cfg.maxRequestBytes);
    if (body.tooBig) {
      log({ event: 'ask', key: id, status: 413, bytes: body.size });
      return send(res, 413, { error: `The request is too big (the most is ${Math.round(cfg.maxRequestBytes / 1024)} KB).` });
    }
    let parsed;
    try {
      parsed = JSON.parse(body.text);
    } catch {
      return send(res, 400, { error: 'Send JSON.' });
    }
    const checked = checkBody(parsed, cfg);
    if (checked.error) {
      log({ event: 'ask', key: id, status: 400, bytes: body.size });
      return send(res, 400, { error: checked.error });
    }
    if (state.count >= cfg.dailyCap) {
      log({ event: 'ask', key: id, status: 429, reason: 'daily-cap' });
      return send(res, 429, { error: `The daily limit of ${cfg.dailyCap} requests is used up. It resets at midnight (New York time).`, remaining: 0 });
    }
    const t = Date.now();
    const win = (windows.get(id) || []).filter((x) => t - x < 60_000);
    if (win.length >= cfg.perMinute) {
      windows.set(id, win);
      log({ event: 'ask', key: id, status: 429, reason: 'rate' });
      return send(res, 429, { error: `Slow down: at most ${cfg.perMinute} requests a minute.` });
    }
    if (busy.has(id)) return send(res, 429, { error: 'One request at a time: wait for the last one to finish.' });
    win.push(t);
    windows.set(id, win);
    busy.add(id);
    state.count++;
    state.perKey[id] = (state.perKey[id] || 0) + 1;
    saveState();
    const pick = pickRun(parsed, cfg);
    const answered = { model: pick.model, modelLabel: pick.label, effort: pick.effort };
    const started = Date.now();
    let r;
    try {
      r = await runClaude({ ...cfg, model: pick.model, effort: pick.effort }, userMessage(checked.value), { env });
    } finally {
      busy.delete(id);
    }
    const ms = Date.now() - started;
    const seconds = Math.round(ms / 100) / 10;
    log({ event: 'ask', key: id, status: r.ok ? 200 : r.status, ms, bytes: body.size, retry: !!checked.value.retry, model: pick.model, effort: pick.effort, modelUsed: r.model || null, usage: r.usage || null, cost_usd: r.cost ?? null, detail: r.detail });
    if (!r.ok) {
      if (r.status === 503 || r.status === 500) {
        // Nothing reached the model: give the request back.
        state.count = Math.max(0, state.count - 1);
        saveState();
      }
      return send(res, r.status, { error: r.error, remaining: remaining(), ...answered, seconds });
    }
    return send(res, 200, { ok: true, text: r.text, usage: r.usage, cost_usd: r.cost, ...answered, seconds, remaining: remaining() });
  }

  loadConfig();
  loadState();
  return {
    handle,
    config: () => cfg,
    state: () => state,
    listen() {
      const workFiles = (() => {
        try {
          return readdirSync(cfg.workDir).length;
        } catch {
          mkdirSync(cfg.workDir, { recursive: true });
          return 0;
        }
      })();
      if (workFiles) log({ event: 'warning', detail: `workDir is not empty (${workFiles} entries)` });
      const server = createServer((req, res) => {
        handle(req, res).catch(() => {
          if (!res.headersSent) send(res, 500, { error: 'Server error.' });
        });
      });
      server.requestTimeout = (cfg.timeoutSeconds + 15) * 1000;
      server.listen(cfg.port, cfg.host, () => log({ event: 'start', port: cfg.port, model: cfg.model, effort: normEffort(cfg.effort), dailyCap: cfg.dailyCap }));
      return server;
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const configPath = process.env.EVENTIDE_AGENT_CONFIG || '/home/debian/eventide-agent/config.json';
  makeService({ configPath }).listen();
}
