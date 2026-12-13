// Resolve dialog: diagnosis correct? -> false positive? -> what happened (forced reply). Pure.
'use strict';
const { escapeHtml } = require('./report'); // @node-only
const { feedbackKeyboard } = require('./telegram'); // @node-only

function feedbackStep(inv, action, dialog, incident, nowIso) {
  const chat = action.chat_id || inv.global.telegram.chat_id;
  const messages = [];
  const say = (text, extra) => messages.push({ method: 'sendMessage', payload: Object.assign({ chat_id: chat, text, parse_mode: 'HTML' }, extra || {}) });
  if (action.callback_id) messages.push({ method: 'answerCallbackQuery', payload: { callback_query_id: action.callback_id } });
  const ask = (d) => {
    if (d.step === 'correct') say(`<b>${escapeHtml(d.code)}</b>: the agent said <i>${escapeHtml(String(d.root_cause).slice(0, 300))}</i>. Was that right?`, { reply_markup: feedbackKeyboard(d.code, 'correct') });
    else if (d.step === 'fp') say(`<b>${escapeHtml(d.code)}</b>: was it a real problem?`, { reply_markup: feedbackKeyboard(d.code, 'fp') });
    else say(`<b>${escapeHtml(d.code)}</b>: what was the cause and what fixed it? Reply to this message (send - to skip).`, { reply_markup: { force_reply: true, input_field_placeholder: 'cause and fix' } });
    return { dialog: d, messages, save: null };
  };

  if (action.type === 'resolve') {
    if (!incident) { say(`❓ No incident ${escapeHtml(action.ref || '')}.`); return { dialog, messages, save: null }; }
    if (['resolved', 'dismissed'].includes(incident.status)) { say(`${escapeHtml(incident.code)} is already ${incident.status}.`); return { dialog, messages, save: null }; }
    return ask({ incident_id: incident.id, code: incident.code, root_cause: incident.root_cause || null, step: incident.root_cause ? 'correct' : 'fp', answers: {}, started_at: nowIso });
  }
  const live = dialog && (action.type === 'reply' || dialog.code === action.ref);
  if (!live || (action.type === 'feedback' && action.step !== dialog.step) || (action.type === 'reply' && dialog.step !== 'text')) {
    say(`This feedback form expired. Send /resolve ${escapeHtml(action.ref || (dialog && dialog.code) || 'INC-…')} to start again.`);
    return { dialog, messages, save: null };
  }
  const d = Object.assign({}, dialog, { answers: Object.assign({}, dialog.answers) });
  if (action.type === 'feedback' && action.step === 'correct') { d.answers.diagnosis_correct = action.value; d.step = 'fp'; return ask(d); }
  if (action.type === 'feedback' && action.step === 'fp') { d.answers.false_positive = action.value === 'yes'; d.step = 'text'; return ask(d); }
  const text = String(action.text || '').trim();
  const note = text && text !== '-' ? text.slice(0, 2000) : null;
  const fp = !!d.answers.false_positive;
  const muteDays = fp ? ((inv.policies || {}).mute_days_on_false_positive || 90) : 0;
  const save = { incident_id: d.incident_id, diagnosis_correct: d.answers.diagnosis_correct || null, false_positive: fp,
    actual_root_cause: note || (d.answers.diagnosis_correct === 'yes' ? d.root_cause : null), resolution: note, status: 'resolved', mute_days: muteDays };
  say(`✅ <b>${escapeHtml(d.code)}</b> resolved.${fp ? ` Its alerts are muted for ${muteDays} days.` : ''} Thanks, this feeds the next investigations.`);
  return { dialog: null, messages, save };
}

module.exports = { feedbackStep }; // @node-only
