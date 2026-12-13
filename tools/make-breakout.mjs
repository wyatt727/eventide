// Builds the second sample game "Brick Breaker" (public/samples/brick-breaker.json).
// Shows off the 1.1 additions: loops that lay out the wall, flags for tough bricks, a cool-down on the paddle,
// particle sprays, display shake, fades and flashing. All art is drawn here from character grids.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newProject } from '../src/runtime/index.js';
import { makeKit } from './sample-kit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'samples', 'brick-breaker.json');

// ---------------------------------------------------------------- palette and art
const PAL = {
  k: '#14101c', w: '#ffffff', l: '#d9e2f2', g: '#8a94ab', G: '#565e73',
  r: '#e0504a', R: '#9e2f2f', o: '#f0943c', O: '#a85d1d', y: '#f4d35e', Y: '#a88d27',
  e: '#5cc06a', E: '#2f7d3b', b: '#4f8fe8', B: '#2c5aa6', c: '#8ff0ff', C: '#3aa6c0', p: '#d070e0',
};

const brick = (face, edge, crack = false) => {
  const rows = [];
  for (let y = 0; y < 10; y++) {
    let r = '';
    for (let x = 0; x < 28; x++) {
      if (y === 0 || y === 9 || x === 0 || x === 27) r += 'k';
      else if (y === 1 || x === 1) r += 'w';
      else if (y === 8 || x === 26) r += edge;
      else if (crack && ((x === 9 && y > 1 && y < 5) || (x === 10 && y >= 5 && y < 8) || (x === 18 && y > 2 && y < 7) || (y === 4 && x > 9 && x < 14))) r += 'k';
      else r += face;
    }
    rows.push(r);
  }
  return rows;
};
const PADDLE = [
  '..kkkkkkkkkkkkkkkkkkkkkkkkkkkk..',
  '.kcwwwwwwwwwwwwwwwwwwwwwwwwwwck.',
  'kccllllllllllllllllllllllllllcck',
  'kCCbbbbbbbbbbbbbbbbbbbbbbbbbbCCk',
  '.kCBBBBBBBBBBBBBBBBBBBBBBBBBBCk.',
  '..kkkkkkkkkkkkkkkkkkkkkkkkkkkk..',
];
const BALL = ['.kkkk.', 'kwwllk', 'kwllgk', 'klllgk', 'klggGk', '.kkkk.'];
const SPARK = ['.y.', 'yww', '.y.'];
const HEART = ['.kk.kk..', 'krrkrrk.', 'krrrrrk.', 'krrrrrk.', '.krrrk..', '..krk...', '...k....'];

// ---------------------------------------------------------------- project
const p = newProject('Brick Breaker');
p.settings = { width: 320, height: 240, fps: 60, background: '#10131f', pixelArt: true, fullscreenScale: 'fit' };
p.globals = { values: [{ name: 'Score', value: 0 }, { name: 'Lives', value: 3 }], strings: [{ name: 'Message', value: '' }] };
p.frames = [];
p.notes = 'Second sample game for Eventide. Left/Right move the paddle, Space (or a click) launches the ball. The top row needs two hits.';

const { image, object, sound, anim, text, C, A, E, G, N, frame, put, snd, write } = makeKit(p, PAL);

// Images
const brickFrames = [
  ['Steel', brick('g', 'G')],
  ['Red', brick('r', 'R')],
  ['Orange', brick('o', 'O')],
  ['Yellow', brick('y', 'Y')],
  ['Green', brick('e', 'E')],
  ['Cracked steel', brick('g', 'G', true)],
].map(([n, rows]) => ({ img: image(`Brick ${n}`, rows, 28, 10), hx: 14, hy: 5 }));
const paddleImg = image('Paddle', PADDLE, 32, 6);
const ballImg = image('Ball', BALL, 6, 6);
const sparkImg = image('Spark', SPARK, 3, 3);
const heartImg = image('Heart', HEART, 8, 7);

