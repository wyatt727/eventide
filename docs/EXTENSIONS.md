# Writing Eventide extensions

An extension is plain JavaScript saved inside the project (Project > Extensions). It runs once when the editor opens the project and once when the game starts, including in exported games. It receives one argument, `Eventide`, and uses it to register new parts:

- object types (things you can place in a frame)
- conditions and actions (they appear in the event editor)
- expression functions (usable in any expression)
- movements

The editor's Extensions window has an "Add the example" button that installs a working extension with one of each. Read it alongside this page.

## The Eventide object

- `Eventide.apiVersion` is `1`.
- `Eventide.registerObjectType(def)`, `Eventide.registerCondition(def)`, `Eventide.registerAction(def)`, `Eventide.registerExpression(def)` and `Eventide.registerMovement(def)` add parts. Registering a code or type that already exists replaces it.
- `Eventide.systemTargets` lists the non-object event columns: `system`, `frame`, `timer`, `input`, `sound`, `create`.
- `Eventide.util` has helpers: `clamp`, `makeRng(seed)`, `dirVector(dir)`, `dirTowards(x1, y1, x2, y2)`, `dirToAngle(dir)`, `angleToDir(deg)`, `compare(a, op, b)`, `parseColor(css)`, `uid(prefix)`, `deepClone(v)`, `LETTERS` and `SPEED_UNIT`.
- `Eventide.draw` has the built-in drawing helpers: `drawText`, `drawShape`, `drawCounter` and `fontString`.

In the editor page the same API is available as `window.Eventide`. In an exported game it is also available as `window.Eventide`.

## Directions, speeds and positions

- There are 32 directions. `0` is right, `8` is up, `16` is left and `24` is down.
- Speeds use a 0 to 100 scale. One unit is `SPEED_UNIT` (6) pixels per second.
- An Active object's `x`/`y` is its hot spot. For sizable objects (backdrops, shapes, texts, counters) `x`/`y` is the top-left corner and `w`/`h` is the size.

## Object types

```js
Eventide.registerObjectType({
  type: 'starfield',          // unique id stored in projects
  name: 'Starfield',          // shown in menus and the Objects panel
  glyph: 'sparkle',           // icon name for menus (optional)
  description: 'Twinkling stars.',
  sizable: true,              // the frame editor shows resize handles; instances get w/h
  inEvents: true,             // show it as a column in the event grid (default true)
  defaultSize: (def, project) => ({ w: 320, h: 180 }),
  defaults: () => ({ count: 60, color: '#ffffff' }),   // initial props of a new object
  propSchema: [                                        // fields in the Properties panel
    { key: 'count', label: 'Number of stars', type: 'number', min: 1, max: 1000 },
    { key: 'color', label: 'Star color', type: 'color' },
  ],
  runtime: {
    create(inst, rt) { },            // a copy was created (in the game and in the editor)
    update(inst, rt, dt) { },        // every step, dt in seconds
    bounds(inst, rt) { return { left: 0, top: 0, w: inst.w, h: inst.h }; },  // relative to x/y
    render(ctx, inst, rt) { },       // draw at inst.x, inst.y (the camera is already applied)
  },
});
```

Property field types: `text`, `textarea`, `number` (with `min`, `max`, `step`), `bool`, `select` (with `options: [[value, label], ...]`), `color`, `key`, `image` (a picture id from the project), `dir`, `dirs`, `path` and `readonly`. A field can have `hint: '...'` and `visible: (props) => boolean`.

An instance (`inst`) has `def` (the object definition, with `def.props` and `def.name`), `x`, `y`, `w`, `h`, `layer`, `visible`, `alpha` (0 to 1), `angle`, `dir`, `speed`, `values` (alterable values by letter), `strings` (alterable texts by letter) and `flags`. Set `inst.obstacle` to `'obstacle'`, `'platform'` or `'ladder'` in `create` to make it solid for movements.

## Conditions

A condition about objects tests each copy. Copies that pass are selected for the actions of that event.

```js
Eventide.registerCondition({
  code: 'ext_left_of',              // unique id stored in projects
  target: 'object',                  // every object type; or ['starfield'] for a list of types
  name: 'Is to the left of a position',          // shown in the picker
  text: '{obj} is left of X = {x}',              // shown in the event editor
  params: [{ key: 'x', label: 'X position', type: 'expr', default: '0' }],
  test: (rt, inst, p, ctx) => inst.x < rt.num(p.x, ctx),
});
```

For a column that is not an object, set `target` to a system target id and give `eval(rt, ctx, cond, p)` returning true or false:

