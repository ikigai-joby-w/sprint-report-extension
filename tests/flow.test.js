import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../lib/api.js';
import { collect } from '../lib/collect.js';
import { saveDraft } from '../lib/publish.js';
import { build } from '../lib/render.js';
import { readJSON, readText } from './helpers.js';
import { resolveTargetPage, readPageForFill, saveFilledPage } from '../lib/publish.js';
import { planFill, applyFillSelection, findDeploymentTable } from '../lib/filldevs.js';
import { fetchAutofill } from '../lib/autofill.js';

const cfg = readJSON('falcon.config.json');
const snap = readJSON('falcon-snapshot.json');
const BASE = 'https://demo-team.atlassian.net';
const BOARD_ID = cfg.jira.boards[0].id;
const QAT_PAGE = cfg.confluence.qat_page_id;
const FOLDER_ID = cfg.confluence.parent_folder_id;
const SPACE_ID = '100010';
const SPACE_KEY = cfg.confluence.space_key;

function fakeSite({ pages = [], failParentFolder = false } = {}) {
  const calls = []; let nextId = 9000;
  const store = new Map(pages.map((p) => [p.id, p]));
  const json = (status, obj) => ({ status, ok: status < 400, text: JSON.stringify(obj) });
  async function transport(url, method, body, write) {
    const u = new URL(url); const q = u.searchParams; const path = u.pathname;
    calls.push({ method, path, query: Object.fromEntries(q), body, write });
    if (path === `/rest/agile/1.0/board/${BOARD_ID}/sprint`) return json(200, { isLast: true, values: [] });
    if (path === '/rest/api/3/search/jql') {
      if (body.jql.includes('issuetype = Bug')) {
        return json(200, { issues: [{ key: 'XX99-999', fields: { summary: 'bug', status: { name: 'Open', statusCategory: { key: 'new' } }, issuetype: { name: 'Bug' }, priority: { name: 'High' }, reporter: { displayName: 'Alice Example' } } }] });
      }
      if (body.jql.includes('WAS IN')) return json(200, { issues: [{ key: 'XX99-1' }] });
      if (!body.nextPageToken) {
        return json(200, { issues: [{ key: 'XX99-1', fields: { summary: 'a', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, issuetype: { name: 'Task' }, parent: { fields: { summary: '[Game B] Base' } } } }], nextPageToken: 't2' });
      }
      return json(200, { issues: [{ key: 'XX99-2', fields: { summary: 'b', status: { name: 'PASSED', statusCategory: { key: 'done' } }, issuetype: { name: 'Task' } } }], isLast: true });
    }
    if (path === `/wiki/api/v2/pages/${QAT_PAGE}`) return json(200, { id: QAT_PAGE, body: { storage: { value: readText('qat-table.html') } } });
    if (path === '/wiki/rest/api/content/search') {
      const cql = q.get('cql');
      const hits = [...store.values()].filter((p) => p.status === 'current' && cql.includes(`title = "${p.title.replace(/"/g, '\\"')}"`));
      return json(200, { results: hits.map((p) => ({ id: p.id, title: p.title, status: 'current' })) });
    }
    if (path === '/wiki/api/v2/spaces') return json(200, { results: [{ id: SPACE_ID, key: SPACE_KEY }] });
    if (path === '/wiki/api/v2/pages' && method === 'GET') {
      const st = q.getAll('status');
      return json(200, { results: [...store.values()].filter((p) => p.title === q.get('title') && st.includes(p.status)).map((p) => ({ id: p.id, title: p.title, status: p.status })) });
    }
    if (path === '/wiki/api/v2/pages' && method === 'POST') {
      if (failParentFolder) return json(400, { message: 'bad parent' });
      const id = String(nextId++);
      const p = { id, title: body.title, status: body.status, parentId: body.parentId, version: 1, adf: JSON.parse(body.body.value) };
      store.set(id, p);
      return json(200, { id, status: p.status, version: { number: 1 }, _links: { base: `${BASE}/wiki`, editui: `/pages/resumedraft.action?draftId=${id}` } });
    }
    const m = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(path);
    if (m) {
      const p = store.get(m[1]);
      if (!p) return json(404, { message: 'not found' });
      if (method === 'GET') {
        const src = q.get('get-draft') === 'true' && p.draftAdf ? p.draftAdf : p.adf;
        return json(200, { id: p.id, title: p.title, status: p.status, version: { number: p.version },
          ...(q.get('body-format') === 'storage' ? { body: { storage: { value: p.storage || '' } } } : {}),
          ...(q.get('body-format') === 'atlas_doc_format' ? { body: { atlas_doc_format: { value: JSON.stringify(src) } } } : {}) });
      }
      if (method === 'PUT') {
        if (body.status === 'current') { p.adf = JSON.parse(body.body.value); p.status = 'current'; p.version = body.version.number; }
        else { p.draftAdf = JSON.parse(body.body.value); if (p.status === 'draft') p.adf = p.draftAdf; }
        return json(200, { id: p.id, status: body.status, version: body.version });
      }
    }
    return json(404, { message: `unrouted ${method} ${path}` });
  }
  return { transport, calls, store };
}

