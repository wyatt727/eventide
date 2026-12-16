# The agent box (Ask AI)

The agent box turns a plain-English request into event rows. Press **Ask AI** in the event editor's toolbar, type what should happen, and press **Make rows**. Eventide shows the rows as a preview; nothing changes until you press **Accept** or **Edit**. It also answers questions in plain words, and **Explain** explains selected rows or an object's movement settings. Help > Ask AI in the editor covers the box itself. This page covers how it works and the server behind it, which also keeps projects saved on the server and shared games (see the end).

## How a request goes

1. The editor builds a **project slice**: the names it needs and nothing else. That is the events being edited (a frame's events, or one object's own events), object names with their type, movement, alterable value and text names, animations and groups, object groups, global value and text names, frame names, sound names and event group names. No pictures, sounds, positions or ids. When a group of events is selected, its rows are sent as the focus. Big projects are cut down to fit 24 KB (fewer rows first, then objects that are not in the frame and have no events).
2. The browser sends `{ request, project, model, effort }` to `api/agent` next to the editor (on the live site, `/eventide/api/agent`) with the access key in the `X-Eventide-Key` header. `model` and `effort` are what the box's Model and Effort pickers show (see below).
3. The server checks the key, the limits and the size, picks the model and effort (only values its config allows, else its defaults), then runs the Claude CLI once with the reference as the system prompt and the request plus the slice as the message. The answer says which model and effort answered (`model`, `modelLabel`, `effort`) and how long it took (`seconds`); the box shows that under the preview.
4. The model answers with rows as JSON (the format is in `docs/AGENT-REFERENCE.md`). The editor checks every row against Eventide's own registry: known conditions and actions, the right parameters, objects and groups the project has, expressions that parse and use known functions, Self only in object events. Rows that pass are turned into ordinary rows with ids.
5. If something is wrong, the editor asks once more, sending the previous answer and the list of problems. If the second answer is still wrong, the box lists the problems and adds nothing.
6. Accept adds the rows as one undo step: after the selected row, into the selected group, or at the end. New global names or value names the rows need are added in the same step, and the preview says which. Edit does the same and opens the first line for changes. The box's Undo button takes them out again as long as nothing else has changed since; Edit > Undo always works.

Accepted rows are plain rows. Nothing in the project marks them as made by the agent.

### Modes: rows, questions and Explain

A request has a `mode`: `rows` (the default, as above), `question` or `explain`.

- **question**: the box sends this when the text reads as a question ("how do I...", "why does...", "what is...", or anything ending in `?`; asking it to make or add something stays `rows`). The model answers with `{ "answer": "...", "rows": [...] }`: plain text, and rows only when they help. The box shows the answer as text (paragraphs and lists, never HTML) and, with rows, the usual preview with Accept. Rows that do not pass the checks are dropped rather than retried, since the answer is what was asked for. A reply in plain prose instead of JSON still counts as the answer.
- **explain**: Explain in the event toolbar, the row right-click menu or the Movement settings in the Properties panel. The slice carries `explain`: the selected rows (up to 40) or one object's movement with each setting's label, range, default and value, its keys and its own events. The answer is plain text; follow-ups in the Explain window send the same slice with the new question.

The reference has a section on each mode (`Modes` and `Answers`), so the model sees the same rules the editor checks.

## The reference

`docs/AGENT-REFERENCE.md` is generated from the registry by `tools/make-agent-doc.mjs` (`npm run agent-doc`, also part of `npm run build`). It lists every condition, action and expression function with its parameters, the row format, the rules for Self, For each, object groups and event groups, and three worked examples. The same file is copied to `public/agent-reference.md`, so it ships with the site and the server reads it from there: a new deploy updates what the model sees. `tests/agent.test.mjs` fails if either copy differs from what the registry produces, and checks that the examples pass Eventide's own checks.

The reference is the system prompt and does not change between requests, so repeat requests reuse the CLI's prompt cache (`cache_read_input_tokens` in the log).

## The server

`server/agent-box/server.mjs` is a small Node server with no dependencies. On the VPS:

| What | Where |
| --- | --- |
| Server | `/home/debian/eventide-agent/server.mjs`, run by `eventide-agent.service` as `debian`, listening on 127.0.0.1:8476 |
| Settings | `/home/debian/eventide-agent/config.json` (only `debian` can read it) |
| Count for today | `/home/debian/eventide-agent/state.json` |
| Log | `/home/debian/eventide-agent/logs/agent.log` |
| Empty folder the CLI runs in | `/home/debian/eventide-agent/empty` |
| Web server | nginx `location ^~ /eventide/api/` in the site that serves `/eventide/`, proxying to the server (`server/agent-box/nginx-location.conf`) |

