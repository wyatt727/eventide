// "Export as HTML game": a zip with index.html + player.js + game.js + README, or one single HTML file.
import { app } from './app.js';
import { h, downloadBlob } from './dom.js';
import { openDialog } from './ui/dialogs.js';
import { makeZip } from './zip.js';
import { buildZipFiles, buildSingleHtml } from './export-html.js';
import { safeFileName } from './storage.js';
import { pruneAssets, cloneProject } from '../runtime/index.js';

let playerCache = null;
async function playerCode() {
  if (playerCache) return playerCache;
  const res = await fetch(new URL('./player.js', document.baseURI));
  if (!res.ok) throw new Error(`The game player (player.js) could not be loaded (${res.status})`);
  playerCache = await res.text();
  return playerCache;
}

/** Build the export in memory. kind: 'zip' | 'html'. Returns { name, bytes|text, size }. */
export async function buildExport(kind = 'zip', { prune = true } = {}) {
  const code = await playerCode();
  const project = cloneProject(app.project);
  if (prune) pruneAssets(project);
  const base = safeFileName(project.name, '');
  if (kind === 'html') {
    const text = buildSingleHtml(project, code);
    return { name: `${base}.html`, text, size: new Blob([text]).size, type: 'text/html' };
  }
  const bytes = makeZip(buildZipFiles(project, code).map((f) => ({ ...f, name: `${base}/${f.name}` })));
  return { name: `${base}.zip`, bytes, size: bytes.length, type: 'application/zip' };
}

function exportDialog() {
  if (!app.project) return;
  let kind = 'zip';
  let prune = true;
  const radio = (value, title, text) => h('label', { class: 'field field-bool' },
    h('input', { type: 'radio', name: 'export-kind', value, checked: value === kind, onchange: () => { kind = value; } }),
    h('span', null, h('b', null, title), h('div', { class: 'hint' }, text)));
  const result = h('div', { class: 'muted small', 'aria-live': 'polite' });
  openDialog({
    title: 'Export as HTML game',
    width: 480,
    content: h('div', { class: 'form' },
      h('p', { class: 'dlg-msg' }, `Make a playable copy of "${app.project.name}" that runs in any browser, with no editor needed.`),
      radio('zip', 'Zip folder (recommended)', 'index.html, the player and the game data. Unzip and open index.html, or upload the folder to a website.'),
      radio('html', 'Single HTML file', 'Everything in one .html file. Easy to share by message or email.'),
      h('label', { class: 'field field-bool' },
        h('input', { type: 'checkbox', checked: prune, onchange: (e) => { prune = e.target.checked; } }),
        h('span', null, 'Leave out pictures and sounds that nothing uses')),
      result),
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: 'Export',
        primary: true,
        onClick: async (dlg) => {
          result.textContent = 'Building...';
          try {
            const out = await buildExport(kind, { prune });
            downloadBlob(out.bytes || out.text, out.name, out.type);
            app.status(`Exported ${out.name} (${Math.round(out.size / 1024)} KB) to your downloads`);
            return true;
          } catch (e) {
            result.textContent = e.message;
            result.className = 'error small';
            dlg.el.querySelector('.btn.primary').disabled = false;
            return false;
          }
        },
      },
    ],
  });
}

app.provide('exportHtml', exportDialog);
app.provide('buildExport', buildExport);
