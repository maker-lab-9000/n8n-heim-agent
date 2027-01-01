'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const t = require('../lib/telegram');
const cfg = { chat_id: 100, allowed_user_ids: [7, '8'], allowed_chat_ids: [] };

test('parseCommand handles commands, bot suffixes and arguments', () => {
  assert.deepEqual(t.parseCommand('/investigate wiki 2h'), { cmd: 'investigate', args: ['wiki', '2h'] });
  assert.deepEqual(t.parseCommand('/status@MyAgentBot'), { cmd: 'status', args: [] });
  assert.equal(t.parseCommand('hello'), null);
  assert.deepEqual(t.parseCommand('/Resolve inc-0042'), { cmd: 'resolve', args: ['inc-0042'] });
});

test('callback data round-trips within Telegram\'s 64-byte limit', () => {
  const d = t.encodeCallback('inv', 'INC-0042', 'x');
  assert.ok(Buffer.byteLength(d) <= 64);
  assert.deepEqual(t.decodeCallback(d), { action: 'inv', ref: 'INC-0042', arg: 'x' });
  assert.equal(t.decodeCallback('garbage'), null);
});

test('authorization: user must be allowed and chat must be the configured one', () => {
  assert.equal(t.isAuthorized(cfg, { from: { id: 7 }, chat: { id: 100 } }), true);
  assert.equal(t.isAuthorized(cfg, { from: { id: 8 }, chat: { id: 100 } }), true);
  assert.equal(t.isAuthorized(cfg, { from: { id: 9 }, chat: { id: 100 } }), false);
  assert.equal(t.isAuthorized(cfg, { from: { id: 7 }, chat: { id: 555 } }), false);
});

test('routeUpdate turns updates into actions', () => {
  const msg = (text) => ({ update_id: 5, message: { message_id: 1, from: { id: 7 }, chat: { id: 100 }, text } });
  assert.deepEqual(t.routeUpdate(cfg, msg('/investigate INC-0042')).action, { type: 'investigate', ref: 'INC-0042', range: null });
  assert.deepEqual(t.routeUpdate(cfg, msg('/investigate proxmox 2h')).action, { type: 'investigate', ref: 'proxmox', range: '2h' });
  assert.deepEqual(t.routeUpdate(cfg, msg('/mute INC-1 24h')).action, { type: 'mute', ref: 'INC-1', duration: '24h' });
  assert.equal(t.routeUpdate(cfg, msg('/frobnicate')).action.type, 'help');
  assert.equal(t.routeUpdate(cfg, { update_id: 6, message: { from: { id: 9 }, chat: { id: 100 }, text: '/status' } }).action.type, 'unauthorized');
  const cb = { update_id: 7, callback_query: { id: 'q', from: { id: 7 }, message: { message_id: 3, chat: { id: 100 } }, data: t.encodeCallback('inv', 'INC-0042') } };
  assert.deepEqual(t.routeUpdate(cfg, cb).action, { type: 'investigate', ref: 'INC-0042', range: null, callback_id: 'q' });
  const reply = { update_id: 8, message: { from: { id: 7 }, chat: { id: 100 }, text: 'it was the backup', reply_to_message: { message_id: 3 } } };
  assert.deepEqual(t.routeUpdate(cfg, reply).action, { type: 'reply', text: 'it was the backup', reply_to: 3 });
});

test('keyboards encode actions', () => {
  const k = t.reopenKeyboard('INC-1');
  const acts = (kb) => kb.inline_keyboard.map((r) => r.map((b) => t.decodeCallback(b.callback_data).action));
  assert.deepEqual(acts(k), [['rop']]);
  assert.deepEqual(acts(t.reportKeyboard('INC-1')), [['ev', 'deep'], ['res', 'cls']]);
  assert.deepEqual(t.incidentListKeyboard(Array.from({ length: 14 }, (_, i) => `INC-${i}`), 2).inline_keyboard.map((r) => r.length), [3, 3, 3, 3, 1]);
  assert.deepEqual(t.decodeCallback(k.inline_keyboard[0][0].callback_data), { action: 'rop', ref: 'INC-1', arg: '' });
});

