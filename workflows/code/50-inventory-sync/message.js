const d = $('Diff').first().json;
if (!d.message) return [];
const tg = $('Config').first().json.inventory.global.telegram;
return [{ json: { messages: [{ method: 'sendMessage', payload: { chat_id: tg.chat_id, text: d.message, parse_mode: 'HTML' } }] } }];
