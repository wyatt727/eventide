// Gamepad conditions, the rumble action and gamepad expressions (the "Gamepad" column in the event editor).
// The pad state lives in rt.input.gamepads (gamepad.js), polled once per tick.
import { registry } from './registry.js';
import { toNum } from './expr.js';
import { PAD_BUTTONS, RAW_BUTTONS, DEFAULT_DEAD_ZONE } from './gamepad.js';

const cond = (d) => registry.registerCondition(d);
const act = (d) => registry.registerAction(d);
const fn = (d) => registry.registerExpression(d);
const pads = (rt) => rt.input.gamepads;

const PAD = {
  key: 'pad', label: 'Gamepad', type: 'choice', default: '0',
  options: [['0', 'Any pad'], ['1', 'Pad 1'], ['2', 'Pad 2'], ['3', 'Pad 3'], ['4', 'Pad 4']],
};
const named = new Set(PAD_BUTTONS.map(([i]) => i));
const BUTTON = {
  key: 'button', label: 'Button', type: 'choice', default: '0',
  options: [
    ...PAD_BUTTONS.map(([i, n]) => [String(i), `${n} (${i})`]),
    ...Array.from({ length: RAW_BUTTONS }, (_, i) => i).filter((i) => !named.has(i)).map((i) => [String(i), `Button ${i}`]),
  ],
};
const STICK = {
  key: 'stick', label: 'Stick', type: 'choice', default: 'left',
  options: [['left', 'Left stick'], ['right', 'Right stick'], ['dpad', 'D-pad'], ['move', 'Left stick or D-pad']],
};
const DIRECTION = {
  key: 'dir', label: 'Direction', type: 'choice', default: 'any',
  options: [['any', 'any way'], ['up', 'up'], ['down', 'down'], ['left', 'left'], ['right', 'right'],
    ['upleft', 'up-left'], ['upright', 'up-right'], ['downleft', 'down-left'], ['downright', 'down-right']],
};
const DEAD = { key: 'dead', label: 'Dead zone (0 to 1: how far before it counts)', type: 'expr', default: String(DEFAULT_DEAD_ZONE) };
const TRIGGER = { key: 'trigger', label: 'Trigger', type: 'choice', default: 'right', options: [['left', 'LT (left trigger)'], ['right', 'RT (right trigger)']] };

// ---- Conditions
cond({
  code: 'pad_pressed', target: 'gamepad', name: 'Button pressed', text: '{pad}: button {button} pressed', params: [PAD, BUTTON],
  help: 'True for one tick when the button goes down.',
  eval: (rt, ctx, c, p) => pads(rt).pressed(p.pad ?? '0', p.button ?? '0'),
});
cond({
  code: 'pad_held', target: 'gamepad', name: 'Button held down', text: '{pad}: button {button} held down', params: [PAD, BUTTON],
  help: 'True every tick while the button is down.',
  eval: (rt, ctx, c, p) => pads(rt).held(p.pad ?? '0', p.button ?? '0'),
});
cond({
  code: 'pad_released', target: 'gamepad', name: 'Button released', text: '{pad}: button {button} released', params: [PAD, BUTTON],
  help: 'True for one tick when the button comes back up.',
  eval: (rt, ctx, c, p) => pads(rt).released(p.pad ?? '0', p.button ?? '0'),
});
cond({
  code: 'pad_any_pressed', target: 'gamepad', name: 'Any button pressed', text: '{pad}: any button pressed', params: [PAD],
  eval: (rt, ctx, c, p) => pads(rt).anyPressed(p.pad ?? '0'),
});
cond({
  code: 'pad_stick', target: 'gamepad', name: 'Stick pushed', text: '{pad}: {stick} pushed {dir}', params: [PAD, STICK, DIRECTION, DEAD],
  help: 'Up, down, left and right also count the diagonals next to them (like holding two arrow keys); the diagonals are only the diagonals.',
  eval: (rt, ctx, c, p) => pads(rt).stickPushed(p.pad ?? '0', p.stick || 'left', p.dir || 'any', rt.num(p.dead ?? DEFAULT_DEAD_ZONE, ctx)),
});
cond({
  code: 'pad_trigger', target: 'gamepad', name: 'Trigger pulled past', text: '{pad}: {trigger} pulled past {n}', params: [PAD, TRIGGER, { key: 'n', label: 'How far (0 to 1)', type: 'expr', default: '0.5' }],
  eval: (rt, ctx, c, p) => pads(rt).trigger(p.pad ?? '0', p.trigger || 'right') > rt.num(p.n ?? 0.5, ctx),
});
cond({
  code: 'pad_connected', target: 'gamepad', name: 'Gamepad is connected', text: '{pad} is connected', params: [PAD],
  help: 'A pad shows up after its first button press while the game is open (a browser rule).',
  eval: (rt, ctx, c, p) => pads(rt).connected(p.pad ?? '0'),
});
cond({
  code: 'pad_just_connected', target: 'gamepad', name: 'Gamepad connected', text: '{pad} was just connected', params: [PAD],
  help: 'True for one tick when a pad appears (after its first button press, or when it is plugged in).',
  eval: (rt, ctx, c, p) => pads(rt).justConnected(p.pad ?? '0'),
});
cond({
  code: 'pad_just_disconnected', target: 'gamepad', name: 'Gamepad disconnected', text: '{pad} was just disconnected', params: [PAD],
  eval: (rt, ctx, c, p) => pads(rt).justDisconnected(p.pad ?? '0'),
});

