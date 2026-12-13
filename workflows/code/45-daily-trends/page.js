// The report page's data (served by HLA 48), saved on the run by "Save page".
// @lib trends, page
const inv = $('Config').first().json.inventory;
const p = $('Analysis').first().json.p;
const agg = $('Aggregate').first().json;
const incidents = $('Open incidents').all().map((i) => i.json).filter((j) => j && j.code);
const categories = categoryStatus(agg.payload, p.analysis).map((c) => ({ name: c.name, status: c.status, insight: c.insight }));
const page = dailyPage(inv, p.analysis, agg.payload, { model: p.model, duration_s: p.duration_s, incidents, categories,
  grafana: (inv.global.telegram || {}).dashboard_url || null });
return [{ json: { page, run_id: $('Save run').first().json.run_id } }];
