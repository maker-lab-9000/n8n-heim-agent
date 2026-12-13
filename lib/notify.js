// Telegram messages for incident notices (lib/incidents.js) - pure.
'use strict';
const { escapeHtml } = require('./report'); // @node-only
const { incidentKeyboard, automaticKeyboard, recoveredKeyboard } = require('./telegram'); // @node-only

const ICON = { critical: '🔴', warning: '🟠', info: '🔵' };

function fmtTime(iso, tz, nowIso) {
  const d = new Date(iso);
  const sameDay = new Date(nowIso || iso).toDateString() === d.toDateString();
  const opts = Object.assign({ timeZone: tz || 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, sameDay ? {} : { month: 'short', day: 'numeric' });
  return new Intl.DateTimeFormat('en-US', opts).format(d).replace(',', '');
}

function minutesBetween(a, b) { return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000)); }

function head(inc) { return `${ICON[inc.severity] || '⚪'} <b>${escapeHtml(inc.code)}</b> ${escapeHtml(inc.title)}`; }

function renderNotices(inv, notices, ctx) {
  const tg = inv.global.telegram || {};
  const tz = inv.global.environment.timezone;
  const out = [];
  const send = (n, text, extra) => out.push({ method: 'sendMessage', incident: n.incident, kind: extra.kind,
    payload: Object.assign({ chat_id: tg.chat_id, text, parse_mode: 'HTML', disable_web_page_preview: true }, extra.payload || {}) });
  for (const n of notices) {
    const inc = ctx.incidents[n.incident];
    if (!inc) continue;
    const a = (n.fingerprint && ctx.alerts[n.fingerprint]) || {};
    const where = [].concat(inc.hosts || [], inc.services || []).join(' · ');
    if (n.type === 'opened' || n.type === 'reopened') {
      const lines = [head(inc), `${inc.severity} · ${escapeHtml(inc.category)} · ${escapeHtml(where)}`,
        `${n.type === 'reopened' ? 'Firing again' : 'Since'} ${fmtTime(inc.opened_at, tz, ctx.now)}`];
      if (a.summary && a.summary !== inc.title) lines.push(escapeHtml(a.summary));
      if (inc.mode === 'automatic') lines.push('<i>Investigating automatically…</i>');
      const kb = inc.mode === 'automatic'
        ? automaticKeyboard(inc.code)
        : incidentKeyboard(inc.code);
      send(n, lines.join('\n'), { kind: 'card', payload: { reply_markup: kb } });
    } else if (n.type === 'joined' || n.type === 'escalated') {
      if (tg.summary_only) continue;
      const verb = n.type === 'joined' ? '➕' : `⬆️ now ${inc.severity}:`;
      send(n, `${verb} <b>${escapeHtml(inc.code)}</b> ${escapeHtml(a.summary || n.fingerprint || '')}${n.reason ? ` <i>(${escapeHtml(n.reason)})</i>` : ''}`,
        { kind: n.type, payload: { disable_notification: n.type === 'joined' } });
    } else if (n.type === 'recovered') {
      send(n, `✅ <b>${escapeHtml(inc.code)}</b> recovered after ${minutesBetween(inc.opened_at, ctx.now)} min: ${escapeHtml(inc.title)}\nResolve it to record what happened, or close it.`,
        { kind: 'recovered', payload: { disable_notification: true, reply_markup: recoveredKeyboard(inc.code) } });
    }
  }
  return out;
}

module.exports = { renderNotices, fmtTime }; // @node-only
