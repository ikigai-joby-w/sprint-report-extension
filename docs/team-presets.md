# Team presets (Confluence JSON)

Both the Chrome extension and the Tampermonkey userscript load **team-wide presets** from a Confluence page you maintain. Personal presets (save / import / export) are stored locally and merged on top.

On first install, team presets are loaded from the built-in relative short link **`/wiki/x/awBEb`**. The host is taken from the Confluence site you have open (`*.atlassian.net` tab in the extension; current page in the userscript). To use a different page, save another wiki path (e.g. `/wiki/x/other`) or a full `https://…atlassian.net/wiki/…` URL in **Team presets page URL**; that value overrides the default until you clear it.

If the tool cannot determine which Atlassian site to use (extension options with no open tab), it asks you to open a Confluence page or paste a full URL.

Short links (`/wiki/x/<code>`) are supported: the tool follows the redirect to read the page id, same as for normal `/wiki/spaces/…/pages/<id>/…` URLs.

## Page format

1. Create a Confluence page in a space your team can read (for example an internal runbook space).
2. Add a **code block** whose body is a single JSON object:

```json
{
  "format": "sprint-report-team-presets",
  "version": 1,
  "presets": [ /* ... */ ]
}
```

3. Optional: copy another page URL into **Team presets page URL** to override the built-in default.
4. On load, the tool resolves the page id (from `/pages/<id>` or a `/wiki/x/` short link), fetches `/wiki/api/v2/pages/{id}?body-format=storage` with your logged-in session, and parses the first valid JSON object it finds in a `<code>` or `<pre>` block (or CDATA).

## Preset schema

Each entry in `presets` matches a **personal preset** export: top-level fields plus a `config` object.

| Field | Required | Description |
|--------|----------|-------------|
| `id` | yes | Stable slug (e.g. `team-alpha`). Used for local overrides. |
| `name` | yes | Label in the preset dropdown. |
| `project_keys` | yes | Jira LG project keys (first key drives the board picker). |
| `params` | no | UI defaults: `title_prefix`, `overwrite_deployment`, `fill_translation`, `fill_fe`, etc. |
| `check` | no | Strings shown as reminders in the side panel. |
| `config` | yes | Team layout and integrations (see below). |

### `config` highlights

- **`team`**: `name`, `key`, `title_template` (`{n}` or `{n2}` sprint number).
- **`confluence`**: `space_key`, `parent_folder_id`, `qat_page_id`, `qat_page_url`, `roadmap_url`, `devs_part_anchor`.  
  `base_url` is filled automatically from the wiki origin when presets are loaded.
- **`jira`**: `projects[]`, `sprint_name_template`, `boards[]` (`id`, `name`, `url`), `finished_statuses[]`, `sprint_field`.
- **`schedule`**: QA window offsets (`qa_start_offset_days`, `qa_end_offset_days`, optional `qa_end_weekday`).
- **`bugs`**: `reporters[]` (`name`, `account_id`), `exclude_reporters[]`.
- **`games[]`**: `header`, `color`, `epic_prefixes[]`.
- **`group_display_order`**, **`other_group`**, **`unmapped_epic_groups`**, **`layout`**, **`qa_devices`**, **`review_panel`**.
- **`deployment`**: table shape — `headers`, `labels`, `be_rows`, `fe_rows[]` (`label`, `repo`), `translation` (`repo`, `env`, `rows[]`, `folders` map row→CIT folder), `github` (`owner`, `tolgee_repo`, `branch`, `env`), `special_process`, etc.

Repo names and board IDs live **only** in this JSON, not in the public extension source.

## Example (fictional values)

```json
{
  "format": "sprint-report-team-presets",
  "version": 1,
  "presets": [
    {
      "id": "example-falcon",
      "name": "Falcon (XX99)",
      "project_keys": ["XX99"],
      "params": { "title_prefix": "[QA]" },
      "config": {
        "time_zone": "UTC",
        "team": {
          "key": "lotus",
          "name": "Team Lotus",
          "title_template": "Team Lotus Sprint {n} Test Report"
        },
        "confluence": {
          "space_key": "ENG",
          "parent_folder_id": "10001",
          "qat_page_id": "10002",
          "qat_page_url": "https://acme.example.atlassian.net/wiki/spaces/ENG/pages/10002/QAT",
          "roadmap_url": "https://roadmap.example.com/lotus"
        },
        "jira": {
          "projects": ["LG99"],
          "sprint_name_template": "Lotus Sprint {n}",
          "boards": [
            {
              "id": 42,
              "name": "Lotus board",
              "url": "https://acme.example.atlassian.net/jira/software/c/projects/LG99/boards/42"
            }
          ],
          "finished_statuses": ["Done", "PASSED"]
        },
        "schedule": { "qa_start_offset_days": 1, "qa_end_offset_days": 7, "qa_end_weekday": "" },
        "bugs": {
          "issue_type": "Bug",
          "reporters": [{ "name": "QA One", "account_id": "100000:00000000-0000-4000-8000-000000000001" }]
        },
        "games": [{ "header": "Game A", "color": "#b3d4ff", "epic_prefixes": ["[Game A]"] }],
        "other_group": { "header": "Other", "color": "#f4f5f7" },
        "group_display_order": ["Game A", "Other"],
        "layout": { "sprint_cell": "{name}", "roadmap_title": "Roadmap", "ref_label": "Ref: ", "qa_devices": true },
        "deployment": {
          "headers": ["Repository", "Dev Sprint Hash", "QA Sprint Hash", "Note"],
          "labels": { "be": "BE", "fe": "FE", "translation": "Translation" },
          "be_rows": ["api-service"],
          "fe_rows": [{ "label": "web-client", "repo": "ExampleOrg/web-client" }],
          "translation": {
            "repo": "ExampleOrg/i18n-repo",
            "env": "QAT",
            "rows": ["web-client", "shared"],
            "folders": { "web-client": "web-client", "shared": "shared" }
          },
          "github": { "owner": "ExampleOrg", "tolgee_repo": "i18n-repo", "branch": "main", "env": "CIT" }
        }
      }
    }
  ]
}
```

## Validation

Imported team presets are validated with the same rules as personal presets (`validatePreset` in `lib/presets.js`). Fix any reported missing fields before publishing the page.