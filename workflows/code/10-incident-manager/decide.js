// Alerts + DB state -> operations, notices, investigations (lib/incidents.js).
// @lib incidents
const inv = $('Config').first().json.inventory;
const input = $('When called').first().json;
const alerts = (input.alerts || []).map((a) => Object.assign({}, a, { source: a.source || input.source || 'alertmanager' }));
const now = new Date().toISOString();
const r = processAlerts(inv, alerts, $input.first().json.state, now);
return [{ json: Object.assign(r, { now, alerts_in: alerts }) }];
