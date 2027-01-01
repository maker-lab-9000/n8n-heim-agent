# Configuration

Start with [the minimal inventory](../examples/minimal) or the [full synthetic example](../inventory/global.yaml). Copy one to ignored `inventory.local/`. Keep the shared examples synthetic. Build inputs are trusted code and data. A build embeds the compiled inventory in HLA 00, including notes, endpoints and IDs.

## Workstation and runtime

Copy [.env.example](../.env.example) to `.env`. Use one plain `NAME=value` per line. Existing environment values take precedence. Build, deploy and smoke read the file. Tests do not load it.

| Variable | Required for | Format, example and source |
|---|---|---|
| N8N_URL | Deploy and smoke | n8n origin without trailing slash, e.g. https://n8n.example.com |
| N8N_API_KEY | Deploy and smoke | n8n Settings → n8n API, opaque key |
| INVENTORY_DIR | Optional | Directory relative to project root, defaults to ./inventory. Override with `make build INVENTORY_DIR=./inventory.local`. |
| SMOKE_WEBHOOK_AUTH | Smoke | Full header value, e.g. `Bearer <INSERT_WEBHOOK_SECRET>` from Header Auth |
| AGENT_DB_URL | Direct DB tests only | Export a disposable PostgreSQL connection URI in the shell. Tests truncate tables. `make test` clears it and `make test-db` sets its own. |
| PG_TEST_PORT | Optional Make setting | Local Docker test port, default 55433. Pass as `make test-db PG_TEST_PORT=55434`. |
| HLA_TELEGRAM_BOT_TOKEN | n8n runtime only | BotFather token. Use the variable name selected by telegram.token_env. |

`make deploy` reads n8n. Only `APPLY=1` writes. Add `ACTIVATE=1` to publish new triggers. See [Installation](INSTALLATION.md) for credentials and the effect on previously active workflows.

## Inventory loading

Each directory needs `global.yaml`, `policies.yaml` and entities. Hosts, services, storage and knowledge come only from the selected directory. Shared tools, runbooks and prompts merge by filename. A local file of the same name replaces the whole shared file. Local `queries/daily.yaml` and `qids.yaml` also replace whole files. Inherited qids drop site-specific host overrides except `hypervisor`.

[JSON Schemas](../schema) define accepted keys and types. Below, **required** applies within a configured object. Other fields are optional with no value unless a fallback is given. Use positive limits. Many numeric settings fall back on zero. Run `make build` after edits, review warnings, then redeploy to apply changes.

## global.yaml

### Environment and access

