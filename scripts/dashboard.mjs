// make dashboard: writes grafana/agent-dashboard.json (Postgres datasource uid "hla-postgres").
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const DS = { type: 'grafana-postgresql-datasource', uid: 'hla-postgres' };
let id = 0;
const t = (sql, format = 'table') => [{ refId: 'A', datasource: DS, rawQuery: true, editorMode: 'code', format, rawSql: sql.trim() }];
const stat = (title, sql, x, y, unit, thresholds) => ({ id: ++id, type: 'stat', title, datasource: DS, gridPos: { h: 4, w: 4, x, y }, targets: t(sql),
  fieldConfig: { defaults: { unit: unit || 'none', thresholds: { mode: 'absolute', steps: thresholds || [{ color: 'green', value: null }] } }, overrides: [] },
  options: { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false }, colorMode: 'value', graphMode: 'none', textMode: 'auto' } });
const table = (title, sql, gridPos, extra) => Object.assign({ id: ++id, type: 'table', title, datasource: DS, gridPos, targets: t(sql),
  fieldConfig: { defaults: {}, overrides: [] }, options: { showHeader: true, cellHeight: 'sm' } }, extra || {});
const ts = (title, sql, gridPos, unit, stack) => ({ id: ++id, type: 'timeseries', title, datasource: DS, gridPos, targets: t(sql, 'time_series'),
  fieldConfig: { defaults: { unit: unit || 'none', custom: { drawStyle: 'bars', fillOpacity: 80, stacking: { mode: stack ? 'normal' : 'none' }, lineWidth: 1 } }, overrides: [] },
  options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } } });
// $trigger: the dashboard's trigger filter (multi, All = the raw value '__all', so it works with no investigations yet)
const TRIGGER = "('__all' IN ($trigger) OR trigger IN ($trigger))";
/** Rows tied to an investigation, filtered by its trigger; with All, rows without one (daily trends usage) stay. */
const byInv = (col) => `('__all' IN ($trigger) OR ${col} IN (SELECT id FROM investigations WHERE trigger IN ($trigger)))`;
const row = (title, y) => ({ id: ++id, type: 'row', title, collapsed: false, gridPos: { h: 1, w: 24, x: 0, y }, panels: [] });
const red = (v) => [{ color: 'green', value: null }, { color: 'red', value: v }];

