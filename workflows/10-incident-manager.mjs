import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 10 Incidents: Process alerts',
  'Input: alerts (array of normalized alert records: fingerprint, host, qid, name, category, severity, status firing|resolved, summary...), source. Correlates them into incidents (lib/incidents.js), writes alerts/incidents/events (agent_apply_alerts), sends Telegram cards and starts automatic investigations. Stateful: writes Postgres, sends Telegram.',
  [
    n.trigger({ alerts: 'array', source: 'string' }),
    n.config(),
    n.pg('Load state', 'SELECT agent_alert_state($1::jsonb) AS state;', "[JSON.stringify(($('When called').first().json.alerts || []).map((a) => a.fingerprint))]"),
    n.code('Decide', 'code/10-incident-manager/decide.js'),
    n.pg('Apply', 'SELECT agent_apply_alerts($1::jsonb) AS result;', '[JSON.stringify($json.ops)]'),
    n.code('Plan notices', 'code/10-incident-manager/notices.js'),
    Object.assign(n.code('Messages', 'code/10-incident-manager/branches.js'), { position: [1680, -120] }),
    Object.assign(n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [1920, -120] }),
    Object.assign(n.code('Card ids', 'code/10-incident-manager/card-ids.js'), { position: [2160, -120] }),
    Object.assign(n.pg('Save card ids', 'UPDATE incidents i SET telegram_message_id = x.mid FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, mid bigint) WHERE i.id = x.id;', '[JSON.stringify($json.rows)]'), { position: [2400, -120] }),
    Object.assign(n.code('Investigations', 'code/10-incident-manager/investigations.js'), { position: [1680, 140] }),
    Object.assign(n.exec('Investigate', '20-investigate', { incident_id: '={{ $json.incident_id }}', trigger: 'automatic', target: '', range: '', requested_by: 'policy' },
      { each: true, wait: false, types: { incident_id: 'number' } }), { position: [1920, 140] }),
  ],
  [['When called', 'Config'], ['Config', 'Load state'], ['Load state', 'Decide'], ['Decide', 'Apply'], ['Apply', 'Plan notices'],
    ['Plan notices', 'Messages'], ['Messages', 'Send'], ['Send', 'Card ids'], ['Card ids', 'Save card ids'],
    ['Plan notices', 'Investigations'], ['Investigations', 'Investigate']],
  { callerPolicy: 'workflowsFromSameOwner' });
