// Built-in object types: Active, Backdrop, Quick Backdrop, Text and Counter.
// Each type has editor defaults, a property schema for the Properties panel, and runtime hooks
// (create, update, bounds, render). Rendering only uses the Canvas 2D context passed in.
import { registry } from './registry.js';
import { movementState } from './movements.js';
import { clamp } from './util.js';

const OBSTACLE_OPTIONS = [['none', 'None'], ['obstacle', 'Obstacle (solid)'], ['platform', 'Platform (jump-through)'], ['ladder', 'Ladder']];

// ------------------------------------------------------------------ helpers for Actives

/** Frames for a direction: exact, else mirrored (auto-mirror), else the nearest direction that has frames. */
export function framesFor(anim, dir, autoMirror = true) {
  if (!anim || !anim.directions) return { list: [], flip: false };
  const dirs = anim.directions;
  const has = (d) => dirs[d] && dirs[d].length > 0;
  const d = ((dir % 32) + 32) % 32;
  if (has(d)) return { list: dirs[d], flip: false };
  if (autoMirror) {
    const m = (16 - d + 32) % 32;
    if (has(m)) return { list: dirs[m], flip: true };
  }
  let best = null;
  let bestDist = 99;
  for (const k of Object.keys(dirs)) {
    if (!has(k)) continue;
    const kd = Number(k);
    const dist = Math.min(Math.abs(kd - d), 32 - Math.abs(kd - d));
    if (dist < bestDist) {
      bestDist = dist;
      best = kd;
    }
  }
  return best === null ? { list: [], flip: false } : { list: dirs[best], flip: false };
}

const AUTO_ANIM = {
  stopped: ['Stopped'],
  walking: ['Walking', 'Running', 'Stopped'],
  jumping: ['Jumping', 'Falling', 'Walking', 'Stopped'],
  falling: ['Falling', 'Jumping', 'Stopped'],
  climbing: ['Climbing', 'Walking', 'Stopped'],
};

export function findAnim(def, name) {
  const anims = (def.props && def.props.animations) || [];
  if (!name) return anims[0] || null;
  const low = String(name).toLowerCase();
  return anims.find((a) => a.name.toLowerCase() === low) || null;
}

function animHasFrames(anim) {
  return anim && anim.directions && Object.values(anim.directions).some((l) => l && l.length);
}

function pickAutoAnim(inst, rt) {
  const state = movementState(inst, rt);
  for (const n of AUTO_ANIM[state] || ['Stopped']) {
    const a = findAnim(inst.def, n);
    if (animHasFrames(a)) return a.name;
  }
  const first = (inst.def.props.animations || []).find(animHasFrames);
  return first ? first.name : null;
}

export function currentFrameEntry(inst) {
  const anim = findAnim(inst.def, inst.anim && inst.anim.name);
  if (!anim) return { entry: null, flip: false };
  // A movement that turns the picture itself (Race Car) always shows the right-facing frames.
  const { list, flip } = inst.rotating ? framesFor(anim, 0, false) : framesFor(anim, inst.dir, inst.def.props.autoMirror !== false);
  if (!list.length) return { entry: null, flip: false };
  return { entry: list[clamp(inst.anim.frame, 0, list.length - 1)], flip };
}

const scaleNum = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.max(0, Number(v)) : 1);

/**
 * How much an Active is stretched: [x, y]. scaleX/scaleY come from resizing it in the frame editor (stored on the
 * placed copy); scale is the "Scale" action, which multiplies the placed size (1 = the size it was placed at).
 */
export function activeScale(inst) {
  const s = scaleNum(inst.scale ?? 1);
  return [s * scaleNum(inst.scaleX ?? 1), s * scaleNum(inst.scaleY ?? 1)];
}

function drawPlaceholder(ctx, x, y, w, h, label) {
  ctx.save();
  ctx.fillStyle = 'rgba(120,160,255,0.35)';
  ctx.strokeStyle = 'rgba(160,190,255,0.9)';
  ctx.lineWidth = 1;
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  if (label) {
    ctx.fillStyle = '#fff';
    ctx.font = '10px sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(label.slice(0, 10), x + 3, y + 3);
  }
  ctx.restore();
}

