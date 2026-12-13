// The example extension offered in the Extensions dialog (also documented in docs/EXTENSIONS.md).
export const EXAMPLE_EXTENSION_NAME = 'Starfield and wobble';

export const EXAMPLE_EXTENSION = `// An Eventide extension is plain JavaScript. It receives the Eventide API
// and registers new object types, conditions, actions and expression functions.
// Full reference: Help > Writing extensions.

// 1. A new object type: a twinkling starfield you can place in any frame.
Eventide.registerObjectType({
  type: 'starfield',
  name: 'Starfield',
  glyph: 'sparkle',
  description: 'Twinkling stars drawn behind your game.',
  sizable: true,
  inEvents: true,
  defaultSize: () => ({ w: 320, h: 180 }),
  defaults: () => ({ count: 60, color: '#ffffff', seed: 7 }),
  propSchema: [
    { key: 'count', label: 'Number of stars', type: 'number', min: 1, max: 1000 },
    { key: 'color', label: 'Star color', type: 'color' },
    { key: 'seed', label: 'Pattern', type: 'number', min: 0, max: 9999 },
  ],
  runtime: {
    create(inst) {
      inst.w = inst.w || 320;
      inst.h = inst.h || 180;
      inst.twinkle = 0;
    },
    update(inst, rt, dt) {
      inst.twinkle += dt;
    },
    bounds(inst) {
      return { left: 0, top: 0, w: inst.w || 320, h: inst.h || 180 };
    },
    render(ctx, inst) {
      const p = inst.def.props;
      const rng = Eventide.util.makeRng(Number(p.seed) || 1);
      ctx.save();
      ctx.fillStyle = p.color || '#fff';
      for (let i = 0; i < (Number(p.count) || 0); i++) {
        const x = Math.floor(rng() * inst.w);
        const y = Math.floor(rng() * inst.h);
        const phase = rng() * 6.28;
        ctx.globalAlpha = inst.alpha * (0.35 + 0.65 * Math.abs(Math.sin((inst.twinkle || 0) * 2 + phase)));
        ctx.fillRect(inst.x + x, inst.y + y, 1, 1);
      }
      ctx.restore();
    },
  },
});

// 2. A new condition for every object: "is to the left of another object".
Eventide.registerCondition({
  code: 'ext_left_of',
  target: 'object',
  name: 'Is to the left of a position',
  text: '{obj} is left of X = {x}',
  params: [{ key: 'x', label: 'X position', type: 'expr', default: '0' }],
  test: (rt, inst, p, ctx) => inst.x < rt.num(p.x, ctx),
});

// 3. A new action for every object: wobble (nudge randomly by up to N pixels).
Eventide.registerAction({
  code: 'ext_wobble',
  target: 'object',
  name: 'Wobble',
  text: 'Wobble {obj} by up to {amount} px',
  params: [{ key: 'amount', label: 'Pixels', type: 'expr', default: '2' }],
  apply: (rt, inst, p, ctx) => {
    const a = rt.num(p.amount, ctx);
    inst.x += (rt.rng() * 2 - 1) * a;
    inst.y += (rt.rng() * 2 - 1) * a;
  },
});

// 4. A new expression function: Wave(seconds) goes smoothly between -1 and 1.
Eventide.registerExpression({
  name: 'Wave',
  args: 'seconds',
  category: 'Extensions',
  help: 'A smooth wave between -1 and 1 that repeats every N seconds',
  fn: (rt, ctx, args) => Math.sin((rt.time / (Number(args[0]) || 1)) * Math.PI * 2),
});
`;
