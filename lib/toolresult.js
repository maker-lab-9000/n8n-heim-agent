// Summarize the HTTP responses of one planned tool call into compact JSON for the agent.
'use strict';
const { summarizeMatrix, summarizeVector, compactStreams, streamLines, aroundLines, parseKumaMetrics } = require('./summarize'); // @node-only
const { hostFromInstance } = require('./fingerprint'); // @node-only
const { redactObject } = require('./redact'); // @node-only
const { exploreUrl } = require('./evidence'); // @node-only
const { globMatch } = require('./util'); // @node-only

function respError(r) {
  if (r === undefined || r === null) return 'no response';
  if (typeof r === 'object' && r.error && !r.data) return String(r.error.message || r.error);
  if (typeof r === 'object' && r.status && r.status !== 'success' && r.status !== 200 && !Array.isArray(r.data)) return String(r.error || r.errorType || `status ${r.status}`);
  return null;
}

/** One HTTP Request node output item (fullResponse, text format) -> parsed body or {error}. */
function httpToResponse(j) {
  if (j && j.error) return { error: String((j.error && j.error.message) || j.error) };
  const body = j.body !== undefined ? j.body : j.data;
  let parsed = body;
  if (typeof body === 'string') { try { parsed = JSON.parse(body); } catch (e) { parsed = body; } }
  if (Number(j.statusCode) >= 400) {
    const msg = parsed && typeof parsed === 'object' ? ((parsed.error && parsed.error.message) || parsed.error || parsed.message || JSON.stringify(parsed)) : String(body || j.statusMessage || '');
    return { error: `HTTP ${j.statusCode}: ${String(msg).slice(0, 300)}` };
  }
  return parsed;
}

function relabel(inv, series) {
  for (const s of series) {
    const l = s.labels || {};
    if (l.instance) {
      const h = hostFromInstance(inv, l.instance);
      if (h) { l.host = h; delete l.instance; }
    }
    if (l.id && inv.index.by_pve_id[l.id]) l.guest = inv.index.by_pve_id[l.id];
    delete l.job;
  }
  return series;
}

function isoS(s) { return s ? new Date(Number(s) * 1000).toISOString().slice(0, 19) + 'Z' : null; }

function guestByVmid(inv, vmid) {
  for (const t of ['qemu', 'lxc']) { const id = inv.index.by_pve_id[`${t}/${vmid}`]; if (id) return id; }
  return vmid ? String(vmid) : null;
}

function largestArray(obj, parent, key, best) {
  if (Array.isArray(obj)) {
    if (!best.arr || obj.length > best.arr.length) Object.assign(best, { arr: obj, parent, key });
    obj.forEach((x, i) => largestArray(x, obj, i, best));
  } else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) largestArray(v, obj, k, best);
  return best;
}

/** Stringify, halving the largest array until it fits. */
function fitJson(data, max) {
  let text = JSON.stringify(data);
  for (let i = 0; i < 30 && text.length > max; i++) {
    const b = largestArray(data, null, null, {});
    if (!b.arr || b.arr.length <= 1 || !b.parent) break;
    const keep = Math.floor(b.arr.length / 2);
    b.parent[b.key] = b.arr.slice(0, keep);
    if (!Array.isArray(b.parent)) b.parent[`${b.key}_omitted`] = (b.parent[`${b.key}_omitted`] || 0) + b.arr.length - keep;
    text = JSON.stringify(data);
  }
  return text.length > max ? JSON.stringify({ truncated: true, text: text.slice(0, max - 60) }) : text;
}

function isDocumentService(inv, meta) {
  const docs = (inv.global.redaction || {}).document_services || [];
  return docs.some((d) => meta.target === d || (inv.entities[meta.target] || {}).parent === d || globMatch(d + '*', meta.target));
}

