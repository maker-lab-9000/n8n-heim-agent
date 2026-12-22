// The agent stopped without a report: same system prompt, no tools, every piece of evidence collected so far.
const pr = $('Prompt').first().json;
const agent = $('Investigator').first().json || {};
const r = $('Start').first().json.r;
const rows = $input.all().map((i) => i.json).filter((s) => s && s.seq);
const why = agent.error ? String(agent.error.message || agent.error).slice(0, 200) : 'it returned no text';
const MAX = 40000;
let used = 0;
const lines = [];
for (const s of rows) {
  const line = `[E${s.seq}] ${s.tool}.${s.function}${s.target ? ` ${s.target}` : ''}${s.ok === false ? ' (failed)' : ''}: ${String(s.result || '').replace(/^\[E\d+\]\s*/, '')}`;
  if (used + line.length > MAX) { lines.push(`(${rows.length - lines.length} more results left out for length)`); break; }
  lines.push(line);
  used += line.length;
}
const user = `The tool phase of the investigation of ${r.incident.code} has ended without a report (${why}). Tools are closed.\n` +
  'Write the final report now, in the required format, from ONLY the evidence below. Cite evidence ids. ' +
  'If the evidence does not explain the incident, say what it rules out and what is still unknown, and set confidence low.\n\n' +
  (pr.previous ? `${pr.previous}\n\n` : '') +
  `<evidence>\n${lines.join('\n') || '(no evidence was collected)'}\n</evidence>`;
return [{ json: { system: pr.system, user, agent_error: why, evidence: rows.length } }];
