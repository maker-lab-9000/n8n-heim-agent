// Runs only with AGENT_DB_URL pointing at a throwaway database: make test-db
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
const root = path.resolve(import.meta.dirname, '..');
const url = process.env.AGENT_DB_URL;
const skip = !url && 'AGENT_DB_URL not set';

test('migrations apply twice; incident functions round-trip', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    for (let i = 0; i < 2; i++) for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, mutes RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const now = new Date().toISOString();
    const alert = { fingerprint: 'vm1|cpu_busy|', host: 'vm1', qid: 'cpu_busy', name: '', category: 'cpu', severity: 'warning', status: 'firing', source: 'alertmanager', labels: { a: '1' }, starts_at: now };
    const ops = { incidents_new: [{ ref: 'new1', title: 'CPU', category: 'cpu', severity: 'warning', hosts: ['vm1'], services: [], mode: 'on_demand', opened_at: now, last_alert_at: now }],
      incidents_update: [], alerts: [Object.assign({ incident: 'new1' }, alert)], events: [{ fingerprint: alert.fingerprint, incident: 'new1', event: 'firing', severity: 'warning' }] };
    let r = (await c.query('SELECT agent_apply_alerts($1::jsonb) AS r', [JSON.stringify(ops)])).rows[0].r;
    assert.equal(r.refs.new1.code, 'INC-0001');
    // replaying the same batch (a concurrent duplicate) merges instead of opening INC-0002
    r = (await c.query('SELECT agent_apply_alerts($1::jsonb) AS r', [JSON.stringify(ops)])).rows[0].r;
    assert.deepEqual(r.refs.new1, { id: 1, code: 'INC-0001', merged: true });
    let s = (await c.query('SELECT agent_alert_state($1::jsonb) AS s', [JSON.stringify(['vm1|cpu_busy|'])])).rows[0].s;
    assert.deepEqual(s.incidents.map((i) => [i.code, i.fingerprints, i.hosts]), [['INC-0001', ['vm1|cpu_busy|'], ['vm1']]]);
    assert.deepEqual(s.alerts['vm1|cpu_busy|'], { status: 'firing', incident_id: 1, severity: 'warning' });
    // resolve + recover
    await c.query('SELECT agent_apply_alerts($1::jsonb)', [JSON.stringify({ incidents_update: [{ id: 1, status: 'recovered', recovered_at: now }], alerts: [Object.assign({}, alert, { status: 'resolved', incident: 1 })], events: [{ fingerprint: alert.fingerprint, incident: 1, event: 'resolved' }] })]);
    const row = (await c.query("SELECT i.status, a.status AS astatus, a.incident_id, a.resolved_at IS NOT NULL AS res FROM incidents i JOIN alerts a ON a.incident_id = i.id")).rows[0];
    assert.deepEqual(row, { status: 'recovered', astatus: 'resolved', incident_id: '1', res: true });
    assert.equal((await c.query('SELECT count(*)::int AS n FROM alert_events')).rows[0].n, 3);
    s = (await c.query('SELECT agent_alert_state($1::jsonb) AS s', ['[]'])).rows[0].s;
    assert.equal(s.incidents[0].status, 'recovered');
  } finally { await c.end(); }
});

