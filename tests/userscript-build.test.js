import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('userscript bundle includes Tampermonkey header and @version from package.json', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const js = readFileSync(join(root, 'userscript/sprint-report.user.js'), 'utf8');
  assert.match(js, /^\/\/ ==UserScript==/);
  assert.match(js, new RegExp(`@version\\s+${pkg.version.replace('.', '\\.')}`));
  assert.match(js, /@match\s+https:\/\/\*\.atlassian\.net\/wiki\/\*/);
  assert.match(js, /GM_xmlhttpRequest/);
});

test('userscript entry re-exports mount and team-presets parser', () => {
  execFileSync('node', ['scripts/build-userscript.mjs', '--check'], { cwd: root, stdio: 'pipe' });
});