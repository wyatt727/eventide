// Help window: short guides, the live list of expression functions and shortcuts, and the extension API reference
// (rendered from docs/EXTENSIONS.md so the docs and the in-app help never drift apart).
import './styles/views.css';
import extensionsDoc from '../../docs/EXTENSIONS.md?raw';
import templatesDoc from '../../docs/TEMPLATES.md?raw';
import objectGroupsDoc from '../../docs/OBJECT-GROUPS.md?raw';
import objectEventsDoc from '../../docs/OBJECT-EVENTS.md?raw';
import gamepadDoc from '../../docs/GAMEPAD.md?raw';
import { app } from './app.js';
import { h, clear } from './dom.js';
import { openDialog } from './ui/dialogs.js';
import { shortcutFor, displayCombo } from './prefs.js';
import { registry } from '../runtime/index.js';
import { WHATS_NEW } from './whats-new.js';

/** A small Markdown renderer for the help text: headings, paragraphs, lists, code blocks, inline code, bold. */
export function renderMarkdown(md) {
  const root = h('div');
  const inline = (text) => {
    const frag = document.createDocumentFragment();
    const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const t = m[0];
      frag.appendChild(t.startsWith('`') ? h('code', null, t.slice(1, -1)) : h('b', null, t.slice(2, -2)));
      last = m.index + t.length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  };
  const lines = md.replace(/\r/g, '').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++]);
      i++;
      root.appendChild(h('pre', null, h('code', null, code.join('\n'))));
      continue;
    }
    const hm = /^(#{1,3})\s+(.*)$/.exec(line);
    if (hm) {
      root.appendChild(h(`h${Math.min(3, hm[1].length + 1)}`, null, inline(hm[2])));
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const ul = h('ul');
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*[-*]\s+/, '');
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*[-*]\s+/.test(lines[i])) item += ` ${lines[i++].trim()}`;
        ul.appendChild(h('li', null, inline(item)));
      }
      root.appendChild(ul);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#|```|\s*[-*]\s)/.test(lines[i])) para.push(lines[i++]);
    root.appendChild(h('p', null, inline(para.join(' '))));
  }
  return root;
}

const kbd = (cmd) => h('kbd', null, displayCombo(shortcutFor(cmd)) || '-');

