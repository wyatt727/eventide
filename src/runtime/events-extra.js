// Conditions, actions and expression functions added in Eventide 1.1: object flags, loops, spreading a value,
// restricting how often an event runs, fades, flashing, timed destroy, particle sprays, display shake, and more
// text and math functions. Same registration API as events-builtin.js.
import { registry } from './registry.js';
import { clamp } from './util.js';
import { toNum } from './expr.js';

const cond = (d) => registry.registerCondition(d);
const act = (d) => registry.registerAction(d);
const fn = (d) => registry.registerExpression(d);

const expr = (key, label, def = '0') => ({ key, label, type: 'expr', default: def });
const sexpr = (key, label, def = '""') => ({ key, label, type: 'sexpr', default: def });
const SECONDS = (def = '1') => expr('seconds', 'Seconds', def);
const LETTER = { key: 'letter', label: 'Alterable value', type: 'letter', default: 'A' };

/** Timed effects live on the instance (see Runtime.stepEffects). */
const fxOf = (i) => i.fx || (i.fx = {});

// ---------------------------------------------------------------- flags (0-31 on/off switches per object)
const FLAG = expr('flag', 'Flag number (0-31)', '0');
const flagBit = (n) => 1 << (((Math.round(toNum(n)) % 32) + 32) % 32);
const flagOf = (rt, p, ctx) => flagBit(rt.num(p.flag, ctx));

cond({
  code: 'flag_is_on', target: 'object', name: 'Is a flag on?', text: 'Flag {flag} of {obj} is on', params: [FLAG],
  help: 'Each copy has 32 on/off flags, numbered 0 to 31, all off at the start. Negate this condition to test that a flag is off.',
  test: (rt, i, p, ctx) => ((i.flagBits || 0) & flagOf(rt, p, ctx)) !== 0,
});
act({ code: 'flag_on', target: 'object', name: 'Turn a flag on', text: 'Turn flag {flag} of {obj} on', params: [FLAG], apply: (rt, i, p, ctx) => { i.flagBits = (i.flagBits || 0) | flagOf(rt, p, ctx); } });
act({ code: 'flag_off', target: 'object', name: 'Turn a flag off', text: 'Turn flag {flag} of {obj} off', params: [FLAG], apply: (rt, i, p, ctx) => { i.flagBits = (i.flagBits || 0) & ~flagOf(rt, p, ctx); } });
act({ code: 'flag_toggle', target: 'object', name: 'Toggle a flag', text: 'Toggle flag {flag} of {obj}', params: [FLAG], apply: (rt, i, p, ctx) => { i.flagBits = (i.flagBits || 0) ^ flagOf(rt, p, ctx); } });

// ---------------------------------------------------------------- spread a value
act({
  code: 'spread_value', target: 'object', name: 'Spread a value', text: 'Spread {start} (step {step}) into {letter} of {obj}',
  params: [LETTER, expr('start', 'First value', '0'), expr('step', 'Step', '1')],
  help: 'Gives each selected copy its own number: the first gets the first value, the next one the first value plus the step, and so on.',
  run: (rt, ctx, a, p) => {
    const start = rt.num(p.start, ctx);
    const step = rt.num(p.step ?? 1, ctx);
    let n = 0;
    for (const inst of ctx.get(a.objectId)) {
      inst.values[rt.letterOf(inst.def, p.letter)] = start + step * n++;
    }
  },
});

// ---------------------------------------------------------------- restrict actions
cond({
  code: 'restrict', target: 'system', name: 'Restrict actions for a time', text: 'Restrict actions for {seconds} s', params: [SECONDS('0.5')],
  help: 'After the actions run, this event waits that many seconds before it can run again (a cool-down for shooting, sounds and so on).',
  eval: () => true,
});

