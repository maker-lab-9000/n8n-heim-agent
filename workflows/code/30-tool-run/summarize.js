// Pair HTTP responses with planned requests, summarize for the agent (lib/toolresult.js),
// and build the investigation_steps row.
// @lib toolresult
const inv = $('Config').first().json.inventory;
const input = $('When called').first().json;
const items = $input.all();
const cloud = input.cloud === true || input.cloud === 'true';
let out;
let meta;
let started = Date.now();
const refused = items[0].json.route === 'refused';
if (refused) {
  meta = items[0].json.meta;
  started = items[0].json.started_ms;
  out = { ok: false, text: items[0].json.refused, evidence_url: null };
} else if (items[0].json.route === 'error') {
  meta = items[0].json.meta;
  started = items[0].json.started_ms;
  out = { ok: false, text: JSON.stringify({ error: items[0].json.error }), evidence_url: null };
} else {
  const plan = $('Plan').all().map((i) => i.json);
  meta = plan[0].meta;
  started = plan[0].started_ms;
  const responses = {};
  items.forEach((it, i) => { responses[plan[i].key] = httpToResponse(it.json); });
  out = summarizeToolResult(inv, meta, responses, { cloud });
}
const step = {
  investigation_id: refused ? null : Number(input.investigation_id) || null, // a refusal is not evidence: not logged
  phase: input.phase || 'agent',
  tool: meta.tool, function: meta.function, target: meta.target || null,
  args: { range: input.range || null, query: input.query || null, at: input.at || null, args: input.args || null },
  ok: out.ok, result: out.text, evidence_url: out.evidence_url, duration_ms: Date.now() - started,
};
return [{ json: { ok: out.ok, text: out.text, evidence_url: out.evidence_url, step } }];
