// Built-in movements. Speeds use a 0..100 scale where one unit is SPEED_UNIT (6) pixels per second.
import { registry } from './registry.js';
import { SPEED_UNIT, dirVector, dirTowards, angleToDir, dirToAngle, clamp } from './util.js';
import { SOLID, PLATFORM_ONLY, LADDER } from './runtime.js';

export const ARROW_KEYS = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };
const ACCEL_UNIT = 20; // accel/decel 0..100 -> px/s^2
const GRAVITY_UNIT = 75; // gravity 0..100 -> px/s^2
const JUMP_UNIT = 12; // jump strength 0..100 -> px/s
const FALL_UNIT = 12;

const keyField = (key, label) => ({ key, label, type: 'key' });

registry.registerMovement({
  type: 'static',
  name: 'Static',
  description: 'Does not move by itself. Events can still set its position.',
  defaults: () => ({}),
  schema: [],
  init(inst) {
    inst.mv = {};
  },
  step() {},
  state: () => 'stopped',
});

// ------------------------------------------------------------------ Bouncing ball
registry.registerMovement({
  type: 'bouncing',
  name: 'Bouncing Ball',
  description: 'Moves in a straight line and bounces off obstacles (and the frame edges if you tick it).',
  defaults: () => ({ speed: 30, dirs: [4, 12, 20, 28], decel: 0, bounceObstacles: true, bounceEdges: false, randomizer: 0 }),
  schema: [
    { key: 'speed', label: 'Speed', type: 'number', min: 0, max: 100 },
    { key: 'dirs', label: 'Starting directions', type: 'dirs', hint: 'One is picked at random when the object is created.' },
    { key: 'decel', label: 'Deceleration', type: 'number', min: 0, max: 100 },
    { key: 'randomizer', label: 'Bounce randomizer', type: 'number', min: 0, max: 100 },
    { key: 'bounceObstacles', label: 'Bounce off obstacles', type: 'bool' },
    { key: 'bounceEdges', label: 'Bounce at frame edges', type: 'bool' },
  ],
  init(inst, rt) {
    const c = inst.mvConf;
    inst.speed = Number(c.speed) || 0;
    const dirs = Array.isArray(c.dirs) && c.dirs.length ? c.dirs : [0];
    inst.dir = dirs[rt.random(dirs.length)] | 0;
    inst.mv = { baseSpeed: inst.speed };
  },
  step(inst, rt, dt) {
    const c = inst.mvConf;
    if (inst.speed <= 0) return;
    let v = dirVector(inst.dir);
    let dist = inst.speed * SPEED_UNIT * dt;
    const steps = Math.max(1, Math.ceil(dist / 2));
    const stepLen = dist / steps;
    for (let i = 0; i < steps; i++) {
      const nx = inst.x + v.x * stepLen;
      const ny = inst.y + v.y * stepLen;
      if (c.bounceObstacles && rt.obstacleAt(inst, nx, ny, SOLID)) {
        const hitX = !!rt.obstacleAt(inst, nx, inst.y, SOLID);
        const hitY = !!rt.obstacleAt(inst, inst.x, ny, SOLID);
        if (hitX && !hitY) inst.dir = (16 - inst.dir + 32) % 32;
        else if (hitY && !hitX) inst.dir = (32 - inst.dir) % 32;
        else inst.dir = (inst.dir + 16) % 32;
        randomize(inst, rt, c.randomizer);
        v = dirVector(inst.dir);
        continue;
      }
      inst.x = nx;
      inst.y = ny;
    }
    if (c.bounceEdges) bounceOffEdges(inst, rt, c.randomizer);
    if (c.decel > 0) inst.speed = Math.max(0, inst.speed - c.decel * dt);
  },
  state: (inst) => (inst.speed > 0 ? 'walking' : 'stopped'),
});

function randomize(inst, rt, amount) {
  if (!amount) return;
  const spread = Math.round((amount / 100) * 4);
  if (spread > 0) inst.dir = (inst.dir + rt.random(spread * 2 + 1) - spread + 32) % 32;
}

