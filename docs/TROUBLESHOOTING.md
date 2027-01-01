# Troubleshooting

Start with the first failed node and its input shape. Record workflow number, node, timestamp and HTTP status. Keep execution exports, headers, report keys and raw logs private.

| Symptom | Check or action |
|---|---|
| Build rejects YAML | Read the file and JSON pointer in the error. Check ID spelling, duplicate IPs, missing parents, knowledge basenames and host overrides. Validate again with `make build INVENTORY_DIR=./inventory.local`. |
| Minimal build still queries absent exporters | Tools, prompts, qids, daily queries and runbooks are inherited. Override the entire relevant file. Remove unsupported queries and preserve required keys. |
| Missing credentials or duplicate workflows | Compare names and credential types with [Installation](INSTALLATION.md). Check API project access and resolve duplicate HLA names before applying. |
| Cannot activate or execute a child | Inspect publication state and owner. Compare node versions in scripts/wf.mjs and individual builders with a staging export. Test native DeepSeek, convertToFile and respondToWebhook explicitly. |
| Database permission or missing function | Check database name, role and public schema privileges. Run HLA 99, then check `SELECT version FROM schema_migrations ORDER BY version;`. |
| No bot reply | Check HLA 02, HLA 05 (published only after HLA 45), bot environment access and HLA 60. Match sender and chat IDs. Remove other getUpdates consumers and competing webhooks. Inspect HLA 90 and failed executions during the 30-minute notification throttle. |
| Smoke fails | Use the production webhook path on staging, confirm HLA 01 is published and match the full Authorization header. Reapply if another build removed dist/ids.json. Check HLA 10 execution retention. |
| No incident card | Check disabled rules, ancestor lifecycle, mutes, correlation and existing alerts. The smoke qid is disabled intentionally. |
| Empty charts or missing evidence | Check Prometheus instance labels, recording rules, Loki selectors, scrape coverage and Grafana UIDs. Verify Proxmox certificate trust and read permissions. Check HLA 30 errors. |
| Only baseline evidence or thresholds | Inspect provider errors, model IDs, output limits, tool support and JSON parsing. Check the Writer branch in HLA 20 and model stages in HLA 45. |
| Missing cost data | Configure both n8n_api entries. Confirm HLA 47 can list and read completed executions with data before pruning. Set provider prices. |
| No report link | Set endpoints.report_page.url, rebuild and publish HLA 48. Evidence-only or incomplete investigations have no page link. Check Save and Save page. |
| Link without button | Telegram URL buttons require HTTPS. Test the exact URL from the phone's network. |
| Report 404 or load error | Verify the production path, published trigger, complete 32-hex key and row existence. A malformed, rotated or deleted key returns 404. A missing migration 006 can cause a database error. |
| Trigger remains after removing a feature | Deployment does not delete remote workflows. Review and deactivate the old trigger in n8n. |

For a controlled end-to-end check, follow [staging verification](INSTALLATION.md#8-verify-in-staging).
