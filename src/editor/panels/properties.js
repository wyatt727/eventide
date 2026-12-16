// Properties panel: edits whatever is selected (application, frame, object definition, placed objects, layer).
// Every change is one undo step (typing in a field merges into one step).
import '../styles/panels.css';
import { app } from '../app.js';
import { h, clear, rafThrottle, isTypingTarget } from '../dom.js';
import { icon } from '../icons.js';
import { buildForm, section, setPath, getPath } from '../ui/widgets.js';
import { drawObjectIcon, makeEditorInstance, instanceBounds } from '../scene.js';
import { registry, objectEventCount } from '../../runtime/index.js';
import { LETTERS, deepClone, walkEvents } from '../../runtime/util.js';
import { renameObject, objectNameProblem, objectUsage, deleteObject } from '../ops.js';
import { setInstanceScale } from '../frame-resize.js';
import { objectGroupList, groupsOfObject, setMembership } from '../object-groups.js';
import { groupBadge } from '../events/columns.js';
import { PLATFORM_PRESETS, presetValues, matchingPreset } from '../tune-core.js';

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function countEvents(frame) {
  let n = 0;
  walkEvents(frame.events, (item) => {
    if (item.type === 'event') n++;
  });
  return n;
}

/** Movement settings with defaults filled in (one level deep for key maps like keys.left). */
function mergedMovement(def) {
  const mv = registry.movements.get((def.movement && def.movement.type) || 'static');
  const d = mv && mv.defaults ? mv.defaults() : {};
  const out = { ...d, ...(def.movement || {}) };
  for (const [k, v] of Object.entries(d)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && def.movement && def.movement[k] && typeof def.movement[k] === 'object') {
      out[k] = { ...v, ...def.movement[k] };
    }
  }
  return out;
}

function hasMovement(type) {
  return !!type && type.inEvents !== false && !type.noMovement;
}

// ---------------------------------------------------------------- small building blocks
function head({ kind, name, badge = null, def = null }) {
  let pic;
  if (def) {
    pic = h('canvas', { width: 40, height: 40, dataset: { iconFor: def.id } });
    drawObjectIcon(pic, def);
  } else pic = h('span', { class: 'props-badge' }, icon(badge || 'gear', 20));
  return h('div', { class: 'props-head' }, pic, h('div', { class: 'props-title' }, h('span', { class: 'props-kind' }, kind), h('span', { class: 'props-name', title: name }, name)));
}

