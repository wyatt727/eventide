// Talks to the agent box server (server/agent-box/, at <site>/eventide/api/ next to the editor). The
// access key lives only in this browser's localStorage. One request = one call to the model; when Eventide
// finds problems in the reply it asks once more with the problems listed, then gives up. The same key also
// saves projects on the server and shares games (api/projects, api/shares; shared games play at <site>/eventide/play/<id>).
import { parseAgentText, convertAgentRows, answerFromReply, LIMITS } from './core.js';

const KEY_STORE = 'eventide.agentKey';
const CHOICE_STORE = 'eventide.agentChoice';

export function getKey() {
  try {
    return localStorage.getItem(KEY_STORE) || '';
  } catch {
    return '';
  }
}

export function setKey(key) {
  try {
    if (key) localStorage.setItem(KEY_STORE, key.trim());
    else localStorage.removeItem(KEY_STORE);
  } catch {}
}

/**
 * The model and effort picked in this browser: { model, effort, v } ('' = Auto: the server picks by kind of request).
 * v is 2 from 1.7 on; older saves stored the default model whenever only the effort was changed.
 */
export function getChoice() {
  try {
    const c = JSON.parse(localStorage.getItem(CHOICE_STORE) || '{}');
    return { model: typeof c.model === 'string' ? c.model : '', effort: typeof c.effort === 'string' ? c.effort : '', v: c.v === 2 ? 2 : 1 };
  } catch {
    return { model: '', effort: '', v: 2 };
  }
}

export function setChoice(choice) {
  try {
    localStorage.setItem(CHOICE_STORE, JSON.stringify({ model: choice.model || '', effort: choice.effort || '', v: 2 }));
  } catch {}
}

/**
 * A 1.6 choice read in 1.7: the default model or effort saved alongside a changed one becomes Auto, so questions
 * and Explain can use the fast model. Pure: (saved, { defaultModel, defaultEffort }) -> { model, effort }.
 */
export function migrateChoice(saved, options) {
  if (!saved || saved.v === 2) return { model: (saved && saved.model) || '', effort: (saved && saved.effort) || '' };
  return {
    model: saved.model && saved.model !== options.defaultModel ? saved.model : '',
    effort: saved.effort && saved.effort !== options.defaultEffort ? saved.effort : '',
  };
}

function apiUrl(path) {
  return new URL(`api/${path}`, document.baseURI).href;
}

/** The public link of a shared game. */
export function playUrl(id) {
  return new URL(`play/${id}`, document.baseURI).href;
}

/** Turn a failed response into a sentence for the box. */
function problem(status, body) {
  const msg = body && typeof body.error === 'string' ? body.error : '';
  if (status === 401) return msg || 'The access key was not accepted. Check it under Key.';
  if (status === 429) return msg || 'Too many requests. Try again later.';
  if (status === 413) return msg || 'The request is too big.';
  if (status === 503) return msg || 'The agent box is turned off on the server.';
  if (status === 504) return msg || 'The agent took too long to answer.';
  if (status === 404) return msg || 'This copy of Eventide has no agent box server.';
  if (status === 409) return msg || 'That clashes with what is on the server.';
  return msg || `The server answered ${status}.`;
}

