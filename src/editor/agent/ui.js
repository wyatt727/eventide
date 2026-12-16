// The agent box: a small panel above the event rows (hidden until "Ask AI" in the event toolbar is pressed)
// where a plain-English request becomes event rows. The rows are checked by core.js, shown as an ordinary-looking
// preview, and only land in the project when the person presses Accept or Edit, as one undo step. Accepted
// rows are plain rows: nothing marks them as made by the agent. The Model and Effort pickers fill themselves from the
// server's GET /agent/status (its config allowlists), so adding a model is a config change, not a rebuild. Auto (the
// default) lets the server pick: its default model for rows, its fast model for questions and Explain. A request that
// reads as a question ("how do I add a double jump?") is sent in question mode and gets a plain-text answer.
import '../styles/agent.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { registry } from '../../runtime/index.js';
import { walkEvents } from '../../runtime/util.js';
import { describeCondition, describeAction, targetName } from '../events/describe.js';
import { targetIcon } from '../events/columns.js';
import * as ops from '../events/ops.js';
import { sheetOwner } from '../events/sheet.js';
import { projectSlice, applyAdditions, describeAdditions, eventCount, isQuestion, answerBlocks, LIMITS } from './core.js';
import { askAgent, getKey, setKey, checkKey, getChoice, setChoice, migrateChoice } from './client.js';

