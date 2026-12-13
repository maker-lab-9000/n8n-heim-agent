// Dependency-graph helpers over the compiled inventory.
'use strict';

function ent(inv, id) { return inv.entities[id] || null; }

function ancestors(inv, id) {
  const out = [];
  const seen = new Set([id]);
  let cur = ent(inv, id);
  while (cur && cur.parent && !seen.has(cur.parent)) {
    out.push(cur.parent);
    seen.add(cur.parent);
    cur = ent(inv, cur.parent);
  }
  return out;
}

/** Nearest VM/LXC in the placement chain (self included), or null. */
function guestOf(inv, id) {
  for (const x of [id].concat(ancestors(inv, id))) {
    const e = ent(inv, x);
    if (e && (e.kind === 'vm' || e.kind === 'lxc')) return x;
  }
  return null;
}

function dependencies(inv, id, depth) {
  const out = [];
  let frontier = [id];
  const seen = new Set([id]);
  for (let d = 0; d < (depth || 1); d++) {
    const next = [];
    for (const f of frontier) for (const dep of (ent(inv, f) || {}).depends_on || []) {
      if (!seen.has(dep)) { seen.add(dep); out.push(dep); next.push(dep); }
    }
    frontier = next;
  }
  return out;
}

/** Storage the entity sits on: its own plus its placement chain's, excluding the node (which holds everything). */
function effectiveStorage(inv, id) {
  const set = new Set();
  for (const x of [id].concat(ancestors(inv, id))) {
    const e = ent(inv, x);
    if (!e || e.kind === 'node') continue;
    for (const s of e.storage || []) set.add(s);
  }
  return Array.from(set);
}

/** Everything that may suffer if `id` fails: children, dependents and storage users, transitively. */
function impacted(inv, id) {
  const out = new Set();
  const queue = [id];
  while (queue.length) {
    const x = queue.shift();
    const next = [].concat(inv.index.children[x] || [], inv.index.dependents[x] || [], inv.index.storage_users[x] || []);
    for (const n of next) if (n !== id && !out.has(n)) { out.add(n); queue.push(n); }
  }
  return Array.from(out);
}

/** Are two entities plausibly part of the same incident? */
function related(inv, a, b) {
  const ea = ent(inv, a);
  const eb = ent(inv, b);
  if (!ea || !eb) return { related: false, reason: 'unknown entity' };
  if (a === b) return { related: true, reason: `same entity ${a}` };
  if (ea.kind === 'node' || eb.kind === 'node') return { related: true, reason: 'the hypervisor is involved' };
  if (ancestors(inv, a).includes(b) || ancestors(inv, b).includes(a)) return { related: true, reason: `${a} runs on ${b}` };
  const ga = guestOf(inv, a);
  if (ga && ga === guestOf(inv, b)) return { related: true, reason: `both on ${ga}` };
  if (dependencies(inv, a, 3).includes(b) || dependencies(inv, b, 3).includes(a)) return { related: true, reason: `dependency between ${a} and ${b}` };
  const sb = new Set(effectiveStorage(inv, b));
  const shared = effectiveStorage(inv, a).filter((s) => sb.has(s));
  if (shared.length) return { related: true, reason: `shared storage ${shared.join(', ')}` };
  return { related: false, reason: 'no shared host, storage or dependency' };
}

module.exports = { ancestors, guestOf, dependencies, effectiveStorage, impacted, related }; // @node-only
