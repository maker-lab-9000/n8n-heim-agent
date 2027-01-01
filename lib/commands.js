// Telegram replies for database-backed commands (agent_command()). Pure.
'use strict';
const { escapeHtml, wrap } = require('./report'); // @node-only
const { HELP, incidentListKeyboard, reopenKeyboard, modelKeyboard } = require('./telegram'); // @node-only
const { investigatorRoute, modelLabel, testModels, testModelError } = require('./models'); // @node-only
const { renderCard, cardEdit, moreKeyboard, cardState } = require('./card'); // @node-only

// Tables are <pre> blocks 36 characters wide: they fit a phone held upright.
const WIDTH = 36;
const SEV = { critical: 'C', warning: 'W', info: 'I' };
const ageShort = (iso, now) => {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const num = (code) => String(code || '').replace(/^INC-/, '');
const fit = (t, w) => { const x = String(t == null ? '' : t); return x.length > w ? `${x.slice(0, w - 1)}…` : x.padEnd(w); };

/** Host label for a table: the inventory's short name, else the id cut to 7. */
function hostShort(inv, id) {
  if (!id || id === 'unknown') return '?';
  const e = inv.entities && inv.entities[id];
  return (e && e.short) || id;
}

/** First host of an incident; for incidents opened before a Kuma monitor was mapped ("unknown"), the monitor named in the title. */
function hostOf(inv, i) {
  const h = (i.hosts || [])[0];
  if (h && h !== 'unknown') return hostShort(inv, h);
  const m = /^Uptime Kuma:\s*(.+?)\s+is down/i.exec(i.title || '');
  return hostShort(inv, m && inv.index && inv.index.by_kuma && inv.index.by_kuma[m[1]]);
}

/** An alert or incident title cut to the facts: no source prefix, no IP:port, no host in brackets, arrows for up/down. */
function shortTitle(title, hosts) {
  let t = String(title || '');
  t = t.replace(/^Uptime Kuma:\s*/i, '').replace(/^Uptime Kuma\b/i, 'kuma')
    .replace(/\s+on\s+\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/g, '').replace(/\b\d{1,3}(?:\.\d{1,3}){3}:\d+\b/g, '')
    .replace(/\s*\(([^()]*)\)\s*\.?$/, (m, x) => (x === 'unknown' || (hosts || []).includes(x) || /^[a-z0-9.-]+$/.test(x) ? '' : m))
    .replace(/\s+is down\b/gi, ' ↓').replace(/\s+is up\b/gi, ' ↑')
    .replace(/^Filesystem filling within (\w+):\s*/i, 'fill <$1 ').replace(/\bFilesystem\b/gi, 'fs')
    .replace(/\s+usage up\s+/gi, ' +').replace(/\s+points?\b/gi, 'pt').replace(/\s+in\s+(\d+)\s+days?\b/gi, '/$1d')
    .replace(/\bHome Assistant\b/g, 'HA').replace(/\s+climbed from\s+/gi, ' ').replace(/\s+/g, ' ').replace(/[.,;]\s*$/, '').trim();
  return t;
}

/** "12-13": month and day in the inventory's timezone. */
function dayMonth(iso, tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return `${p.month}-${p.day}`;
  } catch (e) { return String(iso || '').slice(5, 10).padEnd(5); }
}

/** <pre> table; the last column takes what is left of WIDTH. */
function table(head, rows, widths) {
  const last = WIDTH - widths.reduce((a, w) => a + w + 1, 0);
  const line = (cells) => cells.map((c, i) => (i < widths.length ? fit(c, widths[i]) : fit(c, last).trimEnd())).join(' ').trimEnd();
  return `<pre>${escapeHtml([line(head)].concat(rows.map(line)).join('\n'))}</pre>`;
}

/** "0002-0007, 0015" from codes. */
function codeRanges(codes) {
  const n = codes.map((c) => Number(num(c))).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < n.length; i++) {
    let j = i; while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
    const p = (x) => String(x).padStart(4, '0');
    out.push(j > i ? `${p(n[i])}-${p(n[j])}` : p(n[i])); i = j;
  }
  return out.join(',');
}

const modelButtons = (inv) => investigatorRoute(inv).choices.map((k, i) => ({ key: k, label: `${modelLabel(inv, k)}${i ? '' : ' (default)'}` }));

