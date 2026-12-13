// Small shared helpers. Injected into n8n Code nodes by scripts/build.mjs
// (see scripts/inject.mjs for how require/exports lines are rewritten).
'use strict';

/** Glob match with "*" only (case-sensitive). */
function globMatch(pattern, value) {
  const p = String(pattern);
  const v = String(value == null ? '' : value);
  if (!p.includes('*')) return p === v;
  const rx = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return rx.test(v);
}

/** Look up a key in a map whose keys may be exact or "prefix*" globs; exact wins. */
function lookupGlob(map, key) {
  if (!map) return undefined;
  if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
  for (const k of Object.keys(map)) {
    if (k.includes('*') && globMatch(k, key)) return map[k];
  }
  return undefined;
}

/** Rough token estimate (chars / 4), good enough for budgets. */
function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/** Parse "30m", "6h", "3d", "90s" into seconds. Returns NaN on garbage. */
function parseDuration(s) {
  const m = /^(\d+(?:\.\d+)?)\s*([smhdw])$/.exec(String(s || '').trim());
  if (!m) return NaN;
  const mult = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2]];
  return Math.round(Number(m[1]) * mult);
}

/** Replace ${var} placeholders; unknown vars are left as-is so callers can detect them. */
function fillTemplate(tpl, vars) {
  return String(tpl).replace(/\$\{([a-zA-Z0-9_]+)\}/g, (all, k) =>
    vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : all);
}

module.exports = { globMatch, lookupGlob, estimateTokens, parseDuration, fillTemplate }; // @node-only
