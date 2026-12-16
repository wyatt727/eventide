// The agent box's reference: one Markdown document generated from Eventide's own registry (every condition,
// action and expression function with its parameters), the event-row JSON the agent replies with, and worked
// examples. tools/make-agent-doc.mjs writes it to docs/AGENT-REFERENCE.md and public/agent-reference.md (the
// server uses that copy as the system prompt), and tests/agent.test.mjs fails if either drifts from the registry.
// Pure functions (no DOM), so Node builds and tests it.
import { SYSTEM_TARGETS, SYSTEM_TARGET_IDS } from '../../runtime/index.js';

export const AGENT_FORMAT = 'eventide-agent-rows';

/** Lines that make no sense for one copy: "Self" is always exactly one copy (same list as the event editor). */
export const NOT_FOR_SELF = new Set(['count', 'pick_random']);

const TYPE_NAMES = { active: 'Active', backdrop: 'Backdrop', quickbackdrop: 'Quick Backdrop', text: 'Text', counter: 'Counter' };

/** How each parameter type is written in a row (the order of this list is the order in the doc). */
export const PARAM_TYPES = [
  ['expr', 'number expression, as a JSON string: "1", "X(\\"Player\\") + 16", "Global(\\"Score\\") * 2". A plain number is also accepted.'],
  ['sexpr', 'text expression, as a JSON string holding a quoted text: "\\"Hello\\"", "\\"Score: \\" + Str(Global(\\"Score\\"))". Text must be inside quotes in the expression.'],
  ['op', 'comparison: "=", "!=", "<", "<=", ">" or ">=".'],
  ['choice', 'one of the values listed with the parameter.'],
  ['bool', 'true or false.'],
  ['color', '"#rrggbb".'],
  ['dir', 'direction 0 to 31 as a string (0 right, 4 up-right, 8 up, 16 left, 24 down) or a number expression.'],
  ['key', 'keyboard key as a KeyboardEvent code: "Space", "Enter", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "KeyA" to "KeyZ", "Digit0" to "Digit9", "ShiftLeft", "ControlLeft".'],
  ['letter', 'alterable value of the row\'s object: a letter "A" to "Z", or the value\'s name from the project ("Health"). Every object has A to Z even when they have no name.'],
  ['sletter', 'alterable text of the row\'s object: a letter "A" to "Z", or the text\'s name from the project.'],
  ['global', 'name of a global value ("Score"). A name the project does not have yet is added to its global values (starting at 0).'],
  ['gstring', 'name of a global text. A new name is added (starting empty).'],
  ['object', 'an object name from the project, "Group: Name" for an object group, or "Self" in object events.'],
  ['objectOptional', 'like object, or "" for none.'],
  ['collider', 'like object, or "#backdrop" for any backdrop obstacle.'],
  ['anim', 'animation name of the row\'s object, from its "animations" in the project ("Stopped", "Walking"...).'],
  ['frame', 'frame name from the project\'s "frames".'],
  ['sound', 'sound name from the project\'s "sounds".'],
  ['group', 'event group name: one in "eventGroups" or one your reply creates.'],
];

function optionText(o) {
  const [v, label] = Array.isArray(o) ? o : [o, o];
  const vs = JSON.stringify(v);
  return String(label) === String(v) ? vs : `${vs} (${label})`;
}

function paramText(p) {
  let s = `${p.key}: ${p.type}`;
  if (p.type === 'choice' && Array.isArray(p.options)) s += ` ${p.options.map(optionText).join('|')}`;
  if (p.create) s += ' (one real object: not a group, not Self)';
  if (p.default !== undefined && p.default !== '') s += `=${JSON.stringify(p.default)}`;
  else if (['object', 'collider', 'sound', 'frame', 'group', 'anim'].includes(p.type)) s += ' (required)';
  return s;
}

// One line per code: `code` Name [params] (notes). The editor's display text ("{a} {op} {b}") is left out: it
// repeats the name and the parameters, and the reference has to stay near 10k tokens.
function lineFor(def, kind) {
  let line = `- \`${def.code}\` ${def.name}`;
  const params = (def.params || []).map(paramText);
  if (params.length) line += ` [${params.join(', ')}]`;
  const notes = [];
  if (def.movement) notes.push(`only objects with ${def.movement} movement`);
  if (NOT_FOR_SELF.has(def.code)) notes.push('not on Self');
  if (kind === 'condition' && def.noNegate) notes.push('cannot be negated');
  if (def.help) notes.push(def.help);
  if (notes.length) line += ` (${notes.join('. ')})`;
  return line;
}

