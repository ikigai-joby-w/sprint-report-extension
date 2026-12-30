import { initApp } from './app.js';

const PANEL_CSS = `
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

export function mountPanelHtml() {
  return `
<header><span>Sprint Test Report</span><button type="button" id="close" title="Close">×</button></header>
<main>
  <div id="settingsBox" hidden>
    <fieldset><legend>Setup (optional)</legend>
      <p class="hint">Presets load from the default Confluence page automatically. Paste a different URL here only to override it (<code>/wiki/x/…</code> short links work).</p>
      <label>Team presets page URL (optional override)</label>
      <input type="text" id="teamPresetsUrl" placeholder="/wiki/x/awBEb or full https://…atlassian.net/wiki/… URL">
      <button type="button" id="saveTeamUrl" class="primary">Save URL & reload presets</button>
      <label>Optional GitHub fine-grained PAT (Contents read)</label>
      <input type="password" id="ghPat" placeholder="github_pat_…">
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
    <button type="button" id="reloadSprints">↻ Reload Jira</button>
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
    <div class="hint">QA window: <span id="qaWin">–</span></div>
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

export async function mount() {
  if (document.getElementById('sprint-report-ux-host')) return;
  const host = document.createElement('div');
  host.id = 'sprint-report-ux-host';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = PANEL_CSS;
  shadow.appendChild(style);
  const fab = document.createElement('button');
  fab.id = 'fab';
  fab.textContent = 'Sprint report';
  shadow.appendChild(fab);
  const panel = document.createElement('div');
  panel.id = 'panel';
  panel.innerHTML = mountPanelHtml()
    .replace('<motion>placeholder</motion>', '')
    .replace('<motion>log</motion>', '');
  shadow.appendChild(panel);
  fab.onclick = () => panel.classList.toggle('open');
  shadow.getElementById('close').onclick = () => panel.classList.remove('open');
  await initApp(shadow);
}