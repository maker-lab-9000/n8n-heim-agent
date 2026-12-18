// After the DB write: resolve new-incident refs to ids, list the incidents whose card changes, and the
// incidents to investigate automatically. The cards themselves are built after the value lookup (cards.js).
const d = $('Decide').first().json;
const refs = ($input.first().json.result || {}).refs || {};
const idOf = (k) => (typeof k === 'string' ? (refs[k] ? Number(refs[k].id) : null) : Number(k));
const opened = {};
for (const i of $('Load state').first().json.state.incidents || []) opened[i.id] = i.opened_at;
for (const x of d.ops.incidents_new) { const id = idOf(x.ref); if (id) opened[id] = x.opened_at; }
// an incident another run opened meanwhile already has its card: update it instead
const notices = d.notices.map((n) => {
  const merged = typeof n.incident === 'string' && refs[n.incident] && refs[n.incident].merged;
  return { type: n.type === 'new' && merged ? 'update' : n.type, incident_id: idOf(n.incident), fingerprint: n.fingerprint || null };
}).filter((n) => n.incident_id);
const card_ids = [...new Set(notices.map((n) => n.incident_id))];
const investigate = d.investigate.map((k) => ({ incident_id: idOf(k), merged: typeof k === 'string' && refs[k] && refs[k].merged }))
  .filter((i) => i.incident_id && !i.merged).map((i) => ({ incident_id: i.incident_id }));
return [{ json: { notices, card_ids, opened, investigate,
  summary: { alerts: d.alerts_in.length, opened: d.ops.incidents_new.length, updated: d.ops.incidents_update.length, cards: card_ids.length, investigate: investigate.length } } }];
