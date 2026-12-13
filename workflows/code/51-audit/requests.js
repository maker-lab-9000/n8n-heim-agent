// @lib audit
const inv = $('Config').first().json.inventory;
return auditRequests(inv, new Date().toISOString()).map((r) => ({ json: r }));
