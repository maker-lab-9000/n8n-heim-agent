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
  assert.equal(p.rc.detail, 'Both windows lost two probes in a row [E2]. Neither reached the gateway [E3].');
  assert.equal(p.root_cause, 'probe timeouts ← relay\nBoth windows lost two probes in a row [E2]. Neither reached the gateway [E3].\n✓ gap in the access log');
  assert.equal(r.parseReport('## Summary\nx\n## Root cause\nonly a chain\n').rc.detail, '');
});
