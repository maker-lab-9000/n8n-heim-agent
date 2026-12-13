// Observability audit (is every entity still sending metrics/logs, are its Kuma monitors up?)
// and the Prometheus alert reconcile (safety net for lost webhooks). Pure.
'use strict';
const { normalizeAlertmanager } = require('./alerts'); // @node-only

function promInstances(e) { return ((e.observability || {}).prometheus || []).map((p) => p.instance).filter(Boolean); }
/**
 * Is "no log line in log_max_age_minutes" a fault for this entity? Hosts and guests: yes by default (they
 * log all the time, and the heartbeat timer writes a line every 5 min). Services: no by default, since many
 * log only now and then (redis, prometheus, an idle worker); set expect_logs: true where silence is a fault.
 */
function expectsLogs(e) {
  const o = e.observability || {};
  if (!o.loki) return false;
  if (typeof o.expect_logs === 'boolean') return o.expect_logs;
  return e.kind !== 'service';
}
function active(inv) { return Object.values(inv.entities).filter((e) => (e.lifecycle || 'active') === 'active'); }

function auditRequests(inv, nowIso) {
  const ep = inv.global.endpoints;
  const prom = ep.prometheus.replace(/\/$/, '');
  const now = Math.floor(Date.parse(nowIso) / 1000);
  const age = ((inv.global.audit || {}).log_max_age_minutes) || 30;
  const out = [
    { key: 'up', url: `${prom}/api/v1/query`, qs: { query: 'up', time: now } },
    { key: 'alerts', url: `${prom}/api/v1/alerts`, qs: {} },
  ];
  for (const e of active(inv)) {
    const o = e.observability || {};
    if (!expectsLogs(e)) continue;
    out.push({ key: `logs:${e.id}`, url: `${ep.loki.replace(/\/$/, '')}/loki/api/v1/query`, qs: { query: `sum(count_over_time(${o.loki}[${age}m]))`, time: String(now) + '000000000' } });
  }
  return out;
}

function vectorOk(r) { return r && !r.error && r.data && Array.isArray(r.data.result); }

function auditEvaluate(inv, responses, kumaState, prevState, nowIso) {
  const age = ((inv.global.audit || {}).log_max_age_minutes) || 30;
  const up = {};
  const upOk = vectorOk(responses.up);
  if (upOk) for (const s of responses.up.data.result) up[s.metric.instance] = Number(s.value[1]);
  const mons = (kumaState && kumaState.monitors) || null;
  const rows = [];
  const state = {};
  let unknown = false;
  for (const e of active(inv)) {
    const o = e.observability || {};
    const insts = promInstances(e);
    const row = { entity_id: e.id, metrics_ok: null, logs_ok: null, kuma_ok: null, detail: {} };
    let checked = false;
    if (insts.length && o.expect_metrics !== false) {
      checked = true;
      if (upOk) {
        const bad = insts.filter((i) => up[i] !== 1);
        row.metrics_ok = bad.length === 0;
        if (bad.length) row.detail.metrics = bad.map((i) => (up[i] === undefined ? `${i} missing` : `up=${up[i]}`)).join(', ');
      } else unknown = true;
    }
    if (expectsLogs(e)) {
      checked = true;
      const r = responses[`logs:${e.id}`];
      if (vectorOk(r)) {
        const n = r.data.result.length ? Number(r.data.result[0].value[1]) : 0;
        row.logs_ok = n > 0;
        row.detail.log_lines = n;
      } else unknown = true;
    }
    if ((o.kuma || []).length && mons) {
      checked = true;
      const down = o.kuma.filter((m) => !mons[m] || mons[m].firing);
      row.kuma_ok = down.length === 0;
      if (down.length) row.detail.kuma = down.map((m) => (mons[m] ? `${m} down` : `${m} missing`)).join(', ');
    }
    if (!checked) continue;
    rows.push(row);
    state[e.id] = { metrics_ok: row.metrics_ok, logs_ok: row.logs_ok, kuma_ok: row.kuma_ok };
  }
  const describe = (r) => [r.metrics_ok === false && `no metrics (${r.detail.metrics})`, r.logs_ok === false && `no logs in ${age} min`, r.kuma_ok === false && `Kuma ${r.detail.kuma}`].filter(Boolean).join(', ');
  const bad = (s) => s && (s.metrics_ok === false || s.logs_ok === false || s.kuma_ok === false);
  const lines = [];
  for (const r of rows) {
    const prev = prevState ? prevState[r.entity_id] : undefined;
    const nowBad = bad(r);
    const changed = !prevState || ['metrics_ok', 'logs_ok', 'kuma_ok'].some((k) => r[k] !== null && prev && prev[k] !== null && prev[k] !== r[k]) || (!prev && nowBad);
    if (!changed) continue;
    if (nowBad) lines.push(`⚠️ ${r.entity_id}: ${describe(r)}`);
    else if (prevState && bad(prev)) lines.push(`✅ ${r.entity_id}: observability back`);
  }
  if (unknown && !(prevState && prevState.__unknown)) lines.push('❓ Prometheus or Loki did not answer; some checks are unknown.');
  state.__unknown = unknown;
  return { rows, state, message: lines.length ? `<b>Observability audit</b>\n${lines.join('\n')}` : null };
}

