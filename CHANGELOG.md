# Changelog

The same list appears in the editor under Help > What's new.

## 1.7.0 (2026-12-16)

- Explain: select event rows and press Explain in the event toolbar (or right-click > Explain (AI)...) to get what they do in plain English, line by line. The Movement settings in the Properties panel have an Explain button too: it says what each number does and which one to change for a different feel. You can ask a follow-up, and each use counts one toward the daily limit.
- Ask AI answers questions: ask something like "how do I make the hero jump higher?" and it answers in plain words instead of making rows, with rows to add when they help (you still see them first). Questions and Explain use a quicker model; making rows uses the same model as before, and the Model list can still pick any of them.
- Tune while it runs: press Tune in the preview (or T) and drag the movement numbers of an object; the running game changes right away. Keep writes the numbers into the project as one undo step, Revert puts back the ones it started with, and closing the preview without Keep leaves the project unchanged.
- Feel presets for the Platform movement, in the Properties panel and in Tune: Floaty, Snappy and Heavy, plus Default. In Properties a preset is one undo step; in Tune it plays right away and Keep keeps it.
- File > Save now saves over the project file you opened (in Chrome and Edge on a computer; the browser asks once, and again after a reload). Where the browser can't do that, such as Firefox, Safari and phones, Save downloads the file as before. Save as always downloads a new copy. Ctrl+S and Ctrl+Shift+S.
- Save to the server: File > Save to the server keeps the project on the Eventide server under your access key, so you can open it on another computer. File > Projects on the server... lists them, opens one or one of its last 5 versions, and deletes. If the server copy was changed somewhere else since you opened it, Eventide asks before saving over it. Up to 50 projects of up to 20 MB each, and the autosave in this browser keeps working as before.
- Share a game link: File > Share a game link... puts the game on the server as one page and gives you a link that anyone can play, without the editor. Share again to update the same link, and Unshare to take it down. Shared games run walled off from the editor, so they can't see your key or your projects, and search engines are asked not to list them. Up to 20 shared games of up to 25 MB each.
- Drag cells in the event editor: drag a checked cell onto another cell to give it a copy of those actions (it replaces what that cell had; the cell you dragged keeps its own). Drag an empty cell onto a checked one to clear it. It works across rows and columns, in frame and object events. Actions the other object can't take are skipped with a note in the status bar, and if none fit the drop is refused. Esc cancels, each drop is one undo step, and a plain click still opens the cell. On touch screens, press and hold the cell briefly, then drag.
- Projects are saved exactly as before, and older projects open unchanged.

## 1.6.1 (2026-12-13)

- Ask AI: pick the model and how hard it thinks (Effort) right in the box, next to Key. The lists come from the server, so a new model shows up without an update, and your pick is remembered in this browser.
- Every answer says which model and effort answered and how long it took, so models are easy to compare side by side. The server log keeps the model and effort of each request too.
- Only the models and efforts the server allows can be picked; anything else falls back to the server's default. A request counts as one toward the daily limit, whichever model you pick.
- Fixed: the box's Stop button now shows only while a request is running, and Make rows hides while it does.

## 1.6 (2026-12-13)

- Ask AI: a small box in the event editor turns a plain-English request, such as "when the player touches a coin, destroy the coin and add 1 to score", into event rows. Press Ask AI in the event toolbar to open it; it stays closed until you do, and it works on phones too.
- You always see the rows first, as a preview that reads like the event list. Accept adds them, Edit adds them and opens the first line for changes, and Discard drops them. Adding is one undo step, and the box offers Undo right after.
- Added rows are ordinary rows: nothing marks them as made by the AI, and you edit, move and delete them like any others. It works in frame events and in object events (with Self), and with For each, object groups and event groups. Select a group first to add the rows into it.
- Eventide checks every row before you see it: unknown conditions or actions, wrong parameters and objects the project does not have are refused with a plain reason, and the AI gets one more try with the problems listed. New global names and value names it needs are added in the same undo step, and the preview says so.
- Only names are sent: object names with their value names, groups and animations, global, frame and sound names, and the rows of the events being edited. No pictures, sounds or positions.
- The box needs an access key (Key, in the box; it stays in this browser) and has a daily limit. Help > Ask AI explains the box, and docs/AGENT-BOX.md the server behind it.
- docs/AGENT-REFERENCE.md, the reference the AI works from, is generated from Eventide's own list of conditions, actions and functions, and a test fails if it ever falls behind.

