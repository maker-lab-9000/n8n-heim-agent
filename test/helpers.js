// Shared fixture: a tiny but complete inventory source, mutated per test.
'use strict';

function baseSource() {
  return {
    global: {
      environment: { name: 'lab', hypervisor: 'pve', timezone: 'UTC', summary: 'tiny lab' },
      endpoints: { prometheus: 'http://prom:9090', loki: 'http://loki:3100' },
      credentials: { postgres: 'pg', telegram: 'tg' },
      telegram: { chat_id: 1, allowed_user_ids: [1] },
      models: { investigator: { chain: ['claude'] }, daily_analyst: { chain: ['claude'] } },
      budgets: {},
    },
    entities: [
      { id: 'pve', kind: 'node', network: { ip: '10.0.0.2' }, storage: ['ssd'],
        observability: { prometheus: [{ job: 'node', instance: '10.0.0.2:9100' }], pve_id: 'node/pve' } },
      { id: 'ssd', kind: 'storage', parent: 'pve' },
      { id: 'hdd', kind: 'storage', parent: 'pve' },
      { id: 'vm1', kind: 'vm', parent: 'pve', vmid: 100, network: { ip: '10.0.0.10' }, storage: ['ssd'],
        capabilities: ['docker'],
        observability: { prometheus: [{ job: 'vm1-node', instance: '10.0.0.10:9100' }], pve_id: 'qemu/100', loki: '{host="vm1"}' } },
      { id: 'ct1', kind: 'lxc', parent: 'pve', vmid: 110, network: { ip: '10.0.0.11' }, storage: ['hdd'],
        observability: { pve_id: 'lxc/110', kuma: ['CT1 web'] } },
      { id: 'db', kind: 'service', runtime: 'docker', parent: 'vm1', observability: { cadvisor_name: 'db' } },
      { id: 'app', kind: 'service', runtime: 'docker', parent: 'vm1', depends_on: ['db'], storage: ['hdd'],
        knowledge: ['app'], observability: { cadvisor_name: 'app', kuma: ['App'] } },
    ],
    policies: { defaults: { mode: 'on_demand' }, rules: [{ match: { host: 'ct1' }, mode: 'automatic' }] },
    qids: {
      categories: { cpu: ['cpu_busy'], disk: ['fs_used'], availability: ['vm_down', 'uptime_down'] },
      prefix_categories: [{ prefix: 'container_', category: 'container' }],
      names: { fs_used: '{device} {mountpoint}', 'container_*': '{name}' },
      host_overrides: { 'container_*': 'vm1' },
      pve_identity: ['pve_*'],
    },
    runbooks: [{ id: 'cpu', categories: ['cpu'], baseline: [{ tool: 'prometheus', function: 'cpu_pressure' }] }],
    tools: [{ tool: 'prometheus', functions: { cpu_pressure: { description: 'cpu', query: 'x' } } }],
    knowledge: { app: 'App facts.' },
    prompts: { investigator: 'You are...' },
    queries: { window: { days: 3, step: '3h' }, queries: [] },
  };
}

module.exports = { baseSource };
