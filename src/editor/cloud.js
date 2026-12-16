// Projects saved on the server and shared game links (1.7). Both use the access key Ask AI uses (one key = one
// person's space on the server). Saving to the server never touches the browser's autosave, which stays as a copy.
//   File > Save to the server         saves the open project (over its server copy when it came from there)
//   File > Projects on the server...  list, open, older versions, delete
//   File > Share a game link...       publishes the game as one web page at a private link; update or unshare it
import './styles/cloud.css';
import { app } from './app.js';
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { openDialog, confirmDialog } from './ui/dialogs.js';
import { cloneProject } from '../runtime/index.js';
import { markSaved, autosaveNow } from './storage.js';
import { prefs } from './prefs.js';
import {
  getKey, setKey, checkKey, listServerProjects, openServerProject, serverProjectVersions, saveServerProject,
  deleteServerProject, listShares, shareGame, unshareGame, playUrl,
} from './agent/client.js';

const hasProject = () => !!app.project;

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} bytes`;
  if (v < 1024 * 1024) return `${Math.round(v / 1024)} KB`;
  return `${(v / (1024 * 1024)).toFixed(v < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function when(ts) {
  if (!ts) return '';
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const d = new Date(ts);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? `today ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function setOrigin(patch) {
  app.origin = { ...(app.origin || {}), ...patch };
  for (const [k, v] of Object.entries(app.origin)) if (v === null || v === undefined) delete app.origin[k];
  if (prefs.autosave) autosaveNow();
}

/** Ask for the access key (checked with the server before it is kept). Resolves true when one is saved. */
export function askForKey(why = 'Saving on the server and sharing links') {
  const input = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'Paste the access key', 'aria-label': 'Access key', dataset: { cloud: 'key' } });
  const msg = h('div', { class: 'small cloud-msg' });
  return openDialog({
    title: 'Access key',
    width: 440,
    className: 'cloud-dlg',
    content: h('div', { class: 'cloud-key' },
      h('p', null, `${why} use the same access key as Ask AI. Ask whoever runs this copy of Eventide for one.`), input, msg),
    buttons: [
      { label: 'Cancel', value: false },
      { label: 'Save the key', primary: true, onClick: async () => {
        const key = input.value.trim();
        if (!key) {
          msg.textContent = 'Paste the key first.';
          return false;
        }
        msg.textContent = 'Checking...';
        try {
          await checkKey(key);
        } catch (e) {
          msg.textContent = e.message;
          return false;
        }
        setKey(key);
        app.status('Access key saved in this browser');
        return true;
      } },
    ],
  }).result.then((v) => v === true);
}

async function needKey(why) {
  if (getKey()) return true;
  return askForKey(why);
}

/** When the key was turned down, offer to enter it again. */
function keyTrouble(e) {
  if (e && e.status === 401) {
    app.status(e.message, 'error');
    askForKey('The saved key was not accepted. Saving on the server and sharing links');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- projects on the server
/** Save the open project on the server. asNew: as a new project even when it came from there. */
export async function saveToServer({ asNew = false } = {}) {
  if (!app.project) return false;
  if (!(await needKey('Saving on the server'))) return false;
  const o = (!asNew && app.origin && app.origin.server) || null;
  const project = cloneProject(app.project);
  app.status('Saving to the server...');
  let r;
  try {
    try {
      r = await saveServerProject({ id: o ? o.id : null, name: project.name, project, base: o ? o.updated : null });
    } catch (e) {
      if (e.status === 409 && e.data && e.data.conflict) {
        const ok = await confirmDialog('This project was saved on the server from somewhere else (another tab or device) since you opened it. Save over that copy? It is kept as an older version.', {
          title: 'Changed on the server', okLabel: 'Save over it',
        });
        if (!ok) {
          app.status('Not saved to the server');
          return false;
        }
        r = await saveServerProject({ id: o.id, name: project.name, project, force: true });
      } else if (e.status === 404 && o) {
        r = await saveServerProject({ name: project.name, project }); // deleted there meanwhile: save a new one
      } else throw e;
    }
  } catch (e) {
    if (!keyTrouble(e)) app.status(`Could not save to the server: ${e.message}`, 'error');
    return false;
  }
  setOrigin({ server: { id: r.id, updated: r.updated, name: r.name } });
  markSaved();
  app.status(`Saved "${r.name}" to the server${r.versions ? ` (${r.versions} older version${r.versions === 1 ? '' : 's'} kept)` : ''}`);
  app.emit('server-saved', r);
  return true;
}

async function guardUnsaved() {
  if (!app.dirty) return true;
  return confirmDialog('The open project has unsaved changes (they are also kept in the browser\'s autosave until you open another). Open anyway?', {
    title: 'Unsaved changes', okLabel: 'Open',
  });
}

async function openFromServer(id, version = null) {
  if (!(await guardUnsaved())) return false;
  app.status('Opening from the server...');
  let r;
  try {
    r = await openServerProject(id, version);
  } catch (e) {
    if (!keyTrouble(e)) app.status(`Could not open it: ${e.message}`, 'error');
    return false;
  }
  try {
    app.loadProject(r.project, { fileName: null, origin: { server: { id: r.id, updated: r.current || r.updated, name: r.name } } });
  } catch (e) {
    app.status(`Could not open the project: ${e.message}`, 'error');
    return false;
  }
  if (prefs.autosave) autosaveNow();
  app.status(version ? `Opened an older version of "${r.name}". Save to the server makes it the newest one.` : `Opened "${r.name}" from the server`);
  return true;
}

/** The list of projects on the server, with open, older versions and delete. */
export async function serverProjectsDialog() {
  if (!(await needKey('Projects on the server'))) return null;
  const list = h('div', { class: 'cloud-list', dataset: { cloud: 'projects' } });
  const usage = h('div', { class: 'muted small cloud-usage' });
  const msg = h('div', { class: 'small cloud-msg' });
  const saveBtn = h('button', { class: 'btn primary', type: 'button', dataset: { cloud: 'save' }, onclick: async () => {
    saveBtn.disabled = true;
    if (await saveToServer()) await refresh();
    saveBtn.disabled = false;
  } }, icon('save', 14), 'Save this project here');
  const copyBtn = h('button', { class: 'btn', type: 'button', dataset: { cloud: 'save-new' }, title: 'Save it as another project on the server', onclick: async () => {
    copyBtn.disabled = true;
    if (await saveToServer({ asNew: true })) await refresh();
    copyBtn.disabled = false;
  } }, 'Save as a new one');
  const dlg = openDialog({
    title: 'Projects on the server',
    width: 600,
    className: 'cloud-dlg',
    content: h('div', { class: 'cloud' },
      h('p', { class: 'muted small' }, 'Projects saved here are kept on the Eventide server under your access key, with the last few saved versions of each. The browser\'s own autosave stays as well.'),
      h('div', { class: 'cloud-actions' }, saveBtn, copyBtn), usage, msg, list),
    buttons: [{ label: 'Close', primary: true }],
  });

  async function refresh() {
    const cur = app.origin && app.origin.server;
    saveBtn.lastChild.textContent = cur ? `Save "${app.project ? app.project.name : ''}" here (update it)` : 'Save this project here';
    copyBtn.hidden = !cur;
    saveBtn.disabled = !app.project;
    let r;
    try {
      r = await listServerProjects();
    } catch (e) {
      msg.textContent = e.message;
      if (e.status === 401) {
        dlg.close();
        keyTrouble(e);
      }
      return;
    }
    if (dlg.closed) return;
    msg.textContent = '';
    usage.textContent = `${r.projects.length} of ${r.maxProjects} projects. ${formatBytes(r.used)} of ${formatBytes(r.quota)} used (shared games count too).`;
    clear(list);
    if (!r.projects.length) list.appendChild(h('div', { class: 'muted cloud-empty' }, 'Nothing saved on the server yet.'));
    for (const p of r.projects) {
      const isCur = cur && cur.id === p.id;
      const row = h('div', { class: ['cloud-row', isCur && 'current'], dataset: { id: p.id } },
        h('div', { class: 'cloud-info' },
          h('b', null, p.name, isCur ? h('span', { class: 'badge' }, 'open now') : null),
          h('span', { class: 'muted small' }, `Saved ${when(p.updated)}, ${formatBytes(p.size)}${p.versions ? `, ${p.versions} older version${p.versions === 1 ? '' : 's'}` : ''}`)),
        h('div', { class: 'cloud-btns' },
          h('button', { class: 'btn small primary', type: 'button', dataset: { cloud: 'open' }, onclick: async () => {
            if (await openFromServer(p.id)) dlg.close();
          } }, 'Open'),
          p.versions ? h('button', { class: 'btn small', type: 'button', dataset: { cloud: 'versions' }, onclick: () => versionsDialog(p, dlg) }, 'Older versions') : null,
          h('button', { class: 'btn small danger', type: 'button', dataset: { cloud: 'delete' }, title: 'Delete it from the server', onclick: async () => {
            const ok = await confirmDialog(`Delete "${p.name}" and its older versions from the server? This can't be undone. (Copies in this browser or in your files are not touched.)`, { title: 'Delete from the server', okLabel: 'Delete', danger: true });
            if (!ok) return;
            try {
              await deleteServerProject(p.id);
            } catch (e) {
              msg.textContent = e.message;
              return;
            }
            if (app.origin && app.origin.server && app.origin.server.id === p.id) setOrigin({ server: null });
            app.status(`Deleted "${p.name}" from the server`);
            refresh();
          } }, icon('trash', 13))));
      list.appendChild(row);
    }
  }
  await refresh();
  return dlg;
}

