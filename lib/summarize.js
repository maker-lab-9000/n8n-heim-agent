// Turn raw Prometheus / Loki / Kuma responses into compact, token-cheap summaries.
'use strict';

function round3(x) { return Math.round(x * 1000) / 1000; }
function isoS(sec) { return new Date(sec * 1000).toISOString().slice(0, 19) + 'Z'; }
function mean(a) { return a.reduce((x, y) => x + y, 0) / a.length; }

/** values: [[ts, "v"], ...] -> {current, avg, min, max, trend, onset, max_at (spikes)} or null */
function seriesStats(values) {
  const pts = (values || []).map(([t, v]) => [Number(t), Number(v)]).filter(([, v]) => Number.isFinite(v));
  if (!pts.length) return null;
  const vals = pts.map((p) => p[1]);
  const n = vals.length;
  const q = Math.max(1, Math.floor(n / 4));
  const early = vals.slice(0, q);
  const late = vals.slice(n - q);
  const eMean = mean(early);
  const lMean = mean(late);
  const avg = mean(vals);
  const max = Math.max(...vals);
  const min = Math.min(...vals);
  const sorted = vals.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(n / 2)];
  let trend = 'stable';
  const scale = Math.max(Math.abs(eMean), Math.abs(lMean), 1e-9);
  if (n >= 4 && max > 3 * Math.max(median, 1e-9) && lMean < max / 2 && eMean < max / 2) trend = 'spike';
  else if ((lMean - eMean) / scale > 0.1) trend = 'rising';
  else if ((eMean - lMean) / scale > 0.1) trend = 'falling';
  const sd = Math.sqrt(mean(early.map((v) => (v - eMean) ** 2)));
  const thr = Math.max(3 * sd, 0.5 * Math.abs(eMean), 1e-6);
  let onset = null;
  for (let i = q; i < n; i++) {
    if (Math.abs(vals[i] - eMean) > thr) { onset = isoS(pts[i][0]); break; }
  }
  return Object.assign({ current: round3(vals[n - 1]), avg: round3(avg), min: round3(min), max: round3(max), trend, onset },
    trend === 'spike' ? { max_at: isoS(pts[vals.indexOf(max)][0]) } : {});
}

function pruneLabels(metric) {
  const m = Object.assign({}, metric || {});
  delete m.__name__;
  for (const k of Object.keys(m)) {
    if (k.startsWith('container_label_')) delete m[k];
    else if (k === 'id' && String(m[k]).startsWith('/')) delete m[k];
    else if (k === 'image' && m.name) delete m[k];
  }
  return m;
}

function signature(labels) {
  return JSON.stringify(Object.keys(labels).sort().map((k) => [k, labels[k]]));
}

function summarizeMatrix(data, baselineData, maxSeries) {
  const result = (data && data.data && data.data.result) || [];
  const base = {};
  const baseList = [];
  for (const r of (baselineData && baselineData.data && baselineData.data.result) || []) {
    const v = Number(r.value && r.value[1]);
    if (!Number.isFinite(v)) continue;
    const l = pruneLabels(r.metric);
    base[signature(l)] = round3(v);
    baseList.push([l, round3(v)]);
  }
  const subsetMatch = (labels) => {
    const hits = baseList.filter(([bl]) => Object.keys(bl).every((k) => labels[k] === bl[k]));
    return hits.length === 1 ? hits[0][1] : undefined;
  };
  const series = [];
  for (const r of result.slice(0, maxSeries)) {
    const labels = pruneLabels(r.metric);
    const st = seriesStats(r.values);
    if (!st) continue;
    const sig = signature(labels);
    const b = base[sig] !== undefined ? base[sig] : subsetMatch(labels);
    series.push(Object.assign({ labels }, st, b !== undefined ? { baseline_24h: b } : {}));
  }
  return { series, omitted: Math.max(0, result.length - maxSeries) };
}

