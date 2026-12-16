// Prometheus lookups for the cards: the rule query behind each alert (current value) and its worst value since
// the incident opened (peak). At most 10 alerts, critical first. One {skip} item when nothing needs a lookup.
// @lib alertvalue, fingerprint
const inv = $('Config').first().json.inventory;
const d = $('Decide').first().json;
const pn = $input.first().json;
if (!pn.card_ids.length) return [];
const refs = ($('Apply').first().json.result || {}).refs || {};
const idOf = (k) => (typeof k === 'string' ? (refs[k] ? Number(refs[k].id) : null) : (k === null || k === undefined ? null : Number(k)));
const ids = new Set(pn.card_ids);
const now = new Date().toISOString();
const url = inv.global.endpoints.prometheus.replace(/\/$/, '') + '/api/v1/query';
const targets = d.ops.alerts
  .map((a) => Object.assign({}, a, { incident_id: idOf(a.incident), q: ruleQuery(a.generator_url) }))
  .filter((a) => a.incident_id && ids.has(a.incident_id) && a.q && !a.q.forecast)
  .sort((x, y) => (y.severity === 'critical') - (x.severity === 'critical'))
  .slice(0, 10);
const out = [];
for (const a of targets) {
  const base = { url, fingerprint: a.fingerprint, labels: a.labels || {}, op: a.q.op, threshold: a.q.threshold, unit: unitFor(inv.qids, a.qid) };
  out.push({ json: Object.assign({ kind: 'current', qs: { query: a.q.expr } }, base) });
  out.push({ json: Object.assign({ kind: 'peak', qs: { query: peakQuery(a.q, pn.opened[a.incident_id] || now, now) } }, base) });
}
return out.length ? out : [{ json: { skip: true } }];