// ---------------------------------------------------------------- loops
const LOOP = sexpr('name', 'Loop name', '"loop"');
act({
  code: 'start_loop', target: 'system', name: 'Start a loop', text: 'Start loop {name} {times} times',
  params: [LOOP, expr('times', 'How many times', '10')],
  help: 'Runs every "On loop" event with this name that many times, right away, before the next event runs. LoopIndex("name") counts 0, 1, 2...',
  run: (rt, ctx, a, p) => rt.startLoop(rt.str(p.name, ctx), rt.num(p.times, ctx)),
});
act({
  code: 'stop_loop', target: 'system', name: 'Stop a loop', text: 'Stop loop {name}', params: [LOOP],
  help: 'Ends a running loop after the current turn.',
  run: (rt, ctx, a, p) => rt.stopLoop(rt.str(p.name, ctx)),
});
cond({
  code: 'on_loop', target: 'system', name: 'On loop', text: 'On loop {name}', params: [LOOP],
  help: 'True only while a "Start a loop" action with the same name is running. Put it first in the event.',
  eval: (rt, ctx, c, p) => rt.loopStack.length > 0 && rt.currentLoop() === rt.str(p.name, ctx).toLowerCase(),
});

// ---------------------------------------------------------------- fades, flashing, timed destroy
act({
  code: 'fade_in', target: 'object', name: 'Fade in', text: 'Fade in {obj} over {seconds} s', params: [SECONDS('0.5')],
  apply: (rt, i, p, ctx) => {
    i.alpha = 0;
    fxOf(i).fade = { from: 0, to: 1, t: 0, dur: Math.max(0, rt.num(p.seconds, ctx)), destroy: false };
  },
});
act({
  code: 'fade_out', target: 'object', name: 'Fade out', text: 'Fade out {obj} over {seconds} s{destroy}',
  params: [SECONDS('0.5'), { key: 'destroy', label: 'Then destroy it', type: 'bool', default: true }],
  apply: (rt, i, p, ctx) => {
    fxOf(i).fade = { from: i.alpha ?? 1, to: 0, t: 0, dur: Math.max(0, rt.num(p.seconds, ctx)), destroy: !!p.destroy };
  },
});
act({
  code: 'fade_to', target: 'object', name: 'Fade to an opacity', text: 'Fade {obj} to {v}% over {seconds} s',
  params: [expr('v', 'Opacity (0-100)', '50'), SECONDS('0.5')],
  apply: (rt, i, p, ctx) => {
    fxOf(i).fade = { from: i.alpha ?? 1, to: clamp(rt.num(p.v, ctx), 0, 100) / 100, t: 0, dur: Math.max(0, rt.num(p.seconds, ctx)), destroy: false };
  },
});
act({
  code: 'flash', target: 'object', name: 'Flash', text: 'Flash {obj} for {seconds} s',
  params: [SECONDS('1'), expr('interval', 'Blink every (seconds)', '0.1')],
  help: 'Blinks the object on and off, for example while the player cannot be hurt.',
  apply: (rt, i, p, ctx) => {
    const left = Math.max(0, rt.num(p.seconds, ctx));
    const interval = Math.max(rt.dt, rt.num(p.interval ?? 0.1, ctx) || 0.1);
    fxOf(i).flash = { left, interval, t: 0 };
    i.flashHidden = false;
  },
});
cond({
  code: 'is_flashing', target: 'object', name: 'Is flashing', text: '{obj} is flashing',
  test: (rt, i) => !!(i.fx && i.fx.flash),
});
act({
  code: 'destroy_after', target: 'object', name: 'Destroy after a delay', text: 'Destroy {obj} after {seconds} s', params: [SECONDS('1')],
  apply: (rt, i, p, ctx) => { fxOf(i).life = Math.max(0, rt.num(p.seconds, ctx)); },
});

// ---------------------------------------------------------------- particles
act({
  code: 'spray', target: 'object', name: 'Spray copies of an object (particles)', text: '{obj} sprays {count} {object} (speed {speed}, lasting {life} s)',
  params: [{ key: 'object', label: 'Object to spray', type: 'object', create: true }, expr('count', 'How many', '12'), expr('speed', 'Speed (0-100)', '40'), expr('life', 'Lasting (seconds, 0 = forever)', '0.6')],
  help: 'Creates copies at the object\'s position flying out in every direction. They fade out and disappear after the time you give. Small Actives make good sparks, dust and debris.',
  apply: (rt, i, p, ctx, a) => {
    const def = rt.defByRef(p.object);
    if (!def) return;
    const n = clamp(Math.round(rt.num(p.count, ctx)), 0, 500);
    const sp = Math.max(0, rt.num(p.speed, ctx));
    const life = Math.max(0, rt.num(p.life, ctx));
    for (let k = 0; k < n; k++) {
      const b = rt.createInstance(def, i.x, i.y, i.layer);
      const dir = rt.random(32);
      const speed = sp * (0.5 + rt.rng() * 0.5);
      b.dir = dir;
      b.mvType = 'bouncing';
      b.mvConf = { speed, dirs: [dir], bounceObstacles: false, bounceEdges: false, decel: 0, randomizer: 0 };
      b.mv = { baseSpeed: speed };
      b.speed = speed;
      if (life > 0) fxOf(b).fade = { from: b.alpha ?? 1, to: 0, t: 0, dur: life, destroy: true };
      ctx.noteCreated(def.id, b, a.id);
    }
  },
});