async function versionsDialog(p, parent) {
  let r;
  try {
    r = await serverProjectVersions(p.id);
  } catch (e) {
    app.status(e.message, 'error');
    return;
  }
  const list = h('div', { class: 'cloud-list' },
    h('div', { class: 'cloud-row current' }, h('div', { class: 'cloud-info' }, h('b', null, 'Newest'), h('span', { class: 'muted small' }, `Saved ${when(r.updated)}, ${formatBytes(r.size)}`)),
      h('div', { class: 'cloud-btns' }, h('button', { class: 'btn small', type: 'button', onclick: async () => {
        if (await openFromServer(p.id)) {
          dlg.close();
          parent.close();
        }
      } }, 'Open'))),
    r.versions.map((v) => h('div', { class: 'cloud-row', dataset: { v: v.v } },
      h('div', { class: 'cloud-info' }, h('b', null, `Saved ${when(v.at)}`), h('span', { class: 'muted small' }, formatBytes(v.size))),
      h('div', { class: 'cloud-btns' }, h('button', { class: 'btn small', type: 'button', dataset: { cloud: 'open-version' }, onclick: async () => {
        if (await openFromServer(p.id, v.v)) {
          dlg.close();
          parent.close();
        }
      } }, 'Open')))));
  const dlg = openDialog({
    title: `Older versions of "${p.name}"`,
    width: 480,
    className: 'cloud-dlg',
    content: h('div', { class: 'cloud' }, h('p', { class: 'muted small' }, 'Each save on the server keeps the copy it replaced, up to a few. Opening one doesn\'t change anything until you save.'), list),
    buttons: [{ label: 'Close', primary: true }],
  });
}

