// ==UserScript==
// @name         Sprint Test Report (Confluence)
// @namespace    https://github.com/ikigai-joby-w/sprint-report-extension
// @version      1.1.0
// @description  Generate sprint QA test reports from Jira as Confluence drafts (never auto-publishes).
// @author       ikigai-joby-w
// @match        https://*.atlassian.net/wiki/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @connect      github.com
// @connect      api.github.com
// @connect      raw.githubusercontent.com
// @updateURL    https://raw.githubusercontent.com/ikigai-joby-w/sprint-report-extension/main/userscript/sprint-report.user.js
// @downloadURL  https://raw.githubusercontent.com/ikigai-joby-w/sprint-report-extension/main/userscript/sprint-report.user.js
// ==/UserScript==

(() => {
  // userscript/shims/atlassian-client.js
  var AtlassianError = class extends Error {
    constructor(msg, status, body) {
      super(msg);
      this.status = status;
      this.body = body;
    }
  };
  async function pageFetch(url, method, body, write) {
    const headers = { Accept: "application/json" };
    if (body !== null && body !== void 0) headers["Content-Type"] = "application/json";
    if (write) headers["X-Atlassian-Token"] = "no-check";
    const r = await fetch(url, {
      method,
      headers,
      credentials: "include",
      body: body === null || body === void 0 ? void 0 : JSON.stringify(body)
    });
    return { status: r.status, ok: r.ok, text: await r.text(), url: r.url };
  }
  function createClient(base, { transport = null, log: log2 = () => {
  } } = {}) {
    const origin = new URL(base, location.href).origin;
    const go = transport || ((url, method, body, write) => pageFetch(url, method, body, write));
    async function request(method, path, { query, body, write = false } = {}) {
      const u = new URL(path.startsWith("http") ? path : `${origin}${path}`);
      if (query) for (const [k, v] of Object.entries(query)) {
        if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, x));
        else if (v !== void 0 && v !== null) u.searchParams.set(k, v);
      }
      const url = u.href;
      log2(`${method} ${url}`);
      const res = await go(url, method, body, write || method !== "GET");
      if (res.status === 401) {
        const e = new AtlassianError(`Not signed in to ${origin}. Open Jira/Confluence in this tab and reload.`, 401, res.text);
        e.signIn = true;
        throw e;
      }
      if (!res.ok) throw new AtlassianError(`HTTP ${res.status} ${path}`, res.status, res.text);
      try {
        return JSON.parse(res.text);
      } catch {
        return res.text;
      }
    }
    async function followWikiUrl(wikiUrl) {
      const u = String(wikiUrl).trim();
      const url = u.startsWith("http") ? u : new URL(u, `${origin}/`).href;
      const res = await go(url, "GET", null, false);
      return res.url || url;
    }
    return {
      base: origin,
      get: (path, opts) => request("GET", path, opts),
      post: (path, body, opts) => request("POST", path, { ...opts, body, write: true }),
      put: (path, body, opts) => request("PUT", path, { ...opts, body, write: true }),
      followWikiUrl,
      request
    };
  }

  // lib/dates.js
  var pad = (n) => String(n).padStart(2, "0");
  var WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  function toUTC(iso) {
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }
  var fmt = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  function addDays(iso, n) {
    const dt = toUTC(iso);
    dt.setUTCDate(dt.getUTCDate() + n);
    return fmt(dt);
  }
  var weekday = (iso) => (toUTC(iso).getUTCDay() + 6) % 7;
  function localDate(ts, timeZone = "Asia/Taipei") {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ts));
    const g = (t) => parts.find((x) => x.type === t).value;
    return `${g("year")}-${g("month")}-${g("day")}`;
  }
  function nowIso(timeZone = "Asia/Taipei", now = /* @__PURE__ */ new Date()) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }).formatToParts(now);
    const g = (t) => parts.find((x) => x.type === t).value;
    const asUTC = Date.UTC(+g("year"), +g("month") - 1, +g("day"), +g("hour"), +g("minute"), +g("second"));
    const off = Math.round((asUTC - Math.floor(now.getTime() / 1e3) * 1e3) / 6e4);
    const sign = off >= 0 ? "+" : "-";
    const a = Math.abs(off);
    return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}:${g("second")}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }
  function qaWindow(rdEnd, sch) {
    const qaStart = addDays(rdEnd, Number(sch.qa_start_offset_days ?? 1));
    let qaEnd = addDays(rdEnd, Number(sch.qa_end_offset_days ?? 7));
    const wd = String(sch.qa_end_weekday || "").trim().toLowerCase();
    if (wd) {
      const idx = WEEKDAYS.indexOf(wd);
      if (idx < 0) throw new Error(`Unknown qa_end_weekday: ${sch.qa_end_weekday}`);
      qaEnd = addDays(qaEnd, ((idx - weekday(qaEnd)) % 7 + 7) % 7);
    }
    return [qaStart, qaEnd];
  }

  // lib/parse.js
  var ENT = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\xA0",
    ndash: "\u2013",
    mdash: "\u2014",
    hellip: "\u2026",
    lsquo: "\u2018",
    rsquo: "\u2019",
    ldquo: "\u201C",
    rdquo: "\u201D",
    middot: "\xB7",
    bull: "\u2022",
    copy: "\xA9",
    reg: "\xAE",
    trade: "\u2122",
    times: "\xD7",
    rarr: "\u2192",
    larr: "\u2190",
    zwj: "\u200D",
    zwnj: "\u200C",
    shy: "\xAD",
    ensp: "\u2002",
    emsp: "\u2003",
    thinsp: "\u2009"
  };
  function unescapeHtml(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try {
          return String.fromCodePoint(cp);
        } catch {
          return m;
        }
      }
      const v = ENT[e.toLowerCase()];
      return v === void 0 ? m : v;
    });
  }
  var SPLIT_LINES = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
  var SEMVER_RE = /(?<![0-9.])(\d+\.\d+(?:\.\d+)?)(?![0-9])/;
  var TOLGEE_RE = /(?<![0-9])(\d{8}-\d+)(?![0-9])/;
  var TIME_RE = /<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/i;
  var MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
  ];
  var LONG_DATE_RE = new RegExp(`\\b(${MONTH_NAMES.join("|")})\\s+(\\d{1,2}),\\s+(\\d{4})\\b`);
  var ANCHOR_RES = [
    /value&quot;:&quot;([0-9A-Za-z_-]{6,})&quot;\},&quot;legacyAnchorId/,
    /"value":"([0-9A-Za-z_-]{6,})"\},"legacyAnchorId/,
    /ac:name="anchor"[\s\S]*?<ac:parameter ac:name="">([^<]+)<\/ac:parameter>/
  ];
  var NO_CHANGE_RE = /^\s*no[- ]?change\s*$/i;
  var pad2 = (n) => String(n).padStart(2, "0");
  var isoDate = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  function stripTags(fragment) {
    let t = String(fragment || "").replace(/<br\s*\/?>/gi, "\n");
    t = t.replace(/<\/p>/gi, "\n");
    t = t.replace(/<[^>]+>/g, " ");
    t = unescapeHtml(t);
    t = t.replace(/[ \t\u00a0]+/g, " ");
    return t.split(SPLIT_LINES).map((x) => x.trim()).filter(Boolean).join("\n");
  }
  function firstDate(fragment) {
    let m = TIME_RE.exec(fragment || "");
    if (m) return m[1];
    m = LONG_DATE_RE.exec(stripTags(fragment));
    if (m) return isoDate(Number(m[3]), MONTH_NAMES.indexOf(m[1]) + 1, Number(m[2]));
    return null;
  }
  function firstAnchor(fragment) {
    for (const rx of ANCHOR_RES) {
      const m = rx.exec(fragment || "");
      if (m) return m[1];
    }
    return null;
  }
  function rowsOf(html) {
    const out = [];
    for (const r of String(html).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      out.push([...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1]));
    }
    return out;
  }
  function semverKey(v) {
    const nums = (String(v).match(/\d+/g) || []).slice(0, 3).map(Number);
    while (nums.length < 3) nums.push(0);
    return nums;
  }
  function cmpKey(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i] ?? 0;
      const y = b[i] ?? 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }
  function semverIn(t) {
    if (!t || NO_CHANGE_RE.test(t.trim())) return null;
    const m = SEMVER_RE.exec(t);
    return m ? m[1] : null;
  }
  function parseQat(html) {
    const weeks = [];
    for (const cells of rowsOf(html)) {
      if (!cells.length) continue;
      const texts = cells.map(stripTags);
      const joined = texts.join(" ").toLowerCase();
      if (joined.includes("remote-game-server") && joined.includes("slot-game-server")) continue;
      if (cells.length === 1) continue;
      const d0 = firstDate(cells[0]);
      if (d0 !== null && cells.length >= 4 && semverIn(texts[0]) === null) {
        const vals2 = [1, 2, 3].map((i) => i < texts.length ? semverIn(texts[i].split("\n")[0]) : null);
        const ph = [1, 2, 3].filter((i) => i < texts.length).every((i) => !texts[i].trim());
        weeks.push({
          date: d0,
          anchor: firstAnchor(cells[0]),
          rgs: vals2[0],
          sgs: vals2[1],
          promo: vals2[2],
          placeholder: ph,
          hotfixes: [],
          eff_rgs: null,
          eff_sgs: null,
          eff_promo: null
        });
        continue;
      }
      if (!weeks.length) continue;
      const vals = [0, 1, 2].map((i) => i < texts.length ? semverIn(texts[i].split("\n")[0]) : null);
      if (!vals.some(Boolean)) continue;
      let hd = null;
      for (const c of cells) {
        hd = firstDate(c);
        if (hd) break;
      }
      weeks[weeks.length - 1].hotfixes.push({ rgs: vals[0], sgs: vals[1], promo: vals[2], date: hd || null });
    }
    const cur = { rgs: null, sgs: null, promo: null };
    const bump = (k, v) => {
      if (v && (cur[k] === null || cmpKey(semverKey(v), semverKey(cur[k])) >= 0)) cur[k] = v;
    };
    for (const w of weeks) {
      for (const k of Object.keys(cur)) bump(k, w[k]);
      for (const hf of w.hotfixes) for (const k of Object.keys(cur)) bump(k, hf[k]);
      w.eff_rgs = cur.rgs;
      w.eff_sgs = cur.sgs;
      w.eff_promo = cur.promo;
    }
    return weeks;
  }
  var cellFilled = (fragment) => Boolean(stripTags(fragment || "").trim());
  function cellTokens(fragment) {
    if (!fragment) return [];
    let inner = fragment.replace(/^(\s*<p[^>]*>\s*)+/i, "");
    inner = inner.replace(/(\s*<\/p>\s*)+$/i, "");
    inner = inner.replace(/<\/p>\s*<p[^>]*>/gi, "<br>");
    const tokens = [];
    const rx = /(<br\s*\/?>)|(<a\b[^>]*>[\s\S]*?<\/a>)|(<time\b[^>]*\/>|<time\b[^>]*>[\s\S]*?<\/time>)|(<[^>]+>)|([^<]+)/gi;
    for (const m of inner.matchAll(rx)) {
      const raw = m[0];
      if (m[1]) tokens.push({ type: "br" });
      else if (m[2]) {
        const href = /href="([^"]*)"/i.exec(raw);
        tokens.push({ type: "link", href: href ? unescapeHtml(href[1]) : "", text: stripTags(raw) });
      } else if (m[3]) {
        const dt = firstDate(raw);
        if (dt) tokens.push({ type: "date", date: dt });
        else {
          const tx = stripTags(raw);
          if (tx) tokens.push({ type: "text", text: tx });
        }
      } else if (m[4]) continue;
      else {
        const tx = unescapeHtml(raw);
        if (tx) tokens.push({ type: "text", text: tx });
      }
    }
    return tokens;
  }
  function parseDeploymentTable(html) {
    let i = html.indexOf("Deployment Information</strong>");
    if (i < 0) i = html.lastIndexOf("Deployment Information");
    const seg = i >= 0 ? html.slice(i) : html;
    const out = {};
    for (const cells of rowsOf(seg)) {
      if (cells.length < 2) continue;
      const label = stripTags(cells[0]).split(/\s+/).filter(Boolean).join(" ");
      if (!label || label.toLowerCase().startsWith("repository")) continue;
      const rec = {
        dev: cells.length > 1 ? stripTags(cells[1]) : "",
        qa: cells.length > 2 ? stripTags(cells[2]) : "",
        note: cells.length > 3 ? stripTags(cells[3]) : "",
        dev_html: cells.length > 1 ? cells[1] : "",
        qa_html: cells.length > 2 ? cells[2] : "",
        note_html: cells.length > 3 ? cells[3] : ""
      };
      const d = cells.length > 1 ? firstDate(cells[1]) : null;
      if (d) rec.dev_date = d;
      const dq = cells.length > 2 ? firstDate(cells[2]) : null;
      if (dq) rec.qa_date = dq;
      out[label] = rec;
    }
    return out;
  }
  function lastVersion(cellText, kind = "semver") {
    const rx = new RegExp((kind === "tolgee" ? TOLGEE_RE : SEMVER_RE).source, "g");
    const found = [...String(cellText || "").matchAll(rx)].map((m) => m[1]);
    return found.length ? found[found.length - 1] : null;
  }
  function parseQaDeviceGame(html) {
    const m = /Device tested for one hour\s*\/\s*([^<]*)</.exec(html || "");
    if (!m) return null;
    const g = unescapeHtml(m[1]).replace(/\u00a0/g, " ").trim();
    return !g || g.includes("TBD") ? null : g;
  }
  var bugKeysIn = (html) => [...new Set([...String(html).matchAll(/browse\/([A-Z][A-Z0-9]+-\d+)/g)].map((m) => m[1]))].sort();

  // lib/adf.js
  var uuid = () => globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => (Math.random() * 16 | 0).toString(16));
  function text(value, ...marks) {
    const n = { type: "text", text: value };
    if (marks.length) n.marks = marks;
    return n;
  }
  var strong = () => ({ type: "strong" });
  var em = () => ({ type: "em" });
  var linkMark = (href) => ({ type: "link", attrs: { href } });
  var bg = (color) => ({ type: "backgroundColor", attrs: { color } });
  var textColor = (color) => ({ type: "textColor", attrs: { color } });
  var link = (label, href, ...marks) => text(label, linkMark(href), ...marks);
  var br = () => ({ type: "hardBreak" });
  function dateChip(d) {
    const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
    return { type: "date", attrs: { timestamp: String(Date.UTC(y, m - 1, day)) } };
  }
  var card = (url) => ({ type: "inlineCard", attrs: { url } });
  function anchor(name) {
    return {
      type: "inlineExtension",
      attrs: {
        extensionType: "com.atlassian.confluence.macro.core",
        extensionKey: "anchor",
        parameters: {
          macroParams: { "": { value: name } },
          macroMetadata: { schemaVersion: { value: "1" }, title: "Anchor" }
        }
      }
    };
  }
  function inl(items) {
    const out = [];
    for (const it of items) {
      if (it === null || it === void 0) continue;
      out.push(typeof it === "string" ? text(it) : it);
    }
    return out.filter((n) => !(n.type === "text" && n.text === ""));
  }
  function p(...items) {
    const n = { type: "paragraph", content: inl(items) };
    if (!n.content.length) delete n.content;
    return n;
  }
  function bullets(...items) {
    return {
      type: "bulletList",
      content: items.map((it) => ({ type: "listItem", content: [p(...Array.isArray(it) ? it : [it])] }))
    };
  }
  var panel = (kind, ...blocks) => ({ type: "panel", attrs: { panelType: kind }, content: blocks });
  function tasks(...labels) {
    return {
      type: "taskList",
      attrs: { localId: uuid() },
      content: labels.map((lb) => ({ type: "taskItem", attrs: { localId: uuid(), state: "TODO" }, content: [text(lb)] }))
    };
  }
  function cell(blocks, opts = {}) {
    const { header = false, colspan = 1, rowspan = 1, background = null, colwidth = null } = opts;
    const list = Array.isArray(blocks) ? blocks : [blocks];
    const attrs = {};
    if (colspan !== 1) attrs.colspan = colspan;
    if (rowspan !== 1) attrs.rowspan = rowspan;
    if (background) attrs.background = background;
    if (colwidth && colwidth.length) attrs.colwidth = colwidth;
    const n = { type: header ? "tableHeader" : "tableCell", content: list.length ? list : [p()] };
    if (Object.keys(attrs).length) n.attrs = attrs;
    return n;
  }
  var row = (...cells) => ({ type: "tableRow", content: cells });
  function table(rows, { numberColumn = false, width = 760 } = {}) {
    return { type: "table", attrs: { isNumberColumnEnabled: numberColumn, layout: "default", width }, content: rows };
  }
  var doc = (...blocks) => ({ type: "doc", version: 1, content: blocks });
  function plainText(n) {
    if (!n) return "";
    if (Array.isArray(n)) return n.map(plainText).join("");
    switch (n.type) {
      case "text":
        return n.text || "";
      case "hardBreak":
        return "\n";
      case "date":
        return new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10);
      case "inlineCard":
      case "blockCard":
        return n.attrs && n.attrs.url || "";
      case "mention":
        return n.attrs && n.attrs.text || "@";
      case "status":
        return n.attrs && n.attrs.text || "";
      case "emoji":
        return n.attrs && (n.attrs.text || n.attrs.shortName) || "";
      case "paragraph":
      case "heading":
        return plainText(n.content || []) + "\n";
      default:
        return plainText(n.content || []);
    }
  }

  // lib/autofill.js
  var DEFAULT_GITHUB = { owner: "", tolgee_repo: "", branch: "main", env: "CIT" };
  var esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function parseSyncMessage(message, env = "CIT", folder = null) {
    const first = String(message || "").split(/\r?\n/)[0];
    const f = folder ? esc(folder) : "([^\\s/]+)";
    const rx = new RegExp(`^\\s*sync\\s+${esc(env)}\\s*/\\s*${f}\\s*/\\s*(\\d{8}\\s*-\\s*\\d+)\\s+from\\s+s3\\b`, "i");
    const m = rx.exec(first);
    if (!m) return null;
    return folder ? { folder, version: m[1].replace(/\s+/g, "") } : { folder: m[1], version: m[2].replace(/\s+/g, "") };
  }
  function pickSyncCommit(commits, env, folder, limit = 20) {
    const list = (commits || []).slice(0, limit);
    for (let i = 0; i < list.length; i++) {
      const p2 = parseSyncMessage(list[i].message, env, folder);
      if (p2) return { ...list[i], version: p2.version, skipped: i, checked: list.length };
    }
    return { none: true, checked: list.length, latest: list[0] || null };
  }
  function pickRelease(releases) {
    const list = (releases || []).filter((r) => !r.draft);
    if (!list.length) return null;
    const latest = list.find((r) => r.latest && !r.prerelease);
    if (latest) return { ...latest, fallbackPrerelease: false };
    const stable = list.find((r) => !r.prerelease);
    if (stable) return { ...stable, fallbackPrerelease: false };
    return { ...list[0], fallbackPrerelease: true };
  }
  var normalizeVersion = (tag) => String(tag || "").trim().replace(/^v(?=\d)/i, "");
  var feRows = (cfg) => ((cfg.deployment || {}).fe_rows || []).map((r) => typeof r === "string" ? { label: r, repo: "" } : r);
  function folderFor(cfg, row2) {
    const map = ((cfg.deployment || {}).translation || {}).folders || {};
    if (Object.prototype.hasOwnProperty.call(map, row2)) return String(map[row2] || "").trim();
    return row2;
  }
  function repoFor(cfg, label) {
    const r = feRows(cfg).find((x) => x.label === label);
    return r ? String(r.repo || "").trim() : "";
  }
  async function fetchAutofill(gh, cfg, opts = {}, progress = () => {
  }) {
    const g = { ...DEFAULT_GITHUB, ...(cfg.deployment || {}).github || {} };
    const repo = `${g.owner}/${g.tolgee_repo}`;
    const out = { translation: {}, fe: {}, warnings: [], mode: gh.mode };
    if (opts.translation) {
      const rows = [.../* @__PURE__ */ new Set([...((cfg.deployment || {}).translation || {}).rows || [], ...opts.translationRows || []])];
      const cache = /* @__PURE__ */ new Map();
      for (const row2 of rows) {
        const folder = folderFor(cfg, row2);
        if (!folder) {
          out.translation[row2] = { folder: "", error: "no CIT folder mapped" };
          continue;
        }
        progress(`GitHub: ${g.env}/${folder} commits\u2026`);
        try {
          if (!cache.has(folder)) cache.set(folder, await gh.listCommits(repo, g.branch, `${g.env}/${folder}`, 20));
          const commits = cache.get(folder);
          if (!commits.length) {
            out.translation[row2] = { folder, error: `no commits on ${g.branch} for ${g.env}/${folder}` };
            continue;
          }
          const pick = pickSyncCommit(commits, g.env, folder, 20);
          if (pick.none) {
            out.translation[row2] = { folder, error: `none of the last ${pick.checked} commits on ${g.env}/${folder} is "sync ${g.env}/${folder}/<version> from S3"` + (pick.latest ? ` (latest: "${String(pick.latest.message).split("\n")[0]}")` : "") };
            continue;
          }
          const rec = {
            folder,
            version: pick.version,
            sha: pick.sha,
            url: pick.url || `https://github.com/${repo}/commit/${pick.sha}`,
            date: pick.date,
            skipped: pick.skipped
          };
          if (pick.skipped > 0) {
            rec.warning = `${row2}: latest commit on ${g.env}/${folder} is not a sync message; used the ${pick.skipped + 1}. newest commit (${pick.version}).`;
            out.warnings.push(rec.warning);
          }
          out.translation[row2] = rec;
        } catch (e) {
          if (e.signIn) throw e;
          out.translation[row2] = { folder, error: e.message };
        }
      }
    }
    if (opts.fe) {
      const cache = /* @__PURE__ */ new Map();
      const list = [...feRows(cfg)];
      for (const l of opts.feLabels || []) if (!list.some((r) => r.label === l)) list.push({ label: l, repo: "" });
      for (const r of list) {
        const repoName = String(r.repo || "").trim();
        if (!repoName) {
          out.fe[r.label] = { repo: "", error: "no GitHub repo mapped" };
          continue;
        }
        progress(`GitHub: ${repoName} releases\u2026`);
        try {
          if (!cache.has(repoName)) cache.set(repoName, await gh.listReleases(repoName));
          const rel = pickRelease(cache.get(repoName));
          if (!rel) {
            out.fe[r.label] = { repo: repoName, error: "no release" };
            continue;
          }
          const rec = { repo: repoName, tag: rel.tag, version: normalizeVersion(rel.tag), url: rel.url, published_at: rel.published_at };
          if (rel.fallbackPrerelease) {
            rec.warning = `${r.label}: only pre-releases exist; used ${rel.tag}.`;
            out.warnings.push(rec.warning);
          }
          out.fe[r.label] = rec;
        } catch (e) {
          if (e.signIn) throw e;
          out.fe[r.label] = { repo: repoName, error: e.message };
        }
      }
    }
    for (const [kind, m] of [["Translation", out.translation], ["FE", out.fe]]) {
      for (const [k, v] of Object.entries(m)) if (v.error) out.warnings.push(`${kind} ${k}: ${v.error} \u2013 left as is.`);
    }
    return out;
  }
  var autofillCell = (rec) => [p(link(rec.version, rec.url))];

  // lib/render.js
  var DEFAULT_LAYOUT = {
    sprint_cell: "{name}",
    // Basic Information "Sprint" cell: {name} sprint name, {n} number
    roadmap_title: "Roadmap",
    ref_label: "Ref: ",
    // '' = no board line under "Main Tasks & Bugs - Unfinished:"
    qa_devices: true
    // "QA comment (Optional)" device table
  };
  var DEFAULT_DEP_HEADERS = ["Repository", "Dev Sprint Hash", "QA Sprint Hash", "Note"];
  var DEFAULT_DEP_LABELS = { be: "BE", fe: "FE", translation: "Translation" };
  var BRACKET = /^\s*\[([^\]]+)\]/;
  function groupFor(epic, cfg) {
    const e = (epic || "").trim();
    for (const g of cfg.games || []) {
      for (const pref of g.epic_prefixes || []) {
        if (pref && e.toLowerCase().startsWith(pref.toLowerCase())) return g.header;
      }
    }
    const ue = cfg.unmapped_epic_groups || {};
    const m = BRACKET.exec(e);
    if ((ue.enabled ?? true) && m) return m[1].trim();
    return cfg.other_group.header;
  }
  function isFinished(it, cfg, snap) {
    const aso = snap && snap.status_as_of;
    if (aso) return new Set(aso.finished_keys || []).has(it.key);
    const finished = new Set((cfg.jira.finished_statuses || []).map((s) => s.toLowerCase()));
    return (it.status_category || "").toLowerCase() === "done" || finished.has((it.status || "").toLowerCase());
  }
  function colorOf(header, cfg, extra) {
    for (const g of cfg.games || []) if (g.header === header) return g.color;
    if (extra && extra.includes(header)) {
      const pal = (cfg.unmapped_epic_groups || {}).colors;
      const p2 = pal && pal.length ? pal : [cfg.other_group.color];
      return p2[extra.indexOf(header) % p2.length];
    }
    return cfg.other_group.color;
  }
  var keyNum = (k) => parseInt(String(k).split("-")[1], 10);
  function pickQatWeek(weeks, rdEnd) {
    let best = null;
    for (const w of weeks) {
      if (w.date <= rdEnd && !w.placeholder && (best === null || w.date >= best.date)) best = w;
    }
    return best;
  }
  function groupIssues(snap, cfg) {
    const otherH = cfg.other_group.header;
    const order = cfg.group_display_order && cfg.group_display_order.length ? cfg.group_display_order : [...(cfg.games || []).map((g) => g.header), otherH];
    const groups = new Map(order.filter((h) => h !== otherH).map((h) => [h, []]));
    const extra = [];
    const other = [];
    const issues = [...snap.issues || []];
    const hasRank = issues.every((i) => "rank" in i);
    issues.sort(hasRank ? (a, b) => a.rank - b.rank : (a, b) => keyNum(a.key) - keyNum(b.key));
    for (const it of issues) {
      if (isFinished(it, cfg, snap)) continue;
      const h = groupFor(it.epic, cfg);
      if (h === otherH) {
        other.push(it);
        continue;
      }
      if (!groups.has(h)) {
        groups.set(h, []);
        extra.push(h);
      }
      groups.get(h).push(it);
    }
    if (other.length) groups.set(otherH, other);
    return { groups, extra, other };
  }
  function tokensToInlines(tokens) {
    const out = [];
    for (const t of tokens) {
      if (t.type === "br") out.push(br());
      else if (t.type === "link") out.push(link(t.text || t.href || "", t.href || ""));
      else if (t.type === "date") out.push(dateChip(t.date));
      else if (t.text) out.push(t.text);
    }
    return out;
  }
  var RICH_INLINE = /* @__PURE__ */ new Set(["date", "inlineCard", "mention", "status", "emoji", "mediaInline", "inlineExtension"]);
  function adfFilled(blocks) {
    let found = false;
    const walk = (n) => {
      if (found || !n) return;
      if (Array.isArray(n)) {
        n.forEach(walk);
        return;
      }
      if (n.type === "text" && (n.text || "").trim()) {
        found = true;
        return;
      }
      if (RICH_INLINE.has(n.type) || n.type === "media" || n.type === "mediaSingle") {
        found = true;
        return;
      }
      walk(n.content);
    };
    walk(blocks);
    return found;
  }
  function recFilled(rec, field) {
    if (!rec) return false;
    if (rec[`${field}_adf`]) return adfFilled(rec[`${field}_adf`]);
    return cellFilled(rec[`${field}_html`] || "") || cellFilled(rec[field] || "");
  }
  function liveCell(rec, field, fallback, force) {
    if (force || !rec || !Object.keys(rec).length) return [fallback];
    if (rec[`${field}_adf`]) {
      return adfFilled(rec[`${field}_adf`]) ? JSON.parse(JSON.stringify(rec[`${field}_adf`])) : [fallback];
    }
    const html = rec[`${field}_html`] || "";
    if (cellFilled(html) || cellFilled(rec[field] || "")) return [p(...tokensToInlines(cellTokens(html || rec[field] || "")))];
    return [fallback];
  }
  var fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => k in vars ? vars[k] : m);
  function build(snap, cfg, opts = {}) {
    const { pageUrl = null, pythonCompat = false } = opts;
    const sp = snap.sprint;
    const rdStart = sp.start.slice(0, 10);
    const rdEnd = sp.end.slice(0, 10);
    const [qaStart, qaEnd] = qaWindow(rdEnd, cfg.schedule);
    const conf = cfg.confluence;
    const layout = { ...DEFAULT_LAYOUT, ...cfg.layout || {} };
    const anchorName = conf.devs_part_anchor || "devs-part";
    const pageHref = (pageUrl || "") + `#${anchorName}`;
    const summary = { sprint: sp, qa_sprint: [qaStart, qaEnd] };
    const review = [];
    const blocks = [];
    const otherH = cfg.other_group.header;
    const { groups, extra, other } = groupIssues(snap, cfg);
    summary.unfinished = Object.fromEntries([...groups].map(([h, v]) => [h, v.map((i) => i.key)]));
    const prev = snap.previous_report || {};
    const prevBugKeys = new Set(prev.bug_keys || []);
    const bugs = [...snap.bugs || []].sort((a, b) => keyNum(a.key) - keyNum(b.key));
    const overlap = bugs.filter((b) => prevBugKeys.has(b.key)).map((b) => b.key);
    const bw = snap.bug_window || {};
    summary.bugs = bugs.map((b) => [b.key, b.priority, b.status]);
    const dep = cfg.deployment;
    const headers = dep.headers && dep.headers.length === 4 ? dep.headers : DEFAULT_DEP_HEADERS;
    const labels = { ...DEFAULT_DEP_LABELS, ...dep.labels || {} };
    const overwrite = Boolean(opts.overwriteDeployment || dep.overwrite);
    const live = opts.liveDeployment != null ? opts.liveDeployment : snap.live_deployment || {};
    const weeks = snap.qat_weeks || [];
    const qaWeek = pickQatWeek(weeks, rdEnd);
    const prevDep = prev.deployment || {};
    const lab = (kind, name) => [labels[kind], name].filter(Boolean).join(" ");
    const beFirst = dep.be_rows[0];
    const bePrevRec = prevDep[lab("be", beFirst)] || {};
    const bePrevDate = bePrevRec.qa_date || bePrevRec.dev_date || null;
    const pendingWeeks = weeks.filter((w) => w.placeholder && qaWeek && qaWeek.date < w.date && w.date <= rdEnd).map((w) => w.date);
    const tbdRows = [];
    if (!qaWeek) tbdRows.push("BE (no QAT week on/before RD end)");
    summary.versions = {
      frontend_filled: false,
      fe: {},
      translation: {},
      be: qaWeek ? {
        week: qaWeek.date,
        rgs: qaWeek.eff_rgs,
        sgs: qaWeek.eff_sgs,
        promo: qaWeek.eff_promo,
        prev_week: bePrevDate
      } : null,
      tbd: tbdRows
    };
    const gen = (snap.generated_at || "").slice(0, 16).replace("T", " ");
    review.push(pythonCompat ? `AI-generated draft (${gen} Asia/Taipei) from Jira sprint ${sp.name} (id ${sp.id}), GitHub releases / i18n-tolgee-vc commits and the Back End weekly QAT page. Nothing here is final until a human checks it.` : `AI-generated draft (${gen} Asia/Taipei) from Jira sprint ${sp.name} (id ${sp.id}) and the Back End weekly QAT page. Nothing here is final until a human checks it.`);
    const nUnf = [...groups.values()].reduce((s, v) => s + v.length, 0);
    review.push(`Row curation: Unfinished lists only the ${nUnf} not-done sprint tickets (Jira status category is not Done and status is not ${cfg.jira.finished_statuses.join(", ")})` + (snap.status_as_of ? `, statuses as of ${snap.status_as_of.at}` : "") + ". Add or drop rows the way you usually curate them.");
    if (extra.length) review.push(`Epic groups not in config (own header, like the QA reports): ${extra.join(", ")}.`);
    if (other.length) {
      review.push(`Other group: ${other.map((i) => `${i.key} (${i.epic || "no epic"})`).join(", ")} \u2013 epic did not map to a game; move or drop.`);
    }
    review.push("Notes columns are empty \u2013 fill in.");
    review.push("QA results: device table is unticked; its game name is carried over from the previous report.");
    review.push("Roadmap screenshot: placeholder only \u2013 paste the current screenshot.");
    review.push("Extension notes: RD/QA dates are the Jira sprint dates as of generation; add '>>> date (Extension)' if the sprint is extended.");
    const reporters = (cfg.bugs.reporters || []).map((r) => r.name);
    let bugLine = `Bug window: Bug tickets in ${cfg.jira.projects.join(", ")} created ${bw.from ?? "None"} to ${bw.to ?? "None"} by QA (${reporters.join(", ")}); ${bugs.length} found.`;
    if (bw.note) bugLine += " " + bw.note;
    if (overlap.length) bugLine += ` Already listed in the previous report: ${overlap.join(", ")}.`;
    review.push(bugLine);
    review.push(pythonCompat ? "Deployment Information: only the Back End QAT entry is filled; FE / game-history / Translation cells are left empty for the devs (use --fill-frontend to pre-fill them)." : "Deployment Information: only the Back End QAT entry is filled; FE / game-history / Translation cells are left empty for the devs (cells already filled on the page are kept).");
    if (tbdRows.length) review.push(`TBD versions: ${tbdRows.join("; ")}.`);
    if (pendingWeeks.length) {
      review.push(`Back End QAT: week(s) ${pendingWeeks.join(", ")} on/before RD end are still empty on the QAT page; used ${qaWeek.date} \u2013 re-check.`);
    }
    summary.review = review;
    if (cfg.review_panel) {
      blocks.push(panel("note", p(text("Needs review (AI draft)", strong())), bullets(...review)));
    }
    blocks.push(p(text("Basic Information", strong())));
    const cw = [[194], [563]];
    const basic = [
      ["Team", p(cfg.team.name)],
      ["Sprint", p(fill(layout.sprint_cell, { name: sp.name, n: sp.number }))],
      ["RD Sprint", p(dateChip(rdStart), " to ", dateChip(rdEnd))],
      ["QA Sprint", p(dateChip(qaStart), " to ", dateChip(qaEnd))],
      ["Version Tag", p(link("Deployment Information", pageHref))]
    ];
    const rows = [row(
      cell(p(text("Item", strong())), { header: true, colwidth: cw[0] }),
      cell(p(), { header: true, colwidth: cw[1] })
    )];
    for (const [k, v] of basic) rows.push(row(cell(p(k), { colwidth: cw[0] }), cell(v, { colwidth: cw[1] })));
    blocks.push(table(rows), p());
    blocks.push(table([
      row(cell(p(
        layout.roadmap_title,
        br(),
        "The timeline may change and may not be updated immediately.",
        br(),
        "This information is for reference only."
      ), { header: true })),
      row(cell([
        p(link(conf.roadmap_url, conf.roadmap_url)),
        p(text("[Roadmap screenshot \u2013 paste here]", em()))
      ]))
    ]));
    blocks.push(p());
    const ref = [];
    for (const b of cfg.jira.boards || []) {
      if (!b.url) continue;
      if (ref.length) ref.push(" | ");
      ref.push(link(b.name || `Board ${b.id}`, b.url));
    }
    blocks.push(layout.ref_label && ref.length ? p(text("Main Tasks & Bugs - Unfinished:", strong()), br(), layout.ref_label, ...ref) : p(text("Main Tasks & Bugs - Unfinished:", strong())));
    const cw2 = [[371], [389]];
    const trs = [row(
      cell(p(text("Jira Ticket", strong())), { header: true, colwidth: cw2[0] }),
      cell(p(text("Note", strong())), { header: true, colwidth: cw2[1] })
    )];
    const jb = cfg.jira.base_url;
    for (const [h, items] of groups) {
      if (!items.length && h === otherH) continue;
      trs.push(row(cell(p(text(h, strong())), {
        colspan: 2,
        background: colorOf(h, cfg, extra),
        colwidth: [...cw2[0], ...cw2[1]]
      })));
      for (const it of items) {
        trs.push(row(
          cell(p(card(`${jb}/browse/${it.key}`), " "), { background: "#ffffff", colwidth: cw2[0] }),
          cell(p(), { background: "#ffffff", colwidth: cw2[1] })
        ));
      }
    }
    blocks.push(table(trs, { numberColumn: true }), p());
    blocks.push(p(text("Bugs Found in Sprint:", strong())));
    const brs = [row(...["Jira Ticket", "Priority", "Note"].map((h) => cell(p(text(h, strong())), { header: true })))];
    for (const b of bugs) {
      brs.push(row(cell(p(card(`${jb}/browse/${b.key}`), " ")), cell(p(b.priority || "")), cell(p())));
    }
    if (!bugs.length) brs.push(row(cell(p()), cell(p()), cell(p())));
    blocks.push(table(brs));
    blocks.push(p(text("QA comment (Optional):", strong())));
    const q = cfg.qa_devices || {};
    const game = prev.qa_device_game || q.default_game || "(game TBD)";
    const qHeader = fill(q.header_template || "Device tested for one hour / {game}", { game });
    summary.qa_device_header = qHeader;
    if (layout.qa_devices && (q.devices || []).length) {
      const qrs = [row(...[qHeader, "Result", "Test Flow", "Note"].map((h) => cell(p(text(h, strong())), { header: true })))];
      for (const dv of q.devices) {
        qrs.push(row(
          cell(p(dv)),
          cell(tasks("Passed", "Failed")),
          cell(p()),
          cell(tasks("Real Device", "Cloud Device"))
        ));
      }
      blocks.push(table(qrs));
    }
    blocks.push(p());
    blocks.push(p(text("Devs Part ", em(), bg("#fedec8")), anchor(anchorName)));
    blocks.push(p(text("Deployment Information", strong())));
    const cw3 = [[222], [178], [178], [178]];
    const drs = [row(...headers.map((h, i) => cell(p(text(h, strong())), { header: true, colwidth: cw3[i] })))];
    const qatUrl = conf.qat_page_url;
    const qatLink = (w, d) => {
      const parts = [link("Back End weekly QAT version", qatUrl + (w && w.anchor ? `#${w.anchor}` : ""))];
      if (d) parts.push(br(), ...dep.be_date_prefix ? [dep.be_date_prefix] : [], dateChip(d));
      return parts;
    };
    const verKey = (name, i) => /remote/i.test(name) ? "rgs" : /slot-game-server/i.test(name) ? "sgs" : /promo/i.test(name) ? "promo" : ["rgs", "sgs", "promo"][i];
    const beLines = (w) => {
      const lines = qatLink(w, w.date);
      if (!(dep.be_show_versions ?? true)) return lines;
      const names = {};
      dep.be_rows.forEach((n2, i) => {
        const k = verKey(n2, i);
        if (k && !(k in names)) names[k] = n2;
      });
      for (const k of ["rgs", "sgs", "promo"]) {
        if (!(k in names)) continue;
        const own = w[k];
        const eff = w[`eff_${k}`];
        const hf = (w.hotfixes || []).filter((h) => h[k]).map((h) => h[k]);
        let val = eff || "?";
        if (own && hf.length) val = `${own} (+hotfix ${hf.join(", ")})`;
        else if (!own && eff) val = `${eff}` + (hf.length ? " (hotfix)" : " (no-change)");
        lines.push(br(), `${names[k]}: ${val}`);
      }
      return lines;
    };
    const curBe = qaWeek ? p(...beLines(qaWeek)) : p(text("TBD", em()));
    const beLive = live[lab("be", beFirst)] || {};
    const devBe = [curBe];
    const qaBe = liveCell(beLive, "qa", p(), overwrite);
    const beNote = liveCell(beLive, "note", p(), overwrite);
    const preserved = [];
    const fieldName = { dev: headers[1], qa: headers[2], note: headers[3] };
    const keep = (kind, label, field, fallback, force) => {
      const key = lab(kind, label);
      const rec = live[key] || {};
      if (!force && Object.keys(rec).length && recFilled(rec, field)) preserved.push(`${key} / ${fieldName[field]}`);
      return liveCell(rec, field, fallback, force);
    };
    const n = dep.be_rows.length;
    const spanAll = (dep.be_rowspan || "all") === "all";
    dep.be_rows.forEach((name, i) => {
      const cells = [cell(p(...beLabel(labels.be, name)), { colwidth: cw3[0] })];
      if (i === 0) {
        cells.push(cell(devBe, { rowspan: n, colwidth: cw3[1] }));
        cells.push(cell(qaBe, { rowspan: spanAll ? n : 1, colwidth: cw3[2] }));
        cells.push(cell(beNote, { rowspan: spanAll ? n : 1, colwidth: cw3[3] }));
      } else if (!spanAll) {
        const rec = live[lab("be", name)] || {};
        cells.push(cell(liveCell(rec, "dev", p(), overwrite), { colwidth: cw3[2] }));
        cells.push(cell(liveCell(rec, "qa", p(), overwrite), { colwidth: cw3[3] }));
      }
      drs.push(row(...cells));
    });
    const af = snap.github_autofill || {};
    const filled = [];
    for (const [kind, list] of [
      ["fe", (dep.fe_rows || []).map((r) => typeof r === "string" ? r : r.label)],
      ["translation", dep.translation && dep.translation.rows || []]
    ]) {
      const force = overwrite || Boolean(kind === "fe" ? opts.overwriteFe : opts.overwriteTranslation);
      for (const lb of list) {
        const rec = (af[kind] || {})[lb];
        const auto = rec && rec.version ? autofillCell(rec) : null;
        const devCell = keep(kind, lb, "dev", auto ? auto[0] : p(), force);
        if (auto && devCell === auto[0]) filled.push(`${lab(kind, lb)} = ${rec.version}`);
        drs.push(row(
          cell(p(...beLabel(labels[kind], lb)), { colwidth: cw3[0] }),
          cell(devCell, { colwidth: cw3[1] }),
          cell(keep(kind, lb, "qa", p(), overwrite), { colwidth: cw3[2] }),
          cell(keep(kind, lb, "note", p(), overwrite), { colwidth: cw3[3] })
        ));
      }
    }
    if (preserved.length) {
      review.push(`Kept non-empty Deployment cells from the existing page: ${preserved.join(", ")}.`);
      summary.review = review;
    }
    summary.preserved_deployment = preserved;
    if (snap.github_autofill) {
      summary.github_filled = filled;
      if (filled.length) review.push(`Filled from GitHub: ${filled.join(", ")}.`);
      for (const w of af.warnings || []) review.push(`GitHub: ${w}`);
      summary.review = review;
    }
    blocks.push(table(drs));
    if (dep.special_process) {
      blocks.push(p(text("Special Deployment Process", strong())));
      blocks.push(p(text(
        "(Deployment Order, Schema Change, Database issue, Redshift issue, Infrastructure etc.)",
        textColor("#0747a6")
      )));
      const hs = ["Item", "Description", "Process", "Person in Charge", "Note"];
      const sw = [[134], [118], [259], [96], [152]];
      const srs = [row(...hs.map((h, i) => cell(p(text(h, strong())), { header: true, colwidth: sw[i] })))];
      for (let r = 0; r < 4; r++) srs.push(row(...sw.map((w) => cell(p(), { colwidth: w }))));
      blocks.push(table(srs));
    }
    blocks.push(p());
    return { doc: doc(...blocks), summary };
  }
  function beLabel(kindLabel, name) {
    return kindLabel ? [kindLabel, br(), name] : [name];
  }
  function beQatCell(snap, cfg) {
    const rdEnd = snap.sprint.end.slice(0, 10);
    const w = pickQatWeek(snap.qat_weeks || [], rdEnd);
    if (!w) return null;
    const dep = cfg.deployment;
    const conf = cfg.confluence;
    const parts = [
      link("Back End weekly QAT version", conf.qat_page_url + (w.anchor ? `#${w.anchor}` : "")),
      br(),
      ...dep.be_date_prefix ? [dep.be_date_prefix] : [],
      dateChip(w.date)
    ];
    if (dep.be_show_versions ?? true) {
      const key = (name, i) => /remote/i.test(name) ? "rgs" : /slot-game-server/i.test(name) ? "sgs" : /promo/i.test(name) ? "promo" : ["rgs", "sgs", "promo"][i];
      const names = {};
      dep.be_rows.forEach((n, i) => {
        const k = key(n, i);
        if (k && !(k in names)) names[k] = n;
      });
      for (const k of ["rgs", "sgs", "promo"]) {
        if (!(k in names)) continue;
        const own = w[k];
        const eff = w[`eff_${k}`];
        const hf = (w.hotfixes || []).filter((h) => h[k]).map((h) => h[k]);
        let val = eff || "?";
        if (own && hf.length) val = `${own} (+hotfix ${hf.join(", ")})`;
        else if (!own && eff) val = `${eff}` + (hf.length ? " (hotfix)" : " (no-change)");
        parts.push(br(), `${names[k]}: ${val}`);
      }
    }
    return { cell: [p(...parts)], week: w.date };
  }
  function reportTitle(cfg, n, prefix = "") {
    const base = fill(cfg.team.title_template, { n, n2: String(n).padStart(2, "0") });
    return `${String(prefix || "").trim()} ${base}`.trim();
  }

  // lib/collect.js
  var TZ_DEFAULT = "Asia/Taipei";
  async function listLgProjects(client2) {
    const out = [];
    let startAt = 0;
    for (; ; ) {
      const d = await client2.get("/rest/api/3/project/search", { query: "LG", startAt, maxResults: 50 });
      for (const p2 of d.values || []) if (/^LG/i.test(p2.key)) out.push({ key: p2.key, name: p2.name, id: p2.id });
      if (d.isLast || !(d.values || []).length) break;
      startAt += d.values.length;
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }
  async function listBoards(client2, projectKey) {
    const out = [];
    let startAt = 0;
    for (; ; ) {
      const d = await client2.get("/rest/agile/1.0/board", { projectKeyOrId: projectKey, startAt, maxResults: 50 });
      for (const b of d.values || []) out.push({ id: b.id, name: b.name, type: b.type, projectKey });
      if (d.isLast !== false || !(d.values || []).length) break;
      startAt += d.values.length;
    }
    return out;
  }
  async function listSprints(client2, boardId, states = "active,closed,future") {
    const out = [];
    let startAt = 0;
    for (; ; ) {
      const d = await client2.get(`/rest/agile/1.0/board/${boardId}/sprint`, { state: states, startAt, maxResults: 50 });
      out.push(...d.values || []);
      if (d.isLast !== false || !(d.values || []).length) break;
      startAt += d.values.length;
    }
    return out;
  }
  function sprintNumber(name, template) {
    if (template && template.includes("{n}")) {
      const esc3 = template.split("{n}").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const m2 = new RegExp(`^\\s*${esc3[0]}(\\d+)${esc3[1] || ""}\\s*$`, "i").exec(name);
      if (m2) return Number(m2[1]);
    }
    const m = /(\d+)\s*$/.exec(name || "");
    return m ? Number(m[1]) : null;
  }
  function sprintChoices(sprints, template) {
    const list = sprints.map((s) => ({
      ...s,
      number: sprintNumber(s.name, template),
      matches: template ? sprintNumber(s.name, template) !== null && new RegExp(template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\\{n\\}", "\\d+"), "i").test(s.name) : true
    }));
    list.sort((a, b) => b.matches - a.matches || String(b.startDate || "").localeCompare(String(a.startDate || "")) || b.id - a.id);
    const pool = list.filter((s) => s.matches && s.startDate);
    const active = pool.filter((s) => s.state === "active");
    const closed = pool.filter((s) => s.state === "closed");
    const def = active[0] || closed[0] || list[0] || null;
    return { list, defaultId: def ? def.id : null };
  }
  async function jql(client2, query, fields) {
    const out = [];
    let token = null;
    for (; ; ) {
      const body = { jql: query, fields, maxResults: 100 };
      if (token) body.nextPageToken = token;
      const d = await client2.post("/rest/api/3/search/jql", body);
      out.push(...d.issues || []);
      token = d.nextPageToken;
      if (!token || d.isLast) break;
    }
    return out;
  }
  function issueRow(it) {
    const f = it.fields || {};
    const par = f.parent || {};
    return {
      key: it.key,
      summary: f.summary,
      status: (f.status || {}).name,
      status_category: ((f.status || {}).statusCategory || {}).key || "",
      issuetype: (f.issuetype || {}).name,
      epic: (par.fields || {}).summary || null,
      priority: (f.priority || {}).name || null,
      reporter: (f.reporter || {}).displayName || null,
      created: f.created || null
    };
  }
  function finishedAsOfJql(cfg, sprintId, asOf) {
    const projects = cfg.jira.projects.join(", ");
    const sts = cfg.jira.finished_statuses.map((x) => `"${x}"`).join(", ");
    return `project in (${projects}) AND sprint = ${sprintId} AND status WAS IN (${sts}) ON "${asOf}"`;
  }
  function bugJql(cfg, bfrom, bto) {
    const projects = cfg.jira.projects.join(", ");
    const ids = (cfg.bugs.reporters || []).filter((r) => r.account_id).map((r) => `"${r.account_id}"`).join(", ");
    const toExcl = addDays(bto, 1);
    return `project in (${projects}) AND issuetype = ${cfg.bugs.issue_type || "Bug"} AND created >= "${bfrom}" AND created < "${toExcl}"` + (ids ? ` AND reporter in (${ids})` : "");
  }
  async function cql(client2, query, limit = 25) {
    const d = await client2.get("/wiki/rest/api/content/search", { cql: query, limit });
    return d.results || [];
  }
  async function storage(client2, pageId) {
    const d = await client2.get(`/wiki/api/v2/pages/${pageId}`, { "body-format": "storage" });
    return ((d.body || {}).storage || {}).value || "";
  }
  async function spaceId(client2, key) {
    const d = await client2.get("/wiki/api/v2/spaces", { keys: key, limit: 1 });
    const s = (d.results || [])[0];
    if (!s) throw new Error(`Confluence space ${key} not found or not visible to you`);
    return s.id;
  }
  var cqlStr = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  async function collect(client2, cfg, sprint, opts = {}, progress = () => {
  }) {
    const tz = opts.timeZone || cfg.time_zone || TZ_DEFAULT;
    const conf = cfg.confluence;
    const j = cfg.jira;
    const n = sprintNumber(sprint.name, j.sprint_name_template);
    if (!sprint.startDate || !sprint.endDate) throw new Error(`Sprint ${sprint.name} has no start/end dates yet`);
    const sp = {
      id: sprint.id,
      name: sprint.name,
      number: n,
      state: sprint.state,
      start: localDate(sprint.startDate, tz),
      end: localDate(sprint.endDate, tz)
    };
    const projects = j.projects.join(", ");
    const fields = ["summary", "status", "issuetype", "parent", "priority", "reporter", "created"];
    progress(`Jira: tickets in ${sp.name} (${projects})\u2026`);
    const raw = await jql(client2, `project in (${projects}) AND sprint = ${sp.id} ORDER BY Rank ASC`, fields);
    const issues = raw.map((i, k) => ({ ...issueRow(i), rank: k }));
    let statusAsOf = null;
    if (opts.asOf) {
      const q = finishedAsOfJql(cfg, sp.id, opts.asOf);
      progress(`Jira: statuses as of ${opts.asOf}\u2026`);
      statusAsOf = { at: opts.asOf, jql: q, finished_keys: (await jql(client2, q, ["status"])).map((i) => i.key).sort() };
    }
    const [qs, qe] = qaWindow(sp.end, cfg.schedule);
    const bfrom = opts.bugFrom || qs;
    const bto = opts.bugTo || qe;
    const bq = bugJql(cfg, bfrom, bto);
    progress(`Jira: bugs created ${bfrom} \u2192 ${bto}\u2026`);
    const excl = new Set((cfg.bugs.exclude_reporters || []).map((x) => x.toLowerCase()));
    const bugs = (await jql(client2, bq, fields)).map(issueRow).filter((b) => !excl.has((b.reporter || "").toLowerCase()));
    progress("Confluence: Back End weekly QAT page\u2026");
    const weeks = parseQat(await storage(client2, conf.qat_page_id));
    const prevTitle = reportTitle(cfg, n - 1);
    progress(`Confluence: previous report "${prevTitle}"\u2026`);
    let prev = {};
    const res = await cql(client2, `type = page AND space = "${cqlStr(conf.space_key)}" AND title = "${cqlStr(prevTitle)}"`, 5);
    if (res.length) {
      const pid = res[0].id;
      const body = await storage(client2, pid);
      prev = {
        title: prevTitle,
        page_id: pid,
        url: `${client2.base}/wiki/spaces/${conf.space_key}/pages/${pid}`,
        deployment: parseDeploymentTable(body),
        qa_device_game: parseQaDeviceGame(body),
        bug_keys: bugKeysIn(body)
      };
    }
    return {
      generated_at: nowIso(tz),
      sprint: sp,
      issues,
      bugs,
      ...statusAsOf ? { status_as_of: statusAsOf } : {},
      bug_window: { from: bfrom, to: bto, jql: bq },
      qat_weeks: weeks,
      previous_report: prev,
      releases: {},
      tolgee: {},
      github_reachable: null
    };
  }
  function liveDeploymentFromAdf(docNode) {
    const content = docNode && docNode.content || [];
    let idx = -1;
    content.forEach((n, i) => {
      if (n.type === "paragraph" && plainText(n).trim() === "Deployment Information") idx = i;
    });
    let tableNode = null;
    if (idx >= 0) tableNode = content.slice(idx + 1).find((n) => n.type === "table");
    if (!tableNode) {
      tableNode = content.filter((n) => n.type === "table").find((t) => /repository/i.test(plainText((t.content || [])[0] || {})) && /dev sprint/i.test(plainText((t.content || [])[0] || {})));
    }
    const out = {};
    if (!tableNode) return out;
    for (const r of tableNode.content || []) {
      const cells = r.content || [];
      if (cells.length < 2) continue;
      const label = plainText(cells[0]).split(/\s+/).filter(Boolean).join(" ");
      if (!label || label.toLowerCase().startsWith("repository")) continue;
      const rec = {};
      ["dev", "qa", "note"].forEach((f, k) => {
        const c = cells[k + 1];
        rec[`${f}_adf`] = c ? c.content || [] : [];
        rec[f] = c ? plainText(c).trim() : "";
      });
      out[label] = rec;
    }
    return out;
  }
  async function qatWeeks(client2, cfg) {
    return parseQat(await storage(client2, cfg.confluence.qat_page_id));
  }

  // lib/filldevs.js
  var clone = (x) => JSON.parse(JSON.stringify(x));
  function adfText(n) {
    if (!n) return "";
    if (Array.isArray(n)) return n.map(adfText).join("");
    switch (n.type) {
      case "text":
        return n.text || "";
      case "hardBreak":
        return "\n";
      case "date":
        return new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10);
      case "inlineCard":
        return n.attrs && n.attrs.url || "";
      case "paragraph":
      case "heading":
        return adfText(n.content || []) + "\n";
      default:
        return adfText(n.content || []);
    }
  }
  var RICH = /* @__PURE__ */ new Set(["date", "inlineCard", "media", "mediaSingle", "mention", "status", "emoji", "inlineExtension", "blockCard"]);
  function blocksFilled(blocks) {
    let found = false;
    const walk = (n) => {
      if (found || !n) return;
      if (Array.isArray(n)) {
        n.forEach(walk);
        return;
      }
      if (n.type === "text" && (n.text || "").trim()) {
        found = true;
        return;
      }
      if (RICH.has(n.type)) {
        found = true;
        return;
      }
      walk(n.content);
    };
    walk(blocks);
    return found;
  }
  var norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  function tolgeeKey(v) {
    const m = /^(\d{8})-(\d+)$/.exec(String(v || "").replace(/\s+/g, ""));
    return m ? [Number(m[1]), Number(m[2])] : null;
  }
  function cmpTolgee(a, b) {
    const ka = tolgeeKey(a);
    const kb = tolgeeKey(b);
    if (!ka || !kb) return 0;
    for (let i = 0; i < 2; i++) {
      if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
    }
    return 0;
  }
  function defaultFillSelected(kind, beforeNorm, afterVersion, cellContent) {
    if (kind === "be") return !blocksFilled(cellContent);
    if (!blocksFilled(cellContent)) return true;
    const verKind = kind === "fe" ? "semver" : "tolgee";
    const cur = lastVersion(beforeNorm, verKind) || (kind === "fe" ? semverIn(beforeNorm.split("\n")[0]) : null);
    if (!cur) return false;
    if (kind === "fe") return cmpKey(semverKey(cur), semverKey(afterVersion)) < 0;
    return cmpTolgee(cur, afterVersion) < 0;
  }
  function devCellMatchesAutofill(cell2, rec) {
    const before = norm(adfText(cell2.content));
    if (before !== rec.version) return false;
    return !rec.url || JSON.stringify(cell2.content || []).includes(rec.url);
  }
  function devCellMatchesBe(cell2, beCell) {
    return JSON.stringify(cell2.content || []) === JSON.stringify(beCell.cell || []);
  }
  function findDeploymentTable(doc2) {
    const content = doc2 && doc2.content || [];
    let idx = -1;
    content.forEach((n, i) => {
      if (n.type === "paragraph" && norm(adfText(n)) === "Deployment Information") idx = i;
    });
    if (idx >= 0) {
      const j = content.slice(idx + 1).findIndex((n) => n.type === "table");
      if (j >= 0) return idx + 1 + j;
    }
    return content.findIndex((t) => t.type === "table" && /^repository/i.test(norm(adfText((t.content || [])[0] || {}))) && /dev sprint/i.test(norm(adfText((t.content || [])[0] || {}))));
  }
  function columns(table2) {
    const head = ((table2.content || [])[0] || {}).content || [];
    const names = head.map((c) => norm(adfText(c)).toLowerCase());
    const dev = names.findIndex((n) => /^dev sprint/.test(n));
    return { dev: dev > 0 ? dev : 1 };
  }
  function classifyRow(labelText, cfg) {
    const t = norm(labelText);
    if (!t) return null;
    const dep = cfg.deployment || {};
    const m = /^(BE|FE|Translation|Tolgee)\b\s*(.*)$/i.exec(t);
    if (m) {
      const k = m[1].toLowerCase();
      return { kind: k === "be" ? "be" : k === "fe" ? "fe" : "translation", name: m[2].trim() };
    }
    const low = t.toLowerCase();
    if ((dep.be_rows || []).some((x) => x.toLowerCase() === low)) return { kind: "be", name: t };
    if (feRows(cfg).some((x) => x.label.toLowerCase() === low)) return { kind: "fe", name: t };
    if (((dep.translation || {}).rows || []).some((x) => x.toLowerCase() === low)) return { kind: "translation", name: t };
    return null;
  }
  function canonical(name, list) {
    const hit = list.find((x) => x.toLowerCase() === String(name).toLowerCase());
    return hit || name;
  }
  function planFill(doc2, cfg, opts = {}) {
    const out = clone(doc2);
    const ti = findDeploymentTable(out);
    const changes = [];
    const unchanged = [];
    const unmapped = [];
    const skipped = [];
    if (ti < 0) throw new Error('No "Deployment Information" table found on this page.');
    const table2 = out.content[ti];
    const col = columns(table2);
    const af = opts.autofill || { fe: {}, translation: {} };
    const dep = cfg.deployment || {};
    const feNames = feRows(cfg).map((r) => r.label);
    const trNames = (dep.translation || {}).rows || [];
    const devHeader = norm(adfText(((table2.content[0] || {}).content || [])[col.dev])) || "Dev Sprint Hash";
    let beSeen = 0;
    let changeIdx = 0;
    for (const row2 of (table2.content || []).slice(1)) {
      const cells = row2.content || [];
      if (!cells.length) continue;
      const label = norm(adfText(cells[0]));
      const cls = classifyRow(label, cfg);
      if (!cls) {
        unmapped.push(label || "(empty row)");
        continue;
      }
      if (cls.kind === "be") {
        beSeen += 1;
        if (beSeen > 1) continue;
        const cell3 = cells[col.dev];
        if (!cell3) {
          skipped.push(`${label}: no ${devHeader} cell`);
          continue;
        }
        if (!opts.beCell) {
          skipped.push(`${label}: no QAT week found`);
          continue;
        }
        if (devCellMatchesBe(cell3, opts.beCell)) {
          unchanged.push(`${label} / ${devHeader}: already matches QAT`);
          continue;
        }
        const before2 = norm(adfText(cell3.content));
        const after = norm(adfText(opts.beCell.cell));
        changes.push({
          id: `c${changeIdx++}`,
          kind: "be",
          row: label,
          column: devHeader,
          before: before2,
          after,
          source: `Back End weekly QAT ${opts.beCell.week}`,
          selected: defaultFillSelected("be", before2, after, cell3.content),
          afterContent: clone(opts.beCell.cell)
        });
        continue;
      }
      const isFe = cls.kind === "fe";
      const name = canonical(cls.name, isFe ? feNames : trNames);
      const explicit = !isFe && Object.keys((dep.translation || {}).folders || {}).some((k) => k.toLowerCase() === name.toLowerCase());
      const inPreset = (isFe ? feNames : trNames).some((x) => x.toLowerCase() === name.toLowerCase());
      const mapped = isFe ? repoFor(cfg, name) : inPreset || explicit ? folderFor(cfg, canonical(name, Object.keys((dep.translation || {}).folders || {}))) : "";
      if (!inPreset && !mapped) {
        unmapped.push(label);
        continue;
      }
      const rec = (isFe ? af.fe : af.translation)[name];
      const cell2 = cells[col.dev];
      if (!cell2) {
        skipped.push(`${label}: merged or missing ${devHeader} cell`);
        continue;
      }
      if (!mapped) {
        skipped.push(`${label}: no ${isFe ? "GitHub repo" : "CIT folder"} mapped`);
        continue;
      }
      if (!rec || !rec.version) {
        skipped.push(`${label}: ${rec && rec.error ? rec.error : "no GitHub value"}`);
        continue;
      }
      if (devCellMatchesAutofill(cell2, rec)) {
        unchanged.push(`${label} / ${devHeader}: already ${rec.version}`);
        continue;
      }
      const before = norm(adfText(cell2.content));
      const next = autofillCell(rec);
      changes.push({
        id: `c${changeIdx++}`,
        kind: cls.kind,
        row: label,
        column: devHeader,
        before,
        after: rec.version,
        url: rec.url,
        source: isFe ? `${rec.repo} release ${rec.tag}` : `CIT/${rec.folder} @ ${String(rec.sha || "").slice(0, 7)}`,
        selected: defaultFillSelected(cls.kind, before, rec.version, cell2.content),
        afterContent: clone(next)
      });
    }
    return { doc: out, tableIndex: ti, changes, unchanged, kept: unchanged, unmapped, skipped };
  }
  function applyFillSelection(doc2, plan, selectedIds) {
    const pick = new Set(selectedIds);
    const out = clone(doc2);
    const table2 = out.content[plan.tableIndex];
    const col = columns(table2);
    const byRow = new Map(plan.changes.filter((c) => pick.has(c.id)).map((c) => [c.row, c]));
    for (const row2 of (table2.content || []).slice(1)) {
      const cells = row2.content || [];
      if (!cells.length) continue;
      const label = norm(adfText(cells[0]));
      const ch = byRow.get(label);
      if (!ch) continue;
      const cell2 = cells[col.dev];
      if (!cell2) continue;
      cell2.content = clone(ch.afterContent);
    }
    return out;
  }
  function pageIdFromUrl(s) {
    const t = String(s || "").trim();
    if (/^\d+$/.test(t)) return t;
    const m = /\/pages\/(?:edit-v2\/)?(\d+)/.exec(t) || /[?&](?:draftId|pageId|contentId)=(\d+)/.exec(t);
    return m ? m[1] : null;
  }
  function rowsOnPage(doc2, cfg) {
    const ti = findDeploymentTable(doc2);
    const fe = [];
    const translation = [];
    if (ti < 0) return { fe, translation };
    const dep = cfg.deployment || {};
    for (const row2 of (doc2.content[ti].content || []).slice(1)) {
      const cls = classifyRow(adfText((row2.content || [])[0]), cfg);
      if (!cls || cls.kind === "be") continue;
      const list = cls.kind === "fe" ? feRows(cfg).map((r) => r.label) : [...(dep.translation || {}).rows || [], ...Object.keys((dep.translation || {}).folders || {})];
      (cls.kind === "fe" ? fe : translation).push(canonical(cls.name, list));
    }
    return { fe, translation };
  }
  function rdEndFromDoc(doc2) {
    for (const t of doc2 && doc2.content || []) {
      if (t.type !== "table") continue;
      for (const r of t.content || []) {
        const cells = r.content || [];
        if (cells.length >= 2 && norm(adfText(cells[0])) === "RD Sprint") {
          const dates = [];
          const walk = (n) => {
            if (!n) return;
            if (Array.isArray(n)) {
              n.forEach(walk);
              return;
            }
            if (n.type === "date") dates.push(new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10));
            walk(n.content);
          };
          walk(cells[1]);
          if (dates.length) return dates[dates.length - 1];
          const m = [...adfText(cells[1]).matchAll(/\d{4}-\d{2}-\d{2}/g)].map((x) => x[0]);
          return m.length ? m[m.length - 1] : null;
        }
      }
    }
    return null;
  }

  // lib/publish.js
  var cqlStr2 = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  async function findByTitle(client2, spaceKey, sid, title) {
    const hits = /* @__PURE__ */ new Map();
    for (const r of await cql(client2, `type = page AND space = "${cqlStr2(spaceKey)}" AND title = "${cqlStr2(title)}"`, 5)) {
      hits.set(String(r.id), { id: String(r.id), status: r.status || "current", title: r.title });
    }
    try {
      const d = await client2.get("/wiki/api/v2/pages", { "space-id": sid, title, status: ["current", "draft"], limit: 25 });
      for (const r of d.results || []) {
        if (r.title !== title) continue;
        const prev = hits.get(String(r.id));
        hits.set(String(r.id), { id: String(r.id), status: prev && prev.status === "current" ? "current" : r.status, title: r.title });
      }
    } catch (e) {
    }
    return [...hits.values()];
  }
  async function getPage(client2, id, { draft = false, body = true } = {}) {
    const q = body ? { "body-format": "atlas_doc_format" } : {};
    if (draft) q["get-draft"] = "true";
    return client2.get(`/wiki/api/v2/pages/${id}`, q);
  }
  function editUrl(client2, page, spaceKey) {
    const l = page && page._links || {};
    if (l.editui && l.base) return l.base + l.editui;
    return `${client2.base}/wiki/spaces/${spaceKey}/pages/edit-v2/${page.id}`;
  }
  function adfBody(doc2) {
    return { representation: "atlas_doc_format", value: JSON.stringify(doc2) };
  }
  async function putPage(client2, id, payload, versions) {
    let lastErr = null;
    for (const v of [...new Set(versions.filter((x) => Number.isInteger(x) && x > 0))]) {
      try {
        return await client2.put(`/wiki/api/v2/pages/${id}`, { ...payload, id, version: { number: v, message: payload.message || "" } });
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
    try {
      return typeof v === "string" ? JSON.parse(v) : v;
    } catch {
      return null;
    }
  }
  async function saveDraft(client2, cfg, snap, params = {}, progress = () => {
  }) {
    const conf = cfg.confluence;
    const spaceKey = params.spaceKey || conf.space_key;
    const folderId = String(params.folderId || conf.parent_folder_id || "");
    const title = reportTitle(cfg, snap.sprint.number, params.titlePrefix);
    const overwrite = Boolean(params.overwriteDeployment);
    const render = (pageUrl, live) => build(snap, cfg, {
      pageUrl: params.pageUrl || pageUrl,
      liveDeployment: live || {},
      overwriteDeployment: overwrite,
      overwriteFe: params.overwriteFe,
      overwriteTranslation: params.overwriteTranslation
    });
    const pageBase = `${client2.base}/wiki/spaces/${spaceKey}/pages/`;
    progress(`Confluence: looking for "${title}" in ${spaceKey}\u2026`);
    const sid = await spaceId(client2, spaceKey);
    const hits = await findByTitle(client2, spaceKey, sid, title);
    const current = hits.filter((h) => h.status === "current");
    const drafts = hits.filter((h) => h.status === "draft");
    if (current.length > 1) throw new Error(`${current.length} pages already titled "${title}" (${current.map((h) => h.id).join(", ")}); refusing to guess which to update.`);
    if (!current.length && drafts.length > 1) throw new Error(`${drafts.length} drafts titled "${title}" (${drafts.map((h) => h.id).join(", ")}); delete the extra drafts first.`);
    const target = current[0] || drafts[0];
    if (target) {
      const isPublished = target.status === "current";
      let page = null;
      if (isPublished) {
        try {
          page = await getPage(client2, target.id, { draft: true });
        } catch {
          page = null;
        }
      }
      if (!page || !parseAdf(page)) page = await getPage(client2, target.id, { draft: !isPublished });
      const live = overwrite ? {} : liveDeploymentFromAdf(parseAdf(page));
      const { doc: doc3, summary: summary2 } = render(pageBase + target.id, live);
      const direct = isPublished && params.existingMode === "direct";
      progress(direct ? `Updating published page ${target.id}\u2026` : `Saving draft changes on page ${target.id} (not published)\u2026`);
      const meta = isPublished ? await getPage(client2, target.id, { body: false }) : page;
      const vn2 = ((meta || {}).version || {}).number || 1;
      const res2 = await putPage(client2, target.id, {
        status: direct ? "current" : "draft",
        title,
        body: adfBody(doc3),
        message: "AI sprint report (extension)"
      }, direct ? [vn2 + 1] : [vn2 + 1, vn2, 1]);
      return {
        action: direct ? "updated-published" : isPublished ? "draft-on-published" : "updated-draft",
        id: target.id,
        title,
        editUrl: editUrl(client2, { ...res2 || {}, id: target.id }, spaceKey),
        viewUrl: pageBase + target.id,
        summary: summary2,
        kept: summary2.preserved_deployment
      };
    }
    if (!folderId) throw new Error("No target folder/parent id set in the preset (Confluence \u2192 parent folder id).");
    progress(`Creating draft "${title}" under ${folderId}\u2026`);
    const first = render(null, {});
    const created = await client2.post("/wiki/api/v2/pages", {
      spaceId: sid,
      status: "draft",
      title,
      parentId: folderId,
      body: adfBody(first.doc)
    });
    const id = String(created.id);
    const { doc: doc2, summary } = render(pageBase + id, {});
    const vn = (created.version || {}).number || 1;
    let res = created;
    try {
      res = await putPage(
        client2,
        id,
        { status: "draft", title, body: adfBody(doc2), message: "Link Version Tag to Devs Part" },
        [vn, vn + 1, 1]
      ) || created;
    } catch (e) {
      progress(`Note: could not relink Version Tag (${e.message}); fix the link by hand.`);
    }
    return {
      action: "created-draft",
      id,
      title,
      editUrl: editUrl(client2, { ...created, ...res || {}, id }, spaceKey),
      viewUrl: pageBase + id,
      summary,
      kept: []
    };
  }
  async function readNewest(client2, id) {
    let page = null;
    try {
      page = await getPage(client2, id, { draft: true });
    } catch {
      page = null;
    }
    if (!page || !parseAdf(page)) page = await getPage(client2, id);
    return page;
  }
  async function resolveTargetPage(client2, cfg, target = {}) {
    if (target.pageId) return String(target.pageId);
    if (target.currentTabUrl) {
      const id = pageIdFromUrl(target.currentTabUrl);
      if (id) return id;
    }
    const titles = target.titles || (target.title ? [target.title] : null);
    if (titles) {
      const spaceKey = target.spaceKey || cfg.confluence.space_key;
      const sid = await spaceId(client2, spaceKey);
      for (const title of titles) {
        const hits = await findByTitle(client2, spaceKey, sid, title);
        const cur = hits.filter((h) => h.status === "current");
        if (cur.length > 1) throw new Error(`${cur.length} pages titled "${title}"; paste the page URL instead.`);
        if (cur.length === 1) return cur[0].id;
        if (hits.length === 1) return hits[0].id;
      }
      throw new Error(`No page titled ${titles.map((t) => `"${t}"`).join(" or ")} in ${spaceKey}. Open the report or paste its URL.`);
    }
    throw new Error("No target page.");
  }
  async function readPageForFill(client2, id) {
    const page = await readNewest(client2, id);
    const doc2 = parseAdf(page);
    if (!doc2) throw new Error(`Could not read the content of page ${id}.`);
    return {
      id: String(id),
      title: page.title,
      status: page.status,
      version: (page.version || {}).number || 1,
      doc: doc2,
      spaceId: page.spaceId
    };
  }
  async function saveFilledPage(client2, page, doc2, { existingMode = "draft", spaceKey = "RS" } = {}) {
    const direct = page.status === "current" && existingMode === "direct";
    const meta = page.status === "current" ? await getPage(client2, page.id, { body: false }) : null;
    const vn = ((meta || {}).version || {}).number || page.version || 1;
    const res = await putPage(client2, page.id, {
      status: direct ? "current" : "draft",
      title: page.title,
      body: adfBody(doc2),
      message: "Fill Devs Part from GitHub (extension)"
    }, direct ? [vn + 1] : [vn + 1, vn, 1]);
    return {
      action: direct ? "updated-published" : page.status === "current" ? "draft-on-published" : "updated-draft",
      id: page.id,
      title: page.title,
      editUrl: editUrl(client2, { ...res || {}, id: page.id }, spaceKey),
      viewUrl: `${client2.base}/wiki/spaces/${spaceKey}/pages/${page.id}`
    };
  }

  // lib/github.js
  var GitHubError = class extends Error {
    constructor(msg, { signIn = false, status = 0 } = {}) {
      super(msg);
      this.signIn = signIn;
      this.status = status;
    }
  };
  function commitsFromJson(d) {
    const groups = (((d || {}).payload || {}).commitsRefRoute || {}).commitGroups || [];
    const out = [];
    for (const g of groups) {
      for (const c of g.commits || []) {
        out.push({
          sha: c.oid,
          message: c.shortMessage || "",
          date: c.committedDate || c.authoredDate || null,
          url: `https://github.com${c.url || ""}`
        });
      }
    }
    return out;
  }
  var xmlText = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
  function commitsFromAtom(xml) {
    const out = [];
    for (const m of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const e = m[1];
      const link2 = /<link[^>]*href="([^"]*\/commit\/([0-9a-f]{7,40}))"/.exec(e);
      const title = /<title>([\s\S]*?)<\/title>/.exec(e);
      const upd = /<updated>([^<]+)<\/updated>/.exec(e);
      if (!link2) continue;
      out.push({ sha: link2[2], message: title ? xmlText(title[1]).trim() : "", date: upd ? upd[1] : null, url: link2[1] });
    }
    return out;
  }
  function releasesFromJson(d, repo) {
    const p2 = (d || {}).payload || {};
    const html = (p2["releasesIndexRoute.Results"] || {}).value;
    if (typeof html !== "string") return null;
    const out = [];
    const secs = html.split(/<section\s/).slice(1);
    for (const s of secs) {
      const a = /<a\s[^>]*href="\/[^"]+\/releases\/tag\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(s);
      if (!a) continue;
      const tag = decodeURIComponent(a[1]);
      const labels = [...s.matchAll(/class="[^"]*\bLabel\b[^"]*"[^>]*>([\s\S]*?)<\/span>/g)].map((x) => x[1].replace(/<[^>]+>/g, "").trim());
      const dt = /<relative-time[^>]*datetime="([^"]+)"/.exec(s);
      out.push({
        tag,
        name: xmlText(a[2].replace(/<[^>]+>/g, "")).trim() || tag,
        latest: labels.some((l) => /^latest$/i.test(l)),
        prerelease: labels.some((l) => /^pre-?release$/i.test(l)),
        draft: labels.some((l) => /^draft$/i.test(l)),
        url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
        published_at: dt ? dt[1] : null
      });
    }
    if (!out.length && !/releases/i.test(html)) return null;
    return out;
  }
  function releasesFromAtom(xml) {
    const out = [];
    for (const m of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const e = m[1];
      const link2 = /<link[^>]*href="([^"]*\/releases\/tag\/([^"]+))"/.exec(e);
      if (!link2) continue;
      const title = /<title>([\s\S]*?)<\/title>/.exec(e);
      const upd = /<updated>([^<]+)<\/updated>/.exec(e);
      const tag = decodeURIComponent(link2[2]);
      out.push({
        tag,
        name: title ? xmlText(title[1]).trim() : tag,
        draft: false,
        prerelease: false,
        latest: false,
        url: link2[1],
        published_at: upd ? upd[1] : null
      });
    }
    return out;
  }

  // userscript/shims/github-gm.js
  var TOKEN_KEY = "github:token";
  var encPath = (p2) => String(p2).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  async function getToken() {
    return String(GM_getValue(TOKEN_KEY, "") || "").trim();
  }
  async function setToken(tok) {
    const t = String(tok || "").trim();
    if (t) GM_setValue(TOKEN_KEY, t);
    else GM_deleteValue(TOKEN_KEY);
  }
  function gmRequest(url, { method = "GET", headers = {}, anonymous = false } = {}) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        anonymous,
        onload: (r) => {
          const ct = (r.responseHeaders || "").match(/content-type:\s*([^\r\n]+)/i);
          resolve({
            status: r.status,
            ok: r.status >= 200 && r.status < 300,
            text: r.responseText,
            url: r.finalUrl || url,
            contentType: ct ? ct[1] : ""
          });
        },
        onerror: () => reject(new GitHubError("GitHub request failed"))
      });
    });
  }
  async function createGitHub({ mode = "auto", transport = null, fetchFn = null, token = null } = {}) {
    const tok = token ?? (mode === "session" ? "" : await getToken());
    const useToken = mode === "token" || mode === "auto" && Boolean(tok);
    const web = transport || ((path, accept) => gmRequest(`https://github.com${path}`, {
      headers: accept ? { Accept: accept } : {},
      anonymous: false
    }));
    const fx = fetchFn || ((url, init) => gmRequest(url, { headers: init.headers, anonymous: false }));
    async function webGet(path, accept = "application/json") {
      const res = await web(path, accept);
      if (!res) throw new GitHubError(`No response from GitHub for ${path}`);
      if (/\/login|\/sessions?\//.test(res.url || "") || res.status === 401) {
        throw new GitHubError("Log in to GitHub (github.com tab), then press \u21BB.", { signIn: true, status: res.status });
      }
      return res;
    }
    async function apiGet(path) {
      const r = await fx(`https://api.github.com${path}`, { headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${tok}`,
        "X-GitHub-Api-Version": "2022-11-28"
      } });
      const text2 = r.text;
      if (r.status === 401) throw new GitHubError("GitHub token rejected (401).", { status: 401 });
      let json = null;
      try {
        json = JSON.parse(text2);
      } catch {
      }
      return { status: r.status, ok: r.ok, json, text: text2 };
    }
    const notFound = (res, what) => new GitHubError(`${what}: not found (HTTP ${res.status}).`, { status: res.status });
    return {
      mode: useToken ? "token" : "session",
      async listFolders(repo, branch, root) {
        if (useToken) {
          const r = await apiGet(`/repos/${repo}/contents/${encPath(root)}?ref=${encodeURIComponent(branch)}`);
          if (!r.ok) throw notFound(r, `${repo}/${root}`);
          return (r.json || []).filter((e) => e.type === "dir").map((e) => e.name);
        }
        const res = await webGet(`/${repo}/tree/${encodeURIComponent(branch)}/${encPath(root)}`);
        if (res.status === 404) throw notFound(res, `${repo}/${root}`);
        const d = JSON.parse(res.text);
        const items = (((d.payload || {}).codeViewTreeRoute || {}).tree || {}).items || [];
        return items.filter((i) => i.contentType === "directory").map((i) => i.name);
      },
      async listCommits(repo, branch, path, limit = 20) {
        if (useToken) {
          const r = await apiGet(`/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=${limit}`);
          if (!r.ok) throw notFound(r, `${repo} commits for ${path}`);
          return (r.json || []).map((c) => ({
            sha: c.sha,
            message: (c.commit || {}).message || "",
            date: ((c.commit || {}).committer || {}).date || null,
            url: c.html_url
          }));
        }
        const p2 = `/${repo}/commits/${encodeURIComponent(branch)}/${encPath(path)}`;
        try {
          const res = await webGet(p2);
          if (res.ok && /json/.test(res.contentType || "")) {
            const list = commitsFromJson(JSON.parse(res.text));
            if (list.length) return list.slice(0, limit);
          }
        } catch (e) {
          if (e.signIn || e.status === 404) throw e;
        }
        const atom = await webGet(`${p2}.atom`, "application/atom+xml");
        return commitsFromAtom(atom.text).slice(0, limit);
      },
      async listReleases(repo) {
        if (useToken) {
          const r = await apiGet(`/repos/${repo}/releases?per_page=30`);
          if (!r.ok) throw notFound(r, `${repo} releases`);
          return (r.json || []).map((x) => ({
            tag: x.tag_name,
            name: x.name || x.tag_name,
            draft: Boolean(x.draft),
            prerelease: Boolean(x.prerelease),
            latest: false,
            url: x.html_url,
            published_at: x.published_at || x.created_at
          }));
        }
        const res = await webGet(`/${repo}/releases`);
        if (res.ok && /json/.test(res.contentType || "")) {
          const list = releasesFromJson(JSON.parse(res.text), repo);
          if (list) return list;
        }
        const atom = await webGet(`/${repo}/releases.atom`, "application/atom+xml");
        return releasesFromAtom(atom.text);
      }
    };
  }

  // lib/fill-preview.js
  function fillPreviewControlsHtml(plan) {
    const rows = plan.changes.map((c) => {
      const chk = c.selected ? " checked" : "";
      const link2 = c.url ? ` <a href="${escapeAttr(c.url)}" target="_blank" rel="noopener">\u2197</a>` : "";
      return `<tr data-change-id="${escapeAttr(c.id)}"><td><label class="inline"><input type="checkbox" class="fill-chk" data-id="${escapeAttr(c.id)}"${chk}> ${escapeHtml(c.row)}</label></td><td>${escapeHtml(c.before || "(empty)")}</td><td><b>${escapeHtml(c.after)}</b>${link2}</td><td>${escapeHtml(c.source || "")}</td></tr>`;
    }).join("");
    const unchangedList = plan.unchanged || plan.kept || [];
    const unchanged = unchangedList.length ? `<div class="hint"><b>Unchanged</b> (matches GitHub): ${unchangedList.map(escapeHtml).join("; ")}</div>` : "";
    const list = (t, arr) => arr.length ? `<div class="hint"><b>${t}:</b> ${arr.map(escapeHtml).join("; ")}</div>` : "";
    const selBtns = plan.changes.length ? '<div class="btns fill-sel-btns"><button type="button" id="fillSelectAll">Select all</button><button type="button" id="fillSelectNone">Select none</button></div>' : "";
    return `${selBtns}<table class="games fill-diff"><thead><tr><th>Apply</th><th>Row</th><th>Now</th><th>Proposed</th><th>Source</th></tr></thead><tbody>` + (rows || '<tr><td colspan="5">No differences from GitHub.</td></tr>') + "</tbody></table>" + unchanged + list("Left alone (no mapping)", plan.unmapped) + list("Skipped", plan.skipped);
  }
  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function escapeAttr(s) {
    return escapeHtml(s);
  }
  function selectedChangeIds(root) {
    return [...(root || document).querySelectorAll(".fill-chk:checked")].map((el) => el.dataset.id);
  }
  function wireFillPreviewControls(root) {
    const r = root || document;
    r.querySelector("#fillSelectAll")?.addEventListener("click", () => {
      for (const el of r.querySelectorAll(".fill-chk")) el.checked = true;
    });
    r.querySelector("#fillSelectNone")?.addEventListener("click", () => {
      for (const el of r.querySelectorAll(".fill-chk")) el.checked = false;
    });
  }

  // lib/presets.js
  var clone2 = (x) => JSON.parse(JSON.stringify(x));
  var DEFAULT_COMMON = {
    time_zone: "UTC",
    confluence: { devs_part_anchor: "devs-part" },
    jira: { sprint_field: "customfield_10020", finished_statuses: ["PASSED", "Done", "Cancelled", "MERGED"] },
    schedule: { qa_start_offset_days: 1, qa_end_offset_days: 7, qa_end_weekday: "" },
    bugs: { issue_type: "Bug", reporters: [], exclude_reporters: ["Automation for Jira"] },
    unmapped_epic_groups: { enabled: true, colors: ["#b3f5ff", "#e3fcef", "#eae6ff", "#fffae6"] },
    other_group: { header: "Other", color: "#f4f5f7" },
    review_panel: false,
    qa_devices: {
      header_template: "Device tested for one hour / {game}",
      default_game: "(game TBD)",
      devices: ["Mobile iOS", "Mobile Android", "Tablet iOS", "Tablet Android", "Desktop"]
    }
  };
  function mergeTeam(over, baseUrl) {
    const c = clone2(DEFAULT_COMMON);
    for (const [k, v] of Object.entries(over || {})) {
      c[k] = v && typeof v === "object" && !Array.isArray(v) && c[k] && typeof c[k] === "object" ? { ...c[k], ...v } : v;
    }
    if (baseUrl) {
      c.confluence = { ...c.confluence, base_url: baseUrl };
      c.jira = { ...c.jira, base_url: baseUrl };
    }
    if (!c.group_display_order && c.games) {
      c.group_display_order = [...c.games.map((g) => g.header), c.other_group.header];
    }
    return c;
  }
  function normalizeTeamPreset(p2, origin) {
    const cfg = mergeTeam(p2.config, origin);
    return { ...clone2(p2), builtin: false, team: true, config: cfg };
  }
  function genericPreset(projectKey, projectName, boardInfo, baseUrl = "") {
    const short = (projectName || projectKey).replace(/^(team|slot team)\s+/i, "");
    const board = (id, name) => ({ id, name, url: baseUrl ? `${baseUrl}/jira/software/c/projects/${projectKey}/boards/${id}` : "" });
    return {
      id: `custom-${projectKey.toLowerCase()}-${Date.now().toString(36)}`,
      name: `${short} (${projectKey})`,
      builtin: false,
      project_keys: [projectKey],
      params: { title_prefix: "[AI Testing]" },
      check: ["New team: set the folder id, sprint name pattern, games and Deployment rows"],
      config: mergeTeam({
        team: { key: short.toLowerCase().replace(/\W+/g, "-"), name: `Slot team ${short}`, title_template: `Team ${short} Sprint {n} Test Report` },
        confluence: { parent_folder_id: "", space_key: "" },
        jira: {
          projects: [projectKey],
          sprint_name_template: `${short} Sprint {n}`,
          boards: boardInfo ? [board(boardInfo.id, boardInfo.name)] : []
        },
        games: [],
        layout: { sprint_cell: "{name}", roadmap_title: "Roadmap", ref_label: "Ref: ", qa_devices: true },
        deployment: {
          fill_frontend: false,
          be_show_versions: true,
          be_rowspan: "all",
          headers: ["Repository", "Dev Sprint Hash", "QA Sprint Hash", "Note"],
          labels: { be: "BE", fe: "FE", translation: "Translation" },
          be_rows: ["api-service", "worker-service"],
          fe_rows: [{ label: "game-web", repo: "" }],
          translation: { repo: "", env: "QAT", rows: ["shared-strings"] },
          special_process: false
        }
      }, baseUrl)
    };
  }
  function validatePreset(p2) {
    const errs = [];
    const c = p2 && p2.config;
    if (!p2 || typeof p2 !== "object") return ["not an object"];
    if (!p2.id || !p2.name) errs.push("id and name are required");
    if (!c) return [...errs, "config missing"];
    const need = [
      ["team.name", c.team && c.team.name],
      ["team.title_template", c.team && c.team.title_template],
      ["confluence.space_key", c.confluence && c.confluence.space_key],
      ["confluence.qat_page_id", c.confluence && c.confluence.qat_page_id],
      ["jira.projects", c.jira && c.jira.projects && c.jira.projects.length],
      ["jira.boards[0].id", c.jira && c.jira.boards && c.jira.boards[0] && c.jira.boards[0].id],
      ["jira.sprint_name_template", c.jira && c.jira.sprint_name_template],
      ["schedule", c.schedule],
      ["deployment.be_rows", c.deployment && c.deployment.be_rows && c.deployment.be_rows.length],
      ["other_group", c.other_group]
    ];
    for (const [k, v] of need) if (!v) errs.push(`${k} is required`);
    if (c.team && c.team.title_template && !/\{n2?\}/.test(c.team.title_template)) errs.push("team.title_template needs {n} or {n2}");
    if (c.jira && c.jira.sprint_name_template && !c.jira.sprint_name_template.includes("{n}")) errs.push("jira.sprint_name_template needs {n}");
    return errs;
  }

  // lib/team-presets.js
  var TEAM_PRESETS_FORMAT = "sprint-report-team-presets";
  var DEFAULT_TEAM_PRESETS_PAGE_URL = "/wiki/x/awBEb";
  var CONFLUENCE_ORIGIN_REQUIRED_MSG = "Open a Confluence wiki page in your browser, or paste a full https://\u2026atlassian.net/wiki/\u2026 URL in team presets settings.";
  function isRelativeWikiPath(url) {
    const s = String(url || "").trim();
    return s.startsWith("/wiki/");
  }
  function resolveTeamPresetsAbsoluteUrl(pageUrl, confluenceOrigin) {
    const s = String(pageUrl || "").trim();
    if (!s) throw new Error("Team presets page URL is empty");
    if (isRelativeWikiPath(s)) {
      const origin = String(confluenceOrigin || "").trim().replace(/\/$/, "");
      if (!origin || !/^https?:\/\//i.test(origin)) throw new Error(CONFLUENCE_ORIGIN_REQUIRED_MSG);
      return new URL(s, `${origin}/`).href;
    }
    return s;
  }
  function pageIdFromWikiUrl(url) {
    if (!url) return null;
    const s = String(url).trim();
    if (/^\d+$/.test(s)) return s;
    const m = /\/pages\/(?:edit-v2\/|\d+\/)?(\d+)/.exec(s) || /\/pages\/(\d+)/.exec(s);
    return m ? m[1] : null;
  }
  function isWikiShortLink(url) {
    if (!url) return false;
    try {
      return /^\/wiki\/x\/[^/?#]+/i.test(new URL(url, "https://example.atlassian.net").pathname);
    } catch {
      return false;
    }
  }
  async function resolveTeamPresetsPageId(pageUrl, client2) {
    const direct = pageIdFromWikiUrl(pageUrl);
    if (direct) return direct;
    if (!isWikiShortLink(pageUrl)) {
      throw new Error("Team presets page URL must be a Confluence page link (/pages/<id> or /wiki/x/<code>)");
    }
    let resolvedUrl = pageUrl;
    if (client2 && typeof client2.followWikiUrl === "function") {
      resolvedUrl = await client2.followWikiUrl(pageUrl);
    }
    const fromRedirect = pageIdFromWikiUrl(resolvedUrl);
    if (fromRedirect) return fromRedirect;
    throw new Error("Could not resolve Confluence page id from the team presets URL (short link did not redirect to a /pages/<id> URL)");
  }
  function parseTeamPresetsFromStorage(html) {
    if (!html) throw new Error("Empty Confluence page body");
    const text2 = String(html);
    const candidates = [];
    const codeRe = /<code[^>]*>([\s\S]*?)<\/code>/gi;
    let m;
    while (m = codeRe.exec(text2)) candidates.push(m[1]);
    const preRe = /<pre[^>]*>([\s\S]*?)<\/pre>/gi;
    while (m = preRe.exec(text2)) candidates.push(m[1]);
    const cdataRe = /<!\[CDATA\[([\s\S]*?)\]\]>/gi;
    while (m = cdataRe.exec(text2)) candidates.push(m[1]);
    candidates.push(text2);
    const decode = (s) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").trim();
    for (const raw of candidates) {
      const chunk = decode(raw);
      const start = chunk.indexOf("{");
      if (start < 0) continue;
      try {
        const data = JSON.parse(chunk.slice(start));
        return normalizeTeamPresetsDocument(data);
      } catch {
      }
    }
    throw new Error("No JSON code block with sprint-report-team-presets found on the page");
  }
  function normalizeTeamPresetsDocument(data) {
    if (!data || typeof data !== "object") throw new Error("Team presets JSON is not an object");
    let list;
    if (data.format === TEAM_PRESETS_FORMAT && Array.isArray(data.presets)) list = data.presets;
    else if (Array.isArray(data.presets)) list = data.presets;
    else if (Array.isArray(data)) list = data;
    else throw new Error('Expected { format: "sprint-report-team-presets", presets: [...] }');
    for (const p2 of list) {
      const errs = validatePreset(p2);
      if (errs.length) throw new Error(`Preset "${p2.name || p2.id}": ${errs.join("; ")}`);
    }
    return list;
  }
  async function fetchTeamPresets(client2, pageUrl, { confluenceOrigin = null } = {}) {
    const originHint = confluenceOrigin || client2?.base;
    const absolute = resolveTeamPresetsAbsoluteUrl(pageUrl, originHint);
    const id = await resolveTeamPresetsPageId(absolute, client2);
    const origin = new URL(absolute).origin;
    const page = await client2.get(`/wiki/api/v2/pages/${id}`, { query: { "body-format": "storage" } });
    const html = page.body?.storage?.value ?? page.body?.value ?? "";
    const raw = parseTeamPresetsFromStorage(html);
    return raw.map((p2) => normalizeTeamPreset(p2, origin));
  }

  // userscript/shims/gm-storage.js
  var PREFIX = "preset:";
  var TEAM_URL_KEY = "settings:teamPresetsPageUrl";
  var TEAM_CACHE_KEY = "teamPresets:cache";
  var BAG_KEY = "sre:storage";
  var clone3 = (x) => JSON.parse(JSON.stringify(x));
  var teamPresetsOverride = null;
  function readBag() {
    try {
      return JSON.parse(GM_getValue(BAG_KEY, "{}"));
    } catch {
      return {};
    }
  }
  function writeBag(bag) {
    GM_setValue(BAG_KEY, JSON.stringify(bag));
  }
  var mkArea = () => ({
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
    }
  });
  globalThis.chrome = { storage: { sync: mkArea(), local: mkArea() } };
  var area = (name) => chrome.storage[name];
  async function readArea(name) {
    const a = area(name);
    const all = await a.get(null);
    return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(PREFIX)));
  }
  async function getTeamPresetsPageUrlOverride() {
    return ((await area("local").get(TEAM_URL_KEY))[TEAM_URL_KEY] || "").trim();
  }
  async function getTeamPresetsPageUrl() {
    return await getTeamPresetsPageUrlOverride() || DEFAULT_TEAM_PRESETS_PAGE_URL;
  }
  async function setTeamPresetsPageUrl(url) {
    await area("local").set({ [TEAM_URL_KEY]: (url || "").trim() });
  }
  async function getCachedTeamPresets() {
    if (teamPresetsOverride) return teamPresetsOverride;
    const hit = (await area("local").get(TEAM_CACHE_KEY))[TEAM_CACHE_KEY];
    return hit && Array.isArray(hit.presets) ? hit.presets : [];
  }
  async function cacheTeamPresets(presets, { fetchedAt = Date.now(), pageUrl = "" } = {}) {
    await area("local").set({ [TEAM_CACHE_KEY]: { presets: clone3(presets), fetchedAt, pageUrl } });
  }
  async function loadPresets() {
    const [sync, local, team] = await Promise.all([readArea("sync"), readArea("local"), getCachedTeamPresets()]);
    const saved = /* @__PURE__ */ new Map();
    for (const src of [sync, local]) {
      for (const [k, p2] of Object.entries(src)) {
        const id = k.slice(PREFIX.length);
        const cur = saved.get(id);
        if (!cur || (p2.saved_at || 0) > (cur.saved_at || 0)) saved.set(id, { ...p2, _area: "local" });
      }
    }
    const out = [];
    for (const t of team) {
      const o = saved.get(t.id);
      out.push(o ? { ...o, team: true, overridden: true } : clone3({ ...t, team: true }));
      saved.delete(t.id);
    }
    return [...out, ...[...saved.values()].sort((a, b) => a.name.localeCompare(b.name))];
  }
  async function savePreset(preset) {
    const errs = validatePreset(preset);
    if (errs.length) throw new Error(`Preset not saved: ${errs.join("; ")}`);
    const p2 = clone3(preset);
    delete p2._area;
    delete p2.overridden;
    delete p2.team;
    p2.saved_at = Date.now();
    const key = PREFIX + p2.id;
    await area("local").set({ [key]: p2 });
    return "local";
  }
  async function deletePreset(id) {
    await area("local").remove(PREFIX + id);
  }
  function exportJson(presets) {
    return JSON.stringify({
      format: "sprint-report-presets",
      version: 1,
      presets: presets.map((p2) => {
        const c = clone3(p2);
        delete c._area;
        delete c.overridden;
        delete c.team;
        return c;
      })
    }, null, 2);
  }
  function parseImport(text2) {
    const d = JSON.parse(text2);
    let list;
    if (d && Array.isArray(d.presets)) list = d.presets;
    else if (d && d.config) list = [d];
    else if (d && d.team && d.jira) list = [{ id: `import-${d.team.key || Date.now().toString(36)}`, name: d.team.name, config: d, params: {} }];
    else throw new Error("Not a preset export file");
    for (const p2 of list) {
      const errs = validatePreset(p2);
      if (errs.length) throw new Error(`Preset "${p2.name || p2.id}": ${errs.join("; ")}`);
    }
    return list;
  }
  async function loadUiState() {
    return (await area("local").get("ui:last"))["ui:last"] || {};
  }
  async function saveUiState(s) {
    await area("local").set({ "ui:last": s });
  }

  // userscript/app.js
  var $ = (id) => document.getElementById(id);
  var clone4 = (x) => JSON.parse(JSON.stringify(x));
  var S = { presets: [], preset: null, dirty: false, projects: [], boards: [], sprints: [], busy: false, client: null };
  function log(msg, cls = "") {
    const d = document.createElement("div");
    if (cls) d.className = cls;
    d.textContent = `${(/* @__PURE__ */ new Date()).toLocaleTimeString()}  ${msg}`;
    $("log").appendChild(d);
    $("log").scrollTop = $("log").scrollHeight;
  }
  function banner(html, cls) {
    $("result").innerHTML = `<div class="banner ${cls}">${html}</div>`;
  }
  var esc2 = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  function client() {
    const base = S.preset.config.confluence.base_url || location.origin;
    if (!S.client || S.client.base !== new URL(base).origin) S.client = createClient(base, { log });
    return S.client;
  }
  function fillPresetSelect(selectedId) {
    const sel = $("preset");
    sel.innerHTML = "";
    for (const p2 of S.presets) {
      const o = document.createElement("option");
      o.value = p2.id;
      o.textContent = p2.name + (p2.team ? p2.overridden ? " (team, edited)" : " (team)" : "");
      sel.appendChild(o);
    }
    if (S.preset && !S.presets.some((p2) => p2.id === S.preset.id)) {
      const o = document.createElement("option");
      o.value = S.preset.id;
      o.textContent = `${S.preset.name} (unsaved)`;
      sel.appendChild(o);
    }
    sel.value = selectedId;
  }
  function reportersText(cfg) {
    return (cfg.bugs.reporters || []).map((r) => `${r.name} | ${r.account_id}`).join("\n");
  }
  function parseReporters(t) {
    return t.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
      const [name, id] = l.split("|").map((x) => (x || "").trim());
      return { name: name || id, account_id: id || "" };
    });
  }
  function applyPresetToForm() {
    const p2 = S.preset;
    const c = p2.config;
    const pr = p2.params || {};
    $("titlePrefix").value = pr.title_prefix ?? "";
    $("reporters").value = reportersText(c);
    $("reviewPanel").checked = Boolean(c.review_panel);
    $("unmapped").checked = (c.unmapped_epic_groups || {}).enabled ?? true;
    $("overwrite").checked = Boolean(pr.overwrite_deployment);
    $("fillTranslation").checked = pr.fill_translation ?? true;
    $("fillFe").checked = pr.fill_fe ?? true;
    $("overwriteTranslation").checked = Boolean(pr.overwrite_translation);
    $("overwriteFe").checked = Boolean(pr.overwrite_fe);
    $("spaceKey").value = c.confluence.space_key || "";
    $("folderId").value = c.confluence.parent_folder_id || "";
    $("pageUrl").value = pr.page_url || "";
    document.querySelector(`input[name=existing][value=${pr.existing_mode === "direct" ? "direct" : "draft"}]`).checked = true;
    $("presetArea").textContent = p2._area ? `saved in ${p2._area}` : p2.team ? "team" : "unsaved";
    const ck = p2.check || [];
    $("checkList").innerHTML = ck.map((x) => `<li>${esc2(x)}</li>`).join("") || "<li>Nothing flagged.</li>";
    $("checkBox").open = ck.length > 0;
  }
  function readForm() {
    const p2 = S.preset;
    const c = p2.config;
    p2.params = {
      ...p2.params || {},
      title_prefix: $("titlePrefix").value.trim(),
      overwrite_deployment: $("overwrite").checked,
      existing_mode: document.querySelector("input[name=existing]:checked").value,
      page_url: $("pageUrl").value.trim(),
      fill_translation: $("fillTranslation").checked,
      fill_fe: $("fillFe").checked,
      overwrite_translation: $("overwriteTranslation").checked,
      overwrite_fe: $("overwriteFe").checked
    };
    c.bugs.reporters = parseReporters($("reporters").value);
    c.review_panel = $("reviewPanel").checked;
    c.unmapped_epic_groups = { ...c.unmapped_epic_groups || {}, enabled: $("unmapped").checked };
    c.confluence.space_key = $("spaceKey").value.trim();
    c.confluence.parent_folder_id = $("folderId").value.trim();
    return p2;
  }
  async function selectPreset(id, { keepProject = false } = {}) {
    const p2 = S.presets.find((x) => x.id === id);
    if (!p2) return;
    S.preset = clone4(p2);
    fillPresetSelect(id);
    applyPresetToForm();
    if (!keepProject) {
      ensureProjectOption(S.preset.project_keys[0]);
      $("project").value = S.preset.project_keys[0];
      await loadBoards();
    }
    persistUi();
  }
  function persistUi() {
    saveUiState({ presetId: S.preset && S.preset.id, project: $("project").value, board: $("board").value, sprint: $("sprint").value });
  }
  function ensureProjectOption(key, name) {
    if (!key) return;
    const sel = $("project");
    if ([...sel.options].some((o2) => o2.value === key)) return;
    const o = document.createElement("option");
    o.value = key;
    o.textContent = name ? `${key} \u2014 ${name}` : key;
    sel.appendChild(o);
  }
  async function loadProjects() {
    const sel = $("project");
    const keep = sel.value;
    for (const p2 of S.presets) for (const k of p2.project_keys || []) ensureProjectOption(k);
    try {
      S.projects = await listLgProjects(client());
      sel.innerHTML = "";
      for (const p2 of S.projects) ensureProjectOption(p2.key, p2.name);
      for (const p2 of S.presets) for (const k of p2.project_keys || []) ensureProjectOption(k);
      sel.value = keep || S.preset && S.preset.project_keys[0];
      log(`Jira: ${S.projects.length} LG projects.`);
      return true;
    } catch (e) {
      log(`Projects: ${e.message}`, "err");
      if (e.signIn) banner(esc2(e.message), "warn");
      return !e.signIn;
    }
  }
  async function loadBoards() {
    const key = $("project").value;
    const sel = $("board");
    sel.innerHTML = "";
    const cfgBoard = S.preset.config.jira.boards[0];
    const add = (b) => {
      const o = document.createElement("option");
      o.value = b.id;
      o.textContent = `${b.name} (${b.id}${b.type ? `, ${b.type}` : ""})`;
      sel.appendChild(o);
    };
    if (cfgBoard && S.preset.project_keys.includes(key)) add(cfgBoard);
    try {
      S.boards = await listBoards(client(), key);
      for (const b of S.boards) if (!cfgBoard || String(b.id) !== String(cfgBoard.id)) add(b);
    } catch (e) {
      log(`Boards for ${key}: ${e.message}`, "err");
      S.boards = [];
      if (e.signIn) return;
    }
    if (!sel.options.length) {
      log(`No boards found for ${key}.`, "err");
      return;
    }
    sel.value = cfgBoard && [...sel.options].some((o) => o.value === String(cfgBoard.id)) ? String(cfgBoard.id) : sel.options[0].value;
    onBoardChange(false);
    await loadSprints();
  }
  function onBoardChange(reload = true) {
    const id = Number($("board").value);
    const j = S.preset.config.jira;
    if (!j.boards[0] || Number(j.boards[0].id) !== id) {
      const b = S.boards.find((x) => x.id === id);
      const proj = $("project").value;
      j.boards = [{ id, name: b ? b.name : `Board ${id}`, url: `${client().base}/jira/software/c/projects/${proj}/boards/${id}` }, ...j.boards.slice(1)];
      log(`Using board ${id} for sprints (Ref link updated).`);
    }
    if (reload) loadSprints();
  }
  async function loadSprints() {
    const sel = $("sprint");
    sel.innerHTML = "";
    const boardId = $("board").value;
    if (!boardId) return;
    try {
      const all = await listSprints(client(), boardId);
      const { list, defaultId } = sprintChoices(all, S.preset.config.jira.sprint_name_template);
      S.sprints = list;
      for (const s of list) {
        const o = document.createElement("option");
        o.value = s.id;
        const tz = S.preset.config.time_zone || "Asia/Taipei";
        const span = s.startDate && s.endDate ? ` \xB7 ${localDate(s.startDate, tz).slice(5)}\u2192${localDate(s.endDate, tz).slice(5)}` : "";
        o.textContent = `${s.name} \xB7 ${s.state}${span}${s.matches ? "" : " (name does not match pattern)"}`;
        sel.appendChild(o);
      }
      const ui = await loadUiState();
      sel.value = ui.sprint && list.some((s) => String(s.id) === String(ui.sprint)) && ui.board === boardId ? ui.sprint : String(defaultId);
      log(`Board ${boardId}: ${list.length} sprints.`);
    } catch (e) {
      log(`Sprints for board ${boardId}: ${e.message}`, "err");
    }
    onSprintChange();
  }
  function currentSprint() {
    return S.sprints.find((s) => String(s.id) === $("sprint").value) || null;
  }
  function onSprintChange() {
    const sp = currentSprint();
    const cfg = S.preset.config;
    if (!sp) {
      $("titlePreview").textContent = "";
      $("qaWin").textContent = "\u2013";
      return;
    }
    const tz = cfg.time_zone || "Asia/Taipei";
    if (sp.endDate) {
      const [a, b] = qaWindow(localDate(sp.endDate, tz), cfg.schedule);
      $("qaWin").textContent = `${a} \u2192 ${b}`;
      $("sprintInfo").textContent = `RD ${localDate(sp.startDate, tz)} \u2192 ${localDate(sp.endDate, tz)}; QA ${a} \u2192 ${b}`;
    }
    $("titlePreview").textContent = sp.number != null ? reportTitle(cfg, sp.number, $("titlePrefix").value) : "(sprint number not found in name)";
    persistUi();
  }
  function setBusy(b) {
    S.busy = b;
    for (const id of ["preview", "generate"]) $(id).disabled = b;
  }
  function runOpts() {
    const asOf = $("asOf").value ? $("asOf").value.replace("T", " ") : null;
    return { bugFrom: $("bugFrom").value || null, bugTo: $("bugTo").value || null, asOf };
  }
  function showSummary(summary, snap) {
    const lines = [
      `Sprint: ${snap.sprint.name} (id ${snap.sprint.id}) RD ${snap.sprint.start} \u2192 ${snap.sprint.end}; QA ${summary.qa_sprint.join(" \u2192 ")}`,
      "Unfinished:",
      ...Object.entries(summary.unfinished).map(([h, k]) => `  ${h}: ${k.length}${k.length ? ` (${k.join(", ")})` : ""}`),
      `Bugs (${snap.bug_window.from} \u2192 ${snap.bug_window.to}): ${summary.bugs.length}${summary.bugs.length ? " \u2014 " + summary.bugs.map((b) => b[0]).join(", ") : ""}`,
      `BE QAT week: ${summary.versions.be ? summary.versions.be.week : "none (TBD)"}`,
      `Previous report: ${(snap.previous_report || {}).title || "not found"}`,
      `Device table header: ${summary.qa_device_header}`,
      "",
      "Review notes:",
      ...summary.review.map((r) => `\u2022 ${r}`)
    ];
    $("summary").textContent = lines.join("\n");
    $("summaryBox").open = true;
  }
  async function doCollect() {
    readForm();
    const sp = currentSprint();
    if (!sp) throw new Error("Pick a sprint first.");
    if (sp.number == null) throw new Error(`Cannot read the sprint number from "${sp.name}" with pattern "${S.preset.config.jira.sprint_name_template}".`);
    const snap = await collect(client(), S.preset.config, sp, runOpts(), (m) => log(m));
    const pr = S.preset.params;
    if (pr.fill_translation || pr.fill_fe) {
      try {
        const gh = await createGitHub();
        log(`GitHub: reading ${gh.mode === "token" ? "with the saved token (api.github.com)" : "with your github.com login"}\u2026`);
        snap.github_autofill = await fetchAutofill(gh, S.preset.config, { translation: pr.fill_translation, fe: pr.fill_fe }, (m) => log(m));
      } catch (e) {
        log(`GitHub auto-fill skipped: ${e.message}`, "err");
        snap.github_autofill = { translation: {}, fe: {}, warnings: [`auto-fill skipped: ${e.message}`] };
      }
    }
    return snap;
  }
  async function onPreview() {
    if (S.busy) return;
    setBusy(true);
    $("result").innerHTML = "";
    try {
      const snap = await doCollect();
      const { doc: doc2, summary } = build(snap, S.preset.config, { pageUrl: $("pageUrl").value.trim() || null });
      showSummary(summary, snap);
      const blob = new Blob([JSON.stringify({ snapshot: snap, adf: doc2 }, null, 1)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      banner(`Preview ready \u2014 nothing was written. <a href="${url}" download="sprint-${snap.sprint.number}-preview.json">Download snapshot + ADF</a>`, "ok");
      log("Preview done.", "ok");
    } catch (e) {
      log(e.message, "err");
      banner(esc2(e.message), "err");
    } finally {
      setBusy(false);
    }
  }
  async function onGenerate() {
    if (S.busy) return;
    readForm();
    const mode = S.preset.params.existing_mode;
    if (mode === "direct" && !confirm("If the page already exists and is published, it will be UPDATED and visible to everyone right away (no draft). Continue?")) return;
    setBusy(true);
    $("result").innerHTML = "";
    try {
      const snap = await doCollect();
      const res = await saveDraft(client(), S.preset.config, snap, {
        titlePrefix: S.preset.params.title_prefix,
        overwriteDeployment: S.preset.params.overwrite_deployment,
        overwriteFe: S.preset.params.overwrite_fe,
        overwriteTranslation: S.preset.params.overwrite_translation,
        existingMode: mode,
        pageUrl: S.preset.params.page_url || null,
        spaceKey: S.preset.config.confluence.space_key,
        folderId: S.preset.config.confluence.parent_folder_id
      }, (m) => log(m));
      showSummary(res.summary, snap);
      const what = {
        "created-draft": "New draft created (not published).",
        "updated-draft": "Your existing draft was updated (not published).",
        "draft-on-published": "Changes saved as a draft on the existing page; the published version is unchanged.",
        "updated-published": "The published page was updated directly."
      }[res.action];
      const kept = res.kept && res.kept.length ? `<br>Kept ${res.kept.length} filled Deployment cell(s) from the page.` : "";
      const ask = res.action === "updated-published" ? "" : "<br><b>Review it in the editor, then press Publish / Update.</b> The extension never publishes for you.";
      banner(`<b>${esc2(res.title)}</b><br>${what}${kept}${ask}<br><a href="${esc2(res.editUrl)}" target="_blank">Open the editor</a> \xB7 <a href="${esc2(res.viewUrl)}" target="_blank">Page</a>`, res.action === "updated-published" ? "warn" : "ok");
      log(`${what} id ${res.id}`, "ok");
      window.open(res.editUrl, "_blank");
    } catch (e) {
      log(e.message, "err");
      banner(esc2(e.message), "err");
    } finally {
      setBusy(false);
    }
  }
  function teamMatchesTitle(cfg, title) {
    const t = String(title || "").toLowerCase();
    const base = String((cfg.team || {}).title_template || "").toLowerCase().replace(/sprint\s*\{n2?\}.*/, "").trim();
    return Boolean(base) && t.includes(base) && /test report/.test(t);
  }
  var FILL = { plan: null, page: null };
  function setBusyFill(b) {
    S.busy = b;
    for (const id of ["preview", "generate", "fillDevs", "fillSave", "fillCancel"]) {
      const e = $(id);
      if (e) e.disabled = b;
    }
  }
  async function currentTabPageId() {
    const origin = client().base;
    if (location.href.startsWith(origin)) {
      const id = pageIdFromUrl(location.href);
      if (id) return id;
    }
    return null;
  }
  async function findFillTarget() {
    const how = $("fillTarget").value;
    const cfg = S.preset.config;
    const sp = currentSprint();
    const prefix = $("titlePrefix").value.trim();
    const titles = sp && sp.number != null ? [.../* @__PURE__ */ new Set([reportTitle(cfg, sp.number), reportTitle(cfg, sp.number, prefix)])] : null;
    if (how === "url") {
      const id = pageIdFromUrl($("fillUrl").value);
      if (!id) throw new Error("Paste a Confluence page URL or id.");
      return id;
    }
    if (how === "tab" || how === "auto") {
      const id = await currentTabPageId();
      if (id) {
        const pg = await readPageForFill(client(), id);
        if (findDeploymentOn(pg.doc)) return id;
        if (how === "tab") throw new Error(`The current tab's page "${pg.title}" has no Deployment Information table.`);
        log(`Current tab page "${pg.title}" is not a report; looking up by title.`);
      } else if (how === "tab") throw new Error("The current tab is not a Confluence page. Open the report, or paste its URL.");
    }
    if (!titles) throw new Error("Pick a sprint (for the title lookup) or paste the page URL.");
    log(`Looking for ${titles.map((t) => `"${t}"`).join(" / ")}\u2026`);
    return resolveTargetPage(client(), cfg, { titles, spaceKey: cfg.confluence.space_key });
  }
  function findDeploymentOn(doc2) {
    return (doc2.content || []).some((n) => n.type === "table" && /Repository/i.test(JSON.stringify(n.content && n.content[0])) && /Dev Sprint/i.test(JSON.stringify(n.content && n.content[0])));
  }
  function fillPreviewHtml(plan) {
    return fillPreviewControlsHtml(plan);
  }
  async function onFillDevs() {
    if (S.busy) return;
    readForm();
    setBusyFill(true);
    $("result").innerHTML = "";
    $("fillPreview").innerHTML = "";
    try {
      let cfg = S.preset.config;
      let pr = S.preset.params;
      const id = await findFillTarget();
      log(`Reading page ${id}\u2026`);
      const page = await readPageForFill(client(), id);
      log(`Page "${page.title}" (${page.status}, version ${page.version}).`);
      const other = S.presets.find((x) => x.id !== S.preset.id && teamMatchesTitle(x.config, page.title));
      if (other && !teamMatchesTitle(cfg, page.title)) {
        log(`"${page.title}" looks like the ${other.name} report: using preset "${other.name}" for the row mappings.`);
        banner(`Using preset <b>${esc2(other.name)}</b> for this page's row mappings.`, "warn");
        $("preset").value = other.id;
        await selectPreset(other.id, { keepProject: true });
        readForm();
      }
      const cfg2 = S.preset.config;
      const pr2 = S.preset.params;
      const onPage = rowsOnPage(page.doc, cfg2);
      const gh = await createGitHub();
      log(`GitHub: reading ${gh.mode === "token" ? "with the saved token (api.github.com)" : "with your github.com login"}\u2026`);
      cfg = cfg2;
      pr = pr2;
      const autofill = await fetchAutofill(gh, cfg, {
        translation: pr.fill_translation ?? true,
        fe: pr.fill_fe ?? true,
        translationRows: onPage.translation,
        feLabels: onPage.fe
      }, (m) => log(m));
      let beCell = null;
      const rdEnd = rdEndFromDoc(page.doc);
      if (rdEnd) {
        beCell = beQatCell({ sprint: { end: rdEnd }, qat_weeks: await qatWeeks(client(), cfg) }, cfg);
      } else log("RD Sprint end not found on the page: BE QAT cell left as is.", "err");
      const plan = planFill(page.doc, cfg, { autofill, beCell });
      FILL.plan = plan;
      FILL.page = page;
      FILL.autofill = autofill;
      const nSel = plan.changes.filter((c) => c.selected).length;
      const warn = (autofill.warnings || []).map((w) => `<div class="hint">\u26A0 ${esc2(w)}</div>`).join("");
      const fp = $("fillPreview");
      fp.innerHTML = `<div class="banner warn"><b>${esc2(page.title)}</b> (id ${esc2(page.id)})<br>${plan.changes.length} difference(s) from GitHub (${nSel} pre-selected):${fillPreviewHtml(plan)}${warn}<div class="btns"><button id="fillSave" class="primary" ${nSel ? "" : "disabled"}>Confirm \u2014 save selected as draft</button><button id="fillCancel">Cancel</button></div><div class="hint">Only ticked rows are written. Saved as draft changes only; you press Publish / Update in the editor.</div></div>`;
      wireFillPreviewControls(fp);
      const syncConfirmBtn = () => {
        const btn = $("fillSave");
        if (btn) btn.disabled = selectedChangeIds(fp).length === 0;
      };
      fp.querySelectorAll(".fill-chk").forEach((el) => el.addEventListener("change", syncConfirmBtn));
      $("fillSave").onclick = onFillSave;
      $("fillCancel").onclick = () => {
        $("fillPreview").innerHTML = "";
        FILL.plan = null;
      };
      log(`Preview ready: ${plan.changes.length} difference(s), ${nSel} pre-selected. Nothing saved yet.`, "ok");
    } catch (e) {
      log(e.message, "err");
      banner(esc2(e.message), "err");
    } finally {
      setBusyFill(false);
    }
  }
  async function onFillSave() {
    if (!FILL.plan || S.busy) return;
    const mode = S.preset.params.existing_mode;
    if (mode === "direct" && FILL.page.status === "current" && !confirm("The page will be UPDATED and visible to everyone right away (no draft). Continue?")) return;
    setBusyFill(true);
    try {
      const fresh = await readPageForFill(client(), FILL.page.id);
      if (fresh.version !== FILL.page.version || JSON.stringify(fresh.doc) !== JSON.stringify(FILL.page.doc)) {
        throw new Error('The page changed since the preview. Press "Fill Devs Part\u2026" again to get a fresh preview.');
      }
      const cfg = S.preset.config;
      const fp = $("fillPreview");
      const ids = selectedChangeIds(fp);
      if (!ids.length) throw new Error("Select at least one row to apply.");
      const doc2 = applyFillSelection(FILL.page.doc, FILL.plan, ids);
      const res = await saveFilledPage(client(), FILL.page, doc2, { existingMode: mode, spaceKey: cfg.confluence.space_key });
      const what = {
        "updated-draft": "Your draft was updated (not published).",
        "draft-on-published": "Changes saved as a draft on the page; the published version is unchanged.",
        "updated-published": "The published page was updated directly."
      }[res.action];
      banner(`<b>${esc2(res.title)}</b><br>${what} ${ids.length} cell(s) updated.${res.action === "updated-published" ? "" : "<br><b>Review it in the editor, then press Publish / Update.</b>"}<br><a href="${esc2(res.editUrl)}" target="_blank">Open the editor</a>`, res.action === "updated-published" ? "warn" : "ok");
      $("fillPreview").innerHTML = "";
      FILL.plan = null;
      log(`${what} id ${res.id}`, "ok");
      window.open(res.editUrl, "_blank");
    } catch (e) {
      log(e.message, "err");
      banner(esc2(e.message), "err");
    } finally {
      setBusyFill(false);
    }
  }
  async function refreshPresets(selectId) {
    S.presets = await loadPresets();
    fillPresetSelect(selectId || S.preset && S.preset.id);
  }
  async function reloadTeamPresets() {
    const path = await getTeamPresetsPageUrl();
    try {
      const origin = isRelativeWikiPath(path) ? location.origin : new URL(path).origin;
      if (isRelativeWikiPath(path) && !/\.atlassian\.net$/i.test(new URL(origin).hostname)) {
        throw new Error(CONFLUENCE_ORIGIN_REQUIRED_MSG);
      }
      const c = createClient(origin, { log });
      const list = await fetchTeamPresets(c, path, { confluenceOrigin: origin });
      await cacheTeamPresets(list, { pageUrl: path });
      log(`Loaded ${list.length} team preset(s) from Confluence.`, "ok");
      return true;
    } catch (e) {
      log(`Team presets: ${e.message}`, "err");
      return false;
    }
  }
  async function onSave() {
    try {
      const p2 = readForm();
      const where = await savePreset(p2);
      log(`Preset "${p2.name}" saved (${where === "local" ? "this computer only \u2014 too large for Chrome sync" : "Chrome sync"}).`, "ok");
      await refreshPresets(p2.id);
      S.preset._area = where;
      applyPresetToForm();
    } catch (e) {
      log(e.message, "err");
    }
  }
  async function onSaveAs() {
    const name = prompt("Name for the new preset", `${S.preset.name} copy`);
    if (!name) return;
    const p2 = clone4(readForm());
    Object.assign(p2, { id: `custom-${Date.now().toString(36)}`, name, builtin: false });
    delete p2.overridden;
    delete p2._area;
    S.preset = p2;
    await onSave();
  }
  async function onRename() {
    const name = prompt("New name", S.preset.name);
    if (!name) return;
    S.preset.name = name;
    await onSave();
  }
  async function onDelete() {
    const p2 = S.preset;
    if (p2.team) {
      if (!p2.overridden) {
        alert("Team presets are loaded from Confluence. You can only reset local edits.");
        return;
      }
      if (!confirm(`Reset "${p2.name}" to the team preset from Confluence?`)) return;
    } else if (!confirm(`Delete preset "${p2.name}"?`)) return;
    await deletePreset(p2.id);
    await refreshPresets();
    await selectPreset(p2.team ? p2.id : S.presets[0]?.id);
    log(p2.team ? "Team preset reset." : "Preset deleted.", "ok");
  }
  function onExport() {
    const blob = new Blob([exportJson(S.presets)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sprint-report-presets.json";
    a.click();
  }
  async function onImportFile(ev) {
    const f = ev.target.files[0];
    ev.target.value = "";
    if (!f) return;
    try {
      const list = parseImport(await f.text());
      for (const p2 of list) {
        if (S.presets.some((x) => x.id === p2.id) && !confirm(`Replace existing preset "${p2.name}"?`)) continue;
        await savePreset(p2);
      }
      await refreshPresets(list[0].id);
      await selectPreset(list[0].id);
      log(`Imported ${list.length} preset(s).`, "ok");
    } catch (e) {
      log(`Import failed: ${e.message}`, "err");
    }
  }
  async function onProjectChange() {
    const key = $("project").value;
    if (!S.preset.project_keys.includes(key)) {
      const match = S.presets.find((p2) => p2.project_keys[0] === key) || S.presets.find((p2) => (p2.project_keys || []).includes(key));
      if (match) {
        await selectPreset(match.id, { keepProject: true });
      } else {
        const proj = S.projects.find((p2) => p2.key === key);
        S.preset = genericPreset(key, proj && proj.name, null);
        fillPresetSelect(S.preset.id);
        applyPresetToForm();
        log(`No preset for ${key}: started a new one \u2014 set the folder id, sprint pattern and rows (Edit team presets), then Save.`);
      }
    }
    await loadBoards();
  }
  async function initApp(shadow) {
    $ = (id) => shadow.getElementById(id);
    const settingsBox = $("settingsBox");
    $("openOptions").onclick = (e) => {
      e.preventDefault();
      settingsBox.hidden = !settingsBox.hidden;
    };
    $("saveTeamUrl").onclick = async () => {
      await setTeamPresetsPageUrl($("teamPresetsUrl").value.trim());
      await reloadTeamPresets();
      await refreshPresets();
      if (S.presets[0]) await selectPreset(S.preset?.id || S.presets[0].id);
      log("Team presets URL saved.", "ok");
    };
    $("saveGhToken").onclick = async () => {
      await setToken($("ghPat").value);
      $("ghPat").value = "";
      log("GitHub PAT saved (optional).", "ok");
    };
    $("teamPresetsUrl").value = await getTeamPresetsPageUrlOverride();
    getToken().then((t) => {
      if (t) $("ghPat").placeholder = "(saved)";
    });
    $("preset").onchange = () => selectPreset($("preset").value);
    $("project").onchange = onProjectChange;
    $("board").onchange = () => {
      onBoardChange(true);
      persistUi();
    };
    $("sprint").onchange = onSprintChange;
    $("titlePrefix").oninput = onSprintChange;
    $("reloadSprints").onclick = async () => {
      $("result").innerHTML = "";
      if (await loadProjects()) await loadBoards();
    };
    $("preview").onclick = onPreview;
    $("generate").onclick = onGenerate;
    $("fillDevs").onclick = onFillDevs;
    $("fillTarget").onchange = () => {
      $("fillUrl").style.display = $("fillTarget").value === "url" ? "" : "none";
    };
    $("fillTarget").onchange();
    for (const [id, fn] of [["save", onSave], ["saveAs", onSaveAs], ["rename", onRename], ["del", onDelete], ["export", onExport]]) {
      const el = $(id);
      if (el) el.onclick = fn;
    }
    const imp = $("import");
    const impF = $("importFile");
    if (imp && impF) {
      imp.onclick = () => impF.click();
      impF.onchange = onImportFile;
    }
    await reloadTeamPresets();
    S.presets = await loadPresets();
    const ui = await loadUiState();
    const startId = S.presets.some((p2) => p2.id === ui.presetId) ? ui.presetId : S.presets[0] && S.presets[0].id;
    if (!startId) {
      log("No presets yet \u2014 sign in to Atlassian and reload team presets.", "warn");
      return;
    }
    S.preset = clone4(S.presets.find((p2) => p2.id === startId));
    fillPresetSelect(startId);
    applyPresetToForm();
    for (const p2 of S.presets) for (const k of p2.project_keys || []) ensureProjectOption(k);
    $("project").value = S.preset.project_keys[0];
    log("Using this signed-in Confluence tab for Jira/Confluence API calls.");
    const ok = await loadProjects();
    $("project").value = S.preset.project_keys[0];
    if (ok) await loadBoards();
    else if (S.preset.config.jira.boards[0]) {
      const b = S.preset.config.jira.boards[0];
      $("board").innerHTML = `<option value="${b.id}">${esc2(b.name)} (${b.id})</option>`;
    }
  }

  // userscript/mount.js
  var PANEL_CSS = `
:host { all: initial; font-family: system-ui, sans-serif; font-size: 13px; }
#fab { position: fixed; bottom: 24px; right: 24px; z-index: 2147483646; padding: 12px 16px; border-radius: 999px;
  border: none; background: #0052cc; color: #fff; font-weight: 600; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.25); }
#panel { position: fixed; top: 0; right: 0; width: min(420px, 100vw); height: 100vh; z-index: 2147483647;
  background: #fff; box-shadow: -4px 0 24px rgba(0,0,0,.15); transform: translateX(100%); transition: transform .2s ease;
  display: flex; flex-direction: column; }
#panel.open { transform: translateX(0); }
#panel header { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; background: #f4f5f7; border-bottom: 1px solid #dfe1e6; }
#panel main { flex: 1; overflow: auto; padding: 8px 12px 16px; }
#close { border: none; background: transparent; font-size: 20px; cursor: pointer; }
fieldset { border: 1px solid #dfe1e6; margin: 8px 0; padding: 8px; }
label { display: block; font-size: 11px; color: #42526e; margin-top: 6px; }
input, select, textarea { width: 100%; box-sizing: border-box; margin-top: 2px; }
.row { display: flex; gap: 8px; } .row > * { flex: 1; } .shrink { flex: 0; }
button { margin-top: 6px; cursor: pointer; } button.primary { background: #0052cc; color: #fff; border: none; padding: 6px 10px; border-radius: 3px; }
.hint { font-size: 11px; color: #6b778c; }
#log { font-family: ui-monospace, monospace; font-size: 10px; max-height: 120px; overflow: auto; background: #f4f5f7; padding: 6px; }
.log .ok { color: #006644; } .log .err { color: #bf2600; } .log .warn { color: #974f0c; }
.banner { padding: 8px; border-radius: 4px; margin: 8px 0; } .banner.ok { background: #e3fcef; } .banner.err { background: #ffebe6; } .banner.warn { background: #fffae6; }
`;
  function mountPanelHtml() {
    return `
<header><span>Sprint Test Report</span><button type="button" id="close" title="Close">\xD7</button></header>
<main>
  <div id="settingsBox" hidden>
    <fieldset><legend>Setup (optional)</legend>
      <p class="hint">Presets load from the default Confluence page automatically. Paste a different URL here only to override it (<code>/wiki/x/\u2026</code> short links work).</p>
      <label>Team presets page URL (optional override)</label>
      <input type="text" id="teamPresetsUrl" placeholder="/wiki/x/awBEb or full https://\u2026atlassian.net/wiki/\u2026 URL">
      <button type="button" id="saveTeamUrl" class="primary">Save URL & reload presets</button>
      <label>Optional GitHub fine-grained PAT (Contents read)</label>
      <input type="password" id="ghPat" placeholder="github_pat_\u2026">
      <button type="button" id="saveGhToken">Save PAT</button>
    </fieldset>
  </div>
  <p><a href="#" id="openOptions">Setup: team presets URL & GitHub PAT</a></p>
  <fieldset><legend>Team</legend>
    <label for="preset">Preset</label><select id="preset"></select>
    <span id="presetArea" class="hint"></span>
    <div class="row">
      <div><label for="project">LG project</label><select id="project"></select></div>
      <div><label for="board">Board</label><select id="board"></select></div>
    </div>
    <label for="sprint">Sprint</label><select id="sprint"></select>
    <button type="button" id="reloadSprints">\u21BB Reload Jira</button>
    <div class="hint" id="sprintInfo"></div>
  </fieldset>
  <fieldset><legend>Report</legend>
    <label for="titlePrefix">Title prefix</label><input type="text" id="titlePrefix" placeholder="[AI Testing]">
    <div id="titlePreview" class="hint"></div>
    <label><input type="checkbox" id="fillTranslation" checked> Translation from GitHub</label>
    <label><input type="checkbox" id="fillFe" checked> FE from GitHub</label>
    <label><input type="checkbox" id="overwrite"> Overwrite filled Deployment cells</label>
    <label><input type="checkbox" id="overwriteTranslation"> Overwrite Translation</label>
    <label><input type="checkbox" id="overwriteFe"> Overwrite FE</label>
    <label for="spaceKey">Space key</label><input id="spaceKey">
    <label for="folderId">Draft folder id</label><input id="folderId">
    <label for="reporters">Bug reporters (Name | accountId)</label><textarea id="reporters" rows="3"></textarea>
    <label><input type="checkbox" id="reviewPanel"> Needs review panel</label>
    <label><input type="checkbox" id="unmapped" checked> Unmapped epic groups</label>
    <label for="asOf">Unfinished as of</label><input type="datetime-local" id="asOf">
    <div class="row"><div><label for="bugFrom">Bugs from</label><input type="date" id="bugFrom"></div>
    <div><label for="bugTo">to</label><input type="date" id="bugTo"></div></div>
    <div class="hint">QA window: <span id="qaWin">\u2013</span></div>
    <label><input type="radio" name="existing" value="draft" checked> Update via draft</label>
    <label><input type="radio" name="existing" value="direct"> Update published directly</label>
    <label for="pageUrl">Existing page URL (optional)</label><input id="pageUrl">
    <details id="checkBox"><summary>Checks</summary><ul id="checkList"></ul></details>
    <button type="button" id="preview" class="primary">Preview</button>
    <button type="button" id="generate" class="primary">Generate draft</button>
  </fieldset>
  <fieldset><legend>Fill Devs Part</legend>
    <select id="fillTarget"><option value="tab">This page</option><option value="url">By URL / id</option></select>
    <input type="text" id="fillUrl" placeholder="page id or URL" style="display:none">
    <button type="button" id="fillDevs">Fill Devs Part</button>
    <div id="fillPreview"></div>
  </fieldset>
  <div id="result"></div>
  <motion>log</motion>
  <div id="log"></div>
</main>`;
  }
  async function mount() {
    if (document.getElementById("sprint-report-ux-host")) return;
    const host = document.createElement("div");
    host.id = "sprint-report-ux-host";
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    shadow.appendChild(style);
    const fab = document.createElement("button");
    fab.id = "fab";
    fab.textContent = "Sprint report";
    shadow.appendChild(fab);
    const panel2 = document.createElement("div");
    panel2.id = "panel";
    panel2.innerHTML = mountPanelHtml().replace("<motion>placeholder</motion>", "").replace("<motion>log</motion>", "");
    shadow.appendChild(panel2);
    fab.onclick = () => panel2.classList.toggle("open");
    shadow.getElementById("close").onclick = () => panel2.classList.remove("open");
    await initApp(shadow);
  }

  // userscript/entry.js
  GM_registerMenuCommand("Sprint Test Report \u2014 open panel", () => {
    const host = document.getElementById("sprint-report-ux-host");
    if (host?.shadowRoot) {
      host.shadowRoot.getElementById("panel")?.classList.add("open");
      return;
    }
    mount();
  });
  mount().catch((e) => console.error("[Sprint Test Report]", e));
})();

