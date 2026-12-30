// Shared HTML for the Fill Devs Part diff preview (extension side panel and userscript).

export function fillPreviewControlsHtml(plan) {
  const rows = plan.changes.map((c) => {
    const chk = c.selected ? ' checked' : '';
    const link = c.url ? ` <a href="${escapeAttr(c.url)}" target="_blank" rel="noopener">↗</a>` : '';
    return `<tr data-change-id="${escapeAttr(c.id)}"><td><label class="inline"><input type="checkbox" class="fill-chk" data-id="${escapeAttr(c.id)}"${chk}> ${escapeHtml(c.row)}</label></td>`
      + `<td>${escapeHtml(c.before || '(empty)')}</td><td><b>${escapeHtml(c.after)}</b>${link}</td><td>${escapeHtml(c.source || '')}</td></tr>`;
  }).join('');
  const unchangedList = (plan.unchanged || plan.kept || []);
  const unchanged = unchangedList.length
    ? `<div class="hint"><b>Unchanged</b> (matches GitHub): ${unchangedList.map(escapeHtml).join('; ')}</div>` : '';
  const list = (t, arr) => (arr.length ? `<div class="hint"><b>${t}:</b> ${arr.map(escapeHtml).join('; ')}</div>` : '');
  const selBtns = plan.changes.length
    ? '<div class="btns fill-sel-btns"><button type="button" id="fillSelectAll">Select all</button><button type="button" id="fillSelectNone">Select none</button></div>'
    : '';
  return `${selBtns}<table class="games fill-diff"><thead><tr><th>Apply</th><th>Row</th><th>Now</th><th>Proposed</th><th>Source</th></tr></thead><tbody>`
    + (rows || '<tr><td colspan="5">No differences from GitHub.</td></tr>') + '</tbody></table>'
    + unchanged + list('Left alone (no mapping)', plan.unmapped) + list('Skipped', plan.skipped);
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeAttr(s) { return escapeHtml(s); }

export function selectedChangeIds(root) {
  return [...(root || document).querySelectorAll('.fill-chk:checked')].map((el) => el.dataset.id);
}

export function wireFillPreviewControls(root) {
  const r = root || document;
  r.querySelector('#fillSelectAll')?.addEventListener('click', () => {
    for (const el of r.querySelectorAll('.fill-chk')) el.checked = true;
  });
  r.querySelector('#fillSelectNone')?.addEventListener('click', () => {
    for (const el of r.querySelectorAll('.fill-chk')) el.checked = false;
  });
}