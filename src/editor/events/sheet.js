// Which event list the event editor shows: the current frame's events, or one object's own events
// ("object events", run once per copy with "Self" meaning that copy). Both views and every event edit go
// through sheet() and commitSheet(), so the same editing code works on either list.
import { app } from '../app.js';
import { SELF_REF } from '../../runtime/index.js';
import { setSelfOwner } from './describe.js';

export { SELF_REF };

/** objectId: the object whose own events are shown, or null for the current frame's events. */
export const sheetState = { objectId: null };

/** The object whose own events the editor shows, or null (frame events, or the object was deleted). */
export function sheetOwner() {
  const id = sheetState.objectId;
  return id && app.project ? app.project.objects[id] || null : null;
}

export function isObjectSheet() {
  return !!sheetOwner();
}

/**
 * A read-only stand-in for an object's own events, shaped like a frame so column and picker code can use it:
 * { isObjectSheet, id, ownerId, name, events, extraObjects, instances: [] }.
 */
export function objectSheetView(def) {
  return {
    isObjectSheet: true,
    id: def.id,
    ownerId: def.id,
    name: `${def.name} events`,
    ownerName: def.name,
    events: Array.isArray(def.events) ? def.events : [],
    extraObjects: def.extraObjects,
    instances: [],
    layers: [],
  };
}

/** What the event editor shows right now: the current frame, or a view of an object's own events. */
export function sheet() {
  const def = sheetOwner();
  if (def) return objectSheetView(def);
  if (sheetState.objectId) {
    // The object went away (deleted, or an undo removed it): fall back to the frame's events.
    sheetState.objectId = null;
    setSelfOwner(null);
  }
  return app.frame;
}

/** Show an object's own events (objectId) or the current frame's events (null) in the event editor. */
export function setSheet(objectId) {
  const id = objectId && app.project && app.project.objects[objectId] ? objectId : null;
  if (id === sheetState.objectId) return;
  sheetState.objectId = id;
  setSelfOwner(id ? app.project.objects[id] : null);
  app.emit('sheet', { objectId: id });
}

/**
 * Commit a change to the shown event list. fn(holder, project): holder is the frame, or the object
 * definition itself (it has .events and .extraObjects like a frame). An object's empty sheet is removed again
 * so projects that never use object events keep the same file.
 */
export function commitSheet(label, fn, opts) {
  const objectId = sheetOwner() ? sheetState.objectId : null;
  return app.commit(label, (p) => {
    if (!objectId) return fn(p.frames[app.frameIndex], p);
    const def = p.objects[objectId];
    if (!def) return undefined;
    if (!Array.isArray(def.events)) def.events = [];
    try {
      return fn(def, p);
    } finally {
      tidyObjectSheet(def);
    }
  }, opts);
}

/** Drop an object's empty event list and column list (absent means empty). */
export function tidyObjectSheet(def) {
  if (Array.isArray(def.events) && !def.events.length) delete def.events;
  if (def.extraObjects !== undefined && (!Array.isArray(def.extraObjects) || !def.extraObjects.length)) delete def.extraObjects;
}

/**
 * Open an object's own events in the event editor (the grid, or the list if that is the open view).
 * Offered as the app service 'editObjectEvents' for Properties, the Objects list and the frame editor's menu.
 */
export function editObjectEvents(objectId) {
  const def = objectId && app.project ? app.project.objects[objectId] : null;
  if (!def) {
    app.status('That object no longer exists', 'error');
    return false;
  }
  if (app.view !== 'events' && app.view !== 'eventlist') app.setView('events');
  setSheet(def.id);
  app.status(`Editing "${def.name}" events: they run once for each ${def.name}, and "Self" means that copy.`);
  return true;
}
app.provide('editObjectEvents', editObjectEvents);

// Keep "Self" naming in step with the shown sheet after undo/redo or a project load.
app.on('load', () => {
  sheetState.objectId = null;
  setSelfOwner(null);
});
app.on('project', () => {
  if (sheetState.objectId && !sheetOwner()) {
    sheetState.objectId = null;
    setSelfOwner(null);
    app.emit('sheet', { objectId: null });
  } else setSelfOwner(sheetOwner());
});