function bounceOffEdges(inst, rt, randomizer) {
  const b = rt.bounds(inst);
  const v = dirVector(inst.dir);
  let bounced = false;
  if ((b.x1 < 0 && v.x < 0) || (b.x2 > rt.frame.width && v.x > 0)) {
    inst.dir = (16 - inst.dir + 32) % 32;
    inst.x += b.x1 < 0 ? -b.x1 : rt.frame.width - b.x2;
    bounced = true;
  }
  if ((b.y1 < 0 && v.y < 0) || (b.y2 > rt.frame.height && v.y > 0)) {
    inst.dir = (32 - inst.dir) % 32;
    inst.y += b.y1 < 0 ? -b.y1 : rt.frame.height - b.y2;
    bounced = true;
  }
  if (bounced) randomize(inst, rt, randomizer);
}

/** Generic bounce used by the "Bounce" action: back off to the last position and reflect. */
export function bounceInstance(inst, rt) {
  const other = inst.flags.lastHit;
  inst.x = inst.prevX;
  inst.y = inst.prevY;
  if (other && !other.dead) {
    const a = rt.bounds(inst);
    const b = rt.bounds(other);
    const ow = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const oh = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    const v = dirVector(inst.dir);
    // Decide from where the other object sits relative to us.
    const cx = (a.x1 + a.x2) / 2 - (b.x1 + b.x2) / 2;
    const cy = (a.y1 + a.y2) / 2 - (b.y1 + b.y2) / 2;
    const horizontalHit = ow > 0 && oh > 0 ? ow < oh : Math.abs(cx) / (b.x2 - b.x1 || 1) > Math.abs(cy) / (b.y2 - b.y1 || 1);
    if (horizontalHit && v.x * cx < 0) inst.dir = (16 - inst.dir + 32) % 32;
    else if (!horizontalHit && v.y * cy < 0) inst.dir = (32 - inst.dir) % 32;
    else inst.dir = (inst.dir + 16) % 32;
  } else {
    inst.dir = (inst.dir + 16) % 32;
  }
  if (inst.mv) {
    if (inst.mv.vx !== undefined) inst.mv.vx = -inst.mv.vx;
    if (inst.mv.vy !== undefined && inst.mvType !== 'platform') inst.mv.vy = -inst.mv.vy;
  }
  randomize(inst, rt, inst.mvConf && inst.mvConf.randomizer);
}

// ------------------------------------------------------------------ Eight directions
registry.registerMovement({
  type: 'eightdir',
  name: 'Eight Directions',
  description: 'The player steers with the keyboard in 8 (or 4) directions.',
  defaults: () => ({ speed: 40, accel: 60, decel: 60, dirs: 8, player: true, keys: { ...ARROW_KEYS }, blocked: true }),
  schema: [
    { key: 'speed', label: 'Speed', type: 'number', min: 0, max: 100 },
    { key: 'accel', label: 'Acceleration', type: 'number', min: 0, max: 100 },
    { key: 'decel', label: 'Deceleration', type: 'number', min: 0, max: 100 },
    { key: 'dirs', label: 'Directions', type: 'select', options: [[8, '8 directions'], [4, '4 directions']] },
    { key: 'player', label: 'Controlled by keyboard', type: 'bool' },
    { key: 'blocked', label: 'Stopped by obstacles', type: 'bool' },
    keyField('keys.left', 'Left key'), keyField('keys.right', 'Right key'), keyField('keys.up', 'Up key'), keyField('keys.down', 'Down key'),
  ],
  init(inst) {
    inst.mv = { vx: 0, vy: 0, max: Number(inst.mvConf.speed) || 0, ix: 0, iy: 0 };
    inst.speed = 0;
  },
  step(inst, rt, dt) {
    const c = inst.mvConf;
    const m = inst.mv;
    const keys = { ...ARROW_KEYS, ...(c.keys || {}) };
    let ix = m.ix || 0;
    let iy = m.iy || 0;
    if (c.player !== false && !m.disabled) {
      const d = rt.input.down;
      ix = (d.has(keys.right) ? 1 : 0) - (d.has(keys.left) ? 1 : 0);
      iy = (d.has(keys.down) ? 1 : 0) - (d.has(keys.up) ? 1 : 0);
      if (Number(c.dirs) === 4 && ix && iy) iy = 0;
    }
    const max = m.max * SPEED_UNIT;
    const len = Math.hypot(ix, iy) || 1;
    const tx = (ix / len) * max;
    const ty = (iy / len) * max;
    const acc = (Number(c.accel) || 100) * ACCEL_UNIT * dt;
    const dec = (Number(c.decel) || 100) * ACCEL_UNIT * dt;
    m.vx = approach(m.vx, tx, ix ? acc : dec);
    m.vy = approach(m.vy, ty, iy ? acc : dec);
    if (c.blocked !== false) {
      if (!moveAxis(inst, rt, m.vx * dt, 0, SOLID)) m.vx = 0;
      if (!moveAxis(inst, rt, 0, m.vy * dt, SOLID)) m.vy = 0;
    } else {
      inst.x += m.vx * dt;
      inst.y += m.vy * dt;
    }
    const sp = Math.hypot(m.vx, m.vy);
    inst.speed = sp / SPEED_UNIT;
    if (sp > 1) inst.dir = angleToDir((Math.atan2(-m.vy, m.vx) * 180) / Math.PI);
  },
  state: (inst) => (inst.speed > 0.5 ? 'walking' : 'stopped'),
});