const EXAMPLE = 'When the player touches a coin, destroy the coin and add 1 to score';
const EFFORT_NAMES = { none: 'No thinking', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const effortName = (e) => EFFORT_NAMES[e] || e;

const state = {
  open: false,
  keyOpen: false,
  busy: false,
  request: '',
  status: '',
  statusKind: '',
  preview: null, // { result, sheetKey, request, calls }
  accepted: null, // { entry, label, ids, sheetKey }
  abort: null,
  options: null, // { models: [{ id, label }], efforts: [...], defaultModel, defaultEffort } from the server
  optionsLoading: false,
};

let box = null;
const parts = {};
const toolbarButtons = new Set();

function sheetKey() {
  const owner = sheetOwner();
  return owner ? `o:${owner.id}` : `f:${app.frame ? app.frame.id : ''}`;
}

function setStatus(text, kind = '') {
  state.status = text;
  state.statusKind = kind;
  if (parts.status) {
    parts.status.textContent = text;
    parts.status.dataset.kind = kind;
  }
}

/** "Answered by Opus 5.5 at high effort in 12.3 s" (a retry adds "+ 6.0 s"). */
function answeredText(calls) {
  const groups = [];
  for (const c of calls) {
    if (!c.model && typeof c.seconds !== 'number') continue;
    const how = !c.effort ? '' : c.effort === 'none' ? ' with no thinking' : ` at ${effortName(c.effort).toLowerCase()} effort`;
    const who = `${c.modelLabel || c.model || 'the server'}${how}`;
    const t = typeof c.seconds === 'number' ? `${c.seconds} s` : '';
    const g = groups.find((x) => x.who === who);
    if (g) {
      if (t) g.times.push(t);
    } else groups.push({ who, times: t ? [t] : [] });
  }
  if (!groups.length) return '';
  return `Answered by ${groups.map((g) => `${g.who}${g.times.length ? ` in ${g.times.join(' + ')}` : ''}`).join('; then ')}`;
}

function answeredEl(calls, tag = 'span') {
  const t = answeredText(calls || []);
  return t ? h(tag, { class: 'agent-answered' }, t) : null;
}

/** "Answered by ..." for other panels (Explain). */
export const answeredLine = (calls) => answeredEl(calls);

/** A plain-text answer as paragraphs and lists (text nodes only, never HTML). */
export function answerEl(text, cls = 'agent-answer') {
  return h('div', { class: cls },
    ...answerBlocks(text).map((b) => (b.type === 'p'
      ? h(b.heading ? 'h4' : 'p', null, b.text)
      : h(b.type, null, ...b.items.map((t) => h('li', null, t))))));
}

function usageText(calls) {
  const u = calls.map((c) => c.usage).filter(Boolean);
  if (!u.length) return '';
  const sum = (k) => u.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  return `${u.length} call${u.length > 1 ? 's' : ''}, ${sum('input_tokens') + sum('cache_read_input_tokens') + sum('cache_creation_input_tokens')} tokens in (${sum('cache_read_input_tokens')} from cache), ${sum('output_tokens')} out`;
}

// ---------------------------------------------------------------- the panel
function build() {
  parts.input = h('textarea', {
    class: 'input agent-input', rows: 2, maxLength: LIMITS.request, placeholder: `Describe what should happen, for example: ${EXAMPLE}`,
    'aria-label': 'What should the new events do?',
    oninput: (e) => {
      state.request = e.target.value;
      renderGo();
    },
    onkeydown: (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        run();
      }
      e.stopPropagation(); // keep editor shortcuts (Delete, Insert, Ctrl+Z) out of the text box
    },
  });
  parts.goText = h('span', null, 'Make rows');
  parts.go = h('button', { class: 'btn small primary', type: 'button', dataset: { action: 'agent-go' }, onclick: () => run() }, icon('sparkle', 13), parts.goText);
  parts.stop = h('button', { class: 'btn small', type: 'button', hidden: true, dataset: { action: 'agent-stop' }, onclick: () => state.abort && state.abort.abort() }, 'Stop');
  parts.keyBtn = h('button', {
    class: 'btn small', type: 'button', dataset: { action: 'agent-key' }, title: 'The access key for the agent box (kept in this browser only)',
    onclick: () => { state.keyOpen = !state.keyOpen; render(); },
  }, icon('lock', 13), 'Key');
  parts.close = h('button', { class: 'icon-btn', type: 'button', title: 'Hide the agent box', 'aria-label': 'Hide the agent box', onclick: () => toggle(false) }, icon('x', 14));
  const savePick = () => setChoice({ model: parts.model.value, effort: parts.effort.value });
  parts.model = h('select', { class: 'input agent-select', 'aria-label': 'Model', dataset: { action: 'agent-model' }, onchange: savePick });
  parts.effort = h('select', { class: 'input agent-select', 'aria-label': 'Thinking effort', dataset: { action: 'agent-effort' }, onchange: savePick });
  parts.pick = h('span', { class: 'agent-pick', hidden: true, title: 'Which model answers and how hard it thinks. Auto: the server picks (a quicker model for questions and Explain). Remembered in this browser.' },
    h('label', null, h('span', null, 'Model'), parts.model),
    h('label', null, h('span', null, 'Effort'), parts.effort));
  parts.status = h('span', { class: 'agent-status', role: 'status', 'aria-live': 'polite' });
  parts.keyPanel = h('div', { class: 'agent-keypanel' });
  parts.preview = h('div', { class: 'agent-preview' });
  box = h('section', { class: 'agent-box', hidden: true, 'aria-label': 'Agent box: make events from a description' },
    h('div', { class: 'agent-head' },
      h('span', { class: 'agent-title' }, icon('sparkle', 14), 'Ask AI'),
      h('span', { class: 'agent-hint' }, 'Describe events in plain words, or ask a question. You see the rows before anything changes.'),
      h('button', { class: 'icon-btn', type: 'button', title: 'How the box works', 'aria-label': 'How the box works', onclick: () => app.call('openHelp', 'agentBox') }, icon('help', 14)),
      parts.close),
    h('div', { class: 'agent-ask' }, parts.input,
      h('div', { class: 'agent-actions' }, parts.go, parts.stop, parts.keyBtn, parts.pick, parts.status)),
    parts.keyPanel,
    parts.preview);
  window.__eventideAgent = {
    open: () => toggle(true),
    isOpen: () => state.open,
    state: () => ({
      open: state.open, busy: state.busy, status: state.status, preview: !!state.preview, accepted: !!state.accepted,
      errors: state.preview ? state.preview.result.errors : [], answer: state.preview ? state.preview.result.answer || '' : '',
      mode: state.preview ? state.preview.mode : '', options: state.options, pick: currentPick(),
    }),
  };
}

// ---------------------------------------------------------------- the Model and Effort pickers
function setOptions(s) {
  const ok = s && Array.isArray(s.models) && s.models.length && Array.isArray(s.efforts) && s.efforts.length;
  state.options = ok ? {
    models: s.models, efforts: s.efforts, defaultModel: s.defaultModel, defaultEffort: s.defaultEffort,
    fastModel: s.fastModel || s.defaultModel, fastEffort: s.fastEffort || s.defaultEffort,
  } : null;
  renderPick();
}

/** Ask the server which models and efforts it allows (needs the key; quietly keeps the pickers hidden if it fails). */
async function fetchOptions() {
  if (state.optionsLoading || !getKey()) return;
  state.optionsLoading = true;
  try {
    setOptions(await checkKey());
  } catch {
    // no key yet, a wrong key or no server: the box says so when Make rows is pressed
  } finally {
    state.optionsLoading = false;
  }
}

