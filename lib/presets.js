// Preset schema helpers. Team-wide presets are loaded from a Confluence page (see team-presets.js).

const clone = (x) => JSON.parse(JSON.stringify(x));

export const DEFAULT_COMMON = {
  time_zone: 'UTC',
  confluence: { devs_part_anchor: 'devs-part' },
  jira: { sprint_field: 'customfield_10020', finished_statuses: ['PASSED', 'Done', 'Cancelled', 'MERGED'] },
  schedule: { qa_start_offset_days: 1, qa_end_offset_days: 7, qa_end_weekday: '' },
  bugs: { issue_type: 'Bug', reporters: [], exclude_reporters: ['Automation for Jira'] },
  unmapped_epic_groups: { enabled: true, colors: ['#b3f5ff', '#e3fcef', '#eae6ff', '#fffae6'] },
  other_group: { header: 'Other', color: '#f4f5f7' },
  review_panel: false,
  qa_devices: { header_template: 'Device tested for one hour / {game}', default_game: '(game TBD)',
    devices: ['Mobile iOS', 'Mobile Android', 'Tablet iOS', 'Tablet Android', 'Desktop'] },
};

function mergeTeam(over, baseUrl) {
  const c = clone(DEFAULT_COMMON);
  for (const [k, v] of Object.entries(over || {})) {
    c[k] = v && typeof v === 'object' && !Array.isArray(v) && c[k] && typeof c[k] === 'object' ? { ...c[k], ...v } : v;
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

/** Normalize a preset from team JSON (fills base_url from the wiki origin). */
export function normalizeTeamPreset(p, origin) {
  const cfg = mergeTeam(p.config, origin);
  return { ...clone(p), builtin: false, team: true, config: cfg };
}

/** Starting config for an LG project with no preset. */
export function genericPreset(projectKey, projectName, boardInfo, baseUrl = '') {
  const short = (projectName || projectKey).replace(/^(team|slot team)\s+/i, '');
  const board = (id, name) => ({ id, name, url: baseUrl ? `${baseUrl}/jira/software/c/projects/${projectKey}/boards/${id}` : '' });
  return {
    id: `custom-${projectKey.toLowerCase()}-${Date.now().toString(36)}`, name: `${short} (${projectKey})`, builtin: false,
    project_keys: [projectKey], params: { title_prefix: '[AI Testing]' },
    check: ['New team: set the folder id, sprint name pattern, games and Deployment rows'],
    config: mergeTeam({
      team: { key: short.toLowerCase().replace(/\W+/g, '-'), name: `Slot team ${short}`, title_template: `Team ${short} Sprint {n} Test Report` },
      confluence: { parent_folder_id: '', space_key: '' },
      jira: { projects: [projectKey], sprint_name_template: `${short} Sprint {n}`,
        boards: boardInfo ? [board(boardInfo.id, boardInfo.name)] : [] },
      games: [],
      layout: { sprint_cell: '{name}', roadmap_title: 'Roadmap', ref_label: 'Ref: ', qa_devices: true },
      deployment: { fill_frontend: false, be_show_versions: true, be_rowspan: 'all',
        headers: ['Repository', 'Dev Sprint Hash', 'QA Sprint Hash', 'Note'],
        labels: { be: 'BE', fe: 'FE', translation: 'Translation' },
        be_rows: ['api-service', 'worker-service'],
        fe_rows: [{ label: 'game-web', repo: '' }],
        translation: { repo: '', env: 'QAT', rows: ['shared-strings'] },
        special_process: false },
    }, baseUrl),
  };
}

/** Validate a preset (import / save). Returns a list of problems. */
export function validatePreset(p) {
  const errs = [];
  const c = p && p.config;
  if (!p || typeof p !== 'object') return ['not an object'];
  if (!p.id || !p.name) errs.push('id and name are required');
  if (!c) return [...errs, 'config missing'];
  const need = [['team.name', c.team && c.team.name], ['team.title_template', c.team && c.team.title_template],
    ['confluence.space_key', c.confluence && c.confluence.space_key], ['confluence.qat_page_id', c.confluence && c.confluence.qat_page_id],
    ['jira.projects', c.jira && c.jira.projects && c.jira.projects.length], ['jira.boards[0].id', c.jira && c.jira.boards && c.jira.boards[0] && c.jira.boards[0].id],
    ['jira.sprint_name_template', c.jira && c.jira.sprint_name_template], ['schedule', c.schedule],
    ['deployment.be_rows', c.deployment && c.deployment.be_rows && c.deployment.be_rows.length], ['other_group', c.other_group]];
  for (const [k, v] of need) if (!v) errs.push(`${k} is required`);
  if (c.team && c.team.title_template && !/\{n2?\}/.test(c.team.title_template)) errs.push('team.title_template needs {n} or {n2}');
  if (c.jira && c.jira.sprint_name_template && !c.jira.sprint_name_template.includes('{n}')) errs.push('jira.sprint_name_template needs {n}');
  return errs;
}