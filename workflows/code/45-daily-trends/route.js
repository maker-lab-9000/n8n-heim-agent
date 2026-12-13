// 0 = this model's answer parses as the report JSON, 1 = try the next model.
// An empty answer (e.g. a reasoning model that spent its whole output budget thinking) or
// broken JSON counts as no answer, like an error.
// @lib trends
const j = $input.first().json || {};
const ok = !!(j.text && String(j.text).trim()) && parseAnalysis(j.text).ok;
return [{ json: Object.assign({}, j, { __route: ok ? 0 : 1 }) }];
