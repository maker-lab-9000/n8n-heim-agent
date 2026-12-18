import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 41 Feedback: Resolve dialog',
  'Input: action (routed Telegram action: resolve | feedback {step, value} | reply {text}). Runs one step of the resolve dialog (lib/feedback.js), state in kv "dialog:<chat>"; the last step writes feedback, resolves the incident, mutes false positives and edits the incident card.',
  [
    n.trigger({ action: 'object' }),
    n.config(),
    n.pg('Load', 'SELECT agent_feedback_load($1::jsonb) AS r;', "[JSON.stringify({ chat_id: $('When called').first().json.action.chat_id, ref: $('When called').first().json.action.type === 'reply' ? null : $('When called').first().json.action.ref })]"),
    n.code('Step', 'code/41-feedback/step.js'),
    n.pg('Save', 'SELECT agent_feedback_save($1::jsonb) AS r;', '[JSON.stringify($json.p)]'),
    n.pg('Card', 'SELECT agent_incident_card($1::bigint) AS card;', "[(($('Step').first().json.p || {}).save || {}).incident_id || 0]"),
    n.code('Messages', 'code/41-feedback/messages.js'),
    n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }),
  ],
  [['When called', 'Config'], ['Config', 'Load'], ['Load', 'Step'], ['Step', 'Save'], ['Save', 'Card'], ['Card', 'Messages'], ['Messages', 'Send']],
  { callerPolicy: 'workflowsFromSameOwner' });
