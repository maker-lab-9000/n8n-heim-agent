// Every workflow source renders for the reference and the minimal inventory: no unresolved markers,
// every {{WF:x}} names a built workflow, every node type/version is one we verified on the instance.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
const root = path.resolve(import.meta.dirname, '..');
const KNOWN = new Set(['n8n-nodes-base.code@2', 'n8n-nodes-base.postgres@2.6', 'n8n-nodes-base.httpRequest@4.4', 'n8n-nodes-base.executeWorkflow@1.3',
  'n8n-nodes-base.executeWorkflowTrigger@1.2', 'n8n-nodes-base.scheduleTrigger@1.3', 'n8n-nodes-base.webhook@2.1', 'n8n-nodes-base.switch@3.3',
  'n8n-nodes-base.formTrigger@2.1', 'n8n-nodes-base.manualTrigger@1', 'n8n-nodes-base.errorTrigger@1', 'n8n-nodes-base.stickyNote@1',
  '@n8n/n8n-nodes-langchain.agent@3.1', '@n8n/n8n-nodes-langchain.toolWorkflow@2.2', '@n8n/n8n-nodes-langchain.lmChatAnthropic@1.5',
  '@n8n/n8n-nodes-langchain.lmChatOpenAi@1.3', '@n8n/n8n-nodes-langchain.chainLlm@1.9', '@n8n/n8n-nodes-langchain.lmChatOpenRouter@1',
  '@n8n/n8n-nodes-langchain.modelSelector@1']); // modelSelector: seen in the n8nio/n8n:2.43.0 image, 2026-12-20
// Not yet seen on the instance: checked at deploy (n8n rejects unknown versions).
const UNVERIFIED = new Set(['@n8n/n8n-nodes-langchain.lmChatDeepSeek@1', 'n8n-nodes-base.convertToFile@1.1', 'n8n-nodes-base.respondToWebhook@1.1']);

for (const dir of ['inventory', 'examples/minimal']) {
  test(`all workflows render for ${dir}`, async () => {
    const { inventory: inv, errors } = loadInventory(path.join(root, dir));
    assert.deepEqual(errors, []);
    const built = {};
    for (const f of fs.readdirSync(path.join(root, 'workflows')).filter((x) => /\.(mjs|json)$/.test(x))) {
      const wf = await loadSource(path.join(root, 'workflows', f), inv);
      if (!wf) continue;
      const r = renderWorkflow(wf, inv, f);
      assert.deepEqual(r.errors, [], f);
      built[f.replace(/\.(mjs|json)$/, '')] = r.workflow;
    }
    built['00-config'] = { nodes: [] };
    for (const [base, w] of Object.entries(built)) {
      for (const m of JSON.stringify(w).matchAll(/\{\{WF:([\w.-]+)\}\}/g)) assert.ok(built[m[1]], `${base} -> ${m[1]}`);
      assert.ok(!w.name || w.name.startsWith('HLA '), base);
      for (const n of w.nodes) {
        const k = `${n.type}@${n.typeVersion}`;
        assert.ok(KNOWN.has(k) || UNVERIFIED.has(k), `${base}: ${n.name} uses ${k}`);
      }
    }
  });
}

test('DeepSeek goes through OpenRouter only when the provider says via: openrouter', async () => {
  for (const [dir, type, cred] of [['inventory', '@n8n/n8n-nodes-langchain.lmChatOpenRouter', 'openRouterApi'], ['examples/minimal', '@n8n/n8n-nodes-langchain.lmChatDeepSeek', 'deepSeekApi']]) {
    const { inventory: inv } = loadInventory(path.join(root, dir));
    for (const f of ['20-investigate.mjs', '45-daily-trends.mjs']) {
      const w = renderWorkflow(await loadSource(path.join(root, 'workflows', f), inv), inv, f).workflow;
      const node = w.nodes.find((x) => /lmChat(OpenRouter|DeepSeek)$/.test(x.type));
      assert.equal(node.type, type, `${dir} ${f}`);
      assert.deepEqual(Object.keys(node.credentials), [cred]);
      assert.equal(node.credentials[cred].name, inv.global.credentials.deepseek);
      assert.equal(node.parameters.model, inv.global.models.providers.deepseek.model);
    }
  }
});

test('form triggers carry path as a top-level parameter (n8n refuses to publish them otherwise)', async () => {
  const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
  const w = renderWorkflow(await loadSource(path.join(root, 'workflows', '03-forms.mjs'), inv), inv, '03-forms.mjs').workflow;
  const forms = w.nodes.filter((x) => x.type === 'n8n-nodes-base.formTrigger');
  assert.deepEqual(forms.map((x) => x.parameters.path), ['hla-investigate', 'hla-resolve']);
  for (const f of forms) assert.equal((f.parameters.options || {}).path, undefined);
});

test('both Proxmox requests verify TLS unless explicitly disabled', async () => {
  const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
  for (const verify of [undefined, true, false]) {
    inv.global.endpoints.proxmox.verify_tls = verify;
    for (const file of ['30-tool-run.mjs', '50-inventory-sync.mjs']) {
      const w = await loadSource(path.join(root, 'workflows', file), inv);
      const request = w.nodes.find((n) => n.credentials?.httpHeaderAuth?.name === '{{CRED:proxmox}}');
      assert.equal(request.parameters.options.allowUnauthorizedCerts, verify === false, file);
    }
  }
});

test('inventory sets poll intervals and preserves workflow connections', async () => {
  const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
  inv.global.schedules = { telegram_poll_seconds: 20, kuma_poll_minutes: 4 };
  for (const [file, field, value] of [['02-telegram-poller.mjs', 'secondsInterval', 20], ['04-kuma-poller.mjs', 'minutesInterval', 4]]) {
    const w = await loadSource(path.join(root, 'workflows', file), inv);
    const trigger = w.nodes.find((n) => n.type.endsWith('.scheduleTrigger'));
    assert.equal(trigger.parameters.rule.interval[0][field], value);
    assert.ok(w.connections[trigger.name]);
  }
  // the long poll leaves about 4 s of the interval to save the offset, or the next poll gets the same updates again
  for (const [seconds, wait] of [[20, 6], [10, 6], [7, 3], [3, 1]]) {
    inv.global.schedules.telegram_poll_seconds = seconds;
    const w = await loadSource(path.join(root, 'workflows/02-telegram-poller.mjs'), inv);
    assert.match(w.nodes.find((n) => n.name === 'getUpdates').parameters.jsonBody, new RegExp(`timeout: ${wait},`), `${seconds} s`);
  }
});