function renderPick() {
  if (!parts.pick) return;
  const o = state.options;
  parts.pick.hidden = !o;
  parts.model.disabled = state.busy;
  parts.effort.disabled = state.busy;
  if (!o || parts.pickFor === o) return; // rebuild only when the server's lists change, so an open list stays open
  parts.pickFor = o;
  const saved = getChoice();
  const choice = migrateChoice(saved, o);
  if (saved.v !== 2) setChoice(choice);
  const model = o.models.some((m) => m.id === choice.model) ? choice.model : '';
  const effort = o.efforts.includes(choice.effort) ? choice.effort : '';
  const label = (id) => {
    const m = o.models.find((x) => x.id === id);
    return m ? m.label || m.id : id;
  };
  const autoModel = o.fastModel && o.fastModel !== o.defaultModel ? `Auto (${label(o.defaultModel)}; ${label(o.fastModel)} for questions)` : `Auto (${label(o.defaultModel)})`;
  const autoEffort = o.fastEffort && o.fastEffort !== o.defaultEffort
    ? `Auto (${effortName(o.defaultEffort)}; ${effortName(o.fastEffort)} for questions)` : `Auto (${effortName(o.defaultEffort)})`;
  clear(parts.model).append(h('option', { value: '', selected: !model }, autoModel), ...o.models.map((m) => h('option', { value: m.id, selected: m.id === model }, m.label || m.id)));
  clear(parts.effort).append(h('option', { value: '', selected: !effort }, autoEffort), ...o.efforts.map((e) => h('option', { value: e, selected: e === effort }, effortName(e))));
  parts.model.value = model;
  parts.effort.value = effort;
}

/** What to ask for: the picked model and effort ('' = Auto, left to the server). */
function picked() {
  if (state.options && parts.model) return { model: parts.model.value, effort: parts.effort.value };
  const c = getChoice();
  return c.v === 2 ? { model: c.model, effort: c.effort } : {};
}

/** The model and effort picked in the Ask AI box (for Explain too). */
export const currentPick = () => picked();

/** Open the Ask AI box with its key panel showing (Explain without a key sends people here). */
export function openAgentKey() {
  state.keyOpen = true;
  if (['events', 'eventlist'].includes(app.view)) toggle(true);
  else {
    app.setView('events');
    requestAnimationFrame(() => toggle(true));
  }
}

function renderGo() {
  if (parts.goText) parts.goText.textContent = isQuestion(state.request) ? 'Ask' : 'Make rows';
}

function renderKeyPanel() {
  clear(parts.keyPanel);
  parts.keyPanel.hidden = !state.keyOpen;
  if (!state.keyOpen) return;
  const input = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: getKey() ? 'A key is saved. Paste a new one to replace it.' : 'Paste the access key', 'aria-label': 'Access key' });
  const note = h('span', { class: 'agent-keynote' }, getKey() ? 'A key is saved in this browser.' : 'No key yet. Ask whoever runs this Eventide for one.');
  const save = async () => {
    const k = input.value.trim();
    if (!k) return;
    note.textContent = 'Checking...';
    try {
      const s = await checkKey(k);
      setKey(k);
      input.value = '';
      note.textContent = `Saved. ${s.usedToday} of ${s.dailyCap} requests used today.`;
      setOptions(s);
    } catch (e) {
      note.textContent = e.message;
    }
  };
  parts.keyPanel.append(
    h('label', { class: 'agent-keyrow' }, h('span', null, 'Access key'), input),
    h('div', { class: 'agent-keyrow' },
      h('button', { class: 'btn small primary', type: 'button', dataset: { action: 'agent-key-save' }, onclick: save }, 'Save'),
      h('button', {
        class: 'btn small', type: 'button', disabled: !getKey(), onclick: async () => {
          note.textContent = 'Checking...';
          try {
            const s = await checkKey();
            const dm = (Array.isArray(s.models) && s.models.find((m) => m.id === s.defaultModel)) || null;
            const def = s.defaultModel ? ` Default: ${dm ? dm.label : s.defaultModel}, ${effortName(s.defaultEffort || 'none').toLowerCase()}.` : ` (model: ${s.model}).`;
            note.textContent = `The key works. ${s.usedToday} of ${s.dailyCap} requests used today.${def}`;
            setOptions(s);
          } catch (e) {
            note.textContent = e.message;
          }
        },
      }, 'Check'),
      h('button', { class: 'btn small danger', type: 'button', disabled: !getKey(), onclick: () => { setKey(''); setOptions(null); render(); } }, 'Forget key'),
      note));
}