/** A text field that only commits valid values (names that must be unique). */
function nameField(label, value, validate, apply) {
  const err = h('div', { class: 'props-error', role: 'alert' });
  const input = h('input', { class: 'input', type: 'text', value, spellcheck: 'false', 'aria-label': label });
  input.addEventListener('input', () => {
    err.textContent = validate(input.value) || '';
  });
  input.addEventListener('change', () => {
    const v = input.value.trim();
    const problem = validate(v);
    if (problem) {
      err.textContent = problem;
      return;
    }
    err.textContent = '';
    if (v !== value) {
      value = v;
      apply(v);
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    else if (e.key === 'Escape') {
      input.value = value;
      err.textContent = '';
      input.blur();
    }
  });
  return h('div', { class: 'props-field' }, h('label', { class: 'field-label' }, label), input, err);
}

function stat(label, value) {
  return h('div', { class: 'props-stat' }, h('span', null, label), h('b', null, String(value)));
}

function buttons(...items) {
  return h('div', { class: 'props-buttons' }, items.filter(Boolean).map(([label, ic, run, extra = {}]) => h('button', {
    class: ['btn', 'small', extra.danger && 'danger', extra.primary && 'primary'], type: 'button', onclick: run, title: extra.title,
    dataset: extra.action ? { action: extra.action } : undefined,
  }, ic ? icon(ic, 14) : null, label)));
}

// ---------------------------------------------------------------- the panel
function mount(body) {
  const root = h('div', { class: 'props' });
  body.appendChild(root);
  let own = 0;
  let pending = false;
  let lastSubject = null;

  /** Commit a change made in this panel (the panel doesn't rebuild itself for its own changes unless asked). */
  const commit = (label, fn, { merge = null, rerender = false } = {}) => {
    own++;
    try {
      app.commit(label, fn, { merge });
    } finally {
      own--;
    }
    if (rerender) render();
  };

  const typing = () => root.contains(document.activeElement) && isTypingTarget(document.activeElement);

  // ------------------------------------------------------------ application
  function renderApp() {
    const p = app.project;
    root.appendChild(head({ kind: 'Application', name: p.name, badge: 'storyboard' }));
    const nameForm = nameField('Name', p.name, (v) => (!v.trim() ? 'Please type a name.' : null), (v) => commit('Rename application', (pp) => {
      pp.name = v;
    }));
    const schema = [
      { key: 'width', label: 'Window width (pixels)', type: 'number', min: 16, max: 4096, step: 1 },
      { key: 'height', label: 'Window height (pixels)', type: 'number', min: 16, max: 4096, step: 1, hint: 'Frames that had the old size, or are smaller, grow or shrink with it.' },
      { key: 'fps', label: 'Frames per second', type: 'number', min: 10, max: 240, step: 1 },
      { key: 'background', label: 'Background for new frames', type: 'color' },
      { key: 'pixelArt', label: 'Pixel art (sharp pixels, whole-number scaling)', type: 'bool' },
      { key: 'fullscreenScale', label: 'When the player window is bigger than the game', type: 'select', options: [['fit', 'Scale the game up to fit'], ['none', 'Keep it at 100%']] },
    ];
    const form = buildForm(schema, { ...p.settings }, (key, v) => {
      const cur = app.project.settings[key];
      if (same(cur, v)) return;
      commit(`Change ${key === 'fps' ? 'frame rate' : key}`, (pp) => {
        const old = pp.settings[key];
        pp.settings[key] = v;
        if (key === 'width' || key === 'height') {
          for (const f of pp.frames) if (f[key] === old || f[key] < v) f[key] = v;
        }
      }, { merge: `app.${key}` });
    });
    root.appendChild(section('Application', h('div', null, nameForm, h('div', { style: { height: '8px' } }), form), { id: 'props.app' }));

    root.appendChild(section('Contents', h('div', null,
      stat('Frames', p.frames.length),
      stat('Objects', Object.keys(p.objects).length),
      stat('Pictures', Object.keys(p.assets.images).length),
      stat('Sounds', Object.keys(p.assets.sounds).length),
      stat('Global values', p.globals.values.length),
      stat('Object groups', objectGroupList(p).length),
      stat('Extensions', p.extensions.length),
      buttons(
        ['Global values...', 'globe', () => app.call('openGlobals')],
        ['Object groups...', 'group', () => app.call('manageObjectGroups')],
        ['Sounds...', 'sound', () => app.call('openSoundLibrary')],
        ['Extensions...', 'puzzle', () => app.call('openExtensions')],
        ['Storyboard', 'storyboard', () => app.setView('storyboard')],
      )), { id: 'props.app.contents' }));
  }

  // ------------------------------------------------------------ frame
  function renderFrame() {
    const p = app.project;
    const f = app.frame;
    const fi = app.frameIndex;
    root.appendChild(head({ kind: `Frame ${fi + 1} of ${p.frames.length}`, name: f.name, badge: 'frame' }));
    const nameF = nameField('Name', f.name, (v) => {
      if (!v.trim()) return 'Please type a name.';
      if (p.frames.some((o, i) => i !== fi && o.name.toLowerCase() === v.trim().toLowerCase())) return 'Another frame already has that name.';
      return null;
    }, (v) => commit('Rename frame', (pp) => {
      pp.frames[fi].name = v;
    }));
    const s = p.settings;
    const schema = [
      { key: 'width', label: 'Width (pixels)', type: 'number', min: s.width, max: 100000, step: 1 },
      { key: 'height', label: 'Height (pixels)', type: 'number', min: s.height, max: 100000, step: 1, hint: `At least the window size (${s.width}x${s.height}). Bigger frames scroll.` },
      { key: 'background', label: 'Background color', type: 'color' },
    ];
    const form = buildForm(schema, { width: f.width, height: f.height, background: f.background }, (key, v) => {
      const cur = app.frame[key];
      if (same(cur, v)) return;
      commit(`Change frame ${key}`, (pp) => {
        pp.frames[fi][key] = v;
      }, { merge: `frame.${f.id}.${key}` });
    });
    root.appendChild(section('Frame', h('div', null, nameF, h('div', { style: { height: '8px' } }), form), { id: 'props.frame' }));
    root.appendChild(section('Contents', h('div', null,
      stat('Placed objects', f.instances.length),
      stat('Layers', f.layers.length),
      stat('Events', countEvents(f)),
      buttons(
        ['Frame editor', 'frame', () => app.setView('frame')],
        ['Edit events', 'events', () => app.setView('events')],
        ['Run this frame', 'playFrame', () => app.run('runFrame')],
      )), { id: 'props.frame.contents' }));
  }

  // ------------------------------------------------------------ object definition sections
  function objectSections(def, { shared = false } = {}) {
    const id = def.id;
    const type = app.objectType(def);
    const live = () => app.objectDef(id);

    if (shared) {
      root.appendChild(h('div', { class: 'props-subhead' }, `Object "${def.name}" (shared by every copy)`));
    }

    // -- identity
    const nameF = nameField('Name', def.name, (v) => objectNameProblem(app.project, v, id), (v) => {
      own++;
      renameObject(id, v).finally(() => {
        own--;
        render();
      });
    });
    const visForm = buildForm([{ key: 'visible', label: 'Visible when the frame starts', type: 'bool' }], { visible: def.visible !== false }, (key, v) => {
      commit(v ? 'Show object at start' : 'Hide object at start', (pp) => {
        pp.objects[id].visible = v;
      });
    });
    root.appendChild(section('Object', h('div', null,
      nameF,
      h('div', { style: { height: '8px' } }),
      visForm,
      h('div', { class: 'hint', style: { marginTop: '8px' } }, type ? `${type.name}: ${type.description || ''}` : `Type "${def.type}" is not loaded (missing extension?).`)), { id: 'props.obj' }));

    // -- type specific settings
    if (type && type.propSchema && type.propSchema.length) {
      const dynamic = type.propSchema.some((f) => typeof f.visible === 'function');
      const form = buildForm(type.propSchema, def.props, (key, v, opts) => {
        const d = live();
        if (!d || same(getPath(d.props, key), v)) return;
        const field = type.propSchema.find((f) => f.key === key);
        commit(`Change ${field ? field.label.toLowerCase() : key}`, (pp) => {
          setPath(pp.objects[id].props, key, v);
        }, { merge: `obj.${id}.props.${key}`, rerender: dynamic && !(opts && opts.live) });
      });
      root.appendChild(section(type.sizable ? 'Look' : 'Settings', form, { id: `props.obj.settings.${def.type}` }));
    }

    // -- animations
    if (type && type.hasAnimations) {
      const anims = (def.props && def.props.animations) || [];
      let frames = 0;
      for (const a of anims) for (const list of Object.values(a.directions || {})) frames += (list || []).length;
      root.appendChild(section('Animations', h('div', null,
        h('div', { class: 'muted small' }, `${plural(anims.length, 'animation')}, ${plural(frames, 'picture')} in all.`),
        h('div', { class: 'muted small' }, anims.map((a) => a.name).join(', ') || 'None yet.'),
        buttons(['Edit animations...', 'film', () => app.call('openSpriteEditor', id)])), { id: 'props.obj.anims' }));
    }

    // -- movement
    if (hasMovement(type)) {
      const curType = (def.movement && def.movement.type) || 'static';
      const mv = registry.movements.get(curType);
      const options = [...registry.movements.values()].map((m) => [m.type, m.name]);
      if (!mv) options.push([curType, `${curType} (not loaded)`]);
      const select = h('select', { class: 'input', 'aria-label': 'Movement' }, options.map(([v, label]) => h('option', { value: v, selected: v === curType }, label)));
      select.addEventListener('change', () => {
        const m = registry.movements.get(select.value);
        commit(`Movement: ${m ? m.name : select.value}`, (pp) => {
          pp.objects[id].movement = { ...(m && m.defaults ? m.defaults() : {}), type: select.value };
        }, { rerender: true });
      });
      const content = h('div', null, h('div', { class: 'props-field' }, h('label', { class: 'field-label' }, 'Movement'), select),
        mv && mv.description ? h('div', { class: 'mv-desc' }, mv.description) : null);
      if (curType === 'platform') {
        // Feel presets (1.7): one click sets speed, acceleration, gravity, jump and fall speed together.
        const cur = matchingPreset('platform', mergedMovement(def));
        content.appendChild(h('div', { class: 'props-field mv-presets' }, h('label', { class: 'field-label' }, 'Feel'),
          h('div', { class: 'props-buttons' }, PLATFORM_PRESETS.map((pr) => h('button', {
            class: ['btn', 'small', cur === pr.id && 'on'], type: 'button', title: pr.hint, dataset: { preset: pr.id },
            onclick: () => commit(`Movement feel: ${pr.name}`, (pp) => {
              pp.objects[id].movement = { ...(pp.objects[id].movement || { type: 'platform' }), ...presetValues('platform', pr.id) };
            }, { rerender: true }),
          }, pr.name)))));
      }
      if (mv && mv.schema && mv.schema.length) {
        const merged = mergedMovement(def);
        content.appendChild(buildForm(mv.schema, merged, (key, v, opts) => {
          const d = live();
          if (!d) return;
          if (same(getPath(mergedMovement(d), key), v)) return;
          const field = mv.schema.find((f) => f.key === key);
          commit(`Change ${field ? field.label.toLowerCase() : key}`, (pp) => {
            const m = pp.objects[id].movement || (pp.objects[id].movement = { type: curType });
            const top = String(key).split('.')[0];
            if (key.includes('.') && (m[top] == null || typeof m[top] !== 'object')) m[top] = deepClone(merged[top] || {});
            setPath(m, key, v);
          }, { merge: `obj.${id}.mv.${key}`, rerender: !(opts && opts.live) && mv.schema.some((f) => typeof f.visible === 'function') });
        }));
      }
      if (mv && curType !== 'static') {
        content.appendChild(buttons(['Explain (AI)', 'help', () => app.call('explainMovement', id), {
          action: 'explain-movement', title: 'What each number does and which one to change for a different feel (AI, counts one toward the daily limit)',
        }]));
      }
      root.appendChild(section('Movement', content, { id: 'props.obj.movement' }));
    }

    // -- alterable values and texts
    if (!type || type.inEvents !== false) {
      root.appendChild(section('Object groups', groupsBox(def), { id: 'props.obj.groups' }));
      root.appendChild(section('Alterable values', valuesTable(def), { id: 'props.obj.values' }));
      root.appendChild(section('Alterable texts', stringsTable(def), { id: 'props.obj.strings', open: false }));

      // -- the object's own events (run once for each copy, "Self" = that copy)
      const nEv = objectEventCount(def);
      root.appendChild(section(nEv ? `Object events (${nEv})` : 'Object events', h('div', null,
        h('div', { class: 'hint' }, nEv
          ? `${nEv} event${nEv === 1 ? '' : 's'} of its own. They run once for each copy of "${def.name}", each copy on its own ("Self" means that copy).`
          : `Events that belong to "${def.name}" itself. They run once for each copy, each on its own ("Self" means that copy), and travel with the object when you clone it.`),
        buttons(['Edit object events', 'events', () => app.call('editObjectEvents', id), { primary: true, action: 'edit-object-events' }])), { id: 'props.obj.events' }));
    }

    // -- usage
    const u = objectUsage(id);
    const usage = h('div', null,
      stat('Placed copies', u.instances),
      stat('Conditions and actions', u.events));
    for (const pf of u.perFrame) {
      usage.appendChild(h('div', { class: 'props-stat' }, h('button', {
        class: 'props-link',
        type: 'button',
        title: 'Show them in the frame editor',
        onclick: () => {
          app.setFrame(pf.index);
          app.setView('frame');
          const ids = app.frame.instances.filter((x) => x.objectId === id).map((x) => x.id);
          app.select({ kind: 'instances', instances: ids, objectId: id });
        },
      }, pf.name), h('span', null, `x${pf.count}`)));
    }
    usage.appendChild(buttons(
      app.services.placeObject ? ['Place in this frame', 'target', () => app.call('placeObject', id)] : null,
      ['Clone object...', 'clone', () => app.call('cloneObject', id), { action: 'clone-object' }],
      ['Delete', 'trash', () => deleteObject(id), { danger: true }],
    ));
    root.appendChild(section('Usage', usage, { id: 'props.obj.usage', open: !shared }));
  }

  /** Chips for the object groups this object is in, plus a picker to join another (or a new) group. */
  function groupsBox(def) {
    const id = def.id;
    const p = app.project;
    const mine = groupsOfObject(p, def);
    const chips = h('div', { class: 'og-chips' });
    for (const g of mine) {
      chips.appendChild(h('span', { class: 'og-chip', title: `In the object group "${g.name}"` },
        groupBadge(g, 16),
        h('span', { class: 'og-chip-name' }, g.name),
        h('button', {
          class: 'og-chip-x', type: 'button', title: `Take it out of "${g.name}"`, 'aria-label': `Take ${def.name} out of the object group ${g.name}`,
          onclick: () => commit(`Take "${def.name}" out of group "${g.name}"`, (pp) => setMembership(pp, id, g.id, false), { rerender: true }),
        }, icon('x', 12))));
    }
    if (!mine.length) chips.appendChild(h('span', { class: 'muted small' }, 'Not in any group.'));
    const others = objectGroupList(p).filter((g) => !mine.includes(g));
    const add = h('select', { class: 'input og-add', 'aria-label': 'Add to an object group' },
      h('option', { value: '' }, 'Add to a group...'),
      others.map((g) => h('option', { value: g.id }, g.name)),
      h('option', { value: '#new' }, 'New object group...'));
    add.addEventListener('change', async () => {
      const v = add.value;
      add.value = '';
      if (!v) return;
      if (v === '#new') {
        own++;
        try {
          await app.call('newObjectGroup', { addObjectId: id });
        } finally {
          own--;
        }
        render();
        return;
      }
      const g = others.find((x) => x.id === v);
      if (g) commit(`Add "${def.name}" to group "${g.name}"`, (pp) => setMembership(pp, id, g.id, true), { rerender: true });
    });
    return h('div', null,
      chips,
      h('div', { class: 'props-field' }, add),
      h('div', { class: 'hint' }, 'In events, "Group: Name" acts on every object in that group at once.'),
      buttons(['Manage object groups...', 'group', () => app.call('manageObjectGroups')]));
  }

  function valuesTable(def) {
    const id = def.id;
    const used = LETTERS.filter((L) => Object.prototype.hasOwnProperty.call(def.values || {}, L) || (def.valueNames && def.valueNames[L]));
    const wrap = h('div');
    if (used.length) {
      const table = h('table', { class: 'props-values' }, h('tr', null, h('th', null, ''), h('th', null, 'Name'), h('th', null, 'Starts at'), h('th', null, '')));
      for (const L of used) {
        const err = h('div', { class: 'props-error' });
        const nameIn = h('input', { class: 'input', type: 'text', value: (def.valueNames && def.valueNames[L]) || '', placeholder: 'optional', spellcheck: 'false', 'aria-label': `Name of value ${L}` });
        const validate = (v) => {
          const n = v.trim();
          if (!n) return null;
          if (/^[A-Za-z]$/.test(n)) return 'A single letter would be confused with the letters.';
          if (n.includes('"')) return 'Names can\'t contain double quotes.';
          if (Object.entries(app.objectDef(id).valueNames || {}).some(([k, x]) => k !== L && String(x).toLowerCase() === n.toLowerCase())) return 'Another value already has that name.';
          return null;
        };
        nameIn.addEventListener('input', () => {
          err.textContent = validate(nameIn.value) || '';
        });
        nameIn.addEventListener('change', () => {
          const problem = validate(nameIn.value);
          if (problem) {
            err.textContent = problem;
            return;
          }
          const n = nameIn.value.trim();
          commit(`Name value ${L}`, (pp) => {
            const d = pp.objects[id];
            d.valueNames = d.valueNames || {};
            if (n) d.valueNames[L] = n;
            else delete d.valueNames[L];
          });
        });
        const valIn = h('input', { class: 'input num', type: 'number', step: 'any', value: Number((def.values || {})[L]) || 0, 'aria-label': `Starting value of ${L}` });
        valIn.addEventListener('change', () => {
          const v = Number(valIn.value) || 0;
          valIn.value = v;
          commit(`Set value ${L}`, (pp) => {
            const d = pp.objects[id];
            d.values = d.values || {};
            d.values[L] = v;
          }, { merge: `obj.${id}.value.${L}` });
        });
        const del = h('button', {
          class: 'icon-btn', type: 'button', title: `Remove value ${L}`, 'aria-label': `Remove value ${L}`,
          onclick: () => commit(`Remove value ${L}`, (pp) => {
            const d = pp.objects[id];
            delete d.values[L];
            if (d.valueNames) delete d.valueNames[L];
          }, { rerender: true }),
        }, icon('x', 12));
        table.appendChild(h('tr', null, h('td', { class: 'letter' }, L), h('td', null, nameIn, err), h('td', null, valIn), h('td', { class: 'act' }, del)));
      }
      wrap.appendChild(table);
    } else {
      wrap.appendChild(h('div', { class: 'muted small' }, 'Each copy of the object carries its own values A to Z (health, points, state...).'));
    }
    const next = LETTERS.find((L) => !used.includes(L));
    wrap.appendChild(buttons(next ? [`Add value ${next}`, 'plus', () => commit(`Add value ${next}`, (pp) => {
      const d = pp.objects[id];
      d.values = d.values || {};
      d.values[next] = 0;
    }, { rerender: true })] : null));
    wrap.appendChild(h('div', { class: 'hint', style: { marginTop: '6px' } }, `Read them in expressions with Value("${def.name}", "A") or by the name you give them.`));
    return wrap;
  }

  function stringsTable(def) {
    const id = def.id;
    const used = LETTERS.filter((L) => Object.prototype.hasOwnProperty.call(def.strings || {}, L));
    const wrap = h('div');
    if (used.length) {
      const table = h('table', { class: 'props-values' }, h('tr', null, h('th', null, ''), h('th', null, 'Starts as'), h('th', null, '')));
      for (const L of used) {
        const input = h('input', { class: 'input', type: 'text', value: String(def.strings[L] ?? ''), spellcheck: 'false', 'aria-label': `Starting text ${L}` });
        input.addEventListener('input', () => commit(`Set text ${L}`, (pp) => {
          pp.objects[id].strings[L] = input.value;
        }, { merge: `obj.${id}.string.${L}` }));
        const del = h('button', {
          class: 'icon-btn', type: 'button', title: `Remove text ${L}`, 'aria-label': `Remove text ${L}`,
          onclick: () => commit(`Remove text ${L}`, (pp) => {
            delete pp.objects[id].strings[L];
          }, { rerender: true }),
        }, icon('x', 12));
        table.appendChild(h('tr', null, h('td', { class: 'letter' }, L), h('td', null, input), h('td', { class: 'act' }, del)));
      }
      wrap.appendChild(table);
    } else {
      wrap.appendChild(h('div', { class: 'muted small' }, 'Texts each copy keeps (a name, a state, a message).'));
    }
    const next = LETTERS.find((L) => !used.includes(L));
    wrap.appendChild(buttons(next ? [`Add text ${next}`, 'plus', () => commit(`Add text ${next}`, (pp) => {
      const d = pp.objects[id];
      d.strings = d.strings || {};
      d.strings[next] = '';
    }, { rerender: true })] : null));
    wrap.appendChild(h('div', { class: 'hint', style: { marginTop: '6px' } }, `Read them with AltText("${def.name}", "A").`));
    return wrap;
  }

  function renderObject(def) {
    const type = app.objectType(def);
    root.appendChild(head({ kind: type ? type.name : def.type, name: def.name, def }));
    objectSections(def);
  }

  // ------------------------------------------------------------ placed objects
  function updateInstance(instId, label, mutate, merge) {
    const fi = app.frameIndex;
    commit(label, (pp) => {
      const it = pp.frames[fi].instances.find((x) => x.id === instId);
      if (it) mutate(it, pp.frames[fi]);
    }, { merge });
  }

  function renderInstance(fi) {
    const f = app.frame;
    const def = app.objectDef(fi.objectId);
    if (!def) return renderFrame();
    const type = app.objectType(def);
    root.appendChild(head({ kind: 'Placed object', name: def.name, def }));
    const ed = makeEditorInstance(def, fi);
    const stretchable = def.type === 'active';
    const asPct = (v) => Math.round((Number(v) > 0 ? Number(v) : 1) * 1000) / 10;
    const target = {
      x: fi.x, y: fi.y, w: fi.w ?? ed.w, h: fi.h ?? ed.h, layer: Math.min(fi.layer || 0, f.layers.length - 1),
      scaleXPct: asPct(fi.scaleX), scaleYPct: asPct(fi.scaleY),
    };
    const set = (key, v) => {
      const cur = app.frame.instances.find((x) => x.id === fi.id);
      if (!cur) return;
      if (key === 'scaleXPct' || key === 'scaleYPct') {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return;
        const axis = key === 'scaleXPct' ? 'scaleX' : 'scaleY';
        if (Math.abs(n - asPct(cur[axis])) < 1e-9) return;
        updateInstance(fi.id, `Resize "${def.name}"`, (it) => {
          const sx = axis === 'scaleX' ? n / 100 : Number(it.scaleX) || 1;
          const sy = axis === 'scaleY' ? n / 100 : Number(it.scaleY) || 1;
          setInstanceScale(it, sx, sy);
        }, `inst.${fi.id}.${axis}`);
        return;
      }
      if (same(cur[key], v)) return;
      updateInstance(fi.id, key === 'layer' ? 'Move to layer' : key === 'w' || key === 'h' ? `Resize "${def.name}"` : `Move "${def.name}"`, (it) => {
        it[key] = v;
      }, `inst.${fi.id}.${key}`);
    };
    const num = (key, label, extra = {}) => buildForm([{ key, label, type: 'number', step: 1, ...extra }], target, set, { compact: true });
    const content = h('div', null,
      h('div', { class: 'props-pair' }, num('x', 'X'), num('y', 'Y')),
      type && type.sizable ? h('div', { class: 'props-pair', style: { marginTop: '8px' } }, num('w', 'Width', { min: 1 }), num('h', 'Height', { min: 1 })) : null,
      stretchable ? h('div', { class: 'props-pair', style: { marginTop: '8px' } }, num('scaleXPct', 'Width %', { min: 1, step: 'any' }), num('scaleYPct', 'Height %', { min: 1, step: 'any' })) : null,
      h('div', { style: { height: '8px' } }),
      buildForm([{ key: 'layer', label: 'Layer', type: 'select', options: f.layers.map((l, i) => [i, l.name]) }], target, set, { compact: true }),
      h('div', { class: 'hint', style: { marginTop: '6px' } }, type && type.sizable ? 'X and Y are the top-left corner.' : stretchable ? 'X and Y are the hot spot (set in the animation editor). Width % and Height % stretch this copy; drag its edges in the frame to do the same.' : 'X and Y are the hot spot (set in the animation editor).'),
      buttons(
        ['Bring to front', 'up', () => updateInstance(fi.id, 'Bring to front', (it, frame) => {
          frame.instances.splice(frame.instances.indexOf(it), 1);
          frame.instances.push(it);
        })],
        ['Send to back', 'down', () => updateInstance(fi.id, 'Send to back', (it, frame) => {
          frame.instances.splice(frame.instances.indexOf(it), 1);
          frame.instances.unshift(it);
        })],
      ));
    root.appendChild(section('Position', content, { id: 'props.instance' }));
    objectSections(def, { shared: true });
  }

  function align(insts, how) {
    const items = insts.map((fi) => {
      const def = app.objectDef(fi.objectId);
      return { id: fi.id, b: def ? instanceBounds(makeEditorInstance(def, fi)) : { x1: fi.x, y1: fi.y, x2: fi.x, y2: fi.y } };
    });
    const minX = Math.min(...items.map((i) => i.b.x1));
    const maxX = Math.max(...items.map((i) => i.b.x2));
    const minY = Math.min(...items.map((i) => i.b.y1));
    const maxY = Math.max(...items.map((i) => i.b.y2));
    const moves = new Map();
    const cx = (b) => (b.x1 + b.x2) / 2;
    const cy = (b) => (b.y1 + b.y2) / 2;
    if (how === 'spreadX' || how === 'spreadY') {
      const c = how === 'spreadX' ? cx : cy;
      const sorted = [...items].sort((a, b) => c(a.b) - c(b.b));
      const first = c(sorted[0].b);
      const step = sorted.length > 1 ? (c(sorted[sorted.length - 1].b) - first) / (sorted.length - 1) : 0;
      sorted.forEach((it, i) => moves.set(it.id, how === 'spreadX' ? [first + i * step - c(it.b), 0] : [0, first + i * step - c(it.b)]));
    } else {
      for (const it of items) {
        const b = it.b;
        const d = {
          left: [minX - b.x1, 0], right: [maxX - b.x2, 0], centerX: [(minX + maxX) / 2 - cx(b), 0],
          top: [0, minY - b.y1], bottom: [0, maxY - b.y2], centerY: [0, (minY + maxY) / 2 - cy(b)],
        }[how];
        moves.set(it.id, d);
      }
    }
    const fiIndex = app.frameIndex;
    commit('Align objects', (pp) => {
      for (const it of pp.frames[fiIndex].instances) {
        const m = moves.get(it.id);
        if (!m) continue;
        it.x = Math.round(it.x + m[0]);
        it.y = Math.round(it.y + m[1]);
      }
    });
  }

  function renderMulti(insts) {
    const f = app.frame;
    root.appendChild(head({ kind: 'Selection', name: `${insts.length} objects`, badge: 'select' }));
    const names = new Map();
    for (const fi of insts) {
      const def = app.objectDef(fi.objectId);
      const n = def ? def.name : '?';
      names.set(n, (names.get(n) || 0) + 1);
    }
    const A = (label, how, title) => h('button', { class: 'btn small', type: 'button', title, onclick: () => align(app.selectedInstances(), how) }, label);
    root.appendChild(section('Align', h('div', null,
      h('div', { class: 'props-align' },
        A('Left', 'left', 'Line up the left edges'), A('Center', 'centerX', 'Line up the centers across'), A('Right', 'right', 'Line up the right edges'),
        A('Top', 'top', 'Line up the top edges'), A('Middle', 'centerY', 'Line up the centers down'), A('Bottom', 'bottom', 'Line up the bottom edges')),
      insts.length > 2 ? h('div', { class: 'props-align', style: { marginTop: '6px', gridTemplateColumns: '1fr 1fr' } },
        A('Space across', 'spreadX', 'Even spacing from left to right'), A('Space down', 'spreadY', 'Even spacing from top to bottom')) : null), { id: 'props.multi.align' }));

    const layers = new Set(insts.map((i) => Math.min(i.layer || 0, f.layers.length - 1)));
    const layerSel = h('select', { class: 'input', 'aria-label': 'Layer' },
      layers.size > 1 ? h('option', { value: '', selected: true }, '(several layers)') : null,
      f.layers.map((l, i) => h('option', { value: String(i), selected: layers.size === 1 && layers.has(i) }, l.name)));
    layerSel.addEventListener('change', () => {
      if (layerSel.value === '') return;
      const li = Number(layerSel.value);
      const ids = new Set(app.selection.instances);
      const fiIndex = app.frameIndex;
      commit('Move to layer', (pp) => {
        for (const it of pp.frames[fiIndex].instances) if (ids.has(it.id)) it.layer = li;
      }, { rerender: true });
    });
    root.appendChild(section('Selected', h('div', null,
      h('div', { class: 'props-field' }, h('label', { class: 'field-label' }, 'Layer'), layerSel),
      h('div', { style: { height: '8px' } }),
      [...names].map(([n, c]) => stat(n, `x${c}`))), { id: 'props.multi' }));
  }

  // ------------------------------------------------------------ layer
  function renderLayer(index) {
    const f = app.frame;
    const layer = f.layers[index];
    if (!layer) return renderFrame();
    root.appendChild(head({ kind: `Layer ${index + 1} of ${f.layers.length}`, name: layer.name, badge: 'layers' }));
    const nameF = nameField('Name', layer.name, (v) => (!v.trim() ? 'Please type a name.' : null), (v) => {
      const fiIndex = app.frameIndex;
      commit('Rename layer', (pp) => {
        pp.frames[fiIndex].layers[index].name = v;
      });
    });
    const schema = [
      { key: 'visible', label: 'Visible', type: 'bool' },
      { key: 'locked', label: 'Locked (objects can\'t be picked in the frame editor)', type: 'bool' },
      { key: 'scrollX', label: 'Scroll speed across', type: 'number', min: 0, max: 2, step: 0.05 },
      { key: 'scrollY', label: 'Scroll speed down', type: 'number', min: 0, max: 2, step: 0.05, hint: '1 = moves with the camera, 0 = fixed like a HUD, in between = distant scenery (parallax).' },
    ];
    const target = { visible: layer.visible !== false, locked: !!layer.locked, scrollX: layer.scrollX ?? 1, scrollY: layer.scrollY ?? 1 };
    const form = buildForm(schema, target, (key, v) => {
      const cur = app.frame.layers[index];
      if (!cur || same(cur[key], v)) return;
      const fiIndex = app.frameIndex;
      commit(`Change layer ${key}`, (pp) => {
        pp.frames[fiIndex].layers[index][key] = v;
      }, { merge: `layer.${layer.id}.${key}` });
    });
    const count = f.instances.filter((i) => (i.layer || 0) === index).length;
    root.appendChild(section('Layer', h('div', null, nameF, h('div', { style: { height: '8px' } }), form, h('div', { style: { height: '8px' } }), stat('Objects on this layer', count)), { id: 'props.layer' }));
  }

  // ------------------------------------------------------------ render
  function subjectKey() {
    const s = app.selection;
    return `${s.kind}|${s.objectId}|${s.instances.join(',')}|${s.layer}|${app.frameIndex}`;
  }

  function render() {
    pending = false;
    const dock = body.closest('.dock');
    const key = subjectKey();
    const keepScroll = dock && key === lastSubject ? dock.scrollTop : null;
    lastSubject = key;
    clear(root);
    if (!app.project || !app.frame) return;
    const sel = app.selection;
    try {
      if (sel.kind === 'frame') renderFrame();
      else if (sel.kind === 'object') {
        const def = sel.objectId && app.objectDef(sel.objectId);
        if (def) renderObject(def);
        else renderFrame();
      } else if (sel.kind === 'instances') {
        const insts = app.selectedInstances();
        if (insts.length === 1) renderInstance(insts[0]);
        else if (insts.length > 1) renderMulti(insts);
        else renderFrame();
      } else if (sel.kind === 'layer') renderLayer(Number(sel.layer) || 0);
      else renderApp();
    } catch (e) {
      console.error(e);
      root.appendChild(h('div', { class: 'error pad' }, `Could not show these properties: ${e.message}`));
    }
    if (keepScroll !== null) dock.scrollTop = keepScroll;
  }

  const renderSoon = rafThrottle(render);
  // Changes made elsewhere (frame editor drags, undo) refresh the panel, but never while a field here has focus.
  const external = rafThrottle(() => {
    if (typing()) {
      pending = true;
      return;
    }
    render();
  });
  root.addEventListener('focusout', () => {
    setTimeout(() => {
      if (pending && !typing()) render();
    }, 0);
  });
  const redrawIcons = rafThrottle(() => {
    if (!app.project) return;
    for (const c of root.querySelectorAll('canvas[data-icon-for]')) {
      const def = app.project.objects[c.dataset.iconFor];
      if (def) drawObjectIcon(c, def);
    }
  });
  const offs = [
    app.on('selection', renderSoon),
    app.on('load', renderSoon),
    app.on('frame', renderSoon),
    app.on('project', (info) => {
      if (own > 0) return;
      // Undo/redo replace the whole document: rebuild even if a field has focus.
      if (info && info.undo) renderSoon();
      else external();
    }),
    app.on('images', redrawIcons),
  ];
  render();
  return {
    unmount() {
      offs.forEach((off) => off());
    },
  };
}

app.registerPanel({ id: 'properties', title: 'Properties', icon: 'gear', column: 'right', order: 10, mount });
