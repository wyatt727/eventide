// Frame editor: the canvas where objects are placed, selected, moved and resized.
// Coordinates: screen = frame * zoom + offset (ox, oy) in CSS pixels of the canvas.
import '../styles/frame-editor.css';
import { app } from '../app.js';
import { h, clear, rafThrottle, isTypingTarget } from '../dom.js';
import { icon } from '../icons.js';
import { prefs, setPref, shortcutFor, displayCombo } from '../prefs.js';
import { showMenu } from '../ui/menu.js';
import { ALIGN_MODES, alignOffsets } from '../frame-align.js';
import { resizeBox, unscaledBase, activeFromBox, sizableFromBox, setInstanceScale } from '../frame-resize.js';
import { chooseDialog, isDialogOpen } from '../ui/dialogs.js';
import { makeEditorInstance, instanceBounds, drawInstance } from '../scene.js';
import { registry, util, objectEventCount } from '../../runtime/index.js';
import '../dialogs/grid-copies.js';

const { uid, clamp, deepClone } = util;

const ZOOM_STEPS = [0.1, 0.125, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16];
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 16;
const HANDLE = 8;
const TOUCH_UI = () => document.documentElement.classList.contains('touch');
const MIN_PINCH_DIST = 10;
const pct = (v) => `${Math.round(Number(v) * 1000) / 10}%`;
const HANDLE_CURSORS = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];

// ---------------------------------------------------------------- shared editor-only layer visibility
// The eye in the Layers panel hides a layer in the editor only; the game's "visible at start" is a layer property.
const hiddenByFrame = new Map(); // frame id -> Set of layer ids

export function isLayerHiddenInEditor(frameId, layerId) {
  const s = hiddenByFrame.get(frameId);
  return !!(s && s.has(layerId));
}

export function setLayerHiddenInEditor(frameId, layerId, hidden) {
  let s = hiddenByFrame.get(frameId);
  if (!s) {
    s = new Set();
    hiddenByFrame.set(frameId, s);
  }
  if (hidden) s.add(layerId);
  else s.delete(layerId);
  app.emit('layersView', { frameId });
}

// Zoom/scroll remembered per frame while the editor is open.
const viewStates = new Map(); // frame id -> { zoom, ox, oy }
let editor = null; // the mounted editor (or null)

// ---------------------------------------------------------------- helpers
function frameById(p, id) {
  return p.frames.find((f) => f.id === id);
}

function defOf(fi) {
  return app.project.objects[fi.objectId];
}

function typeOf(def) {
  return def ? registry.objectTypes.get(def.type) : null;
}

function boundsOf(fi) {
  const def = defOf(fi);
  if (!def) return { x1: fi.x - 16, y1: fi.y - 16, x2: fi.x + 16, y2: fi.y + 16 };
  return instanceBounds(makeEditorInstance(def, fi));
}

function currentLayer(f = app.frame) {
  if (!f) return 0;
  return clamp(Number(app.selection.layer) || 0, 0, f.layers.length - 1);
}

function selectedIds() {
  return app.selection.kind === 'instances' ? app.selection.instances : [];
}

function snapValue(v, on = prefs.snap) {
  const g = Math.max(1, Number(prefs.gridSize) || 16);
  return on ? Math.round(v / g) * g : Math.round(v);
}

/** A new instance whose bounding box is centered on pt (snapped to the grid when snapping is on). */
function newInstanceAt(def, pt, layer, snap = prefs.snap) {
  const type = typeOf(def);
  const fi = { id: uid('ins'), objectId: def.id, x: 0, y: 0, layer };
  if (type && type.sizable) {
    const s = type.defaultSize ? type.defaultSize(def, app.project) : { w: 64, h: 64 };
    fi.w = Math.max(1, Math.round(s.w || 64));
    fi.h = Math.max(1, Math.round(s.h || 64));
  }
  const b = instanceBounds(makeEditorInstance(def, fi));
  const left = snapValue(pt.x - (b.x2 - b.x1) / 2, snap);
  const top = snapValue(pt.y - (b.y2 - b.y1) / 2, snap);
  fi.x = Math.round(left - b.x1);
  fi.y = Math.round(top - b.y1);
  return fi;
}

/** Place an object in the current frame. Returns the new instance id. */
export function placeObject(defId, at = null) {
  const p = app.project;
  const def = p && p.objects[defId];
  if (!def) {
    app.status('That object no longer exists', 'error');
    return null;
  }
  if (app.view !== 'frame') app.setView('frame');
  const f = app.frame;
  const pt = at || (editor ? editor.visibleCenter() : {
    x: Math.min(f.width, p.settings.width) / 2,
    y: Math.min(f.height, p.settings.height) / 2,
  });
  const layer = currentLayer(f);
  const fi = newInstanceAt(def, pt, layer);
  app.commit(`Place ${def.name}`, (proj) => {
    frameById(proj, f.id).instances.push(fi);
  });
  app.select({ kind: 'instances', instances: [fi.id], layer });
  app.status(`Placed ${def.name}`);
  app.emit('placed', { id: fi.id, objectId: def.id });
  if (editor) editor.focus();
  return fi.id;
}

app.provide('placeObject', placeObject);

