// Build the sprint test report (ADF) from a snapshot + team config — port of sprint_report/render.py.
// Extension rendering options (preset-controlled):
//   * cfg.layout / cfg.deployment.headers / .labels / .be_rowspan / .be_date_prefix / .special_process
//     describe the other teams' page layouts.
//   * live Deployment cells can come as ADF (rec.dev_adf ...) from the existing page, kept verbatim.
//   * GitHub fill (FE / Translation versions) is not ported: those cells stay empty / human-filled.
import * as A from './adf.js';
import { qaWindow } from './dates.js';
import { cellFilled, cellTokens } from './parse.js';
import { autofillCell } from './autofill.js';

export const DEFAULT_LAYOUT = {
  sprint_cell: '{name}',            // Basic Information "Sprint" cell: {name} sprint name, {n} number
  roadmap_title: 'Roadmap',
  ref_label: 'Ref: ',               // '' = no board line under "Main Tasks & Bugs - Unfinished:"
  qa_devices: true,                 // "QA comment (Optional)" device table
};
export const DEFAULT_DEP_HEADERS = ['Repository', 'Dev Sprint Hash', 'QA Sprint Hash', 'Note'];
export const DEFAULT_DEP_LABELS = { be: 'BE', fe: 'FE', translation: 'Translation' };
const BRACKET = /^\s*\[([^\]]+)\]/;

export function groupFor(epic, cfg) {
  const e = (epic || '').trim();
  for (const g of cfg.games || []) {
    for (const pref of g.epic_prefixes || []) {
      if (pref && e.toLowerCase().startsWith(pref.toLowerCase())) return g.header;
    }
  }
  const ue = cfg.unmapped_epic_groups || {};
  const m = BRACKET.exec(e);
  if ((ue.enabled ?? true) && m) return m[1].trim();
  return cfg.other_group.header;
}

export function isFinished(it, cfg, snap) {
  const aso = snap && snap.status_as_of;
  if (aso) return new Set(aso.finished_keys || []).has(it.key);
  const finished = new Set((cfg.jira.finished_statuses || []).map((s) => s.toLowerCase()));
  return (it.status_category || '').toLowerCase() === 'done' || finished.has((it.status || '').toLowerCase());
}

function colorOf(header, cfg, extra) {
  for (const g of cfg.games || []) if (g.header === header) return g.color;
  if (extra && extra.includes(header)) {
    const pal = (cfg.unmapped_epic_groups || {}).colors;
    const p = pal && pal.length ? pal : [cfg.other_group.color];
    return p[extra.indexOf(header) % p.length];
  }
  return cfg.other_group.color;
}

const keyNum = (k) => parseInt(String(k).split('-')[1], 10);

/** Latest non-placeholder QAT week dated on/before the RD end. */
export function pickQatWeek(weeks, rdEnd) {
  let best = null;
  for (const w of weeks) {
    if (w.date <= rdEnd && !w.placeholder && (best === null || w.date >= best.date)) best = w;
  }
  return best;
}

/** Unfinished tickets grouped -> Map(header -> issues), plus extra (unmapped) and other lists. */
export function groupIssues(snap, cfg) {
  const otherH = cfg.other_group.header;
  const order = cfg.group_display_order && cfg.group_display_order.length
    ? cfg.group_display_order : [...(cfg.games || []).map((g) => g.header), otherH];
  const groups = new Map(order.filter((h) => h !== otherH).map((h) => [h, []]));
  const extra = []; const other = [];
  const issues = [...(snap.issues || [])];
  const hasRank = issues.every((i) => 'rank' in i);
  issues.sort(hasRank ? (a, b) => a.rank - b.rank : (a, b) => keyNum(a.key) - keyNum(b.key));
  for (const it of issues) {
    if (isFinished(it, cfg, snap)) continue;
    const h = groupFor(it.epic, cfg);
    if (h === otherH) { other.push(it); continue; }
    if (!groups.has(h)) { groups.set(h, []); extra.push(h); }
    groups.get(h).push(it);
  }
  if (other.length) groups.set(otherH, other);
  return { groups, extra, other };
}