// ---------------------------------------------------------------- the preview (looks like the event list)
function previewProject(project, added) {
  // A light copy with the names the answer adds, so the preview reads "Speed of Self", not "A of Self".
  const p = { ...project, objects: { ...project.objects }, globals: { ...project.globals, values: [...project.globals.values], strings: [...project.globals.strings] } };
  for (const v of added.valueNames) if (p.objects[v.objectId]) p.objects[v.objectId] = { ...p.objects[v.objectId], valueNames: { ...(p.objects[v.objectId].valueNames || {}) }, stringNames: { ...(p.objects[v.objectId].stringNames || {}) } };
  applyAdditions(p, added);
  return p;
}

function previewRows(items, p) {
  const list = h('div', { class: 'evl-list agent-rows', role: 'list', 'aria-label': 'Preview of the new rows' });
  let n = 0;
  const walk = (items2, depth) => {
    for (const it of items2) {
      if (it.type === 'group') {
        list.appendChild(h('div', { class: ['evl-row', 'evl-group', it.active === false && 'inactive'], role: 'listitem', style: { '--depth': depth } },
          h('span', { class: 'evg-num evl-num' }, h('span', { class: 'evg-grip' }, icon('group', 13))),
          h('span', { class: 'evg-gname' }, it.name),
          it.active === false ? h('span', { class: 'badge evg-inactive' }, 'inactive') : null));
        walk(it.events, depth + 1);
      } else if (it.type === 'comment') {
        list.appendChild(h('div', { class: 'evl-row evl-comment', role: 'listitem', style: { '--depth': depth } },
          h('span', { class: 'evg-num evl-num' }, h('span', { class: 'evg-grip' }, icon('comment', 13))), h('div', { class: 'evg-ctextbox' }, it.text)));
      } else {
        n++;
        const conds = h('div', { class: 'evl-lines' }, it.conditions.map((c) => h('div', { class: ['evl-line', c.negate && 'neg'] },
          targetIcon(c.objectId, 16), h('span', { class: 'evl-text' }, describeCondition(p, c)))));
        const acts = h('div', { class: 'evl-lines' }, it.actions.map((a) => h('div', { class: 'evl-line evl-act' },
          targetIcon(a.objectId, 16), h('span', { class: 'evl-text' }, h('b', null, targetName(p, a.objectId)), ': ', describeAction(p, a)))));
        list.appendChild(h('div', { class: 'evl-row evl-ev', role: 'listitem', style: { '--depth': depth } },
          h('span', { class: 'evg-num evl-num' }, `+${n}`),
          h('div', { class: 'evl-body' },
            h('div', { class: 'evl-block evl-if' }, h('span', { class: 'evl-kw' }, 'If'), conds),
            h('div', { class: 'evl-block evl-then' }, h('span', { class: 'evl-kw' }, 'Then'), acts))));
      }
    }
  };
  walk(items, 0);
  return list;
}

