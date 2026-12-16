// Drag and drop for event grid cells (1.7): the pointer handling, the ghost check mark and the target highlight.
// What a drop does is planned in cell-drop.js (pure); here it is committed as one undo step.
// Mouse: press and move a few pixels (less is a click, which opens the cell as before). Touch: press, hold briefly,
// then drag; a hold without moving still opens the cell's menu (touch.js), and a quick swipe still scrolls. Esc cancels.
import { app } from '../app.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { uid } from '../../runtime/util.js';
import * as ops from './ops.js';
import { planCellDrop, dropNote } from './cell-drop.js';
import { defFitsTarget } from './pickers.js';
import { describeAction, targetName, isSystemTarget } from './describe.js';

const MOUSE_THRESHOLD = 5; // px: less than this is a click
const TOUCH_HOLD_MS = 250; // a finger held this long can drag the cell
const TOUCH_SLOP = 10; // px a finger may move before the hold (more = scrolling)
const TOUCH_THRESHOLD = 12; // px after the hold; more than touch.js's long-press tolerance, so its menu is called off
const CELL_SEL = 'td.evg-cell';

let suppressUntil = 0;
let active = false;
let endCurrent = null; // ends the gesture being watched (a press whose release was never seen must not drop later)

/** True right after a drag ended, so the click the browser sends with it doesn't open a cell. */
export const cellClickSuppressed = () => performance.now() < suppressUntil;
/** True while a cell is being dragged. */
export const cellDragActive = () => active;

function findEvent(id) {
  const f = ops.sheet();
  const l = f && ops.locate(f.events, id);
  return l && l.item.type === 'event' ? l.item : null;
}

function planContext() {
  const p = app.project;
  return {
    fits: (def, col) => defFitsTarget(def, col),
    newId: () => uid('a'),
    name: (a) => describeAction(p, a),
    colName: (c) => targetName(p, c),
    isSystem: (c) => isSystemTarget(c),
  };
}

/** What dropping cell `from` on cell `to` would do. from/to: { eventId, col }. */
export function planDrop(from, to) {
  return planCellDrop({ event: findEvent(from.eventId), col: from.col }, { event: findEvent(to.eventId), col: to.col }, planContext());
}

/** Drop one cell on another: one undo step, and a note in the status bar. Returns the plan. */
export function dropCell(from, to) {
  const plan = planDrop(from, to);
  const p = app.project;
  const note = dropNote(plan, { fromName: targetName(p, from.col), toName: targetName(p, to.col) });
  if (plan.op === 'none') return plan;
  if (plan.op === 'refuse') {
    app.status(note, 'warn');
    return plan;
  }
  ops.commitFrame(plan.op === 'clear' ? 'Clear actions' : `Copy actions to ${targetName(p, to.col)}`, (f) => {
    const l = ops.locate(f.events, to.eventId);
    if (l && l.item.type === 'event') l.item.actions = plan.actions;
  });
  app.status(note, plan.skipped && plan.skipped.length ? 'warn' : 'info');
  return plan;
}

const cellRef = (td) => {
  const tr = td && td.closest('tr[data-id]');
  return tr ? { eventId: tr.dataset.id, col: td.dataset.col } : null;
};

