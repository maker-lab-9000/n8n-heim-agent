// Level-2 context: only the part of the inventory relevant to an incident.
'use strict';
const { ancestors, dependencies, effectiveStorage, impacted } = require('./graph'); // @node-only
const { exceptionsFor } = require('./policy'); // @node-only
const { estimateTokens } = require('./util'); // @node-only
const { parseFingerprint } = require('./fingerprint'); // @node-only
const { targetVars, toolEnabled } = require('./tools'); // @node-only
const { matchPrompt } = require('./prompt'); // @node-only
const { guestOf: guestOfEntity } = require('./graph'); // @node-only

function brief(e, role) {
  const o = { id: e.id, kind: e.kind, role };
  for (const k of ['title', 'parent', 'vmid', 'runtime', 'criticality', 'lifecycle', 'depends_on', 'storage', 'known_failure_modes']) {
    const v = e[k];
    if (v !== undefined && !(Array.isArray(v) && !v.length) && !(k === 'lifecycle' && v === 'active')) o[k] = v;
  }
  if (e.network && e.network.ip) o.ip = e.network.ip;
  if (e.resources) o.resources = e.resources;
  const ob = e.observability || {};
  if (ob.kuma && ob.kuma.length) o.kuma = ob.kuma;
  if (ob.loki) o.loki = ob.loki;
  if (ob.cadvisor_name) o.container = ob.cadvisor_name;
  if (ob.systemd_unit) o.unit = ob.systemd_unit;
  return o;
}

function buildContext(inv, incident) {
  const cfg = inv.global.context || {};
  const cap = cfg.knowledge_cap_chars || 2500;
  const depth = cfg.dependency_depth || 2;
  // the alert may name what it is about while it is filed under the host that measured it (a Kuma monitor of n8n on home-assistant)
  const named = matchPrompt(inv, [incident.title].concat(...(incident.alerts || []).map((a) => [a.name, a.summary])).filter(Boolean).join(' . ')).entities.slice(0, 3);
  const subjects = Array.from(new Set([].concat(incident.services || [], named, incident.hosts || []))).filter((id) => inv.entities[id]);
  const roles = new Map();
  const add = (id, role) => { if (inv.entities[id] && !roles.has(id)) roles.set(id, role); };
  subjects.forEach((id) => add(id, 'subject'));
  for (const s of subjects) dependencies(inv, s, depth).forEach((d) => add(d, 'dependency'));
  for (const id of Array.from(roles.keys())) ancestors(inv, id).forEach((a) => add(a, 'placement'));
  for (const id of Array.from(roles.keys())) if (inv.entities[id].kind !== 'node') effectiveStorage(inv, id).forEach((s) => add(s, 'storage'));

  const entities = [];
  for (const [id, role] of roles) {
    const b = brief(inv.entities[id], role);
    if (role === 'storage') b.shared_with = (inv.index.storage_users[id] || []).filter((u) => !roles.has(u)).slice(0, 12);
    entities.push(b);
  }
  const knowledge = {};
  for (const [id, role] of roles) {
    const files = inv.entities[id].knowledge || [];
    if (!files.length) continue;
    const limit = role === 'subject' ? cap * 2 : cap;
    const text = files.map((f) => inv.knowledge[f]).filter(Boolean).join('\n');
    knowledge[id] = text.length > limit ? text.slice(0, limit) + ' […]' : text;
  }
  const imp = new Set();
  for (const s of subjects) for (const x of impacted(inv, s)) if (!roles.has(x) && inv.entities[x].kind !== 'storage') imp.add(x);
  const rbId = inv.runbook_for_category[incident.category] || inv.runbook_for_category.other;
  const ctx = {
    subjects,
    entities,
    knowledge,
    impacted: Array.from(imp).sort().slice(0, 40),
    exceptions: exceptionsFor(inv, Array.from(roles.keys())),
    runbook: inv.runbooks[rbId] || null,
  };
  ctx.tokens = estimateTokens(JSON.stringify(ctx));
  return ctx;
}

function renderEntities(ctx) {
  const lines = [];
  for (const e of ctx.entities) {
    const { id, kind, role, ...rest } = e;
    const kv = Object.entries(rest).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ');
    lines.push(`- ${id} (${kind}, ${role}) ${kv}`);
  }
  if (ctx.impacted.length) lines.push(`Also running on the affected infrastructure (may be impacted): ${ctx.impacted.join(', ')}`);
  for (const [id, text] of Object.entries(ctx.knowledge)) lines.push(`\nNotes on ${id}:\n${text}`);
  if (ctx.runbook && ctx.runbook.hints) lines.push(`\nRunbook hints (${ctx.runbook.id}):\n- ${ctx.runbook.hints.join('\n- ')}`);
  return lines.join('\n');
}