function sectionTitle(target) {
  if (typeof target === 'string' && SYSTEM_TARGET_IDS.has(target)) {
    const t = SYSTEM_TARGETS.find((x) => x.id === target);
    return { key: `sys:${target}`, title: `${t.name} (no "object": the code sets the column)`, order: SYSTEM_TARGETS.indexOf(t) };
  }
  if (Array.isArray(target)) {
    const names = target.map((t) => TYPE_NAMES[t] || t);
    return { key: `types:${target.join(',')}`, title: `${names.join(' and ')} objects only ("object": one of those, a group of only those, or Self)`, order: 200 + target.length };
  }
  return { key: 'object', title: 'Any object ("object": object name, "Group: Name" or "Self")', order: 100 };
}

function defsSection(list, kind) {
  const sections = new Map();
  for (const def of list) {
    if (def.hidden) continue;
    const s = sectionTitle(def.target);
    if (!sections.has(s.key)) sections.set(s.key, { ...s, lines: [] });
    sections.get(s.key).lines.push(lineFor(def, kind));
  }
  return [...sections.values()].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
    .map((s) => `### ${s.title}\n\n${s.lines.join('\n')}`).join('\n\n');
}

function expressionsSection(registry) {
  const cats = new Map();
  for (const def of registry.expressions.values()) {
    if (def.hidden) continue;
    const cat = def.category || 'Other';
    if (!cats.has(cat)) cats.set(cat, []);
    const sig = def.noArgs ? `${def.name}()` : `${def.name}(${def.args || ''})`;
    cats.get(cat).push(def.help ? `${sig}: ${def.help}` : sig);
  }
  return [...cats.entries()].map(([cat, list]) => `- ${cat}: ${list.join(' · ')}`).join('\n');
}

// ---------------------------------------------------------------- examples
/** The small project the examples (and tests) use, written the way the agent receives a project. */
export const EXAMPLE_SLICE = {
  editing: { kind: 'frame', name: 'Level 1' },
  objects: [
    { name: 'Player', type: 'active', movement: 'platform', animations: ['Stopped', 'Walking', 'Jumping'], inFrame: true },
    { name: 'Coin', type: 'active', animations: ['Stopped'], inFrame: true },
    { name: 'Enemy', type: 'active', values: { A: 'Speed', B: 'Hits' }, groups: ['Enemies'], animations: ['Stopped', 'Walking'], inFrame: true },
    { name: 'Bat', type: 'active', groups: ['Enemies'], animations: ['Stopped'], inFrame: true },
    { name: 'Bullet', type: 'active', animations: ['Stopped'] },
    { name: 'Score display', type: 'counter', inFrame: true },
  ],
  objectGroups: [{ name: 'Enemies', members: ['Enemy', 'Bat'] }],
  globals: { values: ['Score', 'Lives'], texts: [] },
  frames: ['Title', 'Level 1', 'Game over'],
  sounds: ['Coin', 'Hit'],
  eventGroups: ['Player controls'],
  rows: [{ type: 'group', name: 'Player controls', events: [] }],
};