function approach(v, target, amount) {
  if (v < target) return Math.min(target, v + amount);
  if (v > target) return Math.max(target, v - amount);
  return v;
}

/** Close a sub-pixel gap after being blocked, so objects rest flush against what stopped them. */
function snapToContact(inst, rt, sx, sy, kinds, extraBlock) {
  if (sx) {
    const tx = sx > 0 ? Math.ceil(inst.x - 1e-9) : Math.floor(inst.x + 1e-9);
    if (tx !== inst.x && !rt.obstacleAt(inst, tx, inst.y, kinds) && !(extraBlock && extraBlock(tx, inst.y))) inst.x = tx;
  }
  if (sy) {
    const ty = sy > 0 ? Math.ceil(inst.y - 1e-9) : Math.floor(inst.y + 1e-9);
    if (ty !== inst.y && !rt.obstacleAt(inst, inst.x, ty, kinds) && !(extraBlock && extraBlock(inst.x, ty))) inst.y = ty;
  }
}

/** Move by (dx, dy) one pixel at a time, stopping at obstacles. Returns false if blocked. */
function moveAxis(inst, rt, dx, dy, kinds) {
  let remaining = dx || dy;
  const horiz = dx !== 0;
  while (Math.abs(remaining) > 1e-9) {
    const s = Math.sign(remaining) * Math.min(1, Math.abs(remaining));
    const nx = horiz ? inst.x + s : inst.x;
    const ny = horiz ? inst.y : inst.y + s;
    if (rt.obstacleAt(inst, nx, ny, kinds)) {
      snapToContact(inst, rt, horiz ? Math.sign(s) : 0, horiz ? 0 : Math.sign(s), kinds);
      return false;
    }
    inst.x = nx;
    inst.y = ny;
    remaining -= s;
  }
  return true;
}