test('close and reopen: buttons and commands route to the database command', () => {
  const cfg = { chat_id: '1', allowed_user_ids: ['2'] };
  const cb = (data) => t.routeUpdate(cfg, { update_id: 1, callback_query: { id: 'q', data, from: { id: 2 }, message: { message_id: 5, chat: { id: 1 } } } }).action;
  assert.deepEqual(cb('cls|INC-7|'), { type: 'close', ref: 'INC-7', callback_id: 'q' });
  assert.deepEqual(cb('rop|INC-7|'), { type: 'reopen', ref: 'INC-7', callback_id: 'q' });
  const msg = (text) => t.routeUpdate(cfg, { update_id: 2, message: { message_id: 6, text, from: { id: 2 }, chat: { id: 1 } } }).action;
  assert.deepEqual(msg('/close inc-7'), { type: 'close', ref: 'inc-7' });
  assert.deepEqual(msg('/reopen INC-7'), { type: 'reopen', ref: 'INC-7' });
  assert.equal(msg('/close').type, 'help');
  assert.deepEqual(msg('/close recovered'), { type: 'close_recovered' });
  assert.deepEqual(msg('/show INC-7'), { type: 'show', ref: 'INC-7' });
  assert.deepEqual(msg('/history'), { type: 'history', ref: null }, 'bare /history lists every host, not the help');
  assert.deepEqual(msg('/history web'), { type: 'history', ref: 'web' });
  assert.deepEqual(cb('shw|INC-7|'), { type: 'show', ref: 'INC-7', callback_id: 'q' });
});

test('a bare incident number, as the tables show it, means that incident', () => {
  const cfg = { chat_id: '1', allowed_user_ids: ['2'] };
  const msg = (text) => t.routeUpdate(cfg, { update_id: 2, message: { message_id: 6, text, from: { id: 2 }, chat: { id: 1 } } }).action;
  assert.deepEqual(msg('/close 0046'), { type: 'close', ref: 'INC-0046' });
  assert.deepEqual(msg('/close 46'), { type: 'close', ref: 'INC-0046' });
  assert.deepEqual(msg('/reopen 12'), { type: 'reopen', ref: 'INC-0012' });
  assert.deepEqual(msg('/show 0050'), { type: 'show', ref: 'INC-0050' });
  assert.deepEqual(msg('/resolve 7'), { type: 'resolve', ref: 'INC-0007' });
  assert.deepEqual(msg('/mute 46 2h'), { type: 'mute', ref: 'INC-0046', duration: '2h' });
  assert.deepEqual(msg('/unmute 46'), { type: 'unmute', ref: 'INC-0046' });
  assert.deepEqual(msg('/investigate 46'), { type: 'investigate', ref: 'INC-0046', range: null });
  assert.deepEqual(msg('/history 46'), { type: 'history', ref: 'INC-0046' });
  assert.deepEqual(msg('/close 12345'), { type: 'close', ref: 'INC-12345' }, 'past 9999 the code is not cut');
  assert.deepEqual(msg('/show web'), { type: 'show', ref: 'web' }, 'anything else is passed as typed');
});

test('More ••• and ‹ Back buttons route as more/back commands with the pressed message', () => {
  const cb = (data) => ({ update_id: 1, callback_query: { id: 'q', from: { id: 7 }, message: { message_id: 50, chat: { id: 100 } }, data } });
  const c = { chat_id: 100, allowed_user_ids: [7] };
  const m = t.routeUpdate(c, cb(t.encodeCallback('mor', 'INC-3')));
  assert.deepEqual([m.action.type, m.action.ref, m.message_id], ['more', 'INC-3', 50]);
  assert.equal(t.routeUpdate(c, cb(t.encodeCallback('bck', 'INC-3'))).action.type, 'back');
});

