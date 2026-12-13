// The Eventide runtime: loads a frame, steps movements and animations, evaluates the event list and keeps
// per-instance state. It never touches the DOM; the player (player.js) adds rendering, input and audio.
import { registry as defaultRegistry } from './registry.js';
import { compile, evaluate, toNum } from './expr.js';
import { makeRng, clamp, closestName } from './util.js';
import { GamepadInput } from './gamepad.js';

const LOOP_LIMIT = 100000; // turns one "Start a loop" may run, so a typo can't freeze the game

export class InputState {
  constructor() {
    this.down = new Set();
    this.pressed = new Set();
    this.released = new Set();
    this.buttons = new Set();
    this.clicks = [];
    this.mouse = { x: 0, y: 0, inside: false };
    this.gamepads = new GamepadInput(); // polled once per tick by the runtime
  }
  keyDown(code) {
    if (!this.down.has(code)) {
      this.down.add(code);
      this.pressed.add(code);
    }
  }
  keyUp(code) {
    if (this.down.delete(code)) this.released.add(code);
  }
  mouseMove(x, y) {
    this.mouse.x = x;
    this.mouse.y = y;
    this.mouse.inside = true;
  }
  mouseDown(button = 'left') {
    this.buttons.add(button);
    this.clicks.push({ button, double: false, x: this.mouse.x, y: this.mouse.y });
  }
  mouseUp(button = 'left') {
    this.buttons.delete(button);
  }
  doubleClick(button = 'left') {
    this.clicks.push({ button, double: true, x: this.mouse.x, y: this.mouse.y });
  }
  endTick() {
    this.pressed.clear();
    this.released.clear();
    this.clicks.length = 0;
  }
  releaseAll() {
    for (const k of this.down) this.released.add(k);
    this.down.clear();
    this.buttons.clear();
  }
}

/** Per-event scratch state: which instances of each object the conditions picked (the "selection"). */
export class EventContext {
  constructor(rt, ev) {
    this.rt = rt;
    this.ev = ev;
    this.sol = new Map();
    this.current = new Map();
    this.createdFor = new Map();
    const ctx = this;
    this.env = {
      call: (name, args) => rt.callExpression(name, args, ctx),
      ident: (name) => rt.identExpression(name, ctx),
    };
  }
  /**
   * Selected (or all) live instances of an object. An object group has no selection of its own: it is the
   * selections of its member objects put together, so picking through the group also picks the members.
   */
  get(defId) {
    const g = this.rt.objectGroup(defId);
    if (g) {
      const out = [];
      for (const m of g.members) for (const i of this.get(m)) out.push(i);
      return out;
    }
    const s = this.sol.get(defId);
    return (s || this.rt.instancesOf(defId)).filter((i) => !i.dead);
  }
  set(defId, list) {
    const g = this.rt.objectGroup(defId);
    if (g) {
      for (const m of g.members) this.sol.set(m, list.filter((i) => i.defId === m));
      return;
    }
    this.sol.set(defId, list);
  }
  filter(defId, pred) {
    const list = this.get(defId).filter(pred);
    this.set(defId, list);
    return list.length > 0;
  }
  /**
   * Make `inst` the instance expressions mean while a condition tests it or an action runs on it. When the
   * line belongs to an object group, the instance also stands for its own object. Returns an undo function.
   */
  enter(objectId, inst) {
    this.current.set(objectId, inst);
    const alias = inst.defId !== objectId && !this.current.has(inst.defId);
    if (alias) this.current.set(inst.defId, inst);
    return alias;
  }
  leave(objectId, inst, alias) {
    this.current.delete(objectId);
    if (alias) this.current.delete(inst.defId);
  }
  /** Objects created by one action become the selection for the actions after it. */
  noteCreated(defId, inst, actionId) {
    if (this.createdFor.get(defId) !== actionId) {
      this.createdFor.set(defId, actionId);
      this.sol.set(defId, []);
    }
    this.sol.get(defId).push(inst);
  }
}

let instanceSerial = 0;

