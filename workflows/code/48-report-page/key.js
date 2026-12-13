// Only a well-formed key reaches the database; anything else is looked up as '' (not found).
const k = String((($input.first().json || {}).query || {}).k || '').toLowerCase();
return [{ json: { k: /^[0-9a-f]{32}$/.test(k) ? k : '' } }];
