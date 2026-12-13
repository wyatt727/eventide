// Builds the sample game "Lantern Hop" (public/samples/lantern-hop.json).
// All art is drawn here from character grids, so the sample is original and reproducible.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gridToDataUrl } from './png.mjs';
import { newProject, newObjectDef, normalizeProject } from '../src/runtime/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'samples', 'lantern-hop.json');

// ---------------------------------------------------------------- palette and art
const PAL = {
  k: '#1a1423', h: '#7a4226', s: '#f2c29b', w: '#ffffff', b: '#3d72d6', B: '#26478f',
  y: '#ffd35a', l: '#fff3b0', o: '#e8892a', g: '#62c24e', G: '#3b8a2e', d: '#8d5c34', D: '#5f3d22',
  p: '#7d4cc0', P: '#4e2c80', c: '#8ff0ff', r: '#e04848', m: '#c9a46a', M: '#7d5a2e',
};

const HERO_TOP = [
  '................',
  '.....kkkkk......',
  '....khhhhhk.....',
  '...khhhhhhhk....',
  '...khhsssssk....',
  '...khsssskssk...',
  '...kssssssssk...',
  '....kssssssk....',
  '....kbbbbbbk....',
  '...kbbbbbbbbk...',
  '...kbbbbbbbsk.k.',
  '...kbbbbbbbkkyk.',
];
const LANTERN_ROW = (glow) => `....kBBBBBBky${glow}k.`;
const LEGS = {
  stand: ['....kBBkkBBkkkk.', '....kBk..kBk....', '....kkk..kkk....'],
  stepA: ['....kBBkkBBkkkk.', '...kBk....kBk...', '...kkk....kkk...'],
  stepB: ['....kBBBBBkkkkk.', '.....kBkBk......', '.....kkkkk......'],
  jump: ['...kBBk.kBBkkkk.', '...kkk...kkk....', '................'],
};
const hero = (legs, glow = 'l') => [...HERO_TOP, LANTERN_ROW(glow), ...LEGS[legs]];

const GLOOM_BODY = [
  '................',
  '.....kkkkkk.....',
  '...kkppppppkk...',
  '..kppppppppppk..',
  '.kppwwppppwwppk.',
  '.kppwkppppwkppk.',
  '.kppppppppppppk.',
  'kpppppPPPPpppppk',
  'kppppppppppppppk',
  'kPPPPPPPPPPPPPPk',
];
const GLOOM_A = [...GLOOM_BODY, '.kkPPkkkkkkPPkk.', '...kk......kk...'];
const GLOOM_B = [...GLOOM_BODY, '.kPPkkkkkkkkPPk.', '..kk........kk..'];

const SPARK_A = ['...kk...', '..kcck..', '.kcwwck.', 'kcwwwwck', 'kcwwwwck', '.kcwwck.', '..kcck..', '...kk...'];
const SPARK_B = ['........', '...kk...', '..kcck..', '.kcwwck.', '.kcwwck.', '..kcck..', '...kk...', '........'];

const POST = Array.from({ length: 13 }, () => '......kMMk......');
const lanternPost = (lit) => [
  '......kkkk......',
  '.....kooook.....',
  '....kkkkkkkk....',
  lit ? '....kyllllyk....' : '....kyyyyyyk....',
  lit ? '....kylwwlyk....' : '....kyllllyk....',
  lit ? '....kylwwlyk....' : '....kyllllyk....',
  lit ? '....kyllllyk....' : '....kyyyyyyk....',
  '....kyyyyyyk....',
  '....kkkkkkkk....',
  ...POST,
  '....kkMMMMkk....',
  '...kMMMMMMMMk...',
];

const HEART = ['.kk.kk..', 'krrkrrk.', 'krrrrrk.', 'krrrrrk.', '.krrrk..', '..krk...', '...k....'];

const PLANK = ['kkkkkkkkkkkkkkkk', 'kmmmmmmmmmmmmmmk', 'kmMmmmmmmMmmmmmk', 'kMMMMMMMMMMMMMMk', '..kMk......kMk..', '..kkk......kkk..'];