test('investigation lifecycle: ad-hoc start, duplicate, queue, finish hands over the queue', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const q = async (fn, p) => (await c.query(`SELECT ${fn}($1::jsonb) AS r`, [JSON.stringify(p)])).rows[0].r;
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, investigations, feedback RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const a = await q('agent_start_investigation', { trigger: 'telegram', title: 'Manual: wiki', hosts: ['worker-vm'], services: ['wiki'], max_concurrent: 1 });
    assert.deepEqual([a.status, a.investigation_id, a.incident.code, a.incident.status, a.incident.source], ['running', 1, 'INC-0001', 'investigating', 'manual']);
    const dup = await q('agent_start_investigation', { incident_code: 'inc-0001', max_concurrent: 1 });
    assert.equal(dup.status, 'duplicate');
    assert.equal((await q('agent_start_investigation', { incident_code: 'INC-9999' })).status, 'unknown_incident');
    const b = await q('agent_start_investigation', { title: 'Manual: resolver', hosts: ['resolver'], max_concurrent: 1 });
    assert.equal(b.status, 'queued');
    const fin = await q('agent_finish_investigation', { investigation_id: 1, status: 'done', model: 'claude', root_cause: 'db', confidence: 'high',
      tooling_feedback: [{ tool: 'loki.x', suggestion: 'y' }], usage: [{ provider: 'anthropic', model: 'claude', input_tokens: 10, output_tokens: 5, ok: true }] });
    assert.equal(fin.incident.status, 'diagnosed');
    assert.deepEqual(fin.next, { investigation_id: 2, incident_id: 2 });
    await c.query("UPDATE investigations SET report_md = '## Summary\nold' WHERE id = 1");
    assert.equal(a.previous, null);
    const deep = await q('agent_start_investigation', { incident_code: 'INC-0001', trigger: 'deeper', max_concurrent: 5 });
    assert.deepEqual([deep.previous.root_cause, deep.previous.report_md], ['db', '## Summary\nold']);
    await q('agent_finish_investigation', { investigation_id: deep.investigation_id, status: 'failed' });
    // a queued deeper run is resumed with trigger "queued": it still gets the whole previous report, the last complete one
    await c.query("UPDATE investigations SET report_md = '## Summary\n' || repeat('x', 9000) || 'END' WHERE id = 1");
    await c.query("INSERT INTO investigations (incident_id, trigger, status, report_md) VALUES (1, 'telegram', 'incomplete', 'no analysis')");
    const dq = await q('agent_start_investigation', { incident_code: 'INC-0001', trigger: 'deeper', max_concurrent: 0 });
    assert.equal(dq.status, 'queued');
    const dr = await q('agent_start_investigation', { investigation_id: dq.investigation_id, trigger: 'queued', max_concurrent: 5 });
    assert.deepEqual([dr.status, dr.previous.model], ['running', 'claude']);
    assert.match(dr.previous.report_md, /END$/);
    assert.deepEqual((await q('agent_command', { type: 'choose_deeper', ref: 'inc-0001' })), { code: 'INC-0001', previous: { model: 'claude', confidence: 'high' } });
    assert.match((await q('agent_command', { type: 'choose_deeper', ref: 'INC-9999' })).error, /unknown incident/);
    await c.query('DELETE FROM investigations WHERE id > $1', [deep.investigation_id]);
    const resumed = await q('agent_start_investigation', { investigation_id: 2, max_concurrent: 1 });
    assert.deepEqual([resumed.status, resumed.incident.code], ['running', 'INC-0002']);
    // history: a resolved incident on the same host with feedback is returned
    await c.query("UPDATE incidents SET status = 'resolved' WHERE id = 1");
    await c.query("INSERT INTO feedback (incident_id, actual_root_cause, resolution) VALUES (1, 'disk', 'cleaned')");
    const h = await q('agent_start_investigation', { title: 'again', hosts: ['worker-vm'], max_concurrent: 5 });
    assert.deepEqual(h.history.map((x) => [x.code, x.actual_root_cause, x.agent_root_cause]), [['INC-0001', 'disk', 'db']]);
    // stale running investigations are failed
    await c.query("UPDATE investigations SET started_at = now() - interval '1 hour' WHERE status = 'running'");
    await q('agent_start_investigation', { title: 'z', hosts: ['web'], max_concurrent: 1, stale_minutes: 15 });
    assert.equal((await c.query("SELECT count(*)::int AS n FROM investigations WHERE status = 'failed'")).rows[0].n, 3); // 2 stale + the deeper one
  } finally { await c.end(); }
});

