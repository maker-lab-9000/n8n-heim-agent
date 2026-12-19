// Alert values for the incident card: the rule query behind an alert (from its generatorURL), its
// threshold, and the number Prometheus returns for it. Pure; HLA 10 does the HTTP calls.
'use strict';
const { fmtValue } = require('./trends'); // @node-only

const CMP = /(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*$/i;
// one wrapper at the start: `max(`, `max by (x) (`, `sum without(job)(`, `avg_over_time(`
const WRAPPER = /^\w+\s*(?:(?:by|without)\s*\([^)]*\)\s*)?\(\s*/;
const STATE_METRIC = /^(?:up|pve_up|probe_success)\b/;

/** expr is a state metric, perhaps inside wrappers: peeled one at a time (one regex with a repeated group backtracks exponentially). */
function isStateExpr(expr) {
  let s = String(expr || '').trimStart();
  for (let i = 0; i < 20; i++) {
    if (STATE_METRIC.test(s)) return true;
    const w = WRAPPER.exec(s);
    if (!w) return false;
    s = s.slice(w[0].length);
  }
  return false;
}

/** Top-level copy of s: text inside (), [], {} and quotes replaced by spaces, same length. */
function topLevel(s) {
  let depth = 0; let quote = null; let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === '\\') { out += '  '; i++; continue; } if (c === quote) quote = null; out += ' '; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += ' '; continue; }
    if ('([{'.includes(c)) { depth++; out += ' '; continue; }
    if (')]}'.includes(c)) { depth = Math.max(0, depth - 1); out += ' '; continue; }
    out += depth ? ' ' : c;
  }
  return out;
}

/** {expr, op, threshold} from an alert's generatorURL (g0.expr), or null without one. */
function ruleQuery(generatorUrl) {
  if (!generatorUrl) return null;
  // no URL class: n8n's Code-node sandbox may not have it
  const qs = String(generatorUrl).split('#')[0].split('?').slice(1).join('?');
  const pair = qs.split('&').find((x) => x.startsWith('g0.expr='));
  let expr;
  try { expr = pair ? decodeURIComponent(pair.slice(8).replace(/\+/g, ' ')) : null; } catch (e) { return null; }
  if (!expr) return null;
  expr = expr.trim();
  const top = topLevel(expr);
  const m = CMP.exec(top);
  if (m) {
    const left = expr.slice(0, m.index).trim();
    const leftTop = top.slice(0, m.index);
    if (left && !/(>=|<=|==|!=|>|<)|\b(and|or|unless)\b/.test(leftTop)) {
      // "< 0" is a forecast (predict_linear: bytes left in N hours), not a value in the alert's unit
      if ((m[1] === '<' || m[1] === '<=') && Number(m[2]) === 0) return { expr, op: null, threshold: null, forecast: true };
      return { expr: left, op: m[1], threshold: Number(m[2]) };
    }
  }
  return { expr, op: null, threshold: null };
}

/** up / pve_up / probe_success compared with 0 or 1: the value means down/up, not a number. */
function isStateRule(q) {
  return !!(q && (q.op === '==' || q.op === '!=') && (q.threshold === 0 || q.threshold === 1) && isStateExpr(q.expr));
}

/** The value of the series whose labels the alert carries; a lone series always matches. */
function seriesFor(result, labels) {
  const list = Array.isArray(result) ? result : [];
  // only this alert's series: a rule without a threshold returns just the breaching ones, maybe another disk's
  const pick = list.find((s) => Object.entries(s.metric || {}).every(([k, v]) => k === '__name__' || (labels && labels[k] === v)));
  if (!pick || !Array.isArray(pick.value)) return null;
  const v = Number(pick.value[1]);
  return Number.isFinite(v) ? v : null;
}

function formatAlertValue(v, unit, state) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  const n = Number(v);
  if (state) return n === 0 ? 'down' : 'up';
  if (unit === '°C' || unit === '%') return `${n.toFixed(1)}${unit}`;
  return fmtValue(n, unit || '');
}

/** Worst value since the incident opened: max, or min for "<" rules; 5 min to 24 h. */
function peakQuery(q, sinceIso, nowIso) {
  const mins = Math.min(1440, Math.max(5, Math.round((Date.parse(nowIso) - Date.parse(sinceIso)) / 60000) || 0));
  const fn = q.op === '<' || q.op === '<=' ? 'min_over_time' : 'max_over_time';
  return `${fn}((${q.expr})[${mins}m:1m])`;
}

module.exports = { ruleQuery, isStateRule, seriesFor, formatAlertValue, peakQuery }; // @node-only
