// Investigation mode for an alert: automatic | on_demand | disabled.
'use strict';
const { globMatch } = require('./util'); // @node-only
const { ancestors } = require('./graph'); // @node-only

function resolveMode(inv, alert) {
  const chain = [alert.host].concat(inv.entities[alert.host] ? ancestors(inv, alert.host) : []);
  for (const id of chain) {
    const e = inv.entities[id];
    if (e && e.lifecycle && e.lifecycle !== 'active') return { mode: 'disabled', rule: `lifecycle:${id}=${e.lifecycle}` };
  }
  const p = inv.policies || {};
  const rules = p.rules || [];
  for (let i = 0; i < rules.length; i++) {
    const m = rules[i].match || {};
    if (m.host && !chain.some((h) => globMatch(m.host, h))) continue;
    if (m.qid && !globMatch(m.qid, alert.qid)) continue;
    if (m.category && m.category !== alert.category) continue;
    if (m.severity && m.severity !== alert.severity) continue;
    if (m.source && m.source !== alert.source) continue;
    return { mode: rules[i].mode, rule: `rules[${i}]` };
  }
  return { mode: (p.defaults && p.defaults.mode) || 'on_demand', rule: 'default' };
}

function isMuted(mutes, fingerprint, nowIso) {
  const now = Date.parse(nowIso);
  return (mutes || []).some((m) => m.fingerprint === fingerprint && (!m.until || Date.parse(m.until) > now));
}

/** Exceptions (accepted known conditions) that apply to any of the ids. */
function exceptionsFor(inv, ids) {
  const out = [];
  for (const ex of (inv.policies && inv.policies.exceptions) || []) {
    if (ex.until && Date.parse(ex.until) < Date.now()) continue;
    if (ids.some((id) => ex.applies_to.some((p) => globMatch(p, id)))) out.push(ex.text);
  }
  return out;
}

module.exports = { resolveMode, isMuted, exceptionsFor }; // @node-only
