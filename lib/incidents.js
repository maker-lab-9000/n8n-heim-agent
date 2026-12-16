// Incident manager core: a batch of normalized alerts + current DB state ->
// database operations, Telegram notices and investigations to start. Pure.
'use strict';
const { correlate } = require('./correlate'); // @node-only
const { resolveMode, isMuted } = require('./policy'); // @node-only
const { guestOf } = require('./graph'); // @node-only
const { titleFor } = require('./fingerprint'); // @node-only

const SEV = { info: 0, warning: 1, critical: 2 };
const MODE = { disabled: 0, on_demand: 1, automatic: 2 };
const ACTIVE = ['open', 'investigating', 'diagnosed'];

function maxBy(rank, a, b) { return (rank[b] || 0) > (rank[a] || 0) ? b : a; }
function union(a, b) { return Array.from(new Set([].concat(a || [], b || []))); }

/** Hosts (infrastructure) and services an alert is about. */
function subjectsOf(inv, alert) {
  const e = inv.entities[alert.host];
  const hosts = [];
  const services = [];
  if (e && e.kind === 'service') { services.push(alert.host); const g = guestOf(inv, alert.host); hosts.push(g || alert.host); }
  else hosts.push(alert.host);
  const svc = alert.name && inv.index.by_cadvisor[alert.name];
  if (svc && !services.includes(svc)) services.push(svc);
  return { hosts, services };
}

const CATEGORY_WORD = { cpu: 'CPU', memory: 'Memory', temperature: 'Temperature', disk: 'Disk', diskHealth: 'Disk health', network: 'Network',
  availability: 'Availability', observability: 'Monitoring', container: 'Container', other: 'Other' };

/** Short human title: the daily analyst's, then qids.yaml titles:, then "<Category> issue · host". */
function titleOf(inv, alert) {
  const t = String(alert.title || '').trim() || titleFor(inv.qids, alert.qid, alert.labels, alert.host, alert.name)
    || `${CATEGORY_WORD[alert.category] || 'Other'} issue · ${alert.host}`;
  return t.length > 40 ? `${t.slice(0, 39)}…` : t;
}

