import { loadPresets, savePreset, deletePreset, exportJson, parseImport, loadUiState, saveUiState,
  getTeamPresetsPageUrl, getTeamPresetsPageUrlOverride, setTeamPresetsPageUrl, cacheTeamPresets } from './lib/storage.js';
import {
  fetchTeamPresets, isRelativeWikiPath, resolveTeamPresetsAbsoluteUrl, CONFLUENCE_ORIGIN_REQUIRED_MSG,
} from './lib/team-presets.js';
import { createClient, pickAtlassianOrigin } from './lib/api.js';
import { validatePreset } from './lib/presets.js';
import { createGitHub, getToken, setToken } from './lib/github.js';
import { pickRelease, normalizeVersion, DEFAULT_GITHUB } from './lib/autofill.js';

const $ = (id) => document.getElementById(id);
const clone = (x) => JSON.parse(JSON.stringify(x));
let presets = []; let cur = null;

const getPath = (o, path) => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, path, v) {
  const ks = path.split('.'); let a = o;
  ks.slice(0, -1).forEach((k, i) => { if (a[k] == null) a[k] = /^\d+$/.test(ks[i + 1]) ? [] : {}; a = a[k]; });
  a[ks[ks.length - 1]] = v;
}
const csv = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

const FMT = {
  csv: { show: (v) => (v || []).join(', '), read: csv },
  lines: { show: (v) => (v || []).join('\n'), read: lines },
  num: { show: (v) => v ?? '', read: (s) => (s === '' ? null : Number(s)) },
  bool: null,
  reporters: { show: (v) => (v || []).map((r) => `${r.name} | ${r.account_id}`).join('\n'),
    read: (s) => lines(s).map((l) => { const [n, id] = l.split('|').map((x) => (x || '').trim()); return { name: n || id, account_id: id || '' }; }) },
  feRows: { show: (v) => (v || []).map((r) => (typeof r === 'string' ? r : r.label)).join('\n'),
    read: (s, old) => lines(s).map((l) => (old || []).find((r) => r.label === l) || { label: l, repo: l.includes('/') ? l : '' }) },
  extraBoards: { show: (v) => (v || []).slice(1).map((b) => `${b.name} | ${b.url}`).join('\n'),
    read: (s, old) => [(old || [])[0] || {}, ...lines(s).map((l) => { const [name, url] = l.split('|').map((x) => (x || '').trim());
      const m = /boards\/(\d+)/.exec(url || ''); return { id: m ? Number(m[1]) : null, name, url }; })] },
};

function bound() { return [...document.querySelectorAll('[data-c],[data-p]')]; }
function target(el) { return el.dataset.c ? ['config', el.dataset.c] : ['', el.dataset.p]; }

function show() {
  for (const el of bound()) {
    const [root, path] = target(el);
    const v = getPath(root ? cur[root] : cur, path);
    const t = el.dataset.t;
    if (el.type === 'checkbox') el.checked = t === 'bool' && path.endsWith('enabled') ? (v ?? true) : Boolean(v);
    else el.value = t && FMT[t] ? FMT[t].show(v) : (v ?? '');
  }
  renderGames();
  renderMaps();
  $('json').value = JSON.stringify(stripMeta(cur), null, 2);
  $('status').textContent = cur.team ? (cur.overridden ? 'team (edited)' : 'team') : (cur._area ? `saved (${cur._area})` : 'unsaved');
}

function read() {
  for (const el of bound()) {
    const [root, path] = target(el);
    const obj = root ? cur[root] : cur;
    const t = el.dataset.t;
    let v;
    if (el.type === 'checkbox') v = el.checked;
    else if (t && FMT[t]) v = FMT[t].read(el.value, getPath(obj, path));
    else v = el.value;
    if (t === 'extraBoards') {   // keeps board 0 (edited by its own fields)
      const b0 = getPath(obj, 'jira.boards.0') || {};
      v[0] = b0;
    }
    setPath(obj, path, v);
  }
  readMaps();
  cur.config.games = readGames();
  const otherH = cur.config.other_group.header;
  const order = (cur.config.group_display_order || []).filter((h) => h !== otherH);
  for (const g of cur.config.games) if (!order.includes(g.header)) order.push(g.header); // new games go last, before Other
  cur.config.group_display_order = [...order, otherH];
  return cur;
}