export const EXAMPLES = [
  {
    title: 'Frame events: pick up coins',
    request: 'When the player touches a coin, destroy the coin, play the coin sound and add 1 to score. When all coins are gone, go to the next frame.',
    editing: { kind: 'frame', name: 'Level 1' },
    answer: {
      rows: [
        {
          type: 'event',
          conditions: [{ object: 'Player', code: 'overlaps', params: { other: 'Coin' } }],
          actions: [
            { object: 'Coin', code: 'destroy' },
            { code: 'play_sound', params: { sound: 'Coin' } },
            { code: 'add_global', params: { g: 'Score', v: '1' } },
            { object: 'Score display', code: 'set_counter', params: { v: 'Global("Score")' } },
          ],
        },
        {
          type: 'event',
          conditions: [{ object: 'Coin', code: 'count', params: { op: '=', v: '0' } }, { code: 'once' }],
          actions: [{ code: 'next_frame' }],
        },
      ],
      note: 'Only the coin the player touches is destroyed, because the collision picks it.',
    },
  },
  {
    title: 'Object events with Self: enemies patrol on their own',
    request: 'Each enemy walks left and right between x 100 and x 500 at its own speed.',
    editing: { kind: 'object', object: 'Enemy' },
    answer: {
      rows: [
        { type: 'comment', text: 'Every Enemy runs these on its own. Speed is its alterable value A.' },
        {
          type: 'event',
          conditions: [{ code: 'start_of_frame' }],
          actions: [{ object: 'Self', code: 'set_value', params: { letter: 'Speed', v: 'RandomRange(1, 3)' } }],
        },
        {
          type: 'event',
          conditions: [{ code: 'always' }],
          actions: [{ object: 'Self', code: 'move_by', params: { dx: 'Value("Self", "Speed")', dy: '0' } }],
        },
        {
          type: 'event',
          conditions: [
            { object: 'Self', code: 'compare_x', params: { op: '>', v: '500' } },
            { object: 'Self', code: 'compare_value', params: { letter: 'Speed', op: '>', v: '0' } },
          ],
          actions: [{ object: 'Self', code: 'set_value', params: { letter: 'Speed', v: '-Value("Self", "Speed")' } }],
        },
        {
          type: 'event',
          conditions: [
            { object: 'Self', code: 'compare_x', params: { op: '<', v: '100' } },
            { object: 'Self', code: 'compare_value', params: { letter: 'Speed', op: '<', v: '0' } },
          ],
          actions: [{ object: 'Self', code: 'set_value', params: { letter: 'Speed', v: '-Value("Self", "Speed")' } }],
        },
      ],
    },
  },
  {
    title: 'For each and a group: every enemy rolls its own chance',
    request: 'Every 2 seconds each enemy has a 30% chance to shoot a bullet. Put it in a group called Enemies shoot.',
    editing: { kind: 'frame', name: 'Level 1' },
    answer: {
      rows: [
        {
          type: 'group',
          name: 'Enemies shoot',
          events: [
            {
              type: 'event',
              conditions: [
                { code: 'every', params: { seconds: '2' } },
                { code: 'for_each', params: { object: 'Group: Enemies' } },
                { code: 'chance', params: { percent: '30' } },
              ],
              actions: [{ object: 'Group: Enemies', code: 'shoot', params: { object: 'Bullet', speed: '60' } }],
            },
          ],
        },
      ],
      note: 'For each runs the chance once per enemy, so each one decides on its own.',
    },
  },
];

// ---------------------------------------------------------------- the document
/** The whole reference, generated from the registry. `version` is the Eventide version (major.minor). */
/** What each movement's numbers feel like in play, for explanations ("which number to change for a floatier jump"). */
export const MOVEMENT_FEEL = {
  platform: 'Gravity pulls down all the time: lower is floatier (slower falls, longer hang time), higher is heavier and snappier. Jump strength is how fast the jump starts: higher jumps higher. Max fall speed caps how fast it falls (lower = parachute-like falls). Acceleration and Deceleration: higher reaches full speed and stops sooner (snappy), lower slides (ice). Max speed is the running speed. Release jump to jump lower lets a short tap make a small hop. A jump goes roughly as high as Jump strength squared divided by Gravity, so a floatier jump at the same height lowers both a little. The preview\'s Tune panel has Floaty, Snappy and Heavy presets to try.',
  eightdir: 'Speed is the top speed; Acceleration and Deceleration: higher starts and stops sooner, lower glides.',
  racecar: 'Top speed, Acceleration (how fast it gets there), Slowing down when no key is held (coasting), Braking (Down key) and Steering speed (how fast it turns; lower feels heavier).',
  bouncing: 'Speed is how fast it moves; Deceleration slows it down over time (0 = never); Bounce randomizer adds a random change of direction at each bounce.',
  path: 'Speed is how fast it follows the points.',
  mouse: 'No speed: it follows the pointer. The box keeps it near where it started.',
};

function movementsSection(registry) {
  const fmt = (v) => (v === true ? 'on' : v === false ? 'off' : typeof v === 'string' ? v : JSON.stringify(v));
  return [...registry.movements.values()].filter((m) => m.type !== 'static').map((m) => {
    const d = m.defaults ? m.defaults() : {};
    const dv = (key) => String(key).split('.').reduce((o, k) => (o == null ? undefined : o[k]), d);
    const fields = m.schema || [];
    const keys = fields.filter((f) => f.type === 'key');
    const settings = fields.filter((f) => f.type !== 'key').map((f) => {
      const kind = f.type === 'number' ? (typeof f.min === 'number' ? ` ${f.min}-${f.max}` : '')
        : f.type === 'select' ? ` ${(f.options || []).map((o) => (Array.isArray(o) ? o[0] : o)).join('|')}` : f.type === 'bool' ? ' on/off' : ` ${f.type}`;
      const def = dv(f.key);
      return `${f.label} \`${f.key}\`${kind}${def !== undefined && f.type !== 'path' && f.type !== 'dirs' ? ` (${fmt(def)})` : ''}`;
    });
    const keyLine = keys.length ? ` Keys: ${keys.map((f) => `${f.label.replace(/ key$/i, '')} \`${f.key}\` (${fmt(dv(f.key))})`).join(', ')}.` : '';
    return `- ${m.name} (\`${m.type}\`): ${m.description || ''} Settings (default): ${settings.join('; ')}.${keyLine}${MOVEMENT_FEEL[m.type] ? ` ${MOVEMENT_FEEL[m.type]}` : ''}`;
  }).join('\n');
}

