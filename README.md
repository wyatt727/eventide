# Eventide

Eventide is a 2D game engine that runs in the browser. You lay out frames on a storyboard, place objects in a frame editor, and describe behaviour in an event grid: conditions in rows, objects in columns, actions in the cells where they meet. Games export as plain HTML that runs offline in any modern browser.

It is plain JavaScript with no runtime dependencies. Vite is used to build it. It works on Linux, Windows and macOS in Firefox, Chromium/Chrome, Edge and Safari.

## Run it

```sh
npm install
npm run dev        # editor at http://localhost:5173/
npm run build      # static site in dist/ (open dist/index.html through any web server)
npm test           # runtime, movement, collision, export and extension tests
npm run smoke      # headless browser check of the built editor and the sample game (needs Playwright + Chromium)
npm run smoke:mobile  # the same on emulated phones (portrait, landscape): layout, touch, preview with touch controls
npm run agent-doc  # regenerate docs/AGENT-REFERENCE.md from the registry (build does this too)
```

`dist/` is a static folder. Serve it from any path: all URLs are relative.

Open `index.html?sample` to start straight into the sample game (`?sample=breakout` for the second sample, `?sample=starter` for the starter template), and add `&view=events` (or `frame`, `storyboard`, `eventlist`) to pick the first view.

## Phones and tablets

The editor works on touch screens from about 390px wide, in portrait and landscape.

