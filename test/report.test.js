'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../lib/report');

const GOOD = `## Summary\nWiki is down because its database timed out [E2].\n## Timeline\n- 14:30Z backup starts [E1]\n## Evidence\n- latency 184 ms [E2]\n## Root cause\nStorage saturation during a backup.\nConfidence: high\n## Recommended actions\n1. Stagger backups\n2. \`journalctl -u x\`\n## Verification\nWatch latency.\n## Tooling feedback\nprometheus.disk_latency_by_role: add per-LV latency\nnonsense line\n`;

test('parseReport extracts sections, confidence, actions, cited evidence', () => {
  const p = r.parseReport('Thinking...\n' + GOOD);
  assert.equal(p.ok, true);
  assert.match(p.summary, /^Wiki is down/);
  assert.equal(p.confidence, 'high');
  assert.deepEqual(p.actions, ['Stagger backups', '`journalctl -u x`']);
  assert.deepEqual(p.cited, ['E1', 'E2']);
  assert.deepEqual(p.tooling_feedback, [{ tool: 'prometheus.disk_latency_by_role', suggestion: 'add per-LV latency' }]);
  assert.match(p.report_md, /^## Summary/);
});

test('validateReport flags uncited claims and evidence that does not exist', () => {
  const v = r.validateReport(r.parseReport(GOOD), ['E1']);
  assert.deepEqual(v.unknown_evidence, ['E2']);
  assert.equal(v.ok, false);
  assert.equal(r.validateReport(r.parseReport(GOOD), ['E1', 'E2']).ok, true);
  const noCites = r.parseReport('## Summary\nfine\n## Root cause\nx\nConfidence: high\n');
  assert.match(r.validateReport(noCites, []).problems.join(' '), /cites no evidence/);
});

test('a report without ## Summary is salvaged as incomplete', () => {
  const p = r.parseReport('I could not finish.');
  assert.equal(p.ok, false);
  assert.match(p.report_md, /incomplete/i);
  assert.equal(r.parseReport('', { stop_reason: 'max_tokens' }).incomplete_reason, 'max_tokens');
});

test('chunkText splits at newlines near the limit', () => {
  const text = Array.from({ length: 100 }, (_, i) => `line ${i} ` + 'x'.repeat(50)).join('\n');
  const chunks = r.chunkText(text, 1000);
  assert.ok(chunks.every((c) => c.length <= 1000));
  assert.equal(chunks.join('\n'), text);
  assert.deepEqual(r.chunkText('y'.repeat(2500), 1000).map((c) => c.length), [1000, 1000, 500]);
  assert.deepEqual(r.chunkText('', 10), ['']);
});

test('chunkText on a synthetic report: no heading left dangling, long paragraphs cut at a sentence, tags closed', () => {
  const text = require('fs').readFileSync(require('path').join(__dirname, 'fixtures/telegram/report.html'), 'utf8');
  const chunks = r.chunkText(text, 3900);
  assert.equal(chunks.length, 2);
  assert.ok(chunks.every((c) => c.length <= 3900));
  assert.ok(chunks[0].length > 3500, `first chunk only ${chunks[0].length} chars`);
  for (const c of chunks) {
    assert.doesNotMatch(c, /<b>[^<]*<\/b>\s*$/, 'a chunk ends with a heading');
    for (const tag of ['b', 'code']) assert.equal((c.match(new RegExp(`<${tag}>`, 'g')) || []).length, (c.match(new RegExp(`</${tag}>`, 'g')) || []).length, tag);
  }
  assert.match(chunks[0], /<b>Root cause<\/b>\nThe pool-a pool growth is entirely attributable/);
  const norm = (x) => x.replace(/\s+/g, ' ');
  assert.equal(norm(chunks.join(' ')), norm(text));
});

test('chunkText moves a trailing heading to the next chunk', () => {
  const text = 'a'.repeat(600) + '\n\n<b>Root cause</b>\n' + 'b'.repeat(600);
  const chunks = r.chunkText(text, 700);
  assert.equal(chunks[0], 'a'.repeat(600));
  assert.match(chunks[1], /^<b>Root cause<\/b>\nb+/);
});

test('toTelegramHtml escapes HTML and maps headings and code', () => {
  const h = r.toTelegramHtml('## Root cause\nA <b>x</b> & `cmd --x`\n**bold**');
  assert.match(h, /<b>Root cause<\/b>/);
  assert.match(h, /&lt;b&gt;x&lt;\/b&gt; &amp; <code>cmd --x<\/code>/);
  assert.match(h, /<b>bold<\/b>/);
});

test('deterministic fallback report from baseline evidence', () => {
  const md = r.fallbackReport({ code: 'INC-1', title: 'Disk full' }, [{ seq: 1, tool: 'prometheus', function: 'filesystems', target: 'worker-vm', summary: '{"x":1}' }], 'no model available');
  assert.match(md, /^## Summary/);
  assert.match(md, /no model available/);
  assert.match(md, /\[E1\] prometheus\.filesystems worker-vm/);
  assert.match(md, /Confidence: inconclusive/);
});

test('evidenceIds collects [E#] tags from tool results; renderReport builds Telegram messages', () => {
  assert.deepEqual(r.evidenceIds(['[E1] {..}', 'x', { result: '[E12] y' }, '[E2]']), ['E1', 'E12', 'E2']);
  // n8n 2.x hands the agent each tool's output items as a JSON array string
  assert.deepEqual(r.evidenceIds(['[{"ok":true,"evidence_id":"E4","result":"[E4] {}"}]', { observation: [{ evidence_id: 'E5' }] }]), ['E4', 'E5']);
  const ms = r.renderReport({ global: { telegram: { chat_id: 9 } } }, { id: 3, code: 'INC-3', title: 'Disk <full>' },
    r.parseReport('## Summary\nfull [E1]\n## Root cause\nlogs\nConfidence: medium\n'), { model: 'claude', steps: 4, validation: { ok: false, problems: ['x'] } });
  assert.equal(ms.length, 1);
  assert.match(ms[0].payload.text, /^🔎 <b>INC-3<\/b> Disk &lt;full&gt;/);
  assert.match(ms[0].payload.text, /medium · claude · 4 steps/);
  assert.match(ms[0].payload.text, /⚠️ x/);
  assert.equal(ms[0].payload.reply_markup.inline_keyboard.flat().length, 4);
  assert.equal(ms[0].incident_id, 3);
});

test('escapeHtml escapes quotes, so a value cannot leave an href attribute (CodeQL)', () => {
  assert.equal(r.escapeHtml(`a"b'c<d>&`), 'a&quot;b&#39;c&lt;d&gt;&amp;');
  assert.equal(r.pageLink('https://x.test/?q="><b>'), '📊 <a href="https://x.test/?q=&quot;&gt;&lt;b&gt;">Full report</a>');
});

test('needs: the header row and copied labels are dropped', () => {
  const p = r.parseReport('## Summary\nx [E1]\n## Needs\nneed | why | how | gain\n**need: per-guest usage** | why: all zero | how to provide it: add exporter | gain: names the writer\nlogs | a how: b | c | d\n');
  assert.deepEqual(p.needs, [{ need: 'per-guest usage', why: 'all zero', how: 'add exporter', gain: 'names the writer' }, { need: 'logs', why: 'a how: b', how: 'c', gain: 'd' }]);
});

test('root cause: the explanation under the chain is kept', () => {
  const p = r.parseReport('## Summary\nx [E1]\n## Root cause\nType: hypothesis · Confidence: medium\nprobe timeouts ← relay\nBoth windows lost two probes in a row [E2].\nNeither reached the gateway [E3].\n+ gap in the access log [E3]\n');
  assert.equal(p.rc.statement, 'probe timeouts ← relay');
  assert.equal(p.rc.detail, 'Both windows lost two probes in a row [E2].\n\nNeither reached the gateway [E3].');
  assert.equal(p.root_cause, 'probe timeouts ← relay\nBoth windows lost two probes in a row [E2].\n\nNeither reached the gateway [E3].\n✓ gap in the access log');
  assert.equal(r.parseReport('## Summary\nx\n## Root cause\nonly a chain\n').rc.detail, '');
});

const LONG = '## Summary\nprobe timeouts ← relay · confidence medium\n## Findings\nweb | proxy | 0 probe lines at 4 failures | warn | E8\nweb | auth | 85× failed, unknown client → wiki, last 17:55Z | warn | E4\nhub | logins | 3× failed, laptop → hub | info | E4\nweb | host | CPU 17% | ok | E2\n'
  + '## Root cause\nType: hypothesis · Confidence: medium\n'
  + 'The probe timed out at five checks in 7 d, and at each of those minutes the request appears in neither log, although both log it every 10 min otherwise [E7,E8]. The request therefore stops before the proxy, i.e. in the uplink or the relay [E6].\n'
  + '+ 4× timeout [E7]\n? not verified: uplink state [E7]\nx ruled out: proxy fault [E8]\n'
  + '## Timeline\n- 12-20 20:00Z + 20:10Z two timeouts [E7]\n- 12-22 16:39–18:19Z probe arrives [E8]\n'
  + '## Actions\n- gather | P1 | Compare the next timeout | risk: none\n  1. note the minute\n  Check: both fail\n## Needs\nrelay log | no lines | enable it | faster\nuplink history | new | keep it | certain\n';

test('root cause: a paragraph in place of the chain becomes the explanation, in paragraphs', () => {
  const p = r.parseReport(LONG);
  assert.equal(p.rc.statement, 'probe timeouts ← relay');
  const parts = p.rc.detail.split('\n\n');
  assert.equal(parts.length, 2);
  assert.deepEqual(p.rc.items.map((i) => i.text), ['4× timeout', 'uplink state', 'proxy fault'], 'the heading says it already');
  assert.match(parts[1], /^The request therefore stops before the proxy, i\.e\. in the uplink or the relay \[E6\]\.$/);
});

test('timeline: a second time or a range stays with the time', () => {
  assert.deepEqual(r.parseReport(LONG).timeline.map((t) => [t.at, t.text]), [['12-20 20:00Z + 20:10Z', 'two timeouts'], ['12-22 16:39–18:19Z', 'probe arrives']]);
});

test('Telegram report: separate sections, a blank line between entries, logins apart, feedback only announced', () => {
  const inv = { global: { telegram: { chat_id: 9 } }, entities: {} };
  const text = (url) => r.renderReport(inv, { id: 3, code: 'INC-3', title: 'x' }, r.parseReport(LONG), { model: 'm', steps: 4, page_url: url })[0].payload.text;
  const t = text('https://x.test/?k=1');
  const heads = Array.from(t.matchAll(/^<b>(\S+ [A-Z][^<]*)<\/b>$/gm)).map((m) => m[1]);
  assert.deepEqual(heads, ['🧭 Root cause · hypothesis', '✅ Evidence', '❓ Still open', '❌ Ruled out', '📋 Findings', '🔐 Failed logins', '🛠 Next actions', '💬 Agent feedback']);
  assert.equal(t.split('probe timeouts ← relay').length, 2, 'the chain is not repeated');
  assert.match(t, /every 10 min otherwise\.\n\nThe request/); // no evidence ids in the prose
  assert.match(t, /❓ Still open<\/b>\n\n• uplink state/);
  assert.match(t, /❌ Ruled out<\/b>\n\n• proxy fault/);
  assert.match(t, /🟠 <b>web · proxy<\/b>\n0 probe lines at 4 failures\n\n<b>🔐 Failed logins<\/b>\n\n🟠 <b>web · auth<\/b>\n85× failed[^\n]*\n\n🔵 <b>hub · logins<\/b>/);
  assert.match(t, /1\. <b>Compare the next timeout<\/b>\n<i>P1 · gather · risk: none<\/i>/);
  assert.match(t, /2 suggestions .*full report/);
  assert.doesNotMatch(t, /relay log|note the minute|<pre>|CPU 17%/);
  const noPage = text('');
  assert.match(noPage, /• relay log\n• uplink history/);
  assert.match(noPage, /note the minute/);
  const none = r.renderReport(inv, { id: 3, code: 'INC-3' }, r.parseReport(LONG.replace(/## Needs[\s\S]*/, '')), {})[0].payload.text;
  assert.doesNotMatch(none, /Agent feedback/);
});
