// Animation editor for objects whose type has animations (the Active object).
// Data: def.props.animations = [{ name, speed (frames per second), loop, loopFrom, directions: { [0..31]: [{ img, hx, hy, ax?, ay? }] } }]
// Every change is an app.commit() with a label, so the main undo history covers it.
import '../styles/media.css';
import { h, clear, pickFiles, isTypingTarget } from '../dom.js';
import { icon } from '../icons.js';
import { app } from '../app.js';
import { openDialog, promptDialog, confirmDialog } from '../ui/dialogs.js';
import { showMenu } from '../ui/menu.js';
import { dirPicker } from '../ui/widgets.js';
import { framesFor, DEFAULT_ANIMS, eventHolders, SELF_REF } from '../../runtime/index.js';
import { walkEvents } from '../../runtime/util.js';
import {
  openPixelEditor, editImage, importImageFiles, decodeImageFile, cropBitmap, isBlankBitmap, bitmapToDataUrl, IMAGE_ACCEPT, MAX_SIZE,
} from './pixel-editor.js';

const FRAME_MIME = 'text/x-eventide-frame';
const NAMED_DIRS = { 0: 'right', 4: 'up-right', 8: 'up', 12: 'up-left', 16: 'left', 20: 'down-left', 24: 'down', 28: 'down-right' };
const dirName = (d) => (NAMED_DIRS[d] ? `${d} (${NAMED_DIRS[d]})` : String(d));
const norm = (e) => (typeof e === 'string' ? { img: e } : { ...e });
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

const openEditors = new Map();

function hasAnimations(def) {
  const t = app.objectType(def);
  return def.type === 'active' || !!(t && t.hasAnimations);
}

function hasFrames(anim, dir) {
  return !!(anim && anim.directions && anim.directions[dir] && anim.directions[dir].length);
}

function totalFrames(anim) {
  return anim && anim.directions ? Object.values(anim.directions).reduce((n, l) => n + ((l && l.length) || 0), 0) : 0;
}

/** Draw a picture centered in a canvas, scaled down to fit (scaled up by whole steps when small). */
function drawFit(canvas, imgId, pad = 2) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const img = app.images.get(imgId);
  const meta = app.project && app.project.assets.images[imgId];
  if (!img || !meta) return;
  const room = Math.min((canvas.width - pad * 2) / meta.w, (canvas.height - pad * 2) / meta.h);
  const s = room >= 1 ? Math.min(4, Math.floor(room)) : room;
  ctx.imageSmoothingEnabled = s < 1;
  const w = meta.w * s;
  const hh = meta.h * s;
  ctx.drawImage(img, Math.round((canvas.width - w) / 2), Math.round((canvas.height - hh) / 2), w, hh);
}

// ---------------------------------------------------------------- sprite strip import
async function askStripLayout(bm, name) {
  // Guess square cells: a strip of squares, else the biggest square that tiles the whole sheet.
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(bm.w, bm.h);
  const guess = bm.w % bm.h === 0 ? bm.h : bm.h % bm.w === 0 ? bm.w : g >= 8 ? g : Math.min(bm.w, bm.h);
  const wi = h('input', { class: 'input num', type: 'number', min: 1, max: bm.w, value: guess });
  const hi = h('input', { class: 'input num', type: 'number', min: 1, max: bm.h, value: guess });
  const skip = h('input', { type: 'checkbox', checked: true });
  const info = h('div', { class: 'hint' });
  const update = () => {
    const fw = clampInt(wi.value, 1, bm.w);
    const fh = clampInt(hi.value, 1, bm.h);
    const cols = Math.floor(bm.w / fw);
    const rows = Math.floor(bm.h / fh);
    const left = bm.w - cols * fw || bm.h - rows * fh ? ' Leftover pixels at the right or bottom edge are ignored.' : '';
    info.textContent = `${cols} x ${rows} = up to ${cols * rows} frames, read left to right, then top to bottom.${left}`;
  };
  wi.addEventListener('input', update);
  hi.addEventListener('input', update);
  update();
  const r = await openDialog({
    title: 'Import sprite strip',
    width: 400,
    content: h('div', { class: 'form' },
      h('div', { class: 'muted' }, `"${name}" is ${bm.w} x ${bm.h} pixels. How big is one frame?`),
      h('div', { class: 'row' }, h('span', { class: 'field-label' }, 'Frame width'), wi, h('span', { class: 'field-label' }, 'height'), hi),
      h('label', { class: 'field field-bool' }, skip, h('span', null, 'Skip cells that are completely transparent')),
      info),
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'Import frames', primary: true, onClick: () => ({ fw: clampInt(wi.value, 1, bm.w), fh: clampInt(hi.value, 1, bm.h), skip: skip.checked }) },
    ],
  }).result;
  return r || null;
}

/** Slice a sheet into new pictures. Resolves to [{ id, w, h }] in reading order. */
async function importSpriteStrip(baseName) {
  const [file] = await pickFiles({ accept: IMAGE_ACCEPT, multiple: false });
  if (!file) return [];
  const dec = await decodeImageFile(file).catch(() => null);
  if (!dec) {
    app.status(`Could not read the picture ${file.name}`, 'error');
    return [];
  }
  const layout = await askStripLayout(dec.bm, file.name);
  if (!layout) return [];
  const { fw, fh, skip } = layout;
  if (fw > MAX_SIZE || fh > MAX_SIZE) {
    app.status(`Frames can be at most ${MAX_SIZE} x ${MAX_SIZE} pixels`, 'warn');
    return [];
  }
  const out = [];
  let n = 0;
  for (let y = 0; y + fh <= dec.bm.h; y += fh) {
    for (let x = 0; x + fw <= dec.bm.w; x += fw) {
      const cell = cropBitmap(dec.bm, x, y, fw, fh);
      if (skip && isBlankBitmap(cell)) continue;
      n++;
      out.push({ id: app.addImage(`${baseName || dec.name} ${n}`, fw, fh, bitmapToDataUrl(cell)), w: fw, h: fh });
    }
  }
  if (!out.length) app.status('Every cell of that picture was empty', 'warn');
  return out;
}

