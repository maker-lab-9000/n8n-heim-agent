// Minimal n8n Code-node runtime for tests: $('Node'), $input, $json, async top-level return.
import vm from 'node:vm';
export async function runCode(code, { nodes = {}, input = [] } = {}) {
  const wrap = (items) => ({ all: () => items, first: () => items[0], last: () => items[items.length - 1], item: items[0], isExecuted: true });
  const ctx = {
    $: (name) => { if (!nodes[name]) throw new Error(`node "${name}" has not run`); return wrap(nodes[name]); },
    $input: wrap(input), $json: input[0] && input[0].json, Buffer, console, Date, JSON, Math,
  };
  const out = await vm.runInNewContext(`(async function () {\n${code}\n})()`, ctx);
  return JSON.parse(JSON.stringify(out)); // plain objects of this realm
}
export const node = (wf, name) => wf.nodes.find((n) => n.name === name);