/** Prometheus' own alert list vs our firing alerts. Grace: 5 min for new firing, 10 min before resolving. */
function reconcile(inv, promResp, dbFiring, nowIso) {
  if (!promResp || promResp.error || !promResp.data || !Array.isArray(promResp.data.alerts)) return [];
  const now = Date.parse(nowIso);
  const firing = promResp.data.alerts.filter((x) => x.state === 'firing');
  const recs = normalizeAlertmanager(inv, { alerts: firing.map((x) => ({ status: 'firing', labels: x.labels, annotations: x.annotations || {}, startsAt: x.activeAt })) });
  const promFps = new Set(recs.map((r) => r.fingerprint));
  const dbFps = new Set((dbFiring || []).map((d) => d.fingerprint));
  const out = [];
  for (const r of recs) if (!dbFps.has(r.fingerprint) && now - Date.parse(r.starts_at) > 5 * 60000) out.push(Object.assign(r, { source: 'reconcile' }));
  for (const d of dbFiring || []) {
    if (promFps.has(d.fingerprint) || now - Date.parse(d.first_seen) < 10 * 60000) continue;
    const [host, qid, name] = d.fingerprint.split('|');
    out.push({ fingerprint: d.fingerprint, host, qid, name: name || '', category: 'other', severity: 'warning', status: 'resolved', source: 'reconcile',
      alertname: qid, labels: {}, summary: 'resolved (no longer firing in Prometheus; webhook missed)', starts_at: null });
  }
  return out;
}

/** Proxmox /cluster/resources vs the inventory's guests. */
function inventoryDiff(inv, resp) {
  const list = (resp && (resp.data || resp)) || [];
  const seen = new Set();
  const unknown = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!['qemu', 'lxc'].includes(r.type) || r.template) continue;
    seen.add(r.id);
    if (!inv.index.by_pve_id[r.id]) unknown.push({ pve_id: r.id, name: r.name || '', status: r.status || '' });
  }
  const gone = Object.values(inv.entities)
    .filter((e) => /^(qemu|lxc)\//.test(((e.observability || {}).pve_id) || '') && (e.lifecycle || 'active') !== 'disabled' && !seen.has(e.observability.pve_id))
    .map((e) => e.id);
  return { unknown, gone };
}

function inventoryDiffMessage(d) {
  if (!d.unknown.length && !d.gone.length) return null;
  const lines = ['<b>Inventory sync</b>'];
  for (const u of d.unknown) lines.push(`➕ ${u.pve_id} "${u.name}" (${u.status}) exists in Proxmox but is not in the inventory`);
  for (const g of d.gone) lines.push(`➖ ${g} is in the inventory but not in Proxmox (deleted? remove its file or set lifecycle: disabled)`);
  return lines.join('\n');
}

module.exports = { expectsLogs, auditRequests, auditEvaluate, reconcile, inventoryDiff, inventoryDiffMessage }; // @node-only
