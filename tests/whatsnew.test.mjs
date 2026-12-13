// The in-app "What's new" list and CHANGELOG.md must say the same thing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WHATS_NEW } from '../src/editor/whats-new.js';

const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('CHANGELOG.md lists every What\'s new item for the current version', () => {
  const latest = WHATS_NEW[0];
  assert.ok(pkg.version.startsWith(latest.version), `${pkg.version} vs ${latest.version}`);
  const section = changelog.split(/^## /m).find((s) => s.startsWith(latest.version));
  assert.ok(section, 'section for the version');
  const lines = section.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  assert.deepEqual(lines, latest.items);
});
