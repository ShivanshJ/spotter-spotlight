# Spotter Application Graph and the chat agent

Date: 2026-12-01. Status: agreed. First build: the graph format and the chat agent (this document). Next build: operations that run from a request.

Spotter has two halves. The **analyzer** reads an app and writes the graph. The **runtime** (widget plus endpoint) answers a user's message with one of two outcomes:

- **Go:** "Taking you to Settings → Billing." It navigates there, clicks the tab or opens the dialog that holds the goal, and points at the control.
- **Do:** "Done." It runs an operation from wherever the user is, without visiting its page.

The graph is the contract between the halves and the thing other people build on.

## The agent

The widget is a chat. Each message gets one model call, given the graph and the last few turns. Every reply is a message, never a dead end.

| User types | Agent |
|---|---|
| "billing", "take me to billing", "where do I pay?" | **Go.** "Taking you to Settings → Billing." It navigates, clicks the tab or dialog opener that reveals the goal, and highlights the control |
| "change to dark mode" (a runnable operation exists, intent is clear) | **Do.** Runs it and says "Done.", or the operation's own message. Operations marked `confirm` ask first: "Change to dark mode?" [Yes] [No] |
| "log out" (a control whose click is the action, intent is clear) | **Do.** Presses the real control for the user and says "Log out of your account." No question first, unless the action is marked `confirm` |
| "dark mode" (ambiguous) | **Choose.** "1. Change to dark mode  2. Open Appearance settings". "1", the label, or a click runs that choice straight away. Choosing is the confirmation |
| "dark mode" when the app has nothing like it | **Say.** "This app doesn't have a dark mode setting." It names the closest thing it does have, as a choice when there is one |
| Not about using the app | **Off topic.** Goes to `onUnhandled` when the host set it. Otherwise one line on what Spotter can do |

**Replies to an offer are resolved in the widget, without asking the model again.** A choice can't misfire, and nothing goes over the network. "1".."n" picks by number. The exact label picks by label. When only one choice is offered, yes words (yes, y, yeah, yep, sure, ok, okay, confirm, do it, go ahead) pick it. No words (no, n, nope, cancel, stop, never mind, nevermind) cancel any offer, and the reply is "OK." Any other text is a new message to the model.

**When something can't run, the agent goes there instead.** If the model picks an operation that has no implementation, the endpoint turns it into a Go to the operation's `page` and `element`, when those are set.

## The graph file

The file is `spotter.config.json`, with `"version": "1"`. This is the first published format: there is nothing to migrate from. A config written by a pre-release of spotter-sdk (it has `routes`) is rejected with a message to re-run `analyze`.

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
        { "id": "billing_link", "label": "Billing", "role": "link", "selector": "a[href=\"/settings/billing\"]", "to": "/settings/billing" },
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

Readers ignore fields they don't know, and keep them when they read and write the file. `x-*` fields are reserved for extensions. An unsupported `version` fails with "Unsupported graph version <v>", where `<v>` is the value as compact JSON (`1`, `"2"`), or `(none)` when it is missing. A file with a top-level `routes` (written by a pre-release) fails with "This config was written by a pre-release of spotter-sdk. Re-run `spotter-sdk analyze` to regenerate it."

**Identifiers and paths.** Element and surface `id`, `opens`, action `name` and `element`, param names and `required` entries are identifiers: letters, digits and `_` (`[A-Za-z0-9_]+`). The analyzer writes them in snake_case. `role` is lowercase letters. Page `path` and `parent`, element `to`, action `page`, and `on` entries are paths: `/` alone, or `/` followed by anything but another `/`, with no backslash, `"`, space, control character or DEL (`^/([^/\\\x00-\x20"\x7f][^\\\x00-\x20"\x7f]*)?$`). So `//host`, `/\host` and `javascript:` are rejected, because a browser reads the first two as another site. Paths filled from the current URL are checked against the same rule, and a page or `to` whose filled path fails it is left out. A `parent` cycle fails with "Parent cycle: /a → /b → /a". An action with `"run": "click"` and no `element` fails with `Action <name>: run "click" needs an element` (`run "form"` for a form action), and a form action param with no `element` fails with `Action <name>: param <param> needs an element`. Everything else is free text.