// Deterministic speckles for the ground tiles.
function speckle(x, y, n) {
  return ((x * 73856093) ^ (y * 19349663) ^ (n * 83492791)) % 7 === 0;
}
function tile(fn) {
  const rows = [];
  for (let y = 0; y < 16; y++) {
    let r = '';
    for (let x = 0; x < 16; x++) r += fn(x, y);
    rows.push(r);
  }
  return rows;
}
const GRASS = tile((x, y) => {
  if (y < 3) return speckle(x, y, 1) ? 'G' : 'g';
  if (y === 3) return (x * 5 + 3) % 4 === 0 ? 'g' : x % 3 === 0 ? 'G' : 'd';
  return speckle(x, y, 2) ? 'D' : 'd';
});
const DIRT = tile((x, y) => (speckle(x, y, 3) ? 'D' : 'd'));
const LADDER = tile((x, y) => {
  if (x === 2 || x === 13) return 'k';
  if (x === 3 || x === 12) return 'M';
  if ((y === 3 || y === 11) && x > 3 && x < 12) return 'm';
  if ((y === 2 || y === 4 || y === 10 || y === 12) && x > 3 && x < 12) return 'k';
  return '.';
});

// ---------------------------------------------------------------- project
const p = newProject('Lantern Hop');
p.settings = { width: 320, height: 240, fps: 60, background: '#141a2e', pixelArt: true, fullscreenScale: 'fit' };
p.globals = { values: [{ name: 'Score', value: 0 }, { name: 'Lives', value: 3 }], strings: [{ name: 'Message', value: '' }] };
p.frames = [];
p.notes = 'Sample game for Eventide. Arrow keys run, Space jumps, Up/Down climb ladders.';

let serial = 0;
const id = (prefix) => `${prefix}_${(++serial).toString(36).padStart(3, '0')}`;

function image(name, rows, w, h) {
  const img = gridToDataUrl(rows, PAL, w, h);
  const asset = { id: id('img'), name, w: img.w, h: img.h, data: img.data };
  p.assets.images[asset.id] = asset;
  return asset.id;
}

function object(type, name, props = {}, extra = {}) {
  const d = newObjectDef(type, name);
  d.id = id('obj');
  Object.assign(d.props, props);
  Object.assign(d, extra);
  p.objects[d.id] = d;
  return d;
}

function frames(rows, name, hx, hy, w, h) {
  return rows.map((r, i) => ({ img: image(`${name} ${i + 1}`, r, w, h), hx, hy }));
}

function sound(name, synth) {
  const s = { id: id('snd'), name, kind: 'synth', synth: { noise: false, volume: 0.3, ...synth }, data: null };
  p.assets.sounds[s.id] = s;
  return s.id;
}

// Images
const heroIdle = frames([hero('stand', 'l'), hero('stand', 'w')], 'Hero idle', 8, 16, 16, 16);
const heroWalk = frames([hero('stepA'), hero('stand'), hero('stepB'), hero('stand')], 'Hero walk', 8, 16, 16, 16);
const heroJump = frames([hero('jump', 'w')], 'Hero jump', 8, 16, 16, 16);
const heroFall = frames([hero('stepB', 'w')], 'Hero fall', 8, 16, 16, 16);
const heroClimb = frames([hero('stepA'), hero('stepB')], 'Hero climb', 8, 16, 16, 16);
const gloomFrames = frames([GLOOM_A, GLOOM_B], 'Gloomling', 8, 12, 16, 12);
const sparkFrames = frames([SPARK_A, SPARK_B], 'Spark', 4, 4, 8, 8);
const lanternFrames = frames([lanternPost(false), lanternPost(true)], 'Lantern', 8, 24, 16, 24);
const heartImg = image('Heart', HEART, 8, 7);
const grassImg = image('Grass tile', GRASS, 16, 16);
const dirtImg = image('Dirt tile', DIRT, 16, 16);
const plankImg = image('Plank', PLANK, 16, 6);
const ladderImg = image('Ladder', LADDER, 16, 16);

// Sounds
const sCoin = sound('Spark', { wave: 'square', freq: 988, freqEnd: 1480, duration: 0.1, volume: 0.22 });
const sJump = sound('Jump', { wave: 'square', freq: 300, freqEnd: 620, duration: 0.14, volume: 0.18 });
const sStomp = sound('Stomp', { wave: 'triangle', freq: 420, freqEnd: 90, duration: 0.16, volume: 0.35, noise: true });
const sHurt = sound('Hurt', { wave: 'sawtooth', freq: 320, freqEnd: 70, duration: 0.35, volume: 0.25 });
const sWin = sound('Lantern lit', { wave: 'triangle', freq: 523, freqEnd: 1568, duration: 0.6, volume: 0.3 });

