---
name: spotter-analyze
description: Generate or refresh spotter.config.json (the Spotter SDK's application graph: an app's pages, what each is for, and the controls on them) for the current frontend repo. Use when the user asks to set up Spotter, run spotter analyze, map their routes or pages for Spotter, or update spotter.config.json after routes changed. Works with no LLM API key.
---

# Spotter: map this app's pages

`spotter.config.json` is the app's graph. Each page has a plain-language description, optional `keywords`, whether it is `hidden`, and its `elements`: the controls on it, each with a `label` and, for key ones, a `description`. Controls shared by most pages (sidebar, header) live once in the `app_shell` surface. The Spotter agent matches what users type ("where do I change my plan?") against it. Format: `docs/graph-format.md` in the spotter-sdk repo.

Split the work like this:

- **The `spotter-sdk analyze` CLI is deterministic.** It parses route definitions and the controls in each page, and does not run the app. Route paths and selectors always come from the CLI.
- **You do the judgment calls** that the CLI would otherwise hand to a small model: check the CLI read the right files, decide which routes are real pages, and write titles, descriptions, keywords and control descriptions. You never call an LLM API, so the user needs no API key, and their code stays with the coding agent they already use.

Work from the frontend package root: the directory with the `package.json` that depends on `react-router`, `next` or `vue-router`. In a monorepo, `cd` into that package.

## 1. Find the CLI

Use `npx spotter-sdk` if the project has `spotter-sdk` installed. Otherwise use `npx -y spotter-sdk@latest`. While developing the SDK itself, `node /path/to/spotter-sdk/dist/cli/cli.js` also works. The examples below write `spotter-sdk` for whichever form you use.

## 2. Dry run

```bash
spotter-sdk analyze --json
```

This writes nothing. For each route it prints:

- `path`, `sourceFile` (where the route is defined), and `componentFile` (the page component)
- `files`: the page component plus the local components it imports
- `controls`: buttons, tabs, menu items and links found in those files, each with a `key`, a `selector`, the `label` a user sees, and when known a `role`, a `to` (the path a link goes to) and `reveals` (it opens a dialog or panel)
- `hidden`: set when a rule says the route isn't a page (API, resource and catch-all routes), or the path looks like one (`/paywall`, `/loading`, `*-test`)
- `shell`: the controls of components most pages import, which go into the `app_shell` surface, and the pages that have them. `null` when there are none
- `locale`: the translation files the CLI read button labels from (`t('key')` calls). It is `null` if none were found

Routes with params (`/projects/:projectId/settings`) are pages. At runtime they are offered only when the user is on a page that says which record, so describe them as "this project's settings".

## 3. Check the routes against the code

Find where routes are really defined, and don't trust the dry run alone. Search the source, not `node_modules`:

| Router | What to search for |
|---|---|
| React Router (data / declarative) | `createBrowserRouter`, `createHashRouter`, `useRoutes(`, `<Route`, `RouteObject`, `children:` |
| React Router framework mode / Remix | `app/routes.ts`, `@react-router/dev/routes`, `flatRoutes(`, the `app/routes/` folder |
| Vue Router | `createRouter(`, `RouteRecordRaw`, `routes:` |
| Next.js | `app/**/page.*`, `pages/**`, also under `src/` (the CLI reads these from the filesystem) |

Routes often span several files. Look for:

- **Route arrays imported into the main router**, such as `children: adminRoutes` or `...settingsRoutes`. The CLI follows relative imports and `@/` and `~/` aliases on its own. If a dry-run path is missing its prefix, the import probably uses an alias the CLI can't resolve.
- **Nested `<Routes>` rendered by a component.** The parent has `<Route path="dashboard/*" element={<Dashboard />} />`, and `Dashboard.tsx` renders its own `<Routes>`. The CLI follows this when `element={<X />}` names a directly imported component. Otherwise, mount the file by hand (step 4).
- **Feature-folder route files** that nothing imports statically, such as files registered through a plugin system or a `glob` import.

Every page a user can reach should be in the dry run, with its full path.

## 4. Fix gaps with flags, not hand edits

Re-run the dry run with flags until it matches the code:

