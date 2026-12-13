// Hand the slot to the next queued investigation, if any.
const n = ($input.first().json.r || {}).next;
return n ? [{ json: n }] : [];
