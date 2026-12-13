import { wf, n } from '../scripts/wf.mjs';

const opt = (list) => ({ values: list.map((option) => ({ option })) });

export default (inv) => {
  const targets = Object.values(inv.entities).filter((e) => (e.lifecycle || 'active') === 'active' && e.kind !== 'storage').map((e) => e.id).sort();
  const auth = { httpBasicAuth: { name: '{{CRED:form_basic_auth}}' } };
  const form = (name, path, title, description, fields, y) => ({ name, type: 'n8n-nodes-base.formTrigger', typeVersion: 2.1, position: [0, y], webhookId: path, credentials: auth,
    parameters: { authentication: 'basicAuth', path, formTitle: title, formDescription: description, formFields: { values: fields }, responseMode: 'onReceived',
      options: { respondWithOptions: { values: { formSubmittedText: 'Thanks. The result will arrive in Telegram.' } } } } });
  return wf('HLA 03 Forms: Investigate / resolve',
    'Two password-protected web forms: start an investigation, or record how an incident was resolved. Results arrive in Telegram.',
    [
      form('Investigate form', 'hla-investigate', 'Investigate', 'Start an investigation of an incident or of any host/service in the inventory.', [
        { fieldLabel: 'What to investigate', fieldType: 'dropdown', fieldOptions: opt(targets), requiredField: true },
        { fieldLabel: 'Incident code (optional)', placeholder: 'INC-0042 (overrides the choice above)' },
        { fieldLabel: 'What do you see?', fieldType: 'textarea', placeholder: 'symptoms, since when' },
        { fieldLabel: 'Look back', fieldType: 'dropdown', fieldOptions: opt(['1h', '6h', '24h', '3d']) },
      ], -120),
      Object.assign(n.code('Investigate input', 'code/03-forms/investigate.js'), { position: [240, -120] }),
      Object.assign(n.exec('Investigate', '20-investigate', {
        incident_id: 0, investigation_id: 0, trigger: 'form', target: '={{ $json.target }}', range: '={{ $json.range }}', requested_by: 'form', symptoms: '={{ $json.symptoms }}', chat_id: '',
      }, { wait: false, types: { incident_id: 'number', investigation_id: 'number' } }), { position: [480, -120] }),
      form('Resolve form', 'hla-resolve', 'Resolve an incident', 'Record what happened. This is what the agent learns from.', [
        { fieldLabel: 'Incident code', requiredField: true, placeholder: 'INC-0042' },
        { fieldLabel: 'Was the agent\'s diagnosis correct?', fieldType: 'dropdown', fieldOptions: opt(['Yes', 'Partly', 'No', 'No diagnosis']) },
        { fieldLabel: 'False positive?', fieldType: 'dropdown', fieldOptions: opt(['no', 'yes']), requiredField: true },
        { fieldLabel: 'Actual root cause', fieldType: 'textarea' },
        { fieldLabel: 'What fixed it', fieldType: 'textarea' },
      ], 160),
      Object.assign(n.config(), { position: [240, 160] }),
      Object.assign(n.code('Resolve input', 'code/03-forms/resolve.js'), { position: [480, 160] }),
      Object.assign(n.pg('Save feedback', "SELECT agent_feedback_save(jsonb_set($1::jsonb, '{save,incident_id}', to_jsonb((SELECT id FROM incidents WHERE code = $2)))) AS r;",
        '[JSON.stringify($json.p), $json.code]'), { position: [720, 160] }),
    ],
    [['Investigate form', 'Investigate input'], ['Investigate input', 'Investigate'], ['Resolve form', 'Config'], ['Config', 'Resolve input'], ['Resolve input', 'Save feedback']]);
};
