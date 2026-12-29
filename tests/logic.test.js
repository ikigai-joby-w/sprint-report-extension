import test from 'node:test';
import assert from 'node:assert/strict';
import { qaWindow, addDays, weekday, localDate } from '../lib/dates.js';
import { groupFor, isFinished, groupIssues, pickQatWeek, build, reportTitle } from '../lib/render.js';
import { parseQat, parseDeploymentTable, parseQaDeviceGame, cellTokens, lastVersion } from '../lib/parse.js';
import { sprintNumber, sprintChoices, bugJql, finishedAsOfJql, liveDeploymentFromAdf } from '../lib/collect.js';
import { validatePreset, genericPreset } from '../lib/presets.js';
import { readJSON, readText, normalize, firstDiff } from './helpers.js';

const TEAM_PRESETS = readJSON('team-presets.json').presets;
const cfg = readJSON('falcon.config.json');
const snap = readJSON('falcon-snapshot.json');
const PAGE = 'https://demo-team.atlassian.net/wiki/spaces/ENG/pages/100100';
const sch = cfg.schedule;

test('dates: QA window = RD end +1 .. +7 rolled to Wednesday', () => {
  assert.deepEqual(qaWindow('2026-12-02', sch), ['2026-12-03', '2026-12-09']);
  assert.deepEqual(qaWindow('2026-11-04', sch), ['2026-11-05', '2026-11-11']);
  assert.deepEqual(qaWindow('2026-12-03', { qa_start_offset_days: 1, qa_end_offset_days: 7, qa_end_weekday: '' }), ['2026-12-04', '2026-12-10']);
  assert.equal(weekday('2026-12-02'), 2);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(localDate('2026-11-17T16:00:00.000Z', 'UTC'), '2026-11-17');
  assert.throws(() => qaWindow('2026-12-02', { ...sch, qa_end_weekday: 'Funday' }));
});

test('grouping: epic prefixes, unmapped groups, Other', () => {
  assert.equal(groupFor('[Game A] Feature', cfg), 'Game A');
  assert.equal(groupFor('[game b] item', cfg), 'Game B');
  assert.equal(groupFor('[Game Z] extra', cfg), 'Game Z');
  assert.equal(groupFor('No bracket epic', cfg), 'Other');
  const { groups, extra } = groupIssues(snap, cfg);
  assert.ok(groups.has('Game A'));
  assert.ok(groups.has('Game B'));
  assert.deepEqual(extra, ['Game Z']);
  const mini = { issues: [{ key: 'X-2', rank: 0, epic: '[Zed] a', status: 'To Do' }, { key: 'X-1', rank: 1, epic: '[11] b', status: 'To Do' }] };
  assert.deepEqual([...groupIssues(mini, { ...cfg, group_display_order: ['Other'], games: [] }).groups.keys()], ['Zed', '11']);
});

test('finished rule: statuses, Done category, as-of keys', () => {
  for (const s of ['PASSED', 'done', 'Cancelled', 'merged']) assert.equal(isFinished({ key: 'A-1', status: s }, cfg), true);
  assert.equal(isFinished({ key: 'A-1', status: 'Ready for QA', status_category: 'done' }, cfg), true);
  assert.equal(isFinished({ key: 'A-1', status: 'In Progress', status_category: 'indeterminate' }, cfg), false);
  const asof = { status_as_of: { finished_keys: ['A-2'] } };
  assert.equal(isFinished({ key: 'A-1', status: 'PASSED' }, cfg, asof), false);
  assert.equal(isFinished({ key: 'A-2', status: 'To Do' }, cfg, asof), true);
  assert.match(finishedAsOfJql(cfg, 42, '2026-12-01 10:00'), /status WAS IN \("PASSED", "Done", "Cancelled", "MERGED"\) ON "2026-12-01 10:00"/);
});

test('QAT parsing and week pick', () => {
  const golden = readJSON('parse-golden.json');
  const weeks = parseQat(readText('qat-table.html'));
  assert.equal(weeks.filter((w) => !w.placeholder).length, golden.qat_weeks.length);
  const w = pickQatWeek(weeks, '2026-12-02');
  assert.equal(w.date, '2026-11-30');
  assert.ok(!w.placeholder);
});

test('previous-report parsing', () => {
  const golden = readJSON('parse-golden.json');
  const dep = parseDeploymentTable(readText('prev-report.html'));
  assert.deepEqual(Object.keys(dep).sort(), golden.prev_deployment_keys.sort());
  assert.equal(parseQaDeviceGame(readText('prev-report.html')), golden.prev_game_device);
  assert.equal(firstDiff(parseDeploymentTable(readText('live-report.html')), parseDeploymentTable(readText('live-report.html'))), null);
  assert.deepEqual(cellTokens('<p>abc <time datetime="2026-11-30" /> <a href="https://x/y">1.2.3</a></p>'),
    [{ type: 'text', text: 'abc ' }, { type: 'date', date: '2026-11-30' }, { type: 'text', text: ' ' }, { type: 'link', href: 'https://x/y', text: '1.2.3' }]);
  assert.equal(lastVersion('a 1.2.0 b 1.3.1'), '1.3.1');
  assert.equal(lastVersion('20260101-1 then 20260102-2', 'tolgee'), '20260102-2');
});