test('/investigate with a description is a prompt; the old forms keep their shape', () => {
  const msg = (text) => t.routeUpdate(cfg, { update_id: 5, message: { message_id: 1, from: { id: 7 }, chat: { id: 100 }, text } }).action;
  assert.deepEqual(msg('/investigate saving pages in the wiki is slow since 2h'),
    { type: 'investigate', ref: null, range: null, prompt: 'saving pages in the wiki is slow since 2h' });
  assert.deepEqual(msg('/investigate wiki pages save slowly'), { type: 'investigate', ref: null, range: null, prompt: 'wiki pages save slowly' },
    'an id followed by more than a range is a description');
  assert.deepEqual(msg('/investigate 3 containers keep restarting').prompt, '3 containers keep restarting', 'a leading number stays a number');
  assert.deepEqual(msg('/investigate proxmox 2h'), { type: 'investigate', ref: 'proxmox', range: '2h' });
  assert.deepEqual(msg('/investigate proxmox 30 min'), { type: 'investigate', ref: null, range: null, prompt: 'proxmox 30 min' });
  assert.deepEqual(msg('/investigate 46'), { type: 'investigate', ref: 'INC-0046', range: null });
  assert.equal(msg(`/investigate ${'slow '.repeat(300)}`).prompt.length, 1000);
});

test('/investigate @model: the model first, then the target or the description as before; /models', () => {
  const cfg = { chat_id: '1', allowed_user_ids: ['2'] };
  const msg = (text) => t.routeUpdate(cfg, { update_id: 2, message: { message_id: 6, text, from: { id: 2 }, chat: { id: 1 } } }).action;
  assert.deepEqual(msg('/investigate @mistral uploads slow since 2h'), { type: 'investigate', ref: null, range: null, prompt: 'uploads slow since 2h', model: 'mistral' });
  assert.deepEqual(msg('/investigate @Mistral INC-0042 2h'), { type: 'investigate', ref: 'INC-0042', range: '2h', model: 'mistral' });
  assert.deepEqual(msg('/investigate @deepseek 46'), { type: 'investigate', ref: 'INC-0046', range: null, model: 'deepseek' });
  assert.deepEqual(msg('/investigate @mistral'), { type: 'help', topic: 'investigate' });
  assert.deepEqual(msg('/investigate INC-0042'), { type: 'investigate', ref: 'INC-0042', range: null }, 'no model: as before');
  assert.deepEqual(msg('/models'), { type: 'models' });
  assert.match(t.HELP, /^\/investigate \[@model\] <INC-id \| host \| service> \[range\]/m);
  assert.match(t.HELP, /^\/investigate \[@model\] <what you see>/m);
  assert.match(t.HELP, /^\/models - the investigation models to choose from/m);
});

test('investigate and dig deeper: the button carries no model, the model button does', () => {
  const cb = (data) => t.routeUpdate({ chat_id: '1', allowed_user_ids: ['2'] }, { update_id: 1, callback_query: { id: 'q', data, from: { id: 2 }, message: { message_id: 5, chat: { id: 1 } } } }).action;
  assert.deepEqual(cb('inv|INC-7|'), { type: 'investigate', ref: 'INC-7', range: null, callback_id: 'q' });
  assert.deepEqual(cb('inv|INC-7|mistral'), { type: 'investigate', ref: 'INC-7', range: null, model: 'mistral', callback_id: 'q' });
  assert.deepEqual(cb('deep|INC-7|'), { type: 'investigate_deeper', ref: 'INC-7', range: null, callback_id: 'q' });
  assert.deepEqual(cb('deep|INC-7|mistral'), { type: 'investigate_deeper', ref: 'INC-7', range: null, model: 'mistral', callback_id: 'q' });
});

test('/trends: plain as before; @name asks a test model, the rest is what to look at', () => {
  const act = (text) => t.routeUpdate({ chat_id: 1, allowed_user_ids: [1] }, { update_id: 1, message: { message_id: 2, from: { id: 1 }, chat: { id: 1 }, text } }).action;
  assert.deepEqual(act('/trends'), { type: 'trends' });
  assert.deepEqual(act('/trends now please'), { type: 'trends' });
  assert.deepEqual(act('/trends @Lab'), { type: 'trends', model: 'lab', prompt: '' });
  assert.deepEqual(act('/trends @lab why is 46 % swap used'), { type: 'trends', model: 'lab', prompt: 'why is 46 % swap used' });
});