export class Runtime {
  /**
   * @param {object} project Eventide project document
   * @param {object} opts { registry, seed, gamepads: () => pads (defaults to navigator.getGamepads),
   *   hooks: { sound, stopSounds, end, frameChanged, log } }
   */
  constructor(project, opts = {}) {
    this.project = project;
    this.registry = opts.registry || defaultRegistry;
    this.rng = makeRng(opts.seed ?? (Date.now() & 0xffffffff));
    this.hooks = opts.hooks || {};
    this.input = new InputState();
    if (opts.gamepads) this.input.gamepads.source = opts.gamepads; // tests pass a mock of navigator.getGamepads
    this.images = opts.images || new Map(); // image id -> drawable (player fills this)
    this.masks = opts.masks || new Map(); // image id -> { w, h, data: Uint8Array } for fine collisions
    this.fps = project.settings.fps || 60;
    this.dt = 1 / this.fps;
    this.width = project.settings.width;
    this.height = project.settings.height;
    this.persist = new Map(); // counters that keep their value between frames
    this.ended = false;
    this.paused = false;
    this.errors = new Map();
    this.totalTicks = 0;
    this.resetGlobals();
  }

  resetGlobals() {
    this.globals = new Map();
    this.globalStrings = new Map();
    for (const g of this.project.globals.values) this.globals.set(g.name.toLowerCase(), { name: g.name, value: toNum(g.value) });
    for (const g of this.project.globals.strings) this.globalStrings.set(g.name.toLowerCase(), { name: g.name, value: String(g.value ?? '') });
    this.persist.clear();
  }

  log(level, msg) {
    if (this.hooks.log) this.hooks.log(level, msg);
  }

  /**
   * Report an error once per distinct message so a broken expression doesn't flood the console.
   * Errors raised while an event runs name the frame and the event number shown in the event editor.
   */
  error(msg) {
    const ev = this.currentEvent;
    const num = ev && this.eventNumbers ? this.eventNumbers.get(ev.id) : null;
    if (num) msg = `${this.frame ? `${this.frame.name}, ` : ''}event ${num}: ${msg}`;
    const n = this.errors.get(msg) || 0;
    this.errors.set(msg, n + 1);
    if (n === 0) this.log('error', msg);
  }

  // ---------------------------------------------------------------- frames

  start(frameIndex = 0) {
    this.ended = false;
    this.loadFrame(frameIndex);
    return this;
  }

  loadFrame(index) {
    const frames = this.project.frames;
    if (index < 0 || index >= frames.length) {
      this.end();
      return;
    }
    // Remember counters that keep their value between frames.
    if (this.instances) {
      for (const inst of this.instances) {
        if (!inst.dead && inst.def.props && inst.def.props.keepValue && inst.value !== undefined) this.persist.set(inst.defId, inst.value);
      }
    }
    this.frameIndex = index;
    this.frame = frames[index];
    this.instances = [];
    this.byDef = new Map();
    this.obstacleList = null;
    this.tick = 0;
    this.frameTick = 0; // like tick, but "Set the timer" does not change it (Start of frame uses it)
    this.time = 0;
    this.zCounter = 0;
    this.pendingFrame = null;
    this.camera = { x: 0, y: 0 };
    this.background = this.frame.background;
    this.groupActive = new Map();
    this.condState = new Map();
    this.eventState = new Map();
    this.collisionSpecs = new Map();
    this.eventNumbers = new Map();
    this.loopEvents = [];
    this.loopStack = [];
    this.loopIndex = new Map();
    this.currentEvent = null;
    this.shake = null;
    this.shakeX = 0;
    this.shakeY = 0;
    this.input.endTick();
    this.defsByName = new Map();
    for (const o of Object.values(this.project.objects)) this.defsByName.set(o.name.toLowerCase(), o);
    this.buildObjectGroups();
    this.scanEvents(this.frame.events);
    for (const fi of this.frame.instances) {
      const def = this.project.objects[fi.objectId];
      if (!def) continue;
      this.createInstance(def, fi.x, fi.y, fi.layer || 0, { w: fi.w, h: fi.h, fromFrame: fi });
    }
    if (this.hooks.frameChanged) this.hooks.frameChanged(this.frame, index);
  }

  scanEvents(items, groups = []) {
    for (const item of items || []) {
      if (item.type === 'group') {
        this.groupActive.set(item.id, item.active !== false);
        this.scanEvents(item.events, [...groups, item]);
      } else if (item.type === 'event') {
        // Same numbering as the event editor: every event in display order, groups included.
        this.eventNumbers.set(item.id, this.eventNumbers.size + 1);
        if (item.conditions.some((c) => c.code === 'on_loop' && !c.disabled)) this.loopEvents.push({ ev: item, groups });
        for (const c of item.conditions) {
          if (c.code === 'collides' && c.params && c.params.other) {
            const key = `${c.objectId}|${c.params.other}`;
            if (!this.collisionSpecs.has(key)) this.collisionSpecs.set(key, { a: c.objectId, b: c.params.other, prev: new Set(), fresh: [] });
          }
        }
      }
    }
  }

