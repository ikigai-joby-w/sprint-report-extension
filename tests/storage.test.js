import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

function area(quota) {
  const data = {};
  return {
    data,
    async get(k) { if (k === null) return { ...data }; return k in data ? { [k]: data[k] } : {}; },
    async set(o) {
      for (const [k, v] of Object.entries(o)) {
        if (quota && JSON.stringify(v).length + k.length > quota) throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
        data[k] = JSON.parse(JSON.stringify(v));
      }
    },
    async remove(k) { delete data[k]; },
  };
}
globalThis.chrome = { storage: { sync: area(8192), local: area(0) } };

const teamDoc = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/team-presets.json'), 'utf8'));
const S = await import('../lib/storage.js');
S.__setTeamPresetsForTests(teamDoc.presets);

test('team presets URL default and override', async () => {
  const { DEFAULT_TEAM_PRESETS_PAGE_URL, getTeamPresetsPageUrl, getTeamPresetsPageUrlOverride, setTeamPresetsPageUrl } = S;
  assert.equal(await getTeamPresetsPageUrlOverride(), '');
  assert.equal(await getTeamPresetsPageUrl(), DEFAULT_TEAM_PRESETS_PAGE_URL);
  const custom = 'https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100001/p';
  await setTeamPresetsPageUrl(custom);
  assert.equal(await getTeamPresetsPageUrlOverride(), custom);
  assert.equal(await getTeamPresetsPageUrl(), custom);
  await setTeamPresetsPageUrl('');
  assert.equal(await getTeamPresetsPageUrl(), DEFAULT_TEAM_PRESETS_PAGE_URL);
});

test('presets: team + save / load / delete / export-import', async () => {
  let list = await S.loadPresets();
  assert.deepEqual(list.map((p) => p.id), ['falcon', 'hawk']);
  const f = list[0]; f.params.title_prefix = '[Test]';
  await S.savePreset(f);
  list = await S.loadPresets();
  assert.equal(list[0].overridden, true);
  const custom = { ...JSON.parse(JSON.stringify(list[1])), id: 'custom-x', name: 'Mine', team: false };
  await S.savePreset(custom);
  await S.deletePreset('custom-x'); await S.deletePreset('falcon');
  list = await S.loadPresets();
  assert.equal(list[0].params.title_prefix, '[QA]');
  assert.ok(!list[0].overridden);
  const text = S.exportJson(list);
  assert.ok(S.parseImport(text).length >= 1);
});