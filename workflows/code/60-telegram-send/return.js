// {results: [{ok, message_id, incident, incident_id, kind, error}]} - one per input message.
// A chunked message is ok only if every chunk went through; message_id is the last chunk's (the one with the keyboard).
const sent = $('Split').all().map((i) => i.json);
const results = [];
let firstError = null;
$input.all().forEach((it, i) => {
  const req = sent[i];
  const j = it.json;
  // the reply is in `data` (full response, text); Telegram errors (HTTP 400) also carry a JSON description
  const raw = j.body !== undefined ? j.body : j.data;
  let body = raw;
  try { body = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { /* keep text */ }
  const ok = !j.error && body && body.ok === true;
  const error = ok ? null : String((j.error && (j.error.message || j.error)) || (body && body.description) || `HTTP ${j.statusCode}`);
  if (!ok && !firstError) firstError = req.last ? error : `chunk failed: ${error}`;
  if (!req.last) return;
  results.push({ ok: ok && !firstError, message_id: ok && body.result ? body.result.message_id : null, incident: req.incident, incident_id: req.incident_id, kind: req.kind,
    error: firstError });
  firstError = null;
});
return [{ json: { results, failed: results.filter((r) => !r.ok).length } }];