function summarizeVector(data, maxSeries) {
  const result = (data && data.data && data.data.result) || [];
  const series = [];
  for (const r of result.slice(0, maxSeries)) {
    const v = Number(r.value && r.value[1]);
    series.push({ labels: pruneLabels(r.metric), value: Number.isFinite(v) ? round3(v) : null });
  }
  return { series, omitted: Math.max(0, result.length - maxSeries) };
}

const VARIABLE = /(\b\d{1,3}(?:\.\d{1,3}){3}\b)|\d{4}-\d\d-\d\d[T ][\d:.,]+Z?|\b[0-9a-f]{12,}\b|\b0x[0-9a-f]+\b|\d+\.\d+|\d{4,}|\d+/gi;
// eslint-disable-next-line no-control-regex -- ANSI colour codes start with ESC (0x1b)
const ANSI = /\x1b?\[[0-9;]{1,8}m/g;
function shape(text) { return text.replace(VARIABLE, (m, ip) => ip || '#'); }

function streamSource(s) {
  const who = s.container_name || s.unit || s.job || '?';
  let tag = `${s.host || s.hostname || '?'}/${who}`;
  if (s.level) tag += ` [${s.level}]`;
  return tag;
}

/** Loki streams -> newest-first patterns {count, first_seen, last_seen, source, example}. */
function compactStreams(result, limit, lineChars) {
  const maxChars = lineChars || 300;
  const entries = [];
  for (const s of result || []) for (const [ts, line] of s.values || []) entries.push([BigInt(ts), streamSource(s.stream || {}), line]);
  entries.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));
  const groups = new Map();
  const seen = new Set();
  let truncated = false;
  for (const [ts, src, line] of entries) {
    const text = String(line).replace(ANSI, '').split(/\s+/).join(' ').trim();
    const dupKey = ts + '\u0000' + text;
    if (seen.has(dupKey)) continue;
    seen.add(dupKey);
    const key = src + '\u0000' + shape(text);
    const g = groups.get(key);
    if (!g) {
      if (groups.size >= limit) { truncated = true; continue; }
      groups.set(key, { count: 1, first: ts, last: ts, source: src, example: text.length > maxChars ? text.slice(0, maxChars) + '…' : text });
    } else { g.count += 1; g.first = ts; }
  }
  const iso = (ns) => isoS(Number(ns / 1000000000n));
  const patterns = Array.from(groups.values()).map((g) => ({ count: g.count, first_seen: iso(g.first), last_seen: iso(g.last), source: g.source, example: g.example }));
  patterns.sort((a, b) => b.count - a.count || (a.last_seen < b.last_seen ? 1 : -1));
  return { raw_lines: seen.size, patterns, truncated };
}

/** Loki streams -> newest-first plain lines (bounded). */
function streamLines(result, limit, lineChars) {
  const maxChars = lineChars || 300;
  const out = [];
  for (const s of result || []) for (const [ts, line] of s.values || []) out.push([BigInt(ts), streamSource(s.stream || {}), String(line).replace(ANSI, '').trim()]);
  out.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));
  return out.slice(0, limit).map(([ts, src, text]) => `${isoS(Number(ts / 1000000000n))} ${src} ${text.length > maxChars ? text.slice(0, maxChars) + '…' : text}`);
}

/**
 * Loki streams around a moment (ns) -> {lines, repeats, omitted}: lines oldest first, those nearest the moment kept when
 * maxChars is short. Of lines that differ only in numbers the first three (nearest) stay, the rest are counted in repeats.
 */
