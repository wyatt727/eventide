// The player: runs a project in a canvas with keyboard/mouse input, sound and a fixed-step loop.
// Used by the editor's preview window and by exported games.
import { Runtime } from './runtime.js';
import { renderRuntime, loadImages } from './render.js';
import { AudioEngine } from './audio.js';
import { loadExtensions } from './extensions.js';
import { normalizeProject } from './project.js';
import { projectUsesGamepad } from './gamepad.js';

const PAD_HINT_SECONDS = 8;

const BLOCK_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'PageUp', 'PageDown', 'Home', 'End']);
const BUTTONS = ['left', 'middle', 'right'];

export class Player {
  /**
   * @param {HTMLElement} container element the canvas goes into (it is sized to fit)
   * @param {object} project Eventide project (not modified)
   * @param {object} opts { startFrame, onLog(level,msg), onEnd(), onFrameChange(frame,index), seed, captureKeys }
   */
  constructor(container, project, opts = {}) {
    this.container = container;
    this.project = normalizeProject(JSON.parse(JSON.stringify(project)));
    this.opts = opts;
    this.running = false;
    this.destroyed = false;
    this.fps = 0;
    this.listeners = [];
    this.logs = [];
  }

  log(level, msg) {
    this.logs.push({ level, msg, t: Date.now() });
    if (this.logs.length > 500) this.logs.shift();
    if (this.opts.onLog) this.opts.onLog(level, msg);
    else if (level === 'error') console.warn('[Eventide]', msg);
  }

