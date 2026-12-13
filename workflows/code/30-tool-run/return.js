// The tool's return contract: {ok, evidence_id, evidence_url, result}. result is what the agent reads.
const s = $('Summarize').first().json;
const seq = $input.first().json.seq;
const evidence_id = seq ? `E${seq}` : null;
return [{ json: { ok: s.ok, evidence_id, evidence_url: s.evidence_url, result: (evidence_id ? `[${evidence_id}] ` : '') + s.text } }];
