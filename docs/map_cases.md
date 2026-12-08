# Real-World Map & Routing Cases

This document records concrete failure cases observed while dogfooding Spotter on a real React Router SaaS application (**Tanagram**) running `gpt-4o-mini`. Each case captures the observed behavior and logs, the root causes across the analyzer, runtime, and graph authoring, the codebase fixes implemented, and the resulting guidance for [`graph-format.md`](graph-format.md).

---

## Case 1: `"switch to dark mode"` → called `update_policy` (HTTP 404) & looped

### Observed behavior & logs

From `/rules`, asking `"switch to dark mode"` caused the model to invoke an unrelated write API action (`update_policy`), fail with HTTP 404, and then loop by offering two duplicate `update_policy` choices:

```json
{"type":"query","query":"switch to dark mode","url":"http://localhost:4400/rules","responseType":"call","actionName":"update_policy","message":"Switching to dark mode!"}
```

Round 2:

```json
{
  "toolResults": [{"action":"update_policy","ok":false,"status":404,"error":"Not Found"}],
  "responseType": "offer",
  "offered": [{"actionName":"update_policy"},{"actionName":"update_policy"}]
}
```

### Root causes

1. **Theme controls were not exposed as runnable actions.** `dark_button`, `light_button`, and `system_button` existed under both `sidebar` and `navbar_ui` surfaces rather than in `actions`:
   - `analyze` skipped generating click actions (`does`) for radio/setting option buttons.
   - `surfacePressTarget` rejected any surface click action whose `element` id appeared in more than one surface (`holders.length !== 1`), even when one of those surfaces was present on the user's current page.
2. **Prompt priming pushed `gpt-4o-mini` toward a forced `do` call.** `AGENT_PROMPT` hardcoded `"dark mode on"` and `change_theme` as examples of `do`, priming a small model to force a `do` call onto the closest boolean write action it saw (`update_policy(policy_id, enabled_status)`).
3. **Collapsed surface lists hid current-page availability.** `summary.ts` collapsed `sidebar` (present on 9 of 16 visible pages) to `(on 9 pages)` because `9 > MAX_LISTED_PAGES` (`5`), leaving the model unable to tell whether `sidebar` was active on `/rules`.
4. **Flat dropdown modeling.** `#user-profile-button` only had `"reveals": true` instead of `"opens"` pointing to a profile dropdown surface containing the theme controls.

### Codebase fixes

- **Current-page shared surface visibility (`summary.ts`):** Append `User is on: <path> "<title>" (shared here: <surface ids>)` at the end of the summary so the model always knows which shared surfaces are active on the current page, even when a surface's header is collapsed to `(on N pages)`.
- **De-prime `AGENT_PROMPT`:** Remove hardcoded `change_theme` / `"dark mode on"` examples from `AGENT_PROMPT` and explicitly forbid repurposing unrelated actions when no matching action exists.
- **Allow in-place press for duplicate-surface controls (`actions.ts`):** Relax `surfacePressTarget` so a surface click action without `page` is runnable on the current page whenever lookup finds the control in one of its holding surfaces (`here?.surface && holders.includes(here.surface.id)`). Auto-navigating to an opened dialog surface from another page still requires a unique holder (`holders.length === 1`).
- **Analyzer classification (`analyze`):** Teach `analyze` that explicit single-value setting buttons (e.g. `"Dark"`, `"Light"`, `"System"`) can become click actions (`does`), whereas modal/form openers should remain `reveals: true`.

### `graph-format.md` & authoring implications