  async init() {
    loadExtensions(this.project, (l, m) => this.log(l, m));
    const { images, masks } = await loadImages(this.project);
    if (this.destroyed) return this;
    const { width, height } = this.project.settings;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.className = 'eventide-canvas';
    canvas.tabIndex = 0;
    canvas.style.imageRendering = this.project.settings.pixelArt ? 'pixelated' : 'auto';
    canvas.style.outline = 'none';
    canvas.style.display = 'block';
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.container.appendChild(canvas);
    this.audio = new AudioEngine(this.project);
    this.rt = new Runtime(this.project, {
      images,
      masks,
      seed: this.opts.seed,
      hooks: {
        log: (l, m) => this.log(l, m),
        sound: (id, o) => this.audio.play(id, o),
        stopSounds: () => this.audio.stopAll(),
        end: () => this.handleEnd(),
        frameChanged: (f, i) => this.opts.onFrameChange && this.opts.onFrameChange(f, i),
      },
    });
    this.bindInput();
    // Browsers only report a pad after one of its buttons is pressed, so games that read gamepads say so at first.
    this.padHint = projectUsesGamepad(this.project) ? performance.now() : 0;
    this.fit();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.fit());
      this.ro.observe(this.container);
    }
    this.rt.start(this.opts.startFrame || 0);
    this.start();
    return this;
  }

  fit() {
    if (!this.canvas) return;
    const W = this.project.settings.width;
    const H = this.project.settings.height;
    const cw = this.container.clientWidth || W;
    const ch = this.container.clientHeight || H;
    let s = Math.min(cw / W, ch / H);
    if (this.project.settings.pixelArt && s >= 1) s = Math.floor(s);
    if (this.project.settings.fullscreenScale === 'none') s = Math.min(1, s);
    if (!(s > 0)) s = 1;
    this.canvas.style.width = `${Math.round(W * s)}px`;
    this.canvas.style.height = `${Math.round(H * s)}px`;
  }

  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.listeners.push(() => target.removeEventListener(type, fn, opts));
  }

  /** Player owns the keyboard while it is active (the editor preview turns this off when it loses focus). */
  get capturing() {
    return this.opts.captureKeys ? this.opts.captureKeys() : true;
  }

  bindInput() {
    const input = this.rt.input;
    this.on(window, 'keydown', (e) => {
      if (!this.capturing || !this.running) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      this.audio.ensure();
      input.keyDown(e.code);
      this.padHint = 0; // playing with the keyboard: no need for the controller hint
      if (BLOCK_KEYS.has(e.code)) e.preventDefault();
    });
    this.on(window, 'keyup', (e) => {
      input.keyUp(e.code);
    });
    this.on(window, 'blur', () => input.releaseAll());
    const toGame = (e) => {
      const r = this.canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) * this.project.settings.width) / (r.width || 1),
        y: ((e.clientY - r.top) * this.project.settings.height) / (r.height || 1),
      };
    };
    this.on(this.canvas, 'mousemove', (e) => {
      const p = toGame(e);
      input.mouseMove(p.x, p.y);
    });
    this.on(this.canvas, 'mouseleave', () => {
      input.mouse.inside = false;
    });
    this.on(this.canvas, 'mousedown', (e) => {
      this.canvas.focus();
      this.audio.ensure();
      const p = toGame(e);
      input.mouseMove(p.x, p.y);
      input.mouseDown(BUTTONS[e.button] || 'left');
      e.preventDefault();
    });
    this.on(window, 'mouseup', (e) => input.mouseUp(BUTTONS[e.button] || 'left'));
    this.on(this.canvas, 'dblclick', () => input.doubleClick('left'));
    this.on(this.canvas, 'contextmenu', (e) => e.preventDefault());
    this.on(this.canvas, 'touchstart', (e) => {
      const t = e.touches[0];
      if (!t) return;
      this.audio.ensure();
      const p = toGame(t);
      input.mouseMove(p.x, p.y);
      input.mouseDown('left');
      e.preventDefault();
    }, { passive: false });
    this.on(this.canvas, 'touchmove', (e) => {
      const t = e.touches[0];
      if (t) {
        const p = toGame(t);
        input.mouseMove(p.x, p.y);
      }
      e.preventDefault();
    }, { passive: false });
    this.on(this.canvas, 'touchend', () => input.mouseUp('left'));
    this.on(window, 'gamepadconnected', () => {
      this.padHint = 0;
      this.audio.ensure();
    });
  }

  start() {
    if (this.running || this.destroyed) return;
    this.running = true;
    this.last = performance.now();
    this.acc = 0;
    this.frames = 0;
    this.fpsT = this.last;
    const tick = (now) => {
      if (!this.running || this.destroyed) return;
      this.raf = requestAnimationFrame(tick);
      const dt = this.rt.dt;
      this.acc += Math.min(0.25, (now - this.last) / 1000);
      this.last = now;
      let n = 0;
      while (this.acc >= dt - 1e-6 && n < 5) {
        this.rt.step();
        this.acc -= dt;
        n++;
      }
      if (n === 5) this.acc = 0;
      this.draw();
      this.frames++;
      if (now - this.fpsT >= 500) {
        this.fps = Math.round((this.frames * 1000) / (now - this.fpsT));
        this.frames = 0;
        this.fpsT = now;
      }
    };
    this.raf = requestAnimationFrame(tick);
  }

  draw() {
    if (this.rt && this.rt.frame) renderRuntime(this.ctx, this.rt);
    if (this.padHint) this.drawPadHint();
    if (this.rt && this.rt.ended) this.drawEnded();
  }

  /** "Press any button on your controller", for the first few seconds of a game that reads gamepads. */
  drawPadHint() {
    if (this.rt.input.gamepads.count() > 0 || performance.now() - this.padHint > PAD_HINT_SECONDS * 1000) {
      this.padHint = 0;
      return;
    }
    const c = this.ctx;
    const W = this.project.settings.width;
    const H = this.project.settings.height;
    const size = Math.max(10, Math.min(18, Math.round(W / 40)));
    const text = 'Press any button on your controller';
    c.save();
    c.font = `bold ${size}px sans-serif`;
    const w = c.measureText(text).width + size * 2;
    const h = size * 2;
    const x = (W - w) / 2;
    const y = H - h - size;
    c.globalAlpha = 0.85;
    c.fillStyle = '#000';
    if (typeof c.roundRect === 'function') {
      c.beginPath();
      c.roundRect(x, y, w, h, h / 2);
      c.fill();
    } else c.fillRect(x, y, w, h);
    c.globalAlpha = 1;
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, W / 2, y + h / 2);
    c.restore();
  }

  drawEnded() {
    const c = this.ctx;
    const W = this.project.settings.width;
    const H = this.project.settings.height;
    c.save();
    c.fillStyle = 'rgba(0,0,0,0.6)';
    c.fillRect(0, 0, W, H);
    c.fillStyle = '#fff';
    c.font = 'bold 20px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('The end', W / 2, H / 2);
    c.restore();
  }

  handleEnd() {
    this.audio.stopAll();
    if (this.opts.onEnd) this.opts.onEnd();
  }

  pause() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.rt.input.releaseAll();
  }

  resume() {
    if (this.rt.ended) return;
    this.start();
  }

  stepOnce() {
    this.rt.step();
    this.draw();
  }

  restart(frameIndex = this.opts.startFrame || 0) {
    this.audio.stopAll();
    this.rt.resetGlobals();
    this.rt.instances = null;
    this.rt.start(frameIndex);
    if (!this.running) this.start();
  }

  destroy() {
    this.destroyed = true;
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    for (const off of this.listeners) off();
    this.listeners = [];
    if (this.ro) this.ro.disconnect();
    if (this.audio) this.audio.close();
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
  }
}

export async function createPlayer(container, project, opts) {
  const p = new Player(container, project, opts);
  await p.init();
  return p;
}
