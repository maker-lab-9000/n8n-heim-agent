// Telegram command parsing, callback data and authorization.
'use strict';

function parseCommand(text) {
  const m = /^\/([A-Za-z_]+)(?:@\w+)?(?:\s+(.*))?$/s.exec(String(text || '').trim());
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), args: (m[2] || '').trim().split(/\s+/).filter(Boolean) };
}

function encodeCallback(action, ref, arg) {
  let s = `${action}|${ref}|${arg || ''}`;
  while (Buffer.byteLength ? Buffer.byteLength(s) > 64 : s.length > 64) s = s.slice(0, -1);
  return s;
}

function decodeCallback(data) {
  const parts = String(data || '').split('|');
  if (parts.length < 2 || !/^[a-z]+$/.test(parts[0])) return null;
  return { action: parts[0], ref: parts[1], arg: parts.slice(2).join('|') };
}

function isAuthorized(cfg, msg) {
  const users = (cfg.allowed_user_ids || []).map(String);
  const chats = [cfg.chat_id].concat(cfg.allowed_chat_ids || []).map(String);
  return !!(msg && msg.from && users.includes(String(msg.from.id)) && msg.chat && chats.includes(String(msg.chat.id)));
}

const CB_ACTIONS = { inv: 'investigate', deep: 'investigate_deeper', mute: 'mute', dis: 'dismiss', cls: 'close', clr: 'close_recovered', shw: 'show', rop: 'reopen', res: 'resolve', ev: 'evidence', fb: 'feedback', mor: 'more', bck: 'back' };

/** "0046" or "46", as the tables show an incident, means INC-0046; anything else is passed as typed. */
const incRef = (a) => (/^\d+$/.test(a || '') ? `INC-${a.padStart(4, '0')}` : a);

function commandAction(cmd, rawArgs) {
  const args = rawArgs.slice();
  if (args[0]) args[0] = incRef(args[0]);
  switch (cmd) {
    case 'status': case 'alerts': case 'trends': return { type: cmd };
    case 'investigate': return args[0] ? { type: 'investigate', ref: args[0], range: args[1] || null } : { type: 'help', topic: 'investigate' };
    case 'history': return { type: 'history', ref: args[0] || null }; // no argument: the latest incidents of every host
    case 'resolve': return args[0] ? { type: 'resolve', ref: args[0] } : { type: 'help', topic: 'resolve' };
    case 'mute': return args[0] ? { type: 'mute', ref: args[0], duration: args[1] || '24h' } : { type: 'help', topic: 'mute' };
    case 'unmute': return args[0] ? { type: 'unmute', ref: args[0] } : { type: 'help', topic: 'unmute' };
    case 'close': return !args[0] ? { type: 'help', topic: 'close' } : args[0].toLowerCase() === 'recovered' ? { type: 'close_recovered' } : { type: 'close', ref: args[0] };
    case 'show': return args[0] ? { type: 'show', ref: args[0] } : { type: 'help', topic: 'show' };
    case 'reopen': return args[0] ? { type: 'reopen', ref: args[0] } : { type: 'help', topic: 'reopen' };
    case 'export': return { type: 'export', days: Number(args[0]) || 30 };
    default: return { type: 'help' };
  }
}

/** One getUpdates entry -> {update_id, chat_id, message_id, user_id, action} */
function routeUpdate(cfg, update) {
  const base = { update_id: update.update_id };
  if (update.callback_query) {
    const q = update.callback_query;
    const msg = { from: q.from, chat: q.message && q.message.chat };
    Object.assign(base, { chat_id: msg.chat && msg.chat.id, message_id: q.message && q.message.message_id, user_id: q.from && q.from.id });
    if (!isAuthorized(cfg, msg)) return Object.assign(base, { action: { type: 'unauthorized', callback_id: q.id } });
    const d = decodeCallback(q.data);
    if (!d || !CB_ACTIONS[d.action]) return Object.assign(base, { action: { type: 'unknown_callback', callback_id: q.id } });
    const type = CB_ACTIONS[d.action];
    const action = { type, ref: d.ref };
    if (type === 'investigate' || type === 'investigate_deeper') action.range = null;
    if (type === 'mute') action.duration = d.arg || '24h';
    if (type === 'feedback') { const [step, value] = d.arg.split(':'); action.step = step; action.value = value; }
    action.callback_id = q.id;
    return Object.assign(base, { action });
  }
  const m = update.message || update.edited_message;
  if (!m) return Object.assign(base, { action: { type: 'ignore' } });
  Object.assign(base, { chat_id: m.chat && m.chat.id, message_id: m.message_id, user_id: m.from && m.from.id });
  if (!isAuthorized(cfg, m)) return Object.assign(base, { action: { type: 'unauthorized' } });
  const c = parseCommand(m.text);
  if (c) return Object.assign(base, { action: commandAction(c.cmd, c.args) });
  if (m.reply_to_message && m.text) return Object.assign(base, { action: { type: 'reply', text: m.text, reply_to: m.reply_to_message.message_id } });
  return Object.assign(base, { action: { type: 'help' } });
}

