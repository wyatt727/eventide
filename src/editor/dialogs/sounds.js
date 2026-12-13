// Sound library: list, play, rename and delete project sounds, make synth sounds, import audio files.
// Sounds live in project.assets.sounds as { id, name, kind: 'synth'|'sample', synth: {...}, data }.
// They are part of the undo history, so every change goes through app.commit().
import '../styles/media.css';
import { h, clear, pickFiles, readFileAs, isTypingTarget } from '../dom.js';
import { icon } from '../icons.js';
import { app } from '../app.js';
import { openDialog, promptDialog, confirmDialog } from '../ui/dialogs.js';
import { AudioEngine } from '../../runtime/audio.js';
import { newSoundAsset, eventHolders } from '../../runtime/project.js';
import { walkEvents } from '../../runtime/util.js';

const AUDIO_ACCEPT = 'audio/*,.mp3,.ogg,.oga,.wav,.m4a,.aac,.flac,.webm,.opus';
const BIG_FILE = 3 * 1024 * 1024;
const WAVES = [['square', 'Square'], ['triangle', 'Triangle'], ['sine', 'Sine'], ['sawtooth', 'Saw']];
const DEFAULT_SYNTH = { wave: 'square', freq: 440, freqEnd: 880, duration: 0.15, volume: 0.4, noise: false };

// Original starting points for the synth editor.
const PRESETS = [
  { name: 'Blip', synth: { wave: 'square', freq: 880, freqEnd: 0, duration: 0.06, volume: 0.3, noise: false } },
  { name: 'Coin', synth: { wave: 'square', freq: 988, freqEnd: 1976, duration: 0.12, volume: 0.25, noise: false } },
  { name: 'Jump', synth: { wave: 'square', freq: 300, freqEnd: 720, duration: 0.18, volume: 0.3, noise: false } },
  { name: 'Hurt', synth: { wave: 'sawtooth', freq: 420, freqEnd: 110, duration: 0.25, volume: 0.35, noise: false } },
  { name: 'Blast', synth: { wave: 'square', freq: 1400, freqEnd: 0, duration: 0.45, volume: 0.5, noise: true } },
  { name: 'Zap', synth: { wave: 'sawtooth', freq: 1700, freqEnd: 180, duration: 0.14, volume: 0.28, noise: false } },
  { name: 'Power-up', synth: { wave: 'triangle', freq: 262, freqEnd: 1047, duration: 0.5, volume: 0.35, noise: false } },
  { name: 'Thud', synth: { wave: 'sine', freq: 160, freqEnd: 50, duration: 0.2, volume: 0.6, noise: false } },
];

const engine = new AudioEngine({ assets: { sounds: {} } });
const durations = new Map(); // sample sound id -> seconds (read from the file's metadata)

function playSound(id) {
  if (!app.project) return;
  engine.project = app.project;
  engine.stopAll();
  engine.play(id);
}

function playSynth(synth) {
  engine.stopAll();
  engine.playSynth(synth);
}

function sounds() {
  return app.project ? Object.values(app.project.assets.sounds || {}) : [];
}

function fmtSeconds(s) {
  if (!Number.isFinite(s)) return '';
  return s < 10 ? `${s.toFixed(2)} s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}

function dataBytes(data) {
  const i = data ? data.indexOf(',') : -1;
  return i < 0 ? 0 : Math.floor(((data.length - i - 1) * 3) / 4);
}

function fmtBytes(n) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Read a sample's length once; calls back when it is known. */
function sampleDuration(snd, onReady) {
  if (durations.has(snd.id)) return durations.get(snd.id);
  durations.set(snd.id, null);
  const a = new Audio();
  a.preload = 'metadata';
  a.onloadedmetadata = () => {
    durations.set(snd.id, a.duration);
    onReady();
  };
  a.onerror = () => {
    durations.set(snd.id, NaN);
    onReady();
  };
  a.src = snd.data;
  return null;
}

/** Where a sound is used: the number of conditions/actions in all frames that name it. */
export function soundUsage(id, project = app.project) {
  const out = { count: 0, frames: [] };
  if (!project) return out;
  const hit = (v) => v === id || (Array.isArray(v) && v.includes(id));
  for (const { kind, holder, events } of eventHolders(project)) {
    const f = kind === 'frame' ? holder : { name: `${holder.name} events` };
    let n = 0;
    walkEvents(events, (item) => {
      for (const c of [...(item.conditions || []), ...(item.actions || [])]) {
        if (c.params && Object.values(c.params).some(hit)) n++;
      }
    });
    if (n) {
      out.count += n;
      out.frames.push(f.name);
    }
  }
  return out;
}

function uniqueSoundName(base, except = null) {
  const names = new Set(sounds().filter((s) => s.id !== except).map((s) => s.name.toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  let n = 2;
  while (names.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}`;
}

