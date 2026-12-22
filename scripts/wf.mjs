// Tiny builders for workflow sources (workflows/*.mjs). Node versions match the
// target n8n 2.43.x (checked against the instance's existing workflows).
const V = { code: 2, pg: 2.6, http: 4.4, exec: 1.3, execTrigger: 1.2, schedule: 1.3, webhook: 2.1, switch: 3.3, form: 2.1, formEnd: 1.1, manual: 1, errorTrigger: 1, note: 1, convert: 1.1 };

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** wf(name, description, nodes, edges, settings). edges: ['A','B'] or ['A', outputIndex, 'B']. Nodes are laid out left to right in order unless they carry position. */
/** Node name of a model key: DeepSeek, Claude, Mistral, Local. */
export const nodeName = (key) => (key === 'deepseek' ? 'DeepSeek' : key.charAt(0).toUpperCase() + key.slice(1));

export function wf(name, description, nodes, edges, settings) {
  const prefix = slug(name).slice(0, 24);
  nodes.forEach((n, i) => {
    n.id = n.id || `${prefix}-${slug(n.name)}`;
    if (!n.position) n.position = [i * 240, n.row ? n.row * 180 : 0];
    delete n.row;
  });
  const connections = {};
  for (const e of edges) {
    const [from, out, to] = e.length === 2 ? [e[0], 0, e[1]] : e;
    const c = (connections[from] = connections[from] || { main: [] });
    while (c.main.length <= out) c.main.push([]);
    c.main[out].push({ node: to, type: 'main', index: 0 });
  }
  return { name, description, nodes, connections, settings: Object.assign({ executionOrder: 'v1', errorWorkflow: '{{WF:90-error-handler}}' }, settings || {}) };
}

const PG = { postgres: { name: '{{CRED:postgres}}' } };

export const n = {
  trigger: (inputs) => ({ name: 'When called', type: 'n8n-nodes-base.executeWorkflowTrigger', typeVersion: V.execTrigger,
    parameters: { workflowInputs: { values: Object.entries(inputs).map(([name, type]) => (type === 'string' ? { name } : { name, type })) } } }),
  config: (name = 'Config') => ({ name, type: 'n8n-nodes-base.executeWorkflow', typeVersion: V.exec,
    parameters: { workflowId: { __rl: true, value: '{{WF:00-config}}', mode: 'id' }, mode: 'once', options: { waitForSubWorkflow: true } } }),
  code: (name, file, extra) => Object.assign({ name, type: 'n8n-nodes-base.code', typeVersion: V.code, parameters: { jsCode: `@file:${file}` } }, extra || {}),
  /** params: an n8n expression body evaluating to an array, e.g. "[JSON.stringify($json.x)]" */
  pg: (name, query, params, extra) => Object.assign({ name, type: 'n8n-nodes-base.postgres', typeVersion: V.pg, credentials: PG,
    parameters: { operation: 'executeQuery', query, options: params ? { queryReplacement: `={{ ${params} }}` } : {} } }, extra || {}),
  exec: (name, base, inputs, opts) => {
    const o = opts || {};
    const types = o.types || {};
    return Object.assign({ name, type: 'n8n-nodes-base.executeWorkflow', typeVersion: V.exec,
      parameters: {
        workflowId: { __rl: true, value: `{{WF:${base}}}`, mode: 'id' },
        workflowInputs: { mappingMode: 'defineBelow', value: inputs, matchingColumns: [],
          schema: Object.keys(inputs).map((id) => ({ id, displayName: id, type: types[id] || 'string', required: false, display: true, defaultMatch: false, canBeUsedToMatch: true })),
          attemptToConvertTypes: false, convertFieldsToString: false },
        mode: o.each ? 'each' : 'once',
        options: { waitForSubWorkflow: o.wait !== false },
      } }, o.extra || {});
  },
  http: (name, parameters, extra) => Object.assign({ name, type: 'n8n-nodes-base.httpRequest', typeVersion: V.http, parameters, onError: 'continueRegularOutput' }, extra || {}),
  schedule: (name, rule) => ({ name, type: 'n8n-nodes-base.scheduleTrigger', typeVersion: V.schedule, parameters: { rule: { interval: [rule] } } }),
  webhook: (name, parameters, credentials) => ({ name, type: 'n8n-nodes-base.webhook', typeVersion: V.webhook, parameters, credentials, webhookId: slug(parameters.path) }),
  manual: (name = 'Run') => ({ name, type: 'n8n-nodes-base.manualTrigger', typeVersion: V.manual, parameters: {} }),
  claude: (spec, position, name = 'Claude') => ({ name, type: '@n8n/n8n-nodes-langchain.lmChatAnthropic', typeVersion: 1.5, position,
    parameters: { model: { __rl: true, value: spec.model, mode: 'id' }, options: { maxTokensToSample: spec.max_tokens || 8192, temperature: 0.2 } },
    credentials: { anthropicApi: { name: '{{CRED:anthropic}}' } } }),
  // DeepSeek directly (deepSeekApi) or through OpenRouter (provider via: openrouter, openRouterApi credential).
  deepseek: (spec, position, name = 'DeepSeek') => spec.via === 'openrouter'
    ? { name, type: '@n8n/n8n-nodes-langchain.lmChatOpenRouter', typeVersion: 1, position,
        parameters: { model: spec.model, options: { maxTokens: spec.max_tokens || 8192, temperature: 0.2 } },
        credentials: { openRouterApi: { name: '{{CRED:deepseek}}' } } }
    : { name, type: '@n8n/n8n-nodes-langchain.lmChatDeepSeek', typeVersion: 1, position,
        parameters: { model: spec.model, options: { maxTokens: spec.max_tokens || 8192, temperature: 0.2 } },
        credentials: { deepSeekApi: { name: '{{CRED:deepseek}}' } } },
  // The chat model node of a provider key (global.yaml models.providers): OpenRouter for any via: openrouter,
  // the local model (cloud: false) on its OpenAI-compatible server, Claude and DeepSeek on their own APIs.
  model: (inv, key, position, name = nodeName(key)) => {
    const spec = (inv.global.models.providers || {})[key] || {};
    if (spec.via === 'openrouter' || key === 'deepseek') return n.deepseek(spec, position, name);
    if (key === 'claude') return n.claude(spec, position, name);
    if (key === 'local' || spec.cloud === false) return { name, type: '@n8n/n8n-nodes-langchain.lmChatOpenAi', typeVersion: 1.3, position,
      parameters: { model: { __rl: true, value: spec.model, mode: 'id' }, options: { maxTokens: spec.max_tokens || 4096, temperature: 0.2, timeout: (spec.timeout_s || 1800) * 1000 } },
      credentials: { openAiApi: { name: '{{CRED:local_llm}}' } } };
    throw new Error(`models.providers.${key}: no node for it; set via: openrouter (or use claude, deepseek or local)`);
  },
  note: (name, content, position, size) => ({ name, type: 'n8n-nodes-base.stickyNote', typeVersion: V.note, position, parameters: Object.assign({ content }, size || { width: 420, height: 180 }) }),
};

export const V_NODES = V;
