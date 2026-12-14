// Talks to the agent box server (server/agent-box/, at <site>/eventide/api/agent next to the editor). The
// access key lives only in this browser's localStorage. One request = one call to the model; when Eventide
// finds problems in the reply it asks once more with the problems listed, then gives up.
import { parseAgentText, convertAgentRows, LIMITS } from './core.js';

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

/** The model and effort picked in this browser: { model, effort } (either may be ''). */
export function getChoice() {
  try {
    const c = JSON.parse(localStorage.getItem(CHOICE_STORE) || '{}');
    return { model: typeof c.model === 'string' ? c.model : '', effort: typeof c.effort === 'string' ? c.effort : '' };
  } catch {
    return { model: '', effort: '' };
  }
}

export function setChoice(choice) {
  try {
    localStorage.setItem(CHOICE_STORE, JSON.stringify({ model: choice.model || '', effort: choice.effort || '' }));
  } catch {}
}

function apiUrl(path) {
  return new URL(`api/${path}`, document.baseURI).href;
}

/** Turn a failed response into a sentence for the box. */
function problem(status, body) {
  const msg = body && typeof body.error === 'string' ? body.error : '';
  if (status === 401) return msg || 'The access key was not accepted. Check it under Key.';
  if (status === 429) return msg || 'Too many requests. Try again later.';
  if (status === 413) return msg || 'The request is too big.';
  if (status === 503) return msg || 'The agent box is turned off on the server.';
  if (status === 504) return msg || 'The agent took too long to answer.';
  if (status === 404) return 'This copy of Eventide has no agent box server.';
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
export async function askAgent({ request, slice, project, ownerId = null, sheetEvents = [], model = '', effort = '', signal, onStatus = () => {} }) {
  const text = String(request || '').trim().slice(0, LIMITS.request);
  const calls = [];
  let retry = null;
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    onStatus(attempt ? 'Fixing the problems Eventide found...' : 'Asking the agent...');
    const body = { request: text, project: slice, retry };
    if (model) body.model = model;
    if (effort) body.effort = effort;
    const data = await call('agent', { method: 'POST', body, signal });
    calls.push({ usage: data.usage || null, seconds: data.seconds, model: data.model || '', modelLabel: data.modelLabel || data.model || '', effort: data.effort || '' });
    const answerText = String(data.text || '');
    const parsed = parseAgentText(answerText);
    const result = parsed.error
      ? { ok: false, items: [], errors: [parsed.error], added: { globals: [], texts: [], valueNames: [] }, note: '' }
      : convertAgentRows(parsed.answer, project, { ownerId, sheetEvents });
    last = { ok: result.ok, result, answerText, calls, remaining: data.remaining };
    // An empty answer with a note ("add a sound first") is an answer, not a mistake.
    if (result.ok || (!parsed.error && result.empty)) return last;
    retry = { previous: answerText.slice(0, 12000), errors: result.errors.slice(0, 20) };
  }
  return last;
}
