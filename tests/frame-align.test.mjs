import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignOffsets } from '../src/editor/frame-align.js';

const box = (x1, y1, w, h) => ({ x1, y1, x2: x1 + w, y2: y1 + h });
const apply = (boxes, offs) => boxes.map((b, i) => box(b.x1 + offs[i].dx, b.y1 + offs[i].dy, b.x2 - b.x1, b.y2 - b.y1));

test('align edges and centers of several objects to the selection', () => {
  const boxes = [box(10, 10, 20, 20), box(50, 40, 40, 10), box(30, 100, 10, 30)];
  assert.deepEqual(apply(boxes, alignOffsets(boxes, 'left')).map((b) => b.x1), [10, 10, 10]);
  assert.deepEqual(apply(boxes, alignOffsets(boxes, 'right')).map((b) => b.x2), [90, 90, 90]);
  assert.deepEqual(apply(boxes, alignOffsets(boxes, 'top')).map((b) => b.y1), [10, 10, 10]);
  assert.deepEqual(apply(boxes, alignOffsets(boxes, 'bottom')).map((b) => b.y2), [130, 130, 130]);
  assert.deepEqual(apply(boxes, alignOffsets(boxes, 'hcenter')).map((b) => (b.x1 + b.x2) / 2), [50, 50, 50]);
  assert.ok(alignOffsets(boxes, 'left').every((o) => o.dy === 0), 'horizontal moves leave y alone');
});

test('one object lines up with the frame', () => {
  const offs = alignOffsets([box(10, 10, 20, 20)], 'hcenter', { width: 640, height: 480 });
  assert.deepEqual(offs, [{ dx: 300, dy: 0 }]);
  assert.deepEqual(alignOffsets([box(10, 10, 20, 20)], 'bottom', { width: 640, height: 480 }), [{ dx: 0, dy: 450 }]);
});

test('space evenly keeps the ends and makes equal gaps, in any selection order', () => {
  const boxes = [box(200, 0, 20, 10), box(0, 0, 20, 10), box(30, 0, 40, 10), box(90, 0, 10, 10)];
  const out = apply(boxes, alignOffsets(boxes, 'hspace')).sort((a, b) => a.x1 - b.x1);
  assert.equal(out[0].x1, 0);
  assert.equal(out[3].x2, 220);
  const gaps = out.slice(1).map((b, i) => b.x1 - out[i].x2);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1, JSON.stringify(gaps));
});

test('modes that need more objects say so', () => {
  assert.equal(alignOffsets([box(0, 0, 1, 1), box(5, 5, 1, 1)], 'vspace'), null);
  assert.equal(alignOffsets([], 'left'), null);
  assert.equal(alignOffsets([box(0, 0, 1, 1)], 'nope'), null);
});
