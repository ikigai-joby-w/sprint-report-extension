// Save the report as a Confluence DRAFT (REST v2, ADF body). Never publishes: the user reviews
// the draft in the editor and presses Publish / Update themselves.
//   * new title            -> POST /wiki/api/v2/pages {status: "draft", parentId: <folder>}
//   * own draft, same title -> PUT that draft (status "draft")
//   * published page       -> mode "draft" (default): PUT {status: "draft"} = unpublished changes on
//                             top of the live page; mode "direct": PUT {status: "current"} (publishes)
// Non-empty Deployment cells of the existing page/draft are kept unless overwriteDeployment.
import { build, reportTitle } from './render.js';
import { spaceId, cql, liveDeploymentFromAdf } from './collect.js';
import { pageIdFromUrl } from './filldevs.js';

const cqlStr = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export async function findByTitle(client, spaceKey, sid, title) {
  const hits = new Map();
  // published pages (CQL, as the Python tool does)
  for (const r of await cql(client, `type = page AND space = "${cqlStr(spaceKey)}" AND title = "${cqlStr(title)}"`, 5)) {
    hits.set(String(r.id), { id: String(r.id), status: r.status || 'current', title: r.title });
  }
  // drafts are not in CQL; v2 lists the caller's own drafts
  try {
    const d = await client.get('/wiki/api/v2/pages', { 'space-id': sid, title, status: ['current', 'draft'], limit: 25 });
    for (const r of d.results || []) {
      if (r.title !== title) continue;
      const prev = hits.get(String(r.id));
      hits.set(String(r.id), { id: String(r.id), status: prev && prev.status === 'current' ? 'current' : r.status, title: r.title });
    }
  } catch (e) { /* older sites: CQL result is enough */ }
  return [...hits.values()];
}

export async function getPage(client, id, { draft = false, body = true } = {}) {
  const q = body ? { 'body-format': 'atlas_doc_format' } : {};
  if (draft) q['get-draft'] = 'true';
  return client.get(`/wiki/api/v2/pages/${id}`, q);
}

export function editUrl(client, page, spaceKey) {
  const l = (page && page._links) || {};
  if (l.editui && l.base) return l.base + l.editui;
  return `${client.base}/wiki/spaces/${spaceKey}/pages/edit-v2/${page.id}`;
}

function adfBody(doc) { return { representation: 'atlas_doc_format', value: JSON.stringify(doc) }; }

/** PUT with the version numbers Confluence may expect for drafts; first success wins. */
async function putPage(client, id, payload, versions) {
  let lastErr = null;
  for (const v of [...new Set(versions.filter((x) => Number.isInteger(x) && x > 0))]) {
    try {
      return await client.put(`/wiki/api/v2/pages/${id}`, { ...payload, id, version: { number: v, message: payload.message || '' } });
    } catch (e) {
      lastErr = e;
      if (![400, 409].includes(e.status)) throw e;
    }
  }
  throw lastErr;
}

function parseAdf(page) {
  const v = (((page || {}).body || {}).atlas_doc_format || {}).value;
  if (!v) return null;
  try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; }
}

/**
 * saveDraft(client, cfg, snap, params, progress)
 * params: {titlePrefix, overwriteDeployment, existingMode: 'draft'|'direct', pageUrl, spaceKey, folderId}
 * -> {action, id, title, editUrl, viewUrl, summary}
 */
