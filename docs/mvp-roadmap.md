# Roadmap

**Positioning:** add an AI agent to your SaaS in 5 minutes. Spotter reads your code to build an open application graph (`spotter.config.json`). An in-app chat agent uses it to take users to the right page and control, or to run an action for them.

**Business split:**

- **Open source core:** the `analyze` CLI, the graph format, the widget, navigation, browser actions, the Node and Python endpoints, and bring-your-own model.
- **Spotter Cloud (paid, later):** managed inference and action execution, analytics and improvement loops, enterprise controls. It is billed on tasks or actions, not seats.

**Phase 1** is the generated app map plus navigation. The pitch is a number: the share of the partner's own questions that reach the right page and control.

**Adoption loop:**

1. `npx spotter-sdk analyze`
2. `npx spotter-sdk dev`: try it on your own app, with no code changes
3. `npx spotter-sdk eval`: measure it on real questions
4. Add the endpoint and widget
5. `spotter-sdk report`: see what users asked
6. Later, deploy to Spotter Cloud

## Done

- Endpoints (Node, Python/FastAPI), widget, flow runner (multi-step, auto and guided modes, survives page loads, follows hash routing), analytics hook, shared conformance fixtures, CI.
- The application graph format (version 1): pages, elements, surfaces and actions, with a per-request view per user and URL. Spec: [graph-format.md](graph-format.md).
- The chat agent: go, do, choose and say, with conversation history, offers resolved in the browser, and confirm for risky actions.
- `Spotter.action`: browser actions the agent can run from any page, with checked args.
- App shell surfaces: shared sidebar and header controls scanned once, and menus reached through `opens`.
- Link edges: `to` on links and router calls, and `reveals` on dialog and menu triggers, so steps open the tab or dialog that holds the goal.
- `analyze`:
  - deterministic multi-file route extraction for React Router (data, declarative, framework mode), Vue Router and Next.js (`app/`, `pages/`, `src/`)
  - controls from each page and the components it imports, by test id, `aria-label` or visible text
  - small-model titles, descriptions, keywords, `hidden` classification and control descriptions, using the developer's own key (read from `.env`)
  - re-runs keep reviewed edits and report controls the scan no longer finds
  - dry run and `--json` for agents
- Translated labels: `t('key')`, `<FormattedMessage>`, `<Trans>` and `$t` resolve through the app's locale files.
- The event log and question file formats.
- Routes with ids: `/projects/:projectId/settings` is offered when the user is on that project.
- `routeFilter` on the Node and Python endpoints: the host decides which pages each user is offered.
- `spotter-sdk eval`: scores page, action and decline accuracy, counting offered choices on the partner's own questions. It writes a review file with Spotter's answers prefilled for unlabeled questions, and `--min` gates CI.
- Event log (`createNdjsonLogger`, `ndjson_logger`, `dev --log`) and `spotter-sdk report`: a static HTML summary of unhandled questions, destinations, errors and unreached pages.
- `spotter-sdk dev`: reverse proxy in front of the dev server that injects the widget, passes HMR through, and serves the endpoint with the developer's key.
- Claude Code plugin (`spotter-analyze` skill): the same pipeline with the coding agent doing the judgment calls, no key needed.

## Next: operations from requests

Actions that run without a registered browser implementation:

- `request` on actions, from HTML forms (submitted in the background with the user's session, CSRF and hidden fields read from the form's page), API calls traced in handlers, and OpenAPI.
- Server actions in `createSpotterProxy({ actions })`.

## Also next: dogfood on a real app

The founder tests the full loop on their own app (`analyze` → `dev` → ask questions) and fixes what breaks. Watch for:

- routes the parser misses, or the wrong mount prefix
- pages hidden or shown wrongly
- controls that aren't found (computed labels, custom components) or selectors that don't resolve
- descriptions that route queries to the wrong page

## Then: prove it works on apps we didn't write

1. **Eval harness (not started).** Connect to any running website by URL and login, and analyze it in a real browser:
   - crawl the pages
   - check that every route and selector in the graph resolves
   - run a question set through the widget end to end

   `spotter-sdk eval` only scores a question file against a config, without a browser. The harness is the separate, live version. Public apps such as Cal.com are test targets for it, not the harness itself. Publish the numbers: they test the main risk to the thesis, whether analyze → graph → agent can operate an arbitrary SaaS.
2. **Records.** Fill `:id` from recent records or a search action ("open invoice 1042"), not only from the current page.
3. **Hardening.** Query length cap, LLM timeout and retries in `LLMConfig`, an `authorize` hook on the endpoint, rate-limit guidance.
4. **Publish.** Settle the npm name, publish `spotter-sdk` to npm and PyPI from CI on tag, then add a CHANGELOG and semver policy.

## Later

- `spotter setup`: a skill or command that adds the production endpoint and widget to the user's codebase.
- Flow outcomes in the event log (`requestId`, and abandoned or failed flows reported by the widget), and `spotter improve` (proposed config diffs from the log and eval misses, never silent edits).
- Open format: a published JSON Schema for `spotter.config.json`, an adapter interface (with the built-in analyzers refactored onto it), semantics packs, and an authoring guide.
- Three-way merge on re-run against a committed base graph.
- More analyzers (SvelteKit, Angular, Nuxt) and backends (Django, Flask, Go).
- Spotter Cloud.