// ---------------------------------------------------------------- actions
async function importAudioFiles() {
  const files = await pickFiles({ accept: AUDIO_ACCEPT, multiple: true });
  const added = [];
  for (const file of files || []) {
    const okType = (file.type && file.type.startsWith('audio/')) || /\.(mp3|ogg|oga|wav|m4a|aac|flac|webm|opus)$/i.test(file.name);
    if (!okType) {
      app.status(`${file.name} is not an audio file`, 'error');
      continue;
    }
    if (file.size > BIG_FILE && !(await confirmDialog(`"${file.name}" is ${fmtBytes(file.size)}. Big sounds make the project file and the exported game larger and slower to load. Import it anyway?`, { title: 'Large sound file', okLabel: 'Import' }))) continue;
    let data;
    try {
      data = await readFileAs(file, 'dataURL');
    } catch {
      app.status(`Could not read ${file.name}`, 'error');
      continue;
    }
    const snd = newSoundAsset(uniqueSoundName(file.name.replace(/\.[^.]+$/, '') || 'Sound'), 'sample', { data });
    app.commit('Import sound', (p) => {
      p.assets.sounds[snd.id] = snd;
    });
    added.push(snd.id);
  }
  if (added.length) app.status(`Imported ${added.length} sound${added.length === 1 ? '' : 's'}`);
  return added;
}

async function renameSound(id) {
  const snd = app.project.assets.sounds[id];
  if (!snd) return;
  const name = await promptDialog('Rename sound', {
    label: 'Sound name',
    value: snd.name,
    validate: (v) => (!v.trim() ? 'Please type a name.' : sounds().some((s) => s.id !== id && s.name.toLowerCase() === v.trim().toLowerCase()) ? 'Another sound already has that name.' : null),
  });
  if (name === null || name.trim() === snd.name) return;
  app.commit('Rename sound', (p) => {
    p.assets.sounds[id].name = name.trim();
  });
}

async function deleteSound(id) {
  const snd = app.project.assets.sounds[id];
  if (!snd) return false;
  const use = soundUsage(id);
  const msg = use.count
    ? `"${snd.name}" is used by ${use.count} event line${use.count === 1 ? '' : 's'} (in ${use.frames.join(', ')}). Those lines will play nothing until you choose another sound. Delete it anyway? You can undo this.`
    : `Delete the sound "${snd.name}"? You can undo this.`;
  if (!(await confirmDialog(msg, { title: 'Delete sound', okLabel: 'Delete', danger: true }))) return false;
  app.commit('Delete sound', (p) => {
    delete p.assets.sounds[id];
  });
  return true;
}

// ---------------------------------------------------------------- synth editor
const logFreq = { min: 20, max: 8000 };
const toSlider = (f) => Math.round((Math.log(Math.max(logFreq.min, f) / logFreq.min) / Math.log(logFreq.max / logFreq.min)) * 1000);
const fromSlider = (v) => Math.round(logFreq.min * (logFreq.max / logFreq.min) ** (v / 1000));

