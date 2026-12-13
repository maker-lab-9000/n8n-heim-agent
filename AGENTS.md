# Working on HLA

## Project overview

HLA turns monitoring alerts into incidents, collects read-only evidence and sends Telegram reports. PostgreSQL owns state. n8n orchestrates work. YAML describes the environment. Automated remediation and unrestricted model access to infrastructure are outside scope.

## Repository map

| Source | Responsibility |
|---|---|
| [inventory](inventory), [examples/minimal](examples/minimal), [schema](schema) | Synthetic inventories, shared prompts, tools, runbooks and validation contracts |
| [scripts/load.mjs](scripts/load.mjs), [lib/inventory.js](lib/inventory.js) | File layering, validation and indexes |
| [lib](lib) | Pure CommonJS decision logic |
| [workflows](workflows), [workflows/code](workflows/code) | Numbered ESM builders and n8n node bodies |
| [scripts](scripts) | build.mjs renders workflows, inject.mjs inlines libraries, wf.mjs defines nodes, deploy.mjs resolves remote IDs |
| [sql](sql), [test](test) | Ordered migrations, node:test suites and n8nsim.mjs |
| Generated | dist/ is disposable and private. Regenerate [dashboard JSON](grafana/agent-dashboard.json) from scripts/dashboard.mjs. |

## Development guidelines and operating rules

- Read the relevant part of [Architecture](docs/ARCHITECTURE.md) or [Configuration](docs/CONFIGURATION.md). Load only the source and tests needed. Preserve behavior outside the request.
- Make focused changes. Reuse builders and conventions. Avoid new dependencies unless necessary. Never edit generated workflow JSON or use changes in n8n as the source.
- In lib, keep `'use strict'`, single-line local requires and exports ending in `// @node-only`. Keep I/O in node bodies. Use `// @lib name` to inject libraries.
- Keep secrets in credentials and runtime environment variables. Never commit site data, keys, real executions, personal paths or report links. Use inventory.local for operator configuration.
- Preserve error paths and explicit fallback states. Log node names and sanitized status details. Never log raw requests or model inputs.
- Update docs and tests with behavior changes. Avoid deploy, smoke and migration runs against live systems during local development.

## Change impact

| Task | Edit and verify |
|---|---|
| Add a monitored service | Add YAML, parent, dependencies, monitoring labels and optional knowledge. Review policy, context and audit tests. |
| Add an integration | Extend schemas, endpoints, credentials, tool catalogue, guards, planner, summarizer, HLA 20 and 30. Test enabled and absent cases, rejected operations and redaction. Document setup. |
| Add or change a workflow | Use `workflows/NN-kebab.mjs`, name `HLA NN Area: Action`, and `@file:code/NN-kebab/step.js`. Check callers, deployment ordering, node versions, simulations and architecture. |
| Change a prompt or report | Keep investigator headings and column order, analyst JSON keys and evidence syntax aligned with lib/report.js, trends.js and page.js. Test report, page, trends, wf-investigate and wf-trends. |
| Change HLA 48 | Review SQL 006, page links and key handling. Bump PAGE_VERSION for shape changes and retain old-row rendering. For layout changes update [mockup](docs/mockups/report-page.html) and both README screenshots. |
| Add a setting | Describe type and default in schema, update loader/compiler and consumers, both examples as applicable, tests and configuration guide. |
| Change storage | Add an idempotent numbered migration. Review SQL callers, dashboard grants and database tests. |
| Update a dependency | Use npm install with the intended version. Review package.json and lockfile, then run npm ci and validation. |
| Diagnose failures | Follow [Troubleshooting](docs/TROUBLESHOOTING.md). Reproduce with synthetic input in the nearest test first. |

## Validation

```sh
npm ci
make test
make build INVENTORY_DIR=./inventory
make build INVENTORY_DIR=./examples/minimal
make dashboard
git diff --check
git status --short
find lib scripts workflows test -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;
git ls-files --cached --others --exclude-standard | grep -E '(^|/)(dist|node_modules|inventory\.local)/|(^|/)\.env($|\.)' | grep -v '^\.env\.example$'
git grep -IlEi '(/Users/|/home/|BEGIN .*PRIVATE KEY|[0-9]{8,}:[A-Za-z0-9_-]{30,}|(token|password|api[_-]?key)[[:space:]]*[:=][[:space:]]*[^[:space:]]{16,})'
```

No linter is configured. Inspect syntax diagnostics, generated dashboard changes, ignored paths and scan hits. Grep prints filenames only and returns 1 for no matches. Review new files, images, local links and staged diff separately. Run `make test-db` with Docker for disposable PostgreSQL tests. Direct DB tests truncate data.

For authorized staging only, follow [Installation](docs/INSTALLATION.md). Check credential resolution with `make deploy`, run `make smoke` after activation, and verify Telegram, report access, model fallback and node compatibility.

## Definition of done

- [ ] Source, tests, configuration and linked docs agree.
- [ ] Both builds and relevant tests checked. State skipped or unavailable checks explicitly.
- [ ] Review changes for credentials, personal data and generated files.
- [ ] Report behavioral changes, risks and validation results.
