// Investigation report parsing, validation, fallback and Telegram formatting.
'use strict';
const { reportKeyboard } = require('./telegram'); // @node-only

const SUMMARY_RE = /^##\s*Summary\b/im;

function sections(md) {
  const out = {};
  const parts = String(md).split(/^##\s+/m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf('\n');
    const title = (nl === -1 ? p : p.slice(0, nl)).trim().toLowerCase();
    out[title] = (nl === -1 ? '' : p.slice(nl + 1)).trim();
  }
  return out;
}

function parseReport(text, opts) {
  const o = opts || {};
  const raw = String(text || '').trim();
  const m = SUMMARY_RE.exec(raw);
  if (!m) {
    const reason = o.stop_reason || (raw ? 'no_summary' : 'empty');
    const why = { refusal: 'the model declined the request', max_tokens: 'the model ran out of output tokens before writing the report', no_summary: 'the model did not produce a report in the required format', empty: 'the model returned nothing (API error, timeout or budget)' }[reason] || reason;
    return { ok: false, incomplete_reason: reason, report_md: `## Summary\nThe investigation is incomplete: ${why}.\n\nConfidence: inconclusive${raw ? `\n\n## Agent output\n${raw.slice(0, 3000)}` : ''}`, summary: '', root_cause: '', confidence: 'inconclusive', actions: [], cited: [], tooling_feedback: [], findings: [], rc: { kind: '', statement: '', items: [] }, timeline: [], action_plan: [], needs: [] };
  }
  const md = raw.slice(m.index);
  const s = sections(md);
  const conf = /Confidence:\s*\**\s*(high|medium|low|inconclusive)/i.exec(md);
  const actions = (s['recommended actions'] || s['recommended remediation'] || '').split('\n')
    .map((l) => l.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean).slice(0, 10);
  const cited = Array.from(new Set((md.match(/\bE\d+\b/g) || []))).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const feedback = [];
  for (const line of (s['tooling feedback'] || '').split('\n')) {
    const f = /^[`*_\s-]*([A-Za-z][A-Za-z0-9_.-]*)[`*_\s]*:\s*(.+)$/.exec(line);
    if (f && feedback.length < 3) feedback.push({ tool: f[1], suggestion: f[2].trim() });
  }
  const st = structured(s);
  const rcLegacy = (s['root cause'] || '').replace(/Confidence:.*$/im, '').trim();
  const rc = st.rc.statement ? [st.rc.statement].concat(st.rc.detail || [], st.rc.items.map((i) => `${ITEM_MARK[i.state]} ${i.text}`)).join('\n') : rcLegacy;
  const needFeedback = st.needs.slice(0, 3).map((n) => ({ tool: n.need.slice(0, 60), suggestion: [n.how, n.gain].filter(Boolean).join(' → ').slice(0, 300) }));
  return { ok: true, report_md: md, summary: s.summary || '', root_cause: rc, confidence: conf ? conf[1].toLowerCase() : 'low',
    actions: st.actions.length ? st.actions.map((a) => `[${a.kind} ${a.priority}] ${a.title}`.replace(/\s+\]/, ']')) : actions,
    cited, tooling_feedback: needFeedback.length ? needFeedback : feedback, incomplete_reason: null,
    findings: st.findings, rc: st.rc, timeline: st.timeline, action_plan: st.actions, needs: st.needs };
}

// ---- structured sections (dashboard format, see inventory/prompts/investigator.md [OUTPUT]) ----
const ITEM_MARK = { yes: '✓', no: '?', x: '×' };
const SEVS = { critical: 'crit', crit: 'crit', c: 'crit', warning: 'warn', warn: 'warn', w: 'warn', info: 'info', i: 'info', ok: 'ok', healthy: 'ok' };
const cells = (line) => line.replace(/^\s*[-*•]\s*/, '').replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/^`|`$/g, ''));
const isRule = (line) => /^[\s|:-]+$/.test(line);
const evIds = (t) => Array.from(new Set(String(t).match(/\bE\d+\b/g) || []));
const stripEv = (t) => String(t).replace(/\s*\[(?:E\d+[,\s]*)+\]/g, '').trim();

/** The summary's first line without the confidence, which every report shows elsewhere. */
const headline = (t) => String(t || '').split('\n')[0].replace(/\s*·\s*confidence\b.*$/i, '').trim();

/** Running text as paragraphs of about one long sentence each, separated by blank lines. */
function paragraphs(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/[\s\S]+?(?:[.!?](?:\s*\[[E\d,\s]+\])?(?=\s+[A-Z"'])|$)/g)) {
    const t = m[0].trim();
    if (!t) continue;
    if (out.length && out[out.length - 1].length < 40) out[out.length - 1] += ` ${t}`;
    else out.push(t);
  }
  return out.join('\n\n');
}

function pipeRows(text, min, headWord) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('|') || isRule(line)) continue;
    const c = cells(line);
    if (c.length < min || c[0].toLowerCase() === headWord) continue;
    out.push(c);
  }
  return out;
}

