// Pair query_range responses with the catalog (by index) and aggregate.
// @lib aggregate, toolresult
const inv = $('Config').first().json.inventory;
const reqs = $('Queries').all().map((i) => i.json);
const items = $input.all().map((it, i) => {
  const r = httpToResponse(it.json);
  return { query: reqs[i].query, data: r && r.error ? null : r, error: r && r.error ? r.error : null };
});
const out = aggregate(inv, items, new Date().toISOString());
return [{ json: { payload: out.payload, started_ms: reqs[0].started_ms } }];
