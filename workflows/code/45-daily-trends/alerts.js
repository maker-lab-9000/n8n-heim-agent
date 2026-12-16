// Findings (warning+) -> trend alerts for the incident manager; vanished ones resolve.
// @lib trends
const inv = $('Config').first().json.inventory;
const p = $('Analysis').first().json.p;
const s = $input.first().json;
const alerts = trendAlerts(inv, p.findings, s.firing_daily || [], new Date().toISOString(), $('Aggregate').first().json.payload);
return alerts.length && p.model !== 'none (thresholds only)' ? [{ json: { alerts } }] : [];
