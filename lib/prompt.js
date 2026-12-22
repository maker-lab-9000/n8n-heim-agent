// A problem described in words (/investigate <text>) -> the inventory entities it names and a look-back range.
// Deterministic, no model call: the investigator gets the text as symptoms and picks further targets itself.
'use strict';
const { subjectsOf } = require('./incidents'); // @node-only

const MAX_ENTITIES = 5;
const norm = (s) => String(s || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UNIT = { m: 'm', min: 'm', mins: 'm', minute: 'm', minutes: 'm', h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h', d: 'd', day: 'd', days: 'd' };

/** "2h", "30 min", "3 days", "today" (24h), "yesterday" (48h); '' when the text names no range. */
function rangeOf(text) {
  const t = String(text || '').toLowerCase();
  const m = /(?:^|[^a-z0-9])(\d{1,4})\s?(minutes|minute|mins|min|m|hours|hour|hrs|hr|h|days|day|d)(?![a-z0-9])/.exec(t);
  if (m) return `${Number(m[1])}${UNIT[m[2]]}`;
  if (/(?:^|[^a-z])yesterday(?![a-z])/.test(t)) return '48h';
  if (/(?:^|[^a-z])today(?![a-z])/.test(t)) return '24h';
  return '';
}

/** Every name an entity goes by: its id, its container (cadvisor) names and its Kuma monitors. */
function namesOf(inv) {
  const out = Object.keys(inv.entities).map((id) => ({ name: norm(id), id }));
  const idx = inv.index || {};
  for (const [n, id] of Object.entries(idx.by_cadvisor || {})) out.push({ name: norm(n), id });
  for (const [n, id] of Object.entries(idx.by_kuma || {})) out.push({ name: norm(n), id });
  return out.filter((x) => x.name);
}

/** {entities, hosts, services, range}: whole-word matches in order of appearance, the longer name first where two overlap. */
function matchPrompt(inv, text) {
  const t = norm(text);
  const hits = [];
  for (const { name, id } of namesOf(inv)) {
    const re = new RegExp(`(?:^|[^a-z0-9])(${esc(name)})(?![a-z0-9])`, 'g');
    let m;
    while ((m = re.exec(t))) {
      const start = m.index + m[0].length - m[1].length;
      hits.push({ id, start, end: start + m[1].length });
    }
  }
  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const taken = [];
  const entities = [];
  for (const h of hits) {
    if (taken.some((x) => h.start < x.end && x.start < h.end)) continue;
    taken.push(h);
    if (!entities.includes(h.id)) entities.push(h.id);
  }
  const picked = entities.slice(0, MAX_ENTITIES);
  const hosts = [];
  const services = [];
  for (const id of picked) {
    const s = subjectsOf(inv, { host: id, name: '' });
    for (const h of s.hosts) if (!hosts.includes(h)) hosts.push(h);
    for (const v of s.services) if (!services.includes(v)) services.push(v);
  }
  if (!hosts.length) hosts.push(inv.global.environment.hypervisor);
  return { entities: picked, hosts, services, range: rangeOf(text) };
}

module.exports = { matchPrompt }; // @node-only