## 1.5 (2026-12-13)

- Object events: an object can have its own events, and they run once for every copy of it, each copy on its own (as in Clickteam Fusion). Duplicated enemies now act independently: "X of Self > 300: set B of Self to 1" changes only the enemies past 300.
- Open them with Edit object events in the Properties panel, from the right-click menu in the frame editor and the Objects list, or from the Events of list in the event editor. Objects with events of their own show a badge with the count.
- In an object's events the Self column means "this copy". Write "Self" in expressions too, such as X("Self"). Each copy keeps its own values and flags, and its own Every, Only once and Restrict actions timers.
- The order is fixed: frame events first, then object events in the order of the Objects list, each copy in the order it was made. A copy made during object events starts on the next step, and a copy that destroys itself stops right away.
- New condition "For each instance of an object" runs the rest of an event once per copy, and the new InstanceID function gives each copy a number of its own. Both also work in frame events.
- Clone object...: makes new objects that copy everything (pictures, values, movement, groups and its own events), named with the next number: Enemy becomes Enemy 2. Each clone is its own object, so changing one never changes the others.
- Duplicate... and Clone object... ask how many across and how many down. The counts include the original: Duplicate 3 x 3 places the original + 8 copies of the same object, and Clone 3 x 3 makes the original + 8 new objects, one size apart plus a gap you can set. A dashed outline shows where they go, one Undo takes it all back, and Ctrl+D still makes a single quick copy.
- Copying rows out of an object's events turns Self into that object when pasted into frame events. Templates keep Self, and renaming or deleting objects and groups updates object events too. Help > Object events explains it all.
- Projects without object events are saved exactly as before, and older projects open unchanged.

## 1.4 (2026-12-13)

- Object groups: one name for several objects, such as Enemies or Pickups (Clickteam calls them qualifiers). Make them in Project > Object groups..., or put the selected object in groups from the Properties panel. An object can be in many groups, and each group can have a color and an icon.
- In the event editor "Group: Enemies" works like an object. Every condition, action and expression that takes an object offers the groups too, including collisions (object with group and group with group), the number of objects, Pick one at random, Destroy, alterable values and flags. "Player is overlapping Group: Enemies" then "Destroy Group: Enemies" destroys only the enemies that were touched.
- Renaming a group keeps every event working and updates expressions such as Count("Enemies"). Deleting a group first says how many events use it, and Undo brings it all back.
- Templates keep object groups: when you insert one, pick one of your groups or let Eventide make a new one. Objects the template makes join it.
- Gamepads: a new Gamepad column in the event editor with Button pressed, held down and released (Pad 1 to 4 or Any pad, with Xbox button names), Stick pushed in 8 directions with a dead zone, Trigger pulled past, and Gamepad connected and disconnected. The Rumble action shakes pads that can.
- New gamepad functions for expressions: StickX, StickY, Trigger, PadButton, PadCount and PadName.
- Browsers only see a controller after one of its buttons is pressed, so games that use the gamepad show "Press any button on your controller" at the start. Help > Gamepad tester... shows every button, stick and trigger live, with a rumble test.
- New example in the template library: "Custom 8-direction movement (keys + gamepad)" moves an object with the arrow keys, the left stick or the D-pad. Help > Gamepads also has a note for the Steam Deck.
- Projects without object groups or gamepad events are saved exactly as before, and older projects open unchanged.

## 1.3 (2026-12-12)

- Event templates: save a group of events once and insert it into any project. Right-click a group (or press and hold on a touch screen) and pick "Save as template...", or use the template button on the group's header. Selected rows can be saved too; they are put in a group first.
- Templates turn the objects they use into roles, such as "Player". When you insert one, pick which object plays each role or let Eventide make a new static Active for it. Named alterable values, texts, flags, globals, frames and sounds come along and are matched by name or added.
- Inserted templates are ordinary rows in a new group that you can edit like anything else. One Undo takes the whole insert back, including any objects it made.
- Template library (Templates > Template library...): rename, describe, delete, and export or import single templates or the whole library as .eventide-template.json files. It starts with an example: "Custom 8-direction movement (static object)".
- Box select (M) and Lasso (Q) in the pixel editor: drag a box or draw around pixels, then drag inside the selection to move them. Moved pixels leave transparency behind and float until you click outside, press Enter or pick another tool. Esc puts them back where they were.
- Selections in the pixel editor: arrow keys nudge by 1 pixel (Shift for 10), Delete clears, Ctrl+C, Ctrl+X and Ctrl+V copy, cut and paste (also into another frame), Ctrl+A selects all and Ctrl+D deselects. Drawing and fill stay inside the selection. Each move is one Undo step.
- On touch screens a strip above the picture has Drop, Put back, Delete, Copy, Cut, Paste, All and Deselect buttons while a selection tool is in use or something is selected. Drag with one finger to move the selection.
- Fixed: on phones, a long message in the status bar no longer makes the whole page wider than the screen.