export async function saveDraft(client, cfg, snap, params = {}, progress = () => {}) {
  const conf = cfg.confluence;
  const spaceKey = params.spaceKey || conf.space_key;
  const folderId = String(params.folderId || conf.parent_folder_id || '');
  const title = reportTitle(cfg, snap.sprint.number, params.titlePrefix);
  const overwrite = Boolean(params.overwriteDeployment);
  const render = (pageUrl, live) => build(snap, cfg, { pageUrl: params.pageUrl || pageUrl, liveDeployment: live || {},
    overwriteDeployment: overwrite, overwriteFe: params.overwriteFe, overwriteTranslation: params.overwriteTranslation });
  const pageBase = `${client.base}/wiki/spaces/${spaceKey}/pages/`;

  progress(`Confluence: looking for "${title}" in ${spaceKey}…`);
  const sid = await spaceId(client, spaceKey);
  const hits = await findByTitle(client, spaceKey, sid, title);
  const current = hits.filter((h) => h.status === 'current');
  const drafts = hits.filter((h) => h.status === 'draft');
  if (current.length > 1) throw new Error(`${current.length} pages already titled "${title}" (${current.map((h) => h.id).join(', ')}); refusing to guess which to update.`);
  if (!current.length && drafts.length > 1) throw new Error(`${drafts.length} drafts titled "${title}" (${drafts.map((h) => h.id).join(', ')}); delete the extra drafts first.`);

  const target = current[0] || drafts[0];
  if (target) {
    const isPublished = target.status === 'current';
    // read the newest content the user can see (their unpublished draft first)
    let page = null;
    if (isPublished) { try { page = await getPage(client, target.id, { draft: true }); } catch { page = null; } }
    if (!page || !parseAdf(page)) page = await getPage(client, target.id, { draft: !isPublished });
    const live = overwrite ? {} : liveDeploymentFromAdf(parseAdf(page));
    const { doc, summary } = render(pageBase + target.id, live);
    const direct = isPublished && params.existingMode === 'direct';
    progress(direct ? `Updating published page ${target.id}…` : `Saving draft changes on page ${target.id} (not published)…`);
    const meta = isPublished ? await getPage(client, target.id, { body: false }) : page;
    const vn = ((meta || {}).version || {}).number || 1;
    const res = await putPage(client, target.id, { status: direct ? 'current' : 'draft', title, body: adfBody(doc),
      message: 'AI sprint report (extension)' }, direct ? [vn + 1] : [vn + 1, vn, 1]);
    return { action: direct ? 'updated-published' : (isPublished ? 'draft-on-published' : 'updated-draft'),
      id: target.id, title, editUrl: editUrl(client, { ...(res || {}), id: target.id }, spaceKey),
      viewUrl: pageBase + target.id, summary, kept: summary.preserved_deployment };
  }

  if (!folderId) throw new Error('No target folder/parent id set in the preset (Confluence → parent folder id).');
  progress(`Creating draft "${title}" under ${folderId}…`);
  const first = render(null, {});
  const created = await client.post('/wiki/api/v2/pages', { spaceId: sid, status: 'draft', title, parentId: folderId,
    body: adfBody(first.doc) });
  const id = String(created.id);
  // second pass: point the Version Tag link at this page's Devs Part anchor
  const { doc, summary } = render(pageBase + id, {});
  const vn = ((created.version || {}).number) || 1;
  let res = created;
  try {
    res = await putPage(client, id, { status: 'draft', title, body: adfBody(doc), message: 'Link Version Tag to Devs Part' },
      [vn, vn + 1, 1]) || created;
  } catch (e) {
    progress(`Note: could not relink Version Tag (${e.message}); fix the link by hand.`);
  }
  return { action: 'created-draft', id, title, editUrl: editUrl(client, { ...created, ...(res || {}), id }, spaceKey),
    viewUrl: pageBase + id, summary, kept: [] };
}

// ------------------------------------------------------------ Fill Devs Part
async function readNewest(client, id) {
  // the user's unpublished draft first (get-draft), else the current version
  let page = null;
  try { page = await getPage(client, id, { draft: true }); } catch { page = null; }
  if (!page || !parseAdf(page)) page = await getPage(client, id);
  return page;
}

/**
 * Resolve the page to fill.
 * target: {pageId} | {currentTabUrl} | {title | titles[], spaceKey}
 */
export async function resolveTargetPage(client, cfg, target = {}) {
  if (target.pageId) return String(target.pageId);
  if (target.currentTabUrl) {
    const id = pageIdFromUrl(target.currentTabUrl);
    if (id) return id;
  }
  // target.titles: candidate titles tried in order (e.g. the plain report title, then with the AI prefix)
  const titles = target.titles || (target.title ? [target.title] : null);
  if (titles) {
    const spaceKey = target.spaceKey || cfg.confluence.space_key;
    const sid = await spaceId(client, spaceKey);
    for (const title of titles) {
      const hits = await findByTitle(client, spaceKey, sid, title);
      const cur = hits.filter((h) => h.status === 'current');
      if (cur.length > 1) throw new Error(`${cur.length} pages titled "${title}"; paste the page URL instead.`);
      if (cur.length === 1) return cur[0].id;
      if (hits.length === 1) return hits[0].id;
    }
    throw new Error(`No page titled ${titles.map((t) => `"${t}"`).join(' or ')} in ${spaceKey}. Open the report or paste its URL.`);
  }
  throw new Error('No target page.');
}

/** Read the page (newest draft or current) -> {id, title, status, version, doc, spaceKey?}. */
export async function readPageForFill(client, id) {
  const page = await readNewest(client, id);
  const doc = parseAdf(page);
  if (!doc) throw new Error(`Could not read the content of page ${id}.`);
  return { id: String(id), title: page.title, status: page.status, version: (page.version || {}).number || 1, doc,
    spaceId: page.spaceId };
}

/** Save the filled document as draft changes (never publishes), or directly if existingMode === 'direct'. */
export async function saveFilledPage(client, page, doc, { existingMode = 'draft', spaceKey = 'RS' } = {}) {
  const direct = page.status === 'current' && existingMode === 'direct';
  const meta = page.status === 'current' ? await getPage(client, page.id, { body: false }) : null;
  const vn = ((meta || {}).version || {}).number || page.version || 1;
  const res = await putPage(client, page.id, { status: direct ? 'current' : 'draft', title: page.title, body: adfBody(doc),
    message: 'Fill Devs Part from GitHub (extension)' }, direct ? [vn + 1] : [vn + 1, vn, 1]);
  return { action: direct ? 'updated-published' : (page.status === 'current' ? 'draft-on-published' : 'updated-draft'),
    id: page.id, title: page.title, editUrl: editUrl(client, { ...(res || {}), id: page.id }, spaceKey),
    viewUrl: `${client.base}/wiki/spaces/${spaceKey}/pages/${page.id}` };
}
