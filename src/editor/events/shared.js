// Pieces shared by the event grid and the event list: commands, toolbar, context menus, row selection,
// row dragging and the view command handler (copy/cut/paste/delete/duplicate/select all/rename).
import { app } from '../app.js';
import { h, clear, dragPointer } from '../dom.js';
import { icon } from '../icons.js';
import { chooseDialog } from '../ui/dialogs.js';
import { showMenu } from '../ui/menu.js';
import { registry } from '../../runtime/index.js';
import { walkEvents } from '../../runtime/util.js';
import { describeAction, describeCondition, targetKind } from './describe.js';
import { otherEventObjects, targetIcon, frameColumns } from './columns.js';
import { objectGroupList, groupLabel } from '../object-groups.js';
import { defFitsTarget } from './pickers.js';
import * as ops from './ops.js';
import { sheetOwner, setSheet } from './sheet.js';
import { hasObjectEvents, objectEventCount } from '../../runtime/index.js';
import { agentToolbarButton } from '../agent/ui.js';
import { explainToolbarButton, explainMenuItem } from '../agent/explain.js';

const EVENT_VIEWS = new Set(['events', 'eventlist']);
const inEventView = () => !!app.project && EVENT_VIEWS.has(app.view);

// ---------------------------------------------------------------- commands
app.registerCommand({ id: 'events.newEvent', label: 'New event', icon: 'plus', keys: 'Insert', enabled: inEventView, run: () => ops.flowNewEvent() });
app.registerCommand({ id: 'events.newGroup', label: 'New group', icon: 'group', enabled: inEventView, run: () => newGroupFromSelection() });
app.registerCommand({ id: 'events.newComment', label: 'New comment', icon: 'comment', enabled: inEventView, run: () => ops.flowNewComment() });

function newGroupFromSelection() {
  const ids = ops.selectedItems().map((i) => i.id);
  return ops.flowNewGroup({ wrapIds: ids.length ? ids : null });
}

// ---------------------------------------------------------------- toolbar
/**
 * The toolbar both event views share. Returns { el, update() } (update refreshes the frame selector).
 * kind: 'events' | 'eventlist'
 */
export function eventToolbar(kind) {
  // One list for every event sheet: the frames, then the objects that have their own events.
  const frameSel = h('select', {
    class: 'input ev-frame-select', title: 'Which events you are editing: a frame\'s, or one object\'s own events', 'aria-label': 'Events of',
    onchange: () => {
      const v = frameSel.value;
      if (v === 'pick') {
        update();
        pickObjectSheet();
      } else if (v.startsWith('o:')) setSheet(v.slice(2));
      else {
        setSheet(null);
        app.setFrame(Number(v.slice(2)));
      }
    },
  });
  const note = h('span', { class: 'ev-sheet-note', hidden: true });
  const back = h('button', {
    class: 'btn small ev-sheet-back', hidden: true, dataset: { action: 'back-to-frame' }, title: 'Go back to the frame\'s events',
    onclick: () => setSheet(null),
  }, icon('left', 14), 'Frame events');
  const update = () => {
    clear(frameSel);
    const owner = sheetOwner();
    const p = app.project;
    (p ? p.frames : []).forEach((f, i) => frameSel.appendChild(h('option', { value: `f:${i}` }, `${i + 1}. ${f.name}`)));
    const objs = p ? Object.values(p.objects).filter((d) => hasObjectEvents(d) || (owner && d.id === owner.id)) : [];
    if (objs.length) {
      frameSel.appendChild(h('optgroup', { label: 'Object events' }, objs.map((d) => {
        const n = objectEventCount(d);
        return h('option', { value: `o:${d.id}` }, `${d.name} (${n} event${n === 1 ? '' : 's'})`);
      })));
    }
    if (p && Object.keys(p.objects).length) frameSel.appendChild(h('option', { value: 'pick' }, 'Edit an object\'s events...'));
    frameSel.value = owner ? `o:${owner.id}` : `f:${app.frameIndex}`;
    note.hidden = !owner;
    back.hidden = !owner;
    note.textContent = owner ? `Runs once for each ${owner.name}. Self = that copy.` : '';
    el.classList.toggle('ev-object-sheet', !!owner);
  };
  const tbtn = (label, ic, title, run, data) => h('button', { class: 'btn small', title, dataset: { action: data }, onclick: run }, icon(ic, 14), label);
  const switchBtn = (id, label, ic) => h('button', {
    class: ['btn small', kind === id && 'on'], 'aria-pressed': kind === id ? 'true' : 'false', dataset: { action: `view-${id}` },
    onclick: () => kind !== id && app.setView(id),
  }, icon(ic, 14), label);
  const el = h('div', { class: 'view-toolbar ev-toolbar' },
    tbtn('New event', 'plus', 'Add an event (Insert)', () => app.run('events.newEvent'), 'new-event'),
    tbtn('Group', 'group', 'New group (wraps the selected rows)', () => app.run('events.newGroup'), 'new-group'),
    tbtn('Comment', 'comment', 'New comment', () => app.run('events.newComment'), 'new-comment'),
    tbtn('Templates', 'template', 'Save rows as a template, or insert one you saved', (e) => showMenu(templateMenu(), { anchor: e.currentTarget }), 'templates'),
    agentToolbarButton(),
    explainToolbarButton(),
    h('span', { class: 'sep' }),
    h('span', { class: 'label' }, 'Events of'), frameSel, back, note,
    h('span', { class: 'sep' }),
    h('button', { class: 'icon-btn', title: 'Expand all groups', 'aria-label': 'Expand all groups', onclick: () => setAllCollapsed(false) }, icon('chevronDown', 15)),
    h('button', { class: 'icon-btn', title: 'Collapse all groups', 'aria-label': 'Collapse all groups', onclick: () => setAllCollapsed(true) }, icon('chevronRight', 15)),
    kind === 'events' ? tbtn('Object column', 'plus', 'Show another object as a column', addColumnFlow, 'add-column') : null,
    h('span', { class: 'spacer', style: { flex: '1' } }),
    h('span', { class: 'ev-switch', role: 'group', 'aria-label': 'Event view' }, switchBtn('events', 'Grid', 'grid'), switchBtn('eventlist', 'List view', 'list')));
  update();
  return { el, update };
}