test('commands and feedback dialog round-trip', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const q = async (fn, p) => (await c.query(`SELECT ${fn}($1::jsonb) AS r`, [JSON.stringify(p)])).rows[0].r;
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, investigations, feedback, mutes, kv RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    await c.query("INSERT INTO incidents (title, hosts, severity) VALUES ('Disk full', '{web}', 'critical')");
    await c.query("INSERT INTO alerts (fingerprint, host, qid, incident_id, summary) VALUES ('web|fs_used|/', 'web', 'fs_used', 1, 'disk 95%')");
    let r = await q('agent_command', { type: 'status' });
    assert.deepEqual([r.incidents.length, Number(r.firing)], [1, 1]);
    r = await q('agent_command', { type: 'mute', ref: 'inc-0001', duration: '24h' });
    assert.deepEqual([r.muted, r.code, r.card.code], [1, 'INC-0001', 'INC-0001']);
    assert.equal((await q('agent_command', { type: 'alerts' })).alerts[0].muted, true);
    const u = await q('agent_command', { type: 'unmute', ref: 'INC-0001' });
    assert.deepEqual([u.unmuted, u.code, u.card.muted_until], [1, 'INC-0001', null]);
    assert.match((await q('agent_command', { type: 'mute', ref: 'INC-0404' })).error, /unknown incident/);
    assert.equal((await q('agent_command', { type: 'history', ref: 'web' })).incidents[0].code, 'INC-0001');
    const all = (await q('agent_command', { type: 'history', ref: null })).incidents;
    assert.ok(all.length >= 1 && all[0].severity && Array.isArray(all[0].hosts), 'bare /history: every host, with severity and hosts');
    // dialog
    let l = await q('agent_feedback_load', { chat_id: 7, ref: 'INC-0001' });
    assert.deepEqual([l.dialog, l.incident.code, l.incident.fingerprints], [null, 'INC-0001', ['web|fs_used|/']]);
    await q('agent_feedback_save', { chat_id: 7, dialog: { incident_id: 1, code: 'INC-0001', step: 'text', answers: { false_positive: true } } });
    l = await q('agent_feedback_load', { chat_id: 7 });
    assert.deepEqual([l.dialog.step, l.incident.code], ['text', 'INC-0001']);
    r = await q('agent_feedback_save', { chat_id: 7, dialog: null, user_id: '5', save: { incident_id: 1, false_positive: true, status: 'resolved', mute_days: 90 } });
    assert.equal(r.muted, 1);
    l = await q('agent_feedback_load', { chat_id: 7 });
    assert.equal(l.dialog, null);
    const row = (await c.query("SELECT i.status, f.false_positive, m.until > now() + interval '89 days' AS long FROM incidents i JOIN feedback f ON f.incident_id = i.id JOIN mutes m ON true")).rows[0];
    assert.deepEqual(row, { status: 'resolved', false_positive: true, long: true });
  } finally { await c.end(); }
});

test('tool runner SQL: the budget query counts agent steps and finds a repeat logged by log-step.sql', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const sql = (f) => fs.readFileSync(path.join(root, 'workflows/code/30-tool-run', f), 'utf8');
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, investigations, feedback RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const id = (await c.query('SELECT agent_start_investigation($1::jsonb) AS r', [JSON.stringify({ title: 'Manual: ha', hosts: ['iot-hub'], max_concurrent: 1 })])).rows[0].r.investigation_id;
    // the args object exactly as Summarize builds it and as the Budget node builds it
    const args = (at) => ({ range: null, query: null, at, args: null });
    const log = (phase, at, ok = true) => c.query(sql('log-step.sql'), [JSON.stringify({ investigation_id: id, phase, tool: 'loki', function: 'logs_around', target: 'iot-hub', args: args(at), ok, result: 'x', evidence_url: null, duration_ms: 1 })]);
    const budget = async (at, target = 'iot-hub') => (await c.query(sql('budget.sql'), [JSON.stringify({ id, tool: 'loki', function: 'logs_around', target, args: args(at) })])).rows[0];
    await log('baseline', null);
    await log('agent', '2026-12-09T13:30:00Z');
    await log('agent', '2026-12-09T13:28:00Z', false);
    assert.deepEqual(await budget('2026-12-09T13:00:00Z'), { used: 2, same_seq: null });
    assert.deepEqual(await budget('2026-12-09T13:30:00Z'), { used: 2, same_seq: 2 });
    assert.deepEqual(await budget('2026-12-09T13:30:00Z', ''), { used: 2, same_seq: 2 }); // no target given: the default target
    assert.equal((await budget('2026-12-09T13:28:00Z')).same_seq, null); // a failed call may be retried
    assert.deepEqual((await c.query(sql('budget.sql'), [JSON.stringify({ id: 0, tool: 'loki', function: 'x', target: '', args: args(null) })])).rows[0], { used: 0, same_seq: null });
  } finally { await c.end(); }
});

