// Headless phone check of the built editor (dist/) and an exported game, with Playwright phone profiles
// (touch screen, mobile viewport). Text, DOM and console checks only: it never takes or reads screenshots.
//
//   npm run build && npm run smoke:mobile
//
// EVENTIDE_URL=https://host/eventide/ checks a deployed copy instead (the exported game still loads locally).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DIST, chromiumPath, createLog, loadPlaywright, serve } from './lib.mjs';

const { check, finish } = createLog();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- page probes (run inside the page)
function overflowProbe() {
  const W = window.innerWidth;
  const before = window.scrollX;
  window.scrollTo(400, window.scrollY);
  const scrolled = window.scrollX;
  window.scrollTo(before, window.scrollY);
  const out = [];
  const clippedByAncestor = (el) => {
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (ps.overflowX !== 'visible') {
        const pr = p.getBoundingClientRect();
        if (pr.left >= -1 && pr.right <= W + 1) return true;
      }
    }
    return false;
  };
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if ((r.right > W + 1 || r.left < -1) && !clippedByAncestor(el)) {
      out.push(`${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).split(' ').join('.')} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
  }
  return { W, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, scrolled, offenders: out.slice(0, 6), count: out.length };
}

/** Visible tappable things in the given roots that are smaller than 40x40 css px. */
function smallTargets(rootSel) {
  const roots = [...document.querySelectorAll(rootSel)];
  const seen = new Set();
  const small = [];
  let total = 0;
  for (const root of roots) {
    for (const el of root.querySelectorAll('button, [role=button], .tab, .menu-item, select, a[href], input:not([type=hidden]):not([type=checkbox]):not([type=range])')) {
      if (seen.has(el)) continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[hidden]')) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      total++;
      if (r.width < 39.5 || r.height < 39.5) small.push(`${el.className || el.tagName} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 18)}"`);
    }
  }
  return { total, small };
}

function rectOf(sel) {
  const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, right: r.right, bottom: r.bottom, visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, W: innerWidth, H: innerHeight };
}

const inView = (r, slack = 1) => r && r.visible && r.x >= -slack && r.y >= -slack && r.right <= r.W + slack && r.bottom <= r.H + slack;

// ---------------------------------------------------------------- touch input through the DevTools protocol
function touchKit(page, cdp) {
  const pt = (p, id) => ({ x: p.x, y: p.y, id, radiusX: 6, radiusY: 6, force: 1 });
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => pt(p, p.id ?? i)) });
  return {
    async tap(x, y) {
      const t0 = Date.now();
      await send('touchStart', [{ x, y }]);
      await sleep(40);
      await send('touchEnd', []);
      this.lastTapMs = Date.now() - t0;
      await sleep(80);
    },
    async tapSel(sel) {
      const r = await page.evaluate(rectOf, sel);
      if (!r || !r.visible) throw new Error(`nothing to tap: ${sel}`);
      await this.tap(r.cx, r.cy);
      return r;
    },
    async hold(x, y, ms) {
      await send('touchStart', [{ x, y }]);
      await sleep(ms);
      await send('touchEnd', []);
      await sleep(60);
    },
    async drag(a, b, steps = 8) {
      await send('touchStart', [a]);
      for (let i = 1; i <= steps; i++) {
        await sleep(16);
        await send('touchMove', [{ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }]);
      }
      await sleep(30);
      await send('touchEnd', []);
      await sleep(60);
    },
    async pinch(c, d0, d1, steps = 8) {
      const two = (d) => [{ x: c.x - d / 2, y: c.y, id: 0 }, { x: c.x + d / 2, y: c.y, id: 1 }];
      await send('touchStart', two(d0));
      for (let i = 1; i <= steps; i++) {
        await sleep(16);
        await send('touchMove', two(d0 + ((d1 - d0) * i) / steps));
      }
      await sleep(30);
      await send('touchEnd', []);
      await sleep(60);
    },
  };
}

