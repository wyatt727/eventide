// On-screen touch controls for phones and tablets: a direction pad and a few action buttons that press the
// same keys the game reads from the keyboard (KeyboardEvent.code values). DOM only. Used by the editor's
// preview window and by exported games. The keys come from the project itself: the direction keys of the
// player-controlled movements, the platform jump key, then the other keys the events test, most used first.

const ARROWS = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };
const KEY_CONDITIONS = new Set(['key_pressed', 'key_down', 'key_released']);
const STEER_MOVEMENTS = new Set(['eightdir', 'platform', 'racecar']);
const MAX_BUTTONS = 4;

/** True on phones and tablets (a coarse pointer, or touch without a mouse). ?touch=1 / ?touch=0 forces it. */
export function wantsTouchControls() {
  if (typeof window === 'undefined') return false;
  const forced = /[?&]touch=([01])/.exec(window.location ? window.location.search : '');
  if (forced) return forced[1] === '1';
  const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
  return mm('(pointer: coarse)') || ((navigator.maxTouchPoints || 0) > 0 && !mm('(pointer: fine)'));
}

/** Short button label for a KeyboardEvent.code. */
export function keyLabel(code) {
  const named = {
    Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Esc', Tab: 'Tab', Backspace: 'Back',
    ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl', AltLeft: 'Alt', AltRight: 'Alt',
    ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
  };
  if (named[code]) return named[code];
  let m = /^Key([A-Z])$/.exec(code) || /^Digit(\d)$/.exec(code) || /^Numpad(\d)$/.exec(code);
  if (m) return m[1];
  m = /^(F\d{1,2})$/.exec(code);
  if (m) return m[1];
  return String(code || '?').slice(0, 5);
}

function objectList(project) {
  if (!project || !project.objects) return [];
  return Array.isArray(project.objects) ? project.objects : Object.values(project.objects);
}

/**
 * Which keys the on-screen controls should press for this project.
 * Returns { dirs: { left, right, up, down } | null, buttons: [{ code, label, main }] }.
 */
export function gameKeys(project) {
  let dirs = null;
  let jump = null;
  for (const o of objectList(project)) {
    const m = o && o.movement;
    if (!m || !STEER_MOVEMENTS.has(m.type) || m.player === false) continue;
    if (!dirs) dirs = { ...ARROWS, ...(m.keys || {}) };
    if (m.type === 'platform' && !jump) jump = m.jumpKey || 'Space';
  }

  const counts = new Map();
  let anyKey = false;
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, depth + 1);
      return;
    }
    if (typeof node.code === 'string') {
      if (KEY_CONDITIONS.has(node.code) && node.params && typeof node.params.key === 'string' && node.params.key) {
        counts.set(node.params.key, (counts.get(node.params.key) || 0) + 1);
      } else if (node.code === 'any_key') anyKey = true;
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  for (const f of (project && project.frames) || []) walk(f && f.events, 0);
  for (const o of objectList(project)) walk(o, 0); // object-level behaviors, if any

  if (!dirs && Object.values(ARROWS).some((k) => counts.has(k))) dirs = { ...ARROWS };
  const dirCodes = new Set(dirs ? Object.values(dirs) : []);
  const buttons = [];
  if (jump) buttons.push({ code: jump, label: 'Jump', main: true });
  const rest = [...counts.entries()]
    .filter(([k]) => !dirCodes.has(k) && k !== jump)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
  for (const code of rest) {
    if (buttons.length >= MAX_BUTTONS) break;
    buttons.push({ code, label: keyLabel(code), main: buttons.length === 0 });
  }
  if (!buttons.length && anyKey) buttons.push({ code: 'Space', label: 'Space', main: true });
  return { dirs, buttons };
}

