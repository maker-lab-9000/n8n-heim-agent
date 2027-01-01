// Twice-daily trend report: query plan, analyst output parsing/fallback, findings -> alerts, Telegram text. Pure.
'use strict';
const { escapeHtml } = require('./report'); // @node-only

const SEV_ICON = { critical: '🔴', warning: '🟠', info: '🔵', healthy: '🟢' };
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'metric';

function dailyRequests(inv, nowIso) {
  const w = (inv.queries && inv.queries.window) || { days: 3, step: '3h' };
  const end = Math.floor(Date.parse(nowIso) / 1000);
  const start = end - (w.days || 3) * 86400;
  const url = inv.global.endpoints.prometheus.replace(/\/$/, '') + '/api/v1/query_range';
  return (inv.queries.queries || []).map((q) => ({ query: q, url, qs: { query: q.promql, start, end, step: w.step || '3h' } }));
}

/** Fields of the message header block, in order. Extra analyst fields go between Issues and Date. */
const HEADER_FIELDS = ['Health', 'Status', 'Issues', 'Date'];

/** The analyst's optional overview: {status, issues[], fields[{name, value}]}, cleaned; null when absent. */
function normOverview(o) {
  if (!o || typeof o !== 'object') return null;
  const str = (x) => (typeof x === 'string' || typeof x === 'number' ? String(x).replace(/\s+/g, ' ').trim() : '');
  const reserved = new Set(HEADER_FIELDS.map((f) => f.toLowerCase()));
  return {
    status: str(o.status),
    issues: (Array.isArray(o.issues) ? o.issues : []).map(str).filter(Boolean).slice(0, 4),
    fields: (Array.isArray(o.fields) ? o.fields : [])
      .map((f) => ({ name: str(f && f.name).slice(0, 7), value: str(f && f.value) }))
      .filter((f) => f.name && f.value && !reserved.has(f.name.toLowerCase())).slice(0, 3),
  };
}

/** The analyst's topics worth an investigation: {host, topic, why}, cleaned, at most four. */
function normSuggestions(list) {
  const str = (x) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '');
  return (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === 'string' ? { host: '', topic: str(x), why: '' } : { host: str(x && x.host), topic: str(x && x.topic), why: str(x && x.why).slice(0, 200) }))
    .filter((x) => x.topic).slice(0, 4);
}

function parseAnalysis(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  if (fence) candidates.push(fence[1]);
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a !== -1 && b > a) candidates.push(s.slice(a, b + 1));
  for (const c of candidates) {
    try {
      const j = JSON.parse(c);
      if (j && typeof j.headline === 'string' && Array.isArray(j.findings) && /^(healthy|warning|critical)$/.test(j.overallHealth)) {
        j.findings = j.findings.filter((f) => f && f.summary).slice(0, 30);
        j.watchlist = Array.isArray(j.watchlist) ? j.watchlist.slice(0, 10) : [];
        j.changes = Array.isArray(j.changes) ? j.changes.filter((c) => c && c.metric).slice(0, 12) : [];
        j.rows = Array.isArray(j.rows) ? j.rows.filter((x) => x && x.host && x.finding).slice(0, 30) : [];
        j.needs = Array.isArray(j.needs) ? j.needs.filter((x) => x && x.need).slice(0, 6) : [];
        j.suggestions = normSuggestions(j.suggestions);
        if (!j.categories || typeof j.categories !== 'object') j.categories = {};
        j.overview = normOverview(j.overview);
        const cut = (x, k, n) => { if (x && x[k] !== undefined && x[k] !== null) x[k] = String(x[k]).trim().slice(0, n); };
        j.findings.forEach((f) => cut(f, 'title', 28));
        j.rows.forEach((r) => { cut(r, 'label', 22); cut(r, 'value', 8); });
        j.changes.forEach((c) => { cut(c, 'label', 22); cut(c, 'eta', 24); });
        return { ok: true, analysis: j };
      }
    } catch (e) { /* next */ }
  }
  return { ok: false, error: candidates.length ? 'JSON did not match the schema' : 'no JSON in the answer' };
}

