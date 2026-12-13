// Event list: the same events as the grid, written out as text. "If" the conditions, "Then" the actions in
// run order, with groups and comments in between.
import '../styles/events.css';
import { app } from '../app.js';
import { h, clear, rafThrottle } from '../dom.js';
import { icon } from '../icons.js';
import { showMenu } from '../ui/menu.js';
import { registry } from '../../runtime/index.js';
import { targetIcon, clearIconCache } from '../events/columns.js';
import { describeCondition, describeAction, targetName } from '../events/describe.js';
import * as ops from '../events/ops.js';
import { agentBoxEl } from '../agent/ui.js';
import {
  eventToolbar, clickSelect, startRowDrag, visibleRowIds, eventMenu, conditionMenu, actionItems, itemMenu,
  eventViewCommand, eventSummary,
} from '../events/shared.js';

const ROW_SEL = '.evl-row[data-id]';

app.registerView({
  id: 'eventlist',
  title: 'Event list',
  icon: 'list',
  order: 40,
  command: 'viewEventList',
  mount(container) {
    const offs = [];
    const toolbar = eventToolbar('eventlist');
    const scroller = h('div', { class: 'evl-scroll', tabIndex: -1 });
    container.classList.add('ev-view');
    container.append(toolbar.el, agentBoxEl(), scroller);
    let lastFrameId = null;

    const render = () => {
      const p = app.project;
      const f = ops.sheet();
      const keep = f && f.id === lastFrameId ? scroller.scrollTop : 0;
      lastFrameId = f ? f.id : null;
      clear(scroller);
      if (!p || !f) {
        scroller.appendChild(h('div', { class: 'empty-note' }, 'Open or create a project to edit its events.'));
        container.dataset.ready = '1';
        return;
      }
      ops.pruneSelection();
      const list = h('div', { class: 'evl-list', role: 'list', 'aria-label': `Events of ${f.name}` });
      for (const r of ops.flatten(f.events).filter((x) => !x.hidden)) {
        const it = r.item;
        if (it.type === 'event') list.appendChild(eventRow(it, r));
        else if (it.type === 'group') list.appendChild(groupRow(it, r));
        else if (it.type === 'comment') list.appendChild(commentRow(it, r));
      }
      if (!f.events.length) {
        list.appendChild(h('div', { class: 'empty-note' }, f.isObjectSheet
          ? `No object events yet. Events here run once for every ${f.ownerName}, each copy on its own: pick "Self" to mean "this ${f.ownerName}". Start with New event.`
          : 'No events yet. An event reads "If these conditions are true, Then do these actions". Start with New event.'));
      }
      list.appendChild(h('div', { class: 'evl-row evl-new', dataset: { id: '#new', type: 'newrow' } },
        h('button', { class: 'evg-newbtn', type: 'button', onclick: () => ops.flowNewEvent({ atEnd: true }) }, icon('plus', 14), 'New event')));
      scroller.appendChild(list);
      scroller.scrollTop = keep;
      paintSelection();
      container.dataset.ready = '1';
    };

    const numEl = (it, label, title) => h('span', {
      class: 'evg-num evl-num', title, role: 'button', tabIndex: -1,
      onpointerdown: (e) => startRowDrag(e, it.id, scroller, ROW_SEL),
    }, label);

    const selectOnClick = (id) => (e) => {
      if (e.target.closest('button, input, a, .evl-line, .evg-num')) return;
      clickSelect(id, e, visibleRowIds(scroller, ROW_SEL));
    };

    const link = (label, run, title) => h('button', { class: 'evl-link', type: 'button', title, onclick: run }, icon('plus', 12), label);

    const eventRow = (ev, r) => {
      const p = app.project;
      const ifBox = h('div', { class: 'evl-block evl-if' }, h('span', { class: 'evl-kw' }, 'If'));
      const condLines = h('div', { class: 'evl-lines' });
      ev.conditions.forEach((c) => condLines.appendChild(h('div', {
        class: ['evl-line', c.negate && 'neg', c.disabled && 'off'],
        dataset: { cond: c.id },
        title: 'Double-click to edit. Right-click for more.',
        ondblclick: () => ops.flowEditCondition(ev.id, c.id),
        oncontextmenu: (e) => {
          e.preventDefault();
          e.stopPropagation();
          showMenu(conditionMenu(ev, c), { x: e.clientX, y: e.clientY });
        },
      }, targetIcon(c.objectId, 16), h('span', { class: 'evl-text' }, describeCondition(p, c)))));
      if (!ev.conditions.length) condLines.appendChild(h('div', { class: 'evl-line hint' }, '(no conditions: this event never runs)'));
      condLines.appendChild(link('condition', () => ops.flowAddCondition(ev.id), 'Add a condition (all must be true)'));
      ifBox.appendChild(condLines);

      const thenBox = h('div', { class: 'evl-block evl-then' }, h('span', { class: 'evl-kw' }, 'Then'));
      const actLines = h('div', { class: 'evl-lines' });
      ev.actions.forEach((a, i) => {
        const def = registry.actions.get(a.code);
        const tools = h('span', { class: 'evl-tools' },
          h('button', { class: 'icon-btn', type: 'button', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0, onclick: () => ops.moveAction(ev.id, a.id, -1) }, icon('up', 13)),
          h('button', { class: 'icon-btn', type: 'button', title: 'Move down', 'aria-label': 'Move down', disabled: i === ev.actions.length - 1, onclick: () => ops.moveAction(ev.id, a.id, 1) }, icon('down', 13)),
          h('button', { class: 'icon-btn', type: 'button', title: 'Edit', 'aria-label': 'Edit', disabled: !def || !(def.params || []).length, onclick: () => ops.flowEditAction(ev.id, a.id) }, icon('pencil', 13)),
          h('button', { class: 'icon-btn', type: 'button', title: 'Delete', 'aria-label': 'Delete', onclick: () => ops.removeAction(ev.id, a.id) }, icon('trash', 13)));
        actLines.appendChild(h('div', {
          class: ['evl-line', 'evl-act', a.disabled && 'off'],
          dataset: { act: a.id },
          title: 'Double-click to edit. Right-click for more.',
          ondblclick: () => ops.flowEditAction(ev.id, a.id),
          oncontextmenu: (e) => {
            e.preventDefault();
            e.stopPropagation();
            showMenu([{ header: describeAction(p, a, { withTarget: true }) }, ...actionItems(ev, a)], { x: e.clientX, y: e.clientY });
          },
        }, targetIcon(a.objectId, 16), h('span', { class: 'evl-text' },
          a.disabled ? '(off) ' : '', h('b', null, targetName(p, a.objectId)), ': ', describeAction(p, { ...a, disabled: false })), tools));
      });
      if (!ev.actions.length) actLines.appendChild(h('div', { class: 'evl-line hint' }, '(nothing yet)'));
      actLines.appendChild(link('action', () => ops.flowAddAction(ev.id), 'Add an action (they run top to bottom)'));
      thenBox.appendChild(actLines);

      const row = h('div', {
        class: ['evl-row', 'evl-ev', ev.enabled === false && 'disabled'],
        role: 'listitem',
        style: { '--depth': r.depth },
        dataset: { id: ev.id, type: 'event', number: r.number },
        onclick: selectOnClick(ev.id),
      }, numEl(ev, String(r.number), `Event ${r.number}: click to select (Shift/Ctrl for more), drag to move`),
      h('div', { class: 'evl-body' }, ifBox, thenBox),
      ev.enabled === false ? h('span', { class: 'badge evl-offbadge' }, 'disabled') : null);
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu(eventMenu(ev), { x: e.clientX, y: e.clientY });
      });
      return row;
    };

    const groupRow = (g, r) => {
      let n = 0;
      ops.flatten(g.events).forEach((x) => {
        if (x.item.type === 'event') n++;
      });
      const row = h('div', {
        class: ['evl-row', 'evl-group', g.active === false && 'inactive'], role: 'listitem',
        style: { '--depth': r.depth }, dataset: { id: g.id, type: 'group' },
        onclick: selectOnClick(g.id),
      },
      numEl(g, h('span', { class: 'evg-grip' }, icon('group', 13)), 'Group: click to select, drag to move'),
      h('button', {
        class: 'icon-btn evg-caret', type: 'button', title: g.collapsed ? 'Expand' : 'Collapse', 'aria-expanded': g.collapsed ? 'false' : 'true',
        onclick: () => ops.updateItem(g.id, { collapsed: !g.collapsed }, g.collapsed ? 'Expand group' : 'Collapse group'),
      }, icon(g.collapsed ? 'chevronRight' : 'chevronDown', 14)),
      h('input', {
        type: 'checkbox', checked: g.active !== false, title: 'Active when the frame starts', 'aria-label': 'Group active',
        onchange: (e) => ops.updateItem(g.id, { active: e.target.checked }, e.target.checked ? 'Activate group' : 'Deactivate group'),
      }),
      h('span', { class: 'evg-gname', title: 'Double-click to rename', ondblclick: () => ops.flowRenameGroup(g.id) }, g.name),
      h('span', { class: 'badge' }, `${n} event${n === 1 ? '' : 's'}`),
      g.active === false ? h('span', { class: 'badge evg-inactive' }, 'inactive') : null,
      h('button', { class: 'btn small evg-gadd', type: 'button', title: 'New event in this group', onclick: () => ops.flowNewEvent({ intoGroupId: g.id }) }, icon('plus', 12), 'event'),
      h('button', { class: 'btn small evg-gadd evg-gtpl', type: 'button', title: 'Save this group as a template (reuse it in other projects)', dataset: { action: 'save-template' }, onclick: () => app.call('saveTemplate', [g.id]) }, icon('template', 12), 'template'));
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu(itemMenu(g), { x: e.clientX, y: e.clientY });
      });
      return row;
    };

    const commentRow = (c, r) => {
      const row = h('div', {
        class: 'evl-row evl-comment', role: 'listitem',
        style: { '--depth': r.depth, '--ccolor': c.color || '#e8d56a' }, dataset: { id: c.id, type: 'comment' },
        title: 'Double-click to edit',
        onclick: selectOnClick(c.id),
        ondblclick: () => ops.flowEditComment(c.id),
      }, numEl(c, h('span', { class: 'evg-grip' }, icon('comment', 13)), 'Comment: click to select, drag to move'), h('div', { class: 'evg-ctextbox' }, c.text));
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu(itemMenu(c), { x: e.clientX, y: e.clientY });
      });
      return row;
    };

    const paintSelection = () => {
      for (const el of scroller.querySelectorAll(ROW_SEL)) el.classList.toggle('selected', ops.selection.ids.has(el.dataset.id));
    };

    const schedule = rafThrottle(render);
    offs.push(app.on('project', () => {
      clearIconCache();
      toolbar.update();
      schedule();
    }));
    offs.push(app.on('images', () => {
      clearIconCache();
      schedule();
    }));
    offs.push(app.on('events-selection', paintSelection));
    offs.push(app.on('sheet', () => {
      ops.setSelection([]);
      toolbar.update();
      render();
    }));

    window.__eventideEventList = {
      view: 'eventlist',
      rows: () => [...scroller.querySelectorAll(ROW_SEL)].filter((el) => !el.dataset.id.startsWith('#')).map((el) => {
        const loc = ops.locate(ops.sheet().events, el.dataset.id);
        const it = loc && loc.item;
        if (!it) return null;
        if (it.type === 'group') return { type: 'group', id: it.id, name: it.name, active: it.active !== false, collapsed: !!it.collapsed };
        if (it.type === 'comment') return { type: 'comment', id: it.id, text: it.text, color: it.color };
        return { type: 'event', id: it.id, number: Number(el.dataset.number), enabled: it.enabled !== false, ...eventSummary(it) };
      }).filter(Boolean),
      selection: () => [...ops.selection.ids],
      sheet: () => {
        const f = ops.sheet();
        return f && f.isObjectSheet ? { kind: 'object', name: f.ownerName, id: f.ownerId } : { kind: 'frame', name: f ? f.name : null };
      },
    };
    const hook = window.__eventideEventList;

    render();

    return {
      unmount() {
        offs.forEach((off) => off());
        if (window.__eventideEventList === hook) delete window.__eventideEventList;
      },
      frameChanged() {
        ops.setSelection([]);
        toolbar.update();
        render();
      },
      refresh: render,
      command: (id) => eventViewCommand(id, () => visibleRowIds(scroller, ROW_SEL)),
    };
  },
});
