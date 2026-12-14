# Architecture

## Runtime

```mermaid
flowchart TD
  AM[01 Alertmanager] --> M[10 Incident manager]
  KU[04 Kuma] --> M
  AU[51 Audit and reconciliation] --> M
  TR[45 Trends] --> M
  M -->|automatic| IN[20 Investigator]
  TG[02 Telegram poller] --> IN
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
2. HLA 10 loads state, normalizes labels into `host|qid|name` fingerprints, resolves policy and mutes, correlates related alerts and applies operations through SQL functions. A closed incident keeps a still-firing alert until it clears. A subsequent firing can start another incident.
3. HLA 60 sends ordered Telegram messages and splits long HTML. HLA 02 polls updates, checks both user and chat IDs and stores the offset. HLA 03 accepts authenticated form submissions. HLA 41 records resolution feedback for future context. HLA 46 exports XLSX files.

Common commands include `/status`, `/alerts`, `/show INC-0042`, `/history wiki`, `/investigate wiki 2h`, `/mute INC-0042 24h`, `/unmute INC-0042`, `/resolve INC-0042`, `/close INC-0042`, `/close recovered`, `/reopen INC-0042`, `/export 30` and `/trends`. Close skips feedback. Dismiss marks a report as unwarranted. `/history` without an argument lists the latest 10 incidents of every host. It uses the same table style as the daily report: severity letter, incident, date, host and status, then the title and `← cause` on indented lines. A command sent without its required argument returns only its own usage line from `HELP` in [telegram.js](../lib/telegram.js).

### Investigation and failures

HLA 20 asks PostgreSQL to deduplicate work, queue excess requests and handle stale runs. Context includes a short environment summary, relevant placement and dependency paths, shared storage, capped notes, exceptions and recent history. Runbook checks gather evidence before inference. HLA 30 resolves targets, guards paths and queries, bounds requests, summarizes results, applies redaction and logs evidence. Diagnostic tools cannot remediate incidents.

The investigator can call those tools within a budget. A separate writer can use collected evidence if the agent returns no report. If that also fails, Telegram receives a deterministic evidence summary. Missing citations and references to unavailable evidence can trigger validation warnings. A parsed model report is required for an investigation page link.

HLA 45 aggregates range queries and evaluates thresholds. The example uses seven daily averages for charts and the last three days for analysis. Failed or empty model responses advance through the configured chain. Thresholds still produce a report if all stages fail. HLA 47 reads finished executions every ten minutes to attribute calls, tokens and estimated costs. Per-workflow progress is stored in `kv`. Missing or pruned execution data limits attribution. HLA 90 throttles failure notifications by workflow for 30 minutes.

### Reports and access

The investigator emits Summary, Findings, Root cause, Timeline, Actions and Needs as ordered Markdown sections. Findings carry host, component, finding, severity and evidence ID. Root cause distinguishes confirmed facts (+), hypotheses (?) and exclusions (x). Actions include kind, priority, title, risk, steps and a check. The analyst emits strict JSON including up to 20 rows, four needs and an optional overview (status, up to four issues and up to three extra fields). [report.js](../lib/report.js) and [trends.js](../lib/trends.js) parse these contracts.

The HLA 45 Telegram message is a summary, not the report. It opens with a field block: Health, Status, Issues one per line, any extra analyst fields, then Date last. Without an analyst overview, status and issues come from the headline (`status: issue, issue`) or from the worst rows. To add a fixed field, extend `headerPre`. Reserved names are listed in `HEADER_FIELDS`. After the page link, every block is a phone-width `<pre>` table of at most 36 characters per line, led by a severity letter (C, W, I, `·` ok, `-` no data): a two-column category grid sorted worst first, warning+ findings, significant changes, the watchlist, and up to four open incidents with `/status` for the rest. Detail cells wrap to at most two lines. Incident titles drop IP:port targets and the host already shown in the table. The page carries the full text. Change the format in `renderTrends` and its helpers in [trends.js](../lib/trends.js).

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