  gotoFrame(index) {
    if (index < 0 || index >= this.project.frames.length) {
      this.end();
      return;
    }
    this.pendingFrame = index;
  }

  frameIndexByName(name) {
    const low = String(name).toLowerCase();
    return this.project.frames.findIndex((f) => f.name.toLowerCase() === low);
  }

  end() {
    this.ended = true;
    if (this.hooks.end) this.hooks.end();
  }

  restartApp() {
    this.resetGlobals();
    this.instances = null;
    this.pendingFrame = 0;
  }

  // ---------------------------------------------------------------- instances

  /** A real object definition by id or name (never an object group: use refTarget for "object or group"). */
  defByRef(ref) {
    if (!ref) return null;
    if (typeof ref === 'object') return ref.isGroup ? null : ref;
    return this.project.objects[ref] || this.defsByName.get(String(ref).toLowerCase()) || null;
  }

  // ---------------------------------------------------------------- object groups
  // An object group ("qualifier") is a name for several objects at once. Events refer to it by its id (og_...)
  // wherever they would name an object; expressions use its name. Membership lives on each object (def.groups).

  buildObjectGroups() {
    this.objectGroups = new Map();
    this.objectGroupsByName = new Map();
    for (const g of this.project.objectGroups || []) {
      if (!g || !g.id) continue;
      const entry = { id: g.id, name: String(g.name ?? ''), isGroup: true, members: [] };
      this.objectGroups.set(g.id, entry);
      this.objectGroupsByName.set(entry.name.toLowerCase(), entry);
    }
    for (const o of Object.values(this.project.objects)) {
      for (const gid of o.groups || []) {
        const g = this.objectGroups.get(gid);
        if (g && !g.members.includes(o.id)) g.members.push(o.id);
      }
    }
  }

  /** The object group with this id, or null (also null for ordinary objects). */
  objectGroup(id) {
    return (this.objectGroups && typeof id === 'string' && this.objectGroups.get(id)) || null;
  }

  /** The object ids an event line's object stands for: the members of a group, or the object itself. */
  memberIds(id) {
    const g = this.objectGroup(id);
    return g ? g.members : [id];
  }

  /** An object or an object group, by id or name. Objects win when a group has the same name. */
  refTarget(ref) {
    if (!ref) return null;
    if (typeof ref === 'object') return ref;
    const def = this.project.objects[ref] || this.objectGroup(ref);
    if (def) return def;
    const low = String(ref).toLowerCase();
    const byName = (this.defsByName && this.defsByName.get(low)) || (this.objectGroupsByName && this.objectGroupsByName.get(low));
    if (byName) return byName;
    const m = /^group:\s*(.+)$/.exec(low);
    return (m && this.objectGroupsByName && this.objectGroupsByName.get(m[1].trim())) || null;
  }

  /** Log (once) that an expression or action named an object that doesn't exist, with a likely match. */
  missingObject(ref) {
    const names = [...Object.values(this.project.objects).map((o) => o.name), ...(this.objectGroups ? [...this.objectGroups.values()].map((g) => g.name) : [])];
    const near = closestName(ref, names);
    this.error(`There is no object called "${ref}"${near ? `. Did you mean "${near}"?` : ''}`);
  }

  /** Live instances of an object, or of every member of an object group. */
  instancesOf(defId) {
    const g = this.objectGroup(defId);
    if (g) {
      const out = [];
      for (const m of g.members) {
        const list = this.byDef.get(m);
        if (list) for (const i of list) if (!i.dead) out.push(i);
      }
      return out;
    }
    const list = this.byDef.get(defId);
    return list ? list.filter((i) => !i.dead) : [];
  }

