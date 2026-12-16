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
    check('About says 1.7', /Eventide 1\.7/.test(aboutText), aboutText.slice(0, 40));
    check('What\'s new lists the 1.7 changes first', newsText.indexOf('What\'s new in 1.7') === 0 && /Explain/.test(newsText) && /What's new in 1\.6/.test(newsText), newsText.slice(0, 40));
    check('What\'s new still lists the 1.5 changes', /Object events/.test(newsText) && /Clone object/.test(newsText) && /What's new in 1\.4/.test(newsText));
    check('What\'s new still lists the 1.3 changes', /What's new in 1\.3/.test(newsText) && /Event templates/.test(newsText) && /Box select/.test(newsText) && /Lasso/.test(newsText));
    check('What\'s new still lists the 1.2 changes', /What's new in 1\.2/.test(newsText) && /Keep proportions/.test(newsText) && /canvas size/i.test(newsText));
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

    // ---------------------------------------------------------------- 1.3: event templates
    const tp = await ctx.newPage();
    watch(tp, 'v1.3 templates');
    await tp.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    await tp.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await tp.waitForSelector('.start-dlg [data-start="new"]', { timeout: 5000 });
    await tp.click('.start-dlg [data-start="new"]');
    await tp.waitForFunction(() => window.Eventide.app.project && !document.querySelector('.start-dlg'), null, { timeout: 10000 });
    await tp.evaluate(() => window.Eventide.app.setView('events'));
    await tp.waitForTimeout(150);
    const libStart = await tp.evaluate(() => window.__eventideTemplates.library().list().map((t) => t.name));
    check('the template library starts with the 8-direction example', libStart.includes('Custom 8-direction movement (static object)'), libStart.join(' | '));
    // Templates button on the event editor toolbar -> Insert template...
    await tp.click('.view-toolbar [data-action="templates"]');
    await tp.waitForSelector('.menu[role="menu"]', { timeout: 3000 });
    const menuText = await tp.evaluate(() => [...document.querySelectorAll('.menu[role="menu"]')].map((m) => m.innerText).join(' | '));
    check('the Templates menu offers insert, save and the library', /Insert template/.test(menuText) && /Save (selected rows )?as template/.test(menuText) && /Template library/.test(menuText), menuText.slice(0, 120));
    await tp.click('.menu .menu-item:has(.menu-label:text-is("Insert template..."))');
    await tp.waitForSelector('.choose-item', { timeout: 3000 });
    await tp.evaluate(() => [...document.querySelectorAll('.choose-item')].find((el) => /8-direction movement \(static object\)/.test(el.textContent)).click());
    await tp.waitForSelector('.tpl-insert-dlg select[data-role="r1"]', { timeout: 3000 });
    const roleDefault = await tp.$eval('.tpl-insert-dlg select[data-role="r1"]', (el) => el.value);
    check('a new project has no Player, so the role makes a new static Active', roleDefault === '__new__', roleDefault);
    const before13 = await tp.evaluate(() => ({ events: window.Eventide.app.frame.events.length, objects: Object.keys(window.Eventide.app.project.objects).length }));
    await tp.click('.tpl-insert-dlg [data-id="insert"]');
    await tp.waitForFunction(() => !document.querySelector('.tpl-insert-dlg'), null, { timeout: 3000 });
    await tp.waitForTimeout(150);
    const ins = await tp.evaluate(() => {
      const { app } = window.Eventide;
      const g = app.frame.events.find((e) => e.type === 'group');
      const player = Object.values(app.project.objects).find((o) => o.name === 'Player');
      const inst = player && app.frame.layers.flatMap((l) => l.instances || []).concat(app.frame.instances || []).filter((i) => i && i.objectId === player.id).length;
      return {
        group: g && g.name, rows: g && g.events.length, kinds: g && g.events.map((e) => e.type).join(','),
        player: !!player, type: player && player.type, speed: player && player.valueNames && player.valueNames.A, inst,
        events: app.frame.events.length, objects: Object.keys(app.project.objects).length, view: app.view,
      };
    });
    check('insert adds one group of editable rows and makes the Player', ins.group === 'Custom 8-direction movement' && ins.rows >= 9 && ins.player && ins.type === 'active' && ins.speed === 'Speed' && ins.events === before13.events + 1 && ins.objects === before13.objects + 1, JSON.stringify(ins));
    const gridGroup = await tp.evaluate(() => !!document.querySelector('.evg-gtpl[data-action="save-template"]'));
    check('the group header has a template button', gridGroup);
    await tp.evaluate(() => window.Eventide.app.undo());
    await tp.waitForTimeout(80);
    const undone = await tp.evaluate(() => ({ events: window.Eventide.app.frame.events.length, objects: Object.keys(window.Eventide.app.project.objects).length }));
    await tp.evaluate(() => window.Eventide.app.redo());
    await tp.waitForTimeout(80);
    const redone = await tp.evaluate(() => ({ events: window.Eventide.app.frame.events.length, objects: Object.keys(window.Eventide.app.project.objects).length }));
    check('one undo takes the whole insert back (rows and the new object); redo brings it back', undone.events === before13.events && undone.objects === before13.objects && redone.events === before13.events + 1 && redone.objects === before13.objects + 1, JSON.stringify({ before13, undone, redone }));
    // the inserted rows run: hold the right arrow and the Player moves right
    await tp.keyboard.press('F7');
    await tp.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await tp.waitForTimeout(200);
    const px0 = await tp.evaluate(() => { const i = window.__eventidePlayer.rt.instances.find((x) => x.def.name === 'Player'); return i ? i.x : null; });
    await tp.evaluate(() => window.__eventidePlayer.rt.input.keyDown('ArrowRight'));
    await tp.waitForTimeout(400);
    const pv13 = await tp.evaluate(() => {
      const rt = window.__eventidePlayer.rt;
      rt.input.keyUp && rt.input.keyUp('ArrowRight');
      const i = rt.instances.find((x) => x.def.name === 'Player');
      return { x: i ? i.x : null, dir: i ? i.dir : null, errors: window.__eventidePlayer.logs.filter((l) => (l.level || l[0]) === 'error').length };
    });
    check('the inserted movement runs: the right arrow moves the Player right', px0 !== null && pv13.x > px0 + 10 && pv13.errors === 0, JSON.stringify({ px0, ...pv13 }));
    await tp.evaluate(() => window.Eventide.app.call('closePreview'));
    await tp.waitForTimeout(100);
    // save the group again from its header button, under a new name and role name
    await tp.click('.evg-gtpl[data-action="save-template"]');
    await tp.waitForSelector('.tpl-save-dlg [data-id="name"]', { timeout: 3000 });
    await tp.fill('.tpl-save-dlg [data-id="name"]', 'Smoke movement');
    await tp.fill('.tpl-save-dlg [data-id="description"]', 'Saved by the smoke check');
    await tp.fill('.tpl-save-dlg input[data-role="r1"]', 'Hero');
    await tp.click('.tpl-save-dlg .dlg-foot [data-id="save"]');
    await tp.waitForFunction(() => !document.querySelector('.tpl-save-dlg'), null, { timeout: 3000 });
    const saved = await tp.evaluate(() => {
      const t = window.__eventideTemplates.library().findByName('Smoke movement');
      return t && { roles: t.roles.map((r) => `${r.name}:${r.type}:${r.values.map((v) => `${v.letter}=${v.name}`).join('/')}`), desc: t.description, uses: /X\(\\"Hero\\"\)/.test(JSON.stringify(t.events)) };
    });
    check('Save as template from the group header keeps roles, values and the description', saved && saved.roles[0] === 'Hero:active:A=Speed' && saved.desc === 'Saved by the smoke check' && saved.uses, JSON.stringify(saved));
    await tp.evaluate(() => window.__eventideTemplates.manager());
    await tp.waitForSelector('.tpl-manager-dlg .tpl-lib-item', { timeout: 3000 });
    const mgr = await tp.$$eval('.tpl-manager-dlg .tpl-lib-item', (els) => els.map((e) => e.innerText.split('\n')[0]));
    check('the template library lists both templates', mgr.length >= 2 && mgr.some((t) => /Smoke movement/.test(t)) && mgr.some((t) => /8-direction/.test(t)), mgr.join(' | '));
    await tp.keyboard.press('Escape');
    await tp.waitForTimeout(80);
    await tp.close();

    // ---------------------------------------------------------------- 1.3: pixel editor Box select and Lasso
    const sp = await ctx.newPage();
    watch(sp, 'v1.3 pixel select');
    await sp.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    await sp.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await sp.waitForSelector('.start-dlg [data-start="new"]', { timeout: 5000 });
    await sp.click('.start-dlg [data-start="new"]');
    await sp.waitForFunction(() => window.Eventide.app.project && !document.querySelector('.start-dlg'), null, { timeout: 10000 });
    await sp.evaluate(() => { window.__smokeSel1 = window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Smoke select' }); });
    await sp.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    await sp.waitForTimeout(150);
    // screen point of a picture pixel (the editor fits a 16 x 16 picture the same way every time)
    const at = (px, py) => sp.evaluate(([x, y]) => {
      const c = document.querySelector('.pxe-dlg .pxe-canvas');
      const r = c.getBoundingClientRect();
      const z = Math.max(1, Math.min(48, Math.floor(Math.min((c.width - 32) / 16, (c.height - 32) / 16)) || 1));
      const ox = Math.round((c.width - 16 * z) / 2);
      const oy = Math.round((c.height - 16 * z) / 2);
      const k = r.width / c.width;
      return { x: r.x + (ox + (x + 0.5) * z) * k, y: r.y + (oy + (y + 0.5) * z) * k };
    }, [px, py]);
    const colorAt = async (px, py) => {
      const q = await at(px, py);
      await sp.mouse.move(q.x, q.y);
      return sp.$eval('.pxe-dlg .pxe-info', (el) => el.textContent);
    };
    const dragPx = async (a, b) => {
      const p0 = await at(...a);
      const p1 = await at(...b);
      await sp.mouse.move(p0.x, p0.y);
      await sp.mouse.down();
      await sp.mouse.move((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, { steps: 3 });
      await sp.mouse.move(p1.x, p1.y, { steps: 3 });
      await sp.mouse.up();
      await sp.waitForTimeout(30);
    };
    const selState = () => sp.$eval('.pxe-selbar', (el) => (el.hidden ? 'hidden' : el.dataset.state));
    // a filled 4 x 4 black square at (2, 2)-(5, 5)
    await sp.keyboard.press('r');
    await sp.evaluate(() => [...document.querySelectorAll('.pxe-options label')].find((l) => /Filled shapes/.test(l.innerText)).querySelector('input').click());
    await dragPx([2, 2], [5, 5]);
    check('pixel select: a filled square to move', (await colorAt(3, 3)) === '#000000' && (await colorAt(6, 6)) === 'transparent');
    const barBefore = await selState();
    await sp.keyboard.press('m');
    const boxOn = await sp.$eval('.pxe-tool[data-tool="select"]', (b) => b.classList.contains('on'));
    check('M picks Box select and shows the selection buttons', boxOn && barBefore === 'hidden' && (await selState()) === 'none', `${boxOn} ${barBefore}`);
    await dragPx([1, 1], [6, 6]);
    const selBox = await selState();
    await sp.waitForTimeout(350);
    check('dragging a box makes a selection (marching ants)', selBox === 'selected', selBox);
    await dragPx([3, 3], [8, 8]);
    const moved1 = { state: await selState(), dest: await colorAt(9, 9), hole: await colorAt(2, 2), drop: await sp.$eval('.pxe-sel-btn[data-action="drop"]', (b) => !b.hidden) };
    check('dragging inside lifts the pixels and moves them, leaving transparency', moved1.state === 'floating' && moved1.dest === '#000000' && moved1.hole === 'transparent' && moved1.drop, JSON.stringify(moved1));
    await sp.keyboard.press('Escape');
    await sp.waitForTimeout(50);
    const cancelled = { state: await selState(), back: await colorAt(2, 2), gone: await colorAt(9, 9), open: await sp.evaluate(() => !!document.querySelector('.pxe-dlg')) };
    check('Esc puts the moved pixels back (and keeps the editor open)', cancelled.state === 'selected' && cancelled.back === '#000000' && cancelled.gone === 'transparent' && cancelled.open, JSON.stringify(cancelled));
    await dragPx([3, 3], [8, 8]);
    await sp.keyboard.press('Enter');
    await sp.waitForTimeout(30);
    const dropped = { state: await selState(), dest: await colorAt(9, 9), hole: await colorAt(2, 2), open: await sp.evaluate(() => !!document.querySelector('.pxe-dlg')) };
    check('Enter drops the pixels where they are', dropped.state === 'selected' && dropped.dest === '#000000' && dropped.hole === 'transparent' && dropped.open, JSON.stringify(dropped));
    await sp.keyboard.press('Control+z');
    await sp.waitForTimeout(30);
    const undoMove = { back: await colorAt(2, 2), gone: await colorAt(9, 9) };
    await sp.keyboard.press('Control+y');
    await sp.waitForTimeout(30);
    const redoMove = { dest: await colorAt(9, 9), hole: await colorAt(2, 2) };
    check('the move is one undo step (undo and redo)', undoMove.back === '#000000' && undoMove.gone === 'transparent' && redoMove.dest === '#000000' && redoMove.hole === 'transparent', JSON.stringify({ undoMove, redoMove }));
    // the redo left the pixels floating at the moved spot: arrows nudge them
    // the square sits at (7, 7)-(10, 10)
    await sp.keyboard.press('ArrowLeft');
    await sp.waitForTimeout(30);
    const nudged1 = { left: await colorAt(6, 8), right: await colorAt(10, 8) };
    await sp.keyboard.press('Shift+ArrowUp');
    await sp.waitForTimeout(30);
    const nudged10 = { top: await colorAt(6, 0), old: await colorAt(6, 8) };
    await sp.keyboard.press('Control+z');
    await sp.keyboard.press('Control+z');
    await sp.waitForTimeout(30);
    const unNudged = { home: await colorAt(10, 10), top: await colorAt(6, 0) };
    check('arrow keys nudge by 1, Shift+arrow by 10 (each one undo step)', nudged1.left === '#000000' && nudged1.right === 'transparent' && nudged10.top === '#000000' && nudged10.old === 'transparent' && unNudged.home === '#000000' && unNudged.top === 'transparent', JSON.stringify({ nudged1, nudged10, unNudged }));
    await sp.keyboard.press('Enter');
    // copy, delete, paste
    await sp.keyboard.press('Control+c');
    await sp.keyboard.press('Delete');
    await sp.waitForTimeout(30);
    const deleted = await colorAt(9, 9);
    await sp.keyboard.press('Control+v');
    await sp.waitForTimeout(30);
    const pasted = { state: await selState(), px: await colorAt(9, 9) };
    await sp.keyboard.press('Enter');
    check('Ctrl+C, Delete and Ctrl+V: clear the pixels, paste them back', deleted === 'transparent' && pasted.state === 'floating' && pasted.px === '#000000', JSON.stringify({ deleted, pasted }));
    // drawing stays inside the selection
    await sp.keyboard.press('Control+a');
    await sp.keyboard.press('Control+d');
    await sp.keyboard.press('m');
    await dragPx([0, 0], [3, 3]);
    await sp.keyboard.press('b');
    await dragPx([0, 1], [12, 1]);
    const clipped = { in: await colorAt(2, 1), out: await colorAt(6, 1), state: await selState() };
    check('the pencil only draws inside the selection', clipped.in === '#000000' && clipped.out === 'transparent' && clipped.state === 'selected', JSON.stringify(clipped));
    // lasso
    await sp.keyboard.press('q');
    const lassoOn = await sp.$eval('.pxe-tool[data-tool="lasso"]', (b) => b.classList.contains('on'));
    const l0 = await at(7, 6);
    const l1 = await at(12, 6);
    const l2 = await at(12, 12);
    const l3 = await at(7, 12);
    await sp.mouse.move(l0.x, l0.y);
    await sp.mouse.down();
    for (const q of [l1, l2, l3]) await sp.mouse.move(q.x, q.y, { steps: 4 });
    await sp.mouse.up();
    await sp.waitForTimeout(30);
    const lassoSel = await selState();
    await dragPx([9, 9], [9, 4]);
    const lassoMoved = { state: await selState(), top: await colorAt(8, 4), hole: await colorAt(8, 10) };
    check('Q picks the Lasso; a drawn outline selects, and the pixels inside move', lassoOn && lassoSel === 'selected' && lassoMoved.state === 'floating' && lassoMoved.top === '#000000' && lassoMoved.hole === 'transparent', JSON.stringify({ lassoOn, lassoSel, lassoMoved }));
    await sp.keyboard.press('Control+c');
    // Save drops the floating pixels into the picture
    await sp.click('.pxe-dlg .dlg-foot .btn.primary');
    await sp.waitForFunction(() => !document.querySelector('.pxe-dlg'), null, { timeout: 3000 });
    const readPic = (handle) => sp.evaluate(async (h) => {
      const id = await window[h];
      const meta = id && window.Eventide.app.project.assets.images[id];
      if (!meta) return null;
      const img = new Image();
      img.src = meta.data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const rows = [];
      for (let y = 0; y < c.height; y++) {
        let r = '';
        for (let x = 0; x < c.width; x++) r += d[(y * c.width + x) * 4 + 3] ? '#' : '.';
        rows.push(r);
      }
      return rows;
    }, handle);
    const pic1 = await readPic('__smokeSel1');
    check('Save keeps the moved pixels where they were dropped', pic1 && pic1[4][8] === '#' && pic1[10][8] === '.' && pic1[1].slice(0, 4) === '####', pic1 ? pic1.join('/') : 'not saved');
    // paste into another picture (another frame)
    await sp.evaluate(() => { window.__smokeSel2 = window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Smoke select 2' }); });
    await sp.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    await sp.waitForTimeout(150);
    const pasteOk = await sp.$eval('.pxe-sel-btn[data-action="paste"]', (b) => !b.disabled);
    await sp.keyboard.press('Control+v');
    await sp.waitForTimeout(30);
    const pasted2 = { state: await selState(), tool: await sp.$eval('.pxe-tool[data-tool="select"]', (b) => b.classList.contains('on')) };
    await sp.click('.pxe-sel-btn[data-action="drop"]');
    await sp.click('.pxe-dlg .dlg-foot .btn.primary');
    await sp.waitForFunction(() => !document.querySelector('.pxe-dlg'), null, { timeout: 3000 });
    const pic2 = await readPic('__smokeSel2');
    const n2 = pic2 ? pic2.join('').split('').filter((ch) => ch === '#').length : 0;
    check('Ctrl+V pastes into another picture (across frames), and Drop puts it down', pasteOk && pasted2.state === 'floating' && pasted2.tool && n2 >= 10 && pic2[4][8] === '#', JSON.stringify({ pasteOk, pasted2, n2 }));
    await sp.close();

    // ---------------------------------------------------------------- 1.4: object groups and gamepads
    const gq = await ctx.newPage();
    watch(gq, 'v1.4');
    // A mocked navigator.getGamepads: the page sees whatever window.__smokePads holds.
    await gq.addInitScript(() => {
      window.__smokePads = [];
      window.__smokePad = (axes = [0, 0, 0, 0], down = []) => ({
        index: 0, id: 'Smoke Pad (STANDARD GAMEPAD Vendor: 045e Product: 02fd)', mapping: 'standard', connected: true, timestamp: 0, axes,
        buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), touched: down.includes(i), value: down.includes(i) ? 1 : 0 })),
      });
      Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => window.__smokePads });
    });
    await gq.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    await gq.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await gq.waitForSelector('.start-dlg [data-start="new"]', { timeout: 5000 });
    await gq.click('.start-dlg [data-start="new"]');
    await gq.waitForFunction(() => window.Eventide.app.project && !document.querySelector('.start-dlg'), null, { timeout: 10000 });
    const og = await gq.evaluate(async () => {
      const { app } = window.Eventide;
      const bat = app.call('createObject', 'active', { name: 'Bat' });
      const slime = app.call('createObject', 'active', { name: 'Slime' });
      const hero = app.call('createObject', 'active', { name: 'Hero' });
      const gid = await app.call('newObjectGroup', { name: 'Enemies', addObjectId: bat });
      app.call('setObjectGroupMember', slime, gid, true);
      // Hero sits on the bat; the slime is far away. "Hero overlaps Group: Enemies" -> "Destroy Group: Enemies".
      app.commit('smoke: place and add events', (p) => {
        const f = p.frames[app.frameIndex ?? 0] || p.frames[0];
        const ins = (objectId, x, y) => f.instances.push({ id: `ins_smoke_${objectId}`, objectId, x, y, layer: 0 });
        ins(hero, 100, 100);
        ins(bat, 104, 100);
        ins(slime, 400, 300);
        f.events.push({ type: 'event', id: 'ev_smoke_og', enabled: true,
          conditions: [{ id: 'c_smoke_og', objectId: hero, code: 'overlaps', params: { other: gid }, negate: false }],
          actions: [{ id: 'a_smoke_og', objectId: gid, code: 'destroy', params: {} }] });
      });
      app.select({ kind: 'object', objectId: bat, instances: [] });
      return { gid, bat, slime, groups: app.project.objectGroups.map((g) => g.name), batIn: app.project.objects[bat].groups, slimeIn: app.project.objects[slime].groups };
    });
    check('Object groups: a group made in the editor holds two kinds of object', og.groups.join() === 'Enemies' && og.batIn.includes(og.gid) && og.slimeIn.includes(og.gid), JSON.stringify(og));
    await gq.waitForTimeout(150);
    const chips = await gq.$$eval('.og-chip', (els) => els.map((e) => e.textContent));
    check('the Properties panel shows the object\'s groups as chips', chips.some((t) => /Enemies/.test(t)), chips.join(' | '));
    await gq.evaluate(() => window.Eventide.app.call('manageObjectGroups'));
    await gq.waitForSelector('.og-dlg .og-row', { timeout: 3000 });
    const ogDlg = await gq.$$eval('.og-dlg .og-row', (rows) => rows.map((r) => ({ name: r.querySelector('.og-name').value, summary: r.querySelector('.og-summary').textContent })));
    check('Project > Object groups... lists the group, its objects and its events', ogDlg.length === 1 && ogDlg[0].name === 'Enemies' && /Bat/.test(ogDlg[0].summary) && /Slime/.test(ogDlg[0].summary) && /1 event/.test(ogDlg[0].summary), JSON.stringify(ogDlg));
    await gq.keyboard.press('Escape');
    await gq.waitForTimeout(80);
    await gq.evaluate(() => window.Eventide.app.setView('events'));
    await gq.waitForTimeout(200);
    const heads = await gq.$$eval('.evg-colhead', (els) => els.map((e) => e.dataset.name || e.textContent.trim()).filter(Boolean));
    const rowText = await gq.evaluate(() => (document.querySelector('.view-events') || document.body).innerText);
    check('the event grid has a Gamepad column and a "Group: Enemies" column', heads.includes('Gamepad') && heads.some((h) => /Group: Enemies/.test(h)), heads.join(' | '));
    check('the group event reads "Hero is overlapping Group: Enemies"', /Hero is overlapping Group: Enemies/.test(rowText), rowText.slice(0, 200));
    await gq.keyboard.press('F7');
    await gq.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await gq.waitForTimeout(300);
    const ran = await gq.evaluate(() => {
      const rt = window.__eventidePlayer.rt;
      const n = (name) => rt.instances.filter((i) => i.def.name === name && !i.dead).length;
      return { bat: n('Bat'), slime: n('Slime'), hero: n('Hero'), errors: window.__eventidePlayer.logs.filter((l) => (l.level || l[0]) === 'error').length };
    });
    check('running it destroys only the enemy the Hero touched', ran.bat === 0 && ran.slime === 1 && ran.hero === 1 && ran.errors === 0, JSON.stringify(ran));
    await gq.evaluate(() => window.Eventide.app.call('closePreview'));
    await gq.waitForTimeout(100);
    const helpMenu = await gq.evaluate(() => [...window.Eventide.app.commands.values()].some((c) => c.id === 'gamepadTester'));
    await gq.evaluate(() => window.Eventide.app.call('openGamepadTester'));
    await gq.waitForSelector('.gp-dlg .gp-hint', { timeout: 3000 });
    const hint = await gq.$eval('.gp-dlg .gp-hint', (el) => ({ text: el.textContent, shown: !el.hidden }));
    check('the gamepad tester asks to press a button while no pad is seen', helpMenu && hint.shown && /Press any button on your controller/.test(hint.text), JSON.stringify(hint));
    await gq.evaluate(() => { window.__smokePads = [window.__smokePad([0.9, 0, 0, 0], [0])]; });
    await gq.waitForSelector('.gp-dlg .gp-card[data-pad="1"]', { timeout: 3000 });
    await gq.waitForTimeout(100);
    const card = await gq.evaluate(() => ({
      name: document.querySelector('.gp-card .gp-id').textContent,
      down: [...document.querySelectorAll('.gp-card .gp-btn.down .gp-btn-name')].map((e) => e.textContent),
      hint: document.querySelector('.gp-dlg .gp-hint').hidden,
      stick: document.querySelector('.gp-card .gp-stick-box .gp-num').textContent,
    }));
    check('the tester shows a pad live: its name, the button held and the stick', card.name === 'Smoke Pad' && card.down.join() === 'A' && card.hint && /X 0\.87/.test(card.stick), JSON.stringify(card));
    await gq.evaluate(() => { window.__smokePads = []; });
    await gq.keyboard.press('Escape');
    await gq.waitForTimeout(80);
    // the keys + gamepad example: insert it, run, push the stick
    await gq.click('.view-toolbar [data-action="templates"]');
    await gq.waitForSelector('.menu[role="menu"]', { timeout: 3000 });
    await gq.click('.menu .menu-item:has(.menu-label:text-is("Insert template..."))');
    await gq.waitForSelector('.choose-item', { timeout: 3000 });
    const examples = await gq.$$eval('.choose-item', (els) => els.map((e) => e.textContent));
    check('the template library has the keys + gamepad example', examples.some((t) => /keys \+ gamepad/.test(t)), examples.join(' | ').slice(0, 200));
    await gq.evaluate(() => [...document.querySelectorAll('.choose-item')].find((el) => /keys \+ gamepad/.test(el.textContent)).click());
    await gq.waitForSelector('.tpl-insert-dlg select[data-role="r1"]', { timeout: 3000 });
    await gq.click('.tpl-insert-dlg [data-id="insert"]');
    await gq.waitForFunction(() => !document.querySelector('.tpl-insert-dlg'), null, { timeout: 3000 });
    await gq.waitForTimeout(150);
    await gq.keyboard.press('F7');
    await gq.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await gq.waitForTimeout(150);
    const padStart = await gq.evaluate(() => {
      const pl = window.__eventidePlayer;
      const i = pl.rt.instances.find((x) => x.def.name === 'Player');
      return { hint: !!pl.padHint, x: i ? i.x : null };
    });
    await gq.evaluate(() => { window.__smokePads = [window.__smokePad([1, 0, 0, 0])]; });
    await gq.waitForTimeout(400);
    const padRun = await gq.evaluate(() => {
      const pl = window.__eventidePlayer;
      const i = pl.rt.instances.find((x) => x.def.name === 'Player');
      window.__smokePads = [];
      return { hint: !!pl.padHint, x: i ? i.x : null, pads: pl.rt.input.gamepads.count(), errors: pl.logs.filter((l) => (l.level || l[0]) === 'error').length };
    });
    check('a game that reads gamepads shows the "Press any button" hint until a pad shows up', padStart.hint && !padRun.hint, JSON.stringify({ padStart, padRun }));
    check('the keys + gamepad example moves the Player with the left stick', padStart.x !== null && padRun.x > padStart.x + 10 && padRun.pads === 1 && padRun.errors === 0, JSON.stringify({ padStart, padRun }));
    await gq.evaluate(() => window.Eventide.app.call('closePreview'));
    await gq.waitForTimeout(100);
    await gq.close();

    // ---------------------------------------------------------------- 1.5: object events, Clone object, Duplicate / Clone grids
    const oq = await ctx.newPage();
    watch(oq, 'v1.5');
    await oq.goto(process.env.EVENTIDE_URL || `${base}/eventide/`);
    await oq.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await oq.waitForSelector('.start-dlg [data-start="new"]', { timeout: 5000 });
    await oq.click('.start-dlg [data-start="new"]');
    await oq.waitForFunction(() => window.Eventide.app.project && !document.querySelector('.start-dlg'), null, { timeout: 10000 });
    const oe = await oq.evaluate(() => {
      const { app } = window.Eventide;
      const enemy = app.call('createObject', 'active', { name: 'Enemy' });
      app.commit('smoke: three enemies', (p) => {
        const f = p.frames[app.frameIndex];
        [100, 200, 400].forEach((x, i) => f.instances.push({ id: `ins_smoke_e${i}`, objectId: enemy, x, y: 120, layer: 0 }));
      });
      app.setView('frame');
      return { enemy };
    });
    await oq.waitForFunction(() => !!window.__eventideFrameEditor, null, { timeout: 5000 });
    await oq.waitForTimeout(150);
    // right-click the copy at x=200 in the frame editor
    const oAt = await oq.evaluate(() => {
      const fe = window.__eventideFrameEditor;
      const c = document.querySelector('.view-frame .fe-canvas');
      const r = c.getBoundingClientRect();
      const z = fe.zoom();
      const sc = fe.scroll();
      return { x: r.left + (200 - sc.x) * z, y: r.top + (120 - sc.y) * z };
    });
    await oq.mouse.click(oAt.x, oAt.y, { button: 'right' });
    await oq.waitForSelector('.menu[role="menu"]', { timeout: 3000 });
    const feMenu = await oq.$$eval('.menu .menu-label', (els) => els.map((e) => e.textContent));
    check('frame editor right-click offers Duplicate..., Clone object... and Edit object events', ['Duplicate...', 'Clone object...', 'Edit object events'].every((t) => feMenu.includes(t)), feMenu.join(' | '));
    await oq.click('.menu .menu-item:has(.menu-label:text-is("Edit object events"))');
    await oq.waitForTimeout(250);
    const sheetUi = await oq.evaluate(() => ({
      view: window.Eventide.app.view,
      sheet: window.__eventideEvents && window.__eventideEvents.sheet(),
      select: document.querySelector('.view-events .ev-frame-select').value,
      back: !document.querySelector('.view-events .ev-sheet-back').hidden,
      heads: [...document.querySelectorAll('.evg-colhead')].map((e) => e.dataset.name).filter(Boolean),
      empty: (document.querySelector('.view-events .empty-note') || {}).textContent || '',
    }));
    check('"Edit object events" opens Enemy\'s own events with a Self column and a way back', sheetUi.view === 'events' && sheetUi.sheet && sheetUi.sheet.kind === 'object' && sheetUi.sheet.name === 'Enemy'
      && sheetUi.select === `o:${oe.enemy}` && sheetUi.back && sheetUi.heads.includes('Self') && /each copy on its own/.test(sheetUi.empty), JSON.stringify(sheetUi));
    // two events on Enemy itself: every copy counts up A; a copy right of x=300 sets its own B
    await oq.evaluate((enemy) => {
      const { app } = window.Eventide;
      app.commit('smoke: object events', (p) => {
        p.objects[enemy].events = [
          { type: 'event', id: 'ev_s1', enabled: true, conditions: [{ id: 'c_s1', objectId: 'system', code: 'always', params: {}, negate: false }],
            actions: [{ id: 'a_s1', objectId: '#self', code: 'add_value', params: { letter: 'A', v: '1' } }] },
          { type: 'event', id: 'ev_s2', enabled: true, conditions: [{ id: 'c_s2', objectId: '#self', code: 'compare_x', params: { op: '>', v: '300' }, negate: false }],
            actions: [{ id: 'a_s2', objectId: '#self', code: 'set_value', params: { letter: 'B', v: 'X("Self")' } }] },
        ];
      });
    }, oe.enemy);
    await oq.waitForTimeout(200);
    const oGridText = await oq.evaluate(() => document.querySelector('.view-events').innerText);
    check('the object\'s events read with "Self"', /Self/.test(oGridText) && /X of Self/i.test(oGridText.replace(/\s+/g, ' ')), oGridText.replace(/\s+/g, ' ').slice(0, 220));
    const evBadge = await oq.evaluate(() => {
      const b = document.querySelector('.lib-item .obj-ev-badge');
      return b ? b.textContent : null;
    });
    check('objects with their own events get a badge in the Objects list', evBadge === '2', String(evBadge));
    await oq.keyboard.press('F7');
    await oq.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await oq.waitForTimeout(300);
    const perCopy = await oq.evaluate(() => {
      const pl = window.__eventidePlayer;
      const list = pl.rt.instances.filter((i) => i.def.name === 'Enemy' && !i.dead).sort((a, b) => a.x - b.x);
      return { a: list.map((i) => i.values.A || 0), b: list.map((i) => i.values.B || 0), errors: pl.logs.filter((l) => (l.level || l[0]) === 'error').length };
    });
    check('running it: each copy runs Enemy\'s events on its own (only the copy at x=400 sets B)', perCopy.a.length === 3 && perCopy.a.every((v) => v > 3) && perCopy.b.join() === '0,0,400' && perCopy.errors === 0, JSON.stringify(perCopy));
    await oq.evaluate(() => window.Eventide.app.call('closePreview'));
    await oq.waitForTimeout(100);
    // Properties: the object events section and Clone object...
    await oq.evaluate((enemy) => window.Eventide.app.select({ kind: 'object', objectId: enemy, instances: [] }), oe.enemy);
    await oq.waitForTimeout(150);
    const oProps = await oq.evaluate(() => ({
      edit: !!document.querySelector('[data-panel="properties"] [data-action="edit-object-events"]'),
      clone: !!document.querySelector('[data-panel="properties"] [data-action="clone-object"]'),
      text: (((document.querySelector('[data-panel="properties"]') || {}).innerText || '').replace(/\s+/g, ' ').match(/Object events[^.]{0,80}/i) || [''])[0],
    }));
    check('Properties has an "Object events (2)" section with "Edit object events", and "Clone object..."', oProps.edit && oProps.clone && /Object events \(2\)/i.test(oProps.text), JSON.stringify(oProps));
    // Clone 3 x 3 from the frame editor's copy at x=100: the original + 8 new objects
    await oq.evaluate(() => window.Eventide.app.setView('frame'));
    await oq.waitForFunction(() => !!window.__eventideFrameEditor, null, { timeout: 5000 });
    await oq.evaluate((enemy) => { window.Eventide.app.call('cloneObject', enemy, { instanceId: 'ins_smoke_e0' }); }, oe.enemy);
    await oq.waitForSelector('.grid-dlg [data-step="across+"]', { timeout: 3000 });
    await oq.click('.grid-dlg [data-step="across+"]');
    await oq.click('.grid-dlg [data-step="down+"]');
    await oq.click('.grid-dlg [data-step="down+"]');
    await oq.waitForTimeout(80);
    const cloneDlg = await oq.evaluate(() => ({
      across: document.querySelector('.grid-dlg [data-id="across"]').value,
      down: document.querySelector('.grid-dlg [data-id="down"]').value,
      summary: document.querySelector('.grid-dlg .grid-summary').textContent,
      preview: window.__eventideFrameEditor.preview().length,
    }));
    check('Clone dialog: 3 across x 3 down = the original + 8 new objects, Enemy 2 to Enemy 9, with a preview', cloneDlg.across === '3' && cloneDlg.down === '3'
      && /original \+ 8 new objects: Enemy 2 to Enemy 9/.test(cloneDlg.summary) && cloneDlg.preview === 8, JSON.stringify(cloneDlg));
    const oBefore = await oq.evaluate(() => ({ objs: Object.keys(window.Eventide.app.project.objects).length, ins: window.Eventide.app.frame.instances.length }));
    await oq.click('.grid-dlg [data-id="ok"]');
    await oq.waitForFunction(() => !document.querySelector('.grid-dlg'), null, { timeout: 3000 });
    const oCloned = await oq.evaluate(() => {
      const { app } = window.Eventide;
      const objs = Object.values(app.project.objects);
      const clones = objs.filter((o) => /^Enemy \d+$/.test(o.name));
      return {
        objs: objs.length, ins: app.frame.instances.length, names: clones.map((o) => o.name),
        events: clones.map((o) => (o.events || []).length), placedEach: clones.map((o) => app.frame.instances.filter((i) => i.objectId === o.id).length),
        preview: window.__eventideFrameEditor.preview().length,
      };
    });
    check('Clone made 8 independent objects with their own events, one placed copy each', oCloned.objs === oBefore.objs + 8 && oCloned.ins === oBefore.ins + 8
      && oCloned.names.join() === 'Enemy 2,Enemy 3,Enemy 4,Enemy 5,Enemy 6,Enemy 7,Enemy 8,Enemy 9' && oCloned.events.every((n) => n === 2) && oCloned.placedEach.every((n) => n === 1) && oCloned.preview === 0, JSON.stringify(oCloned));
    const oUndone = await oq.evaluate(() => {
      const { app } = window.Eventide;
      app.undo();
      return { objs: Object.keys(app.project.objects).length, ins: app.frame.instances.length };
    });
    check('one Undo takes the whole Clone grid back', oUndone.objs === oBefore.objs && oUndone.ins === oBefore.ins, JSON.stringify({ before: oBefore, undone: oUndone }));
    // Duplicate... (Ctrl+Shift+D) 3 x 3 = the original + 8 copies of the same object; Ctrl+D stays a quick single copy
    await oq.evaluate(() => window.Eventide.app.select({ kind: 'instances', instances: ['ins_smoke_e0'] }));
    await oq.evaluate(() => document.querySelector('.view-frame .fe-canvas').focus());
    await oq.keyboard.press('Control+Shift+D');
    await oq.waitForSelector('.grid-dlg [data-step="across+"]', { timeout: 3000 });
    await oq.click('.grid-dlg [data-step="across+"]');
    await oq.click('.grid-dlg [data-step="down+"]');
    await oq.click('.grid-dlg [data-step="down+"]');
    const dupSummary = await oq.$eval('.grid-dlg .grid-summary', (e) => e.textContent);
    await oq.click('.grid-dlg [data-id="ok"]');
    await oq.waitForFunction(() => !document.querySelector('.grid-dlg'), null, { timeout: 3000 });
    const oDup = await oq.evaluate((enemy) => {
      const { app } = window.Eventide;
      return { enemies: app.frame.instances.filter((i) => i.objectId === enemy).length, objs: Object.keys(app.project.objects).length, sel: app.selection.instances.length };
    }, oe.enemy);
    check('Duplicate... 3 x 3 places the original + 8 copies of the same object (one undo step)', /original \+ 8 copies/.test(dupSummary) && oDup.enemies === 3 + 8 && oDup.objs === oBefore.objs && oDup.sel === 9, JSON.stringify({ dupSummary, oDup }));
    const oQuick = await oq.evaluate(async (enemy) => {
      const { app } = window.Eventide;
      app.undo();
      const n0 = app.frame.instances.filter((i) => i.objectId === enemy).length;
      app.select({ kind: 'instances', instances: ['ins_smoke_e0'] });
      app.run('duplicate');
      await new Promise((r) => setTimeout(r, 50));
      return { n0, n1: app.frame.instances.filter((i) => i.objectId === enemy).length, dialog: !!document.querySelector('.grid-dlg') };
    }, oe.enemy);
    check('Ctrl+D still makes one quick copy with no dialog', oQuick.n0 === 3 && oQuick.n1 === 4 && !oQuick.dialog, JSON.stringify(oQuick));
    const oSaved = await oq.evaluate((enemy) => {
      const json = JSON.parse(window.Eventide.app.serialize());
      return (json.objects[enemy].events || []).length;
    }, oe.enemy);
    check('the object\'s events are saved inside the object in the project file', oSaved === 2, String(oSaved));
    await oq.close();

    // ---------------------------------------------------------------- 1.6: the agent box (server mocked; the live server has its own tests)
    const aq = await ctx.newPage();
    watch(aq, 'v1.6');
    const agentSeen = { posts: [], statusKeys: [] };
    await aq.route('**/eventide/api/agent/status', (route) => {
      agentSeen.statusKeys.push(route.request().headers()['x-eventide-key'] || '');
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        ok: true, enabled: true, model: 'claude-opus-5-5', effort: 'high', dailyCap: 50, usedToday: 0, remaining: 50, perMinute: 6, timeoutSeconds: 180,
        models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }],
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultModel: 'claude-opus-5-5', defaultEffort: 'high',
      }) });
    });
    await aq.route('**/eventide/api/agent', (route) => {
      const req = route.request();
      const body = JSON.parse(req.postData() || '{}');
      agentSeen.posts.push({ key: req.headers()['x-eventide-key'] || '', body, raw: req.postData() || '' });
      const usage = { input_tokens: 40, cache_creation_input_tokens: agentSeen.posts.length === 1 ? 9000 : 0, cache_read_input_tokens: agentSeen.posts.length === 1 ? 0 : 9000, output_tokens: 120 };
      let answer;
      if (/Self/.test(body.request)) {
        answer = { rows: [{ type: 'event', conditions: [{ object: 'Self', code: 'compare_x', params: { op: '>', v: '600' } }], actions: [{ object: 'Self', code: 'set_x', params: { v: '100' } }] }] };
      } else if (!body.retry) {
        answer = { rows: [{ type: 'event', conditions: [{ object: 'Hero', code: 'touches_sparkle', params: { other: 'Spark' } }], actions: [{ object: 'Spark', code: 'destroy' }] }] };
      } else {
        answer = { rows: [{ type: 'event', conditions: [{ object: 'Hero', code: 'overlaps', params: { other: 'Spark' } }], actions: [{ object: 'Spark', code: 'destroy' }, { code: 'add_global', params: { g: 'Score', v: '1' } }] }], note: 'Only the spark the hero touches goes.' };
      }
      const labels = { 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-opus-5-5': 'Opus 5.5' };
      const model = labels[body.model] ? body.model : 'claude-opus-5-5';
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, text: '```json\n' + JSON.stringify(answer) + '\n```', usage, model, modelLabel: labels[model], effort: body.effort || 'high', seconds: 1.2, remaining: 50 - agentSeen.posts.length }) });
    });
    await aq.goto(`${process.env.EVENTIDE_URL || `${base}/eventide/`}?sample`);
    await aq.waitForFunction(() => window.__eventideReady === true && window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 15000 });
    await aq.evaluate(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('eventlist'); });
    await aq.waitForSelector('[data-action="agent-toggle"]', { timeout: 5000 });
    const aab0 = await aq.evaluate(() => ({ box: !!document.querySelector('.agent-box'), hidden: document.querySelector('.agent-box') ? document.querySelector('.agent-box').hidden : null, expanded: document.querySelector('[data-action="agent-toggle"]').getAttribute('aria-expanded') }));
    check('the agent box starts hidden behind an "Ask AI" button in the event toolbar', aab0.box && aab0.hidden === true && aab0.expanded === 'false', JSON.stringify(aab0));
    await aq.click('[data-action="agent-toggle"]');
    await aq.waitForSelector('.agent-box:not([hidden]) .agent-input', { timeout: 3000 });
    await aq.evaluate(() => { window.__canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((kk) => [kk, x[kk]])) : x)); });
    const aBefore = await aq.evaluate(() => ({ json: window.__canon(window.Eventide.app.project), hist: window.Eventide.app.history.length, events: window.Eventide.app.frame.events.length }));
    await aq.fill('.agent-input', 'When the hero touches a spark, destroy the spark and add 1 to score');
    await aq.click('[data-action="agent-go"]');
    const akeyAsk = await aq.evaluate(() => ({ panel: !document.querySelector('.agent-keypanel').hidden, status: document.querySelector('.agent-status').textContent, stop: getComputedStyle(document.querySelector('[data-action="agent-stop"]')).display }));
    check('Stop is hidden while nothing is running', akeyAsk.stop === 'none', akeyAsk.stop);
    check('Make rows without a key opens the key field and sends nothing', akeyAsk.panel && /access key/i.test(akeyAsk.status) && agentSeen.posts.length === 0, JSON.stringify(akeyAsk));
    await aq.fill('.agent-keypanel input[type=password]', 'smoke-key-123');
    await aq.click('[data-action="agent-key-save"]');
    await aq.waitForFunction(() => /Saved/.test(document.querySelector('.agent-keynote').textContent), null, { timeout: 3000 });
    const astored = await aq.evaluate(() => localStorage.getItem('eventide.agentKey'));
    check('the key is checked with the server, then kept in this browser', astored === 'smoke-key-123' && agentSeen.statusKeys.includes('smoke-key-123'));
    const pickState = () => ({
      hidden: document.querySelector('.agent-pick').hidden,
      models: [...document.querySelectorAll('[data-action="agent-model"] option')].map((o) => o.textContent),
      efforts: [...document.querySelectorAll('[data-action="agent-effort"] option')].map((o) => o.value),
      model: document.querySelector('[data-action="agent-model"]').value,
      effort: document.querySelector('[data-action="agent-effort"]').value,
    });
    const apick = await aq.evaluate(pickState);
    check('Model and Effort pickers fill from the server and start on Auto (the server\'s defaults)', !apick.hidden && apick.models.join() === 'Auto (Opus 5.5),Sonnet 5.5,Opus 5.5' && apick.efforts.join() === ',none,low,medium,high,xhigh,max' && apick.model === '' && apick.effort === '', JSON.stringify(apick));
    await aq.selectOption('[data-action="agent-model"]', 'claude-sonnet-5-5');
    await aq.selectOption('[data-action="agent-effort"]', 'low');
    const achoice = await aq.evaluate(() => localStorage.getItem('eventide.agentChoice'));
    check('the model and effort pick is remembered in this browser', achoice === JSON.stringify({ model: 'claude-sonnet-5-5', effort: 'low', v: 2 }), achoice);
    await aq.click('[data-action="agent-go"]');
    await aq.waitForSelector('[data-action="agent-accept"]', { timeout: 5000 });
    const apv = await aq.evaluate(() => ({
      rows: [...document.querySelectorAll('.agent-rows .evl-ev')].map((r) => r.innerText.replace(/\s+/g, ' ')),
      note: (document.querySelector('.agent-preview .agent-note') || {}).textContent || '',
      head: document.querySelector('.agent-prevhead').innerText,
      usage: (document.querySelector('.agent-usage') || {}).textContent || '',
      answered: (document.querySelector('.agent-prevhead .agent-answered') || {}).textContent || '',
      json: window.__canon(window.Eventide.app.project), hist: window.Eventide.app.history.length,
    }));
    const ap1 = agentSeen.posts[0];
    const ap2 = agentSeen.posts[1];
    check('the request carries the key and only names (no images or positions)', ap1 && ap1.key === 'smoke-key-123' && !/data:image/.test(ap1.raw) && !/"instances"|"assets"/.test(ap1.raw) && ap1.body.project.objects.every((o) => !('x' in o) && !('y' in o) && !('id' in o)) && ap1.body.project.editing.name === 'Meadow' && ap1.body.project.objects.some((o) => o.name === 'Hero'), ap1 ? `${ap1.raw.length} bytes` : 'no request');
    check('a bad answer is sent back once with the problems listed', agentSeen.posts.length === 2 && ap2.body.retry && ap2.body.retry.errors.some((e) => /touches_sparkle/.test(e)) && /touches_sparkle/.test(ap2.body.retry.previous), ap2 ? JSON.stringify(ap2.body.retry.errors) : `${agentSeen.posts.length} posts`);
    check('the fixed answer shows as a preview of ordinary rows', apv.rows.length === 1 && /Hero/.test(apv.rows[0]) && /Spark/.test(apv.rows[0]) && /Score/.test(apv.rows[0]) && /Preview: 1 event/.test(apv.head) && /spark the hero/.test(apv.note), JSON.stringify(apv.rows));
    check('the preview shows token use, including cache reads', /2 calls/.test(apv.usage) && /9000 from cache/.test(apv.usage), apv.usage);
    check('both calls ask for the picked model and effort', ap1 && ap2 && ap1.body.model === 'claude-sonnet-5-5' && ap1.body.effort === 'low' && ap2.body.model === 'claude-sonnet-5-5' && ap2.body.effort === 'low', ap1 ? JSON.stringify([ap1.body.model, ap1.body.effort]) : 'no request');
    check('the preview says which model and effort answered and how long it took', apv.answered === 'Answered by Sonnet 5.5 at low effort in 1.2 s + 1.2 s', apv.answered);
    check('nothing changes until Accept', apv.json === aBefore.json && apv.hist === aBefore.hist);
    await aq.click('[data-action="agent-accept"]');
    await aq.waitForSelector('[data-action="agent-undo"]', { timeout: 3000 });
    const aacc = await aq.evaluate(() => {
      const { app } = window.Eventide;
      const evs = app.frame.events;
      const last = evs[evs.length - 1];
      return { hist: app.history.length, label: app.history[app.history.length - 1].label, events: evs.length, last, rowsInView: document.querySelectorAll(`.view [data-id="${last.id}"]`).length };
    });
    check('Accept adds plain rows as one undo step', aacc.hist === aBefore.hist + 1 && aacc.events === aBefore.events + 1 && /from the agent box/.test(aacc.label) && aacc.last.type === 'event' && aacc.last.conditions[0].code === 'overlaps' && aacc.last.actions.map((a) => a.code).join() === 'destroy,add_global' && !JSON.stringify(aacc.last).includes('agent') && aacc.rowsInView >= 1, JSON.stringify({ hist: aacc.hist, label: aacc.label, events: aacc.events }));
    await aq.click('[data-action="agent-undo"]');
    const aund = await aq.evaluate(() => ({ json: window.__canon(window.Eventide.app.project), hist: window.Eventide.app.history.length }));
    check('the box\'s Undo takes them out again', aund.json === aBefore.json && aund.hist === aBefore.hist);
    // object events: Self
    const agloom = await aq.evaluate(() => {
      const { app } = window.Eventide;
      const id = Object.keys(app.project.objects).find((k) => app.project.objects[k].name === 'Gloomling');
      app.call('editObjectEvents', id);
      return id;
    });
    await aq.waitForFunction(() => window.__eventideAgent && document.querySelector('.agent-box') && document.querySelector('.agent-box').isConnected, null, { timeout: 3000 });
    if (!(await aq.evaluate(() => window.__eventideAgent.isOpen()))) await aq.click('[data-action="agent-toggle"]');
    await aq.fill('.agent-input', 'Self wraps back to x 100 after x 600');
    await aq.click('[data-action="agent-go"]');
    await aq.waitForSelector('[data-action="agent-accept"]', { timeout: 5000 });
    const asp = await aq.evaluate(() => ({ where: document.querySelector('.agent-where').textContent, rows: [...document.querySelectorAll('.agent-rows .evl-ev')].map((r) => r.innerText.replace(/\s+/g, ' ')) }));
    const ap3 = agentSeen.posts[agentSeen.posts.length - 1];
    check('in object events the request says which object, and Self rows preview', ap3.body.project.editing.kind === 'object' && ap3.body.project.editing.object === 'Gloomling' && /Gloomling's own events/.test(asp.where) && asp.rows.length === 1 && /Self/.test(asp.rows[0]), JSON.stringify({ editing: ap3.body.project.editing, where: asp.where, rows: asp.rows }));
    await aq.click('[data-action="agent-accept"]');
    const aso = await aq.evaluate((id) => { const evs = window.Eventide.app.project.objects[id].events; const e = evs[evs.length - 1]; return { cond: e.conditions[0], act: e.actions[0] }; }, agloom);
    check('accepted Self rows land in the object\'s own events', aso.cond.code === 'compare_x' && aso.cond.objectId === '#self' && aso.act.code === 'set_x' && aso.act.objectId === '#self', JSON.stringify(aso));
    // the pick survives a reload
    await aq.reload();
    await aq.waitForFunction(() => window.__eventideReady === true && window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 15000 });
    await aq.evaluate(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('eventlist'); });
    await aq.waitForSelector('[data-action="agent-toggle"]', { timeout: 5000 });
    await aq.click('[data-action="agent-toggle"]');
    await aq.waitForSelector('.agent-pick:not([hidden])', { timeout: 3000 });
    const apick2 = await aq.evaluate(pickState);
    check('after a reload the box opens with the remembered model and effort', apick2.model === 'claude-sonnet-5-5' && apick2.effort === 'low', JSON.stringify(apick2));
    await aq.close();

    // ---------------------------------------------------------------- 1.7: questions, Explain, Tune, Save, the server, Share, cell drag (server mocked)
    const vq = await ctx.newPage();
    watch(vq, 'v1.7');
    const seen7 = { agent: [], projects: [], shares: [] };
    const store7 = { projects: new Map(), shares: new Map(), n: 0 };
    await vq.addInitScript(() => {
      localStorage.setItem('eventide.agentKey', 'smoke-key-123');
      localStorage.removeItem('eventide.agentChoice');
      window.__saved = [];
      window.__picks = 0;
      // A stand-in for the File System Access API (the real one opens a system dialog).
      const handle = {
        kind: 'file', name: 'mine.eventide.json',
        queryPermission: async () => 'granted', requestPermission: async () => 'granted',
        createWritable: async () => {
          let buf = '';
          return { write: async (t) => { buf += typeof t === 'string' ? t : await new Response(t).text(); }, close: async () => { window.__saved.push(buf); } };
        },
        getFile: async () => new File([window.__saved[window.__saved.length - 1] || '{}'], 'mine.eventide.json'),
      };
      window.showSaveFilePicker = async () => { window.__picks++; return handle; };
      window.showOpenFilePicker = async () => [handle];
    });
    const json7 = (route, status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    await vq.route('**/eventide/api/agent/status', (route) => json7(route, 200, {
      ok: true, enabled: true, model: 'claude-opus-5-5', effort: 'high', dailyCap: 50, usedToday: 3, remaining: 47, perMinute: 6, timeoutSeconds: 180,
      models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultModel: 'claude-opus-5-5', defaultEffort: 'high', fastModel: 'claude-sonnet-5-5', fastEffort: 'medium',
    }));
    await vq.route('**/eventide/api/agent', (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      seen7.agent.push(body);
      const model = body.model || (body.mode ? 'claude-sonnet-5-5' : 'claude-opus-5-5');
      let reply;
      if (body.mode === 'question') reply = { answer: 'Raise **Jump strength** in Properties > Movement.\n\n- For a floatier jump, lower Gravity.\n- For a snappier one, raise it.' };
      else if (body.mode === 'explain' && body.project.explain.movement) reply = { answer: `Jump strength (${body.project.explain.movement.settings.find((s) => s.key === 'jump').value}) sets how high it jumps.\n\n1. For a higher jump, raise it to 65.` };
      else if (body.mode === 'explain') reply = { answer: /question about it/.test(body.request) ? 'Yes: every time the frame starts.' : 'This row plays a sound when the frame starts.' };
      else reply = { rows: [], note: 'unexpected' };
      json7(route, 200, { ok: true, text: JSON.stringify(reply), usage: { input_tokens: 30, output_tokens: 60 }, model, modelLabel: model === 'claude-sonnet-5-5' ? 'Sonnet 5.5' : 'Opus 5.5', effort: body.effort || (body.mode ? 'medium' : 'high'), seconds: 0.8, remaining: 47 - seen7.agent.length });
    });
    await vq.route('**/eventide/api/projects**', (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname.replace(/^.*\/api\//, '');
      const body = req.postData() ? JSON.parse(req.postData()) : null;
      seen7.projects.push({ method: req.method(), path, body, key: req.headers()['x-eventide-key'] || '' });
      const m = /^projects(?:\/([\w-]+))?(\/versions(?:\/(\d+))?)?$/.exec(path);
      const id = m && m[1];
      const p = id ? store7.projects.get(id) : null;
      if (path === 'projects' && req.method() === 'GET') {
        return json7(route, 200, { ok: true, projects: [...store7.projects.values()].map((x) => ({ id: x.id, name: x.name, created: x.created, updated: x.updated, size: x.size, versions: x.versions.length })), used: 4000, quota: 50 * 1048576, maxProjects: 50, maxProjectBytes: 8 * 1048576, maxShares: 20, maxShareBytes: 15 * 1048576 });
      }
      if (path === 'projects' && req.method() === 'POST') {
        const n = ++store7.n;
        const np = { id: `p${n}smoke`, name: body.name, created: 1000 + n, updated: 1000 + n, size: JSON.stringify(body.project).length, project: body.project, versions: [] };
        store7.projects.set(np.id, np);
        return json7(route, 200, { ok: true, id: np.id, name: np.name, updated: np.updated, size: np.size, versions: 0 });
      }
      if (!p) return json7(route, 404, { error: 'There is no such project on the server.' });
      if (m[2] && !m[3]) return json7(route, 200, { ok: true, id, name: p.name, updated: p.updated, size: p.size, versions: p.versions.map((v, i) => ({ v: i + 1, at: v.at, size: v.size })) });
      if (m[3]) { const v = p.versions[Number(m[3]) - 1]; return json7(route, 200, { ok: true, id, name: p.name, updated: v.at, current: p.updated, version: v.at, project: v.project }); }
      if (req.method() === 'GET') return json7(route, 200, { ok: true, id, name: p.name, updated: p.updated, current: p.updated, version: null, project: p.project });
      if (req.method() === 'DELETE') { store7.projects.delete(id); return json7(route, 200, { ok: true, id }); }
      if (req.method() === 'PUT') {
        if (body.base !== p.updated && !body.force) return json7(route, 409, { error: 'This project was saved on the server from somewhere else since you opened it.', conflict: true, updated: p.updated });
        p.versions.push({ at: p.updated, size: p.size, project: p.project });
        Object.assign(p, { name: body.name, project: body.project, updated: p.updated + 100, size: JSON.stringify(body.project).length });
        return json7(route, 200, { ok: true, id, name: p.name, updated: p.updated, size: p.size, versions: p.versions.length });
      }
      return json7(route, 405, { error: 'Not allowed.' });
    });
    await vq.route('**/eventide/api/shares**', (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname.replace(/^.*\/api\//, '');
      const body = req.postData() ? JSON.parse(req.postData()) : null;
      seen7.shares.push({ method: req.method(), path, id: (body && body.id) || null, size: body && body.html ? body.html.length : 0, head: body && body.html ? body.html.slice(0, 300) : '' });
      if (path === 'shares' && req.method() === 'GET') return json7(route, 200, { ok: true, shares: [...store7.shares.values()], used: 4000, quota: 50 * 1048576, maxProjects: 50, maxProjectBytes: 8 * 1048576, maxShares: 20, maxShareBytes: 15 * 1048576 });
      if (path === 'shares' && req.method() === 'POST') {
        const n = ++store7.n;
        const sid = body.id && store7.shares.has(body.id) ? body.id : `s${'k3Xq9'.repeat(4)}${n}`;
        const prev = store7.shares.get(sid);
        const s = { id: sid, name: body.name, created: prev ? prev.created : 2000 + n, updated: 2000 + n, size: body.html.length, url: `play/${sid}` };
        store7.shares.set(sid, s);
        return json7(route, 200, { ok: true, ...s });
      }
      const sid = path.split('/')[1];
      if (req.method() === 'DELETE' && store7.shares.has(sid)) { store7.shares.delete(sid); return json7(route, 200, { ok: true, id: sid }); }
      return json7(route, 404, { error: 'There is no such shared game.' });
    });
    await vq.goto(`${process.env.EVENTIDE_URL || `${base}/eventide/`}?sample`);
    await vq.waitForFunction(() => window.__eventideReady === true && window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 15000 });
    const statusText = () => vq.$eval('.statusbar .status-text', (el) => el.textContent);
    const app7 = (fn, arg) => vq.evaluate(fn, arg);

    // questions
    await app7(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('eventlist'); });
    await vq.waitForSelector('[data-action="agent-toggle"]', { timeout: 5000 });
    await vq.click('[data-action="agent-toggle"]');
    await vq.waitForSelector('.agent-pick:not([hidden])', { timeout: 3000 });
    const vpick = await app7(() => ({ models: [...document.querySelectorAll('[data-action="agent-model"] option')].map((o) => o.textContent), model: document.querySelector('[data-action="agent-model"]').value, effort: document.querySelector('[data-action="agent-effort"]').value, efforts: [...document.querySelectorAll('[data-action="agent-effort"] option')].map((o) => o.textContent) }));
    check('the pickers start on Auto, which names the server default and the quick model for questions', vpick.model === '' && vpick.effort === '' && vpick.models[0] === 'Auto (Opus 5.5; Sonnet 5.5 for questions)' && /^Auto \(High; Medium for questions\)$/i.test(vpick.efforts[0]), JSON.stringify(vpick));
    const vBefore = await app7(() => ({ json: JSON.stringify(window.Eventide.app.project), hist: window.Eventide.app.history.length }));
    await vq.fill('.agent-input', 'How do I make the hero jump higher?');
    await vq.click('[data-action="agent-go"]');
    await vq.waitForSelector('.agent-answer-box .agent-answer', { timeout: 5000 });
    const vans = await app7(() => ({ text: document.querySelector('.agent-answer-box').innerText, items: document.querySelectorAll('.agent-answer-box li').length, html: document.querySelector('.agent-answer-box .agent-answer').innerHTML, accept: !!document.querySelector('[data-action="agent-accept"]'), json: JSON.stringify(window.Eventide.app.project), hist: window.Eventide.app.history.length }));
    const vq1 = seen7.agent[0];
    check('a how-to question is sent in question mode, with no model or effort (Auto)', vq1 && vq1.mode === 'question' && !('model' in vq1) && !('effort' in vq1), JSON.stringify(vq1 && { mode: vq1.mode, model: vq1.model, effort: vq1.effort }));
    check('the answer shows as plain text with its list, says who answered, and changes nothing', /Raise Jump strength in Properties > Movement\./.test(vans.text) && vans.items === 2 && !/\*\*|<strong|<b>|<script/.test(vans.html) && /Sonnet 5\.5/.test(vans.text) && !vans.accept && vans.json === vBefore.json && vans.hist === vBefore.hist, vans.text.slice(0, 240));

    // Explain: rows
    await app7(() => window.Eventide.app.setView('events'));
    await vq.waitForSelector('tr[data-id="ev_03s"] .evg-num', { timeout: 5000 });
    const exOff = await vq.$eval('[data-action="explain"]', (b) => b.disabled);
    await vq.click('tr[data-id="ev_03s"] .evg-num');
    await vq.waitForFunction(() => !document.querySelector('[data-action="explain"]').disabled, null, { timeout: 2000 }).catch(() => {});
    const exOn = await vq.$eval('[data-action="explain"]', (b) => !b.disabled);
    check('Explain in the event toolbar is enabled once rows are selected', exOff === true && exOn === true, JSON.stringify({ exOff, exOn }));
    await vq.click('[data-action="explain"]');
    await vq.waitForSelector('.explain-dlg .explain-out .agent-answer', { timeout: 5000 });
    const vex = await app7(() => ({ title: document.querySelector('.explain-dlg .dlg-title').textContent, text: document.querySelector('.explain-dlg .explain-out').innerText, meta: document.querySelector('.explain-dlg .explain-meta').innerText }));
    const vx1 = seen7.agent[seen7.agent.length - 1];
    check('Explain sends the selected row in explain mode and shows the answer', vx1.mode === 'explain' && vx1.project.explain.rows.length === 1 && JSON.stringify(vx1.project.explain.rows).includes('play_sound') && /1 event/.test(vex.title) && /plays a sound/.test(vex.text) && /left today/.test(vex.meta) && /Sonnet 5\.5/.test(vex.meta), JSON.stringify(vex));
    await vq.fill('.explain-dlg .explain-input', 'does it play every time?');
    await vq.click('.explain-dlg [data-action="explain-ask"]');
    await vq.waitForFunction(() => document.querySelectorAll('.explain-dlg .explain-out .agent-answer').length === 2, null, { timeout: 5000 });
    const vx2 = seen7.agent[seen7.agent.length - 1];
    check('a follow-up in the Explain window asks again about the same rows', vx2.mode === 'explain' && /does it play every time\?/.test(vx2.request) && JSON.stringify(vx2.project.explain) === JSON.stringify(vx1.project.explain), vx2.request);
    await vq.click('.explain-dlg .dlg-foot .btn');
    await vq.waitForTimeout(80);

    // Explain: movement, and the Feel presets in Properties
    await app7(() => { const { app } = window.Eventide; app.setView('frame'); app.select({ kind: 'object', objectId: 'obj_00r', instances: [] }); });
    await vq.waitForSelector('[data-action="explain-movement"]', { timeout: 5000 });
    const feel0 = await app7(() => ({ presets: [...document.querySelectorAll('.mv-presets [data-preset]')].map((b) => b.dataset.preset), mv: JSON.stringify(window.Eventide.app.project.objects.obj_00r.movement), hist: window.Eventide.app.history.length }));
    await vq.click('.mv-presets [data-preset="floaty"]');
    await vq.waitForTimeout(80);
    const feel1 = await app7(() => { const { app } = window.Eventide; return { mv: app.project.objects.obj_00r.movement, label: app.history[app.history.length - 1].label, hist: app.history.length, on: [...document.querySelectorAll('.mv-presets .on')].map((b) => b.dataset.preset) }; });
    check('Properties > Movement has Feel presets; Floaty sets the numbers in one undo step', feel0.presets.join() === 'default,floaty,snappy,heavy' && feel1.mv.gravity === 10 && feel1.mv.jump === 38 && feel1.mv.type === 'platform' && feel1.hist === feel0.hist + 1 && feel1.label === 'Movement feel: Floaty' && feel1.on.join() === 'floaty', JSON.stringify({ feel0, feel1 }));
    await app7(() => window.Eventide.app.undo());
    const feel2 = await app7(() => JSON.stringify(window.Eventide.app.project.objects.obj_00r.movement));
    check('Undo puts the movement numbers back', feel2 === feel0.mv, feel2);
    await vq.waitForSelector('[data-action="explain-movement"]', { timeout: 3000 });
    await vq.click('[data-action="explain-movement"]');
    await vq.waitForSelector('.explain-dlg .explain-out .agent-answer', { timeout: 5000 });
    const vxm = seen7.agent[seen7.agent.length - 1];
    const vxmText = await vq.$eval('.explain-dlg .explain-out', (el) => el.innerText);
    check('Explain on a movement sends its settings with their values and shows the answer', vxm.mode === 'explain' && vxm.project.explain.movement.type === 'platform' && vxm.project.explain.movement.object === 'Hero' && vxm.project.explain.movement.settings.some((s) => s.key === 'gravity' && typeof s.value === 'number') && !vxm.project.rows && /Jump strength \(\d+\) sets how high/.test(vxmText), vxmText.slice(0, 200));
    await vq.click('.explain-dlg .dlg-foot .btn');
    await vq.waitForTimeout(80);
    check('every Explain and question counted as one request', seen7.agent.length === 4, String(seen7.agent.length));

    // Tune while it runs
    await app7(() => window.Eventide.app.setFrame(1));
    await vq.keyboard.press('F7');
    await vq.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await vq.click('[data-act="tune"]');
    await vq.waitForSelector('.preview-tune:not(.hidden) [data-tune="object"]', { timeout: 3000 });
    await vq.selectOption('[data-tune="object"]', 'obj_00r');
    await vq.waitForSelector('.preview-tune [data-tune-key="jump"]', { timeout: 3000 });
    const liveMv = () => app7(() => {
      const rt = window.__eventidePlayer.rt;
      const inst = rt.instances.find((i) => !i.dead && i.def && i.def.id === 'obj_00r');
      return { jump: rt.project.objects.obj_00r.movement.jump, gravity: rt.project.objects.obj_00r.movement.gravity, inst: inst && inst.mv && inst.mv.conf ? inst.mv.conf.jump : null, proj: window.Eventide.app.project.objects.obj_00r.movement.jump, hist: window.Eventide.app.history.length };
    });
    const t0 = await liveMv();
    await vq.$eval('[data-tune-key="jump"]', (el) => { el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const t1 = await liveMv();
    const t1ui = await app7(() => ({ changed: !!document.querySelector('.tune-row[data-key="jump"].changed'), num: document.querySelector('[data-tune-num="jump"]').value, keep: document.querySelector('[data-tune="keep"]').disabled, note: document.querySelector('.tune-note').textContent, jump: (document.querySelector('.tune-jump') || {}).textContent || '' }));
    check('Tune: a slider changes the running game right away and not the project', t1.jump === 70 && t1.proj === t0.proj && t1.hist === t0.hist && t1ui.changed && t1ui.num === '70' && !t1ui.keep && /1 change not kept/.test(t1ui.note) && /about \d+ px high/.test(t1ui.jump), JSON.stringify({ t0, t1, t1ui }));
    await vq.click('.tune-presets [data-preset="heavy"]');
    const t2 = await liveMv();
    const t2on = await app7(() => [...document.querySelectorAll('.tune-presets .on')].map((b) => b.dataset.preset).join());
    check('Tune: a Feel preset sets several numbers at once', t2.gravity === 40 && t2.jump === 62 && t2on === 'heavy', JSON.stringify({ t2, t2on }));
    await vq.click('[data-tune="revert"]');
    const t3 = await liveMv();
    check('Tune: Revert puts the starting numbers back', t3.jump === t0.jump && t3.gravity === t0.gravity && t3.hist === t0.hist, JSON.stringify(t3));
    await vq.$eval('[data-tune-key="jump"]', (el) => { el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await vq.click('[data-tune="keep"]');
    const t4 = await liveMv();
    const t4label = await app7(() => window.Eventide.app.history[window.Eventide.app.history.length - 1].label);
    check('Tune: Keep writes the numbers into the project as one undo step', t4.proj === 70 && t4.hist === t0.hist + 1 && t4label === 'Tune movement: Hero' && /Kept the tuned numbers for Hero/.test(await statusText()), JSON.stringify({ t4, t4label }));
    await vq.click('[data-act="restart"]');
    await vq.waitForTimeout(150);
    const t5 = await liveMv();
    check('Tune: the tuned numbers stay after Restart', t5.jump === 70, JSON.stringify(t5));
    await app7(() => window.Eventide.app.call('closePreview'));
    await vq.waitForTimeout(80);
    await app7(() => window.Eventide.app.undo());
    const t6 = await liveMv().catch(() => null);
    const t6proj = await app7(() => window.Eventide.app.project.objects.obj_00r.movement.jump);
    check('Undo takes the kept numbers back out', t6proj === t0.proj, String(t6proj) + (t6 ? '' : ''));

    // Save and Save as
    const fileMenu = await (async () => {
      await vq.click('.menubar [data-menu="file"]');
      await vq.waitForSelector('.menu[role="menu"]', { timeout: 3000 });
      const t = await vq.$eval('.menu[role="menu"]', (m) => m.innerText);
      await vq.keyboard.press('Escape');
      return t;
    })();
    check('the File menu has Save, Save as, Save to the server, Projects on the server and Share', ['Save', 'Save as (download a copy)', 'Save to the server', 'Projects on the server...', 'Share a game link...'].every((l) => fileMenu.includes(l)) && /Ctrl\+S/.test(fileMenu), fileMenu.replace(/\s+/g, ' ').slice(0, 400));
    await app7(() => window.Eventide.app.commit('Smoke edit', (p) => { p.objects.obj_00r.movement.jump = 55; }));
    await vq.locator('body').press('Control+s');
    await vq.waitForFunction(() => window.__saved.length === 1, null, { timeout: 3000 }).catch(() => {});
    const sv1 = await app7(() => ({ n: window.__saved.length, picks: window.__picks, name: window.__saved[0] ? JSON.parse(window.__saved[0]).name : '', jump: window.__saved[0] ? JSON.parse(window.__saved[0]).objects.obj_00r.movement.jump : null, dirty: window.Eventide.app.dirty, file: window.Eventide.app.fileName, token: window.Eventide.app.origin && window.Eventide.app.origin.file }));
    check('Save (Ctrl+S) asks once where to save, then writes the project file there', sv1.n === 1 && sv1.picks === 1 && sv1.name === 'Lantern Hop' && sv1.jump === 55 && !sv1.dirty && sv1.file === 'mine.eventide.json' && !!sv1.token && /Saved mine\.eventide\.json/.test(await statusText()), JSON.stringify(sv1));
    await app7(() => window.Eventide.app.commit('Smoke edit 2', (p) => { p.objects.obj_00r.movement.jump = 56; }));
    await app7(() => window.Eventide.app.run('save'));
    await vq.waitForFunction(() => window.__saved.length === 2, null, { timeout: 3000 }).catch(() => {});
    const sv2 = await app7(() => ({ n: window.__saved.length, picks: window.__picks, jump: window.__saved[1] ? JSON.parse(window.__saved[1]).objects.obj_00r.movement.jump : null }));
    check('the next Save writes over the same file without asking', sv2.n === 2 && sv2.picks === 1 && sv2.jump === 56, JSON.stringify(sv2));
    const [dl] = await Promise.all([vq.waitForEvent('download', { timeout: 5000 }), vq.locator('body').press('Control+Shift+S')]);
    const sv3 = await app7(() => ({ n: window.__saved.length, picks: window.__picks, file: window.Eventide.app.fileName }));
    check('Save as (Ctrl+Shift+S) downloads a copy and leaves the open file alone', /\.eventide\.json$/.test(dl.suggestedFilename()) && sv3.n === 2 && sv3.picks === 1 && sv3.file === 'mine.eventide.json', JSON.stringify({ name: dl.suggestedFilename(), ...sv3 }));
    await vq.waitForTimeout(300);
    const auto7 = await app7(async () => {
      const KEY = 'eventide.autosave.v1';
      let rec = localStorage.getItem(KEY);
      if (!rec && localStorage.getItem(`${KEY}.where`) === 'idb') {
        rec = await new Promise((resolve) => {
          const req = indexedDB.open('eventide', 1);
          req.onsuccess = () => {
            const r = req.result.transaction('kv', 'readonly').objectStore('kv').get(KEY);
            r.onsuccess = () => resolve(r.result || null);
            r.onerror = () => resolve(null);
          };
          req.onerror = () => resolve(null);
        });
      }
      const o = rec ? (typeof rec === 'string' ? JSON.parse(rec) : rec) : null;
      return o ? { origin: o.origin || null } : null;
    });
    check('the autosave remembers which file the project is saved to', !!(auto7 && auto7.origin && auto7.origin.file === sv1.token), auto7 ? JSON.stringify(auto7.origin) : 'no autosave in localStorage');

    // the server: save, conflict, list, open, delete
    await app7(() => window.Eventide.app.run('saveServer'));
    await vq.waitForFunction(() => window.Eventide.app.origin.server && window.Eventide.app.origin.server.id, null, { timeout: 3000 }).catch(() => {});
    const sp1 = seen7.projects.find((r) => r.method === 'POST');
    const so1 = await app7(() => ({ origin: window.Eventide.app.origin.server, dirty: window.Eventide.app.dirty }));
    check('Save to the server creates a project under the access key', sp1 && sp1.key === 'smoke-key-123' && sp1.body.project.name === 'Lantern Hop' && so1.origin && so1.origin.id === 'p1smoke' && !so1.dirty && /Saved "Lantern Hop" to the server/.test(await statusText()), JSON.stringify({ so1, status: await statusText() }));
    store7.projects.get('p1smoke').updated += 7; // saved from another tab meanwhile
    await app7(() => { window.Eventide.app.commit('Smoke edit 3', (p) => { p.objects.obj_00r.movement.jump = 57; }); window.Eventide.app.run('saveServer'); });
    await vq.waitForSelector('.dlg:has(.dlg-title:text-is("Changed on the server")) .dlg-foot .btn.primary', { timeout: 3000 });
    await vq.click('.dlg:has(.dlg-title:text-is("Changed on the server")) .dlg-foot .btn.primary');
    await vq.waitForFunction(() => window.Eventide.app.origin.server && window.Eventide.app.origin.server.updated > 1001, null, { timeout: 3000 }).catch(() => {});
    const puts = seen7.projects.filter((r) => r.method === 'PUT');
    check('saving over a copy changed elsewhere asks first, then saves with force (the old one is kept as a version)', puts.length === 2 && puts[0].body.base === 1001 && !puts[0].body.force && puts[1].body.force === true && store7.projects.get('p1smoke').versions.length === 1 && store7.projects.get('p1smoke').project.objects.obj_00r.movement.jump === 57, JSON.stringify(puts.map((p) => ({ base: p.body.base, force: p.body.force }))));
    await app7(() => window.Eventide.app.run('serverProjects'));
    await vq.waitForSelector('.cloud-dlg [data-cloud="projects"] .cloud-row', { timeout: 3000 });
    const pl = await app7(() => ({ rows: [...document.querySelectorAll('[data-cloud="projects"] .cloud-row')].map((r) => r.innerText.replace(/\s+/g, ' ')), usage: document.querySelector('.cloud-dlg .cloud-usage').textContent, versions: !!document.querySelector('[data-cloud="versions"]') }));
    check('Projects on the server lists it as open now, with its older version', pl.rows.length === 1 && /Lantern Hop/.test(pl.rows[0]) && /open now/.test(pl.rows[0]) && /1 older version/.test(pl.rows[0]) && pl.versions && /1 of 50 projects/.test(pl.usage), JSON.stringify(pl));
    store7.projects.get('p1smoke').project = { ...store7.projects.get('p1smoke').project, name: 'Lantern Hop (server copy)' };
    await vq.click('[data-cloud="projects"] [data-cloud="open"]');
    await vq.waitForFunction(() => window.Eventide.app.project.name === 'Lantern Hop (server copy)', null, { timeout: 3000 }).catch(() => {});
    const op1 = await app7(() => ({ name: window.Eventide.app.project.name, origin: window.Eventide.app.origin, dialogs: document.querySelectorAll('.cloud-dlg').length, dirty: window.Eventide.app.dirty }));
    check('Open loads the server copy and remembers where it came from', op1.name === 'Lantern Hop (server copy)' && op1.origin.server && op1.origin.server.id === 'p1smoke' && !op1.origin.file && op1.dialogs === 0 && !op1.dirty, JSON.stringify(op1));
    await app7(() => window.Eventide.app.run('serverProjects'));
    await vq.waitForSelector('[data-cloud="projects"] [data-cloud="delete"]', { timeout: 3000 });
    await vq.click('[data-cloud="projects"] [data-cloud="delete"]');
    await vq.waitForSelector('.dlg:has(.dlg-title:text-is("Delete from the server")) .dlg-foot .btn.primary', { timeout: 3000 });
    await vq.click('.dlg:has(.dlg-title:text-is("Delete from the server")) .dlg-foot .btn.primary');
    await vq.waitForSelector('[data-cloud="projects"] .cloud-empty', { timeout: 3000 }).catch(() => {});
    const del1 = await app7(() => ({ empty: !!document.querySelector('[data-cloud="projects"] .cloud-empty'), origin: window.Eventide.app.origin.server || null }));
    check('Delete removes it from the server after asking', del1.empty && !del1.origin && store7.projects.size === 0 && seen7.projects.some((r) => r.method === 'DELETE'), JSON.stringify(del1));
    await vq.click('.cloud-dlg .dlg-foot .btn');
    await vq.waitForTimeout(60);

    // Share
    await app7(() => window.Eventide.app.run('share'));
    await vq.waitForSelector('.cloud-dlg [data-cloud="publish"]', { timeout: 3000 });
    await vq.click('.cloud-dlg [data-cloud="publish"]');
    await vq.waitForSelector('.cloud-dlg [data-cloud="link"]', { timeout: 20000 });
    const sh1 = await app7(() => ({ link: document.querySelector('[data-cloud="link"]').value, rel: document.querySelector('[data-cloud="open-link"]').getAttribute('rel'), target: document.querySelector('[data-cloud="open-link"]').getAttribute('target'), share: window.Eventide.app.origin.share, rows: document.querySelectorAll('[data-cloud="shares"] .cloud-row').length, msg: document.querySelector('.cloud-dlg .cloud-msg').textContent }));
    const shPost = seen7.shares.find((s) => s.method === 'POST');
    check('Share publishes the one-file game and shows its private link', shPost && shPost.size > 20000 && /<!doctype html/i.test(shPost.head) && !shPost.id && /\/eventide\/play\/sk3Xq9/.test(sh1.link) && sh1.share && sh1.link.endsWith(sh1.share) && sh1.rel === 'noopener noreferrer' && sh1.target === '_blank' && sh1.rows === 1 && /Published/.test(sh1.msg), JSON.stringify({ size: shPost && shPost.size, ...sh1 }));
    await vq.click('.cloud-dlg [data-cloud="publish"]');
    await vq.waitForFunction(() => /Updated/.test(document.querySelector('.cloud-dlg .cloud-msg').textContent), null, { timeout: 20000 }).catch(() => {});
    const sh2 = await app7(() => ({ link: document.querySelector('[data-cloud="link"]').value, rows: document.querySelectorAll('[data-cloud="shares"] .cloud-row').length }));
    const shPosts = seen7.shares.filter((s) => s.method === 'POST');
    check('publishing again updates the same link', shPosts.length === 2 && shPosts[1].id === sh1.share && sh2.link === sh1.link && sh2.rows === 1, JSON.stringify({ ids: shPosts.map((s) => s.id), ...sh2 }));
    await vq.click('.cloud-dlg [data-cloud="unshare"]');
    await vq.waitForSelector('.dlg:has(.dlg-title:text-is("Unshare")) .dlg-foot .btn.primary', { timeout: 3000 });
    await vq.click('.dlg:has(.dlg-title:text-is("Unshare")) .dlg-foot .btn.primary');
    await vq.waitForSelector('[data-cloud="shares"] .cloud-empty', { timeout: 3000 }).catch(() => {});
    const sh3 = await app7(() => ({ empty: !!document.querySelector('[data-cloud="shares"] .cloud-empty'), share: window.Eventide.app.origin.share || null, link: !!document.querySelector('[data-cloud="link"]') }));
    check('Unshare takes the link down after asking', sh3.empty && !sh3.share && !sh3.link && store7.shares.size === 0, JSON.stringify(sh3));
    await vq.click('.cloud-dlg .dlg-foot .btn');
    await vq.waitForTimeout(60);

    // drag and drop between event grid cells
    await app7(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('events'); });
    await vq.waitForSelector('tr[data-id="ev_049"] td.evg-cell[data-col="obj_00r"]', { timeout: 5000 });
    if (await app7(() => window.__eventideAgent && window.__eventideAgent.isOpen())) await vq.click('[data-action="agent-toggle"]');
    const cell = (ev, col) => `tr[data-id="${ev}"] td.evg-cell[data-col="${col}"]`;
    const mid = async (sel) => {
      const b = await vq.locator(sel).boundingBox();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const acts7 = (ev, col) => app7(([e, c]) => {
      const find = (evs) => { for (const x of evs) { if (x.id === e) return x; if (x.events) { const y = find(x.events); if (y) return y; } } return null; };
      const it = find(window.Eventide.app.frame.events);
      return it.actions.filter((a) => (a.objectId || '') === c).map((a) => ({ id: a.id, code: a.code, objectId: a.objectId }));
    }, [ev, col]);
    async function dragCell(from, to, { cancel = false } = {}) {
      await vq.locator(to).scrollIntoViewIfNeeded();
      await vq.locator(from).scrollIntoViewIfNeeded();
      const a = await mid(from);
      const b = await mid(to);
      await vq.mouse.move(a.x, a.y);
      await vq.mouse.down();
      await vq.mouse.move(a.x + 6, a.y + 4, { steps: 2 });
      await vq.mouse.move(b.x, b.y, { steps: 8 });
      const seenMid = await app7((sel) => ({ ghost: !!document.querySelector('.evg-cell-ghost'), label: (document.querySelector('.evg-ghost-label') || {}).textContent || '', target: document.querySelector(sel).className }), to);
      if (cancel) await vq.keyboard.press('Escape');
      await vq.mouse.up();
      await vq.waitForTimeout(80);
      return seenMid;
    }
    const histLen = () => app7(() => window.Eventide.app.history.length);
    const h0 = await histLen();
    const src0 = await acts7('ev_049', 'obj_00r');
    const d1 = await dragCell(cell('ev_049', 'obj_00r'), cell('ev_03y', 'obj_00r'));
    const d1after = await acts7('ev_03y', 'obj_00r');
    const d1src = await acts7('ev_049', 'obj_00r');
    const d1label = await app7(() => window.Eventide.app.history[window.Eventide.app.history.length - 1].label);
    check('cell drag: a ghost check mark follows the pointer and the empty target lights up', d1.ghost && d1.label === 'Copy here' && /drop-ok/.test(d1.target), JSON.stringify(d1));
    check('cell drag: dropping a checked cell copies its actions there (the source keeps its own), one undo step', d1after.map((a) => a.code).join() === src0.map((a) => a.code).join() && d1after.every((a, i) => a.id !== src0[i].id) && JSON.stringify(d1src) === JSON.stringify(src0) && (await histLen()) === h0 + 1 && d1label === 'Copy actions to Hero' && !(await app7(() => !!document.querySelector('.evg-cell-ghost'))), JSON.stringify({ d1after, d1label }));
    await app7(() => window.Eventide.app.undo());
    check('cell drag: Undo takes the copy back out', (await acts7('ev_03y', 'obj_00r')).length === 0 && (await histLen()) === h0);
    await vq.waitForSelector(cell('ev_04v', 'obj_00v'), { timeout: 3000 });
    const d2 = await dragCell(cell('ev_049', 'obj_00r'), cell('ev_04v', 'obj_00v'));
    const d2after = await acts7('ev_04v', 'obj_00v');
    const d2status = await statusText();
    check('cell drag: onto another object, the copies are retargeted and what it can\'t take is skipped with a note', d2.label === 'Replace these actions (1 skipped)' && d2after.map((a) => a.code).join() === 'add_value' && d2after[0].objectId === 'obj_00v' && /Copied 1 action from Hero to Lantern \(replacing 1\)/.test(d2status) && /Skipped 1/.test(d2status) && /Platform movement/.test(d2status), JSON.stringify({ d2, d2after, d2status }));
    await app7(() => window.Eventide.app.undo());
    const h1 = await histLen();
    await vq.waitForSelector(cell('ev_03l', 'obj_014'), { timeout: 3000 });
    const d3 = await dragCell(cell('ev_03s', 'sound'), cell('ev_03l', 'obj_014'));
    const d3status = await statusText();
    check('cell drag: when nothing fits, the drop is refused with a reason', d3.label === 'Can\'t drop here' && /drop-no/.test(d3.target) && (await histLen()) === h1 && /Can't copy that to Score/.test(d3status) && /Sound column/.test(d3status), JSON.stringify({ d3, d3status }));
    const d4 = await dragCell(cell('ev_03l', 'obj_00r'), cell('ev_049', 'obj_00r'));
    const d4after = await acts7('ev_049', 'obj_00r');
    const d4label = await app7(() => window.Eventide.app.history[window.Eventide.app.history.length - 1].label);
    check('cell drag: an empty cell dropped on a checked one clears it (one undo step)', d4.label === 'Clear these actions' && d4after.length === 0 && d4label === 'Clear actions' && (await histLen()) === h1 + 1, JSON.stringify({ d4, d4after, d4label }));
    await app7(() => window.Eventide.app.undo());
    const h2 = await histLen();
    await vq.waitForSelector(cell('ev_049', 'obj_00r'), { timeout: 3000 });
    const d5 = await dragCell(cell('ev_049', 'obj_00r'), cell('ev_03y', 'obj_00r'), { cancel: true });
    const d5status = await statusText();
    check('cell drag: Esc cancels and nothing changes', d5.ghost && (await histLen()) === h2 && (await acts7('ev_03y', 'obj_00r')).length === 0 && /Drag cancelled/.test(d5status) && !(await app7(() => !!document.querySelector('.evg-cell-ghost'))), JSON.stringify({ d5status }));
    await dragCell(cell('ev_049', 'obj_00r'), cell('ev_049', 'obj_00r'));
    check('cell drag: dropping a cell on itself does nothing', (await histLen()) === h2 && (await acts7('ev_049', 'obj_00r')).length === 2);
    await vq.waitForTimeout(500); // past the click guard after a drag
    const c1 = await mid(cell('ev_049', 'obj_00r'));
    await vq.mouse.move(c1.x, c1.y);
    await vq.mouse.down();
    await vq.mouse.move(c1.x + 2, c1.y + 1);
    await vq.mouse.up();
    await vq.waitForSelector('.menu[role="menu"]', { timeout: 2000 }).catch(() => {});
    const clickMenu = await app7(() => [...document.querySelectorAll('.menu[role="menu"]')].map((m) => m.innerText).join(' | '));
    check('cell drag: a click (a wobble of a few px) still opens the cell', clickMenu.length > 0 && (await histLen()) === h2, clickMenu.replace(/\s+/g, ' ').slice(0, 160));
    await vq.keyboard.press('Escape');
    await vq.close();

    // The 1.7 check saves over a copy changed elsewhere on purpose: the browser logs that 409 answer.
    const errs = consoleErrors.filter((m) => m && !/^v1\.7: Failed to load resource: .*409 \(Conflict\)/.test(m));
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
