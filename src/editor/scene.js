// Editor-side drawing of a frame (frame editor canvas, storyboard thumbnails).
// It reuses each object type's runtime render() with light "editor instances", so what you see in the editor
// matches the running game.
import { app } from './app.js';
import { registry } from '../runtime/index.js';

const editorRt = {
  get project() {
    return app.project;
  },
  get images() {
    return app.images;
  },
  masks: new Map(),
  patterns: null,
};

/** The fake runtime object passed to type render/bounds hooks in the editor. */
export function editorRuntime() {
  return editorRt;
}

function firstAnimWithFrames(def) {
  const anims = (def.props && def.props.animations) || [];
  const a = anims.find((x) => x.directions && Object.values(x.directions).some((l) => l && l.length)) || anims[0];
  return a ? a.name : null;
}

/** Build an instance-like object for a placed frame instance (or a def preview when fi is null). */
export function makeEditorInstance(def, fi = null) {
  const inst = {
    uid: fi ? fi.id : def.id,
    id: fi ? fi.id : null,
    def,
    defId: def.id,
    x: fi ? fi.x : 0,
    y: fi ? fi.y : 0,
    w: fi ? fi.w : undefined,
    h: fi ? fi.h : undefined,
    layer: fi ? fi.layer || 0 : 0,
    dir: 0,
    angle: 0,
    scale: 1,
    alpha: 1,
    visible: def.visible !== false,
    values: { ...(def.values || {}) },
    strings: { ...(def.strings || {}) },
    flags: {},
    speed: 0,
    mv: {},
    mvType: 'static',
    mvConf: {},
  };
  const type = registry.objectTypes.get(def.type);
  if (type && type.runtime && type.runtime.create) {
    try {
      // same extra as the runtime gives placed copies (Actives read their stretch from fromFrame)
      type.runtime.create(inst, editorRt, fi ? { w: fi.w, h: fi.h, fromFrame: fi } : {});
    } catch {
      // a broken extension type: draw a placeholder box
    }
  }
  if (inst.anim) inst.anim.name = firstAnimWithFrames(def);
  if (type && type.sizable) {
    const size = type.defaultSize ? type.defaultSize(def, app.project) : { w: 64, h: 64 };
    inst.w = inst.w || size.w;
    inst.h = inst.h || size.h;
  }
  return inst;
}

/** Bounding box of an editor instance in frame coordinates. */
export function instanceBounds(inst) {
  const type = registry.objectTypes.get(inst.def.type);
  let b = null;
  if (type && type.runtime && type.runtime.bounds) {
    try {
      b = type.runtime.bounds(inst, editorRt);
    } catch {
      b = null;
    }
  }
  if (!b) b = { left: -16, top: -16, w: 32, h: 32 };
  const x1 = inst.x + b.left;
  const y1 = inst.y + b.top;
  return { x1, y1, x2: x1 + b.w, y2: y1 + b.h };
}

export function drawPlaceholder(ctx, x, y, w, h, label) {
  ctx.save();
  ctx.fillStyle = 'rgba(120,160,255,0.3)';
  ctx.strokeStyle = 'rgba(160,190,255,0.9)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  if (label) {
    ctx.fillStyle = '#fff';
    ctx.font = '10px sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(String(label).slice(0, 14), x + 3, y + 3);
  }
  ctx.restore();
}

/** Draw one editor instance. Invisible-at-start objects are drawn faded so they can still be edited. */
export function drawInstance(ctx, inst, { ghostHidden = true } = {}) {
  const type = registry.objectTypes.get(inst.def.type);
  ctx.save();
  if (!inst.visible && ghostHidden) ctx.globalAlpha *= 0.35;
  try {
    if (type && type.runtime && type.runtime.render) type.runtime.render(ctx, inst, editorRt);
    else {
      const b = instanceBounds(inst);
      drawPlaceholder(ctx, b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1, inst.def.name);
    }
  } catch {
    const b = instanceBounds(inst);
    drawPlaceholder(ctx, b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1, inst.def.name);
  }
  ctx.restore();
}

/**
 * Draw a whole frame at the current transform (frame coordinates). Layers draw bottom to top; instances
 * in each layer draw in list order. opts: { hiddenLayers: Set of indexes, skip: Set of instance ids }
 */
export function drawFrame(ctx, frame, { hiddenLayers = null, skip = null, background = true } = {}) {
  if (background) {
    ctx.fillStyle = frame.background || '#000';
    ctx.fillRect(0, 0, frame.width, frame.height);
  }
  const byLayer = frame.layers.map(() => []);
  for (const fi of frame.instances) {
    const def = app.project.objects[fi.objectId];
    if (!def) continue;
    const li = Math.min(Math.max(0, fi.layer || 0), frame.layers.length - 1);
    byLayer[li].push([fi, def]);
  }
  frame.layers.forEach((layer, li) => {
    if (layer.visible === false || (hiddenLayers && hiddenLayers.has(li))) return;
    for (const [fi, def] of byLayer[li]) {
      if (skip && skip.has(fi.id)) continue;
      drawInstance(ctx, makeEditorInstance(def, fi));
    }
  });
}

/** Render a frame thumbnail into a canvas (used by the storyboard). */
export function drawFrameThumb(canvas, frame) {
  const ctx = canvas.getContext('2d');
  const s = Math.min(canvas.width / frame.width, canvas.height / frame.height);
  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = !app.project.settings.pixelArt;
  ctx.translate((canvas.width - frame.width * s) / 2, (canvas.height - frame.height * s) / 2);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.rect(0, 0, frame.width, frame.height);
  ctx.clip();
  drawFrame(ctx, frame);
  ctx.restore();
}

/** Small preview of an object definition (library icons, event grid column headers). */
export function drawObjectIcon(canvas, def) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const inst = makeEditorInstance(def, null);
  const type = registry.objectTypes.get(def.type);
  if (type && type.sizable) {
    inst.w = Math.min(inst.w || 64, def.type === 'text' || def.type === 'counter' ? 200 : 64);
    inst.h = Math.min(inst.h || 64, 64);
  }
  const b = instanceBounds(inst);
  const w = Math.max(1, b.x2 - b.x1);
  const hh = Math.max(1, b.y2 - b.y1);
  let s = Math.min(canvas.width / w, canvas.height / hh);
  if (s > 1) s = Math.floor(s);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate((canvas.width - w * s) / 2, (canvas.height - hh * s) / 2);
  ctx.scale(s, s);
  ctx.translate(-b.x1, -b.y1);
  if (def.type === 'text') {
    inst.text = def.name;
  }
  drawInstance(ctx, inst, { ghostHidden: false });
  ctx.restore();
}