/** Edit (or create, when `id` is null) a synth sound. Resolves to the sound id or null. */
async function openSynthEditor(id = null) {
  const existing = id ? app.project.assets.sounds[id] : null;
  const work = {
    name: existing ? existing.name : uniqueSoundName('Synth sound'),
    synth: { ...DEFAULT_SYNTH, ...((existing && existing.synth) || {}) },
  };
  let slide = !!work.synth.freqEnd;
  let lastEnd = work.synth.freqEnd || work.synth.freq * 2;
  let auto = true;

  const nameIn = h('input', { class: 'input', type: 'text', value: work.name, 'aria-label': 'Sound name' });
  const waveBtns = WAVES.map(([v, label]) => h('button', { class: 'btn small', dataset: { wave: v }, onclick: () => { work.synth.wave = v; changed(); } }, label));
  const noiseIn = h('input', { type: 'checkbox', onchange: (e) => { work.synth.noise = e.target.checked; changed(); } });
  const slideIn = h('input', { type: 'checkbox', onchange: (e) => { slide = e.target.checked; changed(); } });

  // A slider with a number box next to it.
  const control = (label, { min, max, step, toS = (v) => v, fromS = (v) => v, sMin = min, sMax = max, sStep = step, unit, get, set }) => {
    const range = h('input', { type: 'range', min: sMin, max: sMax, step: sStep, class: 'snd-range', 'aria-label': label });
    const num = h('input', { class: 'input num', type: 'number', min, max, step, 'aria-label': label });
    const row = h('div', { class: 'snd-control' }, h('span', { class: 'field-label' }, label), range, num, h('span', { class: 'muted small snd-unit' }, unit));
    range.addEventListener('input', () => { set(fromS(Number(range.value))); changed({ quiet: true }); });
    range.addEventListener('change', () => changed());
    num.addEventListener('change', () => {
      const v = Math.max(min, Math.min(max, Number(num.value) || min));
      set(v);
      changed();
    });
    row.sync = () => {
      const v = get();
      range.value = toS(v);
      if (document.activeElement !== num) num.value = v;
    };
    return row;
  };
  const freqRow = control('Start pitch', { min: 20, max: 8000, step: 1, sMin: 0, sMax: 1000, sStep: 1, toS: toSlider, fromS: fromSlider, unit: 'Hz', get: () => work.synth.freq, set: (v) => { work.synth.freq = Math.round(v); } });
  const endRow = control('End pitch', { min: 20, max: 8000, step: 1, sMin: 0, sMax: 1000, sStep: 1, toS: toSlider, fromS: fromSlider, unit: 'Hz', get: () => work.synth.freqEnd || lastEnd, set: (v) => { lastEnd = Math.round(v); work.synth.freqEnd = lastEnd; } });
  const durRow = control('Length', { min: 0.02, max: 3, step: 0.01, unit: 'seconds', get: () => work.synth.duration, set: (v) => { work.synth.duration = Math.round(v * 100) / 100; } });
  const volRow = control('Volume', { min: 0, max: 1, step: 0.01, unit: '0 to 1', get: () => work.synth.volume, set: (v) => { work.synth.volume = Math.round(v * 100) / 100; } });
  const freqLabel = freqRow.querySelector('.field-label');

  const autoIn = h('input', { type: 'checkbox', checked: true, onchange: (e) => { auto = e.target.checked; } });
  const presets = h('div', { class: 'snd-presets' },
    PRESETS.map((p) => h('button', { class: 'btn small', onclick: () => { Object.assign(work.synth, p.synth); slide = !!p.synth.freqEnd; if (slide) lastEnd = p.synth.freqEnd; changed(); } }, p.name)),
    h('button', { class: 'btn small', title: 'Make up a random sound', onclick: () => { randomize(); changed(); } }, icon('sparkle', 14), 'Random'));

  function randomize() {
    const r = (a, b) => a + Math.random() * (b - a);
    const s = work.synth;
    s.wave = WAVES[Math.floor(Math.random() * WAVES.length)][0];
    s.noise = Math.random() < 0.18;
    s.freq = Math.round(fromSlider(r(250, 900)));
    slide = Math.random() < 0.75;
    lastEnd = Math.round(fromSlider(r(150, 950)));
    s.freqEnd = slide ? lastEnd : 0;
    s.duration = Math.round(r(0.05, 0.6) * 100) / 100;
    s.volume = Math.round(r(0.2, 0.5) * 100) / 100;
  }

  function changed({ quiet = false } = {}) {
    if (!slide) work.synth.freqEnd = 0;
    else if (!work.synth.freqEnd) work.synth.freqEnd = lastEnd;
    waveBtns.forEach((b) => b.classList.toggle('on', b.dataset.wave === work.synth.wave));
    for (const b of waveBtns) b.disabled = work.synth.noise;
    noiseIn.checked = !!work.synth.noise;
    slideIn.checked = slide;
    slideIn.disabled = !!work.synth.noise;
    endRow.classList.toggle('hidden', !slide || !!work.synth.noise);
    freqLabel.textContent = work.synth.noise ? 'Brightness' : 'Start pitch';
    [freqRow, endRow, durRow, volRow].forEach((r) => r.sync());
    if (!quiet && auto) playSynth(work.synth);
  }

  const content = h('div', { class: 'snd-synth no-enter' },
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), nameIn),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Start from'), presets),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Wave'), h('div', { class: 'row' }, ...waveBtns)),
    h('label', { class: 'field field-bool' }, noiseIn, h('span', null, 'Noise (hiss, explosions)'),
      h('span', { class: 'hint' }, 'Noise ignores the wave; the pitch slider sets how bright it sounds.')),
    freqRow,
    h('label', { class: 'field field-bool' }, slideIn, h('span', null, 'Slide to another pitch')),
    endRow,
    durRow,
    volRow,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => playSynth(work.synth) }, icon('play', 14), 'Play'),
      h('label', { class: 'field field-bool' }, autoIn, h('span', null, 'Play after every change'))));

  changed({ quiet: true });
  const result = await openDialog({
    title: existing ? `Edit sound: ${existing.name}` : 'New synth sound',
    width: 520,
    className: 'snd-synth-dlg',
    content,
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: existing ? 'Save' : 'Add sound',
        primary: true,
        onClick: () => {
          const name = nameIn.value.trim();
          if (!name) {
            nameIn.focus();
            app.status('Please give the sound a name', 'warn');
            return false;
          }
          return { name, synth: { ...work.synth, freqEnd: slide && !work.synth.noise ? work.synth.freqEnd : 0 } };
        },
      },
    ],
    onClose: () => engine.stopAll(),
  }).result;
  if (!result || !app.project) return null;
  if (existing && app.project.assets.sounds[existing.id]) {
    app.commit('Edit sound', (p) => {
      const s = p.assets.sounds[existing.id];
      s.name = result.name;
      s.synth = result.synth;
    });
    return existing.id;
  }
  const snd = newSoundAsset(uniqueSoundName(result.name), 'synth', { synth: result.synth });
  app.commit('Add sound', (p) => {
    p.assets.sounds[snd.id] = snd;
  });
  return snd.id;
}