// Objects
const anim = (name, list, speed = 8, loop = true) => ({ name, speed, loop, directions: { 0: list } });
const Hero = object('active', 'Hero', {
  animations: [anim('Stopped', heroIdle, 2), anim('Walking', heroWalk, 10), anim('Jumping', heroJump), anim('Falling', heroFall), anim('Climbing', heroClimb, 6)],
  fineCollision: false,
}, {
  movement: { type: 'platform', speed: 22, accel: 40, decel: 50, gravity: 20, jump: 35, maxFall: 40, player: true, keys: { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' }, jumpKey: 'Space', jumpWithUp: false, variableJump: true, stayInFrame: true, stepUp: 4, climb: 14 },
});
Hero.valueNames = { A: 'Stomps' };
const TitleHero = object('active', 'Title Hero', { animations: [anim('Stopped', heroIdle, 2)], fineCollision: false });
const Gloom = object('active', 'Gloomling', { animations: [anim('Walking', gloomFrames, 5)], fineCollision: true }, {
  movement: { type: 'path', speed: 6, nodes: [{ x: -56, y: 0 }], loop: true, reverse: true, reposition: false },
});
Gloom.valueNames = { A: 'Points' };
Gloom.values = { A: 50 };
const Spark = object('active', 'Spark', { animations: [anim('Stopped', sparkFrames, 4)], fineCollision: false });
const Lantern = object('active', 'Lantern', { animations: [anim('Stopped', [lanternFrames[0]], 1), anim('Lit', [lanternFrames[1], lanternFrames[0], lanternFrames[1]], 6)], fineCollision: false });

const Grass = object('backdrop', 'Grass', { image: grassImg, obstacle: 'obstacle', tile: true });
const Dirt = object('backdrop', 'Dirt', { image: dirtImg, obstacle: 'obstacle', tile: true });
const Plank = object('backdrop', 'Plank', { image: plankImg, obstacle: 'platform', tile: true });
const Ladder = object('backdrop', 'Ladder', { image: ladderImg, obstacle: 'ladder', tile: true });
const Stone = object('quickbackdrop', 'Stone', { shape: 'roundrect', fill: 'gradient', color1: '#9aa3b5', color2: '#5b6276', radius: 4, borderWidth: 1, borderColor: '#1a1423', obstacle: 'obstacle' });
const Sky = object('quickbackdrop', 'Night sky', { shape: 'rect', fill: 'gradient', color1: '#141a2e', color2: '#3a3060', obstacle: 'none' });
const Hill = object('quickbackdrop', 'Hill', { shape: 'ellipse', fill: 'solid', color1: '#243a3a', obstacle: 'none' });
const Moon = object('quickbackdrop', 'Moon', { shape: 'ellipse', fill: 'solid', color1: '#f3eccb', obstacle: 'none' });

const ScoreC = object('counter', 'Score', { value: 0, prefix: 'SCORE ', digits: 5, size: 10, font: 'monospace', color: '#ffd35a' });
const LivesC = object('counter', 'Lives', { value: 3, min: 0, max: 9, display: 'icons', icon: heartImg, iconGap: 2 });

const text = (name, t, size, color, align = 'center', extra = {}) => object('text', name, { text: t, size, color, align, font: 'monospace', bold: true, shadow: true, ...extra });
const TitleText = text('Title', 'LANTERN HOP', 28, '#ffd35a');
const Blurb = text('Blurb', 'Collect sparks, stomp gloomlings\nand light the lantern.', 10, '#d8d4f0', 'center', { bold: false });
const Prompt = text('Prompt', 'Press Space or click to start', 10, '#8ff0ff');
const Hint = text('Hint', 'Arrows run   Space jumps   Up/Down climb', 8, '#9a96b8', 'center', { bold: false, shadow: false });
const LevelName = text('Level name', 'MEADOW', 10, '#d8d4f0', 'right');
const WinText = text('Win text', 'The lantern is lit!', 20, '#ffd35a');
const ScoreLine = text('Score line', 'Final score: 0', 12, '#ffffff');
const AgainText = text('Again', 'Press Space to play again', 10, '#8ff0ff');
const OverText = text('Game over text', 'The night got you...', 18, '#e06a6a');

// ---------------------------------------------------------------- event helpers
const C = (objectId, code, params = {}, negate = false) => ({ id: id('c'), objectId, code, params, negate });
const A = (objectId, code, params = {}) => ({ id: id('a'), objectId, code, params });
const E = (conditions, actions) => ({ type: 'event', id: id('ev'), enabled: true, conditions, actions });
const G = (name, events) => ({ type: 'group', id: id('grp'), name, active: true, collapsed: false, events });
const N = (t, color = '#e8d56a') => ({ type: 'comment', id: id('cm'), text: t, color });

function frame(name, w, h, background, layers) {
  const f = {
    id: id('frm'), name, width: w, height: h, background,
    layers: layers.map(([n, sx, sy]) => ({ id: id('lay'), name: n, visible: true, locked: false, scrollX: sx, scrollY: sy })),
    instances: [],
    events: [],
  };
  p.frames.push(f);
  return f;
}
function put(f, def, x, y, layer = 0, size = {}) {
  const inst = { id: id('ins'), objectId: def.id, x, y, layer, ...size };
  f.instances.push(inst);
  return inst;
}

// ---------------------------------------------------------------- frame 1: Title
const title = frame('Title', 320, 240, '#141a2e', [['Main', 1, 1]]);
put(title, Sky, 0, 0, 0, { w: 320, h: 240 });
put(title, Moon, 238, 24, 0, { w: 36, h: 36 });
put(title, Hill, -40, 170, 0, { w: 240, h: 120 });
put(title, Hill, 150, 180, 0, { w: 260, h: 110 });
put(title, Grass, 0, 208, 0, { w: 320, h: 16 });
put(title, Dirt, 0, 224, 0, { w: 320, h: 16 });
put(title, TitleText, 0, 52, 0, { w: 320, h: 36 });
put(title, Blurb, 0, 96, 0, { w: 320, h: 30 });
put(title, Prompt, 0, 150, 0, { w: 320, h: 14 });
put(title, Hint, 0, 228, 0, { w: 320, h: 10 });
put(title, TitleHero, 160, 208);
put(title, Spark, 120, 190);
put(title, Spark, 200, 190);
title.events = [
  N('Title screen: reset the game, then wait for Space or a click.'),
  E([C('system', 'start_of_frame')], [A('system', 'set_global', { g: 'Score', v: '0' }), A('system', 'set_global', { g: 'Lives', v: '3' })]),
  E([C('timer', 'every', { seconds: '0.5' })], [A(Prompt.id, 'set_alpha', { v: 'If(Opacity("Prompt") = 100, 25, 100)' })]),
  E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'next_frame')]),
  E([C('input', 'key_pressed', { key: 'Enter' })], [A('frame', 'next_frame')]),
  E([C('input', 'mouse_clicked', { button: 'left', double: false })], [A('frame', 'next_frame')]),
];

