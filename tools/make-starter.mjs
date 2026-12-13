// Builds the starter template (public/samples/starter.json): a small but complete game skeleton to build on.
// Title -> Level 1 -> End, with Background/Main/HUD layers, Score and Lives globals, a player with the
// Platform movement, pickups, a pit, a goal and commented event groups.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newProject } from '../src/runtime/index.js';
import { makeKit } from './sample-kit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'samples', 'starter.json');

const PAL = { k: '#16121f', c: '#ffe0bd', b: '#4f8fe8', w: '#ffffff', y: '#f4d35e', o: '#d08a2a', r: '#e0504a', g: '#8a94ab' };
const PLAYER = [
  '...kkkkkk...',
  '..kcccccck..',
  '..kckcckck..',
  '..kcccccck..',
  '...kkkkkk...',
  '..kbbbbbbk..',
  '.kbbbbbbbbk.',
  '.kbkbbbbkbk.',
  '.kbkbbbbkbk.',
  '..kbbbbbbk..',
  '..kbbkkbbk..',
  '..kbk..kbk..',
  '..kbk..kbk..',
  '.kkkk..kkkk.',
];
const COIN_A = ['..kkkk..', '.kyyyyk.', 'kyywyyyk', 'kywyyyok', 'kyyyyyok', 'kyyyyook', '.kyoook.', '..kkkk..'];
const COIN_B = ['..kkkk..', '.kyyyyk.', 'kyyyyyyk', 'kyyyyyok', 'kyyyyyok', 'kyyyyook', '.kyoook.', '..kkkk..'];
const FLAG = [
  'kk......', 'kkrrrr..', 'kkrrrrrr', 'kkrrrrrr', 'kkrrrr..', 'kk......',
  ...Array.from({ length: 18 }, () => 'kg......'),
];

const p = newProject('My game');
p.settings = { width: 320, height: 240, fps: 60, background: '#1b2238', pixelArt: true, fullscreenScale: 'fit' };
p.globals = { values: [{ name: 'Score', value: 0 }, { name: 'Lives', value: 3 }], strings: [{ name: 'Message', value: '' }] };
p.frames = [];
p.notes = 'Starter template. Swap the pictures (double-click an object), add levels (duplicate "Level 1" in the Storyboard) and grow the events.';

const { image, object, sound, anim, text, C, A, E, G, N, frame, put, snd, write } = makeKit(p, PAL);

const playerImg = image('Player', PLAYER, 12, 14);
const coinFrames = [image('Coin 1', COIN_A, 8, 8), image('Coin 2', COIN_B, 8, 8)].map((img) => ({ img, hx: 4, hy: 4 }));
const flagImg = image('Goal flag', FLAG, 8, 24);
const sCoin = sound('Coin', { wave: 'square', freq: 988, freqEnd: 1480, duration: 0.1, volume: 0.2 });
const sJump = sound('Jump', { wave: 'square', freq: 300, freqEnd: 620, duration: 0.14, volume: 0.16 });
const sHurt = sound('Hurt', { wave: 'sawtooth', freq: 320, freqEnd: 70, duration: 0.35, volume: 0.25 });
const sGoal = sound('Goal', { wave: 'triangle', freq: 523, freqEnd: 1568, duration: 0.5, volume: 0.3 });

const Player = object('active', 'Player', { animations: [anim('Stopped', [{ img: playerImg, hx: 6, hy: 14 }], 0)], fineCollision: false }, {
  movement: { type: 'platform', speed: 22, accel: 40, decel: 50, gravity: 20, jump: 35, maxFall: 40, player: true, keys: { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' }, jumpKey: 'Space', jumpWithUp: false, variableJump: true, stayInFrame: true, stepUp: 4, climb: 14 },
});
const Coin = object('active', 'Coin', { animations: [anim('Stopped', coinFrames, 4)], fineCollision: false });
Coin.valueNames = { A: 'Points' };
Coin.values = { A: 10 };
const Goal = object('active', 'Goal', { animations: [anim('Stopped', [{ img: flagImg, hx: 1, hy: 24 }], 0)], fineCollision: false });
const Ground = object('quickbackdrop', 'Ground', { shape: 'rect', fill: 'gradient', color1: '#4f9a4a', color2: '#2d5a34', obstacle: 'obstacle' });
const Ledge = object('quickbackdrop', 'Ledge', { shape: 'roundrect', fill: 'solid', color1: '#8a6a44', radius: 2, borderWidth: 1, borderColor: '#16121f', obstacle: 'platform' });
const Sky = object('quickbackdrop', 'Sky', { shape: 'rect', fill: 'gradient', color1: '#1b2238', color2: '#3b4a7a', obstacle: 'none' });
const Hill = object('quickbackdrop', 'Hill', { shape: 'ellipse', fill: 'solid', color1: '#26344f', obstacle: 'none' });
const ScoreC = object('counter', 'Score', { value: 0, prefix: 'SCORE ', digits: 5, size: 10, font: 'monospace', color: '#f4d35e' });
const LivesC = object('counter', 'Lives', { value: 3, prefix: 'LIVES ', size: 10, font: 'monospace', color: '#ffffff' });
const TitleText = text('Title', 'MY GAME', 28, '#f4d35e');
const Prompt = text('Prompt', 'Press Space or click to start', 10, '#ffffff');
const Hint = text('Hint', 'Arrows run   Space jumps   Esc quits to the title', 8, '#8a94ab', 'center', { bold: false, shadow: false });
const EndText = text('End text', '', 20, '#f4d35e');
const ScoreLine = text('Score line', 'Final score: 0', 12, '#ffffff');
const Again = text('Again', 'Press Space to go again', 10, '#ffffff');

// ---------------------------------------------------------------- Title
const title = frame('Title', 320, 240, '#1b2238', [['Main', 1, 1]]);
put(title, Sky, 0, 0, 0, { w: 320, h: 240 });
put(title, Ground, 0, 208, 0, { w: 320, h: 32 });
put(title, TitleText, 0, 60, 0, { w: 320, h: 34 });
put(title, Prompt, 0, 130, 0, { w: 320, h: 14 });
put(title, Hint, 0, 226, 0, { w: 320, h: 10 });
put(title, Player, 160, 208);
title.events = [
  N('Title screen. Start of frame resets the globals; Space, Enter or a click starts the game.'),
  E([C('system', 'start_of_frame')], [
    A('system', 'set_global', { g: 'Score', v: '0' }),
    A('system', 'set_global', { g: 'Lives', v: '3' }),
    A(TitleText.id, 'fade_in', { seconds: '0.8' }),
    A(Prompt.id, 'flash', { seconds: '3600', interval: '0.5' }),
    A(Player.id, 'disable_control'),
  ]),
  E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'next_frame')]),
  E([C('input', 'key_pressed', { key: 'Enter' })], [A('frame', 'next_frame')]),
  E([C('input', 'mouse_clicked', { button: 'left', double: false })], [A('frame', 'next_frame')]),
];

