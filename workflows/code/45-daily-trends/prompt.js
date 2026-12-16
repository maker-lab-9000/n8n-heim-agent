// Analyst prompt: analyst.md with the inventory facts; the metrics payload is the user message,
// with the precomputed change candidates (day-average moves) next to it.
// user_local / system_local: the same for the local model, compact (flagged rows only, shorter facts):
// the full payload is ~30k tokens, which it reads for 20+ minutes.
// @lib context, redact, trends
const inv = $('Config').first().json.inventory;
const payload = $input.first().json.payload;
const red = inv.global.redaction || {};
const system = renderPrompt(inv.prompts.analyst, inv, {}, null, { facts: analystFacts(inv, 12000) });
const system_local = renderPrompt(inv.prompts.analyst, inv, {}, null, { facts: analystFacts(inv, 3000) });
// day7d is for the report page only: the analyst judges 3 days
const slim = Object.assign({}, payload, { categories: {}, topAlerts: (payload.topAlerts || []).map(({ day7d, ...r }) => r) });
for (const [c, rows] of Object.entries(payload.categories || {})) slim.categories[c] = rows.map(({ day7d, ...r }) => r);
const changeCandidates = notableChanges(payload);
const data = redactObject(Object.assign(slim, { changeCandidates }), red);
const local = redactObject(Object.assign(compactPayload(payload), { changeCandidates }), red);
return [{ json: { system, user: JSON.stringify(data), system_local, user_local: JSON.stringify(local) } }];
