// Telegram feedback about starting: queued / duplicate / unknown / started (non-automatic only),
// and once a day a warning when the investigation past budgets.investigations_warn_per_day starts.
// @lib report, models
const inv = $('Config').first().json.inventory;
const prep = $('Prepare').first().json;
const r = $('Start').first().json.r || {};
const today = Number($input.first().json.today) || 0;
const inc = r.incident || {};
const code = inc.code ? `<b>${escapeHtml(inc.code)}</b>` : '';
let text = null;
if (prep.error) text = `❓ ${escapeHtml(prep.error)}`;
else if (r.status === 'unknown_incident') text = `❓ No incident ${escapeHtml(prep.p.incident_code || '')}.`;
else if (r.status === 'duplicate') text = `⏳ ${code} is already being investigated.`;
else if (r.status === 'queued' && !r.still_queued) text = `⏳ ${code} queued: another investigation is running.`;
else if (r.status === 'running' && prep.p.trigger !== 'automatic') {
  text = `🔎 Investigating ${code} ${escapeHtml(inc.title || '')}…`;
  // the model it runs on; a resumed queued run keeps the one stored with it (not known here)
  if (!prep.p.investigation_id) text += ` · ${escapeHtml(modelLabel(inv, chosenModel(inv, prep.model)))}`;
  // a description: what it matched in the inventory and the look-back range
  const m = prep.prompt;
  if (m) text += m.entities.length ? `\n(${escapeHtml([...m.entities, ...m.hosts.filter((h) => !m.entities.includes(h)), m.range].filter(Boolean).join(' · '))})`
    : `\n(no inventory match: starting at ${escapeHtml(m.hosts[0])}${m.range ? ` · ${escapeHtml(m.range)}` : ''})`;
}
const limit = (inv.global.budgets || {}).investigations_warn_per_day || 10;
// a new investigation (not a queued one resuming) and exactly the first past the limit: one warning a day, no state
const created = !prep.p.investigation_id && (r.status === 'running' || r.status === 'queued');
const warn = created && today === limit + 1 ? `⚠️ ${today} investigations today (warning at ${limit}). /status shows what is open.` : null;
const messages = [text, warn].filter(Boolean).map((t) => ({ method: 'sendMessage', payload: { chat_id: prep.chat_id, text: t, parse_mode: 'HTML' } }));
if (!messages.length) return [];
return [{ json: { messages } }];
