# Sprint Test Report

Generate **Confluence draft** sprint QA test reports from Jira data, with optional GitHub auto-fill for Translation (CIT commits) and FE (latest release). Nothing is published automatically — you review the draft and press **Publish** in Confluence.

## Install userscript (recommended)

**[Install in Tampermonkey](https://raw.githubusercontent.com/ikigai-joby-w/sprint-report-extension/main/userscript/sprint-report.user.js)** (one click if Tampermonkey is installed; otherwise open the link and confirm installation).

### Tampermonkey on Chrome

1. Install [Tampermonkey](https://www.tampermonkey.net/) from the Chrome Web Store.
2. On recent Chrome versions, turn on **Allow User Scripts** (or developer mode for extensions) so Tampermonkey can run userscripts — see Tampermonkey’s install page for the current toggle.
3. Install the script from the link above (`@updateURL` / `@downloadURL` point at the same raw file on `main`).
4. Open your site’s Confluence wiki (`https://<site>.atlassian.net/wiki/...`) while signed in.

### First run

1. Click the **Sprint report** floating button (or Tampermonkey menu → *Sprint Test Report — open panel*) while signed into your `*.atlassian.net` site.
2. Team presets load from the default Confluence page automatically (see [docs/team-presets.md](docs/team-presets.md)). Optional: open **Setup: team presets URL & GitHub PAT** to override that URL or save a fine-grained GitHub PAT (Contents read).
3. Pick preset, project, board, sprint → **Preview** → **Generate draft** (opens the draft editor). Use **Fill Devs Part** on an existing report page when needed.

The userscript only uses **draft** saves for Confluence writes, same as the extension.

## Chrome extension (alternative)

1. Clone this repo and open `chrome://extensions` → **Developer mode** → **Load unpacked** → select the repo root.
2. On first open, team presets load from the built-in default URL; override it on the options page if needed.
3. Open the side panel from the toolbar icon while logged into your `*.atlassian.net` site.

Host permissions: `https://*.atlassian.net/*`, GitHub for auto-fill.

## Development

```bash
npm install
npm test          # posttest checks userscript bundle is up to date
npm run build:userscript
```

Shared logic lives under `lib/`. The built userscript is `userscript/sprint-report.user.js`.

## Team configuration

Team preset **definitions** live on Confluence (default page URL in [docs/team-presets.md](docs/team-presets.md)), not as JSON in this repo.