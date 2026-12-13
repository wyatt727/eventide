// Web Audio playback: built-in synth sounds (no files needed) and uploaded samples.

export class AudioEngine {
  constructor(project) {
    this.project = project;
    this.ctx = null;
    this.buffers = new Map();
    this.playing = new Set();
    this.muted = false;
    this.master = null;
  }

  ensure() {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 1;
  }

  async play(id, { volume = 1, loop = false } = {}) {
    const snd = this.project.assets.sounds[id];
    if (!snd) return;
    const ac = this.ensure();
    if (!ac) return;
    if (snd.kind === 'sample' && snd.data) {
      const buf = await this.decode(snd);
      if (!buf) return;
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.loop = loop;
      const g = ac.createGain();
      g.gain.value = volume;
      src.connect(g).connect(this.master);
      this.track(src);
      src.start();
    } else {
      this.playSynth(snd.synth || {}, volume);
    }
  }

  playSynth(s, volume = 1) {
    const ac = this.ensure();
    if (!ac) return;
    const t0 = ac.currentTime;
    const dur = Math.max(0.02, Number(s.duration) || 0.15);
    const g = ac.createGain();
    const v = Math.max(0.0001, (Number(s.volume) || 0.4) * volume);
    g.gain.setValueAtTime(v, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    g.connect(this.master);
    let src;
    if (s.noise) {
      const len = Math.ceil(ac.sampleRate * dur);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      src = ac.createBufferSource();
      src.buffer = buf;
      const f = ac.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = Math.max(100, Number(s.freq) || 2000);
      src.connect(f).connect(g);
    } else {
      src = ac.createOscillator();
      src.type = ['sine', 'square', 'sawtooth', 'triangle'].includes(s.wave) ? s.wave : 'square';
      src.frequency.setValueAtTime(Math.max(1, Number(s.freq) || 440), t0);
      if (s.freqEnd) src.frequency.exponentialRampToValueAtTime(Math.max(1, Number(s.freqEnd)), t0 + dur);
      src.connect(g);
    }
    this.track(src);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  track(src) {
    this.playing.add(src);
    src.onended = () => this.playing.delete(src);
  }

  async decode(snd) {
    if (this.buffers.has(snd.id)) return this.buffers.get(snd.id);
    try {
      const res = await fetch(snd.data);
      const arr = await res.arrayBuffer();
      const buf = await this.ctx.decodeAudioData(arr);
      this.buffers.set(snd.id, buf);
      return buf;
    } catch {
      this.buffers.set(snd.id, null);
      return null;
    }
  }

  stopAll() {
    for (const s of this.playing) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.playing.clear();
  }

  close() {
    this.stopAll();
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}
