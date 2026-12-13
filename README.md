# n8n Homelab Agent (HLA)

A single problem can trigger alerts from several guests running on Proxmox. This n8n setup will use tools to analyze metrics and correlate findings, groups related alerts into incidents, runs read-only diagnostics and sends a Telegram RCA report for each finding.

## Costs

Openrouter bill amounts to approximately 0.5$ per month when using DeepSeek V4 Flash 0731 in a combination with locally hosted qwen3-8b for the agentic part.

## Key features

- Ingest Alertmanager webhooks, poll Uptime Kuma and reconcile missed alerts.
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