// ---------------------------------------------------------------- the view
function mountFrameEditor(container) {
  container.classList.add('fe');
  let alive = true;
  const offs = [];

  // view state
  let zoom = 1;
  let ox = 40;
  let oy = 40;
  let viewReady = false;
  let cssW = 0;
  let cssH = 0;
  let dpr = window.devicePixelRatio || 1;
  let solo = false;
  let handTool = false;
  let spaceDown = false;
  let overStage = false;
  let lastMouse = { x: 0, y: 0, inside: false }; // frame coords
  let hoverId = null;
  let drag = null; // { kind, move(e), up(e), cancel() }
  let marquee = null; // { x1, y1, x2, y2 } frame coords
  let previewBoxes = null; // dashed outlines from the Duplicate / Clone grid dialog: [{ x1, y1, x2, y2 }] frame coords
  let pasteCount = 0;
  let firstDraw = true;

  // ------------------------------------------------ toolbar
  const zoomLabel = h('button', { class: 'btn small fe-zoom', title: 'Zoom presets', onclick: () => zoomMenu() }, '100%');
  const gridBtn = h('button', { class: 'icon-btn', onclick: () => app.run('toggleGrid') }, icon('grid'));
  const snapBtn = h('button', { class: 'icon-btn', onclick: () => app.run('toggleSnap') }, icon('magnet'));
  const gridSize = h('input', {
    class: 'input num fe-grid-size', type: 'number', min: 2, max: 512, step: 1, title: 'Grid size in pixels', 'aria-label': 'Grid size',
    onchange: (e) => {
      const v = clamp(Math.round(Number(e.target.value) || 16), 2, 512);
      e.target.value = v;
      setPref('gridSize', v);
    },
  });
  const layerSelect = h('select', {
    class: 'input fe-layer', title: 'New objects are placed on this layer', 'aria-label': 'Current layer',
    onchange: (e) => app.select({ layer: Number(e.target.value) }),
  });
  const soloBtn = h('button', {
    class: 'icon-btn', title: 'Show only the current layer',
    onclick: () => {
      solo = !solo;
      soloBtn.classList.toggle('on', solo);
      redraw();
    },
  }, icon('eye'));
  const handBtn = h('button', {
    class: 'icon-btn', title: 'Hand: drag to scroll the view (or hold Space, or drag with the middle button)',
    onclick: () => {
      handTool = !handTool;
      handBtn.classList.toggle('on', handTool);
      updateCursor();
    },
  }, icon('hand'));
  // Keep proportions while resizing (Shift switches it for one drag).
  const aspectBtn = h('button', {
    class: 'icon-btn fe-aspect', 'aria-label': 'Keep proportions when resizing',
    onclick: () => setPref('keepAspect', !prefs.keepAspect),
  }, icon('lock'));
  const placeBtn = h('button', { class: 'btn small', title: 'Place an object from this project in the frame', onclick: () => placeChooser() }, icon('plus', 14), 'Place object');
  const infoLabel = h('span', { class: 'fe-info muted' });
  const coordsLabel = h('span', { class: 'fe-coords mono muted', title: 'Mouse position in the frame' });

  const toolbar = h('div', { class: 'view-toolbar fe-toolbar' },
    h('button', { class: 'icon-btn', title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => stepZoom(-1) }, icon('zoomOut')),
    zoomLabel,
    h('button', { class: 'icon-btn', title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => stepZoom(1) }, icon('zoomIn')),
    h('button', { class: 'icon-btn', title: 'Zoom to fit the frame', 'aria-label': 'Zoom to fit', onclick: () => fit() }, icon('target')),
    handBtn,
    h('span', { class: 'sep' }),
    gridBtn, snapBtn, h('span', { class: 'label' }, 'Grid'), gridSize,
    h('span', { class: 'sep' }),
    aspectBtn,
    h('span', { class: 'sep' }),
    h('span', { class: 'label' }, 'Layer'), layerSelect, soloBtn,
    h('span', { class: 'sep' }),
    placeBtn,
    h('span', { class: 'spacer' }),
    infoLabel,
    coordsLabel);

  // ------------------------------------------------ stage
  const canvas = h('canvas', { class: 'fe-canvas', tabIndex: 0, 'aria-label': 'Frame editor canvas' });
  const ctx = canvas.getContext('2d');
  const emptyHint = h('div', { class: 'fe-hint' }, 'Drag an object here from the Objects panel, or use "Place object".');
  const dropHint = h('div', { class: 'fe-drop-hint' }, 'Drop to place');
  const stage = h('div', { class: 'fe-stage' }, canvas, emptyHint, dropHint);
  container.appendChild(toolbar);
  container.appendChild(stage);

  // ------------------------------------------------ view math
  const toFrame = (sx, sy) => ({ x: (sx - ox) / zoom, y: (sy - oy) / zoom });
  const toScreen = (fx, fy) => ({ x: fx * zoom + ox, y: fy * zoom + oy });
  const eventPoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };

  function saveView() {
    const f = app.frame;
    if (f) viewStates.set(f.id, { zoom, ox, oy });
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }

  function setZoomAt(z, sx = cssW / 2, sy = cssH / 2) {
    const nz = clamp(z, MIN_ZOOM, MAX_ZOOM);
    const p = toFrame(sx, sy);
    zoom = nz;
    ox = sx - p.x * zoom;
    oy = sy - p.y * zoom;
    saveView();
    redraw();
  }

  function stepZoom(dir, sx, sy) {
    let z;
    if (dir > 0) z = ZOOM_STEPS.find((s) => s > zoom + 1e-6) || MAX_ZOOM;
    else z = [...ZOOM_STEPS].reverse().find((s) => s < zoom - 1e-6) || MIN_ZOOM;
    setZoomAt(z, sx ?? cssW / 2, sy ?? cssH / 2);
  }

  function fit() {
    const f = app.frame;
    if (!f || !cssW || !cssH) return;
    let z = Math.min((cssW - 48) / f.width, (cssH - 48) / f.height);
    if (app.project.settings.pixelArt && z >= 1) z = Math.floor(z);
    zoom = clamp(z, MIN_ZOOM, MAX_ZOOM);
    ox = Math.round((cssW - f.width * zoom) / 2);
    oy = Math.round((cssH - f.height * zoom) / 2);
    saveView();
    redraw();
  }

  function loadView() {
    const f = app.frame;
    const s = f && viewStates.get(f.id);
    if (s) {
      ({ zoom, ox, oy } = s);
      viewReady = true;
      saveView();
    } else if (cssW && cssH) {
      viewReady = true;
      fit();
    } else viewReady = false;
  }

  function zoomMenu() {
    const presets = [0.25, 0.5, 1, 2, 3, 4, 6, 8];
    showMenu([
      ...presets.map((z) => ({ label: `${z * 100}%`, checked: Math.abs(zoom - z) < 1e-6, run: () => setZoomAt(z) })),
      '-',
      { label: 'Zoom to fit', run: fit },
    ], { anchor: zoomLabel });
  }

  // ------------------------------------------------ layers and hit testing
  function layerSelectable(f, li) {
    const layer = f.layers[li];
    if (!layer || layer.locked) return false;
    if (isLayerHiddenInEditor(f.id, layer.id)) return false;
    if (solo && li !== currentLayer(f)) return false;
    return true;
  }

  function layerDrawn(f, li) {
    const layer = f.layers[li];
    if (isLayerHiddenInEditor(f.id, layer.id)) return false;
    if (solo && li !== currentLayer(f)) return false;
    return true;
  }

  function instancesByLayer(f) {
    const by = f.layers.map(() => []);
    for (const fi of f.instances) {
      if (!defOf(fi)) continue;
      by[clamp(fi.layer || 0, 0, f.layers.length - 1)].push(fi);
    }
    return by;
  }

  /** Instances under a frame point, topmost first. */
  function instancesAt(pt, { selectableOnly = true } = {}) {
    const f = app.frame;
    if (!f) return [];
    const by = instancesByLayer(f);
    const out = [];
    for (let li = by.length - 1; li >= 0; li--) {
      if (selectableOnly ? !layerSelectable(f, li) : !layerDrawn(f, li)) continue;
      const list = by[li];
      for (let i = list.length - 1; i >= 0; i--) {
        const b = boundsOf(list[i]);
        if (pt.x >= b.x1 && pt.x < b.x2 && pt.y >= b.y1 && pt.y < b.y2) out.push(list[i]);
      }
    }
    return out;
  }

  const hitTest = (pt) => instancesAt(pt)[0] || null;

  /** Sizable types change their width and height; Actives stretch their picture (scaleX, scaleY). */
  const canResize = (def, t) => !!def && ((t && t.sizable) || def.type === 'active');

  /** The single selected resizable instance (the one that gets resize handles), or null. */
  function resizable() {
    const ids = selectedIds();
    if (ids.length !== 1) return null;
    const f = app.frame;
    const fi = f && f.instances.find((i) => i.id === ids[0]);
    if (!fi) return null;
    const def = defOf(fi);
    if (!canResize(def, typeOf(def)) || !layerSelectable(f, clamp(fi.layer || 0, 0, f.layers.length - 1))) return null;
    return fi;
  }

  /** Screen box and handles (nw, n, ne, e, se, s, sw, w by index). A small box only gets its four corners. */
  function handleList(fi) {
    const b = boundsOf(fi);
    const a = toScreen(b.x1, b.y1);
    const c = toScreen(b.x2, b.y2);
    const mx = (a.x + c.x) / 2;
    const my = (a.y + c.y) / 2;
    const all = [[a.x, a.y], [mx, a.y], [c.x, a.y], [c.x, my], [c.x, c.y], [mx, c.y], [a.x, c.y], [a.x, my]];
    const small = Math.min(c.x - a.x, c.y - a.y) < (TOUCH_UI() ? 40 : 24);
    const handles = all.map(([x, y], index) => ({ x, y, index })).filter((hd) => !small || hd.index % 2 === 0);
    return { box: { x1: a.x, y1: a.y, x2: c.x, y2: c.y }, handles };
  }

  function handleAt(sx, sy, finger = false) {
    const fi = resizable();
    if (!fi) return null;
    const { box, handles } = handleList(fi);
    // A fingertip covers far more than a mouse pointer: grab handles from further away, nearest first.
    const reach = finger ? 18 : HANDLE / 2 + 2;
    // Pressing well inside the object moves it, so a small object is not all handles: inside the box only a band
    // along its border (a quarter of its size at most) grabs a handle. Outside the box the full reach applies.
    if (sx > box.x1 && sx < box.x2 && sy > box.y1 && sy < box.y2) {
      const depth = Math.min(sx - box.x1, box.x2 - sx, sy - box.y1, box.y2 - sy);
      const band = Math.min(reach, Math.max(3, Math.min(box.x2 - box.x1, box.y2 - box.y1) / 4));
      if (depth > band) return null;
    }
    let best = null;
    for (const hd of handles) {
      const dx = Math.abs(sx - hd.x);
      const dy = Math.abs(sy - hd.y);
      if (dx <= reach && dy <= reach && (!best || dx + dy < best.d)) best = { fi, index: hd.index, d: dx + dy };
    }
    return best ? { fi: best.fi, index: best.index } : null;
  }

  // ------------------------------------------------ drawing
  const redraw = rafThrottle(draw);

  function draw() {
    if (!alive) return;
    const f = app.frame;
    if (!f || !cssW || !cssH) return;
    const cs = getComputedStyle(container);
    const v = (name, d) => cs.getPropertyValue(name).trim() || d;
    const lineCol = v('--line', '#343c4b');
    const accent = v('--accent', '#e7a23c');
    const sel = v('--sel', '#5aa9ff');

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = v('--canvas-bg', '#0f1116');
    ctx.fillRect(0, 0, cssW, cssH);

    // the frame and its objects
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * ox, dpr * oy);
    ctx.imageSmoothingEnabled = !app.project.settings.pixelArt;
    ctx.fillStyle = f.background || '#000';
    ctx.fillRect(0, 0, f.width, f.height);
    const by = instancesByLayer(f);
    f.layers.forEach((layer, li) => {
      if (!layerDrawn(f, li)) return;
      ctx.save();
      if (layer.visible === false) ctx.globalAlpha = 0.4; // hidden when the game starts
      for (const fi of by[li]) drawInstance(ctx, makeEditorInstance(defOf(fi), fi));
      ctx.restore();
    });

    // dim everything outside the frame
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fx = ox;
    const fy = oy;
    const fw = f.width * zoom;
    const fh = f.height * zoom;
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    const dim = (x, y, w, hh) => {
      const x1 = clamp(x, 0, cssW);
      const y1 = clamp(y, 0, cssH);
      const x2 = clamp(x + w, 0, cssW);
      const y2 = clamp(y + hh, 0, cssH);
      if (x2 > x1 && y2 > y1) ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    };
    dim(0, 0, cssW, fy);
    dim(0, fy + fh, cssW, cssH - fy - fh);
    dim(0, fy, fx, fh);
    dim(fx + fw, fy, cssW - fx - fw, fh);

    // grid
    const g = Math.max(1, Number(prefs.gridSize) || 16);
    if (prefs.showGrid && g * zoom >= 4) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(fx, fy, fw, fh);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const k0 = Math.max(1, Math.ceil(-ox / (g * zoom)));
      const k1 = Math.min(Math.floor(f.width / g), Math.floor((cssW - ox) / (g * zoom)));
      for (let k = k0; k <= k1; k++) {
        const x = Math.round(ox + k * g * zoom) + 0.5;
        ctx.moveTo(x, Math.max(0, fy));
        ctx.lineTo(x, Math.min(cssH, fy + fh));
      }
      const j0 = Math.max(1, Math.ceil(-oy / (g * zoom)));
      const j1 = Math.min(Math.floor(f.height / g), Math.floor((cssH - oy) / (g * zoom)));
      for (let j = j0; j <= j1; j++) {
        const y = Math.round(oy + j * g * zoom) + 0.5;
        ctx.moveTo(Math.max(0, fx), y);
        ctx.lineTo(Math.min(cssW, fx + fw), y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // frame border
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(fx) - 0.5, Math.round(fy) - 0.5, Math.round(fw) + 1, Math.round(fh) + 1);

    // the game window (what the player sees at the start)
    const s = app.project.settings;
    if (s.width !== f.width || s.height !== f.height) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.8;
      ctx.strokeRect(Math.round(fx) + 0.5, Math.round(fy) + 0.5, Math.round(s.width * zoom) - 1, Math.round(s.height * zoom) - 1);
      ctx.setLineDash([]);
      ctx.fillStyle = accent;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`Window ${s.width}x${s.height}`, Math.round(fx) + 4, Math.round(fy) - 3);
      ctx.restore();
    }

    // copies of the object selected in the Objects panel
    if (app.selection.kind === 'object' && app.selection.objectId) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = sel;
      for (const fi of f.instances) {
        if (fi.objectId !== app.selection.objectId) continue;
        const b = boundsOf(fi);
        const a = toScreen(b.x1, b.y1);
        const c = toScreen(b.x2, b.y2);
        ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(c.x - a.x) - 1, Math.round(c.y - a.y) - 1);
      }
      ctx.restore();
    }

    // hover
    const selIds = new Set(selectedIds());
    if (hoverId && !selIds.has(hoverId) && !drag) {
      const fi = f.instances.find((i) => i.id === hoverId);
      if (fi) {
        const b = boundsOf(fi);
        const a = toScreen(b.x1, b.y1);
        const c = toScreen(b.x2, b.y2);
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(c.x - a.x) - 1, Math.round(c.y - a.y) - 1);
      }
    }

    // selection
    if (selIds.size) {
      ctx.strokeStyle = sel;
      ctx.lineWidth = 1;
      for (const fi of f.instances) {
        if (!selIds.has(fi.id)) continue;
        const b = boundsOf(fi);
        const a = toScreen(b.x1, b.y1);
        const c = toScreen(b.x2, b.y2);
        ctx.strokeRect(Math.round(a.x) - 0.5, Math.round(a.y) - 0.5, Math.round(c.x - a.x) + 1, Math.round(c.y - a.y) + 1);
        // hotspot cross for objects positioned by their hot spot (not their corner)
        if (Math.abs(b.x1 - fi.x) > 0.01 || Math.abs(b.y1 - fi.y) > 0.01) {
          const hp = toScreen(fi.x, fi.y);
          ctx.beginPath();
          ctx.moveTo(Math.round(hp.x) - 4, Math.round(hp.y) + 0.5);
          ctx.lineTo(Math.round(hp.x) + 5, Math.round(hp.y) + 0.5);
          ctx.moveTo(Math.round(hp.x) + 0.5, Math.round(hp.y) - 4);
          ctx.lineTo(Math.round(hp.x) + 0.5, Math.round(hp.y) + 5);
          ctx.stroke();
        }
      }
      const rfi = resizable();
      if (rfi) {
        ctx.fillStyle = '#ffffff';
        const hsz = TOUCH_UI() ? 12 : HANDLE;
        // round handles while proportions are kept, square ones for freeform
        const round = !!prefs.keepAspect;
        for (const { x, y } of handleList(rfi).handles) {
          if (round) {
            ctx.beginPath();
            ctx.arc(Math.round(x), Math.round(y), hsz / 2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            continue;
          }
          ctx.fillRect(Math.round(x - hsz / 2), Math.round(y - hsz / 2), hsz, hsz);
          ctx.strokeRect(Math.round(x - hsz / 2) + 0.5, Math.round(y - hsz / 2) + 0.5, hsz - 1, hsz - 1);
        }
      }
    }

    // marquee
    if (marquee) {
      const a = toScreen(Math.min(marquee.x1, marquee.x2), Math.min(marquee.y1, marquee.y2));
      const c = toScreen(Math.max(marquee.x1, marquee.x2), Math.max(marquee.y1, marquee.y2));
      ctx.fillStyle = 'rgba(90,169,255,0.12)';
      ctx.fillRect(a.x, a.y, c.x - a.x, c.y - a.y);
      ctx.strokeStyle = sel;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(c.x - a.x), Math.round(c.y - a.y));
      ctx.setLineDash([]);
    }

    // where a Duplicate / Clone grid would put things (shown while its dialog is open)
    if (previewBoxes && previewBoxes.length) {
      ctx.save();
      ctx.strokeStyle = '#ffd166';
      ctx.fillStyle = 'rgba(255,209,102,0.14)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      for (const b of previewBoxes) {
        const a = toScreen(b.x1, b.y1);
        const c = toScreen(b.x2, b.y2);
        ctx.fillRect(a.x, a.y, c.x - a.x, c.y - a.y);
        ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(c.x - a.x), Math.round(c.y - a.y));
      }
      ctx.restore();
    }

    emptyHint.classList.toggle('show', f.instances.length === 0);
    if (firstDraw) {
      firstDraw = false;
      container.dataset.ready = '1';
    }
  }

  // ------------------------------------------------ toolbar state
  function updateToolbar() {
    const f = app.frame;
    gridBtn.classList.toggle('on', !!prefs.showGrid);
    snapBtn.classList.toggle('on', !!prefs.snap);
    gridBtn.title = `Show grid${shortcutFor('toggleGrid') ? ` (${displayCombo(shortcutFor('toggleGrid'))})` : ''}`;
    snapBtn.title = `Snap to grid${shortcutFor('toggleSnap') ? ` (${displayCombo(shortcutFor('toggleSnap'))})` : ''} - hold Alt while dragging to place freely`;
    aspectBtn.classList.toggle('on', !!prefs.keepAspect);
    aspectBtn.setAttribute('aria-pressed', prefs.keepAspect ? 'true' : 'false');
    aspectBtn.replaceChildren(icon(prefs.keepAspect ? 'lock' : 'unlock'));
    aspectBtn.title = prefs.keepAspect
      ? 'Resizing keeps the proportions (click for freeform). Shift switches it while you drag.'
      : 'Resizing is freeform (click to keep the proportions). Shift switches it while you drag.';
    if (document.activeElement !== gridSize) gridSize.value = prefs.gridSize;
    clear(layerSelect);
    if (f) {
      for (let li = f.layers.length - 1; li >= 0; li--) {
        const l = f.layers[li];
        layerSelect.appendChild(h('option', { value: String(li) }, `${li}: ${l.name}${l.locked ? ' (locked)' : ''}`));
      }
      layerSelect.value = String(currentLayer(f));
    }
    updateInfo();
  }

  function updateInfo() {
    const f = app.frame;
    const ids = selectedIds();
    if (!f || !ids.length) {
      infoLabel.textContent = f ? `${f.width}x${f.height}` : '';
      return;
    }
    if (ids.length === 1) {
      const fi = f.instances.find((i) => i.id === ids[0]);
      const def = fi && defOf(fi);
      const stretch = fi && (fi.scaleX !== undefined || fi.scaleY !== undefined) ? `  ${pct(fi.scaleX ?? 1)} x ${pct(fi.scaleY ?? 1)}` : '';
      infoLabel.textContent = fi && def ? `${def.name}  ${Math.round(fi.x)}, ${Math.round(fi.y)}${fi.w ? `  ${fi.w}x${fi.h}` : ''}${stretch}` : '';
    } else infoLabel.textContent = `${ids.length} selected`;
  }

  function updateCursor(sx, sy) {
    if (drag) {
      canvas.style.cursor = drag.cursor || '';
      return;
    }
    if (spaceDown || handTool) {
      canvas.style.cursor = 'grab';
      return;
    }
    if (sx === undefined) {
      canvas.style.cursor = '';
      return;
    }
    const hd = handleAt(sx, sy);
    if (hd) {
      canvas.style.cursor = HANDLE_CURSORS[hd.index];
      return;
    }
    const hit = hitTest(toFrame(sx, sy));
    canvas.style.cursor = hit && selectedIds().includes(hit.id) ? 'move' : hit ? 'pointer' : '';
  }

  // ------------------------------------------------ selection and edits
  function select(ids, layer) {
    if (!ids.length) app.select({ kind: 'frame', instances: [] });
    else app.select({ kind: 'instances', instances: ids, ...(layer !== undefined ? { layer } : {}) });
  }

  function selectedInstances() {
    const f = app.frame;
    const ids = new Set(selectedIds());
    return f ? f.instances.filter((i) => ids.has(i.id)) : [];
  }

  function mutateFrame(label, fn, opts) {
    const fid = app.frame.id;
    return app.commit(label, (p) => fn(frameById(p, fid), p), opts);
  }

  function deleteSelected(label = 'Delete') {
    const ids = new Set(selectedIds());
    if (!ids.size) return;
    mutateFrame(`${label} ${ids.size} object${ids.size === 1 ? '' : 's'}`, (f) => {
      f.instances = f.instances.filter((i) => !ids.has(i.id));
    });
    select([]);
  }

  function copySelected() {
    const list = selectedInstances();
    if (!list.length) return false;
    app.clipboard = { kind: 'instances', data: deepClone(list) };
    pasteCount = 0;
    app.status(`Copied ${list.length} object${list.length === 1 ? '' : 's'}`);
    return true;
  }

  function insertCopies(list, dx, dy, label) {
    const f = app.frame;
    const copies = list
      .filter((fi) => app.project.objects[fi.objectId])
      .map((fi) => ({ ...deepClone(fi), id: uid('ins'), x: Math.round(fi.x + dx), y: Math.round(fi.y + dy), layer: clamp(fi.layer || 0, 0, f.layers.length - 1) }));
    if (!copies.length) {
      app.status('The copied objects are not in this project', 'warn');
      return;
    }
    mutateFrame(label, (fr) => {
      fr.instances.push(...copies);
    });
    select(copies.map((c) => c.id));
  }

  function paste() {
    const clip = app.clipboard;
    if (!clip || clip.kind !== 'instances' || !clip.data.length) return false;
    let dx;
    let dy;
    if (lastMouse.inside) {
      let x1 = Infinity;
      let y1 = Infinity;
      for (const fi of clip.data) {
        if (!app.project.objects[fi.objectId]) continue;
        const b = boundsOf(fi);
        x1 = Math.min(x1, b.x1);
        y1 = Math.min(y1, b.y1);
      }
      if (!Number.isFinite(x1)) x1 = 0;
      if (!Number.isFinite(y1)) y1 = 0;
      dx = snapValue(lastMouse.x) - x1;
      dy = snapValue(lastMouse.y) - y1;
    } else {
      pasteCount++;
      dx = 16 * pasteCount;
      dy = 16 * pasteCount;
    }
    insertCopies(clip.data, dx, dy, 'Paste');
    return true;
  }

  /** Ctrl+D: one quick copy, a little down and right. */
  function duplicate() {
    const list = selectedInstances();
    if (!list.length) return false;
    insertCopies(list, 16, 16, 'Duplicate');
    return true;
  }

  /** Duplicate...: ask how many across and down, then place them all as one undo step. */
  function duplicateGrid() {
    const ids = selectedIds();
    if (!ids.length) return false;
    app.call('duplicateGrid', [...ids]);
    return true;
  }

  function selectAll() {
    const f = app.frame;
    const ids = f.instances.filter((fi) => defOf(fi) && layerSelectable(f, clamp(fi.layer || 0, 0, f.layers.length - 1))).map((fi) => fi.id);
    select(ids);
    app.status(`Selected ${ids.length} object${ids.length === 1 ? '' : 's'}`);
  }

  function reorder(toFront) {
    const ids = new Set(selectedIds());
    if (!ids.size) return;
    mutateFrame(toFront ? 'Bring to front' : 'Send to back', (f) => {
      const picked = f.instances.filter((i) => ids.has(i.id));
      const rest = f.instances.filter((i) => !ids.has(i.id));
      f.instances = toFront ? [...rest, ...picked] : [...picked, ...rest];
    });
  }

  function moveToLayer(li) {
    const ids = new Set(selectedIds());
    if (!ids.size) return;
    mutateFrame('Move to layer', (f) => {
      for (const i of f.instances) if (ids.has(i.id)) i.layer = li;
    });
    app.select({ layer: li });
  }

  /** Align or space out the selected objects (see frame-align.js). Returns false when there is nothing to do. */
  function alignSelected(mode) {
    const list = selectedInstances();
    const spec = ALIGN_MODES.find((m) => m.id === mode);
    if (!spec) return false;
    const offsets = alignOffsets(list.map(boundsOf), mode, { width: app.frame.width, height: app.frame.height });
    if (!offsets) {
      app.status(list.length ? `Select at least ${spec.min || 1} objects to ${spec.label.toLowerCase()}` : 'Select some objects first', 'warn');
      return false;
    }
    const moves = new Map(list.map((fi, k) => [fi.id, offsets[k]]));
    mutateFrame(`Align: ${spec.label.toLowerCase()}`, (f) => {
      for (const fi of f.instances) {
        const m = moves.get(fi.id);
        if (m) {
          fi.x += m.dx;
          fi.y += m.dy;
        }
      }
    });
    app.status(list.length === 1 ? `Lined up with the frame: ${spec.label.toLowerCase()}` : `Aligned ${list.length} objects: ${spec.label.toLowerCase()}`);
    return true;
  }
  app.provide('alignSelection', alignSelected);

  const alignMenu = () => {
    const n = selectedIds().length;
    return [
      { header: n === 1 ? 'Line up with the frame' : `Line up ${n} objects` },
      ...ALIGN_MODES.map((m, k) => [k === 6 ? '-' : null, { label: m.label, disabled: n < (m.min || 1), run: () => alignSelected(m.id) }]).flat().filter(Boolean),
    ];
  };

  function nudge(dx, dy) {
    const ids = selectedIds();
    if (!ids.length) return;
    const set = new Set(ids);
    mutateFrame('Nudge', (f) => {
      for (const i of f.instances) {
        if (!set.has(i.id)) continue;
        i.x = Math.round(i.x + dx);
        i.y = Math.round(i.y + dy);
      }
    }, { merge: `nudge:${ids.join(',')}` });
  }

  async function placeChooser() {
    const defs = Object.values(app.project.objects);
    if (!defs.length) {
      app.status('This project has no objects yet: use Insert > New object, or the + in the Objects panel', 'warn');
      return;
    }
    const items = defs
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => {
        const t = typeOf(d);
        return { id: d.id, label: d.name, hint: t ? t.name : d.type, icon: t && t.glyph ? t.glyph : 'puzzle' };
      });
    const id = await chooseDialog('Place an object', items, { placeholder: 'Type an object name' });
    if (id) placeObject(id);
  }

  // ------------------------------------------------ pointer interactions
  function startDrag(e, d) {
    drag = d;
    canvas.setPointerCapture(e.pointerId);
    updateCursor();
  }

  function endDrag() {
    drag = null;
    marquee = null;
    updateCursor();
    redraw();
  }

  function beginPan(e) {
    const sx0 = e.clientX;
    const sy0 = e.clientY;
    const ox0 = ox;
    const oy0 = oy;
    startDrag(e, {
      cursor: 'grabbing',
      move(ev) {
        ox = ox0 + (ev.clientX - sx0);
        oy = oy0 + (ev.clientY - sy0);
        saveView();
        redraw();
      },
      up() {},
      cancel() {
        ox = ox0;
        oy = oy0;
        saveView();
      },
    });
  }

  function beginMove(e, primary) {
    const f = app.frame;
    const ids = new Set(selectedIds());
    const origs = new Map();
    for (const fi of f.instances) {
      if (!ids.has(fi.id)) continue;
      if (!layerSelectable(f, clamp(fi.layer || 0, 0, f.layers.length - 1))) continue;
      origs.set(fi.id, { x: fi.x, y: fi.y });
    }
    if (!origs.size) return;
    const pb = boundsOf(primary);
    const sx0 = e.clientX;
    const sy0 = e.clientY;
    let moved = false;
    let ddx = 0;
    let ddy = 0;
    const apply = (dx, dy) => {
      for (const fi of app.frame.instances) {
        const o = origs.get(fi.id);
        if (o) {
          fi.x = o.x + dx;
          fi.y = o.y + dy;
        }
      }
    };
    startDrag(e, {
      cursor: 'move',
      move(ev) {
        const rx = (ev.clientX - sx0) / zoom;
        const ry = (ev.clientY - sy0) / zoom;
        // A finger jitters a few pixels on a tap, so it has to travel further before the objects move.
        if (!moved && Math.hypot(ev.clientX - sx0, ev.clientY - sy0) < (ev.pointerType === 'touch' ? 8 : 3)) return;
        moved = true;
        const snap = prefs.snap && !ev.altKey;
        ddx = snap ? snapValue(pb.x1 + rx, true) - pb.x1 : Math.round(rx);
        ddy = snap ? snapValue(pb.y1 + ry, true) - pb.y1 : Math.round(ry);
        apply(ddx, ddy);
        coordsLabel.textContent = `${Math.round(primary.x)}, ${Math.round(primary.y)}`;
        redraw();
      },
      up() {
        apply(0, 0);
        if (moved && (ddx || ddy)) {
          const dx = ddx;
          const dy = ddy;
          mutateFrame(`Move ${origs.size} object${origs.size === 1 ? '' : 's'}`, (fr) => {
            for (const fi of fr.instances) {
              const o = origs.get(fi.id);
              if (o) {
                fi.x = o.x + dx;
                fi.y = o.y + dy;
              }
            }
          });
        }
      },
      cancel() {
        apply(0, 0);
      },
    });
  }

  function beginResize(e, { fi, index }) {
    const def = defOf(fi);
    const t = typeOf(def);
    const stretch = !(t && t.sizable); // Actives: stretch the picture instead of changing w/h
    const b0 = boundsOf(fi);
    const box0 = { x1: b0.x1, y1: b0.y1, x2: b0.x2, y2: b0.y2 };
    const off = { x: b0.x1 - fi.x, y: b0.y1 - fi.y }; // sizable types: bounds start at x, y
    const base = stretch ? unscaledBase(b0, fi) : null;
    const KEYS = ['x', 'y', 'w', 'h', 'scaleX', 'scaleY'];
    const orig = Object.fromEntries(KEYS.map((k) => [k, fi[k]]));
    const sx0 = e.clientX;
    const sy0 = e.clientY;
    let result = null;
    const write = (cur, r) => {
      cur.x = r.x;
      cur.y = r.y;
      if (stretch) setInstanceScale(cur, r.scaleX, r.scaleY);
      else {
        cur.w = r.w;
        cur.h = r.h;
      }
    };
    const live = () => app.frame.instances.find((i) => i.id === fi.id);
    const restore = () => {
      const cur = live();
      if (!cur) return;
      for (const k of KEYS) {
        if (orig[k] === undefined) delete cur[k];
        else cur[k] = orig[k];
      }
    };
    const changed = (r) => (stretch
      ? r.x !== orig.x || r.y !== orig.y || r.scaleX !== (orig.scaleX ?? 1) || r.scaleY !== (orig.scaleY ?? 1)
      : r.x !== orig.x || r.y !== orig.y || r.w !== (orig.w ?? b0.x2 - b0.x1) || r.h !== (orig.h ?? b0.y2 - b0.y1));
    startDrag(e, {
      cursor: HANDLE_CURSORS[index],
      move(ev) {
        const dx = (ev.clientX - sx0) / zoom;
        const dy = (ev.clientY - sy0) / zoom;
        const snap = prefs.snap && !ev.altKey;
        // Shift flips the "keep proportions" toggle for this drag.
        const keepAspect = !!prefs.keepAspect !== !!ev.shiftKey;
        const box = resizeBox(box0, index, dx, dy, { keepAspect, snap: (v) => snapValue(v, snap) });
        result = stretch
          ? activeFromBox(box, base, keepAspect ? { ratio: { sx: Number(orig.scaleX) || 1, sy: Number(orig.scaleY) || 1 } } : {})
          : sizableFromBox(box, off);
        const cur = live();
        if (cur) write(cur, result);
        coordsLabel.textContent = stretch
          ? `${Math.round(box.x2 - box.x1)}x${Math.round(box.y2 - box.y1)} (${pct(result.scaleX)})`
          : `${result.w}x${result.h}`;
        redraw();
      },
      up() {
        restore();
        if (result && changed(result)) {
          const r = result;
          mutateFrame(stretch ? `Resize "${def.name}"` : 'Resize', (fr) => {
            const cur = fr.instances.find((i) => i.id === fi.id);
            if (cur) write(cur, r);
          });
        }
      },
      cancel() {
        restore();
      },
    });
  }

  /** Put stretched Actives in the selection back to their picture size (they stay on their hot spot). */
  function resetSize() {
    const ids = new Set(selectedIds());
    const list = app.frame.instances.filter((fi) => ids.has(fi.id) && (fi.scaleX !== undefined || fi.scaleY !== undefined));
    if (!list.length) return false;
    mutateFrame(`Reset size of ${list.length} object${list.length === 1 ? '' : 's'}`, (f) => {
      for (const fi of f.instances) if (ids.has(fi.id)) setInstanceScale(fi, 1, 1);
    });
    return true;
  }

  function beginMarquee(e, p0, additive) {
    const before = additive ? selectedIds().slice() : [];
    let moved = false;
    startDrag(e, {
      cursor: 'crosshair',
      move(ev) {
        const { sx, sy } = eventPoint(ev);
        const p = toFrame(sx, sy);
        if (!moved && Math.hypot(p.x - p0.x, p.y - p0.y) * zoom < 3) return;
        moved = true;
        marquee = { x1: p0.x, y1: p0.y, x2: p.x, y2: p.y };
        redraw();
      },
      up() {
        if (!moved) {
          if (!additive) select([]);
          return;
        }
        const f = app.frame;
        const x1 = Math.min(marquee.x1, marquee.x2);
        const x2 = Math.max(marquee.x1, marquee.x2);
        const y1 = Math.min(marquee.y1, marquee.y2);
        const y2 = Math.max(marquee.y1, marquee.y2);
        const hits = f.instances.filter((fi) => {
          if (!defOf(fi) || !layerSelectable(f, clamp(fi.layer || 0, 0, f.layers.length - 1))) return false;
          const b = boundsOf(fi);
          return b.x2 > x1 && b.x1 < x2 && b.y2 > y1 && b.y1 < y2;
        }).map((fi) => fi.id);
        select([...new Set([...before, ...hits])]);
      },
      cancel() {},
    });
  }

  // ---- touch: two fingers pinch to zoom and drag to pan; one finger selects, moves and resizes like a mouse.
  const fingers = new Map(); // pointerId -> { sx, sy }
  let pinch = null; // { d0, z0, fx, fy } frame point under the starting midpoint
  let fingerPress = null; // { id, sx, sy, moved } the one-finger press that started the current drag
  const fingerMid = () => {
    const [a, b] = [...fingers.values()];
    return { sx: (a.sx + b.sx) / 2, sy: (a.sy + b.sy) / 2, d: Math.max(MIN_PINCH_DIST, Math.hypot(a.sx - b.sx, a.sy - b.sy)) };
  };
  function beginPinch(e) {
    // Whatever the first finger started (move, resize, marquee, a new selection) is undone: two fingers mean "change the view".
    if (drag) finishDrag(null, true);
    if (fingerPress && fingerPress.selection && app.selection !== fingerPress.selection) app.select(fingerPress.selection);
    fingerPress = null;
    const m = fingerMid();
    const p = toFrame(m.sx, m.sy);
    pinch = { d0: m.d, z0: zoom, fx: p.x, fy: p.y };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // synthetic pointers cannot be captured
    }
  }
  function updatePinch() {
    const m = fingerMid();
    zoom = clamp((pinch.z0 * m.d) / pinch.d0, MIN_ZOOM, MAX_ZOOM);
    ox = m.sx - pinch.fx * zoom;
    oy = m.sy - pinch.fy * zoom;
    saveView();
    redraw();
  }
  const fingerUp = (e) => {
    if (e.pointerType !== 'touch' || !fingers.has(e.pointerId)) return false;
    fingers.delete(e.pointerId);
    if (pinch) {
      if (fingers.size < 2) pinch = null;
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      return true; // the pinch (and any finger left over from it) never edits
    }
    return false;
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus();
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, eventPoint(e));
      if (fingers.size === 2) {
        e.preventDefault();
        beginPinch(e);
        return;
      }
      if (fingers.size > 2 || pinch) return;
    }
    if (drag) return;
    const { sx, sy } = eventPoint(e);
    // A finger press remembers the selection it found, so a pinch that starts with this finger can put it back.
    fingerPress = e.pointerType === 'touch' ? { id: e.pointerId, sx, sy, moved: false, selection: app.selection } : null;
    if (e.button === 1 || (e.button === 0 && (spaceDown || handTool))) {
      e.preventDefault();
      beginPan(e);
      return;
    }
    if (e.button !== 0) return;
    const hd = handleAt(sx, sy, e.pointerType === 'touch');
    if (hd) {
      beginResize(e, hd);
      return;
    }
    const p = toFrame(sx, sy);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const under = instancesAt(p);
    const ids = selectedIds();
    // Pressing on an already-selected object drags it even when another object overlaps it.
    const hit = (additive ? under[0] : under.find((fi) => ids.includes(fi.id)) || under[0]) || null;
    if (hit) {
      const layer = clamp(hit.layer || 0, 0, app.frame.layers.length - 1);
      if (additive) {
        if (ids.includes(hit.id)) {
          select(ids.filter((id) => id !== hit.id));
          return;
        }
        select([...ids, hit.id], layer);
      } else if (!ids.includes(hit.id)) select([hit.id], layer);
      beginMove(e, hit);
    } else beginMarquee(e, p, additive);
  });

  canvas.addEventListener('pointermove', (e) => {
    const { sx, sy } = eventPoint(e);
    if (e.pointerType === 'touch' && fingers.has(e.pointerId)) {
      fingers.set(e.pointerId, { sx, sy });
      if (pinch) {
        if (fingers.size >= 2) updatePinch();
        return;
      }
      if (fingerPress && fingerPress.id === e.pointerId && Math.hypot(sx - fingerPress.sx, sy - fingerPress.sy) > 10) fingerPress.moved = true;
    }
    const p = toFrame(sx, sy);
    lastMouse = { x: p.x, y: p.y, inside: true };
    if (drag) {
      drag.move(e);
      return;
    }
    coordsLabel.textContent = `${Math.floor(p.x)}, ${Math.floor(p.y)}`;
    const hit = hitTest(p);
    const id = hit ? hit.id : null;
    if (id !== hoverId) {
      hoverId = id;
      redraw();
    }
    updateCursor(sx, sy);
  });

  const finishDrag = (e, cancelled) => {
    if (!drag) return;
    const d = drag;
    try {
      if (cancelled) d.cancel();
      else d.up(e);
    } finally {
      if (canvas.hasPointerCapture && e && e.pointerId !== undefined && canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      endDrag();
      updateInfo();
    }
  };
  canvas.addEventListener('pointerup', (e) => {
    if (fingerUp(e)) return;
    finishDrag(e, false);
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (fingerUp(e)) return;
    finishDrag(e, true);
  });

  stage.addEventListener('pointerenter', () => {
    overStage = true;
  });
  stage.addEventListener('pointerleave', () => {
    overStage = false;
    lastMouse.inside = false;
    if (hoverId) {
      hoverId = null;
      redraw();
    }
    coordsLabel.textContent = '';
  });

  canvas.addEventListener('dblclick', (e) => {
    const { sx, sy } = eventPoint(e);
    const hit = hitTest(toFrame(sx, sy));
    if (!hit) {
      app.select({ kind: 'frame', instances: [] });
      return;
    }
    const def = defOf(hit);
    const t = typeOf(def);
    if (def.type === 'active' || (t && t.hasAnimations)) app.call('openSpriteEditor', def.id);
    else app.select({ kind: 'object', objectId: def.id });
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const { sx, sy } = eventPoint(e);
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
      setZoomAt(zoom * factor, sx, sy);
      return;
    }
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? cssH : 1;
    let dx = e.deltaX * scale;
    let dy = e.deltaY * scale;
    if (e.shiftKey && !dx) {
      dx = dy;
      dy = 0;
    }
    ox -= dx;
    oy -= dy;
    saveView();
    redraw();
  }, { passive: false });

  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (drag) finishDrag(null, true);
      else if (selectedIds().length) select([]);
      e.preventDefault();
      return;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const a = arrows[e.key];
    if (a && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const step = e.shiftKey ? Math.max(1, Number(prefs.gridSize) || 16) : 1;
      nudge(a[0] * step, a[1] * step);
    }
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (pinch) return;
    if (drag) {
      // A finger held still is a long press (the touch "right-click"): drop the move it began and show the menu.
      if (fingerPress && !fingerPress.moved) finishDrag(null, true);
      else return;
    }
    const { sx, sy } = eventPoint(e);
    const p = toFrame(sx, sy);
    lastMouse = { x: p.x, y: p.y, inside: true };
    const hit = hitTest(p);
    if (hit && !selectedIds().includes(hit.id)) select([hit.id], clamp(hit.layer || 0, 0, app.frame.layers.length - 1));
    const f = app.frame;
    const canPaste = app.clipboard && app.clipboard.kind === 'instances' && app.clipboard.data.length;
    const k = (id) => displayCombo(shortcutFor(id));
    let items;
    if (hit) {
      const def = defOf(hit);
      const t = typeOf(def);
      items = [
        { header: def.name },
        (def.type === 'active' || (t && t.hasAnimations)) && { label: 'Edit animations...', icon: 'film', run: () => app.call('openSpriteEditor', def.id) },
        { label: 'Object properties', icon: 'gear', run: () => app.select({ kind: 'object', objectId: def.id }) },
        '-',
        { label: 'Cut', icon: 'cut', shortcut: k('cut'), run: () => { if (copySelected()) deleteSelected('Cut'); } },
        { label: 'Copy', icon: 'copy', shortcut: k('copy'), run: copySelected },
        { label: 'Paste', icon: 'paste', shortcut: k('paste'), disabled: !canPaste, run: paste },
        { label: 'Duplicate...', icon: 'copy', shortcut: k('duplicateGrid'), run: duplicateGrid },
        { label: 'Clone object...', icon: 'clone', run: () => app.call('cloneObject', def.id, { instanceId: hit.id }) },
        { label: 'Delete', icon: 'trash', shortcut: k('delete'), danger: true, run: () => deleteSelected() },
        '-',
        { label: objectEventCount(def) ? `Edit object events (${objectEventCount(def)})` : 'Edit object events', icon: 'events', run: () => app.call('editObjectEvents', def.id) },
        '-',
        { label: 'Bring to front', icon: 'up', run: () => reorder(true) },
        { label: 'Send to back', icon: 'down', run: () => reorder(false) },
        {
          label: 'Move to layer',
          icon: 'layers',
          submenu: () => f.layers.map((l, li) => ({ label: `${li}: ${l.name}`, checked: (hit.layer || 0) === li, run: () => moveToLayer(li) })).reverse(),
        },
        { label: 'Align', icon: 'target', submenu: alignMenu },
        def.type === 'active' && {
          label: 'Reset size (100%)',
          disabled: !f.instances.some((i) => selectedIds().includes(i.id) && (i.scaleX !== undefined || i.scaleY !== undefined)),
          run: resetSize,
        },
        '-',
        { label: `Select all "${def.name}"`, run: () => select(f.instances.filter((i) => i.objectId === def.id && layerSelectable(f, clamp(i.layer || 0, 0, f.layers.length - 1))).map((i) => i.id)) },
      ];
    } else {
      items = [
        { label: 'Paste here', icon: 'paste', shortcut: k('paste'), disabled: !canPaste, run: paste },
        { label: 'Place object...', icon: 'plus', run: placeChooser },
        { label: 'Select all', shortcut: k('selectAll'), run: selectAll },
        '-',
        { label: 'Frame properties', icon: 'frame', run: () => app.select({ kind: 'frame', instances: [] }) },
        { label: 'Zoom to fit', icon: 'target', run: fit },
      ];
    }
    showMenu(items, { x: e.clientX, y: e.clientY });
  });

  // Drops from the Objects panel.
  const DND = 'application/x-eventide-object';
  stage.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes(DND)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    stage.classList.add('dropping');
  });
  stage.addEventListener('dragleave', (e) => {
    if (!stage.contains(e.relatedTarget)) stage.classList.remove('dropping');
  });
  stage.addEventListener('drop', (e) => {
    stage.classList.remove('dropping');
    const id = e.dataTransfer && e.dataTransfer.getData(DND);
    if (!id) return;
    e.preventDefault();
    const { sx, sy } = eventPoint(e);
    placeObject(id, toFrame(sx, sy));
  });

  // Space + drag pans.
  const onKeyDown = (e) => {
    if (e.code !== 'Space' || !overStage || isDialogOpen() || isTypingTarget(e.target)) return;
    e.preventDefault();
    if (!spaceDown) {
      spaceDown = true;
      updateCursor();
    }
  };
  const onKeyUp = (e) => {
    if (e.code !== 'Space') return;
    spaceDown = false;
    updateCursor();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  // ------------------------------------------------ size
  const ro = new ResizeObserver(() => {
    const r = stage.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width));
    const hh = Math.max(1, Math.floor(r.height));
    dpr = window.devicePixelRatio || 1;
    if (w === cssW && hh === cssH && canvas.width === Math.round(w * dpr)) return;
    cssW = w;
    cssH = hh;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hh * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${hh}px`;
    if (!viewReady) loadView();
    draw();
  });
  ro.observe(stage);

  // ------------------------------------------------ app events
  const onProject = () => {
    if (!app.frame) return;
    updateToolbar();
    redraw();
  };
  offs.push(app.on('project', onProject));
  offs.push(app.on('images', redraw));
  offs.push(app.on('selection', () => {
    updateToolbar();
    redraw();
  }));
  offs.push(app.on('prefs', () => {
    updateToolbar();
    redraw();
  }));
  offs.push(app.on('resize', redraw));
  offs.push(app.on('layersView', redraw));

  const handle = {
    unmount() {
      alive = false;
      ro.disconnect();
      for (const off of offs) off();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      if (editor === api) editor = null;
      if (window.__eventideFrameEditor && window.__eventideFrameEditor.owner === api) window.__eventideFrameEditor = null;
    },
    frameChanged() {
      hoverId = null;
      marquee = null;
      drag = null;
      pasteCount = 0;
      viewReady = false;
      loadView();
      updateToolbar();
      redraw();
    },
    refresh() {
      updateToolbar();
      redraw();
    },
    command(id, arg) {
      if (!app.frame) return false;
      const instSel = app.selection.kind === 'instances' && selectedIds().length > 0;
      switch (id) {
        case 'copy':
          return instSel ? copySelected() : false;
        case 'cut':
          if (!instSel) return false;
          if (copySelected()) deleteSelected('Cut');
          return true;
        case 'paste':
          return paste();
        case 'duplicate':
          return instSel ? duplicate() : false;
        case 'duplicateGrid':
          return instSel ? duplicateGrid() : false;
        case 'delete':
          if (!instSel) return false;
          deleteSelected();
          return true;
        case 'selectAll':
          selectAll();
          return true;
        case 'zoomIn':
          stepZoom(1, lastMouse.inside ? toScreen(lastMouse.x, lastMouse.y).x : undefined, lastMouse.inside ? toScreen(lastMouse.x, lastMouse.y).y : undefined);
          return true;
        case 'zoomOut':
          stepZoom(-1, lastMouse.inside ? toScreen(lastMouse.x, lastMouse.y).x : undefined, lastMouse.inside ? toScreen(lastMouse.x, lastMouse.y).y : undefined);
          return true;
        case 'zoomFit':
          fit();
          return true;
        case 'zoomReset':
          setZoomAt(1);
          return true;
        case 'align':
          return instSel ? alignSelected(arg) : false;
        default:
          return false;
      }
    },
  };

  const api = {
    visibleCenter() {
      const f = app.frame;
      const c = cssW && cssH ? toFrame(cssW / 2, cssH / 2) : { x: f.width / 2, y: f.height / 2 };
      return { x: clamp(c.x, 0, f.width), y: clamp(c.y, 0, f.height) };
    },
    focus() {
      canvas.focus({ preventScroll: true });
    },
  };
  editor = api;
  window.__eventideFrameEditor = {
    owner: api,
    zoom: () => zoom,
    scroll: () => ({ x: -ox / zoom, y: -oy / zoom }),
    instancesAt: (x, y) => instancesAt({ x, y }, { selectableOnly: false }).map((fi) => fi.id),
    place: (defId, x, y) => placeObject(defId, x === undefined ? null : { x, y }),
    fit,
    /** Resize handles of the selected object in page (client) coordinates: [{ x, y, index }] (index 0 nw ... 7 w). */
    handles: () => {
      const fi = resizable();
      if (!fi) return [];
      const r = canvas.getBoundingClientRect();
      return handleList(fi).handles.map((hd) => ({ x: r.left + hd.x, y: r.top + hd.y, index: hd.index }));
    },
  };

  // The grid dialog (dialogs/grid-copies.js) shows where its copies would go.
  app.provide('framePreview', (boxes) => {
    if (!alive) return;
    previewBoxes = Array.isArray(boxes) && boxes.length ? boxes : null;
    redraw();
  });
  window.__eventideFrameEditor.preview = () => (previewBoxes ? previewBoxes.map((b) => ({ ...b })) : []);

  loadView();
  updateToolbar();
  return handle;
}

app.registerView({
  id: 'frame',
  title: 'Frame',
  icon: 'frame',
  order: 20,
  command: 'viewFrame',
  mount: mountFrameEditor,
});
