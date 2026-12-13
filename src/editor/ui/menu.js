// Popup and context menus.
// items: [{ label, icon, shortcut, run(), disabled, checked, danger, submenu: items | () => items }, '-' (separator)]
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { lastPointerWasTouch } from '../touch.js';

let current = null;

export function closeMenus() {
  if (current) current.close();
}

/**
 * Show a menu at a point ({ x, y }) or under an element ({ anchor }). Returns { close }.
 */
export function showMenu(items, { x = 0, y = 0, anchor = null, onClose = null, parent = null } = {}) {
  if (!parent) closeMenus();
  const resolved = typeof items === 'function' ? items() : items;
  const el = h('div', { class: 'menu', role: 'menu' });
  const rows = [];
  let child = null;
  let active = -1;

  const api = {
    el,
    close() {
      if (child) child.close();
      el.remove();
      if (!parent) {
        document.removeEventListener('pointerdown', outside, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('blur', api.close);
        if (current === api) current = null;
      }
      if (onClose) onClose();
    },
  };

  const openSub = (row, it) => {
    if (child) child.close();
    const r = row.getBoundingClientRect();
    child = showMenu(typeof it.submenu === 'function' ? it.submenu() : it.submenu, { x: r.right - 2, y: r.top - 4, parent: api });
    child.el.addEventListener('pointerdown', (e) => e.stopPropagation());
  };

  const setActive = (i) => {
    active = i;
    rows.forEach((r, j) => r.el.classList.toggle('active', j === i));
  };

  resolved.filter((it) => it !== null && it !== undefined && it !== false).forEach((it) => {
    if (it === '-') {
      el.appendChild(h('div', { class: 'menu-sep' }));
      return;
    }
    if (it.header) {
      el.appendChild(h('div', { class: 'menu-header' }, it.header));
      return;
    }
    const row = h('div', {
      class: ['menu-item', it.disabled && 'disabled', it.danger && 'danger'],
      role: 'menuitem',
      'aria-disabled': it.disabled ? 'true' : undefined,
      dataset: it.id ? { id: it.id } : undefined,
    },
    h('span', { class: 'menu-check' }, it.checked ? icon('check', 14) : it.icon ? (typeof it.icon === 'string' ? icon(it.icon, 14) : it.icon) : null),
    h('span', { class: 'menu-label' }, it.label),
    it.shortcut ? h('span', { class: 'menu-key' }, it.shortcut) : null,
    it.submenu ? h('span', { class: 'menu-sub' }, icon('chevronRight', 12)) : null);
    const index = rows.length;
    rows.push({ el: row, it });
    row.addEventListener('mouseenter', () => {
      setActive(index);
      // A finger "enters" a row only as part of a tap; the tap's click opens the submenu instead, so the
      // submenu does not pop up under the finger mid-tap.
      if (lastPointerWasTouch()) return;
      if (it.submenu && !it.disabled) openSub(row, it);
      else if (child) {
        child.close();
        child = null;
      }
    });
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      if (it.disabled) return;
      if (it.submenu) {
        openSub(row, it);
        return;
      }
      let root = api;
      while (root.parentMenu) root = root.parentMenu;
      root.close();
      closeMenus();
      if (it.run) it.run();
    });
    el.appendChild(row);
  });
  api.parentMenu = parent;

  document.body.appendChild(el);
  let px = x;
  let py = y;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    px = r.left;
    py = r.bottom + 2;
  }
  const mr = el.getBoundingClientRect();
  if (px + mr.width > window.innerWidth - 4) px = Math.max(4, parent ? x - mr.width - (parent.el.offsetWidth - 4) : window.innerWidth - mr.width - 4);
  if (py + mr.height > window.innerHeight - 4) py = Math.max(4, window.innerHeight - mr.height - 4);
  el.style.left = `${px}px`;
  el.style.top = `${py}px`;

  const outside = (e) => {
    if (!e.target.closest('.menu')) api.close();
  };
  const onKey = (e) => {
    const deepest = (() => {
      let m = api;
      while (m.child) m = m.child;
      return m;
    })();
    if (deepest !== api) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      api.close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const n = rows.length;
      if (!n) return;
      let i = active;
      for (let k = 0; k < n; k++) {
        i = (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        if (!rows[i].it.disabled) break;
      }
      setActive(i);
    } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
      if (active >= 0) {
        e.preventDefault();
        e.stopPropagation();
        const r = rows[active];
        if (r.it.submenu && !r.it.disabled) openSub(r.el, r.it);
        else if (e.key === 'Enter') r.el.click();
      }
    }
  };
  Object.defineProperty(api, 'child', { get: () => child });
  if (!parent) {
    current = api;
    setTimeout(() => {
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', api.close);
    }, 0);
  }
  return api;
}

/** Attach a right-click menu to an element. itemsFn(event) returns the items (or null for none). */
export function contextMenu(el, itemsFn) {
  el.addEventListener('contextmenu', (e) => {
    const items = itemsFn(e);
    if (!items || !items.length) return;
    e.preventDefault();
    e.stopPropagation();
    showMenu(items, { x: e.clientX, y: e.clientY });
  });
}
