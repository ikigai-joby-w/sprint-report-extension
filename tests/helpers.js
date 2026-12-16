import { readFileSync } from 'node:fs';
export const fx = (name) => new URL(`./fixtures/${name}`, import.meta.url);
export const readJSON = (name) => JSON.parse(readFileSync(fx(name), 'utf8'));
export const readText = (name) => readFileSync(fx(name), 'utf8');
/** Replace random localIds so two renders can be compared. */
export function normalize(node) {
  return JSON.parse(JSON.stringify(node), (k, v) => (k === 'localId' ? 'X' : v));
}
export function firstDiff(a, b, path = '$') {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${path}: ${JSON.stringify(a)?.slice(0, 300)} != ${JSON.stringify(b)?.slice(0, 300)}`;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) { const d = firstDiff(a[k], b[k], `${path}.${k}`); if (d) return d; }
  return `${path}: differs`;
}
