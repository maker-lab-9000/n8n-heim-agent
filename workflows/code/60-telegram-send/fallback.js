// Card edits that failed (message deleted, older than 48 h) go out as a new card. One {skip} item when none did.
// @lib telegram
const msgs = $('When called').first().json.messages || [];
const re = editFallbacks(msgs, $input.first().json.results);
return re.length ? re.map((m) => ({ json: Object.assign({ last: true, incident: null }, m) })) : [{ json: { skip: true } }];
