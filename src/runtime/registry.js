// The registry holds every object type, movement, condition, action and expression the engine knows.
// Built-ins register themselves at import time; extensions call the same functions (see docs/EXTENSIONS.md).

/** Event-editor columns that are not objects. Object columns come after these. */
export const SYSTEM_TARGETS = [
  { id: 'system', name: 'System', glyph: 'gear', hint: 'Always, start of frame, global values, groups' },
  { id: 'frame', name: 'Storyboard', glyph: 'film', hint: 'Change frame, restart, end, camera' },
  { id: 'timer', name: 'Timer', glyph: 'clock', hint: 'Every N seconds, timer comparisons' },
  { id: 'input', name: 'Keyboard & Mouse', glyph: 'keys', hint: 'Keys, mouse buttons, clicks' },
  { id: 'gamepad', name: 'Gamepad', glyph: 'gamepad', hint: 'Controller buttons, sticks, triggers and rumble' },
  { id: 'sound', name: 'Sound', glyph: 'note', hint: 'Play and stop sounds' },
  { id: 'create', name: 'Create', glyph: 'plus', hint: 'Create new objects' },
];
export const SYSTEM_TARGET_IDS = new Set(SYSTEM_TARGETS.map((t) => t.id));

export class Registry {
  constructor() {
    this.objectTypes = new Map();
    this.movements = new Map();
    this.conditions = new Map();
    this.actions = new Map();
    this.expressions = new Map(); // lower-case name -> def
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  changed() {
    for (const fn of this.listeners) fn();
  }

  /**
   * Object type: { type, name, glyph, description, inEvents (default true), sizable, defaults(): props,
   *   propSchema: [...], runtime: { create(inst, rt), update(inst, rt, dt), bounds(inst, rt), render(ctx, inst, rt) } }
   */
  registerObjectType(def) {
    if (!def || !def.type) throw new Error('registerObjectType needs a "type"');
    this.objectTypes.set(def.type, { inEvents: true, sizable: false, propSchema: [], ...def });
    this.changed();
  }

  /** Movement: { type, name, defaults(), schema: [...], init(inst, rt), step(inst, rt, dt), state(inst) } */
  registerMovement(def) {
    if (!def || !def.type) throw new Error('registerMovement needs a "type"');
    this.movements.set(def.type, def);
    this.changed();
  }

  /**
   * Condition: { code, target, name, text, params, eval(rt, ctx, cond, p) } for non-object targets, or
   * { code, target: 'object' | [types], name, text, params, test(rt, inst, p, ctx) } per instance, or
   * { ..., select(rt, ctx, cond, p) } for full control over the selection.
   * `target` is a system target id ('system', 'timer', ...), 'object' (every object type), or an array of types.
   */
  registerCondition(def) {
    if (!def || !def.code) throw new Error('registerCondition needs a "code"');
    this.conditions.set(def.code, { params: [], ...def });
    this.changed();
  }

  /** Action: { code, target, name, text, params, run(rt, ctx, act, p) } or per instance { apply(rt, inst, p, ctx) } */
  registerAction(def) {
    if (!def || !def.code) throw new Error('registerAction needs a "code"');
    this.actions.set(def.code, { params: [], ...def });
    this.changed();
  }

  /** Expression function: { name, args: 'help text', category, fn(rt, env, args) } */
  registerExpression(def) {
    if (!def || !def.name) throw new Error('registerExpression needs a "name"');
    this.expressions.set(def.name.toLowerCase(), { category: 'Other', ...def });
    this.changed();
  }

  /** Does a condition/action definition apply to an object type (or system target id)? */
  appliesTo(def, typeOrTarget) {
    const t = def.target;
    if (Array.isArray(t)) return t.includes(typeOrTarget);
    if (t === 'object') return !SYSTEM_TARGET_IDS.has(typeOrTarget);
    if (t === 'movement') return !SYSTEM_TARGET_IDS.has(typeOrTarget);
    return t === typeOrTarget;
  }

  conditionsFor(typeOrTarget) {
    return [...this.conditions.values()].filter((d) => !d.hidden && this.appliesTo(d, typeOrTarget));
  }
  actionsFor(typeOrTarget) {
    return [...this.actions.values()].filter((d) => !d.hidden && this.appliesTo(d, typeOrTarget));
  }
}

export const registry = new Registry();