const STYLE_ID = 'eventide-touch-style';
const CSS = `
.etc { position: absolute; inset: 0; z-index: 5; pointer-events: none; user-select: none; -webkit-user-select: none;
  -webkit-touch-callout: none; touch-action: none; font: 600 14px system-ui, -apple-system, sans-serif; color: #fff; }
.etc.etc-hidden { display: none; }
.etc-pad, .etc-btn { pointer-events: auto; touch-action: none; -webkit-tap-highlight-color: transparent; }
.etc-pad {
  position: absolute; left: max(14px, env(safe-area-inset-left)); bottom: max(14px, env(safe-area-inset-bottom));
  width: var(--etc-pad, 148px); height: var(--etc-pad, 148px); border-radius: 50%;
  background: rgba(255, 255, 255, 0.07); border: 2px solid rgba(255, 255, 255, 0.22);
}
.etc-pad svg { width: 100%; height: 100%; display: block; }
.etc-pad path { fill: rgba(255, 255, 255, 0.32); stroke: rgba(0, 0, 0, 0.35); stroke-width: 1; }
.etc-pad[data-dirs~='left'] .etc-left, .etc-pad[data-dirs~='right'] .etc-right,
.etc-pad[data-dirs~='up'] .etc-up, .etc-pad[data-dirs~='down'] .etc-down { fill: rgba(231, 162, 60, 0.95); }
.etc-btns {
  position: absolute; right: max(14px, env(safe-area-inset-right)); bottom: max(14px, env(safe-area-inset-bottom));
  display: flex; flex-direction: row-reverse; flex-wrap: wrap-reverse; align-items: center; gap: 12px; max-width: 184px;
}
.etc-btn {
  width: 64px; height: 64px; border-radius: 50%; padding: 0; margin: 0; display: flex; align-items: center; justify-content: center;
  border: 2px solid rgba(255, 255, 255, 0.3); background: rgba(255, 255, 255, 0.12); color: #fff; font: inherit;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6); cursor: pointer; outline: none;
}
.etc-btn.etc-main { width: 78px; height: 78px; background: rgba(231, 162, 60, 0.3); border-color: rgba(231, 162, 60, 0.85); }
.etc-btn.etc-down { background: rgba(231, 162, 60, 0.85); border-color: #f3bd62; color: #1b1406; text-shadow: none; }
/* Portrait: the controls get their own band under the game instead of covering it. */
@media (orientation: portrait) {
  .etc.etc-auto { position: relative; inset: auto; flex: none; width: 100%; height: var(--etc-band, 184px); }
  .etc.etc-page { position: fixed; top: auto; left: 0; right: 0; bottom: 0; height: var(--etc-band, 184px); }
  body.etc-on #eventide-game { bottom: var(--etc-band, 184px); }
  body.etc-on #eventide-note { bottom: calc(var(--etc-band, 184px) + 6px); }
}
@media (orientation: landscape) { .etc.etc-page { position: fixed; } }
@media (max-height: 360px) { .etc { --etc-pad: 124px; } .etc-btn { width: 56px; height: 56px; } .etc-btn.etc-main { width: 66px; height: 66px; } }
`;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement('style');
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

const SVGNS = 'http://www.w3.org/2000/svg';
function padSvg() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  const tri = { up: 'M50 12 L64 32 L36 32 Z', down: 'M50 88 L36 68 L64 68 Z', left: 'M12 50 L32 36 L32 64 Z', right: 'M88 50 L68 64 L68 36 Z' };
  for (const [dir, d] of Object.entries(tri)) {
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', `etc-${dir}`);
    svg.appendChild(p);
  }
  return svg;
}

/**
 * Add on-screen controls for a running Player.
 * opts: { parent (default: the player's container), keys (default: gameKeys(project)), className }
 * Returns { el, keys, setVisible(bool), visible(), destroy() } or null when the game uses no keys.
 */
