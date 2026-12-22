import { createRequire } from 'node:module';
import { wf, n, nodeName } from '../scripts/wf.mjs';
import models from '../lib/models.js';
const require = createRequire(import.meta.url);
const { toolDoc } = require('../lib/context.js');
const { toolEnabled } = require('../lib/tools.js');

const START_PARAMS = "SELECT CASE WHEN $1::jsonb ? 'noop' THEN '{\"status\":\"error\"}'::jsonb ELSE agent_start_investigation($1::jsonb) END AS r;";
const FINISH = 'SELECT agent_finish_investigation($1::jsonb) AS r;';

const fromAI = (name, desc, dflt = '') => `={{ $fromAI('${name}', ${JSON.stringify(desc).replace(/'/g, "\\'")}, 'string', '${dflt}') }}`;

// Extra arguments are flat, named strings. One "JSON object" argument made models send an object, which n8n's
// string schema rejects ("Expected string, received object") before HLA 30 even runs.
const EXTRA_ARGS = {
  home_assistant: { entity_id: 'One entity, e.g. sensor.cpu_temp. Otherwise empty.', domain: 'states only: a domain filter, e.g. light. Otherwise empty.',
    state: 'states only: a state filter, e.g. unavailable. Otherwise empty.' },
  proxmox: { device: 'disk_smart only: the kernel device, e.g. sda. Otherwise empty.', upid: 'task_log only: the upid from recent_tasks. Otherwise empty.' },
};
/** HLA 30 gets them as JSON, or '' when none is given (what the baseline sends, so a repeated call is recognised). */
function extraArgs(name) {
  const pairs = Object.entries(EXTRA_ARGS[name] || {}).map(([k, desc]) => `['${k}', ${fromAI(k, desc).slice(4, -3)}]`);
  if (!pairs.length) return '';
  return `={{ [[${pairs.join(', ')}].filter((p) => p[1])].map((a) => (a.length ? JSON.stringify(Object.fromEntries(a)) : ''))[0] }}`;
}

