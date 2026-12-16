#!/usr/bin/env node
// Eventide agent box server: one small HTTP service (Node 18+, no dependencies) bound to 127.0.0.1 behind the
// web server's /eventide/api/ path. It checks the access key, the daily cap and the rate limit, then runs the
// Claude CLI once per request (print mode, no tools, one turn, JSON out) with the generated reference as the
// system prompt, in an empty directory, and returns the model's text. The editor checks the rows itself.
// A request may pick its model and effort, but only from the config's allowlists (else the defaults apply).
// Questions and Explain requests use the fast model when one is set; everything else uses the default model.
// It also keeps projects saved per access key (with a few older versions) and shared games, which anyone with the
// link can play at /eventide/play/<id> in a sandbox (an opaque origin that cannot reach the editor's storage).
// Logs carry no request bodies: time, key id, status, duration, model, effort and token use only. See docs/AGENT-BOX.md.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, statSync, appendFileSync, mkdirSync, readdirSync, rmSync, existsSync, openSync, fsyncSync, closeSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  // Questions ("how do I...?") and Explain use these when set and the request did not pick its own; '' = the defaults.
  fastModel: '',
  fastEffort: '',
  // What a request may pick instead of the defaults. Models: ids or { id, label }; the default model is always allowed.
  allowedModels: [],
  allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  claudeBin: '/home/debian/.npm-global/bin/claude',
  referencePath: '/var/www/html/eventide/agent-reference.md',
  workDir: '/home/debian/eventide-agent/empty',
  statePath: '/home/debian/eventide-agent/state.json',
  logPath: '/home/debian/eventide-agent/logs/agent.log',
  timeZone: 'America/New_York',
  // Saved projects and shared games, per access key.
  storage: true,
  dataDir: '/home/debian/eventide-agent/data',
  maxProjectBytes: 20 * 1024 * 1024, // one saved project (its JSON)
  maxProjects: 50, // per key
  keepVersions: 5, // older versions kept per project
  maxShareBytes: 25 * 1024 * 1024, // one shared game (its single HTML file)
  maxShares: 20, // per key
  keyQuotaBytes: 300 * 1024 * 1024, // all of one key's projects, versions and shares together
  writesPerMinute: 20, // saves, deletes and shares per key per minute
};

export const MODES = ['rows', 'question', 'explain'];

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

/** The text the model gets as the user message: the mode, the request, the project slice and, on a retry, the problems. */
export function userMessage({ request, project, retry, mode = 'rows' }) {
  let s = mode && mode !== 'rows' ? `Mode: ${mode}\n` : '';
  s += `Request: ${request}\n\nProject (JSON):\n${JSON.stringify(project)}\n`;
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
  const fastModel = typeof cfg.fastModel === 'string' && cfg.fastModel ? cfg.fastModel : '';
  if (fastModel && !models.some((x) => x.id === fastModel)) models.push({ id: fastModel, label: fastModel });
  const efforts = [];
  const fastEffort = typeof cfg.fastEffort === 'string' && cfg.fastEffort ? normEffort(cfg.fastEffort) : '';
  for (const e of [...(Array.isArray(cfg.allowedEfforts) ? cfg.allowedEfforts : []), cfg.effort, ...(fastEffort ? [fastEffort] : [])]) {
    if (typeof e !== 'string' && e) continue;
    const v = normEffort(e);
    if (!efforts.includes(v)) efforts.push(v);
  }
  return {
    models, efforts, defaultModel: cfg.model, defaultEffort: normEffort(cfg.effort),
    fastModel: fastModel || cfg.model, fastEffort: fastEffort || normEffort(cfg.effort),
  };
}

/**
 * The model and effort for one request: the asked-for value when the config allows it, else the default for the
 * mode (the fast model and effort for questions and Explain when the config has them, the default otherwise).
 */
