# n8n HEIM Agent (Homelab Event and Incident Monitor)

[![CI](https://github.com/maker-lab-9000/n8n-heim-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/maker-lab-9000/n8n-heim-agent/actions/workflows/ci.yml)
[![Security](https://github.com/maker-lab-9000/n8n-heim-agent/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/maker-lab-9000/n8n-heim-agent/actions/workflows/security.yml)
[![CodeQL](https://github.com/maker-lab-9000/n8n-heim-agent/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/maker-lab-9000/n8n-heim-agent/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/maker-lab-9000/n8n-heim-agent)](https://github.com/maker-lab-9000/n8n-heim-agent/releases/latest)
[![License: MIT](https://img.shields.io/github/license/maker-lab-9000/n8n-heim-agent)](LICENSE)
![Node.js ≥22](https://img.shields.io/badge/node-%E2%89%A522-43853D?logo=node.js&logoColor=white)
![n8n 2.43.x](https://img.shields.io/badge/n8n-2.43.x-EA4B71?logo=n8n&logoColor=white)

![Proxmox](https://img.shields.io/badge/Proxmox-E57000?style=for-the-badge&logo=proxmox&logoColor=white)
![Home Assistant](https://img.shields.io/badge/home%20assistant-%2341BDF5.svg?style=for-the-badge&logo=home-assistant&logoColor=white)
![Prometheus](https://img.shields.io/badge/Prometheus-E6522C?style=for-the-badge&logo=Prometheus&logoColor=white)
![Postgres](https://img.shields.io/badge/postgres-%23316192.svg?style=for-the-badge&logo=postgresql&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-43853D?style=for-the-badge&logo=node.js&logoColor=white)
![n8n](https://img.shields.io/badge/n8n-5b5b5b?style=for-the-badge&logo=n8n)
![Grafana](https://img.shields.io/badge/grafana-%23F46800.svg?style=for-the-badge&logo=grafana&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/GitHub%20Actions-2088FF?style=for-the-badge&logo=github-actions&logoColor=white)

A single problem can trigger alerts from several guests running on Proxmox. This n8n setup will use tools to analyze metrics and correlate findings, groups related alerts into incidents, runs read-only diagnostics and sends a Telegram RCA report for each finding.

## Costs

OpenRouter billed about **$0.64 for 30 days** (November 23 to December 22, 2026), or roughly $0.02 per day:

| Model | Cost | Share |
|---|---|---|
| DeepSeek V4 Flash 0731 | $0.327 | 51.2% |
| DeepSeek V4.1 Flash 1017 | $0.280 | 43.9% |
| Mistral 5 Flash | $0.032 | 5.0% |

![OpenRouter usage per day and model](docs/images/openrouter-usage.png)

The locally hosted qwen3-8b adds no API costs. Claude, the default fallback, is billed by Anthropic and is not included.

## Project History

- **Initial implementation:** Built as a set of n8n workflows for automated alert correlation and incident investigation.
- **Docker migration:** Reimplemented as a containerized application with a dedicated dashboard for monitoring and reviewing incidents.
- **Return to n8n:** Migrated back to n8n and refactored the architecture to reduce complexity, improve maintainability and simplify future extensions.

## Credits

- **Architecture & Design:** George Babanau
- **Implementation & Refactoring:** Claude Opus 5.5 and Codex Astra 6.3, under my direction and review.

## Key features

- Ingest Alertmanager webhooks, poll Uptime Kuma and reconcile missed alerts.
- Keep one Telegram card per incident, edited in place, with the value behind each alert read from Prometheus.
- Investigate on demand or by policy: an incident, a host, a service or a problem described in your own words. Start with a runbook, then let a model request bounded checks.
- Pick the investigation model per request (`/investigate @mistral ...`), with a fallback when it fails.
- Dig deeper into a report with the model of your choice. It gets the previous report and tests it with new evidence.
- Report in clear sections: root cause, evidence, open points, ruled-out causes, findings, failed logins and next actions. Every claim cites its evidence.
- List what data or tools the model was missing, so the next investigation can be more certain.
- Review trends, resolve incidents with feedback and export incident history to XLSX, with links to the reports.
- Open optional web reports with sortable findings, timelines and seven-day charts. Track model usage and estimated costs in PostgreSQL.

## Example output

These synthetic mockups show the pages HLA 48 links from Telegram reports.

| Daily health report | Incident investigation |
|---|---|
| ![Daily status and findings](docs/images/report-daily.png) | ![Storage investigation and evidence](docs/images/report-incident.png) |

Open the interactive [daily](docs/mockups/report-page.html) or [incident](docs/mockups/report-page.html#incident) view locally. For example, send `/investigate worker-vm 2h` to investigate a guest or `/trends` for a fresh health report.

## Architecture

```mermaid
flowchart LR
  A[Alerts and trends] --> I[Incident manager]
  I <--> P[(PostgreSQL)]
  I --> T[Telegram]
  T --> D[Investigator]
  I --> D
  D --> R[Read-only tools]
  D --> P
  D --> T
  P --> W[Report pages and Grafana]
```

YAML describes your environment. A Node.js build validates it and embeds tested JavaScript in n8n workflows. The model sees selected context and evidence. Operators decide which actions to take.

## Workflows

The agent is 19 n8n workflows. Small sub-workflows do one job each and are called by the others, so there is one place that decides on incidents, one that runs diagnostics and one that talks to Telegram.

![Workflows in n8n](docs/images/n8n-workflows.png)

| Workflow | Starts | What it does |
|---|---|---|
| **Intake** | | |
| HLA 01 Alertmanager webhook | Webhook | Receives alerts |
| HLA 02 Poll bot updates | Every 10 s | Asks Telegram for new messages and hands them to HLA 05 |
| HLA 03 Forms | Web form | Starts an investigation or resolves an incident |
| HLA 04 Uptime Kuma poller | Every 2 min | Turns monitor changes into alerts |
| **Sub-workflows** | | |
| HLA 00 Config | Called | Returns the compiled inventory |
| HLA 05 Handle updates | Called | Handles Telegram commands and buttons |
| HLA 10 Process alerts | Called | Groups alerts into incidents and applies policies |
| HLA 20 Investigate | Called | Collects evidence, runs the model and writes the report |
| HLA 30 Run diagnostic | Called | Runs every read-only check for the investigator |
| HLA 41 Resolve dialog | Called | Records feedback on a report |
| HLA 46 Incidents XLSX | Called | Exports the incident history |
| HLA 60 Send | Called | Sends and edits all Telegram messages |
| **Reports and usage** | | |
| HLA 45 Daily report | 07:00 and 22:00, or called | Analyzes trends |
| HLA 47 Model tokens | Every 10 min | Records tokens and costs per model |
| HLA 48 Report page | Webhook | Serves the web reports |
| **Upkeep** | | |
| HLA 50 Sync check | Daily at 06:30 | Compares Proxmox guests with the inventory |
| HLA 51 Audit | Every 15 min | Checks telemetry and catches missed alerts |
| HLA 90 Error handler | On a workflow error | Reports failures to Telegram |
| HLA 99 Apply migrations | Manually | Updates the database schema |

[Architecture](docs/ARCHITECTURE.md) shows how they call each other.

## Dependencies

| Component | Version | Required | Used for |
|---|---|---|---|
| n8n (self-hosted) | 2.43.x, with AI nodes and the public API | Yes | Runs the workflows. `make deploy` uses its API. |
| PostgreSQL | 14+ | Yes | Incidents, investigations, report pages and usage ([sql](sql)) |
| Prometheus | HTTP API | Yes | Metrics for tools, audits and the daily trend report |
| Loki | HTTP API | Yes | Logs for tools and audits, including failed logins |
| Telegram bot | Bot API | Yes | Alerts, commands, reports and feedback |
| Cloud model | Anthropic, DeepSeek (directly or via OpenRouter) or Mistral via OpenRouter | Yes | Investigator and daily analyst |
| Alertmanager | `send_resolved` webhooks | Optional | Alert intake (HLA 01) |
| Uptime Kuma | Metrics API | Optional | Availability intake (HLA 04) and tool |
| Proxmox VE | API token, PVEAuditor | Optional | Guest, storage and task checks; inventory sync |
| Home Assistant | Long-lived token | Optional | Entity and service checks; Uptime Kuma history, through its sensors in Prometheus |
| Grafana | PostgreSQL datasource | Optional | [Agent dashboard](grafana) |
| OpenAI-compatible local server | for example llama-server | Optional | Local fallback for the daily analyst and the report writer |

Build machine: Node.js 22+, npm, Make and Bash. Docker is needed only for `make test-db` and `make integration`.

npm packages, used only by the build and test scripts on the build machine (the code embedded in n8n has no dependencies):

| Package | Locked version | Used for |
|---|---|---|
| [ajv](https://ajv.js.org) | 8.20.0 | Validates the inventory against [schema](schema) |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats) | 3.0.1 | String formats for those schemas |
| [yaml](https://eemeli.org/yaml/) | 2.9.1 | Reads the inventory |
| [pg](https://node-postgres.com) | 8.23.1 | Database tests (`make test-db`) |

## Getting started

Use Node.js 22+ and Make for an offline check after installing dependencies.

```sh
npm ci
make test
make build INVENTORY_DIR=./examples/minimal
```

Deployment needs self-hosted n8n, PostgreSQL, Prometheus, Loki, a Telegram bot and a supported cloud model. Follow [Installation](docs/INSTALLATION.md) before connecting services.

## Repository guide

| Path | Purpose |
|---|---|
| [inventory](inventory), [examples/minimal](examples/minimal), [schema](schema) | Synthetic examples, shared prompts and validation rules |
| [workflows](workflows), [lib](lib), [scripts](scripts) | Workflow definitions, runtime logic and build tools |
| [sql](sql), [grafana](grafana), [test](test) | Migrations, dashboard and automated checks |

See [Configuration](docs/CONFIGURATION.md), [Architecture](docs/ARCHITECTURE.md), [Troubleshooting](docs/TROUBLESHOOTING.md) and [Contributor instructions](AGENTS.md).

## Known limitations

- Both model routes require a cloud provider. Review what your inventory and logs disclose.
- Anyone with a report URL can read it. Keep the report endpoint private.
- Node versions target n8n 2.43.x. Verify native DeepSeek, XLSX conversion and webhook responses on your instance.

## License

[MIT](LICENSE)
