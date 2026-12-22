// Level-2 context + runbook baseline calls (no LLM). Stops unless the investigation is running.
// @lib context
const inv = $('Config').first().json.inventory;
const r = $('Start').first().json.r || {};
if ($('Prepare').first().json.error || r.status !== 'running') return [];
const incident = r.incident;
const ctx = buildContext(inv, incident);
let calls = baselineCalls(inv, incident, ctx);
if (!calls.length) calls = [{ tool: 'prometheus', function: 'host_health', target: inv.global.environment.hypervisor, range: '1h' }];
const range = $('Prepare').first().json.range;
return calls.map((c) => ({ json: Object.assign({}, c, { range: c.range || range || '', investigation_id: r.investigation_id }) }));
