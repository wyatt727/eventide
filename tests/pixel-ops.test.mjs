import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Bitmap, makePlot, stamp, drawLine, drawRect, drawEllipse, ellipsePoints, constrainEnd, floodFill, replaceColor, fillAt,
  ANCHORS, normalizeAnchor, anchorOffset, resizeCanvas, describeCanvasChange, PALETTES, normalizePalette, addToPalette,
  removeFromPalette, pictureColors, normalizeHex, CUSTOM_PALETTE_MAX, cropBitmap,
} from '../src/editor/pixel-ops.js';

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

/** Draw with a fresh w x h bitmap and return it as rows of '#' and '.'. */
function render(w, h, fn) {
  const bm = new Bitmap(w, h);
  fn(makePlot(bm, RED), bm);
  return ascii(bm);
}
function ascii(bm) {
  const rows = [];
  for (let y = 0; y < bm.h; y++) {
    let r = '';
    for (let x = 0; x < bm.w; x++) r += bm.get(x, y)[3] ? '#' : '.';
    rows.push(r);
  }
  return rows;
}
const count = (rows) => rows.join('').split('').filter((c) => c === '#').length;

// ------------------------------------------------------------------ ellipses
test('circle outline fills its box exactly and is symmetric', () => {
  for (const n of [1, 2, 5, 7, 8, 13]) {
    const rows = render(n, n, (plot) => drawEllipse(plot, 0, 0, n - 1, n - 1));
    // touches all four edges of the box
    assert.ok(rows[0].includes('#') && rows[n - 1].includes('#'), `${n}: top and bottom rows`);
    assert.ok(rows.some((r) => r[0] === '#') && rows.some((r) => r[n - 1] === '#'), `${n}: left and right columns`);
    // mirror symmetric both ways and across the diagonal
    for (let y = 0; y < n; y++) {
      assert.equal(rows[y], [...rows[y]].reverse().join(''), `${n}: left-right symmetric`);
      assert.equal(rows[y], rows[n - 1 - y], `${n}: up-down symmetric`);
      for (let x = 0; x < n; x++) assert.equal(rows[y][x], rows[x][y], `${n}: diagonal symmetric`);
    }
  }
});

test('7x7 circle looks like a circle', () => {
  assert.deepEqual(render(7, 7, (plot) => drawEllipse(plot, 0, 0, 6, 6)), [
    '..###..',
    '.#...#.',
    '#.....#',
    '#.....#',
    '#.....#',
    '.#...#.',
    '..###..',
  ]);
});

test('ovals can be drawn in any corner order and in thin boxes', () => {
  const a = render(12, 6, (plot) => drawEllipse(plot, 0, 0, 11, 5));
  const b = render(12, 6, (plot) => drawEllipse(plot, 11, 5, 0, 0));
  assert.deepEqual(a, b);
  assert.deepEqual(render(6, 1, (plot) => drawEllipse(plot, 0, 0, 5, 0)), ['######']);
  assert.deepEqual(render(1, 4, (plot) => drawEllipse(plot, 0, 0, 0, 3)), ['#', '#', '#', '#']);
  assert.deepEqual(render(1, 1, (plot) => drawEllipse(plot, 0, 0, 0, 0)), ['#']);
});

test('filled oval has no holes and covers the outline', () => {
  const outline = render(10, 5, (plot) => drawEllipse(plot, 0, 0, 9, 4));
  const filled = render(10, 5, (plot) => drawEllipse(plot, 0, 0, 9, 4, 1, true));
  for (let y = 0; y < 5; y++) {
    const r = filled[y];
    const first = r.indexOf('#');
    const last = r.lastIndexOf('#');
    assert.ok(first >= 0, 'every row has pixels');
    assert.equal(r.slice(first, last + 1).includes('.'), false, 'no gaps inside a row');
    for (let x = 0; x < 10; x++) if (outline[y][x] === '#') assert.equal(r[x], '#');
  }
  assert.ok(count(filled) > count(outline));
});

test('ellipse points stay inside the box', () => {
  for (const pt of ellipsePoints(3, 2, 17, 9)) {
    assert.ok(pt[0] >= 3 && pt[0] <= 17 && pt[1] >= 2 && pt[1] <= 9, `${pt} inside`);
  }
});