async function main() {
  if (!process.env.EVENTIDE_URL && !existsSync(join(DIST, 'index.html'))) throw new Error('dist/ is missing. Run npm run build first.');
  const tmp = mkdtempSync(join(tmpdir(), 'eventide-mobile-'));
  const exportDir = join(tmp, 'export');
  mkdirSync(exportDir);
  const server = await serve({ '/eventide/': DIST, '/export/': exportDir });
  const base = `http://127.0.0.1:${server.address().port}`;
  const appUrl = process.env.EVENTIDE_URL || `${base}/eventide/`;
  const { chromium, devices } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const consoleErrors = [];
  const watch = (page, label) => {
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`);
    });
    page.on('pageerror', (e) => consoleErrors.push(`${label}: ${e.message}`));
    page.on('requestfailed', (r) => consoleErrors.push(`${label}: request failed ${r.url()}`));
  };
  const phone = (name) => {
    const { defaultBrowserType, ...d } = devices[name];
    return d;
  };
  // The probes above run inside every page as plain globals.
  const probes = { content: `${rectOf}\n${overflowProbe}\n${smallTargets}\nObject.assign(window, { rectOf, overflowProbe, smallTargets });` };
  const newContext = async (opts) => {
    const c = await browser.newContext(opts);
    await c.addInitScript(probes);
    return c;
  };

  try {
    // ================================================================ portrait phone: the full tour
    const P = 'iPhone 13';
    const ctx = await newContext(phone(P));
    const page = await ctx.newPage();
    watch(page, `${P} editor`);
    const cdp = await ctx.newCDPSession(page);
    const t = touchKit(page, cdp);

    const res = await page.goto(appUrl);
    check(`[${P}] editor page loads (HTTP 200)`, res.status() === 200, String(res.status()));
    await page.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    const env = await page.evaluate(() => ({
      meta: document.querySelector('meta[name=viewport]').content,
      w: innerWidth,
      h: innerHeight,
      touch: document.documentElement.classList.contains('touch'),
    }));
    check(`[${P}] viewport meta makes the layout phone-wide`, /width=device-width/.test(env.meta) && env.w === 390, `${env.w}x${env.h}; ${env.meta}`);
    check(`[${P}] touch screen detected`, env.touch);

    // start screen
    await page.waitForSelector('.start-dlg [data-start="sample"]', { timeout: 5000 });
    const sd = await page.evaluate(() => ({ dlg: rectOf('.start-dlg'), x: rectOf('.start-dlg .dlg-x'), body: getComputedStyle(document.querySelector('.start-dlg .dlg-body')).overflowY }));
    check(`[${P}] start screen fills the phone screen`, sd.dlg && sd.dlg.w >= env.w - 1 && sd.dlg.h >= env.h - 1, `${Math.round(sd.dlg.w)}x${Math.round(sd.dlg.h)}`);
    check(`[${P}] start screen scrolls and its close button is on screen`, sd.body === 'auto' && inView(sd.x), `overflow-y ${sd.body}, close at ${Math.round(sd.x.x)},${Math.round(sd.x.y)}`);
    check(`[${P}] start screen does not scroll sideways`, (await page.evaluate(overflowProbe)).scrolled === 0);
    await t.tapSel('.start-dlg [data-start="sample"]');
    await page.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop' && !document.querySelector('.start-dlg'), null, { timeout: 10000 });
    check(`[${P}] tapping the sample loads it`, true);
    await sleep(200);

    // layout
    const ov = await page.evaluate(overflowProbe);
    check(`[${P}] no horizontal page scroll`, ov.docW <= ov.W && ov.bodyW <= ov.W && ov.scrolled === 0 && ov.count === 0, `width ${ov.W}, doc ${ov.docW}, body ${ov.bodyW}, scrollX ${ov.scrolled}${ov.count ? `; ${ov.offenders.join(', ')}` : ''}`);
    const bars = await page.evaluate(() => ({ compact: rectOf('.compactbar'), menubar: rectOf('.menubar'), toolbar: rectOf('.toolbar'), left: rectOf('.dock-left'), right: rectOf('.dock-right') }));
    check(`[${P}] compact bar replaces the menu bar and toolbar`, bars.compact.visible && !bars.menubar.visible && !bars.toolbar.visible);
    check(`[${P}] side panels start tucked away`, !bars.left.visible && !bars.right.visible);
    const tt = await page.evaluate(smallTargets, '.topbar, .tabs, .statusbar, .view-toolbar');
    check(`[${P}] top bar, tabs and view toolbar targets are at least 40px`, tt.small.length === 0, `${tt.total} targets${tt.small.length ? `; small: ${tt.small.slice(0, 5).join(', ')}` : ''}`);

    // drawers
    await t.tapSel('.compactbar [data-drawer-toggle="left"]');
    await sleep(300);
    let dr = await page.evaluate(() => ({ state: document.querySelector('.shell').dataset.drawer, dock: rectOf('.dock-left'), expanded: document.querySelector('[data-drawer-toggle="left"]').getAttribute('aria-expanded'), rows: document.querySelectorAll('.dock-left .lib-item').length }));
    check(`[${P}] Project button slides the left panel in`, dr.state === 'left' && inView(dr.dock) && dr.expanded === 'true', `${Math.round(dr.dock.x)}..${Math.round(dr.dock.right)} of ${dr.dock.W}; ${dr.rows} objects`);
    const dt = await page.evaluate(smallTargets, '.dock-left .drawer-head, .dock-left .lib-head, .dock-left .lib-item');
    check(`[${P}] left panel targets are at least 40px`, dt.small.length === 0, `${dt.total} targets${dt.small.length ? `; small: ${dt.small.slice(0, 5).join(', ')}` : ''}`);
    check(`[${P}] open panel does not cause sideways scroll`, (await page.evaluate(overflowProbe)).scrolled === 0);

    // long press = right click, on an object row
    const row = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.dock-left .lib-item')].find((r) => /Hero/.test(r.textContent));
      el.scrollIntoView({ block: 'center' });
      return rectOf(el);
    });
    await t.hold(row.x + 60, row.cy, 750);
    await sleep(150);
    const lp = await page.evaluate(() => ({ menus: document.querySelectorAll('.menu').length, text: document.querySelector('.menu') ? document.querySelector('.menu').innerText.split('\n').slice(0, 4).join(' / ') : '', dlg: !!document.querySelector('.dlg') }));
    check(`[${P}] long press opens the right-click menu once`, lp.menus === 1 && !lp.dlg, `${lp.menus} menu: ${lp.text}`);
    await page.keyboard.press('Escape');
    await sleep(100);
    check(`[${P}] menu closes`, (await page.evaluate(() => document.querySelectorAll('.menu').length)) === 0);

    // tap the dimmed area to close the panel
    await t.tap(env.w - 12, env.h / 2);
    await sleep(300);
    dr = await page.evaluate(() => ({ state: document.querySelector('.shell').dataset.drawer || '', dock: rectOf('.dock-left') }));
    check(`[${P}] tapping outside closes the left panel`, !dr.state && !dr.dock.visible);

    await t.tapSel('.compactbar [data-drawer-toggle="right"]');
    await sleep(300);
    dr = await page.evaluate(() => ({ state: document.querySelector('.shell').dataset.drawer, dock: rectOf('.dock-right'), text: document.querySelector('.dock-right').innerText.slice(0, 60).replace(/\n/g, ' / ') }));
    check(`[${P}] Properties button slides the right panel in`, dr.state === 'right' && inView(dr.dock), dr.text);
    const rt = await page.evaluate(smallTargets, '.dock-right');
    check(`[${P}] right panel targets are at least 40px`, rt.small.length === 0, `${rt.total} targets${rt.small.length ? `; small: ${rt.small.slice(0, 6).join(', ')}` : ''}`);
    await t.tapSel('.dock-right .drawer-close');
    await sleep(300);
    check(`[${P}] the panel close button closes it`, !(await page.evaluate(() => document.querySelector('.shell').dataset.drawer)));

    // compact menu
    await t.tapSel('.compactbar .cb-menu');
    await sleep(150);
    const m1 = await page.evaluate(() => [...document.querySelectorAll('.menu .menu-item')].map((e) => e.innerText.trim()));
    check(`[${P}] menu button lists the menus`, m1.length >= 4 && m1.some((x) => /File/.test(x)) && m1.some((x) => /Run/.test(x)), m1.join(', '));
    const fileItem = await page.evaluate(() => rectOf([...document.querySelectorAll('.menu .menu-item')].find((e) => /File/.test(e.innerText))));
    await t.tap(fileItem.cx, fileItem.cy);
    await sleep(150);
    const m2 = await page.evaluate(() => ({ n: document.querySelectorAll('.menu').length, items: [...document.querySelectorAll('.menu .menu-item')].map((e) => e.innerText.split('\n')[0].trim()).slice(0, 6), fits: [...document.querySelectorAll('.menu')].every((m) => { const r = m.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; }) }));
    check(`[${P}] tapping a menu name opens its commands on screen`, m2.n >= 1 && m2.items.some((x) => /New|Open|Save/.test(x)) && m2.fits, m2.items.join(', '));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await sleep(100);

    // frame editor: pinch zoom, one-finger move
    await page.evaluate(() => {
      window.Eventide.app.setFrame(1);
      window.Eventide.app.setView('frame');
    });
    await page.waitForFunction(() => !!window.__eventideFrameEditor, null, { timeout: 5000 });
    await sleep(200);
    const cv = await page.evaluate(() => rectOf('.view-frame canvas'));
    check(`[${P}] frame editor canvas fits the screen`, inView(cv) && cv.h > 150, `${Math.round(cv.w)}x${Math.round(cv.h)}`);
    const z0 = await page.evaluate(() => window.__eventideFrameEditor.zoom());
    await t.pinch({ x: cv.cx, y: cv.cy }, 60, 180);
    const z1 = await page.evaluate(() => window.__eventideFrameEditor.zoom());
    check(`[${P}] pinch zooms the frame editor in`, z1 > z0 * 1.5, `${z0.toFixed(2)} -> ${z1.toFixed(2)}`);
    const s0 = await page.evaluate(() => window.__eventideFrameEditor.scroll());
    {
      // two fingers moving together pan the view
      const two = (dx) => [{ x: cv.cx - 40 + dx, y: cv.cy, id: 0 }, { x: cv.cx + 40 + dx, y: cv.cy, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: two(0) });
      for (let i = 1; i <= 8; i++) {
        await sleep(16);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: two(i * 10) });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(80);
    }
    const s1 = await page.evaluate(() => window.__eventideFrameEditor.scroll());
    check(`[${P}] two-finger drag pans the frame editor`, Math.abs(s1.x - s0.x) > 10, `${s0.x.toFixed(0)} -> ${s1.x.toFixed(0)}`);
    await t.pinch({ x: cv.cx, y: cv.cy }, 180, 60);
    await page.evaluate(() => window.__eventideFrameEditor.fit());
    await sleep(100);
    const target = await page.evaluate(() => {
      const { app } = window.Eventide;
      const fe = window.__eventideFrameEditor;
      const c = document.querySelector('.view-frame canvas').getBoundingClientRect();
      const z = fe.zoom();
      const s = fe.scroll();
      // The largest movable object that sits fully on screen.
      for (const inst of [...app.frame.instances].reverse()) {
        for (let dy = -24; dy <= 24; dy += 4) {
          for (let dx = -24; dx <= 24; dx += 4) {
            const fx = inst.x + dx;
            const fy = inst.y + dy;
            const hit = fe.instancesAt(fx, fy);
            if (hit[0] !== inst.id) continue;
            const x = c.left + (fx - s.x) * z;
            const y = c.top + (fy - s.y) * z;
            if (x > c.left + 30 && x < c.right - 90 && y > c.top + 30 && y < c.bottom - 30) return { id: inst.id, x, y, ix: inst.x, z };
          }
        }
      }
      return null;
    });
    if (target) {
      // (If something already selected also lies under the finger, the editor drags that one, as with a mouse.)
      const xs0 = await page.evaluate(() => Object.fromEntries(window.Eventide.app.frame.instances.map((i) => [i.id, i.x])));
      await t.drag({ x: target.x, y: target.y }, { x: target.x + 60, y: target.y }, 10);
      const mv = await page.evaluate((xs) => window.Eventide.app.frame.instances.filter((i) => i.x !== xs[i.id]).map((i) => ({ id: i.id, dx: i.x - xs[i.id], name: window.Eventide.app.project.objects[i.objectId].name })), xs0);
      const want = 60 / target.z;
      check(`[${P}] one finger drags an object in the frame`, mv.length === 1 && Math.abs(mv[0].dx - want) < 12 / target.z + 2, mv.map((m) => `${m.name} +${Math.round(m.dx)} (finger ${Math.round(want)})`).join(', ') || 'nothing moved');
      await page.evaluate(() => window.Eventide.app.undo());
      await t.hold(target.x, target.y, 750);
      await sleep(150);
      const fm = await page.evaluate(() => ({ n: document.querySelectorAll('.menu').length, x: window.Eventide.app.frame.instances.length }));
      const still = await page.evaluate((xs) => window.Eventide.app.frame.instances.filter((i) => i.x !== xs[i.id]).length, xs0);
      check(`[${P}] long press on an object opens its menu without moving it`, fm.n === 1 && still === 0, `${fm.n} menu, ${still} moved`);
      // 1.5: the long-press menu offers Duplicate... and Clone object...; the grid dialog works by touch
      const fmText = await page.$$eval('.menu .menu-label', (els) => els.map((e) => e.textContent));
      check(`[${P}] the long-press menu offers Duplicate... and Clone object...`, fmText.includes('Duplicate...') && fmText.includes('Clone object...'), fmText.join(' | '));
      const cloneItem = await page.evaluate(() => {
        const el = [...document.querySelectorAll('.menu .menu-item')].find((e) => (e.querySelector('.menu-label') || {}).textContent === 'Clone object...');
        return el ? rectOf(el) : null;
      });
      if (cloneItem && cloneItem.visible) {
        await t.tap(cloneItem.cx, cloneItem.cy);
        await page.waitForSelector('.grid-dlg [data-step="across+"]', { timeout: 3000 });
        await sleep(150);
        const gd = await page.evaluate(() => ({
          dlg: rectOf('.grid-dlg'),
          ok: rectOf('.grid-dlg [data-id="ok"]'),
          btns: [...document.querySelectorAll('.grid-dlg .grid-step')].map((e) => { const r = e.getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); }),
          nums: [...document.querySelectorAll('.grid-dlg .grid-num')].map((e) => Math.round(e.getBoundingClientRect().height)),
          objs: Object.keys(window.Eventide.app.project.objects).length,
        }));
        check(`[${P}] the Clone dialog fits the phone screen with 44px + and - buttons`, inView(gd.dlg) && inView(gd.ok) && gd.btns.length === 8 && gd.btns.every((v) => v >= 44) && gd.nums.every((v) => v >= 44),
          `${gd.dlg ? `${Math.round(gd.dlg.w)}x${Math.round(gd.dlg.h)} at ${Math.round(gd.dlg.x)},${Math.round(gd.dlg.y)}` : 'no dialog'}; buttons ${gd.btns.join(',')}; boxes ${gd.nums.join(',')}`);
        await t.tapSel('.grid-dlg [data-step="down+"]');
        const g1 = await page.evaluate(() => ({
          across: document.querySelector('.grid-dlg [data-id="across"]').value,
          down: document.querySelector('.grid-dlg [data-id="down"]').value,
          summary: document.querySelector('.grid-dlg .grid-summary').textContent,
          preview: window.__eventideFrameEditor.preview().length,
        }));
        check(`[${P}] tapping + in the Clone dialog adds a row and the preview follows`, g1.across === '2' && g1.down === '2' && /original \+ 3 new objects/.test(g1.summary) && g1.preview === 3, JSON.stringify(g1));
        await t.tapSel('.grid-dlg [data-id="ok"]');
        await sleep(200);
        const made = await page.evaluate(() => ({ dlg: !!document.querySelector('.grid-dlg'), objs: Object.keys(window.Eventide.app.project.objects).length, preview: window.__eventideFrameEditor.preview().length }));
        check(`[${P}] tapping Clone makes the 3 new objects in one go`, !made.dlg && made.objs === gd.objs + 3 && made.preview === 0, JSON.stringify({ before: gd.objs, ...made }));
        await page.evaluate(() => window.Eventide.app.undo());
        await sleep(80);
      } else check(`[${P}] the Clone dialog opens from the long-press menu`, false, 'no Clone object... item on screen');
      await page.keyboard.press('Escape');
      await sleep(80);
    } else check(`[${P}] one finger drags an object in the frame`, false, 'no object found on screen');

    // resize: a sizable object's corner handle, grabbed a little off target as a fingertip would
    const rz = await page.evaluate(() => {
      const { app } = window.Eventide;
      const fe = window.__eventideFrameEditor;
      const c = document.querySelector('.view-frame canvas').getBoundingClientRect();
      const z = fe.zoom();
      const s = fe.scroll();
      const scr = (fx, fy) => ({ x: c.left + (fx - s.x) * z, y: c.top + (fy - s.y) * z });
      for (const inst of app.frame.instances) {
        if (typeof inst.w !== 'number' || typeof inst.h !== 'number') continue;
        const a = scr(inst.x, inst.y);
        const b = scr(inst.x + inst.w, inst.y + inst.h);
        if (a.x < c.left || a.y < c.top || b.x > c.right - 60 || b.y > c.bottom - 20 || b.x - a.x < 30) continue;
        app.select({ kind: 'instances', instances: [inst.id], layer: inst.layer || 0 });
        return { id: inst.id, w: inst.w, h: inst.h, hx: b.x, hy: b.y, z };
      }
      return null;
    });
    if (rz) {
      await sleep(100);
      await t.drag({ x: rz.hx - 8, y: rz.hy - 6 }, { x: rz.hx - 8 + 50, y: rz.hy - 6 }, 10);
      const after = await page.evaluate((id) => { const i = window.Eventide.app.frame.instances.find((x) => x.id === id); return { w: i.w, h: i.h }; }, rz.id);
      check(`[${P}] one finger resizes an object from its corner handle`, after.w > rz.w + 20 / rz.z && Math.abs(after.h - rz.h) <= 16, `${rz.w}x${rz.h} -> ${after.w}x${after.h}`);
      await page.evaluate(() => window.Eventide.app.undo());
    } else check(`[${P}] one finger resizes an object from its corner handle`, false, 'no sizable object fully on screen');

    // stretch: an Active's corner handle (1.2), with the keep-proportions button big enough for a finger
    const st = await page.evaluate(() => {
      const { app } = window.Eventide;
      const fe = window.__eventideFrameEditor;
      const c = document.querySelector('.view-frame canvas').getBoundingClientRect();
      for (const inst of app.frame.instances) {
        if (app.project.objects[inst.objectId].type !== 'active') continue;
        app.select({ kind: 'instances', instances: [inst.id], layer: inst.layer || 0 });
        const se = fe.handles().find((h) => h.index === 4);
        if (se && se.x > c.left + 10 && se.x < c.right - 70 && se.y > c.top + 10 && se.y < c.bottom - 60) return { id: inst.id, se, z: fe.zoom() };
      }
      app.select(null);
      return null;
    });
    if (st) {
      await sleep(100);
      await t.drag({ x: st.se.x + 4, y: st.se.y + 4 }, { x: st.se.x + 44, y: st.se.y + 34 }, 10);
      const sc = await page.evaluate((id) => { const i = window.Eventide.app.frame.instances.find((x) => x.id === id); return { sx: i.scaleX, sy: i.scaleY }; }, st.id);
      check(`[${P}] one finger stretches an Active from its corner handle`, sc.sx > 1.05 && sc.sy > 1.05, `scale ${sc.sx} x ${sc.sy}`);
      await page.evaluate(() => window.Eventide.app.undo());
    } else check(`[${P}] one finger stretches an Active from its corner handle`, false, 'no Active with its corner on screen');
    const ab = await page.evaluate(() => rectOf('.fe-aspect'));
    check(`[${P}] the keep-proportions button is on screen and big enough to tap`, inView(ab) && ab.w >= 39.5 && ab.h >= 39.5, ab ? `${Math.round(ab.w)}x${Math.round(ab.h)}` : 'missing');

    // event grid: tap cells
    await page.evaluate(() => window.Eventide.app.setView('events'));
    await page.waitForSelector('.view-events [data-ready="1"], .view-events[data-ready="1"]', { timeout: 5000 }).catch(() => {});
    await sleep(200);
    const filled = await page.evaluate(() => {
      const td = [...document.querySelectorAll('td.evg-cell.filled')].find((c) => { const r = c.getBoundingClientRect(); return r.right < innerWidth && r.bottom < innerHeight - 20 && r.top > 0; });
      if (!td) {
        const any = document.querySelector('td.evg-cell.filled');
        if (any) any.scrollIntoView({ block: 'center', inline: 'center' });
        return any ? rectOf(any) : null;
      }
      return rectOf(td);
    });
    if (filled) {
      await t.tap(filled.cx, filled.cy);
      await sleep(150);
      const cm = await page.evaluate(() => ({ n: document.querySelectorAll('.menu').length, text: document.querySelector('.menu') ? document.querySelector('.menu').innerText.split('\n').slice(0, 3).join(' / ') : '' }));
      check(`[${P}] tapping an event cell opens its actions`, cm.n === 1, cm.text);
      await page.keyboard.press('Escape');
      await sleep(80);
    } else check(`[${P}] tapping an event cell opens its actions`, false, 'no filled cell');
    const empty = await page.evaluate(() => {
      const td = [...document.querySelectorAll('td.evg-cell:not(.filled):not(.na)')].find((c) => { const r = c.getBoundingClientRect(); return r.right < innerWidth && r.bottom < innerHeight - 20 && r.top > 0; });
      return td ? rectOf(td) : null;
    });
    if (empty) {
      await t.tap(empty.cx, empty.cy);
      await page.waitForSelector('.dlg', { timeout: 3000 }).catch(() => {});
      const d = await page.evaluate(() => ({ n: document.querySelectorAll('.dlg').length, title: document.querySelector('.dlg .dlg-title') && document.querySelector('.dlg .dlg-title').textContent, x: rectOf('.dlg .dlg-x'), dlg: rectOf('.dlg') }));
      check(`[${P}] tapping an empty event cell opens the action picker`, d.n === 1, d.title || '');
      check(`[${P}] the picker fits the screen with its close button on screen`, inView(d.dlg) && inView(d.x), `${Math.round(d.dlg.w)}x${Math.round(d.dlg.h)}`);
      await t.tap(d.x.cx, d.x.cy);
      await sleep(150);
      check(`[${P}] the picker closes from its close button`, (await page.evaluate(() => document.querySelectorAll('.dlg').length)) === 0);
    } else check(`[${P}] tapping an empty event cell opens the action picker`, false, 'no empty cell on screen');
    const cline = await page.evaluate(() => {
      const c = [...document.querySelectorAll('.evg-cline')].find((e) => { const r = e.getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight - 20 && r.left >= 0; });
      return c ? rectOf(c) : null;
    });
    if (cline) {
      await t.tap(cline.x + 30, cline.cy);
      await sleep(60);
      await t.tap(cline.x + 30, cline.cy);
      await page.waitForSelector('.dlg', { timeout: 3000 }).catch(() => {});
      await sleep(150);
      const n = await page.evaluate(() => document.querySelectorAll('.dlg').length);
      check(`[${P}] double tap edits a condition (one dialog)`, n === 1, `${n} dialogs`);
      await page.keyboard.press('Escape');
      await sleep(150);
      const still = await page.evaluate(() => [...document.querySelectorAll('.dlg .dlg-title')].map((e) => e.textContent));
      if (still.length) console.log(`     (still open after Escape: ${still.join(', ')})`);
    }
    check(`[${P}] events view does not scroll the page sideways`, (await page.evaluate(overflowProbe)).scrolled === 0);
    const et = await page.evaluate(smallTargets, '.view-events .view-toolbar, .evg-newbtn, .evg-addcond');
    check(`[${P}] events toolbar and add buttons are big enough to tap`, et.small.length === 0, `${et.total} targets${et.small.length ? `; small: ${et.small.slice(0, 6).join(', ')}` : ''}`);

    // pixel editor: draw with a finger
    await page.evaluate(() => {
      window.__smokePixel = window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Finger drawing' });
    });
    await page.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    await sleep(200);
    const pxe = await page.evaluate(() => {
      const c = [...document.querySelectorAll('.pxe-dlg canvas')].sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
      return { canvas: rectOf(c), dlg: rectOf('.pxe-dlg'), x: rectOf('.pxe-dlg .dlg-x'), save: rectOf('.pxe-dlg .dlg-foot .btn.primary') };
    });
    check(`[${P}] pixel editor fills the screen with Save and Close on screen`, pxe.dlg.w >= env.w - 1 && inView(pxe.x) && inView(pxe.save), `${Math.round(pxe.dlg.w)}x${Math.round(pxe.dlg.h)}`);
    await page.evaluate(() => {
      window.__tapLog = [];
      for (const k of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'contextmenu', 'touchstart', 'touchend']) document.addEventListener(k, (e) => window.__tapLog.push(`${k}:${e.target.className}:${Math.round(performance.now())}:${e.isTrusted}`), true);
    });
    await t.drag({ x: pxe.canvas.cx - 30, y: pxe.canvas.cy }, { x: pxe.canvas.cx + 30, y: pxe.canvas.cy + 10 }, 10);
    // A real finger takes a moment to reach Save. Tapping ~70 ms after the stroke sometimes made emulated Chrome
    // drop the click (seen before the 1.2 changes too), so give it a human-sized pause.
    await sleep(400);
    await t.tap(pxe.save.cx, pxe.save.cy);
    await page.waitForFunction(() => !document.querySelector('.pxe-dlg'), null, { timeout: 4000 }).catch(() => {});
    const leftOpen = await page.evaluate(() => [...document.querySelectorAll('.dlg .dlg-title')].map((e) => e.textContent));
    if (leftOpen.length) {
      const why = await page.evaluate((p) => {
        const top = document.elementFromPoint(p.cx, p.cy);
        const save = document.querySelector('.pxe-dlg .dlg-foot .btn.primary');
        return { top: top && `${top.tagName}.${top.className}`, was: [Math.round(p.x), Math.round(p.y)], now: save && rectOf(save), dis: save && save.disabled, log: window.__tapLog };
      }, pxe.save);
      console.log('     save tap missed:', t.lastTapMs, 'ms', JSON.stringify(why));
    }
    check(`[${P}] Save closes the pixel editor`, leftOpen.length === 0, leftOpen.join(', '));
    const painted = await page.evaluate(async () => {
      const id = await Promise.race([window.__smokePixel, new Promise((r) => setTimeout(() => r(null), 2000))]);
      const meta = id && window.Eventide.app.project.assets.images[id];
      if (!meta) return { id, n: -1 };
      const img = new Image();
      img.src = meta.data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return { id, n };
    });
    check(`[${P}] a finger stroke paints pixels in the pixel editor`, painted.n > 3, `${painted.n} painted pixels`);

    // 1.3 event templates by finger: press and hold a group, Save as template..., the dialog fits and its buttons are tappable
    await page.evaluate(() => window.Eventide.app.setView('events'));
    await sleep(250);
    const gcell = await page.evaluate(() => {
      const g = document.querySelector('.evg-groupcell .evg-gname');
      if (!g) return null;
      g.scrollIntoView({ block: 'center', inline: 'start' });
      return rectOf(g);
    });
    if (gcell) {
      await sleep(150);
      const g2 = await page.evaluate(() => rectOf('.evg-groupcell .evg-gname'));
      await t.hold(g2.x + Math.min(20, g2.w / 2), g2.cy, 750);
      await page.waitForSelector('.menu', { timeout: 2000 }).catch(() => {});
      const gm = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.menu .menu-item')];
        const save = items.find((e) => /^Save as template/.test(e.innerText.trim()));
        return { labels: items.map((e) => e.innerText.trim()).filter((x) => /template/i.test(x)), save: save ? rectOf(save) : null };
      });
      check(`[${P}] press and hold a group: Save as template and Insert template below`, !!gm.save && gm.labels.some((x) => /Insert template below/.test(x)), gm.labels.join(' | '));
      if (gm.save) {
        await t.tap(gm.save.cx, gm.save.cy);
        await page.waitForSelector('.tpl-save-dlg [data-id="name"]', { timeout: 3000 }).catch(() => {});
        await sleep(150);
        const sd13 = await page.evaluate(() => ({ dlg: rectOf('.tpl-save-dlg'), x: rectOf('.tpl-save-dlg .dlg-x'), small: smallTargets('.tpl-save-dlg .dlg-foot').small, roles: document.querySelectorAll('.tpl-save-dlg input[data-role]').length }));
        check(`[${P}] the Save as template dialog fits the screen, buttons big enough to tap`, inView(sd13.dlg) && inView(sd13.x) && sd13.small.length === 0, `${sd13.dlg ? `${Math.round(sd13.dlg.w)}x${Math.round(sd13.dlg.h)}` : 'missing'}, ${sd13.roles} roles${sd13.small.length ? `; small: ${sd13.small.join(', ')}` : ''}`);
        await page.fill('.tpl-save-dlg [data-id="name"]', 'Finger template');
        await t.tapSel('.tpl-save-dlg .dlg-foot [data-id="save"]');
        await page.waitForFunction(() => !document.querySelector('.tpl-save-dlg'), null, { timeout: 3000 }).catch(() => {});
        const savedT = await page.evaluate(() => ({ ok: !!window.__eventideTemplates.library().findByName('Finger template'), W: innerWidth, docW: document.documentElement.scrollWidth, status: document.querySelector('.status-text').textContent }));
        check(`[${P}] tapping Save template puts it in the library`, savedT.ok, savedT.status);
        check(`[${P}] a long status message does not widen the page`, savedT.W === 390 && savedT.docW <= 391, `window ${savedT.W}px, page ${savedT.docW}px`);
      }
    } else check(`[${P}] press and hold a group: Save as template and Insert template below`, false, 'no group in the sample');

    // 1.4 object groups and the gamepad tester by finger: the windows fit and every control is big enough to tap
    await page.evaluate(async () => {
      const { app } = window.Eventide;
      const first = Object.values(app.project.objects).find((o) => o.type === 'active');
      await app.call('newObjectGroup', { name: 'Finger group', addObjectId: first && first.id });
      app.call('manageObjectGroups');
    });
    await page.waitForSelector('.og-dlg .og-row', { timeout: 3000 }).catch(() => {});
    await sleep(150);
    const ogm = await page.evaluate(() => ({ dlg: rectOf('.og-dlg'), x: rectOf('.og-dlg .dlg-x'), small: smallTargets('.og-dlg').small, rows: document.querySelectorAll('.og-dlg .og-row').length, W: innerWidth, docW: document.documentElement.scrollWidth }));
    check(`[${P}] the Object groups window fits the screen, every control big enough to tap`, ogm.rows >= 1 && inView(ogm.dlg) && inView(ogm.x) && ogm.small.length === 0 && ogm.docW <= ogm.W + 1, `${ogm.rows} rows${ogm.dlg ? `, ${Math.round(ogm.dlg.w)}x${Math.round(ogm.dlg.h)}` : ', missing'}${ogm.small.length ? `; small: ${ogm.small.slice(0, 5).join(', ')}` : ''}`);
    const objBtn = await page.evaluate(() => { const b = [...document.querySelectorAll('.og-dlg .og-row .btn')].find((e) => /Objects/.test(e.textContent)); return b ? rectOf(b) : null; });
    if (objBtn) {
      await t.tap(objBtn.cx, objBtn.cy);
      await sleep(150);
    }
    const members = await page.evaluate(() => [...document.querySelectorAll('.og-dlg .og-member')].map((e) => rectOf(e)));
    check(`[${P}] tapping Objects lists the objects as finger-sized rows`, members.length > 0 && members.every((r) => r.h >= 39.5), `${members.length} rows${members.length ? `, ${Math.round(members[0].h)}px tall` : ''}`);
    await t.tapSel('.og-dlg .dlg-foot .btn.primary');
    await page.waitForFunction(() => !document.querySelector('.og-dlg'), null, { timeout: 3000 }).catch(() => {});
    await page.evaluate(() => window.Eventide.app.call('openGamepadTester'));
    await page.waitForSelector('.gp-dlg .gp-hint', { timeout: 3000 }).catch(() => {});
    await sleep(150);
    const gpt = await page.evaluate(() => ({ dlg: rectOf('.gp-dlg'), x: rectOf('.gp-dlg .dlg-x'), small: smallTargets('.gp-dlg').small, hint: (document.querySelector('.gp-dlg .gp-hint') || {}).textContent || '' }));
    check(`[${P}] the gamepad tester fits the screen and asks for a button press`, inView(gpt.dlg) && inView(gpt.x) && gpt.small.length === 0 && /Press any button/.test(gpt.hint), `${gpt.dlg ? `${Math.round(gpt.dlg.w)}x${Math.round(gpt.dlg.h)}` : 'missing'}${gpt.small.length ? `; small: ${gpt.small.join(', ')}` : ''}`);
    await t.tapSel('.gp-dlg .dlg-foot .btn.primary');
    await page.waitForFunction(() => !document.querySelector('.gp-dlg'), null, { timeout: 3000 }).catch(() => {});

    // pixel editor 1.2 controls: oval tool, palette picker, canvas size anchors, all tappable
    await page.evaluate(() => { window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Finger oval' }); });
    await page.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    await sleep(200);
    const pt12 = await page.evaluate(smallTargets, '.pxe-dlg .pxe-tools');
    const palSel = await page.evaluate(() => rectOf('.pxe-dlg .pxe-pal-select'));
    const palOk = !!palSel && palSel.visible && palSel.h >= 39.5;
    check(`[${P}] pixel editor tools and the palette picker are big enough to tap`, pt12.total > 8 && pt12.small.length === 0 && palOk, `${pt12.total} tools, palette picker ${palSel ? Math.round(palSel.h) : 'missing'}px tall${pt12.small.length ? `; small: ${pt12.small.slice(0, 6).join(', ')}` : ''}`);
    const ovalBtn = await page.evaluate(() => { const b = document.querySelector('.pxe-dlg [data-tool="ellipse"]'); if (b) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return b ? rectOf(b) : null; });
    if (ovalBtn) {
      await t.tap(ovalBtn.cx, ovalBtn.cy);
      await sleep(100);
    }
    const ovalOn = await page.evaluate(() => { const b = document.querySelector('.pxe-dlg [data-tool="ellipse"]'); return !!b && (b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true'); });
    check(`[${P}] tapping the circle/oval tool picks it`, ovalOn, ovalBtn ? '' : 'no oval button');
    const sizeBtn = await page.evaluate(() => { const b = document.querySelector('.pxe-dlg .pxe-canvas-size'); if (b) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return b ? rectOf(b) : null; });
    if (sizeBtn) {
      await t.tap(sizeBtn.cx, sizeBtn.cy);
      await page.waitForSelector('.pxe-size-dlg .pxe-anchor-cell', { timeout: 3000 }).catch(() => {});
      await sleep(150);
      const an = await page.evaluate(() => ({ cells: [...document.querySelectorAll('.pxe-size-dlg .pxe-anchor-cell')].map((c) => rectOf(c)), dlg: rectOf('.pxe-size-dlg') }));
      const okCells = an.cells.length === 9 && an.cells.every((r) => inView(r) && r.w >= 39.5 && r.h >= 39.5);
      check(`[${P}] canvas size anchors are on screen and big enough to tap`, okCells, an.cells.length ? `${an.cells.length} cells, ${Math.round(an.cells[0].w)}x${Math.round(an.cells[0].h)}` : 'dialog did not open');
      if (an.cells.length === 9) {
        await t.tap(an.cells[0].cx, an.cells[0].cy);
        await sleep(80);
        const picked = await page.evaluate(() => (document.querySelector('.pxe-size-dlg .pxe-anchor-cell.on') || {}).dataset?.anchor);
        check(`[${P}] tapping an anchor picks it`, picked === 'tl', `picked ${picked}`);
      }
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.pxe-size-dlg'), null, { timeout: 2000 }).catch(() => {});
    } else check(`[${P}] canvas size anchors are on screen and big enough to tap`, false, 'no canvas size button');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.pxe-dlg'), null, { timeout: 2000 }).catch(() => {});
    if (await page.evaluate(() => !!document.querySelector('.pxe-dlg'))) {
      const x = await page.evaluate(() => rectOf('.pxe-dlg .dlg-x'));
      await t.tap(x.cx, x.cy);
      await sleep(200);
      const disc = await page.evaluate(() => [...document.querySelectorAll('.dlg .btn')].map((b) => rectOf(b) && { t: b.textContent, r: rectOf(b) }).find((b) => /discard|don.t save|close/i.test(b.t)));
      if (disc) await t.tap(disc.r.cx, disc.r.cy);
      await sleep(200);
    }

    // 1.3 pixel editor selection by finger: Box select, move, and the strip buttons (no Enter, Esc or Delete keys)
    await page.evaluate(() => { window.__smokeSelTouch = window.Eventide.app.call('newImage', { w: 16, h: 16, name: 'Finger select' }); });
    await page.waitForSelector('.pxe-dlg canvas', { timeout: 5000 });
    await sleep(250);
    const pxAt = (px, py) => page.evaluate(([x, y]) => {
      const c = document.querySelector('.pxe-dlg .pxe-canvas');
      const r = c.getBoundingClientRect();
      const z = Math.max(1, Math.min(48, Math.floor(Math.min((c.width - 32) / 16, (c.height - 32) / 16)) || 1));
      const ox = Math.round((c.width - 16 * z) / 2);
      const oy = Math.round((c.height - 16 * z) / 2);
      const k = r.width / c.width;
      return { x: r.x + (ox + (x + 0.5) * z) * k, y: r.y + (oy + (y + 0.5) * z) * k };
    }, [px, py]);
    // is the picture showing a black pixel at (px, py)? (reads the editor's own canvas, the middle of that pixel)
    const shown = (px, py) => page.evaluate(([x, y]) => {
      const c = document.querySelector('.pxe-dlg .pxe-canvas');
      const z = Math.max(1, Math.min(48, Math.floor(Math.min((c.width - 32) / 16, (c.height - 32) / 16)) || 1));
      const ox = Math.round((c.width - 16 * z) / 2);
      const oy = Math.round((c.height - 16 * z) / 2);
      const d = c.getContext('2d').getImageData(Math.floor(ox + (x + 0.5) * z), Math.floor(oy + (y + 0.5) * z), 1, 1).data;
      return d[0] < 16 && d[1] < 16 && d[2] < 16;
    }, [px, py]);
    const fingerDrag = async (a, b) => {
      const p0 = await pxAt(...a);
      const p1 = await pxAt(...b);
      await t.drag(p0, p1, 10);
      await sleep(60);
    };
    const selState13 = () => page.evaluate(() => { const b = document.querySelector('.pxe-selbar'); return b.hidden ? 'hidden' : b.dataset.state; });
    const tapTool = async (id) => {
      const b = await page.evaluate((tid) => { const el = document.querySelector(`.pxe-dlg [data-tool="${tid}"]`); if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return el ? rectOf(el) : null; }, id);
      if (b) await t.tap(b.cx, b.cy);
      await sleep(250); // the strip above the picture may come or go; the picture fits itself again
      return !!b;
    };
    const tapSelBtn = async (action) => {
      await t.tapSel(`.pxe-selbar .pxe-sel-btn[data-action="${action}"]`);
      await sleep(80);
    };
    await tapTool('pencil');
    await fingerDrag([2, 4], [9, 4]);
    const stroke = await shown(5, 4);
    const boxTool = await tapTool('select');
    const strip = await page.evaluate(() => ({ bar: rectOf('.pxe-selbar'), small: smallTargets('.pxe-selbar').small, n: [...document.querySelectorAll('.pxe-selbar .pxe-sel-btn')].filter((b) => !b.hidden).length, cv: rectOf('.pxe-dlg .pxe-canvas') }));
    check(`[${P}] Box select shows the selection buttons above the picture, big enough to tap`, stroke && boxTool && inView(strip.bar) && strip.n >= 2 && strip.small.length === 0 && strip.bar.bottom <= strip.cv.y + 1, `${strip.n} buttons${strip.small.length ? `; small: ${strip.small.join(', ')}` : ''}; stroke ${stroke}, tool ${boxTool}, bar ${strip.bar ? `${Math.round(strip.bar.y)}..${Math.round(strip.bar.bottom)} shown ${strip.bar.visible}` : 'none'}, picture top ${strip.cv ? Math.round(strip.cv.y) : '?'}`);
    await fingerDrag([1, 3], [10, 5]);
    const fsel = await selState13();
    await fingerDrag([5, 4], [5, 10]);
    const fmove = { state: await selState13(), dest: await shown(5, 10), hole: await shown(5, 4) };
    check(`[${P}] a finger box selects; dragging inside moves the pixels`, fsel === 'selected' && fmove.state === 'floating' && fmove.dest && !fmove.hole, JSON.stringify({ fsel, ...fmove }));
    await tapSelBtn('cancel');
    const fback = { state: await selState13(), home: await shown(5, 4), dest: await shown(5, 10) };
    check(`[${P}] Put back cancels the move`, fback.state === 'selected' && fback.home && !fback.dest, JSON.stringify(fback));
    await fingerDrag([5, 4], [5, 10]);
    await tapSelBtn('drop');
    const fdrop = { state: await selState13(), dest: await shown(5, 10), hole: await shown(5, 4) };
    await tapSelBtn('copy');
    await tapSelBtn('delete');
    const fdel = await shown(5, 10);
    await tapSelBtn('paste');
    const fpaste = { state: await selState13(), dest: await shown(5, 10) };
    await tapSelBtn('drop');
    check(`[${P}] Drop, Copy, Delete and Paste buttons work by finger`, fdrop.state === 'selected' && fdrop.dest && !fdrop.hole && !fdel && fpaste.state === 'floating' && fpaste.dest, JSON.stringify({ fdrop, fdel, fpaste }));
    await sleep(400);
    await t.tapSel('.pxe-dlg .dlg-foot .btn.primary');
    await page.waitForFunction(() => !document.querySelector('.pxe-dlg'), null, { timeout: 4000 }).catch(() => {});
    const fpic = await page.evaluate(async () => {
      const id = await Promise.race([window.__smokeSelTouch, new Promise((r) => setTimeout(() => r(null), 2000))]);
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
      const row = (y) => { let r = ''; for (let x = 0; x < c.width; x++) r += d[(y * c.width + x) * 4 + 3] ? '#' : '.'; return r; };
      return { r4: row(4), r10: row(10) };
    });
    check(`[${P}] Save keeps the moved pixels`, !!fpic && fpic.r4 === '................' && /^\.\.#{8}\.{6}$/.test(fpic.r10), JSON.stringify(fpic));
    if (await page.evaluate(() => !!document.querySelector('.pxe-dlg'))) {
      await page.keyboard.press('Escape');
      await sleep(200);
    }

    // preview: full screen with on-screen controls
    await page.evaluate(() => window.Eventide.app.setView('frame'));
    await t.tapSel('.compactbar [data-cmd="runApp"]');
    await page.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    await sleep(300);
    const pv = await page.evaluate(() => ({
      dlg: rectOf('.preview-dlg'),
      canvas: rectOf('.preview-dlg canvas'),
      pad: rectOf('.preview-dlg .etc-pad'),
      etc: rectOf('.preview-dlg .etc'),
      codes: [...document.querySelectorAll('.preview-dlg .etc-btn')].map((b) => `${b.dataset.code}=${b.textContent}`),
      x: rectOf('.preview-dlg .dlg-x'),
      frame: window.__eventidePlayer.rt.frameIndex,
    }));
    const pov = await page.evaluate(overflowProbe);
    check(`[${P}] preview fills the screen without widening the page`, pov.W === env.w && pov.docW <= pov.W && pv.dlg.w >= env.w - 1 && pv.dlg.h >= env.h - 1, `${Math.round(pv.dlg.w)}x${Math.round(pv.dlg.h)}, page ${pov.W}/${pov.docW}`);
    check(`[${P}] touch controls are present (pad and buttons)`, inView(pv.pad) && ['Space', 'Enter', 'Escape'].every((c) => pv.codes.some((x) => x.startsWith(`${c}=`))), pv.codes.join(', '));
    check(`[${P}] game sits above the controls, fully on screen`, inView(pv.canvas) && pv.canvas.bottom <= pv.etc.y + 1 && pv.canvas.w > 300, `game ${Math.round(pv.canvas.w)}x${Math.round(pv.canvas.h)}, controls from y=${Math.round(pv.etc.y)}`);
    check(`[${P}] preview close button is on screen`, inView(pv.x));
    const tp = await page.evaluate(smallTargets, '.preview-tools, .preview-dlg .dlg-head, .preview-dlg .etc');
    check(`[${P}] preview targets are at least 40px`, tp.small.length === 0, `${tp.total} targets${tp.small.length ? `; small: ${tp.small.join(', ')}` : ''}`);
    const jump = await page.evaluate(() => rectOf('.preview-dlg .etc-btn[data-code="Space"]'));
    await t.tap(jump.cx, jump.cy);
    await page.waitForFunction(() => window.__eventidePlayer.rt.frameIndex === 1, null, { timeout: 3000 }).catch(() => {});
    const f1 = await page.evaluate(() => window.__eventidePlayer.rt.frameIndex);
    check(`[${P}] Jump button starts the game from the title`, pv.frame === 0 && f1 === 1, `${pv.frame} -> ${f1}`);
    await sleep(400);
    const hero = () => page.evaluate(() => {
      const h = window.__eventidePlayer.rt.instances.find((i) => i.def.name === 'Hero');
      return h ? { x: h.x, y: h.y } : null;
    });
    const h0 = await hero();
    await t.hold(pv.pad.x + pv.pad.w * 0.88, pv.pad.cy, 700);
    const h1 = await hero();
    check(`[${P}] holding the pad's right side walks the hero right`, h0 && h1 && h1.x > h0.x + 10, `${h0 && h0.x.toFixed(1)} -> ${h1 && h1.x.toFixed(1)}`);
    const keysAfter = await page.evaluate(() => {
      const inp = window.__eventidePlayer.rt.input;
      return inp && inp.down ? [...inp.down] : [];
    });
    check(`[${P}] lifting the finger releases the key`, keysAfter.length === 0, keysAfter.join(','));
    const hy = (await hero()).y;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: jump.cx, y: jump.cy, id: 0 }] });
    let minY = hy;
    for (let i = 0; i < 10; i++) {
      await sleep(40);
      const p = await hero();
      if (p) minY = Math.min(minY, p.y);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    check(`[${P}] Jump button makes the hero jump`, minY < hy - 8, `${hy.toFixed(1)} -> min ${minY.toFixed(1)}`);
    const runLogs = await page.evaluate(() => window.__eventidePlayer.logs.filter((l) => (l.level || l[0]) === 'error'));
    check(`[${P}] no runtime errors in the preview`, runLogs.length === 0, JSON.stringify(runLogs).slice(0, 200));
    await t.tap(pv.x.cx, pv.x.cy);
    await sleep(200);
    check(`[${P}] preview closes and the controls go with it`, (await page.evaluate(() => document.querySelectorAll('.preview-dlg, .etc').length)) === 0);

    // help and settings fit too
    for (const [cmdLabel, sel] of [['help', '.help-dlg'], ['settings', '.settings-dlg']]) {
      const opened = await page.evaluate((c) => {
        const { app } = window.Eventide;
        const id = [...app.commands.keys()].find((k) => k.toLowerCase() === c || k.toLowerCase().includes(c));
        if (!id) return null;
        app.run(id);
        return id;
      }, cmdLabel);
      if (!opened) continue;
      await page.waitForSelector(sel, { timeout: 3000 }).catch(() => {});
      const r = await page.evaluate((s) => ({ dlg: rectOf(s), x: rectOf(`${s} .dlg-x`), ov: overflowProbe() }), sel);
      check(`[${P}] ${cmdLabel} window fits the screen`, r.dlg && inView(r.dlg) && inView(r.x) && r.ov.scrolled === 0, r.dlg ? `${Math.round(r.dlg.w)}x${Math.round(r.dlg.h)}` : 'did not open');
      await page.keyboard.press('Escape');
      await sleep(100);
    }

    // exported game on a phone
    const html = await page.evaluate(async () => (await window.Eventide.app.call('buildExport', 'html')).text);
    writeFileSync(join(exportDir, 'single.html'), html);
    const gp = await ctx.newPage();
    watch(gp, `${P} exported game`);
    const gcdp = await ctx.newCDPSession(gp);
    const gt = touchKit(gp, gcdp);
    await gp.goto(`${base}/export/single.html`);
    await gp.waitForFunction(() => window.__eventidePlayer && window.__eventidePlayer.running, null, { timeout: 10000 });
    await sleep(200);
    const eg = await gp.evaluate(() => ({ etc: rectOf('.etc'), canvas: rectOf('canvas'), btn: rectOf('.etc-btn[data-code="Space"]'), ov: overflowProbe() }));
    check(`[${P}] exported game shows the touch controls below the game`, inView(eg.etc) && inView(eg.canvas) && eg.canvas.bottom <= eg.etc.y + 1 && eg.ov.scrolled === 0, `game ${Math.round(eg.canvas.w)}x${Math.round(eg.canvas.h)}`);
    await gt.tap(eg.btn.cx, eg.btn.cy);
    await gp.waitForFunction(() => window.__eventidePlayer.rt.frameIndex === 1, null, { timeout: 3000 }).catch(() => {});
    check(`[${P}] exported game starts from its Jump button`, (await gp.evaluate(() => window.__eventidePlayer.rt.frameIndex)) === 1);
    await gp.close();
    await ctx.close();

    // ================================================================ other phones: layout, panels, preview
    for (const name of ['iPhone 13 landscape', 'Pixel 7']) {
      const c2 = await newContext(phone(name));
      const p2 = await c2.newPage();
      watch(p2, name);
      const t2 = touchKit(p2, await c2.newCDPSession(p2));
      await p2.goto(`${appUrl}${appUrl.includes('?') ? '&' : '?'}sample`);
      await p2.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
      const startBtn = await p2.$('.start-dlg [data-start="sample"]');
      if (startBtn) await t2.tapSel('.start-dlg [data-start="sample"]');
      await p2.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop' && !document.querySelector('.start-dlg'), null, { timeout: 10000 });
      await sleep(200);
      const v = await p2.evaluate(() => ({ w: innerWidth, h: innerHeight, touch: document.documentElement.classList.contains('touch') }));
      const o2 = await p2.evaluate(overflowProbe);
      check(`[${name}] loads with no horizontal page scroll`, v.touch && o2.docW <= o2.W && o2.scrolled === 0 && o2.count === 0, `${v.w}x${v.h}${o2.count ? `; ${o2.offenders.join(', ')}` : ''}`);
      const tb = await p2.evaluate(smallTargets, '.topbar, .tabs, .view-toolbar');
      check(`[${name}] bar targets are at least 40px`, tb.small.length === 0, `${tb.total} targets${tb.small.length ? `; small: ${tb.small.slice(0, 5).join(', ')}` : ''}`);
      const main = await p2.evaluate(() => rectOf('.center'));
      check(`[${name}] editing area keeps a usable height`, main.h >= Math.min(220, v.h * 0.55), `${Math.round(main.h)}px of ${v.h}`);
      for (const side of ['left', 'right']) {
        await t2.tapSel(`.compactbar [data-drawer-toggle="${side}"]`);
        await sleep(300);
        const d = await p2.evaluate((s) => ({ state: document.querySelector('.shell').dataset.drawer, dock: rectOf(`.dock-${s}`) }), side);
        await p2.keyboard.press('Escape');
        await sleep(300);
        const closed = await p2.evaluate(() => !document.querySelector('.shell').dataset.drawer);
        check(`[${name}] ${side} panel opens on screen and closes`, d.state === side && inView(d.dock) && closed);
      }
      await t2.tapSel('.compactbar [data-cmd="runApp"]');
      await p2.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
      await sleep(300);
      const q = await p2.evaluate(() => ({ dlg: rectOf('.preview-dlg'), canvas: rectOf('.preview-dlg canvas'), pad: rectOf('.preview-dlg .etc-pad'), btn: rectOf('.preview-dlg .etc-btn[data-code="Space"]'), x: rectOf('.preview-dlg .dlg-x') }));
      check(`[${name}] preview fills the screen with the game, pad and buttons on screen`, q.dlg.w >= v.w - 1 && q.dlg.h >= v.h - 1 && inView(q.canvas) && inView(q.pad) && inView(q.btn) && inView(q.x), `game ${Math.round(q.canvas.w)}x${Math.round(q.canvas.h)}`);
      await t2.tap(q.btn.cx, q.btn.cy);
      await p2.waitForFunction(() => window.__eventidePlayer.rt.frameIndex === 1, null, { timeout: 3000 }).catch(() => {});
      check(`[${name}] Jump button starts the game`, (await p2.evaluate(() => window.__eventidePlayer.rt.frameIndex)) === 1);
      await c2.close();
    }

    // ================================================================ Brick Breaker sample plays by touch
    {
      const c3 = await newContext(phone('Pixel 7'));
      const p3 = await c3.newPage();
      watch(p3, 'Brick Breaker');
      const t3 = touchKit(p3, await c3.newCDPSession(p3));
      await p3.goto(`${appUrl}${appUrl.includes('?') ? '&' : '?'}sample=breakout`);
      await p3.waitForFunction(() => window.__eventideReady === true && window.Eventide.app.project && window.Eventide.app.project.name === 'Brick Breaker', null, { timeout: 15000 });
      await sleep(200);
      await t3.tapSel('.compactbar [data-cmd="runApp"]');
      await p3.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
      await sleep(300);
      const bb = await p3.evaluate(() => ({ pad: rectOf('.preview-dlg .etc-pad'), btn: rectOf('.preview-dlg .etc-btn[data-code="Space"]') }));
      check('[Brick Breaker] phone preview shows the pad and a Space button', inView(bb.pad) && inView(bb.btn));
      await t3.tap(bb.btn.cx, bb.btn.cy);
      await p3.waitForFunction(() => window.__eventidePlayer.rt.frameIndex === 1, null, { timeout: 3000 }).catch(() => {});
      await sleep(200);
      const wall = await p3.evaluate(() => {
        const rt = window.__eventidePlayer.rt;
        return { frame: rt.frame.name, bricks: rt.instancesOf(rt.defByRef('Brick').id).length };
      });
      check('[Brick Breaker] tapping Space starts play with the full wall', wall.frame === 'Play' && wall.bricks === 50, JSON.stringify(wall));
      await t3.tap(bb.btn.cx, bb.btn.cy);
      await sleep(400);
      const launched = await p3.evaluate(() => {
        const rt = window.__eventidePlayer.rt;
        return rt.instancesOf(rt.defByRef('Ball').id)[0].values.A;
      });
      check('[Brick Breaker] a second tap launches the ball', launched === 1, `A=${launched}`);
      await c3.close();
    }

    // ================================================================ 1.6 agent box on a phone (server mocked)
    {
      const ac = await newContext(phone('iPhone 13'));
      const ap = await ac.newPage();
      watch(ap, 'iPhone 13 agent box');
      const at = touchKit(ap, await ac.newCDPSession(ap));
      await ap.addInitScript(() => localStorage.setItem('eventide.agentKey', 'phone-key'));
      let posts = 0;
      await ap.route('**/eventide/api/agent/status', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        ok: true, enabled: true, model: 'claude-opus-5-5', dailyCap: 50, usedToday: 1, remaining: 49,
        models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }],
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultModel: 'claude-opus-5-5', defaultEffort: 'high',
      }) }));
      await ap.route('**/eventide/api/agent', (route) => {
        posts++;
        const answer = { rows: [{ type: 'event', conditions: [{ object: 'Hero', code: 'overlaps', params: { other: 'Spark' } }], actions: [{ object: 'Spark', code: 'destroy' }, { code: 'add_global', params: { g: 'Score', v: '1' } }] }] };
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, text: JSON.stringify(answer), usage: { input_tokens: 30, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0, output_tokens: 90 }, remaining: 49 }) });
      });
      await ap.goto(`${appUrl}${appUrl.includes('?') ? '&' : '?'}sample`);
      await ap.waitForFunction(() => window.__eventideReady === true && window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 15000 });
      await ap.evaluate(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('eventlist'); });
      await ap.waitForSelector('[data-action="agent-toggle"]', { timeout: 5000 });
      await ap.evaluate(() => document.querySelector('[data-action="agent-toggle"]').scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      const hiddenAtStart = await ap.evaluate(() => document.querySelector('.agent-box').hidden);
      await at.tapSel('[data-action="agent-toggle"]');
      await ap.waitForSelector('.agent-box:not([hidden])', { timeout: 3000 });
      await ap.waitForSelector('.agent-pick:not([hidden])', { timeout: 3000 });
      await sleep(150);
      const ab = await ap.evaluate(() => ({ box: rectOf('.agent-box'), input: rectOf('.agent-input'), go: rectOf('[data-action="agent-go"]'), model: rectOf('[data-action="agent-model"]'), effort: rectOf('[data-action="agent-effort"]'), font: getComputedStyle(document.querySelector('.agent-input')).fontSize, ov: overflowProbe() }));
      check('[iPhone 13] the agent box starts hidden and opens across the phone width', hiddenAtStart && inView(ab.box) && ab.box.w <= ab.box.W + 1 && inView(ab.input) && inView(ab.go) && ab.ov.scrolled === 0, `box ${Math.round(ab.box.w)} of ${ab.box.W}; ${ab.ov.count ? ab.ov.offenders.join(', ') : 'no overflow'}`);
      check('[iPhone 13] the Model and Effort pickers fit the screen', inView(ab.model) && inView(ab.effort), `model ${ab.model ? Math.round(ab.model.w) : '?'}px, effort ${ab.effort ? Math.round(ab.effort.w) : '?'}px`);
      check('[iPhone 13] the request box does not zoom the page when tapped (16px text)', ab.font === '16px', ab.font);
      const at2 = await ap.evaluate(smallTargets, '.agent-box');
      check('[iPhone 13] agent box buttons are at least 40px', at2.small.length === 0, `${at2.total} targets${at2.small.length ? `; small: ${at2.small.slice(0, 5).join(', ')}` : ''}`);
      await ap.fill('.agent-input', 'When the hero touches a spark, destroy it and add 1 to score');
      const before = await ap.evaluate(() => window.Eventide.app.history.length);
      await at.tapSel('[data-action="agent-go"]');
      await ap.waitForSelector('[data-action="agent-accept"]', { timeout: 5000 });
      await ap.evaluate(() => document.querySelector('[data-action="agent-accept"]').scrollIntoView({ block: 'nearest' }));
      const pr = await ap.evaluate(() => ({ rows: rectOf('.agent-rows'), accept: rectOf('[data-action="agent-accept"]'), ov: overflowProbe() }));
      check('[iPhone 13] the preview fits the screen', posts === 1 && inView(pr.rows, 2) && inView(pr.accept) && pr.ov.scrolled === 0, `rows ${pr.rows ? Math.round(pr.rows.w) : '?'} wide`);
      await at.tapSel('[data-action="agent-accept"]');
      await ap.waitForSelector('[data-action="agent-undo"]', { timeout: 3000 });
      const done = await ap.evaluate(() => { const { app } = window.Eventide; const evs = app.frame.events; return { hist: app.history.length, last: evs[evs.length - 1].conditions[0].code }; });
      check('[iPhone 13] Accept adds the rows as one undo step', done.hist === before + 1 && done.last === 'overlaps', JSON.stringify(done));
      await ac.close();
    }

    // ================================================================ 1.7 on a phone: answers, Explain, Tune, Save, the server, cell drag (server mocked)
    {
      const vc = await newContext(phone('iPhone 13'));
      const vp = await vc.newPage();
      watch(vp, 'iPhone 13 v1.7');
      const cdp7 = await vc.newCDPSession(vp);
      const vt = touchKit(vp, cdp7);
      await vp.addInitScript(() => {
        localStorage.setItem('eventide.agentKey', 'phone-key');
        localStorage.removeItem('eventide.agentChoice');
        // Phones have no File System Access API: Save downloads there.
        delete window.showSaveFilePicker;
        delete window.showOpenFilePicker;
      });
      const posts7 = [];
      const json = (route, data) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      await vp.route('**/eventide/api/agent/status', (route) => json(route, {
        ok: true, enabled: true, model: 'claude-opus-5-5', effort: 'high', dailyCap: 50, usedToday: 1, remaining: 49,
        models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }],
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultModel: 'claude-opus-5-5', defaultEffort: 'high', fastModel: 'claude-sonnet-5-5', fastEffort: 'medium',
      }));
      await vp.route('**/eventide/api/agent', (route) => {
        const body = JSON.parse(route.request().postData() || '{}');
        posts7.push(body);
        const long = 'Each setting changes the feel a little. '.repeat(8).trim();
        const answer = body.mode === 'question'
          ? `Raise Jump strength in Properties > Movement.\n\n${long}\n\n- For a floatier jump, lower Gravity.\n- For a snappier one, raise it.`
          : `Jump strength sets how high it jumps.\n\n${long}\n\n1. For a higher jump, raise it to 65.`;
        json(route, { ok: true, text: JSON.stringify({ answer }), usage: { input_tokens: 30, output_tokens: 90 }, model: 'claude-sonnet-5-5', modelLabel: 'Sonnet 5.5', effort: 'medium', seconds: 0.7, remaining: 49 - posts7.length });
      });
      await vp.route('**/eventide/api/projects**', (route) => json(route, { ok: true, projects: [{ id: 'pphone1', name: 'A rather long project name for a phone screen', created: 1, updated: Date.now() - 3600e3, size: 123456, versions: 2 }], used: 123456, quota: 50 * 1048576, maxProjects: 50, maxProjectBytes: 8 * 1048576, maxShares: 20, maxShareBytes: 15 * 1048576 }));
      await vp.route('**/eventide/api/shares**', (route) => json(route, { ok: true, shares: [], used: 123456, quota: 50 * 1048576, maxProjects: 50, maxProjectBytes: 8 * 1048576, maxShares: 20, maxShareBytes: 15 * 1048576 }));
      await vp.goto(`${appUrl}${appUrl.includes('?') ? '&' : '?'}sample`);
      await vp.waitForFunction(() => window.__eventideReady === true && window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 15000 });

      // a question's answer
      await vp.evaluate(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('eventlist'); });
      await vp.waitForSelector('[data-action="agent-toggle"]', { timeout: 5000 });
      await vp.evaluate(() => document.querySelector('[data-action="agent-toggle"]').scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      await vt.tapSel('[data-action="agent-toggle"]');
      await vp.waitForSelector('.agent-box:not([hidden]) .agent-input', { timeout: 3000 });
      await vp.fill('.agent-input', 'how do I make the hero jump higher?');
      await vt.tapSel('[data-action="agent-go"]');
      await vp.waitForSelector('.agent-answer-box .agent-answer', { timeout: 5000 });
      await vp.evaluate(() => document.querySelector('.agent-answer-box').scrollIntoView({ block: 'nearest' }));
      const qa = await vp.evaluate(() => ({ box: rectOf('.agent-answer-box'), ov: overflowProbe(), mode: null }));
      check('[iPhone 13] a question\'s answer fits the phone width', posts7[0] && posts7[0].mode === 'question' && qa.box && qa.box.x >= -1 && qa.box.right <= qa.box.W + 1 && qa.ov.scrolled === 0, `box ${qa.box ? Math.round(qa.box.w) : '?'} of ${qa.box ? qa.box.W : '?'}; ${qa.ov.count ? qa.ov.offenders.join(', ') : 'no overflow'}`);
      await vt.tapSel('[data-action="agent-toggle"]');

      // Explain on a phone
      await vp.evaluate(() => window.Eventide.app.call('explainMovement', 'obj_00r'));
      await vp.waitForSelector('.explain-dlg .explain-out .agent-answer', { timeout: 5000 });
      await sleep(150);
      const ex = await vp.evaluate(() => ({ dlg: rectOf('.explain-dlg'), x: rectOf('.explain-dlg .dlg-x'), input: rectOf('.explain-dlg .explain-input'), font: getComputedStyle(document.querySelector('.explain-dlg .explain-input')).fontSize, ov: overflowProbe() }));
      const exT = await vp.evaluate(smallTargets, '.explain-dlg');
      check('[iPhone 13] the Explain window fits the screen, with its close button on screen', inView(ex.dlg) && inView(ex.x) && ex.ov.scrolled === 0 && posts7[1] && posts7[1].mode === 'explain', `${Math.round(ex.dlg.w)}x${Math.round(ex.dlg.h)}`);
      check('[iPhone 13] Explain buttons are at least 40px and its question box does not zoom the page', exT.small.length === 0 && ex.font === '16px', `${exT.total} targets${exT.small.length ? `; small: ${exT.small.slice(0, 4).join(', ')}` : ''}; font ${ex.font}`);
      await vt.tap(ex.x.cx, ex.x.cy);
      await sleep(150);

      // projects on the server and Share: the dialogs fit
      for (const [cmd, sel, name] of [['serverProjects', '[data-cloud="projects"] .cloud-row', 'Projects on the server'], ['share', '[data-cloud="publish"]', 'Share']]) {
        await vp.evaluate((c) => window.Eventide.app.run(c), cmd);
        await vp.waitForSelector(`.cloud-dlg ${sel}`, { timeout: 5000 });
        await sleep(150);
        const cd = await vp.evaluate(() => ({ dlg: rectOf('.cloud-dlg'), x: rectOf('.cloud-dlg .dlg-x'), ov: overflowProbe() }));
        const cT = await vp.evaluate(smallTargets, '.cloud-dlg');
        check(`[iPhone 13] the ${name} window fits the screen with 40px buttons`, inView(cd.dlg) && inView(cd.x) && cd.ov.scrolled === 0 && cT.small.length === 0, `${Math.round(cd.dlg.w)}x${Math.round(cd.dlg.h)}${cT.small.length ? `; small: ${cT.small.slice(0, 4).join(', ')}` : ''}${cd.ov.count ? `; ${cd.ov.offenders.join(', ')}` : ''}`);
        await vt.tap(cd.x.cx, cd.x.cy);
        await sleep(150);
      }

      // Save without the File System Access API downloads
      const [pdl] = await Promise.all([vp.waitForEvent('download', { timeout: 5000 }), vp.evaluate(() => window.Eventide.app.run('save'))]);
      check('[iPhone 13] Save downloads the project file where the browser can\'t write files', /\.eventide\.json$/.test(pdl.suggestedFilename()), pdl.suggestedFilename());

      // Tune in the full-screen preview
      await vp.evaluate(() => window.Eventide.app.setView('frame'));
      await vt.tapSel('.compactbar [data-cmd="runApp"]');
      await vp.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
      await sleep(300);
      await vt.tapSel('.preview-dlg [data-act="tune"]');
      await vp.waitForSelector('.preview-tune:not(.hidden) [data-tune="keep"]', { timeout: 3000 });
      await sleep(200);
      const tn = await vp.evaluate(() => ({ panel: rectOf('.preview-tune'), canvas: rectOf('.preview-dlg canvas'), keep: rectOf('[data-tune="keep"]'), ov: overflowProbe(), id: document.querySelector('[data-tune="object"]').value }));
      const tT = await vp.evaluate(smallTargets, '.preview-tune');
      check('[iPhone 13] the Tune panel fits beside the game: both on screen, nothing wider than the phone', tn.panel && tn.panel.x >= -1 && tn.panel.right <= tn.panel.W + 1 && tn.canvas && tn.canvas.visible && tn.canvas.h > 80 && tn.ov.scrolled === 0, `panel ${tn.panel ? `${Math.round(tn.panel.w)}x${Math.round(tn.panel.h)}` : '?'}, game ${tn.canvas ? `${Math.round(tn.canvas.w)}x${Math.round(tn.canvas.h)}` : '?'}`);
      check('[iPhone 13] Tune buttons and number boxes are at least 40px', tT.small.length === 0, `${tT.total} targets${tT.small.length ? `; small: ${tT.small.slice(0, 5).join(', ')}` : ''}`);
      await vp.selectOption('[data-tune="object"]', 'obj_00r');
      await vp.evaluate(() => document.querySelector('.tune-presets [data-preset="floaty"]').scrollIntoView({ block: 'nearest' }));
      await vt.tapSel('.tune-presets [data-preset="floaty"]');
      const tl = await vp.evaluate(() => ({ live: window.__eventidePlayer.rt.project.objects.obj_00r.movement.gravity, proj: window.Eventide.app.project.objects.obj_00r.movement.gravity }));
      await vp.evaluate(() => document.querySelector('[data-tune="keep"]').scrollIntoView({ block: 'nearest' }));
      await vt.tapSel('[data-tune="keep"]');
      const tk = await vp.evaluate(() => ({ proj: window.Eventide.app.project.objects.obj_00r.movement.gravity, label: window.Eventide.app.history[window.Eventide.app.history.length - 1].label }));
      check('[iPhone 13] tapping a Feel preset tunes the running game, and Keep writes it into the project', tl.live === 10 && tl.proj !== 10 && tk.proj === 10 && tk.label === 'Tune movement: Hero', JSON.stringify({ tl, tk }));
      await vp.evaluate(() => window.Eventide.app.call('closePreview'));
      await sleep(150);

      // drag and drop between grid cells with a finger
      await vp.evaluate(() => { const { app } = window.Eventide; app.setFrame(1); app.setView('events'); });
      await vp.waitForSelector('tr[data-id="ev_049"] td.evg-cell[data-col="obj_00r"]', { timeout: 5000 });
      await sleep(200);
      const cellAt = (ev, col) => vp.evaluate(([e, c]) => rectOf(document.querySelector(`tr[data-id="${e}"] td.evg-cell[data-col="${c}"]`)), [ev, col]);
      await vp.evaluate(() => {
        const td = document.querySelector('tr[data-id="ev_049"] td.evg-cell[data-col="obj_00r"]');
        td.scrollIntoView({ block: 'center', inline: 'end' });
        const host = td.closest('.evg-scroll');
        const sticky = td.closest('tr').querySelector('.evg-sticky, td:first-child').getBoundingClientRect();
        const want = (sticky.right + host.getBoundingClientRect().right) / 2;
        const r = td.getBoundingClientRect();
        host.scrollLeft += r.x + r.width / 2 - want;
      });
      await sleep(150);
      const heroActs = (ev) => vp.evaluate((e) => {
        const find = (evs) => { for (const x of evs) { if (x.id === e) return x; if (x.events) { const y = find(x.events); if (y) return y; } } return null; };
        return find(window.Eventide.app.frame.events).actions.filter((a) => a.objectId === 'obj_00r').map((a) => a.code).join();
      }, ev);
      const hist = () => vp.evaluate(() => window.Eventide.app.history.length);
      const src = await cellAt('ev_049', 'obj_00r');
      const g0 = await hist();
      // a quick swipe scrolls, it does not drag
      await vt.drag({ x: src.cx, y: src.cy }, { x: src.cx, y: src.cy - 80 }, 6);
      await sleep(200);
      check('[iPhone 13] a quick swipe over a cell still scrolls and copies nothing', (await hist()) === g0 && (await heroActs('ev_04f')) === '', String(await hist()));
      await vp.evaluate(() => {
        const td = document.querySelector('tr[data-id="ev_049"] td.evg-cell[data-col="obj_00r"]');
        td.scrollIntoView({ block: 'center', inline: 'end' });
        const host = td.closest('.evg-scroll');
        const sticky = td.closest('tr').querySelector('.evg-sticky, td:first-child').getBoundingClientRect();
        const want = (sticky.right + host.getBoundingClientRect().right) / 2;
        const r = td.getBoundingClientRect();
        host.scrollLeft += r.x + r.width / 2 - want;
      });
      await sleep(200);
      const s2 = await cellAt('ev_049', 'obj_00r');
      const d2 = await cellAt('ev_04f', 'obj_00r');
      const hitOk = await vp.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); const td = el && el.closest('td.evg-cell'); return !!td && td.dataset.col === 'obj_00r'; }, [s2.cx, s2.cy]);
      await cdp7.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: s2.cx, y: s2.cy, id: 0 }] });
      await sleep(330);
      let midState = null;
      for (let i = 1; i <= 10; i++) {
        await cdp7.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: s2.cx + ((d2.cx - s2.cx) * i) / 10, y: s2.cy + ((d2.cy - s2.cy) * i) / 10, id: 0 }] });
        await sleep(20);
      }
      midState = await vp.evaluate(() => { const t = document.querySelector('td.evg-cell.drop-ok'); return { ghost: !!document.querySelector('.evg-cell-ghost'), menus: document.querySelectorAll('.menu').length, target: t ? `${t.closest('tr').dataset.id}/${t.dataset.col}` : '' }; });
      await cdp7.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(200);
      check('[iPhone 13] press, hold briefly and drag copies a cell onto another (one undo step)', hitOk && midState.ghost && midState.menus === 0 && midState.target === 'ev_04f/obj_00r' && (await heroActs('ev_04f')) === 'jump,add_value' && (await heroActs('ev_049')) === 'jump,add_value' && (await hist()) === g0 + 1, JSON.stringify({ hitOk, ...midState }));
      await vp.evaluate(() => window.Eventide.app.undo());
      await sleep(150);
      await vp.evaluate(() => {
        const td = document.querySelector('tr[data-id="ev_049"] td.evg-cell[data-col="obj_00r"]');
        td.scrollIntoView({ block: 'center', inline: 'end' });
        const host = td.closest('.evg-scroll');
        const sticky = td.closest('tr').querySelector('.evg-sticky, td:first-child').getBoundingClientRect();
        const want = (sticky.right + host.getBoundingClientRect().right) / 2;
        const r = td.getBoundingClientRect();
        host.scrollLeft += r.x + r.width / 2 - want;
      });
      await sleep(600);
      const s3 = await cellAt('ev_049', 'obj_00r');
      await vt.hold(s3.cx, s3.cy, 750);
      await sleep(150);
      const held = await vp.evaluate(() => ({ menus: document.querySelectorAll('.menu').length, ghost: !!document.querySelector('.evg-cell-ghost') }));
      check('[iPhone 13] a hold without moving still opens the cell\'s menu', held.menus === 1 && !held.ghost && (await hist()) === g0, JSON.stringify(held));
      await vp.keyboard.press('Escape');
      await vc.close();
    }

    // ================================================================ desktop: nothing of the phone UI shows
    const dctx = await newContext({ viewport: { width: 1400, height: 900 } });
    const dp = await dctx.newPage();
    watch(dp, 'desktop');
    await dp.goto(appUrl);
    await dp.waitForFunction(() => window.__eventideReady === true, null, { timeout: 15000 });
    await dp.click('.start-dlg [data-start="sample"]');
    await dp.waitForFunction(() => window.Eventide.app.project && window.Eventide.app.project.name === 'Lantern Hop', null, { timeout: 10000 });
    const dk = await dp.evaluate(() => ({ touch: document.documentElement.classList.contains('touch'), compact: rectOf('.compactbar').visible, menubar: rectOf('.menubar').visible, left: rectOf('.dock-left').visible, right: rectOf('.dock-right').visible, scrim: rectOf('.drawer-scrim').visible }));
    check('[desktop] menu bar and both side panels as before, no phone bar', !dk.touch && !dk.compact && dk.menubar && dk.left && dk.right && !dk.scrim, JSON.stringify(dk));
    await dp.keyboard.press('F8');
    await dp.waitForSelector('.preview-dlg[data-running="1"]', { timeout: 10000 });
    const dpv = await dp.evaluate(() => ({ etc: document.querySelectorAll('.etc').length, full: document.querySelector('.preview-dlg').classList.contains('dlg-full') }));
    check('[desktop] preview has no on-screen controls and stays a window', dpv.etc === 0 && !dpv.full, JSON.stringify(dpv));
    await dctx.close();

    const errs = consoleErrors.filter(Boolean);
    check('no console errors or failed requests', errs.length === 0, errs.slice(0, 5).join(' | '));
  } finally {
    await browser.close();
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(finish() ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
