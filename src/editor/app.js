// The editor's central state: the open project, current frame/view, selection, undo history, commands,
// and registries for views, panels and services. Every editor module talks to this one `app` object.
import {
  registry, normalizeProject, newProject, newFrame, PROJECT_FORMAT,
} from '../runtime/index.js';
import { loadImageEl } from './dom.js';

const HISTORY_LIMIT = 200;

class Emitter {
  constructor() {
    this.handlers = new Map();
  }

  on(evt, fn) {
    if (!this.handlers.has(evt)) this.handlers.set(evt, new Set());
    this.handlers.get(evt).add(fn);
    return () => this.handlers.get(evt).delete(fn);
  }

  emit(evt, data) {
    const set = this.handlers.get(evt);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(data);
      } catch (e) {
        console.error(`[eventide] handler for "${evt}" failed`, e);
      }
    }
  }
}

/**
 * Events emitted by `app`:
 *  'project'   any change to the project document ({ label })        -> re-render what shows project data
 *  'load'      a different project was opened
 *  'frame'     the current frame index changed
 *  'view'      the center view changed ({ id })
 *  'selection' the selection changed
 *  'images'    a picture finished loading into app.images (redraw canvases)
 *  'prefs'     preferences (theme, shortcuts, layout) changed
 *  'status'    status bar text ({ text, kind })
 *  'history'   undo/redo availability changed
 */
class App extends Emitter {
  constructor() {
    super();
    this.registry = registry;
    this.project = null;
    this.fileName = null;
    this.frameIndex = 0;
    this.view = 'storyboard';
    /**
     * selection.kind: 'app' | 'frame' | 'object' | 'instances' | 'layer' | null
     *  - instances: ids of frame instances (current frame); objectId: the def being edited in the library
     */
    this.selection = { kind: 'app', instances: [], objectId: null, layer: 0 };
    this.history = [];
    this.future = [];
    this.lastMerge = null;
    this.dirty = false;
    this.images = new Map(); // image asset id -> HTMLImageElement (for canvases and runtime render)
    this.commands = new Map();
    this.views = new Map();
    this.panels = new Map();
    this.services = {};
    this.clipboard = null; // { kind: 'instances'|'events'|..., data }
  }

  // ---------------------------------------------------------------- project lifecycle
  get frame() {
    return this.project ? this.project.frames[this.frameIndex] || this.project.frames[0] : null;
  }

  loadProject(p, { fileName = null, keepView = false, origin = null } = {}) {
    const proj = normalizeProject(p);
    this.project = proj;
    this.fileName = fileName;
    // Where the project came from and where Save puts it: { file: token of the remembered file handle,
    // server: { id, updated, name } of the copy on the server, share: id of its shared link }.
    this.origin = origin && typeof origin === 'object' ? { ...origin } : {};
    this.frameIndex = 0;
    this.history = [];
    this.future = [];
    this.lastMerge = null;
    this.dirty = false;
    this.selection = { kind: 'app', instances: [], objectId: null, layer: 0 };
    this.images.clear();
    this.syncImages();
    this.snapshot();
    if (!keepView) this.view = proj.frames.length > 1 ? 'storyboard' : 'frame';
    this.emit('load', proj);
    this.emit('frame', this.frameIndex);
    this.emit('view', { id: this.view });
    this.emit('selection', this.selection);
    this.emit('project', { label: 'load' });
    this.emit('history');
  }

  newProject(name = 'Untitled') {
    const p = newProject(name);
    this.loadProject(p);
    this.setView('frame');
  }

  /** Load pictures for every image asset not yet in app.images; emits 'images' as each arrives. */
  syncImages() {
    if (!this.project) return;
    for (const asset of Object.values(this.project.assets.images)) {
      if (this.images.has(asset.id) || !asset.data) continue;
      this.images.set(asset.id, null);
      loadImageEl(asset.data).then((img) => {
        if (!img || !this.project || !this.project.assets.images[asset.id]) return;
        this.images.set(asset.id, img);
        this.emit('images', asset.id);
      });
    }
  }

