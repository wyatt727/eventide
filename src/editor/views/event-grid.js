// Event grid: events as numbered rows (conditions on the left), one column per object or system target;
// a check mark in a cell means the event has actions for that column.
import '../styles/events.css';
import { app } from '../app.js';
import { h, clear, rafThrottle } from '../dom.js';
import { icon } from '../icons.js';
import { showMenu } from '../ui/menu.js';
import { frameColumns, targetIcon, clearIconCache } from '../events/columns.js';
import { describeCondition, describeAction } from '../events/describe.js';
import * as ops from '../events/ops.js';
import { agentBoxEl } from '../agent/ui.js';
import { startCellDrag, cellClickSuppressed, cellDragActive } from '../events/cell-drag.js';
import {
  eventToolbar, clickSelect, startRowDrag, visibleRowIds, eventMenu, conditionMenu, cellMenu, itemMenu,
  eventViewCommand, columnTakesActions, eventSummary, addColumnFlow,
} from '../events/shared.js';

const ROW_SEL = 'tr.evg-row[data-id]';
const MISSING = '#missing';

app.registerView({
  id: 'events',
  title: 'Events',
  icon: 'events',
  order: 30,
  command: 'viewEvents',
  mount(container) {
    const offs = [];
    const toolbar = eventToolbar('events');
    const scroller = h('div', { class: 'evg-scroll', tabIndex: -1 });
    container.classList.add('ev-view');
    container.append(toolbar.el, agentBoxEl(), scroller);

    let cols = [];
    let lastFrameId = null;

    const render = () => {
      const p = app.project;
      const f = ops.sheet();
      const keep = { top: scroller.scrollTop, left: scroller.scrollLeft };
      if (!f || f.id !== lastFrameId) {
        keep.top = 0;
        keep.left = 0;
      }
      lastFrameId = f ? f.id : null;
      clear(scroller);
      if (!p || !f) {
        scroller.appendChild(h('div', { class: 'empty-note' }, 'Open or create a project to edit its events.'));
        container.dataset.ready = '1';
        return;
      }
      ops.pruneSelection();
      cols = frameColumns(p, f);
      const colIds = new Set(cols.map((c) => c.id));
      const colOf = (a) => (colIds.has(a.objectId) ? a.objectId : MISSING);
      let anyMissing = false;
      for (const r of ops.flatten(f.events)) {
        if (r.item.type === 'event' && r.item.actions.some((a) => colOf(a) === MISSING)) anyMissing = true;
      }
      if (anyMissing) cols.push({ id: MISSING, name: 'Missing or hidden objects', kind: 'missing', hint: 'Actions whose object was deleted or cannot be used in events' });
      const takes = new Map(cols.map((c) => [c.id, c.kind !== 'missing' && columnTakesActions(c.id)]));
      const span = cols.length + 2;

      // ---- header
      const headRow = h('tr', null,
        h('th', { class: 'evg-corner', scope: 'col' },
          h('div', { class: 'evg-corner-in' }, h('strong', null, f.name), h('span', { class: 'hint' }, f.isObjectSheet ? `Run once for each ${f.ownerName}` : 'Conditions | actions per object'))));
      for (const c of cols) {
        const th = h('th', {
          class: ['evg-colhead', c.kind === 'system' && 'sys', c.kind === 'self' && 'self', c.kind === 'missing' && 'missing'],
          scope: 'col',
          title: `${c.name}${c.hint ? `\n${c.hint}` : ''}`,
          dataset: { col: c.id, name: c.name },
          'aria-label': c.name,
        }, c.kind === 'missing' ? h('span', { class: 'ev-ticon missing' }, icon('x', 24)) : targetIcon(c.id, 24));
        th.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          showMenu(headerMenu(c), { x: e.clientX, y: e.clientY });
        });
        headRow.appendChild(th);
      }
      headRow.appendChild(h('th', { class: 'evg-colhead evg-addcol', scope: 'col' },
        h('button', { class: 'icon-btn', title: 'Show another object as a column', 'aria-label': 'Add object column', onclick: addColumnFlow }, icon('plus', 16))));

      // ---- body
      const body = h('tbody');
      const rows = ops.flatten(f.events).filter((r) => !r.hidden);
      for (const r of rows) {
        const it = r.item;
        if (it.type === 'event') body.appendChild(eventRow(it, r, colOf, takes));
        else if (it.type === 'group') body.appendChild(groupRow(it, r, span));
        else if (it.type === 'comment') body.appendChild(commentRow(it, r, span));
      }
      if (!f.events.length) {
        const text = f.isObjectSheet
          ? `No object events yet. Events here run once for every ${f.ownerName}, each copy on its own: use the Self column to mean "this ${f.ownerName}". Start with New event.`
          : 'No events yet. An event is "when these conditions are true, do these actions". Start with New event.';
        body.appendChild(h('tr', { class: 'evg-emptyrow' }, h('td', { colspan: span },
          h('div', { class: 'evg-sticky empty-note' }, text))));
      }
      body.appendChild(h('tr', { class: 'evg-row evg-new', dataset: { id: '#new', type: 'newrow' } },
        h('td', { class: 'evg-condcell' },
          h('button', { class: 'evg-newbtn', type: 'button', onclick: () => ops.flowNewEvent({ atEnd: true }) }, icon('plus', 14), 'New event')),
        h('td', { colspan: span - 1, class: 'evg-newfill' })));

      const table = h('table', { class: 'evg-table', role: 'grid', 'aria-label': `Events of ${f.name}` }, h('thead', null, headRow), body);
      body.addEventListener('mouseover', (e) => {
        const td = e.target.closest && e.target.closest('td.evg-cell');
        const id = td ? td.dataset.col : null;
        for (const th of headRow.querySelectorAll('.evg-colhead')) th.classList.toggle('hot', !!id && th.dataset.col === id);
      });
      body.addEventListener('mouseleave', () => headRow.querySelectorAll('.evg-colhead.hot').forEach((th) => th.classList.remove('hot')));
      scroller.appendChild(table);
      scroller.scrollTop = keep.top;
      scroller.scrollLeft = keep.left;
      paintSelection();
      container.dataset.ready = '1';
    };

    // ---- rows
    const numCell = (it, label, title) => h('span', {
      class: 'evg-num', title, role: 'button', tabIndex: -1,
      onpointerdown: (e) => startRowDrag(e, it.id, scroller, ROW_SEL),
    }, label);

    const eventRow = (ev, r, colOf, takes) => {
      const conds = h('div', { class: 'evg-conds' });
      ev.conditions.forEach((c) => {
        const line = h('div', {
          class: ['evg-cline', c.negate && 'neg', c.disabled && 'off'],
          dataset: { cond: c.id },
          title: 'Double-click to edit. Right-click for more.',
          ondblclick: (e) => {
            e.stopPropagation();
            ops.flowEditCondition(ev.id, c.id);
          },
          oncontextmenu: (e) => {
            e.preventDefault();
            e.stopPropagation();
            showMenu(conditionMenu(ev, c), { x: e.clientX, y: e.clientY });
          },
        }, targetIcon(c.objectId, 16), h('span', { class: 'evg-ctext' }, describeCondition(app.project, c)));
        conds.appendChild(line);
      });
      if (!ev.conditions.length) conds.appendChild(h('div', { class: 'evg-cline hint' }, '(no conditions: never runs)'));
      const condCell = h('td', {
        class: 'evg-condcell',
        style: { '--depth': r.depth },
        onclick: (e) => {
          if (e.target.closest('.evg-addcond, .evg-num')) return;
          clickSelect(ev.id, e, visibleRowIds(scroller, ROW_SEL));
        },
      },
      h('div', { class: 'evg-condwrap' },
        numCell(ev, String(r.number), `Event ${r.number}: click to select (Shift/Ctrl for more), drag to move`),
        h('div', { class: 'evg-condcol' }, conds,
          h('button', { class: 'evg-addcond', type: 'button', onclick: () => ops.flowAddCondition(ev.id) }, icon('plus', 12), 'Insert a condition'))));
      condCell.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu(eventMenu(ev), { x: e.clientX, y: e.clientY });
      });
      const tr = h('tr', {
        class: ['evg-row', 'evg-ev', ev.enabled === false && 'disabled'],
        dataset: { id: ev.id, type: 'event', number: r.number },
      }, condCell);
      for (const c of cols) {
        const acts = ev.actions.filter((a) => colOf(a) === c.id);
        const can = takes.get(c.id);
        const allOff = acts.length > 0 && acts.every((a) => a.disabled);
        const td = h('td', {
          class: ['evg-cell', acts.length && 'filled', allOff && 'dim', !acts.length && !can && 'na'],
          dataset: { col: c.id, count: acts.length },
          title: acts.length
            ? `${c.name}:\n${acts.map((a, i) => `${i + 1}. ${describeAction(app.project, a, { withTarget: c.id === MISSING })}`).join('\n')}${c.id === MISSING ? '' : '\n(drag onto another cell to copy these there)'}`
            : can ? `${c.name}: click to add an action` : `${c.name} has no actions`,
        }, acts.length ? [icon('check', 15), acts.length > 1 ? h('span', { class: 'evg-count' }, String(acts.length)) : null] : null);
        // Drag a cell onto another to copy its actions there (an empty cell clears the one it is dropped on).
        if (c.id !== MISSING) td.addEventListener('pointerdown', (e) => startCellDrag(e, td, scroller));
        td.addEventListener('click', () => {
          if (cellClickSuppressed()) return;
          if (acts.length) showMenu(cellMenu(ev, c.id), { anchor: td });
          else if (can) ops.flowAddAction(ev.id, c.id);
        });
        td.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (cellDragActive()) return;
          showMenu(cellMenu(ev, c.id), { x: e.clientX, y: e.clientY });
        });
        tr.appendChild(td);
      }
      tr.appendChild(h('td', { class: 'evg-fill' }));
      return tr;
    };

    const groupRow = (g, r, span) => {
      const count = countEvents(g.events);
      const head = h('div', { class: 'evg-grouphead evg-sticky', style: { '--depth': r.depth } },
        numCell(g, h('span', { class: 'evg-grip' }, icon('group', 13)), 'Group: click to select, drag to move'),
        h('button', {
          class: 'icon-btn evg-caret', type: 'button', title: g.collapsed ? 'Expand' : 'Collapse', 'aria-expanded': g.collapsed ? 'false' : 'true',
          onclick: () => ops.updateItem(g.id, { collapsed: !g.collapsed }, g.collapsed ? 'Expand group' : 'Collapse group'),
        }, icon(g.collapsed ? 'chevronRight' : 'chevronDown', 14)),
        h('input', {
          type: 'checkbox', checked: g.active !== false, title: 'Active when the frame starts',
          'aria-label': 'Group active',
          onchange: (e) => ops.updateItem(g.id, { active: e.target.checked }, e.target.checked ? 'Activate group' : 'Deactivate group'),
        }),
        h('span', { class: 'evg-gname', title: 'Double-click to rename', ondblclick: () => ops.flowRenameGroup(g.id) }, g.name),
        h('span', { class: 'badge' }, `${count} event${count === 1 ? '' : 's'}`),
        g.active === false ? h('span', { class: 'badge evg-inactive' }, 'inactive') : null,
        h('button', { class: 'btn small evg-gadd', type: 'button', title: 'New event in this group', onclick: () => ops.flowNewEvent({ intoGroupId: g.id }) }, icon('plus', 12), 'event'),
        h('button', { class: 'btn small evg-gadd evg-gtpl', type: 'button', title: 'Save this group as a template (reuse it in other projects)', dataset: { action: 'save-template' }, onclick: () => app.call('saveTemplate', [g.id]) }, icon('template', 12), 'template'));
      const td = h('td', { colspan: span, class: 'evg-groupcell' }, head);
      td.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu(itemMenu(g), { x: e.clientX, y: e.clientY });
      });
      td.addEventListener('click', (e) => {
        if (e.target.closest('button, input, .evg-num')) return;
        clickSelect(g.id, e, visibleRowIds(scroller, ROW_SEL));
      });
      return h('tr', { class: ['evg-row', 'evg-group', g.active === false && 'inactive'], dataset: { id: g.id, type: 'group' } }, td);
    };

    const commentRow = (c, r, span) => {
      const box = h('div', {
        class: 'evg-commentbox evg-sticky', style: { '--depth': r.depth },
        title: 'Double-click to edit',
        ondblclick: () => ops.flowEditComment(c.id),
      }, numCell(c, h('span', { class: 'evg-grip' }, icon('comment', 13)), 'Comment: click to select, drag to move'), h('div', { class: 'evg-ctextbox' }, c.text));
      const td = h('td', { colspan: span, class: 'evg-commentcell', style: { '--ccolor': c.color || '#e8d56a' } }, box);
      td.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu(itemMenu(c), { x: e.clientX, y: e.clientY });
      });
      td.addEventListener('click', (e) => {
        if (e.target.closest('.evg-num')) return;
        clickSelect(c.id, e, visibleRowIds(scroller, ROW_SEL));
      });
      return h('tr', { class: ['evg-row', 'evg-comment'], dataset: { id: c.id, type: 'comment' } }, td);
    };

    const headerMenu = (c) => {
      const f = ops.sheet();
      const extra = Array.isArray(f.extraObjects) && f.extraObjects.includes(c.id);
      const items = [{ header: c.name }];
      if (c.kind === 'self') {
        items.push({ label: c.hint || '', disabled: true });
        items.push({ label: `${c.def.name} properties`, icon: 'gear', run: () => app.select({ kind: 'object', objectId: c.def.id, instances: [] }) });
      } else if (c.kind === 'object') {
        if (f.isObjectSheet || app.services.editObjectEvents) items.push({ label: 'Edit its object events', icon: 'events', run: () => app.call('editObjectEvents', c.id) });
        items.push({ label: 'Object properties', icon: 'gear', run: () => app.select({ kind: 'object', objectId: c.id, instances: [] }) });
        items.push({ label: 'Hide this column', disabled: !extra, run: () => ops.removeObjectColumn(c.id) });
        if (!extra) items.push({ label: 'Columns of placed or used objects always show', disabled: true });
      } else if (c.kind === 'group') {
        items.push({ label: c.hint || '', disabled: true });
        items.push({ label: 'Object groups...', icon: 'gear', disabled: !app.services.manageObjectGroups, run: () => app.call('manageObjectGroups', c.id) });
        items.push({ label: 'Hide this column', disabled: !extra, run: () => ops.removeObjectColumn(c.id) });
        if (!extra) items.push({ label: 'Columns of groups the events use always show', disabled: true });
      } else items.push({ label: c.hint || '', disabled: true });
      return items;
    };

    const paintSelection = () => {
      for (const tr of scroller.querySelectorAll(ROW_SEL)) tr.classList.toggle('selected', ops.selection.ids.has(tr.dataset.id));
    };

    const schedule = rafThrottle(render);
    offs.push(app.on('project', () => {
      clearIconCache();
      schedule();
    }));
    offs.push(app.on('images', () => {
      clearIconCache();
      schedule();
    }));
    offs.push(app.on('events-selection', paintSelection));

    const frameChanged = () => {
      ops.setSelection([]);
      toolbar.update();
      render();
    };
    offs.push(app.on('project', toolbar.update));
    offs.push(app.on('sheet', frameChanged));

    window.__eventideEvents = {
      view: 'events',
      columns: () => cols.map((c) => c.name),
      rows: () => [...scroller.querySelectorAll(ROW_SEL)].filter((tr) => !tr.dataset.id.startsWith('#')).map((tr) => {
        const loc = ops.locate(ops.sheet().events, tr.dataset.id);
        const it = loc && loc.item;
        if (!it) return null;
        if (it.type === 'group') return { type: 'group', id: it.id, name: it.name, active: it.active !== false, collapsed: !!it.collapsed };
        if (it.type === 'comment') return { type: 'comment', id: it.id, text: it.text, color: it.color };
        const cells = {};
        for (const td of tr.querySelectorAll('td.evg-cell.filled')) {
          const c = cols.find((x) => x.id === td.dataset.col);
          cells[c ? c.name : td.dataset.col] = Number(td.dataset.count);
        }
        return { type: 'event', id: it.id, number: Number(tr.dataset.number), enabled: it.enabled !== false, ...eventSummary(it), cells };
      }).filter(Boolean),
      selection: () => [...ops.selection.ids],
      sheet: () => {
        const f = ops.sheet();
        return f && f.isObjectSheet ? { kind: 'object', name: f.ownerName, id: f.ownerId } : { kind: 'frame', name: f ? f.name : null };
      },
    };
    const hook = window.__eventideEvents;

    render();

    return {
      unmount() {
        offs.forEach((off) => off());
        if (window.__eventideEvents === hook) delete window.__eventideEvents;
      },
      frameChanged,
      refresh: render,
      command: (id) => eventViewCommand(id, () => visibleRowIds(scroller, ROW_SEL)),
    };
  },
});

function countEvents(items) {
  let n = 0;
  for (const it of items) {
    if (it.type === 'event') n++;
    else if (it.type === 'group') n += countEvents(it.events);
  }
  return n;
}
