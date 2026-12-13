// Decide whether a new alert joins an open incident or opens a new one.
'use strict';
const { related } = require('./graph'); // @node-only

const ACTIVE = ['open', 'investigating', 'diagnosed'];
const REOPENABLE = ACTIVE.concat(['recovered']);

/**
 * @param alert {host, fingerprint}
 * @param incidents [{id, status, hosts[], services[], fingerprints[], opened_at, last_alert_at}]
 * @returns {action:'existing'|'join'|'open', incident_id?, reason}
 */
function correlate(inv, alert, incidents, nowIso) {
  const list = (incidents || []).filter(Boolean);
  for (const inc of list) {
    if (REOPENABLE.includes(inc.status) && (inc.fingerprints || []).includes(alert.fingerprint)) {
      return { action: 'existing', incident_id: inc.id, reason: `same fingerprint as ${inc.code || inc.id}` };
    }
  }
  const windowMs = (((inv.global.correlation || {}).window_minutes) || 10) * 60000;
  const now = Date.parse(nowIso);
  let best = null;
  for (const inc of list) {
    if (!ACTIVE.includes(inc.status)) continue;
    const last = Date.parse(inc.last_alert_at || inc.opened_at);
    if (!(now - last <= windowMs)) continue;
    const members = [].concat(inc.hosts || [], inc.services || []);
    for (const m of members) {
      const r = related(inv, alert.host, m);
      if (r.related && (!best || last > best.last)) best = { inc, last, reason: `${r.reason} (${m})` };
    }
  }
  if (best) return { action: 'join', incident_id: best.inc.id, reason: best.reason };
  return { action: 'open', reason: list.length ? 'no related open incident in the window' : 'no open incident' };
}

module.exports = { correlate }; // @node-only
