import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTeamPresetsFromStorage, pageIdFromWikiUrl } from '../lib/team-presets.js';
import { readJSON } from './helpers.js';

test('pageIdFromWikiUrl', () => {
  assert.equal(pageIdFromWikiUrl('100001'), '100001');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/doc'), '100001');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/edit-v2/100002'), '100002');
});

test('parseTeamPresetsFromStorage reads JSON from code block', () => {
  const doc = readJSON('team-presets.json');
  const html = `<pre><code class="language-json">${JSON.stringify(doc)}</code></pre>`;
  const list = parseTeamPresetsFromStorage(html);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'falcon');
});