// Align and distribute for the frame editor. Pure: takes bounding boxes, returns how far to move each one.
// With two or more boxes they line up with the selection's own edges or center; a single box lines up
// with the frame (so "Center horizontally" on one object puts it in the middle of the frame).

export const ALIGN_MODES = [
  { id: 'left', label: 'Left edges' },
  { id: 'hcenter', label: 'Centers (horizontal)' },
  { id: 'right', label: 'Right edges' },
  { id: 'top', label: 'Top edges' },
  { id: 'vcenter', label: 'Centers (vertical)' },
  { id: 'bottom', label: 'Bottom edges' },
  { id: 'hspace', label: 'Space evenly across', min: 3 },
  { id: 'vspace', label: 'Space evenly down', min: 3 },
];

/**
 * boxes: [{ x1, y1, x2, y2 }], frame: { width, height }.
 * Returns [{ dx, dy }] in the same order (whole pixels), or null when the mode needs more boxes.
 */
export function alignOffsets(boxes, mode, frame = { width: 0, height: 0 }) {
  const n = boxes.length;
  const spec = ALIGN_MODES.find((m) => m.id === mode);
  if (!spec || !n || n < (spec.min || 1)) return null;
  const area = n === 1
    ? { x1: 0, y1: 0, x2: frame.width, y2: frame.height }
    : {
      x1: Math.min(...boxes.map((b) => b.x1)),
      y1: Math.min(...boxes.map((b) => b.y1)),
      x2: Math.max(...boxes.map((b) => b.x2)),
      y2: Math.max(...boxes.map((b) => b.y2)),
    };
  const out = boxes.map(() => ({ dx: 0, dy: 0 }));
  const cx = (b) => (b.x1 + b.x2) / 2;
  const cy = (b) => (b.y1 + b.y2) / 2;
  boxes.forEach((b, i) => {
    if (mode === 'left') out[i].dx = area.x1 - b.x1;
    else if (mode === 'right') out[i].dx = area.x2 - b.x2;
    else if (mode === 'hcenter') out[i].dx = cx(area) - cx(b);
    else if (mode === 'top') out[i].dy = area.y1 - b.y1;
    else if (mode === 'bottom') out[i].dy = area.y2 - b.y2;
    else if (mode === 'vcenter') out[i].dy = cy(area) - cy(b);
  });
  if (mode === 'hspace' || mode === 'vspace') {
    // Equal gaps between neighbours; the first and last stay where they are.
    const h = mode === 'hspace';
    const lo = h ? 'x1' : 'y1';
    const hi = h ? 'x2' : 'y2';
    const order = boxes.map((b, i) => i).sort((a, b) => (boxes[a][lo] - boxes[b][lo]) || (a - b));
    const total = order.reduce((s, i) => s + (boxes[i][hi] - boxes[i][lo]), 0);
    const first = boxes[order[0]];
    const last = boxes[order[n - 1]];
    const gap = (last[hi] - first[lo] - total) / (n - 1);
    let pos = first[lo];
    for (const i of order) {
      const d = pos - boxes[i][lo];
      if (h) out[i].dx = d;
      else out[i].dy = d;
      pos += boxes[i][hi] - boxes[i][lo] + gap;
    }
  }
  return out.map((o) => ({ dx: Math.round(o.dx), dy: Math.round(o.dy) }));
}
