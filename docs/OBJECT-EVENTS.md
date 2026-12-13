# Object events

An object can have **its own events**. They run once for **every copy** of the object, and each copy runs
them on its own, the way objects work in Clickteam Fusion. Put ten Enemies in a frame and give Enemy one
event, "X of Self > 300: set B of Self to 1", and only the Enemies to the right of 300 set their B. The others
are not touched.

Frame events still work as before. Use object events for how one kind of object behaves (patrol, take damage,
blink, shoot) and frame events for the game as a whole (score, lives, changing frames).

## Open an object's events

- Select the object and click **Edit object events** in the Properties panel (the **Object events** section).
- Or right-click the object in the frame editor or the Objects list (press and hold on a touch screen) and
  pick **Edit object events**.
- Or in the event editor pick the object in the **Events of** list at the top.

The event editor then shows that object's events. The corner of the grid says "Run once for each Enemy", and
**Frame events** takes you back. Objects that have events of their own show a small badge with the number of
events in the Objects list and the Workspace.

## Self

In an object's own events there is a **Self** column, right after the System columns. Self means "this copy": the one copy whose turn it
is. Conditions on Self test only that copy and actions on Self change only that copy.

- In expressions write `"Self"` where you would write the object's name: `X("Self")`,
  `Value("Self", "Health")`, `Distance("Self", "Player")`.
- Each copy keeps its own alterable values, texts and flags, as before.
- Each copy also keeps its own **Every**, **Only once while true** and **Restrict actions** state, so ten
  enemies each get their own timer and their own cool-down.
- "Self" is kept for this, so an object can't be named Self.

Other objects work as they do in frame events. "Self is overlapping Player" picks this copy and the Player
it touches. Using the object's own column (Enemy instead of Self) in its events means every Enemy, not just
this copy.

## The order things run in

Every step of the game:

1. The frame's events run, top to bottom (as before).
2. Then object events run: objects in the order of the Objects list, and for each object every copy in the
   order it was made. Each copy runs the whole list of the object's events, top to bottom.

A copy made while object events are running (for example by "Create") starts running its own events on the
next step. A copy destroyed by its own events stops right there and skips the rest of its list.

Groups in an object's events turn on and off for the object as a whole (every copy), like frame groups.
"Start a loop" from an object's events runs that object's "On loop" events for the same copy. Started from
somewhere else, an object's "On loop" events run once for each copy.

## For each and InstanceID

Both work in frame events and in object events.

- **For each instance of an object** (in the System column) runs the rest of the event once for every copy
  of the object, with only that copy picked each time. Conditions after it are tested again for each copy.
  Each turn sees what the turns before it changed.
- **InstanceID("Enemy")** gives a number no other copy has while the game runs. Use it to tell copies apart,
  for example to store which enemy a bullet belongs to.

## Duplicate and Clone

Both ask **how many across** and **how many down**. The counts include the original, so 3 across and 3 down
fills a 3 by 3 grid: the original plus 8 more. The space between cells is the object's size plus the gap you
set. A dashed outline in the frame editor shows where everything will go, and one **Undo** takes the whole
grid back. On touch screens the + and - buttons are big enough for a finger.

- **Duplicate...** (right-click > Duplicate..., Edit > Duplicate in a grid..., or Ctrl+Shift+D) places more
  **copies of the same object**. Copies share the object's events, so each one runs them on its own. **Ctrl+D**
  still makes one quick copy without asking.
- **Clone object...** (right-click, the Objects list, the Workspace or the Properties panel) makes **new
  objects** that copy everything: pictures and animations, values, texts and flags with their names,
  movement, object groups and its own events. They are named after the original with the next number
  (Enemy becomes Enemy 2, Enemy 3...), and each gets one placed copy in the grid. Clone 3 x 3 makes the
  original plus 8 new objects. If the object is not placed in the frame, the clones are made without placing
  them.

A clone is its own object, so changing one never changes the others. In a clone's events, Self is still
Self, and lines that named the original object (its column, or `X("Enemy")`) now name the clone.

### All enemies at once

Frame events that name Enemy do not include Enemy 2. To handle every enemy in one event, put Enemy in an
object group (such as **Enemies**) before you clone it. Clones join the same groups, so "Player is
overlapping **Group: Enemies**" covers all of them. See Object groups.

## Copy, paste and templates

- Rows copied from an object's events say Self. Pasted into frame events, Self becomes that object. Pasted
  into another object's events, Self stays Self (now meaning that other object's copy).
- Templates keep Self as Self. Insert a template that uses Self into an object's events. Inserted into frame
  events, Eventide says which lines need an object instead.
- Renaming or deleting an object or an object group, and renaming a global or an animation, update object
  events too. "Used by" counts for sounds and groups include them.

## File format

An object's events are stored in the object, next to its other settings: `events` (the same rows as a
frame's events) and `extraObjects` (extra columns shown in its grid). In those rows `#self` is used where an
object id would be. Both are left out when an object has no events, so projects without object events are
saved exactly as before and older projects open unchanged.
