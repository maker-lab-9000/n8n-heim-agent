// Report pages (HLA 48): the data a page shows, and the page itself. Pure.
// The page is one HTML document carrying its data as JSON and a small script (client) that renders it,
// with filters and sorting on the findings table. Design: docs/mockups/report-page.html.
'use strict';
/* global document -- client() runs in the browser */

const PAGE_VERSION = 1;
const SEV_OF = { critical: 'crit', crit: 'crit', warning: 'warn', warn: 'warn', info: 'info', ok: 'ok', healthy: 'ok', na: 'na' };
const sevOf = (s) => SEV_OF[String(s || '').toLowerCase()] || 'info';

/** Link to a page, or null when endpoints.report_page is not configured. */
function pageUrl(inv, key) {
  const base = inv && inv.global && inv.global.endpoints && inv.global.endpoints.report_page && inv.global.endpoints.report_page.url;
  if (!base || !key) return null;
  return `${String(base).replace(/\/$/, '')}?k=${encodeURIComponent(key)}`;
}

/** The structured part of an investigation report (lib/report.js parseReport), stored in investigations.page. */
function investigationPage(parsed, meta) {
  const p = parsed || {};
  const m = meta || {};
  return {
    v: PAGE_VERSION, summary: p.summary || '', confidence: p.confidence || 'inconclusive',
    rc: p.rc && (p.rc.statement || p.rc.items.length) ? p.rc : { kind: '', statement: p.root_cause || '', items: [] },
    rows: (p.findings || []).map((f) => ({ host: f.host, component: f.component, finding: f.finding, severity: sevOf(f.severity), evidence: f.evidence || '' })),
    actions: p.action_plan && p.action_plan.length ? p.action_plan : (p.actions || []).map((t) => ({ kind: '', priority: '', title: t, risk: '', steps: [], verify: '' })),
    timeline: p.timeline || [], needs: p.needs || [],
    problems: (m.validation && m.validation.problems) || [],
  };
}

/** Daily-report page data: categories, rows, 7-day trends, watchlist, open incidents, needs. */
function dailyPage(inv, analysis, payload, meta) {
  const a = analysis || {};
  const pl = payload || {};
  const m = meta || {};
  const nameOf = (h) => ((inv && inv.entities && inv.entities[h]) || {}).display_name || h || '';
  const rowsIn = [];
  for (const rows of Object.values(pl.categories || {})) rowsIn.push(...rows);
  const keyOf = (host, label, name) => `${host}|${label}${name ? ` ${name}` : ''}`.toLowerCase();
  const byKey = new Map(rowsIn.map((r) => [keyOf(r.host, r.label, r.name), r]));
  const series = (host, metric) => {
    const k = `${host}|${metric}`.toLowerCase();
    if (byKey.has(k)) return byKey.get(k);
    for (const r of rowsIn) if (r.host === host && String(metric).toLowerCase().startsWith(String(r.label).toLowerCase()) && (!r.name || String(metric).includes(r.name))) return r;
    return null;
  };
  const trends = [];
  for (const c of a.changes || []) {
    const r = series(c.host, c.metric);
    if (!r || !(r.day7d || []).some((x) => x != null)) continue;
    trends.push({ host: c.host, metric: c.metric, unit: c.unit || r.unit || '', series: r.day7d, from: c.from, to: c.to, note: c.note || '' });
  }
  // threshold-flagged rows without a change entry get a sparkline too
  for (const r of pl.topAlerts || []) {
    if (trends.length >= 10) break;
    const metric = `${r.label}${r.name ? ` ${r.name}` : ''}`;
    if (trends.some((t) => t.host === r.host && t.metric === metric) || !(r.day7d || []).some((x) => x != null)) continue;
    trends.push({ host: r.host, metric, unit: r.unit || '', series: r.day7d, from: r.day7d.find((x) => x != null), to: r.current, note: `flag ${r.sev}` });
  }
  const cats = (m.categories || []).map((c) => ({ name: c.name, status: sevOf(c.status), insight: c.insight || '' }));
  const rows = (a.rows && a.rows.length ? a.rows : (a.findings || []).map((f) => ({ host: f.host, component: f.metric, finding: f.summary, severity: f.severity })))
    .map((r) => ({ host: nameOf(r.host), component: r.component || '', finding: r.finding || '', severity: sevOf(r.severity) }));
  return {
    v: PAGE_VERSION, overall: a.overallHealth || pl.overall || 'healthy', headline: a.headline || '', summary: a.executiveSummary || '',
    generated_at: pl.generatedAt || null, window_days: pl.windowDays || 3, model: m.model || '', duration_s: m.duration_s || null,
    counts: pl.counts || {}, cats, rows, trends: trends.slice(0, 10).map((t) => Object.assign(t, { host: nameOf(t.host) })),
    suggestions: (a.suggestions || []).map((s) => ({ host: nameOf(s.host), topic: s.topic, why: s.why || '' })), watch: a.watchlist || [], needs: (a.needs || []).slice(0, 6),
    incidents: (m.incidents || []).map((i) => ({ code: i.code, status: i.status, severity: i.severity, title: i.title, hosts: (i.hosts || []).map(nameOf) })),
    grafana: m.grafana || null,
  };
}