Routes: `POST /agent` (a request) and `GET /agent/status` (is the key good, how many are left today, and the model and effort choices). Both need the key. The routes for saved projects and shared games are at the end of this page.

### Picking the model and effort

The box has a **Model** and an **Effort** picker next to Key. They appear once a key is saved and fill themselves from `GET /agent/status`, which returns `models` (`[{ id, label }]`), `efforts`, `defaultModel` and `defaultEffort`. The box asks again each time it opens, so a model added to `config.json` shows up without a rebuild or a reload. The pick is kept in the browser's localStorage (`eventide.agentChoice`); a saved pick the server no longer offers falls back to the default.

A request may carry `model` and `effort`. The server uses them only when they are in its lists (`allowedModels`, `allowedEfforts`); anything else, including no value, gets the defaults (`model`, `effort`). The default model and effort are always allowed. A request counts as one toward the daily cap whichever model it picks.

Questions and Explain that do not pick their own get `fastModel` and `fastEffort` instead, when those are set (the live server: `claude-sonnet-5-5` at `medium`, while rows keep `claude-opus-5-5` at `high`). The picker's first entry, Auto, means "no pick" and says which models that is. `GET /agent/status` returns `fastModel` and `fastEffort` too. A pick saved before 1.7 that was simply the old default is cleared once, so those browsers get Auto.

