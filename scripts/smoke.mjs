// make smoke (LAN, after make deploy APPLY=1 ACTIVATE=1): fire and resolve a test alert through the
// real webhook and check HLA 10 ran. Needs N8N_URL, N8N_API_KEY and SMOKE_WEBHOOK_AUTH
// (the full Authorization header value of the "alertmanager_webhook" credential, e.g. "Bearer x").
import path from 'node:path';
import fs from 'node:fs';
import { loadEnv } from './deploy.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
loadEnv(path.join(ROOT, '.env'));
const { N8N_URL, N8N_API_KEY, SMOKE_WEBHOOK_AUTH } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p) {
  const r = await fetch(`${N8N_URL}/api/v1${p}`, { headers: { 'X-N8N-API-KEY': N8N_API_KEY, accept: 'application/json' } });
  if (!r.ok) throw new Error(`GET ${p}: HTTP ${r.status}`);
  return r.json();
}

async function lastExecution(wfId, after) {
  for (let i = 0; i < 20; i++) {
    const d = await api(`/executions?workflowId=${wfId}&limit=5`);
    const e = (d.data || []).find((x) => Date.parse(x.startedAt) >= after);
    if (e && e.finished !== undefined && e.stoppedAt) return e;
    await sleep(1500);
  }
  return null;
}

async function send(status) {
  const body = { receiver: 'n8n', status, groupKey: 'smoke', alerts: [{ status, fingerprint: 'hla-smoke',
    labels: { alertname: 'HlaSmokeTest', qid: 'test', instance: 'smoke', severity: 'warning' },
    annotations: { summary: 'HLA smoke test (safe to ignore)' }, startsAt: new Date().toISOString(), endsAt: status === 'resolved' ? new Date().toISOString() : '0001-01-01T00:00:00Z' }] };
  const r = await fetch(`${N8N_URL}/webhook/hla-alertmanager`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: SMOKE_WEBHOOK_AUTH }, body: JSON.stringify(body) });
  return r.status;
}

async function main() {
  if (!N8N_URL || !N8N_API_KEY || !SMOKE_WEBHOOK_AUTH) throw new Error('set N8N_URL, N8N_API_KEY and SMOKE_WEBHOOK_AUTH in .env');
  const idsFile = path.join(ROOT, 'dist', 'ids.json');
  if (!fs.existsSync(idsFile)) throw new Error('dist/ids.json missing: run make deploy APPLY=1 first');
  const ids = JSON.parse(fs.readFileSync(idsFile, 'utf8'));
  const unauth = await fetch(`${N8N_URL}/webhook/hla-alertmanager`, { method: 'POST', body: '{}' });
  console.log(`${unauth.status === 403 || unauth.status === 401 ? '✔' : '✖'} webhook rejects requests without auth (HTTP ${unauth.status})`);
  let ok = unauth.status === 401 || unauth.status === 403;
  for (const status of ['firing', 'resolved']) {
    const t = Date.now() - 1000;
    const code = await send(status);
    const e = code === 200 ? await lastExecution(ids['10-incident-manager'], t) : null;
    const good = code === 200 && e && e.status === 'success';
    ok = ok && good;
    console.log(`${good ? '✔' : '✖'} ${status}: webhook HTTP ${code}, HLA 10 ${e ? e.status : 'did not run'}`);
  }
  console.log(ok ? '\nOK. The test alert uses qid "test" (disabled in policies.yaml): it is recorded, no Telegram card. Send /status to the bot to check Telegram.' : '\nSmoke test FAILED: open the executions in n8n.');
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error('error:', e.message); process.exit(1); });
