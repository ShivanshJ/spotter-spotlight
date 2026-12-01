# Roadmap

**Positioning:** add an AI agent to your SaaS in 5 minutes. Spotter reads your code to build an open application graph (`spotter.config.json`). An in-app agent uses it to take users to the right page and the right control.

**Business split:**

- **Open source core:** the `analyze` CLI, the graph format, the widget, navigation, page actions, the Node and Python endpoints, and bring-your-own model.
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

- Endpoints (Node, Python/FastAPI), widget, flow runner (multi-step, guided and auto modes, survives page loads), analytics hook, shared conformance fixtures, CI.
- `analyze`:
  - deterministic multi-file route extraction for React Router (data, declarative, framework mode), Vue Router and Next.js (`app/`, `pages/`, `src/`)
  - controls from each page and the components it imports, by test id, `aria-label` or visible text
  - small-model descriptions, `navigable` classification and generated page actions using the developer's own key (read from `.env`)
  - dry run and `--json` for agents
- Translated labels: `t('key')`, `<FormattedMessage>`, `<Trans>` and `$t` resolve through the app's locale files.
- Graph format v1.3:
  - from v1.2: `navigable`, `note`, role selectors (`role=button[name="..."]`)
  - new: the per-request view (params filled from the current page, host route filter), the event log, and the question file
- Routes with ids: `/projects/:projectId/settings` is offered when the user is on that project.
- `routeFilter` on the Node and Python endpoints: the host decides which routes each user is offered.
- `spotter-sdk eval`: scores page, action and decline accuracy on the partner's own questions. It writes a review file with Spotter's answers prefilled for unlabeled questions, and `--min` gates CI.
- Event log (`createNdjsonLogger`, `ndjson_logger`, `dev --log`) and `spotter-sdk report`: a static HTML summary of unhandled questions, destinations, errors and unreached pages.
- `spotter-sdk dev`: reverse proxy in front of the dev server that injects the widget, passes HMR through, and serves the endpoint with the developer's key.
- Claude Code plugin (`spotter-analyze` skill): the same pipeline with the coding agent doing the judgment calls, no key needed.

## Next: dogfood on a real app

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
- A JSON Schema for `spotter.config.json`, once the format stops moving.
- Executed actions: top-level API actions run by the endpoint with the user's session, and `confirm` on destructive page actions.
- More analyzers (SvelteKit, Angular, Nuxt) and backends (Django, Flask, Go).
- Spotter Cloud.
