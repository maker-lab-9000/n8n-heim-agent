// The incident's card follows the investigation: Investigating at start, Diagnosed with its summary when saved.
// @lib card
const inv = $('Config').first().json.inventory;
const m = cardEdit(inv, $input.first().json.card, new Date().toISOString(), true);
return m ? [{ json: { messages: [m] } }] : [];