// ---------------------------------------------------------------- shared game links
async function copyText(text, input) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (input) {
      input.focus();
      input.select();
      try {
        return document.execCommand('copy');
      } catch {
        return false;
      }
    }
    return false;
  }
}

function linkBox(url) {
  const input = h('input', { class: 'input cloud-link', type: 'text', value: url, readOnly: true, 'aria-label': 'Game link', dataset: { cloud: 'link' }, onfocus: (e) => e.target.select() });
  const copy = h('button', { class: 'btn small', type: 'button', dataset: { cloud: 'copy' }, onclick: async () => {
    const ok = await copyText(url, input);
    app.status(ok ? 'Link copied' : 'Select the link and copy it', ok ? 'info' : 'warn');
  } }, icon('copy', 13), 'Copy');
  const open = h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener noreferrer', dataset: { cloud: 'open-link' } }, icon('play', 13), 'Play');
  return h('div', { class: 'cloud-linkbox' }, input, copy, open);
}

/** Publish the open game at a private link (or update / unshare it), and list the other shared games. */
export async function shareDialog() {
  if (!app.project) return null;
  if (!(await needKey('Sharing game links'))) return null;
  const current = h('div', { class: 'cloud-current', dataset: { cloud: 'current' } });
  const list = h('div', { class: 'cloud-list', dataset: { cloud: 'shares' } });
  const usage = h('div', { class: 'muted small cloud-usage' });
  const msg = h('div', { class: 'small cloud-msg', 'aria-live': 'polite' });
  let shares = [];
  const dlg = openDialog({
    title: 'Share a game link',
    width: 600,
    className: 'cloud-dlg',
    content: h('div', { class: 'cloud' },
      h('p', { class: 'muted small' }, 'Publishes the game as one web page at a private link. Anyone you send the link to can play it in a browser (phones too); it is not listed or searchable anywhere. Publishing again later updates the same link.'),
      current, msg, h('h4', { class: 'cloud-h' }, 'Your shared games'), usage, list),
    buttons: [{ label: 'Close', primary: true }],
  });

  const mine = () => {
    const id = app.origin && app.origin.share;
    return id ? shares.find((s) => s.id === id) || null : null;
  };

  async function publish() {
    const existing = mine();
    msg.textContent = 'Building the game...';
    let built;
    try {
      built = await app.call('buildExport', 'html');
    } catch (e) {
      msg.textContent = `Could not build the game: ${e.message}`;
      return;
    }
    msg.textContent = `Publishing (${formatBytes(built.size)})...`;
    let r;
    try {
      r = await shareGame({ name: app.project.name, html: built.text, id: existing ? existing.id : null });
    } catch (e) {
      if (e.status === 404 && existing) {
        setOrigin({ share: null });
        return publish();
      }
      msg.textContent = e.message;
      if (e.status === 401) keyTrouble(e);
      return;
    }
    setOrigin({ share: r.id });
    msg.textContent = existing ? 'Updated: the same link now plays this version.' : 'Published. Copy the link and send it.';
    app.status(existing ? `Updated the shared link of "${r.name}"` : `Shared "${r.name}"`);
    await refresh();
  }

  async function unshare(s) {
    const ok = await confirmDialog(`Unshare "${s.name}"? The link stops working for everyone. (The project itself is not touched.)`, { title: 'Unshare', okLabel: 'Unshare', danger: true });
    if (!ok) return;
    try {
      await unshareGame(s.id);
    } catch (e) {
      msg.textContent = e.message;
      return;
    }
    if (app.origin && app.origin.share === s.id) setOrigin({ share: null });
    app.status(`Unshared "${s.name}"`);
    msg.textContent = '';
    refresh();
  }

  async function refresh() {
    let r;
    try {
      r = await listShares();
    } catch (e) {
      msg.textContent = e.message;
      if (e.status === 401) {
        dlg.close();
        keyTrouble(e);
      }
      return;
    }
    if (dlg.closed) return;
    shares = r.shares || [];
    const m = mine();
    clear(current);
    if (m) {
      current.append(
        h('div', { class: 'cloud-info' }, h('b', null, `"${m.name}" is shared`), h('span', { class: 'muted small' }, `Last published ${when(m.updated)}. Changes since then show after Update.`)),
        linkBox(playUrl(m.id)),
        h('div', { class: 'cloud-actions' },
          h('button', { class: 'btn primary', type: 'button', dataset: { cloud: 'publish' }, onclick: publish }, icon('restart', 14), 'Update the link'),
          h('button', { class: 'btn danger', type: 'button', dataset: { cloud: 'unshare' }, onclick: () => unshare(m) }, 'Unshare')));
    } else {
      current.append(
        h('div', { class: 'cloud-info' }, h('b', null, `"${app.project.name}" is not shared yet`)),
        h('div', { class: 'cloud-actions' },
          h('button', { class: 'btn primary', type: 'button', dataset: { cloud: 'publish' }, disabled: shares.length >= r.maxShares, onclick: publish }, icon('globe', 14), 'Publish a link'),
          shares.length >= r.maxShares ? h('span', { class: 'muted small' }, `You have ${r.maxShares} shared games, the most there can be. Unshare one first.`) : null));
    }
    usage.textContent = `${shares.length} of ${r.maxShares} links. ${formatBytes(r.used)} of ${formatBytes(r.quota)} used (projects on the server count too).`;
    clear(list);
    if (!shares.length) list.appendChild(h('div', { class: 'muted cloud-empty' }, 'None yet.'));
    for (const s of shares) {
      const url = playUrl(s.id);
      list.appendChild(h('div', { class: ['cloud-row', m && m.id === s.id && 'current'], dataset: { id: s.id } },
        h('div', { class: 'cloud-info' }, h('b', null, s.name), h('span', { class: 'muted small' }, `Published ${when(s.updated)}, ${formatBytes(s.size)}`)),
        h('div', { class: 'cloud-btns' },
          h('button', { class: 'btn small', type: 'button', title: 'Copy the link', onclick: async () => {
            const ok = await copyText(url);
            app.status(ok ? 'Link copied' : url, ok ? 'info' : 'warn');
          } }, icon('copy', 13)),
          h('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener noreferrer', title: 'Play it' }, icon('play', 13)),
          h('button', { class: 'btn small danger', type: 'button', title: 'Unshare (the link stops working)', dataset: { cloud: 'unshare-row' }, onclick: () => unshare(s) }, icon('trash', 13)))));
    }
  }
  await refresh();
  return dlg;
}

app.registerCommand({ id: 'saveServer', label: 'Save to the server', icon: 'save', enabled: hasProject, run: () => saveToServer() });
app.registerCommand({ id: 'serverProjects', label: 'Projects on the server...', icon: 'folder', run: () => serverProjectsDialog() });
app.registerCommand({ id: 'share', label: 'Share a game link...', icon: 'globe', enabled: hasProject, run: () => shareDialog() });
app.provide('saveToServer', saveToServer);
app.provide('serverProjects', serverProjectsDialog);
app.provide('shareGame', shareDialog);