// Sounds
const sBip = sound('Paddle', { wave: 'square', freq: 520, freqEnd: 600, duration: 0.06, volume: 0.18 });
const sPop = sound('Brick', { wave: 'square', freq: 880, freqEnd: 1320, duration: 0.07, volume: 0.18 });
const sClink = sound('Clink', { wave: 'triangle', freq: 1400, freqEnd: 900, duration: 0.09, volume: 0.25 });
const sDrop = sound('Ball lost', { wave: 'sawtooth', freq: 300, freqEnd: 60, duration: 0.4, volume: 0.25 });
const sWin = sound('Cleared', { wave: 'triangle', freq: 523, freqEnd: 1568, duration: 0.6, volume: 0.3 });

// Objects
const Paddle = object('active', 'Paddle', { animations: [anim('Stopped', [{ img: paddleImg, hx: 16, hy: 3 }], 0)], fineCollision: false }, {
  movement: { type: 'eightdir', speed: 60, accel: 100, decel: 100, dirs: 4, player: true, keys: { left: 'ArrowLeft', right: 'ArrowRight', up: '', down: '' }, blocked: true },
});
const Ball = object('active', 'Ball', { animations: [anim('Stopped', [{ img: ballImg, hx: 3, hy: 3 }], 0)], fineCollision: false }, {
  movement: { type: 'bouncing', speed: 0, dirs: [8], decel: 0, randomizer: 0, bounceObstacles: true, bounceEdges: false },
});
Ball.valueNames = { A: 'In play' };
const Brick = object('active', 'Brick', { animations: [anim('Stopped', brickFrames, 0)], fineCollision: false });
Brick.valueNames = { A: 'Points' };
const Spark = object('active', 'Spark', { animations: [anim('Stopped', [{ img: sparkImg, hx: 1, hy: 1 }], 0)], fineCollision: false });
const Wall = object('quickbackdrop', 'Wall', { shape: 'rect', fill: 'gradient', color1: '#3a4260', color2: '#232842', obstacle: 'obstacle' });
const Floor = object('quickbackdrop', 'Glow', { shape: 'rect', fill: 'gradient', color1: '#10131f', color2: '#1c2540', obstacle: 'none' });

const ScoreC = object('counter', 'Score', { value: 0, prefix: 'SCORE ', digits: 5, size: 10, font: 'monospace', color: '#f4d35e' });
const LivesC = object('counter', 'Lives', { value: 3, min: 0, max: 9, display: 'icons', icon: heartImg, iconGap: 2 });
const TitleText = text('Title', 'BRICK BREAKER', 26, '#8ff0ff');
const Blurb = text('Blurb', 'Break every brick. The grey ones\nat the top need two hits.', 10, '#d9e2f2', 'center', { bold: false });
const Prompt = text('Prompt', 'Press Space or click to start', 10, '#f4d35e');
const Hint = text('Hint', 'Left/Right move   Space launches', 8, '#8a94ab', 'center', { bold: false, shadow: false });
const Launch = text('Launch hint', 'Space to launch', 8, '#8a94ab', 'center', { bold: false, shadow: false });
const EndText = text('End text', '', 20, '#f4d35e');
const ScoreLine = text('Score line', 'Final score: 0', 12, '#ffffff');
const Again = text('Again', 'Press Space to play again', 10, '#8ff0ff');

// ---------------------------------------------------------------- frame 1: Title
const title = frame('Title', 320, 240, '#10131f', [['Main', 1, 1]]);
put(title, Floor, 0, 120, 0, { w: 320, h: 120 });
put(title, TitleText, 0, 50, 0, { w: 320, h: 32 });
put(title, Blurb, 0, 96, 0, { w: 320, h: 30 });
put(title, Prompt, 0, 160, 0, { w: 320, h: 14 });
put(title, Hint, 0, 226, 0, { w: 320, h: 10 });
put(title, Paddle, 160, 205);
put(title, Ball, 182, 190);
title.events = [
  N('Title screen: the title fades in and the prompt blinks until you press Space or click.'),
  E([C('system', 'start_of_frame')], [
    A('system', 'set_global', { g: 'Score', v: '0' }),
    A('system', 'set_global', { g: 'Lives', v: '3' }),
    A(TitleText.id, 'fade_in', { seconds: '1' }),
    A(Prompt.id, 'flash', { seconds: '3600', interval: '0.5' }),
    A(Paddle.id, 'disable_control'),
  ]),
  E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'next_frame')]),
  E([C('input', 'key_pressed', { key: 'Enter' })], [A('frame', 'next_frame')]),
  E([C('input', 'mouse_clicked', { button: 'left', double: false })], [A('frame', 'next_frame')]),
];

