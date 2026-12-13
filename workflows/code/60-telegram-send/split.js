// One item per Bot API call. Long sendMessage texts are chunked (3900 chars);
// the keyboard stays on the last chunk.
// @lib report
const msgs = $('When called').first().json.messages || [];
const out = [];
msgs.forEach((m, idx) => {
  const p = m.payload || {};
  if (m.method === 'sendMessage' && typeof p.text === 'string' && p.text.length > 3900) {
    const parts = chunkText(p.text, 3900);
    parts.forEach((t, i) => {
      const payload = Object.assign({}, p, { text: t });
      if (i < parts.length - 1) delete payload.reply_markup;
      out.push({ json: { method: m.method, payload, idx, last: i === parts.length - 1, incident: m.incident ?? null, incident_id: m.incident_id ?? null, kind: m.kind || null } });
    });
  } else out.push({ json: { method: m.method, payload: p, idx, last: true, incident: m.incident ?? null, incident_id: m.incident_id ?? null, kind: m.kind || null } });
});
return out;
