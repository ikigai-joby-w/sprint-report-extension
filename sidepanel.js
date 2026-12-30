import { createClient, pickAtlassianOrigin } from './lib/api.js';
import { collect, listLgProjects, listBoards, listSprints, sprintChoices } from './lib/collect.js';
import { build, reportTitle } from './lib/render.js';
import { qaWindow, localDate } from './lib/dates.js';
import { saveDraft, resolveTargetPage, readPageForFill, saveFilledPage } from './lib/publish.js';
import { createGitHub } from './lib/github.js';
import { fetchAutofill } from './lib/autofill.js';
import { planFill, applyFillSelection, pageIdFromUrl, rowsOnPage, rdEndFromDoc } from './lib/filldevs.js';
import { fillPreviewControlsHtml, wireFillPreviewControls, selectedChangeIds } from './lib/fill-preview.js';
import { beQatCell } from './lib/render.js';
import { qatWeeks } from './lib/collect.js';
import { genericPreset } from './lib/presets.js';
import { loadPresets, savePreset, deletePreset, exportJson, parseImport, loadUiState, saveUiState,
  getTeamPresetsPageUrl, cacheTeamPresets } from './lib/storage.js';
import {
  fetchTeamPresets, isRelativeWikiPath, resolveTeamPresetsAbsoluteUrl, CONFLUENCE_ORIGIN_REQUIRED_MSG,
} from './lib/team-presets.js';

const $ = (id) => document.getElementById(id);
const clone = (x) => JSON.parse(JSON.stringify(x));
const S = { presets: [], preset: null, dirty: false, projects: [], boards: [], sprints: [], busy: false, client: null };

// ------------------------------------------------------------------ logging
function log(msg, cls = '') {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  d.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  $('log').appendChild(d); $('log').scrollTop = $('log').scrollHeight;
}
function banner(html, cls) { $('result').innerHTML = `<div class="banner ${cls}">${html}</div>`; }
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function client() {
  const base = S.preset.config.confluence.base_url || location.origin;
  if (!S.client || S.client.base !== new URL(base).origin) S.client = createClient(base, { log });
  return S.client;
}

// ------------------------------------------------------------------ presets
function fillPresetSelect(selectedId) {
  const sel = $('preset'); sel.innerHTML = '';
  for (const p of S.presets) {
    const o = document.createElement('option');
    o.value = p.id; o.textContent = p.name + (p.team ? (p.overridden ? ' (team, edited)' : ' (team)') : '');
    sel.appendChild(o);
  }
  if (S.preset && !S.presets.some((p) => p.id === S.preset.id)) {
    const o = document.createElement('option'); o.value = S.preset.id; o.textContent = `${S.preset.name} (unsaved)`; sel.appendChild(o);
  }
  sel.value = selectedId;
}

function reportersText(cfg) { return (cfg.bugs.reporters || []).map((r) => `${r.name} | ${r.account_id}`).join('\n'); }
function parseReporters(t) {
  return t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [name, id] = l.split('|').map((x) => (x || '').trim());
    return { name: name || id, account_id: id || '' };
  });
}

function applyPresetToForm() {
  const p = S.preset; const c = p.config; const pr = p.params || {};
  $('titlePrefix').value = pr.title_prefix ?? '';
  $('reporters').value = reportersText(c);
  $('reviewPanel').checked = Boolean(c.review_panel);
  $('unmapped').checked = (c.unmapped_epic_groups || {}).enabled ?? true;
  $('overwrite').checked = Boolean(pr.overwrite_deployment);
  $('fillTranslation').checked = pr.fill_translation ?? true;
  $('fillFe').checked = pr.fill_fe ?? true;
  $('overwriteTranslation').checked = Boolean(pr.overwrite_translation);
  $('overwriteFe').checked = Boolean(pr.overwrite_fe);
  $('spaceKey').value = c.confluence.space_key || '';
  $('folderId').value = c.confluence.parent_folder_id || '';
  $('pageUrl').value = pr.page_url || '';
  document.querySelector(`input[name=existing][value=${pr.existing_mode === 'direct' ? 'direct' : 'draft'}]`).checked = true;
  $('presetArea').textContent = p._area ? `saved in ${p._area}` : (p.team ? 'team' : 'unsaved');
  const ck = p.check || [];
  $('checkList').innerHTML = ck.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>Nothing flagged.</li>';
  $('checkBox').open = ck.length > 0;
}

