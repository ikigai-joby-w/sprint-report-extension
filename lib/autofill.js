// Translation (CIT commit versions) and FE (latest release) auto-fill from GitHub.
import * as A from './adf.js';

export const DEFAULT_GITHUB = { owner: '', tolgee_repo: '', branch: 'main', env: 'CIT' };

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "sync CIT/game-a/20260101-1 from S3" -> {folder, version}; tolerant of spacing/case. */
export function parseSyncMessage(message, env = 'CIT', folder = null) {
  const first = String(message || '').split(/\r?\n/)[0];
  const f = folder ? esc(folder) : '([^\\s/]+)';
  const rx = new RegExp(`^\\s*sync\\s+${esc(env)}\\s*/\\s*${f}\\s*/\\s*(\\d{8}\\s*-\\s*\\d+)\\s+from\\s+s3\\b`, 'i');
  const m = rx.exec(first);
  if (!m) return null;
  return folder ? { folder, version: m[1].replace(/\s+/g, '') } : { folder: m[1], version: m[2].replace(/\s+/g, '') };
}

/** First commit (newest first, max `limit`) whose message is a sync for this folder. */
export function pickSyncCommit(commits, env, folder, limit = 20) {
  const list = (commits || []).slice(0, limit);
  for (let i = 0; i < list.length; i++) {
    const p = parseSyncMessage(list[i].message, env, folder);
    if (p) return { ...list[i], version: p.version, skipped: i, checked: list.length };
  }
  return { none: true, checked: list.length, latest: list[0] || null };
}

/** Latest stable release: GitHub's "Latest" if stable, else newest non-draft non-prerelease; if none, newest non-draft. */
export function pickRelease(releases) {
  const list = (releases || []).filter((r) => !r.draft);
  if (!list.length) return null;
  const latest = list.find((r) => r.latest && !r.prerelease);
  if (latest) return { ...latest, fallbackPrerelease: false };
  const stable = list.find((r) => !r.prerelease);
  if (stable) return { ...stable, fallbackPrerelease: false };
  return { ...list[0], fallbackPrerelease: true };
}

/** Tag -> cell text, as the reports write it: no leading "v" ("v1.2.0" -> "1.2.0"). */
export const normalizeVersion = (tag) => String(tag || '').trim().replace(/^v(?=\d)/i, '');

export const feRows = (cfg) => ((cfg.deployment || {}).fe_rows || []).map((r) => (typeof r === 'string' ? { label: r, repo: '' } : r));

/** CIT folder for a Translation row: explicit mapping, else the row name itself. '' = do not fill. */
export function folderFor(cfg, row) {
  const map = (((cfg.deployment || {}).translation || {}).folders) || {};
  if (Object.prototype.hasOwnProperty.call(map, row)) return String(map[row] || '').trim();
  return row;
}
export function repoFor(cfg, label) {
  const r = feRows(cfg).find((x) => x.label === label);
  return r ? String(r.repo || '').trim() : '';
}

/**
 * fetchAutofill(gh, cfg, {translation, fe}, progress)
 * -> { translation: {row: {folder, version, url, sha, skipped, warning} | {folder, error}},
 *      fe: {label: {repo, version, url, tag, warning} | {repo, error}}, warnings: [], mode }
 */
export async function fetchAutofill(gh, cfg, opts = {}, progress = () => {}) {
  const g = { ...DEFAULT_GITHUB, ...(((cfg.deployment || {}).github) || {}) };
  const repo = `${g.owner}/${g.tolgee_repo}`;
  const out = { translation: {}, fe: {}, warnings: [], mode: gh.mode };
  if (opts.translation) {
    const rows = [...new Set([...(((cfg.deployment || {}).translation || {}).rows || []), ...(opts.translationRows || [])])];
    const cache = new Map();
    for (const row of rows) {
      const folder = folderFor(cfg, row);
      if (!folder) { out.translation[row] = { folder: '', error: 'no CIT folder mapped' }; continue; }
      progress(`GitHub: ${g.env}/${folder} commits…`);
      try {
        if (!cache.has(folder)) cache.set(folder, await gh.listCommits(repo, g.branch, `${g.env}/${folder}`, 20));
        const commits = cache.get(folder);
        if (!commits.length) { out.translation[row] = { folder, error: `no commits on ${g.branch} for ${g.env}/${folder}` }; continue; }
        const pick = pickSyncCommit(commits, g.env, folder, 20);
        if (pick.none) {
          out.translation[row] = { folder, error: `none of the last ${pick.checked} commits on ${g.env}/${folder} is "sync ${g.env}/${folder}/<version> from S3"`
            + (pick.latest ? ` (latest: "${String(pick.latest.message).split('\n')[0]}")` : '') };
          continue;
        }
        const rec = { folder, version: pick.version, sha: pick.sha, url: pick.url || `https://github.com/${repo}/commit/${pick.sha}`,
          date: pick.date, skipped: pick.skipped };
        if (pick.skipped > 0) {
          rec.warning = `${row}: latest commit on ${g.env}/${folder} is not a sync message; used the ${pick.skipped + 1}. newest commit (${pick.version}).`;
          out.warnings.push(rec.warning);
        }
        out.translation[row] = rec;
      } catch (e) {
        if (e.signIn) throw e;
        out.translation[row] = { folder, error: e.message };
      }
    }
  }
  if (opts.fe) {
    const cache = new Map();
    const list = [...feRows(cfg)];
    for (const l of opts.feLabels || []) if (!list.some((r) => r.label === l)) list.push({ label: l, repo: '' });
    for (const r of list) {
      const repoName = String(r.repo || '').trim();
      if (!repoName) { out.fe[r.label] = { repo: '', error: 'no GitHub repo mapped' }; continue; }
      progress(`GitHub: ${repoName} releases…`);
      try {
        if (!cache.has(repoName)) cache.set(repoName, await gh.listReleases(repoName));
        const rel = pickRelease(cache.get(repoName));
        if (!rel) { out.fe[r.label] = { repo: repoName, error: 'no release' }; continue; }
        const rec = { repo: repoName, tag: rel.tag, version: normalizeVersion(rel.tag), url: rel.url, published_at: rel.published_at };
        if (rel.fallbackPrerelease) { rec.warning = `${r.label}: only pre-releases exist; used ${rel.tag}.`; out.warnings.push(rec.warning); }
        out.fe[r.label] = rec;
      } catch (e) {
        if (e.signIn) throw e;
        out.fe[r.label] = { repo: repoName, error: e.message };
      }
    }
  }
  for (const [kind, m] of [['Translation', out.translation], ['FE', out.fe]]) {
    for (const [k, v] of Object.entries(m)) if (v.error) out.warnings.push(`${kind} ${k}: ${v.error} – left as is.`);
  }
  return out;
}

/** ADF cell content for an auto-filled value: the version linked to the commit / release. */
export const autofillCell = (rec) => [A.p(A.link(rec.version, rec.url))];
