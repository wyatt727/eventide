// Modal dialogs: a generic window plus confirm / prompt / alert / choose helpers.
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';

let openCount = 0;
const stack = [];
const compactScreen = () => !!(window.matchMedia && window.matchMedia('(max-width: 600px), (max-height: 500px)').matches);

/**
 * Open a modal dialog.
 * opts: { title, content: Node | (api) => Node, buttons: [{ label, primary, danger, onClick(api) -> false keeps it open }],
 *         width, className, onClose(result), closeOnBackdrop (default true), resizable }
 * Returns api: { el, body, close(result), setTitle(t), result: Promise }
 */
export function openDialog(opts) {
  let resolveResult;
  const result = new Promise((r) => { resolveResult = r; });
  const api = { closed: false, result };
  const titleEl = h('div', { class: 'dlg-title' }, opts.title || '');
  const body = h('div', { class: 'dlg-body' });
  const foot = h('div', { class: 'dlg-foot' });
  const win = h('div', {
    class: ['dlg', opts.className, opts.resizable && 'dlg-resizable'],
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': opts.title || 'Dialog',
    style: { width: opts.width ? `${opts.width}px` : undefined, height: opts.height ? `${opts.height}px` : undefined },
  },
  h('div', { class: 'dlg-head' }, titleEl, h('button', { class: 'icon-btn dlg-x', title: 'Close', 'aria-label': 'Close', onclick: () => api.close(undefined) }, icon('x'))),
  body,
  foot);
  const backdrop = h('div', { class: 'dlg-backdrop' }, win);
  backdrop.style.zIndex = String(1000 + ++openCount * 2);

  api.el = win;
  api.body = body;
  api.foot = foot;
  api.setTitle = (t) => { titleEl.textContent = t; };
  api.close = (value) => {
    if (api.closed) return;
    api.closed = true;
    backdrop.remove();
    stack.splice(stack.indexOf(api), 1);
    openCount--;
    document.removeEventListener('keydown', onKey, true);
    if (opts.onClose) opts.onClose(value);
    resolveResult(value);
    if (api.restoreFocus && api.restoreFocus.focus) api.restoreFocus.focus();
  };
  api.setButtons = (buttons) => {
    clear(foot);
    for (const b of buttons || []) {
      const btn = h('button', {
        class: ['btn', b.primary && 'primary', b.danger && 'danger'],
        onclick: async () => {
          const r = b.onClick ? await b.onClick(api) : b.value;
          if (r !== false) api.close(b.value !== undefined ? b.value : r);
        },
      }, b.label);
      if (b.disabled) btn.disabled = true;
      if (b.id) btn.dataset.id = b.id;
      foot.appendChild(btn);
    }
    foot.style.display = buttons && buttons.length ? '' : 'none';
  };

  const content = typeof opts.content === 'function' ? opts.content(api) : opts.content;
  if (content) body.appendChild(content);
  api.setButtons(opts.buttons || [{ label: 'Close', primary: true }]);

  const onKey = (e) => {
    if (stack[stack.length - 1] !== api) return;
    if (e.key === 'Escape') {
      if (opts.ignoreEscape && opts.ignoreEscape(e)) return;
      e.preventDefault();
      e.stopPropagation();
      api.close(undefined);
    } else if (e.key === 'Enter' && !e.shiftKey && e.target && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON' && !e.target.closest('.no-enter')) {
      const primary = foot.querySelector('.btn.primary');
      if (primary && !primary.disabled) {
        e.preventDefault();
        primary.click();
      }
    }
  };
  document.addEventListener('keydown', onKey, true);
  if (opts.closeOnBackdrop !== false) {
    backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === backdrop) api.close(undefined);
    });
  }

  // Drag the window by its title bar.
  const head = win.querySelector('.dlg-head');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    // Fingers scroll instead, and on a phone-sized screen dialogs are laid out full width, so no moving.
    if (e.pointerType === 'touch' || win.classList.contains('dlg-full') || compactScreen()) return;
    const r = win.getBoundingClientRect();
    const ox = e.clientX - r.left;
    const oy = e.clientY - r.top;
    win.style.position = 'fixed';
    win.style.margin = '0';
    const move = (ev) => {
      win.style.left = `${Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - ox))}px`;
      win.style.top = `${Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - oy))}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  api.restoreFocus = document.activeElement;
  document.body.appendChild(backdrop);
  stack.push(api);
  setTimeout(() => {
    let first = body.querySelector('[autofocus], input:not([type=checkbox]):not([type=color]), textarea, select');
    // On a touch screen focusing a field pops up the on-screen keyboard: only do that for one-field prompts.
    if (first && !first.hasAttribute('autofocus') && document.documentElement.classList.contains('touch')
      && body.querySelectorAll('input:not([type=checkbox]):not([type=color]):not([type=range]), textarea, select').length > 1) first = null;
    if (first) {
      first.focus();
      if (first.select && first.type !== 'number') first.select();
    } else {
      const primary = foot.querySelector('.btn.primary');
      if (primary) primary.focus();
    }
  }, 0);
  return api;
}

export function isDialogOpen() {
  return stack.length > 0;
}

export function confirmDialog(message, { title = 'Please confirm', okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return openDialog({
    title,
    width: 420,
    content: h('p', { class: 'dlg-msg' }, message),
    buttons: [{ label: cancelLabel, value: false }, { label: okLabel, primary: true, danger, value: true }],
  }).result.then((v) => v === true);
}

export function alertDialog(message, { title = 'Eventide' } = {}) {
  return openDialog({ title, width: 420, content: h('p', { class: 'dlg-msg' }, message), buttons: [{ label: 'OK', primary: true, value: true }] }).result;
}

/** Ask for one line of text. Resolves to the text, or null when cancelled. */
export function promptDialog(title, { label = '', value = '', placeholder = '', okLabel = 'OK', validate = null, multiline = false } = {}) {
  const input = multiline
    ? h('textarea', { class: 'input', rows: 5, value, placeholder })
    : h('input', { class: 'input', type: 'text', value, placeholder, spellcheck: false });
  const err = h('div', { class: 'field-error' });
  return openDialog({
    title,
    width: 420,
    content: h('div', { class: 'form' }, label ? h('label', { class: 'field-label' }, label) : null, input, err),
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: okLabel,
        primary: true,
        onClick: () => {
          const v = input.value;
          const problem = validate ? validate(v) : null;
          if (problem) {
            err.textContent = problem;
            return false;
          }
          return v;
        },
      },
    ],
  }).result.then((v) => (v === undefined ? null : v));
}

/**
 * Pick one item from a filterable list.
 * items: [{ id, label, hint, icon (name or Node), group }]. Resolves to the chosen id or null.
 */
export function chooseDialog(title, items, { width = 420, placeholder = 'Type to filter', emptyText = 'Nothing to choose from.' } = {}) {
  let active = 0;
  let shown = items;
  const filter = h('input', { class: 'input', type: 'search', placeholder, spellcheck: false });
  const list = h('div', { class: 'choose-list', role: 'listbox' });
  let api;
  const render = () => {
    clear(list);
    const q = filter.value.trim().toLowerCase();
    shown = q ? items.filter((it) => `${it.label} ${it.hint || ''} ${it.group || ''}`.toLowerCase().includes(q)) : items;
    if (!shown.length) list.appendChild(h('div', { class: 'muted pad' }, emptyText));
    let lastGroup = null;
    shown.forEach((it, i) => {
      if (it.group && it.group !== lastGroup) {
        list.appendChild(h('div', { class: 'choose-group' }, it.group));
        lastGroup = it.group;
      }
      list.appendChild(h('div', {
        class: ['choose-item', i === active && 'active'],
        role: 'option',
        dataset: { id: it.id },
        onclick: () => api.close(it.id),
        onmousemove: () => {
          if (active !== i) {
            active = i;
            highlight();
          }
        },
      }, it.icon ? (typeof it.icon === 'string' ? icon(it.icon) : it.icon) : null, h('span', { class: 'choose-label' }, it.label), it.hint ? h('span', { class: 'choose-hint' }, it.hint) : null));
    });
  };
  const highlight = () => {
    [...list.querySelectorAll('.choose-item')].forEach((el, i) => el.classList.toggle('active', i === active));
    const el = list.querySelectorAll('.choose-item')[active];
    if (el) el.scrollIntoView({ block: 'nearest' });
  };
  filter.addEventListener('input', () => {
    active = 0;
    render();
  });
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      active = Math.min(shown.length - 1, active + 1);
      highlight();
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      active = Math.max(0, active - 1);
      highlight();
      e.preventDefault();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (shown[active]) api.close(shown[active].id);
    }
  });
  render();
  api = openDialog({ title, width, className: 'choose-dlg', content: h('div', { class: 'choose' }, filter, list), buttons: [{ label: 'Cancel', value: null }] });
  return api.result.then((v) => (v === undefined ? null : v));
}
