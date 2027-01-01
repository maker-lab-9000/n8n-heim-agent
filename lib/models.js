// Investigation models (global.yaml models.investigator): the choices one can ask for (@name in Telegram),
// the agent's fallback and the Writer's models. Read by the build (HLA 20 wiring) and the Code nodes.
'use strict';

const isCloud = (inv, key) => {
  const p = ((inv.global.models || {}).providers || {})[key];
  return p ? p.cloud !== false : key !== 'local';
};

/** {choices, agentFallback, writer}. The old {chain: [a, b...]} means choices [a], fallback [b...]. */
function investigatorRoute(inv) {
  const r = inv.global.models.investigator || {};
  const choices = r.choices ? r.choices.slice() : (r.chain || []).slice(0, 1);
  const fallback = r.choices ? (r.fallback || []).slice() : (r.chain || []).slice(1);
  for (const c of choices) if (!isCloud(inv, c)) throw new Error(`models.investigator: "${c}" cannot be a choice: the local model drives no tools (put it in fallback)`);
  if (!choices.length) throw new Error('models.investigator needs at least one choice');
  const agentFallback = fallback.find((f) => isCloud(inv, f)) || null;
  const writer = [agentFallback, fallback.find((f) => !isCloud(inv, f))].filter(Boolean);
  return { choices, agentFallback, writer: writer.length ? writer : [choices[0]] };
}

/** Models for /trends @name only (models.test): never a choice, a fallback or a stage of the daily report. */
const testModels = (inv) => (inv.global.models || {}).test || {};

/** null for a test model's name, else the reply. */
function testModelError(inv, name) {
  const names = Object.keys(testModels(inv));
  if (names.includes(name)) return null;
  return `Unknown test model @${name}. ${names.length ? `Available: ${names.map((x) => `@${x}`).join(', ')}.` : 'None is set up (models.test in global.yaml).'}`;
}

/** "mistral-5-flash" for mistralai/mistral-5-flash; the key itself without a provider. */
function modelLabel(inv, key) {
  const p = ((inv.global.models || {}).providers || {})[key] || testModels(inv)[key];
  return p && p.model ? String(p.model).split('/').pop() : key;
}

/** The choice a request runs on: the requested key when it is a choice, else the default (the first). */
function chosenModel(inv, requested) {
  const { choices } = investigatorRoute(inv);
  return choices.includes(requested) ? requested : choices[0];
}

/** null when the name (lowercased, without @) is empty or a choice; else the reply listing the choices. */
function choiceError(inv, name) {
  const { choices } = investigatorRoute(inv);
  if (!name || choices.includes(name)) return null;
  const list = choices.map((c, i) => `@${c}${i ? '' : ' (default)'}`);
  const or = list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}` : list[0];
  return `Unknown model @${name}. Choose ${or}; /models lists them.`;
}

/** "mistralai/mistral-5-flash → claude-sonnet-5-5": the provider model ids in order. */
function chainLabel(inv, keys) {
  const prov = (inv.global.models || {}).providers || {};
  return keys.filter(Boolean).map((k) => (prov[k] || {}).model || k).join(' → ');
}

/** Node name of a model key: DeepSeek, Claude, Mistral, Local. */
const nodeName = (key) => (key === 'deepseek' ? 'DeepSeek' : key.charAt(0).toUpperCase() + key.slice(1));

/** The model keys that answered. wrote: 'agent' or 'writer'; ran(node name) tells whether that model node ran. */
function ranModels(inv, requested, wrote, ran) {
  const route = investigatorRoute(inv);
  if (wrote === 'writer') {
    const keys = route.writer.filter((k) => ran(`${nodeName(k)} (writer)`));
    return keys.length ? keys : route.writer;
  }
  const chosen = chosenModel(inv, requested);
  const fb = route.agentFallback;
  return fb && fb !== chosen && ran(nodeName(fb)) ? [chosen, fb] : [chosen];
}

module.exports = { testModels, testModelError, nodeName, ranModels, investigatorRoute, modelLabel, chosenModel, choiceError, chainLabel }; // @node-only
