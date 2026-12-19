// make integration: deploy the built workflows to a throwaway n8n (test/integration/compose.yaml) and
// run the smoke test against it. Steps: set up the n8n owner and an API key, apply sql/ to the agent
// database, create the credentials the workflows name, deploy twice (create, then update), publish the
// Alertmanager webhook, run scripts/smoke.mjs, then check what HLA 10 wrote to the database.
// Nothing here touches .env or a real n8n: N8N_URL and N8N_API_KEY are set for the child processes.
// Not covered (see AGENTS.md, Validation): investigations and their tools, Telegram, schedules and forms.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const ROOT = path.resolve(import.meta.dirname, '..');
const N8N = `http://127.0.0.1:${process.env.HLA_IT_N8N_PORT || 15678}`;
const PG = `postgres://agent:t@127.0.0.1:${process.env.HLA_IT_PG_PORT || 15432}/homelab_agent`;
const OWNER = { email: 'ci@example.com', firstName: 'CI', lastName: 'Integration', password: 'Integration-test-1' };
const WEBHOOK_AUTH = 'Bearer integration-test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
// in GitHub Actions a failure is also an annotation, readable on the run page without the log
const annotate = (msg) => { if (process.env.GITHUB_ACTIONS) console.log(`::error title=make integration::${msg.replace(/\n/g, ' ')}`); };
const check = (ok, what) => { console.log(`${ok ? '✔' : '✖'} ${what}`); if (!ok) { failed++; annotate(what); } };

async function req(method, p, { body, cookie, key } = {}) {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (key) headers['X-N8N-API-KEY'] = key;
  // a slow runner can drop a connection while n8n is still settling: retry network errors, not HTTP errors
  let r;
  for (let i = 1; ; i++) {
    try { r = await fetch(N8N + p, { method, headers, body: body ? JSON.stringify(body) : undefined }); break; } catch (e) {
      const why = `${method} ${p}: ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}`;
      if (i >= 5) throw new Error(why, { cause: e });
      console.log(`  retry ${i}: ${why}`);
      await sleep(2000);
    }
  }
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${method} ${p}: HTTP ${r.status} ${text.slice(0, 300)}`), { status: r.status });
  return { json: text ? JSON.parse(text) : {}, headers: r.headers };
}

async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${N8N}/healthz/readiness`)).ok) return; } catch { /* not listening yet */ }
    await sleep(1000);
  }
  throw new Error(`n8n at ${N8N} not ready after 120 s`);
}

/** Owner account, a session and an API key with every scope this n8n offers. */
async function apiKey() {
  // 400 when a retried setup finds the owner already made: the login below shows whether it is ours
  await req('POST', '/rest/owner/setup', { body: OWNER }).catch((e) => { if (e.status !== 400) throw e; });
  const login = await req('POST', '/rest/login', { body: { emailOrLdapLoginId: OWNER.email, password: OWNER.password } });
  const cookie = (login.headers.getSetCookie() || []).map((c) => c.split(';')[0]).join('; ');
  const scopes = (await req('GET', '/rest/api-keys/scopes', { cookie })).json.data;
  const key = (await req('POST', '/rest/api-keys', { cookie, body: { label: 'integration', scopes, expiresAt: null } })).json.data;
  return key.rawApiKey || key.apiKey;
}

async function migrate() {
  const c = new pg.Client({ connectionString: PG });
  await c.connect();
  try {
    for (const f of fs.readdirSync(path.join(ROOT, 'sql')).filter((x) => x.endsWith('.sql')).sort()) {
      await c.query(fs.readFileSync(path.join(ROOT, 'sql', f), 'utf8'));
    }
  } finally { await c.end(); }
}