/** Start watching a press on a grid cell (pointerdown). host: the grid's scroller. */
export function startCellDrag(e, td, host) {
  if (e.button !== 0 || e.isPrimary === false) return;
  const from = cellRef(td);
  if (!from || from.col === '#missing') return;
  if (endCurrent) endCurrent(); // a leftover gesture (its release happened outside the window) ends without a drop
  const touch = e.pointerType === 'touch';
  const sx = e.clientX;
  const sy = e.clientY;
  const filled = Number(td.dataset.count) > 0;
  let armed = !touch;
  let holdTimer = 0;
  let ghost = null;
  let label = null;
  let target = null;
  let plan = null;
  let last = { x: sx, y: sy };
  let raf = 0;

  const setTarget = (cell) => {
    if (cell === target) return;
    if (target) target.classList.remove('drop-ok', 'drop-no');
    target = cell;
    plan = null;
    let text = filled ? 'Copy' : 'Clear';
    let no = false;
    if (cell) {
      plan = planDrop(from, cellRef(cell));
      if (plan.op === 'replace' || plan.op === 'clear') {
        cell.classList.add('drop-ok');
        text = plan.op === 'clear' ? 'Clear these actions' : plan.removed ? 'Replace these actions' : 'Copy here';
        if (plan.skipped && plan.skipped.length) text += ` (${plan.skipped.length} skipped)`;
      } else if (plan.op === 'refuse') {
        cell.classList.add('drop-no');
        text = 'Can\'t drop here';
        no = true;
      } else text = filled ? 'Copy' : 'Clear';
    }
    ghost.classList.toggle('no', no);
    label.textContent = text;
    if (cell && plan && plan.op === 'refuse') ghost.title = plan.reason;
  };

  const place = () => {
    if (!ghost) return;
    const gx = last.x + (touch ? -24 : 14);
    const gy = last.y + (touch ? -54 : 14);
    ghost.style.transform = `translate(${Math.round(gx)}px, ${Math.round(gy)}px)`;
    const under = document.elementFromPoint(last.x, last.y);
    const cell = under && under.closest(CELL_SEL);
    setTarget(cell && host.contains(cell) ? cell : null);
  };

  // Scroll the grid while the pointer is near an edge (it may have many columns and rows).
  const tick = () => {
    raf = 0;
    if (!active) return;
    const r = host.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    if (last.y < r.top + 28) dy = -12;
    else if (last.y > r.bottom - 28) dy = 12;
    if (last.x > r.right - 28) dx = 12;
    else if (last.x < r.left + 28) dx = -12;
    if (dx || dy) {
      host.scrollLeft += dx;
      host.scrollTop += dy;
      place();
    }
    raf = requestAnimationFrame(tick);
  };

  const begin = () => {
    active = true;
    td.classList.remove('drag-armed');
    td.classList.add('drag-src');
    host.classList.add('evg-cell-dragging');
    document.body.classList.add('evg-noselect');
    label = h('span', { class: 'evg-ghost-label' }, filled ? 'Copy' : 'Clear');
    ghost = h('div', { class: ['evg-cell-ghost', !filled && 'empty'], 'aria-hidden': 'true' },
      h('span', { class: 'evg-ghost-box' }, filled ? icon('check', 15) : null, filled && Number(td.dataset.count) > 1 ? h('span', { class: 'evg-count' }, td.dataset.count) : null),
      label);
    document.body.appendChild(ghost);
    place();
    raf = requestAnimationFrame(tick);
  };

  const finish = () => {
    clearTimeout(holdTimer);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (target) target.classList.remove('drop-ok', 'drop-no');
    if (ghost) ghost.remove();
    td.classList.remove('drag-src', 'drag-armed');
    host.classList.remove('evg-cell-dragging');
    document.body.classList.remove('evg-noselect');
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('contextmenu', menu, true);
    window.removeEventListener('blur', finish);
    document.removeEventListener('touchmove', blockScroll, { capture: true });
    if (active) suppressUntil = performance.now() + 450;
    active = false;
    if (endCurrent === finish) endCurrent = null;
  };

  function move(ev) {
    if (ev.pointerId !== e.pointerId) return;
    if (ev.pointerType === 'mouse' && ev.buttons === 0) {
      finish(); // the button was let go where this page could not see it
      return;
    }
    const d = Math.hypot(ev.clientX - sx, ev.clientY - sy);
    if (!armed) {
      if (d > TOUCH_SLOP) finish(); // the finger moved straight away: a scroll, not a drag
      return;
    }
    last = { x: ev.clientX, y: ev.clientY };
    if (!active) {
      if (d < (touch ? TOUCH_THRESHOLD : MOUSE_THRESHOLD)) return;
      begin();
    }
    place();
  }

  function up(ev) {
    if (ev.pointerId !== e.pointerId) return;
    const wasActive = active;
    const to = target && plan && (plan.op === 'replace' || plan.op === 'clear' || plan.op === 'refuse') ? cellRef(target) : null;
    finish();
    if (wasActive && ev.type === 'pointerup' && to) dropCell(from, to);
  }

  function key(ev) {
    if (ev.key !== 'Escape' || !active) return;
    ev.preventDefault();
    ev.stopPropagation();
    finish();
    app.status('Drag cancelled.');
  }

  // A hold without moving opens the cell's menu (touch.js): then this is not a drag. While dragging, no menus.
  function menu(ev) {
    if (active) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    finish();
  }

  // Once a finger has held still long enough, moving it drags the cell instead of scrolling the grid.
  function blockScroll(ev) {
    if (armed && ev.cancelable) ev.preventDefault();
  }

  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  window.addEventListener('keydown', key, true);
  window.addEventListener('contextmenu', menu, true);
  window.addEventListener('blur', finish);
  endCurrent = finish;
  if (touch) {
    document.addEventListener('touchmove', blockScroll, { capture: true, passive: false });
    holdTimer = setTimeout(() => {
      armed = true;
      td.classList.add('drag-armed');
      try {
        if (navigator.vibrate) navigator.vibrate(6);
      } catch {
        // vibration is optional
      }
    }, TOUCH_HOLD_MS);
  }
}
