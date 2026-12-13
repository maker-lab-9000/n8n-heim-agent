// @lib feedback
const inv = $('Config').first().json.inventory;
const action = $('When called').first().json.action;
const l = $input.first().json.r || {};
const s = feedbackStep(inv, action, l.dialog || null, l.incident || null, new Date().toISOString());
return [{ json: { p: { chat_id: action.chat_id, user_id: action.user_id || null, dialog: s.dialog, save: s.save }, messages: s.messages } }];
