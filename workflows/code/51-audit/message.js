const e = $('Evaluate').first().json;
if (!e.message) return [];
const tg = $('Config').first().json.inventory.global.telegram;
return [{ json: { messages: [{ method: 'sendMessage', payload: { chat_id: tg.chat_id, text: e.message, parse_mode: 'HTML', disable_notification: true } }] } }];
