// Gamepads through the browser Gamepad API ("standard" layout). The runtime polls once per tick, so the
// conditions see clean pressed / held / released edges. Games number pads 1 to 4; 0 means "any pad".
//
// Browsers only show a pad to a page after one of its buttons is pressed while the page is open, so a pad that
// was plugged in before the page loaded turns up after its first button press (and that press still counts).
// No DOM here: the pad list comes from a `source` function (navigator.getGamepads by default), which tests
// replace with a mock.

/** Standard-layout button numbers with Xbox-style names. Other numbers are "raw" buttons. */
export const PAD_BUTTONS = [
  [0, 'A'], [1, 'B'], [2, 'X'], [3, 'Y'], [4, 'LB'], [5, 'RB'], [6, 'LT'], [7, 'RT'], [8, 'Back'], [9, 'Start'],
  [10, 'L3'], [11, 'R3'], [12, 'D-pad up'], [13, 'D-pad down'], [14, 'D-pad left'], [15, 'D-pad right'], [16, 'Home'],
];
export const RAW_BUTTONS = 32;
export const PAD_SLOTS = 4;
export const DEFAULT_DEAD_ZONE = 0.25;

const BUTTON_ALIASES = {
  a: 0, cross: 0, b: 1, circle: 1, x: 2, square: 2, y: 3, triangle: 3,
  lb: 4, l1: 4, leftbumper: 4, rb: 5, r1: 5, rightbumper: 5, lt: 6, l2: 6, lefttrigger: 6, rt: 7, r2: 7, righttrigger: 7,
  back: 8, select: 8, view: 8, share: 8, start: 9, menu: 9, options: 9, l3: 10, ls: 10, leftstick: 10, r3: 11, rs: 11, rightstick: 11,
  up: 12, dpadup: 12, down: 13, dpaddown: 13, left: 14, dpadleft: 14, right: 15, dpadright: 15, home: 16, guide: 16, ps: 16, xbox: 16,
};

/** A button number from a number, "7", "A", "LB", "D-pad up", ... (-1 when unknown). */
export function buttonIndex(ref) {
  if (typeof ref === 'number') return Number.isInteger(ref) && ref >= 0 ? ref : -1;
  const s = String(ref ?? '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  const key = s.toLowerCase().replace(/[\s_-]+/g, '');
  return BUTTON_ALIASES[key] ?? -1;
}

export function buttonName(i) {
  const named = PAD_BUTTONS.find(([n]) => n === i);
  return named ? named[1] : `Button ${i}`;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/**
 * Radial dead zone: inside `dz` the stick reads 0; outside, the rest of the range is stretched back to 0..1 so
 * small pushes still give small values. Returns [x, y].
 */
export function applyDeadZone(x, y, dz = DEFAULT_DEAD_ZONE) {
  const d = Math.max(0, Math.min(0.99, num(dz, DEFAULT_DEAD_ZONE)));
  const m = Math.hypot(x, y);
  if (!(m > d)) return [0, 0];
  const k = Math.min(1, (m - d) / (1 - d)) / m;
  return [x * k, y * k];
}

/** Which of 8 ways a stick points: 0 right, 1 up-right, 2 up, 3 up-left, 4 left, 5 down-left, 6 down, 7 down-right; -1 when centred. */
export function stickSector(x, y, dz = DEFAULT_DEAD_ZONE) {
  const [dx, dy] = applyDeadZone(x, y, dz);
  if (!dx && !dy) return -1;
  const a = Math.atan2(-dy, dx);
  return ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8;
}

/**
 * Does a stick sector match a direction name? Up/down/left/right also match the two diagonals next to them,
 * like holding two arrow keys, so "Stick pushed right" and "Stick pushed up" are both true up-right.
 */
export const STICK_DIRECTIONS = {
  any: [0, 1, 2, 3, 4, 5, 6, 7],
  right: [7, 0, 1], up: [1, 2, 3], left: [3, 4, 5], down: [5, 6, 7],
  upright: [1], upleft: [3], downleft: [5], downright: [7],
};

function defaultSource() {
  try {
    if (typeof navigator !== 'undefined' && navigator && typeof navigator.getGamepads === 'function') return navigator.getGamepads();
  } catch {
    // some browsers throw when the page isn't allowed to use gamepads
  }
  return [];
}

class PadState {
  constructor(slot) {
    this.slot = slot;
    this.connected = false;
    this.index = -1;
    this.id = '';
    this.mapping = '';
    this.values = [];
    this.down = [];
    this.prev = [];
    this.axes = [];
    this.pad = null;
  }

  update(gp) {
    this.pad = gp;
    this.id = String(gp.id || '');
    this.mapping = String(gp.mapping || '');
    const buttons = gp.buttons || [];
    this.values = [];
    this.down = [];
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i];
      const value = typeof b === 'number' ? b : num(b && b.value, b && b.pressed ? 1 : 0);
      this.values[i] = clamp01(value);
      this.down[i] = typeof b === 'object' && b && typeof b.pressed === 'boolean' ? b.pressed : value > 0.5;
    }
    this.axes = Array.from(gp.axes || [], (v) => Math.max(-1, Math.min(1, num(v))));
  }

  disconnect() {
    this.connected = false;
    this.index = -1;
    this.pad = null;
    this.values = [];
    this.down = [];
    this.axes = [];
  }
}

