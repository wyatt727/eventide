// Test helpers: build small projects in code and step them headlessly.
import {
  Runtime, newProject, newObjectDef, newEvent, newCondition, newAction, newGroup, newImageAsset,
} from '../src/runtime/index.js';

export { newEvent, newCondition as C, newAction as A, newGroup };

export function makeProject({ width = 640, height = 480, fps = 60 } = {}) {
  const p = newProject('test');
  p.settings.width = width;
  p.settings.height = height;
  p.settings.fps = fps;
  p.frames[0].width = width;
  p.frames[0].height = height;
  return p;
}

/** Add an object definition. For actives, `size` gives it a w x h picture with the hot spot at the center. */
export function addObject(p, type, name, opts = {}) {
  const d = newObjectDef(type, name);
  if (type === 'active') {
    const [w, h] = opts.size || [32, 32];
    const img = newImageAsset(`${name} 1`, w, h, null);
    p.assets.images[img.id] = img;
    const hx = opts.hot ? opts.hot[0] : Math.floor(w / 2);
    const hy = opts.hot ? opts.hot[1] : Math.floor(h / 2);
    d.props.animations = [{ name: 'Stopped', speed: 10, loop: true, directions: { 0: [{ img: img.id, hx, hy }] } }];
    d.props.fineCollision = false;
  }
  if (opts.props) Object.assign(d.props, opts.props);
  if (opts.movement) d.movement = opts.movement;
  if (opts.values) d.values = opts.values;
  p.objects[d.id] = d;
  return d;
}

export function place(p, def, x, y, extra = {}, frameIndex = 0) {
  const inst = { id: `ins_${Math.random().toString(36).slice(2)}`, objectId: def.id, x, y, layer: 0, ...extra };
  p.frames[frameIndex].instances.push(inst);
  return inst;
}

export function run(p, opts = {}) {
  const logs = [];
  const sounds = [];
  const rt = new Runtime(p, {
    seed: opts.seed ?? 42,
    gamepads: opts.gamepads,
    hooks: { log: (l, m) => logs.push([l, m]), sound: (id) => sounds.push(id) },
  });
  rt.logs = logs;
  rt.sounds = sounds;
  rt.start(opts.frame || 0);
  return rt;
}

export function steps(rt, n) {
  for (let i = 0; i < n; i++) rt.step();
  return rt;
}

export const ev = (conds, acts) => newEvent(conds, acts);
export const inst = (rt, def) => rt.instancesOf(def.id);
