// Plan a diagnostic tool call: resolve the target from the inventory, fill the
// query/path template, enforce budgets and guards, and emit HTTP requests for
// the n8n HTTP Request node. Results are summarized by lib/toolresult.js.
'use strict';
const { parseDuration, fillTemplate } = require('./util'); // @node-only
const { ancestors, guestOf, impacted } = require('./graph'); // @node-only
const { guardProxmoxPath, guardHaPath, guardLogql, guardPromql } = require('./guards'); // @node-only
const { globMatch } = require('./util'); // @node-only

function nodeExporterOf(e) {
  const p = ((e && e.observability && e.observability.prometheus) || []).find((x) => x.kind === 'node_exporter' && x.instance);
  return p ? p.instance : undefined;
}

/** Placement chain used for inheritance: self up to (and including) the guest; the node only for itself. */
function inheritChain(inv, id) {
  const e = inv.entities[id];
  if (!e) return [];
  if (e.kind === 'node') return [id];
  const g = guestOf(inv, id);
  const chain = [id];
  if (!g) return chain;
  for (const a of ancestors(inv, id)) { chain.push(a); if (a === g) break; }
  return chain;
}

function targetVars(inv, id) {
  const hv = inv.global.environment.hypervisor;
  const v = {
    id,
    hv_name: hv,
    hv_instance: nodeExporterOf(inv.entities[hv]),
    node: ((inv.global.endpoints || {}).proxmox || {}).node || hv,
  };
  const e = inv.entities[id];
  if (!e) return v;
  v.kind = e.kind;
  const chain = inheritChain(inv, id).map((x) => inv.entities[x]);
  const first = (fn) => { for (const c of chain) { const r = fn(c); if (r !== undefined && r !== null && r !== '') return r; } return undefined; };
  v.instance = first(nodeExporterOf);
  v.ip = first((c) => c.network && c.network.ip);
  v.pve_id = first((c) => c.observability && c.observability.pve_id);
  if (v.pve_id && /^(qemu|lxc)\//.test(v.pve_id)) {
    v.guest_type = v.pve_id.split('/')[0];
    v.vmid = Number(v.pve_id.split('/')[1]);
  }
  v.loki = first((c) => c.observability && c.observability.loki);
  v.cadvisor_name = e.observability && e.observability.cadvisor_name;
  v.systemd_unit = e.observability && e.observability.systemd_unit;
  const inst = [];
  for (const c of chain) for (const p of (c.observability && c.observability.prometheus) || []) if (p.instance) inst.push(p.instance);
  v.instance_regex = inst.length ? inst.map((s) => s.replace(/[.]/g, '\\\\.')).join('|') : undefined;
  return v;
}

const TOOL_ENDPOINT = { proxmox: 'proxmox', home_assistant: 'home_assistant', kuma: 'uptime_kuma' };
/** A tool is usable when its endpoint (and credential, if it needs one) is configured. */
function toolEnabled(inv, tool) {
  const ep = TOOL_ENDPOINT[tool];
  if (!inv.tools[tool]) return false;
  if (!ep) return true;
  return !!((inv.global.endpoints || {})[ep] && (inv.global.credentials || {})[ep]);
}

function fmtDuration(sec) {
  if (sec % 86400 === 0) return sec / 86400 + 'd';
  if (sec % 3600 === 0) return sec / 3600 + 'h';
  if (sec % 60 === 0) return sec / 60 + 'm';
  return sec + 's';
}

function nsOf(ms) { return String(Math.round(ms)) + '000000'; }

function err(msg) { return { ok: false, error: msg }; }

/**
 * An entity id from what the model wrote: the id itself, the id spelt without its punctuation
 * ("homeassistant" for "home-assistant"), or a Loki host label the inventory documents for it.
 */
function resolveTarget(inv, asked) {
  if (inv.entities[asked]) return asked;
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = norm(asked);
  if (!want) return null;
  const ids = Object.keys(inv.entities);
  const byId = ids.filter((id) => norm(id) === want);
  if (byId.length === 1) return byId[0];
  const byLoki = ids.filter((id) => {
    const sel = ((inv.entities[id].observability || {}).loki) || '';
    const m = /host\s*=\s*"([^"]+)"/.exec(String(sel));
    return m && norm(m[1]) === want;
  });
  return byLoki.length === 1 ? byLoki[0] : null;
}

