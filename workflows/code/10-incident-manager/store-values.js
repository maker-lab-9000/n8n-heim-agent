// Prometheus answers -> alerts.value/peak rows (agent_alert_values). A key is set only when Prometheus answered:
// null = it answered without this series (the rule no longer matches); no key = no answer, the stored value stays.
// @lib alertvalue
const reqs = $('Value targets').all().map((i) => i.json);
const rows = {};
$input.all().forEach((it, i) => {
  const r = reqs[i];
  if (!r || r.skip) return;
  const row = rows[r.fingerprint] || (rows[r.fingerprint] = { fingerprint: r.fingerprint, threshold: r.threshold, op: r.op, unit: r.unit });
  const j = it.json || {};
  let body = j.data !== undefined ? j.data : j.body;
  try { body = typeof body === 'string' ? JSON.parse(body) : body; } catch (e) { body = null; }
  if (!(body && body.status === 'success' && body.data)) return;
  row[r.kind === 'peak' ? 'peak' : 'value'] = seriesFor(body.data.result, r.labels);
});
return [{ json: { rows: Object.values(rows) } }];
