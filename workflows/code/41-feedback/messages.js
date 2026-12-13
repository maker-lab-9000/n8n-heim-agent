const m = $('Step').first().json.messages;
return m.length ? [{ json: { messages: m } }] : [];
