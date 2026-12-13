// @lib trends, page
const inv = $('Config').first().json.inventory;
const p = $('Analysis').first().json.p;
const agg = $('Aggregate').first().json;
const chat = ($('Start').first().json || {}).chat_id || null;
const incidents = $('Open incidents').all().map((i) => i.json).filter((j) => j && j.code);
const key = ($('Save page').first().json || {}).page_key;
return [{ json: { messages: renderTrends(inv, p.analysis, agg.payload, { model: p.model, duration_s: p.duration_s, chat_id: chat, incidents, generatedAt: agg.payload.generatedAt, page_url: pageUrl(inv, key) }) } }];