// ------------------------------------------------------------------ Active
registry.registerObjectType({
  type: 'active',
  name: 'Active',
  glyph: 'active',
  description: 'An animated object that can move, collide and be controlled by events.',
  defaults: () => ({
    animations: [{ name: 'Stopped', speed: 8, loop: true, directions: { 0: [] } }],
    autoMirror: true,
    fineCollision: true,
  }),
  propSchema: [
    { key: 'autoMirror', label: 'Mirror right-facing frames when facing left', type: 'bool' },
    { key: 'fineCollision', label: 'Pixel-accurate collisions', type: 'bool' },
  ],
  hasAnimations: true,
  runtime: {
    create(inst, rt, extra = {}) {
      const first = (inst.def.props.animations || [])[0];
      inst.anim = { name: first ? first.name : null, frame: 0, t: 0, forced: null, finished: false, flip: false };
      const fi = extra && extra.fromFrame;
      inst.scaleX = fi ? scaleNum(fi.scaleX ?? 1) : 1;
      inst.scaleY = fi ? scaleNum(fi.scaleY ?? 1) : 1;
    },
    update(inst, rt, dt) {
      const a = inst.anim;
      const wanted = a.forced || pickAutoAnim(inst, rt);
      if (wanted !== a.name) {
        a.name = wanted;
        a.frame = 0;
        a.t = 0;
        a.finished = false;
      }
      const anim = findAnim(inst.def, a.name);
      if (!anim) return;
      const { list } = inst.rotating ? framesFor(anim, 0, false) : framesFor(anim, inst.dir, inst.def.props.autoMirror !== false);
      if (list.length <= 1 || a.finished || a.paused) return;
      a.t += dt * (Number(anim.speed) || 0);
      while (a.t >= 1) {
        a.t -= 1;
        a.frame++;
        if (a.frame >= list.length) {
          if (anim.loop !== false) {
            a.frame = clamp(Number(anim.loopFrom) || 0, 0, list.length - 1);
          } else {
            a.frame = list.length - 1;
            a.finished = true;
            inst.flags.animDone = true;
            break;
          }
        }
      }
    },
    bounds(inst, rt) {
      const [sx, sy] = activeScale(inst);
      const { entry, flip } = currentFrameEntry(inst);
      if (!entry) return { left: -16 * sx, top: -16 * sy, w: 32 * sx, h: 32 * sy };
      const img = rt.project.assets.images[entry.img];
      const w = img ? img.w : 32;
      const h = img ? img.h : 32;
      const hx = entry.hx ?? Math.floor(w / 2);
      const hy = entry.hy ?? Math.floor(h / 2);
      const mask = inst.def.props.fineCollision !== false ? rt.masks.get(entry.img) || null : null;
      // The mask is looked up proportionally across the box, so a stretched box still uses the picture's mask.
      return { left: (flip ? -(w - hx) : -hx) * sx, top: -hy * sy, w: w * sx, h: h * sy, mask, flipX: flip };
    },
    render(ctx, inst, rt) {
      const [sx, sy] = activeScale(inst);
      const { entry, flip } = currentFrameEntry(inst);
      if (!entry) {
        drawPlaceholder(ctx, inst.x - 16 * sx, inst.y - 16 * sy, 32 * sx, 32 * sy, inst.def.name);
        return;
      }
      const meta = rt.project.assets.images[entry.img];
      const img = rt.images.get(entry.img);
      const w = meta ? meta.w : 32;
      const h = meta ? meta.h : 32;
      const hx = entry.hx ?? Math.floor(w / 2);
      const hy = entry.hy ?? Math.floor(h / 2);
      ctx.save();
      ctx.translate(Math.round(inst.x), Math.round(inst.y));
      if (inst.angle) ctx.rotate((-inst.angle * Math.PI) / 180);
      if (flip) ctx.scale(-1, 1);
      if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
      if (img) ctx.drawImage(img, -hx, -hy);
      else drawPlaceholder(ctx, -hx, -hy, w, h, inst.def.name);
      ctx.restore();
    },
  },
});