/** Choose an object and open its own events. */
export async function pickObjectSheet() {
  const p = app.project;
  if (!p) return;
  const items = Object.values(p.objects)
    .filter((d) => !app.objectType(d) || app.objectType(d).inEvents !== false)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => {
      const n = objectEventCount(d);
      return { id: d.id, label: d.name, hint: n ? `${n} event${n === 1 ? '' : 's'}` : 'No object events yet', icon: targetIcon(d.id, 16), group: n ? 'Have object events' : 'Other objects' };
    })
    .sort((a, b) => (a.group === b.group ? 0 : a.group === 'Have object events' ? -1 : 1));
  const id = await chooseDialog('Edit an object\'s own events', items, { width: 420, placeholder: 'Type to filter objects', emptyText: 'No objects match.' });
  if (id) app.call('editObjectEvents', id);
}

/** The toolbar's Templates menu. */
export function templateMenu() {
  const has = ops.selection.ids.size > 0;
  return [
    { header: 'Event templates' },
    { label: 'Insert template...', icon: 'template', run: () => app.call('insertTemplate', { afterId: ops.selection.anchor }) },
    { label: has ? 'Save selected rows as template...' : 'Save as template (select rows first)', icon: 'save', disabled: !has, run: () => app.call('saveTemplate', ops.selectedItems().map((i) => i.id)) },
    '-',
    { label: 'Template library...', icon: 'folder', run: () => app.call('templateLibrary') },
  ];
}

function setAllCollapsed(collapsed) {
  const f = ops.sheet();
  if (!f) return;
  let any = false;
  walkEvents(f.events, (it) => {
    if (it.type === 'group' && !!it.collapsed !== collapsed) any = true;
  });
  if (!any) return;
  ops.commitFrame(collapsed ? 'Collapse groups' : 'Expand groups', (fr) => walkEvents(fr.events, (it) => {
    if (it.type === 'group') it.collapsed = collapsed;
  }));
}

export async function addColumnFlow() {
  const p = app.project;
  const others = otherEventObjects(p, ops.sheet());
  const shown = new Set(frameColumns(p, ops.sheet()).map((c) => c.id));
  const groups = objectGroupList(p).filter((g) => !shown.has(g.id));
  if (!others.length && !groups.length) {
    app.status('Every object and object group already has a column here.');
    return;
  }
  const items = others.map((d) => ({
    id: d.id, label: d.name, hint: app.objectType(d) ? app.objectType(d).name : d.type, icon: targetIcon(d.id, 16), group: 'Objects',
  }));
  for (const g of groups) items.push({ id: g.id, label: groupLabel(g), hint: 'Object group', icon: targetIcon(g.id, 16), group: 'Object groups' });
  const id = await chooseDialog('Show an object column', items, { width: 420, placeholder: 'Type to filter objects' });
  if (id) ops.addObjectColumn(id);
}

