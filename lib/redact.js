// Remove secrets and personal data before anything is sent to a cloud model.
'use strict';
const { globMatch } = require('./util'); // @node-only

const SECRET_RULES = [
  [/(authorization\s*[:=]\s*)(?:bearer|basic|pveapitoken)?[\s=]*[^\s"',;]+/gi, '$1[REDACTED]'],
  [/PVEAPIToken=[^\s"',;]+/g, 'PVEAPIToken=[REDACTED]'],
  [/\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|auth)\b(\s*["']?\s*[:=]\s*["']?)([^\s"',;]+)/gi, '$1$2[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED-KEY]'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[REDACTED-JWT]'],
  [/\b(?:ghp|gho|github_pat|xox[abp])_[A-Za-z0-9_]{10,}/g, '[REDACTED-KEY]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL]'],
];

function isPrivateIp(ip) {
  const p = ip.split('.').map(Number);
  return p[0] === 10 || p[0] === 127 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}

function redactText(text, cfg) {
  const c = cfg || {};
  let t = String(text == null ? '' : text);
  for (const [rx, rep] of SECRET_RULES) t = t.replace(rx, rep);
  for (const p of c.patterns || []) t = t.replace(new RegExp(p, 'gi'), '[REDACTED]');
  t = t.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, (ip) => (c.keep_lan_ips !== false && isPrivateIp(ip) ? ip : '[IP]'));
  return t;
}

const SECRET_KEY = /token|password|passwd|secret|api_?key|authorization|cookie/i;

function redactObject(obj, cfg) {
  const deny = (cfg && cfg.ha_entity_denylist) || [];
  const walk = (v, key) => {
    if (typeof v === 'string') return key && SECRET_KEY.test(key) ? '[REDACTED]' : redactText(v, cfg);
    if (Array.isArray(v)) return v.filter((x) => !(x && typeof x === 'object' && x.entity_id && deny.some((p) => globMatch(p, x.entity_id)))).map((x) => walk(x));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(obj);
}

module.exports = { redactText, redactObject, isPrivateIp }; // @node-only