function formatCommand(inv, action, r, nowIso) {
  const chat = action.chat_id || inv.global.telegram.chat_id;
  const out = [];
  const say = (text, extra) => out.push({ method: 'sendMessage', payload: Object.assign({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }, extra || {}) });
  if (action.callback_id) out.push({ method: 'answerCallbackQuery', payload: { callback_query_id: action.callback_id } });
  const res = r || {};
  if (res.error) { say(`❓ ${escapeHtml(res.error)}`); return out; }
  switch (action.type) {
    case 'status': {
      const incs = res.incidents || [];
      const active = incs.filter((i) => i.status !== 'recovered');
      const rec = incs.filter((i) => i.status === 'recovered');
      const head = [`<b>Status</b> · ${active.length} active · ${rec.length} recovered · ${res.firing || 0} firing`];
      if (res.kuma && res.kuma.reachable === false) head.push('⚠️ Uptime Kuma unreachable');
      if (res.audit_gaps) head.push(`⚠️ ${res.audit_gaps} without fresh metrics/logs`);
      if (!incs.length) { say(head.concat('', '✅ No open incidents.').join('\n')); break; }
      const parts = [head.join('\n')];
      if (active.length) {
        parts.push(`<b>Active</b>\n${table(['ID', 'S', 'HOST', 'AGE', 'WHAT'],
          active.map((i) => [num(i.code), SEV[i.severity] || '?', hostOf(inv, i), ageShort(i.opened_at, nowIso), shortTitle(i.title, i.hosts)]), [4, 1, 7, 3])}`);
      }
      if (rec.length) {
        const by = new Map();
        for (const i of rec) { const h = hostOf(inv, i); if (!by.has(h)) by.set(h, []); by.get(h).push(i); }
        const rows = [...by].sort((x, y) => y[1].length - x[1].length).map(([h, l]) => [h, String(l.length),
          ageShort(l.map((i) => i.recovered_at || i.opened_at).sort()[0], nowIso), codeRanges(l.map((i) => i.code))]);
        parts.push(`<b>Recovered, not closed</b>\n${table(['HOST', 'N', 'AGE', 'IDS'], rows, [7, 2, 3])}`);
      }
      // a button per active incident; recovered ones are closed together, or opened with /show
      const keys = active.map((i) => ({ code: i.code, host: hostOf(inv, i) }));
      say(parts.join('\n\n') + (rec.length ? '\n/show INC-id opens any of them' : ''), { reply_markup: incidentListKeyboard(keys, rec.length) });
      break;
    }
    case 'alerts': {
      // one table; ID is the incident ("0012*" when it was closed while the alert kept firing), "mute" when muted, "-" without one
      const alerts = res.alerts || [];
      if (!alerts.length) { say('✅ Nothing firing.'); break; }
      const OPEN = ['open', 'investigating', 'diagnosed', 'recovered'];
      const live = (a) => a.code && !a.muted && OPEN.includes(a.incident_status);
      const rows = alerts.map((a) => {
        const host = String(a.fingerprint || '').split('|')[0];
        const id = a.muted ? 'mute' : !a.code ? '-' : live(a) ? num(a.code) : `${num(a.code)}*`;
        return [id, SEV[a.severity] || '?', hostShort(inv, host), ageShort(a.since, nowIso), shortTitle(a.summary || a.fingerprint, [host])];
      });
      const incs = [...new Set(alerts.filter(live).map((a) => a.code))];
      const shown = rows.slice(0, 30);
      const closed = shown.some((r) => r[0].endsWith('*'));
      say(`<b>${alerts.length} firing</b> · ${incs.length} incident${incs.length === 1 ? '' : 's'}\n${table(['ID', 'S', 'HOST', 'AGE', 'WHAT'], shown, [5, 1, 7, 3])}` +
        (rows.length > shown.length ? `\n${rows.length - shown.length} more` : '') + (closed ? '\n* closed, still firing: /reopen INC-id' : ''),
        incs.length ? { reply_markup: incidentListKeyboard(incs.map((c) => { const a = alerts.find((x) => x.code === c); return { code: c, host: hostShort(inv, (a.hosts || [])[0]) }; })) } : undefined);
      break;
    }
    case 'show': {
      const c = renderCard(inv, res.card, nowIso);
      say(c.text, { reply_markup: c.reply_markup });
      break;
    }
    case 'close_recovered': {
      const codes = res.codes || [];
      say(codes.length ? `✅ Closed ${codes.length} recovered: ${escapeHtml(codeRanges(codes))}\n/reopen INC-id to undo one.` : 'No recovered incidents to close.');
      break;
    }
    case 'history': {
      // the daily report's table style: severity letter, fixed columns, title and cause on indented lines
      const list = res.incidents || [];
      const ref = action.ref ? escapeHtml(action.ref) : null;
      if (!list.length) { say(ref ? `No incidents for ${ref}.` : 'No incidents yet.'); break; }
      const tz = (inv.global.environment || {}).timezone || 'UTC';
      const lines = ['S INCIDENT DATE  HOST    STATUS'];
      for (const i of list) {
        const more = (i.hosts || []).length > 1 ? `+${i.hosts.length - 1}` : '';
        const host = `${fit(hostOf(inv, i), 7 - more.length).trimEnd()}${more}`;
        lines.push(`${SEV[i.severity] || '?'} ${fit(i.code, 8)} ${dayMonth(i.opened_at, tz)} ${fit(host, 7)} ${i.status || ''}`.trimEnd());
        for (const l of wrap(shortTitle(i.title, i.hosts), WIDTH - 2, 2)) lines.push(`  ${l}`);
        if (i.root_cause) for (const l of wrap(`← ${String(i.root_cause).replace(/\s+/g, ' ')}`, WIDTH - 2, 1)) lines.push(`  ${l}`);
      }
      const n = list.length;
      say(`<b>History${ref ? ` of ${ref}` : ''}</b> · ${n === 10 ? 'latest 10' : `${n} incident${n === 1 ? '' : 's'}`}\n<pre>${escapeHtml(lines.join('\n'))}</pre>\n/show INC-id for one`);
      break;
    }
    case 'evidence': {
      const lines = (res.steps || []).map((s) => `E${s.seq} ${s.ok ? '' : '⚠️ '}${escapeHtml(`${s.tool}.${s.function} ${s.target || ''}`.trim())}` +
        (s.evidence_url ? ` · <a href="${escapeHtml(s.evidence_url)}">open</a>` : ''));
      say(lines.length ? `<b>Evidence for ${escapeHtml(action.ref)}</b>\n${lines.join('\n')}` : `No evidence recorded for ${escapeHtml(action.ref)}.`);
      break;
    }
    case 'mute': say(`🔕 Muted ${res.muted || 0} alerts of ${escapeHtml(res.code || action.ref)} for ${escapeHtml(action.duration || '24h')}.`); break;
    case 'unmute': say(`🔔 Unmuted ${res.unmuted || 0} alerts of ${escapeHtml(res.code || action.ref)}.`); break;
    case 'dismiss': say(`✖ ${escapeHtml(res.code || action.ref)} dismissed.`); break;
    case 'close': {
      const code = escapeHtml(res.code || action.ref);
      if (!res.closed) { say(`${code} is already ${escapeHtml(res.status || 'closed')}.`); break; }
      const firing = Number(res.firing || 0);
      say(`✅ ${code} closed.` + (firing ? `\n${firing} of its alerts still firing: they stay with ${code} and do not open a new incident until they clear and fire again.` : ''),
        { reply_markup: reopenKeyboard(res.code || action.ref) });
      break;
    }
    case 'reopen': say(res.reopened ? `↩ ${escapeHtml(res.code || action.ref)} reopened (${escapeHtml(res.status)}).` : `${escapeHtml(res.code || action.ref)} is not closed (${escapeHtml(res.status || '?')}).`); break;
    case 'help': {
      // a command without its argument gets its own usage line, not the whole list
      const usage = action.topic ? HELP.split('\n').filter((l) => l.startsWith(`/${action.topic} `)) : [];
      say(usage.length ? `<b>Usage</b>\n${escapeHtml(usage.join('\n'))}\n/help for every command` : `<b>Commands</b>\n${escapeHtml(HELP)}`);
      break;
    }
    case 'models': {
      // what /investigate @name can pick, and what runs when the chosen model fails
      const r = investigatorRoute(inv);
      const label = (k) => escapeHtml(modelLabel(inv, k));
      const local = r.writer.filter((k) => k !== r.agentFallback && k !== r.choices[0]).map(label);
      const writes = local.length ? `${local.join(', ')} writes the report without tools` : '';
      const fallback = r.agentFallback ? `Fallback: ${label(r.agentFallback)}${writes ? `, then ${writes}` : ''}` : writes ? `Fallback: ${writes}` : 'No fallback';
      const choose = r.choices.length > 1 ? `Choose with /investigate @${escapeHtml(r.choices[1])} ${escapeHtml('<INC-id | host | service | what you see>')}`
        : 'Only one model is set up (models.investigator in global.yaml).';
      say(['<b>Investigation models</b>', ...r.choices.map((c, i) => `@${escapeHtml(c)}${i ? '' : ' (default)'} · ${label(c)}`), fallback, choose,
        ...Object.keys(testModels(inv)).map((k) => `Test only: /trends @${escapeHtml(k)} · ${label(k)}`)].join('\n'));
      break;
    }
    case 'trends_test':
      say(`🧪 Asking @${escapeHtml(action.model)} (${escapeHtml(modelLabel(inv, action.model))}). This can take a few minutes.`);
      break;
    case 'trends_unknown':
      say(escapeHtml(testModelError(inv, action.model)));
      break;
    case 'more':
    case 'back': {
      // More ••• on an open card swaps the buttons; otherwise (Back, or a card closed elsewhere) the whole card is
      // redrawn in its current state, so the text and the buttons never disagree
      if (!action.message_id || !res.card) break;
      const st = cardState(res.card);
      if (action.type === 'more' && !['recovered', 'resolved', 'dismissed'].includes(st)) {
        out.push({ method: 'editMessageReplyMarkup', payload: { chat_id: chat, message_id: action.message_id, reply_markup: moreKeyboard(res.code) } });
        break;
      }
      const c = renderCard(inv, res.card, nowIso);
      out.push({ method: 'editMessageText', kind: 'card_edit', incident_id: res.card.id,
        payload: { chat_id: chat, message_id: action.message_id, text: c.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: c.reply_markup } });
      break;
    }
    // the Investigate and Dig deeper buttons with more than one model set up: ask first (05-telegram-updates/actions.js)
    case 'choose_model':
      say(`🔎 <b>${escapeHtml(action.ref)}</b> · investigate\n\nWhich model should investigate?`, { reply_markup: modelKeyboard('inv', action.ref, modelButtons(inv)) });
      break;
    case 'choose_deeper': {
      const code = res.code || action.ref;
      const pr = res.previous;
      const by = pr && String(pr.model || '').replace(/\s*\(.*$/, '').split(' → ').map((x) => x.split('/').pop()).filter(Boolean).join(' → ');
      say([`🔬 <b>${escapeHtml(code)}</b> · dig deeper`, '',
        res.previous === undefined ? 'The model gets the last report, if there is one.' : pr ? `Last report: ${escapeHtml([by, `confidence ${pr.confidence || 'unknown'}`].filter(Boolean).join(' · '))}\nThe model gets that report and tests it with new evidence.` : 'No earlier report: the model starts from scratch.',
        '', 'Which model should investigate?'].join('\n'),
      { reply_markup: modelKeyboard('deep', code, modelButtons(inv)) });
      break;
    }
    case 'ack': {
      const p = action.picked;
      if (p && action.message_id) out.push({ method: 'editMessageText', payload: { chat_id: chat, message_id: action.message_id, parse_mode: 'HTML', text: `${p.deeper ? '🔬' : '🔎'} <b>${escapeHtml(p.ref)}</b> · ${p.deeper ? 'dig deeper' : 'investigate'} with ${escapeHtml(modelLabel(inv, p.model))}` } });
      break;
    }
    default: break; // unauthorized, ignore, unknown_callback
  }
  // the incident's card follows its state
  const edit = ['mute', 'unmute', 'dismiss', 'close', 'reopen'].includes(action.type) ? cardEdit(inv, res.card, nowIso, false) : null;
  if (edit) out.push(Object.assign(edit, { payload: Object.assign(edit.payload, { chat_id: chat }) }));
  return out;
}

module.exports = { formatCommand, shortTitle, codeRanges }; // @node-only
