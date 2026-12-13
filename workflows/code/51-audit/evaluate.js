// Pair responses with requests (by index) -> audit rows, transitions, reconcile alerts.
// @lib audit, toolresult
const inv = $('Config').first().json.inventory;
const reqs = $('Requests').all().map((i) => i.json);
const responses = {};
$input.all().forEach((it, i) => { responses[reqs[i].key] = httpToResponse(it.json); });
const l = $('Load').first().json;
const now = new Date().toISOString();
const ev = auditEvaluate(inv, responses, l.kuma, l.audit_state, now);
const alerts = reconcile(inv, responses.alerts, l.db_firing || [], now);
return [{ json: { p: { rows: ev.rows, state: ev.state }, message: ev.message, alerts } }];