```js
Eventide.registerCondition({
  code: 'ext_every_other_second', target: 'timer', name: 'During even seconds', text: 'During even seconds',
  eval: (rt) => Math.floor(rt.time) % 2 === 0,
});
```

Use `help: '...'` to explain a condition or action in the picker.

## Actions

```js
Eventide.registerAction({
  code: 'ext_wobble',
  target: 'object',
  name: 'Wobble',
  text: 'Wobble {obj} by up to {amount} px',
  params: [{ key: 'amount', label: 'Pixels', type: 'expr', default: '2' }],
  apply: (rt, inst, p, ctx) => {            // runs once per selected copy
    const a = rt.num(p.amount, ctx);
    inst.x += (rt.rng() * 2 - 1) * a;
  },
});
```

For system targets use `run(rt, ctx, act, p)` instead of `apply`.

## Parameters

Each parameter is `{ key, label, type, default }`. The value is stored in the event under `key`. Types:

- `expr`: a number expression. Read it with `rt.num(p.key, ctx)`.
- `sexpr`: a text expression. Read it with `rt.str(p.key, ctx)`.
- `op`: a comparison (`=`, `!=`, `<`, `<=`, `>`, `>=`). Use `Eventide.util.compare(a, p.op, b)`.
- `choice`: one of `options: [[value, label], ...]`.
- `bool`, `color`, `key` (a key code such as `Space` or `ArrowLeft`), `dir` (0 to 31).
- `letter` / `sletter`: an alterable value / text letter (`A` to `Z`).
- `global` / `gstring`: the name of a global value / text.
- `object`: another object's id. `collider` works the same but is meant for collision tests.
- `frame`: a frame id. `group`: an event group id. `sound`: a sound id. `anim`: an animation name.

## Expression functions

```js
Eventide.registerExpression({
  name: 'Wave',                 // called as Wave(2) in expressions; names ignore case
  args: 'seconds',              // help text for the arguments
  category: 'Extensions',       // heading in the expression editor
  help: 'A wave between -1 and 1 that repeats every N seconds',
  fn: (rt, ctx, args) => Math.sin((rt.time / (Number(args[0]) || 1)) * Math.PI * 2),
});
```

## Movements

```js
Eventide.registerMovement({
  type: 'ext_sine',
  name: 'Floating',
  description: 'Bobs up and down.',
  defaults: () => ({ height: 8, speed: 2 }),
  schema: [
    { key: 'height', label: 'Height (px)', type: 'number', min: 0, max: 200 },
    { key: 'speed', label: 'Bobs per second', type: 'number', min: 0, max: 20 },
  ],
  init(inst, rt) { inst.mv = { baseY: inst.y, t: 0 }; },
  step(inst, rt, dt) {
    inst.mv.t += dt;
    inst.y = inst.mv.baseY + Math.sin(inst.mv.t * inst.mvConf.speed * Math.PI * 2) * inst.mvConf.height;
  },
});
```

`inst.mvConf` holds the movement settings from the Properties panel. `inst.mv` is yours for state.

## The runtime (`rt`)

Useful members inside conditions, actions, movements and object types:

- `rt.time`: seconds since the frame started. `rt.tick`: steps since the frame started. `rt.dt`: seconds per step.
- `rt.frame`, `rt.frameIndex`, `rt.width`, `rt.height`, `rt.camera` (`{ x, y }`).
- `rt.instances`: every live copy. `rt.instancesOf(defId)`: the copies of one object.
- `rt.defByRef(nameOrId)`: an object definition by name or id. `rt.createInstance(def, x, y, layer)` and `rt.destroyInstance(inst)`.
- `rt.input.down`, `rt.input.pressed` and `rt.input.mouse`: sets of key codes held / pressed this step, and the mouse.
- `rt.num(expr, ctx)`, `rt.str(expr, ctx)`, `rt.getGlobal(name)`, `rt.setGlobal(name, value)`, `rt.getGlobalString(name)`, `rt.setGlobalString(name, text)`, `rt.rng()` (0 to 1) and `rt.random(n)` (a whole number from 0 to n-1).
- `rt.bounds(inst)`: `{ x1, y1, x2, y2 }`. `rt.overlaps(a, b)`: true when two copies touch.
- `rt.log('info', msg)` and `rt.error(msg)` write to the preview window's log.

## Tips

- Prefix your codes and types (`ext_`, your initials) so they never clash with built-ins.
- Errors inside an extension are shown in the Extensions window and in the preview log, and the rest of the game keeps running.
- An extension can be turned off with its checkbox. A disabled extension stays in the project but does not run, in the editor or in the game.
- Only run extensions you trust: they are ordinary JavaScript.
