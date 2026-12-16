// The incident card: one Telegram message per incident, edited in place as it changes, plus the
// recovery and escalation replies. Input is agent_incident_card() JSON (sql/007). Pure.
'use strict';
const { escapeHtml } = require('./report'); // @node-only
const { encodeCallback } = require('./telegram'); // @node-only
const { fmtTime } = require('./notify'); // @node-only
const { short } = require('./trends'); // @node-only
const { formatAlertValue, isStateRule, ruleQuery } = require('./alertvalue'); // @node-only
const { pageUrl } = require('./page'); // @node-only

const W = 36;
const MAX_ROWS = 6;
const ICON = { critical: '🔴', warning: '🟠', info: '🔵' };
const STATE_WORD = { open: 'Open', investigating: 'Investigating', diagnosed: 'Diagnosed', recovered: 'Recovered', resolved: 'Resolved', dismissed: 'Dismissed' };

const btn = (text, action, ref, arg) => ({ text, callback_data: encodeCallback(action, ref, arg) });
const https = (u) => (u && /^https:\/\//.test(u) ? u : null);
const tz = (inv) => inv.global.environment.timezone;

/** label left, value right, W columns. */
function row(label, value) {
  const v = String(value);
  let l = String(label);
  if (l.length > W - v.length - 1) l = `${l.slice(0, W - v.length - 2)}…`;
  return l.padEnd(W - v.length) + v;
}
const pre = (lines) => `<pre>${escapeHtml(lines.join('\n'))}</pre>`;

function cardState(card) {
  const s = card.status;
  if (s === 'resolved' || s === 'dismissed' || s === 'recovered') return s;
  const v = card.investigation;
  if (s === 'investigating' || (v && (v.status === 'running' || v.status === 'queued'))) return 'investigating';
  if (s === 'diagnosed' || (v && v.status === 'done')) return 'diagnosed';
  return 'open';
}

const alertLabel = (a) => a.name || a.alertname || a.qid || '?';
// a rule like "up == 0": its value reads down/up, not a number
const stateOf = (a) => isStateRule(ruleQuery(a.generator_url))
  || ((a.op === '==' || a.op === '!=') && [0, 1].includes(Number(a.threshold)) && a.threshold !== null && !a.unit);
const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x));
const valued = (card) => (card.alerts || []).filter((a) => num(a.value) !== null);
const mainAlert = (card) => (card.alerts || [])[0] || {};

function where(card) {
  const hosts = [].concat(card.hosts || []);
  const more = hosts.length > 1 ? ` +${hosts.length - 1}` : '';
  return `${hosts[0] || (card.services || [])[0] || '?'}${more}`;
}

function renderCard(inv, card, nowIso) {
  const state = cardState(card);
  const icon = state === 'resolved' || state === 'dismissed' ? '✅' : state === 'recovered' ? '🟢' : ICON[card.severity] || '⚪';
  const L = [`${icon} <b>${escapeHtml(card.title)}</b>`, `<i>${escapeHtml(card.code)} · ${escapeHtml(where(card))} · ${fmtTime(card.opened_at, tz(inv), nowIso)}</i>`];
  const vals = valued(card);
  if (vals.length) {
    const lines = vals.slice(0, MAX_ROWS).map((a) => row(alertLabel(a), formatAlertValue(num(a.value), a.unit, stateOf(a))));
    if (vals.length > MAX_ROWS) lines.push(`+${vals.length - MAX_ROWS} more`);
    const th = [...new Set(vals.map((a) => num(a.threshold)))];
    if (th.length === 1 && th[0] !== null && !stateOf(vals[0])) lines.push(row('Threshold', formatAlertValue(th[0], vals[0].unit)));
    L.push(pre(lines));
  }
  const v = card.investigation;
  const sentence = state === 'diagnosed' && v ? (v.summary || v.root_cause) : mainAlert(card).summary;
  if (sentence) L.push(escapeHtml(short(sentence, 90)));
  const n = (card.alerts || []).length;
  const conf = state === 'diagnosed' && v && v.confidence ? ` · ${v.confidence} confidence` : '';
  const muted = card.muted_until ? ' · muted' : '';
  L.push(`<i>${STATE_WORD[state]}${conf} · ${n} alert${n === 1 ? '' : 's'}${muted} · Updated ${fmtTime(nowIso, tz(inv), nowIso)}</i>`);
  return { text: L.join('\n'), reply_markup: cardKeyboard(inv, card, state) };
}

function pairs(buttons) {
  const rows = [];
  for (let k = 0; k < buttons.length; k += 2) rows.push(buttons.slice(k, k + 2));
  return { inline_keyboard: rows };
}

function cardKeyboard(inv, card, state) {
  const code = card.code;
  const grafana = https(inv.global.telegram && inv.global.telegram.dashboard_url);
  const g = grafana ? [{ text: 'Grafana ↗', url: grafana }] : [];
  const mute = btn('🔕 Mute 24h', 'mute', code, '24h');
  const more = btn('More •••', 'mor', code);
  switch (state) {
    case 'investigating': return pairs([...g, mute, more]);
    case 'diagnosed': {
      const page = https(card.investigation && card.investigation.page_key ? pageUrl(inv, card.investigation.page_key) : null);
      return pairs([...(page ? [{ text: 'Full report ↗', url: page }] : []), btn('🔬 Investigate deeper', 'deep', code), mute, more]);
    }
    case 'recovered': return pairs([btn('📝 Add feedback', 'res', code), btn('✅ Close', 'cls', code)]);
    case 'resolved':
    case 'dismissed': return pairs([btn('↩ Reopen', 'rop', code)]);
    default: return pairs([btn('🔎 Investigate', 'inv', code), ...g, mute, more]);
  }
}

