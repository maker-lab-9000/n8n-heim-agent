// A stage with retry_empty: 0 = the answer parses, 2 = empty answer without an error (try this model once
// more), 1 = broken JSON or an error (next model).
// @lib trends
const j = $input.first().json || {};
const text = j.text && String(j.text).trim();
const route = text ? (parseAnalysis(j.text).ok ? 0 : 1) : (j.error ? 1 : 2);
return [{ json: Object.assign({}, j, { __route: route }) }];
