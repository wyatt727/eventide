// The preview window: runs the application (or one frame) in a dialog with pause, step, restart, mute,
// a watch panel (frame, fps, objects, global values) and the runtime log.
import './styles/views.css';
import { app } from './app.js';
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { openDialog } from './ui/dialogs.js';
import { createPlayer } from '../runtime/player.js';
import { createTouchControls, wantsTouchControls } from '../runtime/touch-controls.js';
import { formatNumber } from '../runtime/index.js';

let current = null;

/** Phone-sized window (narrow, or a short landscape phone): the preview fills the screen. */
const isCompact = () => !!(window.matchMedia && window.matchMedia('(max-width: 900px), (max-height: 500px)').matches);

async function preview(frameIndex = null) {
  if (!app.project) return;
  if (current) current.close();
  const project = app.project;
  const startFrame = frameIndex === null || frameIndex === undefined ? 0 : frameIndex;
  const singleFrame = frameIndex !== null && frameIndex !== undefined;
  const W = project.settings.width;
  const H = project.settings.height;

  const touchUI = wantsTouchControls();
  const compact = isCompact();
  // The game canvas lives in its own box so on-screen controls can sit under it (portrait) or over it.
  const gameBox = h('div', { class: 'preview-game' });
  const stage = h('div', { class: ['preview-stage', touchUI && 'touch-ui'], tabIndex: -1, dataset: { noLongpress: '' } }, gameBox);
  const endedNote = h('div', { class: 'preview-ended hidden' });
  stage.appendChild(endedNote);
  const statusEl = h('span', { class: 'preview-status' }, 'Starting...');
  const watch = h('div', { class: 'preview-watch' });
  const logEl = h('div', { class: 'preview-log', 'aria-live': 'polite' });
  const debug = h('div', { class: ['preview-debug', (compact || localStorage.getItem('eventide.preview.debug') === '0') && 'closed'] }, watch, logEl);
  let player = null;
  let pad = null; // on-screen touch controls
  let muted = localStorage.getItem('eventide.preview.muted') === '1';
  let paused = false;
  let logCount = 0;

  let errorCount = 0;
  const addLog = (level, msg) => {
    logCount++;
    if (level === 'error') noteError();
    if (logEl.childNodes.length > 300) logEl.firstChild.remove();
    logEl.appendChild(h('div', { class: ['line', level] }, `${level === 'error' ? 'x ' : '> '}${msg}`));
    logEl.scrollTop = logEl.scrollHeight;
  };

  const pauseBtn = h('button', { class: 'icon-btn', title: 'Pause (P)', 'aria-label': 'Pause', dataset: { act: 'pause' }, onclick: () => togglePause() }, icon('pause', 16));
  const stepBtn = h('button', { class: 'icon-btn', title: 'Advance one step while paused (N)', 'aria-label': 'Step', disabled: true, dataset: { act: 'step' }, onclick: () => { if (player && paused) { player.stepOnce(); updateWatch(); } } }, icon('step', 16));
  const muteBtn = h('button', { class: ['icon-btn', muted && 'on'], title: 'Sound on/off (M)', 'aria-label': 'Mute', dataset: { act: 'mute' }, onclick: () => toggleMute() }, icon(muted ? 'mute' : 'sound', 16));
  const debugBtn = h('button', { class: ['icon-btn', !debug.classList.contains('closed') && 'on'], title: 'Show the watch and log panel', 'aria-label': 'Debug panel', onclick: () => {
    debug.classList.toggle('closed');
    debugBtn.classList.toggle('on', !debug.classList.contains('closed'));
    if (!compact) localStorage.setItem('eventide.preview.debug', debug.classList.contains('closed') ? '0' : '1');
  } }, icon('list', 16));
  debugBtn.dataset.act = 'debug';
  const errBadge = h('span', { class: 'err-badge hidden', 'aria-hidden': 'true' });
  debugBtn.appendChild(errBadge);
  // Errors show as a count on the log button; on a big screen the first one also opens the log.
  function noteError() {
    errorCount++;
    errBadge.textContent = errorCount > 99 ? '99+' : String(errorCount);
    errBadge.classList.remove('hidden');
    debugBtn.title = `${errorCount} error${errorCount === 1 ? '' : 's'} in the events: show the log`;
    debugBtn.setAttribute('aria-label', `Debug panel, ${errorCount} error${errorCount === 1 ? '' : 's'}`);
    if (errorCount === 1 && !compact && debug.classList.contains('closed')) {
      debug.classList.remove('closed');
      debugBtn.classList.add('on');
    }
  }
  const padBtn = h('button', { class: ['icon-btn', touchUI && 'on'], title: 'On-screen controls (pad and buttons for touch screens)', 'aria-label': 'On-screen controls', 'aria-pressed': touchUI ? 'true' : 'false', dataset: { act: 'touch' }, onclick: () => togglePad() }, icon('gamepad', 16));
  const canFullscreen = !!(document.fullscreenEnabled && HTMLElement.prototype.requestFullscreen);
  const fullBtn = canFullscreen ? h('button', { class: 'icon-btn', title: 'Full screen', 'aria-label': 'Full screen', dataset: { act: 'fullscreen' }, onclick: () => toggleFullscreen() }, icon('fullscreen', 16)) : null;

  function togglePad(show) {
    if (!player) return;
    if (!pad) {
      pad = createTouchControls(player, { parent: stage, className: 'etc-auto' });
      if (!pad) {
        app.status('This game does not use any keys, so there are no on-screen buttons. Tap the game to click it.', 'warn');
        padBtn.disabled = true;
        return;
      }
      pad.setVisible(false);
    }
    const v = show === undefined ? !pad.visible() : !!show;
    pad.setVisible(v);
    stage.classList.toggle('pad-on', v);
    padBtn.classList.toggle('on', v);
    padBtn.setAttribute('aria-pressed', v ? 'true' : 'false');
    if (player) player.fit();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else dlg.el.requestFullscreen().catch(() => app.status('This browser would not go full screen', 'warn'));
  }

  function togglePause() {
    if (!player) return;
    paused = !paused;
    if (paused) player.pause();
    else player.resume();
    clear(pauseBtn);
    pauseBtn.appendChild(icon(paused ? 'play' : 'pause', 16));
    pauseBtn.title = paused ? 'Resume (P)' : 'Pause (P)';
    stepBtn.disabled = !paused;
    if (!paused) player.canvas.focus();
  }

  function toggleMute() {
    muted = !muted;
    localStorage.setItem('eventide.preview.muted', muted ? '1' : '0');
    if (player) player.audio.setMuted(muted);
    muteBtn.classList.toggle('on', muted);
    clear(muteBtn);
    muteBtn.appendChild(icon(muted ? 'mute' : 'sound', 16));
  }

  const restart = () => {
    if (!player) return;
    endedNote.classList.add('hidden');
    player.restart(startFrame);
    if (paused) togglePause();
    player.canvas.focus();
    addLog('info', 'Restarted');
  };

  const tools = h('div', { class: 'preview-tools' },
    h('button', { class: 'icon-btn', title: 'Restart (R)', 'aria-label': 'Restart', dataset: { act: 'restart' }, onclick: restart }, icon('restart', 16)),
    pauseBtn, stepBtn, h('span', { class: 'sep' }), muteBtn, debugBtn, padBtn, fullBtn, h('span', { class: 'sep' }), statusEl,
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted small preview-hint' }, touchUI ? 'Use the on-screen pad and buttons, or tap the game.' : 'Click the game to give it the keyboard.'));

  const dlg = openDialog({
    title: singleFrame ? `Test frame: ${project.frames[startFrame] ? project.frames[startFrame].name : ''}` : `Run: ${project.name}`,
    className: ['preview-dlg', compact && 'dlg-full'].filter(Boolean).join(' '),
    width: Math.min(window.innerWidth - 40, Math.max(520, W * (W <= 400 ? 2 : 1) + 2)),
    height: Math.min(window.innerHeight - 40, Math.max(380, H * (W <= 400 ? 2 : 1) + 44 + 40 + 150)),
    resizable: true,
    closeOnBackdrop: false,
    // Escape belongs to the game while it has the keyboard; click outside the game (or the X) to close.
    ignoreEscape: (e) => !!(player && e.target === player.canvas && !paused),
    content: h('div', { style: { display: 'contents' } }, tools, stage, debug),
    buttons: [],
    onClose: () => {
      if (pad) pad.destroy();
      pad = null;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      if (player) player.destroy();
      player = null;
      document.body.classList.remove('previewing');
      if (current && current.dlg === dlg) current = null;
      window.__eventidePlayer = null;
      clearInterval(timer);
    },
  });
  dlg.el.dataset.preview = singleFrame ? 'frame' : 'app';
  document.body.classList.add('previewing');
  current = { dlg, close: () => dlg.close() };

  // Keyboard shortcuts for the preview tools, only while the game itself does not use them.
  const onToolKey = (e) => {
    if (!player || e.target.closest('input,textarea,select')) return;
    if (e.target === player.canvas && !paused) return; // the game has the keyboard
    if (e.key === 'p' || e.key === 'P') togglePause();
    else if (e.key === 'n' || e.key === 'N') stepBtn.click();
    else if (e.key === 'r' || e.key === 'R') restart();
    else if (e.key === 'm' || e.key === 'M') toggleMute();
  };
  dlg.el.addEventListener('keydown', onToolKey);

  function updateWatch() {
    if (!player || !player.rt) return;
    const rt = player.rt;
    statusEl.textContent = `${rt.frame ? rt.frame.name : '-'}  |  ${paused ? 'paused' : `${player.fps} fps`}  |  ${rt.instances ? rt.instances.length : 0} objects  |  ${(rt.time || 0).toFixed(1)} s`;
    clear(watch);
    const kv = (k, v) => watch.appendChild(h('div', { class: 'kv' }, h('span', { class: 'k' }, k), h('span', null, v)));
    kv('Frame', `${rt.frameIndex + 1}. ${rt.frame ? rt.frame.name : ''}`);
    kv('Frame timer', `${(rt.time || 0).toFixed(2)} s`);
    kv('Camera', `${Math.round(rt.camera.x)}, ${Math.round(rt.camera.y)}`);
    kv('Mouse', `${Math.round(rt.input.mouse.x)}, ${Math.round(rt.input.mouse.y)}`);
    for (const g of rt.project.globals.values || []) kv(`Global ${g.name}`, formatNumber(rt.getGlobal(g.name)));
    for (const g of rt.project.globals.strings || []) kv(`Global text ${g.name}`, JSON.stringify(rt.getGlobalString(g.name)));
    const counts = new Map();
    for (const inst of rt.instances || []) counts.set(inst.def.name, (counts.get(inst.def.name) || 0) + 1);
    for (const [name, n] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) kv(name, `${n}`);
  }
  const timer = setInterval(() => {
    if (!dlg.closed && !debug.classList.contains('closed')) updateWatch();
    else if (!dlg.closed && player && player.rt) statusEl.textContent = `${player.rt.frame ? player.rt.frame.name : '-'}  |  ${paused ? 'paused' : `${player.fps} fps`}`;
  }, 250);

  try {
    player = await createPlayer(gameBox, project, {
      startFrame,
      onLog: (level, msg) => addLog(level, msg),
      onEnd: () => {
        endedNote.textContent = 'The application ended. Press Restart to play again.';
        endedNote.classList.remove('hidden');
        addLog('info', 'The application ended');
      },
      onFrameChange: (f) => addLog('info', `Frame: ${f.name}`),
      captureKeys: () => !dlg.closed,
    });
  } catch (e) {
    addLog('error', `Could not start: ${e.message}`);
    console.error(e);
    return dlg;
  }
  if (dlg.closed) {
    player.destroy();
    return dlg;
  }
  window.__eventidePlayer = player;
  if (touchUI) togglePad(true);
  player.audio.setMuted(muted);
  player.canvas.focus();
  dlg.el.dataset.running = '1';
  addLog('info', singleFrame ? `Testing "${project.frames[startFrame].name}"` : `Running "${project.name}"`);
  updateWatch();
  return dlg;
}

app.provide('preview', preview);
app.provide('closePreview', () => current && current.close());
