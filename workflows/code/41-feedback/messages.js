// The dialog's messages, plus an edit of the incident card once the dialog saved its feedback.
// @lib card
const inv = $('Config').first().json.inventory;
const m = $('Step').first().json.messages.slice();
const edit = cardEdit(inv, ($input.first().json || {}).card, new Date().toISOString(), false);
if (edit) m.push(edit);
return m.length ? [{ json: { messages: m } }] : [];