test('model usage from executions: rows per node, idempotent, investigation tokens, cost and answering model', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const q = async (fn, p) => (await c.query(`SELECT ${fn}($1::jsonb) AS r`, [JSON.stringify(p)])).rows[0].r;
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query("TRUNCATE incidents, alerts, alert_events, investigations, feedback, model_usage, trend_runs RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART; DELETE FROM kv WHERE key = 'usage_watermark'");
    await q('agent_start_investigation', { trigger: 'telegram', title: 'Manual: web', hosts: ['web'], max_concurrent: 2 });
    await q('agent_start_investigation', { trigger: 'telegram', title: 'Manual: batch', hosts: ['batch'], max_concurrent: 2 });
    await q('agent_finish_investigation', { investigation_id: 1, status: 'done', model: 'deepseek/x → claude-y', usage: [] });
    await q('agent_finish_investigation', { investigation_id: 2, status: 'done', model: 'deepseek/x → claude-y (written without tools: max iterations)', usage: [] });
    const rows = [{ node: 'DeepSeek', provider: 'deepseek', model: 'deepseek/x', calls: 8, input_tokens: 1000, output_tokens: 200, duration_ms: 5000, cost: 0.0002, ok: true },
      { node: 'Claude', provider: 'claude', model: 'claude-y', calls: 1, input_tokens: 0, output_tokens: 0, duration_ms: 50, cost: 0, ok: false }];
    let r = await q('agent_usage_save', { execution_id: 500, task: 'investigator', investigation_id: 1, answered_model: 'deepseek/x', rows });
    assert.deepEqual([r.rows_added, r.investigation_id], [2, 1]);
    r = await q('agent_usage_save', { execution_id: 500, task: 'investigator', investigation_id: 1, answered_model: 'deepseek/x', rows });
    assert.equal(r.rows_added, 0, 'the same execution twice adds nothing');
    let inv = (await c.query('SELECT model, input_tokens, output_tokens, cost::float FROM investigations WHERE id = 1')).rows[0];
    assert.deepEqual(inv, { model: 'deepseek/x', input_tokens: 1000, output_tokens: 200, cost: 0.0002 });
    await q('agent_usage_save', { execution_id: 501, task: 'investigator', investigation_id: 2, answered_model: 'deepseek/x', rows: [rows[0]] });
    inv = (await c.query('SELECT model FROM investigations WHERE id = 2')).rows[0];
    assert.equal(inv.model, 'deepseek/x (written without tools: max iterations)');
    const run = (await c.query("INSERT INTO trend_runs (overall, headline, model) VALUES ('healthy', 'h', 'deepseek/x') RETURNING id")).rows[0].id;
    r = await q('agent_usage_save', { execution_id: 502, task: 'daily_analyst', trend_run_id: Number(run), rows: [rows[0]] });
    assert.deepEqual([r.rows_added, r.investigation_id], [1, null]);
    const mu = (await c.query('SELECT task, node, calls, trend_run_id, investigation_id, incident_id FROM model_usage ORDER BY id')).rows;
    assert.deepEqual(mu.map((x) => [x.task, x.node, x.calls, x.trend_run_id, x.investigation_id, x.incident_id]), [
      ['investigator', 'DeepSeek', 8, null, '1', '1'], ['investigator', 'Claude', 1, null, '1', '1'],
      ['investigator', 'DeepSeek', 8, null, '2', '2'], ['daily_analyst', 'DeepSeek', 8, String(run), null, null]]);
    // an investigation id that does not exist is dropped, not an error
    r = await q('agent_usage_save', { execution_id: 503, task: 'investigator', investigation_id: 999, rows: [rows[0]] });
    assert.deepEqual([r.rows_added, r.investigation_id], [1, null]);
    // HLA 47's save query: all payloads, then the watermark, in one statement; also with nothing to save
    const save = fs.readFileSync(path.join(root, 'workflows/code/47-usage/save.sql'), 'utf8');
    let w = (await c.query(save, [JSON.stringify([{ execution_id: 504, task: 'investigator', investigation_id: 1, answered_model: 'deepseek/x', rows }]), JSON.stringify({ '20-investigate': 504 })])).rows[0];
    assert.deepEqual([Number(w.executions), Number(w.rows_added), w.watermark], [1, 2, { '20-investigate': 504 }]);
    w = (await c.query(save, ['[]', JSON.stringify({ '20-investigate': 505 })])).rows[0];
    assert.deepEqual([Number(w.executions), Number(w.rows_added)], [0, 0]);
    assert.deepEqual((await c.query("SELECT value FROM kv WHERE key = 'usage_watermark'")).rows[0].value, { '20-investigate': 505 });
    assert.equal((await c.query('SELECT input_tokens FROM investigations WHERE id = 1')).rows[0].input_tokens, 2000, 'two runs of the same investigation add up');
  } finally { await c.end(); }
});

