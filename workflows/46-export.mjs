import { wf, n } from '../scripts/wf.mjs';

const SQL = `SELECT code, status, title, category, severity, array_to_string(hosts, ', ') AS hosts, array_to_string(services, ', ') AS services, source,
  to_char(opened_at AT TIME ZONE '{{CFG:global.environment.timezone}}', 'YYYY-MM-DD HH24:MI') AS opened,
  to_char(resolved_at AT TIME ZONE '{{CFG:global.environment.timezone}}', 'YYYY-MM-DD HH24:MI') AS resolved,
  round(minutes_to_recover::numeric, 0) AS minutes_to_recover, model, confidence, agent_root_cause, n_steps, tokens, cost,
  diagnosis_correct, false_positive, actual_root_cause, resolution, feedback_notes
FROM incident_report WHERE opened_at > now() - make_interval(days => $1::int) ORDER BY opened_at DESC;`;

export default wf('HLA 46 Export: Incidents XLSX',
  'Inputs: days (number, default 30), chat_id. Sends incidents + agent diagnosis + feedback of the period as an XLSX document to Telegram.',
  [
    n.trigger({ days: 'number', chat_id: 'string' }),
    n.pg('Incidents', SQL, "[Number($json.days) || 30]", { alwaysOutputData: true }),
    Object.assign(n.code('Rows', 'code/46-export/split.js'), { position: [720, -100] }),
    Object.assign({ name: 'XLSX', type: 'n8n-nodes-base.convertToFile', typeVersion: 1.1, position: [960, -100],
      parameters: { operation: 'xlsx', options: { fileName: "={{ 'incidents-' + $now.toFormat('yyyy-MM-dd') + '.xlsx' }}", sheetName: 'incidents', headerRow: true } } }),
    Object.assign(n.http('sendDocument', {
      method: 'POST', url: "={{ 'https://api.telegram.org/bot' + $env['{{CFG:global.telegram.token_env}}'] + '/sendDocument' }}",
      sendBody: true, contentType: 'multipart-form-data',
      bodyParameters: { parameters: [
        { name: 'chat_id', value: "={{ $('When called').first().json.chat_id }}" },
        { parameterType: 'formBinaryData', name: 'document', inputDataFieldName: 'data' },
        { name: 'caption', value: "={{ 'Incidents, last ' + ($('When called').first().json.days || 30) + ' days' }}" }] },
      options: { timeout: 30000 },
    }), { position: [1200, -100] }),
    Object.assign(n.code('Empty', 'code/46-export/empty.js'), { position: [720, 100] }),
    Object.assign(n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [960, 100] }),
  ],
  [['When called', 'Incidents'], ['Incidents', 'Rows'], ['Rows', 'XLSX'], ['XLSX', 'sendDocument'], ['Incidents', 'Empty'], ['Empty', 'Send']],
  { callerPolicy: 'workflowsFromSameOwner' });
