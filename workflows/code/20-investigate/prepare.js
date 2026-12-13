// Request -> agent_start_investigation() parameters. target may be an incident code,
// an inventory id (ad-hoc incident) or empty (incident_id given).
// @lib incidents
const inv = $('Config').first().json.inventory;
const i = $('When called').first().json;
const target = String(i.target || '').trim();
const p = { trigger: i.trigger || 'telegram', requested_by: i.requested_by || null, symptoms: i.symptoms || null,
  incident_id: Number(i.incident_id) || null, investigation_id: Number(i.investigation_id) || null,
  max_concurrent: (inv.global.budgets || {}).max_concurrent_investigations || 1,
  stale_minutes: ((inv.global.budgets || {}).max_minutes || 10) + 5,
  history_limit: (inv.global.context || {}).history_incidents || 3 };
let error = null;
if (!p.incident_id && !p.investigation_id) {
  if (/^inc-\d+$/i.test(target)) p.incident_code = target.toUpperCase();
  else if (inv.entities[target]) {
    const s = subjectsOf(inv, { host: target, name: '' });
    Object.assign(p, { hosts: s.hosts, services: s.services, title: `Manual investigation: ${target}`, category: 'other' });
  } else error = target ? `Unknown target "${target}". Use an incident code (INC-0042) or an inventory id, e.g. ${Object.keys(inv.entities).slice(0, 6).join(', ')}.` : 'Nothing to investigate: give an incident code or an inventory id.';
}
return [{ json: { p, error, chat_id: i.chat_id || inv.global.telegram.chat_id, range: i.range || '' } }];