// ---------------------------------------------------------------- frame 2: Meadow (the level)
const lvl = frame('Meadow', 960, 240, '#141a2e', [['Sky', 0.25, 1], ['Main', 1, 1], ['HUD', 0, 0]]);
// Parallax scenery (layer 0)
put(lvl, Sky, 0, 0, 0, { w: 560, h: 240 });
put(lvl, Moon, 250, 26, 0, { w: 34, h: 34 });
put(lvl, Hill, -30, 160, 0, { w: 220, h: 140 });
put(lvl, Hill, 150, 175, 0, { w: 260, h: 120 });
put(lvl, Hill, 360, 165, 0, { w: 240, h: 130 });
// Ground with two pits (layer 1)
for (const [x0, x1] of [[0, 320], [368, 640], [688, 960]]) {
  put(lvl, Grass, x0, 208, 1, { w: x1 - x0, h: 16 });
  put(lvl, Dirt, x0, 224, 1, { w: x1 - x0, h: 16 });
}
put(lvl, Plank, 144, 160, 1, { w: 64, h: 6 });
put(lvl, Plank, 296, 150, 1, { w: 80, h: 6 });
put(lvl, Stone, 448, 176, 1, { w: 32, h: 32 });
put(lvl, Ladder, 560, 112, 1, { w: 16, h: 96 });
put(lvl, Plank, 544, 112, 1, { w: 96, h: 6 });
put(lvl, Plank, 624, 150, 1, { w: 80, h: 6 });
put(lvl, Stone, 800, 192, 1, { w: 48, h: 16 });
// Pickups
for (const [x, y] of [[160, 148], [176, 148], [192, 148], [336, 120], [600, 100], [616, 100], [632, 100], [652, 138], [676, 138], [724, 196], [740, 196], [756, 196]]) put(lvl, Spark, x, y, 1);
// Hazards
put(lvl, Gloom, 270, 208, 1);
put(lvl, Gloom, 540, 208, 1);
put(lvl, Gloom, 900, 208, 1);
// Hero and goal
put(lvl, Hero, 40, 208, 1);
put(lvl, Lantern, 936, 208, 1);
// HUD (layer 2 does not scroll)
put(lvl, ScoreC, 8, 6, 2, { w: 120, h: 12 });
put(lvl, LivesC, 8, 20, 2, { w: 60, h: 8 });
put(lvl, LevelName, 200, 6, 2, { w: 112, h: 12 });