// ---------------------------------------------------------------- selection by row number
/** Click on a row number: plain = only this, Shift = range, Ctrl/Cmd = toggle. visibleIds in display order. */
export function clickSelect(id, e, visibleIds) {
  const sel = ops.selection;
  if (e.shiftKey && sel.anchor && visibleIds.includes(sel.anchor)) {
    const a = visibleIds.indexOf(sel.anchor);
    const b = visibleIds.indexOf(id);
    const range = visibleIds.slice(Math.min(a, b), Math.max(a, b) + 1);
    ops.setSelection(e.ctrlKey || e.metaKey ? [...new Set([...sel.ids, ...range])] : range, sel.anchor);
  } else if (e.ctrlKey || e.metaKey) {
    const next = new Set(sel.ids);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    ops.setSelection([...next], id);
  } else ops.setSelection([id], id);
}

/** Make sure a right-clicked row is part of the selection (keeps a multi-selection that already holds it). */
export function ensureSelected(id) {
  if (!ops.selection.ids.has(id)) ops.setSelection([id], id);
}

// ---------------------------------------------------------------- dragging rows by their number
/**
 * Start dragging rows. host: the scrolling element; rowSel: selector for row elements with data-id.
 * Drops before/after a row, or into a group header's middle.
 */
export function startRowDrag(e, id, host, rowSel) {
  if (e.button !== 0) return;
  const ids = ops.selection.ids.has(id) ? [...ops.selection.ids] : [id];
  let marker = null;
  let drop = null;
  const clearMarker = () => {
    if (marker) marker.classList.remove('drop-before', 'drop-after', 'drop-into');
    marker = null;
  };
  const autoScroll = (ev) => {
    const r = host.getBoundingClientRect();
    if (ev.clientY < r.top + 30) host.scrollTop -= 14;
    else if (ev.clientY > r.bottom - 30) host.scrollTop += 14;
  };
  const dragIds = new Set(ids);
  e.preventDefault();
  host.classList.add('ev-dragging-armed');
  dragPointer(e, {
    threshold: 4,
    onMove: (dx, dy, ev) => {
      host.classList.add('ev-dragging');
      autoScroll(ev);
      clearMarker();
      drop = null;
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const row = under && under.closest(rowSel);
      if (!row || !host.contains(row) || dragIds.has(row.dataset.id)) return;
      const r = row.getBoundingClientRect();
      const t = (ev.clientY - r.top) / Math.max(1, r.height);
      let pos = t < 0.5 ? 'before' : 'after';
      if (row.dataset.type === 'group' && t > 0.3 && t < 0.7) pos = 'into';
      if (row.dataset.type === 'newrow') pos = 'end';
      marker = row;
      row.classList.add(pos === 'into' ? 'drop-into' : pos === 'end' ? 'drop-before' : `drop-${pos}`);
      drop = { targetId: row.dataset.id, pos };
    },
    onUp: (ev, moved) => {
      host.classList.remove('ev-dragging', 'ev-dragging-armed');
      clearMarker();
      if (!moved) {
        clickSelect(id, ev, visibleRowIds(host, rowSel));
        return;
      }
      if (!drop) return;
      if (!ops.selection.ids.has(id)) ops.setSelection([id], id);
      if (drop.pos === 'end') {
        const f = ops.sheet();
        const last = f.events[f.events.length - 1];
        if (last && !dragIds.has(last.id)) ops.moveItems(ids, last.id, 'after');
      } else ops.moveItems(ids, drop.targetId, drop.pos);
    },
  });
}

export function visibleRowIds(host, rowSel) {
  return [...host.querySelectorAll(rowSel)].map((r) => r.dataset.id).filter((x) => x && !x.startsWith('#'));
}

// ---------------------------------------------------------------- context menus
const pasteLabel = () => {
  const c = app.clipboard;
  return c && c.kind === 'events' ? `Paste ${c.data.length} item${c.data.length === 1 ? '' : 's'} after` : 'Paste after';
};

