// make deploy: push dist/workflows/*.json to n8n through the public API.
//   default      dry run: read-only, prints the plan (create/update, missing credentials)
//   --apply      create/update workflows (only names starting with "HLA "), resolve
//                {{WF:basename}} to workflow ids and credential names to ids
//                and publish sub-workflows and the error handler (n8n 2.x runs only published
//                ones; they start nothing by themselves), callees first
//   --activate   also publish workflows that have a trigger (webhook/schedule/form); one that is
//                already active is republished on every --apply so the new version goes live
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PREFIX = 'HLA ';
const API_FIELDS = ['name', 'nodes', 'connections', 'settings'];
const SETTINGS = ['saveExecutionProgress', 'saveManualExecutions', 'saveDataErrorExecution', 'saveDataSuccessExecution', 'executionTimeout', 'errorWorkflow', 'timezone', 'executionOrder', 'callerPolicy'];
const ACTIVATABLE = /\.(webhook|scheduleTrigger|formTrigger|telegramTrigger)$/;
const LIBRARY_TRIGGER = /\.(executeWorkflowTrigger|errorTrigger)$/;
const ACTIVATABLE_WF = (wf) => wf.nodes.some((n) => ACTIVATABLE.test(n.type));
/** Sub-workflows and error handlers: they run only when called, so they are always published. */
export const isLibrary = (wf) => !ACTIVATABLE_WF(wf) && wf.nodes.some((n) => LIBRARY_TRIGGER.test(n.type));
const refRe = () => /\{\{WF:([\w.-]+)\}\}/g;
/** Publish this workflow now? One with a trigger: when asked to, or when it already is. A library: always, unless
 *  it calls a workflow that stays unpublished (HLA 05 -> HLA 45 without --activate), which n8n refuses. */
export function shouldPublish(wf, { activate, active, calleePublished }) {
  if (ACTIVATABLE_WF(wf)) return Boolean(activate || active);
  return isLibrary(wf) && Array.from(JSON.stringify(wf.nodes).matchAll(refRe()), (m) => m[1]).every(calleePublished);
}
export function errorWorkflowOf(wf) {
  const m = /^\{\{WF:([\w.-]+)\}\}$/.exec((wf.settings || {}).errorWorkflow || '');
  return m ? m[1] : null;
}
/** Callees before callers, and the error workflow before what uses it, except the workflows the error
 *  workflow itself calls (they are updated again once it is published). */
export function deployOrder(byBase) {
  const deps = {};
  for (const [base, wf] of Object.entries(byBase)) {
    const s = JSON.stringify(wf.nodes);
    deps[base] = new Set(Array.from(s.matchAll(refRe()), (m) => m[1]).filter((d) => d !== base && byBase[d]));
  }
  const reach = (b, seen = new Set()) => { for (const d of deps[b]) if (!seen.has(d)) { seen.add(d); reach(d, seen); } return seen; };
  for (const [base, wf] of Object.entries(byBase)) {
    const e = errorWorkflowOf(wf);
    if (e && e !== base && byBase[e] && !reach(e).has(base)) deps[base].add(e);
  }
  const out = [];
  const state = {};
  const visit = (b, trail) => {
    if (state[b] === 2) return;
    if (state[b] === 1) throw new Error(`workflow call cycle: ${trail.concat(b).join(' -> ')}`);
    state[b] = 1;
    for (const d of Array.from(deps[b]).sort()) visit(d, trail.concat(b));
    state[b] = 2;
    out.push(b);
  };
  Object.keys(byBase).sort().forEach((b) => visit(b, []));
  return out;
}

export function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*[=:]\s*"?(.*?)"?\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