lvl.events = [
  N('Lantern Hop. Arrow keys run, Space jumps, Up and Down climb the ladder.'),
  E([C('system', 'start_of_frame')], [
    A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
    A(LivesC.id, 'set_counter', { v: 'Global("Lives")' }),
  ]),
  E([C('system', 'always')], [A('frame', 'center_display', { x: 'X("Hero")', y: 'Y("Hero") - 24' })]),
  E([C(Hero.id, 'is_jumping'), C('system', 'once')], [A('sound', 'play_sound', { sound: sJump, volume: '100', loop: false })]),
  G('Pickups', [
    E([C(Hero.id, 'collides', { other: Spark.id })], [
      A(Spark.id, 'destroy'),
      A('system', 'add_global', { g: 'Score', v: '10' }),
      A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
      A('sound', 'play_sound', { sound: sCoin, volume: '100', loop: false }),
    ]),
  ]),
  G('Hazards', [
    N('Landing on a gloomling squashes it. Touching one any other way costs a life.', '#9fd3ff'),
    E([C(Hero.id, 'collides', { other: Gloom.id }), C(Hero.id, 'is_falling')], [
      A('system', 'add_global', { g: 'Score', v: 'Value("Gloomling", "Points")' }),
      A(Gloom.id, 'destroy'),
      A(Hero.id, 'jump'),
      A(Hero.id, 'add_value', { letter: 'A', v: '1' }),
      A(ScoreC.id, 'set_counter', { v: 'Global("Score")' }),
      A('sound', 'play_sound', { sound: sStomp, volume: '100', loop: false }),
    ]),
    E([C(Hero.id, 'collides', { other: Gloom.id }), C(Hero.id, 'is_falling', {}, true)], [
      A('system', 'sub_global', { g: 'Lives', v: '1' }),
      A('sound', 'play_sound', { sound: sHurt, volume: '100', loop: false }),
      A('frame', 'restart_frame'),
    ]),
    E([C(Hero.id, 'compare_y', { op: '>', v: 'FrameHeight + 32' })], [
      A('system', 'sub_global', { g: 'Lives', v: '1' }),
      A('sound', 'play_sound', { sound: sHurt, volume: '100', loop: false }),
      A('frame', 'restart_frame'),
    ]),
    E([C('system', 'compare_global', { g: 'Lives', op: '<=', v: '0' })], [A('frame', 'goto_frame', { frame: 'Game Over' })]),
  ]),
  G('Goal', [
    E([C(Hero.id, 'collides', { other: Lantern.id })], [
      A(Lantern.id, 'set_anim', { anim: 'Lit' }),
      A(Hero.id, 'disable_control'),
      A('timer', 'set_timer', { seconds: '0' }),
      A(Hero.id, 'set_value', { letter: 'B', v: '1' }),
      A('sound', 'play_sound', { sound: sWin, volume: '100', loop: false }),
    ]),
    E([C(Hero.id, 'compare_value', { letter: 'B', op: '=', v: '1' }), C('timer', 'timer_greater', { seconds: '1.2' })], [A('frame', 'next_frame')]),
  ]),
  E([C('input', 'key_pressed', { key: 'Escape' })], [A('frame', 'goto_frame', { frame: 'Title' })]),
];

// ---------------------------------------------------------------- frame 3: win
const win = frame('Lantern Lit', 320, 240, '#1d1a33', [['Main', 1, 1]]);
put(win, Sky, 0, 0, 0, { w: 320, h: 240 });
put(win, WinText, 0, 70, 0, { w: 320, h: 26 });
put(win, ScoreLine, 0, 110, 0, { w: 320, h: 16 });
put(win, AgainText, 0, 170, 0, { w: 320, h: 14 });
put(win, Lantern, 160, 230);
win.events = [
  E([C('system', 'start_of_frame')], [
    A(ScoreLine.id, 'set_text', { v: '"Final score: " + Str(Global("Score"))' }),
    A(Lantern.id, 'set_anim', { anim: 'Lit' }),
  ]),
  E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'goto_frame', { frame: 'Title' })]),
];

// ---------------------------------------------------------------- frame 4: game over
const over = frame('Game Over', 320, 240, '#120d18', [['Main', 1, 1]]);
put(over, OverText, 0, 90, 0, { w: 320, h: 24 });
put(over, AgainText, 0, 150, 0, { w: 320, h: 14 });
over.events = [E([C('input', 'key_pressed', { key: 'Space' })], [A('frame', 'goto_frame', { frame: 'Title' })])];

normalizeProject(p);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(p)}\n`);
const kb = (Buffer.byteLength(JSON.stringify(p)) / 1024).toFixed(1);
console.log(`Wrote ${OUT} (${kb} KB, ${p.frames.length} frames, ${Object.keys(p.objects).length} objects, ${Object.keys(p.assets.images).length} images)`);