// ------------------------------------------------------------------ Platform
registry.registerMovement({
  type: 'platform',
  name: 'Platform',
  description: 'Side-view running and jumping with gravity, jump-through platforms and ladders.',
  defaults: () => ({
    speed: 50, accel: 80, decel: 80, gravity: 20, jump: 50, maxFall: 80, player: true,
    keys: { ...ARROW_KEYS }, jumpKey: 'Space', jumpWithUp: true, variableJump: true, stayInFrame: false, stepUp: 4, climb: 25,
  }),
  schema: [
    { key: 'speed', label: 'Max speed', type: 'number', min: 0, max: 100 },
    { key: 'accel', label: 'Acceleration', type: 'number', min: 0, max: 100 },
    { key: 'decel', label: 'Deceleration', type: 'number', min: 0, max: 100 },
    { key: 'gravity', label: 'Gravity', type: 'number', min: 0, max: 100 },
    { key: 'jump', label: 'Jump strength', type: 'number', min: 0, max: 100 },
    { key: 'maxFall', label: 'Max fall speed', type: 'number', min: 0, max: 100 },
    { key: 'climb', label: 'Ladder speed', type: 'number', min: 0, max: 100 },
    { key: 'stepUp', label: 'Step-up height (px)', type: 'number', min: 0, max: 16 },
    { key: 'player', label: 'Controlled by keyboard', type: 'bool' },
    { key: 'variableJump', label: 'Release jump to jump lower', type: 'bool' },
    { key: 'stayInFrame', label: 'Stay inside the frame sides', type: 'bool' },
    keyField('jumpKey', 'Jump key'),
    { key: 'jumpWithUp', label: 'Up key also jumps', type: 'bool' },
    keyField('keys.left', 'Left key'), keyField('keys.right', 'Right key'), keyField('keys.up', 'Up key (ladders)'), keyField('keys.down', 'Down key (ladders)'),
  ],
  init(inst) {
    inst.mv = { vx: 0, vy: 0, max: Number(inst.mvConf.speed) || 0, onGround: false, climbing: false, jumped: false, jumpRequest: false };
    inst.speed = 0;
  },
  step(inst, rt, dt) {
    const c = inst.mvConf;
    const m = inst.mv;
    const keys = { ...ARROW_KEYS, ...(c.keys || {}) };
    const d = rt.input.down;
    const ctl = c.player !== false && !m.disabled;
    const left = ctl && d.has(keys.left);
    const right = ctl && d.has(keys.right);
    const up = ctl && d.has(keys.up);
    const down = ctl && d.has(keys.down);
    const max = m.max * SPEED_UNIT;
    const acc = (Number(c.accel) || 100) * ACCEL_UNIT * dt;
    const dec = (Number(c.decel) || 100) * ACCEL_UNIT * dt;
    if (right && !left) m.vx = m.vx < 0 ? approach(m.vx, max, acc + dec) : approach(m.vx, max, acc);
    else if (left && !right) m.vx = m.vx > 0 ? approach(m.vx, -max, acc + dec) : approach(m.vx, -max, acc);
    else m.vx = approach(m.vx, 0, dec);
    if (Math.abs(m.vx) > max && max >= 0) m.vx = Math.sign(m.vx) * max;

    // Ladders
    const onLadder = !!rt.obstacleAt(inst, inst.x, inst.y, LADDER);
    if (onLadder && (up || down) && !m.climbing) {
      m.climbing = true;
      m.vy = 0;
    }
    if (m.climbing && !onLadder) m.climbing = false;

    // Jumping
    const jumpKeys = [c.jumpKey || 'Space'];
    if (c.jumpWithUp && !onLadder) jumpKeys.push(keys.up);
    // A key press jumps only from the ground or a ladder; the "Jump" action ('force') also works in mid-air,
    // which is what stomp-bounces and double jumps need.
    const forced = m.jumpRequest === 'force';
    const keyJump = (ctl && jumpKeys.some((k) => rt.input.pressed.has(k))) || m.jumpRequest === true;
    m.jumpRequest = false;
    if (forced || (keyJump && (m.onGround || m.climbing))) {
      m.vy = -(Number(c.jump) || 0) * JUMP_UNIT;
      m.onGround = false;
      m.climbing = false;
      m.jumped = !forced;
    }
    if (m.climbing) {
      const cs = (Number(c.climb) || 25) * SPEED_UNIT;
      m.vy = up ? -cs : down ? cs : 0;
    } else {
      m.vy += (Number(c.gravity) || 0) * GRAVITY_UNIT * dt;
      const maxFall = (Number(c.maxFall) || 80) * FALL_UNIT;
      if (m.vy > maxFall) m.vy = maxFall;
      if (c.variableJump && m.jumped && m.vy < 0 && ctl && !jumpKeys.some((k) => d.has(k))) {
        m.vy *= 0.5;
        m.jumped = false;
      }
    }

    // Horizontal, with small steps up (slopes, stairs).
    const wasOnGround = m.onGround;
    let remaining = m.vx * dt;
    const stepUp = clamp(Number(c.stepUp) || 0, 0, 16);
    while (Math.abs(remaining) > 1e-9) {
      const s = Math.sign(remaining) * Math.min(1, Math.abs(remaining));
      if (!rt.obstacleAt(inst, inst.x + s, inst.y, SOLID)) {
        inst.x += s;
      } else {
        let climbed = false;
        if (wasOnGround && stepUp > 0) {
          for (let k = 1; k <= stepUp; k++) {
            if (!rt.obstacleAt(inst, inst.x + s, inst.y - k, SOLID)) {
              inst.x += s;
              inst.y -= k;
              climbed = true;
              break;
            }
          }
        }
        if (!climbed) {
          snapToContact(inst, rt, Math.sign(s), 0, SOLID);
          m.vx = 0;
          break;
        }
      }
      remaining -= s;
    }
    if (c.stayInFrame) {
      const b = rt.bounds(inst);
      if (b.x1 < 0) { inst.x -= b.x1; m.vx = Math.max(0, m.vx); }
      if (b.x2 > rt.frame.width) { inst.x -= b.x2 - rt.frame.width; m.vx = Math.min(0, m.vx); }
    }

    // Vertical
    remaining = m.vy * dt;
    let landed = false;
    while (Math.abs(remaining) > 1e-9) {
      const s = Math.sign(remaining) * Math.min(1, Math.abs(remaining));
      if (s > 0) {
        const solid = rt.obstacleAt(inst, inst.x, inst.y + s, SOLID);
        const plat = !m.climbing && !solid && landsOnPlatform(inst, rt, s);
        if (solid || plat) {
          snapToContact(inst, rt, 0, 1, SOLID, (x, y) => !!rt.obstacleAt(inst, x, y, PLATFORM_ONLY) && !rt.obstacleAt(inst, inst.x, inst.y, PLATFORM_ONLY) && plat);
          m.vy = 0;
          landed = true;
          break;
        }
      } else if (rt.obstacleAt(inst, inst.x, inst.y + s, SOLID)) {
        snapToContact(inst, rt, 0, -1, SOLID);
        m.vy = 0;
        break;
      }
      inst.y += s;
      remaining -= s;
    }
    m.onGround = landed || (m.vy >= 0 && standing(inst, rt));
    // Walk down slopes instead of hopping off them.
    if (wasOnGround && !m.onGround && m.vy >= 0 && stepUp > 0 && !m.climbing) {
      for (let k = 1; k <= stepUp; k++) {
        if (rt.obstacleAt(inst, inst.x, inst.y + k + 1, SOLID) && !rt.obstacleAt(inst, inst.x, inst.y + k, SOLID)) {
          inst.y += k;
          m.onGround = true;
          m.vy = 0;
          break;
        }
      }
    }
    if (m.onGround) m.jumped = false;
    if (m.vx > 1) inst.dir = 0;
    else if (m.vx < -1) inst.dir = 16;
    inst.speed = Math.abs(m.vx) / SPEED_UNIT;
  },
  state(inst) {
    const m = inst.mv;
    if (m.climbing) return 'climbing';
    if (!m.onGround) return m.vy < 0 ? 'jumping' : 'falling';
    return Math.abs(m.vx) > 1 ? 'walking' : 'stopped';
  },
});

