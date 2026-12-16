// Card data (agent_incident_card) + notices -> Telegram messages: send or edit each card, escalation and recovery replies.
// @lib card
const inv = $('Config').first().json.inventory;
const pn = $('Plan notices').first().json;
const cards = $input.first().json.cards || {};
const messages = planCards(inv, pn.notices, cards, new Date().toISOString());
return messages.length ? [{ json: { messages } }] : [];