export class GamepadInput {
  /** @param {() => Array} source returns the pad list (like navigator.getGamepads()) */
  constructor(source = defaultSource) {
    this.source = source;
    this.slots = Array.from({ length: PAD_SLOTS }, (_, i) => new PadState(i + 1));
    this.joined = new Set(); // slots that connected during the last poll
    this.left = new Set(); // slots that disconnected during the last poll
    this.seenAny = false;
  }

  /** Read every pad once (the runtime does this at the start of each tick). */
  poll() {
    this.joined.clear();
    this.left.clear();
    for (const s of this.slots) s.prev = s.down;
    let list = null;
    try {
      list = this.source ? this.source() : null;
    } catch {
      list = null;
    }
    const seen = new Set();
    for (const gp of list || []) {
      if (!gp || gp.connected === false) continue;
      const index = Number.isInteger(gp.index) ? gp.index : -1;
      let s = this.slots.find((x) => x.connected && x.index === index && !seen.has(x));
      if (!s) {
        // A new pad gets the lowest free number and keeps it until it is unplugged.
        s = this.slots.find((x) => !x.connected);
        if (!s) continue;
        s.connected = true;
        s.index = index;
        s.prev = [];
        this.joined.add(s.slot);
        this.seenAny = true;
      }
      s.update(gp);
      seen.add(s);
    }
    for (const s of this.slots) {
      if (s.connected && !seen.has(s)) {
        s.disconnect();
        this.left.add(s.slot);
      }
    }
  }

  /** Pads a condition looks at: pad 1-4, or every connected pad for 0 ("any pad"). */
  padsFor(pad) {
    const n = Math.trunc(num(pad));
    if (n >= 1 && n <= PAD_SLOTS) return [this.slots[n - 1]];
    return this.slots;
  }

  pad(n) {
    const k = Math.trunc(num(n));
    if (k >= 1 && k <= PAD_SLOTS) return this.slots[k - 1].connected ? this.slots[k - 1] : null;
    return this.slots.find((s) => s.connected) || null;
  }

  held(pad, button) {
    const b = buttonIndex(button);
    return b >= 0 && this.padsFor(pad).some((s) => !!s.down[b]);
  }

  pressed(pad, button) {
    const b = buttonIndex(button);
    return b >= 0 && this.padsFor(pad).some((s) => !!s.down[b] && !s.prev[b]);
  }

  released(pad, button) {
    const b = buttonIndex(button);
    return b >= 0 && this.padsFor(pad).some((s) => !s.down[b] && !!s.prev[b]);
  }

  anyPressed(pad) {
    return this.padsFor(pad).some((s) => s.down.some((d, i) => d && !s.prev[i]));
  }

  buttonValue(pad, button) {
    const b = buttonIndex(button);
    if (b < 0) return 0;
    let best = 0;
    for (const s of this.padsFor(pad)) best = Math.max(best, s.values[b] || 0);
    return best;
  }

  /** Raw stick position (no dead zone): stick 'left' | 'right' | 'dpad' | 'move' (left stick or D-pad). */
  rawStick(s, stick) {
    const k = String(stick || 'left').toLowerCase().replace(/[\s_-]+/g, '');
    const dpad = () => [(s.down[15] ? 1 : 0) - (s.down[14] ? 1 : 0), (s.down[13] ? 1 : 0) - (s.down[12] ? 1 : 0)];
    if (k === 'right' || k === 'rightstick' || k === 'r') return [s.axes[2] || 0, s.axes[3] || 0];
    if (k === 'dpad') return dpad();
    const left = [s.axes[0] || 0, s.axes[1] || 0];
    if (k === 'move' || k === 'leftordpad' || k === 'any') {
      const d = dpad();
      return d[0] || d[1] ? d : left;
    }
    return left;
  }

