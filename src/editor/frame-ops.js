// Frame operations shared by the storyboard and the workspace panel.
import { app } from './app.js';
import { promptDialog, confirmDialog } from './ui/dialogs.js';
import { uid, deepClone, walkEvents } from '../runtime/util.js';

export async function renameFrame(index) {
  const f = app.project.frames[index];
  if (!f) return;
  const name = await promptDialog('Rename frame', {
    label: 'Frame name',
    value: f.name,
    validate: (v) => (!v.trim() ? 'Please type a name.' : app.project.frames.some((o, i) => i !== index && o.name.toLowerCase() === v.trim().toLowerCase()) ? 'Another frame already has that name.' : null),
  });
  if (name === null || name.trim() === f.name) return;
  app.commit('Rename frame', (p) => {
    p.frames[index].name = name.trim();
  });
}

/** Copy a frame with fresh ids for the frame, its layers, instances and events. */
export function duplicateFrame(index) {
  const src = app.project.frames[index];
  if (!src) return null;
  const copy = deepClone(src);
  copy.id = uid('frm');
  copy.name = app.uniqueFrameName(`${src.name} copy`.replace(/ \d+$/, ''));
  for (const l of copy.layers) l.id = uid('lay');
  for (const i of copy.instances) i.id = uid('ins');
  const groupIds = new Map();
  walkEvents(copy.events, (item) => {
    const old = item.id;
    item.id = uid(item.type === 'group' ? 'grp' : item.type === 'comment' ? 'cmt' : 'evt');
    if (item.type === 'group') groupIds.set(old, item.id);
  });
  // Conditions/actions that name a group (activate, deactivate, is active) follow the new group ids.
  walkEvents(copy.events, (item) => {
    for (const c of item.conditions || []) {
      c.id = uid('cnd');
      if (c.params && groupIds.has(c.params.group)) c.params.group = groupIds.get(c.params.group);
    }
    for (const a of item.actions || []) {
      a.id = uid('act');
      if (a.params && groupIds.has(a.params.group)) a.params.group = groupIds.get(a.params.group);
    }
  });
  app.commit('Duplicate frame', (p) => {
    p.frames.splice(index + 1, 0, copy);
  });
  app.setFrame(index + 1);
  return copy;
}

export async function deleteFrame(index) {
  const p = app.project;
  if (p.frames.length <= 1) {
    app.status('A project needs at least one frame', 'warn');
    return false;
  }
  const f = p.frames[index];
  const ok = await confirmDialog(`Delete the frame "${f.name}" with its ${f.instances.length} placed object${f.instances.length === 1 ? '' : 's'} and its events? You can undo this.`, {
    title: 'Delete frame', okLabel: 'Delete', danger: true,
  });
  if (!ok) return false;
  const cur = app.frameIndex;
  app.commit('Delete frame', (proj) => {
    proj.frames.splice(index, 1);
  });
  app.frameIndex = -1;
  app.setFrame(Math.min(cur > index ? cur - 1 : cur, app.project.frames.length - 1));
  return true;
}

export function moveFrame(from, to) {
  const p = app.project;
  if (to < 0 || to >= p.frames.length || from === to) return;
  const current = app.frame;
  app.commit('Reorder frames', (proj) => {
    const [f] = proj.frames.splice(from, 1);
    proj.frames.splice(to, 0, f);
  });
  const ni = app.project.frames.findIndex((f) => f.id === current.id);
  app.frameIndex = -1;
  app.setFrame(ni);
}

export function newFrameAt(index) {
  const f = app.addFrame(null, index);
  app.setFrame(app.project.frames.indexOf(f));
  return f;
}
