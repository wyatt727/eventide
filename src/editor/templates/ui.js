// Event template dialogs: save rows as a template, insert one (with the object mapping step), and the library.
import { app } from '../app.js';
import { h, clear, downloadBlob, pickFiles, readFileAs } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog, promptDialog, confirmDialog, chooseDialog, alertDialog } from '../ui/dialogs.js';
import { registry, newGroup, eventHolders } from '../../runtime/index.js';
import { walkEvents } from '../../runtime/util.js';
import { describeTree } from '../events/describe.js';
import * as ops from '../events/ops.js';
import { placeholderPicture } from '../ops.js';
import { safeFileName } from '../storage.js';
import {
  captureTemplate, renameRoles, planInsert, applyTemplate, incompatibleLines, roleUsage, templateStats, roleRef, objectGroupRef,
  objectGroupRoleUsage, TEMPLATE_EXT,
} from './core.js';
import { templateLibrary } from './library.js';

const EVENT_VIEWS = new Set(['events', 'eventlist']);
const NEW = '__new__';
const NONE = '';

const typeName = (type) => {
  const t = registry.objectTypes.get(type);
  return t ? t.name : type;
};
const createLabel = (type) => (type === 'active' ? 'static Active' : typeName(type));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function statsText(t) {
  const s = templateStats(t);
  const parts = [plural(s.events, 'event')];
  if (s.groups > 1) parts.push(plural(s.groups - 1, 'inner group'));
  if (s.comments) parts.push(plural(s.comments, 'comment'));
  const roles = t.roles.map((r) => r.name).join(', ');
  const ogs = (t.objectGroups || []).map((g) => g.name).join(', ');
  return `${parts.join(', ')}${roles ? ` · objects: ${roles}` : ''}${ogs ? ` · object groups: ${ogs}` : ''}`;
}

/** A stand-in project whose objects are the template's roles, so rows can be described in plain words. */
function previewProject(t) {
  const objects = {};
  for (const r of t.roles) {
    const valueNames = {};
    const stringNames = {};
    for (const v of r.values) if (v.letter && v.name) valueNames[v.letter] = v.name;
    for (const v of r.strings) if (v.name) stringNames[v.letter] = v.name;
    objects[roleRef(r.key)] = { id: roleRef(r.key), name: r.name, type: r.type, props: {}, values: {}, valueNames, strings: {}, stringNames };
  }
  const sounds = {};
  for (const s of t.sounds) sounds[`@sound:${s.key}`] = { id: `@sound:${s.key}`, name: s.name };
  const groups = t.groupRefs.map((g) => ({ type: 'group', id: `@group:${g.key}`, name: g.name, events: [] }));
  const objectGroups = (t.objectGroups || []).map((g) => ({ id: objectGroupRef(g.key), name: g.name, color: g.color }));
  for (const g of t.objectGroups || []) {
    for (const rk of g.members) {
      const o = objects[roleRef(rk)];
      if (o) o.groups = [...(o.groups || []), objectGroupRef(g.key)];
    }
  }
  return {
    objects,
    objectGroups,
    frames: [...t.frames.map((f) => ({ id: `@frame:${f.key}`, name: f.name, events: [] })), { id: '@groups', name: '', events: [...groups, ...t.events] }],
    assets: { images: {}, sounds },
    globals: t.globals,
  };
}

function rowsPreview(t) {
  let text;
  try {
    text = describeTree(previewProject(t), t.events).join('\n');
  } catch (e) {
    text = `(could not show the rows: ${e.message})`;
  }
  return h('details', { class: 'tpl-rows' }, h('summary', null, 'Show the rows'), h('pre', { class: 'tpl-pre' }, text));
}

/** "Speed (A) starts at 3" lines for a role. */
function usesText(role) {
  const bits = [];
  for (const v of role.values) bits.push(`value ${v.name ? `"${v.name}"` : v.letter}${v.name && v.letter ? ` (${v.letter})` : ''}${v.value ? ` = ${v.value}` : ''}`);
  for (const v of role.strings) bits.push(`text ${v.name ? `"${v.name}" (${v.letter})` : v.letter}${v.value ? ` = "${v.value}"` : ''}`);
  if (role.flags.length) bits.push(`flag${role.flags.length === 1 ? '' : 's'} ${role.flags.join(', ')}`);
  return bits.join(', ');
}

