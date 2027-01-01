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
- Commit with your GitHub noreply address (`git config user.email <id>+<user>@users.noreply.github.com`): CI rejects other addresses.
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

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs `make check`, `make lint`, both builds, `make test` on Node 22 and 24 the database tests on PostgreSQL 16 and `make integration` for every pull request. [security.yml](.github/workflows/security.yml) scans the history for secrets (gitleaks; false positives go in [.gitleaksignore](.gitleaksignore)), rejects commits without a GitHub noreply address and runs `npm audit`; [codeql.yml](.github/workflows/codeql.yml) runs CodeQL. See [SECURITY.md](SECURITY.md). Locally:

```sh
npm ci
make check          # syntax, whitespace, tracked files, secrets, version, dashboard
make lint           # ESLint; workflows/code bodies see n8n globals and every lib export
make test
make build INVENTORY_DIR=./inventory
make build INVENTORY_DIR=./examples/minimal
git status --short
```

ESLint is configured in [eslint.config.mjs](eslint.config.mjs). A `make check` failure names the check and the file. Review new files, images, local links and the staged diff separately. Run `make test-db` with Docker for disposable PostgreSQL tests. Direct DB tests truncate data. `make integration` (Docker) builds `inventory/`, deploys it twice to a throwaway n8n 2.43 with PostgreSQL ([test/integration/compose.yaml](test/integration/compose.yaml)), runs `make smoke` against it and checks the database. It rewrites `dist/`, never reads `.env` and reaches no real host. Bump the n8n image there when the target version changes.

What `make integration` does not cover, so check it on a staging n8n before a release that changes it:
- the investigation path (HLA 20/30): the model providers, Prometheus, Loki and the other tools are not faked, so no investigation runs;
- Telegram: the bot token is fake, so no card, reply or command is sent or received (the smoke alert's rule is disabled, so none is attempted);
- the scheduled workflows (HLA 02, 04, 45, 47, 50, 51), the Telegram commands (HLA 05) and the forms (HLA 03): deployed and updated, never published or run.

For authorized staging only, follow [Installation](docs/INSTALLATION.md). Check credential resolution with `make deploy`, run `make smoke` after activation, and verify Telegram, report access, model fallback and node compatibility.

## Versioning

Every change that reaches `main` follows [Semantic Versioning 2.0.0](https://semver.org): `MAJOR.MINOR.PATCH` in `package.json` (and `package-lock.json`).

What counts as the public interface: the inventory YAML and its schemas, settings and their defaults, SQL migrations and functions, Telegram commands and buttons, workflow names and their order of deployment, the analyst JSON keys and report shape, and the `make` targets.

| Bump | When | Commit type |
|---|---|---|
| MAJOR | An incompatible change: an operator must edit their inventory or settings, run a non-additive migration, or stop using a command, setting or workflow that was removed or renamed | `feat!:` / `fix!:` or a `BREAKING CHANGE:` footer |
| MINOR | New backward-compatible behaviour: a feature, command, query row, tool function, setting with a default, or additive migration | `feat:` |
| PATCH | A backward-compatible fix: a bug, a wrong query, prompt or knowledge wording that corrects behaviour, performance | `fix:`, `perf:`, `docs(prompt):` |
| none | Docs, tests, refactoring or tooling that change no behaviour | `docs:`, `test:`, `refactor:`, `chore:` |

Rules:
- While the version is `0.x`, a breaking change bumps MINOR instead of MAJOR, and its commit and pull request say BREAKING with the operator action needed. `1.0.0` is a deliberate decision, not an automatic bump.
- One bump per branch or pull request, at the highest level among its commits, in a final `chore: vX.Y.Z` commit. Reset lower parts: MINOR resets PATCH to 0, MAJOR resets both.
- A branch stacked on an unmerged branch bumps from that branch's version.
- CI checks the bump on every pull request (`scripts/check-version.mjs`, from the commit types).
- After merging to `main`, tag the merge commit `vX.Y.Z` and push the tag: the Release workflow publishes a GitHub Release with generated notes (the tag must match `package.json`).
- The private and public repositories keep their own version numbers.

## Definition of done

- [ ] Source, tests, configuration and linked docs agree.
- [ ] Both builds and relevant tests checked. State skipped or unavailable checks explicitly.
- [ ] Review changes for credentials, personal data and generated files.
- [ ] Version bumped as [Versioning](#versioning) says, or no bump needed.
- [ ] Report behavioral changes, risks and validation results.