function landsOnPlatform(inst, rt, s) {
  // A jump-through platform only blocks when we were fully above it a moment ago.
  const below = rt.obstacleAt(inst, inst.x, inst.y + s, PLATFORM_ONLY);
  if (!below) return false;
  const b = rt.bounds(inst);
  const pb = rt.bounds(below);
  return b.y2 <= pb.y1 + 0.001 && !rt.obstacleAt(inst, inst.x, inst.y, PLATFORM_ONLY);
}

function standing(inst, rt) {
  if (rt.obstacleAt(inst, inst.x, inst.y + 1, SOLID)) return true;
  return landsOnPlatform(inst, rt, 1);
}

// ------------------------------------------------------------------ Mouse
registry.registerMovement({
  type: 'mouse',
  name: 'Mouse',
  description: 'Follows the mouse pointer, optionally kept inside a box around its start point.',
  defaults: () => ({ constrain: false, x1: -100, y1: -100, x2: 100, y2: 100 }),
  schema: [
    { key: 'constrain', label: 'Keep inside a box', type: 'bool' },
    { key: 'x1', label: 'Box left (from start)', type: 'number' },
    { key: 'x2', label: 'Box right (from start)', type: 'number' },
    { key: 'y1', label: 'Box top (from start)', type: 'number' },
    { key: 'y2', label: 'Box bottom (from start)', type: 'number' },
  ],
  init(inst) {
    inst.mv = { ox: inst.x, oy: inst.y, moving: false };
  },
  step(inst, rt) {
    if (!rt.input.mouse.inside || inst.mv.disabled) return;
    const c = inst.mvConf;
    const w = rt.mouseWorld();
    let nx = w.x;
    let ny = w.y;
    if (c.constrain) {
      nx = clamp(nx, inst.mv.ox + Number(c.x1), inst.mv.ox + Number(c.x2));
      ny = clamp(ny, inst.mv.oy + Number(c.y1), inst.mv.oy + Number(c.y2));
    }
    const moved = Math.hypot(nx - inst.x, ny - inst.y);
    if (moved > 0.5) inst.dir = dirTowards(inst.x, inst.y, nx, ny);
    inst.mv.moving = moved > 0.5;
    inst.speed = (moved * rt.fps) / SPEED_UNIT;
    inst.x = nx;
    inst.y = ny;
  },
  state: (inst) => (inst.mv.moving ? 'walking' : 'stopped'),
});

