// Format-agnostic parsers for Confluence pages — port of sprint_report/parsing.py.
// Works on storage XML (REST API) and on the connector's HTML+ dialect.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '\u2013', mdash: '\u2014',
  hellip: '\u2026', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', middot: '\u00b7',
  bull: '\u2022', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', times: '\u00d7', rarr: '\u2192', larr: '\u2190',
  zwj: '\u200d', zwnj: '\u200c', shy: '\u00ad', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009' };

export function unescapeHtml(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    const v = ENT[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

const SPLIT_LINES = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
export const SEMVER_RE = /(?<![0-9.])(\d+\.\d+(?:\.\d+)?)(?![0-9])/;
export const TOLGEE_RE = /(?<![0-9])(\d{8}-\d+)(?![0-9])/;
const TIME_RE = /<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/i;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];
const LONG_DATE_RE = new RegExp(`\\b(${MONTH_NAMES.join('|')})\\s+(\\d{1,2}),\\s+(\\d{4})\\b`);
const ANCHOR_RES = [
  /value&quot;:&quot;([0-9A-Za-z_-]{6,})&quot;\},&quot;legacyAnchorId/,
  /"value":"([0-9A-Za-z_-]{6,})"\},"legacyAnchorId/,
  /ac:name="anchor"[\s\S]*?<ac:parameter ac:name="">([^<]+)<\/ac:parameter>/,
];
const NO_CHANGE_RE = /^\s*no[- ]?change\s*$/i;

const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

export function stripTags(fragment) {
  let t = String(fragment || '').replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/p>/gi, '\n');
  t = t.replace(/<[^>]+>/g, ' ');
  t = unescapeHtml(t);
  t = t.replace(/[ \t\u00a0]+/g, ' ');
  return t.split(SPLIT_LINES).map((x) => x.trim()).filter(Boolean).join('\n');
}

/** First date in a fragment as "YYYY-MM-DD" (or null). */
export function firstDate(fragment) {
  let m = TIME_RE.exec(fragment || '');
  if (m) return m[1];
  m = LONG_DATE_RE.exec(stripTags(fragment));
  if (m) return isoDate(Number(m[3]), MONTH_NAMES.indexOf(m[1]) + 1, Number(m[2]));
  return null;
}

export function firstAnchor(fragment) {
  for (const rx of ANCHOR_RES) {
    const m = rx.exec(fragment || '');
    if (m) return m[1];
  }
  return null;
}

/** Table rows as lists of raw cell HTML (nested tables flattened). */
export function rowsOf(html) {
  const out = [];
  for (const r of String(html).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    out.push([...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1]));
  }
  return out;
}