### Page

| Field | Required | Meaning |
|---|---|---|
| `path` | yes | URL path. Params (`/projects/:projectId`, optional `:lang?`) and a trailing splat (`/docs/*`). Filled from the current page; see "The per-request view" |
| `title` | no | Page name, used in breadcrumbs. Default: the last static path segment, capitalized, with `-` and `_` as spaces; `Home` for `/` |
| `description` | no | What the page is for, in users' words. What the model matches against |
| `keywords` | no | Words users type that the description lacks ("pay", "upgrade") |
| `parent` | no | Breadcrumb parent's path |
| `elements` | no | Controls on this page |
| `hidden` | no | `true`: never offered (interstitials, API and resource routes, test pages) |
| `hiddenReason` | no | Why it is hidden. Informational |
| `source` | no | `{ "file": "<path relative to the project>" }`. Informational |

### Element

A control the user can see, on a page or in a surface.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Identifier, unique within its page or surface |
| `label` | yes | Visible text or accessible name. What the model sees |
| `role` | no | `button`, `link`, `menuitem`, `tab`, `switch`, `checkbox`, `textbox`, `combobox`, or any ARIA role |
| `selector` | no | CSS (`[data-testid="x"]`, `#x`) or a role selector `role=<role>[name="<label>"]`, matched by ARIA role and accessible name. Default: `role=<role>[name="<label>"]`. With no role, the element can't be located |
| `description` | no | What the control lets the user do ("Upgrade or downgrade the subscription plan") |
| `to` | no | Path the control navigates to. A real navigation edge |
| `opens` | no | Id of the surface the control opens (menu, drawer) |
| `reveals` | no | `true` when clicking it shows more UI (a dialog, a panel) rather than changing data |

**Which elements Spotter clicks.** On the way to a goal, and for the goal element itself, Spotter clicks elements whose role is `tab` or `link`, or that have `to`, `opens` or `reveals`. Any other goal element is only highlighted. A "Delete" button is never pressed for the user.

### Surface

UI that many pages share: the app shell, a user menu, a drawer.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Identifier |
| `description` | no | Where it appears and what it holds |
| `on` | no | Pages where it is present. An entry matches a page whose pattern equals it, or a page under a splat entry (`/settings/*`). When `on` is set, it alone decides. Without `on`: every page, except a surface that some element in the graph `opens` (even on a page this user can't see), which is present only where that opener is |
| `source` | no | `{ "file": "<path relative to the project>" }`: the component the analyzer made it from. Readers ignore it; the analyzer manages a surface that has it |
| `elements` | yes | As above |

An element is looked up by `id` among the target page's elements first, then the elements of the surfaces present on that page.

### Action (operation)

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
| `run` | no | `"click"`: pressing `element` is the action, and `element` is then required. `"form"`: filling each param's `element`, then pressing `element` (the submit control); `element` and every param's `element` are then required. Other values are kept (forward compatible) but not run |

**Implementations.** In this build, an action runs if the page registers a browser implementation with the same name (`Spotter.action`, below), or if it has `"run": "click"` and the user can reach its control. Without `page`, the control is in a surface, and the action needs an element id only one surface uses (ids are unique only within a page or surface): reachable when its id, looked up from the current page, finds it in that surface, present there (a page control with the same id shadows it). A surface with no `on` that an element opens (a dialog) is shown only through its opener, so when the user's page doesn't reach its control, the action is still runnable when some page in the view does: it goes first to the first such page, then opens the dialog and presses the control. Otherwise the action is left out. With `page`, it is that page's control, reachable when the page is in the view and has it; it is pressed in place when the current page finds the same control (same surface, or the user is on that page), otherwise after going to the page. A control with the same id on another page is never pressed for it. A `"run": "form"` action is a click action whose press is preceded by filling fields: it is reachable, and pressed, by the same rules, through its submit control. Its fields sit in the same place as the submit (one page, or one surface); a form in a dialog lives in a surface with no `on`, opened by an element with `opens`. Fields have the roles `textbox`, `combobox`, `checkbox` or `spinbutton`, and a `"boolean"` param checks or unchecks a checkbox. A registered implementation wins over the click. The next build adds `request` (the HTTP request the UI would make, sent from the browser with the user's session) and server actions. Any other file action is never offered as Do. It still helps the agent Go to its `page` and `element`.