/** Copy form values into the working preset. */
function readForm() {
  const p = S.preset; const c = p.config;
  p.params = { ...(p.params || {}), title_prefix: $('titlePrefix').value.trim(), overwrite_deployment: $('overwrite').checked,
    existing_mode: document.querySelector('input[name=existing]:checked').value, page_url: $('pageUrl').value.trim(),
    fill_translation: $('fillTranslation').checked, fill_fe: $('fillFe').checked,
    overwrite_translation: $('overwriteTranslation').checked, overwrite_fe: $('overwriteFe').checked };
  c.bugs.reporters = parseReporters($('reporters').value);
  c.review_panel = $('reviewPanel').checked;
  c.unmapped_epic_groups = { ...(c.unmapped_epic_groups || {}), enabled: $('unmapped').checked };
  c.confluence.space_key = $('spaceKey').value.trim();
  c.confluence.parent_folder_id = $('folderId').value.trim();
  return p;
}

async function selectPreset(id, { keepProject = false } = {}) {
  const p = S.presets.find((x) => x.id === id);
  if (!p) return;
  S.preset = clone(p);
  fillPresetSelect(id);
  applyPresetToForm();
  if (!keepProject) {
    ensureProjectOption(S.preset.project_keys[0]);
    $('project').value = S.preset.project_keys[0];
    await loadBoards();
  }
  persistUi();
}

function persistUi() {
  saveUiState({ presetId: S.preset && S.preset.id, project: $('project').value, board: $('board').value, sprint: $('sprint').value });
}

// ------------------------------------------------------------------ Jira pickers
function ensureProjectOption(key, name) {
  if (!key) return;
  const sel = $('project');
  if ([...sel.options].some((o) => o.value === key)) return;
  const o = document.createElement('option'); o.value = key; o.textContent = name ? `${key} — ${name}` : key; sel.appendChild(o);
}

async function loadProjects() {
  const sel = $('project');
  const keep = sel.value;
  for (const p of S.presets) for (const k of p.project_keys || []) ensureProjectOption(k);
  try {
    S.projects = await listLgProjects(client());
    sel.innerHTML = '';
    for (const p of S.projects) ensureProjectOption(p.key, p.name);
    for (const p of S.presets) for (const k of p.project_keys || []) ensureProjectOption(k);
    sel.value = keep || (S.preset && S.preset.project_keys[0]);
    log(`Jira: ${S.projects.length} LG projects.`);
    return true;
  } catch (e) {
    log(`Projects: ${e.message}`, 'err');
    if (e.signIn) banner(esc(e.message), 'warn');
    return !e.signIn;
  }
}

async function loadBoards() {
  const key = $('project').value;
  const sel = $('board'); sel.innerHTML = '';
  const cfgBoard = S.preset.config.jira.boards[0];
  const add = (b) => { const o = document.createElement('option'); o.value = b.id; o.textContent = `${b.name} (${b.id}${b.type ? `, ${b.type}` : ''})`; sel.appendChild(o); };
  if (cfgBoard && S.preset.project_keys.includes(key)) add(cfgBoard);
  try {
    S.boards = await listBoards(client(), key);
    for (const b of S.boards) if (!cfgBoard || String(b.id) !== String(cfgBoard.id)) add(b);
  } catch (e) { log(`Boards for ${key}: ${e.message}`, 'err'); S.boards = []; if (e.signIn) return; }
  if (!sel.options.length) { log(`No boards found for ${key}.`, 'err'); return; }
  sel.value = cfgBoard && [...sel.options].some((o) => o.value === String(cfgBoard.id)) ? String(cfgBoard.id) : sel.options[0].value;
  onBoardChange(false);
  await loadSprints();
}

