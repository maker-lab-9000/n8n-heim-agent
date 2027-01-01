// One item per action, with its route: 0 db command, 1 investigate, 2 feedback, 3 export, 4 trends.
// Button presses on routes 1/3/4 also get an ack (route 0) so Telegram stops the spinner.
// The Investigate and Dig deeper buttons ask for the model first when there is more than one (the answer comes back as the same
// button with a model). A typed /investigate does not ask: it takes @model, else the default.
// @lib models
const inv = $('Config').first().json.inventory;
const CHOOSE = { investigate: 'choose_model', investigate_deeper: 'choose_deeper' };
const ROUTE = { investigate: 1, investigate_deeper: 1, resolve: 2, feedback: 2, reply: 2, export: 3, trends: 4 };
const out = [];
for (const a of $('Route').first().json.actions) {
  const act = a.action || { type: 'ignore' };
  if (act.type === 'ignore') continue;
  if (CHOOSE[act.type] && act.callback_id && !act.model && investigatorRoute(inv).choices.length > 1) act.type = CHOOSE[act.type];
  // a test model answers only for itself: an unknown name starts nothing
  if (act.type === 'trends' && act.model && testModelError(inv, act.model)) act.type = 'trends_unknown';
  const base = { chat_id: a.chat_id, user_id: a.user_id != null ? String(a.user_id) : null, message_id: a.message_id };
  const route = ROUTE[act.type] ?? 0;
  out.push({ json: Object.assign({}, act, base, { route }) });
  if (act.type === 'trends' && act.model) out.push({ json: Object.assign({ type: 'trends_test', model: act.model }, base, { route: 0 }) });
  if (route !== 0 && route !== 2 && act.callback_id) out.push({ json: Object.assign({ type: 'ack', callback_id: act.callback_id }, CHOOSE[act.type] && act.model ? { picked: { ref: act.ref, model: act.model, deeper: act.type === 'investigate_deeper' } } : {}, base, { route: 0 }) });
}
return out;
