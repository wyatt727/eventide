// Object groups window (Project > Object groups...): create, rename, recolor and delete the project's object
// groups and choose which objects belong to each. Also the small flows the Properties panel uses.
// Services: manageObjectGroups(focusId), newObjectGroup({ name, addObjectId }), renameObjectGroup(id, name),
// deleteObjectGroup(id, { confirm }), setObjectGroupMember(objectId, groupId, member).
import '../styles/panels.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog, promptDialog, confirmDialog } from '../ui/dialogs.js';
import {
  objectGroupList, getObjectGroup, groupMemberDefs, objectGroupUsage, objectGroupNameProblem, uniqueGroupName,
  addObjectGroup, renameObjectGroupIn, removeObjectGroupFromProject, setMembership,
} from '../object-groups.js';
import { groupBadge } from '../events/columns.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function eventObjects() {
  return Object.values(app.project.objects)
    .filter((d) => {
      const t = app.objectType(d);
      return !t || t.inEvents !== false;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Ask for a name and make a new group (optionally putting an object in it). Resolves to the group id or null. */
export async function newObjectGroupFlow({ name = null, addObjectId = null } = {}) {
  if (!app.project) return null;
  let n = name;
  if (n === null) {
    n = await promptDialog('New object group', {
      label: 'Name (for example Enemies or Pickups). Events can then use "Group: Name" like an object.',
      value: uniqueGroupName(app.project, 'Group'),
      validate: (v) => objectGroupNameProblem(app.project, v),
    });
    if (n === null) return null;
  }
  const problem = objectGroupNameProblem(app.project, n);
  if (problem) {
    app.status(problem, 'error');
    return null;
  }
  let id = null;
  app.commit(`New object group "${String(n).trim()}"`, (p) => {
    const g = addObjectGroup(p, { name: n });
    id = g.id;
    if (addObjectId) setMembership(p, addObjectId, g.id, true);
  });
  const def = addObjectId && app.objectDef(addObjectId);
  app.status(`Made the object group "${String(n).trim()}"${def ? ` with "${def.name}" in it` : ''}`);
  return id;
}

/** Rename a group. Events keep working (they use its id); expressions such as Count("Old") follow along. */
export function renameObjectGroupFlow(groupId, name) {
  const g = getObjectGroup(app.project, groupId);
  if (!g) return false;
  const v = String(name ?? '').trim();
  const problem = objectGroupNameProblem(app.project, v, groupId);
  if (problem) {
    app.status(problem, 'error');
    return false;
  }
  if (v === g.name) return false;
  const old = g.name;
  let changed = 0;
  app.commit(`Rename object group "${old}" to "${v}"`, (p) => {
    changed = renameObjectGroupIn(p, groupId, v);
  });
  app.status(`Renamed the object group "${old}" to "${v}"${changed ? `; updated ${plural(changed, 'expression')}` : ''}`);
  return true;
}

/** Delete a group after saying how many events use it. The objects stay; only the group goes. */
export async function deleteObjectGroupFlow(groupId, { confirm = true } = {}) {
  const g = getObjectGroup(app.project, groupId);
  if (!g) return false;
  const u = objectGroupUsage(app.project, groupId);
  if (confirm) {
    const uses = [];
    if (u.lines) uses.push(plural(u.lines, 'condition or action', 'conditions or actions'));
    if (u.expressions) uses.push(`${plural(u.expressions, 'line')} whose expressions name it`);
    const msg = u.events
      ? `The object group "${g.name}" is used by ${plural(u.events, 'event')} (${uses.join(' and ')}). Deleting it removes those conditions and actions; expressions that name it will read 0. Its ${plural(u.members, 'object')} stay as they are. You can undo this.`
      : `Delete the object group "${g.name}"? No events use it. Its ${plural(u.members, 'object')} stay as they are. You can undo this.`;
    const ok = await confirmDialog(msg, { title: 'Delete object group', okLabel: 'Delete group', danger: true });
    if (!ok) return false;
  }
  let removed = { lines: 0 };
  app.commit(`Delete object group "${g.name}"`, (p) => {
    removed = removeObjectGroupFromProject(p, groupId);
  });
  app.status(`Deleted the object group "${g.name}"${removed.lines ? ` and ${plural(removed.lines, 'event line')}` : ''}`);
  return true;
}

export function setObjectGroupMember(objectId, groupId, member) {
  const g = getObjectGroup(app.project, groupId);
  const def = app.objectDef(objectId);
  if (!g || !def) return false;
  const has = (def.groups || []).includes(groupId);
  if (has === !!member) return false;
  app.commit(member ? `Add "${def.name}" to group "${g.name}"` : `Take "${def.name}" out of group "${g.name}"`, (p) => {
    setMembership(p, objectId, groupId, !!member);
  });
  return true;
}

/** The project-wide list of object groups. */
export function manageObjectGroups(focusId = null) {
  if (!app.project) return null;
  const body = h('div', { class: 'og-manage' });
  const err = h('div', { class: 'field-error', role: 'alert' });
  const open = new Set(focusId ? [focusId] : []);

  const row = (g) => {
    const members = groupMemberDefs(app.project, g.id);
    const u = objectGroupUsage(app.project, g.id);
    const name = h('input', { class: 'input og-name', type: 'text', value: g.name, spellcheck: false, 'aria-label': `Name of the object group ${g.name}` });
    name.addEventListener('change', () => {
      const problem = objectGroupNameProblem(app.project, name.value, g.id);
      if (problem) {
        err.textContent = problem;
        name.value = g.name;
        return;
      }
      err.textContent = '';
      renameObjectGroupFlow(g.id, name.value);
    });
    const color = h('input', { type: 'color', class: 'og-color', value: g.color || '#9aa3b2', title: 'Color', 'aria-label': `Color of ${g.name}` });
    color.addEventListener('change', () => app.commit(`Color of object group "${g.name}"`, (p) => {
      const pg = getObjectGroup(p, g.id);
      if (pg) pg.color = color.value;
    }));
    const glyph = h('input', { class: 'input og-icon', type: 'text', value: g.icon || '', placeholder: '-', maxLength: 4, spellcheck: false, title: 'Icon: an emoji or one or two letters (optional)', 'aria-label': `Icon of ${g.name}` });
    glyph.addEventListener('change', () => app.commit(`Icon of object group "${g.name}"`, (p) => {
      const pg = getObjectGroup(p, g.id);
      if (!pg) return;
      const v = Array.from(glyph.value.trim()).slice(0, 2).join('');
      if (v) pg.icon = v;
      else delete pg.icon;
    }));
    const expanded = open.has(g.id);
    const summary = h('div', { class: 'og-summary muted small' },
      members.length ? `${plural(members.length, 'object')}: ${members.map((d) => d.name).join(', ')}` : 'No objects in it yet.',
      u.events ? ` Used by ${plural(u.events, 'event')}.` : ' No events use it yet.');
    const membersBox = h('div', { class: 'og-members', hidden: !expanded });
    if (expanded) {
      const all = eventObjects();
      if (!all.length) membersBox.appendChild(h('div', { class: 'muted small' }, 'The project has no objects yet.'));
      for (const d of all) {
        const cb = h('input', { type: 'checkbox', checked: (d.groups || []).includes(g.id) });
        cb.addEventListener('change', () => setObjectGroupMember(d.id, g.id, cb.checked));
        membersBox.appendChild(h('label', { class: 'og-member' }, cb, h('span', null, d.name)));
      }
    }
    return h('div', { class: 'og-row', dataset: { groupId: g.id } },
      h('div', { class: 'og-line' },
        groupBadge(g, 22),
        name,
        glyph,
        color,
        h('button', {
          class: ['btn', 'small', expanded && 'active'], type: 'button', 'aria-expanded': String(expanded),
          onclick: () => {
            if (open.has(g.id)) open.delete(g.id);
            else open.add(g.id);
            render();
          },
        }, icon('active', 14), 'Objects'),
        h('button', { class: 'icon-btn danger', type: 'button', title: 'Delete this group', 'aria-label': `Delete the object group ${g.name}`, onclick: () => deleteObjectGroupFlow(g.id) }, icon('trash', 15))),
      summary,
      membersBox);
  };

  const render = () => {
    clear(body);
    body.appendChild(h('p', { class: 'muted small' },
      'An object group is a name for several objects, such as Enemies. In the event editor "Group: Enemies" works like an object: "Player is overlapping Group: Enemies" then "Destroy Group: Enemies" removes only the enemies that touched the player. An object can be in many groups.'));
    const list = objectGroupList(app.project);
    if (!list.length) body.appendChild(h('div', { class: 'empty-note' }, 'No object groups yet.'));
    for (const g of list) body.appendChild(row(g));
    body.appendChild(err);
    body.appendChild(h('button', { class: 'btn small', type: 'button', style: { marginTop: '8px' }, onclick: async () => {
      const id = await newObjectGroupFlow();
      if (id) open.add(id);
    } }, icon('plus', 14), 'New object group'));
  };
  render();
  const off = app.on('project', () => {
    // Keep a field the user is typing in; everything else follows undo/redo and edits made elsewhere.
    if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type === 'text') return;
    render();
  });
  const dlg = openDialog({ title: 'Object groups', width: 560, className: 'og-dlg', content: body, buttons: [{ label: 'Done', primary: true }], onClose: () => off() });
  return dlg;
}

app.provide('manageObjectGroups', manageObjectGroups);
app.provide('newObjectGroup', (opts) => newObjectGroupFlow(opts || {}));
app.provide('renameObjectGroup', renameObjectGroupFlow);
app.provide('deleteObjectGroup', deleteObjectGroupFlow);
app.provide('setObjectGroupMember', setObjectGroupMember);
