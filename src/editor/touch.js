// Touch support for the whole editor. Phones have no right button and no reliable double-click, so:
//   - a long press (finger held still) sends a "contextmenu" event: every right-click menu opens on a long press;
//   - a quick double tap sends a "dblclick" event: everything that opens on double-click opens on a double tap.
// Elements (and their children) marked data-no-longpress opt out of the long press (drawing canvases, game pads).
// Browsers that already send these events themselves (Chrome on Android does for both) are not doubled up.

const LONG_PRESS_MS = 520;
const MOVE_TOLERANCE = 10; // px a finger may wander and still count as held still
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_DIST = 30;

let installed = false;

export function installTouchSupport() {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  let press = null; // { id, x, y, sx, sy, target, timer, fired }
  let suppressClickUntil = 0;
  let lastPointerType = 'mouse';
  let lastTap = null; // { t, x, y }
  let nativeDblAt = -1e9;
  let menuShownAt = -1e9; // when our own long press last opened a menu

  const now = () => performance.now();
  const cancelPress = () => {
    if (press && press.timer) clearTimeout(press.timer);
    press = null;
  };

  const optedOut = (t) => !(t instanceof Element) || !!t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-no-longpress]');

  document.addEventListener('pointerdown', (e) => {
    lastPointerType = e.pointerType || 'mouse';
    suppressClickUntil = 0;
    if (e.pointerType !== 'touch') return;
    if (press && press.id !== e.pointerId) {
      // A second finger: this is a pinch or a two-finger pan, not a long press.
      cancelPress();
      return;
    }
    cancelPress();
    if (optedOut(e.target)) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY, target: e.target, fired: false, timer: 0 };
    press.timer = setTimeout(() => {
      if (!press) return;
      const p = press;
      p.timer = 0;
      p.fired = true;
      let target = p.target;
      if (!target.isConnected) target = document.elementFromPoint(p.x, p.y);
      if (!target) return;
      const ev = new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: p.x, clientY: p.y, screenX: p.sx, screenY: p.sy, button: 2, buttons: 0,
      });
      ev.eventideLongPress = true;
      menuShownAt = now();
      target.dispatchEvent(ev);
      try {
        if (navigator.vibrate) navigator.vibrate(8);
      } catch {
        // vibration is optional
      }
    }, LONG_PRESS_MS);
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id || press.fired) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_TOLERANCE) cancelPress();
  }, true);

  const pointerEnd = (e) => {
    if (!press || e.pointerId !== press.id) return;
    // After a long press the lifting finger must not also "click" whatever is under it (often the new menu).
    if (press.fired) suppressClickUntil = now() + 400;
    cancelPress();
  };
  document.addEventListener('pointerup', pointerEnd, true);
  document.addEventListener('pointercancel', pointerEnd, true);

  // The browser's own long-press menu event (Android Chrome): use it, and drop ours; or drop it if ours came first.
  window.addEventListener('contextmenu', (e) => {
    if (e.eventideLongPress || !e.isTrusted) return;
    if (press && !press.fired) {
      if (press.timer) clearTimeout(press.timer);
      press.timer = 0;
      press.fired = true;
      return;
    }
    if ((press && press.fired) || now() - menuShownAt < 900) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);

  window.addEventListener('dblclick', (e) => {
    if (e.isTrusted) nativeDblAt = now();
  }, true);

  window.addEventListener('click', (e) => {
    if (suppressClickUntil && now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopImmediatePropagation();
      lastTap = null;
      return;
    }
    if (lastPointerType !== 'touch' || !e.isTrusted) {
      lastTap = null;
      return;
    }
    const t = now();
    if (lastTap && t - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_TAP_DIST) {
      lastTap = null;
      const target = e.target;
      const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, detail: 2, button: 0 };
      // Let a browser that sends its own dblclick (right after this click) go first; only fill in when it did not.
      setTimeout(() => {
        if (now() - nativeDblAt < 250) return;
        const el = target && target.isConnected ? target : document.elementFromPoint(init.clientX, init.clientY);
        if (el) el.dispatchEvent(new MouseEvent('dblclick', init));
      }, 0);
    } else lastTap = { t, x: e.clientX, y: e.clientY };
  }, true);
}

/** The kind of pointer that last pressed anywhere ('mouse', 'touch' or 'pen'). */
export function lastPointerWasTouch() {
  return lastKind === 'touch';
}
let lastKind = 'mouse';
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => {
    lastKind = e.pointerType || 'mouse';
  }, true);
}
