// System prompt (inventory/prompts/investigator.md) with context, baseline evidence and history.
// @lib context
const inv = $('Config').first().json.inventory;
const r = $('Start').first().json.r;
const incident = r.incident;
const ctx = buildContext(inv, incident);
const baseline = $input.all().map((it) => String(it.json.result || '').slice(0, 3000)).join('\n\n');
const history = (r.history || []).map((h) => `- ${h.code} ${h.title} (${String(h.opened_at).slice(0, 10)}, ${h.status})` +
  (h.false_positive ? ' FALSE POSITIVE' : '') + (h.actual_root_cause ? `; root cause (confirmed): ${h.actual_root_cause}` : h.agent_root_cause ? `; agent said: ${h.agent_root_cause}` : '') +
  (h.resolution ? `; fixed by: ${h.resolution}` : '')).join('\n');
const system = renderPrompt(inv.prompts.investigator, inv, incident, ctx, { baseline, history: history || undefined, now: new Date().toISOString() });
let user = `Investigate ${incident.code} now. The baseline evidence above is already collected; use the tools for what is still unknown, then write the report.`;
let previous = '';
if (r.previous && r.previous.report_md) {
  previous = `The user asked to dig deeper. A previous investigation of this incident${r.previous.model ? ` (model ${r.previous.model})` : ''} concluded (confidence ${r.previous.confidence || 'unknown'}):\n` +
    `<previous_report>\n${r.previous.report_md}\n</previous_report>\n` +
    'Do not repeat it. Test its root cause with evidence it did not collect (longer ranges, related entities, logs), ' +
    'say explicitly whether you confirm or refute it, and cite only evidence from this investigation: the [E#] ids in the previous report are not valid here.';
  user += `\n\n${previous}`;
}
return [{ json: { system, user, previous, context_tokens: ctx.tokens, baseline_ids: $input.all().map((it) => it.json.evidence_id).filter(Boolean) } }];
