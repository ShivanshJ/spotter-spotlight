# Fill and submit forms

Date: 2026-12-03. Branch: `feat/fill-forms`. Phase 3 of `2026-12-02-roadmap-tool-layer.md`.

## Goal

"Add a rule for CPU above 80 called High CPU" opens the rule dialog, fills it and submits it. A form becomes an action whose params are its fields. The widget types into the real inputs and presses the real submit button, so the app's own validation and API calls do the work.

## Rules for this phase

- Readable over clever. No speculative options, no dead code. Add to existing cohesive files; a new file only when nothing fits.
- Tests: one per behaviour. The simulation and conformance cases carry most of the weight; unit tests only for logic they don't reach.
- TypeScript and Python stay identical (conformance cases).

## Format

Reuse what exists: `params`, `required`, `element`, opener chains through `opens`.

```json
{
  "name": "add_rule",
  "description": "Add an alert rule",
  "element": "create_rule_button",
  "run": "form",
  "params": {
    "name": { "type": "string", "description": "Rule name", "element": "name_input" },
    "metric": { "type": "string", "enum": ["CPU", "Memory"], "element": "metric_select" },
    "threshold": { "type": "number", "element": "threshold_input" }
  },
  "required": ["name", "metric", "threshold"]
}
```

- `run: "form"`: `element` is the submit control. Every param has `element`, the field it fills. The fields and the submit sit in the same place (one page, or one surface).
- A form in a dialog lives in a surface with no `on`, and its opener has `opens: "<surface id>"`. The existing opener chain then opens the dialog first, with no new concept.
- Field elements use the roles `textbox`, `combobox`, `checkbox` and `spinbutton`. A `type: "boolean"` param checks or unchecks a checkbox.
- `page` and the location rules are the same as for click actions.

## Runtime (TypeScript and Python)

1. **Runnable.** A form action is runnable when its submit control is reachable (the same rule as a click action, via `clickTarget`). It is listed under `Actions:` with its params signature, like registered actions.
2. **Respond.** `do` on a form action:
   - The args are checked with the existing `checkArgs`. A missing required value gives the existing question.
   - The steps are the same as for a click action (navigate if needed, then the opener chain). Then one `fill` step per given arg, in params order, and finally a `press` on the submit control.
   - `NavigateStep` gains `interactionType: "fill"` and `value: string | number | boolean`.
   - The message is the description followed by a full stop, as for click actions.
   - `confirm: true` → an offer, as today.
3. **Prompt rule.** One line: use `do` with a form action when the user gives the values; leave out values they didn't give (Spotter asks); a request with no values for a form that has a reveal control ("add rule") stays a `go`.
4. **Conformance.** respond: a form in a dialog from another page (navigate, open, fill ×N, press); a missing required arg → question; an enum value given in another case is matched to its option. summary: the signature of a form action.

## Widget (TypeScript)

- A `fill` step is done by Spotter in every mode, like a press.
- Text, number and textarea: set the value through the native value setter, then dispatch `input` and `change` (so React and Vue see it).
- Select: pick the option whose label or value matches (case-insensitive).
- Checkbox: click it only when its checked state differs.
- The flow store accepts `fill`, so a fill after a page load survives the reload.
- A missing field fails the flow as a missing element does today.

## Analyzer (TypeScript)

1. **Fields.** `extract.ts` reads `<input>`, `<textarea>` and `<select>` (with their `<option>`s), plus `label`/`name`/`type`/`required` props on components whose tag ends in `Input`, `Field`, `Select` or `Checkbox`. Label order: `aria-label`, then the wrapping or `htmlFor` `<label>`, then the `label` prop, then `placeholder`, then `name`. Fields become elements with a field role.
2. **Forms.** A `<form>` (or a component file with fields plus one `type="submit"` button) is a form: its fields plus its submit control.
3. **Dialogs.** In the file that renders the form's component: when the component's `open`/`isOpen`/`show`/`visible` prop, or a `{x && <Form/>}` guard, uses state that an opener sets to true (the existing `setXOpen(true)` detection), the form's controls go into a surface named after the form's component file, and the opener gets `opens`.
4. **Enrich.** The page or surface enrich call gets the form (its fields by id) and returns `"forms": [{"submit": "<id>", "name", "description", "params": {"<field id>": {"param": "<name>", "description"}}}]` when it is a real form the user would ask for. Without a model, a form gets no action.
5. **Write.** Form actions are written like click actions: the same naming, skip and re-run rules (prior actions are kept as written). The submit control is not also written as a click action.

## Simulation

The demo app's LeftNav "Add Rule" opens `RuleDialog` (Name, Metric select with CPU and Memory, Threshold number, all required, submit "Create rule" logging `createRule:{…}`). Scenarios:
- On `/ultrawatch`: "add a rule for CPU above 80 called High CPU" → dialog opened, fields filled, `createRule` logged with those values, still on `/ultrawatch`.
- From `/settings/billing`, the same request navigates first (via the page load), then does the rest.
- "add a CPU rule above 80" → Spotter asks for the name, and nothing is submitted.
- "add rule" still only opens the dialog.

## Tasks

1. Format, runtime (TS + Python + conformance), prompt rule, widget `fill`, docs (`docs/graph-format.md`, spec, README).
2. Analyzer: fields, forms, dialogs, enrich, write; docs.
3. Simulation scenarios (with Task 2, since they need its config output).
