// Entry point for exported games (built as one self-contained script, player.js).
// An exported index.html sets window.EVENTIDE_PROJECT and includes this script.
import * as runtime from './runtime/index.js';
import { createPlayer, Player } from './runtime/player.js';
import { makeExtensionApi } from './runtime/extensions.js';
import { createTouchControls, wantsTouchControls, gameKeys } from './runtime/touch-controls.js';

const api = { ...runtime, ...makeExtensionApi(), createPlayer, Player, createTouchControls, gameKeys };
window.Eventide = api;

function boot() {
  const project = window.EVENTIDE_PROJECT;
  const host = document.getElementById('eventide-game');
  if (!project || !host) return;
  document.title = project.name || document.title;
  createPlayer(host, project, {
    onEnd: () => {
      const note = document.getElementById('eventide-note');
      if (note) note.textContent = 'The game has ended. Reload the page to play again.';
    },
  })
    .then((p) => {
      window.__eventidePlayer = p;
      // Phones and tablets get an on-screen pad and buttons that press the game's keys.
      if (wantsTouchControls()) window.__eventideTouch = createTouchControls(p, { parent: document.body, className: 'etc-page' });
      p.canvas.focus();
    })
    .catch((e) => {
      host.textContent = `This game could not start: ${e.message}`;
    });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