export function pickRun(body, cfg, mode = 'rows') {
  const c = choices(cfg);
  const fast = mode === 'question' || mode === 'explain';
  const askedModel = body && typeof body.model === 'string' ? body.model : '';
  const askedEffort = body && typeof body.effort === 'string' ? body.effort : '';
  const model = c.models.find((m) => m.id === askedModel) || c.models.find((m) => m.id === (fast ? c.fastModel : c.defaultModel));
  const effort = askedEffort && c.efforts.includes(normEffort(askedEffort)) ? normEffort(askedEffort) : fast ? c.fastEffort : c.defaultEffort;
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
  const mode = body.mode === undefined || body.mode === null || body.mode === '' ? 'rows' : body.mode;
  if (!MODES.includes(mode)) return { error: 'Unknown mode.' };
  return { value: { request, project, retry, mode } };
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

// ---------------------------------------------------------------- saved projects and shared games
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** A new unguessable id: 128 random bits, base64url (22 characters). */
export const newId = () => randomBytes(16).toString('base64url');
export const isId = (id) => typeof id === 'string' && ID_RE.test(id);

/** Write a file so readers see the old or the new content, never half of it: a temp file, flushed, then renamed. */
export function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

/** A display name: one line, no control characters, at most 80 characters. */
export function cleanName(name, fallback = 'Untitled') {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return s || fallback;
}

const mb = (n) => `${Math.round((n / 1048576) * 10) / 10} MB`;

/** The meta tag that keeps search engines off a shared game, added to its head. */
export function addNoIndex(html) {
  const tag = '<meta name="robots" content="noindex, nofollow">';
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  return tag + html;
}

/** The headers every shared game (and its not-found page) is served with. sandbox = an opaque origin: no access to the editor's storage. */
export const PLAY_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': 'sandbox allow-scripts allow-pointer-lock',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-cache',
};

