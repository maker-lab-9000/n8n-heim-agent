import { createRequire } from 'node:module';
import { wf, n, cloudChain, MODEL_NODE } from '../scripts/wf.mjs';
const require = createRequire(import.meta.url);
const { toolDoc } = require('../lib/context.js');
const { toolEnabled } = require('../lib/tools.js');

const START_PARAMS = "SELECT CASE WHEN $1::jsonb ? 'noop' THEN '{\"status\":\"error\"}'::jsonb ELSE agent_start_investigation($1::jsonb) END AS r;";
const FINISH = 'SELECT agent_finish_investigation($1::jsonb) AS r;';

const fromAI = (name, desc, dflt = '') => `={{ $fromAI('${name}', ${JSON.stringify(desc).replace(/'/g, "\\'")}, 'string', '${dflt}') }}`;

function tool(inv, name, x, y) {
  const value = {
    tool: name,
    function: `={{ $fromAI('function', 'Function name from the list in the tool description', 'string') }}`,
    target: fromAI('target', 'Inventory id of the host, guest or service, e.g. worker-vm or wiki. Empty = the hypervisor.'),
    range: fromAI('range', 'Lookback like 30m, 6h, 2d. Empty = the function default.'),
    query: fromAI('query', 'Only for promql/logql/discover_metrics/logs_around: the PromQL/LogQL expression or the metric-name substring. Otherwise empty.'),
    at: fromAI('at', 'Only for logs_around: ISO-8601 time to center on. Otherwise empty.'),
    args: fromAI('args', 'Optional JSON object with extra arguments, e.g. {"entity_id":"sensor.cpu"} or {"device":"sda"}. Otherwise empty.'),
    investigation_id: "={{ $('Start').first().json.r.investigation_id }}",
    cloud: true,
    phase: 'agent',
  };
  const types = { investigation_id: 'number', cloud: 'boolean' };
  return {
    name, type: '@n8n/n8n-nodes-langchain.toolWorkflow', typeVersion: 2.2, position: [x, y],
    parameters: {
      description: toolDoc(inv, name),
      workflowId: { __rl: true, value: '{{WF:30-tool-run}}', mode: 'id' },
      workflowInputs: { mappingMode: 'defineBelow', value, matchingColumns: [], attemptToConvertTypes: false, convertFieldsToString: true,
        schema: Object.keys(value).map((id) => ({ id, displayName: id, type: types[id] || 'string', required: false, display: true, defaultMatch: false, canBeUsedToMatch: true })) },
    },
  };
}