// ---------------------------------------------------------------- the editor
function openSpriteEditor(defId) {
  const first = app.project && app.project.objects[defId];
  if (!first) {
    app.status('That object is not in the project any more', 'error');
    return null;
  }
  if (!hasAnimations(first)) {
    app.status(`"${first.name}" has no animations to edit`, 'warn');
    return null;
  }
  if (openEditors.has(defId)) return openEditors.get(defId);
  if (!Array.isArray(first.props.animations) || !first.props.animations.length) {
    app.commit('Add animation', (p) => {
      p.objects[defId].props.animations = [{ name: 'Stopped', speed: 8, loop: true, loopFrom: 0, directions: { 0: [] } }];
    });
  }

  const st = { anim: 0, dir: 0, frame: 0, mode: 'hotspot', playing: true, temp: null };
  const getDef = () => (app.project ? app.project.objects[defId] : null);
  const anims = () => {
    const d = getDef();
    return (d && d.props.animations) || [];
  };
  const curAnim = () => anims()[st.anim] || null;
  const autoMirror = () => {
    const d = getDef();
    return !!d && d.props.autoMirror !== false;
  };
  const listOf = (a, dir = st.dir) => ((a && a.directions && a.directions[dir]) || []).map(norm);
  const curList = () => listOf(curAnim());
  const imgMeta = (id) => (app.project ? app.project.assets.images[id] : null);
  const pointOf = (entry) => {
    const m = imgMeta(entry.img) || { w: 32, h: 32 };
    return {
      hx: entry.hx ?? Math.floor(m.w / 2),
      hy: entry.hy ?? Math.floor(m.h / 2),
      ax: entry.ax ?? m.w,
      ay: entry.ay ?? Math.floor(m.h / 2),
    };
  };

  /** Commit a change to the current animation: fn(def, anim, project). */
  const mutate = (label, fn, opts) => app.commit(label, (p) => {
    const d = p.objects[defId];
    const list = d.props.animations || (d.props.animations = []);
    return fn(d, list[st.anim], p);
  }, opts);
  /** The writable frame list of the current direction (entries normalized to objects). */
  const dirList = (a, dir = st.dir) => {
    if (!a.directions) a.directions = {};
    a.directions[dir] = (a.directions[dir] || []).map(norm);
    return a.directions[dir];
  };

  // ---------------- left: animation list and settings
  const animList = h('div', { class: 'list spr-anim-list' });
  const addBtn = h('button', { class: 'btn small', title: 'Add an animation', onclick: (e) => addMenu(e.currentTarget) }, icon('plus', 14), 'Add');
  const speedIn = h('input', { class: 'input num', type: 'number', min: 0, max: 60, step: 1, 'aria-label': 'Speed in frames per second' });
  const loopIn = h('input', { type: 'checkbox' });
  const loopFromIn = h('input', { class: 'input num', type: 'number', min: 1, step: 1, 'aria-label': 'Loop back to frame' });
  const mirrorIn = h('input', { type: 'checkbox' });
  const loopFromRow = h('div', { class: 'row spr-setting' }, h('span', { class: 'field-label grow' }, 'Loop back to frame'), loopFromIn);
  const settings = h('div', { class: 'spr-settings' },
    h('div', { class: 'row spr-setting' }, h('span', { class: 'field-label grow' }, 'Speed (frames per second)'), speedIn),
    h('label', { class: 'field field-bool' }, loopIn, h('span', null, 'Loop')),
    loopFromRow,
    h('div', { class: 'hint' }, 'Without looping the animation stops on its last frame (and "Animation has finished" becomes true).'),
    h('label', { class: 'field field-bool spr-mirror' }, mirrorIn, h('span', null, 'Mirror missing directions'),
      h('span', { class: 'hint' }, 'Applies to the whole object: a direction without frames shows its left-right mirror image.')));

  speedIn.addEventListener('change', () => mutate('Animation speed', (d, a) => { a.speed = clampInt(speedIn.value, 0, 60); }, { merge: `anim-speed-${defId}` }));
  loopIn.addEventListener('change', () => mutate(loopIn.checked ? 'Loop animation' : 'Stop looping animation', (d, a) => { a.loop = loopIn.checked; }));
  loopFromIn.addEventListener('change', () => mutate('Loop start frame', (d, a) => { a.loopFrom = Math.max(0, clampInt(loopFromIn.value, 1, 9999) - 1); }, { merge: `anim-loopfrom-${defId}` }));
  mirrorIn.addEventListener('change', () => app.commit(mirrorIn.checked ? 'Mirror missing directions' : 'Do not mirror directions', (p) => { p.objects[defId].props.autoMirror = mirrorIn.checked; }));

  const left = h('div', { class: 'spr-col spr-left' },
    h('div', { class: 'spr-head' }, h('span', { class: 'spr-title' }, 'Animations'), h('span', { class: 'spacer' }), addBtn),
    animList,
    settings);

  function addMenu(anchor) {
    const used = new Set(anims().map((a) => a.name.toLowerCase()));
    const free = DEFAULT_ANIMS.filter((n) => !used.has(n.toLowerCase()));
    showMenu([
      free.length ? { header: 'Standard animations' } : { header: 'All standard animations are in use' },
      ...free.map((n) => ({ label: n, icon: 'film', run: () => addAnim(n) })),
      '-',
      { label: 'Custom name...', icon: 'pencil', run: async () => {
        const name = await askAnimName('New animation', '');
        if (name) addAnim(name);
      } },
    ], { anchor });
  }

  function askAnimName(title, value, except = -1) {
    return promptDialog(title, {
      label: 'Animation name',
      value,
      validate: (v) => {
        const t = v.trim();
        if (!t) return 'Please type a name.';
        if (anims().some((a, i) => i !== except && a.name.toLowerCase() === t.toLowerCase())) return 'This object already has an animation with that name.';
        return null;
      },
    }).then((v) => (v === null ? null : v.trim()));
  }

  function addAnim(name) {
    const once = ['appearing', 'disappearing'].includes(name.toLowerCase());
    app.commit('Add animation', (p) => {
      const list = p.objects[defId].props.animations;
      list.push({ name, speed: 8, loop: !once, loopFrom: 0, directions: { 0: [] } });
    });
    selectAnim(anims().length - 1);
  }

  async function renameAnim(i) {
    const a = anims()[i];
    if (!a) return;
    const name = await askAnimName('Rename animation', a.name, i);
    if (!name || name === a.name) return;
    const old = a.name.toLowerCase();
    let changed = 0;
    app.commit('Rename animation', (p) => {
      p.objects[defId].props.animations[i].name = name;
      // Events that play or test this animation on this object follow the new name.
      for (const { holder, events } of eventHolders(p)) {
        walkEvents(events, (item) => {
          for (const c of [...(item.conditions || []), ...(item.actions || [])]) {
            // "Self" in this object's own events is this object too.
            if ((c.objectId === defId || (holder.id === defId && c.objectId === SELF_REF)) && c.params && typeof c.params.anim === 'string' && c.params.anim.toLowerCase() === old) {
              c.params.anim = name;
              changed++;
            }
          }
        });
      }
    });
    if (changed) app.status(`Renamed, and updated ${changed} event line${changed === 1 ? '' : 's'} that used the old name`);
  }

  function duplicateAnim(i) {
    const a = anims()[i];
    if (!a) return;
    let n = 2;
    const names = new Set(anims().map((x) => x.name.toLowerCase()));
    while (names.has(`${a.name} ${n}`.toLowerCase())) n++;
    app.commit('Duplicate animation', (p) => {
      const list = p.objects[defId].props.animations;
      list.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(list[i])), name: `${a.name} ${n}` });
    });
    selectAnim(i + 1);
  }

  function moveAnim(i, to) {
    if (to < 0 || to >= anims().length) return;
    app.commit('Reorder animations', (p) => {
      const list = p.objects[defId].props.animations;
      const [a] = list.splice(i, 1);
      list.splice(to, 0, a);
    });
    selectAnim(to);
  }

  async function deleteAnim(i) {
    const list = anims();
    const a = list[i];
    if (!a) return;
    if (list.length <= 1) {
      app.status('An object needs at least one animation', 'warn');
      return;
    }
    const n = totalFrames(a);
    if (n && !(await confirmDialog(`Delete the animation "${a.name}" and its ${n} frame${n === 1 ? '' : 's'}? You can undo this.`, { title: 'Delete animation', okLabel: 'Delete', danger: true }))) return;
    app.commit('Delete animation', (p) => {
      p.objects[defId].props.animations.splice(i, 1);
    });
    selectAnim(Math.min(i, anims().length - 1));
  }

  function animMenu(i, at) {
    const len = anims().length;
    showMenu([
      { label: 'Rename...', icon: 'pencil', run: () => renameAnim(i) },
      { label: 'Duplicate', icon: 'copy', run: () => duplicateAnim(i) },
      { label: 'Move up', icon: 'up', disabled: i === 0, run: () => moveAnim(i, i - 1) },
      { label: 'Move down', icon: 'down', disabled: i >= len - 1, run: () => moveAnim(i, i + 1) },
      '-',
      { label: 'Delete', icon: 'trash', danger: true, disabled: len <= 1, run: () => deleteAnim(i) },
    ], at);
  }

  function selectAnim(i) {
    st.anim = Math.max(0, Math.min(anims().length - 1, i));
    const a = curAnim();
    // Show a direction that has frames when the current one is empty.
    if (a && !hasFrames(a, st.dir)) {
      const dirs = Object.keys(a.directions || {}).filter((d) => hasFrames(a, d)).map(Number);
      if (dirs.length) st.dir = dirs.sort((x, y) => x - y)[0];
    }
    st.frame = 0;
    restartPlayback();
    refresh();
  }

  function renderAnimList() {
    clear(animList);
    anims().forEach((a, i) => {
      const n = totalFrames(a);
      const more = h('button', { class: 'icon-btn spr-more', title: 'More', 'aria-label': `More for ${a.name}`, onclick: (e) => { e.stopPropagation(); animMenu(i, { anchor: e.currentTarget }); } }, icon('dots', 14));
      const row = h('div', {
        class: ['list-item', i === st.anim && 'selected'],
        title: 'Double-click to rename',
        onclick: () => { if (i !== st.anim) selectAnim(i); },
        ondblclick: () => renameAnim(i),
        oncontextmenu: (e) => { e.preventDefault(); animMenu(i, { x: e.clientX, y: e.clientY }); },
      }, icon('film', 14), h('span', { class: 'name' }, a.name), h('span', { class: 'meta' }, n ? String(n) : 'empty'), more);
      animList.appendChild(row);
    });
  }

  function renderSettings() {
    const a = curAnim();
    if (!a) return;
    const set = (el, v) => { if (document.activeElement !== el) el.value = v; };
    set(speedIn, Number(a.speed ?? 8));
    loopIn.checked = a.loop !== false;
    set(loopFromIn, (Number(a.loopFrom) || 0) + 1);
    loopFromRow.classList.toggle('hidden', a.loop === false);
    mirrorIn.checked = autoMirror();
  }

  // ---------------- middle: directions and frames
  const picker = dirPicker({
    value: st.dir,
    size: 132,
    marks: (i) => hasFrames(curAnim(), i),
    onChange: (d) => {
      st.dir = d;
      st.frame = 0;
      restartPlayback();
      refresh();
    },
  });
  const dirInfo = h('div', { class: 'spr-dir-info' });
  const dirActions = h('div', { class: 'row spr-dir-actions' },
    h('button', { class: 'btn small', title: 'Copy the frames of another direction into this one', onclick: (e) => copyFromMenu(e.currentTarget) }, icon('copy', 14), 'Copy frames from...'),
    h('button', { class: 'btn small danger', title: 'Remove every frame of this direction', onclick: () => clearDirection() }, icon('trash', 14), 'Clear direction'));
  const dirPanel = h('div', { class: 'spr-dirs' },
    h('div', { class: 'spr-dir-ring' }, picker),
    h('div', { class: 'spr-dir-text' },
      dirInfo,
      h('div', { class: 'hint' }, 'Directions go counter-clockwise from 0 (right): 8 is up, 16 left, 24 down. Filled dots have frames. One direction is enough: when the game needs a direction without frames it first uses the mirror image of the opposite side (if mirroring is on), otherwise the nearest direction that has frames.'),
      dirActions));

  const strip = h('div', { class: 'spr-strip', tabIndex: 0, 'aria-label': 'Frames' });
  strip.setAttribute('autofocus', '');
  const stripBar = h('div', { class: 'row spr-strip-bar' },
    h('button', { class: 'btn small', title: 'Add picture files as frames', onclick: () => importFrames() }, icon('image', 14), 'Import pictures'),
    h('button', { class: 'btn small', title: 'Draw a new frame', onclick: () => newBlankFrame() }, icon('plus', 14), 'New blank frame'),
    h('button', { class: 'btn small', title: 'Cut a sheet of equal cells into frames', onclick: () => importStrip() }, icon('grid', 14), 'Import sprite strip...'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'icon-btn', title: 'Edit in the pixel editor (double-click a frame)', 'aria-label': 'Edit frame', dataset: { needsFrame: '1' }, onclick: () => editFrame(st.frame) }, icon('pencil', 16)),
    h('button', { class: 'icon-btn', title: 'Duplicate frame (Ctrl+D)', 'aria-label': 'Duplicate frame', dataset: { needsFrame: '1' }, onclick: () => duplicateFrame(st.frame) }, icon('copy', 16)),
    h('button', { class: 'icon-btn', title: 'Move frame left', 'aria-label': 'Move frame left', dataset: { needsFrame: '1' }, onclick: () => moveFrame(st.frame, st.frame - 1) }, icon('left', 16)),
    h('button', { class: 'icon-btn', title: 'Move frame right', 'aria-label': 'Move frame right', dataset: { needsFrame: '1' }, onclick: () => moveFrame(st.frame, st.frame + 1) }, icon('right', 16)),
    h('button', { class: 'icon-btn', title: 'Delete frame (Delete)', 'aria-label': 'Delete frame', dataset: { needsFrame: '1' }, onclick: () => deleteFrame(st.frame) }, icon('trash', 16)));

  const middle = h('div', { class: 'spr-col spr-middle' },
    h('div', { class: 'spr-head' }, h('span', { class: 'spr-title' }, 'Direction')),
    dirPanel,
    h('div', { class: 'spr-head' }, h('span', { class: 'spr-title spr-frames-title' }, 'Frames')),
    stripBar,
    strip,
    h('div', { class: 'hint spr-strip-hint' }, 'Click a frame to select it, drag to reorder, double-click to draw on it. You can also drop picture files here.'));

  function renderDirs() {
    const a = curAnim();
    picker.update(st.dir);
    picker.redraw();
    const own = curList().length;
    if (own) {
      dirInfo.textContent = `Direction ${dirName(st.dir)}: ${own} frame${own === 1 ? '' : 's'}.`;
    } else {
      const { list, flip } = framesFor(a, st.dir, autoMirror());
      let src = null;
      for (const [k, l] of Object.entries((a && a.directions) || {})) if (l === list) src = Number(k);
      if (!list.length) dirInfo.textContent = `Direction ${dirName(st.dir)} has no frames, and neither does any other direction of this animation yet.`;
      else if (flip) dirInfo.textContent = `Direction ${dirName(st.dir)} has no frames: the game shows direction ${dirName(src)} mirrored.`;
      else dirInfo.textContent = `Direction ${dirName(st.dir)} has no frames: the game uses the nearest direction with frames, ${dirName(src)}.`;
    }
  }

  function copyFromMenu(anchor) {
    const a = curAnim();
    const items = [];
    anims().forEach((an, ai) => {
      for (const k of Object.keys(an.directions || {}).map(Number).sort((x, y) => x - y)) {
        if (!hasFrames(an, k) || (ai === st.anim && k === st.dir)) continue;
        items.push({
          label: `${ai === st.anim ? '' : `${an.name}, `}direction ${dirName(k)} (${an.directions[k].length})`,
          run: () => copyFrames(ai, k),
        });
      }
    });
    if (!items.length) {
      app.status('No other direction has frames yet', 'warn');
      return;
    }
    showMenu([{ header: a && curList().length ? 'Replaces the frames here' : 'Copy into this direction' }, ...items], { anchor });
  }

  async function copyFrames(fromAnim, fromDir) {
    const src = anims()[fromAnim];
    if (!src) return;
    if (curList().length && !(await confirmDialog(`Replace the ${curList().length} frame(s) of direction ${dirName(st.dir)}?`, { title: 'Copy frames', okLabel: 'Replace' }))) return;
    const list = listOf(src, fromDir);
    mutate('Copy frames', (d, a) => {
      dirList(a).splice(0, Infinity, ...list.map((e) => ({ ...e })));
    });
    st.frame = 0;
    refresh();
  }

  async function clearDirection() {
    const n = curList().length;
    if (!n) return;
    if (!(await confirmDialog(`Remove all ${n} frame${n === 1 ? '' : 's'} of direction ${dirName(st.dir)}? You can undo this.`, { title: 'Clear direction', okLabel: 'Clear', danger: true }))) return;
    mutate('Clear direction', (d, a) => {
      if (a.directions) delete a.directions[st.dir];
      if (!a.directions || !Object.keys(a.directions).length) a.directions = { 0: [] };
    });
    st.frame = 0;
    refresh();
  }

  // frames
  /** Insert new pictures as frames after the selected one (or at the end when `atEnd`). */
  function addFrames(pics, label, atEnd = false) {
    if (!pics.length) return;
    const list = curList();
    const at = atEnd || !list.length ? list.length : st.frame + 1;
    const near = list[Math.min(st.frame, list.length - 1)];
    mutate(label, (d, a) => {
      const entries = pics.map((p) => {
        const m = imgMeta(p.id) || { w: p.w || 32, h: p.h || 32 };
        const nm = near && imgMeta(near.img);
        // Same size as the neighbour: keep its hotspot so the frames line up.
        if (near && nm && nm.w === m.w && nm.h === m.h) {
          const pt = pointOf(near);
          return { img: p.id, hx: p.hx ?? pt.hx, hy: p.hy ?? pt.hy, ...(near.ax !== undefined ? { ax: near.ax, ay: near.ay } : {}) };
        }
        return { img: p.id, hx: p.hx ?? Math.floor(m.w / 2), hy: p.hy ?? Math.floor(m.h / 2) };
      });
      dirList(a).splice(at, 0, ...entries);
    });
    st.frame = at + pics.length - 1;
    refresh();
  }

  async function importFrames(files = null) {
    const picked = files || (await pickFiles({ accept: IMAGE_ACCEPT, multiple: true }));
    const ids = await importImageFiles(picked);
    if (getDef()) addFrames(ids.map((id) => ({ id })), ids.length === 1 ? 'Add frame' : 'Add frames', true);
  }

  async function importStrip() {
    const a = curAnim();
    const def = getDef();
    const pics = await importSpriteStrip(def && a ? `${def.name} ${a.name}` : '');
    if (getDef() && pics.length) {
      addFrames(pics, 'Import sprite strip', true);
      app.status(`Added ${pics.length} frame${pics.length === 1 ? '' : 's'}`);
    }
  }

  async function newBlankFrame() {
    const list = curList();
    const ref = list[Math.min(st.frame, list.length - 1)];
    const m = ref && imgMeta(ref.img);
    const w = m ? m.w : 32;
    const hh = m ? m.h : 32;
    const pt = ref ? pointOf(ref) : { hx: Math.floor(w / 2), hy: Math.floor(hh / 2) };
    const def = getDef();
    const a = curAnim();
    const r = await openPixelEditor({ w, h: hh, title: `New frame for ${a ? a.name : 'animation'}`, hotspot: { x: pt.hx, y: pt.hy } });
    if (!r || !getDef()) return;
    const id = app.addImage(`${def.name} ${a ? a.name : ''} ${list.length + 1}`.replace(/\s+/g, ' '), r.w, r.h, r.data);
    addFrames([{ id, hx: r.hx, hy: r.hy }], 'New frame');
  }

  async function editFrame(i) {
    const list = curList();
    const entry = list[i];
    if (!entry) return;
    const where = { anim: st.anim, dir: st.dir };
    const pt = pointOf(entry);
    const a = curAnim();
    const r = await editImage(entry.img, { title: `Frame ${i + 1} of ${a.name}, direction ${dirName(st.dir)}`, hotspot: { x: pt.hx, y: pt.hy } });
    if (!r || !getDef()) return;
    const now = listOf(anims()[where.anim], where.dir);
    if (!now[i] || now[i].img !== entry.img) {
      app.status('The frames changed while you were drawing, so the picture was kept as a new picture only', 'warn');
      return;
    }
    app.commit('Edit frame', (p) => {
      const an = p.objects[defId].props.animations[where.anim];
      const l = dirList(an, where.dir);
      l[i] = { ...l[i], img: r.id, hx: r.hx ?? l[i].hx, hy: r.hy ?? l[i].hy };
    });
  }

  function duplicateFrame(i) {
    const e = curList()[i];
    if (!e) return;
    mutate('Duplicate frame', (d, a) => {
      dirList(a).splice(i + 1, 0, { ...e });
    });
    st.frame = i + 1;
    refresh();
  }

  function deleteFrame(i) {
    if (!curList()[i]) return;
    mutate('Delete frame', (d, a) => {
      dirList(a).splice(i, 1);
    });
    st.frame = Math.max(0, Math.min(i, curList().length - 1));
    refresh();
  }

  function moveFrame(from, to) {
    const n = curList().length;
    if (from === to || from < 0 || from >= n || to < 0 || to >= n) return;
    mutate('Reorder frames', (d, a) => {
      const l = dirList(a);
      const [e] = l.splice(from, 1);
      l.splice(to, 0, e);
    });
    st.frame = to;
    refresh();
  }

  const thumbs = [];
  let dropMark = null;
  function clearDropMark() {
    if (dropMark) dropMark.classList.remove('drop-before', 'drop-after');
    dropMark = null;
  }

  function renderStrip() {
    clear(strip);
    thumbs.length = 0;
    const list = curList();
    if (st.frame >= list.length) st.frame = Math.max(0, list.length - 1);
    list.forEach((e, i) => {
      const c = h('canvas', { class: 'spr-thumb checker', width: 64, height: 64 });
      thumbs.push({ c, img: e.img });
      drawFit(c, e.img);
      const m = imgMeta(e.img);
      const tile = h('div', {
        class: ['spr-tile', i === st.frame && 'selected'],
        draggable: 'true',
        title: m ? `${m.name} (${m.w} x ${m.h})` : 'Missing picture',
        onclick: () => {
          st.frame = i;
          strip.focus({ preventScroll: true });
          refreshFrameParts();
        },
        ondblclick: () => editFrame(i),
        oncontextmenu: (ev) => {
          ev.preventDefault();
          st.frame = i;
          refreshFrameParts();
          showMenu([
            { label: 'Edit in pixel editor...', icon: 'pencil', run: () => editFrame(i) },
            { label: 'Duplicate', icon: 'copy', run: () => duplicateFrame(i) },
            { label: 'Move left', icon: 'left', disabled: i === 0, run: () => moveFrame(i, i - 1) },
            { label: 'Move right', icon: 'right', disabled: i === list.length - 1, run: () => moveFrame(i, i + 1) },
            '-',
            { label: 'Delete', icon: 'trash', danger: true, run: () => deleteFrame(i) },
          ], { x: ev.clientX, y: ev.clientY });
        },
        ondragstart: (ev) => {
          ev.dataTransfer.setData(FRAME_MIME, String(i));
          ev.dataTransfer.effectAllowed = 'move';
        },
        ondragend: clearDropMark,
      }, c, h('span', { class: 'spr-tile-num' }, String(i + 1)));
      tile.dataset.index = String(i);
      strip.appendChild(tile);
    });
    if (!list.length) strip.appendChild(h('div', { class: 'empty-note spr-empty' }, 'No frames in this direction yet. Import pictures, draw a new frame or drop picture files here.'));
  }

  strip.addEventListener('dragover', (e) => {
    const types = [...(e.dataTransfer.types || [])];
    if (!types.includes(FRAME_MIME) && !types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = types.includes('Files') ? 'copy' : 'move';
    if (!types.includes(FRAME_MIME)) return;
    const tile = e.target.closest && e.target.closest('.spr-tile');
    clearDropMark();
    if (tile) {
      const r = tile.getBoundingClientRect();
      tile.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
      dropMark = tile;
    }
  });
  strip.addEventListener('dragleave', (e) => {
    if (!strip.contains(e.relatedTarget)) clearDropMark();
  });
  strip.addEventListener('drop', (e) => {
    e.preventDefault();
    const raw = e.dataTransfer.getData(FRAME_MIME);
    const tile = e.target.closest && e.target.closest('.spr-tile');
    const after = dropMark && dropMark.classList.contains('drop-after');
    clearDropMark();
    if (raw !== '') {
      const from = Number(raw);
      const n = curList().length;
      let to = tile ? Number(tile.dataset.index) + (after ? 1 : 0) : n;
      if (to > from) to--;
      moveFrame(from, Math.max(0, Math.min(n - 1, to)));
      return;
    }
    const files = [...(e.dataTransfer.files || [])].filter((f) => !f.type || f.type.startsWith('image/'));
    if (files.length) importFrames(files);
  });

  // ---------------- right: hotspot, action point, playback
  const PW = 260;
  const PH = 210;
  const pointCanvas = h('canvas', { class: 'spr-point-canvas', width: PW, height: PH, title: 'Click or drag to place the point' });
  const modeHot = h('button', { class: 'btn small', onclick: () => setMode('hotspot') }, icon('target', 14), 'Hotspot');
  const modeAct = h('button', { class: 'btn small', onclick: () => setMode('action') }, icon('sparkle', 14), 'Action point');
  const hxIn = h('input', { class: 'input num', type: 'number', step: 1, 'aria-label': 'Hotspot X' });
  const hyIn = h('input', { class: 'input num', type: 'number', step: 1, 'aria-label': 'Hotspot Y' });
  const axIn = h('input', { class: 'input num', type: 'number', step: 1, 'aria-label': 'Action point X' });
  const ayIn = h('input', { class: 'input num', type: 'number', step: 1, 'aria-label': 'Action point Y' });
  const frameInfo = h('div', { class: 'muted small spr-frame-info' });
  const applyAll = h('button', { class: 'btn small', onclick: () => applyPointToAll() }, 'Apply hotspot to all frames of this animation');
  const pointHint = h('div', { class: 'hint' });
  const pointBox = h('div', { class: 'spr-point' },
    h('div', { class: 'row' }, modeHot, modeAct),
    h('div', { class: 'spr-point-wrap checker' }, pointCanvas),
    frameInfo,
    h('div', { class: 'row spr-xy' }, h('span', { class: 'spr-xy-label' }, 'Hotspot'), 'x', hxIn, 'y', hyIn),
    h('div', { class: 'row spr-xy' }, h('span', { class: 'spr-xy-label' }, 'Action point'), 'x', axIn, 'y', ayIn),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', title: 'Put the point in the middle of the picture', onclick: () => setPointPreset('center') }, 'Center'),
      h('button', { class: 'btn small', title: 'Put the point at the middle of the bottom edge (good for characters standing on the ground)', onclick: () => setPointPreset('bottom') }, 'Bottom center')),
    applyAll,
    pointHint);

  const playCanvas = h('canvas', { class: 'spr-play-canvas', width: PW, height: 150 });
  const playBtn = h('button', { class: 'icon-btn', title: 'Play or pause', 'aria-label': 'Play or pause', onclick: () => { st.playing = !st.playing; updatePlayBtn(); } });
  const playInfo = h('span', { class: 'muted small' });
  const playBox = h('div', { class: 'spr-play' },
    h('div', { class: 'spr-play-wrap checker' }, playCanvas),
    h('div', { class: 'row' }, playBtn, playInfo));

  const right = h('div', { class: 'spr-col spr-right' },
    h('div', { class: 'spr-head' }, h('span', { class: 'spr-title' }, 'Frame')),
    pointBox,
    h('div', { class: 'spr-head' }, h('span', { class: 'spr-title' }, 'Preview')),
    playBox);

  function setMode(m) {
    st.mode = m;
    modeHot.classList.toggle('on', m === 'hotspot');
    modeAct.classList.toggle('on', m === 'action');
    applyAll.textContent = m === 'hotspot' ? 'Apply hotspot to all frames of this animation' : 'Apply action point to all frames of this animation';
    pointHint.textContent = m === 'hotspot'
      ? 'The hotspot is the point placed at the object\'s position; it is also where launched objects start.'
      : 'The action point marks a spot such as a hand or a gun barrel. It is saved with each frame for actions that use it.';
    drawPoint();
  }

  function pointGeometry(m) {
    const room = Math.min((PW - 24) / m.w, (PH - 24) / m.h);
    const s = room >= 1 ? Math.min(16, Math.floor(room)) : room;
    return { s, ox: Math.round((PW - m.w * s) / 2), oy: Math.round((PH - m.h * s) / 2) };
  }

  function drawMarker(ctx, x, y, kind) {
    ctx.save();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    const path = () => {
      ctx.beginPath();
      if (kind === 'hotspot') {
        ctx.moveTo(x - 12, y + 0.5);
        ctx.lineTo(x + 12, y + 0.5);
        ctx.moveTo(x + 0.5, y - 12);
        ctx.lineTo(x + 0.5, y + 12);
      } else {
        ctx.moveTo(x, y - 7);
        ctx.lineTo(x + 7, y);
        ctx.lineTo(x, y + 7);
        ctx.lineTo(x - 7, y);
        ctx.closePath();
      }
    };
    path();
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = kind === 'hotspot' ? cssVar('--accent', '#e7a23c') : cssVar('--sel', '#4aa3ff');
    path();
    ctx.stroke();
    ctx.restore();
  }

  function drawPoint() {
    const ctx = pointCanvas.getContext('2d');
    ctx.clearRect(0, 0, PW, PH);
    const e = curList()[st.frame];
    const m = e && imgMeta(e.img);
    if (!e || !m) {
      ctx.fillStyle = cssVar('--muted', '#889');
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(e ? 'Missing picture' : 'No frame selected', PW / 2, PH / 2);
      return;
    }
    const { s, ox, oy } = pointGeometry(m);
    const img = app.images.get(e.img);
    if (img) {
      ctx.imageSmoothingEnabled = s < 1;
      ctx.drawImage(img, ox, oy, m.w * s, m.h * s);
    }
    ctx.strokeStyle = 'rgba(140,150,170,0.6)';
    ctx.strokeRect(ox - 0.5, oy - 0.5, m.w * s + 1, m.h * s + 1);
    const pt = { ...pointOf(e), ...(st.temp || {}) };
    drawMarker(ctx, ox + pt.ax * s, oy + pt.ay * s, 'action');
    drawMarker(ctx, ox + pt.hx * s, oy + pt.hy * s, 'hotspot');
  }

  function pointFromEvent(ev, m) {
    const r = pointCanvas.getBoundingClientRect();
    const mx = (ev.clientX - r.left) * (PW / (r.width || PW));
    const my = (ev.clientY - r.top) * (PH / (r.height || PH));
    const { s, ox, oy } = pointGeometry(m);
    return { x: Math.max(0, Math.min(m.w, Math.round((mx - ox) / s))), y: Math.max(0, Math.min(m.h, Math.round((my - oy) / s))) };
  }

  pointCanvas.addEventListener('pointerdown', (ev) => {
    const e = curList()[st.frame];
    const m = e && imgMeta(e.img);
    if (!m || ev.button !== 0) return;
    ev.preventDefault();
    pointCanvas.setPointerCapture(ev.pointerId);
    const keys = st.mode === 'hotspot' ? ['hx', 'hy'] : ['ax', 'ay'];
    const move = (mv) => {
      const p = pointFromEvent(mv, m);
      st.temp = { [keys[0]]: p.x, [keys[1]]: p.y };
      drawPoint();
      updatePointFields();
    };
    const up = () => {
      pointCanvas.removeEventListener('pointermove', move);
      pointCanvas.removeEventListener('pointerup', up);
      pointCanvas.removeEventListener('pointercancel', up);
      const t = st.temp;
      st.temp = null;
      if (t) setPoint(t, st.mode === 'hotspot' ? 'Set hotspot' : 'Set action point');
    };
    pointCanvas.addEventListener('pointermove', move);
    pointCanvas.addEventListener('pointerup', up);
    pointCanvas.addEventListener('pointercancel', up);
    move(ev);
  });

  function setPoint(values, label) {
    const i = st.frame;
    if (!curList()[i]) return;
    mutate(label, (d, a) => {
      const l = dirList(a);
      l[i] = { ...l[i], ...values };
    }, { merge: `${label}-${defId}-${st.anim}-${st.dir}-${i}` });
  }

  function setPointPreset(where) {
    const e = curList()[st.frame];
    const m = e && imgMeta(e.img);
    if (!m) return;
    const x = Math.floor(m.w / 2);
    const y = where === 'bottom' ? m.h : Math.floor(m.h / 2);
    if (st.mode === 'hotspot') setPoint({ hx: x, hy: y }, 'Set hotspot');
    else setPoint({ ax: x, ay: y }, 'Set action point');
  }

  for (const [el, key] of [[hxIn, 'hx'], [hyIn, 'hy'], [axIn, 'ax'], [ayIn, 'ay']]) {
    el.addEventListener('change', () => {
      const e = curList()[st.frame];
      if (!e) return;
      const v = Math.round(Number(el.value));
      if (!Number.isFinite(v)) return;
      setPoint({ [key]: v }, key[0] === 'h' ? 'Set hotspot' : 'Set action point');
    });
  }

  function applyPointToAll() {
    const e = curList()[st.frame];
    if (!e) return;
    const pt = pointOf(e);
    const hot = st.mode === 'hotspot';
    let n = 0;
    mutate(hot ? 'Apply hotspot to all frames' : 'Apply action point to all frames', (d, a) => {
      for (const k of Object.keys(a.directions || {})) {
        a.directions[k] = dirList(a, k).map((f) => {
          n++;
          return hot ? { ...f, hx: pt.hx, hy: pt.hy } : { ...f, ax: pt.ax, ay: pt.ay };
        });
      }
    });
    app.status(`${hot ? 'Hotspot' : 'Action point'} set to ${hot ? pt.hx : pt.ax}, ${hot ? pt.hy : pt.ay} on ${n} frame${n === 1 ? '' : 's'}`);
  }

  function updatePointFields() {
    const e = curList()[st.frame];
    const m = e && imgMeta(e.img);
    const pt = e ? { ...pointOf(e), ...(st.temp || {}) } : null;
    for (const [el, key] of [[hxIn, 'hx'], [hyIn, 'hy'], [axIn, 'ax'], [ayIn, 'ay']]) {
      el.disabled = !e;
      if (document.activeElement !== el) el.value = pt ? pt[key] : '';
    }
    applyAll.disabled = !e;
    const n = curList().length;
    frameInfo.textContent = e ? `Frame ${st.frame + 1} of ${n}${m ? `, ${m.w} x ${m.h} pixels, "${m.name}"` : ', missing picture'}` : 'No frame selected';
  }

  // playback
  const play = { list: [], flip: false, idx: 0, t: 0, hold: 0, last: 0, raf: 0 };
  function restartPlayback() {
    play.idx = 0;
    play.t = 0;
    play.hold = 0;
  }

  function updatePlayBtn() {
    clear(playBtn);
    playBtn.appendChild(icon(st.playing ? 'pause' : 'play', 16));
    playBtn.classList.toggle('on', st.playing);
  }

  function tick(now) {
    play.raf = requestAnimationFrame(tick);
    const dt = play.last ? Math.min(0.1, (now - play.last) / 1000) : 0;
    play.last = now;
    const a = curAnim();
    const { list, flip } = framesFor(a, st.dir, autoMirror());
    play.list = list.map(norm);
    play.flip = flip;
    const n = play.list.length;
    if (play.idx >= n) play.idx = 0;
    if (st.playing && n > 1 && a) {
      if (play.hold > 0) {
        play.hold -= dt;
        if (play.hold <= 0) restartPlayback();
      } else {
        play.t += dt * (Number(a.speed) || 0);
        while (play.t >= 1) {
          play.t -= 1;
          play.idx++;
          if (play.idx >= n) {
            if (a.loop !== false) play.idx = clampInt(a.loopFrom, 0, n - 1);
            else {
              play.idx = n - 1;
              play.hold = 0.8;
              break;
            }
          }
        }
      }
    }
    drawPlay(a);
  }

  function drawPlay(a) {
    const ctx = playCanvas.getContext('2d');
    const W = playCanvas.width;
    const H = playCanvas.height;
    ctx.clearRect(0, 0, W, H);
    const list = play.list;
    if (!list.length) {
      playInfo.textContent = 'Nothing to play yet';
      return;
    }
    // Align frames on their hotspots, like the game does.
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const e of list) {
      const m = imgMeta(e.img);
      if (!m) continue;
      const p = pointOf(e);
      const l = play.flip ? -(m.w - p.hx) : -p.hx;
      x0 = Math.min(x0, l);
      x1 = Math.max(x1, l + m.w);
      y0 = Math.min(y0, -p.hy);
      y1 = Math.max(y1, -p.hy + m.h);
    }
    if (!Number.isFinite(x0)) return;
    const room = Math.min((W - 16) / (x1 - x0), (H - 16) / (y1 - y0));
    const s = room >= 1 ? Math.min(8, Math.floor(room)) : room;
    const cx = Math.round((W - (x1 - x0) * s) / 2 - x0 * s);
    const cy = Math.round((H - (y1 - y0) * s) / 2 - y0 * s);
    const e = list[Math.min(play.idx, list.length - 1)];
    const img = app.images.get(e.img);
    const m = imgMeta(e.img);
    if (img && m) {
      const p = pointOf(e);
      ctx.save();
      ctx.imageSmoothingEnabled = s < 1;
      ctx.translate(cx, cy);
      if (play.flip) ctx.scale(-1, 1);
      ctx.drawImage(img, -p.hx * s, -p.hy * s, m.w * s, m.h * s);
      ctx.restore();
    }
    ctx.fillStyle = cssVar('--accent', '#e7a23c');
    ctx.fillRect(cx - 2, cy - 2, 4, 4);
    playInfo.textContent = `Frame ${Math.min(play.idx, list.length - 1) + 1} of ${list.length}, ${Number(a && a.speed) || 0} per second${play.flip ? ', mirrored' : ''}${a && a.loop === false ? ', plays once' : ''}`;
  }

  // ---------------- refresh
  function refreshFrameParts() {
    for (const t of strip.querySelectorAll('.spr-tile')) t.classList.toggle('selected', Number(t.dataset.index) === st.frame);
    const has = !!curList()[st.frame];
    for (const b of stripBar.querySelectorAll('[data-needs-frame]')) b.disabled = !has;
    updatePointFields();
    drawPoint();
  }

  let api = null;
  function refresh() {
    const def = getDef();
    if (!def) return;
    if (st.anim >= anims().length) st.anim = Math.max(0, anims().length - 1);
    const a = curAnim();
    api && api.setTitle(`Animations: ${def.name}`);
    renderAnimList();
    renderSettings();
    renderDirs();
    renderStrip();
    refreshFrameParts();
    if (!a) return;
    const sel = strip.querySelector('.spr-tile.selected');
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  const root = h('div', { class: 'spr no-enter' }, left, middle, right);

  // ---------------- events and keys
  const offs = [];
  offs.push(app.on('project', () => {
    if (!getDef()) {
      api.close();
      return;
    }
    refresh();
  }));
  offs.push(app.on('load', () => api && api.close()));
  offs.push(app.on('images', (id) => {
    for (const t of thumbs) if (t.img === id) drawFit(t.c, id);
    const e = curList()[st.frame];
    if (e && e.img === id) drawPoint();
  }));

  const isTop = () => {
    const backs = document.querySelectorAll('.dlg-backdrop');
    return api && !api.closed && backs.length && backs[backs.length - 1].contains(api.el);
  };
  const onKey = (e) => {
    if (!isTop() || isTypingTarget(e.target) || document.querySelector('.menu')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z' && !e.shiftKey) app.undo();
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) app.redo();
    else if (mod && k === 'd') duplicateFrame(st.frame);
    else if (mod) return;
    else if ((e.key === 'Delete' || e.key === 'Backspace') && e.target.tagName !== 'BUTTON') deleteFrame(st.frame);
    else if (e.key === 'ArrowLeft' && !e.altKey) {
      st.frame = Math.max(0, st.frame - 1);
      refreshFrameParts();
    } else if (e.key === 'ArrowRight' && !e.altKey) {
      st.frame = Math.min(Math.max(0, curList().length - 1), st.frame + 1);
      refreshFrameParts();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  api = openDialog({
    title: `Animations: ${first.name}`,
    width: 980,
    height: 640,
    resizable: true,
    className: 'spr-dlg',
    closeOnBackdrop: false,
    content: root,
    buttons: [{ label: 'Close', primary: true, value: true }],
    onClose: () => {
      openEditors.delete(defId);
      offs.forEach((off) => off());
      document.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(play.raf);
    },
  });
  openEditors.set(defId, api);
  document.addEventListener('keydown', onKey, true);
  setMode('hotspot');
  updatePlayBtn();
  selectAnim(0);
  play.raf = requestAnimationFrame(tick);
  return api;
}

app.provide('openSpriteEditor', openSpriteEditor);

export { openSpriteEditor, importSpriteStrip };
