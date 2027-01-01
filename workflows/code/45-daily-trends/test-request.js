// /trends @name: the request to a test model (global.yaml models.test).
// @lib testmodel
const inv = $('Config').first().json.inventory;
const s = $('Start').first().json;
return [{ json: testRequest(inv, s.model, s.focus, $('Prompt').first().json) }];