- Under 900px wide the menu bar and toolbar fold into one compact bar (menu button, Project, undo, redo, Run, Properties). The Project and Properties buttons slide the side panels in as drawers; tap outside, the close button or Escape to put them away.
- Touch: tap to select and to open event grid cells, long press for the right-click menu, double tap for double-click. In the frame editor one finger selects, moves and resizes (handles are bigger and easier to grab), two fingers pinch to zoom and drag to pan. The pixel editor draws with a finger and pinches to zoom; with Box select or Lasso, one finger drags the selection and a strip of buttons above the picture drops, puts back, deletes, copies, cuts and pastes it. Objects in the Objects panel have a place button, since dragging them onto the frame is awkward on a phone.
- Run: on a phone the preview fills the screen and shows on-screen controls, a direction pad and up to four buttons, mapped to the keys the game uses (the player movement's keys and jump key first, then the keys its events test). The gamepad button in the preview toolbar shows or hides them. Exported games show the same controls on touch screens.
- Touch screens are detected from the browser (`pointer: coarse`). Add `?touch=1` or `?touch=0` to the URL to force it either way.

## What is in the editor

- **Storyboard**: add, rename, duplicate, reorder and delete frames. Application settings: name, window size, frames per second, background color, pixel-art scaling and how the game fits the window.
- **Frame editor**: drag objects in from the Objects panel, select (click, Shift-click, box), move, resize by the edges and corners (in proportion or freeform; Actives stretch), nudge with the arrow keys, align and space out, copy, cut, paste, duplicate (also in a grid), clone, delete, zoom, pan, grid and snap, layers (show, lock, reorder, parallax), undo and redo for everything.
- **Objects**: Active (with animations, 32 directions, frames from uploaded pictures or the built-in pixel editor, hot and action points), Backdrop, Quick Backdrop (solid color, gradient or pattern), Text, Counter (number, bar or digits from pictures). Every object has alterable values A to Z and alterable texts; the game has global values and texts.
- **Pixel editor**: pencil, eraser, line, rectangle, circle/oval, fill, color picker and hotspot tools; Box select and Lasso (drag inside a selection to move its pixels, arrow keys nudge, Delete clears, Ctrl+C/X/V copy, cut and paste within and across frames, Ctrl+A and Ctrl+D; drawing stays inside the selection); brush sizes; mirror drawing; flip and rotate; canvas size with an anchor (the art keeps its size); clear; palettes (Eventide 16, PICO-8, DawnBringer 16/32, NES, Game Boy, your own palette saved with the project, and the colors already in the picture); undo and redo; keyboard shortcuts (B E L R O G I H M Q, [ and ], Ctrl+' for the grid).
- **Movements**: Static, Bouncing Ball, Eight Directions, Platform (gravity, jump, ladders, jump-through platforms; feel presets Floaty, Snappy and Heavy), Mouse, Path (drawn in the Properties panel), Race Car (accelerate, brake, reverse, steer; the picture turns with the car).
- **Properties panel** for the application, frames, objects, instances and layers.
- **Event editor**: a grid view (rows are events, columns are objects, cells hold action lists) and a list view. Groups (with activate/deactivate), comments, enable/disable, negated conditions, "only once while true", "restrict actions" cool-downs, fast loops with LoopIndex, flags, spread value, fades, flashing, timed destroy, particle sprays, display shake, and an expression editor with every function listed. Drag a checked cell onto another cell to copy its actions there (they are changed to fit the new object, and what it can't take is skipped), or an empty cell onto a checked one to clear it; on touch screens, hold briefly and drag.
- **Object events**: an object can have its own events that run once for every copy of it, each copy on its own, with a Self column meaning "this copy" (also `"Self"` in expressions). Each copy keeps its own values, flags and Every / Only once / Restrict timers. "For each instance of an object" and InstanceID work everywhere. Frame events run first, then object events in Objects-list order, each copy in creation order. Open them from the Properties panel, the right-click menus or the event editor's Events of list; objects with events show a badge. See `docs/OBJECT-EVENTS.md`, also in Help.
- **Duplicate and Clone in a grid**: Duplicate... places more copies of the same object, Clone object... makes new independent objects (Enemy 2, Enemy 3...) that copy everything including their own events. Both ask how many across and down (the counts include the original, so 3 x 3 = the original + 8), space them by the object's size plus a gap, show a preview outline and undo in one step. Ctrl+D still makes one quick copy.
- **Object groups** (Clickteam's qualifiers): one name for several objects, such as Enemies. "Group: Enemies" works like an object in every condition, action and expression that takes one, including collisions with objects and other groups, and picks copies the same way. Make and edit groups in Project > Object groups... or the Properties panel (an object can be in many groups; groups have a color and an optional icon). Renaming is safe and deleting asks first. See `docs/OBJECT-GROUPS.md`, also in Help.
- **Gamepads**: up to 4 controllers through the browser's Gamepad API. A Gamepad column in the event editor (button pressed, held and released with Xbox names, sticks in 8 directions with a dead zone, triggers, connect and disconnect, rumble) and expressions (StickX, StickY, Trigger, PadButton, PadCount, PadName). Games that use it ask for a button press at the start (a browser rule), and Help > Gamepad tester... shows a pad live. See `docs/GAMEPAD.md`, also in Help, including a note for the Steam Deck.
- **Event templates**: save a group of events (or selected rows) as a template and insert it into any project. Objects become roles you map to existing objects or new static Actives; named values, texts, flags, globals, frames and sounds come along. A library in the browser lets you rename, describe, delete, export and import templates (`.eventide-template.json`). Object groups the rows use become group roles you map to an existing group or a new one. It starts with two examples: "Custom 8-direction movement (static object)" and "(keys + gamepad)". See `docs/TEMPLATES.md`, also in Help.
- **Run and test**: run the application or the current frame in a preview window with pause, single step, restart, mute, a watch panel and a log. Errors name the frame and event number, suggest the closest name for typos, and show as a count on the log button. Tune (T) changes movement numbers in the running game; Keep writes them to the project as one undo step, Revert puts them back.
- **Save and load**: `.eventide.json` project files (Save writes over the opened file where the browser allows it, in Chrome and Edge on a computer, and downloads elsewhere; Save as always downloads), autosave in the browser, export as a zip (index.html, game data, player) or as one HTML file. With an access key: save projects on the server (last 5 versions kept) and share a game as a link anyone can play.
- **Make it yours**: light and dark themes, panels you can move between the left and right docks or hide, every keyboard shortcut can be changed, and a JavaScript extension API for new object types, conditions, actions, expression functions and movements (see `docs/EXTENSIONS.md`, also in Help).
- **Samples and a template**: "Lantern Hop", a small platformer with a title screen, enemies, a ladder, pickups, a score and lives, and a goal; "Brick Breaker", built with loops, flags, particles, shake and fades; and a starter template (title, layered level, score, lives, end screen) to build on. All three are on the start screen and in the File menu.
- **What's new**: Help > What's new lists the changes in this version (the same list is in `CHANGELOG.md`).

## Ask AI (the agent box)

Press **Ask AI** in the event editor's toolbar, describe what should happen ("when the player touches a coin, destroy the coin and add 1 to score") and press **Make rows**. The box stays closed until you open it and works on phones.

- You see the rows first, as a preview that reads like the event list. **Accept** adds them as one undo step, **Edit** adds them and opens the first line, **Discard** drops them, and **Undo** in the box takes accepted rows out again.
- Added rows are ordinary rows. It works in frame events and object events (Self), with For each, object groups and event groups.
- Eventide checks every row against its own registry before you see it. Mistakes are refused with a plain reason, and the AI gets one more try with the problems listed.
- Only names are sent (objects, value names, groups, globals, frames, sounds and the rows being edited), never pictures, sounds or positions.
- Ask a question ("how do I make the hero jump higher?") and it answers in plain words, with rows to add when they help.
- **Explain** (event toolbar, row right-click menu, and the Movement settings in the Properties panel) explains the selected rows or an object's movement numbers in plain English, with follow-ups.
- **Model** and **Effort** in the box pick which model answers and how long it thinks, from lists the server allows (its `config.json`), remembered per browser. Auto uses the server's main model for rows and its quicker one for questions and Explain. Each answer says which model and effort answered and how long it took.
- It needs a small server next to the site that runs the Claude CLI, an access key (kept in the browser; the server stores only its hash) and has a daily limit. The same server and key keep projects saved on the server and shared games (served under `play/` with a sandbox, so a game can't reach the editor's storage). `docs/AGENT-BOX.md` covers the server, the key, the limits, saved projects and shares, changing the model and turning it off. `docs/AGENT-REFERENCE.md` is the reference the model works from, generated from the registry (`npm run agent-doc`) and checked by a test.

## Source layout

- `src/runtime/`: the engine. No DOM access except in the player. Project format (`project.js`), event evaluation (`runtime.js`), expressions (`expr.js`), object types (`objects.js`), movements (`movements.js`), built-in conditions, actions and expressions (`events-builtin.js`, plus `events-extra.js` for flags, loops, fades, sprays and shake, and `events-gamepad.js` for the Gamepad column), gamepad polling, edges, dead zone and rumble (`gamepad.js`, no DOM, unit tested with a mocked `navigator.getGamepads`), extension API (`extensions.js`), the browser player (`player.js`).
- `src/editor/`: the editor. `app.js` holds the open project and undo history; views, panels and dialogs register themselves on import (see `main.js`). `templates/` holds event templates: `core.js` (capture, role mapping and insert, no DOM), `library.js` (the browser library) and `ui.js` (the dialogs). `pixel-ops.js` and `pixel-select.js` are the pixel editor's drawing and selection math (no DOM, unit tested). `object-groups.js` holds the object group lookups and edits (no DOM, unit tested); `dialogs/object-groups.js` is the Object groups window and `dialogs/gamepad-tester.js` the gamepad tester. `events/sheet.js` decides which event list the event editor shows (a frame's or one object's own events). `grid-copies.js` plans Duplicate and Clone grids (no DOM, unit tested) and `dialogs/grid-copies.js` is the across/down dialog with its preview.
- `docs/`: `EXTENSIONS.md`, `TEMPLATES.md`, `OBJECT-GROUPS.md`, `OBJECT-EVENTS.md` and `GAMEPAD.md`, all shown in Help; `AGENT-BOX.md` (the agent box and its server) and the generated `AGENT-REFERENCE.md`.
- `src/editor/agent/`: the agent box. `reference.js` builds the reference from the registry, `core.js` makes the project slice, checks and converts the model's rows and reads answers (no DOM, unit tested), `client.js` talks to the server, `ui.js` is the box and `explain.js` the Explain window.
- `src/editor/cloud.js`: Save to the server, Projects on the server and Share a game link. `storage.js` holds Save, Save as (File System Access API with a download fallback) and the autosave.
- `src/editor/tune-core.js`: the movement numbers Tune and the feel presets change (no DOM, unit tested); the Tune panel is in `preview.js`.
- `src/editor/events/cell-drop.js` works out a cell drop (copy, retarget, skip, clear; no DOM, unit tested) and `cell-drag.js` is the pointer and touch side.
- `server/agent-box/`: the server behind it (`server.mjs`, Node, no dependencies), its systemd unit, nginx location and example settings.
- `tools/make-agent-doc.mjs` writes the agent reference; `tools/agent-live-check.mjs <key file>` sends real requests to a running agent box server (two that make rows, a question, and Explain for rows and a movement) and prints the model, effort and token use of each.
- `tools/make-sample.mjs`, `tools/make-breakout.mjs`, `tools/make-starter.mjs`: build the bundled projects in `public/samples/` from code, including their pixel art (`tools/sample-kit.mjs` holds the shared helpers).
- `tests/`: Node tests (`node --test`), `tests/smoke/smoke.mjs` for the headless browser check and `tests/smoke/mobile.mjs` for the phone check.

## Project format

A project is one JSON document: `settings`, `images` (PNG data URLs), `sounds`, `objects` (definitions with type, props, movement, animations, alterable value names), `frames` (layers, instances and events), `globals` and `extensions`. Events reference objects by id and globals by name. Optional `objectGroups` (`[{ id, name, color, icon }]`) lists the object groups, and an object's optional `groups` lists the groups it is in; events use a group's id where they would use an object's. Both are left out when there are no groups, so older projects load unchanged. Gamepad events use the `gamepad` target like `input` or `timer`. An object's optional `events` (the same rows as a frame's) and `extraObjects` hold its own events, which use `#self` where an object id would be; both are left out when it has none. `src/runtime/project.js` documents every field and has `validateProject`.

## License

MIT.
