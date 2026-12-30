// "Fill Devs Part": fill ONLY the Deployment Information table of an existing report page
// (FE rows = latest GitHub release, Translation rows = CIT sync version, BE QAT cell if empty).
// Every other block of the page is kept exactly as it is.
import * as A from './adf.js';
import { autofillCell, folderFor, repoFor, feRows } from './autofill.js';
import { cmpKey, lastVersion, semverIn, semverKey } from './parse.js';

const clone = (x) => JSON.parse(JSON.stringify(x));

export function adfText(n) {
  if (!n) return '';
  if (Array.isArray(n)) return n.map(adfText).join('');
  switch (n.type) {
    case 'text': return n.text || '';
    case 'hardBreak': return '\n';
    case 'date': return new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10);
    case 'inlineCard': return (n.attrs && n.attrs.url) || '';
    case 'paragraph': case 'heading': return adfText(n.content || []) + '\n';
    default: return adfText(n.content || []);
  }
}
const RICH = new Set(['date', 'inlineCard', 'media', 'mediaSingle', 'mention', 'status', 'emoji', 'inlineExtension', 'blockCard']);
export function blocksFilled(blocks) {
  let found = false;
  const walk = (n) => {
    if (found || !n) return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'text' && (n.text || '').trim()) { found = true; return; }
    if (RICH.has(n.type)) { found = true; return; }
    walk(n.content);
  };
  walk(blocks);
  return found;
}
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function tolgeeKey(v) {
  const m = /^(\d{8})-(\d+)$/.exec(String(v || '').replace(/\s+/g, ''));
  return m ? [Number(m[1]), Number(m[2])] : null;
}
function cmpTolgee(a, b) {
  const ka = tolgeeKey(a); const kb = tolgeeKey(b);
  if (!ka || !kb) return 0;
  for (let i = 0; i < 2; i++) { if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1; }
  return 0;
}

/** Default checkbox for a deployment diff row (Fill Devs Part preview). */
export function defaultFillSelected(kind, beforeNorm, afterVersion, cellContent) {
  if (kind === 'be') return !blocksFilled(cellContent);
  if (!blocksFilled(cellContent)) return true;
  const verKind = kind === 'fe' ? 'semver' : 'tolgee';
  const cur = lastVersion(beforeNorm, verKind) || (kind === 'fe' ? semverIn(beforeNorm.split('\n')[0]) : null);
  if (!cur) return false;
  if (kind === 'fe') return cmpKey(semverKey(cur), semverKey(afterVersion)) < 0;
  return cmpTolgee(cur, afterVersion) < 0;
}

function devCellMatchesAutofill(cell, rec) {
  const before = norm(adfText(cell.content));
  if (before !== rec.version) return false;
  return !rec.url || JSON.stringify(cell.content || []).includes(rec.url);
}

function devCellMatchesBe(cell, beCell) {
  return JSON.stringify(cell.content || []) === JSON.stringify(beCell.cell || []);
}

/** Index of the Deployment Information table in doc.content, or -1. */
export function findDeploymentTable(doc) {
  const content = (doc && doc.content) || [];
  let idx = -1;
  content.forEach((n, i) => { if (n.type === 'paragraph' && norm(adfText(n)) === 'Deployment Information') idx = i; });
  if (idx >= 0) {
    const j = content.slice(idx + 1).findIndex((n) => n.type === 'table');
    if (j >= 0) return idx + 1 + j;
  }
  return content.findIndex((t) => t.type === 'table' && /^repository/i.test(norm(adfText((t.content || [])[0] || {})))
    && /dev sprint/i.test(norm(adfText((t.content || [])[0] || {}))));
}

/** Column indexes by header text (defaults: 0 label, 1 dev, 2 qa, 3 note). */
function columns(table) {
  const head = ((table.content || [])[0] || {}).content || [];
  const names = head.map((c) => norm(adfText(c)).toLowerCase());
  const dev = names.findIndex((n) => /^dev sprint/.test(n));
  return { dev: dev > 0 ? dev : 1 };
}

/**
 * classifyRow(labelText, cfg) -> {kind: 'be'|'fe'|'translation', name} | null
 * Works with "FE name", "Translation name", "Tolgee name", "BE name" and with bare names.
 */