// ---------------------------------------------------------------- library window
let libraryApi = null;

function openLibrary({ pick = false, current = null } = {}) {
  if (!app.project) return Promise.resolve(null);
  if (!pick && libraryApi && !libraryApi.closed) return libraryApi.result;
  let selected = current && app.project.assets.sounds[current] ? current : null;
  let api = null;

  const tbody = h('tbody');
  const table = h('table', { class: 'table snd-table' },
    h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Name'), h('th', null, 'Kind'), h('th', null, 'Length'), h('th', null, 'Used'), h('th', null, ''))),
    tbody);
  const empty = h('div', { class: 'empty-note' }, 'No sounds yet. Make a synth sound or import an audio file (.wav, .mp3, .ogg).');
  const count = h('span', { class: 'muted small' });

  const bar = h('div', { class: 'row snd-bar' },
    h('button', { class: 'btn small', onclick: async () => { const id = await openSynthEditor(null); if (id) { selected = id; render(); } } }, icon('sparkle', 14), 'New synth sound'),
    h('button', { class: 'btn small', onclick: async () => { const ids = await importAudioFiles(); if (ids.length) { selected = ids[ids.length - 1]; render(); } } }, icon('folder', 14), 'Import audio file...'),
    h('span', { class: 'spacer' }),
    count,
    h('button', { class: 'icon-btn', title: 'Stop all sounds', 'aria-label': 'Stop all sounds', onclick: () => engine.stopAll() }, icon('stop', 16)));

  const list = h('div', { class: 'snd-list' }, table, empty);

  function lengthOf(s) {
    if (s.kind === 'sample') {
      if (!s.data) return 'no file';
      const d = sampleDuration(s, () => render());
      return d === null ? '...' : Number.isNaN(d) ? '?' : fmtSeconds(d);
    }
    return fmtSeconds(Number((s.synth && s.synth.duration) || 0.15));
  }

  function render() {
    if (!app.project) return;
    clear(tbody);
    const all = sounds().sort((a, b) => a.name.localeCompare(b.name));
    if (selected && !app.project.assets.sounds[selected]) selected = null;
    empty.classList.toggle('hidden', all.length > 0);
    table.classList.toggle('hidden', !all.length);
    count.textContent = all.length ? `${all.length} sound${all.length === 1 ? '' : 's'}` : '';
    for (const s of all) {
      const use = soundUsage(s.id);
      const kind = s.kind === 'sample' ? `File${s.data ? `, ${fmtBytes(dataBytes(s.data))}` : ''}` : `Synth, ${s.synth && s.synth.noise ? 'noise' : (s.synth && s.synth.wave) || 'square'}`;
      const actions = h('td', { class: 'snd-actions' },
        s.kind !== 'sample' ? h('button', { class: 'icon-btn', title: 'Edit the synth settings', 'aria-label': `Edit ${s.name}`, onclick: (e) => { e.stopPropagation(); openSynthEditor(s.id); } }, icon('pencil', 15)) : null,
        h('button', { class: 'icon-btn', title: 'Rename', 'aria-label': `Rename ${s.name}`, onclick: (e) => { e.stopPropagation(); renameSound(s.id); } }, icon('text', 15)),
        h('button', { class: 'icon-btn', title: 'Delete', 'aria-label': `Delete ${s.name}`, onclick: (e) => { e.stopPropagation(); deleteSound(s.id); } }, icon('trash', 15)));
      const tr = h('tr', {
        class: ['snd-row', s.id === selected && 'selected'],
        onclick: () => {
          selected = s.id;
          for (const r of tbody.children) r.classList.toggle('selected', r.dataset.id === s.id);
          updateButtons();
        },
        ondblclick: () => {
          if (pick) api.close(s.id);
          else playSound(s.id);
        },
      },
      h('td', { class: 'snd-play-cell' }, h('button', { class: 'icon-btn', title: 'Play', 'aria-label': `Play ${s.name}`, onclick: (e) => { e.stopPropagation(); playSound(s.id); } }, icon('play', 15))),
      h('td', { class: 'snd-name' }, s.name),
      h('td', { class: 'muted small' }, kind),
      h('td', { class: 'muted small' }, lengthOf(s)),
      h('td', { class: 'muted small', title: use.count ? `Used in ${use.frames.join(', ')}` : 'Not used by any event' }, use.count ? String(use.count) : '-'),
      actions);
      tr.dataset.id = s.id;
      tbody.appendChild(tr);
    }
    updateButtons();
  }

  function updateButtons() {
    if (!pick || !api) return;
    const b = api.foot.querySelector('[data-id="choose"]');
    if (b) b.disabled = !selected;
  }

  const off = [
    app.on('project', () => render()),
    app.on('load', () => api && api.close(pick ? null : undefined)),
  ];
  const onKey = (e) => {
    const backs = document.querySelectorAll('.dlg-backdrop');
    if (!api || api.closed || !backs.length || !backs[backs.length - 1].contains(api.el) || isTypingTarget(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z' && !e.shiftKey) app.undo();
    else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) app.redo();
    else if (!mod && e.key === ' ' && selected && e.target.tagName !== 'BUTTON') playSound(selected);
    else if (!mod && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const ids = [...tbody.children].map((r) => r.dataset.id);
      if (!ids.length) return;
      const i = ids.indexOf(selected);
      selected = ids[Math.max(0, Math.min(ids.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))];
      for (const r of tbody.children) r.classList.toggle('selected', r.dataset.id === selected);
      updateButtons();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  api = openDialog({
    title: pick ? 'Choose a sound' : 'Sounds',
    width: 680,
    height: 480,
    resizable: true,
    className: 'snd-dlg',
    // In pick mode Enter chooses the selected sound; otherwise Enter in the list does nothing.
    content: h('div', { class: ['snd', !pick && 'no-enter'] }, bar, list,
      h('div', { class: 'hint snd-hint' }, pick ? 'Double-click a sound to choose it. Space plays the selected sound.' : 'Sounds play from events with "Play a sound". Space plays the selected sound.')),
    buttons: pick
      ? [{ label: 'Cancel', value: null }, { label: 'Choose', primary: true, id: 'choose', disabled: !selected, onClick: () => selected || false }]
      : [{ label: 'Close', primary: true }],
    onClose: () => {
      off.forEach((f) => f());
      document.removeEventListener('keydown', onKey, true);
      engine.stopAll();
      if (!pick) libraryApi = null;
    },
  });
  if (!pick) libraryApi = api;
  document.addEventListener('keydown', onKey, true);
  render();
  const sel = tbody.querySelector('tr.selected');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
  return api.result.then((v) => (pick ? v || null : undefined));
}

// ---------------------------------------------------------------- services
function openSoundLibrary() {
  return openLibrary({ pick: false });
}

function pickSound(currentId = null) {
  return openLibrary({ pick: true, current: currentId });
}

app.provide('openSoundLibrary', openSoundLibrary);
app.provide('pickSound', pickSound);
app.provide('playSound', playSound);

export { openSoundLibrary, pickSound, openSynthEditor, playSound };
