// agent_command() results -> Telegram messages (lib/commands.js).
// @lib commands
const inv = $('Config').first().json.inventory;
const now = new Date().toISOString();
const messages = [];
for (const it of $input.all()) messages.push(...formatCommand(inv, it.json.a, it.json.r, now));
return messages.length ? [{ json: { messages } }] : [];