function extrasList(t) {
  const items = [];
  for (const g of t.globals.values) items.push(`Global value "${g.name}" (starts at ${g.value})`);
  for (const g of t.globals.strings) items.push(`Global text "${g.name}"${g.value ? ` (starts as "${g.value}")` : ''}`);
  for (const f of t.frames) items.push(`Frame "${f.name}"`);
  for (const s of t.sounds) items.push(`Sound "${s.name}"${s.kind === 'synth' ? '' : ' (recorded sounds are matched by name only)'}`);
  for (const g of t.groupRefs) items.push(`Group "${g.name}" (outside the template; matched by name)`);
  for (const g of t.objectGroups || []) items.push(`Object group "${g.name}" (a role: when inserting you pick a group or make one)`);
  return items;
}

// ---------------------------------------------------------------- save
function selectedTopItems(ids) {
  const f = ops.sheet();
  if (!f) return [];
  if (ids && ids.length) ops.setSelection(ids, ids[ids.length - 1]);
  return ops.selectedItems(f);
}

/** Save the given rows (or the selection) as a template. A single group is saved as it is; other rows are grouped first. */
export async function saveTemplateFlow(ids = null) {
  if (!app.project || !app.frame) return null;
  const items = selectedTopItems(ids);
  if (!items.length) {
    app.status('Select a group or some rows first, then save them as a template.');
    return null;
  }
  const f = ops.sheet();
  const single = items.length === 1 && items[0].type === 'group';
  const locs = items.map((it) => ops.locate(f.events, it.id));
  const siblings = locs.every((l) => l && l.list === locs[0].list);
  const captured = captureTemplate(app.project, items, { name: single ? items[0].name : '' });

  const nameIn = h('input', { class: 'input', type: 'text', value: single ? items[0].name : 'My template', spellcheck: false, dataset: { id: 'name' }, autofocus: true });
  const descIn = h('textarea', { class: 'input', rows: 3, placeholder: 'What it does and how to use it (optional)', dataset: { id: 'description' } });
  const err = h('div', { class: 'field-error' });
  const roleInputs = captured.roles.map((r) => h('input', { class: 'input', type: 'text', value: r.name, spellcheck: false, dataset: { role: r.key }, 'aria-label': `Name for ${r.name}` }));
  const extras = extrasList(captured);
  const note = single
    ? null
    : siblings
      ? h('p', { class: 'hint' }, `The ${plural(items.length, 'selected row')} will be put in a new group with this name first (one undo step).`)
      : h('p', { class: 'hint' }, 'The selected rows sit in different groups, so they stay where they are. The template still holds all of them, inside one group.');

  const content = h('div', { class: 'form tpl-form' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Template name'), nameIn),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Description'), descIn),
    note,
    captured.roles.length
      ? h('div', { class: 'field' },
        h('span', { class: 'field-label' }, 'Objects become roles. When you insert the template you pick an object (or make one) for each role.'),
        h('div', { class: 'tpl-roles' }, captured.roles.map((r, i) => h('div', { class: 'tpl-role' },
          h('div', { class: 'tpl-role-head' }, icon(registry.objectTypes.get(r.type) ? (r.type === 'quickbackdrop' ? 'backdrop' : r.type) : 'active', 14),
            h('span', { class: 'tpl-role-type' }, typeName(r.type)),
            h('span', { class: 'hint' }, `${plural(roleUsage(captured, r.key).length, 'line')} use it${usesText(r) ? `; ${usesText(r)}` : ''}`)),
          roleInputs[i]))))
      : h('p', { class: 'hint' }, 'These rows don\'t use any objects.'),
    extras.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Also saved with it (matched by name, made if missing)'), h('ul', { class: 'tpl-list' }, extras.map((x) => h('li', null, x)))) : null,
    rowsPreview(captured),
    err);

  const result = await openDialog({
    title: 'Save as template',
    width: 520,
    className: 'tpl-save-dlg',
    content,
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: 'Save template',
        primary: true,
        id: 'save',
        onClick: () => {
          const name = nameIn.value.trim();
          if (!name) {
            err.textContent = 'Please type a name for the template.';
            return false;
          }
          const names = roleInputs.map((x) => x.value.trim());
          if (names.some((n) => !n)) {
            err.textContent = 'Every role needs a name.';
            return false;
          }
          const low = names.map((n) => n.toLowerCase());
          if (new Set(low).size !== low.length) {
            err.textContent = 'Two roles have the same name. Give each one its own name.';
            return false;
          }
          return { name, description: descIn.value.trim(), names };
        },
      },
    ],
  }).result;
  if (!result) return null;

  const lib = templateLibrary();
  let replaceId = null;
  const existing = lib.findByName(result.name);
  if (existing) {
    const choice = await openDialog({
      title: 'A template has this name',
      width: 440,
      content: h('p', { class: 'dlg-msg' }, `There is already a template called "${existing.name}". Replace it, or keep both?`),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Keep both', value: 'both', id: 'keep-both' }, { label: 'Replace', value: 'replace', primary: true, danger: true, id: 'replace' }],
    }).result;
    if (!choice) return null;
    if (choice === 'replace') replaceId = existing.id;
  }

  // Put loose rows in a group, in the project too, so the saved rows and the project's rows look the same.
  if (!single && siblings) ops.wrapInGroup(items.map((i) => i.id), result.name);
  const renames = {};
  captured.roles.forEach((r, i) => { renames[r.key] = result.names[i]; });
  let tpl = renameRoles(captured, renames);
  tpl.name = result.name;
  tpl.description = result.description;
  if (!single) {
    const g = newGroup(result.name);
    g.events = tpl.events;
    tpl.events = [g];
  }
  try {
    tpl = lib.add(tpl, { replaceId });
  } catch (e) {
    await alertDialog(e.message, { title: 'Could not save the template' });
    return null;
  }
  app.status(`Saved template "${tpl.name}"${tpl.roles.length ? ` with ${plural(tpl.roles.length, 'role')}` : ''}. Insert it from Templates in any project.`);
  return tpl;
}