// ---------------------------------------------------------------- frame 2: the wall
const play = frame('Play', 320, 240, '#10131f', [['Main', 1, 1], ['HUD', 0, 0]]);
put(play, Floor, 0, 140, 0, { w: 320, h: 100 });
put(play, Wall, 0, 16, 0, { w: 320, h: 4 });
put(play, Wall, 0, 16, 0, { w: 6, h: 224 });
put(play, Wall, 314, 16, 0, { w: 6, h: 224 });
put(play, Paddle, 160, 222);
put(play, Ball, 160, 215);
put(play, Launch, 0, 180, 0, { w: 320, h: 10 });
put(play, ScoreC, 6, 3, 1, { w: 120, h: 12 });
put(play, LivesC, 270, 5, 1, { w: 46, h: 8 });

const ballOnPaddle = C(Ball.id, 'compare_value', { letter: 'A', op: '=', v: '0' });
const launch = [
  A(Ball.id, 'set_value', { letter: 'A', v: '1' }),
  A(Ball.id, 'set_direction', { dir: '6 + Random(5)' }),
  A(Ball.id, 'set_speed', { v: '45' }),
  A(Launch.id, 'fade_out', { seconds: '0.3', destroy: true }),
];
play.events = [
  N('Brick Breaker. Left/Right move the paddle, Space or a click launches the ball.'),
  G('Build the wall', [
    N('Two nested loops lay out 5 rows of 10 bricks. LoopIndex picks the colour, the position and the points.', '#9fd3ff'),
    E([C('system', 'start_of_frame')], [
      A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
      A(LivesC.id, 'set_counter', { v: 'Global("Lives")' }),
      A('system', 'start_loop', { name: '"row"', times: '5' }),
    ]),
    E([C('system', 'on_loop', { name: '"row"' })], [A('system', 'start_loop', { name: '"col"', times: '10' })]),
    E([C('system', 'on_loop', { name: '"col"' })], [
      A('create', 'create_object', { object: Brick.id, x: '25 + LoopIndex("col") * 30', y: '34 + LoopIndex("row") * 12', relativeTo: '', layer: '0' }),
      A(Brick.id, 'set_anim_frame', { v: 'LoopIndex("row")' }),
      A(Brick.id, 'set_value', { letter: 'A', v: '(5 - LoopIndex("row")) * 10' }),
    ]),
    N('Flag 0 marks a tough brick: the grey top row takes two hits.', '#9fd3ff'),
    E([C('system', 'start_of_frame'), C(Brick.id, 'compare_y', { op: '<', v: '40' })], [A(Brick.id, 'flag_on', { flag: '0' })]),
  ]),
  G('Ball and paddle', [
    E([ballOnPaddle], [A(Ball.id, 'set_position', { x: 'X("Paddle")', y: 'Y("Paddle") - 7', relativeTo: '' })]),
    E([C('input', 'key_pressed', { key: 'Space' }), ballOnPaddle], launch),
    E([C('input', 'mouse_clicked', { button: 'left', double: false }), ballOnPaddle], launch),
    N('Where the ball lands on the paddle sets its new angle (never straight up, so it cannot get stuck). "Restrict actions" stops a double hit.', '#9fd3ff'),
    E([C(Ball.id, 'collides', { other: Paddle.id }), C('system', 'restrict', { seconds: '0.1' })], [
      A(Ball.id, 'set_direction', { dir: 'If(Abs(X("Ball") - X("Paddle")) < 2, 7 + Random(2) * 2, 8 - Clamp(Round((X("Ball") - X("Paddle")) / 4), -5, 5))' }),
      A(Ball.id, 'set_y', { v: 'Y("Paddle") - 7' }),
      snd(sBip),
    ]),
  ]),
  G('Bricks', [
    E([C(Ball.id, 'collides', { other: Brick.id }), C(Brick.id, 'flag_is_on', { flag: '0' }, true)], [
      A(Ball.id, 'bounce'),
      A('system', 'add_global', { g: 'Score', v: 'Value("Brick", "Points")' }),
      A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
      A(Brick.id, 'spray', { object: Spark.id, count: '10', speed: '35', life: '0.4' }),
      A('frame', 'shake', { seconds: '0.1', strength: '2' }),
      A(Brick.id, 'destroy'),
      snd(sPop),
    ]),
    E([C(Ball.id, 'collides', { other: Brick.id }), C(Brick.id, 'flag_is_on', { flag: '0' })], [
      A(Ball.id, 'bounce'),
      A(Brick.id, 'flag_off', { flag: '0' }),
      A(Brick.id, 'set_anim_frame', { v: '5' }),
      A(Brick.id, 'flash', { seconds: '0.2', interval: '0.05' }),
      snd(sClink),
    ]),
  ]),
  G('Lives and winning', [
    E([C(Ball.id, 'compare_y', { op: '>', v: 'FrameHeight() + 8' })], [
      A('system', 'sub_global', { g: 'Lives', v: '1' }),
      A(LivesC.id, 'set_counter', { v: 'Global("Lives")' }),
      A(Ball.id, 'stop'),
      A(Ball.id, 'set_value', { letter: 'A', v: '0' }),
      A(Paddle.id, 'flash', { seconds: '1', interval: '0.1' }),
      A('frame', 'shake', { seconds: '0.3', strength: '4' }),
      snd(sDrop),
    ]),
    E([C('system', 'compare_global', { g: 'Lives', op: '<=', v: '0' })], [
      A('system', 'set_global_string', { g: 'Message', v: '"Game over"' }),
      A('frame', 'goto_frame', { frame: 'End' }),
    ]),
    E([C(Brick.id, 'count', { op: '=', v: '0' }), C('system', 'once')], [
      A('system', 'set_global_string', { g: 'Message', v: '"Wall cleared!"' }),
      A(Ball.id, 'stop'),
      A(Ball.id, 'set_value', { letter: 'A', v: '2' }),
      A(Ball.id, 'fade_out', { seconds: '0.6', destroy: false }),
      A('timer', 'set_timer', { seconds: '0' }),
      snd(sWin),
    ]),
    E([C(Brick.id, 'count', { op: '=', v: '0' }), C('timer', 'timer_greater', { seconds: '1.5' })], [A('frame', 'goto_frame', { frame: 'End' })]),
  ]),
  E([C('input', 'key_pressed', { key: 'Escape' })], [A('frame', 'goto_frame', { frame: 'Title' })]),
];

// ---------------------------------------------------------------- frame 3: end
const end = frame('End', 320, 240, '#10131f', [['Main', 1, 1]]);
put(end, Floor, 0, 120, 0, { w: 320, h: 120 });
put(end, EndText, 0, 70, 0, { w: 320, h: 26 });
put(end, ScoreLine, 0, 110, 0, { w: 320, h: 16 });
put(end, Again, 0, 170, 0, { w: 320, h: 14 });
end.events = [
  E([C('system', 'start_of_frame')], [
    A(EndText.id, 'set_text', { v: 'GlobalText("Message")' }),
    A(ScoreLine.id, 'set_text', { v: '"Final score: " + Str(Global("Score"))' }),
    A(EndText.id, 'fade_in', { seconds: '0.6' }),
  ]),
  E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'goto_frame', { frame: 'Title' })]),
  E([C('input', 'mouse_clicked', { button: 'left', double: false })], [A('frame', 'goto_frame', { frame: 'Title' })]),
];

write(OUT);