function renderPreview() {
  clear(parts.preview);
  const acc = state.accepted;
  if (acc) {
    const undoable = app.history[app.history.length - 1] === acc.entry;
    parts.preview.append(h('div', { class: 'agent-done' },
      h('span', null, `${acc.label}. They are ordinary rows now: edit, move or delete them as usual.`),
      h('button', { class: 'btn small', type: 'button', dataset: { action: 'agent-undo' }, disabled: !undoable, title: undoable ? 'Take the new rows out again' : 'Something changed since; use Edit > Undo', onclick: undoAccept }, icon('undo', 13), 'Undo')));
    return;
  }
  const pv = state.preview;
  if (!pv) return;
  const { result } = pv;
  if (result.answer) {
    parts.preview.append(h('div', { class: 'agent-answer-box' },
      answerEl(result.answer),
      result.rowsDropped && result.rowsDropped.length ? h('p', { class: 'agent-note' }, 'It also suggested rows, but they did not fit this project, so they were left out.') : null,
      h('div', { class: 'agent-prevhead' }, answeredEl(pv.calls),
        result.ok ? null : h('button', { class: 'btn small', type: 'button', dataset: { action: 'agent-clear' }, onclick: () => { state.preview = null; setStatus(''); render(); } }, icon('x', 13), 'Clear'))));
    if (!result.ok) return;
  }
  if (!result.ok) {
    const box2 = h('div', { class: 'agent-problems' });
    if (result.empty && !result.errors.length) {
      box2.append(h('p', null, result.note || 'The agent made no rows for this request.'));
    } else {
      box2.append(h('p', null, 'The agent\'s rows did not fit this project, so nothing was added. Try saying it another way.'),
        h('ul', null, result.errors.slice(0, 8).map((e) => h('li', null, e))));
      if (result.note) box2.append(h('p', { class: 'agent-note' }, result.note));
    }
    const who = answeredEl(pv.calls, 'p');
    if (who) box2.append(who);
    parts.preview.append(box2);
    return;
  }
  const p = app.project;
  const n = eventCount(result.items);
  const adds = describeAdditions(p, result.added);
  const head = h('div', { class: 'agent-prevhead' },
    h('strong', null, `Preview: ${n} event${n === 1 ? '' : 's'}${result.items.length > n ? ` in ${result.items.length} row${result.items.length === 1 ? '' : 's'}` : ''}`),
    h('span', { class: 'agent-where' }, whereText()),
    answeredEl(pv.calls));
  parts.preview.append(head);
  if (result.note) parts.preview.append(h('p', { class: 'agent-note' }, result.note));
  if (adds.length) parts.preview.append(h('ul', { class: 'agent-adds' }, adds.map((a) => h('li', null, a))));
  parts.preview.append(previewRows(result.items, previewProject(p, result.added)));
  parts.preview.append(h('div', { class: 'agent-prevbtns' },
    h('button', { class: 'btn small primary', type: 'button', dataset: { action: 'agent-accept' }, onclick: () => accept(false) }, icon('check', 13), 'Accept'),
    h('button', { class: 'btn small', type: 'button', dataset: { action: 'agent-edit' }, title: 'Add them and start editing the first line', onclick: () => accept(true) }, icon('pencil', 13), 'Edit'),
    h('button', { class: 'btn small', type: 'button', dataset: { action: 'agent-discard' }, onclick: () => { state.preview = null; setStatus(''); render(); } }, icon('x', 13), 'Discard'),
    pv.calls.length ? h('span', { class: 'agent-usage' }, usageText(pv.calls)) : null));
}

function render() {
  if (!box) return;
  box.hidden = !state.open;
  for (const b of toolbarButtons) {
    if (!b.isConnected) {
      toolbarButtons.delete(b); // its view was closed
      continue;
    }
    b.classList.toggle('on', state.open);
    b.setAttribute('aria-expanded', state.open ? 'true' : 'false');
  }
  if (parts.input.value !== state.request) parts.input.value = state.request;
  renderGo();
  parts.go.disabled = state.busy;
  parts.go.hidden = state.busy;
  parts.stop.hidden = !state.busy;
  parts.keyBtn.classList.toggle('on', state.keyOpen);
  renderPick();
  setStatus(state.status, state.statusKind);
  renderKeyPanel();
  renderPreview();
}

// ---------------------------------------------------------------- asking, accepting, undoing
/** Where Accept puts the rows: into the selected group, after the selected row, or at the end. */
function insertTarget() {
  const sel = ops.selectedItems();
  if (sel.length === 1 && sel[0].type === 'group') return { intoGroupId: sel[0].id, text: `into the group "${sel[0].name}"` };
  if (sel.length) return { afterId: sel[sel.length - 1].id, text: 'after the selected row' };
  return { text: 'at the end' };
}

function whereText() {
  const f = ops.sheet();
  const owner = sheetOwner();
  return `Goes ${insertTarget().text} of ${owner ? `${owner.name}'s own events` : f ? `${f.name}'s events` : 'the events'}`;
}

