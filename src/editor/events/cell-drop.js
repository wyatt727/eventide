// Drag and drop for event grid cells: the pure part (no DOM, no app state). Dropping a checked cell on another cell
// replaces that cell's actions with a copy of the dragged ones (moved to the target column when it is a different
// object, skipping actions that object can't take); dropping an empty cell on a checked cell clears it.
// The grid view (views/event-grid.js) does the dragging and commits the plan as one undo step. Node tests cover this.
import { registry as defaultRegistry } from '../../runtime/index.js';

const MISSING = '#missing';

/**
 * Work out what dropping one cell on another does.
 *   from, to: { event, col }  event = the row's event ({ id, actions }), col = the column id (object, system or Self)
 *   ctx: {
 *     fits(def, col)   can an action like this go in that column (the editor passes defFitsTarget)
 *     newId()          a fresh action id
 *     name(action)     how an action reads, for notes (optional)
 *     colName(col)     a column's name, for notes (optional)
 *     isSystem(col)    is this a system column (Storyboard, Sound...) (optional)
 *     registry         the action registry (optional)
 *   }
 * Returns one of:
 *   { op: 'none', reason }        nothing to do (the same cell, or two empty cells)
 *   { op: 'refuse', reason }      can't drop there (nothing fits, or a column that can't be used)
 *   { op: 'clear', actions, removed }                    the target event's new action list
 *   { op: 'replace', actions, copied, removed, skipped }  skipped: [{ action, reason }]
 */
export function planCellDrop(from, to, ctx = {}) {
  const reg = ctx.registry || defaultRegistry;
  const colName = (c) => (ctx.colName ? ctx.colName(c) : c);
  if (!from || !to || !from.event || !to.event) return { op: 'none', reason: 'Nothing to drop.' };
  if (from.event.id === to.event.id && from.col === to.col) return { op: 'none', reason: 'Dropped on itself.' };
  if (from.col === MISSING || to.col === MISSING) {
    return { op: 'refuse', reason: 'Actions of missing objects can\'t be dragged. Use the cell\'s menu instead.' };
  }
  const source = (from.event.actions || []).filter((a) => a.objectId === from.col);
  const target = to.event.actions || [];
  const removed = target.filter((a) => a.objectId === to.col);

  if (!source.length) {
    if (!removed.length) return { op: 'none', reason: 'Both cells are empty.' };
    return { op: 'clear', actions: target.filter((a) => a.objectId !== to.col), removed: removed.length };
  }

  const copies = [];
  const skipped = [];
  for (const a of source) {
    if (from.col !== to.col) {
      const def = reg.actions.get(a.code);
      const ok = !!def && (ctx.fits ? !!ctx.fits(def, to.col) : true);
      if (!ok) {
        skipped.push({ action: a, reason: whyNot(def, a, from.col, to.col, ctx, reg) });
        continue;
      }
    }
    const copy = JSON.parse(JSON.stringify(a));
    copy.id = ctx.newId ? ctx.newId() : `${a.id}-copy`;
    copy.objectId = to.col;
    copies.push(copy);
  }
  if (!copies.length) {
    const first = skipped.slice(0, 2).map((s) => s.reason).join('; ');
    const more = skipped.length > 2 ? `; and ${skipped.length - 2} more` : '';
    return {
      op: 'refuse',
      reason: source.length === 1
        ? `Can't copy that to ${colName(to.col)}: ${first}.`
        : `None of these ${source.length} actions work on ${colName(to.col)}: ${first}${more}.`,
      skipped,
    };
  }

  // The copies go where the target's own actions were (actions run in list order), or at the end.
  const at = target.findIndex((a) => a.objectId === to.col);
  const kept = target.filter((a) => a.objectId !== to.col);
  const insertAt = at < 0 ? kept.length : target.slice(0, at).filter((a) => a.objectId !== to.col).length;
  const actions = [...kept.slice(0, insertAt), ...copies, ...kept.slice(insertAt)];
  return { op: 'replace', actions, copied: copies.length, removed: removed.length, skipped };
}

function whyNot(def, action, fromCol, toCol, ctx, reg) {
  const what = `"${ctx.name ? ctx.name(action) : (def && def.name) || action.code}"`;
  const colName = (c) => (ctx.colName ? ctx.colName(c) : c);
  if (!def) return `${what} is not a known action`;
  if (def.movement) {
    const m = reg.movements.get(def.movement);
    return `${what} needs the ${m ? m.name : def.movement} movement`;
  }
  if (ctx.isSystem && ctx.isSystem(fromCol)) return `${what} only works in the ${colName(fromCol)} column`;
  if (ctx.isSystem && ctx.isSystem(toCol)) return `${what} does not belong in the ${colName(toCol)} column`;
  return `${what} does not work on ${colName(toCol)}`;
}

/** The status bar line after a drop (or a refused one). */
export function dropNote(plan, { fromName = '', toName = '' } = {}) {
  if (!plan) return '';
  if (plan.op === 'none' || plan.op === 'refuse') return plan.reason;
  if (plan.op === 'clear') return `Cleared ${plan.removed} action${plan.removed === 1 ? '' : 's'} from ${toName || 'the cell'}.`;
  const n = plan.copied;
  let s = `Copied ${n} action${n === 1 ? '' : 's'}${fromName && toName && fromName !== toName ? ` from ${fromName} to ${toName}` : ''}`;
  if (plan.removed) s += ` (replacing ${plan.removed})`;
  s += '.';
  if (plan.skipped && plan.skipped.length) {
    const list = plan.skipped.slice(0, 2).map((x) => x.reason).join('; ');
    s += ` Skipped ${plan.skipped.length}: ${list}${plan.skipped.length > 2 ? `; and ${plan.skipped.length - 2} more` : ''}.`;
  }
  return s;
}