async function call(path, { method = 'GET', body = null, key = getKey(), signal } = {}) {
  let res;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Eventide-Key': key },
      body: body ? JSON.stringify(body) : undefined,
      signal,
      cache: 'no-store',
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new Error('Could not reach the agent box server. Check the connection.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const err = new Error(problem(res.status, data));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data || {};
}

/** Is the key accepted? Returns { models, efforts, defaultModel, defaultEffort, dailyCap, usedToday, remaining } or throws. */
export function checkKey(key = getKey(), signal) {
  return call('agent/status', { key, signal });
}

/**
 * Ask the agent for rows. Returns { ok, result (from convertAgentRows), answerText, calls: [{ usage, seconds, model,
 * modelLabel, effort }], remaining }. The server only honours a model and effort its config allows (else its defaults)
 * and says in each answer which ones it used.
 * opts: { request, slice, project, ownerId, sheetEvents, model, effort, signal, onStatus(text) }
 */
export async function askAgent({ request, slice, project, ownerId = null, sheetEvents = [], model = '', effort = '', mode = 'rows', signal, onStatus = () => {} }) {
  const text = String(request || '').trim().slice(0, LIMITS.request);
  const calls = [];
  let retry = null;
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    onStatus(attempt ? 'Fixing the problems Eventide found...' : mode === 'question' ? 'Asking...' : 'Asking the agent...');
    const body = { request: text, project: slice, retry };
    if (mode !== 'rows') body.mode = mode;
    if (model) body.model = model;
    if (effort) body.effort = effort;
    const data = await call('agent', { method: 'POST', body, signal });
    calls.push({ usage: data.usage || null, seconds: data.seconds, model: data.model || '', modelLabel: data.modelLabel || data.model || '', effort: data.effort || '' });
    const answerText = String(data.text || '');
    const parsed = parseAgentText(answerText);
    let result = parsed.error
      ? { ok: false, items: [], errors: [parsed.error], added: { globals: [], texts: [], valueNames: [] }, note: '', answer: '' }
      : convertAgentRows(parsed.answer, project, { ownerId, sheetEvents });
    if (parsed.error && mode === 'question' && answerText.trim()) {
      // A question answered in plain prose instead of JSON is still an answer.
      result = { ok: false, items: [], errors: [], added: { globals: [], texts: [], valueNames: [] }, note: '', answer: answerFromReply(answerText), empty: true };
    }
    last = { ok: result.ok, result, answerText, calls, remaining: data.remaining };
    // An empty answer with a note ("add a sound first") or a plain answer is an answer, not a mistake. For a
    // question, rows that came with the answer but do not fit are dropped rather than retried: the answer is what was asked for.
    if (result.ok || (result.empty && (!parsed.error || result.answer))) return last;
    if (result.answer && mode === 'question') {
      last.result = { ...result, rowsDropped: result.errors, errors: [], items: [], empty: true };
      return last;
    }
    retry = { previous: answerText.slice(0, 12000), errors: result.errors.slice(0, 20) };
  }
  return last;
}

/**
 * Explain: one call in explain mode (counts one toward the daily limit). slice comes from explainRowsSlice or
 * explainMovementSlice. Returns { answer, calls, remaining }.
 */
export async function askExplain({ request, slice, model = '', effort = '', signal }) {
  const body = { request: String(request || '').trim().slice(0, LIMITS.request) || 'Explain this.', project: slice, mode: 'explain' };
  if (model) body.model = model;
  if (effort) body.effort = effort;
  const data = await call('agent', { method: 'POST', body, signal });
  const calls = [{ usage: data.usage || null, seconds: data.seconds, model: data.model || '', modelLabel: data.modelLabel || data.model || '', effort: data.effort || '' }];
  return { answer: answerFromReply(String(data.text || '')), calls, remaining: data.remaining };
}

// ---------------------------------------------------------------- projects saved on the server
/** { projects: [{ id, name, created, updated, size, versions }], used, quota, maxProjects, maxProjectBytes } */
export const listServerProjects = (signal) => call('projects', { signal });
/** { id, name, updated, project } (version: one of the older copies) */
export const openServerProject = (id, version = null) => call(version ? `projects/${id}/versions/${version}` : `projects/${id}`);
export const serverProjectVersions = (id) => call(`projects/${id}/versions`);
/** Create (no id) or save over a project. base = the updated stamp last seen (a different one on the server = 409 conflict unless force). */
export function saveServerProject({ id = null, name, project, base = null, force = false }) {
  return id
    ? call(`projects/${id}`, { method: 'PUT', body: { name, project, base, force } })
    : call('projects', { method: 'POST', body: { name, project } });
}
export const deleteServerProject = (id) => call(`projects/${id}`, { method: 'DELETE' });

// ---------------------------------------------------------------- shared games
/** { shares: [{ id, name, created, updated, size, url }], used, quota, maxShares, maxShareBytes } */
export const listShares = () => call('shares');
/** Publish a game (one HTML file). With the id of an existing share, replaces it and keeps its link. */
export const shareGame = ({ name, html, id = null }) => call('shares', { method: 'POST', body: { name, html, ...(id ? { id } : {}) } });
export const unshareGame = (id) => call(`shares/${id}`, { method: 'DELETE' });