function renderGames() {
  const tb = $('games'); tb.innerHTML = '';
  (cur.config.games || []).forEach((g, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input type="text" class="gh"></td><td><input type="text" class="gc"></td><td><input type="text" class="gp"></td>
      <td><button class="up" title="Up">↑</button><button class="dn" title="Down">↓</button><button class="rm" title="Remove">✕</button></td>`;
    tr.querySelector('.gh').value = g.header; tr.querySelector('.gc').value = g.color;
    tr.querySelector('.gp').value = (g.epic_prefixes || []).join('; ');
    tr.querySelector('.gc').style.background = g.color;
    tr.querySelector('.up').onclick = () => moveGame(i, -1);
    tr.querySelector('.dn').onclick = () => moveGame(i, 1);
    tr.querySelector('.rm').onclick = () => { cur.config.games = readGames(); cur.config.games.splice(i, 1); renderGames(); };
    tb.appendChild(tr);
  });
}
function readGames() {
  return [...$('games').querySelectorAll('tr')].map((tr) => ({ header: tr.querySelector('.gh').value.trim(),
    color: tr.querySelector('.gc').value.trim() || '#b3d4ff',
    epic_prefixes: tr.querySelector('.gp').value.split(';').map((x) => x.trim()).filter(Boolean) })).filter((g) => g.header);
}
function moveGame(i, d) {
  const g = readGames(); const j = i + d;
  if (j < 0 || j >= g.length) return;
  [g[i], g[j]] = [g[j], g[i]]; cur.config.games = g; renderGames();
}
function stripMeta(p) { const c = clone(p); delete c._area; delete c.overridden; delete c.saved_at; return c; }
function msg(text, cls = 'ok') { $('msg').innerHTML = `<div class="banner ${cls}"></div>`; $('msg').firstChild.textContent = text; }

function fillSelect(id) {
  const sel = $('preset'); sel.innerHTML = '';
  for (const p of presets) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name + (p.builtin ? ' (built-in)' : ''); sel.appendChild(o); }
  sel.value = id;
}
function select(id) { cur = clone(presets.find((p) => p.id === id) || presets[0]); fillSelect(cur.id); show(); saveUiState({ ...lastUi, presetId: cur.id }); }

async function save(p) {
  const errs = validatePreset(p);
  if (errs.length) { msg(errs.join('; '), 'err'); return false; }
  const where = await savePreset(p);
  presets = await loadPresets(); select(p.id);
  msg(`Saved "${p.name}" (${where === 'local' ? 'this computer only — too large for Chrome sync' : 'Chrome sync'}).`);
  return true;
}


// ------------------------------------------------------------ GitHub mappings
const feList = () => ((cur.config.deployment || {}).fe_rows || []).map((r) => (typeof r === 'string' ? { label: r, repo: '' } : r));
function renderMaps() {
  const dep = cur.config.deployment || (cur.config.deployment = {});
  const tr = dep.translation || (dep.translation = { rows: [] });
  const folders = tr.folders || {};
  const tb = $('trMap'); tb.innerHTML = '';
  for (const row of tr.rows || []) {
    const el = document.createElement('tr');
    el.innerHTML = '<td class="trn"></td><td><input type="text" class="trf" list="citFolders"></td>';
    el.querySelector('.trn').textContent = row;
    el.querySelector('.trf').value = Object.prototype.hasOwnProperty.call(folders, row) ? folders[row] : row;
    el.querySelector('.trf').dataset.row = row;
    tb.appendChild(el);
  }
  const fb = $('feMap'); fb.innerHTML = '';
  for (const r of feList()) {
    const el = document.createElement('tr');
    el.innerHTML = '<td class="fen"></td><td><input type="text" class="fer"></td><td class="fes hint"></td>';
    el.querySelector('.fen').textContent = r.label;
    el.querySelector('.fer').value = r.repo || '';
    el.querySelector('.fer').dataset.row = r.label;
    fb.appendChild(el);
  }
}
/** Write the mapping tables back; called before reading the text areas so FE repos survive the feRows re-read. */
function readMaps() {
  const dep = cur.config.deployment || (cur.config.deployment = {});
  const tr = dep.translation || (dep.translation = { rows: [] });
  const folders = { ...(tr.folders || {}) };
  for (const inp of $('trMap').querySelectorAll('.trf')) folders[inp.dataset.row] = inp.value.trim();
  tr.folders = folders;
  const repos = {};
  for (const inp of $('feMap').querySelectorAll('.fer')) repos[inp.dataset.row] = inp.value.trim();
  dep.fe_rows = feList().map((r) => (r.label in repos ? { ...r, repo: repos[r.label] } : r));
}
function syncMapsWithRows() {
  // rows edited in the text areas: refresh the mapping tables, keeping typed mappings
  readMaps();
  const dep = cur.config.deployment;
  dep.fe_rows = lines($('feMap') ? (document.querySelector('[data-c="deployment.fe_rows"]').value) : '').map((l) =>
    feList().find((r) => r.label === l) || { label: l, repo: '' });
  dep.translation.rows = lines(document.querySelector('[data-c="deployment.translation.rows"]').value);
  renderMaps();
}
async function onFetchCit() {
  read();
  const g = { ...DEFAULT_GITHUB, ...((cur.config.deployment || {}).github || {}) };
  $('ghStatus').textContent = 'Reading GitHub…';
  try {
    const gh = await createGitHub();
    const folders = await gh.listFolders(`${g.owner}/${g.tolgee_repo}`, g.branch, g.env);
    $('citFolders').innerHTML = folders.map((f) => `<option value="${f.replace(/"/g, '&quot;')}"></option>`).join('');
    $('citList').textContent = `${g.env}/ folders on ${g.branch} (${gh.mode === 'token' ? 'token' : 'github.com login'}): ${folders.join(', ')}`;
    $('ghStatus').textContent = `${folders.length} folders — pick one in a CIT folder field.`;
  } catch (e) { $('ghStatus').textContent = e.message; }
}
async function onCheckRepos() {
  read();
  $('ghStatus').textContent = 'Reading GitHub…';
  try {
    const gh = await createGitHub();
    for (const tr of $('feMap').querySelectorAll('tr')) {
      const repo = tr.querySelector('.fer').value.trim();
      const out = tr.querySelector('.fes');
      if (!repo) { out.textContent = 'no repo'; continue; }
      try {
        const rel = pickRelease(await gh.listReleases(repo));
        out.textContent = rel ? `latest ${normalizeVersion(rel.tag)}${rel.fallbackPrerelease ? ' (pre-release)' : ''}` : 'no release';
      } catch (e) { out.textContent = e.status === 404 ? 'repo not found / no access' : e.message; if (e.signIn) throw e; }
    }
    $('ghStatus').textContent = 'Done.';
  } catch (e) { $('ghStatus').textContent = e.message; }
}

