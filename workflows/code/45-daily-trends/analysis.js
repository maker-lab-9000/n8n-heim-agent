// The first analyst stage (chain order) whose answer parses -> analysis; else the deterministic fallback.
// Stages that did not run (an earlier one answered) are skipped.
// @lib trends
const inv = $('Config').first().json.inventory;
const agg = $('Aggregate').first().json;
const errors = [];
let analysis = null; let model = null;
const ran = (name) => { try { return $(name).first().json || {}; } catch (e) { return null; } };
const problem = (out) => (out.text && String(out.text).trim() ? parseAnalysis(out.text).error
  : out.error ? String(out.error.message || out.error) : 'empty answer');
for (const st of analystStages(inv)) {
  const first = ran(st.node);
  if (!first) continue;
  const retry = st.retry ? ran(st.retry) : null;
  const out = retry || first;
  if (out.text && String(out.text).trim()) {
    const parsed = parseAnalysis(out.text);
    if (parsed.ok) { analysis = parsed.analysis; model = st.model; break; }
  }
  errors.push(`${st.key}: ${problem(first)}${retry ? `, retry: ${problem(retry)}` : ''}`);
}
if (!analysis) { analysis = fallbackAnalysis(agg.payload, `models failed: ${errors.join('; ') || 'no answer'}`); model = 'none (thresholds only)'; }
const duration_s = (Date.now() - agg.started_ms) / 1000;
const p = { overall: analysis.overallHealth, headline: analysis.headline, summary: analysis.executiveSummary, model, duration_s,
  counts: agg.payload.counts, analysis, error: errors.length ? errors.join('; ') : null, findings: analysis.findings };
return [{ json: { p } }];