/** Entities whose name a LogQL query looks for in the text although their logs are a stream of their own: "id = selector". */
function namedStreams(inv, q) {
  const text = Array.from(q.matchAll(/\|[=~]\s*(?:"((?:[^"\\]|\\.)*)"|`([^`]*)`)/g)).map((m) => (m[1] || m[2] || '').toLowerCase()).join(' ');
  const words = new Set(text.replace(/\(\?i\)/g, ' ').split(/[^a-z0-9]+/).filter(Boolean));
  if (!words.size) return [];
  const flat = q.replace(/\s/g, '');
  return Object.values(inv.entities).filter((e) => {
    const sel = e.kind === 'service' && e.observability && e.observability.loki;
    return sel && !flat.includes(sel.replace(/\s|[{}]/g, '')) && e.id.split('-').every((w) => words.has(w));
  }).slice(0, 3).map((e) => `${e.id} = ${e.observability.loki}`);
}

function planToolCall(inv, input, nowIso) {
  const tool = String(input.tool || '');
  const fname = String(input.function || '');
  const def = inv.tools[tool];
  if (!def) return err(`unknown tool "${tool}"; tools: ${Object.keys(inv.tools).join(', ')}`);
  if (!toolEnabled(inv, tool)) return err(`${tool} is not configured in this installation (no endpoint or credential); use the other tools`);
  const fn = def.functions[fname];
  if (!fn) return err(`unknown function "${fname}" for ${tool}; available: ${Object.keys(def.functions).join(', ')}`);
  const hv = inv.global.environment.hypervisor;
  const asked = input.target ? String(input.target) : hv;
  const target = resolveTarget(inv, asked);
  if (!target) {
    return err(`unknown target "${asked}"; known ids include: ${Object.keys(inv.entities).slice(0, 25).join(', ')}`);
  }
  const vars = targetVars(inv, target);
  for (const req of fn.requires || []) {
    if (vars[req] === undefined) return err(`${target} has no ${req} (needed by ${tool}.${fname}); try its guest or the hypervisor`);
  }
  const args = Object.assign({}, input.args || {});
  const budgets = inv.global.budgets || {};
  const notes = [];
  if (target !== asked) notes.push(`target "${asked}" read as "${target}"`);
  const now = Date.parse(nowIso);
  const rangeIn = input.range !== undefined && input.range !== null && input.range !== '' ? String(input.range) : (fn.default_range || '1h');
  let rangeS = rangeIn === '0' ? 0 : parseDuration(rangeIn);
  if (!Number.isFinite(rangeS)) return err(`range "${rangeIn}" is not like 30m, 6h or 3d`);
  const maxS = (budgets.max_range_hours || 168) * 3600;
  if (rangeS > maxS) { notes.push(`range clamped from ${rangeIn} to ${fmtDuration(maxS)}`); rangeS = maxS; }
  const endS = now / 1000;
  const startS = endS - rangeS;
  const meta = { tool, function: fname, target, mode: fn.mode || 'range', range_s: rangeS, start: startS, end: endS, notes, limit: fn.limit };
  const ep = inv.global.endpoints;
  const fill = (tpl) => {
    const out = fillTemplate(tpl, Object.assign({}, vars, args));
    const missing = out.match(/\$\{[a-zA-Z0-9_]+\}/);
    return missing ? { error: `template needs ${missing[0]} which ${target} does not provide` } : { text: out };
  };

  if (tool === 'prometheus') {
    const base = ep.prometheus.replace(/\/$/, '');
    if (fn.mode === 'alerts') return { ok: true, meta, requests: [{ key: 'alerts', method: 'GET', url: base + '/api/v1/alerts', qs: {}, credential: null }] };
    if (fn.mode === 'discover') {
      if (!input.query) return err('discover_metrics needs query: a substring of the metric name, e.g. "pve_disk"');
      meta.filter = String(input.query);
      return { ok: true, meta, requests: [{ key: 'names', method: 'GET', url: base + '/api/v1/label/__name__/values', qs: {}, credential: null }] };
    }
    let queries = fn.queries || {};
    if (fname === 'promql') {
      const g = guardPromql(input.query);
      if (!g.ok) return err(g.reason);
      queries = { result: String(input.query) };
      meta.mode = rangeS > 0 ? 'range' : 'instant';
    }
    const requests = [];
    const step = Math.max(15, Math.ceil(rangeS / 60));
    // 60 points over a long range lie further apart than a 5 minute window: whatever happens in between would be missed
    const ranged = meta.mode !== 'instant' && rangeS > 0;
    if (ranged && fname === 'promql') {
      const short = (String(input.query).match(/\[\d+[smhdw]\]/g) || []).find((w) => parseDuration(w.slice(1, -1)) < step);
      if (short) notes.push(`${short} is shorter than the ${Math.round(step / 60)}m step: bursts between samples are missed; use a window of at least the step, or a shorter range`);
    } else if (ranged && step > 300 && Object.values(queries).some((q) => q.includes('[5m]'))) {
      notes.push(`rates and increases are averages over ${Math.round(step / 60)}m steps; narrow the range for the peak`);
    }
    for (const [key, tpl] of Object.entries(queries)) {
      const f = fname === 'promql' ? { text: tpl } : fill(tpl);
      if (f.error) return err(f.error);
      if (meta.mode === 'instant' || rangeS === 0) {
        requests.push({ key, method: 'GET', url: base + '/api/v1/query', qs: { query: f.text, time: endS }, credential: null });
      } else {
        const text = fname !== 'promql' && step > 300 ? f.text.replaceAll('[5m]', `[${step}s]`) : f.text;
        requests.push({ key, method: 'GET', url: base + '/api/v1/query_range', qs: { query: text, start: startS, end: endS, step }, credential: null });
        requests.push({ key: key + '__baseline', method: 'GET', url: base + '/api/v1/query', qs: { query: `avg_over_time((${text})[${fmtDuration(rangeS)}:${step > 300 ? `${step}s` : '5m'}] offset 1d)`, time: endS }, credential: null });
      }
    }
    meta.queries = Object.fromEntries(requests.filter((r) => !r.key.endsWith('__baseline')).map((r) => [r.key, r.qs.query]));
    return { ok: true, meta, requests };
  }

  if (tool === 'loki') {
    const base = ep.loki.replace(/\/$/, '') + '/loki/api/v1/query_range';
    let q;
    if (fname === 'logql') {
      const g = guardLogql(input.query);
      if (!g.ok) return err(g.reason);
      q = String(input.query);
      if (!q.trim().startsWith('{')) meta.mode = 'metric';
      const own = namedStreams(inv, q);
      if (own.length) notes.push(`a filter searches the line text, not stream names; logs of ${own.join(', ')}`);
    } else {
      const f = fill(fn.query);
      if (f.error) return err(f.error);
      q = f.text;
      const extra = String(input.query || '').trim();
      if (extra && fn.query.startsWith('${loki}') && fn.mode !== 'metric') {
        meta.filtered = true;
        if (extra.startsWith('{')) {
          const g = guardLogql(extra);
          if (!g.ok) return err(g.reason);
          q = extra;
        } else q += ` |~ ${JSON.stringify('(?i)' + extra)}`;
      }
    }
    let s = startS * 1000;
    let e = endS * 1000;
    if (fname === 'logs_around') {
      const at = Date.parse(input.at || args.at || '');
      if (!Number.isFinite(at)) return err('logs_around needs at: an ISO-8601 timestamp');
      s = at - 300000; e = at + 300000;
      meta.start = s / 1000; meta.end = e / 1000; meta.at = at / 1000; meta.range_s = 600;
    }
    // fn.limit is a raw-line budget. Without one, patterns fetch 5x the shown lines
    // because repeats collapse.
    const dflt = budgets.max_log_lines || 200;
    const limit = Math.min(fn.limit || (meta.mode === 'patterns' ? dflt * 5 : dflt), 5000);
    meta.query = q;
    const qs = meta.mode === 'metric'
      ? { query: q, start: nsOf(s), end: nsOf(e), step: Math.max(60, Math.ceil((e - s) / 1000 / 60)) }
      : { query: q, start: nsOf(s), end: nsOf(e), limit, direction: 'backward' };
    const req = (key, x) => ({ key, method: 'GET', url: base, qs: Object.assign({}, qs, x), credential: null });
    // Loki stops at the limit: read each side from the moment outwards, so a busy log loses its far ends and not the lines before the failure
    if (meta.at) return { ok: true, meta: Object.assign(meta, { raw_limit: limit }), requests: [req('logs', { end: nsOf(meta.at * 1000) }), req('logs_after', { start: nsOf(meta.at * 1000), direction: 'forward' })] };
    return { ok: true, meta, requests: [req('logs')] };
  }

  if (tool === 'proxmox') {
    if (!ep.proxmox) return err('Proxmox is not configured (endpoints.proxmox)');
    if (args.device !== undefined && !/^[a-z0-9]+$/.test(String(args.device))) return err('device must look like sda or nvme0n1');
    const f = fill(fn.path);
    if (f.error) return err(f.error);
    const g = guardProxmoxPath(f.text, vars.node);
    if (!g.ok) return err(`blocked: ${g.reason} (${g.path})`);
    meta.path = g.path;
    return { ok: true, meta, requests: [{ key: 'api', method: 'GET', url: ep.proxmox.url.replace(/\/$/, '') + g.path, qs: {}, credential: 'proxmox' }] };
  }

  if (tool === 'home_assistant') {
    if (!ep.home_assistant) return err('Home Assistant is not configured (endpoints.home_assistant)');
    const deny = (inv.global.redaction || {}).ha_entity_denylist || [];
    const ent = args.entity_id || input.entity_id;
    if (ent && deny.some((p) => globMatch(p, ent))) return err(`entity ${ent} is private (redaction.ha_entity_denylist)`);
    let path;
    if (fname === 'states') {
      path = ent ? `/api/states/${ent}` : '/api/states';
      meta.domain = args.domain || null;
      meta.state = args.state || null; // e.g. "unavailable": that list, with counts per device prefix
    } else if (fname === 'history') {
      if (!ent) return err('history needs args.entity_id');
      path = `/api/history/period/${new Date(startS * 1000).toISOString()}?filter_entity_id=${ent}&end_time=${new Date(endS * 1000).toISOString()}&minimal_response`;
    } else if (fname === 'logbook') {
      path = `/api/logbook/${new Date(startS * 1000).toISOString()}?end_time=${new Date(endS * 1000).toISOString()}${ent ? `&entity=${ent}` : ''}`;
    } else path = fn.path;
    const g = guardHaPath(path);
    if (!g.ok) return err(`blocked: ${g.reason} (${g.path})`);
    meta.path = g.path;
    meta.entity_id = ent || null;
    return { ok: true, meta, requests: [{ key: 'api', method: 'GET', url: ep.home_assistant.url.replace(/\/$/, '') + g.path, qs: {}, credential: 'home_assistant' }] };
  }

  if (tool === 'kuma') {
    if (!ep.uptime_kuma) return err('Uptime Kuma is not configured (endpoints.uptime_kuma)');
    if (args.all || !input.target) meta.monitors = null;
    else {
      const ids = [target].concat(impacted(inv, target));
      const mons = [];
      for (const id of ids) for (const m of ((inv.entities[id] || {}).observability || {}).kuma || []) mons.push(m);
      meta.monitors = Array.from(new Set(mons));
      if (!meta.monitors.length) notes.push(`${target} has no Kuma monitors in the inventory; showing all`);
      if (!meta.monitors.length) meta.monitors = null;
    }
    return { ok: true, meta, requests: [{ key: 'metrics', method: 'GET', url: ep.uptime_kuma.url.replace(/\/$/, '') + '/metrics', qs: {}, credential: 'uptime_kuma' }] };
  }
  return err(`tool ${tool} has no planner`);
}

/**
 * The agent's tool budget, enforced (the prompt alone does not stop every model):
 * returns the text the agent gets instead of a result, or null to run the call.
 * row = { used: agent calls logged so far, same_seq: seq of an identical earlier successful call }.
 */
function budgetCheck(inv, input, row) {
  if (!row || (input.phase || 'agent') !== 'agent' || !(Number(input.investigation_id) > 0)) return null;
  const max = (inv.global.budgets || {}).max_tool_calls || 12;
  if (Number(row.used) >= max) {
    return `Not run: the budget of ${max} tool calls is used up. Do not call any tool again: write the final report now ` +
      'from the evidence you already have, citing its evidence ids. If it does not explain the incident, say what it rules out and set confidence low.';
  }
  if (row.same_seq) return `Not run: you already made this exact call; its result is [E${row.same_seq}]. Use that, or ask something different.`;
  return null;
}

module.exports = { targetVars, resolveTarget, planToolCall, fmtDuration, inheritChain, toolEnabled, budgetCheck }; // @node-only
