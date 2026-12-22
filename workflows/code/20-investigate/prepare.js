// Request -> agent_start_investigation() parameters. target may be an incident code,
// an inventory id (ad-hoc incident), empty (incident_id given), or a description: empty target with
// symptoms (/investigate <text>) or a word that is neither (ad-hoc incident on what the text names).
// @lib incidents, prompt, models
const inv = $('Config').first().json.inventory;
const i = $('When called').first().json;
const target = String(i.target || '').trim();
const p = { trigger: i.trigger || 'telegram', requested_by: i.requested_by || null, symptoms: i.symptoms || null,
  incident_id: Number(i.incident_id) || null, investigation_id: Number(i.investigation_id) || null,
  max_concurrent: (inv.global.budgets || {}).max_concurrent_investigations || 1,
  stale_minutes: ((inv.global.budgets || {}).max_minutes || 10) + 5,
  history_limit: (inv.global.context || {}).history_incidents || 3 };
// the model asked for (Telegram @name): a choice, or empty for the default
const model = String(i.model || '').trim().replace(/^@/, '').toLowerCase();
let error = choiceError(inv, model);
let prompt = null;
let range = i.range || '';
if (!error && !p.incident_id && !p.investigation_id) {
  if (/^inc-\d+$/i.test(target)) p.incident_code = target.toUpperCase();
  else if (inv.entities[target]) {
    const s = subjectsOf(inv, { host: target, name: '' });
    Object.assign(p, { hosts: s.hosts, services: s.services, title: `Manual investigation: ${target}`, category: 'other' });
  } else if (target || p.symptoms) {
    const text = (target ? [target, p.symptoms].filter(Boolean).join(' ') : p.symptoms).slice(0, 1000);
    const m = matchPrompt(inv, text);
    const head = (target || p.symptoms).replace(/\s+/g, ' ').trim();
    Object.assign(p, { hosts: m.hosts, services: m.services, category: 'other', symptoms: p.symptoms || text,
      title: `Reported: ${head.length > 60 ? `${head.slice(0, 60)}…` : head}` });
    range = range || m.range;
    prompt = { entities: m.entities, hosts: m.hosts, range };
  } else error = 'Nothing to investigate: give an incident code, an inventory id or a description.';
}
return [{ json: { p, error, prompt, model: error ? '' : model, chat_id: i.chat_id || inv.global.telegram.chat_id, range } }];
