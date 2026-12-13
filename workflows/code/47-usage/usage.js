// Each execution read -> usage payload for agent_usage_save; the watermark advances past the ones read.
// @lib usage
const inv = $('Config').first().json.inventory;
const picked = $('Pick').all().map((i) => i.json);
const watermark = ($('Watermark').first().json || {}).value || {};
const readOk = {};
const payloads = [];
$input.all().forEach((it, i) => {
  const p = picked[i];
  const raw = it.json.body !== undefined ? it.json.body : it.json.data;
  let exec = null;
  try { exec = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { exec = null; }
  if (it.json.statusCode !== 200 || !exec || !exec.id) return;
  readOk[p.id] = true;
  const u = usageFromExecution(inv, exec, p.task);
  if (u.rows.length) payloads.push(u);
});
return [{ json: { payloads, watermark: nextWatermark(watermark, picked, readOk) } }];