export default (inv) => {
  const prov = inv.global.models.providers;
  const b = inv.global.budgets || {};
  const cloud = cloudChain(inv, 'investigator');
  if (!cloud.length) throw new Error('models.investigator.chain needs claude or deepseek');
  const [primary, fallback] = cloud;
  const mPrimary = n[primary](prov[primary], [2000, 360]);
  const mFallback = fallback ? n[fallback](prov[fallback], [2160, 360]) : null;
  // the report writer (no tools) has its own model nodes, same chain
  const wModels = cloud.map((c, i) => n[c](prov[c], [2900 + i * 160, 560], `${MODEL_NODE[c]} (writer)`));
  const toolNames = Object.keys(inv.tools).filter((t) => toolEnabled(inv, t));
  const nodes = [
    n.trigger({ incident_id: 'number', investigation_id: 'number', trigger: 'string', target: 'string', range: 'string', requested_by: 'string', symptoms: 'string', chat_id: 'string' }),
    n.config(),
    n.code('Prepare', 'code/20-investigate/prepare.js'),
    n.pg('Start', START_PARAMS, "[JSON.stringify($json.error ? { noop: true } : $json.p)]"),
    Object.assign(n.code('Notice', 'code/20-investigate/notice.js'), { position: [960, -200] }),
    Object.assign(n.exec('Send notice', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' }, wait: false }), { position: [1200, -200] }),
    Object.assign(n.code('Context', 'code/20-investigate/context.js'), { position: [960, 0] }),
    Object.assign(n.exec('Baseline', '30-tool-run', {
      tool: '={{ $json.tool }}', function: '={{ $json.function }}', target: '={{ $json.target }}', range: '={{ $json.range }}',
      query: '', at: '', args: '', investigation_id: '={{ $json.investigation_id }}', cloud: true, phase: 'baseline',
    }, { each: true, types: { investigation_id: 'number', cloud: 'boolean' }, extra: { onError: 'continueRegularOutput' } }), { position: [1200, 0] }),
    Object.assign(n.code('Prompt', 'code/20-investigate/prompt.js'), { position: [1440, 0] }),
    { name: 'Investigator', type: '@n8n/n8n-nodes-langchain.agent', typeVersion: 3.1, position: [1960, 0], onError: 'continueRegularOutput',
      parameters: Object.assign({ promptType: 'define', text: '={{ $json.user }}',
        // the tool runner refuses calls past budgets.max_tool_calls; the extra turns let the model write its report
        options: { systemMessage: '={{ $json.system }}', maxIterations: (b.max_tool_calls || 12) + 6, returnIntermediateSteps: true } },
      mFallback ? { needsFallback: true } : {}) },
    Object.assign(n.code('Check answer', 'code/20-investigate/check-answer.js'), { position: [2200, 0] }),
    { name: 'Answered?', type: 'n8n-nodes-base.switch', typeVersion: 3.3, position: [2400, 0], parameters: { mode: 'expression', numberOutputs: 2, output: '={{ $json.__route }}' } },
    Object.assign(n.pg('Load evidence', 'SELECT seq, phase, tool, function, target, ok, left(result, 2500) AS result FROM investigation_steps WHERE investigation_id = $1 ORDER BY seq;',
      "[$('Start').first().json.r.investigation_id]", { alwaysOutputData: true }), { position: [2600, 240] }),
    Object.assign(n.code('Writer prompt', 'code/20-investigate/writer-prompt.js'), { position: [2800, 240] }),
    { name: 'Writer', type: '@n8n/n8n-nodes-langchain.chainLlm', typeVersion: 1.9, position: [3000, 240], onError: 'continueRegularOutput',
      parameters: Object.assign({ promptType: 'define', text: '={{ $json.user }}', messages: { messageValues: [{ message: '={{ $json.system }}' }] } },
        wModels.length > 1 ? { needsFallback: true } : {}) },
    Object.assign(n.code('Finish', 'code/20-investigate/finish.js'), { position: [3240, 0] }),
    Object.assign(n.pg('Save', FINISH, '[JSON.stringify($json.p)]'), { position: [3480, 0] }),
    Object.assign(n.code('Report', 'code/20-investigate/report.js'), { position: [3720, -120] }),
    Object.assign(n.exec('Send report', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [3960, -120] }),
    Object.assign(n.code('Next', 'code/20-investigate/next.js'), { position: [3720, 120] }),
    // the incident card (lib/card.js) follows the investigation; a null card (not running, no stored card) sends nothing
    Object.assign(n.pg('Card (start)', 'SELECT agent_incident_card($1::bigint) AS card;',
      "[$('Start').first().json.r.status === 'running' && $('Start').first().json.r.incident ? $('Start').first().json.r.incident.id : 0]"), { position: [1200, -380] }),
    Object.assign(n.code('Card edit (start)', 'code/20-investigate/card-edit.js'), { position: [1440, -380] }),
    Object.assign(n.exec('Send card (start)', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' }, wait: false }), { position: [1680, -380] }),
    Object.assign(n.pg('Card (done)', 'SELECT agent_incident_card($1::bigint) AS card;',
      "[$('Start').first().json.r.incident ? $('Start').first().json.r.incident.id : 0]"), { position: [3720, -300] }),
    Object.assign(n.code('Card edit (done)', 'code/20-investigate/card-edit.js'), { position: [3960, -300] }),
    Object.assign(n.exec('Send card (done)', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [4200, -300] }),
    Object.assign(n.exec('Start next', '20-investigate', { investigation_id: '={{ $json.investigation_id }}', incident_id: 0, trigger: 'queued', target: '', range: '', requested_by: 'queue', symptoms: '', chat_id: '' },
      { wait: false, types: { investigation_id: 'number', incident_id: 'number' } }), { position: [3960, 120] }),
    mPrimary,
    ...(mFallback ? [mFallback] : []),
    ...wModels,
    ...toolNames.map((t, i) => tool(inv, t, 1700 + i * 160, 560)),
    n.note('Note', '## Investigation\nStart: dedupe/queue/stale cleanup (agent_start_investigation). Baseline = runbook calls (no LLM).\nAgent tools all call HLA 30; their descriptions come from inventory/tools/*.yaml.\nModels: inventory global.yaml models.investigator.chain (primary + fallback). No report from the agent (step limit, API error) = Writer drafts one from all evidence, no tools; nothing from the Writer either = deterministic evidence report.', [0, -260]),
  ];
  const edges = [['When called', 'Config'], ['Config', 'Prepare'], ['Prepare', 'Start'], ['Start', 'Notice'], ['Notice', 'Send notice'],
    ['Start', 'Context'], ['Context', 'Baseline'], ['Baseline', 'Prompt'], ['Prompt', 'Investigator'], ['Investigator', 'Check answer'], ['Check answer', 'Answered?'],
    ['Answered?', 0, 'Finish'], ['Answered?', 1, 'Load evidence'], ['Load evidence', 'Writer prompt'], ['Writer prompt', 'Writer'], ['Writer', 'Finish'], ['Finish', 'Save'],
    ['Save', 'Report'], ['Report', 'Send report'], ['Save', 'Next'], ['Next', 'Start next'],
    ['Start', 'Card (start)'], ['Card (start)', 'Card edit (start)'], ['Card edit (start)', 'Send card (start)'],
    ['Save', 'Card (done)'], ['Card (done)', 'Card edit (done)'], ['Card edit (done)', 'Send card (done)']];
  const w = wf('HLA 20 Investigate: Incident',
    'Investigate an incident with the agent. Inputs: incident_id (number) or target (INC-code or inventory id), investigation_id (resume a queued one), trigger (automatic|telegram|form|deeper|queued), range, requested_by, symptoms, chat_id. Stateful: writes investigations/steps, sends Telegram.',
    nodes, edges, { executionTimeout: ((b.max_minutes || 10) + 5) * 60, callerPolicy: 'workflowsFromSameOwner' });
  w.connections[mPrimary.name] = { ai_languageModel: [[{ node: 'Investigator', type: 'ai_languageModel', index: 0 }]] };
  if (mFallback) w.connections[mFallback.name] = { ai_languageModel: [[{ node: 'Investigator', type: 'ai_languageModel', index: 1 }]] };
  wModels.forEach((m, i) => { w.connections[m.name] = { ai_languageModel: [[{ node: 'Writer', type: 'ai_languageModel', index: i }]] }; });
  for (const t of toolNames) w.connections[t] = { ai_tool: [[{ node: 'Investigator', type: 'ai_tool', index: 0 }]] };
  return w;
};
