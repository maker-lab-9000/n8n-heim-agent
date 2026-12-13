// Links back to the source so every finding can be verified.
'use strict';

function exploreUrl(grafanaUrl, dsUid, expr, fromS, toS) {
  if (!grafanaUrl || !dsUid) return null;
  const panes = { a: { datasource: dsUid, queries: [{ refId: 'A', expr, datasource: { uid: dsUid } }], range: { from: String(Math.round(fromS * 1000)), to: String(Math.round(toS * 1000)) } } };
  return `${grafanaUrl.replace(/\/$/, '')}/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}&orgId=1`;
}

module.exports = { exploreUrl }; // @node-only