const btn = (text, action, ref, arg) => ({ text, callback_data: encodeCallback(action, ref, arg) });



function reportKeyboard(code) {
  return { inline_keyboard: [[btn('📎 Evidence', 'ev', code), btn('🔬 Dig deeper', 'deep', code)],
    [btn('📝 Resolve with feedback', 'res', code), btn('✅ Close', 'cls', code)]] };
}


/** /status and /alerts: one button per incident opening its card (3 a row, at most 12), plus "close all recovered". */
function incidentListKeyboard(items, recovered) {
  const list = (items || []).slice(0, 12).map((i) => (typeof i === 'string' ? { code: i } : i));
  const rows = [];
  for (let k = 0; k < list.length; k += 3) rows.push(list.slice(k, k + 3).map((i) => btn(`${String(i.code).replace(/^INC-/, '')}${i.host ? ` ${i.host}` : ''}`, 'shw', i.code)));
  if (recovered) rows.push([btn(`✅ Close ${recovered} recovered`, 'clr', 'all')]);
  return { inline_keyboard: rows };
}

function reopenKeyboard(code) {
  return { inline_keyboard: [[btn('↩ Reopen', 'rop', code)]] };
}

function feedbackKeyboard(code, step) {
  if (step === 'correct') return { inline_keyboard: [[btn('Diagnosis correct', 'fb', code, 'correct:yes'), btn('Partly', 'fb', code, 'correct:partly'), btn('Wrong', 'fb', code, 'correct:no')]] };
  if (step === 'fp') return { inline_keyboard: [[btn('Real problem', 'fb', code, 'fp:no'), btn('False positive', 'fb', code, 'fp:yes')]] };
  return { inline_keyboard: [] };
}

const HELP = [
  '/status - incidents as a table; tap a number for its card',
  '/alerts - firing alerts as a table',
  '/show <INC-id> - one incident: alerts, root cause, actions',
  '/investigate <INC-id | host | service> [range] - start an investigation',
  '/history [host | service | INC-id] - past incidents; all hosts without one',
  '/resolve <INC-id> - record the resolution',
  '/mute <INC-id> [24h] - mute an incident\'s alerts',
  '/unmute <INC-id>',
  '/close <INC-id> - close an incident now, no questions (/resolve asks for feedback)',
  '/close recovered - close every recovered incident',
  '/reopen <INC-id> - undo a close or dismiss',
  '/export [days] - incidents as XLSX',
  '/trends - run the trend report now',
].join('\n');

/** Card edits that failed (deleted, older than 48 h, ...) go out as a new card; "not modified" is not a failure. */
function editFallbacks(messages, results) {
  const out = [];
  (results || []).forEach((r, i) => {
    const m = (messages || [])[i];
    if (!m || r.ok || m.method !== 'editMessageText' || !m.fallback_send) return;
    if (/message is not modified/i.test(String(r.error || ''))) return;
    const payload = Object.assign({}, m.payload);
    delete payload.message_id;
    out.push({ method: 'sendMessage', kind: 'card', incident_id: m.incident_id, payload });
  });
  return out;
}

/** incidents.telegram_message_id rows for every card that went out. */
function cardIdRows(results) {
  return (results || []).filter((r) => r.ok && r.kind === 'card' && r.incident_id).map((r) => ({ id: r.incident_id, mid: r.message_id }));
}

module.exports = { editFallbacks, cardIdRows, parseCommand, encodeCallback, decodeCallback, isAuthorized, routeUpdate, reportKeyboard, incidentListKeyboard, reopenKeyboard, feedbackKeyboard, HELP }; // @node-only
