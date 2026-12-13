// Builds the files of an exported game. Pure functions (no DOM), unit-tested in Node.
import { cloneProject } from '../runtime/index.js';

/** JSON that is safe to put inside a <script> element. */
export function scriptSafeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Can this script text sit inside an inline <script> element unchanged? */
export function inlineSafe(code) {
  return !/<\/script|<!--|<script/i.test(code);
}

function page(project, { playerTag, projectTag }) {
  const { width, height, pixelArt } = project.settings;
  const title = escapeHtml(project.name || 'Eventide game');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Eventide">
<title>${title}</title>
<link rel="icon" href="data:,">
<style>
  html, body { margin: 0; height: 100%; background: #000; overflow: hidden; }
  #eventide-game { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; }
  #eventide-game canvas { ${pixelArt ? 'image-rendering: pixelated; ' : ''}}
  #eventide-note { position: fixed; left: 0; right: 0; bottom: 8px; text-align: center; font: 13px system-ui, sans-serif; color: #bbb; pointer-events: none; }
</style>
</head>
<body>
<div id="eventide-game" data-width="${width}" data-height="${height}"></div>
<div id="eventide-note"></div>
${projectTag}
${playerTag}
</body>
</html>
`;
}

/**
 * Files for a zip export: index.html, player.js, game.js (the project) and README.txt.
 * Keeping the player in its own file means the page never has to escape script code.
 */
export function buildZipFiles(project, playerCode, { exportedAt = new Date() } = {}) {
  const p = cloneProject(project);
  const files = [
    { name: 'index.html', data: page(p, { projectTag: '<script src="game.js"></script>', playerTag: '<script src="player.js"></script>' }) },
    { name: 'game.js', data: `window.EVENTIDE_PROJECT = ${scriptSafeJson(p)};\n` },
    { name: 'player.js', data: playerCode },
    { name: 'README.txt', data: readme(p, exportedAt) },
  ];
  return files;
}

/** One self-contained HTML file (the player is inlined, or embedded as a data URL when it can't be inlined). */
export function buildSingleHtml(project, playerCode) {
  const p = cloneProject(project);
  const projectTag = `<script>window.EVENTIDE_PROJECT = ${scriptSafeJson(p)};</script>`;
  let playerTag;
  if (inlineSafe(playerCode)) playerTag = `<script>\n${playerCode}\n</script>`;
  else {
    const b64 = typeof Buffer !== 'undefined'
      ? Buffer.from(playerCode, 'utf8').toString('base64')
      : bytesToBase64(new TextEncoder().encode(playerCode));
    playerTag = `<script src="data:text/javascript;base64,${b64}"></script>`;
  }
  return page(p, { projectTag, playerTag });
}

function readme(p, exportedAt) {
  const frames = p.frames.map((f, i) => `  ${i + 1}. ${f.name}`).join('\n');
  return `${p.name}
${'='.repeat(Math.max(4, (p.name || '').length))}

Made with Eventide. Exported ${exportedAt.toISOString().slice(0, 10)}.

How to play
-----------
Open index.html in any modern browser (Firefox, Chrome, Edge, Safari),
on Linux, Windows, macOS or a phone. No install and no internet needed.
Click the game once so it receives the keyboard.

To put it on a website, upload all the files in this folder together.

Contents
--------
  index.html   the page
  game.js      the game data (frames, objects, events, pictures, sounds)
  player.js    the Eventide player that runs it

Size ${p.settings.width}x${p.settings.height}, ${p.settings.fps} frames per second.
Frames:
${frames}
`;
}

/** Bytes to base64 in chunks (btoa on big strings fails with spread). */
export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
