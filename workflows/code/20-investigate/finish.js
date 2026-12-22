// Agent report, or the Writer's (agent stopped without one), or a deterministic evidence report.
// Validated against the evidence ids that exist.
// @lib report, page, models
const inv = $('Config').first().json.inventory;
const r = $('Start').first().json.r;
const pr = $('Prompt').first().json;
const agent = $('Investigator').first().json || {};
let writer;
let rows;
try { writer = $('Writer').first().json || {}; } catch (e) { writer = null; } // ran only when the agent wrote nothing
try { rows = $('Load evidence').all().map((i) => i.json).filter((s) => s && s.seq); } catch (e) { rows = []; }
const steps = agent.intermediateSteps || [];
const baseline = $('Baseline').all().map((it) => it.json);
const known = evidenceIds(baseline.map((b) => b.result).concat(steps.map((s) => s.observation), rows.map((s) => `[E${s.seq}]`)));
// the models that ran: the chosen one, then the agent fallback if it took over; the Writer's when it wrote
const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
let requested;
try { requested = $('Model').first().json.model_requested; } catch (e) { requested = null; }
const chainName = chainLabel(inv, ranModels(inv, requested, 'agent', ran));
const agentError = agent.error ? String(agent.error.message || agent.error).slice(0, 200) : null;
let parsed;
let model = chainName;
let nSteps = baseline.length + steps.length;
if (agent.output && String(agent.output).trim()) parsed = parseReport(agent.output);
else if (writer && writer.text && String(writer.text).trim()) {
  parsed = parseReport(writer.text);
  model = `${chainLabel(inv, ranModels(inv, requested, 'writer', ran))} (written without tools: ${agentError || 'the agent returned nothing'})`;
  nSteps = Math.max(nSteps, rows.length);
} else {
  const why = [agentError, writer && writer.error ? String(writer.error.message || writer.error).slice(0, 200) : null].filter(Boolean).join('; ');
  const reason = why ? `the models failed (${why})` : 'the models returned nothing';
  const evidence = rows.length
    ? rows.map((s) => ({ seq: s.seq, tool: s.tool, function: s.function, target: s.target || '', summary: String(s.result || '').replace(/^\[E\d+\]\s*/, '') }))
    : baseline.map((b, i) => ({ seq: (b.evidence_id || `E${i + 1}`).slice(1), tool: '', function: '', target: '', summary: String(b.result || '').replace(/^\[E\d+\]\s*/, '') }));
  parsed = parseReport(fallbackReport(r.incident, evidence, reason));
  model = 'none (evidence only)';
  nSteps = Math.max(nSteps, rows.length);
}
const validation = validateReport(parsed, known);
const p = { investigation_id: r.investigation_id, status: parsed.ok && model !== 'none (evidence only)' ? 'done' : 'incomplete', model,
  report_md: parsed.report_md, summary: parsed.summary, root_cause: parsed.root_cause, confidence: parsed.confidence, actions: parsed.actions,
  validation, incomplete_reason: parsed.incomplete_reason, context_tokens: pr.context_tokens, tooling_feedback: parsed.tooling_feedback, usage: [],
  page: parsed.ok && model !== 'none (evidence only)' ? investigationPage(parsed, { validation }) : null };
// the Telegram message is rendered after Save, which returns the report page's key
return [{ json: { p, parsed, meta: { model, steps: nSteps, validation } } }];
