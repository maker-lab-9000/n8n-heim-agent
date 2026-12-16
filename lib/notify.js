// Shared time formatting for Telegram messages (incident cards: lib/card.js). Pure.
'use strict';

function fmtTime(iso, tz, nowIso) {
  const d = new Date(iso);
  const sameDay = new Date(nowIso || iso).toDateString() === d.toDateString();
  const opts = Object.assign({ timeZone: tz || 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, sameDay ? {} : { month: 'short', day: 'numeric' });
  return new Intl.DateTimeFormat('en-US', opts).format(d).replace(',', '');
}

module.exports = { fmtTime }; // @node-only
