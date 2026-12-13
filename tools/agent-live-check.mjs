// Two real requests through a live agent box server, checked the way the editor checks them, with the token
// use of each call. Spends 2 of the day's requests (more if a reply needs its retry).
//   node tools/agent-live-check.mjs <key file> [site URL]
// The key is read from the file and never printed. The site URL defaults to the live Eventide.
import { readFileSync } from 'node:fs';
import { registry, newProject, newFrame, newObjectDef, newObjectGroup, newImageAsset, newSoundAsset, newGroup } from '../src/runtime/index.js';
import { EXAMPLE_SLICE } from '../src/editor/agent/reference.js';
import { projectSlice, parseAgentText, convertAgentRows, toAgentRows } from '../src/editor/agent/core.js';

const [keyFile, site = 'https://wobbz.myddns.me/eventide/'] = process.argv.slice(2);
if (!keyFile) {
  console.error('usage: node tools/agent-live-check.mjs <key file> [site URL]');
  process.exit(2);
}
const key = readFileSync(keyFile, 'utf8').trim();
const api = new URL('api/agent', site.endsWith('/') ? site : `${site}/`).href;

/** The reference's example project as a real project (Player, Coin, Enemy, Bat, Bullet, Score display...). */
function exampleProject() {
  const s = EXAMPLE_SLICE;
  const p = newProject('Live check');
  p.frames = s.frames.map((name) => newFrame(name));
  const level = p.frames.find((f) => f.name === s.editing.name) || p.frames[1];
  p.objectGroups = s.objectGroups.map((g) => newObjectGroup(g.name));
  for (const o of s.objects) {
    const d = newObjectDef(o.type, o.name);
    if (o.movement) d.movement = { type: o.movement };
    if (o.values) d.valueNames = { ...o.values };
    if (o.texts) d.stringNames = { ...o.texts };
    if (o.animations) {
      const img = newImageAsset(`${o.name} 1`, 8, 8, 'data:image/png;base64,AAAA');
      p.assets.images[img.id] = img;
      d.props.animations = o.animations.map((name) => ({ name, speed: 10, loop: true, directions: { 0: [{ img: img.id, hx: 4, hy: 4 }] } }));
    }
    if (o.groups) d.groups = o.groups.map((n) => p.objectGroups.find((g) => g.name === n).id);
    p.objects[d.id] = d;
    if (o.inFrame) level.instances.push({ id: `ins_${d.id}`, objectId: d.id, x: 10, y: 10, layer: 0 });
  }
  p.globals.values = s.globals.values.map((name) => ({ name, value: 0 }));
  p.globals.strings = s.globals.texts.map((name) => ({ name, value: '' }));
  for (const name of s.sounds) {
    const snd = newSoundAsset(name);
    p.assets.sounds[snd.id] = snd;
  }
  for (const r of s.rows) if (r.type === 'group') level.events.push(newGroup(r.name));
  return { p, level, byName: (n) => Object.values(p.objects).find((d) => d.name === n) };
}

const { p, level, byName } = exampleProject();
const cases = [
  { name: 'Coin, frame events', request: 'When the player touches a coin, destroy the coin and add 1 to score', ownerId: null, sheet: level.events },
  { name: 'Self + For each, Enemy\'s own events', request: "When this enemy's Hits reach 3, destroy it, add 10 to score, and for each bat set its X to a random number between 0 and 600", ownerId: byName('Enemy').id, sheet: [] },
];

let failed = 0;
for (const c of cases) {
  const slice = projectSlice(p, { frame: level, ownerId: c.ownerId, registry });
  let retry = null;
  let result = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = Date.now();
    const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Eventide-Key': key }, body: JSON.stringify({ request: c.request, project: slice, retry }) });
    const body = await res.json().catch(() => ({}));
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (!res.ok) {
      console.log(`${c.name}: HTTP ${res.status} after ${secs} s: ${body.error || ''}`);
      result = null;
      break;
    }
    const u = body.usage || {};
    console.log(`${c.name}${attempt ? ' (retry)' : ''}: ${secs} s, input ${u.input_tokens}, cache write ${u.cache_creation_input_tokens}, cache read ${u.cache_read_input_tokens}, output ${u.output_tokens}, cost $${body.cost_usd}, ${body.remaining} left today`);
    const parsed = parseAgentText(body.text || '');
    result = parsed.error ? { ok: false, errors: [parsed.error] } : convertAgentRows(parsed.answer, p, { ownerId: c.ownerId, sheetEvents: c.sheet });
    if (result.ok) break;
    retry = { previous: String(body.text || '').slice(0, 12000), errors: result.errors.slice(0, 20) };
  }
  if (result && result.ok) console.log(`  rows check out:\n${toAgentRows(result.items, p).map((r) => `    ${JSON.stringify(r)}`).join('\n')}`);
  else {
    failed++;
    if (result) console.log(`  rows refused: ${result.errors.join('; ')}`);
  }
}
process.exit(failed ? 1 : 0);
