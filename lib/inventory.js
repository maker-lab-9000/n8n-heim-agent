// Inventory compiler: validates cross-references in the parsed YAML and builds
// the compiled inventory.json that n8n loads through the 00-config workflow.
// Build-time only (never injected into n8n), but pure: no fs access here.
'use strict';
const { globMatch, lookupGlob } = require('./util'); // @node-only

const DEFAULTS = { lifecycle: 'active', criticality: 'medium' };

function knownQid(qids, queries, qid) {
  const cats = qids.categories || {};
  for (const list of Object.values(cats)) if (list.includes(qid)) return true;
  for (const p of qids.prefix_categories || []) if (qid.startsWith(p.prefix)) return true;
  if (lookupGlob(qids.names, qid) !== undefined) return true;
  if (lookupGlob(qids.host_overrides, qid) !== undefined) return true;
  if ((qids.pve_identity || []).some((p) => globMatch(p, qid))) return true;
  return ((queries && queries.queries) || []).some((q) => q.qid === qid);
}

function knownCategories(qids) {
  const set = new Set(Object.keys(qids.categories || {}));
  for (const p of qids.prefix_categories || []) set.add(p.category);
  set.add('other');
  return set;
}

function findCycle(ids, edgesOf) {
  const state = {};
  const stack = [];
  let found = null;
  function visit(id) {
    if (found) return;
    state[id] = 1;
    stack.push(id);
    for (const next of edgesOf(id)) {
      if (found) return;
      if (state[next] === 1) {
        found = stack.slice(stack.indexOf(next)).concat(next);
        return;
      }
      if (!state[next]) visit(next);
    }
    stack.pop();
    state[id] = 2;
  }
  for (const id of ids) if (!state[id]) visit(id);
  return found;
}

/**
 * @param {object} src {global, entities[], policies, qids, runbooks[], tools[], knowledge{}, prompts{}, queries}
 * @returns {{errors: string[], inventory: object|null}}
 */
