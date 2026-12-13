# Gamepads

Games can use up to 4 controllers through the browser's Gamepad API. Eventide reads them once per step of the
game, so "pressed" and "released" happen exactly once per press, like keys.

## In the event editor

The **Gamepad** column has these conditions:

- **Button pressed**, **Button held down**, **Button released**, and **Any button pressed**.
- **Stick pushed**: the left stick, the right stick, the D-pad, or "Left stick or D-pad", in any of 8
  directions or "any way". Up, down, left and right also count the diagonals next to them, like holding two
  arrow keys, so "Stick pushed right" is true for up-right too. The dead zone (0.25 by default) is how far
  the stick must move before it counts; a worn stick that drifts may need more.
- **Trigger pulled past**: LT or RT pulled further than a number from 0 to 1.
- **Gamepad is connected**, and **Gamepad connected** / **Gamepad disconnected** (true for one step).

Its action is **Rumble** (strength 0 to 1, how long in seconds). Pads that can rumble shake; on the others,
and in browsers that can't, nothing happens.

Every one picks a pad: **Pad 1** to **Pad 4**, or **Any pad**. Pads are numbered in the order they show up
and keep their number until they are unplugged.

Buttons use Xbox names with their number: A, B, X, Y, LB, RB, LT, RT, Back, Start, L3, R3, D-pad up, down,
left and right, and Home. Other controllers use the same places: on a PlayStation pad A is Cross, B is Circle,
X is Square and Y is Triangle. Numbers above 16 are there for pads with extra buttons.

## Expressions

- `StickX(pad, "left")` and `StickY(pad, "left")`: -1 to 1 after the dead zone (Y is -1 at the top, like
  the screen). Use `"right"` for the right stick, `"dpad"` for the D-pad, or `"move"` for the left stick or
  D-pad. A third number sets the dead zone: `StickX(1, "left", 0.1)`.
- `Trigger(pad, "left")` or `Trigger(pad, "right")`: 0 to 1.
- `PadButton(pad, "A")`: a button's value, 0 to 1 (a number or a name such as `"RT"`).
- `PadCount()`: how many pads are connected. `PadName(pad)`: the name the browser gives the pad.

Pad 0 means any pad. For example, `X("Player") + StickX(0, "move") * 3` moves 3 pixels a step at a full
push and less for a gentle one.

## Press a button first

Browsers only show a controller to a page after one of its buttons is pressed while the page is open, even
if it was plugged in before. That first press still counts as a press. Games that use the gamepad show
**Press any button on your controller** for a few seconds at the start (it goes away once a pad shows up or
a key is pressed).

**Help > Gamepad tester...** shows every connected pad live: buttons, sticks (after the dead zone), triggers
and the raw axes, with a rumble test button. Use it to check a controller before writing events for it.

The template library has **Custom 8-direction movement (keys + gamepad)**, which moves an object with the
arrow keys, the left stick or the D-pad.

## Steam Deck

In Game Mode, Steam Input may turn the Deck's controls into keyboard and mouse for the browser, so the game
sees keys instead of a gamepad. In Desktop Mode, or with the browser's controller layout set to **Gamepad**
in Steam, the Gamepad API sees the controller.