  createInstance(def, x, y, layer = 0, extra = {}) {
    const type = this.registry.objectTypes.get(def.type);
    const inst = {
      uid: ++instanceSerial,
      def,
      defId: def.id,
      type: def.type,
      x: toNum(x),
      y: toNum(y),
      prevX: toNum(x),
      prevY: toNum(y),
      layer: clamp(layer | 0, 0, Math.max(0, this.frame.layers.length - 1)),
      z: ++this.zCounter,
      w: extra.w,
      h: extra.h,
      visible: def.visible !== false,
      alpha: 1,
      angle: 0,
      dir: 0,
      speed: 0,
      values: {},
      strings: {},
      dead: false,
      bornTick: this.tick,
      flags: {},
    };
    for (const [k, v] of Object.entries(def.values || {})) inst.values[k] = toNum(v);
    for (const [k, v] of Object.entries(def.strings || {})) inst.strings[k] = String(v ?? '');
    if (type && type.runtime && type.runtime.create) type.runtime.create(inst, this, extra);
    if (def.props && def.props.keepValue && this.persist.has(def.id)) inst.value = this.persist.get(def.id);
    this.instances.push(inst);
    if (!this.byDef.has(def.id)) this.byDef.set(def.id, []);
    this.byDef.get(def.id).push(inst);
    if (inst.obstacle && inst.obstacle !== 'none') this.obstacleList = null;
    const mv = this.registry.movements.get((def.movement && def.movement.type) || 'static');
    inst.mvType = mv ? mv.type : 'static';
    inst.mvConf = { ...(mv && mv.defaults ? mv.defaults() : {}), ...(def.movement || {}) };
    if (mv && mv.init) mv.init(inst, this);
    return inst;
  }

  destroyInstance(inst) {
    if (inst.dead) return;
    inst.dead = true;
    if (inst.obstacle && inst.obstacle !== 'none') this.obstacleList = null;
  }

  cleanup() {
    if (!this.instances.some((i) => i.dead)) return;
    this.instances = this.instances.filter((i) => !i.dead);
    for (const [k, list] of this.byDef) this.byDef.set(k, list.filter((i) => !i.dead));
  }

  // ---------------------------------------------------------------- geometry

  typeOf(inst) {
    return this.registry.objectTypes.get(inst.type);
  }

  /** Collision box of an instance, optionally placed at (x, y). */
  bounds(inst, x = inst.x, y = inst.y) {
    const t = this.typeOf(inst);
    const b = t && t.runtime && t.runtime.bounds ? t.runtime.bounds(inst, this) : { left: 0, top: 0, w: inst.w || 32, h: inst.h || 32 };
    const left = x + b.left;
    const top = y + b.top;
    return { x1: left, y1: top, x2: left + b.w, y2: top + b.h, mask: b.mask || null, flipX: !!b.flipX };
  }

  static boxesOverlap(a, b) {
    return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
  }

  /** Box test first, then pixel masks when both sides have one. */
  boundsOverlap(a, b) {
    if (!Runtime.boxesOverlap(a, b)) return false;
    // an object scaled down to nothing has no area left to touch anything
    if (a.x2 <= a.x1 || a.y2 <= a.y1 || b.x2 <= b.x1 || b.y2 <= b.y1) return false;
    if (!a.mask && !b.mask) return true;
    const x1 = Math.max(a.x1, b.x1);
    const y1 = Math.max(a.y1, b.y1);
    const x2 = Math.min(a.x2, b.x2);
    const y2 = Math.min(a.y2, b.y2);
    const solidAt = (box, px, py) => {
      if (!box.mask) return true;
      const m = box.mask;
      let mx = Math.floor(((px - box.x1) * m.w) / (box.x2 - box.x1));
      const my = Math.floor(((py - box.y1) * m.h) / (box.y2 - box.y1));
      if (box.flipX) mx = m.w - 1 - mx;
      if (mx < 0 || my < 0 || mx >= m.w || my >= m.h) return false;
      return m.data[my * m.w + mx] !== 0;
    };
    for (let py = Math.floor(y1); py < y2; py++) {
      for (let px = Math.floor(x1); px < x2; px++) {
        const cx = px + 0.5;
        const cy = py + 0.5;
        if (cx < x1 || cy < y1) continue;
        if (solidAt(a, cx, cy) && solidAt(b, cx, cy)) return true;
      }
    }
    return false;
  }

  overlaps(a, b) {
    if (a === b || a.dead || b.dead) return false;
    return this.boundsOverlap(this.bounds(a), this.bounds(b));
  }

  obstacles() {
    if (!this.obstacleList) this.obstacleList = this.instances.filter((i) => !i.dead && i.obstacle && i.obstacle !== 'none');
    return this.obstacleList;
  }