// ---------------------------------------------------------------- display shake
act({
  code: 'shake', target: 'frame', name: 'Shake the display', text: 'Shake the display for {seconds} s (strength {strength})',
  params: [SECONDS('0.3'), expr('strength', 'Strength (pixels)', '4')],
  help: 'Jiggles the whole view for a moment: hits, explosions, landings.',
  run: (rt, ctx, a, p) => rt.startShake(rt.num(p.seconds, ctx), rt.num(p.strength, ctx)),
});

// ---------------------------------------------------------------- expressions
const num = toNum;
const text = (v) => String(v ?? '');

fn({ name: 'RandomFloat', args: 'min, max', category: 'Math', help: 'Number with a fraction between min and max', fn: (rt, ctx, a) => num(a[0]) + rt.rng() * (num(a[1]) - num(a[0])) });
fn({ name: 'Lerp', args: 'a, b, t', category: 'Math', help: 'From a (t = 0) to b (t = 1)', fn: (rt, ctx, a) => num(a[0]) + (num(a[1]) - num(a[0])) * num(a[2]) });
fn({ name: 'Approach', args: 'value, target, step', category: 'Math', help: 'Moves value toward target by at most step', fn: (rt, ctx, a) => { const v = num(a[0]); const t = num(a[1]); const s = Math.abs(num(a[2])); return v < t ? Math.min(t, v + s) : Math.max(t, v - s); } });
fn({ name: 'Wrap', args: 'v, min, max', category: 'Math', help: 'Keeps v between min and max by wrapping around (angles, screen edges)', fn: (rt, ctx, a) => { const lo = num(a[1]); const span = num(a[2]) - lo; if (!(span > 0)) return lo; return (((num(a[0]) - lo) % span) + span) % span + lo; } });

fn({ name: 'Replace', args: 'text, find, with', category: 'Text', help: 'Replaces every find in text', fn: (rt, ctx, a) => { const f = text(a[1]); return f ? text(a[0]).split(f).join(text(a[2])) : text(a[0]); } });
fn({ name: 'Trim', args: 'text', category: 'Text', help: 'Removes spaces at both ends', fn: (rt, ctx, a) => text(a[0]).trim() });
fn({ name: 'Repeat', args: 'text, n', category: 'Text', fn: (rt, ctx, a) => text(a[0]).repeat(clamp(Math.trunc(num(a[1])), 0, 10000)) });
fn({ name: 'Chr', args: 'code', category: 'Text', help: 'Character from its code (65 = "A")', fn: (rt, ctx, a) => String.fromCharCode(clamp(Math.trunc(num(a[0])), 0, 65535)) });
fn({ name: 'Asc', args: 'text', category: 'Text', help: 'Code of the first character ("A" = 65)', fn: (rt, ctx, a) => { const s = text(a[0]); return s ? s.charCodeAt(0) : 0; } });

fn({ name: 'Flag', args: '"Object", n', category: 'Objects', help: '1 if flag n (0-31) of the object is on', fn: (rt, ctx, a) => { const i = rt.refInstance(ctx, a[0]); return i && ((i.flagBits || 0) & flagBit(a[1])) !== 0 ? 1 : 0; } });
fn({
  name: 'LoopIndex', args: '"name"', category: 'System', help: 'Turn of a loop, counting from 0 (no name: the loop running now)',
  fn: (rt, ctx, a) => {
    const key = a.length && a[0] !== undefined ? text(a[0]).toLowerCase() : rt.currentLoop();
    return rt.loopIndex.get(key) ?? 0;
  },
});