test('close and reopen: resolved without the dialog, idempotent, back to open or recovered; /alerts carries incident fields', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const cmd = async (p) => (await c.query('SELECT agent_command($1::jsonb) AS r', [JSON.stringify(p)])).rows[0].r;
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, mutes RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const now = new Date().toISOString();
    const alert = { fingerprint: 'vm1|cpu_busy|', host: 'vm1', qid: 'cpu_busy', name: '', category: 'cpu', severity: 'warning', status: 'firing', source: 'alertmanager', labels: {}, starts_at: now, summary: 'CPU 99%' };
    await c.query('SELECT agent_apply_alerts($1::jsonb)', [JSON.stringify({ incidents_new: [{ ref: 'n', title: 'CPU', category: 'cpu', severity: 'warning', hosts: ['vm1'], services: [], mode: 'on_demand', opened_at: now, last_alert_at: now }],
      incidents_update: [], alerts: [Object.assign({ incident: 'n' }, alert)], events: [] })]);
    let a = (await cmd({ type: 'alerts' })).alerts[0];
    assert.deepEqual([a.code, a.incident_status, a.incident_title, a.hosts, !!a.since], ['INC-0001', 'open', 'CPU', ['vm1'], true]);
    let r = await cmd({ type: 'close', ref: 'inc-0001' });
    assert.deepEqual([r.code, r.closed, r.status, r.firing], ['INC-0001', 1, 'resolved', 1]);
    assert.equal((await c.query('SELECT resolved_at IS NOT NULL AS x FROM incidents WHERE id = 1')).rows[0].x, true);
    r = await cmd({ type: 'close', ref: 'INC-0001' });
    assert.deepEqual([r.closed, r.status], [0, 'resolved']);
    a = (await cmd({ type: 'alerts' })).alerts[0];
    assert.equal(a.incident_status, 'resolved');
    r = await cmd({ type: 'reopen', ref: 'INC-0001' });
    assert.deepEqual([r.reopened, r.status], [1, 'open'], 'an alert still fires: open');
    await c.query("UPDATE alerts SET status = 'resolved'");
    await cmd({ type: 'close', ref: 'INC-0001' });
    r = await cmd({ type: 'reopen', ref: 'INC-0001' });
    assert.deepEqual([r.reopened, r.status], [1, 'recovered'], 'nothing fires: recovered, so Resolve can follow');
    const row = (await c.query('SELECT resolved_at, recovered_at IS NOT NULL AS rec FROM incidents WHERE id = 1')).rows[0];
    assert.deepEqual([row.resolved_at, row.rec], [null, true]);
    assert.equal((await cmd({ type: 'reopen', ref: 'INC-0001' })).reopened, 0);
    assert.match((await cmd({ type: 'close', ref: 'INC-0404' })).error, /unknown incident/);
    const sh = await cmd({ type: 'show', ref: 'inc-0001' });
    assert.deepEqual([sh.code, sh.status, sh.hosts, sh.alerts.length, sh.alerts[0].status, sh.investigation], ['INC-0001', 'recovered', ['vm1'], 1, 'resolved', null]);
    assert.ok((await cmd({ type: 'status' })).incidents[0].recovered_at);
    assert.deepEqual((await cmd({ type: 'close_recovered' })).codes, ['INC-0001']);
    assert.deepEqual((await cmd({ type: 'close_recovered' })).codes, []);
    assert.match((await cmd({ type: 'show', ref: 'INC-0404' })).error, /unknown incident/);
  } finally { await c.end(); }
});