// ---------------------------------------------------------------- insert
function frameCenter() {
  const p = app.project;
  const f = app.frame;
  return { x: Math.round(Math.min(f.width, p.settings.width) / 2), y: Math.round(Math.min(f.height, p.settings.height) / 2), layer: 0 };
}

/** The mapping step. Resolves to { plan, place } or null. */
function mappingDialog(tpl) {
  const p = app.project;
  const plan = planInsert(tpl, p);
  const objects = Object.values(p.objects).sort((a, b) => a.name.localeCompare(b.name));
  const roleRows = tpl.roles.map((role) => {
    const choice = plan.roles[role.key];
    const select = h('select', { class: 'input', dataset: { role: role.key }, 'aria-label': `Object for ${role.name}` });
    const nameIn = h('input', { class: 'input', type: 'text', value: choice.create ? choice.name : role.name, spellcheck: false, dataset: { roleName: role.key }, 'aria-label': `Name for the new ${role.name}` });
    const info = h('div', { class: 'hint tpl-role-info' });
    select.appendChild(h('option', { value: NEW }, `New ${createLabel(role.type)} (made for you)`));
    const fitting = objects.filter((o) => !incompatibleLines(tpl, role.key, o.type).length);
    const others = objects.filter((o) => !fitting.includes(o));
    if (fitting.length) select.appendChild(h('optgroup', { label: 'Objects in this project' }, fitting.map((o) => h('option', { value: o.id }, `${o.name} (${typeName(o.type)})`))));
    if (others.length) select.appendChild(h('optgroup', { label: 'Some lines won\'t fit these' }, others.map((o) => h('option', { value: o.id }, `${o.name} (${typeName(o.type)})`))));
    select.value = choice.create ? NEW : choice.objectId;
    const refresh = () => {
      const isNew = select.value === NEW;
      nameIn.classList.toggle('hidden', !isNew);
      plan.roles[role.key] = isNew ? { create: true, name: nameIn.value.trim() || role.name } : { objectId: select.value };
      clear(info);
      const def = isNew ? null : p.objects[select.value];
      const lines = [];
      if (def) {
        const bad = incompatibleLines(tpl, role.key, def.type);
        if (bad.length) lines.push(h('div', { class: 'tpl-warn' }, `${def.name} is a ${typeName(def.type)}; these lines need a ${typeName(role.type)}: ${bad.join(', ')}.`));
      }
      for (const v of role.values) {
        if (!v.name) {
          lines.push(h('div', null, `Alterable value ${v.letter}${isNew && v.value ? ` (starts at ${v.value})` : ''}`));
          continue;
        }
        const found = def && Object.entries(def.valueNames || {}).find(([, n]) => String(n).toLowerCase() === v.name.toLowerCase());
        lines.push(h('div', null, found ? `"${v.name}" found as value ${found[0]}` : `"${v.name}" will be added${v.value ? `, starting at ${v.value}` : ''}`));
      }
      for (const v of role.strings) {
        const found = v.name && def && Object.entries(def.stringNames || {}).find(([, n]) => String(n).toLowerCase() === v.name.toLowerCase());
        lines.push(h('div', null, v.name ? (found ? `Text "${v.name}" found as ${found[0]}` : `Text "${v.name}" will be added`) : `Alterable text ${v.letter}`));
      }
      if (role.flags.length) lines.push(h('div', null, `Uses flag${role.flags.length === 1 ? '' : 's'} ${role.flags.join(', ')}`));
      info.append(...lines);
    };
    select.addEventListener('change', refresh);
    nameIn.addEventListener('input', refresh);
    refresh();
    return h('div', { class: 'tpl-role' },
      h('div', { class: 'tpl-role-head' }, h('b', null, role.name), h('span', { class: 'hint' }, `${typeName(role.type)} · ${plural(roleUsage(tpl, role.key).length, 'line')}`)),
      h('div', { class: 'tpl-role-pick' }, select, nameIn),
      info);
  });

  const projectGroups = (Array.isArray(p.objectGroups) ? p.objectGroups : []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const ogRows = (tpl.objectGroups || []).map((og) => {
    const choice = plan.objectGroups[og.key];
    const select = h('select', { class: 'input', dataset: { objectGroup: og.key }, 'aria-label': `Object group for ${og.name}` },
      h('option', { value: NEW }, 'New object group (made for you)'),
      projectGroups.length ? h('optgroup', { label: 'Object groups in this project' }, projectGroups.map((g) => h('option', { value: g.id }, g.name))) : null);
    const nameIn = h('input', { class: 'input', type: 'text', value: choice.create ? choice.name : og.name, spellcheck: false, dataset: { objectGroupName: og.key }, 'aria-label': `Name for the new object group ${og.name}` });
    const info = h('div', { class: 'hint tpl-role-info' });
    select.value = choice.create ? NEW : choice.groupId;
    const memberNames = og.members.map((k) => (tpl.roles.find((r) => r.key === k) || {}).name).filter(Boolean);
    const refresh = () => {
      const isNew = select.value === NEW;
      nameIn.classList.toggle('hidden', !isNew);
      plan.objectGroups[og.key] = isNew ? { create: true, name: nameIn.value.replace(/"/g, '').trim() || og.name } : { groupId: select.value };
      clear(info);
      if (isNew) info.appendChild(h('div', null, memberNames.length ? `The objects for ${memberNames.join(', ')} will be put in it.` : 'It starts empty: add objects to it in Properties afterwards.'));
      else {
        const g = projectGroups.find((x) => x.id === select.value);
        const n = Object.values(p.objects).filter((o) => Array.isArray(o.groups) && o.groups.includes(select.value)).length;
        info.appendChild(h('div', null, `"${g ? g.name : '?'}" has ${plural(n, 'object')} in it.${memberNames.length ? ` New objects for ${memberNames.join(', ')} join it too.` : ''}`));
      }
    };
    select.addEventListener('change', refresh);
    nameIn.addEventListener('input', refresh);
    refresh();
    return h('div', { class: 'tpl-role' },
      h('div', { class: 'tpl-role-head' }, h('b', null, `Group: ${og.name}`), h('span', { class: 'hint' }, `object group · ${plural(objectGroupRoleUsage(tpl, og.key), 'line')}`)),
      h('div', { class: 'tpl-role-pick' }, select, nameIn),
      info);
  });

  const pickRow = (label, value, options, onChange, data) => {
    const sel = h('select', { class: 'input', dataset: data }, options.map(([v, t]) => h('option', { value: v }, t)));
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    return h('div', { class: 'tpl-pickrow' }, h('span', null, label), sel);
  };
  const frameRows = tpl.frames.map((fr) => pickRow(`Frame "${fr.name}"`, plan.frames[fr.key] || NEW,
    [[NEW, `New frame "${fr.name}"`], ...p.frames.map((x) => [x.id, x.name])], (v) => { plan.frames[fr.key] = v === NEW ? '' : v; }, { frame: fr.key }));
  const soundRows = tpl.sounds.map((s) => pickRow(`Sound "${s.name}"`, plan.sounds[s.key] || NEW,
    [[NEW, s.kind === 'synth' && s.synth ? `New sound "${s.name}"` : '(choose later)'], ...Object.values(p.assets.sounds).map((x) => [x.id, x.name])], (v) => { plan.sounds[s.key] = v === NEW ? '' : v; }, { sound: s.key }));
  const groups = [];
  for (const { kind, holder, events } of eventHolders(p)) {
    const where = kind === 'frame' ? holder.name : `${holder.name} events`;
    walkEvents(events, (it) => { if (it.type === 'group') groups.push([it.id, `${it.name} (${where})`]); });
  }
  const groupRows = tpl.groupRefs.map((g) => pickRow(`Group "${g.name}"`, plan.groups[g.key] || NONE,
    [[NONE, '(choose later)'], ...groups], (v) => { plan.groups[g.key] = v; }, { group: g.key }));
  const globalsInfo = [
    ...tpl.globals.values.map((g) => [g.name, p.globals.values.some((x) => x.name.toLowerCase() === g.name.toLowerCase()), `starts at ${g.value}`]),
    ...tpl.globals.strings.map((g) => [g.name, p.globals.strings.some((x) => x.name.toLowerCase() === g.name.toLowerCase()), 'text']),
  ];
  const placeBox = h('input', { type: 'checkbox', checked: true, dataset: { id: 'place' } });
  const anyNew = () => Object.values(plan.roles).some((r) => r.create);
  const placeRow = h('label', { class: 'field-bool' }, placeBox, 'Place one copy of each new object in the middle of the frame');

  const content = h('div', { class: 'form tpl-form' },
    tpl.description ? h('p', { class: 'dlg-msg tpl-desc' }, tpl.description) : null,
    roleRows.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Which object plays each role?'), h('div', { class: 'tpl-roles' }, roleRows)) : null,
    ogRows.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Which object group plays each group role?'), h('div', { class: 'tpl-roles' }, ogRows)) : null,
    frameRows.length || soundRows.length || groupRows.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Other things the rows use'), frameRows, soundRows, groupRows) : null,
    globalsInfo.length ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Globals'), h('ul', { class: 'tpl-list' }, globalsInfo.map(([n, has, extra]) => h('li', null, `"${n}": ${has ? 'already in this project' : `will be added (${extra})`}`)))) : null,
    tpl.roles.length ? placeRow : null,
    h('p', { class: 'hint' }, 'The rows arrive as a normal group you can edit. Undo removes the whole insert in one step.'),
    rowsPreview(tpl));

  return openDialog({
    title: `Insert "${tpl.name}"`,
    width: 560,
    className: 'tpl-insert-dlg',
    content,
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'Insert', primary: true, id: 'insert', onClick: () => ({ plan, place: tpl.roles.length && anyNew() && placeBox.checked }) },
    ],
  }).result.then((r) => r || null);
}

function pickTemplate() {
  const list = templateLibrary().list();
  if (!list.length) {
    alertDialog('There are no templates yet. Right-click a group in the event editor and choose "Save as template...", or import one from the template library.', { title: 'No templates' });
    return Promise.resolve(null);
  }
  return chooseDialog('Insert a template', list.map((t) => ({ id: t.id, label: t.name, hint: statsText(t), icon: 'template' })), { width: 520, placeholder: 'Type to filter templates' });
}

/** Insert a template: pick one (unless templateId), map its roles, then insert as a new group. opts: { afterId, templateId } */
export async function insertTemplateFlow({ afterId = null, templateId = null } = {}) {
  if (!app.project) return null;
  const id = templateId || await pickTemplate();
  if (!id) return null;
  const tpl = templateLibrary().get(id);
  if (!tpl) {
    app.status('That template is no longer in the library.', 'error');
    return null;
  }
  const choice = await mappingDialog(tpl);
  if (!choice) return null;
  const frameId = app.frame.id;
  const shown = ops.sheet();
  const ownerId = shown.isObjectSheet ? shown.ownerId : null;
  const after = afterId && ops.locate(shown.events, afterId) ? afterId : null;
  const usesSelf = templateUsesSelf(tpl);
  let result = null;
  try {
    app.commit(`Insert template "${tpl.name}"`, (p) => {
      const frame = p.frames.find((x) => x.id === frameId) || p.frames[app.frameIndex];
      const into = ownerId && p.objects[ownerId] ? p.objects[ownerId] : null;
      result = applyTemplate(p, frame, tpl, choice.plan, {
        into,
        afterId: after,
        place: choice.place ? frameCenter() : null,
        onCreate: (def) => {
          if (def.type === 'active' && def.props.animations && def.props.animations[0]) {
            const img = placeholderPicture();
            if (img) def.props.animations[0].directions = { 0: [{ img, hx: 16, hy: 16 }] };
          }
        },
      });
    });
  } catch (e) {
    console.error('[eventide] insert template failed', e);
    await alertDialog(`The template could not be inserted: ${e.message}`, { title: 'Insert template' });
    return null;
  }
  if (!result) return null;
  if (!EVENT_VIEWS.has(app.view)) app.setView('events');
  ops.setSelection([result.group.id], result.group.id);
  const made = [];
  if (result.created.length) made.push(`made ${result.created.map((d) => `"${d.name}"`).join(', ')}`);
  if (result.createdGlobals.length) made.push(`added global${result.createdGlobals.length === 1 ? '' : 's'} ${result.createdGlobals.join(', ')}`);
  if (result.createdFrames.length) made.push(`added ${plural(result.createdFrames.length, 'frame')}`);
  if (result.createdSounds.length) made.push(`added ${plural(result.createdSounds.length, 'sound')}`);
  if (result.createdObjectGroups && result.createdObjectGroups.length) made.push(`added object group${result.createdObjectGroups.length === 1 ? '' : 's'} ${result.createdObjectGroups.map((g) => `"${g.name}"`).join(', ')}`);
  app.status(`Inserted "${tpl.name}"${made.length ? `: ${made.join('; ')}` : ''}.`);
  if (usesSelf && !ownerId) {
    result.notes.push('This template uses "Self" (this copy), which only works in an object\'s own events. Change those lines to an object, or insert the template into an object\'s events instead (Edit object events).');
  }
  if (result.notes.length) alertDialog(result.notes.join('\n\n'), { title: 'Almost done' });
  return result;
}

/** True when a template's rows use "Self" (only meaningful in an object's own events). */
function templateUsesSelf(tpl) {
  let uses = false;
  const selfText = /([(,]\s*)"self"(?=\s*[,)])/i;
  walkEvents(tpl.events || [], (it) => {
    if (uses || it.type !== 'event') return;
    for (const line of [...(it.conditions || []), ...(it.actions || [])]) {
      if (line.objectId === ops.SELF_REF) uses = true;
      for (const v of Object.values(line.params || {})) {
        if (v === ops.SELF_REF || (typeof v === 'string' && (/^self$/i.test(v) || selfText.test(v)))) uses = true;
      }
    }
  });
  return uses;
}

// ---------------------------------------------------------------- library manager
async function importFlow() {
  const files = await pickFiles({ accept: '.json,application/json', multiple: true });
  if (!files.length) return;
  const lib = templateLibrary();
  let added = 0;
  let skipped = 0;
  const problems = [];
  for (const file of files) {
    try {
      const r = lib.importText(await readFileAs(file, 'text'));
      added += r.added.length;
      skipped += r.skipped;
    } catch (e) {
      problems.push(`${file.name}: ${e.message}`);
    }
  }
  if (problems.length) alertDialog(problems.join('\n'), { title: 'Some files could not be imported' });
  app.status(`Imported ${plural(added, 'template')}${skipped ? ` (${skipped} already here)` : ''}.`);
}

function exportOne(t) {
  const text = templateLibrary().exportText(t.id);
  if (text) downloadBlob(text, safeFileName(t.name, TEMPLATE_EXT), 'application/json');
}

/** The template library: rename, describe, delete, export, import, insert. */
export function openTemplateManager() {
  const lib = templateLibrary();
  const listEl = h('div', { class: 'tpl-lib-list' });
  let dlg = null;
  const render = () => {
    clear(listEl);
    const list = lib.list();
    if (!list.length) listEl.appendChild(h('p', { class: 'muted pad' }, 'No templates yet. Right-click a group in the event editor and choose "Save as template...".'));
    for (const t of list) {
      const act = (label, ic, action, run, extra = {}) => h('button', { class: ['btn small', extra.danger && 'danger'], type: 'button', title: extra.title || label, dataset: { action }, onclick: run }, ic ? icon(ic, 13) : null, label);
      listEl.appendChild(h('div', { class: 'tpl-lib-item', dataset: { templateId: t.id } },
        h('div', { class: 'tpl-lib-head' }, icon('template', 16), h('b', { class: 'tpl-lib-name' }, t.name)),
        h('div', { class: 'hint' }, statsText(t)),
        t.description ? h('div', { class: 'tpl-lib-desc' }, t.description) : null,
        h('div', { class: 'tpl-lib-actions' },
          act('Insert', 'plus', 'insert', () => {
            if (!app.project) return;
            dlg.close();
            insertTemplateFlow({ templateId: t.id, afterId: EVENT_VIEWS.has(app.view) ? ops.selection.anchor : null });
          }, { title: 'Insert into the frame you are editing' }),
          act('Rename', 'pencil', 'rename', async () => {
            const n = await promptDialog('Rename template', { label: 'Template name', value: t.name, validate: (v) => (v.trim() ? null : 'Please type a name.') });
            if (n !== null) lib.update(t.id, { name: n });
          }),
          act('Description', 'comment', 'describe', async () => {
            const d = await promptDialog('Template description', { label: 'What it does and how to use it', value: t.description, multiline: true });
            if (d !== null) lib.update(t.id, { description: d.trim() });
          }),
          act('Export', 'export', 'export', () => exportOne(t), { title: `Download as a ${TEMPLATE_EXT} file` }),
          act('Delete', 'trash', 'delete', async () => {
            if (await confirmDialog(`Delete the template "${t.name}" from this browser's library? Projects that already use its rows keep them.`, { title: 'Delete template', okLabel: 'Delete', danger: true })) lib.remove(t.id);
          }, { danger: true })),
        rowsPreview(t)));
    }
    restoreBtn.classList.toggle('hidden', lib.hasExample());
  };
  const restoreBtn = h('button', { class: 'btn small', type: 'button', dataset: { action: 'restore-example' }, onclick: () => lib.restoreExample() }, icon('sparkle', 13), 'Add the examples back');
  const top = h('div', { class: 'row tpl-lib-top' },
    h('button', { class: 'btn small', type: 'button', dataset: { action: 'import' }, onclick: importFlow }, icon('open', 13), 'Import...'),
    h('button', { class: 'btn small', type: 'button', dataset: { action: 'export-all' }, onclick: () => downloadBlob(lib.exportAllText(), 'eventide-templates.eventide-template.json', 'application/json') }, icon('export', 13), 'Export all'),
    restoreBtn,
    h('span', { class: 'spacer' }),
    h('span', { class: 'hint' }, 'Saved in this browser, for every project.'));
  const off = lib.onChange(render);
  dlg = openDialog({
    title: 'Template library',
    width: 640,
    className: 'tpl-manager-dlg',
    content: h('div', { class: 'tpl-lib' }, top, listEl),
    buttons: [{ label: 'Close', primary: true }],
    onClose: () => off(),
  });
  render();
  return dlg;
}

// ---------------------------------------------------------------- commands and services
const inEventView = () => !!app.project && EVENT_VIEWS.has(app.view);
app.registerCommand({ id: 'templates.insert', label: 'Insert event template...', icon: 'template', enabled: () => !!app.project, run: () => insertTemplateFlow({ afterId: inEventView() ? ops.selection.anchor : null }) });
app.registerCommand({ id: 'templates.save', label: 'Save selected rows as template...', icon: 'template', enabled: () => inEventView() && ops.selection.ids.size > 0, run: () => saveTemplateFlow() });
app.registerCommand({ id: 'templates.library', label: 'Template library...', icon: 'folder', run: () => openTemplateManager() });
app.provide('saveTemplate', (ids) => saveTemplateFlow(ids));
app.provide('insertTemplate', (opts) => insertTemplateFlow(opts || {}));
app.provide('templateLibrary', () => openTemplateManager());

// For the smoke test.
if (typeof window !== 'undefined') window.__eventideTemplates = { library: templateLibrary, save: saveTemplateFlow, insert: insertTemplateFlow, manager: openTemplateManager };
