const i = $('When called').first().json;
if ($input.all().some((x) => x.json.code)) return [];
return [{ json: { messages: [{ method: 'sendMessage', payload: { chat_id: i.chat_id, text: `No incidents in the last ${i.days || 30} days.` } }] } }];
