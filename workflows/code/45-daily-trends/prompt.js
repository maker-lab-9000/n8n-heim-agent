// Analyst prompt: analyst.md with the inventory facts; the metrics payload is the user message,
// with the precomputed change candidates (day-average moves) next to it.
// @lib context, redact, trends
const inv = $('Config').first().json.inventory;
const payload = $input.first().json.payload;
const system = renderPrompt(inv.prompts.analyst, inv, {}, null, { facts: analystFacts(inv, 12000) });
// day7d is for the report page only: the analyst judges 3 days
const slim = Object.assign({}, payload, { categories: {}, topAlerts: (payload.topAlerts || []).map(({ day7d, ...r }) => r) });
for (const [c, rows] of Object.entries(payload.categories || {})) slim.categories[c] = rows.map(({ day7d, ...r }) => r);
const data = redactObject(Object.assign(slim, { changeCandidates: notableChanges(payload) }), inv.global.redaction || {});
return [{ json: { system, user: JSON.stringify(data) } }];
