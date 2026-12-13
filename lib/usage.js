// Model usage from finished n8n executions (HLA 47): tokens, calls and cost per model node,
// and which model wrote the answer. n8n Code nodes cannot read a model sub-node's run data,
// so this reads the saved execution through the n8n API afterwards. Pure.
'use strict';

const MODEL_TYPE = /\.lmChat\w+$/;

function modelId(node) {
  const m = (node.parameters || {}).model;
  return String(m && typeof m === 'object' ? m.value || '' : m || '');
}

/** provider key in global.yaml models.providers whose model is this id (else null). */
function providerOf(inv, model) {
  const prov = (inv.global.models || {}).providers || {};
  return Object.keys(prov).find((k) => prov[k].model === model) || null;
}

function costOf(inv, provider, inTok, outTok) {
  const p = provider && inv.global.models.providers[provider];
  if (!p) return 0;
  return Math.round(((inTok * (p.price_in || 0)) + (outTok * (p.price_out || 0))) / 1e6 * 10000) / 10000;
}

function firstJson(runs, node) {
  try { return runs[node][0].data.main[0][0].json || {}; } catch (e) { return {}; }
}

/**
 * exec: GET /api/v1/executions/{id}?includeData=true. task: investigator | daily_analyst.
 * -> {execution_id, workflow_id, task, at, investigation_id, trend_run_id, answered_model, written_without_tools, rows: [...]}
 */
function usageFromExecution(inv, exec, task) {
  const runs = (((exec || {}).data || {}).resultData || {}).runData || {};
  const nodes = (((exec || {}).workflowData || {}).nodes || []).filter((nd) => MODEL_TYPE.test(nd.type || ''));
  const rows = [];
  let answered = null;
  for (const nd of nodes) {
    const list = runs[nd.name] || [];
    if (!list.length) continue;
    const model = modelId(nd);
    const provider = providerOf(inv, model);
    let inTok = 0; let outTok = 0; let ms = 0; let okRuns = 0;
    for (const r of list) {
      const j = ((((r.data || {}).ai_languageModel || [[]])[0] || [])[0] || {}).json || {};
      const u = j.tokenUsage || j.tokenUsageEstimate || {};
      inTok += Number(u.promptTokens || 0);
      outTok += Number(u.completionTokens || 0);
      ms += Number(r.executionTime || 0);
      if (!r.error) okRuns++;
      const gens = (((j.response || {}).generations || [])[0] || []);
      if (gens.some((g) => g && String(g.text || '').trim()) && (!answered || (r.startTime || 0) >= answered.at)) {
        answered = { node: nd.name, model, at: r.startTime || 0 };
      }
    }
    rows.push({ node: nd.name, provider, model, calls: list.length, input_tokens: inTok, output_tokens: outTok, duration_ms: ms,
      cost: costOf(inv, provider, inTok, outTok), ok: okRuns > 0 });
  }
  const start = firstJson(runs, 'Start');
  const saved = firstJson(runs, 'Save run');
  return {
    execution_id: Number(exec.id), workflow_id: exec.workflowId || null, task, at: exec.startedAt || null,
    investigation_id: start.r && start.r.investigation_id ? Number(start.r.investigation_id) : null,
    trend_run_id: saved.run_id ? Number(saved.run_id) : null,
    answered_model: answered ? answered.model : null,
    written_without_tools: !!(answered && /\(writer\)$/.test(answered.node)),
    rows,
  };
}

const FINISHED = ['success', 'error', 'canceled', 'crashed'];

/**
 * Which executions to read: per workflow, those newer than its watermark, oldest first, stopping at
 * the first one still running (so the watermark never skips it). At most `max` in all.
 * lists: [{key, task, data: [execution summaries]}] (GET /executions?workflowId=...).
 */
function pickExecutions(lists, watermark, max) {
  const out = [];
  for (const l of lists || []) {
    const wm = Number((watermark || {})[l.key] || 0);
    const newer = (l.data || []).filter((e) => Number(e.id) > wm).sort((a, b) => Number(a.id) - Number(b.id));
    for (const e of newer) {
      if (!FINISHED.includes(e.status) || !e.stoppedAt) break;
      out.push({ key: l.key, task: l.task, id: Number(e.id) });
    }
  }
  return out.sort((a, b) => a.id - b.id).slice(0, max || 10);
}

/** New watermarks: per workflow, the highest id such that it and every picked id below it were read. */
function nextWatermark(watermark, picked, readOk) {
  const wm = Object.assign({}, watermark || {});
  const byKey = {};
  for (const p of picked) (byKey[p.key] = byKey[p.key] || []).push(p);
  for (const [key, list] of Object.entries(byKey)) {
    for (const p of list.sort((a, b) => a.id - b.id)) {
      if (!readOk[p.id]) break;
      wm[key] = Math.max(Number(wm[key] || 0), p.id);
    }
  }
  return wm;
}

module.exports = { usageFromExecution, pickExecutions, nextWatermark, providerOf, costOf }; // @node-only