function fallbackAnalysis(payload, reason) {
  const findings = (payload.topAlerts || []).map((r) => ({
    severity: r.sev === 'crit' ? 'critical' : 'warning', host: r.host, metric: `${r.label}${r.name ? ' ' + r.name : ''}`,
    trend: r.changePct > 5 ? 'rising' : r.changePct < -5 ? 'falling' : 'stable',
    summary: `${r.label}${r.name ? ' ' + r.name : ''} at ${r.current}${r.unit || ''}${r.changePct ? ` (${r.changePct > 0 ? '+' : ''}${r.changePct}% in 3 days)` : ''}`,
    detail: 'Threshold flag from the metric catalog (no model analysis).', recommendation: 'Check this metric.',
  }));
  const c = payload.counts || {};
  return { overallHealth: payload.overall || 'healthy', headline: findings.length ? `${c.crit || 0} critical, ${c.warn || 0} warning metrics` : 'All metrics within thresholds',
    executiveSummary: `No model analysis (${reason}); this report lists the threshold flags only.`, categories: {}, findings, watchlist: [],
    changes: notableChanges(payload).slice(0, 8).map((c) => ({ host: c.host, metric: c.metric, from: c.from, to: c.to, unit: c.unit, note: '' })),
    rows: (payload.topAlerts || []).map((r) => ({ host: r.host, component: `${r.label}${r.name ? ' ' + r.name : ''}`, finding: `${r.current}${r.unit || ''}`, severity: r.sev === 'crit' ? 'critical' : 'warning' })),
    needs: [], suggestions: [] };
}

// Daily report category -> incident category, so findings group like the alerts of that kind.
const ROW_CATEGORY = { CPU: 'cpu', Memory: 'memory', Disk: 'disk', 'Disk Health': 'diskHealth', Temperature: 'temperature', Network: 'network', Proxmox: 'availability', Host: 'other' };

/** The category of the report row a finding names (host + "label name"), else 'other'. */
function findingCategory(payload, f) {
  for (const [cat, rows] of Object.entries((payload && payload.categories) || {})) {
    for (const r of rows || []) {
      if (r.host === f.host && [r.label, `${r.label}${r.name ? ' ' + r.name : ''}`].includes(f.metric)) return ROW_CATEGORY[cat] || 'other';
    }
  }
  return 'other';
}

