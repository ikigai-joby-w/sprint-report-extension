// Collect a report snapshot from Jira / Confluence — port of sprint_report/collect.py
// (GitHub release / Tolgee lookups are not ported: FE / Translation cells are left to the devs).
import { localDate, nowIso, addDays, qaWindow } from './dates.js';
import { parseQat, parseDeploymentTable, parseQaDeviceGame, bugKeysIn } from './parse.js';
import { reportTitle } from './render.js';
import { plainText } from './adf.js';

const TZ_DEFAULT = 'Asia/Taipei';

// ------------------------------------------------------------- Jira lookups
export async function listLgProjects(client) {
  const out = []; let startAt = 0;
  for (;;) {
    const d = await client.get('/rest/api/3/project/search', { query: 'LG', startAt, maxResults: 50 });
    for (const p of d.values || []) if (/^LG/i.test(p.key)) out.push({ key: p.key, name: p.name, id: p.id });
    if (d.isLast || !(d.values || []).length) break;
    startAt += d.values.length;
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export async function listBoards(client, projectKey) {
  const out = []; let startAt = 0;
  for (;;) {
    const d = await client.get('/rest/agile/1.0/board', { projectKeyOrId: projectKey, startAt, maxResults: 50 });
    for (const b of d.values || []) out.push({ id: b.id, name: b.name, type: b.type, projectKey });
    if (d.isLast !== false || !(d.values || []).length) break;
    startAt += d.values.length;
  }
  return out;
}

export async function listSprints(client, boardId, states = 'active,closed,future') {
  const out = []; let startAt = 0;
  for (;;) {
    const d = await client.get(`/rest/agile/1.0/board/${boardId}/sprint`, { state: states, startAt, maxResults: 50 });
    out.push(...(d.values || []));
    if (d.isLast !== false || !(d.values || []).length) break;
    startAt += d.values.length;
  }
  return out;
}

/** Sprint number from its name using the template ("Slot T2 Sprint {n}" -> 26). */
export function sprintNumber(name, template) {
  if (template && template.includes('{n}')) {
    const esc = template.split('{n}').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const m = new RegExp(`^\\s*${esc[0]}(\\d+)${esc[1] || ''}\\s*$`, 'i').exec(name);
    if (m) return Number(m[1]);
  }
  const m = /(\d+)\s*$/.exec(name || '');
  return m ? Number(m[1]) : null;
}

/** Sprints for the picker: matching the template first, newest first; default = latest active, else latest closed. */
export function sprintChoices(sprints, template) {
  const list = sprints.map((s) => ({ ...s, number: sprintNumber(s.name, template),
    matches: template ? sprintNumber(s.name, template) !== null && new RegExp(template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{n\\}', '\\d+'), 'i').test(s.name) : true }));
  list.sort((a, b) => (b.matches - a.matches) || String(b.startDate || '').localeCompare(String(a.startDate || '')) || b.id - a.id);
  const pool = list.filter((s) => s.matches && s.startDate);
  const active = pool.filter((s) => s.state === 'active');
  const closed = pool.filter((s) => s.state === 'closed');
  const def = active[0] || closed[0] || list[0] || null;
  return { list, defaultId: def ? def.id : null };
}

export async function jql(client, query, fields) {
  const out = []; let token = null;
  for (;;) {
    const body = { jql: query, fields, maxResults: 100 };
    if (token) body.nextPageToken = token;
    const d = await client.post('/rest/api/3/search/jql', body);
    out.push(...(d.issues || []));
    token = d.nextPageToken;
    if (!token || d.isLast) break;
  }
  return out;
}

export function issueRow(it) {
  const f = it.fields || {};
  const par = f.parent || {};
  return { key: it.key, summary: f.summary, status: (f.status || {}).name,
    status_category: ((f.status || {}).statusCategory || {}).key || '',
    issuetype: (f.issuetype || {}).name, epic: (par.fields || {}).summary || null,
    priority: (f.priority || {}).name || null, reporter: (f.reporter || {}).displayName || null, created: f.created || null };
}

export function finishedAsOfJql(cfg, sprintId, asOf) {
  const projects = cfg.jira.projects.join(', ');
  const sts = cfg.jira.finished_statuses.map((x) => `"${x}"`).join(', ');
  return `project in (${projects}) AND sprint = ${sprintId} AND status WAS IN (${sts}) ON "${asOf}"`;
}

export function bugJql(cfg, bfrom, bto) {
  const projects = cfg.jira.projects.join(', ');
  const ids = (cfg.bugs.reporters || []).filter((r) => r.account_id).map((r) => `"${r.account_id}"`).join(', ');
  const toExcl = addDays(bto, 1);
  return `project in (${projects}) AND issuetype = ${cfg.bugs.issue_type || 'Bug'} `
    + `AND created >= "${bfrom}" AND created < "${toExcl}"` + (ids ? ` AND reporter in (${ids})` : '');
}

// -------------------------------------------------------- Confluence lookups
export async function cql(client, query, limit = 25) {
  const d = await client.get('/wiki/rest/api/content/search', { cql: query, limit });
  return d.results || [];
}
export async function storage(client, pageId) {
  const d = await client.get(`/wiki/api/v2/pages/${pageId}`, { 'body-format': 'storage' });
  return ((d.body || {}).storage || {}).value || '';
}
export async function spaceId(client, key) {
  const d = await client.get('/wiki/api/v2/spaces', { keys: key, limit: 1 });
  const s = (d.results || [])[0];
  if (!s) throw new Error(`Confluence space ${key} not found or not visible to you`);
  return s.id;
}
const cqlStr = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * collect(client, cfg, sprint, {bugFrom, bugTo, asOf, timeZone}, progress) -> snapshot
 * sprint: a Jira Agile sprint object ({id, name, state, startDate, endDate}).
 */
export async function collect(client, cfg, sprint, opts = {}, progress = () => {}) {
  const tz = opts.timeZone || cfg.time_zone || TZ_DEFAULT;
  const conf = cfg.confluence; const j = cfg.jira;
  const n = sprintNumber(sprint.name, j.sprint_name_template);
  if (!sprint.startDate || !sprint.endDate) throw new Error(`Sprint ${sprint.name} has no start/end dates yet`);
  const sp = { id: sprint.id, name: sprint.name, number: n, state: sprint.state,
    start: localDate(sprint.startDate, tz), end: localDate(sprint.endDate, tz) };
  const projects = j.projects.join(', ');
  const fields = ['summary', 'status', 'issuetype', 'parent', 'priority', 'reporter', 'created'];
  progress(`Jira: tickets in ${sp.name} (${projects})…`);
  const raw = await jql(client, `project in (${projects}) AND sprint = ${sp.id} ORDER BY Rank ASC`, fields);
  const issues = raw.map((i, k) => ({ ...issueRow(i), rank: k }));
  let statusAsOf = null;
  if (opts.asOf) {
    const q = finishedAsOfJql(cfg, sp.id, opts.asOf);
    progress(`Jira: statuses as of ${opts.asOf}…`);
    statusAsOf = { at: opts.asOf, jql: q, finished_keys: (await jql(client, q, ['status'])).map((i) => i.key).sort() };
  }
  const [qs, qe] = qaWindow(sp.end, cfg.schedule);
  const bfrom = opts.bugFrom || qs; const bto = opts.bugTo || qe;
  const bq = bugJql(cfg, bfrom, bto);
  progress(`Jira: bugs created ${bfrom} → ${bto}…`);
  const excl = new Set((cfg.bugs.exclude_reporters || []).map((x) => x.toLowerCase()));
  const bugs = (await jql(client, bq, fields)).map(issueRow).filter((b) => !excl.has((b.reporter || '').toLowerCase()));

  progress('Confluence: Back End weekly QAT page…');
  const weeks = parseQat(await storage(client, conf.qat_page_id));

  const prevTitle = reportTitle(cfg, n - 1);
  progress(`Confluence: previous report "${prevTitle}"…`);
  let prev = {};
  const res = await cql(client, `type = page AND space = "${cqlStr(conf.space_key)}" AND title = "${cqlStr(prevTitle)}"`, 5);
  if (res.length) {
    const pid = res[0].id;
    const body = await storage(client, pid);
    prev = { title: prevTitle, page_id: pid, url: `${client.base}/wiki/spaces/${conf.space_key}/pages/${pid}`,
      deployment: parseDeploymentTable(body), qa_device_game: parseQaDeviceGame(body), bug_keys: bugKeysIn(body) };
  }
  return {
    generated_at: nowIso(tz), sprint: sp, issues, bugs,
    ...(statusAsOf ? { status_as_of: statusAsOf } : {}),
    bug_window: { from: bfrom, to: bto, jql: bq },
    qat_weeks: weeks, previous_report: prev, releases: {}, tolgee: {}, github_reachable: null,
  };
}

// ------------------------------------------- live Deployment table from ADF
/** Map label -> {dev_adf, qa_adf, note_adf, dev, qa, note} from an existing page's ADF. */
export function liveDeploymentFromAdf(docNode) {
  const content = (docNode && docNode.content) || [];
  let idx = -1;
  content.forEach((n, i) => {
    if (n.type === 'paragraph' && plainText(n).trim() === 'Deployment Information') idx = i;
  });
  let tableNode = null;
  if (idx >= 0) tableNode = content.slice(idx + 1).find((n) => n.type === 'table');
  if (!tableNode) {
    tableNode = content.filter((n) => n.type === 'table')
      .find((t) => /repository/i.test(plainText((t.content || [])[0] || {})) && /dev sprint/i.test(plainText((t.content || [])[0] || {})));
  }
  const out = {};
  if (!tableNode) return out;
  for (const r of tableNode.content || []) {
    const cells = r.content || [];
    if (cells.length < 2) continue;
    const label = plainText(cells[0]).split(/\s+/).filter(Boolean).join(' ');
    if (!label || label.toLowerCase().startsWith('repository')) continue;
    const rec = {};
    ['dev', 'qa', 'note'].forEach((f, k) => {
      const c = cells[k + 1];
      rec[`${f}_adf`] = c ? (c.content || []) : [];
      rec[f] = c ? plainText(c).trim() : '';
    });
    out[label] = rec;
  }
  return out;
}

/** QAT weeks + sprint dates of an existing report, for the BE QAT cell of "Fill Devs Part". */
export async function qatWeeks(client, cfg) {
  return parseQat(await storage(client, cfg.confluence.qat_page_id));
}
