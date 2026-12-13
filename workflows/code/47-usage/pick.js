// Finished executions newer than the watermark (kv usage_watermark), oldest first, at most 10 a run.
// @lib usage
const inv = $('Config').first().json.inventory;
const base = inv.global.endpoints.n8n_api.url.replace(/\/$/, '');
const targets = $('Targets').all().map((i) => i.json);
const watermark = ($('Watermark').first().json || {}).value || {};
const parse = (j) => { const raw = j.body !== undefined ? j.body : j.data; try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; } };
const lists = $input.all().map((it, i) => {
  const body = it.json.statusCode === 200 ? parse(it.json) : null;
  return { key: targets[i].key, task: targets[i].task, data: body && Array.isArray(body.data) ? body.data : [] };
});
const picked = pickExecutions(lists, watermark, 10);
return picked.map((p) => ({ json: Object.assign({}, p, { url: `${base}/api/v1/executions/${p.id}?includeData=true` }) }));
