// Preset storage: chrome.storage.sync (profile-wide), falling back to local when over sync quota.
// Team presets come from a Confluence page URL; personal saved presets merge on top.
import { validatePreset } from './presets.js';
import { DEFAULT_TEAM_PRESETS_PAGE_URL } from './team-presets.js';

export { DEFAULT_TEAM_PRESETS_PAGE_URL };

const PREFIX = 'preset:';
const TEAM_URL_KEY = 'settings:teamPresetsPageUrl';
const TEAM_CACHE_KEY = 'teamPresets:cache';
const clone = (x) => JSON.parse(JSON.stringify(x));
const area = (name) => (globalThis.chrome && chrome.storage && chrome.storage[name]) || null;

/** Test hook: in-memory team presets (skips cache read). */
let teamPresetsOverride = null;
export function __setTeamPresetsForTests(presets) { teamPresetsOverride = presets; }

async function readArea(name) {
  const a = area(name);
  if (!a) return {};
  const all = await a.get(null);
  return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(PREFIX)));
}

export async function getTeamPresetsPageUrlOverride() {
  const a = area('local');
  const saved = a ? (await a.get(TEAM_URL_KEY))[TEAM_URL_KEY] : '';
  return (saved || '').trim();
}

export async function getTeamPresetsPageUrl() {
  return (await getTeamPresetsPageUrlOverride()) || DEFAULT_TEAM_PRESETS_PAGE_URL;
}

export async function setTeamPresetsPageUrl(url) {
  const a = area('local');
  if (a) await a.set({ [TEAM_URL_KEY]: (url || '').trim() });
}

export async function getCachedTeamPresets() {
  if (teamPresetsOverride) return teamPresetsOverride;
  const a = area('local');
  if (!a) return [];
  const hit = (await a.get(TEAM_CACHE_KEY))[TEAM_CACHE_KEY];
  return hit && Array.isArray(hit.presets) ? hit.presets : [];
}

export async function cacheTeamPresets(presets, { fetchedAt = Date.now(), pageUrl = '' } = {}) {
  const a = area('local');
  if (a) await a.set({ [TEAM_CACHE_KEY]: { presets: clone(presets), fetchedAt, pageUrl } });
}

/** Team presets (cached) + saved personal presets. Team ids can be overridden by saved copies. */
export async function loadPresets() {
  const [sync, local, team] = await Promise.all([readArea('sync'), readArea('local'), getCachedTeamPresets()]);
  const saved = new Map();
  for (const src of [sync, local]) {
    for (const [k, p] of Object.entries(src)) {
      const id = k.slice(PREFIX.length);
      const cur = saved.get(id);
      if (!cur || (p.saved_at || 0) > (cur.saved_at || 0)) saved.set(id, { ...p, _area: src === sync ? 'sync' : 'local' });
    }
  }
  const out = [];
  const teamIds = new Set();
  for (const t of team) {
    teamIds.add(t.id);
    const o = saved.get(t.id);
    out.push(o ? { ...o, team: true, overridden: true } : clone({ ...t, team: true }));
    saved.delete(t.id);
  }
  const rest = [...saved.values()].sort((a, b) => a.name.localeCompare(b.name));
  return [...out, ...rest];
}

export async function savePreset(preset) {
  const errs = validatePreset(preset);
  if (errs.length) throw new Error(`Preset not saved: ${errs.join('; ')}`);
  const p = clone(preset); delete p._area; delete p.overridden; delete p.team;
  p.saved_at = Date.now();
  const key = PREFIX + p.id;
  try {
    await area('sync').set({ [key]: p });
    if (area('local')) await area('local').remove(key);
    return 'sync';
  } catch (e) {
    await area('local').set({ [key]: p });
    try { await area('sync').remove(key); } catch { /* ignore */ }
    return 'local';
  }
}

export async function deletePreset(id) {
  const key = PREFIX + id;
  await Promise.all(['sync', 'local'].map((n) => area(n) && area(n).remove(key)));
}

export function exportJson(presets) {
  return JSON.stringify({ format: 'sprint-report-presets', version: 1,
    presets: presets.map((p) => { const c = clone(p); delete c._area; delete c.overridden; delete c.team; return c; }) }, null, 2);
}

/** Parse an export file (or a single preset / a bare config). Returns presets. */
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

export async function loadUiState() { const a = area('local'); return a ? ((await a.get('ui:last'))['ui:last'] || {}) : {}; }
export async function saveUiState(s) { const a = area('local'); if (a) await a.set({ 'ui:last': s }); }