test('build: title, preserved live cells, overwrite', () => {
  const golden = readJSON('render-golden.json');
  const live = parseDeploymentTable(readText('live-report.html'));
  const r = build(snap, cfg, { pageUrl: PAGE, liveDeployment: live, pythonCompat: true });
  assert.equal(reportTitle(cfg, 26, '[QA]'), golden.title);
  assert.equal(r.summary.preserved_deployment.length, golden.preserved_count);
  assert.ok(JSON.stringify(r.doc).includes('Team Falcon'));
  const o = build(snap, cfg, { pageUrl: PAGE, liveDeployment: live, overwriteDeployment: true });
  assert.equal(o.summary.preserved_deployment.length, 0);
});

test('build with review panel and unmapped off', () => {
  const live = parseDeploymentTable(readText('live-report.html'));
  const review = build(snap, { ...cfg, review_panel: true }, { pageUrl: PAGE });
  assert.ok(JSON.stringify(review.doc).includes('review'));
  const prior = readJSON('falcon-snapshot-prior.json');
  const plain = build(prior, cfg, { pageUrl: PAGE, liveDeployment: live });
  assert.ok(JSON.stringify(plain.doc).includes('Game A'));
});

test('live cells read back from ADF are kept verbatim', () => {
  const live = parseDeploymentTable(readText('live-report.html'));
  const doc = build(snap, cfg, { pageUrl: PAGE, liveDeployment: live }).doc;
  const liveAdf = liveDeploymentFromAdf(doc);
  assert.ok(liveAdf['FE game-a-web']);
  const r = build(snap, cfg, { pageUrl: PAGE, liveDeployment: liveAdf, pythonCompat: true });
  assert.ok(r.summary.preserved_deployment.length >= 1);
  const o = build(snap, cfg, { pageUrl: PAGE, liveDeployment: liveAdf, overwriteDeployment: true });
  assert.equal(o.summary.preserved_deployment.length, 0);
});

test('team presets validate and hawk layout differs', () => {
  for (const p of TEAM_PRESETS) assert.deepEqual(validatePreset(p), [], p.id);
  const by = Object.fromEntries(TEAM_PRESETS.map((p) => [p.id, p.config]));
  const hawkDoc = JSON.stringify(build(snap, by.hawk, { pageUrl: PAGE }).doc);
  assert.match(hawkDoc, /Dev Sprint Tag/);
  assert.match(hawkDoc, /Product Roadmap/);
  assert.match(hawkDoc, /Special Deployment Process/);
  assert.doesNotMatch(hawkDoc, /Device tested for one hour/);
  const falconDoc = build(snap, by.falcon, { pageUrl: PAGE }).doc;
  const dep = falconDoc.content.find((n) => n.type === 'table' && /Repository/.test(JSON.stringify(n)));
  assert.ok(dep);
});

test('sprint helpers and bug JQL', () => {
  assert.equal(sprintNumber('Falcon Sprint 26', 'Falcon Sprint {n}'), 26);
  assert.equal(sprintNumber('Hawk Sprint 5', 'Hawk Sprint {n}'), 5);
  const list = [
    { id: 1, name: 'Falcon Sprint 25', state: 'closed', startDate: '2026-11-04T02:00:00Z', endDate: '2026-11-18T02:00:00Z' },
    { id: 2, name: 'Falcon Sprint 26', state: 'active', startDate: '2026-11-18T02:00:00Z', endDate: '2026-12-02T02:00:00Z' },
    { id: 3, name: 'Other naming 9', state: 'active', startDate: '2026-11-20T02:00:00Z', endDate: '2026-12-02T02:00:00Z' },
  ];
  const { defaultId } = sprintChoices(list, 'Falcon Sprint {n}');
  assert.equal(defaultId, 2);
  assert.equal(bugJql(cfg, '2026-12-03', '2026-12-09'), snap.bug_window.jql);
  assert.doesNotMatch(bugJql({ ...cfg, bugs: { ...cfg.bugs, reporters: [] } }, '2026-12-03', '2026-12-09'), /reporter in/);
  const g = genericPreset('XX97', 'Team Kite', { id: 99, name: 'Kite board' });
  assert.ok(validatePreset(g).some((e) => e.includes('confluence.space_key')));
});