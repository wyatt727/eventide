// Editor entry point: loads preferences, registers the core commands, imports every view/panel/dialog module
// (each registers itself), builds the window and shows the start screen.
import './styles/base.css';
import { ALIGN_MODES } from './frame-align.js';
import { app } from './app.js';
import { prefs, loadPrefs, setPref, resetLayout, savePrefs } from './prefs.js';
import { initAutosave, saveProject, saveProjectAs, openProjectFile, loadSample, readAutosave } from './storage.js';
import './cloud.js';
import { buildShell, cmd, hidePanel, panelVisible, renderDocks, remountDocks } from './ui/layout.js';
import { confirmDialog } from './ui/dialogs.js';
import { registry, newProject } from '../runtime/index.js';
import { makeExtensionApi, loadExtensions } from '../runtime/extensions.js';

// Views, panels and dialogs register themselves when imported.
import './views/storyboard.js';
import './views/frame-editor.js';
import './views/event-grid.js';
import './views/event-list.js';
import './panels/workspace.js';
import './panels/library.js';
import './panels/properties.js';
import './panels/layers.js';
import './dialogs/sprite-editor.js';
import './dialogs/pixel-editor.js';
import './dialogs/sounds.js';
import './dialogs/settings.js';
import './dialogs/globals.js';
import './dialogs/object-groups.js';
import './dialogs/gamepad-tester.js';
import './dialogs/extensions.js';
import './dialogs/grid-copies.js';
import './events/sheet.js';
import './templates/ui.js';
import './preview.js';
import './export.js';
import './start.js';
import './help.js';
// Phone and tablet layout rules come last so they win over the desktop styles above.
import './styles/mobile.css';
import { installTouchSupport } from './touch.js';

loadPrefs();

// The documented extension API is available to the page as window.Eventide (see docs/EXTENSIONS.md).
window.Eventide = { ...makeExtensionApi(), app, registry };

// ---------------------------------------------------------------- core commands
const hasProject = () => !!app.project;
const C = (def) => app.registerCommand(def);

async function guardUnsaved(action) {
  if (!app.dirty) return true;
  return confirmDialog(`The open project has unsaved changes (they are also kept in the browser's autosave until you ${action}). Continue?`, {
    title: 'Unsaved changes', okLabel: 'Continue',
  });
}

C({ id: 'new', label: 'New project', icon: 'new', keys: 'Ctrl+Alt+N', run: async () => {
  if (!(await guardUnsaved('replace it'))) return;
  app.newProject('Untitled');
  app.status('New project');
} });
C({ id: 'open', label: 'Open project...', icon: 'open', keys: 'Ctrl+O', run: async () => {
  if (!(await guardUnsaved('replace it'))) return;
  await openProjectFile();
} });
const sampleCommand = (id, label, which, icon = 'sparkle') => C({ id, label, icon, run: async () => {
  if (!(await guardUnsaved('replace it'))) return;
  try {
    await loadSample(which);
  } catch (e) {
    app.status(e.message, 'error');
  }
} });
sampleCommand('loadSample', 'Open the sample game (Lantern Hop)', 'lantern');
sampleCommand('loadSampleBreakout', 'Open the second sample (Brick Breaker)', 'breakout');
sampleCommand('newFromTemplate', 'New from the starter template', 'starter', 'frame');
C({ id: 'save', label: 'Save', icon: 'save', keys: 'Ctrl+S', enabled: hasProject, run: () => saveProject() });
C({ id: 'saveAs', label: 'Save as (download a copy)', icon: 'save', keys: 'Ctrl+Shift+S', enabled: hasProject, run: () => saveProjectAs() });
C({ id: 'export', label: 'Export as HTML game (.zip)...', icon: 'export', keys: 'Ctrl+Shift+E', enabled: hasProject, run: () => app.call('exportHtml') });
C({ id: 'undo', label: 'Undo', icon: 'undo', keys: 'Ctrl+Z', enabled: () => app.canUndo, run: () => app.undo() });
C({ id: 'redo', label: 'Redo', icon: 'redo', keys: 'Ctrl+Y', enabled: () => app.canRedo, run: () => app.redo() });
C({ id: 'redoAlt', label: 'Redo (second shortcut)', keys: 'Ctrl+Shift+Z', enabled: () => app.canRedo, run: () => app.redo(), hiddenInMenus: true });

