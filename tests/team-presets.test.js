import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTeamPresetsFromStorage,
  pageIdFromWikiUrl,
  isWikiShortLink,
  resolveTeamPresetsPageId,
  fetchTeamPresets,
  DEFAULT_TEAM_PRESETS_PAGE_URL,
} from '../lib/team-presets.js';
import { readJSON } from './helpers.js';

test('pageIdFromWikiUrl', () => {
  assert.equal(pageIdFromWikiUrl('100001'), '100001');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/doc'), '100001');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/edit-v2/100002'), '100002');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/x/abc'), null);
});

test('isWikiShortLink', () => {
  assert.equal(isWikiShortLink(DEFAULT_TEAM_PRESETS_PAGE_URL), true);
  assert.equal(isWikiShortLink('https://demo-team.atlassian.net/wiki/spaces/X/pages/1/x'), false);
});

test('resolveTeamPresetsPageId follows short link redirect', async () => {
  const client = {
    followWikiUrl: async () => 'https://ikigaians.atlassian.net/wiki/spaces/RS/pages/1816395883/Team+presets',
  };
  const id = await resolveTeamPresetsPageId(DEFAULT_TEAM_PRESETS_PAGE_URL, client);
  assert.equal(id, '1816395883');
});

test('resolveTeamPresetsPageId uses /pages/ id directly', async () => {
  const url = 'https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/doc';
  const id = await resolveTeamPresetsPageId(url, {});
  assert.equal(id, '100001');
});

test('fetchTeamPresets uses resolved page id', async () => {
  const doc = readJSON('team-presets.json');
  const html = `<code>${JSON.stringify(doc)}</code>`;
  let gotPath = '';
  const client = {
    followWikiUrl: async () => 'https://ikigaians.atlassian.net/wiki/spaces/RS/pages/1816395883/x',
    get: async (path) => {
      gotPath = path;
      return { body: { storage: { value: html } } };
    },
  };
  const list = await fetchTeamPresets(client, DEFAULT_TEAM_PRESETS_PAGE_URL);
  assert.equal(gotPath, '/wiki/api/v2/pages/1816395883');
  assert.equal(list.length, 2);
});

test('parseTeamPresetsFromStorage reads JSON from code block', () => {
  const doc = readJSON('team-presets.json');
  const html = `<pre><code class="language-json">${JSON.stringify(doc)}</code></pre>`;
  const list = parseTeamPresetsFromStorage(html);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'falcon');
});