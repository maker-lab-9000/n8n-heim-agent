// Reads an inventory directory, validates every file against its JSON Schema
// and compiles it (lib/inventory.js). Used by build.mjs and the tests.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const require = createRequire(import.meta.url);
const { compileInventory, knownQid } = require('../lib/inventory.js');
const ROOT = path.resolve(import.meta.dirname, '..');

function schemaValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false, useDefaults: false });
  addFormats(ajv);
  const v = {};
  for (const f of fs.readdirSync(path.join(ROOT, 'schema'))) {
    const s = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', f), 'utf8'));
    v[f.replace('.schema.json', '')] = ajv.compile(s);
  }
  return v;
}

function readYaml(file) {
  const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'), { prettyErrors: true });
  if (doc.errors.length) throw new Error(`${file}: ${doc.errors[0].message}`);
  return doc.toJS();
}

function listFiles(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort().map((f) => path.join(dir, f));
}

/** Generic parts come from the reference inventory unless the user's directory has a same-named file. */
const DEFAULTS = path.join(ROOT, 'inventory');
function layered(dir, sub, ext) {
  const byName = new Map();
  const dirs = path.resolve(dir) === DEFAULTS ? [dir] : [DEFAULTS, dir];
  for (const d of dirs) for (const f of listFiles(path.join(d, sub), ext)) byName.set(path.basename(f), f);
  return Array.from(byName.keys()).sort().map((k) => byName.get(k));
}
function layeredFile(dir, name) {
  const own = path.join(dir, name);
  return fs.existsSync(own) || path.resolve(dir) === DEFAULTS ? own : path.join(DEFAULTS, name);
}

function fmtAjv(file, errors) {
  return errors.map((e) => `${file}: ${e.instancePath || '/'} ${e.message}${e.params && e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}

export function loadInventory(dir) {
  const v = schemaValidator();
  const errors = [];
  const warnings = [];
  const rel = (f) => path.relative(process.cwd(), f);
  const check = (kind, file, data) => {
    if (!v[kind](data)) errors.push(...fmtAjv(rel(file), v[kind].errors));
    return data;
  };
  const one = (name, kind, required = true, inherit = false) => {
    const f = inherit ? layeredFile(dir, name) : path.join(dir, name);
    if (!fs.existsSync(f)) { if (required) errors.push(`${rel(f)}: missing`); return undefined; }
    try { return check(kind, f, readYaml(f)); } catch (e) { errors.push(e.message); return undefined; }
  };

  const src = {
    global: one('global.yaml', 'global'),
    policies: one('policies.yaml', 'policies'),
    qids: one('qids.yaml', 'qids', true, true),
    queries: one('queries/daily.yaml', 'queries', false, true),
    entities: [], runbooks: [], tools: [], knowledge: {}, prompts: {},
  };
  // host_overrides name this site's hosts: an inherited qids.yaml keeps only the generic "hypervisor" ones.
  if (src.qids && src.qids.host_overrides && !fs.existsSync(path.join(dir, 'qids.yaml'))) {
    src.qids = Object.assign({}, src.qids, { host_overrides: Object.fromEntries(Object.entries(src.qids.host_overrides).filter(([, h]) => h === 'hypervisor')) });
  }
  for (const sub of ['hosts', 'services', 'storage']) {
    for (const f of listFiles(path.join(dir, sub), '.yaml')) {
      let data;
      try { data = readYaml(f); } catch (e) { errors.push(e.message); continue; }
      const list = data && Array.isArray(data.entities) ? data.entities : [data];
      list.forEach((e, i) => {
        if (!v.entity(e)) errors.push(...fmtAjv(`${rel(f)}${list.length > 1 ? `[${i}]` : ''}`, v.entity.errors));
        else src.entities.push(Object.assign({}, e, { _file: rel(f) }));
      });
    }
  }
  for (const f of layered(dir, 'runbooks', '.yaml')) {
    try { src.runbooks.push(check('runbook', f, readYaml(f))); } catch (e) { errors.push(e.message); }
  }
  for (const f of layered(dir, 'tools', '.yaml')) {
    try { src.tools.push(check('tools', f, readYaml(f))); } catch (e) { errors.push(e.message); }
  }
  for (const f of listFiles(path.join(dir, 'knowledge'), '.md')) src.knowledge[path.basename(f, '.md')] = fs.readFileSync(f, 'utf8').trim();
  for (const f of layered(dir, 'prompts', '.md')) src.prompts[path.basename(f, '.md')] = fs.readFileSync(f, 'utf8');
  if (errors.length) return { errors, warnings, inventory: null };

  src.entities.forEach((e) => delete e._file);
  const res = compileInventory(src);

  // Optional cross-check against the Prometheus alert rules file.
  const rulesPath = src.global.alert_rules_file && path.resolve(dir, src.global.alert_rules_file);
  if (rulesPath) {
    if (!fs.existsSync(rulesPath)) warnings.push(`alert_rules_file ${src.global.alert_rules_file} not found; qid cross-check skipped`);
    else {
      const rules = readYaml(rulesPath);
      const seen = new Set();
      for (const g of (rules && rules.groups) || []) for (const r of g.rules || []) {
        const q = r.labels && r.labels.qid;
        if (!r.alert || !q || seen.has(q)) continue;
        seen.add(q);
        if (!knownQid(src.qids, src.queries, q)) warnings.push(`alert ${r.alert}: qid "${q}" has no category in qids.yaml; its incidents go under "other"`);
      }
    }
  }
  return { errors: res.errors, warnings, inventory: res.inventory };
}