- Model dropdown and popover menus as **separate surfaces** with `"opens": "<menu_surface_id>"` on the trigger button rather than flat sibling elements under `sidebar` with `"reveals": true` (see [`Surface`](graph-format.md#surface) and [`Navigation steps`](graph-format.md#navigation-steps)).
- See the updated [`Click actions`](graph-format.md#action) and [`What the model sees`](graph-format.md#what-the-model-sees) contracts.

---

## Case 2: `"can we create a policy"` (from `/rules`) → went to `/integrations` · `new_policy_icon_button`

### Observed behavior

While already on `/rules`, asking `"can we create a policy"` navigated the user away to `/integrations` and tried to use `new_policy_icon_button` instead of staying on `/rules` and pointing to the rule/policy creation CTA already on screen.

### Root causes

1. **Domain synonym mismatch.** `/rules` exposed `create_policy_cta "Add Rule": Add a new rule`, while `surface new_policy_button` literally said `"Create a new policy"`. The model matched the literal word `"policy"` over `"rule"`.
2. **Incomplete surface `on` coverage from inspection caps.** `new_policy_button` listed 5 pages (`/activity`, `/integrations`, `/metrics`, `/policy-editor`, `/ultrawatch`)—not collapsed because `5 <= MAX_LISTED_PAGES`—and omitted `/rules` (because `rules.tsx` hit `page-inspect.ts`'s depth-4 / 30-file import walk cap, or used a different layout path).
3. **Unhidden demo and test routes polluted the graph.** Routes such as `/d-1` (Slack Clone), `/d-2` (Google Docs Clone), `/puzzle` (Tangram Fox), `/linear-test`, `/policy-editor`, and `/chart` were left visible. They bloated the prompt and prevented `sidebar` (present on 9 real pages) from qualifying as `(every page)`.

### Codebase fixes

- **Raise `page-inspect.ts` traversal caps:** Increase `DEFAULT_MAX_DEPTH` to `5` and `DEFAULT_MAX_FILES_PER_PAGE` to `60` so deeper component trees on real pages are fully inspected and don't silently drop shared surfaces.
- **Hide demo/sandbox routes and keep modal openers as `reveals` (`analyze`):** Teach `analyze` to classify demo, clone, sandbox, and tester routes as `hidden: true`, and avoid turning modal-opening buttons into `"run": "click"` actions.

### `graph-format.md` & authoring implications

- Include domain synonyms (e.g. `"policy"` alongside `"rule"`) in `description` and `keywords` on pages, controls, and actions so user phrasing matches even when UI copy uses one term.
- Mark demo, clone, sandbox, internal, and test routes with `"hidden": true` (with an optional `hiddenReason`) so they stay out of the model prompt and don't distort `(every page)` surface summaries (see [`Page`](graph-format.md#page)).

---

## Case 3: Widget shows `STEP_NOT_FOUND` (invisible in CLI & logs)

### Observed behavior

In the browser, the widget displayed:

> `"I couldn't find that on this page, so I can't point to it. My map of the app may be out of date."`

Meanwhile, both the `spotter-sdk dev` terminal output and the `.ndjson` event log looked completely successful—the `Widget Reply` was valid and no failure was recorded.

### Root cause

- `STEP_NOT_FOUND` in `src/widget/spotter.ts` fires purely client-side when `FlowRunner` times out waiting 3 seconds for a step selector (e.g. `#new-policy-icon-button`) and emits `flow_step_failed` with no `path` fallback on that step.
- Because the widget never reported `flow_step_failed` back to the proxy, neither the CLI nor the `.ndjson` analytics log had any record that the user's flow failed in the DOM.

### Codebase fixes

- **Widget failure beacon (`src/widget/spotter.ts`):** Beacon `type: "flow"` events (including `flow_step_failed` with `selector`, `stepIndex`, `totalSteps`, `url`, `reason`, `message`, `query`, and `path`) back to `proxyUrl`.
- **Proxy & CLI observability:** Have the proxy emit `type: "flow"` events to `onAnalytics` / `.ndjson`, and display them in the `spotter-sdk dev` terminal output.

### `graph-format.md` & authoring implications

- [`Event log`](graph-format.md#event-log) now specifies `type: "flow"` events alongside `type: "query"` events so client-side selector and flow failures are first-class log entries.
- When a `flow_step_failed` event appears in logs, verify either that the element's `selector` matches the rendered DOM or that the element lives inside an `opens` surface whose trigger must be clicked first.

---

## Case 4: `"logout"` → `navigate /integrations · log_out_button` (duplicate surface actions & ambiguous current page)

### Observed behavior & logs

```text
› "logout" → navigate /integrations · log_out_button
```

Returned steps:

```json
{
  "path": "/integrations",
  "steps": [
    {
      "selector": "role=button[name=\"LOG OUT\"]",
      "description": "LOG OUT",
      "interactionType": "press"
    }
  ]
}
```

### Root causes

1. **Hidden current page in CLI output.** `log_out_button` only lived on `navbar_ui` (which included `/integrations`, not `/rules`), and `steps` contained zero navigation steps—meaning `window.location.href` had already moved to `/integrations` (from an earlier query's navigation), but the CLI log line did not display the request's current pathname.
2. **Duplicate competing surfaces.** Even on `/integrations`, both `sidebar` (`logout_button`, `#logout-button`) and `navbar_ui` (`log_out_button`, `role=button[name="LOG OUT"]`) were active in the graph. That exposed two competing logout click actions to the model, one coming from a legacy/unrendered navbar component.

### Codebase fixes

- **Show current pathname in `spotter-sdk dev` logs:** Prefix dev log lines with the request's current pathname (e.g. `[/integrations] "logout" → ...`) so in-place vs cross-page navigation is immediately clear during debugging.

### `graph-format.md` & authoring implications

- Deduplicate legacy or unused shared components (or exclude them from `surfaces`) so two surfaces do not expose competing controls or click actions for the same user intent (see [`Surface`](graph-format.md#surface)).

---

## Case 5: Prefix-cache busting from top-placed `User is on:` line

### Observed behavior

Every time the user navigated to a different page, the `User is on:` line near the top of the system prompt changed, invalidating the LLM provider's prompt prefix cache for the entire application map (`Pages:`, `Shared controls:`, and `Actions:`).

### Root cause

- `summary.ts` emitted `User is on: /rules "Rules"` *above* `Pages:`, `Shared controls:`, and `Actions:`. Because prompt prefix caching requires an identical leading token sequence, placing dynamic per-navigation state before the static map guaranteed a cache miss on every page change.

### Codebase fixes

- **Move `User is on:` to the end (`summary.ts`):** Emit `User is on: <path> "<title>" (shared here: ...)` at the very end of the map summary (after `Actions:`), keeping the `App:`, `Pages:`, `Shared controls:`, and `Actions:` prefix stable and cacheable across page navigations.

### `graph-format.md` & authoring implications

- [`What the model sees`](graph-format.md#what-the-model-sees) now specifies `User is on:` as the final line of the view summary.

---

## Checklist for Healthy Application Graphs

When reviewing a generated or hand-edited `spotter.config.json`, check for these patterns:

1. **Menus & popovers use `opens`:** Controls inside a dropdown, popover, or dialog belong in their own surface with `"opens": "<surface_id>"` on the trigger—not as flat siblings with `"reveals": true`.
2. **Hide non-product routes:** Mark demo, clone, sandbox, internal, and test routes `"hidden": true` so real shell surfaces accurately report `(every page)` and prompts stay concise.
3. **Use domain synonyms:** Add common user terms (e.g. `"policy"` / `"rule"`) to `description` and `keywords` whenever UI copy uses only one term.
4. **Remove legacy/duplicate surfaces:** Do not keep unused or redundant shared navbars/shells in `surfaces` if they duplicate active controls and actions.
5. **Audit `type: "flow"` log events:** Treat `flow_step_failed` entries in `.ndjson` logs as stale-map signals—fix the selector, add the missing `opens` trigger, or update the surface's `on` list.