function processAlerts(inv, alerts, state, nowIso) {
  const incidents = (state.incidents || []).map((i) => Object.assign({}, i, { fingerprints: (i.fingerprints || []).slice() }));
  const alertState = Object.assign({}, state.alerts || {});
  const ops = { incidents_new: [], incidents_update: [], alerts: [], events: [] };
  const notices = [];
  const investigate = [];
  const updates = new Map(); // id -> update op
  const touched = new Set(); // incident ids/refs with a resolved alert in this batch
  let n = 0;
  const byKey = (k) => incidents.find((i) => i.id === k);
  const upd = (id) => { if (!updates.has(id)) updates.set(id, { id }); return updates.get(id); };

  for (const a of alerts) {
    const prev = alertState[a.fingerprint];
    if (a.status === 'resolved') {
      if (!prev || prev.status === 'resolved') continue;
      alertState[a.fingerprint] = Object.assign({}, prev, { status: 'resolved' });
      ops.alerts.push(Object.assign({}, a, { incident: prev.incident_id || null, mode: null }));
      ops.events.push({ fingerprint: a.fingerprint, incident: prev.incident_id || null, event: 'resolved', severity: a.severity });
      if (prev.incident_id) touched.add(prev.incident_id);
      continue;
    }
    const pol = resolveMode(inv, a);
    if (isMuted(state.mutes, a.fingerprint, nowIso)) {
      ops.alerts.push(Object.assign({}, a, { incident: null, mode: 'muted' }));
      if (!prev || prev.status !== 'firing') ops.events.push({ fingerprint: a.fingerprint, incident: null, event: 'muted', severity: a.severity });
      alertState[a.fingerprint] = { status: 'firing', incident_id: null, severity: a.severity };
      continue;
    }
    if (pol.mode === 'disabled') {
      ops.alerts.push(Object.assign({}, a, { incident: null, mode: 'disabled' }));
      alertState[a.fingerprint] = { status: 'firing', incident_id: null, severity: a.severity };
      continue;
    }
    // Still firing on an incident that was closed, resolved or dismissed: stays with it, quietly.
    // A new incident opens only once the alert has cleared and fires again.
    if (prev && prev.status === 'firing' && prev.incident_id && typeof prev.incident_id !== 'string' && !byKey(prev.incident_id)) {
      ops.alerts.push(Object.assign({}, a, { incident: prev.incident_id, mode: pol.mode, correlation: 'still firing on a closed incident' }));
      alertState[a.fingerprint] = Object.assign({}, prev, { severity: a.severity });
      continue;
    }
    const subj = subjectsOf(inv, a);
    const c = correlate(inv, a, incidents, nowIso);
    if (c.action === 'open') {
      const ref = `new${++n}`;
      const inc = { id: ref, ref, status: 'open', title: titleOf(inv, a), category: a.category || 'other', severity: a.severity || 'warning',
        hosts: subj.hosts, services: subj.services, source: a.source || 'alertmanager', mode: pol.mode,
        opened_at: nowIso, last_alert_at: nowIso, fingerprints: [a.fingerprint] };
      incidents.push(inc);
      ops.incidents_new.push({ ref, status: 'open', title: inc.title, category: inc.category, severity: inc.severity, hosts: inc.hosts,
        services: inc.services, source: inc.source, mode: inc.mode, opened_at: nowIso, last_alert_at: nowIso, correlation_note: c.reason });
      ops.alerts.push(Object.assign({}, a, { incident: ref, mode: pol.mode, correlation: c.reason }));
      ops.events.push({ fingerprint: a.fingerprint, incident: ref, event: 'firing', severity: a.severity });
      notices.push({ type: 'new', incident: ref, fingerprint: a.fingerprint, mode: pol.mode });
      if (pol.mode === 'automatic') investigate.push(ref);
      alertState[a.fingerprint] = { status: 'firing', incident_id: ref, severity: a.severity };
      continue;
    }
    const inc = byKey(c.incident_id);
    const isNewRef = typeof inc.id === 'string';
    const sevUp = (SEV[a.severity] || 0) > (SEV[inc.severity] || 0);
    const wasFiring = prev && prev.status === 'firing' && prev.incident_id === inc.id;
    const reopened = inc.status === 'recovered';
    const hostsNew = union(inc.hosts, subj.hosts);
    const svcNew = union(inc.services, subj.services);
    const grows = hostsNew.length !== inc.hosts.length || svcNew.length !== inc.services.length;
    const modeUp = (MODE[pol.mode] || 0) > (MODE[inc.mode] || 0);
    if (!inc.fingerprints.includes(a.fingerprint)) inc.fingerprints.push(a.fingerprint);
    inc.hosts = hostsNew; inc.services = svcNew;
    inc.last_alert_at = nowIso;
    if (sevUp) inc.severity = a.severity;
    if (modeUp) inc.mode = pol.mode;
    if (reopened) inc.status = 'open';
    ops.alerts.push(Object.assign({}, a, { incident: inc.id, mode: pol.mode, correlation: c.reason }));
    alertState[a.fingerprint] = { status: 'firing', incident_id: inc.id, severity: a.severity };
    const event = !wasFiring ? 'firing' : sevUp ? 'escalated' : null;
    if (event) ops.events.push({ fingerprint: a.fingerprint, incident: inc.id, event, severity: a.severity });
    if (isNewRef) {
      const nw = ops.incidents_new.find((x) => x.ref === inc.id);
      Object.assign(nw, { hosts: inc.hosts, services: inc.services, severity: inc.severity, mode: inc.mode });
    } else if (event || grows || reopened || modeUp) {
      const u = upd(inc.id);
      Object.assign(u, { severity: inc.severity, last_alert_at: nowIso, hosts: inc.hosts, services: inc.services });
      if (modeUp) u.mode = inc.mode;
      if (reopened) Object.assign(u, { status: 'open', recovered_at: null });
    }
    // the card is edited in place; only an escalation to critical gets its own message
    if (reopened || !wasFiring || sevUp) notices.push({ type: 'update', incident: inc.id, fingerprint: a.fingerprint, mode: inc.mode, reason: c.reason });
    if (reopened) notices.push({ type: 'refiring', incident: inc.id, fingerprint: a.fingerprint, mode: inc.mode });
    if (sevUp && a.severity === 'critical' && !reopened && !isNewRef) notices.push({ type: 'escalated', incident: inc.id, fingerprint: a.fingerprint, mode: inc.mode });
    if (reopened && inc.mode === 'automatic') investigate.push(inc.id);
  }

  for (const id of touched) {
    const inc = byKey(id);
    if (!inc || !ACTIVE.includes(inc.status) || typeof id === 'string') continue;
    const stillFiring = inc.fingerprints.some((fp) => alertState[fp] && alertState[fp].status === 'firing');
    if (stillFiring) { notices.push({ type: 'update', incident: id }); continue; }
    inc.status = 'recovered';
    const u = upd(id);
    Object.assign(u, { status: 'recovered', recovered_at: nowIso });
    notices.push({ type: 'recovered', incident: id });
  }
  ops.incidents_update = Array.from(updates.values());
  return { ops, notices, investigate: Array.from(new Set(investigate)) };
}

module.exports = { processAlerts, subjectsOf }; // @node-only
