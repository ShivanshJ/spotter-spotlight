# Demos & Evals Roadmap

Demo-focused validation and live browser evals used to prove Spotter works on real B2B SaaS apps (both our own dogfood apps and public third-party apps we didn't write).

---

## 1. Dogfood Live Evals (`monorepo/webui` — Tanagram)

Run live end-to-end questions against the real Tanagram frontend + live backend APIs to measure both **routing/API accuracy** and **multi-step UI completion**:

- **Question suite (30–50 real queries):**
  - Direct Read APIs (`"how many repositories do I have?"`, `"show me all my policies"`, `"is my github connected?"`).
  - Multi-round Read → Write APIs (`"disable the PII logging policy"` → `list_policies` → `update_policy`).
  - Multi-step UI flows (`"switch to dark mode"` via `#user-profile-button` → `Dark`, `"logout"`, `"open billing"`, `"can we create a policy"`).
  - Cross-page form actions (`"create a linear issue titled ... with description ..."`).
  - Out-of-scope / decline cases (`expect: none`) to verify zero hallucinated API calls.
- **Metrics tracked per run:**
  - Task completion rate (page, action/API, live DOM execution)
  - Abstention / decline accuracy (0 hallucinated writes)
  - Prefix cache hit rate (`cachedTokens / promptTokens`) and p50/p95 latency
  - Model benchmark comparison: `gpt-4o-mini` vs `gpt-4.1-mini` vs `gemini-2.5-flash` vs `claude-haiku-4.5`

---

## 2. External SaaS Demo & Live Browser Eval Harness (Stagehand / Browserbase)

Use **Stagehand** (`localBrowser.launch()` locally or `browserbase.launch()` in CI/cloud) as an **offline crawler + live browser test runner** against real apps we didn't write (starting with **Cal.com**, plus 1–2 other open-source B2B SaaS apps):

1. **Automated crawl & verification (`spotter verify` / demo harness):**
   - Connect Stagehand to a running app by URL + demo login.
   - Crawl routes to verify that pages in `spotter.config.json` load cleanly and aren't dead/redirect/paywall routes.
   - Generate a live app map (or verify a statically generated one) with zero manual setup.
2. **Live browser demo benchmark:**
   - Inject Spotter's widget (via `spotter-sdk dev` or script injection) into the running app inside Stagehand.
   - Run a curated 30–50 question set through the real widget in a real browser (verifying multi-page navigation, API calls, and live-DOM execution via `@page-agent/page-controller`).
   - Record video/traces + publish the benchmark scorecard (share of real user questions completed end-to-end, latency, and cost per task).

---

## 3. Demo Polish Milestones

- **Live demo video / interactive sandbox:** Side-by-side demo showing:
  1. **5 pages deep → API shortcut:** `"how many bookings do I have?"` answered in chat in 1 step without leaving the page.
  2. **5 pages deep → UI handoff:** `"change my theme / update my booking settings"` → App Map jumps directly to the right page → live-DOM executor finishes the dropdown/modal interaction on the user's real tab.
- **Public benchmark table:** Publish accuracy + latency numbers across Tanagram, Cal.com, and the built-in `demo-app`.
