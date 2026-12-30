import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSyncMessage, pickSyncCommit, pickRelease, normalizeVersion, fetchAutofill, folderFor } from '../lib/autofill.js';
import { commitsFromJson, commitsFromAtom, releasesFromJson, releasesFromAtom, createGitHub } from '../lib/github.js';
import { planFill, applyFillSelection, classifyRow, pageIdFromUrl, rdEndFromDoc, rowsOnPage, findDeploymentTable } from '../lib/filldevs.js';
import { readJSON, readText, firstDiff } from './helpers.js';

const data = readJSON('github/data.json');
const falcon = readJSON('team-presets.json').presets.find((p) => p.id === 'falcon').config;
const commitsOf = (folder) => (data.commits[folder] || []).map(([sha, message, date]) => ({
  sha, message, date, url: `https://github.com/example-org/strings-repo/commit/${sha}`,
}));
const releasesOf = (repo) => (data.releases[repo] || []).map(([tag, draft, prerelease]) => ({
  tag, draft, prerelease, latest: false, url: `https://github.com/${repo}/releases/tag/${tag}`, published_at: null,
}));
const fakeGh = {
  mode: 'fixture',
  listCommits: async (repo, branch, path) => commitsOf(path.replace(/^CIT\//, '')),
  listReleases: async (repo) => releasesOf(repo),
  listFolders: async () => data.cit_folders,
};

test('sync message parser', () => {
  assert.deepEqual(parseSyncMessage('sync CIT/game-b-alt/20260102-2 from S3'), { folder: 'game-b-alt', version: '20260102-2' });
  assert.deepEqual(parseSyncMessage('  SYNC   cit / shared / 20260103-3   from s3', 'CIT', 'shared'), { folder: 'shared', version: '20260103-3' });
  assert.equal(parseSyncMessage('sync QAT/shared/20260103-3 from S3', 'CIT'), null);
  assert.equal(parseSyncMessage('Merge pull request #12', 'CIT'), null);
});

test('folder mapping', () => {
  assert.equal(folderFor(falcon, 'game-b-alt'), 'game-b');
  assert.equal(folderFor(falcon, 'game-a'), 'game-a');
  const TEAM = readJSON('team-presets.json').presets;
  for (const p of TEAM) {
    const f = p.config.deployment.translation.folders;
    for (const row of p.config.deployment.translation.rows) {
      if (f[row] !== '') assert.ok(f[row], `${p.id} ${row} mapped`);
    }
  }
});

test('GitHub web parsers on public fixture shapes', () => {
  const cj = commitsFromJson(readJSON('github/commits-spoon.json'));
  assert.ok(cj.length >= 1);
  const ca = commitsFromAtom(readText('github/commits-path.atom'));
  assert.ok(ca.length >= 1);
  const rj = releasesFromJson(readJSON('github/releases-cli.json'), 'cli/cli');
  assert.ok(rj.length >= 1);
});

test('createGitHub session and token modes', async () => {
  const transport = async (url, accept) => ({
    status: 200, ok: true, text: readText('github/commits-path.atom'), url, contentType: 'application/atom+xml',
  });
  const gh = await createGitHub({ mode: 'session', transport });
  assert.ok((await gh.listCommits('example-org/strings-repo', 'main', 'CIT/game-a')).length >= 1);
  const fetchFn = async (url, init) => ({
    status: 200, ok: true, text: async () => JSON.stringify([{ sha: 'abc', html_url: 'https://github.com/x/commit/abc', commit: { message: 'sync CIT/shared/20260103-3 from S3', committer: { date: '2026-01-03T10:00:00Z' } } }]),
  });
  const ghT = await createGitHub({ mode: 'token', token: 't0k', fetchFn });
  const l = await ghT.listCommits('example-org/strings-repo', 'main', 'CIT/shared', 20);
  assert.match(l[0].message, /20260103-3/);
});

test('autofill translation and FE rows', async () => {
  const af = await fetchAutofill(fakeGh, falcon, { translation: true, fe: true });
  assert.equal(af.translation['game-a'].version, '20260101-1');
  assert.equal(af.translation['game-b'].version, '20260102-2');
  assert.equal(af.fe['game-a-web'].version, '3.1.0');
});

test('Fill Devs Part plan on synthetic ADF page', async () => {
  const pageAdf = JSON.parse(JSON.stringify(readJSON('fill-page.adf.json')));
  const ti = findDeploymentTable(pageAdf);
  const rows = pageAdf.content[ti].content;
  for (let i = 1; i < rows.length; i++) {
    const label = rows[i].content[0];
    if (JSON.stringify(label).includes('Translation')) rows[i].content[1].content = [{ type: 'paragraph' }];
  }
  const af = await fetchAutofill(fakeGh, falcon, { translation: true, fe: true });
  const plan = planFill(pageAdf, falcon, { autofill: af });
  assert.ok(plan.changes.some((c) => c.row.startsWith('Translation ')));
  const ids = plan.changes.filter((c) => c.selected).map((c) => c.id);
  const applied = applyFillSelection(pageAdf, plan, ids);
  assert.equal(planFill(applied, falcon, { autofill: af }).changes.length, 0);
});

test('row classification and page helpers', () => {
  assert.deepEqual(classifyRow('Translation game-a', falcon), { kind: 'translation', name: 'game-a' });
  const hawk = readJSON('team-presets.json').presets.find((p) => p.id === 'hawk').config;
  assert.deepEqual(classifyRow('shared', hawk), { kind: 'translation', name: 'shared' });
  const page = readJSON('fill-page.adf.json');
  assert.ok(rdEndFromDoc(page));
  assert.ok(rowsOnPage(page, falcon).translation.length >= 1);
  assert.equal(pageIdFromUrl('https://demo-team.atlassian.net/wiki/spaces/ENG/pages/edit-v2/100102'), '100102');
});