```bash
spotter-sdk analyze --json \
  --routes src/router.tsx \
  --routes src/features/billing/routes.tsx@/billing \
  --exclude /api
```

- `--routes <file>` reads exactly these files and skips auto-discovery, so **list every route file**, including the main one. Repeat the flag or comma-separate the files.
- `--routes <file>@/prefix` mounts that file's routes under `/prefix`.
- `--exclude <prefix>` drops routes from the config entirely. Prefer hiding (step 6) for pages that exist but aren't destinations; use `--exclude` for whole trees that don't belong, such as `/api`.

Only add a page to `spotter.config.json` by hand when the CLI can't express it, for example routes built at runtime from API data. Tell the user, because hand-added pages are dropped the next time `analyze` runs.

## 5. Write the config

Run the same flags without `--json`, and add `--no-llm`:

```bash
spotter-sdk analyze --no-llm --routes ... --exclude ...
```

This writes `spotter.config.json`: a page per route with a placeholder description and its `elements`, the `app_shell` surface, and `"hidden": true` plus a `hiddenReason` on routes hidden by rule.

## 6. Decide which routes are pages

For each page the CLI did not hide, open its `componentFile` and decide whether a user would ever ask to be taken there. Hide it with `"hidden": true` and a short `hiddenReason` when it is:

- an interstitial the app redirects to: paywall, upsell wall, loading or splash screen, maintenance page
- an auth callback, logout or impersonation endpoint
- an internal test, debug or demo page
- a route that renders no UI

Also check pages the CLI hid by guessing from the path (their `hiddenReason` ends with "guessed from the path"). Set `"hidden": false` on any that are real pages.

**If you are unsure, ask the user.** List the doubtful routes with what each renders, and let them choose. They know whether `/upgrade` is a page people visit or a wall the app shows.

## 7. Write titles, descriptions and keywords

For each page that isn't hidden, read its `files` and write:

- `title`: the page name a user would say, such as "Billing" or "Team members".
- `description`: one sentence about what the user can see or do there, in the words a user would type. Name the key things on the page, such as "Upgrade or downgrade your plan, update the card on file, and download past invoices." Don't describe implementation details, and don't just repeat the path.
- `keywords`: up to 6 words users type that the description lacks, such as `["pay", "upgrade", "subscription"]`.
- An element `description` for up to 8 key controls on the page, saying what the control lets the user do:

  ```json
  { "id": "change_plan", "label": "Change plan", "role": "button", "selector": "[data-testid=\"change-plan\"]", "description": "Upgrade or downgrade the subscription plan" }
  ```

  Skip generic controls (close, cancel, back, open menu). Describe `app_shell` controls the same way. If an important control is missing because its text is computed, or its translation key wasn't in the locale files, tell the user that a `data-testid` or `aria-label` on it would make it reachable.

Edit only `title`, `description`, `keywords`, `hidden`, `hiddenReason`, `parent` and element `description`s. Leave `path`, element `id`, `label`, `role`, `selector`, `to`, `opens` and `reveals` as the CLI wrote them: they come from the code. Re-runs keep your edits once a page has a real description, and a control description you wrote always wins.

Actions that run from anywhere ("change to dark mode") are registered in the frontend with `Spotter.action`, not written here. If the app has an obvious one, mention it to the user and point them at the README.

## 8. Make it repeatable

Add the exact command to the user's `package.json` scripts, so a re-run uses the same files and exclusions:

```json
"spotter:analyze": "spotter-sdk analyze --no-llm --routes src/router.tsx --exclude /api"
```

Ask before editing `package.json` if the user hasn't asked you to set things up end to end.

## 9. Report

Tell the user:

- how many pages and controls were written, and from which route files
- which routes you hid and why, and which ones you asked them about
- any routes you mounted or added by hand, and anything you couldn't resolve
- the next step: start their dev server and run `spotter-sdk dev --log spotter-events.ndjson` to try the widget on their app with no code changes. It needs an LLM key at runtime, because it answers questions. Then run `spotter-sdk eval` on 50 to 100 real questions to measure accuracy. See the README to add the endpoint and widget for production.