/** Every credential the built workflows name, with test values (the hosts are unreachable on purpose). */
function credentials() {
  const data = {
    postgres: { host: 'postgres', port: 5432, database: 'homelab_agent', user: 'agent', password: 't', ssl: 'disable' },
    httpHeaderAuth: { name: 'Authorization', value: WEBHOOK_AUTH },
    httpBasicAuth: { user: 'integration', password: 'integration' },
    anthropicApi: { apiKey: 'integration-test' },
    deepSeekApi: { apiKey: 'integration-test' },
    openAiApi: { apiKey: 'integration-test', url: 'http://127.0.0.1:9/v1' },
    openRouterApi: { apiKey: 'integration-test' },
  };
  const out = new Map();
  const dir = path.join(ROOT, 'dist', 'workflows');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    for (const n of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).nodes) {
      for (const [type, ref] of Object.entries(n.credentials || {})) {
        if (!data[type]) throw new Error(`no test data for credential type ${type} (${ref.name})`);
        out.set(ref.name, { name: ref.name, type, data: data[type] });
      }
    }
  }
  return Array.from(out.values());
}

function run(script, args, key) {
  const env = { ...process.env, N8N_URL: N8N, N8N_API_KEY: key, SMOKE_WEBHOOK_AUTH: WEBHOOK_AUTH };
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { env, encoding: 'utf8' });
  process.stdout.write(r.stdout.split('\n').map((l) => (l ? `    ${l}` : l)).join('\n'));
  process.stderr.write(r.stderr);
  if (r.status !== 0) annotate(`${script}: ${(r.stderr + r.stdout).split('\n').filter((l) => /✖|error/i.test(l)).slice(0, 5).join(' | ')}`);
  return r.status === 0;
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'workflows'))) throw new Error('run make build first');
  await ready();
  const key = await apiKey();
  check(true, 'n8n owner and API key');
  await migrate();
  check(true, 'sql/ applied to the agent database');
  const creds = credentials();
  for (const c of creds) await req('POST', '/api/v1/credentials', { key, body: c });
  check(true, `${creds.length} credentials created`);

  check(run('deploy.mjs', ['--apply'], key), 'deploy --apply: workflows created');
  check(run('deploy.mjs', ['--apply'], key), 'deploy --apply again: workflows updated in place');
  const built = fs.readdirSync(path.join(ROOT, 'dist', 'workflows')).filter((x) => x.endsWith('.json')).length;
  const remote = (await req('GET', '/api/v1/workflows?limit=250', { key })).json.data;
  check(remote.length === built, `n8n holds ${remote.length} workflows, ${built} built (no duplicates)`);

  // publish only the webhook: the schedules would poll Telegram and the example hosts every few minutes
  const ids = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'ids.json'), 'utf8'));
  const intake = Object.keys(ids).find((b) => b.startsWith('01-'));
  await req('POST', `/api/v1/workflows/${ids[intake]}/activate`, { key });
  // n8n registers the webhook a moment after activation (seconds on a slow runner): 404 until then
  let code = 404;
  for (let i = 0; i < 60 && code === 404; i++) {
    code = (await fetch(`${N8N}/webhook/hla-alertmanager`, { method: 'POST', body: '{}' }).catch(() => ({ status: 404 }))).status;
    if (code === 404) await sleep(1000);
  }
  check(code !== 404, `published ${intake}, webhook registered (HTTP ${code} without auth)`);

  check(run('smoke.mjs', [], key), 'smoke test: webhook -> HLA 10, firing and resolved');

  const c = new pg.Client({ connectionString: PG });
  await c.connect();
  try {
    // the agent computes its own fingerprint (lib/fingerprint.js); look the alert up by name
    const a = (await c.query("SELECT status, incident_id FROM alerts WHERE alertname = 'HlaSmokeTest'")).rows[0];
    check(a && a.status === 'resolved', `the smoke alert is stored as resolved (${a ? a.status : 'missing'})`);
    // qid "test" is disabled in policies.yaml: recorded, but no incident and so no Telegram card
    check(a && a.incident_id === null, 'no incident opened for a disabled rule');
  } finally { await c.end(); }

  console.log(failed ? `\nIntegration test FAILED (${failed}).` : '\nIntegration test OK.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('error:', e.message); annotate(e.message); process.exit(1); });
