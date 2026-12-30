// Same-origin fetch client for Tampermonkey on *.atlassian.net/wiki/*
export class AtlassianError extends Error {
  constructor(msg, status, body) { super(msg); this.status = status; this.body = body; }
}

async function pageFetch(url, method, body, write) {
  const headers = { Accept: 'application/json' };
  if (body !== null && body !== undefined) headers['Content-Type'] = 'application/json';
  if (write) headers['X-Atlassian-Token'] = 'no-check';
  const r = await fetch(url, { method, headers, credentials: 'include',
    body: body === null || body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, ok: r.ok, text: await r.text(), url: r.url };
}

export function createClient(base, { transport = null, log = () => {} } = {}) {
  const origin = new URL(base, location.href).origin;
  const go = transport || ((url, method, body, write) => pageFetch(url, method, body, write));
  async function request(method, path, { query, body, write = false } = {}) {
    const u = new URL(path.startsWith('http') ? path : `${origin}${path}`);
    if (query) for (const [k, v] of Object.entries(query)) {
      if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, x));
      else if (v !== undefined && v !== null) u.searchParams.set(k, v);
    }
    const url = u.href;
    log(`${method} ${url}`);
    const res = await go(url, method, body, write || method !== 'GET');
    if (res.status === 401) {
      const e = new AtlassianError(`Not signed in to ${origin}. Open Jira/Confluence in this tab and reload.`, 401, res.text);
      e.signIn = true;
      throw e;
    }
    if (!res.ok) throw new AtlassianError(`HTTP ${res.status} ${path}`, res.status, res.text);
    try { return JSON.parse(res.text); } catch { return res.text; }
  }
  async function followWikiUrl(wikiUrl) {
    const u = String(wikiUrl).trim();
    const url = u.startsWith('http') ? u : new URL(u, `${origin}/`).href;
    const res = await go(url, 'GET', null, false);
    return res.url || url;
  }

  return {
    base: origin,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body, write: true }),
    put: (path, body, opts) => request('PUT', path, { ...opts, body, write: true }),
    followWikiUrl,
    request,
  };
}