  /** Stick position after the dead zone, -1..1 each way (y is -1 at the top, like screen Y). Any pad: the one pushed furthest. */
  stick(pad, stick = 'left', dz = DEFAULT_DEAD_ZONE) {
    let best = [0, 0];
    let bestM = 0;
    for (const s of this.padsFor(pad)) {
      if (!s.connected) continue;
      const [x, y] = this.rawStick(s, stick);
      const v = applyDeadZone(x, y, dz);
      const m = Math.hypot(v[0], v[1]);
      if (m > bestM) {
        best = v;
        bestM = m;
      }
    }
    return best;
  }

  stickPushed(pad, stick, dir = 'any', dz = DEFAULT_DEAD_ZONE) {
    const want = STICK_DIRECTIONS[String(dir || 'any').toLowerCase().replace(/[\s_-]+/g, '')] || STICK_DIRECTIONS.any;
    return this.padsFor(pad).some((s) => {
      if (!s.connected) return false;
      const [x, y] = this.rawStick(s, stick);
      const sector = stickSector(x, y, dz);
      return sector >= 0 && want.includes(sector);
    });
  }

  /** Trigger 0..1: 'left' (LT) or 'right' (RT). */
  trigger(pad, which = 'left') {
    const k = String(which || 'left').toLowerCase();
    return this.buttonValue(pad, k === 'right' || k === 'rt' || k === 'r' || k === 'r2' ? 7 : 6);
  }

  connected(pad) {
    return this.padsFor(pad).some((s) => s.connected);
  }

  justConnected(pad) {
    return this.padsFor(pad).some((s) => this.joined.has(s.slot));
  }

  justDisconnected(pad) {
    return this.padsFor(pad).some((s) => this.left.has(s.slot));
  }

  count() {
    return this.slots.filter((s) => s.connected).length;
  }

  /** The pad's name as the browser reports it, without the vendor/product numbers some browsers add. */
  name(pad) {
    const s = this.pad(pad);
    if (!s) return '';
    return s.id.replace(/\s*\((?:[^()]*?)Vendor:[^)]*\)\s*$/i, '').trim() || s.id;
  }

  /** Rumble (strength 0..1, seconds) on pads that can; a no-op elsewhere. Returns how many pads rumbled. */
  rumble(pad, strength = 0.5, seconds = 0.2) {
    const k = clamp01(num(strength, 0.5));
    const ms = Math.max(0, Math.min(5000, Math.round(num(seconds, 0.2) * 1000)));
    let n = 0;
    for (const s of this.padsFor(pad)) {
      const gp = s.connected && s.pad;
      if (!gp) continue;
      try {
        const act = gp.vibrationActuator;
        if (act && typeof act.playEffect === 'function') {
          const r = act.playEffect('dual-rumble', { startDelay: 0, duration: ms, strongMagnitude: k, weakMagnitude: k });
          if (r && typeof r.catch === 'function') r.catch(() => {});
          n++;
        } else if (gp.hapticActuators && gp.hapticActuators[0] && typeof gp.hapticActuators[0].pulse === 'function') {
          const r = gp.hapticActuators[0].pulse(k, ms);
          if (r && typeof r.catch === 'function') r.catch(() => {});
          n++;
        }
      } catch {
        // rumble is best effort
      }
    }
    return n;
  }

  /** A plain snapshot for the tester panel: [{ slot, id, mapping, buttons: [{ value, down }], axes }]. */
  snapshot() {
    return this.slots.filter((s) => s.connected).map((s) => ({
      slot: s.slot, id: s.id, mapping: s.mapping, axes: s.axes.slice(),
      buttons: s.values.map((value, i) => ({ value, down: !!s.down[i] })),
      rumble: !!(s.pad && ((s.pad.vibrationActuator && typeof s.pad.vibrationActuator.playEffect === 'function') || (s.pad.hapticActuators && s.pad.hapticActuators.length))),
    }));
  }
}

const PAD_FUNCTIONS = /\b(StickX|StickY|Trigger|PadButton|PadCount|PadName)\s*\(/i;

/** Does a project read gamepads (a Gamepad condition/action, or a gamepad function in an expression)? */
export function projectUsesGamepad(project) {
  const lineUses = (line) => line && (line.objectId === 'gamepad'
    || Object.values(line.params || {}).some((v) => typeof v === 'string' && PAD_FUNCTIONS.test(v)));
  const walk = (items) => (items || []).some((it) => {
    if (!it) return false;
    if (it.type === 'group') return walk(it.events);
    return it.type === 'event' && [...(it.conditions || []), ...(it.actions || [])].some(lineUses);
  });
  if (!project) return false;
  // Frame events, and objects' own events (1.5).
  return (project.frames || []).some((f) => walk(f.events)) || Object.values(project.objects || {}).some((d) => d && walk(d.events));
}