const sprint = { id: 5001, name: 'Falcon Sprint 26', state: 'active', startDate: '2026-11-18T02:00:00.000Z', endDate: '2026-12-02T02:00:00.000Z' };

test('collect: snapshot from Jira + Confluence', async () => {
  const prevTitle = 'Team Falcon Sprint 25 Test Report';
  const site = fakeSite({ pages: [{ id: '100101', title: prevTitle, status: 'current', version: 1, storage: readText('prev-report.html') }] });
  const client = createClient(BASE, { transport: site.transport });
  const collected = await collect(client, cfg, sprint, { asOf: '2026-12-01 10:00' });
  assert.equal(collected.sprint.number, 26);
  assert.deepEqual(collected.issues.map((i) => i.key), ['XX99-1', 'XX99-2']);
  assert.equal(collected.bugs[0].key, 'XX99-999');
  assert.deepEqual(collected.status_as_of.finished_keys, ['XX99-1']);
  assert.equal(collected.previous_report.title, prevTitle);
  assert.ok(site.calls.every((c) => c.method === 'GET' || c.path === '/rest/api/3/search/jql'), 'collect only reads');
});

test('saveDraft: POST draft under folder, never publish', async () => {
  const site = fakeSite();
  const client = createClient(BASE, { transport: site.transport });
  const res = await saveDraft(client, cfg, snap, { titlePrefix: '[QA]' });
  assert.equal(res.action, 'created-draft');
  assert.equal(res.title, '[QA] Team Falcon Sprint 26 Test Report');
  const post = site.calls.find((c) => c.method === 'POST' && c.path === '/wiki/api/v2/pages');
  assert.equal(post.body.status, 'draft');
  assert.equal(post.body.parentId, FOLDER_ID);
  assert.equal(post.body.spaceId, SPACE_ID);
  assert.ok(site.calls.filter((c) => c.write).every((c) => c.body.status === 'draft'));
});

test('saveDraft: existing page -> draft only', async () => {
  const title = '[QA] Team Falcon Sprint 26 Test Report';
  const doc = build(snap, cfg, {}).doc;
  const site = fakeSite({ pages: [{ id: '100100', title, status: 'current', version: 2, adf: doc }] });
  const client = createClient(BASE, { transport: site.transport });
  const res = await saveDraft(client, cfg, snap, { titlePrefix: '[QA]' });
  assert.equal(res.action, 'draft-on-published');
  assert.equal(site.calls.find((c) => c.method === 'PUT').body.status, 'draft');
});

test('Fill Devs Part: resolve page, plan fill, save draft only', async () => {
  const pageAdf = readJSON('fill-page.adf.json');
  const pageId = '100102';
  const title = 'Team Falcon Sprint 27 Test Report';
  const site = fakeSite({ pages: [{ id: pageId, title, status: 'current', version: 2, adf: pageAdf }] });
  const client = createClient(BASE, { transport: site.transport });
  const teamCfg = readJSON('team-presets.json').presets.find((p) => p.id === 'falcon').config;
  const id = await resolveTargetPage(client, teamCfg, { titles: [title, `[QA] ${title}`], spaceKey: SPACE_KEY });
  assert.equal(id, pageId);
  const page = await readPageForFill(client, id);
  const ti = findDeploymentTable(page.doc);
  page.doc.content[ti].content[1].content[1].content = [{ type: 'paragraph' }];
  const data = readJSON('github/data.json');
  const fakeGh = {
    listCommits: async (repo, branch, path) => (data.commits[path.replace(/^CIT\//, '')] || []).map(([sha, message, date]) => ({ sha, message, date, url: `https://github.com/example-org/strings-repo/commit/${sha}` })),
    listReleases: async () => [],
    listFolders: async () => data.cit_folders,
  };
  const af = await fetchAutofill(fakeGh, teamCfg, { translation: true, fe: false });
  const plan = planFill(page.doc, teamCfg, { autofill: af });
  assert.ok(plan.changes.length >= 1, `expected fill changes, got: ${plan.changes.map((c) => c.row)}`);
  const doc = applyFillSelection(page.doc, plan, plan.changes.filter((c) => c.selected).map((c) => c.id));
  const res = await saveFilledPage(client, page, doc, { spaceKey: SPACE_KEY });
  assert.equal(res.action, 'draft-on-published');
  assert.equal(site.calls.filter((c) => c.method === 'PUT')[0].body.status, 'draft');
});

test('client: 401 on writes', async () => {
  const seen = [];
  const c = createClient(BASE, { transport: async (url, method, body, write) => { seen.push(write); return { status: 401, ok: false, text: '' }; } });
  await assert.rejects(c.get('/rest/api/3/myself'), /Not signed in/);
  await assert.rejects(c.post('/wiki/api/v2/pages', {}), /Not signed in/);
  assert.deepEqual(seen, [false, true]);
});