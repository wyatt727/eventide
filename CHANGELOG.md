# Changelog

The same list appears in the editor under Help > What's new.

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
