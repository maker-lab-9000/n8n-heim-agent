// Bound metric and log queries and allow only read-only API paths.
'use strict';

const BAD_CHARS = /\s|\\|\.\./;
const Q = '(\\?[A-Za-z0-9_.,&=%:+/\\-]*)?';

function proxmoxAllow(node) {
  const N = '/api2/json/nodes/' + node.replace(/[^A-Za-z0-9_-]/g, '');
  return [
    /^\/api2\/json\/version$/,
    new RegExp('^/api2/json/cluster/resources' + Q + '$'),
    new RegExp('^' + N + '/status$'),
    new RegExp('^' + N + '/(qemu|lxc)$'),
    new RegExp('^' + N + '/(qemu|lxc)/\\d+/(status/current|config)$'),
    new RegExp('^' + N + '/tasks' + Q + '$'),
    new RegExp('^' + N + '/tasks/[A-Za-z0-9:.@_%\\-]+/(log|status)' + Q + '$'),
    new RegExp('^' + N + '/(syslog|journal)' + Q + '$'),
    new RegExp('^' + N + '/disks/list$'),
    new RegExp('^' + N + '/disks/smart\\?disk=(%2Fdev%2F|/dev/)[a-z0-9]+$'),
    new RegExp('^' + N + '/storage(/[A-Za-z0-9_\\-]+(/status|/content)?)?' + Q + '$'),
  ];
}

function guardProxmoxPath(path, node) {
  let p = String(path == null ? '' : path).trim().replace(/^https?:\/\/[^/]+/i, '');
  if (!p.startsWith('/')) p = '/' + p;
  if (/^\/(nodes|cluster|version)\b/.test(p)) p = '/api2/json' + p;
  if (BAD_CHARS.test(p)) return { ok: false, path: p, reason: 'path contains whitespace, backslash or ..' };
  if (!proxmoxAllow(node).some((rx) => rx.test(p))) return { ok: false, path: p, reason: 'not a read-only endpoint on the allowlist' };
  return { ok: true, path: p };
}

const HA_ALLOW = [
  /^\/api\/$/,
  /^\/api\/config$/,
  /^\/api\/error_log$/,
  /^\/api\/states(\/[A-Za-z0-9_.]+)?$/,
  /^\/api\/logbook(\/[0-9TZz:.+\-]+)?(\?[A-Za-z0-9_.,&=%:+\-]*)?$/,
  /^\/api\/history\/period(\/[0-9TZz:.+\-]+)?(\?[A-Za-z0-9_.,&=%:+\-]*)?$/,
];

function guardHaPath(path) {
  const p = String(path == null ? '' : path).trim().replace(/^https?:\/\/[^/]+/i, '');
  if (BAD_CHARS.test(p)) return { ok: false, path: p, reason: 'path contains whitespace, backslash or ..' };
  if (!HA_ALLOW.some((rx) => rx.test(p))) return { ok: false, path: p, reason: 'not a read-only endpoint on the allowlist' };
  return { ok: true, path: p };
}

/** Every stream selector must narrow: an exact matcher, or a regex that is not match-all, or match-all plus a line filter. */
function guardLogql(q) {
  const s = String(q || '').trim();
  if (!s) return { ok: false, reason: 'empty LogQL' };
  if (s.length > 2000) return { ok: false, reason: 'LogQL longer than 2000 characters' };
  const selectors = s.match(/\{[^{}]*\}/g) || [];
  if (!selectors.length) return { ok: false, reason: 'no stream selector {...}' };
  const hasLineFilter = /\|[=~]\s*"/.test(s);
  for (const sel of selectors) {
    const matchers = sel.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
    const narrowing = matchers.some((m) => {
      const mm = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!=|!~|=)\s*"(.*)"$/.exec(m);
      if (!mm) return false;
      if (mm[2] === '=') return mm[3] !== '';
      if (mm[2] === '=~') return !/^\.\*$/.test(mm[3]) && (!/^\.\+$/.test(mm[3]) || hasLineFilter);
      return false;
    });
    if (!narrowing) return { ok: false, reason: `selector ${sel} matches every stream; add an exact label or a line filter` };
  }
  return { ok: true };
}

function guardPromql(q) {
  const s = String(q || '').trim();
  if (!s) return { ok: false, reason: 'empty PromQL' };
  if (s.length > 2000) return { ok: false, reason: 'PromQL longer than 2000 characters' };
  return { ok: true };
}

module.exports = { guardProxmoxPath, guardHaPath, guardLogql, guardPromql }; // @node-only