### The per-request view

Each request is answered from a view of the graph built for that user and their current URL. The view is the only thing the model sees and the only thing replies are checked against.

- **The current path.** It is read from the URL by one explicit rule that both SDKs share (pinned by `conformance/pathname-cases.json`). If the fragment starts with `/`, the path is the fragment up to `?`. Otherwise it is the part before `#` and `?`, with any `scheme://host` removed, or `/` when nothing remains. Trailing slashes are trimmed except for the root. A result that fails the path rule is empty. Browsers send already-normalized URLs, so there is no percent-encoding and no dot resolution.
- **Which pages.** Hidden pages are left out. The host's `allow` filter, if set, receives each page as written in the file (with its pattern path, before filling) and can drop it.
- **Filling params.** A page with params is filled from the current URL: on `/projects/42/settings`, `/projects/:projectId` becomes `/projects/42`. A page whose params can't all be filled is left out. A control's `to` that can't be filled loses its `to`. Surface controls are filled the same way.
- **One page per path.** When two pages fill to the same path, the first in file order is kept, and a static page always wins over a filled dynamic one, even when the static page is hidden or filtered out (it is never replaced by a dynamic page the user may not be meant to reach).
- **Links to pages the user can't see.** A control on a view page or a surface whose `to` (as written, before filling) resolves, by exact path or most specific match, to a page the user can't see (hidden or filtered out) is left out, so an "Admin" sidebar link never reaches a non-admin's prompt. `/projects/42` resolves to a hidden `/projects/:projectId`, but `/projects/new` resolves to its own static page. A control that also `opens` a surface stays, without `to`, so the surface keeps its opener. A `to` that matches no page is kept; a hidden splat page like `/*` matches everything, so it drops those links too. Navigation loses nothing: steps only lead to view pages.
- **Parents.** A `parent` that isn't in the view is dropped, so breadcrumbs and `[in: …]` only name reachable pages.
- **Opened surfaces.** Which surfaces some element `opens` is worked out on the full graph, so a surface whose opener sits on a page this user can't see is not mistaken for one present on every page.
- **The current page.** The page the user is on is found in the full graph, even when it is hidden or filtered out, because navigation starts from it: its controls and surfaces count as the first step. Its links to pages the user can't see are left out like any other page's. With no matching page, it is a bare page at the URL's path; with no URL, the path is empty.

## Browser actions (the hackable part)

```ts
Spotter.init({ proxyUrl: '/api/spotter' })

Spotter.action({
  name: 'change_theme',
  description: 'Change the application theme',
  params: { theme: { enum: ['light', 'dark'] } },
  required: ['theme'],
  execute: async ({ theme }) => { setTheme(theme); return `Switched to ${theme} mode.` },
})
```

- **Manifest.** With each message, the widget sends a manifest of its registered actions: `name`, `description`, `params`, `required`, `confirm`. Never `execute`.
- **Precedence.** A registered action with the same name as a file action takes the file's `description`, `keywords`, `page` and `element` when the file sets them, so wording can be tuned without code. It asks first when either the file or the code sets `confirm`. A repeated registration replaces the earlier one.
- **Return value.** `execute` may return a string, shown as the reply. Otherwise the reply is "Done." If it throws, the reply is "That didn't work: <message>".
- **Trust.** The manifest only affects that user's own session. Browser actions run as the user, like a click would.

## What the model sees

