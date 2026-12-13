// Remember which Telegram message is each incident's card (for edits and replies).
const rows = ($input.first().json.results || []).filter((r) => r.ok && r.kind === 'card' && r.incident_id).map((r) => ({ id: r.incident_id, mid: r.message_id }));
return rows.length ? [{ json: { rows } }] : [];
