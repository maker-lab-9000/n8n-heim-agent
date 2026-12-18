// The workflow's answer: {results, failed}.
const j = $('Card ids').first().json;
return [{ json: { results: j.results, failed: j.failed } }];
