// Pickers for the event editors: which object (or system target), which condition, which action.
import { app } from '../app.js';
import { chooseDialog } from '../ui/dialogs.js';
import { registry, SYSTEM_TARGETS } from '../../runtime/index.js';
import { frameColumns, otherEventObjects, targetIcon, systemIconName } from './columns.js';
import { targetKind, targetName, isSystemTarget } from './describe.js';
import { GROUP_KIND, objectGroupList, defFitsGroup, groupLabel as objectGroupLabel, groupMemberDefs, getObjectGroup } from '../object-groups.js';
import { sheet, sheetOwner, SELF_REF } from './sheet.js';

// Lines that make no sense for one copy: "Self" is always exactly one copy.
const NOT_FOR_SELF = new Set(['count', 'pick_random']);

/**
 * Choose the object (or system target) a new condition/action belongs to.
 * Resolves to an object id or system target id, or null.
 */
export function pickTarget(kind = 'condition', frame = sheet()) {
  const p = app.project;
  const items = [];
  const owner = frame && frame.isObjectSheet ? p.objects[frame.ownerId] : null;
  for (const t of SYSTEM_TARGETS.filter((x) => !x.hidden)) {
    const n = kind === 'condition' ? registry.conditionsFor(t.id).length : registry.actionsFor(t.id).length;
    if (!n) continue;
    items.push({ id: t.id, label: t.name, hint: t.hint, icon: systemIconName(t), group: 'System' });
  }
  if (owner) items.push({ id: SELF_REF, label: 'Self', hint: `The ${owner.name} copy running these events`, icon: targetIcon(SELF_REF, 16), group: `This object (${owner.name})` });
  for (const c of frameColumns(p, frame).filter((x) => x.kind === 'object')) {
    items.push({ id: c.id, label: c.name, hint: c.hint, icon: targetIcon(c.id, 16), group: owner ? 'Objects used here' : 'Objects in this frame' });
  }
  for (const d of otherEventObjects(p, frame)) {
    const t = app.objectType(d);
    items.push({ id: d.id, label: d.name, hint: t ? t.name : d.type, icon: targetIcon(d.id, 16), group: 'Other objects' });
  }
  for (const g of objectGroupList(p)) {
    const members = groupMemberDefs(p, g.id).map((d) => d.name);
    const hint = members.length ? `Object group: ${members.slice(0, 4).join(', ')}${members.length > 4 ? ` and ${members.length - 4} more` : ''}` : 'Object group (no objects in it yet)';
    items.push({ id: g.id, label: objectGroupLabel(g), hint, icon: targetIcon(g.id, 16), group: 'Object groups' });
  }
  return chooseDialog(kind === 'condition' ? 'New condition: which object?' : 'New action: which object?', items, {
    width: 440, placeholder: 'Type to filter objects', emptyText: 'No objects match.',
  });
}

/** Does a condition/action definition fit this object (type, and movement when the def needs one)? */
export function defFitsTarget(def, objectId) {
  if (isSystemTarget(objectId)) return registry.appliesTo(def, objectId);
  if (objectId === SELF_REF) {
    const owner = sheetOwner();
    if (!owner || NOT_FOR_SELF.has(def.code)) return false;
    objectId = owner.id;
  }
  if (getObjectGroup(app.project, objectId)) return defFitsGroup(app.project, def, objectId);
  const obj = app.project.objects[objectId];
  if (!obj || !registry.appliesTo(def, obj.type)) return false;
  if (def.movement && !(obj.movement && obj.movement.type === def.movement)) return false;
  return true;
}

function groupLabel(def, objectId) {
  if (def.category) return def.category;
  if (isSystemTarget(objectId)) return targetName(app.project, objectId);
  if (def.movement) {
    const m = registry.movements.get(def.movement);
    return `${m ? m.name : def.movement} movement`;
  }
  if (Array.isArray(def.target)) {
    const t = registry.objectTypes.get(def.target[0]);
    return `${def.target.length === 1 && t ? t.name : 'Special'} objects`;
  }
  return 'Any object';
}

function pickFrom(title, defs, objectId) {
  const order = new Map();
  const items = defs
    .filter((d) => defFitsTarget(d, objectId))
    .map((d) => ({ id: d.code, label: d.name, hint: d.help || '', group: groupLabel(d, objectId) }));
  items.forEach((it) => {
    if (!order.has(it.group)) order.set(it.group, order.size);
  });
  // Type-specific groups first, then the general ones.
  const rank = (g) => (/^Any object$/.test(g) ? 100 : order.get(g));
  items.sort((a, b) => rank(a.group) - rank(b.group));
  return chooseDialog(title, items, { width: 480, placeholder: 'Type to filter', emptyText: 'Nothing fits this object.' });
}

/** Conditions (or actions) offered for a target. A group gets every one that fits all of its objects. */
function defsFor(list, kind) {
  if (kind === GROUP_KIND) return [...list.values()].filter((d) => !d.hidden);
  return [...list.values()].filter((d) => !d.hidden && registry.appliesTo(d, kind));
}

export function pickCondition(objectId) {
  const kind = targetKind(app.project, objectId);
  if (!kind) return Promise.resolve(null);
  return pickFrom(`Condition for ${targetName(app.project, objectId)}`, defsFor(registry.conditions, kind), objectId);
}

export function pickAction(objectId) {
  const kind = targetKind(app.project, objectId);
  if (!kind) return Promise.resolve(null);
  return pickFrom(`Action for ${targetName(app.project, objectId)}`, defsFor(registry.actions, kind), objectId);
}