function summarizeToolResult(inv, meta, responses, opts) {
  const o = opts || {};
  const budgets = inv.global.budgets || {};
  const maxChars = budgets.max_result_chars || 6000;
  const maxSeries = budgets.max_series || 50;
  const out = { tool: meta.tool, function: meta.function, target: meta.target, range: meta.range_s ? `${Math.round(meta.range_s / 60)}m` : 'now' };
  if (meta.notes && meta.notes.length) out.notes = meta.notes;
  const g = inv.global.endpoints.grafana || {};
  let evidenceUrl = null;

  if (meta.tool === 'prometheus') {
    if (meta.mode === 'alerts') {
      const r = responses.alerts; const e = respError(r);
      if (e) out.error = e;
      else out.alerts = ((r.data && r.data.alerts) || []).filter((a) => a.state === 'firing').map((a) => ({
        alertname: a.labels.alertname, severity: a.labels.severity, qid: a.labels.qid,
        host: hostFromInstance(inv, a.labels.instance) || inv.index.by_pve_id[a.labels.id] || a.labels.instance || null,
        since: a.activeAt, summary: (a.annotations || {}).summary,
      }));
    } else if (meta.mode === 'discover') {
      const r = responses.names; const e = respError(r);
      if (e) out.error = e;
      else { const all = (r.data || []).filter((n) => n.includes(meta.filter)); out.metrics = all.slice(0, meta.limit || 60); out.total = all.length; }
    } else {
      out.results = {};
      for (const key of Object.keys(meta.queries || {})) {
        const r = responses[key]; const e = respError(r);
        if (e) { out.results[key] = { error: e }; continue; }
        const res = r.data && r.data.resultType === 'matrix' ? summarizeMatrix(r, responses[key + '__baseline'], maxSeries) : summarizeVector(r, maxSeries);
        relabel(inv, res.series);
        out.results[key] = res.omitted ? res : { series: res.series };
      }
      const firstQ = Object.values(meta.queries || {})[0];
      if (firstQ) evidenceUrl = exploreUrl(g.url, g.prometheus_uid, firstQ, meta.start, meta.end);
    }
  } else if (meta.tool === 'loki') {
    const r = responses.logs; let e = respError(r);
    const after = meta.at ? respError(responses.logs_after) : null;
    if (meta.at && !(e && after)) {
      // one side of logs_around is still worth reading
      if (e || after) out.incomplete = `the lines ${e ? 'before' : 'after'} that moment could not be read: ${e || after}`;
      e = null;
    }
    if (e) out.error = e;
    else {
      const streams = (x) => (x && x.data && x.data.result) || [];
      const result = streams(r).concat(meta.at ? streams(responses.logs_after) : []);
      if (meta.mode === 'metric') out.series = relabel(inv, summarizeMatrix(r, null, maxSeries).series);
      else if (meta.mode === 'patterns') Object.assign(out, compactStreams(result, 25));
      else if (meta.at) {
        const a = aroundLines(result, BigInt(Math.round(meta.at * 1000)) * 1000000n, maxChars * 0.85);
        out.lines = a.lines;
        if (a.repeats.length) out.repeats = a.repeats;
        if (a.omitted) out.omitted = a.omitted;
        const full = [['before', r], ['after', responses.logs_after]].filter(([, x]) => streams(x).reduce((n, st) => n + (st.values || []).length, 0) >= meta.raw_limit).map(([k]) => k);
        if (full.length) out.cut = `more than ${meta.raw_limit} lines ${full.join(' and ')} that moment: only the nearest were read; narrow it with query`;
      } else out.lines = streamLines(result, meta.limit || 100);
      if (o.cloud && isDocumentService(inv, meta)) {
        if (out.patterns) out.patterns = out.patterns.map((p) => Object.assign({}, p, { example: '[document service log body removed]' }));
        if (out.lines) {
          out.line_count = out.lines.length + (out.repeats || []).reduce((n, p) => n + p.count, 0) + (out.omitted || 0);
          out.lines = [`[document service log bodies removed: ${out.line_count} lines]`];
          delete out.repeats; delete out.omitted;
        }
      }
      if (o.cloud && meta.function === 'failed_logins') {
        // all hosts in one query: hide the text of the document services only, keep that it happened
        const docs = (inv.global.redaction || {}).document_services || [];
        out.patterns = out.patterns.map((p) => (docs.some((d) => String(p.source).split('/').some((x) => x.startsWith(d))) ? Object.assign({}, p, { example: '[document service log body removed]' }) : p));
      }
      if (meta.function === 'failed_logins' && !out.patterns.length) out.hint = 'No failed logins in this range.';
      else if (meta.filtered && !out.error && !(out.patterns || out.lines || []).length) out.hint = 'No line matches the filter in this window. Run the same filter at a time when it worked: lines there and none here mean the event did not reach this service.';
      else if (!out.error && !(out.patterns || out.lines || out.series || []).length) {
        out.hint = 'No lines matched. Docker logs carry no level label (filter text); check the selector with loki.log_volume.';
        for (const e of Object.values(inv.entities)) {
          const sel = e.observability && e.observability.loki;
          if (sel && e.kind !== 'service' && meta.query.replace(/\s/g, '').includes(`host="${e.id}"`) && !sel.includes(`host="${e.id}"`)) out.hint = `Loki does not label ${e.id} host="${e.id}"; its selector is ${sel}. ` + out.hint;
        }
      }
    }
    evidenceUrl = exploreUrl(g.url, g.loki_uid, meta.query, meta.start, meta.end);
  } else if (meta.tool === 'proxmox') {
    const r = responses.api; const e = respError(r);
    if (e) out.error = e;
    else {
      const d = r.data !== undefined ? r.data : r;
      if (meta.function === 'recent_tasks') {
        out.tasks = (d || []).filter((t) => !meta.start || Number(t.starttime) >= meta.start).map((t) => ({
          type: t.type, guest: guestByVmid(inv, t.id), status: t.status || 'running', start: isoS(t.starttime), end: isoS(t.endtime),
          duration_s: t.endtime ? Number(t.endtime) - Number(t.starttime) : null, user: t.user, upid: t.upid,
        }));
      } else if (meta.function === 'storage_status') {
        out.storages = (d || []).map((s) => ({ storage: s.storage, type: s.type, used_pct: s.total ? Math.round(1000 * s.used / s.total) / 10 : null, total_gb: s.total ? Math.round(s.total / 1e9) : null, active: !!s.active, enabled: s.enabled !== 0 }));
      } else if (meta.function === 'cluster_resources') {
        out.resources = (d || []).map((x) => ({ id: x.id, type: x.type, name: inv.index.by_pve_id[x.id] || x.name || x.storage, status: x.status,
          cpu: x.cpu !== undefined ? Math.round(x.cpu * 1000) / 1000 : undefined, mem_pct: x.maxmem ? Math.round(1000 * x.mem / x.maxmem) / 10 : undefined, disk_pct: x.maxdisk ? Math.round(1000 * x.disk / x.maxdisk) / 10 : undefined }));
      } else if (meta.function === 'task_log') {
        out.lines = (d || []).map((l) => l.t).slice(-100);
      } else out.data = d;
    }
  } else if (meta.tool === 'home_assistant') {
    const r = responses.api; const e = respError(r);
    if (e) out.error = e;
    else if (meta.function === 'states') {
      if (Array.isArray(r)) {
        const list = r.filter((s) => (!meta.domain || String(s.entity_id).startsWith(meta.domain + '.')) && (!meta.state || s.state === meta.state))
          .map((s) => ({ entity_id: s.entity_id, state: s.state, last_changed: s.last_changed, name: s.attributes && s.attributes.friendly_name }));
        if (meta.state) {
          // groups first, whole: the device or integration is usually the first word of the entity id (sensor.tomorrow_io_temp -> tomorrow);
          // then the 30 that changed most recently, so a long list still fits the result budget
          const n = new Map();
          for (const s of list) { const g = String(s.entity_id).split('.').slice(1).join('.').split('_')[0]; n.set(g, (n.get(g) || 0) + 1); }
          out.groups = [...n].sort((a, b) => b[1] - a[1]).map(([group, c]) => ({ group, n: c }));
          out.states = list.slice().sort((a, b) => String(b.last_changed || '').localeCompare(String(a.last_changed || ''))).slice(0, 30);
          if (list.length > 30) out.more = list.length - 30;
        } else out.states = list;
      } else out.state = r;
    } else if (meta.function === 'history') {
      out.changes = (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : []).map((x) => ({ at: x.last_changed, state: x.state }));
    } else if (meta.function === 'logbook') {
      out.entries = (Array.isArray(r) ? r : []).map((x) => ({ at: x.when, name: x.name, message: x.message, entity_id: x.entity_id }));
    } else out.data = r;
  } else if (meta.tool === 'kuma') {
    const r = responses.metrics;
    const text = typeof r === 'string' ? r : r && (r.data || r.body);
    if (typeof text !== 'string') out.error = respError(r) || 'Uptime Kuma returned no metrics';
    else {
      let mons = parseKumaMetrics(text);
      if (meta.monitors) {
        const want = new Set(meta.monitors);
        out.missing = meta.monitors.filter((m) => !mons.some((x) => x.name === m));
        mons = mons.filter((m) => want.has(m.name));
      }
      out.monitors = mons.sort((a, b) => (a.status === 0 ? 0 : 1) - (b.status === 0 ? 0 : 1)).map((m) => ({ name: m.name, status_text: m.status_text, response_ms: m.response_ms, cert_days: m.cert_days, type: m.type }));
    }
  }

  const redCfg = Object.assign({}, inv.global.redaction || {}, o.cloud ? {} : { keep_lan_ips: true });
  const clean = redactObject(out, redCfg);
  const text = fitJson(clean, maxChars);
  return { ok: !out.error, text, evidence_url: evidenceUrl, summary_line: `${meta.tool}.${meta.function} ${meta.target}` };
}

module.exports = { summarizeToolResult, fitJson, httpToResponse }; // @node-only
