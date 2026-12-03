# Roadmap: a tool layer for any website

Date: 2026-12-02. Goal: a chatbot that understands intent and acts on the user's behalf. `analyze` learns what the app can do; the agent uses that as its tools.

Rules for every task:
- Clean code (small functions, clear names, why-comments, ≤3 params), but no micro-files: add to a cohesive existing file before creating a new one.
- Every feature is simulated end to end (see Phase 1, Task 4) as well as unit-tested. TypeScript and Python stay identical wherever the agent runtime changes (conformance cases).
- Don't touch `monorepo/webui`.

## Phase 1: Act by click (branch `feat/act-by-click`)

Plan: `2026-12-02-act-by-click.md`. Task 1 (format and runtime) is done.

- **Task 2, widget press steps:** as in that plan.
- **Task 3, analyzer:** as in that plan.
- **Task 4, end-to-end simulation harness.** A small demo app and a test that runs the real pipeline: `analyze` → config → proxy → widget, in happy-dom.
  - `src/simulation/demo-app/`: a React Router source tree that `analyze` can read. It has:
    - an app shell with a user menu holding "Log out" (handler calls `api.logout()`);
    - a left nav imported by exactly two pages (`/metrics`, `/ultrawatch`) with "Add Rule" opening a modal;
    - `/notifications` with "Mark all as read" (calls an API);
    - `/settings/billing`;
    - an `/admin` page.
  - Runtime DOM: one HTML fixture per route, with the same labels, where handlers record what happened (calls, opened modals) on a log the test reads. Keep fixtures small and in one file if possible.
  - **Scripted LLMs:** a fake `ChatClient` for `analyze`'s enrich calls (canned JSON per route, as a model would answer) and one for the agent (question → decision JSON). The agent fake asserts the prompt contains what the decision needs (the action or control is listed), so prompt building is tested too.
  - The test drives the widget: it types a question and asserts the outcome. It covers:
    - "log out" calls logout with no navigation;
    - "add rule" on `/ultrawatch` opens the modal in place;
    - "billing" navigates;
    - "mark all as read" from another page navigates and then presses;
    - a non-admin never sees `/admin` in the prompt (`routeFilter`).
  - **Live mode (optional):** a documented command that runs the same scenarios against a real model with `spotter-sdk eval` (reuse the eval command and its questions format). It needs an API key and is not run in CI.
  - Add `src/simulation/**` to the happy-dom vitest project.

## Phase 2: Small fixes (branch `fix/analyzer-surfaces`)

- **Task 5, shared components below the shell threshold become surfaces.** Today a component imported by 2+ pages but fewer than the app-shell threshold is copied onto each page (the webui "Add Rule" bug).
  - Group shared files by the exact set of pages that import them; each group with controls becomes one surface.
    - `id`: snake_case of its main component file name, made unique.
    - `on`: those pages.
    - `source: { file }`.
  - Their controls are left out of those pages.
  - The writer manages analyzer surfaces (those with `source.file`) the way it manages `app_shell`: it keeps reviewed descriptions and hand-set fields, and keeps hand-written surfaces as written.
  - The simulation's left nav must become one surface.
- **Task 6, no repeated step.** A `go` to a page whose element is the very control that leads there (or any consecutive repeat of a selector) clicks it twice. When the goal has the selector of the last page step, drop the goal's own steps (openers and control) and keep that page step with its `path`, as a press when the goal is one. TS + Python + conformance; existing expected outputs change.
- **Task 7, controls cut from the prompt.**
  - Raise `MAX_CONTROLS` to 40.
  - Never cut a control that a runnable action references.
  - Order, when a list is cut: kept controls first, then the rest in file order, then "+N more". A list that fits keeps file order.
  - TS + Python + conformance.

## Phase 3: Fill and submit forms

A form becomes an action whose params are its fields: "add a rule for CPU > 80" opens the form, fills it and submits it. Detailed plan written when Phase 2 lands. Key decisions:
- `analyze` extracts fields: label, name, type, options, required.
- Runtime steps gain `fill`. Submit is a `press`.
- Missing required values are asked for (`say`).

## Phase 4: Act by request, and search

Actions that run the app's own API call with the user's session; read-only ones (search, list, counts) answer data questions and find records (`/projects/:id` by name). Detailed plan written when Phase 3 lands. Key decisions:
- `request` on actions: method, URL template, body from params.
- Traced from click handlers and API clients by `analyze`, or declared by the developer.
- Read-only requests can run without the UI.

## Phase 5: Agent loop

Replace the single call with a bounded tool loop over Phases 1–4: search the map, inspect a page, search the app, act, observe the result the widget reports back. The single call stays as the fast path. Detailed plan written when Phase 4 lands.
