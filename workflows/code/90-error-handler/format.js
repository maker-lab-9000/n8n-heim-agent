// One Telegram line per failing workflow, at most every 30 min (the "Throttle" row decides).
// @lib report
const e = $('Error Trigger').first().json;
const thr = $input.first().json;
if (!thr.key && !thr.error) return []; // throttled
const tg = $('Config').first().json.inventory.global.telegram;
const ex = e.execution || {};
const err = ex.error || {};
const text = `⚠️ <b>${escapeHtml((e.workflow && e.workflow.name) || 'workflow')}</b> failed` +
  (ex.lastNodeExecuted ? ` at <i>${escapeHtml(ex.lastNodeExecuted)}</i>` : '') +
  `\n<code>${escapeHtml(String(err.message || err.description || 'unknown error').slice(0, 600))}</code>` +
  (ex.url ? `\n${escapeHtml(ex.url)}` : '') + '\n(repeats are muted for 30 min)';
return [{ json: { messages: [{ method: 'sendMessage', payload: { chat_id: tg.chat_id, text, parse_mode: 'HTML', disable_web_page_preview: true } }] } }];