function trendAlerts(inv, findings, firingPrev, nowIso, payload) {
  const out = [];
  const seen = new Set();
  for (const f of findings || []) {
    if (!['warning', 'critical'].includes(f.severity)) continue;
    const host = inv.entities[f.host] ? f.host : inv.global.environment.hypervisor;
    const fp = `${host}|trend|${slug(f.metric)}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push({ fingerprint: fp, host, qid: 'trend', name: slug(f.metric), category: findingCategory(payload, f), severity: f.severity, status: 'firing', source: 'daily',
      alertname: 'TrendFinding', labels: { metric: String(f.metric || ''), trend: String(f.trend || ''), reported_host: String(f.host || '') },
      summary: String(f.summary || f.metric).slice(0, 200), description: [f.detail, f.recommendation].filter(Boolean).join(' Recommendation: ').slice(0, 1000),
      starts_at: nowIso, metric: String(f.metric || ''),
      title: f.title ? String(f.title).slice(0, 28) : '', value: Number.isFinite(Number(f.value)) && f.value !== null && f.value !== '' ? Number(f.value) : null,
      unit: f.unit ? String(f.unit) : null, value_at: nowIso });
  }
  for (const fp of firingPrev || []) {
    if (seen.has(fp)) continue;
    const [host, qid, name] = fp.split('|');
    out.push({ fingerprint: fp, host, qid, name, category: 'other', severity: 'warning', status: 'resolved', source: 'daily', alertname: 'TrendFinding', labels: {}, summary: 'no longer reported by the trend analysis', starts_at: null });
  }
  return out;
}

// Daily report categories, in the order of the analyst schema.
const CATEGORIES = ['CPU', 'Memory', 'Disk', 'Disk Health', 'Temperature', 'Network', 'Proxmox', 'Host'];
const FLAG_RANK = { na: 0, ok: 1, warn: 2, crit: 3 };
const canonFlag = (s) => { const v = String(s || '').toLowerCase(); return v.startsWith('crit') ? 'crit' : v.startsWith('warn') ? 'warn' : (v === 'ok' || v === 'healthy') ? 'ok' : 'na'; };

/** Analyst stages in chain order: up to two cloud models, then local. node = the chain node's name in HLA 45. */
function analystStages(inv) {
  const prov = inv.global.models.providers;
  const NAME = { claude: 'Claude', deepseek: 'DeepSeek' };
  const chain = inv.global.models.daily_analyst.chain;
  const cloud = chain.filter((c) => NAME[c] && prov[c]).slice(0, 2);
  const keys = cloud.concat(chain.includes('local') && prov.local ? ['local'] : []);
  // retry_empty: a cloud model that answers with nothing gets one more try before the next model
  return keys.map((key, i) => Object.assign({ key, model: prov[key].model, node: i === 0 ? 'Analyst' : `Analyst (${key === 'local' ? 'local' : NAME[key]})` },
    key !== 'local' && prov[key].retry_empty ? { retry: `Analyst (${NAME[key]} retry)` } : {}));
}

/**
 * The payload for a small local model: only flagged rows (ok rows counted per category), no 7-day series.
 * A full payload is ~30k tokens, which an 8B model on an iGPU reads for 20+ minutes.
 */
function compactPayload(payload) {
  const drop = ({ day7d, ...r }) => r;
  const out = Object.assign({}, payload, { categories: {}, okRows: {}, topAlerts: (payload.topAlerts || []).map(drop),
    note: 'Rows with flag "ok" are left out; okRows counts them per category. Treat those categories as ok unless a change says otherwise.' });
  for (const [c, rows] of Object.entries(payload.categories || {})) {
    const flagged = (rows || []).filter((r) => r.flag && r.flag !== 'ok');
    out.okRows[c] = (rows || []).length - flagged.length;
    if (flagged.length) out.categories[c] = flagged.map(drop);
  }
  return out;
}

/** A value in the row's unit, short. */
function fmtValue(v, unit) {
  const n = Number(v);
  if (v === null || v === undefined || !Number.isFinite(n)) return '—';
  const human = (x, units) => { let a = Math.abs(x); let i = 0; while (a >= 1024 && i < units.length - 1) { a /= 1024; i++; } return `${a < 10 ? a.toFixed(1) : Math.round(a)} ${units[i]}`; };
  if (unit === 'B/s') return human(n, ['B/s', 'KB/s', 'MB/s', 'GB/s']);
  if (unit === 'B') return human(n, ['B', 'KB', 'MB', 'GB', 'TB']);
  if (unit === '%') return `${n < 10 ? n.toFixed(1) : Math.round(n)}%`;
  if (unit === '°C') return `${Math.round(n)}°C`;
  if (unit === 'state') return n >= 1 ? 'running' : 'stopped';
  if (unit === 'online') return n >= 1 ? 'online' : 'offline';
  const r = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100;
  return unit ? `${r} ${unit}` : String(r);
}

/**
 * Significant moves over the window, from the per-day averages (day3d, oldest -> newest), so a
 * single spike does not count: temperatures +-5 °C, percentages +-5 points, rates x2 (above 1 MB/s
 * or 1/s), any rise of an error counter. Largest first. Candidates for the analyst and the
 * thresholds-only report.
 */
function notableChanges(payload) {
  const out = [];
  for (const rows of Object.values((payload && payload.categories) || {})) {
    for (const r of rows || []) {
      const d = r.day3d || [];
      const from = d[0]; const to = d[d.length - 1];
      if (from === null || from === undefined || to === null || to === undefined) continue;
      const delta = to - from;
      let score = 0;
      if (r.unit === '°C') score = Math.abs(delta) >= 5 ? Math.abs(delta) / 5 : 0;
      else if (r.unit === '%') score = Math.abs(delta) >= 5 ? Math.abs(delta) / 5 : 0;
      else if (r.unit === 'B/s' || r.unit === '/s' || r.unit === 'B') {
        const big = Math.max(from, to); const small = Math.max(Math.min(from, to), 1e-9);
        const floor = r.unit === 'B/s' ? 1e6 : r.unit === 'B' ? 1e9 : 1;
        score = big >= floor && big / small >= 2 ? Math.log2(big / small) : 0;
      } else if (r.unit === '' && /err|crc|oom|media|retrans/i.test(r.label || '')) score = delta > 0 ? 3 : 0;
      if (score > 0) out.push({ host: r.host, metric: `${r.label}${r.name ? ' ' + r.name : ''}`, from, to, unit: r.unit, delta: Math.round(delta * 100) / 100, score });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 20);
}

/** One status per category: the worse of the threshold flags and the analyst's verdict. */
function categoryStatus(payload, analysis) {
  const cats = (payload && payload.categories) || {};
  const an = (analysis && analysis.categories) || {};
  return CATEGORIES.map((name) => {
    const rows = cats[name] || [];
    let flag = rows.length ? 'ok' : 'na';
    for (const r of rows) if (FLAG_RANK[canonFlag(r.flag)] > FLAG_RANK[flag]) flag = canonFlag(r.flag);
    const info = an[name] || {};
    const llm = info.status ? canonFlag(info.status) : null;
    const status = llm && FLAG_RANK[llm] > FLAG_RANK[flag] ? llm : flag;
    let insight = info.insight ? String(info.insight) : '';
    if (!insight) {
      const bad = rows.filter((r) => ['warn', 'crit'].includes(canonFlag(r.flag)))
        .sort((x, y) => FLAG_RANK[canonFlag(y.flag)] - FLAG_RANK[canonFlag(x.flag)]).slice(0, 2);
      insight = bad.length ? bad.map((r) => `${r.host} ${r.label}${r.name ? ' ' + r.name : ''} ${fmtValue(r.current, r.unit)}`).join('; ')
        : rows.length ? `all ${rows.length} series within thresholds` : 'no data';
    }
    return { name, status, insight };
  });
}

/** At most max chars: the first sentence if that fits, else a cut at a word with an ellipsis. */
function short(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const first = t.split(/(?<=[.;])\s/)[0].replace(/[.;]$/, '');
  if (first.length <= max) return first;
  return t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}

// The daily Telegram message (design section 4). Phone width: 36 cells per <pre> line; an emoji takes two.
const W = 36;
const SEV_RANK = { crit: 0, critical: 0, warn: 1, warning: 1 };
const sevOf = (x) => (String(x).toLowerCase().startsWith('crit') ? 'critical' : 'warning');
const ICON = { critical: '🔴', warning: '🟠' };
const hostShort = (inv, h) => { const e = (inv.entities || {})[h] || {}; return e.display_name || e.short || h; };
const cut = (x, n) => { const t = String(x || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const oneDecimal = (v, unit) => (['°C', '%'].includes(unit) && Number.isFinite(Number(v)) && v !== null ? `${Number(v).toFixed(1)}${unit}` : fmtValue(v, unit));

/** "Wed 16 Dec · 10:55 CET" in the inventory's timezone. */
function dayStamp(iso, tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return `${p.weekday} ${p.day} ${p.month} · ${p.hour}:${p.minute} ${p.timeZoneName}`;
  } catch (e) { return String(iso || '').slice(0, 16).replace('T', ' '); }
}

const words = (x) => ` ${String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const mentions = (text, name) => words(name).trim() !== '' && words(text).includes(words(name));

/** Text with every host that has a display_name written that way: "Hub automations" -> "IoT-Hub automations". */
function displayNames(inv, text) {
  let t = String(text || '');
  for (const [id, e] of Object.entries(inv.entities || {})) {
    if (!e.display_name) continue;
    const names = [id, e.short].filter(Boolean).map((n) => n.replace(/[^a-z0-9]+/gi, '[ -]'));
    t = t.replace(new RegExp(`(?<![\\w-])(?:${names.join('|')})(?![\\w-])`, 'gi'), e.display_name);
  }
  return t;
}

/** The label with its host in front ("Swap usage" -> "web Swap usage"), unless it names that host already. */
function hostLabel(inv, host, text) {
  const label = displayNames(inv, text);
  const e = (inv.entities || {})[host];
  return !e || mentions(label, host) || mentions(label, e.short) || mentions(label, e.display_name) ? label : `${hostShort(inv, host)} ${label}`;
}

/** Every warning+ finding once, worst first: the analyst's rows, or without them the flagged threshold rows. */
function activeFindings(inv, a, payload) {
  const flagged = [];
  for (const rows of Object.values((payload && payload.categories) || {})) for (const r of rows || []) flagged.push(r);
  const rows = (a && a.rows) || [];
  const out = rows.length
    ? rows.filter((r) => String(r.severity).toLowerCase() in SEV_RANK).map((r) => {
      const m = flagged.find((x) => x.host === r.host && [x.label, x.name, `${x.label}${x.name ? ' ' + x.name : ''}`].includes(r.component));
      return { host: r.host, key: r.component, raw: r.label, sev: sevOf(r.severity),
        label: hostLabel(inv, r.host, r.label || r.component),
        value: r.value ? String(r.value) : m ? oneDecimal(m.current, m.unit) : '' };
    })
    : flagged.filter((r) => ['warn', 'crit'].includes(r.flag)).map((r) => ({ host: r.host, key: `${r.label}${r.name ? ' ' + r.name : ''}`, sev: sevOf(r.flag),
      label: cut(`${hostShort(inv, r.host)} ${r.label}${r.name ? ' ' + r.name : ''}`, 22), value: oneDecimal(r.current, r.unit) }));
  return out.sort((x, y) => SEV_RANK[x.sev] - SEV_RANK[y.sev]);
}

function findingsTable(list) {
  const lines = list.map((f) => {
    const v = cut(f.value, 10);
    return `${ICON[f.sev]} ${cut(f.label, W - 3 - v.length - 1).padEnd(W - 3 - v.length)}${v}`;
  });
  return `<pre>${escapeHtml(lines.join('\n'))}</pre>`;
}

/** Changes that are not already a finding (unless they carry a fill-up projection), at most 4 short lines. */
function trendLines(inv, a, findings) {
  const same = (c) => findings.some((f) => f.host === c.host && [f.key, f.raw, f.label].includes(c.metric || c.label));
  return ((a && a.changes) || []).filter((c) => c.eta || !same(c)).slice(0, 4).map((c) => {
    const what = c.eta || (c.from !== undefined && c.from !== null && c.to !== undefined && c.to !== null ? `${fmtValue(c.from, c.unit)} → ${fmtValue(c.to, c.unit)}` : c.note || '');
    return `${escapeHtml(cut(hostLabel(inv, c.host, c.label || c.metric), 38))}${what ? ` · ${escapeHtml(what)}` : ''}`;
  });
}

/** Topics the analyst would investigate: "host · topic", one per line. */
function suggestionLines(inv, a) {
  return ((a && a.suggestions) || []).slice(0, 4).map((s) => {
    const topic = displayNames(inv, s.topic);
    const known = (inv.entities || {})[s.host] && hostLabel(inv, s.host, topic) !== topic;
    return `🔵 ${escapeHtml(known ? `${hostShort(inv, s.host)} · ` : '')}${escapeHtml(short(topic, 70))}`;
  });
}

/** Incident title without what the line already shows: IP:port targets and "(host)". */
function incidentTitle(i) {
  let t = String(i.title || '').replace(/\s*\b(?:on\s+)?\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/g, '');
  for (const h of i.hosts || []) t = t.split(`(${h})`).join('');
  return t.replace(/\s+/g, ' ').replace(/\s+([.,:;)])/g, '$1').replace(/[\s:]+$/, '').trim();
}

/**
 * The Telegram report. meta: {model, chat_id, incidents: [{code, status, severity, title, hosts, source}], generatedAt, page_url}.
 */
function renderTrends(inv, a, payload, meta) {
  const m = meta || {};
  const pl = payload || {};
  const all = activeFindings(inv, a, pl);
  // the worse of the analyst's verdict and the findings
  const RANK = { healthy: 0, warning: 1, critical: 2 };
  let overall = a.overallHealth || pl.overall || 'healthy';
  for (const f of all) if (RANK[f.sev] > (RANK[overall] || 0)) overall = f.sev;
  const L = [`${SEV_ICON[overall] || SEV_ICON.healthy} <b>Homelab health</b>`,
    `<i>${escapeHtml(dayStamp(m.generatedAt || pl.generatedAt || new Date().toISOString(), inv.global.environment.timezone))}</i>`];
  const crit = all.filter((f) => f.sev === 'critical').length;
  const warn = all.length - crit;
  L.push(all.length ? `<b>${crit} critical · ${warn} warning${warn === 1 ? '' : 's'}</b>` : '<b>All clear</b>');
  if (/^none\b/.test(String(m.model || ''))) L.push('<i>Thresholds only: no model answered.</i>');
  if (all.length) L.push('', '<b>Active findings</b>', findingsTable(all.slice(0, 8)));
  const trends = trendLines(inv, a, all);
  if (trends.length) L.push('', `<b>Trends · ${pl.windowDays || 3} days</b>`, ...trends);
  const suggestions = suggestionLines(inv, a);
  if (suggestions.length) L.push('', '<b>Worth investigating</b>', ...suggestions);
  const okFields = (((a.overview || {}).fields) || []).filter((f) => /^(ok|healthy|fine|nominal)\b/i.test(String(f.value || ''))).map((f) => f.name);
  const green = categoryStatus(pl, a).filter((c) => c.status === 'ok').map((c) => c.name).concat(okFields);
  if (green.length) L.push('', '<b>System checks</b>', ...green.map((g) => `🟢 ${escapeHtml(g)}`));
  const inc = (m.incidents || []).filter((i) => i && i.code);
  const open = inc.filter((i) => ['open', 'investigating', 'diagnosed'].includes(i.status) && i.source !== 'daily').slice(0, 4);
  if (open.length) L.push('', '<b>Open</b>', ...open.map((i) => `${ICON[sevOf(i.severity)] || '⚪'} ${escapeHtml(i.code)} · ${escapeHtml(displayNames(inv, incidentTitle(i)))}`));
  const rec = inc.filter((i) => i.status === 'recovered').slice(0, 4);
  if (rec.length) L.push('', '<b>Recovered</b>', ...rec.map((i) => `⚪ ${escapeHtml(i.code)} · ${escapeHtml(displayNames(inv, incidentTitle(i)))}`));
  const out = { chat_id: m.chat_id || inv.global.telegram.chat_id, text: L.join('\n'), parse_mode: 'HTML', disable_web_page_preview: true };
  const https = (u) => (u && /^https:\/\//.test(u) ? u : null);
  const buttons = [];
  if (https(m.page_url)) buttons.push({ text: 'Full report ↗', url: m.page_url });
  const dash = https(inv.global.telegram && inv.global.telegram.dashboard_url);
  if (dash) buttons.push({ text: 'Grafana ↗', url: dash });
  if (buttons.length) out.reply_markup = { inline_keyboard: [buttons] };
  return [{ method: 'sendMessage', kind: 'trends', payload: out }];
}

module.exports = { dailyRequests, parseAnalysis, fallbackAnalysis, trendAlerts, renderTrends, analystStages, compactPayload, categoryStatus, notableChanges, fmtValue, short, normOverview, CATEGORIES }; // @node-only