function tokensToInlines(tokens) {
  const out = [];
  for (const t of tokens) {
    if (t.type === 'br') out.push(A.br());
    else if (t.type === 'link') out.push(A.link(t.text || t.href || '', t.href || ''));
    else if (t.type === 'date') out.push(A.dateChip(t.date));
    else if (t.text) out.push(t.text);
  }
  return out;
}

const RICH_INLINE = new Set(['date', 'inlineCard', 'mention', 'status', 'emoji', 'mediaInline', 'inlineExtension']);
function adfFilled(blocks) {
  let found = false;
  const walk = (n) => {
    if (found || !n) return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'text' && (n.text || '').trim()) { found = true; return; }
    if (RICH_INLINE.has(n.type) || n.type === 'media' || n.type === 'mediaSingle') { found = true; return; }
    walk(n.content);
  };
  walk(blocks);
  return found;
}
export function recFilled(rec, field) {
  if (!rec) return false;
  if (rec[`${field}_adf`]) return adfFilled(rec[`${field}_adf`]);
  return cellFilled(rec[`${field}_html`] || '') || cellFilled(rec[field] || '');
}

/** Keep a non-empty live Deployment cell unless `force`. Returns a list of block nodes. */
export function liveCell(rec, field, fallback, force) {
  if (force || !rec || !Object.keys(rec).length) return [fallback];
  if (rec[`${field}_adf`]) {
    return adfFilled(rec[`${field}_adf`]) ? JSON.parse(JSON.stringify(rec[`${field}_adf`])) : [fallback];
  }
  const html = rec[`${field}_html`] || '';
  if (cellFilled(html) || cellFilled(rec[field] || '')) return [A.p(...tokensToInlines(cellTokens(html || rec[field] || '')))];
  return [fallback];
}

const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

/**
 * build(snap, cfg, {pageUrl, liveDeployment, overwriteDeployment, pythonCompat}) -> {doc, summary}
 * pythonCompat: use the CLI's review-note wording (tests compare against the Python output).
 */