  /**
   * First obstacle the instance would touch at (x, y). kinds: Set of obstacle kinds to test
   * ('obstacle', 'platform', 'ladder').
   */
  obstacleAt(inst, x, y, kinds = SOLID) {
    const box = this.bounds(inst, x, y);
    for (const o of this.obstacles()) {
      if (o === inst || o.dead || !kinds.has(o.obstacle)) continue;
      if (this.boundsOverlap(box, this.bounds(o))) return o;
    }
    return null;
  }

  frameRect() {
    return { x1: 0, y1: 0, x2: this.frame.width, y2: this.frame.height };
  }

  /** Camera: keep the display inside the frame. */
  centerDisplay(x, y) {
    const maxX = Math.max(0, this.frame.width - this.width);
    const maxY = Math.max(0, this.frame.height - this.height);
    this.camera.x = clamp(x - this.width / 2, 0, maxX);
    this.camera.y = clamp(y - this.height / 2, 0, maxY);
  }

  /** Mouse position in frame coordinates (layer scroll 1). */
  mouseWorld() {
    return { x: this.input.mouse.x + this.camera.x, y: this.input.mouse.y + this.camera.y };
  }

  pointInside(inst, px, py) {
    const b = this.bounds(inst);
    return px >= b.x1 && px < b.x2 && py >= b.y1 && py < b.y2;
  }

  // ---------------------------------------------------------------- expressions

  num(src, ctx) {
    if (typeof src === 'number') return src;
    if (src === undefined || src === null || src === '') return 0;
    try {
      return toNum(evaluate(compile(src), (ctx || this.globalCtx()).env));
    } catch (e) {
      this.error(`Expression "${src}": ${e.message}`);
      return 0;
    }
  }

  str(src, ctx) {
    if (src === undefined || src === null) return '';
    if (typeof src === 'number') return String(src);
    if (src === '') return '';
    try {
      const v = evaluate(compile(src), (ctx || this.globalCtx()).env);
      return typeof v === 'number' ? formatNumber(v) : String(v);
    } catch (e) {
      this.error(`Expression "${src}": ${e.message}`);
      return '';
    }
  }

  value(src, ctx) {
    if (typeof src === 'number') return src;
    try {
      return evaluate(compile(src), (ctx || this.globalCtx()).env);
    } catch (e) {
      this.error(`Expression "${src}": ${e.message}`);
      return 0;
    }
  }

  globalCtx() {
    if (!this._globalCtx) this._globalCtx = new EventContext(this, null);
    return this._globalCtx;
  }

  callExpression(name, args, ctx) {
    const def = this.registry.expressions.get(name.toLowerCase());
    if (!def) {
      const near = closestName(name, [...this.registry.expressions.values()].map((e) => e.name));
      throw new Error(`Unknown function ${name}()${near ? `. Did you mean ${near}()?` : ''}`);
    }
    return def.fn(this, ctx, args);
  }

  identExpression(name, ctx) {
    const low = name.toLowerCase();
    if (low === 'pi') return Math.PI;
    if (low === 'true') return 1;
    if (low === 'false') return 0;
    // Bare name of a global value is accepted as a shortcut.
    const g = this.globals.get(low);
    if (g) return g.value;
    const fn = this.registry.expressions.get(low);
    if (fn && fn.noArgs) return fn.fn(this, ctx, []);
    if (fn) throw new Error(`${fn.name} needs brackets: ${fn.name}(${fn.args || ''})`);
    const known = [...[...this.globals.values()].map((g) => g.name), ...[...this.registry.expressions.values()].filter((e) => e.noArgs).map((e) => e.name)];
    const near = closestName(name, known);
    const isObject = (this.defsByName && this.defsByName.has(low)) || (this.objectGroupsByName && this.objectGroupsByName.has(low));
    throw new Error(`Unknown name ${name}${near ? `. Did you mean ${near}?` : ''}${isObject ? `. To use the object, write X("${name}"), Value("${name}", "A") and so on` : ''}`);
  }