test('report pages: finish saves the page and returns its key; daily run page by key; unknown key is null', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const q = async (fn, p) => (await c.query(`SELECT ${fn}($1::jsonb) AS r`, [JSON.stringify(p)])).rows[0].r;
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, investigations, trend_runs RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const st = await q('agent_start_investigation', { trigger: 'telegram', title: 'Manual: web', hosts: ['web'], max_concurrent: 2 });
    await c.query("INSERT INTO investigation_steps (investigation_id, seq, phase, tool, function, target, ok, duration_ms) VALUES ($1, 1, 'baseline', 'prometheus', 'host_health', 'web', true, 120)", [st.investigation_id]);
    const fin = await q('agent_finish_investigation', { investigation_id: st.investigation_id, status: 'done', model: 'deepseek', confidence: 'medium', usage: [],
      page: { v: 1, summary: 's', rows: [{ host: 'web', component: 'cpu', finding: '99%', severity: 'warn' }] } });
    assert.match(fin.page_key, /^[0-9a-f]{32}$/);
    const page = (await c.query('SELECT agent_report_page($1) AS r', [fin.page_key])).rows[0].r;
    assert.deepEqual([page.kind, page.page.rows[0].finding, page.incident.hosts, page.investigation.confidence, page.steps.map((s) => [s.seq, s.function, s.duration_ms])],
      ['incident', '99%', ['web'], 'medium', [[1, 'host_health', 120]]]);
    const { loadInventory } = await import('../scripts/load.mjs');
    const { renderWorkflow, loadSource } = await import('../scripts/build.mjs');
    const { inventory } = loadInventory(path.join(root, 'inventory'));
    const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/45-daily-trends.mjs'), inventory), inventory, '45').workflow;
    const sql = (n) => wf.nodes.find((x) => x.name === n).parameters.query;
    const saved = (await c.query(sql('Save run'), [JSON.stringify({ overall: 'warning', headline: 'h', model: 'm', counts: {}, analysis: {}, findings: [{ host: 'web', metric: 'cpu', severity: 'warning', summary: 's' }] })])).rows[0];
    const run = { id: saved.run_id, page_key: saved.page_key };
    assert.match(run.page_key, /^[0-9a-f]{32}$/);
    const sp = (await c.query(sql('Save page'), [JSON.stringify({ v: 1, rows: [] }), run.id])).rows[0];
    assert.equal(sp.page_key, run.page_key);
    const daily = (await c.query('SELECT agent_report_page($1) AS r', [run.page_key])).rows[0].r;
    assert.deepEqual([daily.kind, daily.run.overall, daily.page.v], ['daily', 'warning', 1]);
    assert.notEqual(run.page_key, fin.page_key);
    assert.equal((await c.query('SELECT agent_report_page($1) AS r', ['0'.repeat(32)])).rows[0].r, null);
  } finally { await c.end(); }
});

test('card values: alert value/unit/threshold stored, peak only grows, card JSON for commands', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const cmd = async (p) => (await c.query('SELECT agent_command($1::jsonb) AS r', [JSON.stringify(p)])).rows[0].r;
  const card = async () => (await c.query('SELECT agent_incident_card(1) AS c')).rows[0].c;
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, mutes, investigations RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const now = new Date().toISOString();
    const alert = { fingerprint: 'pve|host_temp_max|', host: 'pve', qid: 'host_temp_max', name: 'k10temp', category: 'temperature', severity: 'critical', status: 'firing',
      source: 'daily', labels: {}, starts_at: now, summary: 'hot', value: 90.4, unit: '°C', threshold: 90, op: '>', value_at: now };
    await c.query('SELECT agent_apply_alerts($1::jsonb)', [JSON.stringify({ incidents_new: [{ ref: 'n', title: 'CPU overheating', category: 'temperature', severity: 'critical', hosts: ['pve'], services: [], mode: 'on_demand', opened_at: now, last_alert_at: now }],
      incidents_update: [], alerts: [Object.assign({ incident: 'n' }, alert)], events: [] })]);
    let k = await card();
    assert.deepEqual([k.code, k.title, k.status, k.alerts.length], ['INC-0001', 'CPU overheating', 'open', 1]);
    const a = k.alerts[0];
    assert.deepEqual([Number(a.value), a.unit, Number(a.threshold), a.op, a.name], [90.4, '°C', 90, '>', 'k10temp']);
    assert.equal(k.investigation, null);
    const vals = (v, peak) => c.query('SELECT agent_alert_values($1::jsonb) AS n', [JSON.stringify([{ fingerprint: alert.fingerprint, value: v, peak, threshold: 90, op: '>', unit: '°C' }])]);
    assert.equal((await vals(91, 95)).rows[0].n, 1);
    await vals(64, 91);
    k = await card();
    assert.deepEqual([Number(k.alerts[0].value), Number(k.alerts[0].peak)], [64, 95]);
    let r = await cmd({ type: 'more', ref: 'inc-0001' });
    assert.deepEqual([r.type, r.card.status], ['more', 'open']);
    r = await cmd({ type: 'close', ref: 'INC-0001' });
    assert.equal(r.card.status, 'resolved');
    assert.equal((await cmd({ type: 'back', ref: 'INC-0001' })).card.status, 'resolved');
    assert.equal((await cmd({ type: 'show', ref: 'INC-0001' })).card.code, 'INC-0001');
  } finally { await c.end(); }
});