const CSS = `:root{color-scheme:light dark;--bg:light-dark(#dff1f7,#06222e);--panel:light-dark(#fff,#0b2f3d);--ink:light-dark(#06222e,#e4f4fa);--mute:light-dark(#4a6773,#8fb2c0);--line:light-dark(#c4e0ea,#16465a);--acc:#ff2e7e;--head:light-dark(#06222e,#031820);--headink:#e4f4fa;--crit:light-dark(#c8102e,#ff5470);--warn:light-dark(#b45309,#ffb547);--info:light-dark(#1d5fa8,#6fb4ff);--ok:light-dark(#18794e,#4fd18b);--na:light-dark(#6b7c85,#7d929b)}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 Inter,system-ui,sans-serif;overflow-x:clip}
h1,h2{font-family:"Space Grotesk",Inter,sans-serif;font-weight:600;line-height:1.1;margin:0}h1{font-size:clamp(24px,4vw,40px)}h2{font-size:19px;margin-bottom:10px}
.mono,pre,code{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:13px}a{color:inherit}
.band{padding:clamp(18px,3vw,36px) max(4vw,16px)}.wrap{max-width:1240px;margin:0 auto}
header.band{background:var(--head);color:var(--headink)}.meta{display:flex;flex-wrap:wrap;gap:6px 16px;color:#8fb2c0;margin-top:10px}.meta b{color:var(--headink);font-weight:600}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:10px;margin-top:20px}.kpi{border-top:3px solid #16465a;padding-top:8px}.kpi .n{font:600 30px/1 "Space Grotesk",sans-serif}.kpi .l{color:#8fb2c0;font-size:13px}.kpi.hot{border-color:var(--acc)}.kpi.hot .n{color:var(--acc)}
section{margin-top:24px}.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px}
.cats{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:10px}.cat{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:11px 14px;display:grid;gap:4px}.cat .t{display:flex;justify-content:space-between;align-items:center;font-weight:600}.cat .v{color:var(--mute);font-size:13.5px}
.sev{display:inline-flex;align-items:center;gap:6px;font:600 12px/1 Inter,sans-serif;padding:5px 9px;border-radius:999px;white-space:nowrap;border:1px solid currentColor}.sev::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.s-crit{color:var(--crit)}.s-warn{color:var(--warn)}.s-info{color:var(--info)}.s-ok{color:var(--ok)}.s-na{color:var(--na)}
.tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}.chip{font:600 13px Inter,sans-serif;min-height:40px;padding:0 14px;border-radius:999px;border:1px solid var(--line);background:var(--panel);color:var(--ink);cursor:pointer}.chip[aria-pressed=true]{background:var(--ink);color:var(--bg)}
select,input[type=search]{font:16px Inter,sans-serif;min-height:40px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--ink)}input[type=search]{flex:1 1 180px}:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
.scroll{overflow-x:auto}.tbl{border:1px solid var(--line);border-radius:12px;overflow:hidden}table{width:100%;border-collapse:collapse;background:var(--panel)}th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12.5px;color:var(--mute);font-weight:600;white-space:nowrap}th button{all:unset;cursor:pointer}th[aria-sort=ascending] button::after{content:" ↑"}th[aria-sort=descending] button::after{content:" ↓"}
td.h{font-weight:600;white-space:nowrap}tr.f-crit td:first-child{box-shadow:inset 4px 0 var(--crit)}tr.f-warn td:first-child{box-shadow:inset 4px 0 var(--warn)}.empty{color:var(--mute)}
.spk{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(90px,1fr) auto;gap:4px 14px;align-items:center}.spk svg{width:100%;height:34px;display:block;overflow:visible}.spk .d{font:500 13px "JetBrains Mono",monospace;white-space:nowrap;text-align:right}.spk .note{grid-column:1/-1;color:var(--mute);font-size:13px;margin:-2px 0 8px;border-bottom:1px dashed var(--line);padding-bottom:8px}.up{color:var(--warn)}.down{color:var(--info)}
.rc{background:var(--head);color:var(--headink);border-radius:12px;padding:18px}.rc p{font:500 18px/1.35 "Space Grotesk",sans-serif;margin:10px 0 14px}.rc .why{margin:0 0 14px;line-height:1.5;white-space:pre-line}.rc h4{margin:16px 0 6px;font:600 13px "Space Grotesk",sans-serif;opacity:.75}.rc ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}.rc li{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:8px}.rc .yes{color:#4fd18b}.rc .no{color:#ffb547}.rc .x{color:#8fb2c0}
.tag{font:700 12px Inter,sans-serif;padding:4px 8px;border-radius:6px;background:var(--acc);color:#fff}.tag.g{background:#16465a}
.act{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;display:grid;gap:8px}.act h3{margin:0;font:600 16px/1.3 Inter,sans-serif;display:flex;gap:10px;flex-wrap:wrap;align-items:center}.act ol{margin:0;padding-left:22px;display:grid;gap:6px}.small{font-size:13px;color:var(--mute)}
.tl div{display:grid;grid-template-columns:110px minmax(0,1fr);gap:12px;padding:7px 0;border-bottom:1px dashed var(--line)}.tl time{font:500 13px "JetBrains Mono",monospace;color:var(--mute)}
.warnbox{border-left:4px solid var(--warn);padding:8px 12px;background:var(--panel);border-radius:8px}pre.md{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}
footer{color:var(--mute);font-size:13px}
@media(max-width:600px){table{font-size:13px}.stack thead{display:none}.stack tr{display:grid;padding-block:8px;border-bottom:1px solid var(--line)}.stack td{display:flow-root;border:0;padding:3px 12px;padding-inline-start:calc(12px + 7em);white-space:normal}.stack td::before{content:attr(data-l);float:inline-start;width:6.5em;margin-inline-start:-7em;color:var(--mute);font-size:12px}.stack td:empty{display:none}.tl div{grid-template-columns:1fr}}`;

