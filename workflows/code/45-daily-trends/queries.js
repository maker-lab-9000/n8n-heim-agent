// @lib trends
const inv = $('Config').first().json.inventory;
const started_ms = Date.now();
return dailyRequests(inv, new Date().toISOString()).map((r) => ({ json: Object.assign(r, { started_ms }) }));