// ---- Actions
act({
  code: 'pad_rumble', target: 'gamepad', name: 'Rumble', text: 'Rumble {pad} at strength {strength} for {seconds} s',
  params: [PAD, { key: 'strength', label: 'Strength (0 to 1)', type: 'expr', default: '0.5' }, { key: 'seconds', label: 'How long (seconds)', type: 'expr', default: '0.3' }],
  help: 'Shakes pads that can rumble; does nothing on the others.',
  run: (rt, ctx, a, p) => {
    pads(rt).rumble(p.pad ?? '0', rt.num(p.strength ?? 0.5, ctx), rt.num(p.seconds ?? 0.3, ctx));
  },
});

// ---- Expressions
const padArg = (a) => toNum(a[0] ?? 0);
const deadArg = (a, i) => (a[i] === undefined || a[i] === '' ? DEFAULT_DEAD_ZONE : toNum(a[i]));
fn({ name: 'StickX', args: 'pad, "left" or "right", [dead zone]', category: 'Gamepad', help: 'Stick left/right, -1 to 1, after the dead zone (default 0.25). Pad 0 = any pad', fn: (rt, ctx, a) => pads(rt).stick(padArg(a), a[1] ?? 'left', deadArg(a, 2))[0] });
fn({ name: 'StickY', args: 'pad, "left" or "right", [dead zone]', category: 'Gamepad', help: 'Stick up/down, -1 (up) to 1 (down), after the dead zone. Pad 0 = any pad', fn: (rt, ctx, a) => pads(rt).stick(padArg(a), a[1] ?? 'left', deadArg(a, 2))[1] });
fn({ name: 'Trigger', args: 'pad, "left" or "right"', category: 'Gamepad', help: 'How far a trigger is pulled, 0 to 1', fn: (rt, ctx, a) => pads(rt).trigger(padArg(a), a[1] ?? 'right') });
fn({ name: 'PadButton', args: 'pad, button', category: 'Gamepad', help: 'A button\'s value, 0 to 1 (button number or name such as "A" or "RT")', fn: (rt, ctx, a) => pads(rt).buttonValue(padArg(a), a[1] ?? 0) });
fn({ name: 'PadCount', args: '', category: 'Gamepad', help: 'How many gamepads are connected', fn: (rt) => pads(rt).count() });
fn({ name: 'PadName', args: 'pad', category: 'Gamepad', help: 'The name the browser gives the pad ("" when none)', fn: (rt, ctx, a) => pads(rt).name(padArg(a)) });
