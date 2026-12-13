// Built-in conditions, actions and expression functions.
// Text templates use {param} placeholders; {obj} is the object the condition/action belongs to.
import { registry } from './registry.js';
import { compare, dirTowards, clamp, LETTERS, SPEED_UNIT, dirToAngle } from './util.js';
import { bounceInstance } from './movements.js';
import { findAnim, setCounter, currentFrameEntry } from './objects.js';
import { toNum } from './expr.js';
import { formatNumber } from './runtime.js';
import { SELF_REF, isSelfName } from './project.js';

const P = {
  expr: (key, label, def = '0') => ({ key, label, type: 'expr', default: def }),
  sexpr: (key, label, def = '""') => ({ key, label, type: 'sexpr', default: def }),
  op: (key = 'op') => ({ key, label: 'Comparison', type: 'op', default: '=' }),
};

const cond = (d) => registry.registerCondition(d);
const act = (d) => registry.registerAction(d);
const fn = (d) => registry.registerExpression(d);

// ======================================================================= CONDITIONS

// ---- System
cond({ code: 'start_of_frame', target: 'system', name: 'Start of frame', text: 'Start of frame', eval: (rt) => (rt.frameTick ?? rt.tick) === 1 });
cond({ code: 'always', target: 'system', name: 'Always', text: 'Always', eval: () => true });
cond({
  code: 'once', target: 'system', name: 'Only once while the event is true',
  text: 'Only once while true', eval: () => true,
  help: 'Lets the actions run once when the other conditions become true, then waits until they turn false again.',
});
cond({
  code: 'compare_values', target: 'system', name: 'Compare two values', text: '{a} {op} {b}',
  params: [P.expr('a', 'First value'), P.op(), P.expr('b', 'Second value')],
  eval: (rt, ctx, c, p) => {
    const a = rt.value(p.a, ctx);
    const b = rt.value(p.b, ctx);
    return compare(typeof a === 'string' || typeof b === 'string' ? String(a) : a, p.op, typeof a === 'string' || typeof b === 'string' ? String(b) : b);
  },
});
cond({
  code: 'compare_global', target: 'system', name: 'Compare a global value', text: 'Global {g} {op} {v}',
  params: [{ key: 'g', label: 'Global value', type: 'global', default: 'A' }, P.op(), P.expr('v', 'Value')],
  eval: (rt, ctx, c, p) => compare(rt.getGlobal(p.g), p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'compare_global_string', target: 'system', name: 'Compare a global text', text: 'Global text {g} {op} {v}',
  params: [{ key: 'g', label: 'Global text', type: 'gstring', default: 'A' }, { key: 'op', label: 'Comparison', type: 'choice', options: [['=', '='], ['!=', '!=']], default: '=' }, P.sexpr('v', 'Text')],
  eval: (rt, ctx, c, p) => compare(rt.getGlobalString(p.g), p.op, rt.str(p.v, ctx)),
});
cond({
  code: 'group_active', target: 'system', name: 'Is a group active?', text: 'Group "{group}" is active',
  params: [{ key: 'group', label: 'Group', type: 'group' }],
  eval: (rt, ctx, c, p) => rt.groupActive.get(p.group) !== false && rt.groupActive.has(p.group),
});
cond({
  code: 'for_each', target: 'system', name: 'For each instance of an object', text: 'For each {object}',
  params: [{ key: 'object', label: 'Object', type: 'object' }],
  noNegate: true,
  help: 'Runs the rest of the event once for every copy of the object, with only that copy picked each time. Conditions after it are tested again for each copy.',
  eval: () => true, // the runtime handles it (Runtime.runConditions)
});
cond({
  code: 'chance', target: 'system', name: 'Random chance', text: '{percent}% chance',
  params: [P.expr('percent', 'Chance in percent', '50')],
  eval: (rt, ctx, c, p) => rt.rng() * 100 < rt.num(p.percent, ctx),
});

// ---- Timer
cond({
  code: 'every', target: 'timer', name: 'Every N seconds', text: 'Every {seconds} seconds',
  params: [P.expr('seconds', 'Seconds', '1')],
  eval: (rt, ctx, c, p) => {
    const interval = Math.max(rt.dt, rt.num(p.seconds, ctx));
    // Each copy keeps its own timer in an object's own events.
    const key = ctx.stateKey(c.id);
    let st = rt.condState.get(key);
    if (!st) {
      st = { next: rt.time - rt.dt + interval };
      rt.condState.set(key, st);
    }
    if (rt.time + 1e-9 >= st.next) {
      st.next += interval;
      if (st.next <= rt.time) st.next = rt.time + interval;
      return true;
    }
    return false;
  },
});
cond({
  code: 'timer_greater', target: 'timer', name: 'Timer is greater than', text: 'Timer > {seconds} s',
  params: [P.expr('seconds', 'Seconds', '2')],
  eval: (rt, ctx, c, p) => rt.time > rt.num(p.seconds, ctx),
});
cond({
  code: 'timer_less', target: 'timer', name: 'Timer is less than', text: 'Timer < {seconds} s',
  params: [P.expr('seconds', 'Seconds', '2')],
  eval: (rt, ctx, c, p) => rt.time < rt.num(p.seconds, ctx),
});
cond({
  code: 'timer_reaches', target: 'timer', name: 'Timer reaches', text: 'Timer reaches {seconds} s',
  params: [P.expr('seconds', 'Seconds', '2')],
  eval: (rt, ctx, c, p) => {
    const s = rt.num(p.seconds, ctx);
    return rt.time + 1e-9 >= s && rt.time - rt.dt + 1e-9 < s;
  },
});

// ---- Keyboard and mouse
const KEY = { key: 'key', label: 'Key', type: 'key', default: 'Space' };
const BUTTON = { key: 'button', label: 'Mouse button', type: 'choice', options: [['left', 'Left'], ['right', 'Right'], ['middle', 'Middle'], ['any', 'Any']], default: 'left' };
cond({ code: 'key_pressed', target: 'input', name: 'Key is pressed', text: 'Key {key} pressed', params: [KEY], eval: (rt, ctx, c, p) => rt.input.pressed.has(p.key) });
cond({ code: 'key_down', target: 'input', name: 'Key is held down', text: 'Key {key} held down', params: [KEY], eval: (rt, ctx, c, p) => rt.input.down.has(p.key) });
cond({ code: 'key_released', target: 'input', name: 'Key is released', text: 'Key {key} released', params: [KEY], eval: (rt, ctx, c, p) => rt.input.released.has(p.key) });
cond({ code: 'any_key', target: 'input', name: 'Any key is pressed', text: 'Any key pressed', eval: (rt) => rt.input.pressed.size > 0 });
cond({
  code: 'mouse_clicked', target: 'input', name: 'Mouse button clicked', text: '{button} button clicked{double}',
  params: [BUTTON, { key: 'double', label: 'Double-click only', type: 'bool', default: false }],
  eval: (rt, ctx, c, p) => rt.input.clicks.some((k) => (p.button === 'any' || k.button === p.button) && (!p.double || k.double)),
});
cond({
  code: 'mouse_down', target: 'input', name: 'Mouse button held down', text: '{button} button held down', params: [BUTTON],
  eval: (rt, ctx, c, p) => (p.button === 'any' ? rt.input.buttons.size > 0 : rt.input.buttons.has(p.button)),
});

function layerPoint(rt, inst, sx, sy) {
  const layer = rt.frame.layers[inst.layer] || { scrollX: 1, scrollY: 1 };
  return { x: sx + rt.camera.x * (layer.scrollX ?? 1), y: sy + rt.camera.y * (layer.scrollY ?? 1) };
}

cond({
  code: 'click_object', target: 'input', name: 'User clicks on an object', text: '{button} click on {object}{double}',
  params: [BUTTON, { key: 'object', label: 'Object', type: 'object' }, { key: 'double', label: 'Double-click only', type: 'bool', default: false }],
  select(rt, ctx, c, p, neg) {
    const clicks = rt.input.clicks.filter((k) => (p.button === 'any' || k.button === p.button) && (!p.double || k.double));
    const hits = new Set();
    for (const k of clicks) {
      for (const inst of ctx.get(p.object)) {
        if (!inst.visible) continue;
        const pt = layerPoint(rt, inst, k.x, k.y);
        if (rt.pointInside(inst, pt.x, pt.y)) hits.add(inst);
      }
    }
    if (neg) return hits.size === 0;
    if (!hits.size) return false;
    ctx.set(p.object, [...hits]);
    return true;
  },
});
cond({
  code: 'mouse_over', target: 'input', name: 'Mouse pointer is over an object', text: 'Mouse over {object}',
  params: [{ key: 'object', label: 'Object', type: 'object' }],
  select(rt, ctx, c, p, neg) {
    if (!rt.input.mouse.inside) return neg;
    const m = rt.input.mouse;
    const list = ctx.get(p.object).filter((inst) => {
      const pt = layerPoint(rt, inst, m.x, m.y);
      return rt.pointInside(inst, pt.x, pt.y);
    });
    if (neg) return list.length === 0;
    if (!list.length) return false;
    ctx.set(p.object, list);
    return true;
  },
});

// ---- Objects: collisions
const OTHER = { key: 'other', label: 'Other object', type: 'collider' };

function pickPairs(rt, ctx, c, p, pairs) {
  const isBd = p.other === '#backdrop';
  const selA = new Set(ctx.get(c.objectId));
  const selB = isBd ? null : new Set(ctx.get(p.other));
  const as = new Set();
  const bs = new Set();
  for (const [a, b] of pairs) {
    if (!selA.has(a) || a.dead || b.dead) continue;
    if (!isBd && !selB.has(b)) continue;
    as.add(a);
    if (!isBd) bs.add(b);
    a.flags.lastHit = b;
    b.flags.lastHit = a;
  }
  if (!as.size) return false;
  if (isBd) {
    ctx.set(c.objectId, [...as]);
    return true;
  }
  const sideA = rt.memberIds(c.objectId);
  const sideB = rt.memberIds(p.other);
  if (sideA.some((id) => sideB.includes(id))) {
    // The two sides share objects (the same object twice, or an object that is also in the other side's
    // object group): an instance picked on either side stays picked.
    const all = [...new Set([...as, ...bs])];
    ctx.set(c.objectId, all.filter((i) => sideA.includes(i.defId)));
    ctx.set(p.other, all.filter((i) => sideB.includes(i.defId)));
  } else {
    ctx.set(c.objectId, [...as]);
    ctx.set(p.other, [...bs]);
  }
  return true;
}

function overlapPairs(rt, ctx, c, p) {
  const isBd = p.other === '#backdrop';
  const as = ctx.get(c.objectId);
  const bs = isBd ? rt.obstacles() : ctx.get(p.other);
  const pairs = [];
  for (const a of as) {
    const ab = rt.bounds(a);
    for (const b of bs) {
      if (a === b || b.dead) continue;
      if (rt.boundsOverlap(ab, rt.bounds(b))) pairs.push([a, b]);
    }
  }
  return pairs;
}

function negatedOverlap(rt, ctx, c, p) {
  const touching = new Set(overlapPairs(rt, ctx, c, p).map(([a]) => a));
  return ctx.filter(c.objectId, (i) => !touching.has(i));
}

cond({
  code: 'collides', target: 'object', name: 'Collides with another object', text: '{obj} collides with {other}',
  params: [OTHER],
  help: 'True once, at the moment the two start touching. Use "is overlapping" for every frame they touch.',
  select(rt, ctx, c, p, neg) {
    if (neg) return negatedOverlap(rt, ctx, c, p);
    const spec = rt.collisionSpecs.get(`${rt.ownerId(c.objectId)}|${rt.ownerId(p.other)}`);
    if (!spec) return false;
    return pickPairs(rt, ctx, c, p, spec.fresh);
  },
});
cond({
  code: 'overlaps', target: 'object', name: 'Is overlapping another object', text: '{obj} is overlapping {other}',
  params: [OTHER],
  select(rt, ctx, c, p, neg) {
    if (neg) return negatedOverlap(rt, ctx, c, p);
    return pickPairs(rt, ctx, c, p, overlapPairs(rt, ctx, c, p));
  },
});
const SIDE = { key: 'side', label: 'Side', type: 'choice', options: [['any', 'Any side'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']], default: 'any' };
cond({
  code: 'leaves_frame', target: 'object', name: 'Leaves the frame', text: '{obj} leaves the frame ({side})', params: [SIDE],
  test: (rt, i, p) => i.flags.leaving && (p.side === 'any' || !p.side || (i.flags.edgeSides && i.flags.edgeSides[p.side])),
});
cond({
  code: 'outside_frame', target: 'object', name: 'Is outside the frame', text: '{obj} is outside the frame',
  test: (rt, i) => !!i.flags.outside,
});
cond({
  code: 'compare_x', target: 'object', name: 'Compare X position', text: 'X of {obj} {op} {v}',
  params: [P.op(), P.expr('v', 'Value')], test: (rt, i, p, ctx) => compare(i.x, p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'compare_y', target: 'object', name: 'Compare Y position', text: 'Y of {obj} {op} {v}',
  params: [P.op(), P.expr('v', 'Value')], test: (rt, i, p, ctx) => compare(i.y, p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'compare_value', target: 'object', name: 'Compare an alterable value', text: '{letter} of {obj} {op} {v}',
  params: [{ key: 'letter', label: 'Alterable value', type: 'letter', default: 'A' }, P.op(), P.expr('v', 'Value')],
  test: (rt, i, p, ctx) => compare(i.values[rt.letterOf(i.def, p.letter)] || 0, p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'compare_string', target: 'object', name: 'Compare an alterable text', text: 'Text {letter} of {obj} {op} {v}',
  params: [{ key: 'letter', label: 'Alterable text', type: 'sletter', default: 'A' }, { key: 'op', label: 'Comparison', type: 'choice', options: [['=', '='], ['!=', '!=']], default: '=' }, P.sexpr('v', 'Text')],
  test: (rt, i, p, ctx) => compare(i.strings[p.letter] || '', p.op, rt.str(p.v, ctx)),
});
cond({ code: 'is_visible', target: 'object', name: 'Is visible', text: '{obj} is visible', test: (rt, i) => i.visible });
cond({
  code: 'count', target: 'object', name: 'Compare the number of objects', text: 'Number of {obj} {op} {v}',
  params: [P.op(), P.expr('v', 'Value')],
  eval: (rt, ctx, c, p) => compare(rt.instancesOf(c.objectId).length, p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'pick_random', target: 'object', name: 'Pick one at random', text: 'Pick one {obj} at random',
  select(rt, ctx, c) {
    const list = ctx.get(c.objectId);
    if (!list.length) return false;
    ctx.set(c.objectId, [list[rt.random(list.length)]]);
    return true;
  },
});
cond({
  code: 'compare_speed', target: 'object', name: 'Compare speed', text: 'Speed of {obj} {op} {v}',
  params: [P.op(), P.expr('v', 'Value')], test: (rt, i, p, ctx) => compare(i.speed, p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'facing', target: 'object', name: 'Is facing a direction', text: '{obj} faces direction {dir}',
  params: [{ key: 'dir', label: 'Direction', type: 'dir', default: '0' }], test: (rt, i, p, ctx) => i.dir === ((Math.round(rt.num(p.dir, ctx)) % 32) + 32) % 32,
});
cond({ code: 'is_stopped', target: 'object', name: 'Is stopped', text: '{obj} is stopped', test: (rt, i) => i.speed <= 0.01 });
cond({
  code: 'on_ground', target: 'object', movement: 'platform', name: 'Is standing on the ground', text: '{obj} is on the ground',
  test: (rt, i) => !!(i.mv && i.mv.onGround),
});
cond({
  code: 'is_jumping', target: 'object', movement: 'platform', name: 'Is jumping', text: '{obj} is jumping',
  test: (rt, i) => !!(i.mv && !i.mv.onGround && i.mv.vy < 0),
});
cond({
  code: 'is_falling', target: 'object', movement: 'platform', name: 'Is falling', text: '{obj} is falling',
  test: (rt, i) => !!(i.mv && !i.mv.onGround && i.mv.vy >= 0 && !i.mv.climbing),
});
cond({
  code: 'path_end', target: 'object', movement: 'path', name: 'Reached the end of its path', text: '{obj} reached the end of its path',
  test: (rt, i) => !!i.flags.pathEnd,
});

// ---- Actives
const ANIM = { key: 'anim', label: 'Animation', type: 'anim', default: 'Stopped' };
cond({
  code: 'anim_playing', target: ['active'], name: 'Is an animation playing?', text: 'Animation "{anim}" of {obj} is playing', params: [ANIM],
  test: (rt, i, p) => i.anim && String(i.anim.name).toLowerCase() === String(p.anim).toLowerCase() && !i.anim.finished,
});
cond({
  code: 'anim_finished', target: ['active'], name: 'Animation has finished', text: 'Animation "{anim}" of {obj} has finished', params: [ANIM],
  test: (rt, i, p) => !!i.flags.animDone && String(i.anim.name).toLowerCase() === String(p.anim).toLowerCase(),
});
cond({
  code: 'compare_anim_frame', target: ['active'], name: 'Compare the animation frame', text: 'Animation frame of {obj} {op} {v}',
  params: [P.op(), P.expr('v', 'Frame')], test: (rt, i, p, ctx) => compare(i.anim ? i.anim.frame : 0, p.op, rt.num(p.v, ctx)),
});

// ---- Counters and text
cond({
  code: 'compare_counter', target: ['counter'], name: 'Compare the counter', text: '{obj} {op} {v}',
  params: [P.op(), P.expr('v', 'Value')], test: (rt, i, p, ctx) => compare(i.value, p.op, rt.num(p.v, ctx)),
});
cond({
  code: 'compare_text', target: ['text'], name: 'Compare the text', text: 'Text of {obj} {op} {v}',
  params: [{ key: 'op', label: 'Comparison', type: 'choice', options: [['=', '='], ['!=', '!=']], default: '=' }, P.sexpr('v', 'Text')],
  test: (rt, i, p, ctx) => compare(i.text, p.op, rt.str(p.v, ctx)),
});

// ======================================================================= ACTIONS

// ---- System
const GLOBAL = { key: 'g', label: 'Global value', type: 'global', default: 'A' };
act({ code: 'set_global', target: 'system', name: 'Set a global value', text: 'Set global {g} to {v}', params: [GLOBAL, P.expr('v', 'Value')], run: (rt, ctx, a, p) => rt.setGlobal(p.g, rt.num(p.v, ctx)) });
act({ code: 'add_global', target: 'system', name: 'Add to a global value', text: 'Add {v} to global {g}', params: [GLOBAL, P.expr('v', 'Value', '1')], run: (rt, ctx, a, p) => rt.setGlobal(p.g, rt.getGlobal(p.g) + rt.num(p.v, ctx)) });
act({ code: 'sub_global', target: 'system', name: 'Subtract from a global value', text: 'Subtract {v} from global {g}', params: [GLOBAL, P.expr('v', 'Value', '1')], run: (rt, ctx, a, p) => rt.setGlobal(p.g, rt.getGlobal(p.g) - rt.num(p.v, ctx)) });
act({
  code: 'set_global_string', target: 'system', name: 'Set a global text', text: 'Set global text {g} to {v}',
  params: [{ key: 'g', label: 'Global text', type: 'gstring', default: 'A' }, P.sexpr('v', 'Text')], run: (rt, ctx, a, p) => rt.setGlobalString(p.g, rt.str(p.v, ctx)),
});
act({ code: 'activate_group', target: 'system', name: 'Activate a group', text: 'Activate group "{group}"', params: [{ key: 'group', label: 'Group', type: 'group' }], run: (rt, ctx, a, p) => rt.groupActive.set(p.group, true) });
act({ code: 'deactivate_group', target: 'system', name: 'Deactivate a group', text: 'Deactivate group "{group}"', params: [{ key: 'group', label: 'Group', type: 'group' }], run: (rt, ctx, a, p) => rt.groupActive.set(p.group, false) });
act({ code: 'set_background', target: 'system', name: 'Set the background color', text: 'Set background color to {color}', params: [{ key: 'color', label: 'Color', type: 'color', default: '#000000' }], run: (rt, ctx, a, p) => { rt.background = p.color; } });
act({ code: 'debug_log', target: 'system', name: 'Write to the debug console', text: 'Log {v}', params: [P.sexpr('v', 'Message', '"Hello"')], run: (rt, ctx, a, p) => rt.log('info', rt.str(p.v, ctx)) });

// ---- Storyboard
act({ code: 'next_frame', target: 'frame', name: 'Next frame', text: 'Go to the next frame', run: (rt) => rt.gotoFrame(rt.frameIndex + 1) });
act({ code: 'prev_frame', target: 'frame', name: 'Previous frame', text: 'Go to the previous frame', run: (rt) => rt.gotoFrame(Math.max(0, rt.frameIndex - 1)) });
act({
  code: 'goto_frame', target: 'frame', name: 'Jump to a frame', text: 'Jump to frame "{frame}"', params: [{ key: 'frame', label: 'Frame', type: 'frame' }],
  run: (rt, ctx, a, p) => {
    let idx = rt.project.frames.findIndex((f) => f.id === p.frame);
    if (idx < 0) idx = rt.frameIndexByName(p.frame);
    if (idx < 0) idx = Math.round(toNum(p.frame)) - 1;
    rt.gotoFrame(idx);
  },
});
act({ code: 'restart_frame', target: 'frame', name: 'Restart the frame', text: 'Restart the frame', run: (rt) => rt.gotoFrame(rt.frameIndex) });
act({ code: 'restart_app', target: 'frame', name: 'Restart the application', text: 'Restart the application', run: (rt) => rt.restartApp() });
act({ code: 'end_app', target: 'frame', name: 'End the application', text: 'End the application', run: (rt) => rt.end() });
act({
  code: 'center_display', target: 'frame', name: 'Center the display at a position', text: 'Center display at ({x}, {y})',
  params: [P.expr('x', 'X'), P.expr('y', 'Y')], run: (rt, ctx, a, p) => rt.centerDisplay(rt.num(p.x, ctx), rt.num(p.y, ctx)),
});

// ---- Timer
act({
  code: 'set_timer', target: 'timer', name: 'Set the timer', text: 'Set timer to {seconds} s', params: [P.expr('seconds', 'Seconds', '0')],
  run: (rt, ctx, a, p) => {
    rt.tick = Math.max(0, Math.round(rt.num(p.seconds, ctx) * rt.fps));
    rt.time = rt.tick / rt.fps;
    rt.condState.clear();
  },
});

// ---- Sound
act({
  code: 'play_sound', target: 'sound', name: 'Play a sound', text: 'Play sound "{sound}"{loop}',
  params: [{ key: 'sound', label: 'Sound', type: 'sound' }, P.expr('volume', 'Volume (0-100)', '100'), { key: 'loop', label: 'Loop it', type: 'bool', default: false }],
  run: (rt, ctx, a, p) => {
    if (rt.hooks.sound) rt.hooks.sound(p.sound, { volume: clamp(rt.num(p.volume ?? 100, ctx), 0, 100) / 100, loop: !!p.loop });
    rt.lastSound = p.sound;
  },
});
act({ code: 'stop_sounds', target: 'sound', name: 'Stop all sounds', text: 'Stop all sounds', run: (rt) => rt.hooks.stopSounds && rt.hooks.stopSounds() });

// ---- Create
function createAt(rt, ctx, def, p, actId, origin) {
  let x = rt.num(p.x, ctx);
  let y = rt.num(p.y, ctx);
  let layer = Math.round(rt.num(p.layer ?? 0, ctx));
  if (origin) {
    x += origin.x;
    y += origin.y;
    if (p.layer === undefined || p.layer === '') layer = origin.layer;
  }
  const inst = rt.createInstance(def, x, y, layer);
  ctx.noteCreated(def.id, inst, actId);
  return inst;
}
act({
  code: 'create_object', target: 'create', name: 'Create an object', text: 'Create {object} at ({x}, {y}){relativeTo}',
  params: [
    { key: 'object', label: 'Object', type: 'object', create: true },
    P.expr('x', 'X'), P.expr('y', 'Y'),
    { key: 'relativeTo', label: 'Relative to', type: 'objectOptional', default: '' },
    P.expr('layer', 'Layer number (0 = first)', '0'),
  ],
  run: (rt, ctx, a, p) => {
    const def = rt.defByRef(p.object);
    if (!def) return;
    if (p.relativeTo) {
      for (const o of ctx.get(p.relativeTo)) createAt(rt, ctx, def, p, a.id, o);
    } else {
      createAt(rt, ctx, def, p, a.id, null);
    }
  },
});

// ---- Objects
const XY = [P.expr('x', 'X'), P.expr('y', 'Y')];
const LETTER = { key: 'letter', label: 'Alterable value', type: 'letter', default: 'A' };
act({ code: 'destroy', target: 'object', name: 'Destroy', text: 'Destroy {obj}', apply: (rt, i) => rt.destroyInstance(i) });
act({
  code: 'set_position', target: 'object', name: 'Set position', text: 'Set position of {obj} to ({x}, {y}){relativeTo}',
  params: [...XY, { key: 'relativeTo', label: 'Relative to', type: 'objectOptional', default: '' }],
  apply: (rt, i, p, ctx) => {
    let ox = 0;
    let oy = 0;
    if (p.relativeTo) {
      const o = rt.refInstance(ctx, p.relativeTo);
      if (o) { ox = o.x; oy = o.y; }
    }
    i.x = rt.num(p.x, ctx) + ox;
    i.y = rt.num(p.y, ctx) + oy;
  },
});
act({ code: 'set_x', target: 'object', name: 'Set X position', text: 'Set X of {obj} to {v}', params: [P.expr('v', 'X')], apply: (rt, i, p, ctx) => { i.x = rt.num(p.v, ctx); } });
act({ code: 'set_y', target: 'object', name: 'Set Y position', text: 'Set Y of {obj} to {v}', params: [P.expr('v', 'Y')], apply: (rt, i, p, ctx) => { i.y = rt.num(p.v, ctx); } });
act({
  code: 'move_by', target: 'object', name: 'Move by an offset', text: 'Move {obj} by ({dx}, {dy})', params: [P.expr('dx', 'Horizontal'), P.expr('dy', 'Vertical')],
  apply: (rt, i, p, ctx) => { i.x += rt.num(p.dx, ctx); i.y += rt.num(p.dy, ctx); },
});
act({ code: 'set_value', target: 'object', name: 'Set an alterable value', text: 'Set {letter} of {obj} to {v}', params: [LETTER, P.expr('v', 'Value')], apply: (rt, i, p, ctx) => { i.values[rt.letterOf(i.def, p.letter)] = rt.num(p.v, ctx); } });
act({ code: 'add_value', target: 'object', name: 'Add to an alterable value', text: 'Add {v} to {letter} of {obj}', params: [LETTER, P.expr('v', 'Value', '1')], apply: (rt, i, p, ctx) => { const k = rt.letterOf(i.def, p.letter); i.values[k] = (i.values[k] || 0) + rt.num(p.v, ctx); } });
act({ code: 'sub_value', target: 'object', name: 'Subtract from an alterable value', text: 'Subtract {v} from {letter} of {obj}', params: [LETTER, P.expr('v', 'Value', '1')], apply: (rt, i, p, ctx) => { const k = rt.letterOf(i.def, p.letter); i.values[k] = (i.values[k] || 0) - rt.num(p.v, ctx); } });
act({
  code: 'set_string', target: 'object', name: 'Set an alterable text', text: 'Set text {letter} of {obj} to {v}',
  params: [{ key: 'letter', label: 'Alterable text', type: 'sletter', default: 'A' }, P.sexpr('v', 'Text')], apply: (rt, i, p, ctx) => { i.strings[p.letter] = rt.str(p.v, ctx); },
});
act({ code: 'show', target: 'object', name: 'Show', text: 'Show {obj}', apply: (rt, i) => { i.visible = true; } });
act({ code: 'hide', target: 'object', name: 'Hide', text: 'Hide {obj}', apply: (rt, i) => { i.visible = false; } });
act({ code: 'set_alpha', target: 'object', name: 'Set opacity', text: 'Set opacity of {obj} to {v}%', params: [P.expr('v', 'Opacity (0-100)', '50')], apply: (rt, i, p, ctx) => { i.alpha = clamp(rt.num(p.v, ctx), 0, 100) / 100; } });
act({ code: 'bring_front', target: 'object', name: 'Bring to front', text: 'Bring {obj} to the front', apply: (rt, i) => { i.z = ++rt.zCounter; } });
act({ code: 'send_back', target: 'object', name: 'Send to back', text: 'Send {obj} to the back', apply: (rt, i) => { i.z = -(++rt.zCounter); } });
act({
  code: 'set_layer', target: 'object', name: 'Move to a layer', text: 'Move {obj} to layer {v}', params: [P.expr('v', 'Layer number (0 = first)')],
  apply: (rt, i, p, ctx) => { i.layer = clamp(Math.round(rt.num(p.v, ctx)), 0, rt.frame.layers.length - 1); },
});

// ---- Movement control
act({
  code: 'set_speed', target: 'object', name: 'Set speed', text: 'Set speed of {obj} to {v}', params: [P.expr('v', 'Speed (0-100)', '30')],
  apply: (rt, i, p, ctx) => {
    const v = Math.max(0, rt.num(p.v, ctx));
    if (i.mv && i.mv.max !== undefined) i.mv.max = v;
    else i.speed = v;
    if (i.mv && i.mv.baseSpeed !== undefined) i.mv.baseSpeed = v;
  },
});
act({
  code: 'stop', target: 'object', name: 'Stop', text: 'Stop {obj}',
  apply: (rt, i) => {
    if (i.mv) {
      if (i.mv.vx !== undefined) i.mv.vx = 0;
      if (i.mv.vy !== undefined && i.mvType !== 'platform') i.mv.vy = 0;
      if (i.mv.v !== undefined) i.mv.v = 0;
    }
    if (i.mvType === 'bouncing' || i.mvType === 'path') i.speed = 0;
    // Step back out of whatever we ran into this tick.
    if (rt.obstacleAt(i, i.x, i.y)) { i.x = i.prevX; i.y = i.prevY; }
  },
});
act({
  code: 'start', target: 'object', name: 'Start the movement', text: 'Start {obj}',
  apply: (rt, i) => {
    if (i.mv && i.mv.baseSpeed !== undefined && i.speed <= 0) i.speed = i.mv.baseSpeed || Number(i.mvConf.speed) || 0;
    if (i.mv) { i.mv.disabled = false; i.mv.done = false; }
  },
});
act({
  code: 'set_direction', target: 'object', name: 'Set direction', text: 'Set direction of {obj} to {dir}', params: [{ key: 'dir', label: 'Direction (0-31)', type: 'dir', default: '0' }],
  apply: (rt, i, p, ctx) => { i.dir = ((Math.round(rt.num(p.dir, ctx)) % 32) + 32) % 32; },
});
act({
  code: 'look_at', target: 'object', name: 'Look at an object', text: 'Make {obj} look at {target}', params: [{ key: 'target', label: 'Target', type: 'object' }],
  apply: (rt, i, p, ctx) => {
    const t = rt.refInstance(ctx, p.target);
    if (t && t !== i) i.dir = dirTowards(i.x, i.y, t.x, t.y);
  },
});
act({ code: 'bounce', target: 'object', name: 'Bounce', text: 'Bounce {obj}', apply: (rt, i) => bounceInstance(i, rt) });
act({
  code: 'reverse', target: 'object', name: 'Reverse direction', text: 'Reverse {obj}',
  apply: (rt, i) => {
    i.dir = (i.dir + 16) % 32;
    if (i.mvType === 'path' && i.mv) {
      i.mv.forward = !i.mv.forward;
      i.mv.idx = i.mv.forward ? i.mv.idx - 1 : i.mv.idx + 1;
    }
    if (i.mv && i.mv.vx !== undefined) i.mv.vx = -i.mv.vx;
  },
});
act({ code: 'jump', target: 'object', movement: 'platform', name: 'Jump', text: 'Make {obj} jump', help: 'Jumps right away, even in mid-air (use it for bounces and double jumps).', apply: (rt, i) => { if (i.mv) i.mv.jumpRequest = 'force'; } });
act({
  code: 'set_movement_value', target: 'object', name: 'Change a movement setting', text: 'Set movement {field} of {obj} to {v}',
  params: [{ key: 'field', label: 'Setting', type: 'choice', options: [['gravity', 'Gravity'], ['jump', 'Jump strength'], ['accel', 'Acceleration'], ['decel', 'Deceleration'], ['maxFall', 'Max fall speed']], default: 'gravity' }, P.expr('v', 'Value', '20')],
  apply: (rt, i, p, ctx) => { i.mvConf = { ...i.mvConf, [p.field]: rt.num(p.v, ctx) }; },
});
act({ code: 'disable_control', target: 'object', name: 'Turn keyboard control off', text: 'Turn off keyboard control of {obj}', apply: (rt, i) => { if (i.mv) i.mv.disabled = true; } });
act({ code: 'enable_control', target: 'object', name: 'Turn keyboard control on', text: 'Turn on keyboard control of {obj}', apply: (rt, i) => { if (i.mv) i.mv.disabled = false; } });

// ---- Actives
act({ code: 'set_anim', target: ['active'], name: 'Play an animation', text: 'Play animation "{anim}" on {obj}', params: [ANIM],
  apply: (rt, i, p) => {
    const a = findAnim(i.def, p.anim);
    if (!a) return;
    if (i.anim.forced !== a.name || i.anim.finished) {
      i.anim.forced = a.name;
      i.anim.name = a.name;
      i.anim.frame = 0;
      i.anim.t = 0;
      i.anim.finished = false;
    }
  },
});
act({ code: 'restore_anim', target: ['active'], name: 'Let the movement choose the animation', text: 'Restore automatic animation of {obj}', apply: (rt, i) => { i.anim.forced = null; } });
act({
  code: 'set_anim_frame', target: ['active'], name: 'Set the animation frame', text: 'Set animation frame of {obj} to {v}', params: [P.expr('v', 'Frame (0 = first)')],
  apply: (rt, i, p, ctx) => { i.anim.frame = Math.max(0, Math.round(rt.num(p.v, ctx))); i.anim.t = 0; },
});
act({ code: 'set_angle', target: ['active'], name: 'Rotate', text: 'Rotate {obj} to {v} degrees', params: [P.expr('v', 'Angle (degrees, counter-clockwise)')], apply: (rt, i, p, ctx) => { i.angle = rt.num(p.v, ctx); } });
act({ code: 'set_scale', target: ['active'], name: 'Scale', text: 'Scale {obj} to {v}', params: [P.expr('v', 'Scale (1 = normal)', '1')], apply: (rt, i, p, ctx) => { i.scale = Math.max(0, rt.num(p.v, ctx)); } });
act({
  code: 'shoot', target: ['active'], name: 'Launch an object', text: '{obj} launches {object} at speed {speed}',
  params: [{ key: 'object', label: 'Object to launch', type: 'object', create: true }, P.expr('speed', 'Speed (0-100)', '60')],
  apply: (rt, i, p, ctx, a) => {
    const def = rt.defByRef(p.object);
    if (!def) return;
    const b = rt.createInstance(def, i.x, i.y, i.layer);
    b.dir = i.dir;
    const sp = rt.num(p.speed, ctx);
    if (b.mvType === 'static') {
      b.mvType = 'bouncing';
      b.mvConf = { speed: sp, dirs: [i.dir], bounceObstacles: false, bounceEdges: false, decel: 0, randomizer: 0 };
      b.mv = { baseSpeed: sp };
    }
    b.speed = sp;
    if (b.mv && b.mv.max !== undefined) b.mv.max = sp;
    ctx.noteCreated(def.id, b, a.id);
  },
});

// ---- Counters
act({ code: 'set_counter', target: ['counter'], name: 'Set the counter', text: 'Set {obj} to {v}', params: [P.expr('v', 'Value')], apply: (rt, i, p, ctx) => setCounter(i, rt.num(p.v, ctx)) });
act({ code: 'add_counter', target: ['counter'], name: 'Add to the counter', text: 'Add {v} to {obj}', params: [P.expr('v', 'Value', '1')], apply: (rt, i, p, ctx) => setCounter(i, i.value + rt.num(p.v, ctx)) });
act({ code: 'sub_counter', target: ['counter'], name: 'Subtract from the counter', text: 'Subtract {v} from {obj}', params: [P.expr('v', 'Value', '1')], apply: (rt, i, p, ctx) => setCounter(i, i.value - rt.num(p.v, ctx)) });
act({ code: 'set_counter_color', target: ['counter', 'text'], name: 'Set the text color', text: 'Set color of {obj} to {color}', params: [{ key: 'color', label: 'Color', type: 'color', default: '#ffffff' }], apply: (rt, i, p) => { i.color = p.color; } });

// ---- Text
act({ code: 'set_text', target: ['text'], name: 'Set the text', text: 'Set text of {obj} to {v}', params: [P.sexpr('v', 'Text', '"Hello"')], apply: (rt, i, p, ctx) => { i.text = rt.str(p.v, ctx); } });
act({ code: 'append_text', target: ['text'], name: 'Add to the end of the text', text: 'Add {v} to the text of {obj}', params: [P.sexpr('v', 'Text', '"!"')], apply: (rt, i, p, ctx) => { i.text += rt.str(p.v, ctx); } });

// ======================================================================= EXPRESSIONS

const num = toNum;
const objFn = (name, help, get) => fn({ name, args: '"Object"', category: 'Objects', help, fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); return i ? get(i, rt, a) : 0; } });

// Math
fn({ name: 'Random', args: 'n', category: 'Math', help: 'Whole number from 0 to n-1', fn: (rt, ctx, a) => rt.random(num(a[0])) });
fn({ name: 'RandomRange', args: 'min, max', category: 'Math', help: 'Whole number from min to max (both included)', fn: (rt, ctx, a) => num(a[0]) + rt.random(num(a[1]) - num(a[0]) + 1) });
fn({ name: 'Abs', args: 'v', category: 'Math', fn: (rt, ctx, a) => Math.abs(num(a[0])) });
fn({ name: 'Min', args: 'a, b, ...', category: 'Math', fn: (rt, ctx, a) => Math.min(...a.map(num)) });
fn({ name: 'Max', args: 'a, b, ...', category: 'Math', fn: (rt, ctx, a) => Math.max(...a.map(num)) });
fn({ name: 'Clamp', args: 'v, min, max', category: 'Math', fn: (rt, ctx, a) => clamp(num(a[0]), num(a[1]), num(a[2])) });
fn({ name: 'Floor', args: 'v', category: 'Math', fn: (rt, ctx, a) => Math.floor(num(a[0])) });
fn({ name: 'Ceil', args: 'v', category: 'Math', fn: (rt, ctx, a) => Math.ceil(num(a[0])) });
fn({ name: 'Round', args: 'v', category: 'Math', fn: (rt, ctx, a) => Math.round(num(a[0])) });
fn({ name: 'Int', args: 'v', category: 'Math', help: 'Drops the fraction', fn: (rt, ctx, a) => Math.trunc(num(a[0])) });
fn({ name: 'Sqrt', args: 'v', category: 'Math', fn: (rt, ctx, a) => Math.sqrt(Math.max(0, num(a[0]))) });
fn({ name: 'Pow', args: 'base, exp', category: 'Math', fn: (rt, ctx, a) => Math.pow(num(a[0]), num(a[1])) });
fn({ name: 'Sign', args: 'v', category: 'Math', fn: (rt, ctx, a) => Math.sign(num(a[0])) });
fn({ name: 'Sin', args: 'degrees', category: 'Math', fn: (rt, ctx, a) => Math.sin((num(a[0]) * Math.PI) / 180) });
fn({ name: 'Cos', args: 'degrees', category: 'Math', fn: (rt, ctx, a) => Math.cos((num(a[0]) * Math.PI) / 180) });
fn({ name: 'Tan', args: 'degrees', category: 'Math', fn: (rt, ctx, a) => Math.tan((num(a[0]) * Math.PI) / 180) });
fn({ name: 'Atan2', args: 'y, x', category: 'Math', help: 'Angle in degrees', fn: (rt, ctx, a) => (Math.atan2(num(a[0]), num(a[1])) * 180) / Math.PI });
fn({ name: 'Dist', args: 'x1, y1, x2, y2', category: 'Math', help: 'Distance between two points', fn: (rt, ctx, a) => Math.hypot(num(a[2]) - num(a[0]), num(a[3]) - num(a[1])) });
fn({ name: 'DirTo', args: 'x1, y1, x2, y2', category: 'Math', help: 'Direction 0-31 from point 1 to point 2', fn: (rt, ctx, a) => dirTowards(num(a[0]), num(a[1]), num(a[2]), num(a[3])) });
fn({ name: 'If', args: 'condition, then, else', category: 'Math', fn: (rt, ctx, a) => (a[0] && a[0] !== '0' ? a[1] : a[2]) });

// Text
fn({ name: 'Str', args: 'number', category: 'Text', help: 'Number to text', fn: (rt, ctx, a) => (typeof a[0] === 'number' ? formatNumber(a[0]) : String(a[0])) });
fn({ name: 'Num', args: 'text', category: 'Text', help: 'Text to number', fn: (rt, ctx, a) => num(a[0]) });
fn({ name: 'Len', args: 'text', category: 'Text', fn: (rt, ctx, a) => String(a[0] ?? '').length });
fn({ name: 'Upper', args: 'text', category: 'Text', fn: (rt, ctx, a) => String(a[0] ?? '').toUpperCase() });
fn({ name: 'Lower', args: 'text', category: 'Text', fn: (rt, ctx, a) => String(a[0] ?? '').toLowerCase() });
fn({ name: 'Mid', args: 'text, start, length', category: 'Text', help: 'Part of a text (start at 0)', fn: (rt, ctx, a) => String(a[0] ?? '').substr(num(a[1]), a[2] === undefined ? undefined : num(a[2])) });
fn({ name: 'LeftStr', args: 'text, n', category: 'Text', fn: (rt, ctx, a) => String(a[0] ?? '').slice(0, Math.max(0, num(a[1]))) });
fn({ name: 'RightStr', args: 'text, n', category: 'Text', fn: (rt, ctx, a) => { const s = String(a[0] ?? ''); const n = Math.max(0, num(a[1])); return n ? s.slice(-n) : ''; } });
fn({ name: 'Find', args: 'text, part', category: 'Text', help: 'Position of part in text, or -1', fn: (rt, ctx, a) => String(a[0] ?? '').indexOf(String(a[1] ?? '')) });
fn({ name: 'Pad', args: 'number, digits', category: 'Text', help: 'Zero-padded number', fn: (rt, ctx, a) => String(Math.trunc(num(a[0]))).padStart(num(a[1]), '0') });
fn({ name: 'NewLine', args: '', category: 'Text', noArgs: true, fn: () => '\n' });

// Globals
fn({ name: 'Global', args: '"Name"', category: 'Globals', help: 'A global value', fn: (rt, ctx, a) => rt.getGlobal(a[0]) });
fn({ name: 'GlobalText', args: '"Name"', category: 'Globals', help: 'A global text', fn: (rt, ctx, a) => rt.getGlobalString(a[0]) });

// System
fn({ name: 'Timer', args: '', category: 'System', noArgs: true, help: 'Seconds since the frame started', fn: (rt) => rt.time });
fn({ name: 'Ticks', args: '', category: 'System', noArgs: true, help: 'Ticks since the frame started', fn: (rt) => rt.tick });
fn({ name: 'FrameName', args: '', category: 'System', noArgs: true, fn: (rt) => rt.frame.name });
fn({ name: 'FrameNumber', args: '', category: 'System', noArgs: true, help: '1 for the first frame', fn: (rt) => rt.frameIndex + 1 });
fn({ name: 'FrameWidth', args: '', category: 'System', noArgs: true, fn: (rt) => rt.frame.width });
fn({ name: 'FrameHeight', args: '', category: 'System', noArgs: true, fn: (rt) => rt.frame.height });
fn({ name: 'AppWidth', args: '', category: 'System', noArgs: true, fn: (rt) => rt.width });
fn({ name: 'AppHeight', args: '', category: 'System', noArgs: true, fn: (rt) => rt.height });
fn({ name: 'MouseX', args: '', category: 'System', noArgs: true, help: 'Mouse X in the frame', fn: (rt) => rt.mouseWorld().x });
fn({ name: 'MouseY', args: '', category: 'System', noArgs: true, help: 'Mouse Y in the frame', fn: (rt) => rt.mouseWorld().y });
fn({ name: 'DisplayX', args: '', category: 'System', noArgs: true, help: 'Left edge of the display in the frame', fn: (rt) => rt.camera.x });
fn({ name: 'DisplayY', args: '', category: 'System', noArgs: true, help: 'Top edge of the display in the frame', fn: (rt) => rt.camera.y });
fn({ name: 'FPS', args: '', category: 'System', noArgs: true, fn: (rt) => rt.fps });

// Objects
objFn('X', 'X position', (i) => i.x);
objFn('Y', 'Y position', (i) => i.y);
objFn('Dir', 'Direction 0-31', (i) => i.dir);
objFn('Angle', 'Rotation in degrees', (i) => i.angle || 0);
objFn('DirAngle', 'Direction as degrees', (i) => dirToAngle(i.dir));
objFn('Speed', 'Current speed (0-100 scale)', (i) => Math.round(i.speed * 100) / 100);
objFn('Width', 'Width in pixels', (i, rt) => { const b = rt.bounds(i); return b.x2 - b.x1; });
objFn('Height', 'Height in pixels', (i, rt) => { const b = rt.bounds(i); return b.y2 - b.y1; });
objFn('Left', 'Left edge', (i, rt) => rt.bounds(i).x1);
objFn('Right', 'Right edge', (i, rt) => rt.bounds(i).x2);
objFn('Top', 'Top edge', (i, rt) => rt.bounds(i).y1);
objFn('Bottom', 'Bottom edge', (i, rt) => rt.bounds(i).y2);
objFn('AnimFrame', 'Current animation frame', (i) => (i.anim ? i.anim.frame : 0));
objFn('AnimName', 'Current animation name', (i) => (i.anim ? i.anim.name || '' : ''));
objFn('Layer', 'Layer number', (i) => i.layer);
objFn('Opacity', 'Opacity 0-100', (i) => Math.round(i.alpha * 100));
objFn('Counter', 'Value of a counter', (i) => i.value ?? 0);
objFn('Text', 'Text of a text object', (i) => (i.text !== undefined ? i.text : ''));
fn({
  name: 'Value', args: '"Object", "A"', category: 'Objects', help: 'Alterable value (letter or its name)',
  fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); return i ? i.values[rt.letterOf(i.def, a[1] ?? 'A')] || 0 : 0; },
});
fn({
  name: 'AltText', args: '"Object", "A"', category: 'Objects', help: 'Alterable text',
  fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); return i ? i.strings[String(a[1] ?? 'A').toUpperCase()] || '' : ''; },
});
fn({
  name: 'Count', args: '"Object"', category: 'Objects', help: 'How many exist (an object group counts all its objects)',
  fn: (rt, ctx, a) => {
    const self = (ctx && ctx.self) || rt.selfInst;
    if (self && (a[0] === SELF_REF || isSelfName(a[0]))) return self.dead ? 0 : 1;
    const d = rt.refTarget(a[0]);
    return d ? rt.instancesOf(d.id).length : 0;
  },
});
objFn('InstanceID', 'A number no other copy has while the game runs (tells copies apart)', (i) => i.uid);
fn({
  name: 'Distance', args: '"Object1", "Object2"', category: 'Objects', help: 'Distance between two objects',
  fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); const j = rt.refInstance(ctx, a[1]); return i && j ? Math.hypot(j.x - i.x, j.y - i.y) : 0; },
});
fn({ name: 'OnGround', args: '"Object"', category: 'Objects', help: '1 if a platform object stands on the ground', fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); return i && i.mv && i.mv.onGround ? 1 : 0; } });
fn({
  name: 'ImageWidth', args: '"Object"', category: 'Objects', help: 'Width of the current animation picture',
  fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); if (!i || !i.anim) return 0; const { entry } = currentFrameEntry(i); const m = entry && rt.project.assets.images[entry.img]; return m ? m.w : 0; },
});

export const LETTER_LIST = LETTERS;
export const SPEED_PX = SPEED_UNIT;