export function build(snap, cfg, opts = {}) {
  const { pageUrl = null, pythonCompat = false } = opts;
  const sp = snap.sprint;
  const rdStart = sp.start.slice(0, 10); const rdEnd = sp.end.slice(0, 10);
  const [qaStart, qaEnd] = qaWindow(rdEnd, cfg.schedule);
  const conf = cfg.confluence;
  const layout = { ...DEFAULT_LAYOUT, ...(cfg.layout || {}) };
  const anchorName = conf.devs_part_anchor || 'devs-part';
  const pageHref = (pageUrl || '') + `#${anchorName}`;
  const summary = { sprint: sp, qa_sprint: [qaStart, qaEnd] };
  const review = [];
  const blocks = [];

  // ---------------- Unfinished
  const otherH = cfg.other_group.header;
  const { groups, extra, other } = groupIssues(snap, cfg);
  summary.unfinished = Object.fromEntries([...groups].map(([h, v]) => [h, v.map((i) => i.key)]));

  // ---------------- Bugs
  const prev = snap.previous_report || {};
  const prevBugKeys = new Set(prev.bug_keys || []);
  const bugs = [...(snap.bugs || [])].sort((a, b) => keyNum(a.key) - keyNum(b.key));
  const overlap = bugs.filter((b) => prevBugKeys.has(b.key)).map((b) => b.key);
  const bw = snap.bug_window || {};
  summary.bugs = bugs.map((b) => [b.key, b.priority, b.status]);

  // ---------------- versions
  const dep = cfg.deployment;
  const headers = dep.headers && dep.headers.length === 4 ? dep.headers : DEFAULT_DEP_HEADERS;
  const labels = { ...DEFAULT_DEP_LABELS, ...(dep.labels || {}) };
  const overwrite = Boolean(opts.overwriteDeployment || dep.overwrite);
  const live = opts.liveDeployment != null ? opts.liveDeployment : (snap.live_deployment || {});
  const weeks = snap.qat_weeks || [];
  const qaWeek = pickQatWeek(weeks, rdEnd);
  const prevDep = prev.deployment || {};
  const lab = (kind, name) => [labels[kind], name].filter(Boolean).join(' ');
  const beFirst = dep.be_rows[0];
  const bePrevRec = prevDep[lab('be', beFirst)] || {};
  const bePrevDate = bePrevRec.qa_date || bePrevRec.dev_date || null;
  const pendingWeeks = weeks.filter((w) => w.placeholder && qaWeek && qaWeek.date < w.date && w.date <= rdEnd)
    .map((w) => w.date);
  const tbdRows = [];
  if (!qaWeek) tbdRows.push('BE (no QAT week on/before RD end)');
  summary.versions = {
    frontend_filled: false, fe: {}, translation: {},
    be: qaWeek ? { week: qaWeek.date, rgs: qaWeek.eff_rgs, sgs: qaWeek.eff_sgs, promo: qaWeek.eff_promo,
      prev_week: bePrevDate } : null,
    tbd: tbdRows,
  };

  // ---------------- review notes
  const gen = (snap.generated_at || '').slice(0, 16).replace('T', ' ');
  review.push(pythonCompat
    ? `AI-generated draft (${gen} Asia/Taipei) from Jira sprint ${sp.name} (id ${sp.id}), `
      + 'GitHub releases / i18n-tolgee-vc commits and the Back End weekly QAT page. '
      + 'Nothing here is final until a human checks it.'
    : `AI-generated draft (${gen} Asia/Taipei) from Jira sprint ${sp.name} (id ${sp.id}) `
      + 'and the Back End weekly QAT page. Nothing here is final until a human checks it.');
  const nUnf = [...groups.values()].reduce((s, v) => s + v.length, 0);
  review.push(`Row curation: Unfinished lists only the ${nUnf} not-done sprint tickets (Jira status category `
    + `is not Done and status is not ${cfg.jira.finished_statuses.join(', ')})`
    + (snap.status_as_of ? `, statuses as of ${snap.status_as_of.at}` : '')
    + '. Add or drop rows the way you usually curate them.');
  if (extra.length) review.push(`Epic groups not in config (own header, like the QA reports): ${extra.join(', ')}.`);
  if (other.length) {
    review.push(`Other group: ${other.map((i) => `${i.key} (${i.epic || 'no epic'})`).join(', ')}`
      + ' – epic did not map to a game; move or drop.');
  }
  review.push('Notes columns are empty – fill in.');
  review.push("QA results: device table is unticked; its game name is carried over from the previous report.");
  review.push('Roadmap screenshot: placeholder only – paste the current screenshot.');
  review.push("Extension notes: RD/QA dates are the Jira sprint dates as of generation; "
    + "add '>>> date (Extension)' if the sprint is extended.");
  const reporters = (cfg.bugs.reporters || []).map((r) => r.name);
  let bugLine = `Bug window: Bug tickets in ${cfg.jira.projects.join(', ')} created `
    + `${bw.from ?? 'None'} to ${bw.to ?? 'None'} by QA (${reporters.join(', ')}); ${bugs.length} found.`;
  if (bw.note) bugLine += ' ' + bw.note;
  if (overlap.length) bugLine += ` Already listed in the previous report: ${overlap.join(', ')}.`;
  review.push(bugLine);
  review.push(pythonCompat
    ? 'Deployment Information: only the Back End QAT entry is filled; FE / game-history / '
      + 'Translation cells are left empty for the devs (use --fill-frontend to pre-fill them).'
    : 'Deployment Information: only the Back End QAT entry is filled; FE / game-history / '
      + 'Translation cells are left empty for the devs (cells already filled on the page are kept).');
  if (tbdRows.length) review.push(`TBD versions: ${tbdRows.join('; ')}.`);
  if (pendingWeeks.length) {
    review.push(`Back End QAT: week(s) ${pendingWeeks.join(', ')} on/before RD end are still empty on the QAT page; `
      + `used ${qaWeek.date} – re-check.`);
  }
  summary.review = review;
  if (cfg.review_panel) {
    blocks.push(A.panel('note', A.p(A.text('Needs review (AI draft)', A.strong())), A.bullets(...review)));
  }

  // ---------------- Basic Information
  blocks.push(A.p(A.text('Basic Information', A.strong())));
  const cw = [[194], [563]];
  const basic = [
    ['Team', A.p(cfg.team.name)],
    ['Sprint', A.p(fill(layout.sprint_cell, { name: sp.name, n: sp.number }))],
    ['RD Sprint', A.p(A.dateChip(rdStart), ' to ', A.dateChip(rdEnd))],
    ['QA Sprint', A.p(A.dateChip(qaStart), ' to ', A.dateChip(qaEnd))],
    ['Version Tag', A.p(A.link('Deployment Information', pageHref))],
  ];
  const rows = [A.row(A.cell(A.p(A.text('Item', A.strong())), { header: true, colwidth: cw[0] }),
    A.cell(A.p(), { header: true, colwidth: cw[1] }))];
  for (const [k, v] of basic) rows.push(A.row(A.cell(A.p(k), { colwidth: cw[0] }), A.cell(v, { colwidth: cw[1] })));
  blocks.push(A.table(rows), A.p());

  // ---------------- Roadmap
  blocks.push(A.table([
    A.row(A.cell(A.p(layout.roadmap_title, A.br(), 'The timeline may change and may not be updated immediately.',
      A.br(), 'This information is for reference only.'), { header: true })),
    A.row(A.cell([A.p(A.link(conf.roadmap_url, conf.roadmap_url)),
      A.p(A.text('[Roadmap screenshot – paste here]', A.em()))])),
  ]));
  blocks.push(A.p());

  // ---------------- Unfinished table
  const ref = [];
  for (const b of cfg.jira.boards || []) {
    if (!b.url) continue;
    if (ref.length) ref.push(' | ');
    ref.push(A.link(b.name || `Board ${b.id}`, b.url));
  }
  blocks.push(layout.ref_label && ref.length
    ? A.p(A.text('Main Tasks & Bugs - Unfinished:', A.strong()), A.br(), layout.ref_label, ...ref)
    : A.p(A.text('Main Tasks & Bugs - Unfinished:', A.strong())));
  const cw2 = [[371], [389]];
  const trs = [A.row(A.cell(A.p(A.text('Jira Ticket', A.strong())), { header: true, colwidth: cw2[0] }),
    A.cell(A.p(A.text('Note', A.strong())), { header: true, colwidth: cw2[1] }))];
  const jb = cfg.jira.base_url;
  for (const [h, items] of groups) {
    if (!items.length && h === otherH) continue;
    trs.push(A.row(A.cell(A.p(A.text(h, A.strong())), { colspan: 2, background: colorOf(h, cfg, extra),
      colwidth: [...cw2[0], ...cw2[1]] })));
    for (const it of items) {
      trs.push(A.row(A.cell(A.p(A.card(`${jb}/browse/${it.key}`), ' '), { background: '#ffffff', colwidth: cw2[0] }),
        A.cell(A.p(), { background: '#ffffff', colwidth: cw2[1] })));
    }
  }
  blocks.push(A.table(trs, { numberColumn: true }), A.p());

  // ---------------- Bugs table
  blocks.push(A.p(A.text('Bugs Found in Sprint:', A.strong())));
  const brs = [A.row(...['Jira Ticket', 'Priority', 'Note'].map((h) => A.cell(A.p(A.text(h, A.strong())), { header: true })))];
  for (const b of bugs) {
    brs.push(A.row(A.cell(A.p(A.card(`${jb}/browse/${b.key}`), ' ')), A.cell(A.p(b.priority || '')), A.cell(A.p())));
  }
  if (!bugs.length) brs.push(A.row(A.cell(A.p()), A.cell(A.p()), A.cell(A.p())));
  blocks.push(A.table(brs));

  // ---------------- QA device table
  blocks.push(A.p(A.text('QA comment (Optional):', A.strong())));
  const q = cfg.qa_devices || {};
  const game = prev.qa_device_game || q.default_game || '(game TBD)';
  const qHeader = fill(q.header_template || 'Device tested for one hour / {game}', { game });
  summary.qa_device_header = qHeader;
  if (layout.qa_devices && (q.devices || []).length) {
    const qrs = [A.row(...[qHeader, 'Result', 'Test Flow', 'Note'].map((h) => A.cell(A.p(A.text(h, A.strong())), { header: true })))];
    for (const dv of q.devices) {
      qrs.push(A.row(A.cell(A.p(dv)), A.cell(A.tasks('Passed', 'Failed')), A.cell(A.p()),
        A.cell(A.tasks('Real Device', 'Cloud Device'))));
    }
    blocks.push(A.table(qrs));
  }
  blocks.push(A.p());

  // ---------------- Devs Part / Deployment Information
  blocks.push(A.p(A.text('Devs Part ', A.em(), A.bg('#fedec8')), A.anchor(anchorName)));
  blocks.push(A.p(A.text('Deployment Information', A.strong())));
  const cw3 = [[222], [178], [178], [178]];
  const drs = [A.row(...headers.map((h, i) => A.cell(A.p(A.text(h, A.strong())), { header: true, colwidth: cw3[i] })))];
  const qatUrl = conf.qat_page_url;
  const qatLink = (w, d) => {
    const parts = [A.link('Back End weekly QAT version', qatUrl + (w && w.anchor ? `#${w.anchor}` : ''))];
    if (d) parts.push(A.br(), ...(dep.be_date_prefix ? [dep.be_date_prefix] : []), A.dateChip(d));
    return parts;
  };
  const verKey = (name, i) => (/remote/i.test(name) ? 'rgs' : /slot-game-server/i.test(name) ? 'sgs'
    : /promo/i.test(name) ? 'promo' : ['rgs', 'sgs', 'promo'][i]);
  const beLines = (w) => {
    const lines = qatLink(w, w.date);
    if (!(dep.be_show_versions ?? true)) return lines;
    const names = {};
    dep.be_rows.forEach((n, i) => { const k = verKey(n, i); if (k && !(k in names)) names[k] = n; });
    for (const k of ['rgs', 'sgs', 'promo']) {
      if (!(k in names)) continue;
      const own = w[k]; const eff = w[`eff_${k}`];
      const hf = (w.hotfixes || []).filter((h) => h[k]).map((h) => h[k]);
      let val = eff || '?';
      if (own && hf.length) val = `${own} (+hotfix ${hf.join(', ')})`;
      else if (!own && eff) val = `${eff}` + (hf.length ? ' (hotfix)' : ' (no-change)');
      lines.push(A.br(), `${names[k]}: ${val}`);
    }
    return lines;
  };
  const curBe = qaWeek ? A.p(...beLines(qaWeek)) : A.p(A.text('TBD', A.em()));
  const beLive = live[lab('be', beFirst)] || {};
  // Always regenerate the BE QAT Dev cell; keep a non-empty QA / Note from the live page.
  const devBe = [curBe];
  const qaBe = liveCell(beLive, 'qa', A.p(), overwrite);
  const beNote = liveCell(beLive, 'note', A.p(), overwrite);
  const preserved = [];
  const fieldName = { dev: headers[1], qa: headers[2], note: headers[3] };
  const keep = (kind, label, field, fallback, force) => {
    const key = lab(kind, label);
    const rec = live[key] || {};
    if (!force && Object.keys(rec).length && recFilled(rec, field)) preserved.push(`${key} / ${fieldName[field]}`);
    return liveCell(rec, field, fallback, force);
  };
  const n = dep.be_rows.length;
  const spanAll = (dep.be_rowspan || 'all') === 'all';
  dep.be_rows.forEach((name, i) => {
    const cells = [A.cell(A.p(...beLabel(labels.be, name)), { colwidth: cw3[0] })];
    if (i === 0) {
      cells.push(A.cell(devBe, { rowspan: n, colwidth: cw3[1] }));
      cells.push(A.cell(qaBe, { rowspan: spanAll ? n : 1, colwidth: cw3[2] }));
      cells.push(A.cell(beNote, { rowspan: spanAll ? n : 1, colwidth: cw3[3] }));
    } else if (!spanAll) {
      const rec = live[lab('be', name)] || {};
      cells.push(A.cell(liveCell(rec, 'dev', A.p(), overwrite), { colwidth: cw3[2] }));
      cells.push(A.cell(liveCell(rec, 'qa', A.p(), overwrite), { colwidth: cw3[3] }));
    }
    drs.push(A.row(...cells));
  });
  // GitHub auto-fill (extension): FE = latest release, Translation = CIT sync version, both in Dev Sprint Hash.
  // A filled cell on the existing page is kept unless overwrite / overwriteFe / overwriteTranslation is set.
  const af = snap.github_autofill || {};
  const filled = [];
  for (const [kind, list] of [['fe', (dep.fe_rows || []).map((r) => (typeof r === 'string' ? r : r.label))],
    ['translation', (dep.translation && dep.translation.rows) || []]]) {
    const force = overwrite || Boolean(kind === 'fe' ? opts.overwriteFe : opts.overwriteTranslation);
    for (const lb of list) {
      const rec = (af[kind] || {})[lb];
      const auto = rec && rec.version ? autofillCell(rec) : null;
      const devCell = keep(kind, lb, 'dev', auto ? auto[0] : A.p(), force);
      if (auto && devCell === auto[0]) filled.push(`${lab(kind, lb)} = ${rec.version}`);
      drs.push(A.row(A.cell(A.p(...beLabel(labels[kind], lb)), { colwidth: cw3[0] }),
        A.cell(devCell, { colwidth: cw3[1] }),
        A.cell(keep(kind, lb, 'qa', A.p(), overwrite), { colwidth: cw3[2] }),
        A.cell(keep(kind, lb, 'note', A.p(), overwrite), { colwidth: cw3[3] })));
    }
  }
  if (preserved.length) {
    review.push(`Kept non-empty Deployment cells from the existing page: ${preserved.join(', ')}.`);
    summary.review = review;
  }
  summary.preserved_deployment = preserved;
  if (snap.github_autofill) {
    summary.github_filled = filled;
    if (filled.length) review.push(`Filled from GitHub: ${filled.join(', ')}.`);
    for (const w of af.warnings || []) review.push(`GitHub: ${w}`);
    summary.review = review;
  }
  blocks.push(A.table(drs));
  if (dep.special_process) {
    blocks.push(A.p(A.text('Special Deployment Process', A.strong())));
    blocks.push(A.p(A.text('(Deployment Order, Schema Change, Database issue, Redshift issue, Infrastructure etc.)',
      A.textColor('#0747a6'))));
    const hs = ['Item', 'Description', 'Process', 'Person in Charge', 'Note'];
    const sw = [[134], [118], [259], [96], [152]];
    const srs = [A.row(...hs.map((h, i) => A.cell(A.p(A.text(h, A.strong())), { header: true, colwidth: sw[i] })))];
    for (let r = 0; r < 4; r++) srs.push(A.row(...sw.map((w) => A.cell(A.p(), { colwidth: w }))));
    blocks.push(A.table(srs));
  }
  blocks.push(A.p());
  return { doc: A.doc(...blocks), summary };
}