function onBoardChange(reload = true) {
  const id = Number($('board').value);
  const j = S.preset.config.jira;
  if (!j.boards[0] || Number(j.boards[0].id) !== id) {
    const b = S.boards.find((x) => x.id === id);
    const proj = $('project').value;
    j.boards = [{ id, name: b ? b.name : `Board ${id}`, url: `${client().base}/jira/software/c/projects/${proj}/boards/${id}` }, ...j.boards.slice(1)];
    log(`Using board ${id} for sprints (Ref link updated).`);
  }
  if (reload) loadSprints();
}

async function loadSprints() {
  const sel = $('sprint'); sel.innerHTML = '';
  const boardId = $('board').value;
  if (!boardId) return;
  try {
    const all = await listSprints(client(), boardId);
    const { list, defaultId } = sprintChoices(all, S.preset.config.jira.sprint_name_template);
    S.sprints = list;
    for (const s of list) {
      const o = document.createElement('option'); o.value = s.id;
      const tz = S.preset.config.time_zone || 'Asia/Taipei';
      const span = s.startDate && s.endDate ? ` · ${localDate(s.startDate, tz).slice(5)}→${localDate(s.endDate, tz).slice(5)}` : '';
      o.textContent = `${s.name} · ${s.state}${span}${s.matches ? '' : ' (name does not match pattern)'}`;
      sel.appendChild(o);
    }
    const ui = await loadUiState();
    sel.value = ui.sprint && list.some((s) => String(s.id) === String(ui.sprint)) && ui.board === boardId ? ui.sprint : String(defaultId);
    log(`Board ${boardId}: ${list.length} sprints.`);
  } catch (e) { log(`Sprints for board ${boardId}: ${e.message}`, 'err'); }
  onSprintChange();
}

function currentSprint() { return S.sprints.find((s) => String(s.id) === $('sprint').value) || null; }

function onSprintChange() {
  const sp = currentSprint();
  const cfg = S.preset.config;
  if (!sp) { $('titlePreview').textContent = ''; $('qaWin').textContent = '–'; return; }
  const tz = cfg.time_zone || 'Asia/Taipei';
  if (sp.endDate) {
    const [a, b] = qaWindow(localDate(sp.endDate, tz), cfg.schedule);
    $('qaWin').textContent = `${a} → ${b}`;
    $('sprintInfo').textContent = `RD ${localDate(sp.startDate, tz)} → ${localDate(sp.endDate, tz)}; QA ${a} → ${b}`;
  }
  $('titlePreview').textContent = sp.number != null ? reportTitle(cfg, sp.number, $('titlePrefix').value) : '(sprint number not found in name)';
  persistUi();
}

// ------------------------------------------------------------------ run
function setBusy(b) { S.busy = b; for (const id of ['preview', 'generate']) $(id).disabled = b; }

function runOpts() {
  const asOf = $('asOf').value ? $('asOf').value.replace('T', ' ') : null;
  return { bugFrom: $('bugFrom').value || null, bugTo: $('bugTo').value || null, asOf };
}

function showSummary(summary, snap) {
  const lines = [`Sprint: ${snap.sprint.name} (id ${snap.sprint.id}) RD ${snap.sprint.start} → ${snap.sprint.end}; QA ${summary.qa_sprint.join(' → ')}`,
    'Unfinished:', ...Object.entries(summary.unfinished).map(([h, k]) => `  ${h}: ${k.length}${k.length ? ` (${k.join(', ')})` : ''}`),
    `Bugs (${snap.bug_window.from} → ${snap.bug_window.to}): ${summary.bugs.length}${summary.bugs.length ? ' — ' + summary.bugs.map((b) => b[0]).join(', ') : ''}`,
    `BE QAT week: ${summary.versions.be ? summary.versions.be.week : 'none (TBD)'}`,
    `Previous report: ${(snap.previous_report || {}).title || 'not found'}`,
    `Device table header: ${summary.qa_device_header}`,
    '', 'Review notes:', ...summary.review.map((r) => `• ${r}`)];
  $('summary').textContent = lines.join('\n'); $('summaryBox').open = true;
}

