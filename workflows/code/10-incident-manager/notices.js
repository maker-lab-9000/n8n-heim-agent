// After the DB write: resolve new-incident refs to ids/codes, render Telegram messages,
// and list the incidents to investigate automatically.
// @lib notify
const inv = $('Config').first().json.inventory;
const d = $('Decide').first().json;
const refs = ($input.first().json.result || {}).refs || {};
const incidents = {};
for (const i of $('Load state').first().json.state.incidents || []) incidents[i.id] = Object.assign({}, i);
for (const x of d.ops.incidents_new) {
  const r = refs[x.ref];
  if (r) incidents[x.ref] = Object.assign({}, x, { id: Number(r.id), code: r.code, merged: !!r.merged });
}
for (const u of d.ops.incidents_update) if (incidents[u.id]) Object.assign(incidents[u.id], u);
const alerts = {};
for (const a of d.alerts_in) alerts[a.fingerprint] = a;
// an incident another run opened meanwhile gets no second card
const notices = d.notices.filter((x) => !(x.type === 'opened' && incidents[x.incident] && incidents[x.incident].merged));
const messages = renderNotices(inv, notices, { incidents, alerts, now: d.now })
  .map((m) => Object.assign(m, { incident_id: incidents[m.incident] ? incidents[m.incident].id : null }));
const investigate = d.investigate.map((k) => incidents[k]).filter((i) => i && !i.merged).map((i) => ({ incident_id: i.id, code: i.code }));
return [{ json: { messages, investigate,
  summary: { alerts: d.alerts_in.length, opened: d.ops.incidents_new.length, updated: d.ops.incidents_update.length, notices: messages.length, investigate: investigate.length } } }];
