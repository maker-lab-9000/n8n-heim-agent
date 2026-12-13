// Daily trend payload: fold query_range results into per-series rows.
'use strict';
const { seriesIdentity } = require('./fingerprint'); // @node-only

const DAY_S = 86400;
const TOP_ALERTS = 15;

function toFixed(v, d) {
  const f = Math.pow(10, d);
  return Math.sign(v) * Math.round(Math.abs(v) * f + 1e-9) / f;
}

function flagFor(cur, q) {
  if (cur === null || cur === undefined || Number.isNaN(cur)) return 'na';
  switch (q.dir) {
    case 'one': return cur >= 1 ? 'ok' : 'crit';
    case 'zero': return cur > 0 ? 'crit' : 'ok';
    case 'info': return 'ok';
    case 'vmup': return cur >= 1 ? 'ok' : 'na';
    case 'low': return cur <= q.crit ? 'crit' : cur <= q.warn ? 'warn' : 'ok';
    default: return cur >= q.crit ? 'crit' : cur >= q.warn ? 'warn' : 'ok';
  }
}

function validMatrix(d) { return d && typeof d === 'object' && d.data && Array.isArray(d.data.result); }

function aggregate(inv, results, nowIso) {
  const guestNames = {};
  for (const it of results) {
    if (it.query.qid !== 'pve_guest_info' || !validMatrix(it.data)) continue;
    for (const s of it.data.data.result) if (s.metric && s.metric.id && s.metric.name) guestNames[s.metric.id] = s.metric.name;
  }
  const invX = Object.assign({}, inv, { index: Object.assign({}, inv.index, { by_pve_id: Object.assign({}, guestNames, inv.index.by_pve_id) }) });

  // Prometheus returns window.days (7) for the page's sparklines; the analyst's numbers use the last analysis_days (3).
  const w = (inv.queries && inv.queries.window) || {};
  const winDays = w.days || 3;
  const aDays = Math.min(w.analysis_days || winDays, winDays);
  const categories = {};
  const alerts = [];
  const hosts = new Set();
  let crit = 0; let warn = 0; let na = 0;
  for (const it of results) {
    const q = it.query;
    if (q.qid === 'pve_guest_info') continue;
    if (it.error || !it.data || it.data.status !== 'success' || !validMatrix(it.data)) { na++; continue; }
    for (const s of it.data.data.result) {
      const ts = []; const vals = [];
      const tsAll = []; const valsAll = [];
      for (const [t, v] of s.values || []) { const n = Number(v); if (Number.isFinite(n)) { tsAll.push(Number(t)); valsAll.push(n); } }
      if (!valsAll.length) continue;
      const tEnd = tsAll[tsAll.length - 1];
      const dayAvgs = (days, t0, v0) => {
        const b = Array.from({ length: days }, () => []);
        t0.forEach((t, j) => { const age = Math.max(0, Math.min(days - 1, Math.floor((tEnd - t) / DAY_S))); b[days - 1 - age].push(v0[j]); });
        return b.map((x) => (x.length ? toFixed(x.reduce((p, q2) => p + q2, 0) / x.length, 3) : null));
      };
      const day7d = winDays > aDays ? dayAvgs(winDays, tsAll, valsAll) : null;
      tsAll.forEach((t, j) => { if (tEnd - t <= aDays * DAY_S) { ts.push(t); vals.push(valsAll[j]); } });
      const cur = vals[vals.length - 1];
      const first = vals[0];
      const day3d = dayAvgs(3, ts, vals);
      let changePct = first !== 0 ? toFixed((cur - first) / Math.abs(first) * 100, 1) : (cur !== 0 ? 100 : 0);
      if (q.unit === 'state' || q.unit === 'online') changePct = null;
      const flag = flagFor(cur, q);
      const id = seriesIdentity(invX, s.metric);
      if (!id) continue;
      hosts.add(id.host);
      const row = {
        host: id.host, label: q.label, name: id.name, unit: q.unit || '', qid: q.qid, category: q.category,
        current: toFixed(cur, 3), avg: toFixed(vals.reduce((x, y) => x + y, 0) / vals.length, 3),
        min: toFixed(Math.min(...vals), 3), max: toFixed(Math.max(...vals), 3), day3d, changePct, flag,
      };
      if (day7d) row.day7d = day7d;
      (categories[q.category] = categories[q.category] || []).push(row);
      if (flag === 'crit') { crit++; alerts.push(Object.assign({ sev: 'crit' }, row)); }
      else if (flag === 'warn') { warn++; alerts.push(Object.assign({ sev: 'warn' }, row)); }
    }
  }
  const rank = { crit: 0, warn: 1 };
  alerts.sort((a, b) => rank[a.sev] - rank[b.sev] || Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0));
  return {
    payload: {
      generatedAt: nowIso,
      windowDays: aDays,
      hosts: Array.from(hosts).sort(),
      counts: { crit, warn, naQueries: na },
      overall: crit ? 'critical' : warn ? 'warning' : 'healthy',
      categories,
      topAlerts: alerts.slice(0, TOP_ALERTS),
    },
    alerts,
  };
}

module.exports = { aggregate, flagFor, toFixed }; // @node-only
