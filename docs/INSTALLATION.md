# Installation

## 1. Prepare a test environment

Use a separate n8n instance or project and a dedicated database. The deployment script updates workflows by name. Reserve the `HLA ` prefix and use one workflow owner.

| Required | What to provide |
|---|---|
| Build machine | Git, Node.js 22+, npm, Make and Bash |
| Self-hosted n8n | Target 2.43.x with AI nodes, public API access and permission for HTTP node expressions to read the bot token from the environment |
| PostgreSQL | 14+ reachable from n8n, with an administrator for setup |
| Metrics and logs | Prometheus and Loki HTTP APIs reachable from n8n without additional authentication. Keep these endpoints on a trusted network. Match exporter labels to the inventory. |
| Messaging and inference | Dedicated Telegram bot and outbound access to Telegram and Anthropic or DeepSeek (direct or via OpenRouter) |

Alertmanager, Grafana, Proxmox VE, Home Assistant, Uptime Kuma, report pages, usage collection and a local analyst fallback are optional. Docker is needed only for `make test-db`.

## 2. Install and check the examples

Replace the repository URL with the clone URL from your Git host.

```sh
git clone '<INSERT_REPOSITORY_URL>' hla
cd hla
npm ci
make test
make build INVENTORY_DIR=./inventory
make build INVENTORY_DIR=./examples/minimal
```

Expect no test failures. Database tests skip by default. The reference build produces 19 workflows and the minimal build produces 16. No n8n connection is needed yet.

## 3. Create the database

In an administrative `psql` session on the target server, run the following once. The password prompts keep secrets out of SQL files.

```sql
CREATE ROLE agent LOGIN;
\password agent
CREATE DATABASE homelab_agent OWNER agent;
\connect homelab_agent
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO agent;
```

Allow connections from n8n in the database access rules. Test the role from an authorized client.

```sh
psql -h '<INSERT_DB_HOST>' -U agent -d homelab_agent -c 'SELECT current_user, current_database();'
```

## 4. Set up Telegram and local configuration

1. Create a dedicated bot with @BotFather. Set `HLA_TELEGRAM_BOT_TOKEN` in the environment of the n8n processes running the workflows and restart them. The Bot API uses the token in the URL path. Restrict access to workflow editing, executions and HTTP logs.
2. Start a private chat with the bot. Before activating HLA 02, inspect one Telegram `getUpdates` response in a trusted private client. Record `message.chat.id` and `message.from.id`. Disconnect that client. Use one poller per bot and remove any competing webhook.
3. Create an API key in n8n Settings → n8n API. Deployment lists workflows and credentials, creates and updates workflows and publishes versions. Smoke testing also reads executions.

```sh
cp .env.example .env
chmod 600 .env
cp -R examples/minimal inventory.local
```

Set `N8N_URL` and `N8N_API_KEY` in `.env`. Keep `INVENTORY_DIR=./inventory.local`. Edit the copied files using [Configuration](CONFIGURATION.md). Replace all example addresses, IDs, host descriptions, model IDs and selectors. Set the n8n schedule timezone to match `environment.timezone`. Review the automatic policy before activating it.

For a lab without Proxmox, keep a root node entity, remove the Proxmox endpoint and credential, and remove unrelated PVE metadata and queries. For a single cloud provider, keep just that provider in both chains and supply its credential. Review inherited queries even when an integration is omitted.

## 5. Create credentials in n8n

Use the exact **names** from your `global.yaml` credentials map. The deployment script resolves names to IDs. Keep credential names unique. The first three entries are required by the standard build, including when you have no Alertmanager sender.

| Key | n8n type | Value or source |
|---|---|---|
| postgres | Postgres | Database host, port, homelab_agent, agent and its password |
| alertmanager_webhook | Header Auth | Authorization header with value `Bearer <INSERT_WEBHOOK_SECRET>`. Generate a random secret and use it in step 7. |
| form_basic_auth | Basic Auth | Dedicated username and password for both forms |
| anthropic | Anthropic | Anthropic console key for claude |
| deepseek | DeepSeek or OpenRouter | Provider API key matching `via` |
| proxmox | Header Auth | Authorization set to `PVEAPIToken=user@pve!id=<INSERT_SECRET>`. Grant read-only PVEAuditor permissions to the account and token. Trust the server certificate in n8n. |
| home_assistant | Header Auth | Authorization set to `Bearer <INSERT_TOKEN>` from a non-admin profile |
| uptime_kuma | Basic Auth | Empty username and Kuma metrics API key as password |
| local_llm | OpenAI | Local OpenAI-compatible base URL ending in /v1 and the key expected by that server |
| n8n_api | Header Auth | X-N8N-API-KEY from n8n Settings with execution read access for HLA 47 |

