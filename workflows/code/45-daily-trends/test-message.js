// The test model's answer, or why there is none -> one Telegram message. This branch saves nothing.
// @lib testmodel
const inv = $('Config').first().json.inventory;
const s = $('Start').first().json;
const agg = $('Aggregate').first().json;
return [{ json: { messages: [testMessage(inv, $input.first().json, { name: s.model, focus: s.focus, chat_id: s.chat_id || inv.global.telegram.chat_id,
  duration_s: (Date.now() - agg.started_ms) / 1000, payload: agg.payload })] } }];