function renderIncident(incident) {
  const lines = [`${incident.code || ''} ${incident.title || ''}`.trim(), `severity=${incident.severity || '?'} category=${incident.category || '?'} opened=${incident.opened_at || '?'}`];
  if (incident.symptoms) lines.push(`Reported symptoms: ${incident.symptoms}`);
  for (const a of incident.alerts || []) lines.push(`- alert ${a.fingerprint} ${a.severity || ''} since ${a.starts_at || '?'}: ${a.summary || ''}${a.description ? ' - ' + a.description : ''}`);
  return lines.join('\n');
}

function renderPrompt(tpl, inv, incident, ctx, extra) {
  const x = extra || {};
  const vals = {
    now: x.now || new Date().toISOString(),
    environment: inv.global.environment.summary.trim(),
    incident: renderIncident(incident),
    context: ctx ? renderEntities(ctx) : '',
    baseline: x.baseline || '(none)',
    history: x.history || '(no matching previous incidents)',
    exceptions: ctx && ctx.exceptions.length ? '- ' + ctx.exceptions.join('\n- ') : '(none)',
    max_tool_calls: String((inv.global.budgets || {}).max_tool_calls || 12),
    facts: x.facts || '',
  };
  return String(tpl).replace(/\{\{(\w+)\}\}/g, (all, k) => (vals[k] !== undefined ? vals[k] : all));
}

function historyKey(incident) {
  const qids = Array.from(new Set((incident.alerts || []).map((a) => parseFingerprint(a.fingerprint).qid).filter(Boolean)));
  return { hosts: incident.hosts || [], services: incident.services || [], category: incident.category || null, qids };
}

/** Facts for the daily analyst: environment summary + every active entity's knowledge (deduplicated). */
function analystFacts(inv, capChars) {
  const seen = new Set();
  const parts = [inv.global.environment.summary.trim()];
  for (const e of Object.values(inv.entities)) {
    if (e.lifecycle !== 'active') continue;
    for (const k of e.knowledge || []) if (!seen.has(k) && inv.knowledge[k]) { seen.add(k); parts.push(`[${k}] ${inv.knowledge[k]}`); }
  }
  const text = parts.join('\n');
  return capChars && text.length > capChars ? text.slice(0, capChars) + ' […]' : text;
}

/** Runbook baseline -> concrete tool calls (no LLM). Targets: subject|guest|parent|hypervisor|dependencies. */
function baselineCalls(inv, incident, ctx, max) {
  const cap = max || 6;
  const rb = ctx.runbook || inv.runbooks[inv.runbook_for_category.other] || { baseline: [] };
  const subject = ctx.subjects[0] || inv.global.environment.hypervisor;
  const hv = inv.global.environment.hypervisor;
  const out = [];
  const seen = new Set();
  for (const b of rb.baseline || []) {
    let targets;
    switch (b.target || 'subject') {
      case 'guest': targets = [guestOfEntity(inv, subject) || subject]; break;
      case 'parent': targets = [(inv.entities[subject] || {}).parent || subject]; break;
      case 'hypervisor': targets = [hv]; break;
      case 'dependencies': targets = (inv.entities[subject] || {}).depends_on || []; break;
      default: targets = [subject];
    }
    const fn = ((inv.tools[b.tool] || {}).functions || {})[b.function];
    if (!fn || !toolEnabled(inv, b.tool)) continue;
    for (const t of targets) {
      const vars = targetVars(inv, t);
      if ((fn.requires || []).some((r) => vars[r] === undefined)) continue;
      const key = `${b.tool}.${b.function}@${t}`;
      if (seen.has(key) || out.length >= cap) continue;
      seen.add(key);
      out.push({ tool: b.tool, function: b.function, target: t, range: b.range || '' });
    }
  }
  return out;
}

/** The agent-facing description of one tool, generated from inventory/tools/<tool>.yaml. */
function toolDoc(inv, tool) {
  const t = inv.tools[tool];
  const lines = [t.description || tool, 'Functions (pass the name as "function"):'];
  for (const [name, fn] of Object.entries(t.functions)) {
    const needs = (fn.requires || []).length ? ` [target needs ${fn.requires.join(', ')}]` : '';
    lines.push(`- ${name}: ${String(fn.description || '').trim()}${needs}`);
  }
  lines.push('target = an inventory id (host, guest or service). range = lookback like 30m, 6h, 2d (max ' + ((inv.global.budgets || {}).max_range_hours || 168) + 'h). Results start with an evidence id like [E4]: cite it.');
  return lines.join('\n');
}

module.exports = { buildContext, renderPrompt, renderIncident, renderEntities, historyKey, analystFacts, baselineCalls, toolDoc }; // @node-only
