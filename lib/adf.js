// Tiny ADF (Atlassian Document Format) builder — port of sprint_report/adf.py.
// Every function returns plain JSON nodes; Confluence v2 accepts them as atlas_doc_format.

const uuid = () => (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)));

export function text(value, ...marks) {
  const n = { type: 'text', text: value };
  if (marks.length) n.marks = marks;
  return n;
}
export const strong = () => ({ type: 'strong' });
export const em = () => ({ type: 'em' });
export const linkMark = (href) => ({ type: 'link', attrs: { href } });
export const bg = (color) => ({ type: 'backgroundColor', attrs: { color } });
export const textColor = (color) => ({ type: 'textColor', attrs: { color } });
export const link = (label, href, ...marks) => text(label, linkMark(href), ...marks);
export const br = () => ({ type: 'hardBreak' });

/** Date chip: UTC-midnight epoch ms as a string (same as Python). d = "YYYY-MM-DD". */
export function dateChip(d) {
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  return { type: 'date', attrs: { timestamp: String(Date.UTC(y, m - 1, day)) } };
}
export const card = (url) => ({ type: 'inlineCard', attrs: { url } });
export const status = (label, color = 'neutral') => ({ type: 'status', attrs: { text: label, color, localId: uuid() } });

export function anchor(name) {
  return {
    type: 'inlineExtension',
    attrs: {
      extensionType: 'com.atlassian.confluence.macro.core',
      extensionKey: 'anchor',
      parameters: {
        macroParams: { '': { value: name } },
        macroMetadata: { schemaVersion: { value: '1' }, title: 'Anchor' },
      },
    },
  };
}

function inl(items) {
  const out = [];
  for (const it of items) {
    if (it === null || it === undefined) continue;
    out.push(typeof it === 'string' ? text(it) : it);
  }
  return out.filter((n) => !(n.type === 'text' && n.text === ''));
}

export function p(...items) {
  const n = { type: 'paragraph', content: inl(items) };
  if (!n.content.length) delete n.content;
  return n;
}
export const heading = (level, ...items) => ({ type: 'heading', attrs: { level }, content: inl(items) });
export function bullets(...items) {
  return {
    type: 'bulletList',
    content: items.map((it) => ({ type: 'listItem', content: [p(...(Array.isArray(it) ? it : [it]))] })),
  };
}
export const panel = (kind, ...blocks) => ({ type: 'panel', attrs: { panelType: kind }, content: blocks });
export function tasks(...labels) {
  return {
    type: 'taskList',
    attrs: { localId: uuid() },
    content: labels.map((lb) => ({ type: 'taskItem', attrs: { localId: uuid(), state: 'TODO' }, content: [text(lb)] })),
  };
}

/** cell(blocks, {header, colspan, rowspan, background, colwidth}) */
export function cell(blocks, opts = {}) {
  const { header = false, colspan = 1, rowspan = 1, background = null, colwidth = null } = opts;
  const list = Array.isArray(blocks) ? blocks : [blocks];
  const attrs = {};
  if (colspan !== 1) attrs.colspan = colspan;
  if (rowspan !== 1) attrs.rowspan = rowspan;
  if (background) attrs.background = background;
  if (colwidth && colwidth.length) attrs.colwidth = colwidth;
  const n = { type: header ? 'tableHeader' : 'tableCell', content: list.length ? list : [p()] };
  if (Object.keys(attrs).length) n.attrs = attrs;
  return n;
}
export const row = (...cells) => ({ type: 'tableRow', content: cells });
export function table(rows, { numberColumn = false, width = 760 } = {}) {
  return { type: 'table', attrs: { isNumberColumnEnabled: numberColumn, layout: 'default', width }, content: rows };
}
export const doc = (...blocks) => ({ type: 'doc', version: 1, content: blocks });

/** Plain text of an ADF subtree (hardBreak -> "\n", date -> ISO date, card -> url). */
export function plainText(n) {
  if (!n) return '';
  if (Array.isArray(n)) return n.map(plainText).join('');
  switch (n.type) {
    case 'text': return n.text || '';
    case 'hardBreak': return '\n';
    case 'date': return new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10);
    case 'inlineCard': case 'blockCard': return (n.attrs && n.attrs.url) || '';
    case 'mention': return (n.attrs && n.attrs.text) || '@';
    case 'status': return (n.attrs && n.attrs.text) || '';
    case 'emoji': return (n.attrs && (n.attrs.text || n.attrs.shortName)) || '';
    case 'paragraph': case 'heading': return plainText(n.content || []) + '\n';
    default: return plainText(n.content || []);
  }
}
