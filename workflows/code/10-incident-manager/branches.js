// Fan out: item 0 = messages to send (if any); investigations are a separate node.
const j = $input.first().json;
return j.messages.length ? [{ json: { messages: j.messages } }] : [];