  /**
   * The instance an expression like X("Player") means right now. For an object group: the instance the
   * current condition or action is working on, else the first picked member, else the first live member.
   */
  refInstance(ctx, ref) {
    const def = this.refTarget(ref);
    if (!def) {
      if (ref && typeof ref === 'string') this.missingObject(ref);
      return null;
    }
    if (def.isGroup) {
      if (ctx) {
        const cur = ctx.current.get(def.id);
        if (cur && !cur.dead) return cur;
        for (const m of def.members) {
          const c = ctx.current.get(m);
          if (c && !c.dead) return c;
        }
        for (const m of def.members) {
          const sel = ctx.sol.get(m);
          const live = sel && sel.find((i) => !i.dead);
          if (live) return live;
        }
      }
      return this.instancesOf(def.id)[0] || null;
    }
    if (ctx) {
      const cur = ctx.current.get(def.id);
      if (cur && !cur.dead) return cur;
      const sel = ctx.sol.get(def.id);
      if (sel) {
        const live = sel.find((i) => !i.dead);
        if (live) return live;
      }
    }
    const list = this.byDef.get(def.id);
    return list ? list.find((i) => !i.dead) || null : null;
  }

  letterOf(def, ref) {
    const s = String(ref ?? 'A');
    if (/^[A-Za-z]$/.test(s)) return s.toUpperCase();
    const low = s.toLowerCase();
    for (const [k, v] of Object.entries(def.valueNames || {})) if (String(v).toLowerCase() === low) return k;
    return s;
  }

  getGlobal(name) {
    const g = this.globals.get(String(name).toLowerCase());
    return g ? g.value : 0;
  }
  setGlobal(name, value) {
    const key = String(name).toLowerCase();
    const g = this.globals.get(key);
    if (g) g.value = toNum(value);
    else this.globals.set(key, { name: String(name), value: toNum(value) });
  }
  getGlobalString(name) {
    const g = this.globalStrings.get(String(name).toLowerCase());
    return g ? g.value : '';
  }
  setGlobalString(name, value) {
    const key = String(name).toLowerCase();
    const g = this.globalStrings.get(key);
    if (g) g.value = String(value);
    else this.globalStrings.set(key, { name: String(name), value: String(value) });
  }

  random(n) {
    return Math.floor(this.rng() * Math.max(0, n));
  }

  // ---------------------------------------------------------------- the main loop

  /** Advance one fixed tick. */
  step() {
    if (this.ended || this.paused) return;
    this.input.gamepads.poll(); // once per tick, so pressed/released edges line up with the events
    if (this.pendingFrame !== null && this.pendingFrame !== undefined) {
      const idx = this.pendingFrame;
      this.pendingFrame = null;
      this.loadFrame(idx);
      if (this.ended) return;
    }
    this.tick++;
    this.frameTick++;
    this.totalTicks++;
    this.time = this.tick / this.fps;
    const dt = this.dt;

    // 1. Movements and per-type updates.
    for (const inst of this.instances.slice()) {
      if (inst.dead) continue;
      inst.prevX = inst.x;
      inst.prevY = inst.y;
      inst.flags.pathEnd = false;
      inst.flags.animDone = false;
      const mv = this.registry.movements.get(inst.mvType);
      if (mv && mv.step) mv.step(inst, this, dt);
      const t = this.typeOf(inst);
      if (t && t.runtime && t.runtime.update) t.runtime.update(inst, this, dt);
      if (inst.fx) this.stepEffects(inst, dt);
    }
    this.stepShake(dt);

    // 2. Collision bookkeeping (so "collides with" fires once per contact) and frame edges.
    this.updateCollisions();
    this.updateFrameEdges();

    // 3. Events, top to bottom.
    this.runEvents(this.frame.events);

    // 4. Remove destroyed instances, clear one-tick input.
    this.cleanup();
    this.input.endTick();
  }

  // ---------------------------------------------------------------- timed effects (fade, flash, timed destroy, shake)

  /** inst.fx: { fade: { from, to, t, dur, destroy }, flash: { left, interval, t }, life } */
  stepEffects(inst, dt) {
    const fx = inst.fx;
    if (fx.fade) {
      const f = fx.fade;
      f.t += dt;
      const k = f.dur > 0 && f.t < f.dur - 1e-9 ? clamp(f.t / f.dur, 0, 1) : 1;
      inst.alpha = k >= 1 ? f.to : f.from + (f.to - f.from) * k;
      if (k >= 1) {
        fx.fade = null;
        if (f.destroy) this.destroyInstance(inst);
      }
    }
    if (fx.flash) {
      const fl = fx.flash;
      fl.left -= dt;
      fl.t += dt;
      inst.flashHidden = fl.left > 0 && Math.floor(fl.t / fl.interval) % 2 === 1;
      if (fl.left <= 0) {
        fx.flash = null;
        inst.flashHidden = false;
      }
    }
    if (fx.life !== undefined && fx.life !== null) {
      fx.life -= dt;
      if (fx.life <= 1e-9) {
        fx.life = null;
        this.destroyInstance(inst);
      }
    }
  }

