import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTeamPresetsFromStorage,
  pageIdFromWikiUrl,
  isWikiShortLink,
  isRelativeWikiPath,
  resolveTeamPresetsAbsoluteUrl,
  resolveTeamPresetsPageId,
  fetchTeamPresets,
  DEFAULT_TEAM_PRESETS_PAGE_URL,
  CONFLUENCE_ORIGIN_REQUIRED_MSG,
} from '../lib/team-presets.js';
import { readJSON } from './helpers.js';

const DEMO = 'https://demo-team.atlassian.net';

test('pageIdFromWikiUrl', () => {
  assert.equal(pageIdFromWikiUrl('100001'), '100001');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/doc'), '100001');
  assert.equal(pageIdFromWikiUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/edit-v2/100002'), '100002');
  assert.equal(pageIdFromWikiUrl('/wiki/x/abc'), null);
});

test('isWikiShortLink and isRelativeWikiPath', () => {
  assert.equal(isWikiShortLink(DEFAULT_TEAM_PRESETS_PAGE_URL), true);
  assert.equal(isRelativeWikiPath(DEFAULT_TEAM_PRESETS_PAGE_URL), true);
  assert.equal(isWikiShortLink(`${DEMO}/wiki/spaces/X/pages/1/x`), false);
});

test('resolveTeamPresetsAbsoluteUrl', () => {
  assert.equal(
    resolveTeamPresetsAbsoluteUrl('/wiki/x/awBEb', DEMO),
    `${DEMO}/wiki/x/awBEb`,
  );
  assert.throws(
    () => resolveTeamPresetsAbsoluteUrl('/wiki/x/awBEb', ''),
    (e) => e.message === CONFLUENCE_ORIGIN_REQUIRED_MSG,
  );
  const full = 'https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/p';
  assert.equal(resolveTeamPresetsAbsoluteUrl(full, DEMO), full);
});

test('resolveTeamPresetsPageId follows short link redirect', async () => {
  const client = {
    followWikiUrl: async () => `${DEMO}/wiki/spaces/ENG/pages/100088/Team+presets`,
  };
  const id = await resolveTeamPresetsPageId(`${DEMO}/wiki/x/demo`, client);
  assert.equal(id, '100088');
});

test('resolveTeamPresetsPageId uses /pages/ id directly', async () => {
  const url = 'https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/doc';
  const id = await resolveTeamPresetsPageId(url, {});
  assert.equal(id, '100001');
});

test('fetchTeamPresets resolves relative path with origin', async () => {
  const doc = readJSON('team-presets.json');
  const html = `<code>${JSON.stringify(doc)}</code>`;
  let gotPath = '';
  const client = {
    base: DEMO,
    followWikiUrl: async () => `${DEMO}/wiki/spaces/ENG/pages/100088/x`,
    get: async (path) => {
      gotPath = path;
      return { body: { storage: { value: html } } };
    },
  };
  const list = await fetchTeamPresets(client, DEFAULT_TEAM_PRESETS_PAGE_URL, { confluenceOrigin: DEMO });
  assert.equal(gotPath, '/wiki/api/v2/pages/100088');
  assert.equal(list.length, 2);
});

test('parseTeamPresetsFromStorage reads JSON from code block', () => {
  const doc = readJSON('team-presets.json');
  const html = `<pre><code class="language-json">${JSON.stringify(doc)}</code></pre>`;
  const list = parseTeamPresetsFromStorage(html);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'falcon');
});