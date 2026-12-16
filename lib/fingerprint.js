// Alert and metric identity uses host|qid|name from the compiled inventory.
'use strict';
const { lookupGlob, globMatch } = require('./util'); // @node-only

function categoryOfQid(qids, qid) {
  const cats = (qids && qids.categories) || {};
  for (const [cat, list] of Object.entries(cats)) if (list.includes(qid)) return cat;
  for (const p of (qids && qids.prefix_categories) || []) if (String(qid).startsWith(p.prefix)) return p.category;
  return 'other';
}

/** "{a|b} {c}" -> first non-empty of labels a,b then c; literal text kept; trimmed. */
function renderName(tpl, labels) {
  const l = labels || {};
  return String(tpl).replace(/\{([^}]+)\}/g, (_, alts) => {
    for (const k of alts.split('|')) if (l[k.trim()]) return String(l[k.trim()]);
    return '';
  }).replace(/\s+/g, ' ').trim();
}

function nameFor(qids, qid, labels) {
  const tpl = lookupGlob(qids && qids.names, qid);
  return tpl === undefined ? '' : renderName(tpl, labels);
}

/** Short incident title from qids.yaml titles: (labels plus {host} and {name}); '' when the qid has none or a placeholder is empty. */
function titleFor(qids, qid, labels, host, name) {
  const tpl = lookupGlob(qids && qids.titles, qid);
  if (tpl === undefined) return '';
  const l = Object.assign({}, labels || {}, { host }, name ? { name } : {});
  const holes = String(tpl).match(/\{[^}]+\}/g) || [];
  if (holes.some((h) => !renderName(h, l))) return '';
  return renderName(tpl, l);
}

/** Value unit of a qid from qids.yaml units:, or null. */
function unitFor(qids, qid) {
  const u = lookupGlob(qids && qids.units, qid);
  return u === undefined ? null : u;
}

function hostFromInstance(inv, instance) {
  const s = String(instance || '');
  if (!s) return null;
  if (inv.index.by_instance[s]) return inv.index.by_instance[s];
  const ip = s.split(':')[0];
  return inv.index.by_ip[ip] || null;
}

/** series_name: disk role > pve id > device/mountpoint/chip|sensor. */
function seriesName(inv, metric) {
  const m = metric || {};
  if (m.disk) return String(m.disk);
  const id = m.id;
  if (id) {
    if (id.startsWith('qemu/') || id.startsWith('lxc/')) return inv.index.by_pve_id[id] || id;
    if (id.startsWith('storage/')) return id.split('/').pop();
    if (id.startsWith('node/') || id.startsWith('cluster/')) return '';
    return id;
  }
  const parts = [];
  if (m.device) parts.push(m.device);
  if (m.mountpoint) parts.push(m.mountpoint);
  if (m.chip) parts.push(m.chip);
  if (m.sensor && !m.chip) parts.push(m.sensor);
  return parts.join(' ');
}

/**
 * series_identity for metric series (daily report / thresholds).
 * Returns {host, name} or null for series that must be skipped (veth noise).
 */
function seriesIdentity(inv, metric) {
  const m = metric || {};
  let host = hostFromInstance(inv, m.instance) || m.instance || 'unknown';
  let name = seriesName(inv, m);
  if (m.id && (m.id.startsWith('qemu/') || m.id.startsWith('lxc/'))) {
    host = inv.index.by_pve_id[m.id] || m.id;
    name = '';
  }
  const e = inv.entities[host];
  if (e && (e.capabilities || []).includes('docker') && /^veth/i.test(String(m.device || ''))) return null;
  return { host, name };
}

function isPveIdentity(qids, qid) {
  return ((qids && qids.pve_identity) || []).some((p) => globMatch(p, qid));
}

/**
 * Identify one alert from its labels.
 * @returns {{fingerprint, host, qid, name, category, severity, metric}}
 */
function identifyAlert(inv, labels) {
  const l = labels || {};
  const qid = String(l.qid || 'unknown');
  const hv = inv.global.environment.hypervisor;
  let host;
  let name;
  const override = lookupGlob(inv.qids.host_overrides, qid);
  if (override !== undefined) {
    host = override === 'hypervisor' ? hv : override;
    name = nameFor(inv.qids, qid, l);
  } else if (isPveIdentity(inv.qids, qid) || (l.id && /^(qemu|lxc|storage|node)\//.test(l.id) && qid.startsWith('pve_'))) {
    const id = seriesIdentity(inv, l) || { host: 'unknown', name: '' };
    host = id.host && id.host !== 'unknown' && id.host !== l.instance ? id.host : hv;
    if (l.id && (l.id.startsWith('qemu/') || l.id.startsWith('lxc/'))) host = id.host;
    name = id.name;
  } else {
    host = hostFromInstance(inv, l.instance) || 'unknown';
    name = nameFor(inv.qids, qid, l);
  }
  const severity = String(l.severity || 'warning').toLowerCase() === 'critical' ? 'critical' : 'warning';
  return {
    fingerprint: `${host}|${qid}|${name}`,
    host,
    qid,
    name,
    category: categoryOfQid(inv.qids, qid),
    severity,
    metric: String(l.alertname || qid) + (name ? ` ${name}` : ''),
  };
}

function parseFingerprint(fp) {
  const [host, qid, ...rest] = String(fp).split('|');
  return { host: host || '', qid: qid || '', name: rest.join('|') };
}

module.exports = { categoryOfQid, renderName, nameFor, titleFor, unitFor, hostFromInstance, seriesName, seriesIdentity, identifyAlert, parseFingerprint }; // @node-only
