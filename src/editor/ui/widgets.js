// Form building blocks shared by the Properties panel, event parameter dialogs, and settings.
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { app } from '../app.js';
import { dirToAngle, DIR_COUNT } from '../../runtime/util.js';
import { chooseDialog } from './dialogs.js';

// ---------------------------------------------------------------- nested keys ("keys.left")
export function getPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj, path, value) {
  const parts = String(path).split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
}

// ---------------------------------------------------------------- key names
const KEY_NAMES = {
  ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', ArrowUp: 'Up arrow', ArrowDown: 'Down arrow',
  Space: 'Space', Enter: 'Enter', Escape: 'Escape', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
  ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', AltLeft: 'Left Alt', AltRight: 'Right Alt', Tab: 'Tab',
  Backspace: 'Backspace', Delete: 'Delete', NumpadEnter: 'Keypad Enter',
};

/** Friendly name for a KeyboardEvent.code. */
export function keyLabel(code) {
  if (!code) return '(none)';
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Keypad ${code.slice(6)}`;
  return code.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** A button that captures the next key press (stores KeyboardEvent.code). */
export function keyCapture(value, onChange) {
  const btn = h('button', { class: 'btn key-capture', type: 'button', title: 'Click, then press a key' }, keyLabel(value));
  let listening = false;
  const stop = () => {
    listening = false;
    btn.classList.remove('listening');
    btn.textContent = keyLabel(value);
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.code !== 'Escape' || e.shiftKey) {
      value = e.code;
      onChange(value);
    }
    stop();
  };
  btn.addEventListener('click', () => {
    if (listening) {
      stop();
      return;
    }
    listening = true;
    btn.classList.add('listening');
    btn.textContent = 'Press a key...';
    document.addEventListener('keydown', onKey, true);
  });
  btn.addEventListener('blur', () => listening && stop());
  return btn;
}

// ---------------------------------------------------------------- direction picker
/**
 * The 32-direction compass. opts: { value: number | number[], multi, size, onChange(valueOrList), marks(dir) -> bool }
 * 0 is right, 8 is up, 16 is left, 24 is down.
 */
export function dirPicker({ value = 0, multi = false, size = 120, onChange, marks = null }) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-60 -60 120 120');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('class', 'dir-picker');
  let selected = new Set(multi ? (Array.isArray(value) ? value : []) : [value]);
  const ring = document.createElementNS(NS, 'circle');
  ring.setAttribute('r', '44');
  ring.setAttribute('class', 'dir-ring');
  svg.appendChild(ring);
  const dots = [];
  const draw = () => {
    dots.forEach((d, i) => {
      d.classList.toggle('on', selected.has(i));
      d.classList.toggle('mark', !!(marks && marks(i)));
    });
  };
  for (let i = 0; i < DIR_COUNT; i++) {
    const a = (dirToAngle(i) * Math.PI) / 180;
    const major = i % 8 === 0;
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', (Math.cos(a) * 44).toFixed(2));
    c.setAttribute('cy', (-Math.sin(a) * 44).toFixed(2));
    c.setAttribute('r', major ? '6' : i % 4 === 0 ? '5' : '3.6');
    c.setAttribute('class', 'dir-dot');
    const title = document.createElementNS(NS, 'title');
    title.textContent = `Direction ${i}`;
    c.appendChild(title);
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      if (multi) {
        if (selected.has(i)) selected.delete(i);
        else selected.add(i);
        draw();
        onChange([...selected].sort((x, y) => x - y));
      } else {
        selected = new Set([i]);
        draw();
        onChange(i);
      }
    });
    dots.push(c);
    svg.appendChild(c);
  }
  draw();
  svg.update = (v) => {
    selected = new Set(multi ? v : [v]);
    draw();
  };
  svg.redraw = draw;
  return svg;
}

// ---------------------------------------------------------------- path editor (list of relative points)
export function pathEditor(nodes, onChange) {
  const list = Array.isArray(nodes) ? nodes.map((n) => ({ x: Number(n.x) || 0, y: Number(n.y) || 0 })) : [];
  const wrap = h('div', { class: 'path-editor' });
  const render = () => {
    clear(wrap);
    wrap.appendChild(h('div', { class: 'muted small' }, 'Start point (0, 0), then:'));
    list.forEach((n, i) => {
      const nx = h('input', { class: 'input num', type: 'number', value: n.x, step: 1, 'aria-label': `Point ${i + 1} X` });
      const ny = h('input', { class: 'input num', type: 'number', value: n.y, step: 1, 'aria-label': `Point ${i + 1} Y` });
      nx.addEventListener('change', () => { n.x = Number(nx.value) || 0; onChange(list.map((p) => ({ ...p }))); });
      ny.addEventListener('change', () => { n.y = Number(ny.value) || 0; onChange(list.map((p) => ({ ...p }))); });
      wrap.appendChild(h('div', { class: 'path-row' },
        h('span', { class: 'muted' }, `${i + 1}.`), 'x', nx, 'y', ny,
        h('button', { class: 'icon-btn', title: 'Remove point', onclick: () => { list.splice(i, 1); onChange(list.map((p) => ({ ...p }))); render(); } }, icon('x', 14))));
    });
    wrap.appendChild(h('button', {
      class: 'btn small',
      onclick: () => {
        const last = list[list.length - 1] || { x: 0, y: 0 };
        list.push({ x: last.x + 64, y: last.y });
        onChange(list.map((p) => ({ ...p })));
        render();
      },
    }, icon('plus', 14), 'Add point'));
  };
  render();
  return wrap;
}

// ---------------------------------------------------------------- picture chooser
/** Small thumbnail of a project image (a canvas, redrawn when the picture loads). */
export function imageThumb(imageId, size = 32) {
  const c = h('canvas', { class: 'thumb', width: size, height: size });
  const draw = () => {
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const img = app.images.get(imageId);
    const meta = app.project && app.project.assets.images[imageId];
    if (!img || !meta) return false;
    const s = Math.min(size / meta.w, size / meta.h, meta.w <= size && meta.h <= size ? Math.floor(Math.min(size / meta.w, size / meta.h)) || 1 : 99);
    ctx.imageSmoothingEnabled = false;
    const w = meta.w * s;
    const hh = meta.h * s;
    ctx.drawImage(img, (size - w) / 2, (size - hh) / 2, w, hh);
    return true;
  };
  if (!draw()) {
    const off = app.on('images', (id) => {
      if (id === imageId && draw()) off();
    });
  }
  return c;
}

export async function chooseImage(title = 'Choose a picture') {
  const items = Object.values(app.project.assets.images).map((img) => ({ id: img.id, label: img.name, hint: `${img.w}x${img.h}`, icon: imageThumb(img.id, 24) }));
  items.unshift({ id: '#import', label: 'Import a picture file...', icon: 'image' });
  items.unshift({ id: '#none', label: '(no picture)', icon: 'x' });
  const id = await chooseDialog(title, items);
  if (id === '#import') {
    const imported = await app.call('importImages', { multiple: false });
    return imported && imported[0] ? imported[0] : null;
  }
  if (id === '#none') return '';
  return id;
}

function imageField(value, onChange) {
  const wrap = h('div', { class: 'image-field' });
  const render = () => {
    clear(wrap);
    const meta = value && app.project.assets.images[value];
    wrap.appendChild(meta ? imageThumb(value, 32) : h('div', { class: 'thumb empty' }, icon('image')));
    wrap.appendChild(h('span', { class: 'image-name' }, meta ? `${meta.name} (${meta.w}x${meta.h})` : 'No picture'));
    wrap.appendChild(h('button', {
      class: 'btn small',
      type: 'button',
      onclick: async () => {
        const id = await chooseImage();
        if (id === null) return;
        value = id || null;
        onChange(value);
        render();
      },
    }, 'Choose...'));
  };
  render();
  return wrap;
}

// ---------------------------------------------------------------- form builder
/**
 * Build a form from a schema. field: { key, label, type, options, min, max, step, hint, placeholder, visible(target), width }
 * Types: text, textarea, number, bool, select, color, key, image, dirs, dir, path, readonly, custom (render(target, set)).
 * onChange(key, value) is called on every committed change.
 */
export function buildForm(schema, target, onChange, { compact = false } = {}) {
  const form = h('div', { class: ['form', compact && 'compact'] });
  for (const f of schema) {
    if (f.visible && !f.visible(target)) continue;
    const value = getPath(target, f.key);
    const set = (v) => onChange(f.key, v);
    const id = `f_${Math.random().toString(36).slice(2, 8)}`;
    let control;
    switch (f.type) {
      case 'bool': {
        control = h('input', { type: 'checkbox', id, checked: !!value, onchange: (e) => set(e.target.checked) });
        form.appendChild(h('label', { class: 'field field-bool', for: id }, control, h('span', null, f.label), f.hint ? h('span', { class: 'hint' }, f.hint) : null));
        continue;
      }
      case 'number':
        control = h('input', {
          class: 'input num', type: 'number', id, value: value ?? '', min: f.min, max: f.max, step: f.step ?? 'any',
          onchange: (e) => {
            let v = e.target.value === '' ? 0 : Number(e.target.value);
            if (Number.isNaN(v)) v = 0;
            if (f.min !== undefined) v = Math.max(f.min, v);
            if (f.max !== undefined) v = Math.min(f.max, v);
            e.target.value = v;
            set(v);
          },
        });
        break;
      case 'select':
        control = h('select', { class: 'input', id, onchange: (e) => set(coerce(e.target.value, f.options)) },
          (typeof f.options === 'function' ? f.options(target) : f.options).map(([v, label]) => h('option', { value: String(v), selected: String(v) === String(value) }, label)));
        break;
      case 'color':
        control = h('div', { class: 'color-field' },
          h('input', { type: 'color', id, value: toHexColor(value), oninput: (e) => { e.target.nextSibling.value = e.target.value; }, onchange: (e) => set(e.target.value) }),
          h('input', { class: 'input', type: 'text', value: value || '', spellcheck: false, onchange: (e) => set(e.target.value) }));
        break;
      case 'textarea':
        control = h('textarea', { class: 'input', id, rows: f.rows || 3, value: value ?? '', spellcheck: false, oninput: (e) => onChange(f.key, e.target.value, { live: true }), onchange: (e) => set(e.target.value) });
        break;
      case 'key':
        control = keyCapture(value, set);
        break;
      case 'image':
        control = imageField(value, set);
        break;
      case 'dirs':
        control = dirPicker({ value: Array.isArray(value) ? value : [], multi: true, size: 110, onChange: set });
        break;
      case 'dir':
        control = dirPicker({ value: Number(value) || 0, multi: false, size: 110, onChange: set });
        break;
      case 'path':
        control = pathEditor(value, set);
        break;
      case 'readonly':
        control = h('div', { class: 'readonly' }, String(value ?? ''));
        break;
      case 'custom':
        control = f.render(target, set);
        break;
      default:
        control = h('input', { class: 'input', type: 'text', id, value: value ?? '', placeholder: f.placeholder || '', spellcheck: false, oninput: (e) => onChange(f.key, e.target.value, { live: true }), onchange: (e) => set(e.target.value) });
    }
    form.appendChild(h('div', { class: ['field', `field-${f.type || 'text'}`] },
      h('label', { class: 'field-label', for: id }, f.label),
      control,
      f.hint ? h('div', { class: 'hint' }, f.hint) : null));
  }
  return form;
}

function coerce(v, options) {
  const opts = typeof options === 'function' ? [] : options || [];
  const match = opts.find(([o]) => String(o) === v);
  return match ? match[0] : v;
}

export function toHexColor(c) {
  if (typeof c !== 'string') return '#000000';
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  if (/^#[0-9a-f]{8}$/i.test(c)) return c.slice(0, 7);
  return '#000000';
}

/** A labelled collapsible section for side panels. */
export function section(title, content, { open = true, actions = null, id = null } = {}) {
  const key = id ? `eventide.section.${id}` : null;
  let isOpen = key && localStorage.getItem(key) !== null ? localStorage.getItem(key) === '1' : open;
  const body = h('div', { class: 'section-body' }, content);
  const head = h('div', {
    class: 'section-head',
    onclick: (e) => {
      if (e.target.closest('.section-actions')) return;
      isOpen = !isOpen;
      el.classList.toggle('closed', !isOpen);
      if (key) localStorage.setItem(key, isOpen ? '1' : '0');
    },
  }, icon('chevronDown', 12, 'section-caret'), h('span', null, title), actions ? h('span', { class: 'section-actions' }, actions) : null);
  const el = h('div', { class: ['section', !isOpen && 'closed'] }, head, body);
  return el;
}