To offer another model, add it to `allowedModels` in `config.json` (an id the CLI's `--model` accepts, with a label for the picker):

```json
"allowedModels": [
  { "id": "claude-sonnet-5-5", "label": "Sonnet 5.5" },
  { "id": "claude-opus-5-5", "label": "Opus 5.5" }
],
"allowedEfforts": ["none", "low", "medium", "high", "xhigh", "max"]
```

`none` means no thinking (`MAX_THINKING_TOKENS=0`, no `--effort`); the others are passed as `--effort`. Higher efforts are slower: keep `timeoutSeconds` (and nginx `proxy_read_timeout` above it) long enough for the slowest pick.

Each request runs:

```sh
claude -p --model <model> --max-turns 1 --output-format json --tools "" --safe-mode \
  --setting-sources "" --strict-mcp-config --no-session-persistence \
  --system-prompt-file /var/www/html/eventide/agent-reference.md [--effort <effort>]
```

with `--effort` for a picked effort, or `MAX_THINKING_TOKENS=0` (thinking off) for `none`, the message on stdin, the empty folder as its working directory and a clean environment (only `HOME`, `PATH`, `LANG` and the CLI's own switches). No tools, no MCP servers, no CLAUDE.md, settings, skills, plugins, hooks or memory, one turn, nothing saved. It uses the CLI's own login on the VPS, so it works with nobody else's computer on.

### The access key

Only a SHA-256 hash of the key is stored on the server (`keyHashes` in `config.json`). The browser keeps the key in its localStorage after it is saved once in the box (Key, paste, Save; Save checks it with the server first). Requests without the key, or with a wrong one, get 401 and never reach the CLI. After 20 wrong keys from one address in ten minutes, that address gets 429 for a while.

To make a new key and add its hash (more than one hash can be listed, one per person):

```sh
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))" > key.txt
node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync('key.txt','utf8').trim()).digest('hex'))"
```

Put the second output in `keyHashes`. To take a key away, remove its hash.

### Limits

| Setting in `config.json` | Default | What it does |
| --- | --- | --- |
| `dailyCap` | 50 | requests per day for all keys together; resets at midnight New York time (`timeZone`). Requests that fail because the CLI is logged out are not counted. |
| `perMinute` | 6 | requests per key per minute; also one request at a time per key |
| `timeoutSeconds` | 60 | the CLI is killed (its whole process group) after this, and the request gets 504 |
| `maxRequestBytes` | 65536 | bigger request bodies get 413 (nginx also stops anything over 128 KB) |
| `maxRequestChars` | 2000 | the longest request text |
| `model` | `sonnet` | the default model, passed to `--model` (`sonnet`, `opus`, `haiku` or a full model id); the live server uses `claude-opus-5-5` |
| `effort` | `""` | the default effort: empty or `none` = no thinking (`MAX_THINKING_TOKENS=0`); `low`, `medium`, `high`, `xhigh` or `max` passes `--effort` and turns thinking on (slower: raise `timeoutSeconds` and nginx `proxy_read_timeout` with it); the live server uses `high` |
| `allowedModels` | `[]` | models a request may pick instead of the default: ids, or `{ "id", "label" }` for a friendly name in the picker. Empty = only the default |
| `allowedEfforts` | all six | efforts a request may pick: `none`, `low`, `medium`, `high`, `xhigh`, `max` |
| `fastModel`, `fastEffort` | `""` | the model and effort for questions and Explain when the request picks none; empty = the defaults. A `fastModel` that is not in `allowedModels` is added to the picker |
| `enabled` | true | `false` turns the box off: requests get 503 with "turned off" |

The server reads `config.json` again when it changes, so a new cap, model, allowlist or key takes effect on the next request without a restart.

### Turning it off

- For a while: set `"enabled": false` in `config.json`. The box says it is turned off.
- Fully: `sudo systemctl disable --now eventide-agent`. The box then says it cannot reach the server. The editor works the same either way.

### The log

One JSON line per event in `logs/agent.log`: the time, the kind (`start`, `ask`, `status`, `config-error`, `warning`), the HTTP status, how long it took (`ms`), the body size, whether it was the retry, the model and effort that ran (`model`, `effort`), the model id the CLI reports (`modelUsed`), the token use from the CLI (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`), the cost the CLI reports, and the first 12 characters of the key's hash. Request text, project slices, answers and keys are never logged.

To see today's token use:

```sh
grep '"event":"ask"' ~/eventide-agent/logs/agent.log | tail -20
```

To compare models and efforts (asks, average seconds and cost for each pick):

```sh
grep '"event":"ask"' ~/eventide-agent/logs/agent.log | grep '"status":200' | node -e '
  const m = {}; for (const l of require("fs").readFileSync(0, "utf8").trim().split("\n")) {
    const j = JSON.parse(l); const k = `${j.model} / ${j.effort || "?"}`; const x = (m[k] ||= { asks: 0, ms: 0, cost: 0 });
    x.asks++; x.ms += j.ms || 0; x.cost += j.cost_usd || 0; }
  for (const [k, x] of Object.entries(m)) console.log(k, x.asks, "asks,", (x.ms / x.asks / 1000).toFixed(1), "s avg, $" + x.cost.toFixed(3));'
```

### When the CLI is logged out

The box says "The agent box server is not logged in to Claude" (503) and the request is not counted. Log in again as `debian` on the VPS:

```sh
/home/debian/.npm-global/bin/claude auth login
```

(it prints a link: open it, approve, paste the code back). No restart is needed: every request starts the CLI fresh. Or make a long-lived token with `claude setup-token` and put it in `/etc/eventide-agent.env` as `CLAUDE_CODE_OAUTH_TOKEN=...` (root-only file, 600), then `sudo systemctl restart eventide-agent`.

To check it works, from a copy of the source with the key in a file:

```sh
node tools/agent-live-check.mjs path/to/key.txt
```

It sends five real requests through the live site: two that make rows (frame events; Self and For each in an object's own events), a how-to question, and Explain for the rows of the first one and for the Player's movement. It checks rows the way the editor does, prints each answer and the model, effort and token use of each call, including `cache read` (later calls should read the reference from the cache). Rows should come from the default model and the other three from `fastModel`. It uses 5 of the day's requests and never prints the key.

## Install from scratch

```sh
mkdir -p ~/eventide-agent/empty ~/eventide-agent/logs
cp server/agent-box/server.mjs ~/eventide-agent/
cp server/agent-box/config.example.json ~/eventide-agent/config.json && chmod 600 ~/eventide-agent/config.json   # then put the key hash in
sudo cp server/agent-box/eventide-agent.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now eventide-agent
# add server/agent-box/nginx-location.conf to the site that serves /eventide/, then:
sudo nginx -t && sudo systemctl reload nginx
```

The site itself (with `agent-reference.md`) is the built `dist/` folder. Copy it with world-readable permissions, or nginx answers 403:

```sh
npm run build
rsync -a --delete --chmod=D755,F644 dist/ <server>:/var/www/html/eventide/
```

To update the server later, copy `server.mjs` over the old one (keep a copy of the old one) and `sudo systemctl restart eventide-agent`; `config.json` changes need no restart.

## Tests

- `tests/agent.test.mjs`: the reference matches the registry, the slice holds only names and fits its cap, rows convert (Self, For each, groups, new names), every kind of mistake gives a readable message, and accepted example rows run in the runtime.
- `tests/agent-server.test.mjs`: the server with a stand-in CLI: 401 without the key, the isolation flags and clean environment, the rate limit, the daily cap (kept across restarts), the timeout kill, the logged-out case, size limits, that the log has no bodies or keys, the model and effort allowlists (a picked value runs, anything else falls back to the default, the answer and the log say which ran, one ask counts one), the modes (questions and Explain get the fast model unless one is picked; an unknown mode is refused), and saved projects and shares (keys only see their own, size and count caps, the quota, the conflict check, versions, atomic writes, the sandbox headers and noindex on `play/`).
- `tools/agent-live-check.mjs`: five real requests against a running server (above).
- `npm run smoke` and `npm run smoke:mobile`: the box in the built editor with a mocked server: closed by default, the key, the Model and Effort pickers (filled from the status, the pick sent and remembered, the answer line), a bad answer and the retry, the preview, Accept as one undo step, Undo, Self rows in object events, questions, Explain for rows and movements, saving to and opening from the server (with the conflict check), sharing and unsharing, and all of it on a phone.

## Saved projects and shared games

The same server and key keep projects saved on the server (File > Save to the server, File > Projects on the server...) and shared games (File > Share a game link...). Nothing here uses the model or counts toward the daily cap.

| What | Where |
| --- | --- |
| Projects | `dataDir/projects/<key id>/<project id>/`: `meta.json`, `current.json` and older versions `v-<stamp>.json` |
| Shared games | `dataDir/shares/<share id>.html` and `<share id>.json` (which key owns it, name, size) |

`<key id>` is the first 12 characters of the key's hash, so each key sees only its own projects and shares. Ids are random (128 bits, 22 characters of base64url), so links can't be guessed. Every write goes to a temp file that is flushed and then renamed, so a crash leaves the old file or the new one, never half of each.

Routes (all need the key):

| Route | What it does |
| --- | --- |
| `GET /projects` | the key's projects (`id`, `name`, `created`, `updated`, `size`, `versions`) and its use of the quota |
| `POST /projects` | `{ name, project }`: a new project |
| `GET /projects/<id>` | open one: `{ id, name, updated, project }` |
| `PUT /projects/<id>` | `{ name, project, base, force }`: save over it. `base` is the `updated` stamp the editor last saw; if the server has another one (saved from another tab or device), the answer is 409 and the editor asks before sending again with `force`. The copy it replaces becomes the newest older version |
| `GET /projects/<id>/versions`, `GET /projects/<id>/versions/<v>` | the older versions, and one of them |
| `DELETE /projects/<id>` | the project and its versions |
| `GET /shares`, `POST /shares`, `DELETE /shares/<id>` | the key's shared games; `{ name, html, id? }` shares a game (with the `id` of one of the key's shares it replaces that game and keeps the link); unshare |

Projects must be Eventide projects (checked on save). The editor's own autosave in the browser is not touched by any of this.

| Setting in `config.json` | Default | What it does |
| --- | --- | --- |
| `storage` | true | `false` turns saved projects and shares off (503) |
| `dataDir` | `/home/debian/eventide-agent/data` | where they are kept |
| `maxProjectBytes` | 20 MB | one saved project |
| `maxProjects` | 50 | projects per key |
| `keepVersions` | 5 | older versions kept per project (the oldest go first) |
| `maxShareBytes` | 25 MB | one shared game |
| `maxShares` | 20 | shared games per key |
| `keyQuotaBytes` | 300 MB | everything one key keeps; when a save would go over it, older versions are dropped first, then it is refused |
| `writesPerMinute` | 20 | saves, deletes and shares per key per minute |

nginx allows bodies up to 40 MB on `/eventide/api/` for these (the server's own limits above are smaller and checked after the key).

### Shared games are walled off

A shared game is a page someone else made, on the same site as the editor, whose localStorage holds the access key. So `GET /play/<id>` (on the live site `/eventide/play/<id>`, a second nginx location in `nginx-location.conf`, no key needed) serves it with:

```
Content-Security-Policy: sandbox allow-scripts allow-pointer-lock
X-Robots-Tag: noindex, nofollow
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

The `sandbox` policy without `allow-same-origin` runs the page in an opaque origin: its scripts run, but `localStorage`, `indexedDB` and cookies of the editor's origin are out of reach (they throw or are empty), and it cannot script the editor's windows. The game player keeps nothing in storage, so games run normally. The page also gets `<meta name="robots" content="noindex, nofollow">`. An unknown or unshared id gets a short 404 page with the same headers. To check a link: `curl -sI <link>` shows the headers, and in a browser `origin` on the game page is `"null"`.