/* Runs in the browser: renders window data (#d) into #app. Kept free of outside references (it is embedded with toString). */
function client() {
  const R = JSON.parse(document.getElementById('d').textContent);
  const app = document.getElementById('app');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const SEV = { crit: ['CRIT', 0], warn: ['WARN', 1], info: ['INFO', 2], ok: ['OK', 3], na: ['N/A', 4] };
  const sv = (s) => (SEV[s] ? s : 'na');
  const pill = (s, text) => `<span class="sev s-${sv(s)}">${esc(text || SEV[sv(s)][0])}</span>`;
  const when = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const href = (u) => (/^https?:\/\//.test(String(u || '')) ? esc(u) : '');
  const kpis = (k) => `<div class="kpis">${k.map(([l, n, hot]) => `<div class="kpi${hot ? ' hot' : ''}"><div class="n">${esc(n)}</div><div class="l">${esc(l)}</div></div>`).join('')}</div>`;
  const label = () => { for (const t of document.querySelectorAll('table.stack')) { const h = [...t.querySelectorAll('thead th')].map((x) => x.textContent.replace(/[↑↓]/g, '').trim()); for (const tr of t.querySelectorAll('tbody tr')) [...tr.children].forEach((td, i) => { td.dataset.l = h[i] || ''; }); } };
  const needs = (rows) => (rows && rows.length ? `<section><h2>What the model needs</h2><div class="tbl scroll"><table class="stack"><thead><tr><th>Need</th><th>Why</th><th>How</th><th>Gain</th></tr></thead><tbody>${
    rows.map((n) => `<tr><td class="h">${esc(n.need)}</td><td>${esc(n.why)}</td><td>${esc(n.how)}</td><td>${esc(n.gain)}</td></tr>`).join('')}</tbody></table></div></section>` : '');

  function findings(id, rows, withEv) {
    const st = { sev: 'all', host: '', q: '', key: 3, dir: 1 };
    const box = document.getElementById(id);
    const cols = ['Host', 'Component', 'Finding', 'Severity'].concat(withEv ? ['Evidence'] : []);
    const fields = ['host', 'component', 'finding', 'severity', 'evidence'];
    const count = (s) => (s === 'all' ? rows.length : rows.filter((r) => r.severity === s).length);
    box.innerHTML = `<div class="tools"><span role="group" aria-label="Severity">${['all', 'crit', 'warn', 'info', 'ok'].filter((s) => s === 'all' || count(s))
      .map((s) => `<button class="chip" data-s="${s}" aria-pressed="${s === 'all'}">${s === 'all' ? 'All' : SEV[s][0]} ${count(s)}</button>`).join(' ')}</span>
      <select aria-label="Host"><option value="">All hosts</option>${[...new Set(rows.map((r) => r.host))].sort().map((h) => `<option>${esc(h)}</option>`).join('')}</select>
      <input type="search" placeholder="Filter component or finding" aria-label="Filter"></div><div class="tbl scroll"><table class="stack"></table></div>`;
    const tab = box.querySelector('table');
    const draw = () => {
      const t = st.q.toLowerCase();
      const list = rows.filter((r) => (st.sev === 'all' || r.severity === st.sev) && (!st.host || r.host === st.host) && (!t || `${r.component} ${r.finding}`.toLowerCase().includes(t)))
        .sort((a, b) => { const x = st.key === 3 ? SEV[sv(a.severity)][1] - SEV[sv(b.severity)][1] : String(a[fields[st.key]]).localeCompare(String(b[fields[st.key]])); return (x || SEV[sv(a.severity)][1] - SEV[sv(b.severity)][1]) * st.dir; });
      tab.innerHTML = `<thead><tr>${cols.map((c, i) => `<th aria-sort="${st.key === i ? (st.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-k="${i}">${c}</button></th>`).join('')}</tr></thead><tbody>${
        list.length ? list.map((r) => `<tr class="f-${sv(r.severity)}"><td class="h">${esc(r.host)}</td><td>${esc(r.component)}</td><td>${esc(r.finding)}</td><td>${pill(r.severity)}</td>${withEv ? `<td class="mono small">${esc(r.evidence)}</td>` : ''}</tr>`).join('')
          : `<tr><td colspan="${cols.length}" class="empty">No findings match.</td></tr>`}</tbody>`;
      label();
    };
    box.querySelector('[role=group]').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; st.sev = b.dataset.s; box.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
    box.querySelector('select').addEventListener('change', (e) => { st.host = e.target.value; draw(); });
    box.querySelector('input').addEventListener('input', (e) => { st.q = e.target.value; draw(); });
    tab.addEventListener('click', (e) => { const b = e.target.closest('th button'); if (!b) return; const k = Number(b.dataset.k); st.dir = st.key === k ? -st.dir : 1; st.key = k; draw(); });
    draw();
  }

  function spark(d) {
    const pts0 = d.map((v, i) => [i, v]).filter((p) => p[1] != null);
    if (pts0.length < 2) return '<svg></svg>';
    const w = 160; const h = 34; const vals = pts0.map((p) => p[1]); const lo = Math.min(...vals); const sp = (Math.max(...vals) - lo) || 1;
    const pts = pts0.map(([i, v]) => [i * w / (d.length - 1), h - 3 - (v - lo) / sp * (h - 6)]);
    const last = pts[pts.length - 1];
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(vals.join(', '))}"><polyline fill="none" stroke="var(--mute)" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${pts.map((p) => p.join(',')).join(' ')}"/><circle cx="${last[0]}" cy="${last[1]}" r="3" fill="var(--acc)"/></svg>`;
  }

  if (!R || !R.kind) { app.innerHTML = '<header class="band"><div class="wrap"><h1>Report not found</h1><p class="meta">The link is wrong or the report was deleted.</p></div></header>'; return; }
  if (R.kind === 'daily') {
    const P = R.page || {}; const c = P.counts || {};
    document.title = `Homelab health · ${when(P.generated_at || R.run.run_at)}`;
    const nWarn = (P.rows || []).filter((r) => r.severity === 'warn').length; const nCrit = (P.rows || []).filter((r) => r.severity === 'crit').length;
    app.innerHTML = `<header class="band"><div class="wrap"><h1>Homelab health · ${esc(when(P.generated_at || R.run.run_at))}</h1>
      <div class="meta"><span>${pill({ healthy: 'ok', warning: 'warn', critical: 'crit' }[P.overall] || 'na', P.overall)}</span><span>${esc(P.headline)}</span></div>
      <div class="meta"><span>window <b>${esc(P.window_days)} d</b></span><span>model <b>${esc(P.model || R.run.model || '')}</b></span>${P.duration_s ? `<span>${esc(P.duration_s)} s</span>` : ''}<span>${esc(c.naQueries || 0)} queries without data</span></div>
      ${kpis([['Critical', nCrit, nCrit], ['Warning', nWarn, nWarn], ['Changes', (P.trends || []).length], ['Open incidents', (P.incidents || []).length]])}</div></header>
      <main class="band"><div class="wrap">
      ${P.summary ? `<p>${esc(P.summary)}</p>` : ''}
      <section><h2>Categories</h2><div class="cats">${(P.cats || []).map((x) => `<div class="cat"><div class="t">${esc(x.name)} ${pill(x.status)}</div><div class="v">${esc(x.insight)}</div></div>`).join('')}</div></section>
      <section><h2>Findings</h2><div id="ft"></div></section>
      <div class="grid2"><section><h2>Trends, 7 days (daily averages)</h2><div class="panel spk">${(P.trends || []).map((t) => { const up = Number(t.to) > Number(t.from);
        return `<div><b>${esc(t.host)}</b> · ${esc(t.metric)}</div>${spark(t.series || [])}<div class="d ${up ? 'up' : 'down'}">${esc(t.from)} → ${esc(t.to)} ${esc(t.unit)}</div><div class="note">${esc(t.note)}</div>`; }).join('') || '<div class="empty">No significant changes.</div>'}</div></section>
      <section><h2>Watch and open incidents</h2><div class="panel">${(P.suggestions || []).length ? `<p class="small" style="margin-top:0">Worth investigating</p><ul>${P.suggestions.map((s) => `<li>${s.host ? `<b>${esc(s.host)}</b> · ` : ''}${esc(s.topic)}${s.why ? ` <span class="small">${esc(s.why)}</span>` : ''}</li>`).join('')}</ul>` : ''}<p class="small" style="margin-top:0">Watch</p>${(P.watch || []).length ? `<ul>${P.watch.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '<p>Nothing.</p>'}
        <p class="small">Open incidents</p>${(P.incidents || []).length ? `<ul>${P.incidents.map((i) => `<li><b>${esc(i.code)}</b> ${esc(i.title)} · ${esc((i.hosts || []).join(', '))} · ${esc(i.status)}</li>`).join('')}</ul>` : '<p style="margin-bottom:0">None open.</p>'}</div></section></div>
      ${needs(P.needs)}
      <footer><p>Daily run ${esc(R.run.id)}${P.grafana ? ` · <a href="${href(P.grafana)}">Grafana</a>` : ''}</p></footer></div></main>`;
    findings('ft', P.rows || [], false);
    return;
  }
  // incident
  const P = R.page; const I = R.incident; const V = R.investigation;
  document.title = `${I.code} · ${I.title}`;
  const tok = V.input_tokens ? `${(V.input_tokens / 1000).toFixed(1)}k in · ${(V.output_tokens / 1000).toFixed(1)}k out${Number(V.cost) ? ` · $${Number(V.cost).toFixed(4)}` : ''}` : '';
  const dur = V.started_at && V.finished_at ? Math.round((Date.parse(V.finished_at) - Date.parse(V.started_at)) / 1000) : null;
  const steps = R.steps || [];
  const head = `<header class="band"><div class="wrap"><h1>${esc(I.code)} · ${esc(I.title)}</h1>
    <div class="meta"><span>hosts <b>${esc((I.hosts || []).join(', '))}</b></span><span>opened <b>${esc(when(I.opened_at))}</b></span><span>status <b>${esc(I.status)}</b></span><span>model <b>${esc(V.model || '')}</b></span>${dur != null ? `<span>${dur < 120 ? `${dur} s` : `${Math.round(dur / 60)} min`}</span>` : ''}${tok ? `<span>${esc(tok)}</span>` : ''}</div>
    ${kpis([['Confidence', String(V.confidence || (P && P.confidence) || '?').toUpperCase(), ['low', 'inconclusive'].includes(V.confidence)], ['Tool calls', steps.length], ['Failed calls', steps.filter((s) => !s.ok).length, steps.some((s) => !s.ok)], ['Actions', P ? (P.actions || []).length : 0]])}</div></header>`;
  const evlog = steps.length ? `<section><h2>Evidence log</h2><div class="tbl scroll"><table class="stack"><thead><tr><th>Id</th><th>Phase</th><th>Call</th><th>Target</th><th>Result</th><th>ms</th></tr></thead><tbody>${
    steps.map((s) => `<tr><td class="mono">${href(s.evidence_url) ? `<a href="${href(s.evidence_url)}">E${esc(s.seq)}</a>` : `E${esc(s.seq)}`}</td><td>${esc(s.phase)}</td><td class="mono">${esc(`${s.tool}.${s.function}`)}</td><td>${esc(s.target || '')}${s.args && s.args.range ? ` · ${esc(s.args.range)}` : ''}</td><td>${pill(s.ok ? 'ok' : 'crit', s.ok ? 'ok' : 'failed')}</td><td class="mono">${esc(s.duration_ms || '')}</td></tr>`).join('')}</tbody></table></div></section>` : '';
  if (!P) {
    app.innerHTML = `${head}<main class="band"><div class="wrap"><section><h2>Report</h2><pre class="md">${esc(V.report_md || 'No report.')}</pre></section>${evlog}</div></main>`;
    label();
    return;
  }
  const MARK = { yes: ['✓', 'yes'], no: ['?', 'no'], x: ['×', 'x'] };
  app.innerHTML = `${head}<main class="band"><div class="wrap">
    ${(P.problems || []).length ? `<div class="warnbox">${P.problems.map((x) => `⚠ ${esc(x)}`).join('<br>')}</div>` : ''}
    ${P.summary && !(P.rc.statement && P.summary.startsWith(P.rc.statement)) ? `<p><b>${esc(P.summary)}</b></p>` : ''}
    <section class="grid2"><div class="rc"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>Root cause</b>${P.rc.kind ? `<span class="tag">${esc(P.rc.kind)}</span>` : ''}<span class="tag g">confidence ${esc(P.confidence)}</span></div>
      <p>${esc(P.rc.statement || 'Not determined.')}</p>${P.rc.detail ? `<div class="why">${esc(P.rc.detail)}</div>` : ''}${[['yes', 'Evidence'], ['no', 'Still open'], ['x', 'Ruled out']].map(([st, title]) => [title, (P.rc.items || []).filter((i) => i.state === st)]).filter(([, list]) => list.length).map(([title, list]) => `<h4>${title}</h4><ul>${list.map((i) => `<li><span class="${MARK[i.state][1]}">${MARK[i.state][0]}</span><span>${esc(i.text)}</span><span class="mono x">${esc(i.evidence)}</span></li>`).join('')}</ul>`).join('')}</div>
      <div><h2>Timeline</h2><div class="panel tl">${(P.timeline || []).map((t) => `<div><time>${esc(t.at)}</time><span>${esc(t.text)} <span class="mono small">${esc(t.evidence)}</span></span></div>`).join('') || '<div class="empty">No timeline.</div>'}</div></div></section>
    <section><h2>Findings</h2><div id="ft"></div></section>
    <section><h2>Recommended actions</h2><div class="grid2">${(P.actions || []).map((a) => `<div class="act"><h3>${a.kind ? `<span class="tag${a.kind === 'fix' ? '' : ' g'}">${esc(a.kind)}</span>` : ''}${a.priority ? `<span class="mono">${esc(a.priority)}</span>` : ''}${esc(a.title)}</h3>
      ${a.risk ? `<div class="small">risk: ${esc(a.risk)}</div>` : ''}${(a.steps || []).length ? `<ol>${a.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}${a.verify ? `<div class="small"><b>Check:</b> ${esc(a.verify)}</div>` : ''}</div>`).join('') || '<div class="empty">No actions.</div>'}</div></section>
    ${needs(P.needs)}${evlog}
    <footer><p>Investigation ${esc(V.id)} · ${esc(V.trigger || '')} · ${esc(V.status)}</p></footer></div></main>`;
  findings('ft', P.rows || [], true);
}

const escHtml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The whole HTML document for agent_report_page(key) (null: not found). */
function renderPage(result) {
  const r = result || null;
  const title = r && r.kind === 'incident' ? `${r.incident.code} report` : r && r.kind === 'daily' ? 'Homelab health' : 'Report not found';
  const data = JSON.stringify(r).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${escHtml(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600&family=Inter:wght@400;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>${CSS}</style></head>
<body><div id="app"><noscript>This report needs JavaScript.</noscript></div>
<script type="application/json" id="d">${data}</script>
<script>(${client.toString()})();</script>
</body></html>`;
}

module.exports = { pageUrl, investigationPage, dailyPage, renderPage, client, PAGE_VERSION }; // @node-only
