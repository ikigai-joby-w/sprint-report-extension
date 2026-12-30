// Tampermonkey storage backend matching lib/storage.js (single JSON bag in GM_setValue).
import { validatePreset } from '../../lib/presets.js';
import { DEFAULT_TEAM_PRESETS_PAGE_URL } from '../../lib/team-presets.js';

const PREFIX = 'preset:';
const TEAM_URL_KEY = 'settings:teamPresetsPageUrl';
const TEAM_CACHE_KEY = 'teamPresets:cache';
const BAG_KEY = 'sre:storage';
const clone = (x) => JSON.parse(JSON.stringify(x));

let teamPresetsOverride = null;
export function __setTeamPresetsForTests(presets) { teamPresetsOverride = presets; }

function readBag() {
  try { return JSON.parse(GM_getValue(BAG_KEY, '{}')); } catch { return {}; }
}
function writeBag(bag) { GM_setValue(BAG_KEY, JSON.stringify(bag)); }

const mkArea = () => ({
  async get(k) {
    const bag = readBag();
    if (k === null) return { ...bag };
    return k in bag ? { [k]: bag[k] } : {};
  },
  async set(o) {
    const bag = readBag();
    Object.assign(bag, o);
    writeBag(bag);
  },
  async remove(k) {
    const bag = readBag();
    delete bag[k];
    writeBag(bag);
  },
});

globalThis.chrome = { storage: { sync: mkArea(), local: mkArea() } };

const area = (name) => chrome.storage[name];

async function readArea(name) {
  const a = area(name);
  const all = await a.get(null);
  return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(PREFIX)));
}

export async function getTeamPresetsPageUrlOverride() {
  return ((await area('local').get(TEAM_URL_KEY))[TEAM_URL_KEY] || '').trim();
}
export async function getTeamPresetsPageUrl() {
  return (await getTeamPresetsPageUrlOverride()) || DEFAULT_TEAM_PRESETS_PAGE_URL;
}
export async function setTeamPresetsPageUrl(url) {
  await area('local').set({ [TEAM_URL_KEY]: (url || '').trim() });
}
export async function getCachedTeamPresets() {
  if (teamPresetsOverride) return teamPresetsOverride;
  const hit = (await area('local').get(TEAM_CACHE_KEY))[TEAM_CACHE_KEY];
  return hit && Array.isArray(hit.presets) ? hit.presets : [];
}
export async function cacheTeamPresets(presets, { fetchedAt = Date.now(), pageUrl = '' } = {}) {
  await area('local').set({ [TEAM_CACHE_KEY]: { presets: clone(presets), fetchedAt, pageUrl } });
}

export async function loadPresets() {
  const [sync, local, team] = await Promise.all([readArea('sync'), readArea('local'), getCachedTeamPresets()]);
  const saved = new Map();
  for (const src of [sync, local]) {
    for (const [k, p] of Object.entries(src)) {
      const id = k.slice(PREFIX.length);
      const cur = saved.get(id);
      if (!cur || (p.saved_at || 0) > (cur.saved_at || 0)) saved.set(id, { ...p, _area: 'local' });
    }
  }
  const out = [];
  for (const t of team) {
    const o = saved.get(t.id);
    out.push(o ? { ...o, team: true, overridden: true } : clone({ ...t, team: true }));
    saved.delete(t.id);
  }
  return [...out, ...[...saved.values()].sort((a, b) => a.name.localeCompare(b.name))];
}

export async function savePreset(preset) {
  const errs = validatePreset(preset);
  if (errs.length) throw new Error(`Preset not saved: ${errs.join('; ')}`);
  const p = clone(preset); delete p._area; delete p.overridden; delete p.team;
  p.saved_at = Date.now();
  const key = PREFIX + p.id;
  await area('local').set({ [key]: p });
  return 'local';
}

export async function deletePreset(id) {
  await area('local').remove(PREFIX + id);
}

export function exportJson(presets) {
  return JSON.stringify({ format: 'sprint-report-presets', version: 1,
    presets: presets.map((p) => { const c = clone(p); delete c._area; delete c.overridden; delete c.team; return c; }) }, null, 2);
}

export function parseImport(text) {
  const d = JSON.parse(text);
  let list;
  if (d && Array.isArray(d.presets)) list = d.presets;
  else if (d && d.config) list = [d];
  else if (d && d.team && d.jira) list = [{ id: `import-${d.team.key || Date.now().toString(36)}`, name: d.team.name, config: d, params: {} }];
  else throw new Error('Not a preset export file');
  for (const p of list) {
    const errs = validatePreset(p);
    if (errs.length) throw new Error(`Preset "${p.name || p.id}": ${errs.join('; ')}`);
  }
  return list;
}

export async function loadUiState() { return (await area('local').get('ui:last'))['ui:last'] || {}; }
export async function saveUiState(s) { await area('local').set({ 'ui:last': s }); }