// ------------------------------------------------------------------ Path
registry.registerMovement({
  type: 'path',
  name: 'Path',
  description: 'Follows a list of points (relative to where it starts), with loop and reverse options.',
  defaults: () => ({ speed: 25, nodes: [{ x: 120, y: 0 }, { x: 0, y: 0 }], loop: true, reverse: false, reposition: false }),
  schema: [
    { key: 'speed', label: 'Speed', type: 'number', min: 0, max: 100 },
    { key: 'nodes', label: 'Points (relative to start)', type: 'path' },
    { key: 'loop', label: 'Loop', type: 'bool' },
    { key: 'reverse', label: 'Go back along the path at the end', type: 'bool' },
    { key: 'reposition', label: 'Jump back to the start when looping', type: 'bool' },
  ],
  init(inst) {
    inst.speed = Number(inst.mvConf.speed) || 0;
    inst.mv = { ox: inst.x, oy: inst.y, idx: 0, forward: true, done: false, baseSpeed: inst.speed };
  },
  step(inst, rt, dt) {
    const c = inst.mvConf;
    const m = inst.mv;
    const pts = [{ x: 0, y: 0 }, ...(Array.isArray(c.nodes) ? c.nodes : [])].map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }));
    if (pts.length < 2 || m.done || inst.speed <= 0) return;
    let dist = inst.speed * SPEED_UNIT * dt;
    let guard = 0;
    while (dist > 1e-9 && guard++ < 64) {
      const ti = m.forward ? m.idx + 1 : m.idx - 1;
      const tx = m.ox + pts[ti].x;
      const ty = m.oy + pts[ti].y;
      const dx = tx - inst.x;
      const dy = ty - inst.y;
      const len = Math.hypot(dx, dy);
      if (len > 0.001) inst.dir = dirTowards(inst.x, inst.y, tx, ty);
      if (len <= dist) {
        inst.x = tx;
        inst.y = ty;
        dist -= len;
        m.idx = ti;
        const atEnd = m.forward ? m.idx === pts.length - 1 : m.idx === 0;
        if (atEnd) {
          inst.flags.pathEnd = true;
          if (c.reverse) {
            if (!m.forward && !c.loop) { m.done = true; break; }
            m.forward = !m.forward;
          } else if (c.loop) {
            if (c.reposition) {
              inst.x = m.ox;
              inst.y = m.oy;
            } else {
              m.ox = inst.x - pts[0].x;
              m.oy = inst.y - pts[0].y;
            }
            m.idx = 0;
            m.forward = true;
          } else {
            m.done = true;
            break;
          }
        }
      } else {
        inst.x += (dx / len) * dist;
        inst.y += (dy / len) * dist;
        dist = 0;
      }
    }
  },
  state: (inst) => (inst.speed > 0 && !inst.mv.done ? 'walking' : 'stopped'),
});