async function doCollect() {
  readForm();
  const sp = currentSprint();
  if (!sp) throw new Error('Pick a sprint first.');
  if (sp.number == null) throw new Error(`Cannot read the sprint number from "${sp.name}" with pattern "${S.preset.config.jira.sprint_name_template}".`);
  const snap = await collect(client(), S.preset.config, sp, runOpts(), (m) => log(m));
  const pr = S.preset.params;
  if (pr.fill_translation || pr.fill_fe) {
    try {
      const gh = await createGitHub();
      log(`GitHub: reading ${gh.mode === 'token' ? 'with the saved token (api.github.com)' : 'with your github.com login'}…`);
      snap.github_autofill = await fetchAutofill(gh, S.preset.config, { translation: pr.fill_translation, fe: pr.fill_fe }, (m) => log(m));
    } catch (e) {
      log(`GitHub auto-fill skipped: ${e.message}`, 'err');
      snap.github_autofill = { translation: {}, fe: {}, warnings: [`auto-fill skipped: ${e.message}`] };
    }
  }
  return snap;
}

async function onPreview() {
  if (S.busy) return; setBusy(true); $('result').innerHTML = '';
  try {
    const snap = await doCollect();
    const { doc, summary } = build(snap, S.preset.config, { pageUrl: $('pageUrl').value.trim() || null });
    showSummary(summary, snap);
    const blob = new Blob([JSON.stringify({ snapshot: snap, adf: doc }, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    banner(`Preview ready — nothing was written. <a href="${url}" download="sprint-${snap.sprint.number}-preview.json">Download snapshot + ADF</a>`, 'ok');
    log('Preview done.', 'ok');
  } catch (e) { log(e.message, 'err'); banner(esc(e.message), 'err'); } finally { setBusy(false); }
}

async function onGenerate() {
  if (S.busy) return;
  readForm();
  const mode = S.preset.params.existing_mode;
  if (mode === 'direct' && !confirm('If the page already exists and is published, it will be UPDATED and visible to everyone right away (no draft). Continue?')) return;
  setBusy(true); $('result').innerHTML = '';
  try {
    const snap = await doCollect();
    const res = await saveDraft(client(), S.preset.config, snap, {
      titlePrefix: S.preset.params.title_prefix, overwriteDeployment: S.preset.params.overwrite_deployment,
      overwriteFe: S.preset.params.overwrite_fe, overwriteTranslation: S.preset.params.overwrite_translation,
      existingMode: mode, pageUrl: S.preset.params.page_url || null,
      spaceKey: S.preset.config.confluence.space_key, folderId: S.preset.config.confluence.parent_folder_id,
    }, (m) => log(m));
    showSummary(res.summary, snap);
    const what = { 'created-draft': 'New draft created (not published).',
      'updated-draft': 'Your existing draft was updated (not published).',
      'draft-on-published': 'Changes saved as a draft on the existing page; the published version is unchanged.',
      'updated-published': 'The published page was updated directly.' }[res.action];
    const kept = res.kept && res.kept.length ? `<br>Kept ${res.kept.length} filled Deployment cell(s) from the page.` : '';
    const ask = res.action === 'updated-published' ? '' : '<br><b>Review it in the editor, then press Publish / Update.</b> The extension never publishes for you.';
    banner(`<b>${esc(res.title)}</b><br>${what}${kept}${ask}<br><a href="${esc(res.editUrl)}" target="_blank">Open the editor</a> · <a href="${esc(res.viewUrl)}" target="_blank">Page</a>`, res.action === 'updated-published' ? 'warn' : 'ok');
    log(`${what} id ${res.id}`, 'ok');
    await chrome.tabs.create({ url: res.editUrl, active: true });
  } catch (e) { log(e.message, 'err'); banner(esc(e.message), 'err'); } finally { setBusy(false); }
}


// ------------------------------------------------------------------ Fill Devs Part
/** Does a page title look like this preset's team report? (title_template + "Test Report") */
function teamMatchesTitle(cfg, title) {
  const t = String(title || '').toLowerCase();
  const base = String(((cfg.team || {}).title_template) || '').toLowerCase().replace(/sprint\s*\{n2?\}.*/, '').trim();
  return Boolean(base) && t.includes(base) && /test report/.test(t);
}
const FILL = { plan: null, page: null };

function setBusyFill(b) { S.busy = b; for (const id of ['preview', 'generate', 'fillDevs', 'fillSave', 'fillCancel']) { const e = $(id); if (e) e.disabled = b; } }

async function currentTabPageId() {
  const origin = client().base;
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  for (const t of tabs) {
    if (t.url && t.url.startsWith(origin)) { const id = pageIdFromUrl(t.url); if (id) return id; }
  }
  return null;
}

async function findFillTarget() {
  const how = $('fillTarget').value;
  const cfg = S.preset.config;
  const sp = currentSprint();
  // existing reports normally have no "[AI Testing]" prefix: try the plain title first, then the prefixed one
  const prefix = $('titlePrefix').value.trim();
  const titles = sp && sp.number != null ? [...new Set([reportTitle(cfg, sp.number), reportTitle(cfg, sp.number, prefix)])] : null;
  if (how === 'url') {
    const id = pageIdFromUrl($('fillUrl').value);
    if (!id) throw new Error('Paste a Confluence page URL or id.');
    return id;
  }
  if (how === 'tab' || how === 'auto') {
    const id = await currentTabPageId();
    if (id) {
      const pg = await readPageForFill(client(), id);
      if (findDeploymentOn(pg.doc)) return id;
      if (how === 'tab') throw new Error(`The current tab's page "${pg.title}" has no Deployment Information table.`);
      log(`Current tab page "${pg.title}" is not a report; looking up by title.`);
    } else if (how === 'tab') throw new Error('The current tab is not a Confluence page. Open the report, or paste its URL.');
  }
  if (!titles) throw new Error('Pick a sprint (for the title lookup) or paste the page URL.');
  log(`Looking for ${titles.map((t) => `"${t}"`).join(' / ')}…`);
  return resolveTargetPage(client(), cfg, { titles, spaceKey: cfg.confluence.space_key });
}
function findDeploymentOn(doc) { return (doc.content || []).some((n) => n.type === 'table' && /Repository/i.test(JSON.stringify(n.content && n.content[0])) && /Dev Sprint/i.test(JSON.stringify(n.content && n.content[0]))); }

function fillPreviewHtml(plan) {
  return fillPreviewControlsHtml(plan);
}

async function onFillDevs() {
  if (S.busy) return;
  readForm();
  setBusyFill(true); $('result').innerHTML = ''; $('fillPreview').innerHTML = '';
  try {
    let cfg = S.preset.config; let pr = S.preset.params;
    const id = await findFillTarget();
    log(`Reading page ${id}…`);
    const page = await readPageForFill(client(), id);
    log(`Page "${page.title}" (${page.status}, version ${page.version}).`);
    // if the page belongs to another team, switch to that team's preset for the row mappings
  const other = S.presets.find((x) => x.id !== S.preset.id && teamMatchesTitle(x.config, page.title));
  if (other && !teamMatchesTitle(cfg, page.title)) {
    log(`"${page.title}" looks like the ${other.name} report: using preset "${other.name}" for the row mappings.`);
    banner(`Using preset <b>${esc(other.name)}</b> for this page's row mappings.`, 'warn');
    $('preset').value = other.id; await selectPreset(other.id, { keepProject: true }); readForm();
  }
  const cfg2 = S.preset.config; const pr2 = S.preset.params;
  const onPage = rowsOnPage(page.doc, cfg2);
    const gh = await createGitHub();
    log(`GitHub: reading ${gh.mode === 'token' ? 'with the saved token (api.github.com)' : 'with your github.com login'}…`);
    cfg = cfg2; pr = pr2;
    const autofill = await fetchAutofill(gh, cfg, { translation: pr.fill_translation ?? true, fe: pr.fill_fe ?? true,
      translationRows: onPage.translation, feLabels: onPage.fe }, (m) => log(m));
    let beCell = null;
    const rdEnd = rdEndFromDoc(page.doc);
    if (rdEnd) {
      beCell = beQatCell({ sprint: { end: rdEnd }, qat_weeks: await qatWeeks(client(), cfg) }, cfg);
    } else log('RD Sprint end not found on the page: BE QAT cell left as is.', 'err');
    const plan = planFill(page.doc, cfg, { autofill, beCell });
    FILL.plan = plan; FILL.page = page; FILL.autofill = autofill;
    const nSel = plan.changes.filter((c) => c.selected).length;
    const warn = (autofill.warnings || []).map((w) => `<div class="hint">⚠ ${esc(w)}</div>`).join('');
  const fp = $('fillPreview');
    fp.innerHTML = `<div class="banner warn"><b>${esc(page.title)}</b> (id ${esc(page.id)})<br>`
      + `${plan.changes.length} difference(s) from GitHub (${nSel} pre-selected):`
      + `${fillPreviewHtml(plan)}${warn}<div class="btns"><button id="fillSave" class="primary" ${nSel ? '' : 'disabled'}>Confirm — save selected as draft</button><button id="fillCancel">Cancel</button></div>`
      + '<div class="hint">Only ticked rows are written. Saved as draft changes only; you press Publish / Update in the editor.</div></div>';
    wireFillPreviewControls(fp);
    const syncConfirmBtn = () => {
      const btn = $('fillSave');
      if (btn) btn.disabled = selectedChangeIds(fp).length === 0;
    };
    fp.querySelectorAll('.fill-chk').forEach((el) => el.addEventListener('change', syncConfirmBtn));
    $('fillSave').onclick = onFillSave;
    $('fillCancel').onclick = () => { $('fillPreview').innerHTML = ''; FILL.plan = null; };
    log(`Preview ready: ${plan.changes.length} difference(s), ${nSel} pre-selected. Nothing saved yet.`, 'ok');
  } catch (e) { log(e.message, 'err'); banner(esc(e.message), 'err'); } finally { setBusyFill(false); }
}

async function onFillSave() {
  if (!FILL.plan || S.busy) return;
  const mode = S.preset.params.existing_mode;
  if (mode === 'direct' && FILL.page.status === 'current' && !confirm('The page will be UPDATED and visible to everyone right away (no draft). Continue?')) return;
  setBusyFill(true);
  try {
    // re-read right before saving so concurrent edits are not silently overwritten
    const fresh = await readPageForFill(client(), FILL.page.id);
    if (fresh.version !== FILL.page.version || JSON.stringify(fresh.doc) !== JSON.stringify(FILL.page.doc)) {
      throw new Error('The page changed since the preview. Press "Fill Devs Part…" again to get a fresh preview.');
    }
    const cfg = S.preset.config;
    const fp = $('fillPreview');
    const ids = selectedChangeIds(fp);
    if (!ids.length) throw new Error('Select at least one row to apply.');
    const doc = applyFillSelection(FILL.page.doc, FILL.plan, ids);
    const res = await saveFilledPage(client(), FILL.page, doc, { existingMode: mode, spaceKey: cfg.confluence.space_key });
    const what = { 'updated-draft': 'Your draft was updated (not published).',
      'draft-on-published': 'Changes saved as a draft on the page; the published version is unchanged.',
      'updated-published': 'The published page was updated directly.' }[res.action];
    banner(`<b>${esc(res.title)}</b><br>${what} ${ids.length} cell(s) updated.${res.action === 'updated-published' ? '' : '<br><b>Review it in the editor, then press Publish / Update.</b>'}<br><a href="${esc(res.editUrl)}" target="_blank">Open the editor</a>`, res.action === 'updated-published' ? 'warn' : 'ok');
    $('fillPreview').innerHTML = ''; FILL.plan = null;
    log(`${what} id ${res.id}`, 'ok');
    await chrome.tabs.create({ url: res.editUrl, active: true });
  } catch (e) { log(e.message, 'err'); banner(esc(e.message), 'err'); } finally { setBusyFill(false); }
}

// ------------------------------------------------------------------ preset buttons
async function refreshPresets(selectId) {
  S.presets = await loadPresets();
  fillPresetSelect(selectId || (S.preset && S.preset.id));
}
async function teamPresetsClient(storedPath) {
  if (!isRelativeWikiPath(storedPath)) {
    const origin = new URL(storedPath).origin;
    return { c: createClient(origin, { log }), origin };
  }
  const hint = S.preset?.config?.confluence?.base_url;
  const origin = await pickAtlassianOrigin(hint);
  if (!origin) throw new Error(CONFLUENCE_ORIGIN_REQUIRED_MSG);
  resolveTeamPresetsAbsoluteUrl(storedPath, origin);
  return { c: createClient(origin, { log }), origin };
}

async function reloadTeamPresets() {
  const path = await getTeamPresetsPageUrl();
  try {
    const { c, origin } = await teamPresetsClient(path);
    const list = await fetchTeamPresets(c, path, { confluenceOrigin: origin });
    await cacheTeamPresets(list, { pageUrl: path });
    log(`Loaded ${list.length} team preset(s) from Confluence.`, 'ok');
    return true;
  } catch (e) { log(`Team presets: ${e.message}`, 'err'); return false; }
}
async function onSave() {
  try {
    const p = readForm();
    const where = await savePreset(p);
    log(`Preset "${p.name}" saved (${where === 'local' ? 'this computer only — too large for Chrome sync' : 'Chrome sync'}).`, 'ok');
    await refreshPresets(p.id); S.preset._area = where; applyPresetToForm();
  } catch (e) { log(e.message, 'err'); }
}
async function onSaveAs() {
  const name = prompt('Name for the new preset', `${S.preset.name} copy`);
  if (!name) return;
  const p = clone(readForm());
  Object.assign(p, { id: `custom-${Date.now().toString(36)}`, name, builtin: false });
  delete p.overridden; delete p._area;
  S.preset = p; await onSave();
}
async function onRename() {
  const name = prompt('New name', S.preset.name);
  if (!name) return;
  S.preset.name = name; await onSave();
}
async function onDelete() {
  const p = S.preset;
  if (p.team) {
    if (!p.overridden) { alert('Team presets are loaded from Confluence. You can only reset local edits.'); return; }
    if (!confirm(`Reset "${p.name}" to the team preset from Confluence?`)) return;
  } else if (!confirm(`Delete preset "${p.name}"?`)) return;
  await deletePreset(p.id);
  await refreshPresets();
  await selectPreset(p.team ? p.id : S.presets[0]?.id);
  log(p.team ? 'Team preset reset.' : 'Preset deleted.', 'ok');
}
function onExport() {
  const blob = new Blob([exportJson(S.presets)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'sprint-report-presets.json'; a.click();
}
async function onImportFile(ev) {
  const f = ev.target.files[0]; ev.target.value = '';
  if (!f) return;
  try {
    const list = parseImport(await f.text());
    for (const p of list) {
      if (S.presets.some((x) => x.id === p.id) && !confirm(`Replace existing preset "${p.name}"?`)) continue;
      await savePreset(p);
    }
    await refreshPresets(list[0].id); await selectPreset(list[0].id);
    log(`Imported ${list.length} preset(s).`, 'ok');
  } catch (e) { log(`Import failed: ${e.message}`, 'err'); }
}

// ------------------------------------------------------------------ project switch
async function onProjectChange() {
  const key = $('project').value;
  if (!S.preset.project_keys.includes(key)) {
    const match = S.presets.find((p) => p.project_keys[0] === key) || S.presets.find((p) => (p.project_keys || []).includes(key));
    if (match) { await selectPreset(match.id, { keepProject: true }); }
    else {
      const proj = S.projects.find((p) => p.key === key);
      S.preset = genericPreset(key, proj && proj.name, null);
      fillPresetSelect(S.preset.id); applyPresetToForm();
      log(`No preset for ${key}: started a new one — set the folder id, sprint pattern and rows (Edit team presets), then Save.`);
    }
  }
  await loadBoards();
}

// ------------------------------------------------------------------ init
async function init() {
  $('openOptions').onclick = (e) => { e.preventDefault(); persistUi(); chrome.runtime.openOptionsPage(); };
  $('preset').onchange = () => selectPreset($('preset').value);
  $('project').onchange = onProjectChange;
  $('board').onchange = () => { onBoardChange(true); persistUi(); };
  $('sprint').onchange = onSprintChange;
  $('titlePrefix').oninput = onSprintChange;
  $('reloadSprints').onclick = async () => { $('result').innerHTML = ''; if (await loadProjects()) await loadBoards(); };
  $('preview').onclick = onPreview;
  $('generate').onclick = onGenerate;
  $('fillDevs').onclick = onFillDevs;
  $('fillTarget').onchange = () => { $('fillUrl').style.display = $('fillTarget').value === 'url' ? '' : 'none'; };
  $('fillTarget').onchange();
  $('save').onclick = onSave; $('saveAs').onclick = onSaveAs; $('rename').onclick = onRename; $('del').onclick = onDelete;
  $('export').onclick = onExport; $('import').onclick = () => $('importFile').click(); $('importFile').onchange = onImportFile;
  chrome.storage.onChanged.addListener(async (changes) => {
    if (!Object.keys(changes).some((k) => k.startsWith('preset:'))) return;
    const id = S.preset && S.preset.id;
    await refreshPresets(id);
    if (S.presets.some((p) => p.id === id)) { S.preset = clone(S.presets.find((p) => p.id === id)); applyPresetToForm(); onSprintChange(); }
  });

  await reloadTeamPresets();
  S.presets = await loadPresets();
  const ui = await loadUiState();
  const startId = S.presets.some((p) => p.id === ui.presetId) ? ui.presetId : (S.presets[0] && S.presets[0].id);
  if (!startId) { log('No presets yet — sign in to Atlassian and reload team presets (or check the Confluence presets page).', 'warn'); return; }
  S.preset = clone(S.presets.find((p) => p.id === startId));
  fillPresetSelect(startId); applyPresetToForm();
  for (const p of S.presets) for (const k of p.project_keys || []) ensureProjectOption(k);
  $('project').value = S.preset.project_keys[0];
  log('Connecting to Atlassian through an open *.atlassian.net tab (opens one in the background if needed)…');
  const ok = await loadProjects();
  $('project').value = S.preset.project_keys[0];
  if (ok) await loadBoards();
  else if (S.preset.config.jira.boards[0]) { const b = S.preset.config.jira.boards[0]; $('board').innerHTML = `<option value="${b.id}">${esc(b.name)} (${b.id})</option>`; }
}
init().catch((e) => log(e.message, 'err'));
