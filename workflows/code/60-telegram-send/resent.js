// Results of the resent cards, in the shape of Return.
const sent = $('Fallback').all().map((i) => i.json);
const results = $input.all().map((it, i) => {
  const j = it.json;
  const raw = j.body !== undefined ? j.body : j.data;
  let body = raw;
  try { body = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { /* keep text */ }
  const ok = !j.error && body && body.ok === true;
  return { ok, message_id: ok && body.result ? body.result.message_id : null, incident: null, incident_id: sent[i].incident_id, kind: sent[i].kind,
    error: ok ? null : String((j.error && (j.error.message || j.error)) || (body && body.description) || `HTTP ${j.statusCode}`), resent: true };
});
return [{ json: { results } }];