// ------------------------------------------------------------------ Backdrop
registry.registerObjectType({
  type: 'backdrop',
  name: 'Backdrop',
  glyph: 'backdrop',
  description: 'A still picture for scenery. Can be an obstacle, a jump-through platform or a ladder.',
  inEvents: false,
  sizable: true,
  defaults: () => ({ image: null, obstacle: 'none', tile: true }),
  propSchema: [
    { key: 'image', label: 'Picture', type: 'image' },
    { key: 'obstacle', label: 'Obstacle type', type: 'select', options: OBSTACLE_OPTIONS },
    { key: 'tile', label: 'Tile the picture (otherwise stretch)', type: 'bool' },
  ],
  defaultSize(def, project) {
    const img = def.props.image && project.assets.images[def.props.image];
    return img ? { w: img.w, h: img.h } : { w: 64, h: 64 };
  },
  runtime: {
    create(inst, rt) {
      const size = registry.objectTypes.get('backdrop').defaultSize(inst.def, rt.project);
      inst.w = inst.w || size.w;
      inst.h = inst.h || size.h;
      inst.obstacle = inst.def.props.obstacle || 'none';
    },
    bounds: (inst) => ({ left: 0, top: 0, w: inst.w, h: inst.h }),
    render(ctx, inst, rt) {
      const id = inst.def.props.image;
      const img = id && rt.images.get(id);
      if (!img) {
        drawPlaceholder(ctx, inst.x, inst.y, inst.w, inst.h, inst.def.name);
        return;
      }
      ctx.save();
      ctx.translate(Math.round(inst.x), Math.round(inst.y));
      if (inst.def.props.tile !== false) {
        const pattern = getPattern(ctx, rt, id, img);
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, inst.w, inst.h);
      } else {
        ctx.drawImage(img, 0, 0, inst.w, inst.h);
      }
      ctx.restore();
    },
  },
});

function getPattern(ctx, rt, id, img) {
  if (!rt.patterns) rt.patterns = new WeakMap();
  let byCtx = rt.patterns.get(ctx);
  if (!byCtx) {
    byCtx = new Map();
    rt.patterns.set(ctx, byCtx);
  }
  let p = byCtx.get(id);
  if (!p) {
    p = ctx.createPattern(img, 'repeat');
    byCtx.set(id, p);
  }
  return p;
}

// ------------------------------------------------------------------ Quick Backdrop
registry.registerObjectType({
  type: 'quickbackdrop',
  name: 'Quick Backdrop',
  glyph: 'shape',
  description: 'A resizable shape (rectangle, rounded box or ellipse) with a solid or gradient fill.',
  inEvents: false,
  sizable: true,
  defaults: () => ({
    shape: 'rect', fill: 'solid', color1: '#5a8f3c', color2: '#2f5a24', gradient: 'vertical',
    borderColor: '#1b2b14', borderWidth: 0, radius: 8, obstacle: 'obstacle',
  }),
  propSchema: [
    { key: 'shape', label: 'Shape', type: 'select', options: [['rect', 'Rectangle'], ['roundrect', 'Rounded rectangle'], ['ellipse', 'Ellipse']] },
    { key: 'fill', label: 'Fill', type: 'select', options: [['solid', 'Solid color'], ['gradient', 'Gradient'], ['none', 'None']] },
    { key: 'color1', label: 'Color', type: 'color' },
    { key: 'color2', label: 'Gradient end color', type: 'color' },
    { key: 'gradient', label: 'Gradient direction', type: 'select', options: [['vertical', 'Top to bottom'], ['horizontal', 'Left to right']] },
    { key: 'borderWidth', label: 'Border width', type: 'number', min: 0, max: 32 },
    { key: 'borderColor', label: 'Border color', type: 'color' },
    { key: 'radius', label: 'Corner radius', type: 'number', min: 0, max: 200 },
    { key: 'obstacle', label: 'Obstacle type', type: 'select', options: OBSTACLE_OPTIONS },
  ],
  defaultSize: () => ({ w: 160, h: 32 }),
  runtime: {
    create(inst) {
      inst.w = inst.w || 160;
      inst.h = inst.h || 32;
      inst.obstacle = inst.def.props.obstacle || 'none';
    },
    bounds: (inst) => ({ left: 0, top: 0, w: inst.w, h: inst.h }),
    render(ctx, inst) {
      drawShape(ctx, inst.def.props, Math.round(inst.x), Math.round(inst.y), inst.w, inst.h);
    },
  },
});