function tool(inv, name, x, y) {
  const value = {
    tool: name,
    function: `={{ $fromAI('function', 'Function name from the list in the tool description', 'string') }}`,
    target: fromAI('target', 'Inventory id of the host, guest or service, e.g. worker-vm or wiki. Empty = the hypervisor.'),
    range: fromAI('range', 'Lookback like 30m, 6h, 2d. Empty = the function default.'),
    query: fromAI('query', 'promql/logql: the PromQL/LogQL expression. discover_metrics: a metric-name substring. loki logs_around, service_logs, recent_errors: optional text (regex) the lines must contain, or a full LogQL query. Otherwise empty.'),
    at: fromAI('at', 'Only for logs_around: ISO-8601 time to center on. Otherwise empty.'),
    args: extraArgs(name),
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

const WRITER_TIMEOUT_MS = 300000;

// n8n Model Selector: rule i picks input i+1 when the requested model (stored by the Model node) is choice i;
// none, or one no longer in the settings, means the first choice.
function modelRouter(choices, position) {
  const requested = `={{ ${JSON.stringify(choices)}.includes($('Model').first().json.model_requested) ? $('Model').first().json.model_requested : ${JSON.stringify(choices[0])} }}`;
  return { name: 'Model router', type: '@n8n/n8n-nodes-langchain.modelSelector', typeVersion: 1, position,
    parameters: { numberInputs: choices.length, rules: { rule: choices.map((c, i) => ({ modelIndex: i + 1,
      conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, combinator: 'and',
        conditions: [{ id: `model-${c}`, leftValue: requested, rightValue: c, operator: { type: 'string', operation: 'equals' } }] } })) } } };
}

export default (inv) => {
  const b = inv.global.budgets || {};
  const route = models.investigatorRoute(inv);
  // the agent: the chosen model (Model router over the choices when there are several), then the fallback
  const mChoices = route.choices.map((c, i) => n.model(inv, c, [1840 + i * 160, route.choices.length > 1 ? 520 : 360]));
  const router = route.choices.length > 1 ? modelRouter(route.choices, [2000, 360]) : null;
  const mPrimary = router || mChoices[0];
  const mFallback = route.agentFallback ? n.model(inv, route.agentFallback, [2160, 360]) : null;
  // the report writer (no tools) has its own model nodes: the cloud fallback, then local
  const wModels = route.writer.map((c, i) => n.model(inv, c, [2900 + i * 160, 560], `${nodeName(c)} (writer)`));
  // the workflow stops at max_minutes + 5: a slow local answer must not outlast it and lose the evidence report
  for (const m of wModels) if (m.parameters.options.timeout) m.parameters.options.timeout = Math.min(m.parameters.options.timeout, WRITER_TIMEOUT_MS);
  const toolNames = Object.keys(inv.tools).filter((t) => toolEnabled(inv, t));
  const nodes = [
    n.trigger({ incident_id: 'number', investigation_id: 'number', trigger: 'string', target: 'string', range: 'string', requested_by: 'string', symptoms: 'string', chat_id: 'string', model: 'string' }),
    n.config(),
    n.code('Prepare', 'code/20-investigate/prepare.js'),
    n.pg('Start', START_PARAMS, "[JSON.stringify($json.error ? { noop: true } : $json.p)]"),
    // investigations created today (environment timezone), for the daily warning in Notice
    Object.assign(n.pg('Today', "SELECT count(*)::int AS today FROM investigations WHERE created_at >= (date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1);",
      "[$('Config').first().json.inventory.global.environment.timezone]"), { position: [960, -200] }),
    Object.assign(n.code('Notice', 'code/20-investigate/notice.js'), { position: [1200, -200] }),
    Object.assign(n.exec('Send notice', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' }, wait: false }), { position: [1440, -200] }),
    // the model asked for, kept with the investigation (a queued one resumes on it); only for a running or queued start
    Object.assign(n.pg('Model', "UPDATE investigations SET model_requested = COALESCE(model_requested, NULLIF($2, '')) WHERE id = $1 RETURNING model_requested;",
      "[['running', 'queued'].includes($('Start').first().json.r.status) ? $('Start').first().json.r.investigation_id : 0, $('Prepare').first().json.model]",
      { alwaysOutputData: true }), { position: [960, 160] }),
    Object.assign(n.code('Context', 'code/20-investigate/context.js'), { position: [1200, 160] }),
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
    Object.assign(n.exec('Start next', '20-investigate', { investigation_id: '={{ $json.investigation_id }}', incident_id: 0, trigger: 'queued', target: '', range: '', requested_by: 'queue', symptoms: '', chat_id: '', model: '' },
      { wait: false, types: { investigation_id: 'number', incident_id: 'number' } }), { position: [3960, 120] }),
    ...mChoices,
    ...(router ? [router] : []),
    ...(mFallback ? [mFallback] : []),
    ...wModels,
    ...toolNames.map((t, i) => tool(inv, t, 1700 + i * 160, 560)),
    n.note('Note', '## Investigation\nStart: dedupe/queue/stale cleanup (agent_start_investigation). Baseline = runbook calls (no LLM).\nAgent tools all call HLA 30; their descriptions come from inventory/tools/*.yaml.\nModels: inventory global.yaml models.investigator: Model router = the choice asked for (Telegram @name; else the first), agent fallback = the first cloud fallback; the Writer = that fallback, then local. No report from the agent (step limit, API error) = Writer drafts one from all evidence, no tools; nothing from the Writer either = deterministic evidence report.', [0, -260]),
  ];
  const edges = [['When called', 'Config'], ['Config', 'Prepare'], ['Prepare', 'Start'], ['Start', 'Today'], ['Today', 'Notice'], ['Notice', 'Send notice'],
    ['Start', 'Model'], ['Model', 'Context'], ['Context', 'Baseline'], ['Baseline', 'Prompt'], ['Prompt', 'Investigator'], ['Investigator', 'Check answer'], ['Check answer', 'Answered?'],
    ['Answered?', 0, 'Finish'], ['Answered?', 1, 'Load evidence'], ['Load evidence', 'Writer prompt'], ['Writer prompt', 'Writer'], ['Writer', 'Finish'], ['Finish', 'Save'],
    ['Save', 'Report'], ['Report', 'Send report'], ['Save', 'Next'], ['Next', 'Start next'],
    ['Start', 'Card (start)'], ['Card (start)', 'Card edit (start)'], ['Card edit (start)', 'Send card (start)'],
    ['Save', 'Card (done)'], ['Card (done)', 'Card edit (done)'], ['Card edit (done)', 'Send card (done)']];
  const w = wf('HLA 20 Investigate: Incident',
    'Investigate an incident with the agent. Inputs: incident_id (number) or target (INC-code or inventory id), investigation_id (resume a queued one), trigger (automatic|telegram|form|deeper|queued), range, requested_by, symptoms, chat_id, model (a models.investigator choice; empty = the first). Stateful: writes investigations/steps, sends Telegram.',
    nodes, edges, { executionTimeout: ((b.max_minutes || 10) + 5) * 60, callerPolicy: 'workflowsFromSameOwner' });
  w.connections[mPrimary.name] = { ai_languageModel: [[{ node: 'Investigator', type: 'ai_languageModel', index: 0 }]] };
  if (router) mChoices.forEach((m, i) => { w.connections[m.name] = { ai_languageModel: [[{ node: router.name, type: 'ai_languageModel', index: i }]] }; });
  if (mFallback) w.connections[mFallback.name] = { ai_languageModel: [[{ node: 'Investigator', type: 'ai_languageModel', index: 1 }]] };
  wModels.forEach((m, i) => { w.connections[m.name] = { ai_languageModel: [[{ node: 'Writer', type: 'ai_languageModel', index: i }]] }; });
  for (const t of toolNames) w.connections[t] = { ai_tool: [[{ node: 'Investigator', type: 'ai_tool', index: 0 }]] };
  return w;
};
