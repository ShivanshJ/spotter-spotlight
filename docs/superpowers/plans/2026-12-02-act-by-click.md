# Act by click

Date: 2026-12-02. Branch: `feat/act-by-click`.

## Goal

The assistant should understand intent and act, not just point. "Log out" should log the user out. Today `analyze` records a control's label and selector but not what clicking it does, and the runtime never presses a plain button. Actions run only when the developer registers one in code (`Spotter.action`).

This slice turns controls whose click *is* the action into graph actions the agent can run. The widget presses the real button, so the app's own code, session, state and confirm dialogs do the work. It is the first tier of a tool layer for any website (later: forms, requests traced to APIs, an agent loop).

## Decisions (from the user)

- **Confirmation:** none when the intent is clear. A clear request ("log out") runs. An unclear one ("account stuff") is a `choose`, and picking a choice is the consent. An action with `confirm: true` (set by the developer) still asks first, as today.
- **First tier:** act by click.

## Format

A graph action gets `"run": "click"`: it is done by pressing its `element`.

```json
{ "name": "log_out", "description": "Log out of your account", "element": "log_out", "run": "click" }
{ "name": "mark_all_read", "description": "Mark all notifications as read", "page": "/notifications", "element": "mark_all_read", "run": "click" }
```

- `run: "click"` requires `element`. `page` is the page the element is on; leave it out when the element is in a surface (the app shell, a menu).
- Parsing keeps unknown `run` values (forward compatible) but only `"click"` makes an action runnable this way.
- A browser action registered with `Spotter.action` under the same name wins: the page's implementation runs instead of the click.

## Runtime (TypeScript and Python, same behaviour, conformance cases)

1. **Runnable.** `runnableActions(graph, manifest)` gets the view as well (or a sibling function does) and adds click actions that can be reached for this request. With no `page`, the element must be found from the user's current page in a surface present there (a page's own control with the same id shadows it: not runnable), and only that one surface in the full graph may use the id (ids are unique only within a page or surface). With `page`, the element must be found on that page in the view; it is pressed in place only when the current page finds the same control (same surface, or the user is on that page), compared by where it sits since the view copies elements, otherwise after going to the page. Unreachable click actions (page hidden or filtered, element gone) are left out, so they are never in the prompt. Manifest actions keep their current behaviour and order first; click actions follow in file order; a name in both is the manifest's.
2. **Prompt.** Click actions are listed under `Actions:` like others (no params). Rule change in `AGENT_PROMPT`: the do rule becomes `- Use do when the user asks for the change itself and the action is listed ("log out", "mark everything read"), even when its control is on their page. A question about where something is means go. A bare setting name ("dark mode") is ambiguous: use choose with the action and the page where it lives in the UI.` and the in-place go rule starts `- When the user wants to find a control on the page they are on`.
3. **Respond.** A `do` on a click action becomes a navigate reply:
   - In place when the current page finds the same control: the steps are the opener chain, then the element. `routePath` is left out when the current page is not in the view.
   - Otherwise navigate to `page` (the existing steps), then the opener chain and the element.
   - The element's step has `interactionType: "press"`: the widget clicks it in every mode, because the user asked for the action. Opener steps keep their existing type.
   - Message: the action description followed by a full stop unless it ends with `.`, `!` or `?`, e.g. "Log out of your account."
   - Analytics meta: `actionName` and `element` set. `routePath` is the page the steps end on: the target page's pattern when it navigates, the current page's pattern in place, and left out in place when the current page is not in the view.
   - `confirm: true` → an offer with a Yes choice carrying that navigate reply (same as run actions today).
   - In `choose`, a click action choice resolves the same way; dedupe still works.
4. **Docs.** Spec and `docs/graph-format.md`: the `run` field, the press step type, the prompt rule.

## Widget (TypeScript)

- `NavigateStep.interactionType` accepts `"press"`. The flow runner clicks a press step in `auto` and in `guided` mode. The flow store accepts it, so a press after a page change survives the reload.
- When a press step's element is missing and the step has no path, the flow fails as today.

## Analyzer (TypeScript)

1. **Classify.** The enrich prompt asks for `"does": "<what clicking does, as a command>"` on a control entry only when the click itself completes a change, with no form to fill: log out, mark all read, archive, toggle a setting, duplicate. Not for links, tabs, or controls that open UI (`reveals`), and not when the code doesn't make clear what the click does. Accepted only as a non-empty string.
2. **The app shell is classified too.** Shell controls get one enrich call with the shell's code (the shared files) and controls, so a Log out in the user menu is found. Same prompt rules for controls; no page fields needed (ask only for controls, or ignore page fields).
3. **Write actions.** For each control with `does`, the config gets an action: `name` = the element id, `description` = `does`, `element` = the element id, `page` = the page path (left out for shell controls), `run: "click"`. A shell action needs an element id that only one surface uses: app_shell controls already get unique ids within the shell, but another surface may use the same id; on a collision, skip writing the action.
4. **Re-runs.** An action whose name is already in the prior config is kept exactly as written (hand edits win; removing `run` stops Spotter pressing it, and re-runs don't add it back). New ones are added after the existing actions. README: one sentence on how to stop Spotter pressing a button.

## Tasks

1. Format and runtime, TypeScript + Python + conformance + docs (Format, Runtime).
2. Widget press steps (Widget).
3. Analyzer: classify, shell enrichment, write actions, re-runs (Analyzer).

## Risk to call out

With no confirmation, a clear "delete this project" presses the Delete button the analyzer turned into an action. Most apps show their own confirm dialog, which the user then sees; apps that don't will delete immediately. The developer can set `confirm: true` or remove `run` on that action.