The system message is the routing prompt plus the summary of the per-request view. The last turns of the conversation follow as user and assistant messages (at most 6), then the new message.

```
User is on: /settings "Settings"

Pages:
  - /settings: "Settings" Account settings hub
  - /settings/billing: "Billing" Change your plan, update your card and download past invoices (also: pay, upgrade, subscription) [in: /settings]
      controls: change_plan "Change plan" (button): Upgrade or downgrade the subscription plan; invoices_tab "Invoices" (tab)

Shared controls:
  app_shell (every page):
      controls: billing_link "Billing" (link → /settings/billing); account "Account" (button, opens account_menu)
  account_menu:
      controls: log_out "Log out" (menuitem)

Actions:
  - change_theme(theme: "light" | "dark"): Change the application theme [in the UI: /settings/appearance]
```

- **Only what the user can reach.**
  - Pages are listed in config order, and each lists at most 40 controls (a surface too), then `+N more`. A control that a listed click action presses (its `element`, on the page or surface where the action resolves for this request) is never cut: when a list is cut, those controls come first, then the rest in file order up to 40. A list that fits keeps file order.
  - `[in: <parent>]` appears only when the parent is in the view, and `→ <path>` only when the target is.
  - A surface is listed only when it is present on at least one page in the view. Its header says `(every page)` when it is on all of them, `(on <paths>)` with up to 5 view paths, or `(on N pages)`. A surface with no `on` that some element opens has no header note: it is shown where its opener is.
  - `[in the UI: <path>]` names the action page's path in the view, and is left out when that page isn't in the view.
- `User is on:` opens the map (after the `App:` line, when there is one) with the current page's concrete path and, when that page is in the view, its title. A hidden, filtered or unknown page shows the path only. With no URL, the line is left out.
- **Free text is made safe.** Titles, labels, descriptions, keywords and messages have runs of spaces, tabs and newlines collapsed to one space. Titles and labels are written as JSON strings (`"Say \"hi\""`).
- `Actions:` lists only runnable actions: registered in the browser (manifest order), then click and form actions the user can reach (file order; a form action shows its params). A name in both is the registered one. With none, it reads `Actions:\n  (none)`.
- **Prompt rule.** When the user asks for the change itself and the action is listed ("log out", "mark everything read"), the model uses `do`, even when its control is on their page. A question about where something is means `go`; a bare setting name ("dark mode") is ambiguous: `choose`. The in-place `go` rule is for finding a control on the user's page. When the user gives values for an action's params ("add a rule for CPU above 80 called High CPU"), the model uses `do` with only those values, and Spotter asks for a missing required one; a request with no values for a form ("add rule") stays a `go` to the control that opens it.
- A param that isn't required is written `name?`.

The model returns a JSON object, one of:

| Output | Meaning |
|---|---|
| `{"type":"go","page":"<path>"}` | Take the user to a page |
| `{"type":"go","page":"<path>","element":"<control id>"}` | Take the user there and reveal or point at a control |
| `{"type":"do","action":"<name>","args":{...}}` | Run an action |
| `{"type":"choose","message":"...","choices":[...]}` | 2 to 4 go or do objects, each with a `label`. Also used with 1 choice to offer the closest match after saying something doesn't exist |
| `{"type":"say","message":"..."}` | Nothing matches, or one detail is missing. Name the closest thing the app has |
| `{"type":"off_topic"}` | Not about using this app |

The endpoint validates every output against the view: unknown pages, controls and actions are dropped. A `choose` left with no valid choices becomes a `say`. An unknown `go` or `do` becomes "I couldn't find that in this app."

## Responses (endpoint → widget)

| `type` | Fields | Widget |
|---|---|---|
| `navigate` | `message`, `steps`, `path`, `breadcrumb` | Shows the message, runs the steps |
| `run` | `action`, `args` | Runs the browser action, shows its result |
| `offer` | `message`, `choices: [{ label, reply }]` (`reply` is a `navigate` or `run` response) | Shows the message and numbered choice buttons, and remembers the offer |
| `answer` | `message` | Shows the message |
| `unhandled` | `query`, `message` | Calls `onUnhandled(query)` if set, otherwise shows the message |
| `error` | `message` | "Something went wrong. Please try again." |