export function semverKey(v) {
  const nums = (String(v).match(/\d+/g) || []).slice(0, 3).map(Number);
  while (nums.length < 3) nums.push(0);
  return nums;
}
export function cmpKey(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0; const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function semverIn(t) {
  if (!t || NO_CHANGE_RE.test(t.trim())) return null;
  const m = SEMVER_RE.exec(t);
  return m ? m[1] : null;
}

// -------------------------------------------------------- Back End weekly QAT
export function parseQat(html) {
  const weeks = [];
  for (const cells of rowsOf(html)) {
    if (!cells.length) continue;
    const texts = cells.map(stripTags);
    const joined = texts.join(' ').toLowerCase();
    if (joined.includes('remote-game-server') && joined.includes('slot-game-server')) continue;
    if (cells.length === 1) continue;
    const d0 = firstDate(cells[0]);
    if (d0 !== null && cells.length >= 4 && semverIn(texts[0]) === null) {
      const vals = [1, 2, 3].map((i) => (i < texts.length ? semverIn(texts[i].split('\n')[0]) : null));
      const ph = [1, 2, 3].filter((i) => i < texts.length).every((i) => !texts[i].trim());
      weeks.push({ date: d0, anchor: firstAnchor(cells[0]), rgs: vals[0], sgs: vals[1], promo: vals[2],
        placeholder: ph, hotfixes: [], eff_rgs: null, eff_sgs: null, eff_promo: null });
      continue;
    }
    if (!weeks.length) continue;
    const vals = [0, 1, 2].map((i) => (i < texts.length ? semverIn(texts[i].split('\n')[0]) : null));
    if (!vals.some(Boolean)) continue;
    let hd = null;
    for (const c of cells) { hd = firstDate(c); if (hd) break; }
    weeks[weeks.length - 1].hotfixes.push({ rgs: vals[0], sgs: vals[1], promo: vals[2], date: hd || null });
  }
  const cur = { rgs: null, sgs: null, promo: null };
  const bump = (k, v) => {
    // carry forward, but never "downgrade" to an older hotfix line
    if (v && (cur[k] === null || cmpKey(semverKey(v), semverKey(cur[k])) >= 0)) cur[k] = v;
  };
  for (const w of weeks) {
    for (const k of Object.keys(cur)) bump(k, w[k]);
    for (const hf of w.hotfixes) for (const k of Object.keys(cur)) bump(k, hf[k]);
    w.eff_rgs = cur.rgs; w.eff_sgs = cur.sgs; w.eff_promo = cur.promo;
  }
  return weeks;
}

// ------------------------------------------------- Deployment table (HTML path)
export const cellFilled = (fragment) => Boolean(stripTags(fragment || '').trim());

/** Deployment cell HTML -> tokens (text / link / date / br). Also handles storage `<time .../>`. */
export function cellTokens(fragment) {
  if (!fragment) return [];
  let inner = fragment.replace(/^(\s*<p[^>]*>\s*)+/i, '');
  inner = inner.replace(/(\s*<\/p>\s*)+$/i, '');
  inner = inner.replace(/<\/p>\s*<p[^>]*>/gi, '<br>');
  const tokens = [];
  const rx = /(<br\s*\/?>)|(<a\b[^>]*>[\s\S]*?<\/a>)|(<time\b[^>]*\/>|<time\b[^>]*>[\s\S]*?<\/time>)|(<[^>]+>)|([^<]+)/gi;
  for (const m of inner.matchAll(rx)) {
    const raw = m[0];
    if (m[1]) tokens.push({ type: 'br' });
    else if (m[2]) {
      const href = /href="([^"]*)"/i.exec(raw);
      tokens.push({ type: 'link', href: href ? unescapeHtml(href[1]) : '', text: stripTags(raw) });
    } else if (m[3]) {
      const dt = firstDate(raw);
      if (dt) tokens.push({ type: 'date', date: dt });
      else { const tx = stripTags(raw); if (tx) tokens.push({ type: 'text', text: tx }); }
    } else if (m[4]) continue;
    else {
      const tx = unescapeHtml(raw);
      if (tx) tokens.push({ type: 'text', text: tx });
    }
  }
  return tokens;
}

/** Map repo label (e.g. "FE game-a-web") -> {dev, qa, note, *_html, *_date}. */
export function parseDeploymentTable(html) {
  let i = html.indexOf('Deployment Information</strong>');
  if (i < 0) i = html.lastIndexOf('Deployment Information');
  const seg = i >= 0 ? html.slice(i) : html;
  const out = {};
  for (const cells of rowsOf(seg)) {
    if (cells.length < 2) continue;
    const label = stripTags(cells[0]).split(/\s+/).filter(Boolean).join(' ');
    if (!label || label.toLowerCase().startsWith('repository')) continue;
    const rec = {
      dev: cells.length > 1 ? stripTags(cells[1]) : '',
      qa: cells.length > 2 ? stripTags(cells[2]) : '',
      note: cells.length > 3 ? stripTags(cells[3]) : '',
      dev_html: cells.length > 1 ? cells[1] : '',
      qa_html: cells.length > 2 ? cells[2] : '',
      note_html: cells.length > 3 ? cells[3] : '',
    };
    const d = cells.length > 1 ? firstDate(cells[1]) : null;
    if (d) rec.dev_date = d;
    const dq = cells.length > 2 ? firstDate(cells[2]) : null;
    if (dq) rec.qa_date = dq;
    out[label] = rec;
  }
  return out;
}

export function lastVersion(cellText, kind = 'semver') {
  const rx = new RegExp((kind === 'tolgee' ? TOLGEE_RE : SEMVER_RE).source, 'g');
  const found = [...String(cellText || '').matchAll(rx)].map((m) => m[1]);
  return found.length ? found[found.length - 1] : null;
}

/** Game name from the previous report's QA table header. */
export function parseQaDeviceGame(html) {
  const m = /Device tested for one hour\s*\/\s*([^<]*)</.exec(html || '');
  if (!m) return null;
  const g = unescapeHtml(m[1]).replace(/\u00a0/g, ' ').trim();
  return !g || g.includes('TBD') ? null : g;
}

export const bugKeysIn = (html) => [...new Set([...String(html).matchAll(/browse\/([A-Z][A-Z0-9]+-\d+)/g)].map((m) => m[1]))].sort();
