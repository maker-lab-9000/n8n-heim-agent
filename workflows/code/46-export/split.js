// Rows for the sheet, or a "nothing to export" message.
const rows = $input.all().map((i) => i.json).filter((r) => r.code);
return rows.map((r) => ({ json: r }));