// ---------------------------------------------------------------- Level 1
const lvl = frame('Level 1', 800, 240, '#1b2238', [['Background', 0.5, 1], ['Main', 1, 1], ['HUD', 0, 0]]);
put(lvl, Sky, 0, 0, 0, { w: 560, h: 240 });
put(lvl, Hill, -20, 170, 0, { w: 200, h: 120 });
put(lvl, Hill, 200, 160, 0, { w: 240, h: 140 });
put(lvl, Ground, 0, 208, 1, { w: 360, h: 32 });
put(lvl, Ground, 408, 208, 1, { w: 392, h: 32 });
put(lvl, Ledge, 140, 164, 1, { w: 64, h: 6 });
put(lvl, Ledge, 330, 150, 1, { w: 96, h: 6 });
put(lvl, Ledge, 560, 160, 1, { w: 64, h: 6 });
for (const [x, y] of [[156, 150], [172, 150], [188, 150], [360, 136], [376, 136], [392, 136], [576, 146], [592, 146], [680, 196], [696, 196]]) put(lvl, Coin, x, y, 1);
put(lvl, Player, 32, 208, 1);
put(lvl, Goal, 760, 208, 1);
put(lvl, ScoreC, 8, 6, 2, { w: 120, h: 12 });
put(lvl, LivesC, 232, 6, 2, { w: 80, h: 12 });

lvl.events = [
  N('Level 1. Arrow keys run, Space jumps. To add a level, duplicate this frame in the Storyboard and move things around.'),
  G('Setup', [
    E([C('system', 'start_of_frame')], [
      A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
      A(LivesC.id, 'set_counter', { v: 'Global("Lives")' }),
    ]),
    E([C('system', 'always')], [A('frame', 'center_display', { x: 'X("Player")', y: 'Y("Player") - 24' })]),
    E([C(Player.id, 'is_jumping'), C('system', 'once')], [snd(sJump)]),
  ]),
  G('Pickups', [
    N('Each coin keeps its points in alterable value A ("Points"); change it per coin in the Properties panel.', '#9fd3ff'),
    E([C(Player.id, 'collides', { other: Coin.id })], [
      A('system', 'add_global', { g: 'Score', v: 'Value("Coin", "Points")' }),
      A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
      A(Coin.id, 'destroy'),
      snd(sCoin),
    ]),
  ]),
  G('Hazards', [
    N('Falling into a pit costs a life and restarts the frame. Add enemies here too.', '#9fd3ff'),
    E([C(Player.id, 'compare_y', { op: '>', v: 'FrameHeight() + 32' })], [
      A('system', 'sub_global', { g: 'Lives', v: '1' }),
      snd(sHurt),
      A('frame', 'restart_frame'),
    ]),
    E([C('system', 'compare_global', { g: 'Lives', op: '<=', v: '0' })], [
      A('system', 'set_global_string', { g: 'Message', v: '"Game over"' }),
      A('frame', 'goto_frame', { frame: 'End' }),
    ]),
  ]),
  G('Goal', [
    E([C(Player.id, 'collides', { other: Goal.id })], [
      A('system', 'set_global_string', { g: 'Message', v: '"Level complete!"' }),
      snd(sGoal),
      A('frame', 'goto_frame', { frame: 'End' }),
    ]),
  ]),
  E([C('input', 'key_pressed', { key: 'Escape' })], [A('frame', 'goto_frame', { frame: 'Title' })]),
];

// ---------------------------------------------------------------- End
const end = frame('End', 320, 240, '#1b2238', [['Main', 1, 1]]);
put(end, Sky, 0, 0, 0, { w: 320, h: 240 });
put(end, EndText, 0, 70, 0, { w: 320, h: 26 });
put(end, ScoreLine, 0, 110, 0, { w: 320, h: 16 });
put(end, Again, 0, 170, 0, { w: 320, h: 14 });
end.events = [
  N('One end screen for winning and losing: the message comes from the global text "Message".'),
  E([C('system', 'start_of_frame')], [
    A(EndText.id, 'set_text', { v: 'GlobalText("Message")' }),
    A(ScoreLine.id, 'set_text', { v: '"Final score: " + Str(Global("Score"))' }),
  ]),
  E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'goto_frame', { frame: 'Title' })]),
  E([C('input', 'mouse_clicked', { button: 'left', double: false })], [A('frame', 'goto_frame', { frame: 'Title' })]),
];

write(OUT);