function compileInventory(src) {
  const errors = [];
  const entities = {};
  for (const e of src.entities || []) {
    if (entities[e.id]) { errors.push(`duplicate id "${e.id}"`); continue; }
    entities[e.id] = Object.assign({}, DEFAULTS, e);
  }
  const ids = Object.keys(entities);
  const knowledge = src.knowledge || {};
  const qids = src.qids || { categories: {} };
  const tools = {};
  for (const t of src.tools || []) tools[t.tool] = t;

  // a test model answers only when it is asked for by name
  const models = (src.global || {}).models || {};
  const inv0 = models.investigator || {};
  const used = [].concat(Object.keys(models.providers || {}), (models.daily_analyst || {}).chain || [], inv0.chain || [], inv0.choices || [], inv0.fallback || []);
  for (const k of Object.keys(models.test || {})) if (used.includes(k)) errors.push(`models.test.${k}: a test model cannot also be a provider, a choice or part of a chain`);

  const index = {
    children: {}, dependents: {}, storage_users: {},
    by_ip: {}, by_pve_id: {}, by_kuma: {}, by_cadvisor: {}, by_instance: {}, by_unit: {},
  };
  const claim = (map, key, id, what) => {
    if (map[key] && map[key] !== id) errors.push(`${what} ${key} used by both ${map[key]} and ${id}`);
    else map[key] = id;
  };

  for (const id of ids) {
    const e = entities[id];
    if (e.parent !== undefined) {
      if (!entities[e.parent]) errors.push(`${id}: parent "${e.parent}" is not defined`);
      else (index.children[e.parent] = index.children[e.parent] || []).push(id);
    }
    for (const d of e.depends_on || []) {
      if (!entities[d]) errors.push(`${id}: depends_on "${d}" is not defined`);
      else (index.dependents[d] = index.dependents[d] || []).push(id);
    }
    for (const s of e.storage || []) {
      if (!entities[s]) errors.push(`${id}: storage "${s}" is not defined`);
      else if (entities[s].kind !== 'storage') errors.push(`${id}: storage "${s}" is a ${entities[s].kind}, not storage`);
      else (index.storage_users[s] = index.storage_users[s] || []).push(id);
    }
    for (const k of e.knowledge || []) {
      if (knowledge[k] === undefined) errors.push(`${id}: knowledge "${k}" has no knowledge/${k}.md`);
    }
    if (e.network && e.network.ip) claim(index.by_ip, e.network.ip, id, 'IP');
    const o = e.observability || {};
    if (o.pve_id) claim(index.by_pve_id, o.pve_id, id, 'pve_id');
    for (const m of o.kuma || []) claim(index.by_kuma, m, id, 'kuma monitor');
    if (o.cadvisor_name) claim(index.by_cadvisor, o.cadvisor_name, id, 'cadvisor_name');
    for (const p of o.prometheus || []) if (p.instance) claim(index.by_instance, p.instance, id, 'instance');
    if (o.systemd_unit && e.parent) index.by_unit[e.parent + '/' + o.systemd_unit] = id;
  }

  const pc = findCycle(ids, (id) => (entities[id].parent && entities[entities[id].parent] ? [entities[id].parent] : []));
  if (pc) errors.push(`parent cycle: ${pc.join(' -> ')}`);
  const dc = findCycle(ids, (id) => (entities[id].depends_on || []).filter((d) => entities[d]));
  if (dc) errors.push(`depends_on cycle: ${dc.join(' -> ')}`);

  const env = (src.global && src.global.environment) || {};
  const hv = entities[env.hypervisor];
  if (!hv || hv.kind !== 'node') errors.push(`environment.hypervisor "${env.hypervisor}" must be a node entity`);
  const ep = (src.global && src.global.endpoints) || {};
  for (const key of ['uptime_kuma', 'local_llm']) {
    if (ep[key] && ep[key].host && !entities[ep[key].host]) errors.push(`endpoints.${key}.host "${ep[key].host}" is not defined`);
  }

  for (const [qid, target] of Object.entries(qids.host_overrides || {})) {
    if (target !== 'hypervisor' && !entities[target]) errors.push(`qids.host_overrides.${qid}: "${target}" is not defined`);
  }

  const cats = knownCategories(qids);
  const policies = src.policies || { defaults: { mode: 'on_demand' } };
  (policies.rules || []).forEach((r, i) => {
    const m = r.match || {};
    if (m.host && !ids.some((id) => globMatch(m.host, id))) errors.push(`policies.rules[${i}]: host "${m.host}" matches no entity`);
    if (m.qid && !m.qid.includes('*') && !knownQid(qids, src.queries, m.qid)) errors.push(`policies.rules[${i}]: qid "${m.qid}" is unknown`);
    if (m.category && !cats.has(m.category)) errors.push(`policies.rules[${i}]: category "${m.category}" is unknown`);
  });
  for (const ex of policies.exceptions || []) {
    for (const t of ex.applies_to) if (!ids.some((id) => globMatch(t, id))) errors.push(`policies.exceptions: "${t}" matches no entity`);
  }

  const runbookFor = {};
  const runbooks = {};
  for (const rb of src.runbooks || []) {
    runbooks[rb.id] = rb;
    for (const c of rb.categories) {
      if (!cats.has(c)) errors.push(`runbook ${rb.id}: category "${c}" is unknown`);
      if (runbookFor[c]) errors.push(`category "${c}" has two runbooks: ${runbookFor[c]}, ${rb.id}`);
      else runbookFor[c] = rb.id;
    }
    for (const b of rb.baseline || []) {
      if (!tools[b.tool] || !tools[b.tool].functions[b.function]) errors.push(`runbook ${rb.id}: ${b.tool}.${b.function} is not defined in tools`);
    }
  }

  for (const k of Object.keys(index)) for (const v of Object.values(index[k])) if (Array.isArray(v)) v.sort();

  if (errors.length) return { errors, inventory: null };
  return {
    errors,
    inventory: {
      format: 1,
      global: src.global,
      entities,
      index,
      qids,
      policies,
      runbooks,
      runbook_for_category: runbookFor,
      tools,
      knowledge,
      prompts: src.prompts || {},
      queries: src.queries || { window: { days: 3, step: '3h' }, queries: [] },
    },
  };
}

module.exports = { compileInventory, knownQid }; // @node-only
