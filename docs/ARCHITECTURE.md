# Architecture

## Runtime

```mermaid
flowchart TD
  AM[01 Alertmanager] --> M[10 Incident manager]
  KU[04 Kuma] --> M
  AU[51 Audit and reconciliation] --> M
  TR[45 Trends] --> M
  M -->|automatic| IN[20 Investigator]
  TG[02 Telegram poller, 05 updates] --> IN
  F[03 Forms] --> IN
  TG --> FB[41 Feedback]
  IN -->|baseline and model calls| TL[30 Read-only diagnostics]
  TL --> AP[Metrics, logs and service APIs]
  M & IN & TR & FB --> PG[(PostgreSQL)]
  M & IN & TR --> S[60 Telegram sender]
  PG --> R[48 Report page]
  PG --> G[Grafana]
  U[47 Usage collector] --> PG
```

HLA 00 returns compiled configuration to its callers. HLA 99 runs ordered SQL migrations manually. PostgreSQL holds shared state across short-lived executions. The generated workflows contain the logic to assemble requests and route results.

### Intake and decisions

1. HLA 01 authenticates and acknowledges webhooks before processing. HLA 04 polls Kuma and changes state after two consecutive down or up observations. HLA 51 audits telemetry and compares active Prometheus alerts with stored state. HLA 50 separately reports changes in the difference between Proxmox guests and the inventory.
2. HLA 10 loads state, normalizes labels into `host|qid|name` fingerprints, resolves policy and mutes, groups related alerts by evidence and applies operations through SQL functions. A closed incident keeps a still-firing alert until it clears. A subsequent firing can start another incident.
   A new alert joins an active incident in the correlation window when its score reaches 3: a failing dependency 4, the same entity and category 3, the same entity 2, a guest and its own host in the same category 2, shared storage for disk alerts 1, plus 1 when both started within two minutes (never for daily findings, which arrive together). Sharing a hypervisor alone scores 0. `relation` in [graph.js](../lib/graph.js) computes the score and its reasons.
3. HLA 60 sends ordered Telegram messages and splits long HTML. An edit that fails (a deleted card, or one older than 48 hours) is sent again as a new card, and every card's message id is stored. HLA 02 polls Telegram and hands a reply that holds updates to HLA 05, which stores the offset, checks both user and chat IDs and routes the commands. HLA 02 stays tiny because n8n writes a copy of the whole workflow to its database on every run. HLA 03 accepts authenticated form submissions. HLA 41 records resolution feedback for future context. HLA 46 exports XLSX files; with `endpoints.report_page` set, `report_url` links each incident's newest report, so whoever gets the file can open those reports.

Common commands include `/status`, `/alerts`, `/show INC-0042`, `/history wiki`, `/investigate wiki 2h`, `/investigate @mistral INC-0042`, `/investigate the wiki is slow since 2h`, `/models`, `/mute INC-0042 24h`, `/unmute INC-0042`, `/resolve INC-0042`, `/close INC-0042`, `/close recovered`, `/reopen INC-0042`, `/export 30`, `/trends` and `/trends @lab why does swap stay high`. Close skips feedback. Dismiss marks a report as unwarranted. `/history` without an argument lists the latest 10 incidents of every host. It uses the same table style as the daily report: severity letter, incident, date, host and status, then the title and `← cause` on indented lines. A command sent without its required argument returns only its own usage line from `HELP` in [telegram.js](../lib/telegram.js).

`/investigate` also takes a description of a problem no alert caught. [prompt.js](../lib/prompt.js) matches its words against inventory ids, container names and Kuma monitors (a service brings its host; at most 5) and reads a look-back from the text (`2h`, `30 min`, `3 days`, `today`, `yesterday`). HLA 20 opens an ad-hoc incident titled `Reported: …` with the text as symptoms. Nothing matched: the investigation starts at the hypervisor. Plain messages never start one. Every investigation calls a model: when the one past `budgets.investigations_warn_per_day` (default 10, all triggers) starts, Telegram gets one warning that day; nothing is blocked.

