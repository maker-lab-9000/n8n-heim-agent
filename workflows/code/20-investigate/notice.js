// Telegram feedback about starting: queued / duplicate / unknown / started (non-automatic only).
// @lib report
const prep = $('Prepare').first().json;
const r = $input.first().json.r || {};
const inc = r.incident || {};
const code = inc.code ? `<b>${escapeHtml(inc.code)}</b>` : '';
let text = null;
if (prep.error) text = `❓ ${escapeHtml(prep.error)}`;
else if (r.status === 'unknown_incident') text = `❓ No incident ${escapeHtml(prep.p.incident_code || '')}.`;
else if (r.status === 'duplicate') text = `⏳ ${code} is already being investigated.`;
else if (r.status === 'queued' && !r.still_queued) text = `⏳ ${code} queued: another investigation is running.`;
else if (r.status === 'running' && prep.p.trigger !== 'automatic') text = `🔎 Investigating ${code} ${escapeHtml(inc.title || '')}…`;
if (!text) return [];
return [{ json: { messages: [{ method: 'sendMessage', payload: { chat_id: prep.chat_id, text, parse_mode: 'HTML' } }] } }];
