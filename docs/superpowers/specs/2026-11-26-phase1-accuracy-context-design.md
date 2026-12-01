# Phase 1: prove accuracy, use page context, respect the user

Date: 2026-11-26. Status: built.

Phase 1 is **the generated app map plus navigation**: the open graph (`spotter.config.json`) generated from code, and an agent that takes users to the right page and control. Executed actions, answers from docs, and Cloud come later. These five pieces make Phase 1 sellable to a design partner.

## What we had already thought about

| Item | Before this | Gap |
|---|---|---|
| Accuracy check | Roadmap: a live eval harness that connects to any running site (later) | Partners need a number now. `eval` scores their questions against the config, and the live harness comes later |
| `:id` routes | Hidden by rule ("needs a record id") | Detail pages and everything under them are invisible, e.g. project settings |
| Per-user routes | `role` field, shown to the LLM but never applied. `authorize` hook on the roadmap | No way for the host to say "this user can't see /admin" |
| i18n | Known limitation: `t('save')` labels yield no selector | Most real SaaS apps translate every button |
| Report | "Later": `spotter report` | No event log at all yet, only a callback |

## One shared core

The endpoint, `dev` and `eval` must answer a question the same way, or the eval number means nothing. `src/proxy/answer.ts` holds that path:

1. **View.** Build the per-request view of the graph from the config, the routes the host lets this user see (`routeFilter`), and the routes the current URL can fill (`:id`). The view has the same shape as a config, so the summary, route lookup and step building stay unchanged.
2. **Route.** Summarize the view, ask the model (temperature 0), and resolve its answer against the view.
3. **Respond.** Return the response plus what was decided (`routePath`, `actionName`, `error`, latency) for the event log.

Python mirrors the view logic. The shared conformance fixtures pin it.

## 1. `spotter-sdk eval <questions>`

Input is CSV or JSONL with one question per row:

| Column | Required | Meaning |
|---|---|---|
| `query` | yes | What the user typed |
| `expect` | no | The page it should go to: a path (`/settings/billing`, `/projects/42/settings` or the pattern `/projects/:projectId/settings`), or `none` when Spotter should decline |
| `action` | no | The page action it should pick, e.g. `change_plan` |
| `url` | no | The page the user was on, which fills `:id` |

An NDJSON event log (below) is also valid input, so real questions flow straight from production into the eval.

- **Labeled rows are scored:**
  - page accuracy (in-scope rows), action accuracy (rows with `action`), decline accuracy (`none` rows)
  - overall accuracy, unhandled rate, and every miss with expected vs. got
- **Unlabeled rows are bootstrapped.** Spotter answers them and writes `<file>.review.csv` with its answers prefilled in `expect`/`action` and marked `prefilled` in a `review` column. Prefilled rows are never scored. The partner corrects that file, clears `review`, and re-runs it. Correcting 100 answers takes minutes, while labeling from scratch takes an hour. The risk is anchoring, and the docs say to check each row.
- **Flags:**
  - `--json` and `--out results.json` for sharing
  - `--min 0.8` exits non-zero below that accuracy, so it can gate CI
  - `--concurrency`
- **Out of scope:** checking that selectors resolve in a real browser. That belongs to the eval harness, a later, separate tool that connects to any running site. `routeFilter` can't run here either, since it is host code.

## 2. `:id` from the current page

Dynamic routes stop being hidden by rule. Only splat (`*`) routes stay hidden. At request time, a route with params is offered only when every param can be filled from the current URL:

1. **By name:** the current path matches a config route, e.g. `/projects/:projectId`, and its params are reused.
2. **By position:** `/projects/:projectId/settings` fills `:projectId` from `/projects/42/tasks`, because the static segments before the param match. At least one static segment must precede the param, so `/:slug/x` never grabs an arbitrary first segment.

Filled routes appear in the summary with concrete paths (`/projects/42/settings`), so the model returns a real URL. Their `reachableFrom` parents are filled the same way, or dropped. Routes that can't be filled are left out, as before. Searching for records ("open project Apollo") waits.

- **Hash routers:** a `#/path` hash is used as the path.
- **Analyze:** the page prompt tells the model the page is for one record, so descriptions read "this project's settings".
- **Old configs:** routes hidden by the old rule (identified by its exact note) are un-hidden on re-run.

## 3. `routeFilter` on the endpoint

```ts
createSpotterProxy({ config, llm, routeFilter: (route, req) => !route.path.startsWith('/admin') || req.user?.isAdmin })
```

The filter goes on the endpoint, not in `init`:

- The endpoint already knows who the user is, because the host's auth middleware ran.
- The prompt is built there.
- A client-side list would be visible and editable in the browser.

How it behaves:

- **It isn't security.** The app's own auth still guards pages, and Spotter enforces nothing. It keeps the agent from offering pages the user can't use.
- **It sees pattern paths** (`/projects/:projectId`), which is what hosts write rules against.
- **It applies before the model sees anything.** A hidden route can't be chosen, and steps never pass through a hidden parent.
- **If the filter throws,** the request returns `error`, failing closed.
- **Python:** `create_spotter_proxy(route_filter=...)`. The FastAPI router passes the `Request` through.

## 4. Translated labels

`analyze` finds locale files and reads the default locale (`en`, or `--locale`). It looks under `locales/`, `lang/`, `i18n/`, `translations/` and `messages/`, either one file per locale (`en.json`) or a folder per locale with namespace files (`en/billing.json`).

When a control's text or `aria-label` is one translation call, it is resolved. Supported calls: `t('key')`, `i18n.t`, `$t` (Vue), `intl.formatMessage({ id })`, `<FormattedMessage id>` and `<Trans i18nKey>`. Namespaces come from `useTranslation('ns')`, `useTranslations('Ns')` or `ns:key`.

- **Locale caveat:** role selectors built from translations match only when the page is in that locale. A `data-testid` stays the right fix for multilingual users.

## 5. Event log and `spotter-sdk report`

- **The event log:**
  - Events gain `ts`, `routePath`, `actionName` and `latencyMs`. These are additive.
  - `createNdjsonLogger(file)` (Node) and `ndjson_logger(path)` (Python) are ready-made `onAnalytics` handlers.
  - `spotter-sdk dev --log <file>` writes the same format.
- **The report:** `spotter-sdk report <log.ndjson> [--config spotter.config.json] [--out spotter-report.html]` writes one static HTML file with no scripts. It contains:
  - totals and the navigated, unhandled and error rates
  - unhandled questions grouped and counted
  - top destinations and actions
  - model errors
  - daily volume and latency
  - with `--config`, pages nobody reached
- **What it doesn't do:** no dashboard, no server, no Cloud.

## Does this need a standard?

Yes, a small one. Spotter Cloud sells against an open, documented format. A standards body or an RFC would be premature before three partners. What we keep:

1. **Graph format v1.3** (`docs/graph-format.md`): the runtime contract for params, and `routeFilter` semantics. The format is unchanged, so v1.2 files are valid.
2. **Question file and event log formats,** documented next to it. The event log is what `report` and `eval` exchange.
3. **Conformance fixtures** for the view (fill and filter), so the Node and Python endpoints can't drift.

A JSON Schema for editor validation can follow once the format stops moving.