async function api(method, p, body) {
  const r = await fetch(process.env.N8N_URL.replace(/\/$/, '') + '/api/v1' + p, {
    method, headers: { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: HTTP ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** n8n publishes in the background: a workflow just activated can still count as unpublished for a moment.
 *  Repeats the call while n8n refuses it for that reason (30 s by default); any other error is thrown at once. */
export async function waitPublished(call, { tries = 31, delayMs = 1000 } = {}) {
  for (let i = 1; ; i++) {
    try { return await call(); } catch (e) {
      if (i >= tries || !/no published version|not published/i.test(e.message)) throw e;
      await new Promise((done) => setTimeout(done, delayMs));
    }
  }
}

/** Publish the current version (n8n 2.x keeps running the last published one until then). */
async function publish(id) {
  await waitPublished(() => api('POST', `/workflows/${id}/activate`));
  let w = await api('GET', `/workflows/${id}`);
  if (w.activeVersionId && w.versionId && w.activeVersionId !== w.versionId) {
    await api('POST', `/workflows/${id}/deactivate`);
    await waitPublished(() => api('POST', `/workflows/${id}/activate`));
    w = await api('GET', `/workflows/${id}`);
    if (w.activeVersionId && w.activeVersionId !== w.versionId) throw new Error(`workflow ${id}: published ${w.activeVersionId}, current ${w.versionId}`);
  }
}

async function listAll(p) {
  const out = [];
  let cursor;
  do {
    const d = await api('GET', `${p}?limit=250${cursor ? `&cursor=${cursor}` : ''}`);
    out.push(...(d.data || []));
    cursor = d.nextCursor;
  } while (cursor);
  return out;
}

/** Resolve credentials and workflow references; pure (tested). */
export function prepare(wf, { credsByName, idsByBase }) {
  const missing = [];
  const unresolved = [];
  const body = {};
  for (const k of API_FIELDS) if (wf[k] !== undefined) body[k] = JSON.parse(JSON.stringify(wf[k]));
  body.settings = Object.fromEntries(Object.entries(body.settings || {}).filter(([k]) => SETTINGS.includes(k)));
  for (const n of body.nodes) {
    for (const [type, ref] of Object.entries(n.credentials || {})) {
      const c = credsByName[ref.name];
      if (!c) missing.push(`${ref.name} (${type})`);
      else if (c.type !== type) missing.push(`${ref.name}: is ${c.type}, node needs ${type}`);
      else n.credentials[type] = { id: c.id, name: c.name };
    }
  }
  const s = JSON.stringify(body).replace(/\{\{WF:([\w.-]+)\}\}/g, (all, base) => {
    if (idsByBase[base]) return idsByBase[base];
    unresolved.push(base);
    return all;
  });
  return { body: JSON.parse(s), missing: Array.from(new Set(missing)), unresolved };
}

async function main() {
  loadEnv(path.join(ROOT, '.env'));
  const apply = process.argv.includes('--apply');
  const activate = process.argv.includes('--activate');
  if (!process.env.N8N_URL || !process.env.N8N_API_KEY) throw new Error('N8N_URL and N8N_API_KEY must be set (.env)');
  const dist = path.join(ROOT, 'dist', 'workflows');
  if (!fs.existsSync(dist)) throw new Error('run make build first');
  const files = fs.readdirSync(dist).filter((f) => f.endsWith('.json')).sort();
  const wfs = files.map((f) => ({ base: f.replace(/\.json$/, ''), wf: JSON.parse(fs.readFileSync(path.join(dist, f), 'utf8')) }));
  for (const { wf } of wfs) if (!wf.name.startsWith(PREFIX)) throw new Error(`refusing to deploy "${wf.name}": names must start with "${PREFIX}"`);

  const remote = await listAll('/workflows');
  const remoteByName = {};
  for (const w of remote) (remoteByName[w.name] = remoteByName[w.name] || []).push(w);
  const creds = await listAll('/credentials');
  const credsByName = Object.fromEntries(creds.map((c) => [c.name, c]));

  const idsByBase = {};
  let problems = 0;
  for (const { base, wf } of wfs) {
    const hits = remoteByName[wf.name] || [];
    if (hits.length > 1) { console.log(`✖ ${wf.name}: ${hits.length} workflows have this name; rename duplicates in n8n first`); problems++; }
    if (hits.length === 1) idsByBase[base] = hits[0].id;
  }
  const allMissing = new Set();
  for (const { base, wf } of wfs) {
    const { missing } = prepare(wf, { credsByName, idsByBase: new Proxy({}, { get: () => 'x' }) });
    missing.forEach((m) => allMissing.add(m));
    console.log(`${idsByBase[base] ? 'update' : 'create'}  ${wf.name}${idsByBase[base] ? ` (${idsByBase[base]})` : ''}${missing.length ? `  — missing credentials: ${missing.join(', ')}` : ''}`);
  }
  if (allMissing.size) { console.log(`\nCreate these credentials in n8n (names from inventory/global.yaml):\n  - ${Array.from(allMissing).join('\n  - ')}`); problems++; }
  if (!apply) { console.log(`\nDry run${problems ? ' (problems above)' : ''}. Re-run with --apply to write.`); return; }
  if (problems) throw new Error('fix the problems above before --apply');

  // pass 1: create what does not exist (ids needed for cross references)
  for (const { base, wf } of wfs) {
    if (idsByBase[base]) continue;
    const { body } = prepare(wf, { credsByName, idsByBase: new Proxy({}, { get: () => 'pending' }) });
    const created = await api('POST', '/workflows', body);
    idsByBase[base] = created.id;
    console.log(`created ${wf.name} -> ${created.id}`);
  }
  // pass 2: update in dependency order. n8n 2.x runs only PUBLISHED sub-workflows and error workflows, and
  // refuses an errorWorkflow that is not published yet: publish callees first, set errorWorkflow once its
  // target is published (a second update for the few updated before it).
  const remoteActive = new Set(remote.filter((w) => w.active).map((w) => w.id));
  const published = new Set();
  const later = [];
  const put = async (base, wf, withErrorWf) => {
    const { body, unresolved } = prepare(wf, { credsByName, idsByBase });
    if (unresolved.length) throw new Error(`${wf.name}: unresolved {{WF:${unresolved.join(', ')}}}`);
    if (!withErrorWf) delete body.settings.errorWorkflow;
    await waitPublished(() => api('PUT', `/workflows/${idsByBase[base]}`, body));
  };
  const byBase = Object.fromEntries(wfs.map((x) => [x.base, x.wf]));
  for (const base of deployOrder(byBase)) {
    const wf = byBase[base];
    const target = errorWorkflowOf(wf);
    const errOk = !target || target === base || published.has(target) || remoteActive.has(idsByBase[target]);
    await put(base, wf, errOk && target !== base);
    if (target && !errOk) later.push(base);
    const id = idsByBase[base];
    const pub = shouldPublish(wf, { activate, active: remoteActive.has(id), calleePublished: (b) => b === base || published.has(b) || remoteActive.has(idsByBase[b]) });
    if (pub) { await publish(id); published.add(base); }
    console.log(`updated ${wf.name}${pub ? ' (published)' : ''}`);
  }
  for (const base of later) {
    await put(base, byBase[base], true);
    if (published.has(base)) await publish(idsByBase[base]);
    console.log(`updated ${byBase[base].name} (error workflow set)`);
  }
  fs.writeFileSync(path.join(ROOT, 'dist', 'ids.json'), JSON.stringify(idsByBase, null, 2));
}

if (import.meta.filename === process.argv[1]) main().catch((e) => { console.error('error:', e.message); process.exit(1); });