  /** Add a picture to the project's assets. Pictures are never edited in place; edits add a new one. */
  addImage(name, w, h, data) {
    const id = `img_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    this.project.assets.images[id] = { id, name, w, h, data };
    this.syncImages();
    this.markDirty();
    return id;
  }

  /** Sounds behave like pictures: stored in assets, changed through commit() for undo. */
  markDirty() {
    this.dirty = true;
    this.emit('dirty', true);
  }

  // ---------------------------------------------------------------- undo / redo
  // History snapshots hold the whole document except picture data (pictures are immutable assets).
  serialize() {
    const { assets, ...rest } = this.project;
    return JSON.stringify({ ...rest, sounds: assets.sounds });
  }

  snapshot() {
    this.history.push({ json: this.serialize(), frameIndex: this.frameIndex, label: 'start' });
  }

  /** Load a history entry's document. `frameIndex` is the frame to show (the one where the undone/redone edit happened). */
  restore(entry, frameIndex = entry.frameIndex) {
    const data = JSON.parse(entry.json);
    const sounds = data.sounds;
    delete data.sounds;
    data.assets = { images: this.project.assets.images, sounds: sounds || {} };
    this.project = data;
    this.frameIndex = Math.max(0, Math.min(frameIndex, this.project.frames.length - 1));
    this.selection = { ...this.selection, instances: this.selection.instances.filter((id) => this.frame.instances.some((i) => i.id === id)) };
    if (this.selection.objectId && !this.project.objects[this.selection.objectId]) this.selection.objectId = null;
    this.markDirty();
    this.emit('frame', this.frameIndex);
    this.emit('project', { label: entry.label, undo: true });
    this.emit('selection', this.selection);
    this.emit('history');
  }

  /**
   * Change the project. `mutate(project)` edits it in place. Consecutive commits with the same `merge` key
   * within 1.5 s collapse into one undo step (typing in a field, dragging).
   */
  commit(label, mutate, { merge = null, silent = false } = {}) {
    if (!this.project) return;
    const result = mutate ? mutate(this.project) : undefined;
    const entry = { json: this.serialize(), frameIndex: this.frameIndex, label };
    const now = Date.now();
    if (merge && this.lastMerge && this.lastMerge.key === merge && now - this.lastMerge.t < 1500 && this.history.length > 1) {
      this.history[this.history.length - 1] = entry;
    } else {
      this.history.push(entry);
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }
    this.lastMerge = merge ? { key: merge, t: now } : null;
    this.future = [];
    this.markDirty();
    if (!silent) this.emit('project', { label });
    this.emit('history');
    return result;
  }

  get canUndo() {
    return this.history.length > 1;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  undo() {
    if (!this.canUndo) return;
    const cur = this.history.pop();
    this.future.push(cur);
    this.lastMerge = null;
    this.restore(this.history[this.history.length - 1], cur.frameIndex);
    this.status(`Undo: ${cur.label}`);
  }

  redo() {
    if (!this.canRedo) return;
    const next = this.future.pop();
    this.history.push(next);
    this.lastMerge = null;
    this.restore(next);
    this.status(`Redo: ${next.label}`);
  }

  // ---------------------------------------------------------------- navigation and selection
  setFrame(index) {
    if (!this.project) return;
    const i = Math.max(0, Math.min(this.project.frames.length - 1, index));
    if (i === this.frameIndex && this.frame) return;
    this.frameIndex = i;
    this.selection = { kind: 'frame', instances: [], objectId: null, layer: 0 };
    this.emit('frame', i);
    this.emit('selection', this.selection);
  }

  setView(id) {
    if (!this.views.has(id)) return;
    this.view = id;
    this.emit('view', { id });
  }

  /** Merge a partial selection: select({ kind: 'instances', instances: [...] }). */
  select(sel) {
    this.selection = { ...this.selection, ...sel };
    if (sel.kind === 'object' && sel.objectId === undefined) this.selection.objectId = null;
    this.emit('selection', this.selection);
  }

  selectedInstances() {
    const f = this.frame;
    if (!f) return [];
    const ids = new Set(this.selection.instances);
    return f.instances.filter((i) => ids.has(i.id));
  }

  // ---------------------------------------------------------------- registries
  /**
   * A center view (Storyboard, Frame editor, Event grid, Event list).
   * def: { id, title, icon, order, mount(container) -> { unmount?(), command?(id) -> bool, refresh?() } }
   */
  registerView(def) {
    this.views.set(def.id, { order: 50, ...def });
  }

  /**
   * A dockable side panel. def: { id, title, icon, column: 'left'|'right', order, mount(container) -> { unmount?() } }
   */
  registerPanel(def) {
    this.panels.set(def.id, { column: 'right', order: 50, ...def });
  }

  /**
   * A command for menus, toolbar buttons and keyboard shortcuts.
   * def: { id, label, keys: 'Ctrl+S' (default shortcut), icon, run(), enabled?() }
   * "Ctrl" means Ctrl on Linux/Windows and Cmd on macOS.
   */
  registerCommand(def) {
    this.commands.set(def.id, def);
  }

  run(id, ...args) {
    // The active view gets the first chance (copy/paste/delete/select-all are view specific).
    if (this.activeView && this.activeView.command && this.activeView.command(id, ...args)) return true;
    const c = this.commands.get(id);
    if (!c) return false;
    if (c.enabled && !c.enabled()) return false;
    c.run(...args);
    return true;
  }

  /** Named services other modules provide: openSpriteEditor(defId), openSoundLibrary(), preview(frameIndex), ... */
  provide(name, fn) {
    this.services[name] = fn;
  }

  call(name, ...args) {
    const fn = this.services[name];
    if (!fn) {
      this.status(`"${name}" is not available`, 'error');
      return undefined;
    }
    return fn(...args);
  }

  status(text, kind = 'info') {
    this.emit('status', { text, kind });
  }

  // ---------------------------------------------------------------- helpers for views
  objectDef(id) {
    return this.project ? this.project.objects[id] : null;
  }

  objectType(defOrType) {
    const t = typeof defOrType === 'string' ? defOrType : defOrType && defOrType.type;
    return registry.objectTypes.get(t);
  }

  /** Unique object name: "Hero", "Hero 2", ... */
  uniqueObjectName(base) {
    const names = new Set(Object.values(this.project.objects).map((o) => o.name.toLowerCase()));
    for (const g of this.project.objectGroups || []) names.add(String(g.name).toLowerCase()); // object groups share the name space
    names.add('self'); // kept for object events ("this copy")
    if (!names.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) if (!names.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  }

  uniqueFrameName(base = 'Frame') {
    const names = new Set(this.project.frames.map((f) => f.name.toLowerCase()));
    for (let n = this.project.frames.length + 1; ; n++) if (!names.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  }

  addFrame(name, at = this.project.frames.length) {
    return this.commit('Add frame', (p) => {
      const f = newFrame(name || this.uniqueFrameName(), p.settings);
      p.frames.splice(at, 0, f);
      return f;
    });
  }
}

export const app = new App();
export { PROJECT_FORMAT };

// Expose for debugging and for the headless smoke test.
if (typeof window !== 'undefined') window.__eventide = app;