async function run() {
  if (state.busy) return;
  const request = String(state.request || '').trim();
  if (!request) {
    setStatus('Type what the events should do first.', 'error');
    parts.input.focus();
    return;
  }
  if (!getKey()) {
    state.keyOpen = true;
    render();
    setStatus('Enter the access key first.', 'error');
    return;
  }
  const f = ops.sheet();
  if (!app.project || !f) return;
  const owner = sheetOwner();
  const sel = ops.selectedItems();
  const mode = isQuestion(request) ? 'question' : 'rows';
  const slice = projectSlice(app.project, {
    frame: app.frame, ownerId: owner ? owner.id : null,
    focusGroupId: sel.length === 1 && sel[0].type === 'group' ? sel[0].id : null,
  });
  state.busy = true;
  state.preview = null;
  state.accepted = null;
  state.abort = new AbortController();
  const key = sheetKey();
  render();
  try {
    const r = await askAgent({
      request, slice, project: app.project, ownerId: owner ? owner.id : null, sheetEvents: f.events, ...picked(), mode,
      signal: state.abort.signal, onStatus: (t) => setStatus(t),
    });
    if (key !== sheetKey()) {
      setStatus('You switched to other events while waiting, so the answer was dropped. Ask again here.', 'error');
    } else {
      state.preview = { result: r.result, calls: r.calls, request, mode };
      const left = typeof r.remaining === 'number' ? ` ${r.remaining} left today.` : '';
      if (r.result.answer) setStatus(r.ok ? `Answered, with rows to check.${left}` : `Answered.${left}`);
      else setStatus(r.ok ? `Check the rows, then Accept.${left}` : r.result.empty ? `No rows.${left}` : `Not usable.${left}`, r.ok ? '' : 'error');
    }
  } catch (e) {
    if (e && e.name === 'AbortError') setStatus('Stopped.');
    else {
      setStatus(e.message || String(e), 'error');
      if (e.status === 401) state.keyOpen = true;
    }
  } finally {
    state.busy = false;
    state.abort = null;
    render();
  }
}

function accept(edit) {
  const pv = state.preview;
  if (!pv || !pv.result.ok) return;
  const items = ops.cloneWithNewIds(pv.result.items);
  const n = eventCount(items);
  const label = `Added ${n} event${n === 1 ? '' : 's'} from the agent box`;
  const where = insertTarget();
  ops.commitSheet(label, (holder, p) => {
    applyAdditions(p, pv.result.added);
    if (where.intoGroupId) {
      const g = ops.locate(holder.events, where.intoGroupId);
      if (g && g.item.type === 'group') {
        g.item.events.push(...items);
        g.item.collapsed = false;
        return;
      }
    }
    const ref = where.afterId ? ops.locate(holder.events, where.afterId) : null;
    if (ref) ref.list.splice(ref.index + 1, 0, ...items);
    else holder.events.push(...items);
  });
  const ids = items.map((i) => i.id);
  ops.setSelection(ids);
  state.accepted = { entry: app.history[app.history.length - 1], label, ids, sheetKey: sheetKey() };
  state.preview = null;
  setStatus('');
  render();
  app.status(label);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.querySelector(`[data-id="${CSS.escape(ids[0])}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
    if (edit) editFirstLine(items);
  }));
}

function editFirstLine(items) {
  let target = null;
  walkEvents(items, (it) => {
    if (target || it.type !== 'event') return;
    const c = it.conditions.find((x) => ((registry.conditions.get(x.code) || {}).params || []).length);
    if (c) target = () => ops.flowEditCondition(it.id, c.id);
    else {
      const a = it.actions.find((x) => ((registry.actions.get(x.code) || {}).params || []).length);
      if (a) target = () => ops.flowEditAction(it.id, a.id);
    }
  });
  if (target) target();
}

function undoAccept() {
  const acc = state.accepted;
  if (!acc || app.history[app.history.length - 1] !== acc.entry) return;
  app.undo();
  state.accepted = null;
  setStatus('Taken out again. The preview is gone; ask again if you want new rows.');
  render();
}

function toggle(open = !state.open) {
  state.open = open;
  render();
  if (open) {
    requestAnimationFrame(() => parts.input && parts.input.focus());
    fetchOptions(); // each time it opens, so a model added to the server's config shows up without a reload
  }
}

// ---------------------------------------------------------------- hooks for the event views
/** The panel (one for the whole editor; each event view puts it under its toolbar when it mounts). */
export function agentBoxEl() {
  if (!box) {
    build();
    app.on('history', () => { if (state.accepted) renderPreview(); });
    app.on('sheet', () => {
      if (state.preview || state.accepted) {
        state.preview = null;
        state.accepted = null;
        render();
      }
    });
  }
  render();
  return box;
}

/** The "Ask AI" toolbar button. */
export function agentToolbarButton() {
  const b = h('button', {
    class: ['btn small agent-toggle', state.open && 'on'], type: 'button', title: 'Describe events in plain words and get rows to check (AI)',
    'aria-expanded': state.open ? 'true' : 'false', dataset: { action: 'agent-toggle' }, onclick: () => toggle(),
  }, icon('sparkle', 14), 'Ask AI');
  toolbarButtons.add(b);
  return b;
}