const panels = [
  row('Now', 0),
  stat('Open incidents', "SELECT count(*) FROM incidents WHERE status IN ('open','investigating','diagnosed')", 0, 1, 'none', red(1)),
  stat('Firing alerts', "SELECT count(*) FROM alerts WHERE status = 'firing'", 4, 1, 'none', red(1)),
  stat('Muted', 'SELECT count(*) FROM mutes WHERE until IS NULL OR until > now()', 8, 1),
  stat('Median time to recover', "SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes_to_recover) * 60 FROM incident_report WHERE $__timeFilter(opened_at) AND minutes_to_recover IS NOT NULL", 12, 1, 's'),
  stat('False positive rate', "SELECT 100.0 * count(*) FILTER (WHERE false_positive) / NULLIF(count(*) FILTER (WHERE false_positive IS NOT NULL), 0) FROM incident_report WHERE $__timeFilter(opened_at)", 16, 1, 'percent', [{ color: 'green', value: null }, { color: 'orange', value: 20 }, { color: 'red', value: 40 }]),
  stat('Diagnosis correct', "SELECT 100.0 * count(*) FILTER (WHERE diagnosis_correct = 'yes') / NULLIF(count(*) FILTER (WHERE diagnosis_correct IS NOT NULL), 0) FROM incident_report WHERE $__timeFilter(opened_at)", 20, 1, 'percent', [{ color: 'red', value: null }, { color: 'orange', value: 50 }, { color: 'green', value: 75 }]),
  table('Open incidents', `SELECT code AS "Incident", severity, status, title, array_to_string(hosts || services, ', ') AS affected, opened_at AS "opened" FROM incidents
    WHERE status IN ('open','investigating','diagnosed','recovered') ORDER BY (severity = 'critical') DESC, opened_at DESC`, { h: 7, w: 24, x: 0, y: 5 }),
  row('History', 12),
  ts('Incidents per day by severity', "SELECT $__timeGroupAlias(opened_at, '1d'), severity AS metric, count(*) AS value FROM incidents WHERE $__timeFilter(opened_at) GROUP BY 1, 2 ORDER BY 1", { h: 8, w: 12, x: 0, y: 13 }, 'none', true),
  ts('Incidents per day by category', "SELECT $__timeGroupAlias(opened_at, '1d'), category AS metric, count(*) AS value FROM incidents WHERE $__timeFilter(opened_at) GROUP BY 1, 2 ORDER BY 1", { h: 8, w: 12, x: 12, y: 13 }, 'none', true),
  table('Incidents (with diagnosis and feedback)', `SELECT code AS "Incident", opened_at AS opened, status, severity, title, array_to_string(hosts, ', ') AS hosts,
    round(minutes_to_recover::numeric) AS "min to recover", confidence, agent_root_cause AS "agent said", diagnosis_correct AS "correct?", false_positive AS "false +", actual_root_cause AS "actual cause", resolution
    FROM incident_report WHERE $__timeFilter(opened_at) ORDER BY opened_at DESC LIMIT 200`, { h: 10, w: 24, x: 0, y: 21 }),
  table('Noisiest alerts (false positives first)', `SELECT a.qid, a.host, count(DISTINCT a.incident_id) AS incidents, count(*) FILTER (WHERE f.false_positive) AS "false +", sum(a.times_seen) AS fired
    FROM alerts a LEFT JOIN feedback f ON f.incident_id = a.incident_id WHERE $__timeFilter(a.first_seen) GROUP BY 1, 2 ORDER BY 4 DESC, 3 DESC LIMIT 20`, { h: 8, w: 12, x: 0, y: 31 }),
  table('Agent tooling feedback', `SELECT at, tool, suggestion FROM tooling_feedback WHERE $__timeFilter(at) AND ${byInv('investigation_id')} ORDER BY at DESC LIMIT 50`, { h: 8, w: 12, x: 12, y: 31 }),
  row('Agent', 39),
  ts('Investigations per day by outcome', `SELECT $__timeGroupAlias(created_at, '1d'), COALESCE(confidence, status) AS metric, count(*) AS value FROM investigations WHERE $__timeFilter(created_at) AND ${TRIGGER} GROUP BY 1, 2 ORDER BY 1`, { h: 8, w: 8, x: 0, y: 40 }, 'none', true),
  ts('Model tokens per day', `SELECT $__timeGroupAlias(at, '1d'), COALESCE(model, provider) AS metric, sum(COALESCE(input_tokens,0) + COALESCE(output_tokens,0)) AS value FROM model_usage WHERE $__timeFilter(at) AND ${byInv('investigation_id')} GROUP BY 1, 2 ORDER BY 1`, { h: 8, w: 8, x: 8, y: 40 }, 'short', true),
  ts('Tool calls per day', `SELECT $__timeGroupAlias(at, '1d'), tool || '.' || function AS metric, count(*) AS value FROM investigation_steps WHERE $__timeFilter(at) AND ${byInv('investigation_id')} GROUP BY 1, 2 ORDER BY 1`, { h: 8, w: 8, x: 16, y: 40 }, 'none', true),
  // budgets.investigations_warn_per_day (default 10): the agent warns in Telegram when a day passes it
  Object.assign(ts('Investigations per day by trigger', `SELECT $__timeGroupAlias(created_at, '1d'), trigger AS metric, count(*) AS value FROM investigations WHERE $__timeFilter(created_at) AND ${TRIGGER} GROUP BY 1, 2 ORDER BY 1`, { h: 8, w: 24, x: 0, y: 48 }, 'none', true),
    { fieldConfig: { defaults: { unit: 'none', custom: { drawStyle: 'bars', fillOpacity: 80, stacking: { mode: 'normal' }, lineWidth: 1, thresholdsStyle: { mode: 'line' } },
      thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }, { color: 'red', value: 10 }] } }, overrides: [] } }),
  row('Trends and observability', 56),
  table('Trend report findings', "SELECT run_at, severity, host, metric, trend, summary, recommendation FROM findings WHERE $__timeFilter(run_at) ORDER BY run_at DESC, (severity = 'critical') DESC LIMIT 100", { h: 9, w: 14, x: 0, y: 57 }),
  table('Observability gaps (latest audit)', `SELECT DISTINCT ON (entity_id) entity_id AS entity, checked_at, metrics_ok AS metrics, logs_ok AS logs, kuma_ok AS kuma, detail::text AS detail
    FROM audit_results ORDER BY entity_id, checked_at DESC`, { h: 9, w: 10, x: 14, y: 57 }),
];

const dash = {
  uid: 'homelab-agent', title: 'Homelab agent', tags: ['homelab', 'services'], timezone: 'browser', schemaVersion: 41, editable: true, graphTooltip: 1,
  time: { from: 'now-30d', to: 'now' }, refresh: '5m', templating: { list: [{
    name: 'trigger', label: 'Investigation trigger', type: 'query', datasource: DS, refresh: 2, sort: 1,
    query: 'SELECT DISTINCT trigger FROM investigations ORDER BY 1', definition: 'SELECT DISTINCT trigger FROM investigations ORDER BY 1',
    multi: true, includeAll: true, allValue: "'__all'", current: { text: ['All'], value: ['$__all'] }, options: [],
  }] }, annotations: { list: [] },
  links: [
    { asDropdown: false, icon: 'dashboard', includeVars: false, keepTime: true, tags: [], targetBlank: false, title: 'Home', tooltip: '', type: 'link', url: '/d/home' },
    { asDropdown: true, icon: 'external link', includeVars: false, keepTime: true, tags: ['homelab'], targetBlank: false, title: 'Dashboards', tooltip: '', type: 'dashboards', url: '' },
    { icon: 'bolt', title: 'Alert groups', type: 'link', url: '/alerting/groups?groupBy=alertname&alertmanager=alertmanager' },
  ],
  panels,
};
fs.writeFileSync(path.join(ROOT, 'grafana', 'agent-dashboard.json'), JSON.stringify(dash, null, 2) + '\n');
console.log(`grafana/agent-dashboard.json: ${panels.length} panels`);
