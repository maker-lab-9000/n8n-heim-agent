// Kuma /metrics -> hysteresis state + alert records (lib/uptime.js). null monitors = Kuma unreachable.
// @lib uptime, summarize, toolresult
const inv = $('Config').first().json.inventory;
const resp = $input.first().json;
const prev = $('Load state').first().json.value || {};
const text = httpToResponse(resp); // the body text (HTTP Request puts it in `data`), or {error}
const ok = Number(resp.statusCode) === 200 && typeof text === 'string' && text.includes('monitor_status');
const r = kumaDecide(inv, ok ? parseKumaMetrics(text) : null, prev, new Date().toISOString());
return [{ json: { state: Object.assign(r.state, { unmapped: r.unmapped, polled_at: new Date().toISOString(), reachable: ok }), alerts: r.alerts } }];
