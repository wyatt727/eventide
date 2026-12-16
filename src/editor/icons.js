// Original line icons (24x24 viewBox, stroke-based). icon(name) returns an inline <svg>.
const P = {
  new: 'M6 3h8l4 4v14H6z M14 3v4h4',
  open: 'M3 7h6l2 2h10v10H3z',
  save: 'M5 3h12l3 3v15H5z M8 3v6h8V3 M8 21v-7h8v7',
  export: 'M12 3v12 M7 10l5 5 5-5 M4 17v4h16v-4',
  undo: 'M9 7L4 12l5 5 M4 12h11a5 5 0 010 10h-3',
  redo: 'M15 7l5 5-5 5 M20 12H9a5 5 0 000 10h3',
  play: 'M7 4l13 8-13 8z',
  playFrame: 'M4 4h16v16H4z M10 8l6 4-6 4z',
  pause: 'M7 4h4v16H7z M13 4h4v16h-4z',
  stop: 'M6 6h12v12H6z',
  step: 'M6 5l9 7-9 7z M17 5v14',
  restart: 'M4 12a8 8 0 1 0 3-6.2 M4 4v5h5',
  storyboard: 'M3 4h7v7H3z M14 4h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  frame: 'M3 5h18v14H3z M3 9h18 M8 9v10',
  events: 'M3 4h18v16H3z M3 9h18 M3 14h18 M9 4v16 M15 4v16',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h1 M3 12h1 M3 18h1',
  grid: 'M3 3h18v18H3z M9 3v18 M15 3v18 M3 9h18 M3 15h18',
  magnet: 'M6 3v9a6 6 0 0012 0V3 M6 7h4 M14 7h4 M10 3v9a2 2 0 004 0V3',
  zoomIn: 'M10 4a6 6 0 110 12 6 6 0 010-12z M15 15l6 6 M10 7v6 M7 10h6',
  zoomOut: 'M10 4a6 6 0 110 12 6 6 0 010-12z M15 15l6 6 M7 10h6',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 14h10l1-14',
  copy: 'M8 8h12v12H8z M4 16V4h12',
  clone: 'M8 8h12v12H8z M4 16V4h12 M14 11v6 M11 14h6',
  paste: 'M8 4h8v3H8z M6 6H4v15h16V6h-2',
  cut: 'M6 6a2.5 2.5 0 110 5 2.5 2.5 0 010-5z M6 13a2.5 2.5 0 110 5 2.5 2.5 0 010-5z M8 10l12 8 M8 15l12-9',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 110 6 3 3 0 010-6z',
  eyeOff: 'M3 3l18 18 M10 6.2A9.6 9.6 0 0112 6c6 0 10 6 10 6a17 17 0 01-3.2 3.8 M6.3 7.6C3.6 9.4 2 12 2 12s4 7 10 7a9 9 0 004-.9',
  lock: 'M6 11h12v10H6z M8 11V7a4 4 0 018 0v4',
  unlock: 'M6 11h12v10H6z M8 11V7a4 4 0 017.5-2',
  up: 'M12 5v14 M6 11l6-6 6 6',
  down: 'M12 5v14 M6 13l6 6 6-6',
  left: 'M19 12H5 M11 6l-6 6 6 6',
  right: 'M5 12h14 M13 6l6 6-6 6',
  gear: 'M12 9a3 3 0 110 6 3 3 0 010-6z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M4.9 19.1L7 17 M17 7l2.1-2.1',
  help: 'M12 3a9 9 0 110 18 9 9 0 010-18z M9.5 9a2.5 2.5 0 115 .5c0 1.5-2.5 2-2.5 3.5 M12 16.5v.5',
  sound: 'M4 9h4l5-4v14l-5-4H4z M16 9a4 4 0 010 6 M18.5 6.5a8 8 0 010 11',
  mute: 'M4 9h4l5-4v14l-5-4H4z M16 9l6 6 M22 9l-6 6',
  puzzle: 'M4 8h4a2 2 0 114 0h4v4a2 2 0 110 4v4H4v-4a2 2 0 100-4z',
  globe: 'M12 3a9 9 0 110 18 9 9 0 010-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  brush: 'M14 4l6 6-8 8-6-6z M6 12l-3 8 8-3',
  pencil: 'M4 20l4-1 11-11-3-3L5 16z M14 6l3 3',
  eraser: 'M4 16l9-9 7 7-6 6H8z M9 21h11',
  bucket: 'M5 11l7-7 7 7-7 7z M19 13s2 3 2 4a2 2 0 01-4 0c0-1 2-4 2-4z',
  picker: 'M14 4l6 6 M17 3l4 4-3 3-4-4z M15 9l-9 9H4v-2l9-9',
  rect: 'M4 6h16v12H4z',
  ellipse: 'M12 5c4.4 0 8 3.1 8 7s-3.6 7-8 7-8-3.1-8-7 3.6-7 8-7z',
  mirror: 'M12 3v18 M9 7c-2.8 0-5 2.2-5 5s2.2 5 5 5z M15 7c2.8 0 5 2.2 5 5s-2.2 5-5 5',
  palette: 'M12 3a9 9 0 100 18c1.1 0 1.6-.9 1.2-1.8-.5-1.1.2-2.2 1.4-2.2H17a4 4 0 004-4c0-5.5-4-10-9-10z M7.5 11.5h.01 M10 7.5h.01 M15 8h.01',
  line: 'M5 19L19 5',
  move: 'M12 3v18 M3 12h18 M12 3l-3 3 M12 3l3 3 M12 21l-3-3 M12 21l3-3 M3 12l3-3 M3 12l3 3 M21 12l-3-3 M21 12l-3 3',
  select: 'M5 3l14 9-6 1.5L10 20z',
  hand: 'M8 13V5a1.5 1.5 0 013 0v6 M11 11V4a1.5 1.5 0 013 0v7 M14 11V5.5a1.5 1.5 0 013 0V14a7 7 0 01-7 7c-3 0-4.5-2-6-4.5L3 13a1.5 1.5 0 012.6-1.5L8 15',
  target: 'M12 3a9 9 0 110 18 9 9 0 010-18z M12 8a4 4 0 110 8 4 4 0 010-8z M12 1v4 M12 19v4 M1 12h4 M19 12h4',
  flipH: 'M12 3v18 M9 7L4 12l5 5z M15 7l5 5-5 5z',
  flipV: 'M3 12h18 M7 9l5-5 5 5z M7 15l5 5 5-5z',
  rotate: 'M20 12a8 8 0 11-3-6.2 M20 4v5h-5',
  image: 'M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15 9a1.5 1.5 0 110-.1z',
  film: 'M4 4h16v16H4z M8 4v16 M16 4v16 M4 8h4 M4 12h4 M4 16h4 M16 8h4 M16 12h4 M16 16h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  comment: 'M4 5h16v11H9l-5 4z',
  group: 'M3 6h7l2 2h9v11H3z M7 12h10 M7 15h6',
  template: 'M9 3h6v4l3 4H6l3-4z M4 14h16v3H4z M6 20h12',
  boxSelect: 'M4 4h3 M10 4h4 M17 4h3v3 M20 10v4 M20 17v3h-3 M14 20h-4 M7 20H4v-3 M4 14v-4 M4 7V4',
  lasso: 'M12 4c4.4 0 8 2.2 8 5s-3.6 5-8 5-8-2.2-8-5 3.6-5 8-5z M7 13c-1.5 1.5-1 4 1.5 4 1.5 0 2 1.5.5 3',
  check: 'M5 12l5 5 9-11',
  x: 'M6 6l12 12 M18 6L6 18',
  dots: 'M6 12h.01 M12 12h.01 M18 12h.01',
  chevronDown: 'M6 9l6 6 6-6',
  chevronRight: 'M9 6l6 6-6 6',
  sun: 'M12 8a4 4 0 110 8 4 4 0 010-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5L19 19 M5 19l1.5-1.5 M17.5 6.5L19 5',
  moon: 'M20 14A8 8 0 1110 4a6 6 0 0010 10z',
  keyboard: 'M3 6h18v12H3z M6 9h1 M9 9h1 M12 9h1 M15 9h1 M18 9h0 M7 15h10',
  mouse: 'M7 4h10v16H7z M12 4v6 M7 10h10',
  clock: 'M12 3a9 9 0 110 18 9 9 0 010-18z M12 7v5l3 2',
  sparkle: 'M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z',
  layers: 'M12 3l9 5-9 5-9-5z M3 13l9 5 9-5',
  // object type glyphs
  active: 'M8 5a4 4 0 118 0 4 4 0 01-8 0z M6 21v-5a6 6 0 0112 0v5',
  backdrop: 'M3 5h18v14H3z M3 15l6-5 5 4 3-2 4 3',
  shape: 'M4 14h9v7H4z M17 3a4 4 0 110 8 4 4 0 010-8z M8 3l4 7H4z',
  text: 'M5 5h14 M12 5v15 M9 20h6',
  counter: 'M4 6h16v12H4z M8 10v4 M11 10h2v2h-2v2h2 M16 10v4h-1',
  system: 'M4 4h16v12H4z M8 20h8 M12 16v4',
  storyboardTarget: 'M3 4h18v16H3z M3 8h18 M7 4v4 M11 4v4',
  timer: 'M12 5a8 8 0 110 16 8 8 0 010-16z M12 9v4l3 2 M10 2h4',
  input: 'M3 7h12v10H3z M6 10h1 M9 10h1 M12 10h0 M6 14h6 M17 5h4v14h-4z M19 5v4',
  create: 'M12 3l2.5 5 5.5.8-4 3.9 1 5.3-5-2.6-5 2.6 1-5.3-4-3.9 5.5-.8z',
  extension: 'M4 8h4a2 2 0 114 0h4v4a2 2 0 110 4v4H4v-4a2 2 0 100-4z',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  panelLeft: 'M3 4h18v16H3z M9 4v16 M5 8h2 M5 11h2',
  panelRight: 'M3 4h18v16H3z M15 4v16 M17 8h2 M17 11h2',
  fullscreen: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  gamepad: 'M7 7h10a5 5 0 014.6 7l-.6 1.5a2.5 2.5 0 01-4.3.6L15 14H9l-1.7 2.1a2.5 2.5 0 01-4.3-.6L2.4 14A5 5 0 017 7z M8 9.5v4 M6 11.5h4 M15.5 10.5h.01 M17.5 12.5h.01',
  sliders: 'M4 6h9 M17 6h3 M15 4v4 M4 12h3 M11 12h9 M9 10v4 M4 18h11 M19 18h1 M17 16v4',
};

const NS = 'http://www.w3.org/2000/svg';

export function icon(name, size = 16, cls = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('class', `ico ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', P[name] || P.dots);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

export const ICON_NAMES = Object.keys(P);