const TOPICS = {
  start: ['Getting started', () => h('div', null,
    h('h2', null, 'Getting started'),
    h('p', null, 'An Eventide game is an application made of frames (levels, menus, screens). Each frame holds objects you place with the mouse and a list of events that make them behave.'),
    h('ol', null,
      h('li', null, 'Storyboard: add, rename and order your frames, and set the window size and speed of the game.'),
      h('li', null, 'Frame editor: drag objects from the Objects panel onto the frame. Select, move, copy and paste them, and resize them by dragging the edges or corners (the lock button keeps proportions). Use layers for backgrounds and the HUD.'),
      h('li', null, 'Properties: the panel on the right edits whatever is selected: the application, a frame, an object or a layer.'),
      h('li', null, 'Events: each row is an event with its conditions on the left. Each column is an object. Tick the cell where a row meets a column to give that object actions when the conditions are true.'),
      h('li', null, 'Run: press ', kbd('runApp'), ' to run the whole game, or ', kbd('runFrame'), ' to test just this frame.')),
    h('p', null, 'Your project autosaves in this browser. File > Save saves a project file (see Running and saving), File > Share a game link... gives you a link anyone can play, and File > Export makes a playable HTML game.'))],
  objects: ['Objects', () => h('div', null,
    h('h2', null, 'Object types'),
    h('ul', null, ...[...registry.objectTypes.values()].map((t) => h('li', null, h('b', null, t.name), `: ${t.description || ''}`))),
    h('h3', null, 'Alterable values and texts'),
    h('p', null, 'Every object has alterable values A to Z and alterable texts. Each copy of an object keeps its own values. Give them names in the Properties panel so events read well. Global values and texts belong to the whole game and survive frame changes.'),
    h('h3', null, 'Obstacles'),
    h('p', null, 'Backdrops and shapes can be obstacles (solid), platforms (land on them from above, jump through from below) or ladders. Movements such as Platform and Bouncing Ball use them.'))],
  movements: ['Movements', () => h('div', null,
    h('h2', null, 'Movements'),
    h('p', null, 'Pick a movement for an object in the Properties panel. Events can start, stop and change it while the game runs.'),
    h('ul', null, ...[...registry.movements.values()].map((m) => h('li', null, h('b', null, m.name), `: ${m.description || ''}`))),
    h('h3', null, 'Feel presets'),
    h('p', null, 'The Platform movement has presets in the Properties panel: Floaty (slow falls and long hang time), Snappy (quick, tight jumps and instant starts and stops), Heavy (low jumps, fast falls, slow to get going) and Default. A preset sets several numbers at once and is one undo step. Change any number afterwards as usual.'),
    h('h3', null, 'Tune while it runs'),
    h('p', null, 'Run the game and press Tune in the preview (or T). Pick an object and drag its movement numbers: the running game changes right away, so you can feel the difference. The presets are there too.'),
    h('ul', null,
      h('li', null, 'Keep writes the numbers into the project as one undo step. Revert puts back the numbers the game started with.'),
      h('li', null, 'Until you press Keep, nothing in the project changes. Restarting the preview keeps the tuned numbers; closing it without Keep leaves the project as it was.')),
    h('h3', null, 'Explain'),
    h('p', null, 'The Explain (AI) button under Movement in the Properties panel asks the AI what each number does and which one to change for a different feel (it needs an access key; see Ask AI).'))],
  events: ['Events', () => h('div', null,
    h('h2', null, 'How events run'),
    h('p', null, 'Every step of the game (60 times a second by default), the events of the current frame are read from top to bottom. When all conditions of an event are true, its actions run from left to right.'),
    h('p', null, 'Conditions about an object pick the copies that matched ("selected" objects). The actions of that object then only apply to those copies. For example "Gloomling overlaps Hero" followed by "Destroy Gloomling" destroys just the Gloomling that was touched.'),
    h('ul', null,
      h('li', null, 'Negate a condition (right-click > Negate) to test the opposite.'),
      h('li', null, 'Groups collect events under a heading. A group can be turned off at the start and activated by an action.'),
      h('li', null, 'Comments are notes between events. They do nothing when the game runs.'),
      h('li', null, 'Disabled events and actions are skipped. Use this to try things out.'),
      h('li', null, '"Only once while true" lets actions run once when the other conditions become true.'),
      h('li', null, '"Restrict actions for N seconds" makes the event wait before it can run again (a cool-down).'),
      h('li', null, 'Fast loops: the action "Start a loop" runs every "On loop" event with the same name N times, right away. LoopIndex("name") counts 0, 1, 2... Use two loops inside each other to lay out a grid.'),
      h('li', null, 'Flags: each object copy has flags 0 to 31 that are on or off. Handy for states like "tough", "angry" or "already scored".'),
      h('li', null, 'Object events: an object can have its own events that run once for each copy, with Self meaning that copy. Frame events run first, then object events. See Object events.')),
    h('h3', null, 'Dragging cells'),
    h('p', null, 'Drag a checked cell (the box where a row meets a column) onto another cell to copy its actions there. On a touch screen, press and hold the cell briefly, then drag.'),
    h('ul', null,
      h('li', null, 'The actions replace what the other cell had. The cell you dragged keeps its own: it is a copy, not a move.'),
      h('li', null, 'Drag an empty cell onto a checked one to clear it.'),
      h('li', null, 'It works across rows and columns, in frame events and object events, Self included. Copied actions are changed to work on the new object. Actions it can\'t take (such as Jump on an object without the Platform movement, or a sound action dropped on another column) are skipped, and the status bar says which. If none fit, nothing changes and the status bar says why.'),
      h('li', null, 'Esc cancels, dropping a cell on itself does nothing, and each drop is one undo step. A plain click (or a hold without moving on a touch screen) still opens the cell as before.')),
    h('h3', null, 'When something goes wrong'),
    h('p', null, 'Errors in the preview log name the frame and the event number (the numbers shown in the event editor), and suggest the closest name when a function, global or object name has a typo. The log button in the preview shows how many errors there were.'),
    h('h3', null, 'Conditions by column'),
    h('ul', null, ...['system', 'frame', 'timer', 'input', 'gamepad', 'sound', 'create', 'active'].map((t) => {
      const list = registry.conditionsFor(t);
      return list.length ? h('li', null, h('b', null, t === 'active' ? 'Active objects' : t[0].toUpperCase() + t.slice(1)), `: ${list.map((c) => c.name).join(', ')}`) : null;
    }).filter(Boolean)))],
  objectEvents: ['Object events', () => h('div', { class: 'md' }, renderMarkdown(objectEventsDoc))],
  agentBox: ['Ask AI', () => h('div', null,
    h('h2', null, 'Ask AI: events from a description'),
    h('p', null, 'Press Ask AI in the event editor\'s toolbar, type what should happen in plain words and press Make rows (or Ctrl+Enter). For example: "When the player touches a coin, destroy the coin and add 1 to score", or in an enemy\'s own events: "Each enemy walks left and right between x 100 and x 500".'),
    h('ul', null,
      h('li', null, 'You see the rows first. Nothing changes until you press Accept (adds them) or Edit (adds them and opens the first line). Discard drops them.'),
      h('li', null, 'Adding them is one undo step. The box offers Undo right after, and Edit > Undo works too.'),
      h('li', null, 'The rows go after the selected row, into the selected group, or at the end. Select a group first to have the AI see and add to just that group.'),
      h('li', null, 'Added rows are ordinary rows. Change, move or delete them like any others.'),
      h('li', null, 'Eventide checks every row against its own list of conditions and actions and the objects in your project. If the AI gets something wrong it gets one more try with the problems listed; otherwise you see what was wrong and nothing is added.'),
      h('li', null, 'Only names are sent: objects with their value names, groups and animations, globals, frames, sounds and the rows you are editing. No pictures, sounds or positions.'),
      h('li', null, 'The box needs an access key. Press Key in the box, paste it and Save; it stays in this browser. There is a daily limit, and the box shows how many requests are left.'),
      h('li', null, 'Model and Effort (next to Key, once a key is saved) pick which AI answers and how long it thinks first. More effort is slower but can help with harder requests; No thinking is fastest. The pick is remembered in this browser, and every answer says which model and effort answered and how long it took.')),
    h('h3', null, 'Questions'),
    h('p', null, 'Ask a question instead, such as "how do I make the hero jump higher?" or "why does my enemy stop at the wall?", and the box answers in plain words. When rows would help, it offers them too, with the same preview and Accept as always.'),
    h('h3', null, 'Explain'),
    h('p', null, 'Select one or more rows and press Explain in the event toolbar (or right-click > Explain (AI)...) to have them explained in plain English, line by line. The Movement settings in the Properties panel have an Explain button too. You can ask a follow-up in the Explain window.'),
    h('ul', null,
      h('li', null, 'With Model set to Auto, questions and Explain use a quicker model, and making rows uses the server\'s main one. Pick a model to use it for everything.'),
      h('li', null, 'Every question, Explain and follow-up counts one toward the daily limit, like making rows.')),
    h('p', null, 'The AI can be wrong. Read the preview before you accept it, the same way you would read rows someone else wrote.'))],
  objectGroups: ['Object groups', () => h('div', { class: 'md' },
    renderMarkdown(objectGroupsDoc),
    app.project ? h('p', null, h('button', { class: 'btn small', type: 'button', onclick: () => app.call('manageObjectGroups') }, 'Open Object groups...')) : null)],
  gamepads: ['Gamepads', () => h('div', { class: 'md' },
    renderMarkdown(gamepadDoc),
    h('p', null, h('button', { class: 'btn small', type: 'button', onclick: () => app.call('openGamepadTester') }, 'Open the gamepad tester')))],
  expressions: ['Expressions', () => {
    const byCat = new Map();
    for (const e of registry.expressions.values()) {
      if (!byCat.has(e.category)) byCat.set(e.category, []);
      byCat.get(e.category).push(e);
    }
    return h('div', null,
      h('h2', null, 'Expressions'),
      h('p', null, 'Numbers and texts in conditions and actions are expressions: 2 + 3 * X("Hero"), "Score: " + Str(Global("Score")), Random(10). Operators: + - * / % (remainder), ^ (power), comparisons = != < <= > >=, and, or, not. Text goes in double quotes; + joins texts.'),
      ...[...byCat].map(([cat, list]) => h('div', null,
        h('h3', null, cat),
        h('ul', null, ...list.sort((a, b) => a.name.localeCompare(b.name)).map((e) => h('li', null, h('code', null, `${e.name}(${e.args || ''})`), e.help ? ` ${e.help}` : ''))))));
  }],
  shortcuts: ['Keyboard shortcuts', () => h('div', null,
    h('h2', null, 'Keyboard shortcuts'),
    h('p', null, 'Change any of these in Edit > Preferences > Keyboard shortcuts.'),
    h('table', { class: 'table' }, h('tbody', null, ...[...app.commands.values()].filter((c) => shortcutFor(c.id)).sort((a, b) => a.label.localeCompare(b.label))
      .map((c) => h('tr', null, h('td', null, c.label), h('td', null, kbd(c.id)))))),
    h('h3', null, 'Frame editor'),
    h('ul', null,
      h('li', null, 'Arrow keys nudge the selection by a pixel; with Shift, by one grid step.'),
      h('li', null, 'Hold Space and drag, or drag with the middle button, to pan. Ctrl + mouse wheel zooms.'),
      h('li', null, 'Hold Alt while dragging to place objects off the grid.'),
      h('li', null, 'Right-click a selection > Align (or Edit > Align) to line up edges or centers, or to space three or more objects evenly.')),
    h('h3', null, 'Event editor'),
    h('ul', null,
      h('li', null, 'Drag a checked cell onto another cell to copy its actions there; drag an empty cell to clear one. Esc cancels the drag.')),
    h('h3', null, 'Preview'),
    h('ul', null,
      h('li', null, 'T shows or hides the Tune panel.')))],
  running: ['Running and saving', () => h('div', null,
    h('h2', null, 'Run and test'),
    h('p', null, 'Run the application from the first frame or test the current frame. The preview window can pause, advance one step at a time, restart and mute. Its watch panel shows the frame timer, the camera, global values and how many of each object exist; the log shows errors in expressions.'),
    h('h2', null, 'Export'),
    h('p', null, 'File > Export makes a zip with index.html, the player and your game data. It runs offline in any modern browser on Linux, Windows, macOS and phones. Upload the folder to any web host to share it. You can also export one single HTML file.'),
    h('h2', null, 'Saving'),
    h('p', null, 'The browser keeps an autosaved copy of your project, offered on the start screen. Save it somewhere too:'),
    h('ul', null,
      h('li', null, h('b', null, 'Save'), ' (', kbd('save'), ') saves over the .eventide.json file you opened, in browsers that allow it (Chrome and Edge on a computer). The first time, the browser asks where to save or whether Eventide may change the file, and it asks again after a reload. In other browsers, such as Firefox, Safari and phones, Save downloads the file.'),
      h('li', null, h('b', null, 'Save as'), ' (', kbd('saveAs'), ') always downloads a new copy.'),
      h('li', null, h('b', null, 'Save to the server'), ' keeps the project on the Eventide server under your access key (the same key as Ask AI), so you can open it on another computer. Saving again updates it, and the last 5 versions are kept. If it was changed somewhere else since you opened it, Eventide asks before saving over it.'),
      h('li', null, h('b', null, 'Projects on the server...'), ' lists them with their size and age. Open one or one of its older versions, save the open project as another one, or delete one. Each key can keep up to 50 projects of up to 20 MB each.')),
    h('h2', null, 'Sharing'),
    h('p', null, 'File > Share a game link... puts the game on the server as a single page and gives you a link. Anyone with the link can play it, without the editor or a key. Share again to update the game behind the same link, and Unshare to take it down.'),
    h('ul', null,
      h('li', null, 'Shared games run walled off from the editor, so a game can\'t read your key or your projects. Search engines are asked not to list them.'),
      h('li', null, 'Each key can share up to 20 games of up to 25 MB each.')))],
  templates: ['Event templates', () => h('div', { class: 'md' }, renderMarkdown(templatesDoc))],
  extensions: ['Writing extensions', () => h('div', { class: 'md' }, renderMarkdown(extensionsDoc))],
  whatsnew: ["What's new", () => h('div', { class: 'whats-new' },
    ...WHATS_NEW.map((r) => h('div', null,
      h('h2', null, `What's new in ${r.version}`),
      h('ul', null, ...r.items.map((t) => h('li', null, t))))),
    h('p', { class: 'muted' }, 'Try the second sample (File > Open the second sample) or start from the template (File > New from the starter template) to see these in use.'))],
  about: ['About', () => h('div', null,
    h('h2', null, `Eventide ${WHATS_NEW[0].version}`),
    h('p', null, 'A browser game engine with a storyboard, a frame editor and an event grid. It is written in plain JavaScript, and the editor and the games run in any modern browser.'),
    h('p', null, 'Projects are plain JSON. Exported games are self-contained HTML. Neither needs a server or an account.'))],
};

function openHelp(topic = 'start') {
  const nav = h('nav', { class: 'help-nav' });
  const body = h('div', { class: 'help-body' });
  const show = (id) => {
    clear(body);
    body.appendChild(TOPICS[id][1]());
    body.scrollTop = 0;
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.topic === id));
  };
  for (const [id, [label]] of Object.entries(TOPICS)) nav.appendChild(h('button', { dataset: { topic: id }, onclick: () => show(id) }, label));
  show(TOPICS[topic] ? topic : 'start');
  openDialog({ title: 'Eventide help', className: 'help-dlg', width: 860, resizable: true, content: h('div', { class: 'help' }, nav, body), buttons: [] });
}

app.provide('openHelp', openHelp);