For optional report pages, set `endpoints.report_page.url` to the full phone-reachable URL, for example `https://reports.example.com/webhook/hla-report`. Keep it on a LAN or private VPN. HTTP gives a text link, HTTPS also gives a button. **The link is the only access check.** Anyone with it can read the report until the key is rotated or its row is deleted. Avoid logging query strings.

## 6. Deploy and initialize

```sh
make build
make deploy
```

Check the inventory name in the build output. The preview **reads the live API**. Resolve missing credentials or duplicate names before continuing.

```sh
make deploy APPLY=1
```

This publishes sub-workflows and the error handler. HLA 05 waits for the activation below, because it calls HLA 45. Existing active triggers are republished too. For a fresh install, open **HLA 99 DB: Apply migrations** in n8n and run it manually. Confirm eight migration rows through `008_model_requested`. Run HLA 99 again after adding migrations, right after the deploy: until `007_card_values` is applied, HLA 10 stops before sending cards, and until `008_model_requested` is applied, HLA 20 stops at its Model step.

```sh
make deploy APPLY=1 ACTIVATE=1
```

Check published webhook, schedule and form triggers. Removing an optional workflow from the build leaves the old remote workflow in place. Disable it explicitly in n8n.

## 7. Connect optional services

For Alertmanager, merge this receiver into your configuration, route selected alerts to `hla`, and supply the same secret as the header credential without the Bearer prefix. Provide `qid`, `instance` and `severity` labels on alert rules. Use the production webhook path.

```yaml
receivers:
  - name: hla
    webhook_configs:
      - url: https://n8n.example.com/webhook/hla-alertmanager
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/hla-secret
```

For Grafana, run these grants after migration as an administrator. The relation list is derived from [dashboard queries](../scripts/dashboard.mjs). Review it when changing panels.

```sql
\connect homelab_agent
CREATE ROLE grafana_ro LOGIN;
\password grafana_ro
GRANT CONNECT ON DATABASE homelab_agent TO grafana_ro;
GRANT USAGE ON SCHEMA public TO grafana_ro;
GRANT SELECT (code, severity, status, title, hosts, services, opened_at, category)
  ON incidents TO grafana_ro;
GRANT SELECT (status, qid, host, incident_id, times_seen, first_seen) ON alerts TO grafana_ro;
GRANT SELECT (until) ON mutes TO grafana_ro;
GRANT SELECT (code, opened_at, status, severity, title, hosts, minutes_to_recover,
  confidence, agent_root_cause, diagnosis_correct, false_positive, actual_root_cause, resolution)
  ON incident_report TO grafana_ro;
GRANT SELECT (incident_id, false_positive) ON feedback TO grafana_ro;
GRANT SELECT (at, tool, suggestion) ON tooling_feedback TO grafana_ro;
GRANT SELECT (created_at, confidence, status) ON investigations TO grafana_ro;
GRANT SELECT (at, model, provider, input_tokens, output_tokens) ON model_usage TO grafana_ro;
GRANT SELECT (at, tool, function) ON investigation_steps TO grafana_ro;
GRANT SELECT (run_at, severity, host, metric, trend, summary, recommendation)
  ON findings TO grafana_ro;
GRANT SELECT (entity_id, checked_at, metrics_ok, logs_ok, kuma_ok, detail)
  ON audit_results TO grafana_ro;
```

Add a PostgreSQL datasource with UID `hla-postgres` and that login. Import [the dashboard](../grafana/agent-dashboard.json). Its **Investigation trigger** filter (All by default) narrows the investigation, tooling-feedback, tool-call and model-token panels to e.g. `telegram`; **Investigations per day by trigger** draws `budgets.investigations_warn_per_day` as a line. Limit datasource access to trusted users because these tables include incident details and operator feedback.

## 8. Verify in staging

- Send `/status`. Expect a reply within a polling cycle. Open the protected forms at `/form/hla-investigate` and `/form/hla-resolve`.
- Set `SMOKE_WEBHOOK_AUTH` to the complete Authorization value. Run `make smoke` immediately after activation. It sends a firing and a resolved test alert. Expect 401/403 without auth, two HTTP 200 responses and successful HLA 10 runs. Both examples disable notifications for qid `test`. A rebuild clears the deployment IDs required by smoke.
- Send `/investigate <entity-id> 2h` with an active target, then `/models` and `/investigate @<second choice> <entity-id>`. Verify evidence references. Try `/trends` and check for category results. These commands can incur model charges.
- If HLA 48 is enabled, open a report from Telegram on the intended device. Check that `/webhook/hla-report?k=bad` returns 404. Test `/export 7` and inspect the XLSX file. If enabled, check HLA 47 after ten minutes.

For missing replies, workflow errors or empty charts, use [Troubleshooting](TROUBLESHOOTING.md).
