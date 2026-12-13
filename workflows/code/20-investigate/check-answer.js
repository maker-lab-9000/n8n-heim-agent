// 0 = the agent wrote a report, 1 = it stopped without one (step limit, API error): the Writer drafts it.
const j = $input.first().json || {};
return [{ json: Object.assign({}, j, { __route: j.output && String(j.output).trim() ? 0 : 1 }) }];