| Key | Purpose and example |
|---|---|
| environment.name, hypervisor | Required lab name and root entity ID, e.g. lab-example and pve-lab |
| environment.timezone, summary | Required IANA zone such as UTC and short system-prompt context. Keep it under about 500 tokens. Name the clients you log in from and errors that are expected (for example a monitor that treats a 404 as up): every investigation reports failed logins, and known clients are graded as info. |
| environment.lan_cidr | Descriptive subnet such as 192.0.2.0/24. Redaction uses built-in IP ranges. |
| alert_rules_file | Relative path from the inventory, e.g. rules/alerts.yaml. A rule qid without a category, or a missing file, produces a warning; incidents of such a qid go under `other`. |
| credentials | Required mapping of integration keys to exact n8n names such as `postgres: Agent Postgres`. See the [credential table](INSTALLATION.md#5-create-credentials-in-n8n) for all keys and types. |
| telegram.chat_id, allowed_user_ids | Required destination and list of permitted senders, e.g. 123456789 and [123456789]. Use integers or strings from getUpdates. |
| telegram.allowed_chat_ids | Additional permitted chat IDs, e.g. [-1001234567890]. Both chat and user must match. |
| telegram.token_env | Required by workflow rendering. Uppercase environment name, e.g. HLA_TELEGRAM_BOT_TOKEN. |
| telegram.dashboard_url | Grafana link copied from the dashboard, e.g. https://grafana.example.com/d/homelab-agent |
| telegram.summary_only | Boolean, off by default. Suppresses join and escalation updates. Full reports can still be sent. |

### Endpoints

Use HTTP(S) URLs without trailing slashes, as reachable **from n8n** except for user-facing links. Most optional API integrations need both the endpoint and matching credential.

| endpoints key | Fields and example |
|---|---|
| prometheus, loki | Required base URL strings such as http://192.0.2.24:9090 and http://192.0.2.24:3100 |
| alertmanager | Optional URL metadata, e.g. https://alerts.example.com. Configure delivery at the sender. |
| grafana | url, prometheus_uid and loki_uid for evidence links. Use the Grafana base URL and datasource UIDs from Grafana settings, e.g. metrics-example and logs-example. |
| proxmox | Required url and node, e.g. https://pve.example.com:8006 and pve-lab from the cluster. verify_tls defaults to true. Install a trusted certificate. Explicit false permits unverified certificates in HLA 30 and 50. |
| home_assistant | Required url, e.g. http://192.0.2.30:8123 |
| uptime_kuma | Required url, e.g. http://192.0.2.30:3001. Optional host entity ID such as iot-hub. |
| local_llm | Required base_url and model metadata, e.g. http://192.0.2.41:8080/v1 and qwen3-8b. Optional host ID such as model. The actual request uses the OpenAI credential and models.providers.local.model. |
| n8n_api | Required url such as http://localhost:5678 when reachable there. HLA 47 appends /api/v1. Requires credentials.n8n_api and saved execution data. |
| report_page | Required url including the webhook path as a phone opens it, e.g. https://reports.example.com/webhook/hla-report. Omit the object to skip HLA 48 and links. The URL key grants access. Keep it private. |

### Models

`models.investigator` takes `choices` and `fallback`, e.g. `{choices: [deepseek, mistral], fallback: [claude, local]}`. Choices are cloud models one can ask for with `/investigate @name` (2 to 10 go through a Model Selector; the first is the default). The first cloud entry of `fallback` is the agent's fallback; the report writer (no tools) uses it and then `local`. The local model is never a choice. The older `chain: [a, b, ...]` still works and means `choices: [a]`, `fallback: [b, ...]`.

`models.test` (optional) names models to try with `/trends @name [question]`, e.g. `lab: {base_url: "http://192.0.2.60:1234/v1", model: your/model-id}`. Only that command uses them. The build rejects a name that is also a provider, a choice or part of a chain.

| Field | Meaning |
|---|---|
| base_url, model | Required. An OpenAI-compatible server as n8n reaches it, and the model id it expects |
| prompt | `compact` (default) sends the flagged rows only; `full` sends all rows and needs a much larger context |
| max_tokens, timeout_s | Defaults 8192 and 600. The longest `timeout_s` applies to all test models |
| token_env | Name of an n8n environment variable with the server's API key, sent as a Bearer token |

`models.daily_analyst.chain` is a required ordered list such as `[deepseek, claude, local]`, each tried in turn; it needs at least one cloud model, and `local` is tried last. Define every key used in `models.providers`.

| Provider key | Purpose and fallback |
|---|---|
| model | Required string from the provider catalogue. Confirm access and tool support, e.g. deepseek-chat. Example model availability and pricing are unverified. |
| via | `native` (DeepSeek's own API, the default) or `openrouter` for any model, e.g. `mistralai/mistral-5-flash`. Every OpenRouter provider uses the `deepseek` credential, of type OpenRouter. A key other than claude, deepseek or local needs `via: openrouter`. |
| max_tokens | Output limit, 8192 for cloud, 4096 for local |
| timeout_s | Local request timeout in seconds, default 1800 (the investigation's report writer waits at most 300). Cloud nodes ignore this field. |
| price_in, price_out | Numeric costs per million input and output tokens from your plan, e.g. 0.06 and 0.18. Missing prices contribute zero. Use consistent currency. |

Provider `cloud` (boolean), `models.cloud_allowed_default` (boolean) and `models.local_guard` fields `max_host_cpu_pct` and `min_host_mem_available_gb` (numbers, e.g. 85 and 4) are metadata. They do **not** prevent cloud requests or enforce load limits. Do not deploy if the configured providers cannot receive your data.

### Limits, schedules and redaction

| Group | Fields with defaults and purpose |
|---|---|
| budgets (required object) | max_tool_calls 12 per investigation agent, max_minutes 10 plus five minutes of workflow grace, max_concurrent_investigations 1, investigations_warn_per_day 10 (one Telegram warning when the next one starts) |
| budgets | max_range_hours 168, max_log_lines 200 (base request size), max_series 50, max_result_chars 6000 per tool result |
| correlation | window_minutes 10 for related alerts. dependency_depth is accepted metadata, e.g. 2. |
| context | knowledge_cap_chars 2500 per entity, history_incidents 3, dependency_depth 2 for context traversal |
| schedules | daily_trends list of HH:MM times `["07:00", "22:00"]`, inventory_sync `"06:30"`, audit_minutes 15. Use n8n's scheduler timezone. |
| schedules | kuma_poll_minutes 2, telegram_poll_seconds 10. The Telegram long poll takes 4 seconds less than the interval, at most 6, so the offset is saved before the next poll. Use 7 or more. |
| audit | log_max_age_minutes 30 before silence is stale. heartbeat_tag is descriptive, e.g. heartbeat. |
| redaction | patterns list of case-insensitive JavaScript regex strings, e.g. `['project-[0-9]+']`. ha_entity_denylist contains entity globs, e.g. `['person.*']`. document_services lists sensitive service IDs, e.g. [wiki], for log count summaries. Lists default to empty. |
| redaction.keep_lan_ips | Boolean, defaults to true. Set false to mask private IPs in redacted cloud results. Keep sensitive data out of notes and prompts regardless. |

## Entities and knowledge

Add a YAML object or an `entities:` list under hosts, services or storage. See [worker-vm](../inventory/hosts/worker-vm.yaml) and [apps](../inventory/services/apps.yaml).

| Fields | Meaning and example |
|---|---|
| id, kind | Required unique lowercase ID matching `^[a-z0-9][a-z0-9._-]*$` and node, vm, lxc, service, storage or external |
| title, short, description | Display text, table name up to seven characters (defaults to ID) and context text, e.g. Wiki, wiki, Internal documentation |
| display_name | Name in the daily report, up to 14 characters, e.g. IoT-Hub. Defaults to short, else the ID. The report also uses it where the model wrote the ID or the short name. |
| parent, depends_on, storage | Placement ID and lists of dependency and storage IDs, e.g. worker-vm, [wiki-db], [pool-a] |
| lifecycle, criticality | active (default), maintenance or disabled. Criticality low, medium (default), high or critical. |
| runtime, vmid | docker, systemd, ha-addon, bare or other. Integer guest ID from Proxmox, e.g. 401. |
| network | ip, hostname and ports from the host, e.g. 192.0.2.24, worker-vm and [9100] |
| resources | Numeric vcpu, memory_gb, disk_gb and threads from allocation, e.g. 2, 4, 40 and 2 |
| capabilities, tags, known_failure_modes | String lists for features, grouping and diagnostics, e.g. [docker], [lab], [queue backlog] |
| knowledge | List of Markdown basenames without extension, e.g. [worker-vm] loads knowledge/worker-vm.md |
| observability.prometheus | List of targets. Required job from Prometheus, optional instance such as 192.0.2.24:9100 and kind node_exporter, cadvisor, pve, smartctl, app or other |
| observability.loki, kuma | LogQL selector such as `{host="worker-vm"}` and exact monitor names from Kuma, e.g. [Wiki] |
| observability.pve_id | Exporter ID such as qemu/401, lxc/412, node/pve-lab or storage/pool-a |
| observability.cadvisor_name, systemd_unit | Container label or unit name, e.g. wiki-web-1 or nginx.service |
| observability.expect_metrics, expect_logs | Boolean audit expectations. Metrics default on. Logs default on for hosts and guests, off for services. |

## Policies and alert identity

- [policies.yaml](../inventory/policies.yaml) requires defaults.mode. Choose automatic, on_demand or disabled. Inactive hosts or ancestors disable investigation. The first matching rules entry wins. Each requires mode and a nonempty match. Combine host or qid globs, category, severity (warning or critical) and source (alertmanager, kuma, daily or manual). Optional note explains intent.
- on_demand_monitors skips exact Kuma monitor names, e.g. [Sandbox]. mute_days_on_false_positive defaults to 90 days. Zero also falls back to 90. exceptions entries require applies_to (ID globs) and text. Optional until is an ISO timestamp such as 2030-01-01T00:00:00Z.
- [qids.yaml](../inventory/qids.yaml) requires categories mapping names to alert IDs, e.g. `cpu: [cpu_busy]`. Optional prefix_categories entries need prefix and category. names maps qids to fingerprint templates such as `{disk|device}`. host_overrides maps patterns to IDs or hypervisor. pve_identity lists guest patterns such as `pve_*`. Changes can split incident history. Optional titles maps qids or `prefix*` patterns to short incident-card titles with the same placeholders plus `{host}`, e.g. `fs_used: "{mountpoint} filling"`. A title with an empty placeholder falls back to `<Category> issue · host`. Optional units maps qids to the unit of the rule's value on the card, e.g. `cpu_busy: '%'`.

## Queries, tools and runbooks

[Daily queries](../inventory/queries/daily.yaml) require window.days (7 fetched for charts), window.step (3h) and queries. Optional window.analysis_days defaults to days and is capped at days. The example uses 3 to match the analyst prompt. Each query requires qid, category, label, promql and dir. Use high or low for threshold direction, one or zero for expected state, info for display or vmup for guest status. Optional unit is text such as %. Numeric warn and crit can be null. Optional name builds the row name from series labels with the `{label}` or `{a|b}` syntax of qids.yaml names. Optional pick (lowest or highest) keeps one row per host for metrics that span many series: the series with the worst current value, named after it, with `+N` when N more series also flag warn or crit. The Kuma monitor uptime query uses both to name the failing monitor. Review exporter-specific selectors, Home Assistant sensors, GPU metrics and the `homelab:disk_role:info` recording rule. Provide one role series per device with a disk label or adapt the joins in the catalogue and tools.

[Tools](../inventory/tools) require tool and functions. Use prometheus, loki, proxmox, home_assistant or kuma. A tool description is optional. Every named function needs a description. Optional requires lists target variables such as instance. Use query, named queries or path templates with placeholders such as `${instance}`. Choose mode instant, range (default), patterns, lines, metric, alerts or discover. default_range falls back to 1h. limit sets raw log count, capped at 5000. Pattern grouping requests five times the base limit by default.

[Runbooks](../inventory/runbooks) require id, categories and baseline. Optional title and hints describe checks. Baseline entries require tool and function. Set target to subject (default), guest, parent, hypervisor or dependencies. Optional range overrides the function default, e.g. 6h. args passes a parameter map such as `{domain: sensor}`. Keep [prompt](../inventory/prompts) sections aligned with the [report parsers](ARCHITECTURE.md). Every shipped runbook ends with `loki failed_logins`, so each report lists the failed logins of the last 24 hours; remove that line from a runbook to leave them out.
