// The first analyst stage (chain order) whose answer parses -> analysis; else the deterministic fallback.
// Stages that did not run (an earlier one answered) are skipped.
// @lib trends
const inv = $('Config').first().json.inventory;
const agg = $('Aggregate').first().json;
const errors = [];
let analysis = null; let model = null;
for (const st of analystStages(inv)) {
  let out;
  try { out = $(st.node).first().json || {}; } catch (e) { continue; }
  if (out.text && String(out.text).trim()) {
    const parsed = parseAnalysis(out.text);
    if (parsed.ok) { analysis = parsed.analysis; model = st.model; break; }
    errors.push(`${st.key}: ${parsed.error}`);
  } else {
    errors.push(`${st.key}: ${out.error ? String(out.error.message || out.error) : 'empty answer'}`);
  }
}
if (!analysis) { analysis = fallbackAnalysis(agg.payload, `models failed: ${errors.join('; ') || 'no answer'}`); model = 'none (thresholds only)'; }
const duration_s = (Date.now() - agg.started_ms) / 1000;
const p = { overall: analysis.overallHealth, headline: analysis.headline, summary: analysis.executiveSummary, model, duration_s,
  counts: agg.payload.counts, analysis, error: errors.length ? errors.join('; ') : null, findings: analysis.findings };
return [{ json: { p } }];
