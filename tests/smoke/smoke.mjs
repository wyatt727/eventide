// Headless smoke check of the built editor (dist/) and an exported game.
// Text, DOM and console checks only: it never takes or reads screenshots.
//
//   npm run build && npm run smoke
//
// Needs Playwright (global install is fine) and a Chromium. Set CHROMIUM=/path/to/chrome to pick the browser.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DIST, chromiumPath, createLog, loadPlaywright, serve } from './lib.mjs';

const { results, check } = createLog();

async function main() {
  if (!process.env.EVENTIDE_URL && !existsSync(join(DIST, 'index.html'))) throw new Error('dist/ is missing. Run npm run build first.');
  const tmp = mkdtempSync(join(tmpdir(), 'eventide-smoke-'));
  const exportDir = join(tmp, 'unzipped');
  const mounts = { '/eventide/': DIST, '/export/': exportDir };
  const server = await serve(mounts);
  const base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = loadPlaywright();
  const executablePath = chromiumPath();
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const consoleErrors = [];
  const watch = (page, label) => {
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`);
    });
    page.on('pageerror', (e) => consoleErrors.push(`${label}: ${e.message}`));
    page.on('requestfailed', (r) => consoleErrors.push(`${label}: request failed ${r.url()}`));
  };

  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    watch(page, 'editor');

    // ---------------------------------------------------------------- start screen and the sample
    // EVENTIDE_URL=https://host/eventide/ checks a deployed copy instead of the local dist/ (exports still load locally).
    const res = await page.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    check('editor page loads (HTTP 200)', res.status() === 200, String(res.status()));
    await page.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    check('robots noindex meta present', await page.$eval('meta[name="robots"]', (m) => m.content.includes('noindex')));
    await page.waitForSelector('.start-dlg [data-start="sample"]', { timeout: 5000 });
    check('start screen offers the sample', true);
    await page.click('.start-dlg [data-start="sample"]');
    await page.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 10000 });
    const info = await page.evaluate(() => {
      const p = window.Eventide.app.project;
      return { frames: p.frames.map((f) => f.name), objects: Object.keys(p.objects).length, events: p.frames.map((f) => f.events.length) };
    });
    check('sample loaded from the start screen', info.frames.length >= 3, `${info.frames.join(', ')}; ${info.objects} objects`);

    // ---------------------------------------------------------------- storyboard
    await page.evaluate(() => window.Eventide.app.setView('storyboard'));
    await page.waitForSelector('.view-storyboard[data-ready="1"], .view-storyboard [data-ready="1"]', { timeout: 5000 });
    const cards = await page.$$eval('.view-storyboard [data-frame-index]', (els) => els.length);
    check('storyboard shows every frame', cards === info.frames.length, `${cards} cards`);
    const sbFrames = await page.evaluate(async () => {
      const { app } = window.Eventide;
      app.run('newFrame');
      await new Promise((r) => setTimeout(r, 50));
      const after = app.project.frames.length;
      app.undo();
      return { after, back: app.project.frames.length };
    });
    check('storyboard: add frame, then undo', sbFrames.after === info.frames.length + 1 && sbFrames.back === info.frames.length, JSON.stringify(sbFrames));

    // ---------------------------------------------------------------- frame editor
    await page.evaluate(() => {
      const { app } = window.Eventide;
      app.setFrame(1);
      app.setView('frame');
    });
    await page.waitForFunction(() => !!window.__eventideFrameEditor, null, { timeout: 5000 });
    const fe = await page.evaluate(() => ({
      canvases: document.querySelectorAll('.view-frame canvas').length,
      libraryRows: document.querySelectorAll('[data-object-id]').length,
      layers: document.querySelectorAll('.panel').length,
    }));
    check('frame editor mounted with a canvas', fe.canvases > 0, `${fe.canvases} canvas`);
    check('objects panel lists the objects', fe.libraryRows >= info.objects, `${fe.libraryRows} rows`);
    const editOps = await page.evaluate(async () => {
      const { app } = window.Eventide;
      const tick = () => new Promise((r) => setTimeout(r, 30));
      const n0 = app.frame.instances.length;
      const hero = Object.values(app.project.objects).find((o) => o.name === 'Hero');
      const inst = app.frame.instances.find((i) => i.objectId === hero.id);
      app.select({ kind: 'instances', instances: [inst.id] });
      await tick();
      const propsText = document.body.innerText.includes('Hero');
      app.run('copy');
      app.run('paste');
      await tick();
      const n1 = app.frame.instances.length;
      app.undo();
      const n2 = app.frame.instances.length;
      app.redo();
      const n3 = app.frame.instances.length;
      app.undo();
      // move by a nudge through the real keyboard path is covered below; here move via commit
      const x0 = inst.x;
      app.commit('Move', (p) => { p.frames[1].instances.find((i) => i.id === inst.id).x += 16; });
      const moved = app.frame.instances.find((i) => i.id === inst.id).x - x0;
      app.undo();
      const restored = app.frame.instances.find((i) => i.id === inst.id).x === x0;
      return { n0, n1, n2, n3, propsText, moved, restored };
    });
    check('copy + paste adds a copy; undo/redo work', editOps.n1 === editOps.n0 + 1 && editOps.n2 === editOps.n0 && editOps.n3 === editOps.n1, JSON.stringify(editOps));
    check('selection shows in the properties panel', editOps.propsText);
    check('move + undo restores position', editOps.moved === 16 && editOps.restored);

    // Keyboard: select all + Delete, then Ctrl+Z, through real key presses on the frame editor.
    await page.click('.view-frame canvas', { position: { x: 5, y: 5 } }).catch(() => {});
    const before = await page.evaluate(() => window.Eventide.app.frame.instances.length);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    const afterDelete = await page.evaluate(() => window.Eventide.app.frame.instances.length);
    await page.keyboard.press('Control+z');
    const afterUndo = await page.evaluate(() => window.Eventide.app.frame.instances.length);
    check('keyboard: Ctrl+A, Delete, Ctrl+Z', afterDelete < before && afterUndo === before, `${before} -> ${afterDelete} -> ${afterUndo}`);

    const created = await page.evaluate(async () => {
      const { app } = window.Eventide;
      const count = () => Object.keys(app.project.objects).length;
      const o0 = count();
      const i0 = app.frame.instances.length;
      await app.call('createObject', 'counter', { name: 'Smoke Counter', place: true });
      await new Promise((r) => setTimeout(r, 30));
      const o1 = count();
      const i1 = app.frame.instances.length;
      const made = Object.values(app.project.objects).find((o) => o.name === 'Smoke Counter');
      return { o0, o1, i0, i1, row: !!(made && document.querySelector(`[data-object-id="${made.id}"]`)) };
    });
    check('insert a new object and place it', created.o1 === created.o0 + 1 && created.i1 >= created.i0 + 1 && created.row, JSON.stringify(created));

    // ---------------------------------------------------------------- event editor (grid and list)
    await page.keyboard.press('Control+Alt+3');
    await page.waitForFunction(() => !!window.__eventideEvents, null, { timeout: 5000 });
    const grid = await page.evaluate(() => ({ view: window.Eventide.app.view, rows: window.__eventideEvents.rows().length, cols: window.__eventideEvents.columns().length, frameEvents: window.Eventide.app.frame.events.length }));
    check('Ctrl+Alt+3 opens the event grid', grid.view === 'events', grid.view);
    check('event grid has rows and object columns', grid.rows >= grid.frameEvents && grid.cols > 3, `${grid.rows} rows, ${grid.cols} columns, ${grid.frameEvents} events`);
    const gridText = await page.$eval('.view-events', (el) => el.innerText);
    check('event grid shows condition text', /Space|overlaps|collides|Always|start/i.test(gridText), gridText.slice(0, 60).replace(/\s+/g, ' '));
    const n0 = await page.evaluate(() => window.Eventide.app.frame.events.length);
    await page.click('.view-events [data-action="new-comment"]');
    await page.waitForSelector('.dlg textarea', { timeout: 3000 });
    await page.fill('.dlg textarea', 'Smoke test comment');
    await page.click('.dlg-foot .btn.primary');
    await page.waitForTimeout(100);
    const evOps = await page.evaluate((count) => {
      const { app } = window.Eventide;
      const n1 = app.frame.events.length;
      const shown = document.querySelector('.view-events').innerText.includes('Smoke test comment');
      app.undo();
      return { n0: count, n1, n2: app.frame.events.length, shown };
    }, n0);
    check('event grid: toolbar adds a comment through its dialog; undo removes it', evOps.n1 === evOps.n0 + 1 && evOps.shown && evOps.n2 === evOps.n0, JSON.stringify(evOps));
    check('no dialog left open', (await page.$$('.dlg')).length === 0);
    await page.evaluate(() => window.Eventide.app.setView('eventlist'));
    await page.waitForTimeout(100);
    const listText = await page.$eval('.view-eventlist', (el) => el.innerText);
    check('event list view shows events', listText.length > 100, `${listText.length} chars`);

    // ---------------------------------------------------------------- run the sample in the preview
    await page.evaluate(() => window.Eventide.app.setView('frame'));
    await page.keyboard.press('F8');
    await page.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    check('F8 opens the application preview', (await page.$eval('.preview-dlg', (el) => el.dataset.preview)) === 'app');
    // Focus the game without clicking it (a click on the title screen also starts the game).
    const f0 = await page.evaluate(() => {
      window.__eventidePlayer.canvas.focus();
      return window.__eventidePlayer.rt.frameIndex;
    });
    check('game starts on the title frame', f0 === 0, String(f0));
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__eventidePlayer.rt.frameIndex === 1, null, { timeout: 3000 }).catch(() => {});
    const f1 = await page.evaluate(() => ({ i: window.__eventidePlayer.rt.frameIndex, name: window.__eventidePlayer.rt.frame.name }));
    check('Space moves on to the first level', f1.i === 1, f1.name);
    await page.waitForTimeout(400);
    const heroX = () => page.evaluate(() => {
      const rt = window.__eventidePlayer.rt;
      const h = rt.instances.find((i) => i.def.name === 'Hero');
      return h ? { x: h.x, y: h.y } : null;
    });
    const p0 = await heroX();
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(700);
    await page.keyboard.up('ArrowRight');
    const p1 = await heroX();
    check('holding Right walks the hero right', p0 && p1 && p1.x > p0.x + 10, `${p0 && p0.x.toFixed(1)} -> ${p1 && p1.x.toFixed(1)}`);
    await page.keyboard.down('Space');
    let minY = p1.y;
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(40);
      const p = await heroX();
      if (p) minY = Math.min(minY, p.y);
    }
    await page.keyboard.up('Space');
    check('Space makes the hero jump', minY < p1.y - 8, `${p1.y.toFixed(1)} -> min ${minY.toFixed(1)}`);
    const gloom = await page.evaluate(async () => {
      const rt = window.__eventidePlayer.rt;
      const xs = () => rt.instances.filter((i) => i.def.name === 'Gloomling').map((i) => i.x);
      const a = xs();
      await new Promise((r) => setTimeout(r, 600));
      const b = xs();
      return { count: a.length, moved: a.some((x, i) => Math.abs(x - b[i]) > 2) };
    });
    check('enemies move on their own', gloom.count > 0 && gloom.moved, JSON.stringify(gloom));
    const runLogs = await page.evaluate(() => window.__eventidePlayer.logs.filter((l) => (l.level || l[0]) === 'error'));
    check('no runtime errors in the preview log', runLogs.length === 0, JSON.stringify(runLogs).slice(0, 200));
    const fps = await page.evaluate(() => window.__eventidePlayer.fps);
    check('preview is running frames', fps > 0, `${fps} fps`);
    await page.evaluate(() => window.Eventide.app.call('closePreview'));
    await page.waitForTimeout(100);
    check('preview closes', !(await page.$('.preview-dlg')));

    // ---------------------------------------------------------------- test one frame (F7)
    await page.evaluate(() => window.Eventide.app.setFrame(2));
    await page.keyboard.press('F7');
    await page.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    const fp = await page.evaluate(() => ({ kind: document.querySelector('.preview-dlg').dataset.preview, frame: window.__eventidePlayer.rt.frameIndex, want: window.Eventide.app.frameIndex }));
    check('F7 tests the current frame only', fp.kind === 'frame' && fp.frame === fp.want && fp.want === 2, JSON.stringify(fp));
    await page.evaluate(() => window.Eventide.app.call('closePreview'));
    await page.evaluate(() => window.Eventide.app.setFrame(1));
    await page.waitForTimeout(100);

    // ---------------------------------------------------------------- sprite editor, pixel editor, sounds, globals
    await page.evaluate(() => {
      const { app } = window.Eventide;
      const hero = Object.values(app.project.objects).find((o) => o.name === 'Hero');
      app.call('openSpriteEditor', hero.id);
    });
    await page.waitForSelector('.spr-dlg', { timeout: 5000 });
    const spr = await page.$eval('.spr-dlg', (el) => ({ text: el.innerText, canvases: el.querySelectorAll('canvas').length }));
    check('sprite editor opens on the hero with its animations', /Walking/.test(spr.text) && /Jumping|Stopped/.test(spr.text) && spr.canvases > 0, `${spr.canvases} canvases`);
    await page.click('.spr-dlg .dlg-x');
    await page.waitForTimeout(50);

    await page.evaluate(() => {
      window.__smokePixel = window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Smoke pixel' });
    });
    await page.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    const box = await page.evaluate(() => {
      const c = [...document.querySelectorAll('.pxe-dlg canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
      const r = c.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + 6, { steps: 4 });
    await page.mouse.up();
    await page.click('.pxe-dlg .dlg-foot .btn.primary');
    const px = await page.evaluate(async () => {
      const id = await window.__smokePixel;
      const meta = id && window.Eventide.app.project.assets.images[id];
      return { id, w: meta && meta.w, data: meta && String(meta.data).slice(0, 22) };
    });
    check('pixel editor draws and saves a new picture', px.id && px.w === 16 && px.data === 'data:image/png;base64,', JSON.stringify(px));

    await page.evaluate(() => { window.Eventide.app.call('openSoundLibrary'); });
    await page.waitForSelector('.snd-dlg', { timeout: 5000 });
    const snd = await page.$eval('.snd-dlg', (el) => el.innerText);
    check('sound library opens and lists the sample sounds', snd.length > 20, snd.slice(0, 60).replace(/\s+/g, ' '));
    await page.click('.snd-dlg .dlg-x');

    await page.evaluate(() => { window.Eventide.app.call('openGlobals'); });
    await page.waitForTimeout(100);
    const glob = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.dlg')].pop();
      return { values: [...d.querySelectorAll('input')].map((i) => i.value) };
    });
    check('global values dialog lists Score and Lives', glob.values.includes('Score') && glob.values.includes('Lives'), glob.values.slice(0, 6).join(', '));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
    check('dialogs close cleanly', (await page.$$('.dlg')).length === 0);

    // ---------------------------------------------------------------- settings, help, extensions
    const themes = await page.evaluate(async () => {
      const a = document.documentElement.dataset.theme;
      window.Eventide.app.run('toggleTheme');
      await new Promise((r) => setTimeout(r, 30));
      const b = document.documentElement.dataset.theme;
      window.Eventide.app.run('toggleTheme');
      return { a, b };
    });
    check('theme toggles between light and dark', themes.a !== themes.b && !!themes.a && !!themes.b, JSON.stringify(themes));
    await page.evaluate(() => { window.Eventide.app.call('openSettings', 'shortcuts'); });
    const shortcutsRows = await page.$$eval('.shortcut-table tr', (r) => r.length);
    check('shortcut editor lists the commands', shortcutsRows > 20, `${shortcutsRows} rows`);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.Eventide.app.call('openHelp', 'extensions'); });
    const helpText = await page.$eval('.help-body', (el) => el.innerText);
    check('help shows the extension API reference', helpText.includes('registerCondition') && helpText.includes('registerExpression'));
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.Eventide.app.call('openExtensions'); });
    await page.click('text=Add the example');
    await page.waitForTimeout(100);
    const ext = await page.evaluate(() => ({
      starfield: window.Eventide.registry.objectTypes.has('starfield'),
      stored: window.Eventide.app.project.extensions.length,
      result: (document.querySelector('.ext-result') || {}).textContent || '',
    }));
    check('example extension installs and registers', ext.starfield && ext.stored === 1 && /Works/.test(ext.result), ext.result);
    await page.keyboard.press('Escape');

    // ---------------------------------------------------------------- save / autosave
    const save = await page.evaluate(() => {
      const { app } = window.Eventide;
      const text = JSON.stringify(app.project);
      const back = JSON.parse(text);
      return { size: text.length, frames: back.frames.length, objects: Object.keys(back.objects).length };
    });
    check('project serializes to JSON and back', save.size > 1000 && save.frames === info.frames.length && save.objects === info.objects + 1, JSON.stringify(save));

    // ---------------------------------------------------------------- export
    const zip = await page.evaluate(async () => {
      const r = await window.Eventide.app.call('buildExport', 'zip');
      return { name: r.name, size: r.size, bytes: Array.from(r.bytes) };
    });
    const zipPath = join(tmp, 'game.zip');
    writeFileSync(zipPath, Buffer.from(zip.bytes));
    check('zip export starts with a zip header', zip.bytes[0] === 0x50 && zip.bytes[1] === 0x4b, `${zip.name}, ${zip.size} bytes`);
    const listing = execFileSync('python3', ['-I', '-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2]); print("\\n".join(z.namelist()))', zipPath, exportDir]).toString().trim().split('\n');
    check('zip export is a valid archive with the game files', ['index.html', 'game.js', 'player.js'].every((f) => listing.some((n) => n.endsWith(`/${f}`))), listing.join(', '));
    const folder = listing[0].split('/')[0];
    const html = await page.evaluate(async () => (await window.Eventide.app.call('buildExport', 'html')).text);
    writeFileSync(join(exportDir, 'single.html'), html);
    check('single-file export contains the game', html.includes('EVENTIDE_PROJECT') && html.length > 50000, `${html.length} chars`);

    for (const [label, url] of [['exported zip game', `${base}/export/${encodeURIComponent(folder)}/index.html`], ['exported single-file game', `${base}/export/single.html`]]) {
      const gp = await ctx.newPage();
      watch(gp, label);
      await gp.goto(url);
      await gp.waitForFunction(() => window.__eventidePlayer && window.__eventidePlayer.running, null, { timeout: 10000 });
      const g0 = await gp.evaluate(() => window.__eventidePlayer.rt.frameIndex);
      await gp.evaluate(() => window.__eventidePlayer.canvas.focus());
      await gp.keyboard.press('Space');
      await gp.waitForFunction(() => window.__eventidePlayer.rt.frameIndex === 1, null, { timeout: 3000 }).catch(() => {});
      const g1 = await gp.evaluate(() => window.__eventidePlayer.rt.frameIndex);
      check(`${label} runs and responds to keys`, g0 === 0 && g1 === 1, `${g0} -> ${g1}`);
      await gp.close();
    }

    // ---------------------------------------------------------------- reload: autosave is offered
    const where = await page.evaluate(() => window.Eventide.app.call('autosaveNow'));
    check('autosave stores the project in the browser', !!where, String(where));
    await page.reload();
    await page.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    const resume = await page.$('.start-dlg [data-start="resume"]');
    check('after reload the start screen offers the autosave', !!resume);
    if (resume) {
      await resume.click();
      const name = await page.evaluate(() => window.Eventide.app.project.name);
      check('continuing the autosave restores the project', name === 'Lantern Hop', name);
    }

    // ---------------------------------------------------------------- 1.1: start screen, What's new, template, align, second sample, errors
    const np = await ctx.newPage();
    watch(np, 'v1.1');
    await np.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    await np.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await np.waitForSelector('.start-dlg [data-start="sample"]', { timeout: 5000 });
    const startIds = await np.$$eval('.start-dlg [data-start]', (els) => els.map((e) => e.dataset.start));
    check('start screen offers both samples, the template and What\'s new',
      ['sample', 'breakout', 'template', 'new', 'open', 'news'].every((k) => startIds.includes(k)) && startIds.indexOf('sample') < startIds.indexOf('breakout'), startIds.join(', '));
    await np.click('.start-dlg [data-start="news"]');
    await np.waitForSelector('.help-dlg .whats-new', { timeout: 5000 });
    const newsText = await np.$eval('.help-dlg .whats-new', (el) => el.innerText);
    check('What\'s new lists the 1.1 changes', /What's new in 1\.1/.test(newsText) && /Race Car/.test(newsText) && /Brick Breaker/.test(newsText) && /Did you mean/.test(newsText), `${newsText.length} chars`);
    const aboutText = await np.evaluate(() => {
      document.querySelector('.help-dlg [data-topic="about"]').click();
      return document.querySelector('.help-dlg .help-body').innerText;
    });
    check('About says 1.2', /Eventide 1\.2/.test(aboutText), aboutText.slice(0, 40));
    check('What\'s new lists the 1.2 changes first', newsText.indexOf('What\'s new in 1.2') === 0 && /Keep proportions/.test(newsText) && /canvas size/i.test(newsText), newsText.slice(0, 40));
    await np.keyboard.press('Escape');
    await np.waitForFunction(() => !document.querySelector('.help-dlg'), null, { timeout: 3000 }).catch(() => {});

    await np.evaluate(() => window.Eventide.app.run('newFromTemplate'));
    await np.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'My game', null, { timeout: 10000 });
    const tpl = await np.evaluate(() => ({ frames: window.Eventide.app.project.frames.map((f) => f.name), view: window.Eventide.app.view, frame: window.Eventide.app.frame.name }));
    check('starter template opens on its level in the frame editor', tpl.frames.join('|') === 'Title|Level 1|End' && tpl.view === 'frame' && tpl.frame === 'Level 1', JSON.stringify(tpl));

    const al = await np.evaluate(() => {
      const app = window.Eventide.app;
      const coinIds = app.frame.instances.filter((i) => app.project.objects[i.objectId].name === 'Coin').map((i) => i.id);
      const pick = [coinIds[0], coinIds[3], coinIds[8]];
      const ys = () => pick.map((id) => app.frame.instances.find((i) => i.id === id).y);
      const before = ys();
      app.select({ kind: 'instances', instances: pick });
      const ran = app.run('align', 'top');
      const after = ys();
      app.undo();
      return { ran, before, after, undone: ys() };
    });
    check('Edit > Align lines up the selected objects, and undo puts them back',
      al.ran && new Set(al.after).size === 1 && new Set(al.before).size > 1 && al.undone.join() === al.before.join(), JSON.stringify(al));
    const editMenu = await np.evaluate(async () => {
      const btn = document.querySelector('.menubar [data-menu="edit"]');
      if (!btn) return null;
      btn.click();
      await new Promise((r) => setTimeout(r, 100));
      const text = [...document.querySelectorAll('.menu')].map((m) => m.innerText).join('\n');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return text;
    });
    check('Edit menu has an Align submenu', !!editMenu && /Align/.test(editMenu), editMenu === null ? 'menu bar not found' : 'found');
    await np.keyboard.press('Escape');

    await np.evaluate(() => { window.Eventide.app.dirty = false; window.Eventide.app.run('loadSampleBreakout'); });
    await np.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'Brick Breaker', null, { timeout: 10000 });
    await np.keyboard.press('F8');
    await np.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await np.evaluate(() => window.__eventidePlayer.canvas.focus());
    await np.keyboard.press('Space');
    await np.waitForFunction(() => window.__eventidePlayer.rt.frame.name === 'Play', null, { timeout: 3000 }).catch(() => {});
    await np.waitForTimeout(200);
    const wall = await np.evaluate(() => window.__eventidePlayer.rt.instances.filter((i) => i.def.name === 'Brick').length);
    check('Brick Breaker builds its wall with loops in the preview', wall === 50, `${wall} bricks`);
    await np.keyboard.press('Space');
    await np.waitForTimeout(500);
    const flight = await np.evaluate(() => {
      const rt = window.__eventidePlayer.rt;
      const ball = rt.instances.find((i) => i.def.name === 'Ball');
      const pad = rt.instances.find((i) => i.def.name === 'Paddle');
      return { ball: ball && Math.round(ball.y), pad: pad && pad.y };
    });
    check('Space launches the ball', flight.ball < flight.pad - 20, JSON.stringify(flight));
    const bbErrors = await np.evaluate(() => window.__eventidePlayer.logs.filter((l) => (l.level || l[0]) === 'error'));
    check('Brick Breaker runs without errors', bbErrors.length === 0, JSON.stringify(bbErrors).slice(0, 200));
    await np.evaluate(() => window.Eventide.app.call('closePreview'));

    await np.evaluate(() => window.Eventide.app.commit('Add a broken event', (p) => {
      p.frames[0].events.push({ type: 'event', id: 'ev_smoke_bad', enabled: true,
        conditions: [{ id: 'c_smoke_bad', objectId: 'system', code: 'always', params: {}, negate: false }],
        actions: [{ id: 'a_smoke_bad', objectId: 'system', code: 'set_global', params: { g: 'Score', v: 'Scroe + 1' } }] });
    }));
    await np.keyboard.press('F8');
    await np.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await np.waitForTimeout(300);
    const errUi = await np.evaluate(() => {
      const badge = document.querySelector('.preview-dlg [data-act="debug"] .err-badge');
      const log = document.querySelector('.preview-dlg .preview-log');
      const panel = document.querySelector('.preview-dlg .preview-debug');
      return { badge: badge && !badge.classList.contains('hidden') ? badge.textContent : null, open: panel && !panel.classList.contains('closed'), log: log ? log.innerText : '' };
    });
    check('a broken expression shows an error count on the log button and opens the log', errUi.badge === '1' && errUi.open, JSON.stringify({ badge: errUi.badge, open: errUi.open }));
    check('the error names the frame and event and suggests the right name', /Title, event \d+: .*Did you mean Score\?/.test(errUi.log), errUi.log.split('\n').filter((l) => /event/.test(l)).join(' | ').slice(0, 200));
    await np.evaluate(() => window.Eventide.app.call('closePreview'));
    await np.close();

    // ---------------------------------------------------------------- 1.2: resize handles, keep proportions, pixel editor upgrades
    const rp = await ctx.newPage();
    watch(rp, 'v1.2');
    await rp.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    await rp.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await rp.waitForSelector('.start-dlg [data-start="template"]', { timeout: 5000 });
    await rp.click('.start-dlg [data-start="template"]');
    await rp.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'My game' && !!window.__eventideFrameEditor, null, { timeout: 10000 });
    const playerId = await rp.evaluate(() => {
      const { app } = window.Eventide;
      const def = Object.values(app.project.objects).find((o) => o.name === 'Player');
      const fi = app.frame.instances.find((i) => i.objectId === def.id);
      app.select({ kind: 'instances', instances: [fi.id] });
      return fi.id;
    });
    await rp.waitForTimeout(80);
    const scaleOf = () => rp.evaluate((id) => {
      const fi = window.Eventide.app.frame.instances.find((i) => i.id === id);
      return { x: fi.x, y: fi.y, sx: fi.scaleX ?? 1, sy: fi.scaleY ?? 1, keys: Object.keys(fi).filter((k) => k.startsWith('scale')) };
    }, playerId);
    const dragHandle = async (index, dx, dy) => {
      const hs = await rp.evaluate(() => window.__eventideFrameEditor.handles());
      const hd = hs.find((x) => x.index === index);
      if (!hd) return false;
      await rp.mouse.move(hd.x, hd.y);
      await rp.mouse.down();
      await rp.mouse.move(hd.x + dx / 2, hd.y + dy / 2, { steps: 3 });
      await rp.mouse.move(hd.x + dx, hd.y + dy, { steps: 3 });
      await rp.mouse.up();
      await rp.waitForTimeout(50);
      return true;
    };
    const handles0 = await rp.evaluate(() => window.__eventideFrameEditor.handles().map((x) => x.index));
    check('a selected Active gets resize handles', handles0.includes(4) && handles0.includes(0), handles0.join(','));
    const aspectOff = await rp.$eval('.fe-aspect', (b) => b.getAttribute('aria-pressed'));
    check('keep-proportions button starts off (freeform)', aspectOff === 'false', String(aspectOff));
    const s0 = await scaleOf();
    await dragHandle(4, 70, 18);
    const s1 = await scaleOf();
    check('dragging a corner stretches the Active freely', s1.sx > 1.2 && s1.sy >= 1 && s1.sx !== s1.sy && s0.keys.length === 0, JSON.stringify({ s0, s1 }));
    const pctShown = await rp.evaluate(() => [...document.querySelectorAll('input')].some((i) => i.closest('.field') && /Width %/.test(i.closest('.field').innerText)));
    check('Properties shows Width % and Height % for the stretched copy', pctShown);
    await rp.keyboard.press('Control+z');
    const s2 = await scaleOf();
    check('undo puts the picture size back', s2.keys.length === 0 && s2.x === s0.x && s2.y === s0.y, JSON.stringify(s2));
    await rp.click('.fe-aspect');
    const aspectOn = await rp.$eval('.fe-aspect', (b) => b.getAttribute('aria-pressed'));
    await dragHandle(4, 60, 6);
    const s3 = await scaleOf();
    check('with the lock on, a corner drag keeps the proportions', aspectOn === 'true' && s3.sx > 1.2 && s3.sx === s3.sy, JSON.stringify({ aspectOn, s3 }));
    await rp.keyboard.down('Shift');
    await dragHandle(3, 40, 0);
    await rp.keyboard.up('Shift');
    const s4 = await scaleOf();
    check('Shift switches to freeform for that drag (side handle stretches only the width)', s4.sx > s3.sx && s4.sy === s3.sy, JSON.stringify(s4));
    const resetMenu = await rp.evaluate(async (id) => {
      const fe = window.__eventideFrameEditor;
      const hs = fe.handles();
      const nw = hs.find((x) => x.index === 0);
      const se = hs.find((x) => x.index === 4);
      const x = (nw.x + se.x) / 2;
      const y = (nw.y + se.y) / 2;
      document.querySelector('.view-frame canvas').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
      await new Promise((r) => setTimeout(r, 80));
      const item = [...document.querySelectorAll('.menu [role="menuitem"], .menu button, .menu .menu-item')].find((el) => /Reset size/.test(el.textContent));
      if (!item) return { found: false };
      item.click();
      await new Promise((r) => setTimeout(r, 50));
      const fi = window.Eventide.app.frame.instances.find((i) => i.id === id);
      return { found: true, keys: Object.keys(fi).filter((k) => k.startsWith('scale')) };
    }, playerId);
    check('right-click > Reset size (100%) removes the stretch', resetMenu.found && resetMenu.keys.length === 0, JSON.stringify(resetMenu));
    await rp.click('.fe-aspect');
    const stretchedRun = await rp.evaluate((start) => {
      const { app } = window.Eventide;
      const def = Object.values(app.project.objects).find((o) => o.name === 'Goal');
      const fi = app.frame.instances.find((i) => i.objectId === def.id);
      const meta = app.project.assets.images[def.props.animations[0].directions[0][0].img];
      app.commit('Stretch', (p) => { const f = p.frames[app.frameIndex].instances.find((i) => i.id === fi.id); f.scaleX = 2; f.scaleY = 3; });
      // the resize drags above moved the Player down into a pit; put it back so the level keeps running
      app.commit('Put back', (p) => { const pl = p.frames[app.frameIndex].instances.find((i) => i.id === start.id); pl.x = start.x; pl.y = start.y; });
      const json = JSON.parse(app.serialize());
      const saved = json.frames[app.frameIndex].instances.find((i) => i.id === fi.id);
      return { scaleX: saved.scaleX, scaleY: saved.scaleY, want: { w: meta.w * 2, h: meta.h * 3 } };
    }, { id: playerId, x: s0.x, y: s0.y });
    check('the stretch is saved in the project file', stretchedRun.scaleX === 2 && stretchedRun.scaleY === 3, JSON.stringify(stretchedRun));
    await rp.keyboard.press('F7');
    await rp.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    const runBox = await rp.evaluate(() => {
      const rt = window.__eventidePlayer.rt;
      const i = rt.instances.find((x) => x.def.name === 'Goal');
      if (!i) return { frame: rt.frame && rt.frame.name, names: [...new Set(rt.instances.map((x) => x.def.name))] };
      const b = rt.bounds(i);
      return { w: b.x2 - b.x1, h: b.y2 - b.y1 };
    });
    check('the game uses the stretched size', runBox.w === stretchedRun.want.w && runBox.h === stretchedRun.want.h, JSON.stringify({ runBox, want: stretchedRun.want }));
    await rp.evaluate(() => window.Eventide.app.call('closePreview'));
    await rp.waitForTimeout(80);

    // pixel editor
    await rp.evaluate(() => {
      window.__smokePixel2 = window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Smoke pixel 2' });
    });
    await rp.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    await rp.waitForTimeout(80);
    const pcenter = await rp.evaluate(() => {
      const r = document.querySelector('.pxe-dlg .pxe-canvas').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await rp.keyboard.press('o');
    const ellOn = await rp.$eval('.pxe-tool[data-tool="ellipse"]', (b) => b.classList.contains('on'));
    check('O picks the circle / oval tool', ellOn);
    await rp.mouse.move(pcenter.x - 90, pcenter.y - 60);
    await rp.mouse.down();
    await rp.mouse.move(pcenter.x + 40, pcenter.y + 20, { steps: 4 });
    await rp.mouse.move(pcenter.x + 90, pcenter.y + 60, { steps: 4 });
    await rp.mouse.up();
    await rp.selectOption('.pxe-pal-select', 'picture');
    await rp.waitForTimeout(300);
    const picColors = await rp.$$eval('.pxe-pal-main .pxe-swatch', (els) => els.map((e) => e.dataset.hex));
    check('the oval is drawn, and "Colors in this picture" lists its color', picColors.length === 1 && picColors[0] === '#000000', picColors.join(','));
    await rp.selectOption('.pxe-pal-select', 'pico8');
    const pico = await rp.$$eval('.pxe-pal-main .pxe-swatch', (els) => els.length);
    await rp.selectOption('.pxe-pal-select', 'nes');
    const nes = await rp.$$eval('.pxe-pal-main .pxe-swatch', (els) => els.length);
    await rp.selectOption('.pxe-pal-select', 'gameboy');
    const gb = await rp.$$eval('.pxe-pal-main .pxe-swatch', (els) => els.map((e) => e.dataset.hex));
    check('palettes: PICO-8 16, NES 50+, Game Boy 4', pico === 16 && nes >= 52 && gb.length === 4, `${pico}, ${nes}, ${gb.length}`);
    await rp.click('.pxe-pal-main .pxe-swatch:nth-child(2)');
    await rp.selectOption('.pxe-pal-select', 'custom');
    const emptyNote = await rp.$eval('.pxe-pal-note', (el) => !el.hidden && el.textContent);
    await rp.click('.pxe-pal-add');
    const custom = await rp.evaluate(() => ({ palette: window.Eventide.app.project.palette, swatches: document.querySelectorAll('.pxe-pal-main .pxe-swatch').length }));
    check('My palette: Add color saves it with the project', !!emptyNote && custom.palette && custom.palette[0] === gb[1] && custom.swatches === 1, JSON.stringify(custom));
    await rp.click('.pxe-pal-remove');
    const removed = await rp.evaluate(() => window.Eventide.app.project.palette);
    check('My palette: Remove takes it out again', removed === undefined, JSON.stringify(removed));
    await rp.click('.pxe-clear');
    await rp.waitForFunction(() => [...document.querySelectorAll('.dlg-title')].some((t) => t.textContent === 'Clear picture'), null, { timeout: 3000 });
    await rp.evaluate(() => [...document.querySelectorAll('.dlg')].pop().querySelector('.dlg-foot .btn.primary').click());
    await rp.waitForTimeout(80);
    await rp.selectOption('.pxe-pal-select', 'picture');
    await rp.waitForTimeout(300);
    const afterClear = await rp.$$eval('.pxe-pal-main .pxe-swatch', (els) => els.length);
    await rp.keyboard.press('Control+z');
    await rp.waitForTimeout(300);
    const afterUndoClear = await rp.$$eval('.pxe-pal-main .pxe-swatch', (els) => els.length);
    check('Clear asks first, empties the picture, and undo brings it back', afterClear === 0 && afterUndoClear === 1, `${afterClear} -> ${afterUndoClear}`);
    await rp.click('.pxe-canvas-size');
    await rp.waitForSelector('.pxe-size-dlg', { timeout: 3000 });
    await rp.fill('.pxe-size-dlg input[aria-label="New width"]', '24');
    await rp.click('.pxe-size-dlg [data-anchor="ml"]');
    const sizeHint = await rp.$eval('.pxe-size-hint', (el) => el.textContent);
    await rp.click('.pxe-size-dlg .dlg-foot .btn.primary');
    await rp.waitForTimeout(80);
    const sizeText = await rp.$eval('.pxe-dlg .pxe-side', (el) => el.innerText);
    check('Canvas size: anchor grid, plain-words hint, new size', /8 on the right/.test(sizeHint) && /24 x 16/.test(sizeText), `${sizeHint} | ${(sizeText.match(/Picture size[^\n]*/) || [''])[0]}`);
    await rp.selectOption('.pxe-pal-select', 'eventide');
    await rp.keyboard.press('Control+z');
    await rp.waitForTimeout(50);
    const undoSize = await rp.$eval('.pxe-dlg .pxe-side', (el) => (el.innerText.match(/Picture size[^\n]*/) || [''])[0]);
    await rp.keyboard.press('Control+y');
    const mirrorBoxes = await rp.$$eval('.pxe-options label', (els) => els.map((e) => e.innerText.trim()));
    check('undo/redo cover the canvas size, and the options list mirror and perfect shapes', /16 x 16/.test(undoSize) && ['Mirror left-right', 'Mirror up-down', 'Perfect square / circle', 'Filled shapes', 'Pixel grid'].every((t) => mirrorBoxes.includes(t)), `${undoSize} | ${mirrorBoxes.join(', ')}`);
    await rp.click('.pxe-dlg .dlg-foot .btn.primary');
    const px2 = await rp.evaluate(async () => {
      const id = await window.__smokePixel2;
      const meta = id && window.Eventide.app.project.assets.images[id];
      return { id: !!id, w: meta && meta.w, h: meta && meta.h };
    });
    check('the bigger canvas is saved', px2.id && px2.w === 24 && px2.h === 16, JSON.stringify(px2));
    await rp.close();

    const errs = consoleErrors.filter(Boolean);
    check('no console errors or failed requests', errs.length === 0, errs.slice(0, 5).join(' | '));
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