/** "BE<br>name" when the kind label is set, else just the name (alternate layout). */
function beLabel(kindLabel, name) { return kindLabel ? [kindLabel, A.br(), name] : [name]; }

/** The Back End QAT cell content (link + date [+ versions]) the report puts in Dev Sprint Hash. */
export function beQatCell(snap, cfg) {
  const rdEnd = snap.sprint.end.slice(0, 10);
  const w = pickQatWeek(snap.qat_weeks || [], rdEnd);
  if (!w) return null;
  const dep = cfg.deployment; const conf = cfg.confluence;
  const parts = [A.link('Back End weekly QAT version', conf.qat_page_url + (w.anchor ? `#${w.anchor}` : '')),
    A.br(), ...(dep.be_date_prefix ? [dep.be_date_prefix] : []), A.dateChip(w.date)];
  if (dep.be_show_versions ?? true) {
    const key = (name, i) => (/remote/i.test(name) ? 'rgs' : /slot-game-server/i.test(name) ? 'sgs'
      : /promo/i.test(name) ? 'promo' : ['rgs', 'sgs', 'promo'][i]);
    const names = {};
    dep.be_rows.forEach((n, i) => { const k = key(n, i); if (k && !(k in names)) names[k] = n; });
    for (const k of ['rgs', 'sgs', 'promo']) {
      if (!(k in names)) continue;
      const own = w[k]; const eff = w[`eff_${k}`];
      const hf = (w.hotfixes || []).filter((h) => h[k]).map((h) => h[k]);
      let val = eff || '?';
      if (own && hf.length) val = `${own} (+hotfix ${hf.join(', ')})`;
      else if (!own && eff) val = `${eff}` + (hf.length ? ' (hotfix)' : ' (no-change)');
      parts.push(A.br(), `${names[k]}: ${val}`);
    }
  }
  return { cell: [A.p(...parts)], week: w.date };
}

export function reportTitle(cfg, n, prefix = '') {
  const base = fill(cfg.team.title_template, { n, n2: String(n).padStart(2, '0') });
  return `${String(prefix || '').trim()} ${base}`.trim();
}