// Clipboard and selection commands are handled by the active view (frame editor, event editor...).
const viewOnly = (label) => () => app.status(`${label} is not available here`);
C({ id: 'cut', label: 'Cut', icon: 'cut', keys: 'Ctrl+X', enabled: hasProject, run: viewOnly('Cut') });
C({ id: 'copy', label: 'Copy', icon: 'copy', keys: 'Ctrl+C', enabled: hasProject, run: viewOnly('Copy') });
C({ id: 'paste', label: 'Paste', icon: 'paste', keys: 'Ctrl+V', enabled: hasProject, run: viewOnly('Paste') });
C({ id: 'duplicate', label: 'Duplicate', icon: 'copy', keys: 'Ctrl+D', enabled: hasProject, run: viewOnly('Duplicate') });
C({ id: 'duplicateGrid', label: 'Duplicate in a grid...', icon: 'copy', keys: 'Ctrl+Shift+D', enabled: hasProject, run: viewOnly('Duplicate in a grid (select objects in the Frame editor)') });
C({ id: 'delete', label: 'Delete', icon: 'trash', keys: 'Delete', enabled: hasProject, run: viewOnly('Delete') });
C({ id: 'selectAll', label: 'Select all', keys: 'Ctrl+A', enabled: hasProject, run: viewOnly('Select all') });
C({ id: 'rename', label: 'Rename', keys: 'F2', enabled: hasProject, run: viewOnly('Rename') });
C({ id: 'align', label: 'Align', enabled: hasProject, run: viewOnly('Align (open the Frame editor and select objects)') });

C({ id: 'runApp', label: 'Run the application', icon: 'play', keys: 'F8', enabled: hasProject, run: () => app.call('preview', null) });
C({ id: 'runFrame', label: 'Run this frame', icon: 'playFrame', keys: 'F7', enabled: hasProject, run: () => app.call('preview', app.frameIndex) });

C({ id: 'viewStoryboard', label: 'Storyboard', icon: 'storyboard', keys: 'Ctrl+Alt+1', enabled: hasProject, run: () => app.setView('storyboard') });
C({ id: 'viewFrame', label: 'Frame editor', icon: 'frame', keys: 'Ctrl+Alt+2', enabled: hasProject, run: () => app.setView('frame') });
C({ id: 'viewEvents', label: 'Event grid', icon: 'grid', keys: 'Ctrl+Alt+3', enabled: hasProject, run: () => app.setView('events') });
C({ id: 'viewEventList', label: 'Event list', icon: 'list', keys: 'Ctrl+Alt+4', enabled: hasProject, run: () => app.setView('eventlist') });

C({ id: 'zoomIn', label: 'Zoom in', icon: 'zoomIn', keys: '=', enabled: hasProject, run: viewOnly('Zoom') });
C({ id: 'zoomOut', label: 'Zoom out', icon: 'zoomOut', keys: '-', enabled: hasProject, run: viewOnly('Zoom') });
C({ id: 'zoomFit', label: 'Zoom to fit', keys: 'Shift+0', enabled: hasProject, run: viewOnly('Zoom') });
C({ id: 'zoomReset', label: 'Actual size (100%)', keys: '0', enabled: hasProject, run: viewOnly('Zoom') });
C({ id: 'toggleGrid', label: 'Show grid', icon: 'grid', keys: 'Alt+G', checked: () => prefs.showGrid, run: () => {
  setPref('showGrid', !prefs.showGrid);
  app.status(prefs.showGrid ? 'Grid shown' : 'Grid hidden');
} });
C({ id: 'toggleSnap', label: 'Snap to grid', icon: 'magnet', keys: 'Alt+S', checked: () => prefs.snap, run: () => {
  setPref('snap', !prefs.snap);
  app.status(prefs.snap ? 'Snapping to the grid' : 'Snapping off');
} });

C({ id: 'newFrame', label: 'New frame', icon: 'plus', enabled: hasProject, run: () => {
  const f = app.addFrame();
  app.setFrame(app.project.frames.indexOf(f));
  app.status(`Added "${f.name}"`);
} });
C({ id: 'appProperties', label: 'Application properties', icon: 'gear', enabled: hasProject, run: () => app.select({ kind: 'app' }) });
C({ id: 'globals', label: 'Global values and texts...', icon: 'globe', enabled: hasProject, run: () => app.call('openGlobals') });
C({ id: 'objectGroups', label: 'Object groups...', icon: 'group', enabled: hasProject, run: () => app.call('manageObjectGroups') });
C({ id: 'sounds', label: 'Sounds...', icon: 'sound', enabled: hasProject, run: () => app.call('openSoundLibrary') });
C({ id: 'extensions', label: 'Extensions...', icon: 'puzzle', enabled: hasProject, run: () => app.call('openExtensions') });
C({ id: 'settings', label: 'Preferences...', icon: 'gear', keys: 'Ctrl+,', run: () => app.call('openSettings') });
C({ id: 'shortcuts', label: 'Keyboard shortcuts...', icon: 'keyboard', run: () => app.call('openSettings', 'shortcuts') });
C({ id: 'help', label: 'Help', icon: 'help', keys: 'F1', run: () => app.call('openHelp') });
C({ id: 'gamepadTester', label: 'Gamepad tester...', icon: 'gamepad', run: () => app.call('openGamepadTester') });
C({ id: 'startScreen', label: 'Start screen', icon: 'sparkle', run: () => app.call('showStart') });
C({ id: 'toggleTheme', label: 'Switch light/dark theme', icon: 'sun', keys: 'Alt+T', run: () => setPref('theme', prefs.theme === 'light' ? 'dark' : 'light') });

