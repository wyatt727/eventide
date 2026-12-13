// Gamepad tester (Help > Gamepad tester...): shows each connected pad live (buttons, sticks, triggers) with the
// names the event editor uses, so you can check a controller works before writing events for it.
// Service: openGamepadTester().
import '../styles/panels.css';
import { app } from '../app.js';
import { h, clear } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from '../ui/dialogs.js';
import { GamepadInput, PAD_BUTTONS, buttonName, applyDeadZone, DEFAULT_DEAD_ZONE } from '../../runtime/index.js';

const fmt = (v) => (Math.round(v * 100) / 100).toFixed(2);
const NAMED = PAD_BUTTONS.length;

function stickView(label) {
  const dot = h('div', { class: 'gp-stick-dot' });
  const ring = h('div', { class: 'gp-stick' }, h('div', { class: 'gp-stick-dead' }), dot);
  const val = h('div', { class: 'gp-num' });
  return {
    el: h('div', { class: 'gp-stick-box' }, ring, h('div', { class: 'small' }, label), val),
    set(x, y) {
      dot.style.transform = `translate(${x * 28}px, ${y * 28}px)`;
      const [dx, dy] = applyDeadZone(x, y, DEFAULT_DEAD_ZONE);
      val.textContent = `X ${fmt(dx)}  Y ${fmt(dy)}`;
    },
  };
}

function padCard(gp, snap) {
  const buttons = [];
  const grid = h('div', { class: 'gp-buttons' });
  const count = Math.max(NAMED, snap.buttons.length);
  for (let i = 0; i < count; i++) {
    const fill = h('span', { class: 'gp-btn-fill' });
    const b = h('div', { class: 'gp-btn', title: `Button ${i}` }, fill, h('span', { class: 'gp-btn-name' }, buttonName(i)), h('span', { class: 'gp-btn-num' }, String(i)));
    buttons.push({ b, fill });
    grid.appendChild(b);
  }
  const left = stickView('Left stick');
  const right = stickView('Right stick');
  const lt = h('div', { class: 'gp-bar-fill' });
  const rt = h('div', { class: 'gp-bar-fill' });
  const ltNum = h('span', { class: 'gp-num' });
  const rtNum = h('span', { class: 'gp-num' });
  const axes = h('div', { class: 'gp-axes muted small' });
  const rumble = h('button', { class: 'btn small', type: 'button', disabled: !snap.rumble, title: snap.rumble ? 'Rumble this pad for half a second' : 'This browser cannot rumble this pad' },
    icon('gamepad', 14), snap.rumble ? 'Test rumble' : 'No rumble here');
  rumble.addEventListener('click', () => gp.rumble(snap.slot, 0.8, 0.5));
  const el = h('div', { class: 'gp-card', dataset: { pad: String(snap.slot) } },
    h('div', { class: 'gp-card-head' },
      h('b', null, `Pad ${snap.slot}`),
      h('span', { class: 'muted small gp-id' }, gp.name(snap.slot) || snap.id),
      snap.mapping === 'standard' ? null : h('span', { class: 'gp-warn small' }, 'Not the standard layout: button numbers may differ'),
      rumble),
    h('div', { class: 'gp-sticks' },
      left.el, right.el,
      h('div', { class: 'gp-triggers' },
        h('div', { class: 'small' }, 'LT'), h('div', { class: 'gp-bar' }, lt), ltNum,
        h('div', { class: 'small' }, 'RT'), h('div', { class: 'gp-bar' }, rt), rtNum)),
    grid,
    axes);
  return {
    el,
    update(s) {
      for (let i = 0; i < buttons.length; i++) {
        const v = (s.buttons[i] && s.buttons[i].value) || 0;
        buttons[i].b.classList.toggle('down', !!(s.buttons[i] && s.buttons[i].down));
        buttons[i].fill.style.height = `${Math.round(v * 100)}%`;
      }
      left.set(s.axes[0] || 0, s.axes[1] || 0);
      right.set(s.axes[2] || 0, s.axes[3] || 0);
      const l = (s.buttons[6] && s.buttons[6].value) || 0;
      const r = (s.buttons[7] && s.buttons[7].value) || 0;
      lt.style.width = `${Math.round(l * 100)}%`;
      rt.style.width = `${Math.round(r * 100)}%`;
      ltNum.textContent = fmt(l);
      rtNum.textContent = fmt(r);
      axes.textContent = `Raw axes: ${s.axes.map(fmt).join(', ') || 'none'} · ${s.buttons.length} buttons`;
    },
  };
}

export function openGamepadTester() {
  const gp = new GamepadInput();
  const supported = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  const hint = h('div', { class: 'gp-hint' }, icon('gamepad', 18),
    supported ? 'Press any button on your controller.' : 'This browser does not support gamepads.');
  const note = h('p', { class: 'muted small' },
    'Browsers only show a controller to a page after one of its buttons is pressed, even if it was plugged in earlier. Pads are numbered 1 to 4 in the order they show up. Stick values below are after the 0.25 dead zone, like StickX() and StickY().');
  const deck = h('p', { class: 'muted small' },
    'Steam Deck: in Game Mode, Steam Input may turn the controls into keyboard and mouse for the browser, so nothing shows here. Use Desktop Mode, or set the browser\'s controller layout to "Gamepad".');
  const list = h('div', { class: 'gp-list' });
  const body = h('div', { class: 'gp-tester' }, hint, list, note, deck);
  let cards = new Map();
  let shown = '';
  let raf = 0;
  const frame = () => {
    raf = requestAnimationFrame(frame);
    gp.poll();
    const snap = gp.snapshot();
    const key = snap.map((s) => `${s.slot}:${s.id}:${s.buttons.length}:${s.rumble}`).join('|');
    if (key !== shown) {
      shown = key;
      clear(list);
      cards = new Map();
      for (const s of snap) {
        const c = padCard(gp, s);
        cards.set(s.slot, c);
        list.appendChild(c.el);
      }
      hint.hidden = snap.length > 0;
    }
    for (const s of snap) cards.get(s.slot).update(s);
  };
  const onConnect = () => {
    shown = '';
  };
  window.addEventListener('gamepadconnected', onConnect);
  window.addEventListener('gamepaddisconnected', onConnect);
  raf = requestAnimationFrame(frame);
  return openDialog({
    title: 'Gamepad tester',
    width: 640,
    className: 'gp-dlg',
    content: body,
    buttons: [{ label: 'Close', primary: true }],
    onClose: () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('gamepaddisconnected', onConnect);
    },
  });
}

app.provide('openGamepadTester', openGamepadTester);