## 1.2 (2026-12-12)

- Resize objects in the frame editor: drag the edges or corners of a selected object. Actives stretch their picture (the game uses the new size for drawing and collisions); backdrops, text and counters change their width and height.
- Keep proportions: the lock button on the frame editor toolbar switches between resizing in proportion and freeform. Holding Shift while you drag does the opposite of the button.
- Reset size: right-click a stretched Active and pick "Reset size (100%)". Width % and Height % in the Properties panel set an exact stretch. The Scale action now multiplies the size you placed.
- Pixel editor canvas size: add or cut space around a picture without stretching the art. Pick where the picture stays on a 3 by 3 grid; the window says what will be added or cut off.
- Palettes in the pixel editor: PICO-8, DawnBringer 16 and 32, NES and Game Boy next to the color picker, plus "My palette" (add and remove colors; it is saved with the project) and "Colors in this picture".
- Circle and oval tool (O) in the pixel editor, outlined or filled. Hold Shift, or tick "Perfect square / circle", for a perfect circle or square. Shift also keeps lines straight or at 45 degrees.
- Clear picture now asks first, and Undo brings the picture back.
- Mirror drawing: "Mirror left-right" and "Mirror up-down" copy everything you draw onto the other side, with a guide line on the canvas.
- More pixel editor shortcuts: Shift-click with the pencil draws a straight line from the last point, Shift-click with the fill swaps that color everywhere, and Ctrl+' turns the pixel grid on and off. Tool tips list the keys.
- Fixes: objects scaled by the Scale action now collide at their drawn size, and an object scaled to nothing no longer collides.

## 1.1 (2026-12-11)

- Flags: every object copy has 32 on/off flags. Turn them on, off or toggle them, test them with "Is a flag on?", and read them with Flag("Object", n).
- Fast loops: "Start a loop" runs the matching "On loop" events many times in one step. LoopIndex() gives the turn number and "Stop a loop" ends it early.
- Spread a value: numbers the selected copies 0, 1, 2 and so on (any start and step) so each one can be told apart.
- Restrict actions: a condition that makes an event wait a number of seconds before it can run again, for cool-downs and fire rates.
- Fades and flashing: Fade in, Fade out (and destroy), Fade to an opacity, Flash for a while, and the "Is flashing" condition.
- Destroy after a delay: the object removes itself after the time you give.
- Particle spray: an object sprays copies of another object that fly out, fade and disappear. Good for sparks, dust and debris.
- Shake the display for a time, with a strength in pixels.
- New functions: RandomFloat, Lerp, Approach, Wrap, Replace, Trim, Repeat, Chr, Asc, Flag and LoopIndex.
- Race Car movement: accelerate, brake, reverse and steer with the arrow keys. The picture can turn with the car.
- Align and space out: right-click a selection (or use Edit > Align) to line up edges or centers, or space three or more objects evenly. A single object lines up with the frame.
- Second sample game, Brick Breaker: the wall is built with loops, flags make tough bricks, with particles, shake and fades.
- Starter template: a small working game to build on, with a title screen, a layered level, score, lives and an end screen.
- Clearer errors in the preview: each error names the frame and event number, typos get a "Did you mean" suggestion, and the log button shows an error count.
- Fixes: "Set the timer" no longer runs "Start of frame" events again or re-arms "Only once while true".

## 1.0

- First release: storyboard, frame editor, event grid and event list, Active/Backdrop/Quick Backdrop/Text/Counter objects, six movements, preview with watch and log, HTML export, extension API, the Lantern Hop sample, and phone and tablet support.