  /** Shake the display for `seconds`, up to `strength` pixels each way (a stronger shake wins). */
  startShake(seconds, strength) {
    if (!(seconds > 0) || !(strength > 0)) return;
    if (this.shake && this.shake.strength > strength && this.shake.left > seconds) return;
    this.shake = { left: seconds, strength };
  }

  stepShake(dt) {
    if (!this.shake) return;
    this.shake.left -= dt;
    if (this.shake.left <= 0) {
      this.shake = null;
      this.shakeX = 0;
      this.shakeY = 0;
      return;
    }
    const s = this.shake.strength;
    this.shakeX = Math.round((this.rng() * 2 - 1) * s);
    this.shakeY = Math.round((this.rng() * 2 - 1) * s);
  }

  // ---------------------------------------------------------------- loops

  /** Run every "On loop <name>" event `times` times right now (nested loops are fine). */
  startLoop(name, times) {
    const key = String(name ?? '').toLowerCase();
    let n = Math.floor(Number(times) || 0);
    if (n <= 0) return;
    if (n > LOOP_LIMIT) {
      this.error(`Loop "${name}" asked for ${n} turns; it runs at most ${LOOP_LIMIT}`);
      n = LOOP_LIMIT;
    }
    if (this.loopStack.length >= 32) {
      this.error(`Loop "${name}" starts loops inside itself too deeply (more than 32 levels)`);
      return;
    }
    if (!this.loopEvents.length) {
      this.error(`Loop "${name}" has no "On loop" event in this frame`);
      return;
    }
    const state = { name: key, index: 0, stop: false };
    this.loopStack.push(state);
    try {
      for (let i = 0; i < n && !state.stop && !this.ended; i++) {
        state.index = i;
        this.loopIndex.set(key, i);
        for (const { ev, groups } of this.loopEvents) {
          if (ev.enabled === false || groups.some((g) => this.groupActive.get(g.id) === false)) continue;
          this.runEvent(ev);
          if (state.stop || this.ended) break;
        }
      }
    } finally {
      this.loopStack.pop();
    }
  }

  stopLoop(name) {
    const key = String(name ?? '').toLowerCase();
    for (const s of this.loopStack) if (s.name === key) s.stop = true;
  }

  /** Name of the loop whose "On loop" events are running right now ('' outside loops). */
  currentLoop() {
    const top = this.loopStack[this.loopStack.length - 1];
    return top ? top.name : '';
  }

  updateCollisions() {
    for (const spec of this.collisionSpecs.values()) {
      const now = new Set();
      const fresh = [];
      const as = this.instancesOf(spec.a);
      const bs = spec.b === '#backdrop' ? this.obstacles() : this.instancesOf(spec.b);
      for (const a of as) {
        const ab = this.bounds(a);
        for (const b of bs) {
          if (a === b || b.dead) continue;
          if (this.boundsOverlap(ab, this.bounds(b))) {
            const key = `${a.uid}:${b.uid}`;
            now.add(key);
            if (!spec.prev.has(key)) fresh.push([a, b]);
          }
        }
      }
      spec.prev = now;
      spec.fresh = fresh;
    }
  }

  updateFrameEdges() {
    const fr = this.frameRect();
    for (const inst of this.instances) {
      if (inst.dead) continue;
      const b = this.bounds(inst);
      const partly = b.x1 < fr.x1 || b.y1 < fr.y1 || b.x2 > fr.x2 || b.y2 > fr.y2;
      const fully = b.x2 <= fr.x1 || b.y2 <= fr.y1 || b.x1 >= fr.x2 || b.y1 >= fr.y2;
      inst.flags.leaving = partly && !inst.flags.wasPartly;
      inst.flags.wasPartly = partly;
      inst.flags.outside = fully;
      inst.flags.edgeSides = {
        left: b.x1 < fr.x1, right: b.x2 > fr.x2, top: b.y1 < fr.y1, bottom: b.y2 > fr.y2,
      };
    }
  }