function aroundLines(result, at, maxChars, lineChars) {
  const clipTo = (t, n) => (t.length > n ? t.slice(0, n) + '…' : t);
  const abs = (x) => (x < 0n ? -x : x);
  const iso = (ns) => isoS(Number(ns / 1000000000n));
  const all = [];
  for (const s of result || []) for (const [ts, line] of s.values || []) all.push({ ts: BigInt(ts), src: streamSource(s.stream || {}), text: String(line).replace(ANSI, '').trim() });
  all.sort((a, b) => { const d = abs(a.ts - at) - abs(b.ts - at); return d < 0n ? -1 : d > 0n ? 1 : 0; });
  const groups = new Map();
  const single = [];
  for (const x of all) {
    const key = x.src + '\u0000' + shape(x.text);
    const g = groups.get(key) || { n: 0, rest: [] };
    groups.set(key, g);
    g.n += 1;
    if (g.n <= 3) single.push(x); else g.rest.push(x);
  }
  // one or two extra lines are cheaper shown than described
  for (const g of groups.values()) if (g.rest.length < 3) single.push(...g.rest.splice(0));
  single.sort((a, b) => { const d = abs(a.ts - at) - abs(b.ts - at); return d < 0n ? -1 : d > 0n ? 1 : 0; });
  const folded = [...groups.values()].filter((g) => g.rest.length).sort((a, b) => b.rest.length - a.rest.length);
  const repeats = folded.slice(0, 10).map(({ rest }) => ({ count: rest.length,
    first_seen: iso(rest.reduce((m, x) => (x.ts < m ? x.ts : m), rest[0].ts)), last_seen: iso(rest.reduce((m, x) => (x.ts > m ? x.ts : m), rest[0].ts)),
    source: rest[0].src, example: clipTo(rest[0].text, 140) }));
  let omitted = folded.slice(10).reduce((n, g) => n + g.rest.length, 0);
  let used = JSON.stringify(repeats).length;
  const kept = [];
  for (const x of single) {
    const line = `${iso(x.ts)} ${x.src} ${clipTo(x.text, lineChars || 300)}`;
    used += JSON.stringify(line).length + 1;
    if (used > maxChars) break;
    kept.push([x.ts, line]);
  }
  omitted += single.length - kept.length;
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { lines: kept.map((k) => k[1]), repeats, omitted };
}

const KUMA_STATUS = { 0: 'down', 1: 'up', 2: 'pending', 3: 'maintenance' };
function parseLabels(s) {
  const out = {};
  const rx = /(\w+)="((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = rx.exec(s))) out[m[1]] = m[2].replace(/\\(.)/g, '$1') === 'null' ? '' : m[2].replace(/\\(.)/g, '$1');
  return out;
}

/** Uptime Kuma /metrics text -> [{name, type, url, hostname, status, status_text, response_ms, cert_days}] */
function parseKumaMetrics(text) {
  const by = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /^(monitor_status|monitor_response_time|monitor_cert_days_remaining)\{(.*)\}\s+(\S+)/.exec(line.trim());
    if (!m) continue;
    const l = parseLabels(m[2]);
    const name = l.monitor_name;
    if (!name) continue;
    if (!by.has(name)) by.set(name, { name, type: l.monitor_type || '', url: l.monitor_url || '', hostname: l.monitor_hostname || '', status: null, status_text: 'unknown', response_ms: null, cert_days: null });
    const rec = by.get(name);
    const v = Number(m[3]);
    if (m[1] === 'monitor_status') { rec.status = v; rec.status_text = KUMA_STATUS[v] || 'unknown'; }
    else if (m[1] === 'monitor_response_time') rec.response_ms = Number.isFinite(v) ? v : null;
    else rec.cert_days = Number.isFinite(v) ? v : null;
  }
  return Array.from(by.values()).filter((r) => r.status !== null);
}

function clip(str, max) {
  const s = String(str);
  if (s.length <= max) return s;
  const marker = `…[truncated ${s.length} chars]`;
  return s.slice(0, Math.max(0, max - marker.length)) + marker;
}

module.exports = { seriesStats, pruneLabels, summarizeMatrix, summarizeVector, compactStreams, streamLines, aroundLines, parseKumaMetrics, clip, shape }; // @node-only
