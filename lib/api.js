// Same-origin Atlassian client: every request runs inside an open *.atlassian.net tab
// (chrome.scripting.executeScript), so it uses that tab's session cookies. No API token is
// stored or sent. Writes carry `X-Atlassian-Token: no-check` (Atlassian's XSRF opt-out header).

/** Runs in the Atlassian tab. Must be self-contained (it is serialized by chrome.scripting). */
async function pageFetch(url, method, body, write) {
  const headers = { Accept: 'application/json' };
  if (body !== null && body !== undefined) headers['Content-Type'] = 'application/json';
  if (write) headers['X-Atlassian-Token'] = 'no-check';
  try {
    const r = await fetch(url, { method, headers, credentials: 'include',
      body: body === null || body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ok: r.ok, text: await r.text(), url: r.url };
  } catch (e) {
    return { status: 0, ok: false, text: String(e && e.message || e), url };
  }
}

export class AtlassianError extends Error {
  constructor(msg, status, body) { super(msg); this.status = status; this.body = body; }
}

function waitForTab(tabId, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { chrome.tabs.onUpdated.removeListener(fn); reject(new Error('Timed out opening the Atlassian tab')); }, timeoutMs);
    function fn(id, info, tab) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); resolve(tab);
      }
    }
    chrome.tabs.onUpdated.addListener(fn);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); resolve(tab); } });
  });
}

let loginTabId = null;
function signInError(origin) {
  const e = new AtlassianError(`Not signed in to ${origin}. Log in in the Atlassian tab that just opened, then press ↻.`, 401, '');
  e.signIn = true;
  return e;
}

/** Origin for site-relative wiki paths: hint, then any open *.atlassian.net tab. */
export async function pickAtlassianOrigin(hintOrigin) {
  const hint = (hintOrigin || '').trim();
  if (hint) {
    try { return new URL(hint).origin; } catch { /* fall through */ }
  }
  if (!globalThis.chrome?.tabs?.query) return null;
  const tabs = await chrome.tabs.query({ url: ['https://*.atlassian.net/*'] });
  const wiki = tabs.find((t) => t.url && /\/wiki\//.test(t.url));
  const tab = wiki || tabs.find((t) => t.status === 'complete') || tabs[0];
  if (!tab?.url) return null;
  try { return new URL(tab.url).origin; } catch { return null; }
}

/** Find (or open, in the background) a tab on the Atlassian site. Opens at most one sign-in tab. */
export async function ensureAtlassianTab(base) {
  const origin = new URL(base).origin;
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  const ready = tabs.find((t) => t.status === 'complete') || tabs[0];
  if (ready) return ready.status === 'complete' ? ready : waitForTab(ready.id);
  if (loginTabId !== null) {             // we already sent the user to log in: reuse that tab
    try {
      const t = await chrome.tabs.get(loginTabId);
      await chrome.tabs.update(t.id, { active: true });
      throw signInError(origin);
    } catch (e) { if (e.signIn) throw e; loginTabId = null; }
  }
  const tab = await chrome.tabs.create({ url: `${origin}/wiki/home`, active: false });
  const done = await waitForTab(tab.id);
  const url = (await chrome.tabs.get(done.id)).url || '';
  if (!url.startsWith(origin)) {         // redirected to id.atlassian.com/login
    loginTabId = tab.id;
    await chrome.tabs.update(tab.id, { active: true });
    throw signInError(origin);
  }
  return done;
}

/**
 * client.request(method, path, {query, body}) -> parsed JSON (or text).
 * transport(url, method, body, write) can be injected (tests); default = tab injection.
 */
export function createClient(base, { transport = null, log = () => {} } = {}) {
  const origin = new URL(base).origin;
  let tabId = null;
  async function tabTransport(url, method, body, write) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (tabId === null) tabId = (await ensureAtlassianTab(origin)).id;
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: pageFetch,
          args: [url, method, body ?? null, write] });
        return res.result;
      } catch (e) {
        tabId = null; // tab closed / navigated to another origin: retry once with a fresh tab
        if (e.signIn || attempt) throw e;
      }
    }
    return null;
  }
  const send = transport || tabTransport;

  async function request(method, path, { query = null, body = null } = {}) {
    const u = new URL(path, origin);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null) continue;
        (Array.isArray(v) ? v : [v]).forEach((x) => u.searchParams.append(k, String(x)));
      }
    }
    const write = method !== 'GET';
    const res = await send(u.toString(), method, body, write);
    if (!res) throw new AtlassianError(`No response for ${method} ${u.pathname}`, 0, '');
    if (res.status === 401 || (res.status === 403 && /login|log in|authenticat/i.test(res.text || ''))) {
      const e = new AtlassianError(`Not signed in to ${origin} (HTTP ${res.status}). Open ${origin} in Chrome, log in, then press ↻.`, res.status, res.text);
      e.signIn = true;
      throw e;
    }
    if (!res.ok) {
      let msg = (res.text || '').slice(0, 600);
      try { const j = JSON.parse(res.text); msg = j.message || (j.errors && JSON.stringify(j.errors)) || (j.errorMessages || []).join('; ') || msg; } catch { /* text */ }
      throw new AtlassianError(`${method} ${u.pathname} failed (HTTP ${res.status}): ${msg}`, res.status, res.text);
    }
    if (!res.text) return null;
    try { return JSON.parse(res.text); } catch { return res.text; }
  }
  async function followWikiUrl(wikiUrl) {
    const u = String(wikiUrl).trim();
    const url = u.startsWith('http') ? u : new URL(u, `${origin}/`).href;
    const res = await send(url, 'GET', null, false);
    if (!res) throw new AtlassianError(`No response opening ${url}`, 0, '');
    return res.url || url;
  }

  return {
    base: origin,
    request,
    get: (path, query) => request('GET', path, { query }),
    post: (path, body, query) => request('POST', path, { body, query }),
    put: (path, body, query) => request('PUT', path, { body, query }),
    followWikiUrl,
    log,
  };
}
