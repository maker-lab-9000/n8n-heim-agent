// The test model of the daily report (global.yaml models.test, /trends @name): the request to its OpenAI-compatible
// server and the Telegram message with its answer. Nothing of it is saved and it opens no incidents. Pure.
'use strict';
const { modelLabel, testModels } = require('./models'); // @node-only
const { escapeHtml } = require('./report'); // @node-only
const { parseAnalysis, renderTrends } = require('./trends'); // @node-only
const { httpToResponse } = require('./toolresult'); // @node-only

/** {url, token_env, body}. prompt: the Prompt node's texts; compact (the default) is the local model's. */
function testRequest(inv, name, focus, prompt) {
  const t = testModels(inv)[name];
  if (!t) throw new Error(`models.test has no "${name}"`);
  const c = t.prompt === 'full' ? '' : '_local';
  const ask = focus ? `\n\n[OPERATOR REQUEST]\n${focus}\nAnswer it in "executiveSummary" (up to 8 short lines, from the data above; say what the data cannot show). The output stays the JSON of the schema.` : '';
  return { url: `${t.base_url.replace(/\/$/, '')}/chat/completions`, token_env: t.token_env || null,
    body: { model: t.model, stream: false, temperature: 0.2, max_tokens: t.max_tokens || 8192,
      messages: [{ role: 'system', content: prompt[`system${c}`] }, { role: 'user', content: prompt[`user${c}`] + ask }] } };
}

/** The HTTP node's item -> {text} or {error, hint}. */
function testAnswer(inv, name, item) {
  const r = httpToResponse(item);
  if (!r || typeof r !== 'object' || r.error) {
    const e = r && r.error;
    return { error: String((e && e.message) || e || 'no response').slice(0, 300), hint: 'Is the computer awake, its server open to the network and the model loaded?' };
  }
  const c = (r.choices || [])[0] || {};
  const text = String((c.message && c.message.content) || '').trim();
  if (text) return { text };
  return { error: c.finish_reason === 'length' ? `it used all ${testModels(inv)[name].max_tokens || 8192} output tokens before answering` : 'the answer was empty', hint: '' };
}

/** meta: {name, focus, chat_id, duration_s, payload}. */
function testMessage(inv, item, meta) {
  const L = [`🧪 <b>Test · @${escapeHtml(meta.name)}</b> · ${escapeHtml(modelLabel(inv, meta.name))} · ${Math.round(meta.duration_s)} s`];
  if (meta.focus) L.push(`<i>${escapeHtml(meta.focus.slice(0, 300))}</i>`);
  const a = testAnswer(inv, meta.name, item);
  if (a.error) L.push('', `No answer: ${escapeHtml(a.error)}`, ...(a.hint ? [a.hint] : []));
  else {
    const parsed = parseAnalysis(a.text);
    if (parsed.ok) {
      if (meta.focus && parsed.analysis.executiveSummary) L.push('', escapeHtml([].concat(parsed.analysis.executiveSummary).join('\n').slice(0, 1200)));
      L.push('', renderTrends(inv, parsed.analysis, meta.payload, { model: meta.name })[0].payload.text);
    } else L.push('', `It answered, but not the report format (${escapeHtml(parsed.error)}):`, `<pre>${escapeHtml(a.text.slice(0, 1500))}</pre>`);
  }
  L.push('', '<i>Not saved, no incidents.</i>');
  return { method: 'sendMessage', kind: 'trends', payload: { chat_id: meta.chat_id, text: L.join('\n'), parse_mode: 'HTML', disable_web_page_preview: true } };
}

module.exports = { testRequest, testAnswer, testMessage }; // @node-only