// ---------------------------------------------------------------- menus
const objectTypeItems = () => [...registry.objectTypes.values()].map((t) => ({
  label: t.name,
  icon: t.glyph && typeof t.glyph === 'string' ? t.glyph : 'puzzle',
  disabled: !app.project,
  run: () => app.call('createObject', t.type, { place: true }),
}));

const menus = [
  { label: 'File', items: () => [cmd('new'), cmd('newFromTemplate'), cmd('open'), '-', cmd('loadSample'), cmd('loadSampleBreakout'), '-', cmd('save'), cmd('saveAs'), '-', cmd('saveServer'), cmd('serverProjects'), cmd('share'), '-', cmd('export'), '-', cmd('startScreen')] },
  { label: 'Edit', items: () => [cmd('undo'), cmd('redo'), '-', cmd('cut'), cmd('copy'), cmd('paste'), cmd('duplicate'), cmd('duplicateGrid'), cmd('delete'), '-', cmd('selectAll'), cmd('rename'),
    {
      label: 'Align',
      icon: 'target',
      disabled: !app.project || app.view !== 'frame',
      submenu: () => ALIGN_MODES.map((m, k) => [k === 6 ? '-' : null, { label: m.label, run: () => app.run('align', m.id) }]).flat().filter(Boolean),
    },
    '-', cmd('settings')] },
  {
    label: 'View',
    items: () => [
      cmd('viewStoryboard'), cmd('viewFrame'), cmd('viewEvents'), cmd('viewEventList'), '-',
      cmd('zoomIn'), cmd('zoomOut'), cmd('zoomFit'), cmd('zoomReset'), '-', cmd('toggleGrid'), cmd('toggleSnap'), '-',
      {
        label: 'Panels',
        icon: 'layers',
        submenu: () => [...app.panels.values()].sort((a, b) => a.order - b.order).map((p) => ({
          label: p.title,
          checked: panelVisible(p.id),
          run: () => hidePanel(p.id, panelVisible(p.id)),
        })),
      },
      { label: 'Reset panel layout', run: () => {
        resetLayout();
        remountDocks();
        app.status('Panels are back in their default places');
      } },
      '-',
      { label: 'Dark theme', checked: prefs.theme !== 'light', run: () => setPref('theme', 'dark') },
      { label: 'Light theme', checked: prefs.theme === 'light', run: () => setPref('theme', 'light') },
    ],
  },
  { label: 'Insert', items: () => [{ header: 'New object' }, ...objectTypeItems(), '-', cmd('newFrame'), '-', { header: 'Event templates' }, cmd('templates.insert'), cmd('templates.save'), cmd('templates.library')] },
  { label: 'Project', items: () => [cmd('appProperties'), cmd('globals'), cmd('objectGroups'), cmd('sounds'), cmd('extensions')] },
  { label: 'Run', items: () => [cmd('runApp'), cmd('runFrame')] },
  { label: 'Help', items: () => [cmd('help'), cmd('shortcuts'), { label: 'Event templates', icon: 'template', run: () => app.call('openHelp', 'templates') }, { label: 'Writing extensions', icon: 'puzzle', run: () => app.call('openHelp', 'extensions') }, cmd('gamepadTester'), '-', { label: "What's new", icon: 'sparkle', run: () => app.call('openHelp', 'whatsnew') }, { label: 'About Eventide', run: () => app.call('openHelp', 'about') }] },
];

const toolbar = [
  'new', 'open', 'save', 'export', '|',
  'undo', 'redo', '|',
  'cut', 'copy', 'paste', 'delete', '|',
  'toggleGrid', 'toggleSnap', 'zoomOut', 'zoomIn', '|',
  'runFrame', 'runApp', '|',
  'settings', 'help',
];

// ---------------------------------------------------------------- boot
async function boot() {
  const root = document.getElementById('app');
  initAutosave();
  installTouchSupport();
  // Project extensions run in the editor too, so their objects, conditions and actions show up in the editors.
  // (Registered before the window is built so views render after the extensions are in.)
  app.on('load', () => {
    const errors = [];
    loadExtensions(app.project, (kind, msg) => errors.push(msg));
    for (const msg of errors) app.status(msg, 'error');
  });
  // Start with an empty project so every view has something to show; the start screen offers the real choices.
  app.loadProject(newProject('Untitled'));
  app.dirty = false;
  buildShell(root, { menus, toolbar });
  renderDocks();
  document.body.classList.add('ready');

  const params = new URLSearchParams(location.search);
  if (params.get('sample') !== null) {
    await loadSample(params.get('sample') || 'lantern');
    if (params.get('view')) app.setView(params.get('view'));
  } else {
    const saved = await readAutosave();
    app.call('showStart', { autosave: saved });
  }
  savePrefs();
  window.__eventideReady = true;
}

boot().catch((e) => {
  console.error(e);
  document.body.textContent = `Eventide failed to start: ${e.message}`;
});
