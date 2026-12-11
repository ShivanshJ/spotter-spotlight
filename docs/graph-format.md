# Spotter Application Graph Format

Format version 1.

`spotter.config.json` is the application graph: the pages of an app, the controls on them, the UI that pages share, and the actions that can run without visiting a page. `spotter-sdk analyze` writes it, people edit it, and every Spotter SDK reads it.

This document also specifies how the graph is used at runtime (the per-request view, what the model sees, the responses and navigation steps), the conversation protocol between widget and endpoint, the [event log](#event-log) an endpoint writes, and the [question file](#question-file) `spotter-sdk eval` scores.

## The graph file

```json
{
  "version": "1",
  "app": { "name": "Acme", "description": "Invoicing for small agencies" },
  "pages": [
    { "path": "/settings", "title": "Settings", "description": "Account settings hub" },
    {
      "path": "/settings/billing",
      "title": "Billing",
      "description": "Change your plan, update your card and download past invoices",
      "keywords": ["pay", "upgrade", "subscription"],
      "parent": "/settings",
      "elements": [
        { "id": "change_plan", "label": "Change plan", "role": "button", "selector": "[data-testid=\"change-plan\"]", "description": "Upgrade or downgrade the subscription plan", "reveals": true },
        { "id": "invoices_tab", "label": "Invoices", "role": "tab" }
      ]
    },
    { "path": "/loading", "hidden": true, "hiddenReason": "Interstitial" }
  ],
  "surfaces": [
    {
      "id": "app_shell",
      "description": "Sidebar on every signed-in page",
      "elements": [
        { "id": "billing_link", "label": "Billing", "role": "link", "to": "/settings/billing" },
        { "id": "account", "label": "Account", "role": "button", "opens": "account_menu" }
      ]
    },
    {
      "id": "account_menu",
      "elements": [{ "id": "log_out", "label": "Log out", "role": "menuitem" }]
    }
  ],
  "actions": [
    {
      "name": "change_theme",
      "description": "Change the application theme",
      "params": { "theme": { "enum": ["light", "dark"] } },
      "required": ["theme"],
      "page": "/settings/appearance",
      "element": "theme_toggle"
    }
  ]
}
```

Top-level fields: `version` (required, `"1"`), `app` (`name`, `description`, both optional), `pages`, `surfaces` and `actions`.

Readers ignore fields they don't know, and keep them when they read and write the file. `x-*` fields are reserved for extensions.

Two errors are fixed:

- An unsupported `version` fails with `Unsupported graph version <v>`, where `<v>` is the value as compact JSON (`1`, `"2"`), or `(none)` when it is missing.
- A file with a top-level `routes`, written by a pre-release of spotter-sdk, fails with "This config was written by a pre-release of spotter-sdk. Re-run `spotter-sdk analyze` to regenerate it."

### Identifiers and paths

**Identifiers** are letters, digits and `_` (`[A-Za-z0-9_]+`). The analyzer writes them in snake_case. These fields are identifiers:

- element and surface `id`, and `opens`
- action `name` and `element`
- param names and `required` entries

`role` is lowercase letters.

**Paths** are `/` alone, or `/` followed by anything but another `/`, with no backslash, `"`, space, control character or DEL:

```
^/([^/\\\x00-\x20"\x7f][^\\\x00-\x20"\x7f]*)?$
```

These fields are paths: page `path` and `parent`, element `to`, action `page`, and `on` entries. So `//host`, `/\host` and `javascript:` are rejected, because a browser reads the first two as another site. Paths filled from the current URL are checked against the same rule, and a page or `to` whose filled path fails it is left out.

A `parent` cycle fails with `Parent cycle: /a → /b → /a`. An action with `"run": "click"` and no `element` fails with `Action <name>: run "click" needs an element` (`run "form"` for a form action). A form action param with no `element` fails with `Action <name>: param <param> needs an element`.

Everything else is free text.

## Page

| Field | Required | Meaning |
|---|---|---|
| `path` | yes | URL path. May have params (`/projects/:projectId`, optional `:lang?`) and a trailing splat (`/docs/*`). Filled from the current page; see [The per-request view](#the-per-request-view) |
| `title` | no | Page name, used in breadcrumbs. Default: the last static path segment, capitalized, with `-` and `_` as spaces; `Home` for `/` |
| `description` | no | What the page is for, in users' words. What the model matches against |
| `keywords` | no | Words users type that the description lacks ("pay", "upgrade") |
| `parent` | no | Path of the breadcrumb parent |
| `elements` | no | Controls on this page |
| `hidden` | no | `true`: never offered (interstitials, API and resource routes, test pages) |
| `hiddenReason` | no | Why it is hidden. Informational |
| `source` | no | `{ "file": "<path relative to the project>" }`. Informational |

## Element

A control the user can see, on a page or in a surface.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Identifier, unique within its page or surface |
| `label` | yes | Visible text or accessible name. What the model sees |
| `role` | no | `button`, `link`, `menuitem`, `tab`, `switch`, `checkbox`, `textbox`, `combobox`, `spinbutton`, or any ARIA role |
| `selector` | no | CSS (`[data-testid="x"]`, `#x`) or a role selector `role=<role>[name="<label>"]`. Default: `role=<role>[name="<label>"]`. With no selector and no role, the element can't be located |
| `description` | no | What the control lets the user do ("Upgrade or downgrade the subscription plan") |
| `to` | no | Path the control navigates to. A navigation edge |
| `opens` | no | Id of the surface the control opens (a menu, a drawer) |
| `reveals` | no | `true` when clicking it shows more UI (a dialog, a panel) rather than changing data |

A role selector matches an element with that ARIA role, implicit (`<button>` is a button) or explicit (`role="button"`), whose accessible name equals the name exactly. There is no prefix or substring fallback. A field (`<input>`, `<textarea>`, `<select>`) is named by its `aria-label`, `aria-labelledby`, its `<label>` (wrapping it, or pointing at it with `for`, without the text of the field inside it), then its `placeholder`; never by its value. `<input>` (text, email, search, tel, url) and `<textarea>` are `textbox`, `<select>` is `combobox`, a number input is `spinbutton`.

### Which elements Spotter clicks

On the way to a goal, and for the goal element itself, Spotter clicks elements whose role is `tab` or `link`, or that have `to`, `opens` or `reveals`. Any other goal element is only highlighted. A "Delete" button is never pressed for the user unless the user asked for that action: the control of a [click action](#action) is pressed when the agent does that action.

## Surface

UI that many pages share: the app shell, a user menu, a drawer.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Identifier |
| `description` | no | Where it appears and what it holds |
| `on` | no | Pages where it is present. An entry matches a page whose pattern equals it, or a page under a splat entry (`/settings/*`). When `on` is set, it alone decides |
| `source` | no | `{ "file": "<path relative to the project>" }`: the component the analyzer made it from. Informational, except that `analyze` manages a surface that has it (see below) |
| `elements` | yes | Controls, as above |

Without `on`, a surface is present on every page, except a surface that some element in the graph `opens`. That one is present only where its opener is, even when the opener sits on a page this user can't see.

An element is looked up by `id` among the target page's elements first, then among the elements of the surfaces present on that page.

`analyze` writes two kinds of surface. `app_shell` holds the components most pages import. A component that 2 or more pages import, but too few for the shell, becomes a surface of its own, named after its file (`LeftNav.tsx` is `left_nav`), with `on` listing those pages, `source.file` naming the file, and a short `description` the model writes ("Shared controls" without one):

```json
{ "id": "left_nav", "description": "Left navigation for metrics and alert rules", "on": ["/metrics", "/ultrawatch"], "source": { "file": "src/LeftNav.tsx" }, "elements": [ ... ] }
```

A form component that another file renders behind open state (`{ruleOpen && <RuleDialog />}`, or `<RuleDialog open={ruleOpen} />` with a control that calls `setRuleOpen(true)`) becomes a dialog surface named after its file, with `source.file` and no `on`, and that control gets `opens`. With a key, the model names the forms users would ask for, and each becomes a [form action](#action): its params are the fields. A dialog's action has no `page`, like any surface action, and runs from any page (see [Click actions](#action)).

On a re-run, `analyze` updates `on` and the elements of the surfaces it wrote (`app_shell`, and those with `source.file`), keeps their description and hand-set fields, and drops one whose component no longer forms a group. A surface without `source.file` (other than `app_shell`) is kept exactly as written.

## Action

Something that can be done without visiting a page.

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Identifier, unique |
| `description` | yes | What it does |
| `keywords` | no | As for pages |
| `params` | no | `{ "<name>": { "type"?: "string" \| "number" \| "boolean", "enum"?: [...], "description"?: "...", "element"?: "<field id>" } }`. `element` is the field a form action fills |
| `required` | no | Param names that must be given |
| `page` | no | Where the same thing is done in the UI. For a click or form action, the page its `element` is on; left out when the element is in a surface |
| `element` | no | The control on `page` (or in a surface) that does it |
| `confirm` | no | Ask before running |
| `run` | no | `"click"`, `"form"`, or `"request"`. `"click"`: pressing `element` is the action (`element` required). `"form"`: filling each param's `element` then pressing `element` (`element` and every param's `element` required). `"request"`: calling the HTTP API described by `request` (`request` required) |
| `request` | no | HTTP API spec for `"run": "request"`: `{ "method": "GET"\|"POST"\|"PUT"\|"PATCH"\|"DELETE", "url": "/api/...", "query"?: {...}, "body"?: {...}, "staticBody"?: {...}, "headers"?: {...}, "after"?: "reload"\|"/path" }` |
| `readOnly` | no | `true` for safe read APIs the agent may chain automatically (defaults to `request.method === "GET"` when `run` is `"request"`) |
| `returns` | no | Short summary of what a `"request"` action returns (e.g. `"Array of projects with id and name"`), so the agent knows how to chain calls |

```json
{ "name": "log_out", "description": "Log out of your account", "element": "log_out", "run": "click" }
{ "name": "mark_all_read", "description": "Mark all notifications as read", "page": "/notifications", "element": "mark_all_read", "run": "click" }
{
  "name": "add_rule", "description": "Add an alert rule", "page": "/alerts", "element": "create_rule", "run": "form",
  "params": {
    "name": { "type": "string", "description": "Rule name", "element": "name_input" },
    "metric": { "type": "string", "enum": ["CPU", "Memory"], "element": "metric_select" },
    "threshold": { "type": "number", "element": "threshold_input" }
  },
  "required": ["name", "metric", "threshold"]
}
```

**Implementations.** An action runs when the page registers a browser implementation with the same name (`Spotter.action`), or when it is a click or form action whose control the user can reach. A registered implementation wins over the click. Otherwise a file action is never offered as something to run. It still lets the agent take the user to its `page` and `element`.

**Click actions.** A click action without `page` names a control in a surface. It is runnable on the user's current page whenever that `element` id, looked up from the user's page, finds the control in a surface present there (`here?.surface && holders.includes(here.surface.id)`), provided that either only one holding surface is present on the current page or all present holding surfaces are directly shown (not behind an opener) and resolve `element` to the same selector—even when another surface elsewhere in the graph also uses the same id (see [Case 1 in `map_cases.md`](map_cases.md#case-1-switch-to-dark-mode--called-update_policy-http-404--looped)). A surface with no `on` that an element opens (a dialog) is shown only through its opener, so when the user's page doesn't reach its control, auto-navigating to it still requires a unique holder (`holders.length === 1`): when only one surface uses that id and some page in the view reaches it, the action goes first to the first such page, then opens the dialog and presses the control. Otherwise, when the page's own control has the same id (shadowing the surface), multiple present surfaces disagree on the control, or no holding surface is reachable, it is not runnable. A click action with `page` names that page's control. It is runnable when the page is in the view and the element is found there. It is pressed in place when the user's page finds the same control (the same surface, or the user is on that page), and otherwise after going to the page; a control with the same id on the user's page is never pressed for it. An action that isn't runnable is left out, so the model never sees it. Doing it presses the real control, so the app's own code, session and confirm dialogs do the work. It takes no params.

**Form actions.** A form action is a click action whose press is preceded by filling fields. `element` is the submit control, and each param's `element` is the field it fills, in the same place as the submit (one page, or one surface). It is runnable, and pressed in place or after going to `page`, by the same rules as a click action. A form in a dialog lives in a surface with no `on`, and its opener has `opens: "<surface id>"`, so the opener chain opens the dialog first. Fields have the roles `textbox`, `combobox`, `checkbox` or `spinbutton`; a `"boolean"` param checks or unchecks a checkbox. Filling and submitting the real form means the app's own validation and API calls do the work.

**Merging with a registered action.** The widget sends a manifest of its registered actions with each message (see [Conversation protocol](#conversation-protocol)). When a registered action has the same name as a file action:

- the file's `description`, `keywords`, `page` and `element` win when the file sets them, so wording can be tuned without code;
- it asks first when either the file or the code sets `confirm`;
- a repeated registration replaces the earlier one.

The manifest only affects that user's own session. Browser actions run as the user, like a click would.

## The per-request view

Each request is answered from a view of the graph built for that user and their current URL. The view is the only thing the model sees and the only thing replies are checked against.

**The current path.** Both SDKs read it from the URL with one rule, pinned by `conformance/pathname-cases.json`:

1. If the fragment starts with `/`, the path is the fragment up to `?` (hash routing).
2. Otherwise it is the part before `#` and `?`, with any `scheme://host` removed, or `/` when nothing remains.
3. Trailing slashes are trimmed, except for the root.
4. A result that fails the path rule is empty.

Browsers send already-normalized URLs, so there is no percent-decoding and no dot resolution.

**Which pages.** Hidden pages are left out. The host's page filter (`routeFilter` in Node, `route_filter` in Python), if set, receives each page as written in the file, with its pattern path, and can drop it. Only a result of exactly `true` keeps a page. If the filter throws, the request returns `error`.

**Filling params.** A page with params is filled from the current URL: on `/projects/42/settings`, `/projects/:projectId` becomes `/projects/42`. A page whose params can't all be filled is left out. A control's `to` that can't be filled loses its `to`. Surface controls are filled the same way.

**One page per path.** When two pages fill to the same path, the first in file order is kept. A static page always wins over a filled dynamic one, even when the static page is hidden or filtered out, so `/projects/new` is never read as a project id.

**Links to pages the user can't see.** A control on a view page or a surface whose `to`, as written before filling, resolves, by exact path or most specific match, to a page the user can't see (hidden or filtered out) is left out, so an "Admin" sidebar link never reaches a non-admin's prompt. `/projects/42` resolves to a hidden `/projects/:projectId`, but `/projects/new` resolves to its own static page. A control that also `opens` a surface stays, without `to`, so the surface keeps its opener. A `to` that matches no page is kept; a hidden splat page like `/*` matches everything, so it drops those links too.

**Parents.** A `parent` that isn't in the view is dropped, so breadcrumbs and `[in: …]` only name reachable pages.

**Opened surfaces.** Which surfaces some element `opens` is worked out on the full graph, so a surface whose opener sits on a page this user can't see is not mistaken for one present on every page.

**The current page.** The page the user is on is found in the full graph, even when it is hidden or filtered out, because navigation starts from it: its controls and surfaces count as the first step. Its links to pages the user can't see are left out like any other page's. With no matching page, it is a bare page at the URL's path. With no URL, the path is empty.

## What the model sees

The system message is the routing prompt (`conformance/agent-prompt.txt`) followed by a summary of the view. The last turns of the conversation follow as user and assistant messages (at most 6), then the new message.

```
Pages:
  - /settings: "Settings" Account settings hub
  - /settings/billing: "Billing" Change your plan, update your card and download past invoices (also: pay, upgrade, subscription) [in: /settings]
      controls: change_plan "Change plan" (button): Upgrade or downgrade the subscription plan; invoices_tab "Invoices" (tab)

Shared controls:
  surface app_shell (every page):
      controls: billing_link "Billing" (link → /settings/billing); account "Account" (button, opens account_menu)
  surface account_menu:
      controls: log_out "Log out" (menuitem)

Actions:
  - change_theme(theme: "light" | "dark"): Change the application theme [in the UI: /settings/appearance]

User is on: /settings "Settings" (shared here: app_shell)
```

### Targeted graph retrieval (pruned JSON sub-graph)

At runtime, the endpoint prunes the per-request `View` and `runnableActions` into a minimal JSON sub-graph (using the same `pages`, `surfaces`, and `actions` structure as `spotter.config.json`, with `selector` and `source` stripped) and sends it directly as the `App map:` payload:

- **On lexical hits:** keeps only matching pages, matching elements (nested inside their owning `page` or `surface`, searching **all** controls with no 40-control cap), any parent/opener surfaces and link edges needed to reach them, matching runnable actions (with param descriptions), `record_pages` when a matched `[read]` action exists, and trailing `current` (`path`, `title`, direct `surfaces`).
- **On short follow-ups:** when the current message has no lexical hits, falls back to the previous user turn in `history` + the new message.
- **On zero hits:** falls back to a compact JSON index of all allowed page headers, surface headers (no inline elements), and runnable actions, with `current` at the end so the leading JSON prefix stays cacheable across navigations.
- **On tool continuation turns (`observations`):** retains all runnable actions and `record_pages` alongside any matched elements so multi-step tool chaining never loses follow-up calls.

For example, when the user is on `/dashboard` and asks “Turn on dark mode,” the model receives:

```json
{
  "pages": [{
    "path": "/settings/appearance",
    "title": "Appearance",
    "description": "Choose the application theme",
    "parent": "/settings",
    "elements": [{ "id": "dark_theme", "label": "Dark", "role": "button", "description": "Set the application theme to dark" }]
  }],
  "surfaces": [{
    "id": "app_shell",
    "description": "Global navigation sidebar",
    "everyPage": true,
    "elements": [{ "id": "settings_link", "label": "Settings", "role": "link", "to": "/settings" }]
  }],
  "actions": [{
    "name": "set_theme",
    "description": "Set the application theme",
    "run": "request",
    "readOnly": false,
    "params": { "theme": { "type": "string", "enum": ["light", "dark"], "description": "Target color theme" } },
    "required": ["theme"]
  }],
  "current": { "path": "/dashboard", "title": "Dashboard", "surfaces": ["app_shell"] }
}
```

Because retrieval runs on the already-filtered `View` and `runnableActions`, hidden/filtered pages, unseen links, and unimplemented actions never leak. Every model selection is still validated and executed against the full per-request view. Pinned by `conformance/retrieve-cases.json`.

Only what the user can reach is listed:

- Pages are listed in file order. Each lists at most 40 controls (a surface too), then `+N more`. A control that a listed click action presses (its `element`, on the page or surface where the action resolves for this request) is never cut: when a list is cut, those controls come first, then the rest in file order up to 40. A list that fits keeps file order.
- `[in: <parent>]` appears only when the parent is in the view, and `→ <path>` only when the target is.
- A surface is listed only when it is present on at least one page in the view. Its header says `(every page)` when it is on all of them, `(on <paths>)` with up to 5 view paths, or `(on N pages)`. A surface with no `on` that some element opens has no header note: it is shown where its opener is.
- `[in the UI: <path>]` names the action page's path in the view, and is left out when that page isn't in the view.
- `User is on:` closes the map (at the end, after `Actions:`) so the preceding static map stays prefix-cacheable across page navigations (see [Cases 1 and 5 in `map_cases.md`](map_cases.md)). It shows the current page's concrete path and, when that page is in the view, its title (a hidden, filtered or unknown page shows the path only). When shared surfaces are present on the user's current page, it appends `(shared here: <surface ids>)` so the model still knows which shared surfaces—including those collapsed to `(on N pages)`—are active on the current page. With no URL, the line is left out.
- `Actions:` lists only runnable actions: those registered in the browser, in manifest order, then the click and form actions the user can reach, in file order. A name in both is listed once, as the registered action. With none, it reads `Actions:` then `  (none)`.
- A param that isn't required is written `name?`.

The prompt tells the model to use `do` when the user asks for the change itself and the action is listed ("log out", "mark everything read"), even when its control is on their page. A question about where something is means `go`, and a bare setting name ("dark mode") is ambiguous: `choose`. When the user gives values for an action's params ("add a rule for CPU above 80 called High CPU"), the model uses `do` with only the values given, and Spotter asks for any missing required one. A request with no values for a form ("add rule") stays a `go` to the control that opens it.

Free text is made safe. Titles, labels, descriptions, keywords and messages have runs of spaces, tabs and newlines collapsed to one space. Titles and labels are written as JSON strings (`"Say \"hi\""`).

The model returns a JSON object, one of:

| Output | Meaning |
|---|---|
| `{"type":"go","page":"<path>"}` | Take the user to a page |
| `{"type":"go","page":"<path>","element":"<control id>"}` | Take the user there and reveal or point at a control |
| `{"type":"do","action":"<name>","args":{...}}` | Run an action |
| `{"type":"choose","message":"...","choices":[...]}` | 2 to 4 go or do objects, each with a `label`. Also used with 1 choice to offer the closest match after saying something doesn't exist |
| `{"type":"say","message":"..."}` | Nothing matches, or one detail is missing. Names the closest thing the app has |
| `{"type":"off_topic"}` | Not about using this app |

The endpoint checks every output against the view. Unknown pages, controls and actions are dropped. A choice that repeats an earlier one (the same page and control reached the same way, or the same action with the same args) is dropped, then the first 4 are kept. A `choose` left with no valid choices becomes a `say`. An unknown `go` or `do` becomes "I couldn't find that in this app."

## Responses

What the endpoint sends the widget:

| `type` | Fields | Widget |
|---|---|---|
| `navigate` | `message`, `steps`, `path`, `breadcrumb`, `next?` | Shows the message, runs the steps. With `next`, sends it back as a new query once on `path`, so a request that only starts with opening a page is finished (up to 3 times per message) |
| `run` | `action`, `args` | Runs the browser action, shows its result |
| `call` | `calls: [{ id, action, args, method, url, body?, headers?, readOnly, after?, message? }]`, `message?` | Runs each HTTP API call in the browser with the user's session, then either reloads/navigates (`after`) or sends bounded `observations` back to the endpoint for the next step (up to 5 rounds) |
| `offer` | `message`, `choices: [{ label, reply }]` (`reply` is a `navigate`, `run` or `call` response) | Shows the message and numbered choices, and remembers the offer |
| `answer` | `message` | Shows the message |
| `unhandled` | `query`, `message` | Calls `onUnhandled(query)` if set, otherwise shows the message |
| `error` | `message` | Shows `message`: a fixed text that never carries error detail |

- A `do` on an action with `confirm` becomes an `offer` with one choice, labeled "Yes", and the message `<description>?`. A confirm action picked inside a `choose` runs directly: choosing is the confirmation.
- A `do` on an action that isn't runnable becomes a `navigate` to its `page` and `element` when those are set. Otherwise it is "I couldn't find that in this app."
- A `do` on a click action (with no registered action of that name) becomes a `navigate` that presses its control. When the control is pressed in place (see [Click actions](#action)), the steps are its opener chain, then the control, on the current page. Otherwise they go to `page` (see [Navigation steps](#navigation-steps)), then the opener chain and the control. The control's step is a press step (`"interactionType": "press"`). The message is the action's `description` followed by a full stop, unless it already ends with `.`, `!` or `?`: "Log out of your account." Any args are ignored. `actionName` and `element` name the action and its control; `routePath` is the page the steps end on (the current page's pattern when pressed in place, and left out when that page isn't in the view). With `confirm`, it is offered first like any confirm action, and the Yes choice carries the `navigate`. Inside a `choose` it resolves the same way.
- A `do` on a form action resolves like a click action, after its args are checked (a missing required arg is asked for, as below). Between the opener chain and the press of the submit control come fill steps (`"interactionType": "fill"`), one per given arg in `params` order, each with the field's selector and the checked `value` (a string, number or boolean; an enum value is the matching option as written in `params`). A field not found where the submit is makes the action "I couldn't find that in this app."
- A `go` with an `element` is shown in place when the same control is on the user's page: if a control with the same selector is found on the current page (its own elements, then the surfaces present on it), and that page is in the view, the `go` targets the current page and reveals that control there. A control with `to`, on either page, is never shown in place (clicking it leaves the page), nor is one whose id finds a different control on the current page. The message is "Here it is: <label>.", the steps only reveal the control, `routePath` and `element` name the current page and its control, and a choice without a label is labeled with the control's label. So a control copied onto several pages never sends the user away from the copy on screen.
- Args are checked against `params`. Unknown names are dropped, enum values must match, and numbers and booleans are coerced from strings. A missing required arg becomes an `answer`: "What <param> should I use?"
- `error` carries only a generic message. The detail goes to the server log and the event log.

### Running an action

For a `run` reply, the widget calls the registered `execute` with the checked args:

- If it returns a non-blank string, that is the reply.
- If it returns anything else, the reply is "Done."
- If it throws, the reply is "That didn't work: <message>".
- If no action with that name is registered on the page, the reply is "That action isn't available on this page."

## Navigation steps

To reach page P from the current page C, optionally revealing element E:

1. If C is P, there are no page steps.
2. **Direct control.** Find an element with `to: P` on C or in a surface present on C. C counts even when the user can't be sent to it, such as a hidden page. If the element sits in a surface, click that surface's opener first; if the opener is itself in a surface, click its opener before that, outermost first. Then click the element. When several controls reach P, the first in lookup order wins: C's own elements in file order, then the surfaces present on C in file order.
3. **Parent chain.** Otherwise, the steps to reach P's `parent` (when it is a page in the view), then a link step to P. The chain stops after 3 parents.
4. **Link steps and paths.** A link step uses the selector `a[href="<path>"]`. Steps that lead to a page carry that page's `path`: link steps, controls with `to`, and the openers in front of such a control. If a step's element isn't on the page, the widget changes the URL to `path` directly, but only when `path` passes the path rule. A step whose `path` is the current page is skipped.
5. **Reveal E.** If E is in a surface, click its opener chain first, outermost first, as in step 2. E itself is clicked when it is clickable (see [Which elements Spotter clicks](#which-elements-spotter-clicks)), otherwise highlighted. Reveal steps carry no `path`, even when E has `to`. An element with no selector and no role can't be located, so it is treated as unknown.
6. **No repeated click.** When E has the same selector as the last page step (E is the control that leads to P), the page steps already clicked it, so E's own steps (its openers and E) are left out. The last page step stays, with its `path`.

**Press steps.** A click action's control is pressed, not only revealed: its step has `"interactionType": "press"`, and the widget clicks it in every mode, because the user asked for the action. The opener steps before it keep their usual type. When the control is the last step to its page (as in step 6), that step becomes the press step and keeps its `path`.

**Fill steps.** A form action's fields are filled just before its submit control is pressed: `{ "selector", "description", "interactionType": "fill", "value" }`, with no `path`. For a text, number or textarea field, the widget sets the value through the native value setter and dispatches `input` and `change`, so frameworks like React and Vue see it. For a select, it picks the option whose text or value matches, ignoring case. For a checkbox (a boolean value), it clicks only when the checked state differs. A missing field fails the flow, as a missing element does.

The message is "Taking you to <breadcrumb>.", or on C itself "Here it is: <label>." (or "You're already on <title>." with no E). The breadcrumb is the titles of up to 2 parents, then P's title, joined with " → ".

In hash-routed apps, a direct URL change sets the fragment (`#/settings/billing`).

**Widget modes.** In `auto` (the default), Spotter clicks the steps for the user. In `guided`, it highlights each step and waits for the user's click. A press step (the control a click action presses) is always clicked by Spotter, and a fill step always filled by Spotter, in either mode. In both modes, a highlight-only goal ends the flow with the highlight showing.

## Conversation protocol

The widget sends one JSON body per message:

```json
{
  "query": "dark mode",
  "url": "https://app.example.com/settings",
  "role": "admin",
  "sessionToken": "…",
  "history": [
    { "role": "user", "text": "billing" },
    { "role": "assistant", "text": "Taking you to Settings → Billing." }
  ],
  "actions": [
    { "name": "change_theme", "description": "Change the application theme", "params": { "theme": { "enum": ["light", "dark"] } }, "required": ["theme"] }
  ]
}
```

- `history` is the conversation so far. The endpoint keeps only valid turns (`role` is `user` or `assistant`, `text` is a string), drops assistant turns before the first user turn, keeps the last 40, and cuts each to 2000 characters. The widget records an offer as its message followed by the numbered choice labels, such as `"Which one?\n1. Change to dark mode\n2. Open Display"`, so the model can read a later "the second one". It adds a bracketed note of what Spotter tried, such as `[tried to go to /settings, click "Dark mode"]`, so the model can act on "redo it".
- `actions` is the manifest of registered actions: `name`, `description`, `params`, `required`, `confirm`. Never `execute`. Invalid entries are dropped one by one, and other fields are ignored. The first 50 valid entries are kept; `description` is cut to 300 code points and each param `description` to 200.
- An empty `query` gets an `answer`: "Ask me where to go or what to do."
- Pinned by `conformance/query-cases.json`.

**Offers are resolved in the widget,** without asking the model again, so a choice can't misfire:

- "1".."n" picks by number, and the exact label picks by label.
- When only one choice is offered, yes words (yes, y, yeah, yep, sure, ok, okay, confirm, do it, go ahead) pick it.
- No words (no, n, nope, cancel, stop, never mind, nevermind) cancel any offer, and the reply is "OK."
- Any other text is a new message to the model.

The conversation lives in the page's memory, so a full page load clears it.

## Event log

One JSON object per line (NDJSON). The endpoint writes `"type": "query"` events for each turn it answers and `"type": "flow"` events beaconed by the widget when client-side flow execution reports an outcome such as a missing selector (see [Case 3 in `map_cases.md`](map_cases.md#case-3-widget-shows-step_not_found-invisible-in-cli--logs)). `spotter-sdk report` and `spotter-sdk eval` read it. Fields are only ever added. Readers ignore fields they don't know, and query-only readers ignore lines that aren't `"type": "query"`.

### Query events (`"type": "query"`)

| Field | Required | Meaning |
|---|---|---|
| `type` | yes | `"query"` |
| `query` | yes | What the user typed |
| `responseType` | yes | `navigate`, `run`, `call`, `offer`, `answer`, `unhandled` or `error` |
| `url` | yes | The page the user was on |
| `role` | no | The role hint the widget sent |
| `ts` | no | ISO 8601 time the answer was sent |
| `latencyMs` | no | Time spent choosing the answer |
| `traceId` | no | Correlation id linking multi-round turns and proxy traces |
| `model` | no | Model identifier that produced the decision |
| `usage` | no | Token usage reported by the model provider |
| `decision` | no | Validated model decision before response translation |
| `message` | no | Assistant text shown to the user |
| `notFound` | no | `true` when the reply fell back to the not-found message |
| `round` | no | Tool-loop turn number (`> 1` for follow-ups after browser tool calls) |
| `toolResults` | no | Outcomes of browser tool calls fed into this turn, as `[{ action, ok, status, error? }]` |
| `routePath` | no | Page a `navigate` goes to, as written in the graph (`/projects/:projectId`) |
| `actionName` | no | Action a `run` or `call` runs, or the click/form action a `navigate` presses |
| `actionArgs` | no | Checked arguments passed to the chosen action |
| `requestUrl` | no | Concrete HTTP URL executed by a `"request"` action (`call` response) |
| `element` | no | Control a `navigate` reveals or presses |
| `offered` | no | Choices of an `offer`, as `[{ routePath?, actionName? }]` |
| `error` | no | Why the model call or the request failed |

### Flow events (`"type": "flow"`)

Emitted when the widget beacons a client-side flow lifecycle failure (such as `flow_step_failed` after `FlowRunner` times out waiting for a selector with no `path` fallback) back to the proxy.

| Field | Required | Meaning |
|---|---|---|
| `type` | yes | `"flow"` |
| `event` | yes | Flow event name (e.g. `"flow_step_failed"`) |
| `url` | yes | The page URL where the flow event occurred |
| `stepIndex` | no | Zero-based index of the step in the flow |
| `totalSteps` | no | Total number of steps in the flow |
| `selector` | no | Selector the widget tried to locate |
| `reason` | no | Why the step failed |
| `message` | no | User-facing message shown by the widget |
| `query` | no | User query that triggered the flow |
| `path` | no | Target navigation path associated with the flow or step |
| `ts` | no | ISO 8601 time the event was recorded |

## Question file

The input to `spotter-sdk eval`: CSV with a header row, JSONL, or a JSON array. One question per row.

| Column | Required | Meaning |
|---|---|---|
| `query` | yes | What the user typed |
| `expect` | no | Expected page: a concrete path, or a pattern whose param names don't have to match the graph's. `none`, `unhandled`, `n/a` or `-` means Spotter should decline |
| `action` | no | Expected action or element id, or `none` |
| `url` | no | The page the user was on |
| `review` | no | `prefilled` marks an answer Spotter wrote that no person has checked. Such rows are not scored |

Scoring:

- An expected page is reached when the reply goes there or offers it as a choice. Offered hits are also counted separately.
- An expected `action` matches a run action, an offered action, or the element a `navigate` reveals, so a row can name a control on a page.
- A decline is expected to be an `answer` or `unhandled`.

An event log is a valid question file: its rows have `query` and `url` and no `expect`.

## Conformance

The `/conformance` directory holds fixtures every SDK must pass. The TypeScript and Python SDKs both test against them.

| Fixture | Pins |
|---|---|
| `graph.json` | The canonical graph |
| `view-cases.json` | The per-request view for a `url` and denied pages, optionally with an inline graph, the expected current page, and the controls (and their `to`) left on pages and surfaces |
| `pathname-cases.json` | How a page URL becomes a path |
| `manifest.json` | The browser action manifest used by the summary fixtures |
| `graph-summary.txt` | The summary of `graph.json` the model reads |
| `summary-cases.json` | More summary cases |
| `agent-prompt.txt` | The routing prompt |
| `decide-cases.json` | How a model reply becomes a decision |
| `respond-cases.json` | How a decision becomes a response |
| `steps-cases.json` | Navigation steps and breadcrumbs |
| `query-cases.json` | How a request body's `history` and `actions` are read |
| `retrieve-cases.json` | Targeted graph slice retrieval (matched pages, controls, surfaces/openers, routes, and runnable actions) |
