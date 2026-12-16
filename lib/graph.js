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

const cat = (x) => x || 'other';
const DISKISH = ['disk', 'diskHealth'];

/**
 * Evidence that an alert belongs with an incident member (design section 6). Join at score >= 3.
 * alert {host, category, source, starts_at}; member {host, category, source, starts_at, firing_hosts[]}.
 * The strongest structural signal counts, plus 1 for matching timestamps (never for daily findings).
 */
function relation(inv, alert, member) {
  const a = alert.host; const b = member.host;
  const ea = ent(inv, a); const eb = ent(inv, b);
  if (!ea || !eb) return { score: 0, signals: [] };
  const sameCat = cat(alert.category) === cat(member.category);
  const firing = new Set([a].concat(member.firing_hosts || []));
  let best = { score: 0, signal: null };
  const offer = (score, signal) => { if (score > best.score) best = { score, signal }; };
  if ((dependencies(inv, b, 3).includes(a) && firing.has(a)) || (dependencies(inv, a, 3).includes(b) && firing.has(b))) offer(4, 'confirmed dependency');
  if (a === b) offer(sameCat ? 3 : 2, sameCat ? 'same entity and category' : 'same entity');
  if (sameCat && (ancestors(inv, a).includes(b) || ancestors(inv, b).includes(a))) offer(2, `${a} runs on ${b}`);
  if (sameCat && DISKISH.includes(cat(alert.category))) {
    const sb = new Set(effectiveStorage(inv, b));
    const shared = effectiveStorage(inv, a).filter((x) => sb.has(x));
    if (shared.length) offer(1, `shared storage ${shared.join(', ')}`);
  }
  const signals = best.signal ? [best.signal] : [];
  let score = best.score;
  const ta = Date.parse(alert.starts_at); const tb = Date.parse(member.starts_at);
  if (score > 0 && alert.source !== 'daily' && member.source !== 'daily' && Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) <= 120000) {
    score += 1; signals.push('matching timestamps');
  }
  return { score, signals };
}

module.exports = { ancestors, guestOf, dependencies, effectiveStorage, impacted, related, relation }; // @node-only
