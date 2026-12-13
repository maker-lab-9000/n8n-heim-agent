// getUpdates -> routed actions (lib/telegram.js). Silent on network blips; a rejected token fails loudly.
// @lib telegram
const inv = $('Config').first().json.inventory;
const resp = $input.first().json;
// HTTP Request (full response, text format) puts the reply text in `data`.
const raw = resp.body !== undefined ? resp.body : resp.data;
let body = null;
try { body = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { body = null; }
if (body && body.ok === false && [401, 404].includes(body.error_code)) throw new Error(`Telegram rejected the bot token (${body.description}). Check the n8n env var ${inv.global.telegram.token_env}.`);
if (!body || !body.ok || !(body.result || []).length) return [];
const updates = body.result;
const actions = updates.map((u) => routeUpdate(inv.global.telegram, u));
return [{ json: { next_offset: Math.max(...updates.map((u) => u.update_id)) + 1, actions } }];