export function eventMenu(ev) {
  ensureSelected(ev.id);
  const ids = [...ops.selection.ids];
  const many = ids.length > 1;
  const allOff = ops.selectedItems().filter((i) => i.type === 'event').every((i) => i.enabled === false);
  return [
    { header: many ? `${ids.length} rows selected` : 'Event' },
    { label: 'Insert event above', icon: 'up', run: () => ops.flowNewEvent({ beforeId: ev.id }) },
    { label: 'Insert event below', icon: 'down', run: () => ops.flowNewEvent({ afterId: ev.id }) },
    { label: 'Add condition...', icon: 'plus', run: () => ops.flowAddCondition(ev.id) },
    { label: 'Add action...', icon: 'plus', run: () => ops.flowAddAction(ev.id) },
    { label: 'Paste condition', disabled: !(app.clipboard && app.clipboard.kind === 'condition'), run: () => ops.pasteCondition(ev.id) },
    { label: 'Paste action', disabled: !(app.clipboard && app.clipboard.kind === 'action'), run: () => ops.pasteAction(ev.id) },
    '-',
    { label: 'Add comment above', icon: 'comment', run: () => ops.flowNewComment({ beforeId: ev.id }) },
    { label: many ? 'Group the selected rows...' : 'Put in a new group...', icon: 'group', run: () => ops.flowNewGroup({ wrapIds: ids }) },
    { label: allOff ? 'Enable' : 'Disable', icon: allOff ? 'eye' : 'eyeOff', shortcut: '', run: () => ops.setEnabled(ids, allOff) },
    { label: many ? 'Save rows as template...' : 'Save as template...', icon: 'template', run: () => app.call('saveTemplate', ops.selectedItems().map((i) => i.id)) },
    { label: 'Insert template below...', icon: 'template', run: () => app.call('insertTemplate', { afterId: ev.id }) },
    explainMenuItem(),
    '-',
    { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', run: () => ops.copyItems(null) },
    { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', run: () => ops.copyItems(null, { cut: true }) },
    { label: pasteLabel(), icon: 'paste', shortcut: 'Ctrl+V', disabled: !ops.canPaste(), run: () => ops.pasteItems({ afterId: ev.id }) },
    { label: 'Duplicate', icon: 'copy', shortcut: 'Ctrl+D', run: () => ops.duplicateItems() },
    '-',
    { label: many ? `Delete ${ids.length} rows` : 'Delete event', icon: 'trash', shortcut: 'Del', danger: true, run: () => ops.deleteItems(ops.selectedItems().map((i) => i.id)) },
  ];
}

export function conditionMenu(ev, cond) {
  const i = ev.conditions.indexOf(cond);
  return [
    { header: describeCondition(app.project, cond) },
    { label: 'Edit...', icon: 'pencil', run: () => ops.flowEditCondition(ev.id, cond.id) },
    registry.conditions.get(cond.code) && registry.conditions.get(cond.code).noNegate ? null : { label: 'Negate (NOT)', checked: !!cond.negate, run: () => ops.updateCondition(ev.id, cond.id, { negate: !cond.negate }, cond.negate ? 'Remove NOT' : 'Negate condition') },
    { label: cond.disabled ? 'Enable' : 'Disable', icon: cond.disabled ? 'eye' : 'eyeOff', run: () => ops.updateCondition(ev.id, cond.id, { disabled: !cond.disabled }, cond.disabled ? 'Enable condition' : 'Disable condition') },
    '-',
    { label: 'Insert condition...', icon: 'plus', run: () => ops.flowInsertCondition(ev.id, cond.id) },
    { label: 'Move up', icon: 'up', disabled: i <= 0, run: () => ops.moveCondition(ev.id, cond.id, -1) },
    { label: 'Move down', icon: 'down', disabled: i >= ev.conditions.length - 1, run: () => ops.moveCondition(ev.id, cond.id, 1) },
    '-',
    { label: 'Copy', icon: 'copy', run: () => ops.copyCondition(cond) },
    { label: 'Paste condition', icon: 'paste', disabled: !(app.clipboard && app.clipboard.kind === 'condition'), run: () => ops.pasteCondition(ev.id) },
    { label: 'Delete', icon: 'trash', danger: true, run: () => ops.removeCondition(ev.id, cond.id) },
  ];
}

/** Menu items for one action (used as a submenu in a grid cell popup and as the list's context menu). */
export function actionItems(ev, act) {
  const i = ev.actions.indexOf(act);
  const def = registry.actions.get(act.code);
  return [
    { label: 'Edit...', icon: 'pencil', disabled: !def || !(def.params || []).length, run: () => ops.flowEditAction(ev.id, act.id) },
    { label: act.disabled ? 'Enable' : 'Disable', icon: act.disabled ? 'eye' : 'eyeOff', run: () => ops.updateAction(ev.id, act.id, { disabled: !act.disabled }, act.disabled ? 'Enable action' : 'Disable action') },
    { label: 'Move up', icon: 'up', disabled: i <= 0, run: () => ops.moveAction(ev.id, act.id, -1) },
    { label: 'Move down', icon: 'down', disabled: i >= ev.actions.length - 1, run: () => ops.moveAction(ev.id, act.id, 1) },
    { label: 'Copy', icon: 'copy', run: () => ops.copyAction(act) },
    { label: 'Delete', icon: 'trash', danger: true, run: () => ops.removeAction(ev.id, act.id) },
  ];
}

/** Can this column hold actions at all? */
export function columnTakesActions(objectId) {
  const kind = targetKind(app.project, objectId);
  if (!kind) return false;
  return registry.actionsFor(kind).some((d) => defFitsTarget(d, objectId));
}

/** The popup for a grid cell: each action (with its own submenu), then add / paste / delete all. */
export function cellMenu(ev, objectId) {
  const acts = ev.actions.filter((a) => a.objectId === objectId);
  const canAdd = objectId !== '#missing' && columnTakesActions(objectId);
  const items = [];
  if (acts.length) items.push({ header: `${acts.length} action${acts.length === 1 ? '' : 's'}, in run order` });
  for (const a of acts) {
    items.push({
      label: describeAction(app.project, a),
      icon: a.disabled ? 'eyeOff' : targetIcon(a.objectId, 14),
      submenu: () => actionItems(ev, a),
    });
  }
  if (acts.length) items.push('-');
  items.push({ label: 'Add an action...', icon: 'plus', disabled: !canAdd, run: () => ops.flowAddAction(ev.id, objectId) });
  if (app.clipboard && app.clipboard.kind === 'action' && canAdd) items.push({ label: 'Paste action', icon: 'paste', run: () => ops.pasteAction(ev.id, objectId) });
  if (acts.length > 1) items.push({ label: 'Delete all of these', icon: 'trash', danger: true, run: () => (objectId === '#missing' ? removeMissing(ev) : ops.removeActionsFor(ev.id, objectId)) });
  return items;
}

function removeMissing(ev) {
  const p = app.project;
  ops.commitFrame('Delete actions', (f) => {
    const l = ops.locate(f.events, ev.id);
    if (l) l.item.actions = l.item.actions.filter((a) => isKnownTarget(p, a.objectId));
  });
}

export function isKnownTarget(p, objectId) {
  return !!(targetKind(p, objectId));
}

export function groupMenu(g) {
  ensureSelected(g.id);
  return [
    { header: `Event group: ${g.name}` },
    { label: 'Rename...', icon: 'pencil', shortcut: 'F2', run: () => ops.flowRenameGroup(g.id) },
    { label: 'Active when the frame starts', checked: g.active !== false, run: () => ops.updateItem(g.id, { active: g.active === false }, g.active === false ? 'Activate group' : 'Deactivate group') },
    { label: g.collapsed ? 'Expand' : 'Collapse', icon: g.collapsed ? 'chevronDown' : 'chevronRight', run: () => ops.updateItem(g.id, { collapsed: !g.collapsed }, g.collapsed ? 'Expand group' : 'Collapse group') },
    '-',
    { label: 'New event in this group', icon: 'plus', run: () => ops.flowNewEvent({ intoGroupId: g.id }) },
    { label: 'Insert event above', icon: 'up', run: () => ops.flowNewEvent({ beforeId: g.id }) },
    { label: 'Add comment above', icon: 'comment', run: () => ops.flowNewComment({ beforeId: g.id }) },
    { label: 'Ungroup', run: () => ops.ungroup(g.id) },
    { label: 'Save as template...', icon: 'template', run: () => app.call('saveTemplate', ops.selectedItems().map((i) => i.id)) },
    { label: 'Insert template below...', icon: 'template', run: () => app.call('insertTemplate', { afterId: g.id }) },
    explainMenuItem(),
    '-',
    { label: 'Copy', icon: 'copy', run: () => ops.copyItems(null) },
    { label: 'Cut', icon: 'cut', run: () => ops.copyItems(null, { cut: true }) },
    { label: 'Paste into the group', icon: 'paste', disabled: !ops.canPaste(), run: () => ops.pasteItems({ intoGroupId: g.id }) },
    { label: pasteLabel(), icon: 'paste', disabled: !ops.canPaste(), run: () => ops.pasteItems({ afterId: g.id }) },
    { label: 'Delete group and its events', icon: 'trash', danger: true, run: () => ops.deleteItems(ops.selectedItems().map((i) => i.id), 'Delete group') },
  ];
}

export function commentMenu(c) {
  ensureSelected(c.id);
  return [
    { header: 'Comment' },
    { label: 'Edit...', icon: 'pencil', run: () => ops.flowEditComment(c.id) },
    { label: 'Insert event below', icon: 'down', run: () => ops.flowNewEvent({ afterId: c.id }) },
    { label: 'Add comment above', icon: 'comment', run: () => ops.flowNewComment({ beforeId: c.id }) },
    { label: ops.selection.ids.size > 1 ? 'Save rows as template...' : 'Save as template...', icon: 'template', run: () => app.call('saveTemplate', ops.selectedItems().map((i) => i.id)) },
    { label: 'Insert template below...', icon: 'template', run: () => app.call('insertTemplate', { afterId: c.id }) },
    explainMenuItem(),
    '-',
    { label: 'Copy', icon: 'copy', run: () => ops.copyItems(null) },
    { label: 'Cut', icon: 'cut', run: () => ops.copyItems(null, { cut: true }) },
    { label: pasteLabel(), icon: 'paste', disabled: !ops.canPaste(), run: () => ops.pasteItems({ afterId: c.id }) },
    { label: 'Delete', icon: 'trash', danger: true, run: () => ops.deleteItems(ops.selectedItems().map((i) => i.id), 'Delete comment') },
  ];
}

/** Right-click menu for any row item. */
export function itemMenu(item) {
  if (item.type === 'group') return groupMenu(item);
  if (item.type === 'comment') return commentMenu(item);
  return eventMenu(item);
}

// ---------------------------------------------------------------- view commands
/** Handle the app's edit commands for both event views. Returns false for anything else. */
export function eventViewCommand(id, visibleIds) {
  const f = ops.sheet();
  if (!f) return false;
  switch (id) {
    case 'copy':
      if (!ops.selection.ids.size) return false;
      ops.copyItems(null);
      return true;
    case 'cut':
      if (!ops.selection.ids.size) return false;
      ops.copyItems(null, { cut: true });
      return true;
    case 'paste': {
      if (!ops.canPaste()) {
        if (app.clipboard && (app.clipboard.kind === 'condition' || app.clipboard.kind === 'action')) {
          const anchor = ops.selection.anchor && ops.locate(f.events, ops.selection.anchor);
          if (anchor && anchor.item.type === 'event') {
            if (app.clipboard.kind === 'condition') ops.pasteCondition(anchor.item.id);
            else ops.pasteAction(anchor.item.id);
            return true;
          }
          app.status('Select an event first, then paste.');
          return true;
        }
        return false;
      }
      const anchor = ops.selection.anchor && ops.locate(f.events, ops.selection.anchor) ? ops.selection.anchor : null;
      const last = [...ops.selectedItems()].pop();
      ops.pasteItems({ afterId: (last && last.id) || anchor });
      return true;
    }
    case 'delete': {
      const items = ops.selectedItems();
      if (!items.length) return false;
      ops.deleteItems(items.map((i) => i.id), items.length === 1 ? `Delete ${items[0].type}` : 'Delete rows');
      return true;
    }
    case 'duplicate':
      if (!ops.selection.ids.size) return false;
      ops.duplicateItems();
      return true;
    case 'selectAll':
      ops.setSelection(visibleIds(), null);
      return true;
    case 'rename': {
      const items = ops.selectedItems();
      if (items.length !== 1) return false;
      if (items[0].type === 'group') ops.flowRenameGroup(items[0].id);
      else if (items[0].type === 'comment') ops.flowEditComment(items[0].id);
      else return false;
      return true;
    }
    default:
      return false;
  }
}

/** Short plain-text summary of an event, for tests and tooltips. */
export function eventSummary(ev) {
  return {
    conditions: ev.conditions.map((c) => describeCondition(app.project, c)),
    actions: ev.actions.map((a) => describeAction(app.project, a, { withTarget: true })),
  };
}
