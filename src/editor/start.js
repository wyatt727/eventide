// Start screen: new project, open a file, play with the sample game, or pick up the autosaved project.
import './styles/views.css';
import { app } from './app.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { openDialog } from './ui/dialogs.js';
import { readAutosave, openProjectFile, loadSample } from './storage.js';
import { WHATS_NEW } from './whats-new.js';

function when(ts) {
  const d = new Date(ts);
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} hour${Math.round(mins / 60) === 1 ? '' : 's'} ago`;
  return d.toLocaleString();
}

async function showStart({ autosave } = {}) {
  const saved = autosave === undefined ? await readAutosave() : autosave;
  let dlg;
  const action = (id, iconName, title, text, run) => h('button', {
    class: 'start-action',
    dataset: { start: id },
    onclick: async () => {
      dlg.close('done');
      try {
        await run();
      } catch (e) {
        app.status(e.message, 'error');
      }
    },
  }, icon(iconName, 26), h('span', null, h('b', null, title), h('span', null, text)));

  const actions = [];
  if (saved && saved.project) {
    const name = saved.project.name || 'Untitled';
    actions.push(action('resume', 'restart', `Continue "${name}"`, `Autosaved ${when(saved.savedAt)}.`, () => {
      app.loadProject(saved.project, { fileName: saved.fileName, origin: saved.origin });
      if (saved.frameIndex) app.setFrame(saved.frameIndex);
      app.dirty = true;
      app.emit('dirty', true);
      app.status(`Continued "${name}" from the browser's autosave`);
    }));
  }
  actions.push(action('sample', 'sparkle', 'Play with the sample game', 'Lantern Hop: a small platformer with a title screen, enemies, a ladder, pickups and a goal. Run it, then open its events.', async () => {
    await loadSample('lantern');
  }));
  actions.push(action('breakout', 'sparkle', 'Second sample: Brick Breaker', 'Loops build the wall, flags make tough bricks, with particles, shake and fades.', async () => {
    await loadSample('breakout');
  }));
  actions.push(action('template', 'frame', 'Start from a template', 'A small working game to build on: title, a level with layers, score, lives and an end screen.', async () => {
    await loadSample('starter');
  }));
  actions.push(action('new', 'new', 'New project', 'An empty 640x480 game with one frame.', () => {
    app.newProject('Untitled');
  }));
  actions.push(action('open', 'open', 'Open a project file...', 'A .eventide.json file you saved before.', () => openProjectFile()));

  dlg = openDialog({
    title: 'Welcome',
    className: 'start-dlg',
    width: 780,
    content: h('div', { class: 'start' },
      h('div', { class: 'start-hero' },
        h('h1', null, h('span', { class: 'brand-mark' }), 'Eventide'),
        h('p', null, 'Make 2D games in your browser. Lay out frames, place objects, then describe what happens in a grid of events: conditions in rows, objects in columns.'),
        h('p', null, 'Runs on Linux, Windows and macOS. Games export as plain HTML.'),
        h('button', { class: 'start-news', dataset: { start: 'news' }, onclick: () => { dlg.close('done'); app.call('openHelp', 'whatsnew'); } }, icon('sparkle', 14), `What's new in ${WHATS_NEW[0].version}`),
        h('div', { class: 'small' }, 'F1 opens the help at any time.')),
      h('div', { class: 'start-actions' }, ...actions)),
    buttons: [],
  });
  return dlg;
}

app.provide('showStart', showStart);
