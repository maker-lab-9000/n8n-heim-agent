// @lib page
const r = ($input.first().json || {}).r || null;
return [{ json: { html: renderPage(r), status: r ? 200 : 404 } }];