/** Projects and shares on disk, per key id. Every method returns { status, body } (body is JSON) or throws. */
export function makeStore(getCfg) {
  const cfg = () => getCfg();
  const projectsOf = (key) => join(cfg().dataDir, 'projects', key);
  const projectDir = (key, id) => join(projectsOf(key), id);
  const sharesDir = () => join(cfg().dataDir, 'shares');

  const projectMetas = (key) => {
    let names = [];
    try {
      names = readdirSync(projectsOf(key));
    } catch {}
    return names.filter(isId).map((id) => readJson(join(projectDir(key, id), 'meta.json'))).filter((m) => m && isId(m.id));
  };
  const shareMetas = (key) => {
    let names = [];
    try {
      names = readdirSync(sharesDir());
    } catch {}
    return names.filter((n) => n.endsWith('.json') && isId(n.slice(0, -5)))
      .map((n) => readJson(join(sharesDir(), n))).filter((m) => m && m.key === key && isId(m.id));
  };
  /** Bytes one key uses: projects with their versions, and shares. */
  const usage = (key, { skipProject = null, skipShare = null } = {}) => {
    let used = 0;
    for (const m of projectMetas(key)) {
      if (m.id === skipProject) continue;
      used += (m.size || 0) + (m.versions || []).reduce((a, v) => a + (v.size || 0), 0);
    }
    for (const m of shareMetas(key)) if (m.id !== skipShare) used += m.size || 0;
    return used;
  };
  const projectInfo = (m) => ({ id: m.id, name: m.name, created: m.created, updated: m.updated, size: m.size, versions: (m.versions || []).length });
  const shareInfo = (m) => ({ id: m.id, name: m.name, created: m.created, updated: m.updated, size: m.size, url: `play/${m.id}` });
  const limits = (key) => {
    const c = cfg();
    return { used: usage(key), quota: c.keyQuotaBytes, maxProjects: c.maxProjects, maxProjectBytes: c.maxProjectBytes, maxShares: c.maxShares, maxShareBytes: c.maxShareBytes };
  };
  const notFound = (what) => ({ status: 404, body: { error: `That ${what} is not on the server (it may have been deleted).` } });

  /** The project's JSON text, or an error. */
  const checkProject = (project) => {
    if (!project || typeof project !== 'object' || Array.isArray(project) || project.format !== 'eventide-project') {
      return { error: 'That is not an Eventide project.' };
    }
    const text = JSON.stringify(project);
    const size = Buffer.byteLength(text);
    if (size > cfg().maxProjectBytes) return { error: `The project is too big to save on the server (${mb(size)}; the most is ${mb(cfg().maxProjectBytes)}).`, status: 413 };
    return { text, size };
  };

  return {
    limits,
    listProjects(key) {
      const list = projectMetas(key).sort((a, b) => b.updated - a.updated).map(projectInfo);
      return { status: 200, body: { ok: true, projects: list, ...limits(key) } };
    },
    openProject(key, id, version = null) {
      if (!isId(id)) return notFound('project');
      const dir = projectDir(key, id);
      const m = readJson(join(dir, 'meta.json'));
      if (!m) return notFound('project');
      let file = join(dir, 'current.json');
      let updated = m.updated;
      if (version !== null) {
        const v = (m.versions || []).find((x) => String(x.v) === String(version));
        if (!v) return notFound('version');
        file = join(dir, `v-${v.v}.json`);
        updated = v.v;
      }
      let project;
      try {
        project = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        return notFound(version !== null ? 'version' : 'project');
      }
      return { status: 200, body: { ok: true, id: m.id, name: m.name, updated, current: m.updated, version: version !== null ? updated : null, project } };
    },
    versions(key, id) {
      if (!isId(id)) return notFound('project');
      const m = readJson(join(projectDir(key, id), 'meta.json'));
      if (!m) return notFound('project');
      const versions = [...(m.versions || [])].sort((a, b) => b.v - a.v).map((v) => ({ v: v.v, at: v.v, size: v.size }));
      return { status: 200, body: { ok: true, id: m.id, name: m.name, updated: m.updated, size: m.size, versions } };
    },
    /** Create (id null) or overwrite a project. base = the updated stamp the editor last saw; a different one is a conflict unless force. */
    saveProject(key, id, { name, project, base, force }) {
      const c = cfg();
      const checked = checkProject(project);
      if (checked.error) return { status: checked.status || 400, body: { error: checked.error } };
      const now = Date.now();
      if (id === null) {
        if (projectMetas(key).length >= c.maxProjects) {
          return { status: 409, body: { error: `You have ${c.maxProjects} projects on the server, the most there can be. Delete one first.` } };
        }
        if (usage(key) + checked.size > c.keyQuotaBytes) {
          return { status: 413, body: { error: `Not enough room on the server (${mb(usage(key))} of ${mb(c.keyQuotaBytes)} used). Delete a project or a shared game first.` } };
        }
        let newid = newId();
        while (existsSync(projectDir(key, newid))) newid = newId();
        const dir = projectDir(key, newid);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        atomicWrite(join(dir, 'current.json'), checked.text);
        const m = { id: newid, name: cleanName(name ?? project.name), created: now, updated: now, size: checked.size, versions: [] };
        atomicWrite(join(dir, 'meta.json'), JSON.stringify(m));
        return { status: 200, body: { ok: true, ...projectInfo(m) } };
      }
      if (!isId(id)) return notFound('project');
      const dir = projectDir(key, id);
      const m = readJson(join(dir, 'meta.json'));
      if (!m) return notFound('project');
      if (!force && base !== undefined && base !== null && Number(base) !== m.updated) {
        return { status: 409, body: { error: 'This project was saved on the server from somewhere else since you opened it.', conflict: true, updated: m.updated } };
      }
      // The current copy becomes the newest older version; only the last keepVersions stay, and when the key is
      // over its quota the oldest versions go first before the save is refused.
      const keep = Math.max(0, c.keepVersions | 0);
      const old = [...(m.versions || [])];
      let v = m.updated;
      while (old.some((x) => x.v === v)) v++;
      const candidates = (keep > 0 ? [{ v, size: m.size }, ...old] : old).sort((a, b) => b.v - a.v);
      const kept = candidates.slice(0, keep);
      const others = usage(key, { skipProject: id });
      const total = () => others + checked.size + kept.reduce((a, x) => a + (x.size || 0), 0);
      while (kept.length && total() > c.keyQuotaBytes) kept.pop();
      if (total() > c.keyQuotaBytes) {
        return { status: 413, body: { error: `Not enough room on the server (${mb(usage(key))} of ${mb(c.keyQuotaBytes)} used). Delete a project or a shared game first.` } };
      }
      const keptSet = new Set(kept.map((x) => x.v));
      if (keptSet.has(v)) copyFileSync(join(dir, 'current.json'), join(dir, `v-${v}.json`));
      const drop = candidates.filter((x) => !keptSet.has(x.v) && x.v !== v);
      const versions = kept;
      atomicWrite(join(dir, 'current.json'), checked.text);
      const next = { ...m, name: name !== undefined && name !== null ? cleanName(name) : m.name, updated: Math.max(now, m.updated + 1), size: checked.size, versions };
      atomicWrite(join(dir, 'meta.json'), JSON.stringify(next));
      for (const d of drop) rmSync(join(dir, `v-${d.v}.json`), { force: true });
      return { status: 200, body: { ok: true, ...projectInfo(next) } };
    },
    deleteProject(key, id) {
      if (!isId(id)) return notFound('project');
      const dir = projectDir(key, id);
      if (!existsSync(join(dir, 'meta.json'))) return notFound('project');
      rmSync(dir, { recursive: true, force: true });
      return { status: 200, body: { ok: true, id } };
    },
    listShares(key) {
      const list = shareMetas(key).sort((a, b) => b.updated - a.updated).map(shareInfo);
      return { status: 200, body: { ok: true, shares: list, ...limits(key) } };
    },
    /** Share a game (its single HTML file). With the id of one of this key's shares, replaces it and keeps the link. */
    share(key, { name, html, id }) {
      const c = cfg();
      if (typeof html !== 'string' || !/^\s*<!doctype html/i.test(html)) return { status: 400, body: { error: 'Send the game as one HTML file.' } };
      const text = addNoIndex(html);
      const size = Buffer.byteLength(text);
      if (size > c.maxShareBytes) return { status: 413, body: { error: `The game is too big to share (${mb(size)}; the most is ${mb(c.maxShareBytes)}).` } };
      const now = Date.now();
      let m = null;
      if (id !== undefined && id !== null && id !== '') {
        if (!isId(id)) return notFound('shared game');
        m = readJson(join(sharesDir(), `${id}.json`));
        if (!m || m.key !== key) return notFound('shared game');
      } else if (shareMetas(key).length >= c.maxShares) {
        return { status: 409, body: { error: `You have ${c.maxShares} shared games, the most there can be. Unshare one first.` } };
      }
      if (usage(key, { skipShare: m && m.id }) + size > c.keyQuotaBytes) {
        return { status: 413, body: { error: `Not enough room on the server (${mb(usage(key))} of ${mb(c.keyQuotaBytes)} used). Unshare a game or delete a project first.` } };
      }
      let sid = m ? m.id : newId();
      while (!m && existsSync(join(sharesDir(), `${sid}.json`))) sid = newId();
      atomicWrite(join(sharesDir(), `${sid}.html`), text);
      const next = { id: sid, key, name: cleanName(name, m ? m.name : 'Game'), created: m ? m.created : now, updated: now, size };
      atomicWrite(join(sharesDir(), `${sid}.json`), JSON.stringify(next));
      return { status: 200, body: { ok: true, ...shareInfo(next) } };
    },
    unshare(key, id) {
      if (!isId(id)) return notFound('shared game');
      const m = readJson(join(sharesDir(), `${id}.json`));
      if (!m || m.key !== key) return notFound('shared game');
      rmSync(join(sharesDir(), `${id}.html`), { force: true });
      rmSync(join(sharesDir(), `${id}.json`), { force: true });
      return { status: 200, body: { ok: true, id } };
    },
    /** The HTML of a shared game, or null. Public: anyone with the id. */
    playHtml(id) {
      if (!isId(id)) return null;
      try {
        return readFileSync(join(sharesDir(), `${id}.html`));
      } catch {
        return null;
      }
    },
  };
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

  const writeWindows = new Map(); // key id -> [timestamps] of saves, deletes and shares
  const store = makeStore(() => cfg);

  /** Check the key: the key id, or null after sending the error. */
  const authorize = (req, res, event) => {
    const who = client(req);
    if (tooManyBadKeys(who)) {
      send(res, 429, { error: 'Too many wrong keys. Wait ten minutes.' });
      return null;
    }
    const id = keyId(req);
    if (!id) {
      badAuth.get(who).push(Date.now());
      log({ event, status: 401 });
      send(res, 401, { error: req.headers['x-eventide-key'] ? 'The access key was not accepted.' : 'An access key is needed. Enter it under Key.' });
      return null;
    }
    return id;
  };

  const readJsonBody = async (req, res, limit, event, id) => {
    const body = await readBody(req, limit);
    if (body.tooBig) {
      log({ event, key: id, status: 413, bytes: body.size });
      send(res, 413, { error: `That is too big to send (the most is ${limit >= 1048576 ? mb(limit) : `${Math.round(limit / 1024)} KB`}).` });
      return null;
    }
    try {
      const v = JSON.parse(body.text);
      if (v && typeof v === 'object' && !Array.isArray(v)) return { value: v, size: body.size };
    } catch {}
    send(res, 400, { error: 'Send a JSON object.' });
    return null;
  };

  // The routes. Paths arrive without /eventide/api (nginx strips it); /eventide/play/<id> arrives as /play/<id>.
  const ROUTES = [
    ['GET', /^\/agent\/status$/, 'status'],
    ['POST', /^\/agent$/, 'ask'],
    ['GET', /^\/projects$/, 'projects'],
    ['POST', /^\/projects$/, 'project-create'],
    ['GET', /^\/projects\/([^/]+)$/, 'project-open'],
    ['PUT', /^\/projects\/([^/]+)$/, 'project-save'],
    ['DELETE', /^\/projects\/([^/]+)$/, 'project-delete'],
    ['GET', /^\/projects\/([^/]+)\/versions$/, 'project-versions'],
    ['GET', /^\/projects\/([^/]+)\/versions\/(\d+)$/, 'project-version'],
    ['GET', /^\/shares$/, 'shares'],
    ['POST', /^\/shares$/, 'share'],
    ['DELETE', /^\/shares\/([^/]+)$/, 'unshare'],
  ];

  function servePlay(req, res, sid) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...PLAY_HEADERS, Allow: 'GET, HEAD' });
      return res.end();
    }
    const html = store.playHtml(sid);
    const page = html || Buffer.from('<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>Not shared</title></head><body style="font-family:sans-serif;background:#1d2330;color:#dfe6f3;padding:2em">This game is not shared any more, or the link is wrong.</body></html>');
    res.writeHead(html ? 200 : 404, { ...PLAY_HEADERS, 'Content-Length': page.length });
    res.end(req.method === 'HEAD' ? undefined : page);
  }

  async function handle(req, res) {
    loadConfig();
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/eventide\/api(?=\/|$)/, '').replace(/^\/eventide\/play(?=\/|$)/, '/play').replace(/\/+$/, '');
    const play = path.match(/^\/play\/([^/]+)$/);
    if (play) return servePlay(req, res, play[1]);
    let route = null;
    let params = [];
    let pathKnown = false;
    for (const [method, re, name] of ROUTES) {
      const m = path.match(re);
      if (!m) continue;
      pathKnown = true;
      if (method === req.method) {
        route = name;
        params = m.slice(1);
        break;
      }
    }
    if (!route) return pathKnown ? send(res, 405, { error: 'Method not allowed.' }) : send(res, 404, { error: 'Not found.' });
    if (route === 'status' || route === 'ask') return agentRoute(req, res, route === 'status');

    const id = authorize(req, res, route);
    if (!id) return;
    if (cfg.storage === false) return send(res, 503, { error: 'Saving and sharing are turned off on the server.' });
    const isWrite = req.method !== 'GET';
    if (isWrite) {
      const t = Date.now();
      const win = (writeWindows.get(id) || []).filter((x) => t - x < 60_000);
      if (win.length >= cfg.writesPerMinute) {
        writeWindows.set(id, win);
        return send(res, 429, { error: `Slow down: at most ${cfg.writesPerMinute} saves a minute.` });
      }
      win.push(t);
      writeWindows.set(id, win);
    }
    let r;
    let bytes;
    if (route === 'project-create' || route === 'project-save' || route === 'share') {
      const max = route === 'share' ? cfg.maxShareBytes : cfg.maxProjectBytes;
      // JSON escaping makes the body a little bigger than what it carries; the stored size is checked exactly.
      const got = await readJsonBody(req, res, Math.ceil(max * 1.25) + 65536, route, id);
      if (!got) return;
      bytes = got.size;
      const b = got.value;
      if (route === 'share') r = store.share(id, { name: b.name, html: b.html, id: b.id });
      else r = store.saveProject(id, route === 'project-create' ? null : params[0], { name: b.name, project: b.project, base: b.base, force: b.force === true });
    } else if (route === 'projects') r = store.listProjects(id);
    else if (route === 'project-open') r = store.openProject(id, params[0]);
    else if (route === 'project-delete') r = store.deleteProject(id, params[0]);
    else if (route === 'project-versions') r = store.versions(id, params[0]);
    else if (route === 'project-version') r = store.openProject(id, params[0], params[1]);
    else if (route === 'shares') r = store.listShares(id);
    else if (route === 'unshare') r = store.unshare(id, params[0]);
    if (isWrite || r.status !== 200) log({ event: route, key: id, status: r.status, bytes });
    return send(res, r.status, r.body);
  }

  async function agentRoute(req, res, isStatus) {
    const id = authorize(req, res, isStatus ? 'status' : 'ask');
    if (!id) return;
    today();
    const remaining = () => Math.max(0, cfg.dailyCap - state.count);
    if (isStatus) {
      return send(res, 200, {
        ok: true, enabled: cfg.enabled !== false, model: cfg.model, effort: normEffort(cfg.effort), ...choices(cfg), dailyCap: cfg.dailyCap,
        usedToday: state.count, remaining: remaining(), perMinute: cfg.perMinute, timeoutSeconds: cfg.timeoutSeconds,
        modes: MODES, storage: cfg.storage !== false ? store.limits(id) : null,
      });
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
    const mode = checked.value.mode;
    const pick = pickRun(parsed, cfg, mode);
    const answered = { model: pick.model, modelLabel: pick.label, effort: pick.effort, mode };
    const started = Date.now();
    let r;
    try {
      r = await runClaude({ ...cfg, model: pick.model, effort: pick.effort }, userMessage(checked.value), { env });
    } finally {
      busy.delete(id);
    }
    const ms = Date.now() - started;
    const seconds = Math.round(ms / 100) / 10;
    log({ event: 'ask', key: id, status: r.ok ? 200 : r.status, ms, bytes: body.size, mode, retry: !!checked.value.retry, model: pick.model, effort: pick.effort, modelUsed: r.model || null, usage: r.usage || null, cost_usd: r.cost ?? null, detail: r.detail });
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
    store,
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
      server.requestTimeout = Math.max(120, cfg.timeoutSeconds + 15) * 1000;
      server.listen(cfg.port, cfg.host, () => log({ event: 'start', port: cfg.port, model: cfg.model, effort: normEffort(cfg.effort), dailyCap: cfg.dailyCap }));
      return server;
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const configPath = process.env.EVENTIDE_AGENT_CONFIG || '/home/debian/eventide-agent/config.json';
  makeService({ configPath }).listen();
}