test('thick brushes stamp a square around each point', () => {
  const rows = render(5, 5, (plot) => stamp(plot, 2, 2, 3));
  assert.deepEqual(rows, ['.....', '.###.', '.###.', '.###.', '.....']);
  assert.equal(count(render(9, 9, (plot) => drawEllipse(plot, 1, 1, 7, 7, 2))) > count(render(9, 9, (plot) => drawEllipse(plot, 1, 1, 7, 7))), true);
});

// ------------------------------------------------------------------ lines, rectangles, Shift
test('lines and rectangles', () => {
  assert.deepEqual(render(4, 4, (plot) => drawLine(plot, 0, 0, 3, 3)), ['#...', '.#..', '..#.', '...#']);
  assert.deepEqual(render(4, 3, (plot) => drawRect(plot, 0, 0, 3, 2)), ['####', '#..#', '####']);
  assert.deepEqual(render(4, 3, (plot) => drawRect(plot, 3, 2, 0, 0, 1, true)), ['####', '####', '####']);
});

test('Shift makes squares, circles and 45-degree lines', () => {
  assert.deepEqual(constrainEnd({ x: 0, y: 0 }, { x: 10, y: 4 }, 'rect'), { x: 10, y: 10 });
  assert.deepEqual(constrainEnd({ x: 5, y: 5 }, { x: 1, y: 12 }, 'ellipse'), { x: -2, y: 12 });
  assert.deepEqual(constrainEnd({ x: 0, y: 0 }, { x: 10, y: 2 }, 'line'), { x: 10, y: 0 }, 'nearly flat snaps flat');
  assert.deepEqual(constrainEnd({ x: 0, y: 0 }, { x: 1, y: -9 }, 'line'), { x: 0, y: -9 }, 'nearly upright snaps upright');
  const d = constrainEnd({ x: 0, y: 0 }, { x: 8, y: 6 }, 'line');
  assert.equal(Math.abs(d.x), Math.abs(d.y), 'diagonal');
  assert.ok(d.x > 0 && d.y > 0);
});

// ------------------------------------------------------------------ mirror
test('mirror drawing copies strokes across the middle', () => {
  const bm = new Bitmap(6, 4);
  const plot = makePlot(bm, RED, { x: true, y: false });
  plot(0, 1);
  assert.deepEqual(ascii(bm), ['......', '#....#', '......', '......']);
  const bm2 = new Bitmap(5, 5);
  const both = makePlot(bm2, RED, { x: true, y: true });
  both(1, 0);
  assert.deepEqual(ascii(bm2), ['.#.#.', '.....', '.....', '.....', '.#.#.']);
});

// ------------------------------------------------------------------ fills
test('fill only spreads through touching pixels; Shift-fill swaps a color everywhere', () => {
  const bm = new Bitmap(5, 1);
  bm.set(0, 0, BLUE);
  bm.set(4, 0, BLUE);
  bm.set(2, 0, RED);
  assert.equal(floodFill(bm, 0, 0, RED), true);
  assert.deepEqual(bm.get(4, 0), BLUE, 'not touching, not filled');
  assert.equal(floodFill(bm, 0, 0, RED), false, 'same color: nothing to do');
  bm.set(0, 0, BLUE);
  assert.equal(replaceColor(bm, 0, 0, [0, 255, 0, 255]), true);
  assert.deepEqual(bm.get(4, 0), [0, 255, 0, 255]);
  assert.deepEqual(bm.get(2, 0), RED, 'other colors stay');
});

test('fill with mirror fills the matching area on the other side too', () => {
  const bm = new Bitmap(5, 1);
  bm.set(2, 0, RED); // a wall in the middle
  assert.equal(fillAt(bm, 0, 0, BLUE, { mirror: { x: true } }), true);
  assert.deepEqual(ascii(bm), ['#####']);
  assert.deepEqual(bm.get(4, 0), BLUE);
});

// ------------------------------------------------------------------ canvas size
test('anchor offsets put the old picture where you asked', () => {
  assert.deepEqual(anchorOffset(4, 4, 8, 6, 'tl'), { dx: 0, dy: 0 });
  assert.deepEqual(anchorOffset(4, 4, 8, 6, 'mc'), { dx: 2, dy: 1 });
  assert.deepEqual(anchorOffset(4, 4, 8, 6, 'br'), { dx: 4, dy: 2 });
  assert.deepEqual(anchorOffset(4, 4, 8, 6, 'bc'), { dx: 2, dy: 2 });
  assert.deepEqual(anchorOffset(8, 8, 4, 4, 'br'), { dx: -4, dy: -4 }, 'shrinking cuts from the far side');
  assert.equal(normalizeAnchor('center'), 'mc', 'old saved value still works');
  assert.equal(normalizeAnchor('nonsense'), 'tl');
  assert.equal(ANCHORS.length, 9);
});

