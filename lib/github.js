// Read-only GitHub access for the Translation (CIT commits) and FE (releases) auto-fill.
//   * default: the user's logged-in github.com session — fetches run inside a github.com tab
//     (chrome.scripting.executeScript), same-origin, session cookies. No token.
//   * optional: a fine-grained token (Contents: read) stored in chrome.storage.local, used with api.github.com.
// Web endpoints used (shapes checked on github.com, Dec 2026):
//   commits of a path : GET /<o>/<r>/commits/<branch>/<path>  Accept: application/json
//                       -> payload.commitsRefRoute.commitGroups[].commits[] {oid, shortMessage, committedDate}
//                       fallback: /<o>/<r>/commits/<branch>/<path>.atom (Atom XML: <entry><title>…<link href=…/commit/sha>)
//   folder listing    : GET /<o>/<r>/tree/<branch>/<path>     Accept: application/json
//                       -> payload.codeViewTreeRoute.tree.items[] {name, path, contentType: "directory"}
//   releases          : GET /<o>/<r>/releases                 Accept: application/json
//                       -> payload["releasesIndexRoute.Results"].value = HTML with <section id="release-TAG">,
//                          "Latest" / "Pre-release" / "Draft" labels
//                       fallback: /<o>/<r>/releases.atom + /<o>/<r>/releases/latest redirect

export class GitHubError extends Error {
  constructor(msg, { signIn = false, status = 0 } = {}) { super(msg); this.signIn = signIn; this.status = status; }
}

/** Runs in the github.com tab. Self-contained. */
async function ghFetch(url, accept) {
  try {
    const r = await fetch(url, { method: 'GET', credentials: 'include', redirect: 'follow',
      headers: accept ? { Accept: accept } : {} });
    return { status: r.status, ok: r.ok, text: await r.text(), url: r.url,
      contentType: r.headers.get('content-type') || '', redirected: r.redirected };
  } catch (e) {
    return { status: 0, ok: false, text: String((e && e.message) || e), url };
  }
}

function waitForTab(tabId, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { chrome.tabs.onUpdated.removeListener(fn); reject(new Error('Timed out opening the GitHub tab')); }, timeoutMs);
    function fn(id, info) {
      if (id === tabId && info.status === 'complete') { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); resolve(); }
    }
    chrome.tabs.onUpdated.addListener(fn);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); resolve(); } });
  });
}

let ghLoginTabId = null;
async function ensureGitHubTab() {
  const tabs = await chrome.tabs.query({ url: 'https://github.com/*' });
  const ready = tabs.find((t) => t.status === 'complete') || tabs[0];
  if (ready) { if (ready.status !== 'complete') await waitForTab(ready.id); return ready.id; }
  if (ghLoginTabId !== null) {
    try { await chrome.tabs.get(ghLoginTabId); throw new GitHubError('Log in to GitHub, then press ↻.', { signIn: true }); }
    catch (e) { if (e.signIn) throw e; ghLoginTabId = null; }
  }
  const tab = await chrome.tabs.create({ url: 'https://github.com/', active: false });
  await waitForTab(tab.id);
  return tab.id;
}

async function tabTransport(url, accept) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const tabId = await ensureGitHubTab();
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: ghFetch, args: [url, accept || null] });
      return res.result;
    } catch (e) { if (attempt) throw e; }
  }
  return null;
}

const TOKEN_KEY = 'github:token';
export async function getToken() {
  try { const o = await chrome.storage.local.get(TOKEN_KEY); return (o[TOKEN_KEY] || '').trim(); } catch { return ''; }
}
export async function setToken(tok) {
  const t = String(tok || '').trim();
  if (t) await chrome.storage.local.set({ [TOKEN_KEY]: t }); else await chrome.storage.local.remove(TOKEN_KEY);
}

const encPath = (p) => String(p).split('/').filter(Boolean).map(encodeURIComponent).join('/');