export function classifyRow(labelText, cfg) {
  const t = norm(labelText);
  if (!t) return null;
  const dep = cfg.deployment || {};
  const m = /^(BE|FE|Translation|Tolgee)\b\s*(.*)$/i.exec(t);
  if (m) {
    const k = m[1].toLowerCase();
    return { kind: k === 'be' ? 'be' : k === 'fe' ? 'fe' : 'translation', name: m[2].trim() };
  }
  const low = t.toLowerCase();
  if ((dep.be_rows || []).some((x) => x.toLowerCase() === low)) return { kind: 'be', name: t };
  if (feRows(cfg).some((x) => x.label.toLowerCase() === low)) return { kind: 'fe', name: t };
  if (((dep.translation || {}).rows || []).some((x) => x.toLowerCase() === low)) return { kind: 'translation', name: t };
  return null;
}

/** Case-insensitive lookup of a row name in a preset list. */
function canonical(name, list) {
  const hit = list.find((x) => x.toLowerCase() === String(name).toLowerCase());
  return hit || name;
}

/**
 * planFill(doc, cfg, {autofill, beCell})
 * Compares every mapped FE / BE / Translation Dev Sprint cell with GitHub (or QAT for BE).
 * -> { doc (unchanged clone of input), tableIndex, changes[], unchanged[], kept (legacy alias for unchanged), unmapped, skipped }
 * Each change: { id, kind, row, column, before, after, source, url?, selected, afterContent }
 */
export function planFill(doc, cfg, opts = {}) {
  const out = clone(doc);
  const ti = findDeploymentTable(out);
  const changes = []; const unchanged = []; const unmapped = []; const skipped = [];
  if (ti < 0) throw new Error('No "Deployment Information" table found on this page.');
  const table = out.content[ti];
  const col = columns(table);
  const af = opts.autofill || { fe: {}, translation: {} };
  const dep = cfg.deployment || {};
  const feNames = feRows(cfg).map((r) => r.label);
  const trNames = (dep.translation || {}).rows || [];
  const devHeader = norm(adfText(((table.content[0] || {}).content || [])[col.dev])) || 'Dev Sprint Hash';
  let beSeen = 0;
  let changeIdx = 0;

  for (const row of (table.content || []).slice(1)) {
    const cells = row.content || [];
    if (!cells.length) continue;
    const label = norm(adfText(cells[0]));
    const cls = classifyRow(label, cfg);
    if (!cls) { unmapped.push(label || '(empty row)'); continue; }

    if (cls.kind === 'be') {
      beSeen += 1;
      if (beSeen > 1) continue;
      const cell = cells[col.dev];
      if (!cell) { skipped.push(`${label}: no ${devHeader} cell`); continue; }
      if (!opts.beCell) { skipped.push(`${label}: no QAT week found`); continue; }
      if (devCellMatchesBe(cell, opts.beCell)) {
        unchanged.push(`${label} / ${devHeader}: already matches QAT`);
        continue;
      }
      const before = norm(adfText(cell.content));
      const after = norm(adfText(opts.beCell.cell));
      changes.push({
        id: `c${changeIdx++}`, kind: 'be', row: label, column: devHeader, before, after,
        source: `Back End weekly QAT ${opts.beCell.week}`,
        selected: defaultFillSelected('be', before, after, cell.content),
        afterContent: clone(opts.beCell.cell),
      });
      continue;
    }

    const isFe = cls.kind === 'fe';
    const name = canonical(cls.name, isFe ? feNames : trNames);
    const explicit = !isFe && Object.keys((dep.translation || {}).folders || {}).some((k) => k.toLowerCase() === name.toLowerCase());
    const inPreset = (isFe ? feNames : trNames).some((x) => x.toLowerCase() === name.toLowerCase());
    const mapped = isFe ? repoFor(cfg, name) : (inPreset || explicit ? folderFor(cfg, canonical(name, Object.keys((dep.translation || {}).folders || {}))) : '');
    if (!inPreset && !mapped) { unmapped.push(label); continue; }
    const rec = (isFe ? af.fe : af.translation)[name];
    const cell = cells[col.dev];
    if (!cell) { skipped.push(`${label}: merged or missing ${devHeader} cell`); continue; }
    if (!mapped) { skipped.push(`${label}: no ${isFe ? 'GitHub repo' : 'CIT folder'} mapped`); continue; }
    if (!rec || !rec.version) { skipped.push(`${label}: ${rec && rec.error ? rec.error : 'no GitHub value'}`); continue; }
    if (devCellMatchesAutofill(cell, rec)) {
      unchanged.push(`${label} / ${devHeader}: already ${rec.version}`);
      continue;
    }
    const before = norm(adfText(cell.content));
    const next = autofillCell(rec);
    changes.push({
      id: `c${changeIdx++}`, kind: cls.kind, row: label, column: devHeader, before, after: rec.version, url: rec.url,
      source: isFe ? `${rec.repo} release ${rec.tag}` : `CIT/${rec.folder} @ ${String(rec.sha || '').slice(0, 7)}`,
      selected: defaultFillSelected(cls.kind, before, rec.version, cell.content),
      afterContent: clone(next),
    });
  }
  return { doc: out, tableIndex: ti, changes, unchanged, kept: unchanged, unmapped, skipped };
}

