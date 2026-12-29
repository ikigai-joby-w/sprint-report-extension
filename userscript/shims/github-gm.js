import { GitHubError, commitsFromJson, commitsFromAtom, releasesFromJson, releasesFromAtom } from '../../lib/github.js';

const TOKEN_KEY = 'github:token';
const encPath = (p) => String(p).split('/').filter(Boolean).map(encodeURIComponent).join('/');

export async function getToken() {
  return String(GM_getValue(TOKEN_KEY, '') || '').trim();
}
export async function setToken(tok) {
  const t = String(tok || '').trim();
  if (t) GM_setValue(TOKEN_KEY, t); else GM_deleteValue(TOKEN_KEY);
}

function gmRequest(url, { method = 'GET', headers = {}, anonymous = false } = {}) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method, url, headers,
      anonymous,
      onload: (r) => {
        const ct = (r.responseHeaders || '').match(/content-type:\s*([^\r\n]+)/i);
        resolve({ status: r.status, ok: r.status >= 200 && r.status < 300, text: r.responseText,
          url: r.finalUrl || url, contentType: ct ? ct[1] : '' });
      },
      onerror: () => reject(new GitHubError('GitHub request failed')),
    });
  });
}

export async function createGitHub({ mode = 'auto', transport = null, fetchFn = null, token = null } = {}) {
  const tok = token ?? (mode === 'session' ? '' : await getToken());
  const useToken = mode === 'token' || (mode === 'auto' && Boolean(tok));
  const web = transport || ((path, accept) => gmRequest(`https://github.com${path}`, {
    headers: accept ? { Accept: accept } : {},
    anonymous: false,
  }));
  const fx = fetchFn || ((url, init) => gmRequest(url, { headers: init.headers, anonymous: false }));

  async function webGet(path, accept = 'application/json') {
    const res = await web(path, accept);
    if (!res) throw new GitHubError(`No response from GitHub for ${path}`);
    if (/\/login|\/sessions?\//.test(res.url || '') || res.status === 401) {
      throw new GitHubError('Log in to GitHub (github.com tab), then press ↻.', { signIn: true, status: res.status });
    }
    return res;
  }
  async function apiGet(path) {
    const r = await fx(`https://api.github.com${path}`, { headers: { Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${tok}`, 'X-GitHub-Api-Version': '2022-11-28' } });
    const text = r.text;
    if (r.status === 401) throw new GitHubError('GitHub token rejected (401).', { status: 401 });
    let json = null; try { json = JSON.parse(text); } catch { /* */ }
    return { status: r.status, ok: r.ok, json, text };
  }
  const notFound = (res, what) => new GitHubError(`${what}: not found (HTTP ${res.status}).`, { status: res.status });

  return {
    mode: useToken ? 'token' : 'session',
    async listFolders(repo, branch, root) {
      if (useToken) {
        const r = await apiGet(`/repos/${repo}/contents/${encPath(root)}?ref=${encodeURIComponent(branch)}`);
        if (!r.ok) throw notFound(r, `${repo}/${root}`);
        return (r.json || []).filter((e) => e.type === 'dir').map((e) => e.name);
      }
      const res = await webGet(`/${repo}/tree/${encodeURIComponent(branch)}/${encPath(root)}`);
      if (res.status === 404) throw notFound(res, `${repo}/${root}`);
      const d = JSON.parse(res.text);
      const items = (((d.payload || {}).codeViewTreeRoute || {}).tree || {}).items || [];
      return items.filter((i) => i.contentType === 'directory').map((i) => i.name);
    },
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
        if (res.ok && /json/.test(res.contentType || '')) {
          const list = commitsFromJson(JSON.parse(res.text));
          if (list.length) return list.slice(0, limit);
        }
      } catch (e) { if (e.signIn || e.status === 404) throw e; }
      const atom = await webGet(`${p}.atom`, 'application/atom+xml');
      return commitsFromAtom(atom.text).slice(0, limit);
    },
    async listReleases(repo) {
      if (useToken) {
        const r = await apiGet(`/repos/${repo}/releases?per_page=30`);
        if (!r.ok) throw notFound(r, `${repo} releases`);
        return (r.json || []).map((x) => ({ tag: x.tag_name, name: x.name || x.tag_name, draft: Boolean(x.draft),
          prerelease: Boolean(x.prerelease), latest: false, url: x.html_url, published_at: x.published_at || x.created_at }));
      }
      const res = await webGet(`/${repo}/releases`);
      if (res.ok && /json/.test(res.contentType || '')) {
        const list = releasesFromJson(JSON.parse(res.text), repo);
        if (list) return list;
      }
      const atom = await webGet(`/${repo}/releases.atom`, 'application/atom+xml');
      return releasesFromAtom(atom.text);
    },
  };
}