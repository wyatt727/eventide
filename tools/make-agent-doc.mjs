// Writes the agent box reference (docs/AGENT-REFERENCE.md, and public/agent-reference.md, which the build copies
// into dist for the server to use as its system prompt) from the registry. Run by `npm run build`; run it alone
// with `npm run agent-doc`. tests/agent.test.mjs fails when the files and the registry disagree.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../src/runtime/index.js';
import { buildAgentReference } from '../src/editor/agent/reference.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version.split('.').slice(0, 2).join('.');
const doc = buildAgentReference(registry, { version });
for (const rel of ['docs/AGENT-REFERENCE.md', 'public/agent-reference.md']) writeFileSync(join(ROOT, rel), doc);
const words = doc.split(/\s+/).length;
// Claude counts about 2.45 characters per token on this doc (JSON and code are dense): measured from the CLI's
// cache_creation_input_tokens on 2026-12-13.
console.log(`agent reference: ${doc.length} characters, ${words} words (about ${Math.round(doc.length / 2.45)} tokens)`);
