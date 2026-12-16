// Explain: a plain-English explanation of the selected event rows (grid and list, frame and object events) or of an
// object's movement settings, from the agent box server in explain mode. It says what each line or setting does and
// which number to change for a different feel. Each use counts one toward the daily limit. The answer is shown as
// text only (paragraphs and lists built from text nodes), never as HTML.
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from '../ui/dialogs.js';
import * as ops from '../events/ops.js';
import { sheetOwner } from '../events/sheet.js';
import { explainRowsSlice, explainMovementSlice, eventCount, LIMITS } from './core.js';
import { askExplain, getKey } from './client.js';
import { currentPick, answeredLine, answerEl } from './ui.js';
import { askForKey } from '../cloud.js';

const toolbarButtons = new Set();

function whatRows(items) {
  const n = eventCount(items);
  const other = items.length - items.filter((i) => i.type === 'event').length;
  if (items.length === 1 && items[0].type === 'group') return `the group "${items[0].name}"`;
  if (items.length === 1 && items[0].type === 'comment') return 'a comment';
  return `${n} event${n === 1 ? '' : 's'}${other ? ` and ${other} other row${other === 1 ? '' : 's'}` : ''}`;
}

/**
 * The Explain window. target: { title, makeSlice(), first: the request for the first explanation }.
 * It asks right away; a follow-up question asks again about the same thing.
 */
function openExplain({ title, makeSlice, first }) {
  const out = h('div', { class: 'explain-out', role: 'status', 'aria-live': 'polite' });
  const meta = h('div', { class: 'explain-meta' });
  const input = h('textarea', {
    class: 'input explain-input', rows: 2, maxLength: LIMITS.request, dataset: { action: 'explain-followup' },
    placeholder: 'Ask something about it, for example: how do I make it feel floatier?', 'aria-label': 'A question about it',
    onkeydown: (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        ask(input.value.trim());
      }
      e.stopPropagation();
    },
  });
  const askBtn = h('button', { class: 'btn small primary', type: 'button', dataset: { action: 'explain-ask' }, onclick: () => ask(input.value.trim()) }, icon('sparkle', 13), 'Ask');
  let abort = null;
  let slice;
  const content = h('div', { class: 'explain' }, out, meta,
    h('div', { class: 'explain-follow' }, input, h('div', { class: 'explain-btns' }, askBtn,
      h('span', { class: 'muted small' }, 'Each answer counts one toward the daily limit.'))));
  const dlg = openDialog({
    title, className: 'explain-dlg', width: 620, resizable: true, content,
    buttons: [{ label: 'Close', primary: false }],
    onClose: () => abort && abort.abort(),
  });

  async function ask(question) {
    if (abort) return;
    if (!getKey()) {
      clear(out).append(h('p', null, 'Explain uses the Ask AI access key, and none is saved in this browser yet.'),
        h('p', null, h('button', { class: 'btn small', type: 'button', dataset: { action: 'explain-key' }, onclick: async () => {
          if (await askForKey('Explain')) ask(question);
        } }, icon('lock', 13), 'Enter the key')));
      return;
    }
    const followUp = !!question;
    const request = followUp ? `${first} Then answer this question about it: ${question}` : first;
    abort = new AbortController();
    askBtn.disabled = true;
    input.disabled = true;
    const waiting = h('p', { class: 'explain-wait' }, followUp ? 'Thinking about your question...' : 'Explaining...');
    if (followUp) out.append(h('p', { class: 'explain-q' }, h('b', null, 'You asked: '), question), waiting);
    else clear(out).append(waiting);
    try {
      slice = slice || makeSlice();
      const r = await askExplain({ request, slice, ...currentPick(), signal: abort.signal });
      waiting.remove();
      out.append(r.answer ? answerEl(r.answer) : h('p', null, 'The AI sent no explanation. Try again.'));
      clear(meta).append(...[answeredLine(r.calls), typeof r.remaining === 'number' ? h('span', null, `${r.remaining} left today.`) : null].filter(Boolean));
      if (followUp) input.value = '';
    } catch (e) {
      waiting.remove();
      if (!(e && e.name === 'AbortError')) out.append(h('p', { class: 'explain-error' }, e.message || String(e)));
    } finally {
      abort = null;
      askBtn.disabled = false;
      input.disabled = false;
    }
  }
  ask('');
  return dlg;
}

/** Explain the selected rows of the event sheet being edited (or the given items). */
export function explainRows(items = ops.selectedItems()) {
  if (!app.project || !items.length) {
    app.status('Select the rows to explain first (click their numbers).', 'error');
    return null;
  }
  const owner = sheetOwner();
  const where = owner ? `${owner.name}'s own events` : app.frame ? `the frame "${app.frame.name}"` : 'the events';
  return openExplain({
    title: `Explain: ${whatRows(items)}`,
    makeSlice: () => explainRowsSlice(app.project, items, { frame: app.frame, ownerId: owner ? owner.id : null }),
    first: `Explain the selected rows (in ${where}): what each one does, in order, and which numbers or settings to change for a different result.`,
  });
}

/** Explain one object's movement settings. */
export function explainMovement(objectId) {
  const def = app.project && app.project.objects[objectId];
  if (!def || !def.movement || !def.movement.type || def.movement.type === 'static') {
    app.status('This object has no movement to explain.', 'error');
    return null;
  }
  return openExplain({
    title: `Explain: ${def.name}'s movement`,
    makeSlice: () => explainMovementSlice(app.project, def, { frame: app.frame }),
    first: `Explain ${def.name}'s movement settings: what each number does to how it feels, and which number to change for common feels (for example a higher jump, a floatier jump, snappier or slidier running).`,
  });
}

app.provide('explainMovement', explainMovement);

app.registerCommand({
  id: 'events.explain', label: 'Explain the selected rows', icon: 'sparkle',
  enabled: () => !!app.project && ['events', 'eventlist'].includes(app.view) && ops.selectedItems().length > 0,
  run: () => explainRows(),
});

function updateButtons() {
  const has = !!app.project && ops.selectedItems().length > 0;
  for (const b of toolbarButtons) {
    if (!b.isConnected) {
      toolbarButtons.delete(b);
      continue;
    }
    b.disabled = !has;
  }
}
app.on('events-selection', updateButtons);
app.on('sheet', updateButtons);
app.on('project', updateButtons);

/** The event toolbar's Explain button (enabled while rows are selected). */
export function explainToolbarButton() {
  const b = h('button', {
    class: 'btn small', type: 'button', dataset: { action: 'explain' }, title: 'Explain the selected rows in plain words (AI)',
    onclick: () => explainRows(),
  }, icon('help', 14), 'Explain');
  b.disabled = !(app.project && ops.selectedItems().length);
  toolbarButtons.add(b);
  return b;
}

/** The context-menu item for rows. */
export function explainMenuItem() {
  const n = ops.selection.ids.size;
  return { label: n > 1 ? `Explain these ${n} rows (AI)...` : 'Explain (AI)...', icon: 'help', run: () => explainRows() };
}