// ------------------------------------------------------------------ Race car
registry.registerMovement({
  type: 'racecar',
  name: 'Race Car',
  description: 'Drives like a car seen from above: Up speeds up, Down brakes (and reverses), Left and Right steer while moving.',
  defaults: () => ({ speed: 50, accel: 40, decel: 20, brake: 70, turn: 50, reverse: true, rotate: true, player: true, keys: { ...ARROW_KEYS }, blocked: true }),
  schema: [
    { key: 'speed', label: 'Top speed', type: 'number', min: 0, max: 100 },
    { key: 'accel', label: 'Acceleration', type: 'number', min: 0, max: 100 },
    { key: 'decel', label: 'Slowing down when no key is held', type: 'number', min: 0, max: 100 },
    { key: 'brake', label: 'Braking', type: 'number', min: 0, max: 100 },
    { key: 'turn', label: 'Steering speed', type: 'number', min: 0, max: 100 },
    { key: 'reverse', label: 'Can reverse', type: 'bool' },
    { key: 'rotate', label: 'Turn the picture to face where it drives', type: 'bool', hint: 'Uses the right-facing picture and rotates it. Turn it off to use the pictures drawn for each direction.' },
    { key: 'player', label: 'Controlled by keyboard', type: 'bool' },
    { key: 'blocked', label: 'Stopped by obstacles', type: 'bool' },
    keyField('keys.left', 'Steer left key'), keyField('keys.right', 'Steer right key'), keyField('keys.up', 'Accelerate key'), keyField('keys.down', 'Brake key'),
  ],
  init(inst) {
    inst.mv = { v: 0, max: Number(inst.mvConf.speed) || 0, heading: dirToAngle(inst.dir), lastDir: inst.dir, throttle: 0, steer: 0 };
    inst.speed = 0;
    inst.rotating = inst.mvConf.rotate !== false;
  },
  step(inst, rt, dt) {
    const c = inst.mvConf;
    const m = inst.mv;
    // An event changed the direction: drive that way from now on.
    if (inst.dir !== m.lastDir) m.heading = dirToAngle(inst.dir);
    const keys = { ...ARROW_KEYS, ...(c.keys || {}) };
    let throttle = m.throttle || 0;
    let steer = m.steer || 0;
    if (c.player !== false && !m.disabled) {
      const d = rt.input.down;
      throttle = (d.has(keys.up) ? 1 : 0) - (d.has(keys.down) ? 1 : 0);
      steer = (d.has(keys.left) ? 1 : 0) - (d.has(keys.right) ? 1 : 0);
    }
    const max = m.max * SPEED_UNIT;
    const acc = (Number(c.accel) || 0) * ACCEL_UNIT * dt;
    const brk = (Number(c.brake) || 0) * ACCEL_UNIT * dt;
    const dec = (Number(c.decel) || 0) * ACCEL_UNIT * dt;
    if (throttle > 0) m.v = m.v < 0 ? approach(m.v, 0, brk) : approach(m.v, max, acc);
    else if (throttle < 0) m.v = m.v > 0 ? approach(m.v, 0, brk) : approach(m.v, c.reverse === false ? 0 : -max / 2, acc);
    else m.v = approach(m.v, 0, dec);
    // Steer only while rolling, and the other way round when reversing, like a real car.
    if (steer && Math.abs(m.v) > 1) {
      const rate = (Number(c.turn) || 0) * 4; // degrees per second at full steering
      m.heading += steer * rate * dt * Math.sign(m.v) * Math.min(1, Math.abs(m.v) / (0.3 * (max || 1)));
    }
    m.heading = ((m.heading % 360) + 360) % 360;
    const rad = (m.heading * Math.PI) / 180;
    const dx = Math.cos(rad) * m.v * dt;
    const dy = -Math.sin(rad) * m.v * dt;
    if (c.blocked !== false) {
      const okX = moveAxis(inst, rt, dx, 0, SOLID);
      const okY = moveAxis(inst, rt, 0, dy, SOLID);
      if (!okX || !okY) m.v *= 0.5;
    } else {
      inst.x += dx;
      inst.y += dy;
    }
    inst.dir = angleToDir(m.heading);
    m.lastDir = inst.dir;
    inst.rotating = c.rotate !== false;
    if (inst.rotating) inst.angle = m.heading;
    inst.speed = Math.abs(m.v) / SPEED_UNIT;
  },
  state: (inst) => (inst.speed > 0.5 ? 'walking' : 'stopped'),
});

export function movementState(inst, rt) {
  const mv = rt.registry.movements.get(inst.mvType);
  return mv && mv.state ? mv.state(inst, rt) : 'stopped';
}
