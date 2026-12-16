// Every card that went out (first try or resent) becomes its incident's card: later changes edit it.
// failed counts what did not reach the chat: an edit that was "not modified" or was resent as a new card is fine.
// @lib telegram
const first = $('Return').first().json.results || [];
let resent = [];
try { resent = $('Resent').first().json.results || []; } catch (e) { /* nothing was resent */ }
const results = first.concat(resent);
const covered = (r) => r.kind === 'card_edit' && (/message is not modified/i.test(String(r.error || '')) || resent.some((x) => x.ok && x.incident_id === r.incident_id));
const failed = first.filter((r) => !r.ok && !covered(r)).length + resent.filter((r) => !r.ok).length;
return [{ json: { rows: cardIdRows(results), results, failed } }];
