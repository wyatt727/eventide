// Shared helpers for the project generators (Brick Breaker sample, starter template): pictures from character
// grids, objects, synth sounds, frames, placed instances and compact event builders. Ids are serial so the
// output is the same on every build.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { gridToDataUrl } from './png.mjs';
import { newObjectDef, normalizeProject } from '../src/runtime/index.js';

export function makeKit(p, PAL) {
  let serial = 0;
  const id = (prefix) => `${prefix}_${(++serial).toString(36).padStart(3, '0')}`;
  const kit = {
    id,
    image(name, rows, w, h) {
      const img = gridToDataUrl(rows, PAL, w, h);
      const asset = { id: id('img'), name, w: img.w, h: img.h, data: img.data };
      p.assets.images[asset.id] = asset;
      return asset.id;
    },
    object(type, name, props = {}, extra = {}) {
      const d = newObjectDef(type, name);
      d.id = id('obj');
      Object.assign(d.props, props);
      Object.assign(d, extra);
      p.objects[d.id] = d;
      return d;
    },
    sound(name, synth) {
      const s = { id: id('snd'), name, kind: 'synth', synth: { noise: false, volume: 0.3, ...synth }, data: null };
      p.assets.sounds[s.id] = s;
      return s.id;
    },
    anim: (name, list, speed = 8, loop = true) => ({ name, speed, loop, directions: { 0: list } }),
    text: (name, t, size, color, align = 'center', extra = {}) => kit.object('text', name, { text: t, size, color, align, font: 'monospace', bold: true, shadow: true, ...extra }),
    C: (objectId, code, params = {}, negate = false) => ({ id: id('c'), objectId, code, params, negate }),
    A: (objectId, code, params = {}) => ({ id: id('a'), objectId, code, params }),
    E: (conditions, actions) => ({ type: 'event', id: id('ev'), enabled: true, conditions, actions }),
    G: (name, events) => ({ type: 'group', id: id('grp'), name, active: true, collapsed: false, events }),
    N: (t, color = '#e8d56a') => ({ type: 'comment', id: id('cm'), text: t, color }),
    snd: (sound) => kit.A('sound', 'play_sound', { sound, volume: '100', loop: false }),
    frame(name, w, h, background, layers) {
      const f = {
        id: id('frm'), name, width: w, height: h, background,
        layers: layers.map(([n, sx, sy]) => ({ id: id('lay'), name: n, visible: true, locked: false, scrollX: sx, scrollY: sy })),
        instances: [],
        events: [],
      };
      p.frames.push(f);
      return f;
    },
    put(f, def, x, y, layer = 0, size = {}) {
      const inst = { id: id('ins'), objectId: def.id, x, y, layer, ...size };
      f.instances.push(inst);
      return inst;
    },
    write(out) {
      normalizeProject(p);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(p)}\n`);
      const kb = (Buffer.byteLength(JSON.stringify(p)) / 1024).toFixed(1);
      console.log(`Wrote ${out} (${kb} KB, ${p.frames.length} frames, ${Object.keys(p.objects).length} objects, ${Object.keys(p.assets.images).length} images)`);
    },
  };
  return kit;
}