function structured(s) {
  const findings = pipeRows(s.findings, 4, 'host').map((c) => {
    const sev = SEVS[String(c[3]).toLowerCase()] || 'info';
    const ev = evIds(c.slice(2).join(' ')).join(' ');
    return { host: c[0], component: c[1], finding: stripEv(c[2]), severity: sev, evidence: ev };
  }).slice(0, 30);
  const rcText = s['root cause'] || '';
  const kindM = /\b(confirmed|hypothesis)\b/i.exec(rcText);
  const rc = { kind: kindM ? kindM[1].toLowerCase() : '', statement: '', detail: '', items: [] };
  for (const raw of rcText.split('\n')) {
    const line = raw.trim();
    if (!line || /^(type|confidence)\s*:/i.test(line) || /^type\b.*confidence/i.test(line)) continue;
    const m = /^([+?x×✓✔✗])\s+(.+)$/.exec(line);
    if (m) {
      const state = '+✓✔'.includes(m[1]) ? 'yes' : m[1] === '?' ? 'no' : 'x';
      if (rc.items.length < 10) rc.items.push({ state, text: stripEv(m[2]).replace(/^(?:not verified|ruled out)\s*:\s*/i, ''), evidence: evIds(m[2]).join(' ') });
    } else if (!rc.statement) rc.statement = line.replace(/Confidence:.*$/i, '').trim();
    else if (!rc.items.length && !/^#/.test(line)) rc.detail = `${rc.detail} ${line}`.trim();
  }
  // a model that skips the one-line chain starts with the explanation: the summary line is the chain then
  if (rc.statement.length > 200) {
    rc.detail = `${rc.statement} ${rc.detail}`.trim();
    rc.statement = headline(stripEv(s.summary || '')) || `${rc.statement.slice(0, 199)}…`;
  }
  rc.detail = paragraphs(rc.detail.slice(0, 1800));
  const timeline = String(s.timeline || '').split('\n').map((l) => /^\s*[-*•]?\s*((?:\d{2}-\d{2}[ T])?\d{1,2}:\d{2}Z?(?:\s*[-–+]\s*\d{1,2}:\d{2}Z?)?)\s*[-–:]?\s*(.+)$/.exec(l))
    .filter(Boolean).map((m) => ({ at: m[1], text: stripEv(m[2]), evidence: evIds(m[2]).join(' ') })).slice(0, 20);
  const actions = [];
  for (const raw of String(s.actions || s['recommended actions'] || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const head = /^[-*•]\s*(gather|fix|prevent|verify|mitigate)\s*\|\s*(P\d)\s*\|\s*([^|]+?)\s*(?:\|\s*(.+))?$/i.exec(line);
    if (head) { actions.push({ kind: head[1].toLowerCase(), priority: head[2].toUpperCase(), title: head[3], risk: (head[4] || '').replace(/^risk:\s*/i, ''), steps: [], verify: '' }); continue; }
    const a = actions[actions.length - 1];
    if (!a) continue;
    const chk = /^check\s*:\s*(.+)$/i.exec(line);
    if (chk) { a.verify = chk[1]; continue; }
    const step = /^(?:\d+[.)]|[-*•])\s*(.+)$/.exec(line);
    if (step && a.steps.length < 8) a.steps.push(step[1]);
  }
  // models copy the column names of the format line into the cells: "why: ...", "**need: x**"
  const bare = (c, label) => String(c || '').replace(new RegExp(`^\\**${label}\\b[^:|]{0,20}:\\**\\s*(.*?)\\**$`, 'i'), '$1');
  const needs = pipeRows(s.needs, 3, 'need').map((c) => ({ need: bare(c[0], 'need'), why: bare(c[1], 'why'), how: bare(c[2], 'how'), gain: bare(c[3], 'gain') })).slice(0, 6);
  return { findings, rc, timeline, actions: actions.slice(0, 8), needs };
}

function validateReport(parsed, knownEvidence) {
  const problems = [];
  const known = new Set(knownEvidence || []);
  const unknown = (parsed.cited || []).filter((e) => !known.has(e));
  if (unknown.length) problems.push(`cites evidence that was never retrieved: ${unknown.join(', ')}`);
  if (parsed.ok && parsed.confidence !== 'inconclusive' && !(parsed.cited || []).length) problems.push('the report cites no evidence');
  return { ok: problems.length === 0, problems, unknown_evidence: unknown };
}

const HEADER_LINE = /^<b>[^<]*<\/b>\s*$/;
const balanced = (t) => ['b', 'i', 'code', 'pre', 'a'].every((tag) =>
  (t.match(new RegExp(`<${tag}[ >]`, 'g')) || []).length === (t.match(new RegExp(`</${tag}>`, 'g')) || []).length);

/**
 * Split a Telegram text into chunks of at most limit chars (3900). Cuts at the last newline,
 * or, when that would waste more than a quarter of the chunk (a long paragraph), at the last
 * sentence end whose cut keeps the HTML tags closed. A heading left at the end of a chunk moves
 * to the next one, with the text it heads.
 */
function chunkText(text, limit) {
  const lim = limit || 3900;
  const out = [];
  let rest = String(text || '');
  while (rest.length > lim) {
    const win = rest.slice(0, lim);
    let cut = win.lastIndexOf('\n');
    if (cut < lim * 0.75) {
      let best = -1;
      for (const m of win.matchAll(/[.!?;:](?=\s)/g)) if (m.index + 1 > cut && balanced(win.slice(0, m.index + 1))) best = m.index + 1;
      if (best > 0) cut = best;
    }
    if (cut < lim / 2) cut = lim;
    let head = rest.slice(0, cut).replace(/\s+$/, '');
    const lines = head.split('\n');
    while (lines.length > 1 && (HEADER_LINE.test(lines[lines.length - 1]) || lines[lines.length - 1].trim() === '')) lines.pop();
    if (lines.join('\n').length >= lim / 4) head = lines.join('\n');
    out.push(head);
    rest = rest.slice(head.length).replace(/^\s+/, '');
  }
  if (rest.trim()) out.push(rest);
  return out.length ? out : [String(text || '').slice(0, lim)];
}

/** Safe in text and in a quoted attribute (href="…"); Telegram HTML accepts these entities. */
function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

const SEV_DOT = { crit: '🔴', warn: '🟠', info: '🔵', ok: '🟢' };

/** Wrap text into at most maxLines lines of width (word boundaries; the last line ends with … when cut). */
function wrap(text, width, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [''];
  for (const w0 of words) {
    let w = w0;
    while (w.length > width) { if (lines[lines.length - 1]) lines.push(''); lines[lines.length - 1] = w.slice(0, width); w = w.slice(width); lines.push(''); }
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w;
    else if (cur.length + 1 + w.length <= width) lines[lines.length - 1] = `${cur} ${w}`;
    else lines.push(w);
  }
  const out = lines.filter((l) => l !== '');
  if (out.length > maxLines) { const keep = out.slice(0, maxLines); const l = keep[maxLines - 1]; keep[maxLines - 1] = `${l.slice(0, width - 1)}…`; return keep; }
  return out;
}

/** "📊 Full report" link line (Telegram buttons need https; a text link works with any URL). */
function pageLink(url) { return url ? `📊 <a href="${escapeHtml(url)}">Full report</a>` : ''; }

function toTelegramHtml(md) {
  return escapeHtml(md)
    .replace(/^#{1,6}\s*(.+)$/gm, '<b>$1</b>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');
}

function fallbackReport(incident, steps, reason) {
  const ev = (steps || []).map((s) => `- [E${s.seq}] ${s.tool}.${s.function} ${s.target || ''}: ${String(s.summary || '').slice(0, 400)}`).join('\n');
  return `## Summary\nNo model analysis for ${incident.code || ''} ${incident.title || ''}: ${reason}. Below is the deterministic baseline evidence for manual review.\n\n## Evidence\n${ev || '- (no evidence collected)'}\n\n## Root cause\nNot analysed.\nConfidence: inconclusive\n\n## Recommended actions\n1. Review the evidence above, or re-run the investigation once a model is available.\n`;
}

/**
 * Evidence ids in tool results: a result starting with [E#], or (as n8n 2.x hands tool output to the
 * agent) a JSON array of items carrying "evidence_id":"E#".
 */
function evidenceIds(results) {
  const out = [];
  const add = (id) => { if (id && !out.includes(id)) out.push(id); };
  for (const r of results || []) {
    let s = typeof r === 'string' ? r : r && (r.result || r.observation || '');
    if (s && typeof s !== 'string') s = JSON.stringify(s);
    s = String(s || '');
    const m = /^\[(E\d+)\]/.exec(s);
    if (m) add(m[1]);
    for (const x of s.matchAll(/"evidence_id"\s*:\s*"(E\d+)"/g)) add(x[1]);
  }
  return out;
}

/** A failed-login row ("85× failed, client → service"): reported apart from the incident's own findings. */
const isLogin = (f) => /^logins?$/i.test(f.component) || /^\d+\s*×\s*failed\b/i.test(f.finding);

/**
 * Telegram messages for a finished investigation (60-telegram-send chunks long texts). A report in the dashboard
 * format becomes sections with a blank line between entries: root cause, evidence, open points, warning+ findings,
 * failed logins, next actions, and a notice when the agent left feedback. The full page (meta.page_url) has the rest;
 * without it the action steps and the feedback topics are listed too. Older free-form reports are sent whole.
 */
function renderReport(inv, incident, parsed, meta) {
  const m = meta || {};
  const head = `🔎 <b>${escapeHtml(incident.code)}</b> ${escapeHtml(incident.title || '')}\n` +
    `<i>confidence ${escapeHtml(parsed.confidence || 'inconclusive')} · ${escapeHtml(m.model || 'no model')} · ${m.steps || 0} steps</i>`;
  const warn = m.validation && !m.validation.ok ? '\n' + m.validation.problems.map((p) => `⚠️ ${escapeHtml(p)}`).join('\n') : '';
  const plan = parsed.action_plan || [];
  const structuredReport = (parsed.findings || []).length || (parsed.rc && parsed.rc.statement) || plan.length;
  let body;
  if (!structuredReport) body = toTelegramHtml(parsed.report_md);
  else {
    const L = [];
    const section = (title, entries) => { if (entries.length) L.push(`<b>${title}</b>`, ...entries); };
    const rc = parsed.rc || { items: [] };
    const top = headline(parsed.summary);
    if (top && top !== rc.statement) L.push(`<b>${escapeHtml(top)}</b>`);
    if (m.page_url) L.push(pageLink(m.page_url));
    if (rc.statement) {
      section(`🧭 Root cause${rc.kind ? ` · ${escapeHtml(rc.kind)}` : ''}`, [`<b>${escapeHtml(rc.statement)}</b>`].concat(rc.detail ? escapeHtml(stripEv(rc.detail)) : []));
      for (const [state, title] of [['yes', '✅ Evidence'], ['no', '❓ Still open'], ['x', '❌ Ruled out']]) {
        section(title, rc.items.filter((i) => i.state === state).map((i) =>
          `• ${escapeHtml(i.text)}${i.evidence ? ` <i>${escapeHtml(i.evidence)}</i>` : ''}`));
      }
    }
    const rank = { crit: 0, warn: 1, info: 2, ok: 3 };
    const all = (parsed.findings || []).slice().sort((a, b) => rank[a.severity] - rank[b.severity]);
    const entry = (f) => `${SEV_DOT[f.severity] || '🔵'} <b>${escapeHtml(f.host)} · ${escapeHtml(f.component)}</b>\n${escapeHtml(f.finding)}`;
    section('📋 Findings', all.filter((f) => rank[f.severity] < 2 && !isLogin(f)).slice(0, 8).map(entry));
    section('🔐 Failed logins', all.filter(isLogin).slice(0, 6).map(entry));
    section('🛠 Next actions', plan.map((a, k) => {
      const about = [a.priority, a.kind, a.risk && `risk: ${a.risk}`].filter(Boolean).map(escapeHtml).join(' · ');
      const steps = m.page_url ? [] : (a.steps || []).map((st) => `   · ${escapeHtml(st)}`).concat(a.verify ? `   ✓ ${escapeHtml(a.verify)}` : []);
      return [`${k + 1}. <b>${escapeHtml(a.title)}</b>`].concat(about ? `<i>${about}</i>` : [], steps).join('\n');
    }));
    const needs = parsed.needs && parsed.needs.length ? parsed.needs.map((n) => n.need) : (parsed.tooling_feedback || []).map((f) => f.tool);
    if (needs.length) {
      const n = `${needs.length} suggestion${needs.length > 1 ? 's' : ''} for better data or tools`;
      section('💬 Agent feedback', [m.page_url ? `${n}, see the full report` : `${n}:\n${needs.map((x) => `• ${escapeHtml(x)}`).join('\n')}`]);
    }
    body = L.join('\n\n');
  }
  const kb = reportKeyboard(incident.code);
  if (m.page_url && /^https:\/\//.test(m.page_url)) kb.inline_keyboard.unshift([{ text: '📊 Full report', url: m.page_url }]);
  return [{ method: 'sendMessage', kind: 'report', incident_id: incident.id,
    payload: { chat_id: inv.global.telegram.chat_id, parse_mode: 'HTML', disable_web_page_preview: true,
      text: `${head}${warn}\n\n${body}`, reply_markup: kb } }];
}

module.exports = { parseReport, validateReport, chunkText, toTelegramHtml, escapeHtml, fallbackReport, sections, evidenceIds, renderReport, pageLink, wrap }; // @node-only