  runEvents(items) {
    // A frame change requested by an action takes effect after the whole list has run this tick.
    for (const item of items) {
      if (item.type === 'group') {
        if (this.groupActive.get(item.id) !== false) this.runEvents(item.events);
      } else if (item.type === 'event' && item.enabled !== false) {
        this.runEvent(item);
      }
      if (this.ended) return;
    }
  }

  runEvent(ev) {
    const outer = this.currentEvent;
    this.currentEvent = ev;
    try {
      return this.runEventBody(ev);
    } finally {
      this.currentEvent = outer;
    }
  }

  runEventBody(ev) {
    const ctx = new EventContext(this, ev);
    let hasOnce = false;
    let restrict = null;
    for (const cond of ev.conditions) {
      if (cond.disabled) continue;
      if (cond.code === 'once') {
        hasOnce = true;
        continue;
      }
      if (cond.code === 'restrict') {
        restrict = cond;
        continue;
      }
      if (!this.evalCondition(cond, ctx)) return false;
    }
    if (hasOnce) {
      const st = this.eventState.get(ev.id) || {};
      // Counted in totalTicks so "Set the timer" (which rewinds tick) cannot re-arm it.
      const fire = st.lastTrue !== this.totalTicks - 1;
      st.lastTrue = this.totalTicks;
      this.eventState.set(ev.id, st);
      if (!fire) return false;
    }
    if (restrict) {
      // "Restrict actions for N seconds": after the actions run, the event waits N seconds before it can run again.
      const wait = Math.max(0, this.num((restrict.params || {}).seconds, ctx)) * this.fps;
      const st = this.condState.get(restrict.id);
      if (st && this.totalTicks - st.at < wait - 1e-6) return false;
      this.condState.set(restrict.id, { at: this.totalTicks });
    }
    for (const act of ev.actions) {
      if (act.disabled) continue;
      this.runAction(act, ctx);
      if (this.ended) break;
    }
    return true;
  }

  evalCondition(cond, ctx) {
    const def = this.registry.conditions.get(cond.code);
    if (!def) {
      this.error(`Unknown condition "${cond.code}"`);
      return false;
    }
    const p = cond.params || {};
    const neg = !!cond.negate;
    try {
      if (def.select) return def.select(this, ctx, cond, p, neg);
      if (def.test) {
        return ctx.filter(cond.objectId, (inst) => {
          const alias = ctx.enter(cond.objectId, inst);
          try {
            return !!def.test(this, inst, p, ctx, cond) !== neg;
          } finally {
            ctx.leave(cond.objectId, inst, alias);
          }
        });
      }
      if (def.eval) return !!def.eval(this, ctx, cond, p) !== neg;
    } catch (e) {
      this.error(`Condition "${def.name}": ${e.message}`);
    }
    return false;
  }

  runAction(act, ctx) {
    const def = this.registry.actions.get(act.code);
    if (!def) {
      this.error(`Unknown action "${act.code}"`);
      return;
    }
    const p = act.params || {};
    try {
      if (def.run) {
        def.run(this, ctx, act, p);
      } else if (def.apply) {
        for (const inst of ctx.get(act.objectId)) {
          if (inst.dead && act.code !== 'destroy') continue;
          const alias = ctx.enter(act.objectId, inst);
          try {
            def.apply(this, inst, p, ctx, act);
          } finally {
            ctx.leave(act.objectId, inst, alias);
          }
        }
      }
    } catch (e) {
      this.error(`Action "${def.name}": ${e.message}`);
    }
  }

  /** Small state snapshot used by the debugger bar and tests. */
  summary() {
    return {
      frame: this.frame ? this.frame.name : null,
      frameIndex: this.frameIndex,
      tick: this.tick,
      time: this.time,
      instances: this.instances ? this.instances.filter((i) => !i.dead).length : 0,
      globals: Object.fromEntries([...this.globals.values()].map((g) => [g.name, g.value])),
      ended: this.ended,
    };
  }
}

export const SOLID = new Set(['obstacle']);
export const SOLID_AND_PLATFORM = new Set(['obstacle', 'platform']);
export const PLATFORM_ONLY = new Set(['platform']);
export const LADDER = new Set(['ladder']);
export const ANY_OBSTACLE = new Set(['obstacle', 'platform', 'ladder']);

export function formatNumber(v) {
  if (Number.isInteger(v)) return String(v);
  return String(Math.round(v * 1000) / 1000);
}