/** GitHub reader. mode: 'session' | 'token' (auto: token if one is saved). */
export async function createGitHub({ mode = 'auto', transport = null, fetchFn = null, token = null } = {}) {
  const tok = token ?? (mode === 'session' ? '' : await getToken());
  const useToken = mode === 'token' || (mode === 'auto' && Boolean(tok));
  const web = transport || tabTransport;
  const fx = fetchFn || ((...a) => fetch(...a));

  async function webGet(path, accept = 'application/json') {
    const res = await web(`https://github.com${path}`, accept);
    if (!res) throw new GitHubError(`No response from GitHub for ${path}`);
    const finalUrl = res.url || '';
    if (/\/login|\/sessions?\//.test(finalUrl) || res.status === 401) {
      throw new GitHubError('Log in to GitHub, then press ↻.', { signIn: true, status: res.status });
    }
    return res;
  }
  async function apiGet(path) {
    const r = await fx(`https://api.github.com${path}`, { headers: { Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${tok}`, 'X-GitHub-Api-Version': '2022-11-28' } });
    const text = await r.text();
    if (r.status === 401) throw new GitHubError('GitHub token rejected (401). Check the token in the preset editor.', { status: 401 });
    let json = null; try { json = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, ok: r.ok, json, text };
  }
  const notFound = (res, what) => new GitHubError(`${what}: not found or not visible (HTTP ${res.status}). `
    + (useToken ? 'Check the token has access to this repository.' : 'If you are not logged in to GitHub, log in, then press ↻.'),
    { status: res.status, signIn: false });

  return {
    mode: useToken ? 'token' : 'session',

    /** Sub-folders of <repo>/<root> on branch. */
    async listFolders(repo, branch, root) {
      if (useToken) {
        const r = await apiGet(`/repos/${repo}/contents/${encPath(root)}?ref=${encodeURIComponent(branch)}`);
        if (!r.ok) throw notFound(r, `${repo}/${root}`);
        return (r.json || []).filter((e) => e.type === 'dir').map((e) => e.name);
      }
      const res = await webGet(`/${repo}/tree/${encodeURIComponent(branch)}/${encPath(root)}`);
      if (res.status === 404) throw notFound(res, `${repo}/${root}`);
      if (!res.ok) throw new GitHubError(`GitHub ${repo}/${root}: HTTP ${res.status}`, { status: res.status });
      const d = JSON.parse(res.text);
      const items = (((d.payload || {}).codeViewTreeRoute || {}).tree || {}).items || [];
      return items.filter((i) => i.contentType === 'directory').map((i) => i.name);
    },

    /** Newest commits (up to `limit`) on branch touching path -> [{sha, message, date, url}]. */
    async listCommits(repo, branch, path, limit = 20) {
      if (useToken) {
        const r = await apiGet(`/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=${limit}`);
        if (!r.ok) throw notFound(r, `${repo} commits for ${path}`);
        return (r.json || []).map((c) => ({ sha: c.sha, message: (c.commit || {}).message || '',
          date: (((c.commit || {}).committer || {}).date) || null, url: c.html_url }));
      }
      const p = `/${repo}/commits/${encodeURIComponent(branch)}/${encPath(path)}`;
      try {
        const res = await webGet(p);
        if (res.status === 404) throw notFound(res, `${repo} commits for ${path}`);
        if (res.ok && /json/.test(res.contentType || '')) {
          const list = commitsFromJson(JSON.parse(res.text));
          if (list.length) return list.slice(0, limit);
        }
      } catch (e) { if (e.signIn || e.status === 404) throw e; }
      const atom = await webGet(`${p}.atom`, 'application/atom+xml');
      if (atom.status === 404) throw notFound(atom, `${repo} commits for ${path}`);
      if (!atom.ok) throw new GitHubError(`GitHub ${repo} commits for ${path}: HTTP ${atom.status}`, { status: atom.status });
      return commitsFromAtom(atom.text).slice(0, limit);
    },

    /** Releases newest first -> [{tag, name, draft, prerelease, latest, url, published_at}]. */
    async listReleases(repo) {
      if (useToken) {
        const r = await apiGet(`/repos/${repo}/releases?per_page=30`);
        if (!r.ok) throw notFound(r, `${repo} releases`);
        return (r.json || []).map((x) => ({ tag: x.tag_name, name: x.name || x.tag_name, draft: Boolean(x.draft),
          prerelease: Boolean(x.prerelease), latest: false, url: x.html_url, published_at: x.published_at || x.created_at }));
      }
      try {
        const res = await webGet(`/${repo}/releases`);
        if (res.status === 404) throw notFound(res, `${repo} releases`);
        if (res.ok && /json/.test(res.contentType || '')) {
          const list = releasesFromJson(JSON.parse(res.text), repo);
          if (list) return list;
        }
      } catch (e) { if (e.signIn || e.status === 404) throw e; }
      // fallback: Atom feed (published releases, newest first) + which one GitHub marks "latest"
      const atom = await webGet(`/${repo}/releases.atom`, 'application/atom+xml');
      if (atom.status === 404) throw notFound(atom, `${repo} releases`);
      const list = releasesFromAtom(atom.text);
      const latest = await webGet(`/${repo}/releases/latest`, 'text/html');
      const m = /\/releases\/tag\/([^/?#]+)/.exec(latest.url || '');
      const latestTag = m ? decodeURIComponent(m[1]) : null;
      return list.map((x) => ({ ...x, latest: latestTag !== null && x.tag === latestTag }));
    },
  };
}

// ------------------------------------------------------------------ parsers
export function commitsFromJson(d) {
  const groups = (((d || {}).payload || {}).commitsRefRoute || {}).commitGroups || [];
  const out = [];
  for (const g of groups) {
    for (const c of g.commits || []) {
      out.push({ sha: c.oid, message: c.shortMessage || '', date: c.committedDate || c.authoredDate || null,
        url: `https://github.com${c.url || ''}` });
    }
  }
  return out;
}

const xmlText = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

export function commitsFromAtom(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const link = /<link[^>]*href="([^"]*\/commit\/([0-9a-f]{7,40}))"/.exec(e);
    const title = /<title>([\s\S]*?)<\/title>/.exec(e);
    const upd = /<updated>([^<]+)<\/updated>/.exec(e);
    if (!link) continue;
    out.push({ sha: link[2], message: title ? xmlText(title[1]).trim() : '', date: upd ? upd[1] : null, url: link[1] });
  }
  return out;
}

