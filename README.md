# n8n Homelab Agent (HLA)

A single problem can trigger alerts from several guests running on Proxmox. This n8n setup will use tools to analyze metrics and correlate findings, groups related alerts into incidents, runs read-only diagnostics and sends a Telegram RCA report for each finding.

## Costs

Openrouter bill amounts to approximately 0.5$ per month when using DeepSeek V4 Flash 0731 in a combination with locally hosted qwen3-8b for the agentic part.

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
- Investigate on demand or by policy. Start with a runbook, then let a model request bounded checks.
- Review trends, resolve incidents with feedback and export incident history to XLSX.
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

## Dependencies

| Component | Version | Required | Used for |
|---|---|---|---|
| n8n (self-hosted) | 2.43.x, with AI nodes and the public API | Yes | Runs the workflows. `make deploy` uses its API. |
| PostgreSQL | 14+ | Yes | Incidents, investigations, report pages and usage ([sql](sql)) |
| Prometheus | HTTP API | Yes | Metrics for tools, audits and the daily trend report |
| Loki | HTTP API | Yes | Logs for tools and audits |
| Telegram bot | Bot API | Yes | Alerts, commands, reports and feedback |
| Cloud model | Anthropic, or DeepSeek directly or via OpenRouter | Yes | Investigator and daily analyst |
| Alertmanager | `send_resolved` webhooks | Optional | Alert intake (HLA 01) |
| Uptime Kuma | Metrics API | Optional | Availability intake (HLA 04) and tool |
| Proxmox VE | API token, PVEAuditor | Optional | Guest, storage and task checks; inventory sync |
| Home Assistant | Long-lived token | Optional | Entity and service checks |
| Grafana | PostgreSQL datasource | Optional | [Agent dashboard](grafana) |
| OpenAI-compatible local server | for example llama-server | Optional | Local fallback for the daily analyst |

Build machine: Node.js 22+, npm, Make and Bash. Docker is needed only for `make test-db`.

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
