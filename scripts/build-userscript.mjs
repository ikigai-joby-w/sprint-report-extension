#!/usr/bin/env node
import * as esbuild from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, '..', 'package.json'), 'utf8'));
const outFile = join(root, '..', 'userscript', 'sprint-report.user.js');
const checkOnly = process.argv.includes('--check');

const header = `// ==UserScript==
// @name         Sprint Test Report (Confluence)
// @namespace    https://github.com/ikigai-joby-w/sprint-report-extension
// @version      ${pkg.version}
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
`;

const result = await esbuild.build({
  entryPoints: [join(root, '..', 'userscript', 'entry.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome116'],
  write: false,
  legalComments: 'none',
});

const body = result.outputFiles[0].text;
const built = `${header}\n${body}\n`;

if (checkOnly) {
  let existing = '';
  try { existing = readFileSync(outFile, 'utf8'); } catch { /* missing */ }
  if (existing !== built) {
    console.error('userscript/sprint-report.user.js is out of date — run: npm run build:userscript');
    process.exit(1);
  }
  console.log('userscript build is up to date');
} else {
  writeFileSync(outFile, built);
  console.log('Wrote', outFile);
}