export function createTouchControls(player, opts = {}) {
  const keys = opts.keys || gameKeys(player.project);
  if (!keys.dirs && !keys.buttons.length) return null;
  ensureStyles();
  const parent = opts.parent || player.container;
  const el = document.createElement('div');
  el.className = `etc ${opts.className || ''}`.trim();
  el.setAttribute('data-no-longpress', '');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'On-screen game controls');

  // Several controls may press the same key: count holders so a key is only released when all let go.
  const holders = new Map();
  const input = () => (player.rt ? player.rt.input : null);
  const press = (code) => {
    holders.set(code, (holders.get(code) || 0) + 1);
    const i = input();
    if (!i || player.destroyed) return;
    if (player.audio && player.audio.ensure) player.audio.ensure();
    if (player.running) i.keyDown(code);
  };
  const release = (code) => {
    const n = (holders.get(code) || 0) - 1;
    if (n > 0) {
      holders.set(code, n);
      return;
    }
    holders.delete(code);
    const i = input();
    if (i) i.keyUp(code);
  };
  const stop = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  // ---- direction pad: one finger, 8 directions from the angle, small dead zone in the middle
  let pad = null;
  if (keys.dirs) {
    pad = document.createElement('div');
    pad.className = 'etc-pad';
    pad.setAttribute('role', 'group');
    pad.setAttribute('aria-label', 'Direction pad');
    pad.dataset.dirs = '';
    pad.appendChild(padSvg());
    let padPointer = null;
    let active = new Set();
    const setDirs = (next) => {
      for (const d of active) if (!next.has(d)) release(keys.dirs[d]);
      for (const d of next) if (!active.has(d)) press(keys.dirs[d]);
      active = next;
      pad.dataset.dirs = [...next].join(' ');
    };
    const dirsAt = (e) => {
      const r = pad.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const len = Math.hypot(dx, dy);
      const next = new Set();
      if (len < r.width * 0.12) return next;
      const ux = dx / len;
      const uy = dy / len;
      const t = 0.383; // sin(22.5deg): eight equal 45 degree sectors
      if (ux > t) next.add('right');
      else if (ux < -t) next.add('left');
      if (uy > t) next.add('down');
      else if (uy < -t) next.add('up');
      return next;
    };
    pad.addEventListener('pointerdown', (e) => {
      stop(e);
      if (padPointer !== null) return;
      padPointer = e.pointerId;
      try {
        pad.setPointerCapture(e.pointerId);
      } catch {
        // synthetic pointer ids cannot be captured
      }
      setDirs(dirsAt(e));
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== padPointer) return;
      stop(e);
      setDirs(dirsAt(e));
    });
    const end = (e) => {
      if (e.pointerId !== padPointer) return;
      padPointer = null;
      setDirs(new Set());
    };
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);
    pad.addEventListener('lostpointercapture', end);
    el.appendChild(pad);
    el.releasePad = () => {
      padPointer = null;
      setDirs(new Set());
    };
  }

  // ---- action buttons
  const btnWrap = document.createElement('div');
  btnWrap.className = 'etc-btns';
  const buttons = keys.buttons.map((b) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `etc-btn${b.main ? ' etc-main' : ''}`;
    btn.textContent = b.label;
    btn.dataset.code = b.code;
    btn.setAttribute('aria-label', `${b.label} (${b.code})`);
    btn.tabIndex = -1;
    const pointers = new Set();
    const up = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      if (!pointers.size) btn.classList.remove('etc-down');
      release(b.code);
    };
    btn.addEventListener('pointerdown', (e) => {
      stop(e);
      if (pointers.has(e.pointerId)) return;
      pointers.add(e.pointerId);
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // synthetic pointer ids cannot be captured
      }
      btn.classList.add('etc-down');
      press(b.code);
    });
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('lostpointercapture', up);
    btn.releaseAll = () => {
      for (const id of [...pointers]) up({ pointerId: id });
    };
    btnWrap.appendChild(btn);
    return btn;
  });
  if (buttons.length) el.appendChild(btnWrap);
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  parent.appendChild(el);
  if (el.classList.contains('etc-page')) document.body.classList.add('etc-on');

  const releaseEverything = () => {
    if (el.releasePad) el.releasePad();
    for (const b of buttons) b.releaseAll();
    const i = input();
    for (const code of holders.keys()) if (i) i.keyUp(code);
    holders.clear();
  };
  return {
    el,
    keys,
    visible: () => !el.classList.contains('etc-hidden'),
    setVisible(v) {
      if (!v) releaseEverything();
      el.classList.toggle('etc-hidden', !v);
      if (el.classList.contains('etc-page')) document.body.classList.toggle('etc-on', !!v);
    },
    destroy() {
      releaseEverything();
      el.remove();
      document.body.classList.remove('etc-on');
    },
  };
}