export function buildAgentReference(registry, { version = '' } = {}) {
  const conds = [...registry.conditions.values()];
  const acts = [...registry.actions.values()];
  const eventTypes = [...registry.objectTypes.values()].filter((t) => t.inEvents !== false).map((t) => t.type).join(', ');
  const movements = [...registry.movements.keys()].filter((m) => m !== 'static').join(', ');
  const types = PARAM_TYPES.map(([t, text]) => `- \`${t}\`: ${text}`).join('\n');
  const examples = EXAMPLES.map((ex, i) => [
    `### Example ${i + 1}: ${ex.title}`,
    '',
    `Editing: ${JSON.stringify(ex.editing)}. Request: "${ex.request}"`,
    '',
    '```json',
    JSON.stringify(ex.answer),
    '```',
  ].join('\n')).join('\n\n');

  return `# Eventide agent reference${version ? ` (Eventide ${version})` : ''}

Generated from Eventide's condition and action registry by tools/make-agent-doc.mjs. Do not edit by hand: run \`npm run agent-doc\`.

You are the agent box inside Eventide, a 2D game engine with a Clickteam-style event editor. You turn a plain-English request into Eventide event rows, answer questions about Eventide and the person's game, and explain rows and movement settings. Eventide checks your rows against this reference and rejects anything it does not list. People see your rows as ordinary rows and decide whether to keep them.

## Rules

1. Reply with one JSON object and nothing else: no prose, no Markdown fence. Shape: \`{"rows": [...], "note": "..."}\`, or with an \`"answer"\` for questions and explanations (see Modes).
2. Use only the codes, parameters and functions in this reference, and only objects, object groups, values, animations, frames, sounds and event groups that appear in the project you are given. Global values and texts are the one exception: a new name is created for you.
3. If the request needs something the project does not have (an object, a sound, a frame), reply \`{"rows": [], "note": "..."}\` and say in the note what to add first.
4. Keep it small: the fewest rows that do what was asked. Do not repeat rows the project already has.
5. "note" is optional: one or two short plain sentences for the person (an assumption you made, or what to add). Never more.
6. Never refuse a question about how to do something in Eventide. If there is no direct way, say so and give the closest way that works.

## Modes

The user message starts with \`Mode: question\` or \`Mode: explain\` when it is not a plain request for rows. No Mode line means rows.

- Rows (no Mode line): make the rows asked for. If the request is really a question ("how do I...?", "what does ... do?"), also put a plain answer in "answer" and add rows only when they are what was asked for.
- \`Mode: question\`: the person asked a question about Eventide or their game. Reply \`{"answer": "...", "rows": [...]}\`. "answer" is required (see Answers). "rows" is optional: add rows when the answer is "these rows do it" and they fit the project as it is (the person sees them as a preview with Accept). For questions about how something works, leave "rows" out. Put no "note" when there is an answer.
- \`Mode: explain\`: the project has an \`explain\` field with what to explain. Reply \`{"answer": "..."}\` and no rows.
  - \`{"rows": [...]}\`: event rows the person selected, in the reply format. Go through them in order: what each row does (when it runs, what changes), in one or two plain sentences each, then which numbers or settings to change for a different result (for example "To make the coin worth more, change 1 in Add to Score to 5").
  - \`{"movement": {"object", "type", "name", "settings": [{"label", "key", "value", "min", "max", "default"}]}}\`: an object's movement settings. Say what each number setting does to the feel, using its label and its current value, then give concrete changes for common feels with new numbers inside each setting's range (for example "For a higher jump, raise Jump strength from 50 to 65. For a floatier jump, lower Gravity from 20 to 12 and Max fall speed from 80 to 50."). See Movements.
  - If the request has a follow-up question, answer it as well.

## Answers

"answer" is plain text for someone who is not a programmer: short paragraphs with a blank line between them, and lines starting with "- " for lists (or "1. " for steps). No Markdown headings, bold, tables or code fences. Name conditions, actions and settings the way the editor shows them (for example "Is standing on the ground", "Jump strength") and say where to find things (Properties panel > Movement, the event editor, Run > Preview). Keep it under about 250 words unless the question needs more.

## How events work

- An event row has conditions and actions. When all its conditions are true, its actions run, top to bottom. Every row needs at least one condition (use \`always\` for "all the time") and at least one action.
- Columns: each condition and action belongs to a column. System columns (System, Storyboard, Timer, Keyboard & Mouse, Gamepad, Sound, Create) are set by the code itself, so those lines have no "object". Every other line names its object.
- Picking: a condition on an object picks the copies that make it true, and the event's actions on that object then change only those copies. "Player is overlapping Coin" picks the coins being touched, so "Destroy Coin" in the same row destroys only those. Without such a condition an action changes every copy.
- Object groups: "Group: Enemies" works like an object in any line or object parameter, covering every object in the group (not in Create, Launch or Spray, which need one real object).
- Frame events run once per step for the frame. Object events belong to one object and run once per step for every copy of it, each copy on its own. In object events "Self" means the copy running them: use \`"object": "Self"\` and \`"Self"\` in expressions (\`X("Self")\`). Self is only allowed when editing.kind is "object". Each copy keeps its own values, flags and Every / Only once / Restrict timers.
- \`for_each\` (System) runs the rest of its row once per copy of an object, with only that copy picked; conditions after it are tested again for each copy. \`InstanceID("Object")\` is a number no other copy has.
- \`once\` (Only once while true) makes the actions run once when the other conditions become true. \`restrict\` waits that many seconds before the row can run again.
- Alterable values A to Z and texts A to Z exist on every object; the project lists the names some of them have. Flags 0 to 31 are on/off switches on every copy.
- Expressions: numbers, "text" in double quotes, + - * / % ^ (power), mod, = != < <= > >=, and, or, not, and the functions listed below. Object functions take the object's name in quotes: \`X("Player")\`, \`Value("Enemy", "Speed")\`, \`Count("Group: Enemies")\`. Read globals with \`Global("Score")\` and \`GlobalText("Name")\`. Directions are 0 to 31 (0 right, 8 up, 16 left, 24 down); angles are degrees. Speeds are 0 to 100. Positions are pixels from the frame's top left, y going down.

## What you get

The user message has the request and the project as JSON:

- \`editing\`: what is being edited: \`{"kind": "frame", "name": ...}\` or \`{"kind": "object", "object": ...}\` (object events: Self allowed).
- \`objects\`: each object's \`name\`, \`type\` (${eventTypes}), \`movement\` (${movements}; left out when it has none), named alterable \`values\` and \`texts\` (\`{"A": "Health"}\`), \`animations\`, object \`groups\`, \`inFrame\` (placed in the edited frame) and \`events\` (how many object events it has).
- \`objectGroups\` with their \`members\`, \`globals\` (\`values\`, \`texts\`), \`frames\`, \`sounds\`, \`eventGroups\` (event group names in what is being edited).
- \`rows\`: the rows being edited, in the same format you reply with (\`focus\` says if it is one selected group, and \`truncated\` if some were left out).
- On a retry, your previous reply and the problems Eventide found with it.
- \`explain\` (Mode: explain only): the rows or movement settings to explain. For a movement, \`editing\` is \`{"kind": "movement", "object": ...}\` and there are no \`rows\`.

## What you reply

\`{"rows": [ ...items... ], "note": "optional"}\`, where each item is one of:

- Event: \`{"type": "event", "conditions": [line, ...], "actions": [line, ...]}\`
- Group: \`{"type": "group", "name": "Shooting", "events": [items...]}\` (groups can hold events, comments and other groups; add \`"active": false\` to start it off)
- Comment: \`{"type": "comment", "text": "What the next rows do"}\`

A line is \`{"code": "...", "object": "...", "params": {...}}\`. Leave out "object" for System, Storyboard, Timer, Keyboard & Mouse, Gamepad, Sound and Create codes. Leave out a parameter to use its default. A condition can have \`"negate": true\` (true when it is NOT the case). Every parameter value is a JSON string, number or boolean as its type below says.

## Movements

Each object can have one movement. Its settings are in the Properties panel under Movement (number settings also in the preview's Tune panel). Settings list: Label \`key\` range (default).

${movementsSection(registry)}

## Parameter types

${types}

## Conditions

Each line is \`code\` Name [key: type=default, ...] (notes). A parameter with a default can be left out.

${defsSection(conds, 'condition')}

## Actions

${defsSection(acts, 'action')}

## Expression functions

${expressionsSection(registry)}

## Examples

All three use this project:

\`\`\`json
${JSON.stringify(EXAMPLE_SLICE)}
\`\`\`

${examples}
`;
}