let lastUi = {};
async function refreshTeamFromConfluence() {
  const override = $('teamPresetsUrl').value.trim();
  await setTeamPresetsPageUrl(override);
  const path = await getTeamPresetsPageUrl();
  if (!override) msg('Override cleared — using the default team presets path.', 'warn');
  let origin;
  if (isRelativeWikiPath(path)) {
    origin = await pickAtlassianOrigin();
    if (!origin) { msg(CONFLUENCE_ORIGIN_REQUIRED_MSG, 'err'); return; }
    resolveTeamPresetsAbsoluteUrl(path, origin);
  } else origin = new URL(path).origin;
  const list = await fetchTeamPresets(createClient(origin, { log: (m) => msg(m) }), path, { confluenceOrigin: origin });
  await cacheTeamPresets(list, { pageUrl: path });
  presets = await loadPresets();
  select(presets.some((p) => p.id === cur.id) ? cur.id : presets[0].id);
  msg(`Loaded ${list.length} team preset(s).`, 'ok');
}

async function init() {
  $('teamPresetsUrl').value = await getTeamPresetsPageUrlOverride();
  $('saveTeamUrl').onclick = async () => { try { await refreshTeamFromConfluence(); } catch (e) { msg(e.message, 'err'); } };
  presets = await loadPresets();
  lastUi = await loadUiState();
  select(presets.some((p) => p.id === lastUi.presetId) ? lastUi.presetId : (presets[0] && presets[0].id));
  $('preset').onchange = () => select($('preset').value);
  $('fetchCit').onclick = onFetchCit;
  $('checkRepos').onclick = onCheckRepos;
  document.querySelector('[data-c="deployment.fe_rows"]').addEventListener('change', syncMapsWithRows);
  document.querySelector('[data-c="deployment.translation.rows"]').addEventListener('change', syncMapsWithRows);
  getToken().then((t) => { $('ghToken').placeholder = t ? '(token saved)' : ''; });
  $('saveToken').onclick = async () => { await setToken($('ghToken').value); $('ghToken').value = ''; $('ghToken').placeholder = (await getToken()) ? '(token saved)' : ''; msg('GitHub token saved on this computer.'); };
  $('clearToken').onclick = async () => { await setToken(''); $('ghToken').value = ''; $('ghToken').placeholder = ''; msg('GitHub token cleared; the github.com login is used.'); };
  $('addGame').onclick = () => { cur.config.games = [...readGames(), { header: 'LGS-0xx New game', color: '#b3d4ff', epic_prefixes: ['[New game]'] }]; renderGames(); };
  $('save').onclick = () => save(read());
  $('saveAs').onclick = async () => {
    const name = prompt('Name for the new preset', `${cur.name} copy`); if (!name) return;
    const p = { ...stripMeta(read()), id: `custom-${Date.now().toString(36)}`, name, builtin: false };
    await save(p);
  };
  $('del').onclick = async () => {
    if (cur.team && !cur.overridden) { msg('Team presets cannot be deleted; reset local edits instead.', 'warn'); return; }
    if (!confirm(cur.team ? `Reset "${cur.name}" to the team preset from Confluence?` : `Delete "${cur.name}"?`)) return;
    const id = cur.id; const b = cur.team;
    await deletePreset(id); presets = await loadPresets(); select(b ? id : presets[0].id); msg(b ? 'Reset to team preset.' : 'Deleted.');
  };
  $('export').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([exportJson(presets)], { type: 'application/json' }));
    a.download = 'sprint-report-presets.json'; a.click();
  };
  $('import').onclick = () => $('importFile').click();
  $('importFile').onchange = async (ev) => {
    const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
    try {
      const list = parseImport(await f.text());
      for (const p of list) { if (presets.some((x) => x.id === p.id) && !confirm(`Replace "${p.name}"?`)) continue; await savePreset(p); }
      presets = await loadPresets(); select(list[0].id); msg(`Imported ${list.length} preset(s).`);
    } catch (e) { msg(`Import failed: ${e.message}`, 'err'); }
  };
  $('applyJson').onclick = () => {
    try {
      const p = JSON.parse($('json').value);
      const errs = validatePreset(p); if (errs.length) throw new Error(errs.join('; '));
      cur = { ...p, _area: cur._area, overridden: cur.overridden }; show(); msg('JSON applied to the form — press Save to keep it.', 'warn');
    } catch (e) { msg(`JSON not applied: ${e.message}`, 'err'); }
  };
}
init().catch((e) => msg(e.message, 'err'));
