// Telegram report, with the link to the report page (its key comes back from Save).
// @lib report, page
const inv = $('Config').first().json.inventory;
const f = $('Finish').first().json;
const r = $('Start').first().json.r;
const saved = ($input.first().json || {}).r || {};
const meta = Object.assign({}, f.meta, { page_url: f.p.page ? pageUrl(inv, saved.page_key) : null });
return [{ json: { messages: renderReport(inv, r.incident, f.parsed, meta) } }];
