const a = $('Decide').first().json.alerts;
return a.length ? [{ json: { alerts: a, source: 'kuma' } }] : [];
