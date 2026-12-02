# In-place controls, clicking openers, no leaked links

Date: 2026-12-02. Branch: `fix/in-place-controls`.

## Problem

Dogfooding (monorepo/webui): the user is on `/ultrawatch` and types "add rule". Spotter navigates to `/metrics` and only highlights "Add Rule".

- The left nav is imported by 2 pages, below the app-shell threshold, so `analyze` copied its controls onto each page: `add_rule_button` (same selector `role=button[name="Add Rule"]`) sits on both `/metrics` and `/ultrawatch`.
- The prompt never says which page the user is on, so the model picks one of the copies.
- `navigateReply` follows the model's page literally, even when the same control is on screen.
- The button has no `reveals`, so it is highlighted instead of clicked. The extractor only spots `*Trigger` tags and `setXOpen(true)` handlers.

Separately, surface and page controls whose `to` leads to a page the user can't see (hidden, or rejected by `routeFilter`) still appear in the prompt.

## Product rules (Navigate or Act)

- Navigate is safe and reversible: following links, tabs, and buttons that open more UI (`reveals`, `opens`) is clicked for the user.
- Act changes data: it only happens through a registered action, with `confirm` when set. A plain button is never pressed; it is highlighted.
- So "click or highlight" is decided by the graph, never by the model. The model decides *what*; the graph decides *how*.

## Tasks

### Task 1: The user's page in the prompt, and in-place reveal (TypeScript + Python + conformance)

1. **Prompt.** `summarizeView` (TS `src/agent/summary.ts`, Py `packages/python/spotter_sdk/summary.py`) starts the map with the user's page, after the `App:` line:
   - `User is on: /ultrawatch "Ultrawatch"` when the current page is in the view (path is the concrete path, title via `titleOf`).
   - `User is on: /some/path` (path only) when the current page is hidden, filtered out, or matches no page. Omit the line when there is no URL (empty pathname).
2. **Prompt rule.** In `AGENT_PROMPT` (TS `src/agent/prompt.ts`, Py `prompt.py`, and `conformance/agent-prompt.txt`), add: `- When the control the user wants is on the page they are on (its own controls or shared controls present there), use go with that page.`
3. **In-place reveal (deterministic).** When a `go` decision has an `element`, resolve the element on the target page. If a control with the **same selector** (`selectorOf`) is found from the current page (`currentContext(view)`: its own elements, then surfaces present on it), target the current page instead and reveal that control there. The reply is then the existing on-page reply: `Here it is: <label>.`, steps only reveal the control (opener chain, then the control), `path` is the current page, `routePath` is the current page's pattern.
   - Add `findBySelector(context, selector)` to `src/graph/lookup.ts` (and `lookup.py`) using the existing `locate`.
   - Apply it in `goTo`/`resolveGo` in `src/agent/respond.ts` (and `respond.py`). The current page must be in the view's pages to be targeted; if it isn't (hidden or filtered), behave as today.
   - Dedupe in `choose` keeps working: two choices that resolve to the same in-place control collapse into one.
4. **Conformance.** Add a page pair to `conformance/graph.json` that shares a control with one selector (e.g. `/reports` and `/alerts` each with `add_rule_button`, `role=button[name="Add rule"]`, `reveals: true`), without breaking existing cases. Add cases:
   - summary: `User is on` with a title, path-only for a hidden page, omitted with no URL (`summary-cases.json`, regenerate `graph-summary.txt` if its case has a URL).
   - respond: user on `/alerts`, decision `go /reports add_rule_button` → in place on `/alerts`, one click step, `Here it is: Add rule.`
   - respond: user on `/projects`, same decision → navigates to `/reports` as today.
   - respond: `choose` with both copies → one choice.
5. **Docs.** Update the spec (`docs/superpowers/specs/2026-12-01-application-graph-design.md`: prompt summary and responses sections) and `docs/graph-format.md` (how a go is resolved).

Acceptance: `npm run check` and `cd packages/python && python -m pytest` pass; the new conformance cases run in both SDKs.

### Task 2: `analyze` marks buttons that open UI (TypeScript only)

1. The enrich LLM (`src/cli/analyze/enrich.ts`) returns per control `{"id","description","reveals"?: true}`; tell it: `reveals: true when clicking it opens a dialog, form, panel or menu instead of changing data.` Accept `reveals` only as `true` (ignore anything else); it only adds `reveals`, never removes one the extractor found. Keep descriptions and reveals independently capped by `MAX_CONTROL_DESCRIPTIONS` (or one shared cap: entries counted once).
2. Carry it to elements: `PageInsight` gets `revealing: string[]` (ids); `toElements` / `mergePage` set `reveals: true` for those ids.
3. Re-runs keep a hand-set `reveals` (`true` or `false`) from the prior config, like `hidden`. Today `mergeElements` lets the scan overwrite it.
4. Tests in `enrich.test.ts` and `config-writer.test.ts`. Update README's re-run sentence ("Re-runs keep ... `hidden`, `reveals` ...") and `docs/graph-format.md` if it describes analyzer behaviour.

Acceptance: `npm run check` passes.

### Task 3: No controls that lead to pages the user can't see (TypeScript + Python + conformance)

1. In `buildView` (TS `src/agent/view.ts`, Py `view.py`), drop from view pages and view surfaces every element whose `to` (before filling) is the path of a full-graph page that is hidden or rejected by `allow`. Elements whose `to` matches no page are kept. Elements that `opens` a surface are kept.
2. `opened` stays computed on the full graph. `current` keeps the full-graph current page (navigation starts from it), but its elements are filtered the same way.
3. Conformance: a `view-cases.json` / `summary-cases.json` case where `allow` rejects `/settings/billing` → `billing_item` and `billing_tab` are gone from the summary. Python and TS both pass. If view cases can't express `allow`, add the case in both SDKs' unit tests with the same data.
4. Docs: spec "The per-request view", and README's `routeFilter` paragraph (one sentence: links to filtered pages are left out too).

Acceptance: `npm run check` and the Python tests pass.

## Out of scope (next)

- `analyze`: components shared by 2+ pages but below the shell threshold become their own surface with `on`, instead of copies on each page.
- Search / `request` actions, and an agent loop.
