// Alertmanager webhook (v4) -> alert records (lib/alerts.js).
// @lib alerts
const inv = $('Config').first().json.inventory;
const body = $('Alertmanager').first().json.body || {};
const alerts = normalizeAlertmanager(inv, body);
if (!alerts.length) return [];
return [{ json: { alerts, source: 'alertmanager', receiver: body.receiver || null, group_key: body.groupKey || null } }];
