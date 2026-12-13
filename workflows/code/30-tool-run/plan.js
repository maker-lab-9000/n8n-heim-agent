// Plan one diagnostic call: inventory lookup, templates, guards, budgets (lib/tools.js).
// Emits one item per HTTP request, routed by credential; or one "error" item; or "refused" (budget, repeat).
// @lib tools
const inv = $('Config').first().json.inventory;
const input = $('When called').first().json;
let args = input.args;
if (typeof args === 'string') { try { args = args.trim() ? JSON.parse(args) : {}; } catch (e) { args = {}; } }
const opt = (v) => (v === undefined || v === null || v === '' ? undefined : v);
const plan = planToolCall(inv, {
  tool: input.tool, function: input.function, target: opt(input.target), range: opt(input.range),
  query: opt(input.query), at: opt(input.at), args: args || {},
}, new Date().toISOString());
const started_ms = Date.now();
let budget = null;
try { budget = $('Budget').first().json; } catch (e) { budget = null; }
const refused = budgetCheck(inv, input, budget && budget.used !== undefined ? budget : null);
if (refused) return [{ json: { route: 'refused', refused, started_ms, meta: { tool: input.tool, function: input.function, target: input.target || null } } }];
if (!plan.ok) {
  return [{ json: { route: 'error', error: plan.error, started_ms, meta: { tool: input.tool, function: input.function, target: input.target || null } } }];
}
return plan.requests.map((r) => ({ json: Object.assign({ route: r.credential || 'none', meta: plan.meta, started_ms }, r) }));
