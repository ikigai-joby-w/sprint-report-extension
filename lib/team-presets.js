import { validatePreset, normalizeTeamPreset } from './presets.js';

export const TEAM_PRESETS_FORMAT = 'sprint-report-team-presets';

/** Default team presets page (Confluence short link → page 1816395883 in space RS). */
export const DEFAULT_TEAM_PRESETS_PAGE_URL = 'https://ikigaians.atlassian.net/wiki/x/awBEb';

/** Confluence / wiki URLs: …/pages/<id>/… or …/pages/edit-v2/<id> */
export function pageIdFromWikiUrl(url) {
  if (!url) return null;
  const s = String(url).trim();
  if (/^\d+$/.test(s)) return s;
  const m = /\/pages\/(?:edit-v2\/|\d+\/)?(\d+)/.exec(s) || /\/pages\/(\d+)/.exec(s);
  return m ? m[1] : null;
}

/** True for Confluence tiny links: /wiki/x/<code> */
export function isWikiShortLink(url) {
  if (!url) return false;
  try {
    return /^\/wiki\/x\/[^/?#]+/i.test(new URL(url, 'https://example.atlassian.net').pathname);
  } catch {
    return false;
  }
}

/**
 * Page id for REST fetch: numeric /pages/… URLs, or short links via redirect (client.followWikiUrl).
 */
export async function resolveTeamPresetsPageId(pageUrl, client) {
  const direct = pageIdFromWikiUrl(pageUrl);
  if (direct) return direct;
  if (!isWikiShortLink(pageUrl)) {
    throw new Error('Team presets page URL must be a Confluence page link (/pages/<id> or /wiki/x/<code>)');
  }
  let resolvedUrl = pageUrl;
  if (client && typeof client.followWikiUrl === 'function') {
    resolvedUrl = await client.followWikiUrl(pageUrl);
  }
  const fromRedirect = pageIdFromWikiUrl(resolvedUrl);
  if (fromRedirect) return fromRedirect;
  throw new Error('Could not resolve Confluence page id from the team presets URL (short link did not redirect to a /pages/<id> URL)');
}

/** Extract team-presets JSON from Confluence storage HTML (code macro or pre/code). */
export function parseTeamPresetsFromStorage(html) {
  if (!html) throw new Error('Empty Confluence page body');
  const text = String(html);
  const candidates = [];
  const codeRe = /<code[^>]*>([\s\S]*?)<\/code>/gi;
  let m;
  while ((m = codeRe.exec(text))) candidates.push(m[1]);
  const preRe = /<pre[^>]*>([\s\S]*?)<\/pre>/gi;
  while ((m = preRe.exec(text))) candidates.push(m[1]);
  const cdataRe = /<!\[CDATA\[([\s\S]*?)\]\]>/gi;
  while ((m = cdataRe.exec(text))) candidates.push(m[1]);
  candidates.push(text);
  const decode = (s) => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").trim();
  for (const raw of candidates) {
    const chunk = decode(raw);
    const start = chunk.indexOf('{');
    if (start < 0) continue;
    try {
      const data = JSON.parse(chunk.slice(start));
      return normalizeTeamPresetsDocument(data);
    } catch { /* try next */ }
  }
  throw new Error('No JSON code block with sprint-report-team-presets found on the page');
}

export function normalizeTeamPresetsDocument(data) {
  if (!data || typeof data !== 'object') throw new Error('Team presets JSON is not an object');
  let list;
  if (data.format === TEAM_PRESETS_FORMAT && Array.isArray(data.presets)) list = data.presets;
  else if (Array.isArray(data.presets)) list = data.presets;
  else if (Array.isArray(data)) list = data;
  else throw new Error('Expected { format: "sprint-report-team-presets", presets: [...] }');
  for (const p of list) {
    const errs = validatePreset(p);
    if (errs.length) throw new Error(`Preset "${p.name || p.id}": ${errs.join('; ')}`);
  }
  return list;
}

/** Fetch team presets via an Atlassian client (extension or userscript same-origin fetch). */
export async function fetchTeamPresets(client, pageUrl) {
  const id = await resolveTeamPresetsPageId(pageUrl, client);
  const origin = new URL(pageUrl, 'https://example.atlassian.net').origin;
  const page = await client.get(`/wiki/api/v2/pages/${id}`, { query: { 'body-format': 'storage' } });
  const html = page.body?.storage?.value ?? page.body?.value ?? '';
  const raw = parseTeamPresetsFromStorage(html);
  return raw.map((p) => normalizeTeamPreset(p, origin));
}