function moreKeyboard(code) {
  return pairs([btn('✅ Close', 'cls', code), btn('✖ Dismiss', 'dis', code), btn('📝 Resolve', 'res', code), btn('‹ Back', 'bck', code)]);
}

function duration(fromIso, toIso) {
  const m = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function renderRecovered(inv, card, nowIso) {
  const a = mainAlert(card);
  const end = card.recovered_at || nowIso;
  const lines = [];
  const low = a.op === '<' || a.op === '<=';
  const state = stateOf(a);
  if (num(a.peak) !== null && !state) lines.push(row(low ? 'Lowest' : 'Peak', formatAlertValue(num(a.peak), a.unit)));
  // Current only when read after the recovery: an older value is from while it still fired
  const fresh = num(a.value) !== null && a.value_at && Date.parse(a.value_at) >= Date.parse(end);
  if (fresh) lines.push(row('Current', formatAlertValue(num(a.value), a.unit, state)));
  lines.push(row('Duration', duration(card.opened_at, end)));
  const why = !fresh ? 'All alerts cleared.' : state ? 'Back up.' : low ? 'Returned above threshold.' : 'Returned below threshold.';
  const what = a.name || card.title;
  const text = [`🟢 <b>${escapeHtml(what)} recovered</b>`, `<i>${escapeHtml(card.code)} · ${escapeHtml(where(card))} · ${fmtTime(end, tz(inv), nowIso)}</i>`,
    pre(lines), why, '<i>Recovered · Awaiting closure</i>'].join('\n');
  return { text, reply_markup: cardKeyboard(inv, card, 'recovered') };
}

function renderEscalation(card, alert) {
  const v = formatAlertValue(num(alert.value), alert.unit, stateOf(alert));
  return `⬆️ now critical · ${escapeHtml(alertLabel(alert))}${v ? ` ${escapeHtml(v)}` : ''}`;
}

/**
 * Notices from lib/incidents.js (incident refs resolved to ids) -> HLA 60 messages. cards: {id: agent_incident_card()}.
 * new -> the card (notifies); update/recovered -> edit the stored card (silent; HLA 60 sends it anew if the edit fails);
 * escalated -> a reply "now critical"; recovered -> a silent recovery reply.
 */
function planCards(inv, notices, cards, nowIso) {
  const chat = inv.global.telegram.chat_id;
  const byId = new Map();
  for (const n of notices || []) {
    const id = n.incident_id;
    if (id === null || id === undefined || !(cards || {})[id]) continue;
    if (!byId.has(id)) byId.set(id, { types: new Set(), fingerprints: [] });
    const e = byId.get(id);
    e.types.add(n.type);
    if ((n.type === 'escalated' || n.type === 'refiring') && n.fingerprint) e.fingerprints.push(n.fingerprint);
  }
  const out = [];
  for (const [id, e] of byId) {
    const card = cards[id];
    const c = renderCard(inv, card, nowIso);
    const mid = card.telegram_message_id;
    const base = { chat_id: chat, text: c.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: c.reply_markup };
    if (e.types.has('new') || !mid) out.push({ method: 'sendMessage', kind: 'card', incident_id: Number(id), payload: base });
    else out.push({ method: 'editMessageText', kind: 'card_edit', incident_id: Number(id), fallback_send: true, payload: Object.assign({ message_id: mid }, base) });
    const reply = mid ? { reply_parameters: { message_id: mid, allow_sending_without_reply: true } } : {};
    if (e.types.has('refiring') && mid && !e.types.has('new')) {
      const a = (card.alerts || []).find((x) => x.fingerprint === e.fingerprints[0]) || mainAlert(card);
      const v = formatAlertValue(num(a.value), a.unit, stateOf(a));
      out.push({ method: 'sendMessage', kind: 'refiring', incident_id: Number(id),
        payload: Object.assign({ chat_id: chat, text: `🔁 firing again · ${escapeHtml(alertLabel(a))}${v ? ` ${escapeHtml(v)}` : ''}`, parse_mode: 'HTML' }, reply) });
    }
    if (e.types.has('escalated') && mid && !e.types.has('new') && !inv.global.telegram.summary_only) {
      const a = (card.alerts || []).find((x) => x.fingerprint === e.fingerprints[0]) || mainAlert(card);
      out.push({ method: 'sendMessage', kind: 'escalation', incident_id: Number(id),
        payload: Object.assign({ chat_id: chat, text: renderEscalation(card, a), parse_mode: 'HTML' }, reply) });
    }
    if (e.types.has('recovered')) {
      const r = renderRecovered(inv, card, nowIso);
      out.push({ method: 'sendMessage', kind: 'recovered', incident_id: Number(id),
        payload: Object.assign({ chat_id: chat, text: r.text, parse_mode: 'HTML', disable_notification: true, reply_markup: r.reply_markup }, reply) });
    }
  }
  return out;
}

/** Edit the incident's stored card to its current state; null when it has none. */
function cardEdit(inv, card, nowIso, fallbackSend) {
  if (!card || !card.telegram_message_id) return null;
  const c = renderCard(inv, card, nowIso);
  return { method: 'editMessageText', kind: 'card_edit', incident_id: Number(card.id), fallback_send: !!fallbackSend,
    payload: { chat_id: inv.global.telegram.chat_id, message_id: card.telegram_message_id, text: c.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: c.reply_markup } };
}

module.exports = { cardEdit, planCards, renderCard, renderRecovered, renderEscalation, cardKeyboard, moreKeyboard, cardState }; // @node-only