export function drawShape(ctx, p, x, y, w, h) {
  ctx.save();
  ctx.beginPath();
  if (p.shape === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, Math.max(0, w / 2), Math.max(0, h / 2), 0, 0, Math.PI * 2);
  else if (p.shape === 'roundrect') roundRect(ctx, x, y, w, h, Math.min(Number(p.radius) || 0, w / 2, h / 2));
  else ctx.rect(x, y, w, h);
  if (p.fill === 'gradient') {
    const g = p.gradient === 'horizontal' ? ctx.createLinearGradient(x, 0, x + w, 0) : ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, p.color1 || '#888');
    g.addColorStop(1, p.color2 || '#444');
    ctx.fillStyle = g;
    ctx.fill();
  } else if (p.fill !== 'none') {
    ctx.fillStyle = p.color1 || '#888';
    ctx.fill();
  }
  const bw = Number(p.borderWidth) || 0;
  if (bw > 0) {
    ctx.lineWidth = bw;
    ctx.strokeStyle = p.borderColor || '#000';
    ctx.stroke();
  }
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// ------------------------------------------------------------------ Text
export function fontString(p, size) {
  return `${p.italic ? 'italic ' : ''}${p.bold ? 'bold ' : ''}${size || p.size || 16}px ${p.font || 'sans-serif'}`;
}

registry.registerObjectType({
  type: 'text',
  name: 'Text',
  glyph: 'text',
  description: 'A box of text. Events can change what it says and its color.',
  sizable: true,
  defaults: () => ({ text: 'Text', font: 'sans-serif', size: 20, color: '#ffffff', bold: false, italic: false, align: 'left', shadow: true }),
  propSchema: [
    { key: 'text', label: 'Text', type: 'textarea' },
    { key: 'font', label: 'Font', type: 'select', options: [['sans-serif', 'Sans'], ['serif', 'Serif'], ['monospace', 'Monospace'], ['cursive', 'Handwriting'], ['fantasy', 'Display']] },
    { key: 'size', label: 'Size', type: 'number', min: 6, max: 200 },
    { key: 'color', label: 'Color', type: 'color' },
    { key: 'bold', label: 'Bold', type: 'bool' },
    { key: 'italic', label: 'Italic', type: 'bool' },
    { key: 'shadow', label: 'Drop shadow', type: 'bool' },
    { key: 'align', label: 'Alignment', type: 'select', options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']] },
  ],
  defaultSize: () => ({ w: 240, h: 40 }),
  runtime: {
    create(inst) {
      inst.w = inst.w || 240;
      inst.h = inst.h || 40;
      inst.text = String(inst.def.props.text ?? '');
      inst.color = inst.def.props.color || '#ffffff';
    },
    bounds: (inst) => ({ left: 0, top: 0, w: inst.w, h: inst.h }),
    render(ctx, inst) {
      drawText(ctx, inst.def.props, inst.text, inst.color, Math.round(inst.x), Math.round(inst.y), inst.w);
    },
  },
});

export function drawText(ctx, p, text, color, x, y, w) {
  const size = Number(p.size) || 16;
  ctx.save();
  ctx.font = fontString(p, size);
  ctx.textBaseline = 'top';
  ctx.textAlign = p.align || 'left';
  const ax = p.align === 'center' ? x + w / 2 : p.align === 'right' ? x + w : x;
  const lines = String(text).split('\n');
  lines.forEach((line, i) => {
    if (p.shadow) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillText(line, ax + Math.max(1, size / 14), y + i * size * 1.2 + Math.max(1, size / 14));
    }
    ctx.fillStyle = color || '#fff';
    ctx.fillText(line, ax, y + i * size * 1.2);
  });
  ctx.restore();
}

