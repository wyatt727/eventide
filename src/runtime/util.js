// Shared helpers for the Eventide runtime. No DOM access here: the runtime must run in Node for tests.

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

let idCounter = 0;
/** Short unique id. Random part keeps ids unique across sessions and merged projects. */
export function uid(prefix = 'id') {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}${idCounter.toString(36)}`;
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Directions use 32 steps: 0 = right, 8 = up, 16 = left, 24 = down (counter-clockwise). */
export const DIR_COUNT = 32;
export function dirToAngle(dir) {
  return (((dir % 32) + 32) % 32) * (360 / 32);
}
export function angleToDir(deg) {
  const d = Math.round((((deg % 360) + 360) % 360) / (360 / 32));
  return d % 32;
}
export function dirVector(dir) {
  const a = (dirToAngle(dir) * Math.PI) / 180;
  return { x: Math.cos(a), y: -Math.sin(a) };
}
/** Direction (0..31) pointing from (x1,y1) to (x2,y2). Screen y grows downward. */
export function dirTowards(x1, y1, x2, y2) {
  const deg = (Math.atan2(-(y2 - y1), x2 - x1) * 180) / Math.PI;
  return angleToDir(deg);
}

/** Speed scale used by every movement: speed 0..100, one unit = 6 pixels per second. */
export const SPEED_UNIT = 6;

export function deepClone(v) {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

/** Parse a CSS-ish hex color to {r,g,b,a}. */
export function parseColor(str) {
  if (!str || typeof str !== 'string') return { r: 0, g: 0, b: 0, a: 1 };
  let s = str.trim();
  if (s[0] === '#') s = s.slice(1);
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const n = parseInt(s.slice(0, 6), 16);
  const a = s.length >= 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a };
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}

/** Deterministic PRNG (mulberry32) so tests and replays can seed randomness. */
export function makeRng(seed = Date.now()) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function compare(a, op, b) {
  switch (op) {
    case '=': case '==': return a == b; // eslint-disable-line eqeqeq
    case '!=': case '<>': return a != b; // eslint-disable-line eqeqeq
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
    default: return false;
  }
}

export const COMPARE_OPS = ['=', '!=', '<', '<=', '>', '>='];

/** Walk an event tree (events, groups, comments) depth first. */
export function walkEvents(items, fn, parentGroup = null) {
  for (const item of items || []) {
    fn(item, parentGroup);
    if (item.type === 'group') walkEvents(item.events, fn, item);
  }
}

/** Edit distance between two short strings (case-insensitive), for "did you mean" hints. */
export function editDistance(a, b) {
  // Optimal string alignment distance: inserts, deletes, swaps and two swapped neighbours (Scroe/Score) cost 1.
  const s = String(a).toLowerCase();
  const t = String(b).toLowerCase();
  if (s === t) return 0;
  const rows = [];
  for (let i = 0; i <= s.length; i++) {
    rows.push(new Array(t.length + 1).fill(0));
    rows[i][0] = i;
  }
  for (let j = 0; j <= t.length; j++) rows[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
      rows[i][j] = v;
    }
  }
  return rows[s.length][t.length];
}

/** The closest of `candidates` to `name` when it is close enough to be a likely typo, else null. */
export function closestName(name, candidates) {
  const n = String(name || '');
  if (!n) return null;
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    if (!c) continue;
    const d = editDistance(n, c);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  const limit = Math.max(1, Math.min(3, Math.floor(n.length / 3)));
  if (best !== null && bestD <= limit) return best;
  // A different prefix/suffix of the same word (Rnd vs Random) still counts when one contains the other.
  const low = n.toLowerCase();
  const sub = candidates.find((c) => c && n.length >= 3 && (String(c).toLowerCase().startsWith(low) || low.startsWith(String(c).toLowerCase())));
  return sub || null;
}