- A `do` on an action with `confirm` becomes an `offer` with one choice, labeled "Yes", and the message "<description>?".
- A `do` on a non-runnable action becomes a `navigate` to its `page` and `element` when those are set. Otherwise it is "I couldn't find that in this app."
- A `do` on a click action (no registered action of that name) becomes a `navigate` that presses its control: in place when the current page finds the same control (opener chain, then the control), otherwise the steps to `page`, then the opener chain and the control. The control's step is `"interactionType": "press"`. The message is the description with a full stop, unless it ends with `.`, `!` or `?`: "Log out of your account." Args are ignored. `actionName` and `element` are set, and `routePath` is the page the steps end on (the current page's pattern in place, left out when that page isn't in the view). With `confirm`, the Yes choice of the offer carries the `navigate`. In a `choose` it resolves the same way, and is not a repeat of a plain `go` to the same control.
- A `do` on a form action resolves like a click action once its args are checked (a missing required arg is asked for). Between the opener chain and the press of the submit control come fill steps, `"interactionType": "fill"` with the checked `value`, one per given arg in `params` order. A field not found where the submit is makes it "I couldn't find that in this app."
- A `go` with an `element` is shown in place when the same control is on the user's page: if a control with the same selector is found on the current page (its own elements, then the surfaces present on it), and that page is in the view, the `go` targets the current page and reveals that control there. A control with `to`, on either page, is never shown in place (clicking it leaves the page), nor is one whose id finds a different control on the current page. The message is "Here it is: <label>.", the steps only reveal the control, `routePath` and `element` name the current page and its control, and a choice without a label is labeled with the control's label. So a control copied onto several pages never sends the user away from the copy on screen.
- Args are checked against `params`: unknown names are dropped, enum values must match, numbers and booleans are coerced from strings. A missing required arg becomes `answer`: "What <param> should I use?"

## Navigation steps

To reach page P from the current page C, optionally revealing element E:

