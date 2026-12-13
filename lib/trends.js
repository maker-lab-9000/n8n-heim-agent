// Twice-daily trend report: query plan, analyst output parsing/fallback, findings -> alerts, Telegram text. Pure.
'use strict';
const { escapeHtml, findingsPre, pageLink, wrap } = require('./report'); // @node-only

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
        if (!j.categories || typeof j.categories !== 'object') j.categories = {};
        j.overview = normOverview(j.overview);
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
    needs: [] };
}

function trendAlerts(inv, findings, firingPrev, nowIso) {
  const out = [];
  const seen = new Set();
  for (const f of findings || []) {
    if (!['warning', 'critical'].includes(f.severity)) continue;
    const host = inv.entities[f.host] ? f.host : inv.global.environment.hypervisor;
    const fp = `${host}|trend|${slug(f.metric)}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push({ fingerprint: fp, host, qid: 'trend', name: slug(f.metric), category: 'other', severity: f.severity, status: 'firing', source: 'daily',
      alertname: 'TrendFinding', labels: { metric: String(f.metric || ''), trend: String(f.trend || ''), reported_host: String(f.host || '') },
      summary: String(f.summary || f.metric).slice(0, 200), description: [f.detail, f.recommendation].filter(Boolean).join(' Recommendation: ').slice(0, 1000),
      starts_at: nowIso, metric: String(f.metric || '') });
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
  return keys.map((key, i) => ({ key, model: prov[key].model, node: i === 0 ? 'Analyst' : `Analyst (${key === 'local' ? 'local' : NAME[key]})` }));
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

function stamp(iso, tz) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
      .format(new Date(iso)).replace(',', '');
  } catch (e) { return String(iso || '').slice(0, 16).replace('T', ' '); }
}

// Phone-width <pre> blocks (36 characters), in the style of findingsPre: a severity letter, fixed
// columns, details on at most two indented lines. The report page carries the full text.
const LETTER = { crit: 'C', critical: 'C', warn: 'W', warning: 'W', info: 'I', ok: '·', healthy: '·', na: '-' };
const col = (t, n) => { const x = String(t || ''); return x.length > n ? `${x.slice(0, n - 1)}…` : x.padEnd(n); };
const pre = (lines) => `<pre>${escapeHtml(lines.join('\n'))}</pre>`;

/** Category status as a two-column grid, worst first ("C Host            W Memory"). */
function categoryGrid(cats) {
  const order = cats.slice().sort((x, y) => FLAG_RANK[y.status] - FLAG_RANK[x.status]);
  const cells = order.map((c) => `${LETTER[c.status] || '?'} ${col(c.name, 15)}`);
  const lines = [];
  for (let i = 0; i < cells.length; i += 2) lines.push(`${cells[i]} ${cells[i + 1] || ''}`.trimEnd());
  return pre(lines);
}

/** Watchlist items, at most two lines each. */
function watchPre(items) {
  const lines = [];
  for (const w of items) wrap(w, 34, 2).forEach((l, k) => lines.push(`${k ? ' ' : '·'} ${l}`));
  return pre(lines);
}

/** An incident title without what the table already shows: IP:port targets and "(host)". */
function incidentTitle(i) {
  let t = String(i.title || '').replace(/\s*\b(?:on\s+)?\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/g, '');
  for (const h of i.hosts || []) t = t.split(`(${h})`).join('');
  return t.replace(/\s+/g, ' ').replace(/\s+([.,:;)])/g, '$1').replace(/[\s:]+$/, '').trim();
}

/** Open incidents: "S INCIDENT HOST    STATUS", the title on up to two indented lines. */
function incidentsPre(list, inv) {
  const ents = (inv && inv.entities) || {};
  const lines = ['S INCIDENT HOST    STATUS'];
  for (const i of list) {
    const hosts = i.hosts || [];
    const more = hosts.length > 1 ? `+${hosts.length - 1}` : '';
    const first = hosts.length ? (ents[hosts[0]] && ents[hosts[0]].short) || hosts[0] : '';
    const host = `${col(first, 7 - more.length).trimEnd()}${more}`;
    lines.push(`${LETTER[String(i.severity).toLowerCase()] || '?'} ${col(i.code, 8)} ${col(host, 7)} ${i.status || ''}`.trimEnd());
    for (const l of wrap(incidentTitle(i), 34, 2)) lines.push(`  ${l}`);
  }
  return pre(lines);
}

/**
 * The header block: "Health", "Status", "Issues" (one per line), the analyst's extra fields, "Date" last.
 * Without an analyst overview (older answers, thresholds only) status and issues come from the headline
 * ("status: issue, issue; issue") or, with no colon in it, from the worst rows.
 */
function headerPre(a, overall, date, rows) {
  const ov = a.overview || {};
  let status = ov.status || '';
  let issues = ov.issues || [];
  if (!status) {
    const h = String(a.headline || '');
    const i = h.indexOf(':');
    status = i > 0 ? h.slice(0, i) : h;
    if (!issues.length) issues = i > 0 ? h.slice(i + 1).split(/[;,]\s+/) : rows.slice(0, 3).map((r) => `${r.host} ${r.component}: ${r.finding}`);
  }
  issues = issues.map((x) => String(x).trim()).filter(Boolean);
  const lines = [];
  const field = (name, value) => wrap(value, 28, 2).forEach((l, k) => lines.push(`${(k ? '' : name).padEnd(7)} ${l}`));
  field('Health', overall);
  field('Status', status || '—');
  if (!issues.length) field('Issues', 'none');
  issues.forEach((x, k) => field(k ? '' : 'Issues', x));
  for (const f of ov.fields || []) field(f.name, f.value);
  field('Date', date);
  return pre(lines);
}

/**
 * The Telegram report: title, header fields (headerPre), page link, then phone-width tables: category grid,
 * warning+ findings, significant changes, watchlist, open incidents; footer. meta: {model, duration_s, chat_id,
 * incidents: [{code, status, severity, title, hosts, total}], generatedAt}.
 */
function renderTrends(inv, a, payload, meta) {
  const m = meta || {};
  const pl = payload || {};
  const c = pl.counts || {};
  const esc = escapeHtml;
  const overall = a.overallHealth || pl.overall || 'healthy';
  const L = [];
  // warning+ rows as a table; the page has every row, OK ones included
  const sevRank = { critical: 0, crit: 0, warning: 1, warn: 1 };
  const src = (a.rows || []).length ? a.rows : (a.findings || []).map((f) => ({ host: f.host, component: f.metric, finding: f.summary, severity: f.severity }));
  const rows = src.filter((f) => String(f.severity).toLowerCase() in sevRank).sort((x, y) => sevRank[String(x.severity).toLowerCase()] - sevRank[String(y.severity).toLowerCase()]).slice(0, 8);

  const date = stamp(m.generatedAt || pl.generatedAt || new Date().toISOString(), inv.global.environment.timezone);
  L.push(`${SEV_ICON[overall] || SEV_ICON.healthy} <b>Homelab health</b>`, headerPre(a, overall, date, rows));
  if (m.page_url) L.push(pageLink(m.page_url));
  L.push('');
  L.push('<b>Categories</b>', categoryGrid(categoryStatus(pl, a)));
  if (rows.length) L.push('', '<b>Findings</b>', findingsPre(rows, 36, inv));
  const changes = (a.changes || []).slice(0, 8);
  if (changes.length) {
    L.push('', `<b>Changes (${pl.windowDays || 3} days, daily averages)</b>`);
    L.push(findingsPre(changes.map((x) => {
      const fromTo = x.from !== undefined && x.to !== undefined && x.from !== null && x.to !== null ? `${fmtValue(x.from, x.unit)} → ${fmtValue(x.to, x.unit)}` : '';
      return { severity: 'info', host: x.host, component: x.metric, finding: [fromTo, x.note].filter(Boolean).join(' · ') };
    }), 36, inv).replace('S HOST    COMPONENT', '  HOST    METRIC'));
  }
  if ((a.watchlist || []).length) L.push('', '<b>Watch</b>', watchPre(a.watchlist.slice(0, 4)));

  const inc = (m.incidents || []).filter((i) => i && i.code);
  const total = inc.length ? Number(inc[0].total || inc.length) : 0;
  L.push('');
  if (!total) L.push('<b>Open incidents</b>: none');
  else {
    L.push(`<b>Open incidents (${total})</b>`, incidentsPre(inc.slice(0, 4), inv));
    if (total > 4) L.push(`+${total - 4} more: /status`);
  }
  const url = inv.global.telegram && inv.global.telegram.dashboard_url;
  L.push(`<i>${esc(String(m.model || 'no model').replace(/^[\w.-]+\/(?=\S)/, ''))} · ${Math.round(m.duration_s || 0)} s · ${c.crit || 0} crit · ${c.warn || 0} warn${c.naQueries ? ` · ${c.naQueries} queries failed` : ''}</i>${url ? ` · <a href="${esc(url)}">Grafana</a>` : ''}`);
  const payloadOut = { chat_id: m.chat_id || inv.global.telegram.chat_id, text: L.join('\n').replace(/\n{3,}/g, '\n\n'), parse_mode: 'HTML', disable_web_page_preview: true };
  if (m.page_url && /^https:\/\//.test(m.page_url)) payloadOut.reply_markup = { inline_keyboard: [[{ text: '📊 Full report', url: m.page_url }]] };
  return [{ method: 'sendMessage', kind: 'trends', payload: payloadOut }];
}

module.exports = { dailyRequests, parseAnalysis, fallbackAnalysis, trendAlerts, renderTrends, analystStages, categoryStatus, notableChanges, fmtValue, short, normOverview, CATEGORIES }; // @node-only