/** Releases page JSON -> list, or null if the shape is not recognised. */
export function releasesFromJson(d, repo) {
  const p = (d || {}).payload || {};
  const html = (p['releasesIndexRoute.Results'] || {}).value;
  if (typeof html !== 'string') return null;
  const out = [];
  const secs = html.split(/<section\s/).slice(1);
  for (const s of secs) {
    const a = /<a\s[^>]*href="\/[^"]+\/releases\/tag\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(s);
    if (!a) continue;
    const tag = decodeURIComponent(a[1]);
    const labels = [...s.matchAll(/class="[^"]*\bLabel\b[^"]*"[^>]*>([\s\S]*?)<\/span>/g)].map((x) => x[1].replace(/<[^>]+>/g, '').trim());
    const dt = /<relative-time[^>]*datetime="([^"]+)"/.exec(s);
    out.push({ tag, name: xmlText(a[2].replace(/<[^>]+>/g, '')).trim() || tag,
      latest: labels.some((l) => /^latest$/i.test(l)), prerelease: labels.some((l) => /^pre-?release$/i.test(l)),
      draft: labels.some((l) => /^draft$/i.test(l)), url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
      published_at: dt ? dt[1] : null });
  }
  if (!out.length && !/releases/i.test(html)) return null;
  return out;
}

export function releasesFromAtom(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const link = /<link[^>]*href="([^"]*\/releases\/tag\/([^"]+))"/.exec(e);
    if (!link) continue;
    const title = /<title>([\s\S]*?)<\/title>/.exec(e);
    const upd = /<updated>([^<]+)<\/updated>/.exec(e);
    const tag = decodeURIComponent(link[2]);
    out.push({ tag, name: title ? xmlText(title[1]).trim() : tag, draft: false, prerelease: false, latest: false,
      url: link[1], published_at: upd ? upd[1] : null });
  }
  return out;
}
