import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAutofill } from '../lib/autofill.js';
import {
  planFill, applyFillSelection, defaultFillSelected, findDeploymentTable, adfText,
} from '../lib/filldevs.js';
import { readJSON } from './helpers.js';

const falcon = readJSON('team-presets.json').presets.find((p) => p.id === 'falcon').config;
const data = readJSON('github/data.json');

const fakeGh = {
  mode: 'fixture',
  listCommits: async (repo, branch, path) => (data.commits[path.replace(/^CIT\//, '')] || []).map(([sha, message, date]) => ({
    sha, message, date, url: `https://github.com/example-org/strings-repo/commit/${sha}`,
  })),
  listReleases: async (repo) => (data.releases[repo] || []).map(([tag, draft, prerelease]) => ({
    tag, draft, prerelease, latest: false, url: `https://github.com/${repo}/releases/tag/${tag}`, published_at: null,
  })),
  listFolders: async () => data.cit_folders,
};

function devCellJson(doc, rowContains) {
  const ti = findDeploymentTable(doc);
  const table = doc.content[ti];
  for (const row of (table.content || []).slice(1)) {
    const label = adfText(row.content[0]);
    if (!label.includes(rowContains)) continue;
    return JSON.stringify(row.content[1].content);
  }
  return null;
}

test('defaultFillSelected: empty, older semver, notes, newer/equal', () => {
  const empty = [{ type: 'paragraph' }];
  assert.equal(defaultFillSelected('fe', '', '3.1.0', empty), true);
  assert.equal(defaultFillSelected('fe', '3.0.0', '3.1.0', [{ type: 'paragraph', content: [{ type: 'text', text: '3.0.0' }] }]), true);
  assert.equal(defaultFillSelected('fe', '3.1.0', '3.1.0', [{ type: 'paragraph', content: [{ type: 'text', text: '3.1.0' }] }]), false);
  assert.equal(defaultFillSelected('fe', '3.2.0', '3.1.0', [{ type: 'paragraph', content: [{ type: 'text', text: '3.2.0' }] }]), false);
  assert.equal(defaultFillSelected('fe', 'Feature Freeze window', '3.1.0', [{ type: 'paragraph', content: [{ type: 'text', text: 'Feature Freeze' }] }]), false);
  assert.equal(defaultFillSelected('translation', '', '20260101-1', empty), true);
  assert.equal(defaultFillSelected('translation', '20260101-0', '20260101-1', [{ type: 'paragraph', content: [{ type: 'text', text: '20260101-0' }] }]), true);
});

test('planFill lists every GitHub difference with default ticks', async () => {
  const page = JSON.parse(JSON.stringify(readJSON('fill-page.adf.json')));
  const af = await fetchAutofill(fakeGh, falcon, { translation: true, fe: true });
  const plan = planFill(page, falcon, { autofill: af });
  const feA = plan.changes.find((c) => c.row.includes('game-a-web'));
  const feB = plan.changes.find((c) => c.row.includes('game-b-web'));
  assert.ok(feA, 'FE game-a-web should differ (3.0.0 vs 3.1.0)');
  assert.equal(feA.before, '3.0.0');
  assert.equal(feA.after, '3.1.0');
  assert.equal(feA.selected, true);
  assert.ok(feB, 'empty FE row should differ');
  assert.equal(feB.selected, true);
  assert.ok(plan.changes.some((c) => c.row.startsWith('Translation ')));
  for (const c of plan.changes) {
    if (c.kind === 'translation' && !c.before) assert.equal(c.selected, true);
  }
});

test('planFill: non-version note and newer tag stay unticked', async () => {
  const page = JSON.parse(JSON.stringify(readJSON('fill-page.adf.json')));
  const ti = findDeploymentTable(page);
  const rows = page.content[ti].content;
  const feRow = rows.find((r) => adfText(r.content[0]).includes('game-a-web'));
  feRow.content[1].content = [{ type: 'paragraph', content: [{ type: 'text', text: 'Feature Freeze (no deploy)' }] }];
  const af = await fetchAutofill(fakeGh, falcon, { translation: true, fe: true });
  let plan = planFill(page, falcon, { autofill: af });
  const note = plan.changes.find((c) => c.row.includes('game-a-web'));
  assert.ok(note);
  assert.equal(note.selected, false);

  feRow.content[1].content = [{ type: 'paragraph', content: [{ type: 'text', text: '3.2.0' }] }];
  plan = planFill(page, falcon, { autofill: af });
  assert.equal(plan.changes.find((c) => c.row.includes('game-a-web')).selected, false);
});

test('applyFillSelection only updates ticked rows; second plan is clean', async () => {
  const page = JSON.parse(JSON.stringify(readJSON('fill-page.adf.json')));
  const af = await fetchAutofill(fakeGh, falcon, { translation: true, fe: true });
  const beforeFeA = devCellJson(page, 'game-a-web');
  const plan = planFill(page, falcon, { autofill: af });
  const onlyFeB = plan.changes.find((c) => c.row.includes('game-b-web')).id;
  const out = applyFillSelection(page, plan, [onlyFeB]);
  assert.equal(devCellJson(out, 'game-a-web'), beforeFeA);
  assert.notEqual(devCellJson(out, 'game-b-web'), devCellJson(page, 'game-b-web'));

  const allIds = plan.changes.map((c) => c.id);
  const done = applyFillSelection(page, plan, allIds);
  assert.equal(planFill(done, falcon, { autofill: af }).changes.length, 0);
});