1. If C is P, there are no page steps.
2. **Direct control.** Find an element with `to: P` on C or in a surface present on C. C counts even when it is a page the user can't be sent to, such as a hidden one. If it sits in a surface, click that surface's opener first, and if the opener is itself in a surface, its opener before that, outermost first. Then click the element. When several controls reach P, the first in lookup order wins: C's own elements in file order, then the surfaces present on C in file order.
3. **Parent chain.** Otherwise, the steps to reach P's `parent` (when it is a page in the view), then a link step to P. The chain stops after 3 parents.
4. A link step is `a[href="<path>"]`. Steps that lead to a page carry that page's `path`: link steps, controls with `to`, and the openers in front of such a control. If a step's element isn't on the page, the widget changes the URL to `path` directly, but only when `path` passes the path rule. A step whose `path` is the current page is skipped.
5. **Reveal E.** If E is in a surface, click its opener chain first, outermost first, as in step 2. E itself is clicked when it is clickable (see [Element](#element)), otherwise highlighted. Reveal steps carry no `path`, even when E has `to`. An element with no selector and no role can't be located, so it is treated as unknown.
6. **No repeated click.** When E has the same selector as the last page step (E is the control that leads to P), the page steps already clicked it, so E's own steps (its openers and E) are left out. The last page step stays, with its `path`.

**Press steps.** The control of a click action is pressed: its step has `"interactionType": "press"`, which the widget clicks in every mode, because the user asked for the action. Opener steps keep their type. When the control is the last step to its page (as in step 6), that step becomes the press step and keeps its `path`.

**Fill steps.** A form action's fields are filled just before its submit is pressed. The widget sets a text, number or textarea value through the native value setter and dispatches `input` and `change` (so React and Vue see it), picks the select option whose text or value matches (ignoring case), and clicks a checkbox only when its checked state differs from the boolean value. A missing field fails the flow, as a missing element does.

The message is "Taking you to <breadcrumb>.", or on C itself "Here it is: <label>." (or "You're already on <title>." with no E). The breadcrumb is the titles of up to 2 parents, then P's title, joined with " → ".

**Widget modes.** The default mode becomes `auto`: Spotter clicks the steps for the user. `guided` highlights each step and waits for the user's click. Press and fill steps are done by Spotter in both modes. In both modes, a highlight-only goal ends the flow with the highlight showing.

## Analyzer

- **Elements.** Each control becomes an element with `id` (snake_case), `label`, `role` and `selector`.
- **Links.** `<Link to>`, `<NavLink to>`, `<a href>`, `<RouterLink to>`, `<router-link to>` with a static path starting with `/` become `role: "link"` elements with `to`. A labelled link gets the role selector `role=link[name="<label>"]`, which survives a router basename and hash routing. A link with no label falls back to `a[href="<href>"]`. Handlers calling `navigate('/x')`, `router.push('/x')`, `history.push('/x')` or a bare `push('/x')` add `to` to the control. Template paths (`` `/users/${id}` ``) never produce a `to`.
- **Reveals.** A tag ending in `DialogTrigger`, `ModalTrigger`, `SheetTrigger`, `PopoverTrigger`, `DrawerTrigger` or `MenuTrigger`, or an `onClick` that calls `set...Open(true)`, `set...Show(true)`, `set...Visible(true)` or `setIs...Open(true)`, sets `reveals: true`.
- **The app shell.** Components imported by most pages (the existing threshold) are scanned once into the `app_shell` surface. `on` lists the pages that import them, and is left out when that is every page. Their controls no longer repeat on each page.
- **Shared surfaces.** Components imported (directly or through another component, as the shell counts them) by 2 or more pages, but below the shell threshold, are grouped by the exact set of pages that import them. Each group with controls becomes one surface: `id` is the snake_case name of the group's file with the most controls (ties go to the first path; an `index` file takes its folder's name), made unique against the other surface ids (`app_shell` included); `on` lists the pages; `source.file` names that file; `elements` are the group's controls. Their controls are left out of those pages' own elements. Each shared surface gets one model call, like the shell, for its `description` (a few words on what the area is), control descriptions and click actions. A prior description wins; without one, the model's is used, else "Shared controls" (the shell falls back to "Shared navigation and menus"); their click actions have no `page`, and one is skipped when another surface uses the same element id.
- **Fields.** `<input>` (text, email, search, tel, url, number, checkbox), `<textarea>`, `<select>` and components whose tag ends in `Input`, `Field`, `Select` or `Checkbox` become elements with the role `textbox`, `spinbutton`, `checkbox` or `combobox`. The label is, in this order, `aria-label`, the wrapping `<label>`'s text (without the field inside it) or the `<label htmlFor>` naming the field's id, the `label` prop, `placeholder`, then `name`; the widget reads a field's accessible name in the same order. The selector is a test id, `[aria-label]` or `#id` when there is one, else a role selector on the label, else `[name="..."]`. The analyzer also notes `required` and a `<select>`'s option texts.
- **Forms.** A file whose controls hold fields and exactly one submit button (`type="submit"`, or an untyped `<button>` in a file with a `<form>`) is a form. A file with several submit buttons is left out.
- **Dialogs.** A form file that another file renders as `{x && <Form />}`, or with an `open`, `isOpen`, `show` or `visible` prop of `{x}`, where a control's handler calls `setX(true)`, is a dialog. The tag is matched to the file's component name (its file name, or its folder's for an `index` file). Its controls are left out of every page and shared surface and written as a surface of their own: `id` from the file's name (`RuleDialog.tsx` is `rule_dialog`), no `on`, `source.file` naming the file; the opener gets `opens`. It gets one model call, like a shared surface, and is matched on re-runs the same way.
- **Form actions.** The page or surface call lists its forms (submit id, then field ids with their options and `required`), and the model returns `forms: [{ submit, name, description, params: { "<field id>": { param, description } } }]` for forms users would ask for by giving values. Each becomes a `"run": "form"` action: `element` is the submit, params follow the form's field order with `type` from the role (`spinbutton` is `number`, `checkbox` is `boolean`, else `string`), `enum` from the options and `element` the field; `required` lists the required fields. Fields the model didn't list are left out, and a form without a model gets no action. `page` is the form's page, and none for a surface (a dialog included: the runtime goes to a page that opens it). Naming, skipping and keeping prior actions follow the click action rules; the submit control is never also a click action.
- **With a key,** the model writes `title`, `description`, `keywords` (up to 6), `hidden` with a reason, and descriptions for up to 8 key controls by id. It can also mark a control `reveals: true` when clicking it only shows more UI on the page. This only adds `reveals`; it never removes one the extractor set.
- **Without a key,** the description is "<title>: <first 5 labels>" when the page has labels, instead of "<Path> page". `hidden` comes from the rules.
- **Keeping edits on re-run.** An existing file that doesn't parse is replaced, with a warning. Otherwise:
  - A page whose description is generated (the placeholder, or the label summary rebuilt from that page's own title and elements in the existing file) is unreviewed and refreshed.
  - A reviewed page keeps `title`, `description`, `keywords`, `hidden`, `hiddenReason` and `parent`.
  - `hidden: false` is always kept.
  - A prior `reveals: false` always wins, so a wrong mark stays undone. A prior `reveals: true` is kept only on a reviewed page or on a surface the analyzer writes (`app_shell`, shared surfaces), which keeps its prior marks as it keeps its description. Otherwise the scan decides.
  - Elements are rebuilt from the scan, but a prior element description always wins over a generated one, and a prior element whose id the scan doesn't produce is kept as written, after the scanned ones, and listed in the output, since it may be hand-added or a removed control (telling them apart needs the three-way merge in "Later builds").
  - Unknown and `x-*` fields are kept on the graph, pages, elements and the surfaces the analyzer writes. Keys are written in the schema's order.
  - A shared surface is matched to its prior self by `source.file`, then by id, and keeps its id, description and hand-set fields; `on`, `source` and elements come from the scan. A prior shared surface whose component no longer forms a group is dropped.
  - A prior page element whose selector a surface on that page now has (a control an earlier run copied onto the page) is dropped from the page.
  - A prior click action with a `page` whose control is now in a surface is kept as written (it still finds the control through the page's surfaces) and listed in the output. It never blocks the surface's own action.
  - A description the model wrote counts as reviewed on the next run, so re-running with a key doesn't overwrite it.
  - `actions`, `app` and hand-written surfaces (no `source.file`, other than `app_shell`) are kept as written.


## Event log and eval

- `responseType` gains `run` and `offer`. `actionName` is set for `run`. `element` (new, optional) is the control a `navigate` reveals. `offered` (new, optional) lists the offer's choices as `{ routePath?, actionName? }`.
- **Matching an expected page.** `eval` counts it as reached when the reply goes there or offers it as a choice.
- **Matching an expected action.** The question file's `action` column matches a run action, an offered action, or the revealed `element`, so a question file can name a control on a page.
- **Offered hits** are also counted separately.
- **Declines.** A decline is expected to be an `answer` or `unhandled`.

## Later builds

1. **Operations that run from a request.** `request` on actions, from HTML forms (submitted in the background with the user's session, CSRF and hidden fields read from the form's page), API calls traced in handlers, and OpenAPI. Server actions in `createSpotterProxy({ actions })`.
2. **Open format.** A published JSON Schema, an adapter interface (with the built-in analyzers refactored onto it), semantics packs, an authoring guide.
3. **Three-way merge** against a committed `.spotter/graph.base.json`, replacing the re-run rules.
4. **Crawler** for apps without a supported frontend (legacy, server-rendered), and records ("open invoice 1042").