/**
 * Apply only the changes whose ids are in selectedIds (Set or array of change id strings).
 * Returns a new document; cells not selected stay byte-identical to the input doc.
 */
export function applyFillSelection(doc, plan, selectedIds) {
  const pick = new Set(selectedIds);
  const out = clone(doc);
  const table = out.content[plan.tableIndex];
  const col = columns(table);
  const byRow = new Map(plan.changes.filter((c) => pick.has(c.id)).map((c) => [c.row, c]));

  for (const row of (table.content || []).slice(1)) {
    const cells = row.content || [];
    if (!cells.length) continue;
    const label = norm(adfText(cells[0]));
    const ch = byRow.get(label);
    if (!ch) continue;
    const cell = cells[col.dev];
    if (!cell) continue;
    cell.content = clone(ch.afterContent);
  }
  return out;
}

// ------------------------------------------------------------ locating the page
/** Page id from a Confluence URL (…/pages/123, …/edit-v2/123, resumedraft.action?draftId=123) or a bare id. */
export function pageIdFromUrl(s) {
  const t = String(s || '').trim();
  if (/^\d+$/.test(t)) return t;
  const m = /\/pages\/(?:edit-v2\/)?(\d+)/.exec(t) || /[?&](?:draftId|pageId|contentId)=(\d+)/.exec(t);
  return m ? m[1] : null;
}

/** Which FE / Translation rows are on the page (canonical preset names), for fetching only what is needed. */
export function rowsOnPage(doc, cfg) {
  const ti = findDeploymentTable(doc);
  const fe = []; const translation = [];
  if (ti < 0) return { fe, translation };
  const dep = cfg.deployment || {};
  for (const row of (doc.content[ti].content || []).slice(1)) {
    const cls = classifyRow(adfText((row.content || [])[0]), cfg);
    if (!cls || cls.kind === 'be') continue;
    const list = cls.kind === 'fe' ? feRows(cfg).map((r) => r.label)
      : [...((dep.translation || {}).rows || []), ...Object.keys((dep.translation || {}).folders || {})];
    (cls.kind === 'fe' ? fe : translation).push(canonical(cls.name, list));
  }
  return { fe, translation };
}

/** RD sprint end date ("YYYY-MM-DD") from the page's Basic Information table, or null. */
export function rdEndFromDoc(doc) {
  for (const t of (doc && doc.content) || []) {
    if (t.type !== 'table') continue;
    for (const r of t.content || []) {
      const cells = r.content || [];
      if (cells.length >= 2 && norm(adfText(cells[0])) === 'RD Sprint') {
        const dates = [];
        const walk = (n) => { if (!n) return; if (Array.isArray(n)) { n.forEach(walk); return; }
          if (n.type === 'date') dates.push(new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10)); walk(n.content); };
        walk(cells[1]);
        if (dates.length) return dates[dates.length - 1];
        const m = [...adfText(cells[1]).matchAll(/\d{4}-\d{2}-\d{2}/g)].map((x) => x[0]);
        return m.length ? m[m.length - 1] : null;
      }
    }
  }
  return null;
}