An optional `@model` before the target picks the investigation model from `models.investigator.choices`; without one the first choice runs. An unknown name starts nothing and the reply lists the choices; `/models` lists them with the fallbacks. In HLA 20 an n8n Model Selector (`Model router`) feeds the agent the chosen model and the first cloud entry of `fallback` is the agent's fallback. When the agent leaves no report, the Writer drafts one from the evidence without tools, with that fallback and then `local`, at most 5 minutes each. The request is stored with the investigation ([migration 008](../sql/008_model_requested.sql)), so a queued one resumes on it. A queued investigation whose predecessor crashed starts when its incident is asked for again.

The **Investigate**, **Dig deeper** and **Investigate deeper** buttons ask which of the `choices` to use; with one choice they start at once. Automatic investigations and a typed `/investigate` without `@model` use the first. For the two deeper buttons, the investigator and the Writer get the incident's last complete report (up to 12,000 characters), with instructions to confirm or refute it using new evidence. A queued run gets it too.

### The incident card

Each incident has one Telegram message, its card, rendered by [card.js](../lib/card.js) from `agent_incident_card` ([migration 007](../sql/007_card_values.sql)). It shows a short title (`qids.yaml` `titles:`, the daily analyst's title, or `<Category> issue · host`), `INC · host · time`, a phone-width `<pre>` of alert values with the threshold, one sentence (the alert summary or, later, the diagnosis), a state line and buttons that follow the state: Open (Investigate, Grafana, Mute 24h, More •••), Investigating, Diagnosed (Full report, Investigate deeper), Recovered (Add feedback, Close) and Resolved or Dismissed (Reopen). More ••• swaps the buttons in place for Close, Dismiss, Resolve and ‹ Back. A new card notifies. Joins, cleared alerts, severity changes, investigations and button presses edit it silently. An escalation to critical and a refiring after recovery are short replies to the card that notify. A recovery is a silent reply with Peak, Current and Duration.

HLA 10 reads each alert's rule from its `generatorURL` (`g0.expr`), splits off a trailing top-level comparison as the threshold and asks Prometheus for the current value and the worst value since the incident opened: at most 10 alerts per run, 5 s timeout. [alertvalue.js](../lib/alertvalue.js) refuses a threshold when the rule combines series (`and`, `or`, `unless`, nested comparisons) and skips `< 0` forecasts. Only the series whose labels the alert carries is used. An answer without that series clears the stored value; no answer keeps it, and the card shows no number rather than a wrong one. An alert that fires again starts without its old value and peak. Alerts without a `generatorURL` (Kuma, daily findings) show their summary only.

### Investigation and failures

HLA 20 asks PostgreSQL to deduplicate work, queue excess requests and handle stale runs. Context includes a short environment summary, the entities the alert names (by id, container name or Kuma monitor) besides the ones it was filed under, relevant placement and dependency paths, shared storage, capped notes, exceptions and recent history. Runbook checks gather evidence before inference. HLA 30 resolves targets, guards paths and queries, bounds requests, summarizes results, applies redaction and logs evidence. Diagnostic tools cannot remediate incidents.

The investigator can call those tools within a budget. A separate writer can use collected evidence if the agent returns no report. If that also fails, Telegram receives a deterministic evidence summary. Missing citations and references to unavailable evidence can trigger validation warnings. A parsed model report is required for an investigation page link.

HLA 45 aggregates range queries and evaluates thresholds. The example uses seven daily averages for charts and the last three days for analysis. Failed or empty model responses advance through the configured chain. Thresholds still produce a report if all stages fail. HLA 47 reads finished executions every ten minutes to attribute calls, tokens and estimated costs. Per-workflow progress is stored in `kv`. Missing or pruned execution data limits attribution. HLA 90 throttles failure notifications by workflow for 30 minutes.

### Reports and access

The investigator emits Summary, Findings, Root cause, Timeline, Actions and Needs as ordered Markdown sections. Findings carry host, component, finding, severity and evidence ID. Root cause distinguishes confirmed facts (+), hypotheses (?) and exclusions (x). Actions include kind, priority, title, risk, steps and a check. The analyst emits strict JSON including up to 20 rows, four needs and an optional overview (status, up to four issues and up to three extra fields). [report.js](../lib/report.js) and [trends.js](../lib/trends.js) parse these contracts.

The HLA 20 Telegram message has one section per topic, with a blank line between entries: **Root cause** (one-line chain, then the explanation in paragraphs), **Evidence**, **Still open**, **Ruled out**, **Findings** (critical and warning only), **Failed logins**, **Next actions** and **Agent feedback**. Empty sections are left out. With a report page the message only counts the feedback and leaves the action steps to the page; without one it lists both. Change the format in `renderReport` in [report.js](../lib/report.js).

`/trends @name [question]` gives the same data to a test model from `models.test`. HLA 45 then skips its normal chain: one request goes to that model's server and the answer goes straight to Telegram, marked 🧪. It stores no run, opens no incidents and makes no report page, and no other model answers if it fails. An unknown name starts nothing. [testmodel.js](../lib/testmodel.js) builds the request and the message.

The HLA 45 Telegram message is a summary, not the report. It opens with the health icon (the worse of the analyst's verdict and the findings), the date and a count line such as `1 critical · 5 warnings`. **Active findings** is one phone-width `<pre>` table of at most 8 rows, each with a 🔴 or 🟠 icon, a plain-word label and the value right-aligned in 36 cells. It is built from the analyst rows, or from flagged threshold rows when no model answered. **Trends** lists up to four changes that are not already a finding, or that project a fill-up. **Worth investigating** lists up to four topics the analyst suggests (🔵, one per line; the page adds the reason). **System checks** lists categories that are green and analyst fields whose value starts with ok, one per line. **Open** lists active incidents not opened by this report; **Recovered** lists recovered ones (⚪). Full report and Grafana are URL buttons, shown only for https URLs. Without a model the message says `Thresholds only: no model answered.` Change the format in `renderTrends` in [trends.js](../lib/trends.js).

HLA 20 and 45 store versioned page JSON on investigations and trend_runs. [Migration 006](../sql/006_report_pages.sql) assigns a random 32-hex page_key per row. HLA 48 normalizes and checks the key from `GET /webhook/hla-report?k=<key>`. The function agent_report_page returns the stored snapshot with live metadata and, for investigations, evidence steps. [page.js](../lib/page.js) embeds escaped JSON and a client renderer into a single HTML response. The [interactive mockup](mockups/report-page.html) is the layout reference.

The endpoint requires no login. A forwarded URL or query log grants the same access as the original link. Links in chat history have no automatic expiry. Limit network access and rotate the key or remove the row to revoke access. Unknown keys return 404. Responses use no-store and noindex. HLA 48 disables successful execution storage. Other workflows may still retain links, model inputs and diagnostic results.

## Build and deployment

```mermaid
flowchart LR
  Y[Inventory + schemas] --> L[load.mjs and inventory.js]
  L --> B[build.mjs]
  W[Workflow builders and code bodies] --> B
  J[lib] --> X[inject.mjs] --> B
  B --> D[dist/workflows]
  D --> A[deploy.mjs] --> N[n8n API]
```

The loader layers generic files, validates YAML using Ajv and builds indexes. The renderer expands `@file:` bodies, inlines `// @lib` dependencies, substitutes credential names and configuration values, and checks workflow references. Deploy resolves credential and workflow IDs on the target. It creates missing workflows before updating references, publishes callees first and revisits error-handler dependencies. There is no transactional rollback across workflows.

## Design rationale and limits

The following trade-offs are inferred from the implementation.

- Pure JavaScript makes decision logic testable without running n8n. Inlining avoids runtime package installation but duplicates code in exports. A library change requires rebuilding its consumers.
- Inventory inheritance reduces per-site maintenance. Shared query assumptions still require review. Use same-name overrides for local changes. Integration-specific nodes and credentials belong in workflow builders.
- Scoped context reduces model input and accidental disclosure. It can omit distant dependencies. Review evidence before acting. Redaction cannot guarantee confidentiality.
- Database queues limit simultaneous investigations. Per-entity audits, model calls and execution retention still consume resources. Tune schedules and budgets against observed load. No capacity target is assumed.

See [change impact](../AGENTS.md#change-impact) for extension points.
