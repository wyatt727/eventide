// The "What's new" list shown in Help > What's new. CHANGELOG.md carries the same lines
// (tests/whatsnew.test.mjs checks that the two agree).
export const WHATS_NEW = [
  {
    version: '1.2',
    items: [
      'Resize objects in the frame editor: drag the edges or corners of a selected object. Actives stretch their picture (the game uses the new size for drawing and collisions); backdrops, text and counters change their width and height.',
      'Keep proportions: the lock button on the frame editor toolbar switches between resizing in proportion and freeform. Holding Shift while you drag does the opposite of the button.',
      'Reset size: right-click a stretched Active and pick "Reset size (100%)". Width % and Height % in the Properties panel set an exact stretch. The Scale action now multiplies the size you placed.',
      'Pixel editor canvas size: add or cut space around a picture without stretching the art. Pick where the picture stays on a 3 by 3 grid; the window says what will be added or cut off.',
      'Palettes in the pixel editor: PICO-8, DawnBringer 16 and 32, NES and Game Boy next to the color picker, plus "My palette" (add and remove colors; it is saved with the project) and "Colors in this picture".',
      'Circle and oval tool (O) in the pixel editor, outlined or filled. Hold Shift, or tick "Perfect square / circle", for a perfect circle or square. Shift also keeps lines straight or at 45 degrees.',
      'Clear picture now asks first, and Undo brings the picture back.',
      'Mirror drawing: "Mirror left-right" and "Mirror up-down" copy everything you draw onto the other side, with a guide line on the canvas.',
      'More pixel editor shortcuts: Shift-click with the pencil draws a straight line from the last point, Shift-click with the fill swaps that color everywhere, and Ctrl+\' turns the pixel grid on and off. Tool tips list the keys.',
      'Fixes: objects scaled by the Scale action now collide at their drawn size, and an object scaled to nothing no longer collides.',
    ],
  },
  {
    version: '1.1',
    items: [
      'Flags: every object copy has 32 on/off flags. Turn them on, off or toggle them, test them with "Is a flag on?", and read them with Flag("Object", n).',
      'Fast loops: "Start a loop" runs the matching "On loop" events many times in one step. LoopIndex() gives the turn number and "Stop a loop" ends it early.',
      'Spread a value: numbers the selected copies 0, 1, 2 and so on (any start and step) so each one can be told apart.',
      'Restrict actions: a condition that makes an event wait a number of seconds before it can run again, for cool-downs and fire rates.',
      'Fades and flashing: Fade in, Fade out (and destroy), Fade to an opacity, Flash for a while, and the "Is flashing" condition.',
      'Destroy after a delay: the object removes itself after the time you give.',
      'Particle spray: an object sprays copies of another object that fly out, fade and disappear. Good for sparks, dust and debris.',
      'Shake the display for a time, with a strength in pixels.',
      'New functions: RandomFloat, Lerp, Approach, Wrap, Replace, Trim, Repeat, Chr, Asc, Flag and LoopIndex.',
      'Race Car movement: accelerate, brake, reverse and steer with the arrow keys. The picture can turn with the car.',
      'Align and space out: right-click a selection (or use Edit > Align) to line up edges or centers, or space three or more objects evenly. A single object lines up with the frame.',
      'Second sample game, Brick Breaker: the wall is built with loops, flags make tough bricks, with particles, shake and fades.',
      'Starter template: a small working game to build on, with a title screen, a layered level, score, lives and an end screen.',
      'Clearer errors in the preview: each error names the frame and event number, typos get a "Did you mean" suggestion, and the log button shows an error count.',
      'Fixes: "Set the timer" no longer runs "Start of frame" events again or re-arms "Only once while true".',
    ],
  },
];