test('card values: a refiring alert starts clean; an answer with no series clears the value', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const val = async () => (await c.query("SELECT value, peak, value_at FROM alerts WHERE fingerprint = 'pve|host_temp_max|'")).rows[0];
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, mutes, investigations RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const now = new Date().toISOString();
    const alert = { fingerprint: 'pve|host_temp_max|', host: 'pve', qid: 'host_temp_max', name: '', category: 'temperature', severity: 'critical', status: 'firing', source: 'alertmanager', labels: {}, starts_at: now };
    const apply = (ref, extra) => c.query('SELECT agent_apply_alerts($1::jsonb)', [JSON.stringify(Object.assign({ incidents_new: [{ ref, title: 'T', category: 'temperature', severity: 'critical', hosts: ['pve'], services: [], mode: 'on_demand', opened_at: now, last_alert_at: now }],
      incidents_update: [], events: [] }, extra))]);
    await apply('a', { alerts: [Object.assign({ incident: 'a' }, alert)] });
    await c.query('SELECT agent_alert_values($1::jsonb)', [JSON.stringify([{ fingerprint: alert.fingerprint, value: 98, peak: 98, threshold: 90, op: '>', unit: '°C' }])]);
    await c.query('SELECT agent_apply_alerts($1::jsonb)', [JSON.stringify({ alerts: [Object.assign({ incident: 1 }, alert, { status: 'resolved' })] })]);
    // answered with no series (the rule no longer matches): value cleared, peak kept
    await c.query('SELECT agent_alert_values($1::jsonb)', [JSON.stringify([{ fingerprint: alert.fingerprint, value: null }])]);
    assert.deepEqual([(await val()).value, Number((await val()).peak)], [null, 98]);
    // no answer at all (key absent): nothing changes
    await c.query('SELECT agent_alert_values($1::jsonb)', [JSON.stringify([{ fingerprint: alert.fingerprint, threshold: 90 }])]);
    assert.equal(Number((await val()).peak), 98);
    // fires again in a new incident: last week's numbers do not follow it
    await apply('b', { alerts: [Object.assign({ incident: 'b' }, alert)] });
    assert.deepEqual([(await val()).value, (await val()).peak, (await val()).value_at], [null, null, null]);
    await c.query('SELECT agent_alert_values($1::jsonb)', [JSON.stringify([{ fingerprint: alert.fingerprint, value: 91, peak: 91, op: '>' }])]);
    assert.equal(Number((await val()).peak), 91);
    const card = (await c.query('SELECT agent_incident_card(2) AS c')).rows[0].c;
    assert.ok(card.alerts[0].value_at, 'the card knows when the value was read');
  } finally { await c.end(); }
});