test('canvas resize keeps every pixel the same size and in place relative to the anchor', () => {
  const bm = new Bitmap(2, 2);
  bm.set(0, 0, RED);
  bm.set(1, 1, BLUE);
  const grown = resizeCanvas(bm, 4, 4, 'br');
  assert.equal(grown.bm.w, 4);
  assert.equal(grown.bm.h, 4);
  assert.deepEqual([grown.dx, grown.dy], [2, 2]);
  assert.deepEqual(grown.bm.get(2, 2), RED);
  assert.deepEqual(grown.bm.get(3, 3), BLUE);
  assert.equal(grown.bm.get(0, 0)[3], 0, 'new space is transparent');
  const back = resizeCanvas(grown.bm, 2, 2, 'br');
  assert.deepEqual(ascii(back.bm), ascii(bm), 'shrinking from the same anchor gives the original back');
  assert.deepEqual(back.bm.get(1, 1), BLUE);
  const mid = resizeCanvas(bm, 1, 1, 'tl');
  assert.deepEqual(mid.bm.get(0, 0), RED);
  assert.deepEqual(cropBitmap(bm, 1, 1, 1, 1).get(0, 0), BLUE);
});

test('canvas size hint says what will happen in plain words', () => {
  assert.equal(describeCanvasChange(16, 16, 16, 16, 'mc'), 'No change.');
  assert.match(describeCanvasChange(16, 16, 24, 16, 'ml'), /Adds empty space: 8 on the right/);
  assert.match(describeCanvasChange(16, 16, 8, 16, 'ml'), /Cuts off/);
  assert.match(describeCanvasChange(16, 16, 20, 20, 'mc'), /2 on the left.*2 on the right.*2 on the top.*2 on the bottom/);
});

// ------------------------------------------------------------------ palettes
test('preset palettes are valid and include the classics', () => {
  const ids = PALETTES.map((p) => p.id);
  for (const id of ['eventide', 'pico8', 'db16', 'db32', 'nes', 'gameboy']) assert.ok(ids.includes(id), id);
  const size = Object.fromEntries(PALETTES.map((p) => [p.id, p.colors.length]));
  assert.equal(size.pico8, 16);
  assert.equal(size.db16, 16);
  assert.equal(size.db32, 32);
  assert.equal(size.gameboy, 4);
  assert.ok(size.nes >= 52);
  for (const p of PALETTES) {
    for (const c of p.colors) assert.match(c, /^#[0-9a-f]{6}$/, `${p.id} ${c}`);
    assert.equal(new Set(p.colors).size, p.colors.length, `${p.id} has no repeats`);
  }
});

test('custom palette: add, skip repeats, remove, clean up', () => {
  let pal = [];
  pal = addToPalette(pal, '#FF0000');
  pal = addToPalette(pal, 'ff0000');
  pal = addToPalette(pal, '#0f0');
  assert.deepEqual(pal, ['#ff0000', '#00ff00']);
  pal = removeFromPalette(pal, '#FF0000');
  assert.deepEqual(pal, ['#00ff00']);
  assert.deepEqual(addToPalette(pal, 'not a color'), pal);
  assert.deepEqual(normalizePalette(['#ABCDEF', 'junk', '#abcdef', 5, null, '#123']), ['#abcdef', '#112233']);
  assert.deepEqual(normalizePalette('nope'), []);
  const full = Array.from({ length: CUSTOM_PALETTE_MAX }, (_, i) => `#${i.toString(16).padStart(6, '0')}`);
  assert.equal(addToPalette(full, '#ffffff').length, CUSTOM_PALETTE_MAX, 'stays at the limit');
  assert.equal(normalizeHex('#AbC'), '#aabbcc');
  assert.equal(normalizeHex('12345g'), null);
});

test('colors in this picture: most used first, transparent ignored', () => {
  const bm = new Bitmap(3, 2);
  bm.set(0, 0, RED);
  bm.set(1, 0, BLUE);
  bm.set(2, 0, BLUE);
  bm.set(0, 1, [0, 0, 255, 128]); // half see-through blue counts as blue
  assert.deepEqual(pictureColors(bm), ['#0000ff', '#ff0000']);
  assert.deepEqual(pictureColors(new Bitmap(4, 4)), []);
  assert.equal(pictureColors(bm, 1).length, 1);
});
