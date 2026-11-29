# tdy

A minimal macOS menu bar todo app built with Electron.

## Development

```bash
npm run dev          # build CSS + launch app in dev mode (window visible on start)
npm run dev:seed     # same but uses isolated test data directory
```

## Install to /Applications

```bash
npm run install-app  # build CSS, package with electron-builder, replace /Applications/tdy.app
```

After installing, relaunch the app from /Applications or Spotlight.

> Note: `install-app` kills any running instance and does a clean replace — no nesting issues.

## Release

Only release when asked. From any computer (no Apple certificate needed locally):

```bash
git switch main && git pull      # main clean, CI green
npm version patch && git push --follow-tags
```

The `v*` tag triggers `.github/workflows/release.yml` (~5 min): tests, signs, notarizes, verifies the notarization, then publishes a GitHub Release with `tdy-arm64.dmg`, `tdy-<version>-arm64-mac.zip`, the blockmaps and `latest-mac.yml`. The landing page download button (`releases/latest/download/tdy-arm64.dmg`) and in-app updates both read that release, so it must not be a draft or prerelease.

**Dry run** (published as a prerelease, ignored by the landing page and updates): on a throwaway branch run `npm version 1.0.X-test.1`, push the branch and the tag, then clean up with `gh release delete vX --cleanup-tag --yes` and delete the branch.

**Repository secrets** (GitHub → AlexisPipieri/tdy → Settings → Secrets and variables → Actions):

| Secret | What it is |
|---|---|
| `CSC_LINK` | Developer ID Application cert exported as `.p12` (Keychain Access → My Certificates → Export), then `base64 -i cert.p12 \| pbcopy` |
| `CSC_KEY_PASSWORD` | the password chosen at export |
| `APPLE_API_KEY_P8` | contents of the `AuthKey_XXXX.p8` (App Store Connect → Users and Access → Integrations → Team Keys; downloadable once) |
| `APPLE_API_KEY_ID` | that key's Key ID |
| `APPLE_API_ISSUER` | the Issuer ID shown on the same page |

**The certificate expires on 2027-02-01.** After that, releases fail at signing (already published, notarized versions keep working). Renew: create a new "Developer ID Application" certificate on developer.apple.com, export it as `.p12`, replace `CSC_LINK` and `CSC_KEY_PASSWORD`, run a dry run. Keep a copy of the `.p12` in 1Password and delete it from disk.

**Auto-update**: electron-updater on macOS needs the `.zip` next to the dmg (a dmg-only release fails with "ZIP file not provided"). The app checks at launch, when the window opens and on wake, at most once a day (`src/update-policy.js`); when a download finishes it shows a "Restart" banner and a tray menu item.

**Gotchas**
- The repo is `AlexisPipieri/tdy` (renamed from `Todo`). Installed apps still query the old name through GitHub's redirect: never create a new repo called `Todo`.
- electron-builder skips notarization silently when credentials are missing (that is why the workflow checks the secrets and verifies the result). It also publishes drafts by default (`releaseType: release` is set).
- The workflow imports the certificate into its own keychain: electron-builder 26.7.0's own keychain handling fails on macOS 26 runners.
- If `gh` answers 401, an invalid `GH_TOKEN` env var is overriding the login: use `env -u GH_TOKEN gh ...`.
- Minimum macOS is 12 (Electron 40); Electron 44+ requires macOS 13, so update the landing page note if Electron is upgraded.
- Local fallback on the Mac that holds the certificate: `APPLE_KEYCHAIN_PROFILE=tdy npm run dist` (notarytool profile `tdy` in the keychain), then upload with `gh release create`.

## Features

- **Tasks**: add via input bar, click text to edit inline, check to complete, × to delete
- **Add position**: Settings → General → Tasks chooses whether new tasks go to the top or the bottom of their list (`newTaskPosition` in `prefs.json`, default bottom). Only affects insertion; existing order is untouched
- **Deadlines**: set via `@` inline syntax (e.g. `@tomorrow`, `@monday`, `@may 5`) or calendar icon on hover; shown as a pill on the task
- **Projects**: assign color-coded tags via `#` inline syntax or tag icon on hover; create new projects inline
- **Buckets**: tasks live in Today or Anytime; move between them via tray icons on hover
- **Completed section**: tasks completed today shown below active tasks as "N done today" toggle
- **Views**: Today (focus view) and All (shows Today + Anytime sections with project filter chips)
- **Tray icon**: left-click to show/hide window; right-click for menu with data file path, Show in Finder, Restart, Quit
- **Onboarding**: on first launch (no `tasks.json` yet) the window opens under the tray icon with a welcome card pointing at it; dismissal is stored in `prefs.json`. Force it with `TDY_ONBOARDING=1 npm run dev:seed`
- **Auto-rollover**: uncompleted tasks carry over daily; midnight check reloads tasks automatically

## MCP server

`mcp/index.js` (stdio) lets Claude and other MCP clients read and edit tasks. The tools and prompts live in `src/mcp-tools.js` (tested in `tests/mcp-tools.test.js`); `mcp/index.js` is only the MCP plumbing.

- Tools: `list_tasks` (open tasks + today's date, filters by bucket/label/overdue/due_before), `list_completed` (date range, default last 7 days), `list_labels`, `add_tasks` (batch; follows the add-position setting), `complete_task`, `update_task` (incl. position and reopen), `delete_task`
- Prompts: `plan_my_day`, `weekly_review`
- The UI calls projects "labels", so the MCP surface does too (`label` fields map to `projectId`)
- `npm run build:mcp` (`mcp/build.mjs`, part of `npm run build`) writes to `mcp/dist/`, shipped in the app as `Contents/Resources/mcp/`:
  - `server.cjs`: the server bundled with esbuild into one file. It runs on the app's own binary with `ELECTRON_RUN_AS_NODE=1`, so users don't need Node
  - `tdy.mcpb`: the Claude Desktop extension. Claude keeps its own copy, so its launcher (`mcp/launcher.cjs`) runs the installed app's `server.cjs` when it finds it and falls back to the copy inside the extension
- Settings → Claude: "Connect" opens `tdy.mcpb` (Claude Desktop asks the user to confirm); "Copy command" copies the `claude mcp add` command (`src/mcp-connect.js`). tdy never writes Claude's config files: users report Claude Desktop erasing hand-added servers from `claude_desktop_config.json`
- Test any build end to end (uses a temporary data folder): `node mcp/smoke-test.mjs node mcp/index.js`. CI runs it on the source, the bundle and the extension; the release workflow on the signed app
- Local dev setup: `claude mcp add tdy node /path/to/Todo/mcp/index.js` (dependencies come from the root `npm install`). `TDY_DATA_DIR` points the server at another data folder (e.g. `~/Library/Application Support/tdy-test`)
- Task titles and label names can come from outside text through Claude, and the windows have Node access: always use `escapeHtml` (safe in attributes too) or `textContent`. The CSP in both HTML files blocks inline scripts as a second line of defence
- Never save a whole copy of the data from a window that may be stale. Label edits from Settings go through `save-label` / `delete-label`, which apply to freshly read data. The main window still saves its full list: it reloads 200 ms after an outside write, and a save inside that window would overwrite that write

## Data

Tasks are stored in `~/Library/Application Support/tdy/tasks.json` (or `tdy-test/` when using `dev:seed`).
