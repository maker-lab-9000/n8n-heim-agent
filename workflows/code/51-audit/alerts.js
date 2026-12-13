const a = $('Evaluate').first().json.alerts;
return a.length ? [{ json: { alerts: a } }] : [];
