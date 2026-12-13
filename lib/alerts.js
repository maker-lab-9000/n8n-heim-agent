// Normalize an Alertmanager webhook payload (v4) into alert records.
'use strict';
const { identifyAlert } = require('./fingerprint'); // @node-only

const ZERO_TIME = /^0001-01-01/;

function normalizeAlertmanager(inv, payload) {
  const list = payload && Array.isArray(payload.alerts) ? payload.alerts : [];
  const byFp = {};
  const order = [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const labels = a.labels || {};
    const ann = a.annotations || {};
    const id = identifyAlert(inv, labels);
    const rec = Object.assign(id, {
      status: a.status === 'resolved' ? 'resolved' : 'firing',
      source: 'alertmanager',
      alertname: String(labels.alertname || id.qid),
      labels,
      summary: String(ann.summary || labels.alertname || id.qid),
      description: String(ann.description || ann.summary || ''),
      starts_at: a.startsAt || null,
      ends_at: a.endsAt && !ZERO_TIME.test(a.endsAt) ? a.endsAt : null,
      generator_url: a.generatorURL || null,
      am_fingerprint: a.fingerprint || null,
    });
    const prev = byFp[rec.fingerprint];
    if (!prev) { byFp[rec.fingerprint] = rec; order.push(rec.fingerprint); continue; }
    // firing beats resolved; critical beats warning
    if ((rec.status === 'firing' && prev.status === 'resolved') ||
        (rec.status === prev.status && rec.severity === 'critical' && prev.severity !== 'critical')) byFp[rec.fingerprint] = rec;
  }
  return order.map((fp) => byFp[fp]);
}

module.exports = { normalizeAlertmanager }; // @node-only