test('daily count: the Today query of HLA 20 counts investigations since local midnight', { skip }, async () => {
  const { loadInventory } = await import('../scripts/load.mjs');
  const { renderWorkflow, loadSource } = await import('../scripts/build.mjs');
  const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
  const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/20-investigate.mjs'), inv), inv, '20').workflow;
  const sql = wf.nodes.find((n) => n.name === 'Today').parameters.query;
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('TRUNCATE incidents, investigations RESTART IDENTITY CASCADE');
    const tz = 'Pacific/Kiritimati'; // UTC+14: local midnight is far from UTC midnight
    const midnight = (await c.query("SELECT date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1 AS m", [tz])).rows[0].m;
    for (const at of [new Date(midnight - 60000), new Date(midnight.getTime() + 60000), new Date()]) {
      await c.query("INSERT INTO investigations (trigger, status, created_at) VALUES ('telegram', 'done', $1)", [at]);
    }
    assert.equal((await c.query(sql, [tz])).rows[0].today, 2, 'the one a minute before local midnight is yesterday');
  } finally { await c.end(); }
});

test('requested model: the Model query of HLA 20 keeps the first request; a resume with none keeps it', { skip }, async () => {
  const { loadInventory } = await import('../scripts/load.mjs');
  const { renderWorkflow, loadSource } = await import('../scripts/build.mjs');
  const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
  const wf20 = renderWorkflow(await loadSource(path.join(root, 'workflows/20-investigate.mjs'), inv), inv, '20').workflow;
  const sql = wf20.nodes.find((x) => x.name === 'Model').parameters.query;
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('TRUNCATE incidents, investigations RESTART IDENTITY CASCADE');
    const id = (await c.query("INSERT INTO investigations (trigger, status) VALUES ('telegram', 'queued') RETURNING id")).rows[0].id;
    const run = async (inv, model) => (await c.query(sql, [inv, model])).rows;
    assert.deepEqual(await run(id, 'mistral'), [{ model_requested: 'mistral' }]);
    assert.deepEqual(await run(id, ''), [{ model_requested: 'mistral' }], 'the queued run resumes on its request');
    assert.deepEqual(await run(id, 'deepseek'), [{ model_requested: 'mistral' }], 'never relabelled');
    assert.deepEqual(await run(0, 'mistral'), [], 'not running or queued: nothing stored');
    const id2 = (await c.query("INSERT INTO investigations (trigger, status) VALUES ('automatic', 'running') RETURNING id")).rows[0].id;
    assert.deepEqual(await run(id2, ''), [{ model_requested: null }], 'none asked for: the default');
  } finally { await c.end(); }
});

test('a queued investigation left behind a crashed one starts when its incident is asked for again', { skip }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const q = async (fn, p) => (await c.query(`SELECT ${fn}($1::jsonb) AS r`, [JSON.stringify(p)])).rows[0].r;
  try {
    await c.query('TRUNCATE incidents, alerts, alert_events, investigations, feedback RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const crashed = await q('agent_start_investigation', { title: 'A', hosts: ['web'], max_concurrent: 1 });
    const queued = await q('agent_start_investigation', { title: 'B', hosts: ['resolver'], max_concurrent: 1 });
    assert.deepEqual([crashed.status, queued.status], ['running', 'queued']);
    await c.query("UPDATE investigations SET model_requested = 'mistral' WHERE id = $1", [queued.investigation_id]);
    // still running: a repeat is a duplicate
    assert.equal((await q('agent_start_investigation', { incident_code: queued.incident.code, max_concurrent: 1 })).status, 'duplicate');
    // the crashed one goes stale; nothing finishes, so nothing hands the queue over
    await c.query('UPDATE investigations SET started_at = now() - interval \'1 hour\' WHERE id = $1', [crashed.investigation_id]);
    const again = await q('agent_start_investigation', { incident_code: queued.incident.code, max_concurrent: 1, stale_minutes: 15 });
    assert.deepEqual([again.status, again.investigation_id, again.incident.code], ['running', queued.investigation_id, queued.incident.code]);
    const row = (await c.query('SELECT status, started_at IS NOT NULL AS started, model_requested FROM investigations WHERE id = $1', [queued.investigation_id])).rows[0];
    assert.deepEqual(row, { status: 'running', started: true, model_requested: 'mistral' }, 'it keeps the model it was asked with');
    assert.equal((await c.query("SELECT status FROM investigations WHERE id = $1", [crashed.investigation_id])).rows[0].status, 'failed');
  } finally { await c.end(); }
});
