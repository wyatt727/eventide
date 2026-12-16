// Tune while it runs: the pure part (no DOM). Which movement numbers can be tuned, the Platform presets, applying
// values to a running game (its project copy and every live copy of the object) and the change list Keep turns into
// one undo step. The panel itself is in preview.js. Node tests cover this file.
import { registry as defaultRegistry } from '../runtime/index.js';

/** Movement types whose cached top speed has to follow a new Speed value. */
const MAX_FROM_SPEED = new Set(['platform', 'eightdir', 'racecar']);

/** Platform presets: Default is the movement's own defaults; the others change how jumps and running feel. */
export const PLATFORM_PRESETS = [
  { id: 'default', name: 'Default', hint: 'Eventide\'s starting values' },
  { id: 'floaty', name: 'Floaty', hint: 'Slow falls and long hang time, gentle starts and stops', values: { speed: 45, accel: 50, decel: 40, gravity: 10, jump: 38, maxFall: 40 } },
  { id: 'snappy', name: 'Snappy', hint: 'Quick, tight jumps and instant starts and stops', values: { speed: 55, accel: 100, decel: 100, gravity: 34, jump: 66, maxFall: 95 } },
  { id: 'heavy', name: 'Heavy', hint: 'Low jumps, fast falls, slow to get going', values: { speed: 40, accel: 35, decel: 45, gravity: 40, jump: 62, maxFall: 100 } },
];

/** The keys a preset sets (the same for every preset). */
export const PRESET_KEYS = ['speed', 'accel', 'decel', 'gravity', 'jump', 'maxFall'];

/** The values a preset sets for a movement type, or null when it has none. */
export function presetValues(type, presetId, registry = defaultRegistry) {
  if (type !== 'platform') return null;
  const preset = PLATFORM_PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;
  if (preset.values) return { ...preset.values };
  const mv = registry.movements.get(type);
  const d = mv && mv.defaults ? mv.defaults() : {};
  return Object.fromEntries(PRESET_KEYS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
}

/** The preset whose numbers match these values, or ''. */
export function matchingPreset(type, values, registry = defaultRegistry) {
  if (type !== 'platform') return '';
  for (const p of PLATFORM_PRESETS) {
    const v = presetValues(type, p.id, registry);
    if (v && Object.entries(v).every(([k, x]) => Number(values[k]) === x)) return p.id;
  }
  return '';
}

/** The number settings of a movement type that make sense to tune live: [{ key, label, min, max, step }]. */
export function tunableFields(type, registry = defaultRegistry) {
  const mv = registry.movements.get(type);
  if (!mv || !mv.schema) return [];
  return mv.schema
    .filter((f) => f.type === 'number' && typeof f.min === 'number' && typeof f.max === 'number' && !String(f.key).includes('.'))
    .map((f) => ({ key: f.key, label: f.label, min: f.min, max: f.max, step: 1 }));
}

/** An object's movement settings with the defaults filled in. */
export function movementConf(def, registry = defaultRegistry) {
  const type = (def && def.movement && def.movement.type) || 'static';
  const mv = registry.movements.get(type);
  return { ...(mv && mv.defaults ? mv.defaults() : {}), ...((def && def.movement) || {}), type };
}

/** Objects that have a movement with something to tune: [{ id, name, type, movementName }]. */
export function tunableObjects(project, registry = defaultRegistry) {
  return Object.values(project.objects || {})
    .filter((d) => d.movement && d.movement.type && tunableFields(d.movement.type, registry).length)
    .map((d) => ({ id: d.id, name: d.name, type: d.movement.type, movementName: (registry.movements.get(d.movement.type) || {}).name || d.movement.type }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Keep a number inside a field's range. */
export function clampField(field, v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return field.min;
  return Math.max(field.min, Math.min(field.max, Math.round(n)));
}

/**
 * Apply values to a running game right away: the object's movement in the running project (so new copies, a
 * restart or the next frame use them) and every live copy's settings, including the top speed some movements
 * keep from when the copy was made. rt: the player's runtime. Returns how many live copies changed.
 */
export function applyLive(rt, objectId, values) {
  if (!rt || !rt.project || !rt.project.objects[objectId]) return 0;
  const def = rt.project.objects[objectId];
  def.movement = { ...(def.movement || {}), ...values };
  const type = def.movement.type;
  let n = 0;
  for (const inst of rt.instances || []) {
    if (inst.dead || !inst.def || inst.def.id !== objectId) continue;
    inst.mvConf = { ...(inst.mvConf || {}), ...values };
    if ('speed' in values) {
      const sp = Number(values.speed) || 0;
      if (MAX_FROM_SPEED.has(type) && inst.mv) inst.mv.max = sp;
      else if (type === 'bouncing') inst.speed = sp;
      else if (type === 'path') {
        if (inst.mv) inst.mv.baseSpeed = sp;
        if (!(inst.mv && inst.mv.done)) inst.speed = sp;
      }
    }
    n++;
  }
  return n;
}

/** What changed between the settings the game started with and the tuned ones: { key: newValue } (empty = nothing). */
export function tuneChanges(original, values) {
  const out = {};
  for (const [k, v] of Object.entries(values || {})) if (Number(original[k]) !== Number(v)) out[k] = v;
  return out;
}

/** Write tuned values into an editor project (inside app.commit). */
export function applyToProject(project, objectId, values) {
  const def = project.objects[objectId];
  if (!def) return false;
  def.movement = { ...(def.movement || { type: 'static' }), ...values };
  return true;
}

/** About how many pixels high a Platform jump goes with these numbers (null when there is no gravity). */
export function jumpHeight(values) {
  // Same units as the Platform movement: jump strength x 12 = px/s up, gravity x 75 = px/s^2 down.
  const v = (Number(values && values.jump) || 0) * 12;
  const g = (Number(values && values.gravity) || 0) * 75;
  if (!(g > 0)) return null;
  return Math.round((v * v) / (2 * g));
}