// ------------------------------------------------------------------ Counter
registry.registerObjectType({
  type: 'counter',
  name: 'Counter',
  glyph: 'counter',
  description: 'A number with limits, shown as digits, a row of icons (lives) or a bar.',
  sizable: true,
  defaults: () => ({
    value: 0, min: 0, max: 999999, display: 'number', digits: 0, prefix: '', font: 'monospace', size: 24,
    color: '#ffffff', bold: true, shadow: true, align: 'left', icon: null, iconGap: 2, barColor: '#e0554a', barBack: '#2a2f3a', keepValue: false,
  }),
  propSchema: [
    { key: 'value', label: 'Starting value', type: 'number' },
    { key: 'min', label: 'Minimum', type: 'number' },
    { key: 'max', label: 'Maximum', type: 'number' },
    { key: 'keepValue', label: 'Keep value between frames', type: 'bool' },
    { key: 'display', label: 'Display as', type: 'select', options: [['number', 'Number'], ['icons', 'Row of icons'], ['bar', 'Bar'], ['hidden', 'Hidden']] },
    { key: 'prefix', label: 'Label before the number', type: 'text' },
    { key: 'digits', label: 'Minimum digits (zero padded)', type: 'number', min: 0, max: 12 },
    { key: 'font', label: 'Font', type: 'select', options: [['monospace', 'Monospace'], ['sans-serif', 'Sans'], ['serif', 'Serif'], ['fantasy', 'Display']] },
    { key: 'size', label: 'Text size', type: 'number', min: 6, max: 200 },
    { key: 'color', label: 'Text color', type: 'color' },
    { key: 'bold', label: 'Bold', type: 'bool' },
    { key: 'shadow', label: 'Drop shadow', type: 'bool' },
    { key: 'align', label: 'Alignment', type: 'select', options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']] },
    { key: 'icon', label: 'Icon picture', type: 'image' },
    { key: 'iconGap', label: 'Gap between icons', type: 'number', min: 0, max: 64 },
    { key: 'barColor', label: 'Bar color', type: 'color' },
    { key: 'barBack', label: 'Bar background', type: 'color' },
  ],
  defaultSize: () => ({ w: 160, h: 32 }),
  runtime: {
    create(inst) {
      const p = inst.def.props;
      inst.w = inst.w || 160;
      inst.h = inst.h || 32;
      inst.value = clamp(Number(p.value) || 0, Number(p.min), Number(p.max));
      inst.color = p.color;
    },
    bounds: (inst) => ({ left: 0, top: 0, w: inst.w, h: inst.h }),
    render(ctx, inst, rt) {
      drawCounter(ctx, inst.def.props, inst.value, inst.color, Math.round(inst.x), Math.round(inst.y), inst.w, inst.h, rt.images);
    },
  },
});

export function setCounter(inst, v) {
  const p = inst.def.props;
  const lo = Number(p.min);
  const hi = Number(p.max);
  inst.value = clamp(Number(v) || 0, Number.isFinite(lo) ? lo : -Infinity, Number.isFinite(hi) ? hi : Infinity);
}

export function counterText(p, value) {
  let s = String(Math.round(value * 1000) / 1000);
  const digits = Number(p.digits) || 0;
  if (digits > 0 && value >= 0) s = s.padStart(digits, '0');
  return (p.prefix || '') + s;
}

export function drawCounter(ctx, p, value, color, x, y, w, h, images) {
  if (p.display === 'hidden') return;
  if (p.display === 'bar') {
    const lo = Number(p.min) || 0;
    const hi = Number(p.max) || 1;
    const t = hi > lo ? clamp((value - lo) / (hi - lo), 0, 1) : 0;
    ctx.save();
    ctx.fillStyle = p.barBack || '#222';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = p.barColor || '#e05';
    ctx.fillRect(x, y, Math.round(w * t), h);
    ctx.restore();
    return;
  }
  if (p.display === 'icons') {
    const img = p.icon && images && images.get(p.icon);
    const n = clamp(Math.floor(value), 0, 64);
    const iw = img ? img.width : 16;
    const gap = Number(p.iconGap) || 0;
    for (let i = 0; i < n; i++) {
      if (img) ctx.drawImage(img, x + i * (iw + gap), y);
      else drawPlaceholder(ctx, x + i * (iw + gap), y, 16, 16, '');
    }
    return;
  }
  drawText(ctx, p, counterText(p, value), color || p.color, x, y, w);
}
